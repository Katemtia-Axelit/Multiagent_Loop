'use strict';
/**
 * agy-cli-contract.js
 * ---------------------------------------------------------------------------
 * Pure (`core`, zero I/O) contract for the thin Antigravity CLI executor.
 *
 * Responsibilities:
 *   - Strict model/effort allowlist mapped from existing `model_profile`
 *   - Fail-closed CLI argument construction & prompt secret guard
 *   - Grounded `stream-json` event projection (`init`, `step_update`, `result`,
 *     `error`) with recursive private-reasoning stripping and secret redaction
 *   - Honest separation of `provider_generation_id` (nullable) vs.
 *     `local_invocation_id`, `requested_model` vs. `observed_model`, and
 *     present-only `usage` (`usage_observed` + `usage: object | null`)
 *   - Honest failure classification (`QUOTA_EXHAUSTED` separate from
 *     `NETWORK_ERROR`, `MODEL_ERROR`, `AUTH_ERROR`, `CLI_LOCAL_ERROR`,
 *     `UNKNOWN_OUTCOME`) and safe next-task Cursor fallback predicate
 */

const crypto = require('node:crypto');
const { validateScope, checkBoundedFile } = require('./scope-policy.js');

const EXECUTOR_ID = 'agy-cli';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOCAL_INVOCATION_ID = /^agy_inv_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Z0-9_]{12,110}$/;
const MAX_PROMPT_CHARS = 9500;
// Full reviewed Plans and opt-in cross-run inheritance initial prompts may
// exceed the ordinary planning prompt bound. Both remain bounded below and
// enforce Windows command-line quoting limits before a send intent exists.
const MAX_INHERITED_PROMPT_CHARS = 24000;
// The separate Windows command-line bound remains authoritative after quoting.
const MAX_BUILD_PROMPT_CHARS = 28000;
const WINDOWS_COMMAND_LINE_MAX = 32767;
function windowsCommandLineUpperBound(args) {
  let size = 1024; // executable path, separators and terminating NUL reserve
  for (const arg of args) {
    let slashes = 0, extra = 0;
    for (const ch of arg) {
      if (ch === '\\') { slashes++; continue; }
      if (ch === '"') extra += slashes + 1;
      slashes = 0;
    }
    size += arg.length + extra + slashes + 3; // quoted argument and separator
  }
  return size;
}
const MAX_EVENT_LINE_BYTES = 512 * 1024;
const MAX_EVENTS_FILE_BYTES = 4 * 1024 * 1024;

const ALLOWED_MODELS = Object.freeze({
  'gemini-4-neon-high': Object.freeze({ model: 'gemini-4-neon-high', effort: 'high' }),
  'gemini-4-neon-low': Object.freeze({ model: 'gemini-4-neon-low', effort: 'low' }),
  'gemini-helium-high': Object.freeze({ model: 'gemini-helium-high', effort: 'high' }),
  'gemini-helium-medium': Object.freeze({ model: 'gemini-helium-medium', effort: 'medium' }),
  'gemini-4-hydrogen-high': Object.freeze({ model: 'gemini-4-hydrogen-high', effort: 'high' }),
  'claude-opus-5-5-medium': Object.freeze({ model: 'claude-opus-5-5-medium', effort: 'medium' }),
  'claude-sonnet-5-5-medium': Object.freeze({ model: 'claude-sonnet-5-5-medium', effort: 'medium' })
});

// Native AGY CLI model IDs whose effort is encoded in the model name and
// that reject the redundant `--effort` flag before initialization.
const MODELS_WITHOUT_EFFORT_FLAG = Object.freeze(new Set([
  'gemini-4-hydrogen-high'
]));

function buildAgyModelArgs(spec) {
  return MODELS_WITHOUT_EFFORT_FLAG.has(spec.model)
    ? ['--model', spec.model]
    : ['--model', spec.model, '--effort', spec.effort];
}

const PROMPT_DELIVERY_MODES = Object.freeze(['argv_bounded', 'stdin']);
const DEFAULT_PROMPT_DELIVERY = 'argv_bounded';

const REASONING_KEY_RE = /^(?:thinking|thought|thoughts|reasoning|reasoning_content|chain_of_thought|internal_monologue|redacted_thinking|signature)$/i;
const REASONING_BLOCK_TYPE_RE = /^(?:thinking|thought|reasoning|redacted_thinking)$/i;

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/,
  /\b(?:api[_-]?key|password|secret|access[_-]?token)\b\s*[:=]\s*[^\s,;]{6,}/i
];

const QUOTA_PATTERNS = [
  /\bRESOURCE_EXHAUSTED\b/i,
  /\bQUOTA_EXHAUSTED\b/i,
  /\binsufficient_quota\b/i,
  /\bquota\s+(?:exceeded|exhausted|limit)\b/i,
  /\brate\s+limit\s+(?:exceeded|reached)\b/i,
  /\busage\s+limit\s+reached\b/i,
  /\bHTTP\s*429\b|\bstatus[:=\s]+429\b|\b429\s+Too\s+Many\s+Requests\b/i
];

/**
 * Provider-group quota isolation.
 *
 * The live AGY account has produced an independently evidenced Claude
 * third-party 5-hour limit ("Switch to Gemini models or wait for your limit
 * to reset"). A persisted EXHAUSTED record must never be generalized into a
 * global AGY outage, nor may an unknown/shared limit be treated as scoped.
 *
 * Scope rules (conservative by default):
 *   - Only a proven `QUOTA_EXHAUSTED` + `DENY_PAID_OVERAGE` record is considered.
 *   - `model` must be an allowlisted CLI model to derive a provider group.
 *   - `scope === 'SHARED_OR_UNKNOWN'` or a missing/unrecognized `model` always
 *     blocks every provider.
 *   - Same provider group blocks; a different known group is allowed for a
 *     NEW unsubmitted task only, with no paid overage and no retry.
 */
const QUOTA_SCOPE_SHARED = 'SHARED_OR_UNKNOWN';
const QUOTA_SCOPE_PROVIDER_GROUP = 'PROVIDER_GROUP';
const QUOTA_MODEL_GROUPS = Object.freeze(Object.fromEntries(
  Object.keys(ALLOWED_MODELS).map((id) => [
    id,
    id.startsWith('claude-') ? 'claude-third-party' : id.startsWith('gemini-') ? 'gemini' : QUOTA_SCOPE_SHARED
  ])
));
const QUOTA_GROUP_EXPIRY_MS = 5 * 60 * 60 * 1000;
const QUOTA_EVIDENCE_LIMIT = 32;
const QUOTA_EVIDENCE_SCHEMA = 2;
const QUOTA_EXPIRY_KEYS = Object.freeze([
  'expires_at', 'reset_at', 'reset_time', 'quota_reset_at', 'expires_epoch_ms', 'reset_epoch_ms'
]);
const QUOTA_COUNTDOWN_RE = /\bResets\s+in\s+(\d+)h(\d{1,2})m(\d{1,2})s\b/gi;
const QUOTA_RESET_PHRASE_RE = /(?<!\w)(?:resets?\s+(?:in|at)|reset\s+time|quota\s+reset|usage\s+limit\s+reset|expires?\s+at|expiration\s+time)(?!\w)/gi;

function providerGroupOf(model) {
  if (typeof model !== 'string' || !Object.hasOwn(QUOTA_MODEL_GROUPS, model)) return QUOTA_SCOPE_SHARED;
  return QUOTA_MODEL_GROUPS[model];
}

function parseFiniteEpochMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  if (/^\d{10,16}$/.test(value.trim())) {
    const numeric = Number(value.trim());
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Only an independently observed expiry fact is an expiry fact. Never derive
 * one from the observation timestamp (a "5-hour" message does not prove the
 * window started at `observed_at`), and never treat an unparseable/contradictory
 * expiry as expired.
 */
function quotaExpiryMs(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const found = [];
  for (const key of QUOTA_EXPIRY_KEYS) {
    if (record[key] === undefined || record[key] === null) continue;
    const ms = parseFiniteEpochMs(record[key]);
    if (ms === null) return { ok: false, code: 'QUOTA_EXPIRY_INVALID', ms: null };
    found.push({ key, ms });
  }
  if (!found.length) return null;
  if (found.some((entry) => entry.ms !== found[0].ms)) {
    return { ok: false, code: 'QUOTA_EXPIRY_CONTRADICTORY', ms: null };
  }
  return { ok: true, code: 'OK', ms: found[0].ms };
}

/**
 * Bounded legacy-only compatibility: a validated v1 quota-exhausted record
 * without structured expiry may carry exactly one explicit provider countdown
 * (`Resets in 4h26m43s`) anchored to its own original valid `observed_at`.
 * Never infer a reset from generic error text, elapsed time alone, or model.
 * Ambiguous, conflicting, malformed, or absent evidence fails closed.
 */
function quotaLegacyCountdownExpiryMs(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const unscopedV1 = record.schema_version === 1 && record.scope === undefined &&
    record.model_group === undefined && record.executor === 'agy-cli' &&
    record.error_code === 'AGY_QUOTA_EXHAUSTED' &&
    typeof record.source_task_token === 'string' && /^[A-Z0-9_]{12,110}$/.test(record.source_task_token);
  if ((!unscopedV1 && record.schema_version !== undefined) || Array.isArray(record.groups)) return null;
  if (record.status !== 'EXHAUSTED' || record.failure_category !== 'QUOTA_EXHAUSTED' ||
      record.overage_policy !== 'DENY_PAID_OVERAGE' ||
      (!unscopedV1 && record.scope !== QUOTA_SCOPE_PROVIDER_GROUP && record.scope !== QUOTA_SCOPE_SHARED)) {
    return null;
  }
  if (quotaExpiryMs(record) !== null) return null;
  const observedMs = parseFiniteEpochMs(record.observed_at);
  if (observedMs === null || typeof record.sanitized_message !== 'string') return null;
  const matches = [...record.sanitized_message.matchAll(QUOTA_COUNTDOWN_RE)];
  if (matches.length !== 1) return null;
  const phraseCount = [...record.sanitized_message.matchAll(QUOTA_RESET_PHRASE_RE)].length;
  if (phraseCount !== 1) return null;
  const [, hoursRaw, minutesRaw, secondsRaw] = matches[0];
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  const seconds = Number(secondsRaw);
  if (!Number.isSafeInteger(hours) || !Number.isSafeInteger(minutes) || !Number.isSafeInteger(seconds) ||
      hours < 0 || minutes >= 60 || seconds >= 60 ||
      /^0\d+$/.test(minutesRaw) || /^0\d+$/.test(secondsRaw)) {
    return null;
  }
  const durationMs = ((hours * 60 + minutes) * 60 + seconds) * 1000;
  if (durationMs <= 0 || durationMs > QUOTA_GROUP_EXPIRY_MS) return null;
  const expiryMs = observedMs + durationMs;
  return Number.isSafeInteger(expiryMs) && expiryMs > observedMs
    ? { ok: true, code: 'OK', ms: expiryMs }
    : { ok: false, code: 'QUOTA_EXPIRY_INVALID', ms: null };
}

function quotaEvidenceExpiryMs(record) {
  const structured = quotaExpiryMs(record);
  if (structured !== null) return structured;
  return quotaLegacyCountdownExpiryMs(record);
}

/**
 * A validated legacy quota-exhausted record that carries a structured expiry
 * field AND an explicit countdown must agree, otherwise its reset evidence is
 * contradictory and must fail closed.
 */
function quotaLegacyEvidenceConsistent(record) {
  const structured = quotaExpiryMs(record);
  if (structured === null) return true;
  if (!structured.ok) return false;
  if ((record.schema_version !== undefined && record.schema_version !== 1) || Array.isArray(record.groups)) return true;
  if (typeof record.sanitized_message !== 'string') return true;
  if (!new RegExp(QUOTA_COUNTDOWN_RE.source, QUOTA_COUNTDOWN_RE.flags).test(record.sanitized_message)) return true;
  const stripped = { ...record };
  for (const key of QUOTA_EXPIRY_KEYS) delete stripped[key];
  // Compare a scoped v1 record using the validated scoped countdown parser.
  if (stripped.schema_version === 1 && quotaGroupScopeValid(stripped)) delete stripped.schema_version;
  const countdown = quotaLegacyCountdownExpiryMs(stripped);
  return countdown !== null && countdown.ok && countdown.ms === structured.ms;
}

/**
 * Rank expiry facts monotonically: unknown/unbounded and invalid expiry are
 * +Infinity and can never be shortened by a later finite expiry.
 */
function quotaEvidenceRank(entry) {
  if (entry && entry.expires_at_invalid === true) {
    return { order: Number.POSITIVE_INFINITY, invalid: true };
  }
  const expiry = quotaExpiryMs(entry);
  if (expiry && !expiry.ok) {
    return { order: Number.POSITIVE_INFINITY, invalid: true };
  }
  return { order: expiry ? expiry.ms : Number.POSITIVE_INFINITY, invalid: false };
}

function quotaEvidenceDeny(requestedModel, code, quota_model = null) {
  return {
    allow: false, code, quota_scope: QUOTA_SCOPE_SHARED,
    requested_model: requestedModel || null,
    quota_model, requested_group: providerGroupOf(requestedModel)
  };
}

function quotaGroupEntryValid(entry) {
  return entry.status === 'EXHAUSTED' && entry.failure_category === 'QUOTA_EXHAUSTED' &&
    entry.overage_policy === 'DENY_PAID_OVERAGE';
}

function quotaGroupScopeValid(entry) {
  if (entry.scope === QUOTA_SCOPE_SHARED && entry.model_group === QUOTA_SCOPE_SHARED) return true;
  return entry.scope === QUOTA_SCOPE_PROVIDER_GROUP &&
    typeof entry.model === 'string' &&
    providerGroupOf(entry.model) !== QUOTA_SCOPE_SHARED &&
    entry.model_group === providerGroupOf(entry.model);
}

/**
 * Evaluate one legacy (single-record) or versioned (multi-group) quota status.
 *
 * Scope rules (conservative by default):
 *   - A proven QUOTA_EXHAUSTED + DENY_PAID_OVERAGE record with missing or
 *     invalid scope (or a contradictory/unknown group) blocks every provider,
 *     even when `model` is allowlisted and known.
 *   - Only a positively expired evidence entry may be ignored; unknown,
 *     invalid, or contradictory expiry fails closed.
 *   - v2 and multi-group records persist independent provider-group exhaustion
 *     evidence; an unexpired other group remains blocked.
 */
function quotaScopeAllows(requestedModel, quotaStatus, { now = () => new Date() } = {}) {
  const requestedGroup = providerGroupOf(requestedModel);
  const deny = quotaEvidenceDeny.bind(null, requestedModel);

  const noActive = quotaStatus && quotaStatus.schema_version === QUOTA_EVIDENCE_SCHEMA &&
    quotaStatus.executor === EXECUTOR_ID &&
    ((quotaStatus.status === 'NO_ACTIVE_EXHAUSTION' && quotaStatus.overage_policy === 'DENY_PAID_OVERAGE') ||
     (quotaStatus.status === 'ACTIVE' && quotaStatus.overage_policy === null &&
      quotaStatus.error_code === null && quotaStatus.sanitized_message === '')) &&
    quotaStatus.failure_category === null &&
    quotaStatus.scope === QUOTA_SCOPE_PROVIDER_GROUP && quotaStatus.model_group === null &&
    quotaStatus.model === null && Array.isArray(quotaStatus.groups) && quotaStatus.groups.length === 0;
  if (quotaStatus == null || noActive) {
    return { allow: true, code: 'NO_PROVEN_QUOTA_EXHAUSTION', quota_scope: null,
      requested_model: requestedModel || null, quota_model: null,
      quota_group: null, requested_group: requestedGroup };
  }
  if (typeof quotaStatus !== 'object' || Array.isArray(quotaStatus) ||
      quotaStatus.status !== 'EXHAUSTED' || quotaStatus.failure_category !== 'QUOTA_EXHAUSTED' ||
      quotaStatus.overage_policy !== 'DENY_PAID_OVERAGE') {
    return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
  }

  const nowMs = parseFiniteEpochMs(typeof now === 'function' ? now() : now);
  if (nowMs === null) return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);

  if (quotaStatus.schema_version === QUOTA_EVIDENCE_SCHEMA && Array.isArray(quotaStatus.groups)) {
    // In v2, `groups` is the sole authority; top-level scope/model are advisory
    // provenance and must never shortcut or override group evaluation. Reject
    // only contradictory advisory scope (shared scope with no shared evidence).
    const groups = quotaStatus.groups;
    if (quotaStatus.scope !== QUOTA_SCOPE_PROVIDER_GROUP &&
        quotaStatus.scope !== QUOTA_SCOPE_SHARED) {
      return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
    }
    if (quotaStatus.scope === QUOTA_SCOPE_SHARED &&
        !groups.some((entry) => entry && typeof entry === 'object' &&
          entry.model_group === QUOTA_SCOPE_SHARED)) {
      return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
    }
    if (!groups.length) return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
    for (const entry of groups) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
      }
      if (!quotaGroupEntryValid(entry) || !quotaGroupScopeValid(entry) ||
          entry.expires_at_invalid === true) {
        return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', entry.model || quotaStatus.model || null);
      }
      const expiry = quotaEvidenceExpiryMs(entry);
      if (expiry && !expiry.ok) {
        return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', entry.model || quotaStatus.model || null);
      }
      if (expiry && expiry.ms <= nowMs) continue;
      if (entry.scope === QUOTA_SCOPE_SHARED || requestedGroup === QUOTA_SCOPE_SHARED) {
        return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', entry.model || quotaStatus.model || null);
      }
      if (providerGroupOf(entry.model) === requestedGroup) {
        return {
          allow: false, code: 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP',
          quota_scope: QUOTA_SCOPE_PROVIDER_GROUP,
          requested_model: requestedModel, quota_model: entry.model,
          quota_group: providerGroupOf(entry.model), requested_group: requestedGroup,
          expires_at: entry.expires_at ?? entry.reset_at ?? entry.reset_time ?? null
        };
      }
    }
    return {
      allow: true, code: 'QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED',
      quota_scope: QUOTA_SCOPE_PROVIDER_GROUP,
      requested_model: requestedModel, quota_model: null,
      quota_group: null, requested_group: requestedGroup
    };
  }

  // Legacy single-record compatibility requires valid scope and a matching
  // provider group; exhausted evidence with missing/invalid scope is never
  // promoted into an independent group allowance.
  if (quotaStatus.schema_version === 1 && quotaStatus.scope === undefined &&
      quotaStatus.model_group === undefined) {
    const expiry = quotaLegacyCountdownExpiryMs(quotaStatus);
    if (expiry?.ok && expiry.ms <= nowMs) {
      return { allow: true, code: 'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION',
        quota_scope: QUOTA_SCOPE_SHARED, requested_model: requestedModel,
        quota_model: quotaStatus.model || null, quota_group: QUOTA_SCOPE_SHARED,
        requested_group: requestedGroup, expires_at: new Date(expiry.ms).toISOString() };
    }
    return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
  }
  if (quotaStatus.scope !== QUOTA_SCOPE_PROVIDER_GROUP ||
      !quotaStatus.model ||
      providerGroupOf(quotaStatus.model) === QUOTA_SCOPE_SHARED ||
      requestedGroup === QUOTA_SCOPE_SHARED ||
      quotaStatus.model_group !== providerGroupOf(quotaStatus.model)) {
    return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model || null);
  }
  const expiry = quotaEvidenceExpiryMs(quotaStatus);
  if (expiry && !expiry.ok) {
    return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model);
  }
  if (expiry && !quotaLegacyEvidenceConsistent(quotaStatus)) {
    return deny('QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', quotaStatus.model);
  }
  if (expiry && expiry.ms <= nowMs) {
    return { allow: true, code: 'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION',
      quota_scope: QUOTA_SCOPE_PROVIDER_GROUP,
      requested_model: requestedModel, quota_model: quotaStatus.model,
      quota_group: providerGroupOf(quotaStatus.model), requested_group: requestedGroup,
      expires_at: quotaStatus.expires_at ?? quotaStatus.reset_at ?? quotaStatus.reset_time ?? null };
  }
  const quotaGroup = providerGroupOf(quotaStatus.model);
  if (quotaGroup === requestedGroup) {
    return {
      allow: false,
      code: 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP',
      quota_scope: QUOTA_SCOPE_PROVIDER_GROUP,
      requested_model: requestedModel,
      quota_model: quotaStatus.model,
      quota_group: quotaGroup,
      requested_group: requestedGroup,
      ...(expiry ? { expires_at: quotaStatus.expires_at ?? quotaStatus.reset_at ?? quotaStatus.reset_time ?? null } : {})
    };
  }
  return {
    allow: true,
    code: 'QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED',
    quota_scope: QUOTA_SCOPE_PROVIDER_GROUP,
    requested_model: requestedModel,
    quota_model: quotaStatus.model,
    quota_group: quotaGroup,
    requested_group: requestedGroup
  };
}

const NETWORK_PATTERNS = [
  /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ENOTFOUND|ECONNABORTED|ERR_NETWORK)\b/i,
  /\bsocket\s+hang\s+up\b/i,
  /\b(?:TLS|SSL|certificate|proxy)\b.*(?:error|fail|handshake)/i,
  /\bHTTP\s*(?:502|503|504)\b|\b(?:502|503|504)\s+(?:Bad\s+Gateway|Service\s+Unavailable|Gateway\s+Timeout)\b/i
];

const AUTH_PATTERNS = [
  /\b(?:UNAUTHENTICATED|AUTH_REQUIRED|LOGIN_REQUIRED|TOKEN_EXPIRED|INVALID_CREDENTIALS)\b/i,
  /\b(?:not\s+authenticated|please\s+log\s*in|authentication\s+failed|invalid\s+api\s+key)\b/i,
  /\bHTTP\s*(?:401|403)\b/i
];

const MODEL_PATTERNS = [
  /\b(?:MODEL_NOT_FOUND|MODEL_UNAVAILABLE|UNSUPPORTED_MODEL|INVALID_MODEL|CONTEXT_LENGTH_EXCEEDED|CONTENT_FILTER)\b/i,
  /\b(?:model\s+not\s+found|unknown\s+model|unsupported\s+model|context\s+length\s+exceeded)\b/i,
  /\bHTTP\s*(?:400|404)\b.*\bmodel\b/i
];

const ALLOWED_USAGE_KEYS = Object.freeze([
  'input_tokens',
  'output_tokens',
  'thinking_tokens',
  'cache_read_tokens',
  'total_tokens',
  'cached_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
  'duration_ms'
]);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
}

function isValidUuid(value) {
  return typeof value === 'string' && UUID.test(value);
}

function isValidLocalInvocationId(value) {
  return typeof value === 'string' && LOCAL_INVOCATION_ID.test(value);
}

function newLocalInvocationId() {
  return 'agy_inv_' + crypto.randomUUID();
}

function redactSecrets(value, maxLen = 400) {
  return String(value || '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(api[_-]?key|password|secret|access[_-]?token)\b(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const MAX_VISIBLE_RESPONSE_EVENT_CHARS = 8000;
const MAX_VISIBLE_STREAM_CHARS = 65536;

function redactVisibleText(value) {
  return String(value)
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(api[_-]?key|password|secret|access[_-]?token)\b(\s*[:=]\s*)([^\s,;]+)/gi, '$1$2[REDACTED]');
}

function sanitizeVisibleResponse(value, maxLen = MAX_VISIBLE_RESPONSE_EVENT_CHARS) {
  if (typeof value !== 'string') {
    return { text: null, truncated: false, redacted: false };
  }
  const redacted = redactVisibleText(value);
  const truncated = redacted.length > maxLen;
  return {
    text: truncated ? redacted.slice(0, maxLen) : redacted,
    truncated,
    redacted: redacted !== value
  };
}

/**
 * Produce a bounded, secret-redacted head/tail diagnostic excerpt for visible
 * responses that exceeded disk projection caps or failed terminal validation.
 * Never carries private reasoning and must never be promoted to a complete
 * deliverable or token-verified terminal output.
 */
function sanitizeVisibleExcerpt(value, { headChars = 4000, tailChars = 4000 } = {}) {
  if (typeof value !== 'string') {
    return { head: null, tail: null, truncated: false, original_chars: 0 };
  }
  const safeHead = Number.isInteger(headChars) && headChars >= 0 ? headChars : 4000;
  const safeTail = Number.isInteger(tailChars) && tailChars >= 0 ? tailChars : 4000;
  const redacted = redactVisibleText(value);
  if (redacted.length <= safeHead + safeTail) {
    return { head: redacted, tail: null, truncated: false, original_chars: redacted.length };
  }
  return {
    head: safeHead > 0 ? redacted.slice(0, safeHead) : '',
    tail: safeTail > 0 ? redacted.slice(-safeTail) : '',
    truncated: true,
    original_chars: redacted.length
  };
}

function stripPrivateReasoning(value, depth = 0) {
  if (depth > 16 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value, 4096);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (item && typeof item === 'object' && typeof item.type === 'string' && REASONING_BLOCK_TYPE_RE.test(item.type)) {
        continue;
      }
      out.push(stripPrivateReasoning(item, depth + 1));
    }
    return out;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REASONING_KEY_RE.test(k)) continue;
    out[k] = stripPrivateReasoning(v, depth + 1);
  }
  return out;
}

/**
 * Map an existing `model_profile` to the verified Antigravity CLI model & effort.
 * Fails closed on any unsupported model, reasoning effort, context, or fast flag.
 */
function resolveAgyProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('AGY_MODEL_PROFILE_UNSUPPORTED');
  }
  if (Object.keys(profile).sort().join(',') !== 'context,fast,model,reasoning' ||
      profile.context !== 'default' || profile.fast !== false) {
    throw new Error('AGY_MODEL_PROFILE_UNSUPPORTED');
  }
  const ids = {
    'Gemini 4 Neon': { High: 'gemini-4-neon-high', Low: 'gemini-4-neon-low' },
    'Gemini Helium': { High: 'gemini-helium-high', Medium: 'gemini-helium-medium' },
    'Gemini Hydrogen': { High: 'gemini-4-hydrogen-high' },
    'Claude Opus 5.5': { Medium: 'claude-opus-5-5-medium' },
    'Claude Sonnet 5.5': { Medium: 'claude-sonnet-5-5-medium' }
  };
  const id = Object.hasOwn(ids, profile.model) && Object.hasOwn(ids[profile.model], profile.reasoning)
    ? ids[profile.model][profile.reasoning] : null;
  if (id) return ALLOWED_MODELS[id];
  throw new Error('AGY_MODEL_PROFILE_UNSUPPORTED');
}

function scanSecretPatterns(text) {
  if (typeof text !== 'string') {
    return { ok: false, code: 'AGY_PROMPT_EMPTY' };
  }
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      return { ok: false, code: 'AGY_PROMPT_SECRET_REJECTED_NO_SEND' };
    }
  }
  return { ok: true, code: 'OK' };
}

function scanPromptSecrets(prompt, maxChars = MAX_PROMPT_CHARS) {
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return { ok: false, code: 'AGY_PROMPT_EMPTY' };
  }
  if (prompt.length > maxChars) {
    return { ok: false, code: 'AGY_PROMPT_EXCEEDS_BOUND' };
  }
  return scanSecretPatterns(prompt);
}

function hasOptInInheritancePromptBlock(prompt) {
  if (typeof prompt !== 'string') return false;
  const startMarker = '--- RUN ARTIFACT INHERITANCE (OPT-IN NEW SESSION) ---';
  const endMarker = '\n--- END RUN ARTIFACT INHERITANCE ---';
  const start = prompt.indexOf(startMarker);
  if (start < 0) return false;
  const end = prompt.indexOf(endMarker, start + startMarker.length);
  if (end < 0) return false;
  const block = prompt.slice(start, end + endMarker.length);
  return /\nContract SHA-256: [A-F0-9]{64}\n/.test(block) &&
    /\nSource Run: task_token=[A-Z0-9_]{12,110} /.test(block) &&
    /\nRemaining Write Scope ONLY: \[/.test(block) &&
    /\nRemaining Items to Complete:\n/.test(block);
}

function isOptInInheritedEnvelope(manifest, envelope) {
  const inh = envelope?.run_artifact_inheritance;
  if (!inh || typeof inh !== 'object' || Array.isArray(inh)) return false;
  if (manifest?.run_artifact_inheritance !== undefined &&
      manifest.run_artifact_inheritance?.opt_in !== true) return false;
  if (inh.schema_version !== 1 || inh.opt_in !== true || inh.require_new_session !== true) return false;
  if (!TOKEN.test(inh.source_task_token || '') || inh.source_task_token === envelope.task_token) return false;
  if (!Array.isArray(inh.source_evidence) || inh.source_evidence.length === 0) return false;
  if (!Array.isArray(inh.remaining_items) || inh.remaining_items.length === 0) return false;
  return hasOptInInheritancePromptBlock(envelope.prompt);
}

function isAgyDirectAgent(task) {
  return Boolean(task && task.executor === EXECUTOR_ID && task.mode === 'Agent');
}

function validateDirectAgentWriteScope(writeScope) {
  const issues = validateScope({ kind: 'files', files: writeScope }, { mode: 'ALLOW' });
  if (Array.isArray(writeScope)) {
    const lower = writeScope.map((p) => String(p).toLowerCase());
    if (new Set(lower).size !== lower.length) issues.push('DUPLICATE_WRITE_SCOPE');
  }
  return issues.length ? ['AGY_DIRECT_AGENT_WRITE_SCOPE_INVALID'] : [];
}

/**
 * Build verified Antigravity CLI argv without shell interpolation.
 * Does not assume stdin unless caller explicitly selects `'stdin'`.
 */
function buildAgyArgs({
  phase,
  model,
  effort,
  conversationId = null,
  prompt,
  promptDelivery = DEFAULT_PROMPT_DELIVERY,
  inheritedPrompt = null
} = {}) {
  const mode = (phase === 'build' || phase === 'agent') ? 'accept-edits' : phase === 'plan' ? 'plan' : null;
  if (!mode) throw new Error('AGY_PHASE_INVALID');
  const spec = ALLOWED_MODELS[model];
  if (!spec) throw new Error('AGY_MODEL_UNSUPPORTED');
  if (effort !== spec.effort) throw new Error('AGY_MODEL_EFFORT_MISMATCH');
  if (phase === 'build') {
    if (!isValidUuid(conversationId)) throw new Error('AGY_BUILD_CONVERSATION_ID_REQUIRED');
  } else if (conversationId !== null && conversationId !== undefined) {
    throw new Error(phase === 'plan'
      ? 'AGY_PLAN_MUST_START_NEW_CONVERSATION'
      : 'AGY_AGENT_MUST_START_NEW_CONVERSATION');
  }
  if (promptDelivery === 'stdin') {
    throw new Error('AGY_STDIN_DELIVERY_UNVERIFIED');
  }
  if (!PROMPT_DELIVERY_MODES.includes(promptDelivery)) {
    throw new Error('AGY_PROMPT_DELIVERY_INVALID');
  }
  const useInheritedBound = phase !== 'build' && inheritedPrompt !== false &&
    (inheritedPrompt === true || hasOptInInheritancePromptBlock(prompt));
  const maxPromptChars = phase === 'build'
    ? MAX_BUILD_PROMPT_CHARS
    : useInheritedBound ? MAX_INHERITED_PROMPT_CHARS : MAX_PROMPT_CHARS;
  const secretCheck = scanPromptSecrets(prompt, maxPromptChars);
  if (!secretCheck.ok) throw new Error(secretCheck.code);

  const args = [
    '--mode', mode,
    ...buildAgyModelArgs(spec)
  ];
  if (phase === 'build') {
    args.push('--conversation', conversationId);
  }
  args.push('--output-format', 'stream-json', '--print', prompt);
  if (windowsCommandLineUpperBound(args) > WINDOWS_COMMAND_LINE_MAX) {
    throw new Error(phase === 'build'
      ? 'AGY_BUILD_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND'
      : 'AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND');
  }
  return {
    args,
    mode,
    model: spec.model,
    effort: spec.effort,
    prompt_delivery: promptDelivery,
    stdin_payload: null,
    prompt_sha256: sha256(prompt),
    prompt_chars: prompt.length
  };
}

// Only project a complete, lexical workspace-relative path. Do not truncate a
// path into a different identity or expose an external/secret-bearing value.
function inspectTargetPath(rawPath, workspace) {
  const result = (path, evidence) => ({ target_path_rel: path, target_path_evidence: evidence });
  if (rawPath === null || rawPath === undefined || rawPath === '') return result(null, 'NOT_PROVIDED');
  if (typeof rawPath !== 'string' || rawPath.length > 4096 ||
      rawPath !== rawPath.trim() || /[\x00-\x1f\x7f]/.test(rawPath))
    return result(null, 'INVALID_REDACTED');
  const slash = s => s.split(String.fromCharCode(92)).join('/');
  const candidate = slash(rawPath);
  if (candidate.split('/').some(part => part === '.' || part === '..'))
    return result(null, 'INVALID_REDACTED');
  const absolute = /^[a-z]:\//i.test(candidate) || candidate.startsWith('/');
  let relative = candidate;
  if (absolute) {
    const root = typeof workspace === 'string' ? slash(workspace).replace(/\/+$/, '') : '';
    const windows = /^[a-z]:/i.test(candidate);
    const compare = s => windows ? s.toLowerCase() : s;
    if (!root || !compare(candidate).startsWith(compare(root + '/')))
      return result('[EXTERNAL_PATH]', 'EXTERNAL_REDACTED');
    relative = candidate.slice(root.length + 1);
  }
  if (!relative || relative.length > 190 || /[<>:"|?*]/.test(relative) ||
      relative.split('/').some(part => !part) || redactVisibleText(relative) !== relative)
    return result(null, 'INVALID_REDACTED');
  return result(relative, workspace ? 'WORKSPACE_RELATIVE' : 'RELATIVE_UNVERIFIED');
}

function sanitizeUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
    return { usage_observed: false, usage: null };
  }
  const clean = {};
  let count = 0;
  for (const key of ALLOWED_USAGE_KEYS) {
    if (typeof rawUsage[key] === 'number' && Number.isFinite(rawUsage[key]) && rawUsage[key] >= 0) {
      clean[key] = rawUsage[key];
      count++;
    }
  }
  if (count === 0) return { usage_observed: false, usage: null };
  return { usage_observed: true, usage: clean };
}

// Provider identifiers are untrusted and may contain credentials.
const SAFE_STEP_ERROR_IDENTIFIERS = new Set([
  'RESOURCE_EXHAUSTED', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'UNAVAILABLE',
  'DEADLINE_EXCEEDED', 'NOT_FOUND', 'INVALID_ARGUMENT', 'FAILED_PRECONDITION',
  'CANCELLED', 'INTERNAL', 'HTTP_401', 'HTTP_403', 'HTTP_429', 'HTTP_500', 'HTTP_503'
]);
const GENERIC_STEP_ERROR_IDENT_RE = /^(?:error|err|fail|failed|failure|unknown|tool_error)$/i;

function safeStepErrorIdent(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const normalized = trimmed.toUpperCase();
  return SAFE_STEP_ERROR_IDENTIFIERS.has(normalized) ? normalized : null;
}

/**
 * Extract only strictly allowlisted, non-sensitive error metadata for failed
 * `step_update` events. Never reads tool arguments, file contents, private
 * reasoning, or free-form error text; falls back to `UNKNOWN` when the
 * provider omits a provable structured reason.
 */
function extractSafeStepToolError(stepObj, stepType, isError) {
  if (!isError) return null;
  const errorStage = /^(?:tool|tool_call)$/i.test(stepType || '')
    ? 'TOOL_EXECUTION'
    : /^agent_response$/i.test(stepType || '')
      ? 'RESPONSE_STREAM'
      : (stepType ? 'STEP_' + stepType.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 32) : 'UNKNOWN');
  const rawErr = (stepObj.tool_info && typeof stepObj.tool_info === 'object' && !Array.isArray(stepObj.tool_info)
    ? stepObj.tool_info.error
    : null) ?? stepObj.error ?? null;
  let errorType = null;
  let errorCode = null;
  if (rawErr && typeof rawErr === 'object' && !Array.isArray(rawErr)) {
    errorType = safeStepErrorIdent(rawErr.type);
    errorCode = safeStepErrorIdent(rawErr.code);
  }
  const genericReasonPresent = rawErr && typeof rawErr === 'object' &&
    [rawErr.type, rawErr.code].some(v => typeof v === 'string' && GENERIC_STEP_ERROR_IDENT_RE.test(v.trim()));
  const providerReasonPresent = Boolean(errorType || errorCode || genericReasonPresent);
  let errorClassification = 'UNKNOWN';
  if (providerReasonPresent) {
    const known = errorCode === 'PERMISSION_DENIED' || errorType === 'PERMISSION_DENIED'
      ? 'PERMISSION_DENIED' : classifyErrorText(errorCode || '', errorType || '');
    if (known !== 'UNKNOWN_OUTCOME') {
      errorClassification = known;
    } else if ((errorCode && !GENERIC_STEP_ERROR_IDENT_RE.test(errorCode)) ||
        (errorType && !GENERIC_STEP_ERROR_IDENT_RE.test(errorType))) {
      errorClassification = 'PROVIDER_REPORTED';
    }
  }
  return {
    error_stage: errorStage,
    error_type: errorType,
    error_code: errorCode,
    error_classification: errorClassification,
    provider_reason_present: providerReasonPresent
  };
}

/**
 * Parse one `stream-json` line into a strictly allowlisted, reasoning-free record.
 * Grounded in observed AGY CLI events: `init`, `step_update`, `result`, `error`.
 */
function parseStreamJsonLine(line, { workspace = null, seq = 0, nowIso = () => new Date().toISOString() } = {}) {
  if (typeof line !== 'string') return null;
  const trimmed = line.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_EVENT_LINE_BYTES) {
    return {
      type: 'error',
      timestamp: nowIso(),
      error_code: 'AGY_STREAM_LINE_TOO_LARGE',
      failure_category: 'CLI_LOCAL_ERROR',
      sanitized_message: 'stream-json line exceeded bounded limit'
    };
  }
  let raw;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const ts = typeof raw.timestamp === 'string' && Number.isFinite(Date.parse(raw.timestamp))
    ? raw.timestamp
    : nowIso();
  const type = String(raw.event || raw.type || '').trim();

  if (type === 'init') {
    const initObj = raw.init && typeof raw.init === 'object' && !Array.isArray(raw.init) ? raw.init : raw;
    const convRaw = raw.conversation_id ?? initObj.conversation_id;
    const conv = typeof convRaw === 'string' && convRaw.trim() ? convRaw.trim() : null;
    const modelRaw = initObj.model ?? raw.model;
    const observedModel = typeof modelRaw === 'string' && modelRaw.trim() ? modelRaw.trim() : null;
    const verRaw = initObj.cli_version ?? raw.cli_version;
    const cliVersion = typeof verRaw === 'string' && verRaw.trim() ? verRaw.trim().slice(0, 64) : null;
    return {
      type: 'init',
      timestamp: ts,
      conversation_id: conv,
      model: observedModel,
      cli_version: cliVersion
    };
  }

  if (type === 'step_update') {
    const stepObj = raw.step_update && typeof raw.step_update === 'object' && !Array.isArray(raw.step_update) ? raw.step_update : raw;
    const convRaw = stepObj.conversation_id ?? raw.conversation_id;
    const conv = typeof convRaw === 'string' && convRaw.trim() ? convRaw.trim() : null;
    const stepIndex = Number.isInteger(stepObj.step_index) ? stepObj.step_index : null;
    const stepType = typeof stepObj.step_type === 'string' && stepObj.step_type.trim()
      ? stepObj.step_type.trim().slice(0, 64)
      : null;
    const toolName = typeof stepObj.tool_name === 'string' && stepObj.tool_name.trim()
      ? stepObj.tool_name.trim().slice(0, 80)
      : null;
    const state = typeof stepObj.state === 'string' && stepObj.state.trim()
      ? stepObj.state.trim().slice(0, 64)
      : null;
    const targetPath = inspectTargetPath(stepObj.target_path ?? stepObj.path ?? stepObj.file_path ?? null, workspace);
    const isError = stepObj.is_error === true || Boolean(stepObj.tool_info?.error) || /fail|error/i.test(state || '');
    const safeToolError = extractSafeStepToolError(stepObj, stepType, isError);
    // Only the documented visible response field is eligible. Never project
    // other step payloads, tool arguments, or reasoning fields.
    const delta = /^agent_response$/i.test(stepType || '') && typeof stepObj.text_delta === 'string'
      ? stepObj.text_delta : null;
    return {
      type: 'step_update',
      seq,
      timestamp: ts,
      conversation_id: conv,
      step_index: stepIndex,
      step_type: stepType,
      tool_name: toolName,
      state,
      ...targetPath,
      is_error: isError,
      ...(safeToolError || {}),
      _visible_delta: delta === null ? null : delta.slice(0, MAX_VISIBLE_STREAM_CHARS),
      visible_delta_truncated: delta !== null && delta.length > MAX_VISIBLE_STREAM_CHARS
    };
  }

  if (type === 'result') {
    const resObj = raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result) ? raw.result : raw;
    const convRaw = resObj.conversation_id ?? raw.conversation_id;
    const conv = typeof convRaw === 'string' && convRaw.trim() ? convRaw.trim() : null;
    const status = typeof resObj.status === 'string' && resObj.status.trim()
      ? resObj.status.trim().slice(0, 64)
      : (resObj.is_error === true ? 'ERROR' : 'UNKNOWN');
    const isSuccess = resObj.is_error !== true && /^success$/i.test(status);
    const responseText = typeof resObj.response === 'string' ? resObj.response : null;
    const computedSha = responseText !== null ? sha256(responseText) : null;
    const computedChars = responseText !== null ? responseText.length : 0;
    const providerLengthMismatch = Number.isInteger(resObj.response_chars) && responseText !== null &&
      resObj.response_chars !== computedChars;
    const providerDigestMismatch = typeof resObj.response_sha256 === 'string' && responseText !== null &&
      resObj.response_sha256.trim().toUpperCase() !== computedSha;
    const durationSeconds = typeof resObj.duration_seconds === 'number' && Number.isFinite(resObj.duration_seconds)
      ? resObj.duration_seconds
      : null;
    const numTurns = Number.isInteger(resObj.num_turns) ? resObj.num_turns : null;
    const providerGen = typeof resObj.generation_id === 'string' && resObj.generation_id.trim()
      ? resObj.generation_id.trim().slice(0, 120)
      : (typeof resObj.provider_generation_id === 'string' && resObj.provider_generation_id.trim()
        ? resObj.provider_generation_id.trim().slice(0, 120)
        : null);
    const { usage_observed, usage } = sanitizeUsage(resObj.usage);
    const errMsg = resObj.error ? redactSecrets(typeof resObj.error === 'string' ? resObj.error : JSON.stringify(stripPrivateReasoning(resObj.error)), 400) : null;
    const visibleProjection = sanitizeVisibleResponse(responseText);
    return {
      type: 'result',
      timestamp: ts,
      conversation_id: conv,
      status,
      is_error: !isSuccess,
      provider_generation_id: providerGen,
      duration_seconds: durationSeconds,
      num_turns: numTurns,
      response_sha256: computedSha,
      response_chars: computedChars,
      ...(providerLengthMismatch ? { provider_length_mismatch: true } : {}),
      ...(providerDigestMismatch ? { provider_digest_mismatch: true } : {}),
      visible_response_sanitized: visibleProjection.text,
      visible_response_truncated: visibleProjection.truncated,
      usage_observed,
      usage,
      error_message: errMsg,
      _visible_response: responseText
    };
  }

  if (type === 'error') {
    const errObj = raw.error && typeof raw.error === 'object' && !Array.isArray(raw.error) ? raw.error : raw;
    const rawCode = typeof errObj.code === 'string' && errObj.code.trim()
      ? errObj.code.trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)
      : null;
    const msg = redactSecrets(errObj.message || (typeof raw.error === 'string' ? raw.error : '') || 'AGY_CLI_ERROR', 400);
    const category = classifyErrorText(msg, rawCode);
    return {
      type: 'error',
      timestamp: ts,
      error_code: rawCode || category,
      failure_category: category,
      sanitized_message: msg
    };
  }

  return null;
}

function classifyErrorText(text, code = null) {
  const combined = [code || '', text || ''].join(' ');
  if (QUOTA_PATTERNS.some((re) => re.test(combined))) return 'QUOTA_EXHAUSTED';
  if (AUTH_PATTERNS.some((re) => re.test(combined))) return 'AUTH_ERROR';
  if (NETWORK_PATTERNS.some((re) => re.test(combined))) return 'NETWORK_ERROR';
  if (MODEL_PATTERNS.some((re) => re.test(combined))) return 'MODEL_ERROR';
  return 'UNKNOWN_OUTCOME';
}

function reduceStreamEvents(parsedEvents, {
  requestedModel,
  taskToken,
  planToken = null,
  phase = 'plan'
} = {}) {
  let conversationId = null;
  let conversationMismatch = false;
  let observedModel = null;
  let cliVersion = null;
  let providerGenerationId = null;
  let resultStatus = null;
  let resultIsError = false;
  let durationSeconds = null;
  let numTurns = null;
  let visibleResponse = null;
  let visibleResponseTruncated = false;
  let responseSha256 = null;
  let responseChars = 0;
  let usageObserved = false;
  let usage = null;
  const stepUpdates = [];
  const errors = [];
  const responseSteps = new Map();
  const streamInvalidReasons = new Set();
  let streamChars = 0;
  let streamInvalid = false;
  let lastToolIndex = -1;
  let resultCount = 0;
  let initialized = false;
  let visibleSource = 'result';
  let providerResponseMismatch = false;

  for (const ev of parsedEvents || []) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'init') {
      if (initialized) { streamInvalid = true; streamInvalidReasons.add('DUPLICATE_INIT'); }
      initialized = true;
      if (ev.conversation_id) {
        if (!conversationId) conversationId = ev.conversation_id;
        else if (conversationId !== ev.conversation_id) {
          conversationMismatch = true;
          streamInvalidReasons.add('CONVERSATION_MISMATCH');
        }
      }
      if (ev.model && !observedModel) observedModel = ev.model;
      if (ev.cli_version && !cliVersion) cliVersion = ev.cli_version;
    } else if (ev.type === 'step_update') {
      if (resultCount) { streamInvalid = true; streamInvalidReasons.add('STEP_AFTER_RESULT'); }
      if (/^(?:tool|tool_call)$/i.test(ev.step_type || '')) {
        if (!Number.isInteger(ev.step_index)) {
          streamInvalid = true;
          streamInvalidReasons.add('TOOL_STEP_INDEX_INVALID');
        } else {
          lastToolIndex = Math.max(lastToolIndex, ev.step_index);
        }
      }
      if (/^agent_response$/i.test(ev.step_type || '')) {
        if (!conversationId || ev.conversation_id !== conversationId || !Number.isInteger(ev.step_index) ||
            !/^(?:ACTIVE|DONE)$/i.test(ev.state || '') || ev.visible_delta_truncated) {
          streamInvalid = true;
          streamInvalidReasons.add(ev.visible_delta_truncated ? 'OVERSIZED_VISIBLE_DELTA' : 'AGENT_RESPONSE_STEP_INVALID');
        } else {
          const step = responseSteps.get(ev.step_index) || { text: '', done: false };
          if (step.done) {
            streamInvalid = true;
            streamInvalidReasons.add('AGENT_RESPONSE_DUPLICATE_DONE');
          }
          const delta = ev._visible_delta || '';
          streamChars += delta.length;
          if (streamChars > MAX_VISIBLE_STREAM_CHARS) {
            streamInvalid = true;
            streamInvalidReasons.add('OVERSIZED_VISIBLE_STREAM');
          } else {
            step.text += delta;
          }
          step.done = /^DONE$/i.test(ev.state || '');
          responseSteps.set(ev.step_index, step);
        }
      }
      if (ev.conversation_id && conversationId && ev.conversation_id !== conversationId) {
        conversationMismatch = true;
        streamInvalidReasons.add('CONVERSATION_MISMATCH');
      }
      stepUpdates.push({
        seq: ev.seq,
        timestamp: ev.timestamp,
        step_index: ev.step_index ?? null,
        step_type: ev.step_type ?? null,
        tool_name: ev.tool_name,
        state: ev.state,
        target_path_rel: ev.target_path_rel,
        target_path_evidence: ev.target_path_evidence ?? 'LEGACY_UNKNOWN',
        is_error: ev.is_error === true,
        ...(ev.is_error === true ? {
          error_stage: ev.error_stage ?? 'UNKNOWN',
          error_type: ev.error_type ?? null,
          error_code: ev.error_code ?? null,
          error_classification: ev.error_classification ?? 'UNKNOWN',
          provider_reason_present: ev.provider_reason_present === true
        } : {})
      });
    } else if (ev.type === 'result') {
      resultCount++;
      if (resultCount > 1) { streamInvalid = true; streamInvalidReasons.add('MULTIPLE_RESULTS'); }
      if (ev.provider_length_mismatch || ev.provider_digest_mismatch) {
        providerResponseMismatch = true;
        streamInvalid = true;
        streamInvalidReasons.add('PROVIDER_RESPONSE_INTEGRITY_MISMATCH');
      }
      if (ev.conversation_id && conversationId && ev.conversation_id !== conversationId) {
        conversationMismatch = true;
        streamInvalidReasons.add('CONVERSATION_MISMATCH');
      } else if (ev.conversation_id && !conversationId) {
        conversationId = ev.conversation_id;
      }
      resultStatus = ev.status;
      resultIsError = ev.is_error === true;
      if (ev.duration_seconds !== undefined && ev.duration_seconds !== null) durationSeconds = ev.duration_seconds;
      if (ev.num_turns !== undefined && ev.num_turns !== null) numTurns = ev.num_turns;
      if (ev.provider_generation_id) providerGenerationId = ev.provider_generation_id;
      if (ev._visible_response !== undefined && ev._visible_response !== null) {
        visibleResponse = ev._visible_response;
        visibleResponseTruncated = ev.visible_response_truncated === true;
        responseSha256 = ev.response_sha256;
        responseChars = ev.response_chars;
      }
      if (ev.usage_observed) {
        usageObserved = true;
        usage = ev.usage;
      }
      if (ev.error_message) {
        errors.push({
          error_code: ev.status || 'RESULT_ERROR',
          failure_category: classifyErrorText(ev.error_message, ev.status),
          sanitized_message: ev.error_message
        });
      }
    } else if (ev.type === 'error') {
      errors.push({
        error_code: ev.error_code || 'AGY_ERROR',
        failure_category: ev.failure_category || 'UNKNOWN_OUTCOME',
        sanitized_message: ev.sanitized_message || ''
      });
    }
  }

  if (conversationMismatch) {
    resultIsError = true;
    streamInvalidReasons.add('CONVERSATION_MISMATCH');
    errors.push({
      error_code: 'AGY_STREAM_CONVERSATION_MISMATCH',
      failure_category: 'UNKNOWN_OUTCOME',
      sanitized_message: 'stream events reported conflicting conversation_id values'
    });
  }
  if (resultStatus === null) {
    resultIsError = true;
    streamInvalidReasons.add('MISSING_TERMINAL_RESULT');
  }

  if (responseSteps.size || streamInvalid) {
    const finalSteps = [...responseSteps.entries()].filter(([index]) => index > lastToolIndex);
    const finalStep = finalSteps.length === 1 ? finalSteps[0][1] : null;
    const anyToolError = stepUpdates.some((step) => step.is_error);
    if (!initialized) streamInvalidReasons.add('STREAM_INITIALIZATION_MISSING');
    if (anyToolError) streamInvalidReasons.add('TOOL_STEP_ERROR_WITH_STREAM_DELTAS');
    if (!finalStep || !finalStep.done) streamInvalidReasons.add('FINAL_RESPONSE_STEP_AMBIGUOUS');
    if (visibleResponse && finalStep?.text && visibleResponse !== finalStep.text) {
      streamInvalidReasons.add('RESULT_DELTA_CONFLICT');
    }
    if (!initialized || !conversationId || resultCount !== 1 || streamInvalid || anyToolError || errors.length ||
        !finalStep || !finalStep.done || (visibleResponse && finalStep.text && visibleResponse !== finalStep.text)) {
      resultIsError = true;
      errors.push({ error_code: 'AGY_VISIBLE_STREAM_AMBIGUOUS', failure_category: 'UNKNOWN_OUTCOME',
        sanitized_message: 'Visible response stream could not be bound uniquely to the terminal result' });
    } else if (!visibleResponse && finalStep.text) {
      visibleResponse = finalStep.text;
      responseSha256 = sha256(visibleResponse);
      responseChars = visibleResponse.length;
      visibleResponseTruncated = false;
      visibleSource = 'agent_response';
    }
  }

  const trimmedResponse = typeof visibleResponse === 'string' ? visibleResponse.trimEnd() : '';
  const lastLine = trimmedResponse ? trimmedResponse.split(/\r?\n/).at(-1).trim() : '';
  const terminalTokenPresent = Boolean(taskToken && typeof visibleResponse === 'string' && visibleResponse.includes('TASK_TOKEN: ' + taskToken));
  const terminalLastLineToken = Boolean(taskToken && lastLine === 'TASK_TOKEN: ' + taskToken);
  const planTokenLastLine = Boolean(planToken && lastLine === 'PLAN_TOKEN: ' + planToken);
  const modelVerified = Boolean(observedModel && requestedModel && observedModel === requestedModel);
  const responseLengthVerified = Boolean(
    typeof visibleResponse === 'string' &&
    visibleResponse.length === responseChars &&
    !providerResponseMismatch
  );
  const responseSha256Verified = Boolean(
    typeof visibleResponse === 'string' &&
    responseSha256 &&
    sha256(visibleResponse) === responseSha256 &&
    !providerResponseMismatch
  );
  const visibleResponseComplete = Boolean(
    responseLengthVerified &&
    responseSha256Verified &&
    !visibleResponseTruncated &&
    !streamInvalid
  );

  return {
    conversation_id: conversationMismatch ? null : conversationId,
    conversation_mismatch: conversationMismatch,
    provider_generation_id: providerGenerationId,
    cli_version: cliVersion,
    requested_model: requestedModel || null,
    observed_model: observedModel,
    model_verified: modelVerified,
    step_updates: stepUpdates,
    step_count: stepUpdates.length,
    result_status: resultStatus,
    result_is_error: resultIsError,
    duration_seconds: durationSeconds,
    num_turns: numTurns,
    visible_response: visibleResponse,
    visible_response_source: visibleSource,
    visible_response_truncated: visibleResponseTruncated,
    visible_response_complete: visibleResponseComplete,
    response_length_verified: responseLengthVerified,
    response_sha256_verified: responseSha256Verified,
    stream_anomaly_reasons: [...streamInvalidReasons].sort(),
    response_sha256: responseSha256,
    response_chars: responseChars,
    terminal_token_present: terminalTokenPresent,
    terminal_last_line_token: terminalLastLineToken,
    plan_token_last_line: phase === 'plan' ? planTokenLastLine : null,
    usage_observed: usageObserved,
    usage,
    errors
  };
}

/**
 * Pure diagnostic summary for AGY visible stream truncation or ambiguity.
 * Never exposes private reasoning and never promotes ambiguous runs to PASS.
 */
function summarizeStreamAnomaly(parsedEvents, reduced, {
  eventsTruncated = false,
  eventsDroppedCount = 0,
  firstTruncatedSeq = null
} = {}) {
  const steps = Array.isArray(reduced?.step_updates) ? reduced.step_updates : [];
  const errorSteps = steps.filter((s) => s && s.is_error === true);
  const toolErrorCount = errorSteps.length;
  const agentResponseStepCount = steps.filter((s) => s && /^agent_response$/i.test(s.step_type || '')).length;
  const resultCount = Array.isArray(parsedEvents)
    ? parsedEvents.filter((ev) => ev && ev.type === 'result').length
    : (reduced?.result_status !== null && reduced?.result_status !== undefined ? 1 : 0);
  const reasons = new Set(Array.isArray(reduced?.stream_anomaly_reasons) ? reduced.stream_anomaly_reasons : []);
  if (reduced?.visible_response_truncated === true) reasons.add('TRUNCATED_DISK_PROJECTION');
  if (eventsTruncated === true) reasons.add('TRUNCATED_EVENTS_FILE');
  if (toolErrorCount > 0 && !reasons.has('TOOL_STEP_ERROR_WITH_STREAM_DELTAS')) {
    reasons.add('TOOL_STEP_ERROR');
  }
  if (Array.isArray(reduced?.errors)) {
    for (const err of reduced.errors) {
      if (err && typeof err.error_code === 'string' && err.error_code.trim()) {
        reasons.add(err.error_code.trim());
      }
    }
  }
  const firstRaw = errorSteps[0] || null;
  const firstTarget = firstRaw && ['WORKSPACE_RELATIVE', 'RELATIVE_UNVERIFIED'].includes(firstRaw.target_path_evidence)
    ? inspectTargetPath(firstRaw.target_path_rel, null) : null;
  const firstToolError = firstRaw ? {
    seq: Number.isInteger(firstRaw.seq) ? firstRaw.seq : null,
    step_index: Number.isInteger(firstRaw.step_index) ? firstRaw.step_index : null,
    step_type: firstRaw.step_type ?? null,
    tool_name: firstRaw.tool_name ?? null,
    state: firstRaw.state ?? null,
    target_path_rel: firstTarget?.target_path_evidence === 'RELATIVE_UNVERIFIED'
      ? firstTarget.target_path_rel : null,
    target_path_evidence: firstRaw.target_path_evidence ?? 'LEGACY_UNKNOWN',
    error_stage: firstRaw.error_stage ?? 'UNKNOWN',
    error_type: firstRaw.error_type ?? null,
    error_code: firstRaw.error_code ?? null,
    error_classification: firstRaw.error_classification ?? 'UNKNOWN',
    provider_reason_present: firstRaw.provider_reason_present === true
  } : null;
  const repeatedToolCounts = {};
  const byClassification = {};
  for (const errStep of errorSteps) {
    const toolKey = typeof errStep.tool_name === 'string' && errStep.tool_name ? errStep.tool_name : 'UNKNOWN_TOOL';
    const classKey = typeof errStep.error_classification === 'string' && errStep.error_classification
      ? errStep.error_classification
      : 'UNKNOWN';
    repeatedToolCounts[toolKey] = (repeatedToolCounts[toolKey] || 0) + 1;
    byClassification[classKey] = (byClassification[classKey] || 0) + 1;
  }
  const terminalIncomplete = Boolean(
    reduced?.result_status === null ||
    reduced?.result_status === undefined ||
    !/^success$/i.test(String(reduced?.result_status || '')) ||
    reduced?.result_is_error === true ||
    reasons.has('MISSING_TERMINAL_RESULT') ||
    reasons.has('FINAL_RESPONSE_STEP_AMBIGUOUS')
  );
  const outcomeFlags = {
    conversation_mismatch: reduced?.conversation_mismatch === true,
    events_truncated: eventsTruncated === true,
    projection_truncated: reduced?.visible_response_truncated === true,
    tool_error: toolErrorCount > 0,
    terminal_incomplete: terminalIncomplete,
    response_integrity_ok: reduced?.response_length_verified === true && reduced?.response_sha256_verified === true
  };
  const outcomeClassification = outcomeFlags.conversation_mismatch
    ? 'CONVERSATION_MISMATCH'
    : outcomeFlags.events_truncated
      ? 'EVENTS_TRUNCATED'
      : outcomeFlags.tool_error
        ? 'TOOL_ERROR'
        : outcomeFlags.terminal_incomplete
          ? 'TERMINAL_INCOMPLETE'
          : outcomeFlags.projection_truncated
            ? 'PROJECTION_TRUNCATED'
            : 'SUCCESS';
  const streamAmbiguous = Boolean(
    reduced?.result_is_error === true ||
    reduced?.conversation_mismatch === true ||
    reduced?.visible_response_truncated === true ||
    eventsTruncated === true ||
    toolErrorCount > 0 ||
    reasons.size > 0
  );
  return {
    stream_ambiguous: streamAmbiguous,
    reason_codes: [...reasons].sort(),
    outcome_classification: outcomeClassification,
    outcome_flags: outcomeFlags,
    step_count: Number.isInteger(reduced?.step_count) ? reduced.step_count : steps.length,
    tool_error_count: toolErrorCount,
    first_tool_error: firstToolError,
    tool_error_summary: {
      total: toolErrorCount,
      repeated_tool_counts: repeatedToolCounts,
      by_classification: byClassification
    },
    agent_response_step_count: agentResponseStepCount,
    result_count: resultCount,
    result_status: reduced?.result_status ?? null,
    visible_response_source: reduced?.visible_response_source ?? 'result',
    visible_response_chars: typeof reduced?.visible_response === 'string' ? reduced.visible_response.length : 0,
    response_chars: Number.isInteger(reduced?.response_chars) ? reduced.response_chars : 0,
    disk_projection_truncated: reduced?.visible_response_truncated === true,
    events_truncated: eventsTruncated === true,
    events_dropped_count: Number.isInteger(eventsDroppedCount) && eventsDroppedCount >= 0 ? eventsDroppedCount : 0,
    first_truncated_seq: Number.isInteger(firstTruncatedSeq) ? firstTruncatedSeq : null,
    recoverable_from_local_evidence: !streamAmbiguous && reduced?.result_is_error === false && toolErrorCount === 0
  };
}

const READ_ONLY_RECOVERABLE_TOOL_NAMES = Object.freeze(new Set(['read_file']));
const EDIT_RECOVERABLE_TOOL_NAMES = Object.freeze(new Set(['edit_file']));
const ALLOWED_EDIT_RECOVERY_STREAM_TOOLS = Object.freeze(new Set(['read_file', 'edit_file', 'write_file']));
const EDIT_RECOVERY_KIND = 'EDIT_TOOL_ERROR_RECOVERY';
const EDIT_RECOVERY_STATUS = 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR_NO_RETRY';
const RECOVERABLE_INTERMEDIATE_STREAM_REASONS = Object.freeze(new Set([
  'AGY_VISIBLE_STREAM_AMBIGUOUS',
  'TOOL_STEP_ERROR_WITH_STREAM_DELTAS'
]));
const FORBIDDEN_RECOVERY_ERROR_TEXT_RE = /\b(?:permission|auto-denied|headless\s+mode\s+cannot\s+prompt|RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|UNAUTHENTICATED|AUTH_REQUIRED|ECONNREFUSED|ECONNRESET|ETIMEDOUT|MODEL_NOT_FOUND|MODEL_UNAVAILABLE)\b/i;
const FORBIDDEN_VISIBLE_RESPONSE_MARKER_RE = /(?:headless\s+mode\s+cannot\s+prompt|was\s+auto-denied|\b(?:RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|UNAUTHENTICATED|AUTH_REQUIRED)\b)/i;

function isSafeEditTargetRelPath(value) {
  return typeof value === 'string' && value !== '[EXTERNAL_PATH]' && checkBoundedFile(value) === value;
}

/**
 * Deterministic canonical representation for live artifact fingerprints:
 * non-empty array of `{ path, sha256 }` sorted ascending by `path`, with
 * validated bounded relative paths and 64-hex uppercase SHA-256 or `ABSENT`.
 */
function canonicalizeArtifactFingerprints(fingerprints) {
  if (!Array.isArray(fingerprints) || fingerprints.length === 0) return null;
  const seen = new Set();
  const normalized = [];
  for (const item of fingerprints) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (!isSafeEditTargetRelPath(item.path)) return null;
    if (typeof item.sha256 !== 'string' || !/^[A-F0-9]{64}$|^ABSENT$/.test(item.sha256)) return null;
    const key = item.path.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    normalized.push({ path: item.path, sha256: item.sha256 });
  }
  normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return normalized;
}

function artifactFingerprintsSha256(fingerprints) {
  const canonical = canonicalizeArtifactFingerprints(fingerprints);
  return canonical ? sha256(JSON.stringify(canonical)) : null;
}

function validateRecoverableBuildStreamBase(parsedEvents, reduced = null, {
  expectedConversationId = null,
  expectedModel = null,
  phase = 'build',
  taskToken = null,
  eventsTruncated = false,
  eventsDroppedCount = 0
} = {}) {
  const rejected = new Set();
  const addReject = (code) => { if (code) rejected.add(code); };

  if (phase !== 'build') addReject('NON_BUILD_PHASE_UNSUPPORTED');
  if (eventsTruncated === true) addReject('TRUNCATED_EVENTS_FILE');
  if (Number.isInteger(eventsDroppedCount) && eventsDroppedCount > 0) addReject('DROPPED_STREAM_EVENTS');
  if (!isValidUuid(expectedConversationId)) addReject('EXPECTED_CONVERSATION_ID_INVALID');
  if (typeof expectedModel !== 'string' || !Object.hasOwn(ALLOWED_MODELS, expectedModel)) {
    addReject('EXPECTED_MODEL_INVALID');
  }
  if (typeof taskToken !== 'string' || !TOKEN.test(taskToken)) addReject('TASK_TOKEN_INVALID');
  if (!Array.isArray(parsedEvents) || parsedEvents.length === 0) addReject('EMPTY_STREAM_EVENTS');

  const events = Array.isArray(parsedEvents) ? parsedEvents : [];
  const inits = [];
  const results = [];
  const errorEvents = [];
  const summaries = [];
  const stepUpdates = [];
  let sawResult = false;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') {
      addReject('MALFORMED_STREAM_EVENT');
      continue;
    }
    if (ev.conversation_id && ev.conversation_id !== expectedConversationId) {
      addReject('CONVERSATION_MISMATCH');
    }
    if (ev.type === 'init') {
      if (stepUpdates.length > 0 || sawResult) addReject('INIT_OUT_OF_ORDER');
      inits.push(ev);
    } else if (ev.type === 'step_update') {
      if (sawResult) addReject('STEP_AFTER_RESULT');
      stepUpdates.push({ ev, order: i });
    } else if (ev.type === 'result') {
      sawResult = true;
      results.push(ev);
    } else if (ev.type === 'error') {
      errorEvents.push(ev);
    } else if (ev.type === 'visible_diagnostic_summary') {
      summaries.push(ev);
    }
  }

  if (inits.length !== 1) addReject(inits.length === 0 ? 'STREAM_INITIALIZATION_MISSING' : 'DUPLICATE_INIT');
  if (results.length !== 1) addReject(results.length === 0 ? 'MISSING_TERMINAL_RESULT' : 'MULTIPLE_RESULTS');
  if (errorEvents.length > 0) addReject('STREAM_ERROR_EVENT_PRESENT');

  const init = inits[0] || null;
  if (init) {
    if (init.conversation_id !== expectedConversationId) addReject('INIT_CONVERSATION_MISMATCH');
    if (init.model !== expectedModel) addReject('INIT_MODEL_MISMATCH');
  }

  if (reduced && typeof reduced === 'object') {
    if (reduced.conversation_mismatch === true) addReject('CONVERSATION_MISMATCH');
    if (reduced.conversation_id !== expectedConversationId) addReject('REDUCED_CONVERSATION_MISMATCH');
    if (reduced.model_verified !== true || reduced.observed_model !== expectedModel) {
      addReject('REDUCED_MODEL_UNVERIFIED');
    }
    if (reduced.visible_response_truncated === true) addReject('TRUNCATED_DISK_PROJECTION');
    if (Array.isArray(reduced.stream_anomaly_reasons)) {
      for (const reason of reduced.stream_anomaly_reasons) {
        if (!RECOVERABLE_INTERMEDIATE_STREAM_REASONS.has(reason)) addReject(reason);
      }
    }
    if (Array.isArray(reduced.errors)) {
      for (const err of reduced.errors) {
        if (err?.error_code !== 'AGY_VISIBLE_STREAM_AMBIGUOUS' ||
            FORBIDDEN_RECOVERY_ERROR_TEXT_RE.test(err?.sanitized_message || '')) {
          addReject(err?.error_code || 'REDUCED_ERROR_PRESENT');
        }
      }
    }
  }

  for (const s of summaries) {
    const anomaly = s?.stream_anomaly;
    if (!anomaly || typeof anomaly !== 'object') continue;
    if (anomaly.disk_projection_truncated === true) addReject('TRUNCATED_DISK_PROJECTION');
    if (anomaly.events_truncated === true) addReject('TRUNCATED_EVENTS_FILE');
    if (Number.isInteger(anomaly.events_dropped_count) && anomaly.events_dropped_count > 0) {
      addReject('DROPPED_STREAM_EVENTS');
    }
    if (Array.isArray(anomaly.reason_codes)) {
      for (const reason of anomaly.reason_codes) {
        if (!RECOVERABLE_INTERMEDIATE_STREAM_REASONS.has(reason)) addReject(reason);
      }
    }
  }

  const result = results[0] || null;
  let visibleText = null;
  let responseSha = null;
  let responseChars = 0;

  if (result) {
    if (!/^success$/i.test(result.status || '') || result.is_error === true) {
      addReject('RESULT_NOT_SUCCESS');
    }
    if (result.error_message) addReject('RESULT_ERROR_MESSAGE_PRESENT');
    if (result.visible_response_truncated === true) addReject('TRUNCATED_DISK_PROJECTION');
    if (result.conversation_id && result.conversation_id !== expectedConversationId) {
      addReject('RESULT_CONVERSATION_MISMATCH');
    }
    visibleText = typeof result._visible_response === 'string'
      ? result._visible_response
      : (typeof result.visible_response_sanitized === 'string' ? result.visible_response_sanitized : null);
    responseChars = Number.isSafeInteger(result.response_chars) ? result.response_chars : 0;
    responseSha = typeof result.response_sha256 === 'string' ? result.response_sha256 : null;

    if (typeof visibleText !== 'string' || visibleText.length === 0 || responseChars <= 0) {
      addReject('EMPTY_VISIBLE_RESPONSE');
    } else {
      if (visibleText.length !== responseChars) addReject('RESPONSE_LENGTH_MISMATCH');
      if (!/^[A-F0-9]{64}$/.test(responseSha || '') || sha256(visibleText) !== responseSha) {
        addReject('RESPONSE_SHA256_MISMATCH');
      }
      if (reduced && typeof reduced.visible_response === 'string' && reduced.visible_response !== visibleText) {
        addReject('RESULT_DELTA_CONFLICT');
      }
      if (FORBIDDEN_VISIBLE_RESPONSE_MARKER_RE.test(visibleText)) {
        addReject('FORBIDDEN_ERROR_TEXT_IN_RESPONSE');
      }
      const lastLine = visibleText.trimEnd().split(/\r?\n/).at(-1)?.trim() || '';
      if (!taskToken || lastLine !== 'TASK_TOKEN: ' + taskToken) {
        addReject('TERMINAL_TASK_TOKEN_MISMATCH');
      }
    }
  }

  const errorEntries = stepUpdates.filter(({ ev }) => ev.is_error === true);
  if (errorEntries.length === 0) {
    addReject('NO_TOOL_STEP_ERROR_TO_RECOVER');
  }

  let lastToolStepIndex = -1;
  const responseStepStates = new Map();
  for (const { ev } of stepUpdates) {
    const stepType = typeof ev.step_type === 'string' ? ev.step_type : '';
    if (/^(?:tool|tool_call)$/i.test(stepType) && Number.isInteger(ev.step_index)) {
      lastToolStepIndex = Math.max(lastToolStepIndex, ev.step_index);
    }
    if (/^agent_response$/i.test(stepType)) {
      if (!Number.isInteger(ev.step_index) || !/^(?:ACTIVE|DONE)$/i.test(ev.state || '')) {
        addReject('AGENT_RESPONSE_STEP_INVALID');
      } else {
        const prev = responseStepStates.get(ev.step_index) || { done: false };
        if (prev.done) addReject('AGENT_RESPONSE_DUPLICATE_DONE');
        responseStepStates.set(ev.step_index, { done: prev.done || /^DONE$/i.test(ev.state || '') });
      }
    }
  }
  if (responseStepStates.size > 0) {
    const finalResp = [...responseStepStates.entries()].filter(([idx]) => idx > lastToolStepIndex);
    if (finalResp.length !== 1 || finalResp[0][1].done !== true) {
      addReject('FINAL_RESPONSE_STEP_AMBIGUOUS');
    }
  }

  return { rejected, addReject, stepUpdates, errorEntries, responseSha, responseChars };
}

/**
 * Pure predicate distinguishing a demonstrably intermediate, recovered
 * read-only tool error (`read_file`) on an otherwise intact terminal Build
 * stream from ambiguous, truncated, permission-denied, or unrecovered runs.
 * Exit code 0 alone is never sufficient; caller must still verify task,
 * session, model, frozen/approved write scope, real workspace artifacts, and
 * independent Controller review.
 */
function classifyRecoveredIntermediateToolError(parsedEvents, reduced = null, options = {}) {
  const { rejected, addReject, stepUpdates, errorEntries, responseSha, responseChars } =
    validateRecoverableBuildStreamBase(parsedEvents, reduced, options);
  const recoveredToolErrors = [];

  for (const { ev, order } of stepUpdates) {
    if (ev.visible_delta_truncated === true) addReject('OVERSIZED_VISIBLE_DELTA');
    if (ev.is_error !== true) continue;
    const stepType = typeof ev.step_type === 'string' ? ev.step_type : '';
    const toolName = typeof ev.tool_name === 'string' ? ev.tool_name : '';
    if (!/^(?:tool|tool_call)$/i.test(stepType)) {
      addReject('NON_TOOL_STEP_ERROR');
      continue;
    }
    if (!READ_ONLY_RECOVERABLE_TOOL_NAMES.has(toolName)) {
      addReject('TOOL_ERROR_NOT_RECOVERABLE_ALLOWLIST');
      continue;
    }
    if (!Number.isInteger(ev.step_index) || ev.step_index < 0) {
      addReject('TOOL_STEP_INDEX_INVALID');
      continue;
    }
    if (typeof ev._visible_delta === 'string' && ev._visible_delta.length > 0) {
      addReject('TOOL_STEP_WITH_VISIBLE_DELTA');
      continue;
    }
    const laterSteps = stepUpdates.filter((later) => later.order > order);
    const continuedCleanly = laterSteps.some((later) =>
      later.ev.is_error !== true &&
      (!Number.isInteger(later.ev.step_index) || later.ev.step_index > ev.step_index)
    );
    if (!continuedCleanly) {
      addReject('TOOL_ERROR_NOT_FOLLOWED_BY_CONTINUED_WORK');
      continue;
    }
    recoveredToolErrors.push({
      step_index: ev.step_index,
      step_type: stepType,
      tool_name: toolName,
      state: ev.state ?? null,
      target_path_rel: ev.target_path_rel ?? null
    });
  }

  const eligible = rejected.size === 0 && recoveredToolErrors.length === errorEntries.length && recoveredToolErrors.length > 0;
  return {
    eligible,
    code: eligible ? 'RECOVERED_INTERMEDIATE_READ_TOOL_ERROR' : [...rejected].sort()[0] || 'RECOVERY_NOT_ELIGIBLE',
    recovered_tool_errors: eligible ? recoveredToolErrors : [],
    rejected_reasons: [...rejected].sort(),
    response_sha256: eligible ? responseSha : null,
    response_chars: eligible ? responseChars : 0
  };
}

/**
 * Pure predicate distinguishing intermediate `edit_file` (and optional mixed
 * `read_file`) tool errors where every error is followed by a strictly later
 * successful same-kind tool step on an otherwise intact, non-truncated,
 * conflict-free Build stream with only `read_file`, `edit_file`, and non-error
 * `write_file` steps. Unknown targets remain `null` and are never inferred.
 */
function classifyRecoveredIntermediateEditToolError(parsedEvents, reduced = null, options = {}) {
  const { rejected, addReject, stepUpdates, errorEntries, responseSha, responseChars } =
    validateRecoverableBuildStreamBase(parsedEvents, reduced, options);
  const recoveredToolErrors = [];

  for (const { ev, order } of stepUpdates) {
    if (ev.visible_delta_truncated === true) addReject('OVERSIZED_VISIBLE_DELTA');
    const stepType = typeof ev.step_type === 'string' ? ev.step_type : '';
    const toolName = typeof ev.tool_name === 'string' ? ev.tool_name : '';
    if (/^(?:tool|tool_call)$/i.test(stepType)) {
      if (!ALLOWED_EDIT_RECOVERY_STREAM_TOOLS.has(toolName)) {
        addReject('UNKNOWN_OR_DISALLOWED_TOOL_PRESENT');
      } else if (['INVALID_REDACTED', 'EXTERNAL_REDACTED'].includes(ev.target_path_evidence)) {
        addReject('EDIT_TARGET_PATH_INVALID');
      } else if (ev.target_path_rel !== null && ev.target_path_rel !== undefined &&
          !isSafeEditTargetRelPath(ev.target_path_rel)) {
        addReject('EDIT_TARGET_PATH_INVALID');
      }
    }
    if (ev.is_error !== true) continue;
    if ((ev.error_classification && ev.error_classification !== 'UNKNOWN') ||
        ev.error_type || ev.error_code) {
      addReject('PROVIDER_REPORTED_TOOL_ERROR');
      continue;
    }
    if (!/^(?:tool|tool_call)$/i.test(stepType)) {
      addReject('NON_TOOL_STEP_ERROR');
      continue;
    }
    const isEditError = EDIT_RECOVERABLE_TOOL_NAMES.has(toolName);
    const isReadError = READ_ONLY_RECOVERABLE_TOOL_NAMES.has(toolName);
    if (!isEditError && !isReadError) {
      addReject('TOOL_ERROR_NOT_RECOVERABLE_EDIT_ALLOWLIST');
      continue;
    }
    if (!Number.isInteger(ev.step_index) || ev.step_index < 0) {
      addReject('TOOL_STEP_INDEX_INVALID');
      continue;
    }
    if (typeof ev._visible_delta === 'string' && ev._visible_delta.length > 0) {
      addReject('TOOL_STEP_WITH_VISIBLE_DELTA');
      continue;
    }
    const targetPathRel = ev.target_path_rel ?? null;
    if (targetPathRel !== null && !isSafeEditTargetRelPath(targetPathRel)) {
      addReject('EDIT_TARGET_PATH_INVALID');
      continue;
    }
    const laterSameKind = stepUpdates.find((later) =>
      later.order > order &&
      /^(?:tool|tool_call)$/i.test(later.ev.step_type || '') &&
      later.ev.tool_name === toolName &&
      later.ev.is_error !== true &&
      /^(?:DONE|COMPLETED)$/i.test(later.ev.state || '') &&
      Number.isInteger(later.ev.step_index) &&
      later.ev.step_index > ev.step_index &&
      (targetPathRel === null || later.ev.target_path_rel === targetPathRel)
    );
    if (!laterSameKind) {
      addReject(isEditError
        ? 'EDIT_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_EDIT'
        : 'READ_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_READ');
      continue;
    }
    recoveredToolErrors.push({
      step_index: ev.step_index,
      step_type: stepType,
      tool_name: toolName,
      state: ev.state ?? null,
      target_path_rel: targetPathRel,
      ...(isEditError
        ? { later_successful_edit_step_index: laterSameKind.ev.step_index }
        : { later_successful_read_step_index: laterSameKind.ev.step_index })
    });
  }

  if (rejected.size === 0 && recoveredToolErrors.length > 0 &&
      !recoveredToolErrors.some((e) => EDIT_RECOVERABLE_TOOL_NAMES.has(e.tool_name))) {
    addReject('EDIT_RECOVERY_REQUIRES_EDIT_TOOL_ERROR');
  }

  const eligible = rejected.size === 0 && recoveredToolErrors.length === errorEntries.length && recoveredToolErrors.length > 0;
  return {
    eligible,
    code: eligible ? 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR' : [...rejected].sort()[0] || 'RECOVERY_NOT_ELIGIBLE',
    recovered_tool_errors: eligible ? recoveredToolErrors : [],
    rejected_reasons: [...rejected].sort(),
    response_sha256: eligible ? responseSha : null,
    response_chars: eligible ? responseChars : 0
  };
}

function verifyRecoveredAgyBuildSidecarBase(recovery, inv, binding, task, expectedStatus) {
  if (!recovery || typeof recovery !== 'object' || Array.isArray(recovery)) return false;
  if (!inv || typeof inv !== 'object' || !binding || typeof binding !== 'object' || !task || typeof task !== 'object') {
    return false;
  }
  const token = task.task_token;
  if (!TOKEN.test(token || '') || !task.task_id) return false;
  return (
    recovery.schema_version === 1 &&
    recovery.status === expectedStatus &&
    recovery.no_retry === true &&
    recovery.review_required === true &&
    recovery.executor === EXECUTOR_ID &&
    recovery.phase === 'BuildComplete' &&
    recovery.task_token === token &&
    recovery.task_id === task.task_id &&
    recovery.original_build_status === 'BUILD_EXEC_UNCERTAIN_NO_RETRY' &&
    recovery.original_submission_state === 'UNKNOWN' &&
    inv.executor === EXECUTOR_ID &&
    inv.status === 'BUILD_EXEC_UNCERTAIN_NO_RETRY' &&
    inv.submission_state === 'UNKNOWN' &&
    inv.no_retry === true &&
    inv.task_token === token &&
    inv.task_id === task.task_id &&
    isValidUuid(inv.conversation_id) &&
    inv.observed_conversation_id === inv.conversation_id &&
    isValidLocalInvocationId(inv.local_invocation_id) &&
    recovery.conversation_id === inv.conversation_id &&
    recovery.local_invocation_id === inv.local_invocation_id &&
    recovery.plan_local_invocation_id === inv.plan_local_invocation_id &&
    binding.executor === EXECUTOR_ID &&
    binding.phase === 'BuildComplete' &&
    binding.no_retry === true &&
    ['ARMED', 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'].includes(binding.state) &&
    binding.task_token === token &&
    binding.task_id === task.task_id &&
    binding.conversation_id === inv.conversation_id &&
    binding.plan_local_invocation_id === inv.plan_local_invocation_id &&
    recovery.binding_state === binding.state &&
    /^[A-F0-9]{64}$/.test(recovery.invocation_sha256 || '') &&
    /^[A-F0-9]{64}$/.test(recovery.events_sha256 || '') &&
    /^[A-F0-9]{64}$/.test(recovery.response_sha256 || '') &&
    Number.isSafeInteger(recovery.response_chars) &&
    recovery.response_chars > 0 &&
    recovery.events_sha256 === inv.events_sha256 &&
    (!inv.response_sha256 || inv.response_sha256 === recovery.response_sha256)
  );
}

/**
 * Pure verification of a persisted Build intermediate-tool-error recovery
 * sidecar against its immutable invocation journal and envelope/binding.
 */
function verifyRecoveredAgyBuildSidecarShape(recovery, inv, binding, task) {
  return (
    verifyRecoveredAgyBuildSidecarBase(recovery, inv, binding, task, 'RECOVERED_INTERMEDIATE_TOOL_ERROR_NO_RETRY') &&
    Array.isArray(recovery.recovered_tool_errors) &&
    recovery.recovered_tool_errors.length > 0 &&
    recovery.recovered_tool_errors.every((e) => e && READ_ONLY_RECOVERABLE_TOOL_NAMES.has(e.tool_name))
  );
}

/**
 * Pure verification of an explicit Build edit-tool-error recovery sidecar
 * against its immutable invocation journal, binding, task, and approved
 * artifact fingerprints digest.
 */
function verifyRecoveredAgyBuildEditSidecarShape(recovery, inv, binding, task) {
  if (!verifyRecoveredAgyBuildSidecarBase(recovery, inv, binding, task, EDIT_RECOVERY_STATUS)) {
    return false;
  }
  const exitZeroProven = inv.exit_code === 0 || (inv.exit_code === undefined && inv.outcome === 'AGY_EXIT_0');
  if (!exitZeroProven || (inv.exit_code !== undefined && inv.exit_code !== 0) || recovery.exit_code !== 0) {
    return false;
  }
  if (recovery.recovery_kind !== EDIT_RECOVERY_KIND || recovery.active_writer_detected !== false) {
    return false;
  }
  if (recovery.plan_token !== binding.plan_token ||
      !/^[A-F0-9]{64}$/.test(recovery.binding_file_sha256 || '') ||
      recovery.plan_sha256 !== binding.build_plan_sha256 ||
      recovery.plan_review_sha256 !== binding.plan_review_sha256 ||
      recovery.approved_write_scope_sha256 !== binding.approved_write_scope_sha256 ||
      (recovery.frozen_build_scope_sha256 ?? null) !== (binding.frozen_build_scope_sha256 ?? null)) {
    return false;
  }
  if (!Array.isArray(recovery.recovered_tool_errors) || recovery.recovered_tool_errors.length === 0) {
    return false;
  }
  const errorsValid = recovery.recovered_tool_errors.every((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
    if (!Number.isInteger(e.step_index) || e.step_index < 0) return false;
    if (e.target_path_rel !== null && !isSafeEditTargetRelPath(e.target_path_rel)) return false;
    if (EDIT_RECOVERABLE_TOOL_NAMES.has(e.tool_name)) {
      return (
        Number.isInteger(e.later_successful_edit_step_index) &&
        e.later_successful_edit_step_index > e.step_index &&
        e.later_successful_read_step_index === undefined
      );
    }
    if (READ_ONLY_RECOVERABLE_TOOL_NAMES.has(e.tool_name)) {
      return (
        Number.isInteger(e.later_successful_read_step_index) &&
        e.later_successful_read_step_index > e.step_index &&
        e.later_successful_edit_step_index === undefined
      );
    }
    return false;
  });
  if (!errorsValid) return false;
  if (!recovery.recovered_tool_errors.some((e) => EDIT_RECOVERABLE_TOOL_NAMES.has(e.tool_name))) {
    return false;
  }
  const canonical = canonicalizeArtifactFingerprints(recovery.artifact_fingerprints);
  const digest = artifactFingerprintsSha256(recovery.artifact_fingerprints);
  return (
    Boolean(canonical && digest) &&
    /^[A-F0-9]{64}$/.test(recovery.approved_artifact_fingerprints_sha256 || '') &&
    digest === recovery.approved_artifact_fingerprints_sha256 &&
    JSON.stringify(canonical) === JSON.stringify(recovery.artifact_fingerprints)
  );
}

/**
 * Honestly classify a non-successful AGY CLI execution.
 * Distinguishes explicit `QUOTA_EXHAUSTED` from `NETWORK_ERROR`, `MODEL_ERROR`,
 * `AUTH_ERROR`, `CLI_LOCAL_ERROR`, and `UNKNOWN_OUTCOME`.
 * Never marks `NOT_SUBMITTED` if any tool step ran, visible output arrived,
 * workspace changed, or process timed out / was killed ambiguously.
 */
function classifyAgyFailure({
  exitCode = null,
  signal = null,
  timedOut = false,
  spawnError = null,
  stderr = '',
  errors = [],
  stepCount = 0,
  hasVisibleOutput = false,
  workspaceChanged = false
} = {}) {
  const safeStderr = redactSecrets(stderr, 400);
  if (spawnError) {
    const code = String(spawnError.code || 'SPAWN_FAILED').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
    const preSpawn = ['ENOENT', 'EACCES', 'EPERM', 'EINVAL'].includes(code);
    return {
      failure_category: 'CLI_LOCAL_ERROR',
      error_code: code,
      submission_state: preSpawn && !workspaceChanged ? 'NOT_SUBMITTED' : 'UNKNOWN',
      sanitized_message: redactSecrets(spawnError.message || code, 400),
      quota_exhausted: false
    };
  }

  if (timedOut || signal) {
    return {
      failure_category: 'UNKNOWN_OUTCOME',
      error_code: timedOut ? 'AGY_CLI_TIMEOUT' : 'AGY_CLI_SIGNAL_' + String(signal).replace(/[^A-Z0-9_]/gi, '').slice(0, 32),
      submission_state: 'UNKNOWN',
      sanitized_message: timedOut ? 'agy cli timed out before terminal result' : 'agy cli terminated by signal',
      quota_exhausted: false
    };
  }

  const combinedText = [
    safeStderr,
    ...(Array.isArray(errors) ? errors.map((e) => [e.error_code, e.sanitized_message].filter(Boolean).join(' ')) : [])
  ].filter(Boolean).join(' | ');

  const zeroSideEffects = stepCount === 0 && !hasVisibleOutput && !workspaceChanged;

  if (QUOTA_PATTERNS.some((re) => re.test(combinedText))) {
    return {
      failure_category: 'QUOTA_EXHAUSTED',
      error_code: 'AGY_QUOTA_EXHAUSTED',
      submission_state: zeroSideEffects ? 'NOT_SUBMITTED' : 'UNKNOWN',
      sanitized_message: redactSecrets(combinedText || 'quota exhausted', 400),
      quota_exhausted: true
    };
  }

  if (AUTH_PATTERNS.some((re) => re.test(combinedText))) {
    return {
      failure_category: 'AUTH_ERROR',
      error_code: 'AGY_AUTH_ERROR',
      submission_state: zeroSideEffects ? 'NOT_SUBMITTED' : 'UNKNOWN',
      sanitized_message: redactSecrets(combinedText || 'authentication error', 400),
      quota_exhausted: false
    };
  }

  if (NETWORK_PATTERNS.some((re) => re.test(combinedText))) {
    return {
      failure_category: 'NETWORK_ERROR',
      error_code: 'AGY_NETWORK_ERROR',
      submission_state: zeroSideEffects ? 'NOT_SUBMITTED' : 'UNKNOWN',
      sanitized_message: redactSecrets(combinedText || 'network error', 400),
      quota_exhausted: false
    };
  }

  if (MODEL_PATTERNS.some((re) => re.test(combinedText))) {
    return {
      failure_category: 'MODEL_ERROR',
      error_code: 'AGY_MODEL_ERROR',
      submission_state: zeroSideEffects ? 'NOT_SUBMITTED' : 'UNKNOWN',
      sanitized_message: redactSecrets(combinedText || 'model error', 400),
      quota_exhausted: false
    };
  }

  if (/unknown\s+option|invalid\s+argument|usage:/i.test(combinedText) && zeroSideEffects) {
    return {
      failure_category: 'CLI_LOCAL_ERROR',
      error_code: 'AGY_CLI_ARGUMENT_ERROR',
      submission_state: 'NOT_SUBMITTED',
      sanitized_message: redactSecrets(combinedText, 400),
      quota_exhausted: false
    };
  }

  return {
    failure_category: 'UNKNOWN_OUTCOME',
    error_code: Number.isInteger(exitCode) ? 'AGY_EXIT_' + exitCode : 'AGY_OUTCOME_UNKNOWN',
    submission_state: 'UNKNOWN',
    sanitized_message: redactSecrets(combinedText || 'unclassified agy cli failure', 400),
    quota_exhausted: false
  };
}

/**
 * Safe next-task Cursor fallback predicate.
 * Allows selecting `'cursor'` ONLY for a fresh, unused subsequent task when:
 *   1. Manifest explicitly opts in (`executor_fallback === 'CURSOR_NEXT_TASK_ONLY'`)
 *   2. Prior `quotaStatus` proves `QUOTA_EXHAUSTED` with `overage_policy === 'DENY_PAID_OVERAGE'`
 *   3. New task has zero prior runtime/dispatch/journal state (`taskUnused === true`)
 *   4. No `UNKNOWN` or active lease blocks the target workspace
 */
function canFallbackNextTaskToCursor({
  manifest,
  quotaStatus,
  taskUnused = false,
  activeOrUnknownLeaseOnWorkspace = true
} = {}) {
  if (!manifest || manifest.executor !== EXECUTOR_ID) {
    return { allow: false, reason: 'NOT_AGY_TASK', prior_quota_event_sha256: null };
  }
  if (manifest.executor_fallback !== 'CURSOR_NEXT_TASK_ONLY') {
    return { allow: false, reason: 'FALLBACK_NOT_OPTED_IN', prior_quota_event_sha256: null };
  }
  if (!taskUnused) {
    return { allow: false, reason: 'TASK_ALREADY_USED_NO_FALLBACK', prior_quota_event_sha256: null };
  }
  if (activeOrUnknownLeaseOnWorkspace) {
    return { allow: false, reason: 'WORKSPACE_LEASE_ACTIVE_OR_UNKNOWN', prior_quota_event_sha256: null };
  }
  if (!quotaStatus || quotaStatus.status !== 'EXHAUSTED' ||
      quotaStatus.failure_category !== 'QUOTA_EXHAUSTED' ||
      quotaStatus.overage_policy !== 'DENY_PAID_OVERAGE' ||
      quotaStatus.source_submission_state !== 'NOT_SUBMITTED' ||
      !TOKEN.test(quotaStatus.source_task_token || '') ||
      quotaStatus.source_task_token === manifest.task_token) {
    return { allow: false, reason: 'QUOTA_EXHAUSTION_NOT_PROVEN', prior_quota_event_sha256: null };
  }
  return {
    allow: true,
    reason: 'AGY_QUOTA_EXHAUSTED_SAFE_NEXT_TASK_FALLBACK',
    prior_quota_event_sha256: sha256(JSON.stringify(quotaStatus))
  };
}

/**
 * Classify a `SUCCESS` Plan stream that failed the strict terminal footer
 * contract. Pure diagnostic only: never retries, repairs, or promotes a failed
 * turn to a reviewed artifact.
 *
 * Grounded in two real `gemini-helium-high` AGY terminal failures:
 *   - 573-char intro-only response (`visible_response_truncated: false`)
 *   - 20256-char truncated projection (`visible_response_truncated: true`,
 *     `MAX_VISIBLE_RESPONSE_EVENT_CHARS = 8000`), where the true tail is
 *     unobservable and therefore unrecoverable from local evidence.
 */
function planTerminalProtocolVerdict(reduced, {
  model = null,
  phase = 'plan',
  planToken = null,
  taskToken = null,
  allowInMemoryFull = false
} = {}) {
  const visible = typeof reduced?.visible_response === 'string' ? reduced.visible_response : '';
  const truncated = reduced?.visible_response_truncated === true;
  const responseChars = Number.isSafeInteger(reduced?.response_chars) ? reduced.response_chars : 0;
  const status = String(reduced?.result_status || '').toLowerCase();
  const base = {
    requested_model: model || reduced?.requested_model || null,
    observed_model: reduced?.observed_model || null,
    result_status: reduced?.result_status ?? null,
    response_chars: responseChars,
    visible_response_chars: visible.length,
    visible_response_truncated: truncated,
    terminal_token_present: reduced?.terminal_token_present === true,
    plan_token_last_line: reduced?.plan_token_last_line === true,
    recoverable_from_local_evidence: false,
    no_retry: true
  };
  if (phase !== 'plan') {
    return { ...base, code: 'UNKNOWN_PROTOCOL_OUTCOME',
      reason: 'Non-plan phase is outside the Plan terminal protocol verdict' };
  }
  if (reduced?.conversation_mismatch === true) {
    return { ...base, code: 'UNKNOWN_PROTOCOL_OUTCOME',
      reason: 'Conflicting conversation_id across stream events' };
  }
  if (reduced?.model_verified !== true) {
    return { ...base, code: 'UNKNOWN_PROTOCOL_OUTCOME',
      reason: 'Observed model was missing or did not match the requested model' };
  }
  if (status !== 'success' || reduced?.result_is_error === true) {
    return { ...base, code: 'UNKNOWN_PROTOCOL_OUTCOME',
      reason: 'Stream did not end in a verified success result' };
  }
  if (truncated && !(allowInMemoryFull && visible.length === responseChars && responseChars > 0)) {
    return { ...base, code: 'TRUNCATED_PROJECTION',
      reason: 'Visible response projection was bounded at MAX_VISIBLE_RESPONSE_EVENT_CHARS; terminal tail is unobservable' };
  }
  if (typeof planToken === 'string' && TOKEN.test(planToken) &&
      visible.trimEnd().split(/\r?\n/).at(-1).trim() === 'PLAN_TOKEN: ' + planToken) {
    return { ...base, code: 'VALID', reason: 'Strict plain-text PLAN_TOKEN final line present',
      recoverable_from_local_evidence: true, no_retry: false };
  }
  if (responseChars === 0 || visible.length === 0) {
    return { ...base, code: 'INCOMPLETE_PREFIX',
      reason: 'Successful result carried no visible terminal text' };
  }
  if (typeof taskToken === 'string' && visible.includes('TASK_TOKEN: ' + taskToken)) {
    return { ...base, code: 'TERMINAL_FOOTER_MISSING',
      reason: 'Visible response kept the task-token footer but omitted the required PLAN_TOKEN final line' };
  }
  return { ...base, code: 'TERMINAL_FOOTER_MISSING',
    reason: 'Complete visible response lacked the strict plain-text PLAN_TOKEN final line' };
}

function validateAgyTaskContract(manifest, envelope) {
  if (!manifest || manifest.executor !== EXECUTOR_ID) return [];
  const issues = [];
  if (manifest.executor_fallback !== undefined &&
      !['NONE', 'CURSOR_NEXT_TASK_ONLY'].includes(manifest.executor_fallback)) {
    issues.push('AGY_EXECUTOR_FALLBACK_INVALID');
  }
  if (!['Plan', 'Agent'].includes(envelope?.mode)) {
    issues.push('AGY_UNSUPPORTED_MODE');
  }
  if (envelope?.mode === 'Agent') {
    if (manifest.plan_token !== undefined) {
      issues.push('AGY_DIRECT_AGENT_PLAN_TOKEN_FORBIDDEN');
    }
    if (envelope.mutation !== 'ALLOW') {
      issues.push('AGY_DIRECT_AGENT_REQUIRES_ALLOW_MUTATION');
    }
    issues.push(...validateDirectAgentWriteScope(envelope.write_scope));
  }
  const planProfile = envelope?.phase_model_profiles?.plan || envelope?.model_profile;
  const buildProfile = envelope?.phase_model_profiles?.build || envelope?.model_profile;
  let resolvedPlan = null;
  try { resolvedPlan = resolveAgyProfile(planProfile); } catch (e) { issues.push(e.message); }
  try { resolveAgyProfile(buildProfile); } catch (e) { issues.push(e.message); }
  const maxPromptChars = isOptInInheritedEnvelope(manifest, envelope)
    ? MAX_INHERITED_PROMPT_CHARS
    : MAX_PROMPT_CHARS;
  const secretCheck = scanPromptSecrets(envelope?.prompt, maxPromptChars);
  if (!secretCheck.ok) issues.push(secretCheck.code);
  if (secretCheck.ok && resolvedPlan) {
    const mode = envelope?.mode === 'Agent' ? 'accept-edits' : 'plan';
    const args = ['--mode', mode, ...buildAgyModelArgs(resolvedPlan),
      '--output-format', 'stream-json', '--print', envelope.prompt];
    if (windowsCommandLineUpperBound(args) > WINDOWS_COMMAND_LINE_MAX) {
      issues.push('AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND');
    }
  }
  return [...new Set(issues)];
}

module.exports = {
  EXECUTOR_ID,
  UUID,
  LOCAL_INVOCATION_ID,
  TOKEN,
  MAX_PROMPT_CHARS,
  MAX_INHERITED_PROMPT_CHARS,
  MAX_BUILD_PROMPT_CHARS,
  WINDOWS_COMMAND_LINE_MAX,
  MAX_EVENT_LINE_BYTES,
  MAX_EVENTS_FILE_BYTES,
  ALLOWED_MODELS,
  PROMPT_DELIVERY_MODES,
  DEFAULT_PROMPT_DELIVERY,
  sha256,
  isValidUuid,
  isValidLocalInvocationId,
  newLocalInvocationId,
  redactSecrets,
  stripPrivateReasoning,
  resolveAgyProfile,
  scanSecretPatterns,
  scanPromptSecrets,
  hasOptInInheritancePromptBlock,
  windowsCommandLineUpperBound,
  buildAgyArgs,
  sanitizeUsage,
  parseStreamJsonLine,
  classifyErrorText,
  reduceStreamEvents,
  classifyAgyFailure,
  QUOTA_SCOPE_SHARED,
  QUOTA_SCOPE_PROVIDER_GROUP,
  MAX_VISIBLE_RESPONSE_EVENT_CHARS,
  MAX_VISIBLE_STREAM_CHARS,
  sanitizeVisibleResponse,
  sanitizeVisibleExcerpt,
  summarizeStreamAnomaly,
  providerGroupOf,
  quotaScopeAllows,
  quotaExpiryMs,
  quotaEvidenceExpiryMs,
  quotaLegacyCountdownExpiryMs,
  quotaLegacyEvidenceConsistent,
  quotaEvidenceRank,
  QUOTA_EXPIRY_KEYS,
  QUOTA_GROUP_EXPIRY_MS,
  QUOTA_EVIDENCE_LIMIT,
  QUOTA_EVIDENCE_SCHEMA,
  READ_ONLY_RECOVERABLE_TOOL_NAMES,
  EDIT_RECOVERABLE_TOOL_NAMES,
  ALLOWED_EDIT_RECOVERY_STREAM_TOOLS,
  EDIT_RECOVERY_KIND,
  EDIT_RECOVERY_STATUS,
  RECOVERABLE_INTERMEDIATE_STREAM_REASONS,
  isSafeEditTargetRelPath,
  canonicalizeArtifactFingerprints,
  artifactFingerprintsSha256,
  classifyRecoveredIntermediateToolError,
  classifyRecoveredIntermediateEditToolError,
  verifyRecoveredAgyBuildSidecarShape,
  verifyRecoveredAgyBuildEditSidecarShape,
  planTerminalProtocolVerdict,
  canFallbackNextTaskToCursor,
  isAgyDirectAgent,
  validateDirectAgentWriteScope,
  validateAgyTaskContract
};
