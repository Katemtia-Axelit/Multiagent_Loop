'use strict';
/**
 * controller-quota-policy.js
 * ---------------------------------------------------------------------------
 * Pure (`core`, zero I/O) quota-provenance validation and fail-closed policy
 * for logical project controller handover, ordinary Worker dispatch reserve,
 * AGY Claude consultation-only guard, and verified-reset return (#311).
 *
 * Layering: `core` only (requires sibling `core` modules; zero I/O).
 */

const agyContract = require('./agy-cli-contract.js');
const identityContract = require('./controller-client-identity.js');

const SUPPORTED_USAGE_SOURCES = Object.freeze([
  'AGY_CLI_USAGE_JSON',
  'CODEX_USAGE_REPORT',
  'AGY_STREAM_RESULT_USAGE',
  'AGY_QUOTA_STATUS_FILE',
  'CURSOR_QUOTA_JOURNAL',
  'OPERATOR_OBSERVED_SNAPSHOT'
]);
const USAGE_WINDOWS = Object.freeze(['weekly', '5h', 'invocation']);
const EVALUATION_ACTIONS = Object.freeze([
  'EVALUATE_HANDOVER',
  'EVALUATE_ORDINARY_WORKER_DISPATCH',
  'EVALUATE_AGY_CONTROLLER_WORKER_REQUEST',
  'EVALUATE_RETURN_TO_ORIGIN',
  'EVALUATE_EXECUTION_CONTROL'
]);

const DEFAULT_POLICY = Object.freeze({
  codex_weekly_reserve_pct: 10,
  codex_return_hysteresis_pct: 0,
  agy_gemini_weekly_reserve_pct: 50,
  max_observation_age_ms: 30 * 60 * 1000,
  max_future_skew_ms: 60 * 1000,
  knowledge_controller_exempt: true
});

const SHA256_RE = /^[A-F0-9]{64}$/;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseIsoMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function nowMsFrom(now) {
  const raw = typeof now === 'function' ? now() : now;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
  return parseIsoMs(raw);
}

function normalizePolicy(overrides = {}) {
  if (overrides !== null && overrides !== undefined && !isPlainObject(overrides)) {
    return { ok: false, code: 'QUOTA_POLICY_INVALID', policy: null };
  }
  const merged = { ...DEFAULT_POLICY, ...(overrides || {}) };
  const codexThreshold = merged.codex_weekly_reserve_pct;
  const hysteresis = merged.codex_return_hysteresis_pct;
  const geminiReserve = merged.agy_gemini_weekly_reserve_pct;
  const maxAge = merged.max_observation_age_ms;
  const maxSkew = merged.max_future_skew_ms;

  if (typeof codexThreshold !== 'number' || !Number.isFinite(codexThreshold) ||
      codexThreshold <= 0 || codexThreshold > 100) {
    return { ok: false, code: 'QUOTA_POLICY_CODEX_THRESHOLD_INVALID', policy: null };
  }
  if (typeof hysteresis !== 'number' || !Number.isFinite(hysteresis) ||
      hysteresis < 0 || codexThreshold + hysteresis >= 100) {
    return { ok: false, code: 'QUOTA_POLICY_HYSTERESIS_INVALID', policy: null };
  }
  if (typeof geminiReserve !== 'number' || !Number.isFinite(geminiReserve) ||
      geminiReserve <= 0 || geminiReserve >= 100) {
    return { ok: false, code: 'QUOTA_POLICY_GEMINI_RESERVE_INVALID', policy: null };
  }
  if (!Number.isSafeInteger(maxAge) || maxAge <= 0) {
    return { ok: false, code: 'QUOTA_POLICY_MAX_AGE_INVALID', policy: null };
  }
  if (!Number.isSafeInteger(maxSkew) || maxSkew < 0) {
    return { ok: false, code: 'QUOTA_POLICY_MAX_SKEW_INVALID', policy: null };
  }
  if (typeof merged.knowledge_controller_exempt !== 'boolean') {
    return { ok: false, code: 'QUOTA_POLICY_KNOWLEDGE_EXEMPT_INVALID', policy: null };
  }
  return { ok: true, code: 'QUOTA_POLICY_VALID', policy: Object.freeze(merged) };
}

function validateUsageObservation(obs, {
  now = () => new Date(),
  policy = DEFAULT_POLICY
} = {}) {
  if (!isPlainObject(obs)) {
    return { ok: false, code: 'QUOTA_OBSERVATION_INVALID', normalized: null };
  }
  if (!SUPPORTED_USAGE_SOURCES.includes(obs.source)) {
    return { ok: false, code: 'QUOTA_SOURCE_UNSUPPORTED', normalized: null };
  }
  if (!identityContract.CLIENT_KINDS.includes(obs.client_kind)) {
    return { ok: false, code: 'QUOTA_CLIENT_KIND_INVALID', normalized: null };
  }
  if (!USAGE_WINDOWS.includes(obs.window)) {
    return { ok: false, code: 'QUOTA_WINDOW_INVALID', normalized: null };
  }

  const nowMs = nowMsFrom(now);
  const observedMs = parseIsoMs(obs.observed_at);
  if (nowMs === null || observedMs === null) {
    return { ok: false, code: 'QUOTA_OBSERVED_AT_INVALID', normalized: null };
  }
  if (observedMs > nowMs + policy.max_future_skew_ms) {
    return { ok: false, code: 'QUOTA_OBSERVATION_FUTURE_TIMESTAMP', normalized: null };
  }
  if (nowMs - observedMs > policy.max_observation_age_ms) {
    return { ok: false, code: 'QUOTA_OBSERVATION_STALE', normalized: null };
  }

  let resetAt = null;
  if (obs.reset_at !== undefined && obs.reset_at !== null) {
    const resetMs = parseIsoMs(obs.reset_at);
    if (resetMs === null) {
      return { ok: false, code: 'QUOTA_RESET_AT_INVALID', normalized: null };
    }
    resetAt = new Date(resetMs).toISOString();
  }

  let group = null;
  if (obs.client_kind === 'agy-cli') {
    const fromModel = typeof obs.model === 'string' && obs.model.trim()
      ? agyContract.providerGroupOf(obs.model.trim())
      : null;
    if (obs.group !== undefined && obs.group !== null) {
      if (!['gemini', 'claude-third-party'].includes(obs.group)) {
        return { ok: false, code: 'QUOTA_GROUP_INVALID', normalized: null };
      }
      if (fromModel && fromModel !== obs.group) {
        return { ok: false, code: 'QUOTA_GROUP_CONTRADICTORY', normalized: null };
      }
      group = obs.group;
    } else if (fromModel && fromModel !== agyContract.QUOTA_SCOPE_SHARED) {
      group = fromModel;
    } else if (obs.window !== 'invocation') {
      return { ok: false, code: 'QUOTA_AGY_GROUP_REQUIRED', normalized: null };
    }
  }

  if (obs.evidence_sha256 !== undefined && obs.evidence_sha256 !== null &&
      (typeof obs.evidence_sha256 !== 'string' || !SHA256_RE.test(obs.evidence_sha256))) {
    return { ok: false, code: 'QUOTA_EVIDENCE_SHA256_INVALID', normalized: null };
  }

  if (obs.window === 'invocation') {
    return {
      ok: true,
      provenance_only: true,
      code: 'INVOCATION_USAGE_PROVENANCE_ONLY',
      normalized: Object.freeze({
        source: obs.source,
        client_kind: obs.client_kind,
        window: 'invocation',
        ...(group ? { group } : {}),
        observed_at: new Date(observedMs).toISOString(),
        observed_ms: observedMs,
        remaining_pct: null,
        exhausted: null,
        reset_at: resetAt,
        usage: agyContract.sanitizeUsage(obs.usage).usage
      })
    };
  }

  if (typeof obs.remaining_pct !== 'number' || !Number.isFinite(obs.remaining_pct) ||
      obs.remaining_pct < 0 || obs.remaining_pct > 100) {
    return { ok: false, code: 'QUOTA_REMAINING_UNKNOWN', normalized: null };
  }
  if (typeof obs.exhausted !== 'boolean') {
    return { ok: false, code: 'QUOTA_EXHAUSTED_FLAG_REQUIRED', normalized: null };
  }
  if (obs.exhausted === false && obs.remaining_pct === 0) {
    return { ok: false, code: 'QUOTA_OBSERVATION_CONTRADICTORY', normalized: null };
  }

  return {
    ok: true,
    provenance_only: false,
    code: 'QUOTA_OBSERVATION_VALID',
    normalized: Object.freeze({
      source: obs.source,
      client_kind: obs.client_kind,
      window: obs.window,
      ...(group ? { group } : {}),
      observed_at: new Date(observedMs).toISOString(),
      observed_ms: observedMs,
      remaining_pct: obs.remaining_pct,
      exhausted: obs.exhausted,
      reset_at: resetAt,
      ...(obs.evidence_sha256 ? { evidence_sha256: obs.evidence_sha256 } : {})
    })
  };
}

function selectAuthoritativeObservation(observations, {
  clientKind,
  window,
  group = null,
  now = () => new Date(),
  policy = DEFAULT_POLICY
} = {}) {
  if (!Array.isArray(observations)) {
    return { ok: false, code: 'QUOTA_OBSERVATION_MISSING_OR_STALE', observation: null };
  }
  const matchingRaw = observations.filter((obs) => {
    if (!isPlainObject(obs)) return false;
    if (obs.client_kind !== clientKind || obs.window !== window) return false;
    if (group !== null) {
      const obsGroup = obs.group || (typeof obs.model === 'string' ? agyContract.providerGroupOf(obs.model) : null);
      if (obsGroup !== group) return false;
    }
    return true;
  });

  if (!matchingRaw.length) {
    return { ok: false, code: 'QUOTA_OBSERVATION_MISSING_OR_STALE', observation: null };
  }

  const valid = [];
  let latestInvalidCode = null;
  for (const raw of matchingRaw) {
    const checked = validateUsageObservation(raw, { now, policy });
    if (!checked.ok) {
      if (checked.code === 'QUOTA_OBSERVATION_FUTURE_TIMESTAMP' ||
          checked.code === 'QUOTA_OBSERVATION_CONTRADICTORY' ||
          checked.code === 'QUOTA_GROUP_CONTRADICTORY' ||
          checked.code === 'QUOTA_RESET_AT_INVALID') {
        return { ok: false, code: checked.code, observation: null };
      }
      latestInvalidCode = checked.code;
      continue;
    }
    if (checked.provenance_only) {
      latestInvalidCode = 'INVOCATION_USAGE_NOT_REMAINING_QUOTA';
      continue;
    }
    valid.push(checked.normalized);
  }

  if (!valid.length) {
    return {
      ok: false,
      code: latestInvalidCode || 'QUOTA_OBSERVATION_MISSING_OR_STALE',
      observation: null
    };
  }

  const maxObservedMs = Math.max(...valid.map((v) => v.observed_ms));
  const atLatest = valid.filter((v) => v.observed_ms === maxObservedMs);
  for (let i = 1; i < atLatest.length; i++) {
    if (atLatest[i].remaining_pct !== atLatest[0].remaining_pct ||
        atLatest[i].exhausted !== atLatest[0].exhausted ||
        atLatest[i].reset_at !== atLatest[0].reset_at) {
      return { ok: false, code: 'QUOTA_OBSERVATION_CONTRADICTORY', observation: null };
    }
  }
  return { ok: true, code: 'QUOTA_OBSERVATION_SELECTED', observation: atLatest[0] };
}

function checkAgyGemini5hAvailability({ observations, agyQuotaStatus, model = 'gemini-helium-high', now, policy }) {
  const scopeDecision = agyContract.quotaScopeAllows(model, agyQuotaStatus, { now });
  if (!scopeDecision.allow) {
    return {
      ok: false,
      code: 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN',
      scope_decision: scopeDecision,
      observation: null
    };
  }
  const fiveHour = selectAuthoritativeObservation(observations, {
    clientKind: 'agy-cli',
    window: '5h',
    group: 'gemini',
    now,
    policy
  });
  if (!fiveHour.ok) {
    return {
      ok: false,
      code: 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN',
      reason_detail: fiveHour.code,
      scope_decision: scopeDecision,
      observation: null
    };
  }
  if (fiveHour.observation.exhausted === true || fiveHour.observation.remaining_pct <= 0) {
    return {
      ok: false,
      code: 'AGY_GEMINI_5H_QUOTA_EXHAUSTED',
      scope_decision: scopeDecision,
      observation: fiveHour.observation
    };
  }
  return {
    ok: true,
    code: 'AGY_GEMINI_5H_AVAILABLE',
    scope_decision: scopeDecision,
    observation: fiveHour.observation
  };
}

function deny(code, extra = {}) {
  return { allow: false, code, no_retry: true, ...extra };
}

/**
 * Evaluate controller handover, ordinary AGY Gemini Worker dispatch, AGY
 * controller Worker request, or verified-reset return to original Codex.
 */
function evaluateControllerAction({
  action,
  currentController = null,
  originController = null,
  targetController = null,
  requestedModel = null,
  observations = [],
  agyQuotaStatus = null,
  receiverProof = null,
  handoverAt = null,
  priorResetAt = null,
  policy: policyOverrides = {},
  now = () => new Date()
} = {}) {
  if (!EVALUATION_ACTIONS.includes(action)) {
    return deny('QUOTA_EVALUATION_ACTION_INVALID');
  }
  const policyRes = normalizePolicy(policyOverrides);
  if (!policyRes.ok) return deny(policyRes.code);
  const policy = policyRes.policy;

  const nowMs = nowMsFrom(now);
  if (nowMs === null) return deny('QUOTA_EVALUATION_NOW_INVALID');

  if (currentController) {
    const curCheck = identityContract.validateControllerIdentity(currentController, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!curCheck.ok) return deny(curCheck.code);
  }
  if (originController) {
    const origCheck = identityContract.validateControllerIdentity(originController, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!origCheck.ok || origCheck.normalized.client_kind !== 'codex') {
      return deny('ORIGIN_CONTROLLER_MUST_BE_CODEX');
    }
  }
  if (targetController) {
    const tgtCheck = identityContract.validateControllerIdentity(targetController, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!tgtCheck.ok) return deny(tgtCheck.code);
  }

  // Ordinary Worker dispatch on AGY Gemini: strictly > 50% weekly required,
  // preserving <= 50% as control reserve; 5h must also be available.
  // Claude remains consultation-only and is never eligible for execution dispatch.
  if (action === 'EVALUATE_ORDINARY_WORKER_DISPATCH') {
    let resolvedModel = 'gemini-helium-high';
    if (requestedModel !== null && requestedModel !== undefined) {
      if (typeof requestedModel !== 'string' || !requestedModel.trim()) {
        return deny('AGY_MODEL_GROUP_UNSUPPORTED');
      }
      resolvedModel = requestedModel.trim();
      const group = agyContract.providerGroupOf(resolvedModel);
      if (group === 'claude-third-party') {
        return deny('AGY_CLAUDE_CONSULTATION_ONLY_NO_EXECUTION', { requested_model: resolvedModel });
      }
      if (group !== 'gemini') {
        return deny('AGY_MODEL_GROUP_UNSUPPORTED', { requested_model: resolvedModel });
      }
    }
    const weekly = selectAuthoritativeObservation(observations, {
      clientKind: 'agy-cli',
      window: 'weekly',
      group: 'gemini',
      now,
      policy
    });
    if (!weekly.ok) {
      return deny('AGY_GEMINI_WEEKLY_QUOTA_UNKNOWN_OR_STALE', { detail: weekly.code });
    }
    if (weekly.observation.exhausted === true ||
        weekly.observation.remaining_pct <= policy.agy_gemini_weekly_reserve_pct) {
      return deny('AGY_GEMINI_WEEKLY_RESERVE_PROTECTED', {
        reserve_pct: policy.agy_gemini_weekly_reserve_pct,
        remaining_pct: weekly.observation.remaining_pct,
        weekly_observation: weekly.observation
      });
    }
    const fiveHour = checkAgyGemini5hAvailability({
      observations,
      agyQuotaStatus,
      model: resolvedModel,
      now,
      policy
    });
    if (!fiveHour.ok) {
      return deny(fiveHour.code, { five_hour: fiveHour });
    }
    return {
      allow: true,
      code: 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED',
      no_retry: true,
      requested_model: resolvedModel,
      reserve_pct: policy.agy_gemini_weekly_reserve_pct,
      weekly_remaining_pct: weekly.observation.remaining_pct,
      weekly_observation: weekly.observation,
      five_hour_observation: fiveHour.observation
    };
  }

  if (action === 'EVALUATE_EXECUTION_CONTROL') {
    if (!targetController) return deny('TARGET_CONTROLLER_REQUIRED');
    const receiver = identityContract.validateReceiverProof(receiverProof, targetController, { now });
    if (!receiver.ok) return deny(receiver.code);
    return {
      allow: true,
      code: 'CONTROLLER_EXECUTION_CONTROL_ALLOWED',
      controller: targetController,
      receiver_proof: receiver.normalized
    };
  }

  if (action === 'EVALUATE_AGY_CONTROLLER_WORKER_REQUEST') {
    if (!currentController || currentController.client_kind !== 'agy-cli') {
      return deny('AGY_CONTROLLER_REQUIRED');
    }
    if (!targetController) return deny('TARGET_RECEIVER_REQUIRED');
    const receiver = identityContract.validateReceiverProof(receiverProof, targetController, { now });
    if (!receiver.ok) return deny(receiver.code);
    const weekly = selectAuthoritativeObservation(observations, {
      clientKind: 'agy-cli',
      window: 'weekly',
      group: 'gemini',
      now,
      policy
    });
    if (!weekly.ok) {
      return deny('AGY_GEMINI_WEEKLY_QUOTA_UNKNOWN_OR_STALE', { detail: weekly.code });
    }
    if (weekly.observation.exhausted === true || weekly.observation.remaining_pct <= 0) {
      return deny('AGY_GEMINI_WEEKLY_EXHAUSTED', { weekly_observation: weekly.observation });
    }
    const fiveHour = checkAgyGemini5hAvailability({ observations, agyQuotaStatus, now, policy });
    if (!fiveHour.ok) {
      return deny(fiveHour.code, { five_hour: fiveHour });
    }
    return {
      allow: true,
      code: 'AGY_CONTROLLER_WORKER_REQUEST_ALLOWED',
      no_retry: true,
      weekly_remaining_pct: weekly.observation.remaining_pct,
      within_control_reserve: weekly.observation.remaining_pct <= policy.agy_gemini_weekly_reserve_pct,
      weekly_observation: weekly.observation,
      five_hour_observation: fiveHour.observation,
      receiver_proof: receiver.normalized
    };
  }

  if (action === 'EVALUATE_HANDOVER') {
    if (!currentController) return deny('CURRENT_CONTROLLER_REQUIRED');
    if (currentController.controller_class === 'KNOWLEDGE_CONTROLLER' &&
        policy.knowledge_controller_exempt) {
      return {
        allow: false,
        code: 'KNOWLEDGE_CONTROLLER_EXEMPTION',
        keep_origin: true,
        no_retry: true
      };
    }
    if (currentController.client_kind !== 'codex') {
      return deny('HANDOVER_REQUIRES_CODEX_SOURCE');
    }
    if (!targetController || targetController.client_kind !== 'agy-cli') {
      return deny('HANDOVER_TARGET_MUST_BE_AGY_GEMINI');
    }
    if (originController && !identityContract.controllerIdentityEqual(originController, currentController)) {
      return deny('HANDOVER_ORIGIN_MISMATCH');
    }
    if (targetController.logical_controller_id !== currentController.logical_controller_id) {
      return deny('HANDOVER_LOGICAL_ID_MISMATCH');
    }

    const codexWeekly = selectAuthoritativeObservation(observations, {
      clientKind: 'codex',
      window: 'weekly',
      now,
      policy
    });
    if (!codexWeekly.ok) {
      return deny('CODEX_WEEKLY_QUOTA_UNKNOWN_OR_STALE_NO_SWITCH', { detail: codexWeekly.code });
    }
    const codexTriggered = codexWeekly.observation.exhausted === true ||
      codexWeekly.observation.remaining_pct <= policy.codex_weekly_reserve_pct;
    if (!codexTriggered) {
      return deny('CODEX_WEEKLY_QUOTA_SUFFICIENT_NO_SWITCH', {
        threshold_pct: policy.codex_weekly_reserve_pct,
        remaining_pct: codexWeekly.observation.remaining_pct
      });
    }

    const receiver = identityContract.validateReceiverProof(receiverProof, targetController, { now });
    if (!receiver.ok) return deny(receiver.code);

    const agyWeekly = selectAuthoritativeObservation(observations, {
      clientKind: 'agy-cli',
      window: 'weekly',
      group: 'gemini',
      now,
      policy
    });
    if (!agyWeekly.ok) {
      return deny('AGY_GEMINI_WEEKLY_QUOTA_UNKNOWN_OR_STALE', { detail: agyWeekly.code });
    }
    if (agyWeekly.observation.exhausted === true || agyWeekly.observation.remaining_pct <= 0) {
      return deny('AGY_GEMINI_WEEKLY_EXHAUSTED', { weekly_observation: agyWeekly.observation });
    }
    const fiveHour = checkAgyGemini5hAvailability({ observations, agyQuotaStatus, now, policy });
    if (!fiveHour.ok) {
      return deny(fiveHour.code, { five_hour: fiveHour });
    }

    return {
      allow: true,
      code: 'HANDOVER_TO_AGY_GEMINI_ALLOWED',
      no_retry: true,
      codex_weekly_observation: codexWeekly.observation,
      agy_weekly_observation: agyWeekly.observation,
      agy_five_hour_observation: fiveHour.observation,
      receiver_proof: receiver.normalized,
      ordinary_workers_allowed: agyWeekly.observation.remaining_pct > policy.agy_gemini_weekly_reserve_pct
    };
  }

  // EVALUATE_RETURN_TO_ORIGIN
  if (!originController || !targetController) {
    return deny('RETURN_ORIGIN_AND_TARGET_REQUIRED');
  }
  if (!identityContract.controllerIdentityEqual(originController, targetController)) {
    return deny('RETURN_MUST_RESTORE_ORIGINAL_CODEX');
  }
  const handoverMs = parseIsoMs(handoverAt);
  if (handoverMs === null) {
    return deny('RETURN_HANDOVER_TIMESTAMP_REQUIRED');
  }
  const receiver = identityContract.validateReceiverProof(receiverProof, originController, { now });
  if (!receiver.ok) return deny(receiver.code);

  const codexWeekly = selectAuthoritativeObservation(observations, {
    clientKind: 'codex',
    window: 'weekly',
    now,
    policy
  });
  if (!codexWeekly.ok) {
    return deny('CODEX_RESET_NOT_VERIFIED_NO_RETURN', { detail: codexWeekly.code });
  }
  if (codexWeekly.observation.observed_ms <= handoverMs) {
    return deny('CODEX_RESET_NOT_POST_HANDOVER_NO_RETURN', {
      handover_at: new Date(handoverMs).toISOString(),
      observed_at: codexWeekly.observation.observed_at
    });
  }
  const effectiveResetMs = parseIsoMs(priorResetAt) ?? parseIsoMs(codexWeekly.observation.reset_at);
  if (effectiveResetMs !== null && codexWeekly.observation.observed_ms < effectiveResetMs) {
    return deny('CODEX_RESET_NOT_REACHED_NO_RETURN', {
      reset_at: new Date(effectiveResetMs).toISOString(),
      observed_at: codexWeekly.observation.observed_at
    });
  }
  const returnFloor = policy.codex_weekly_reserve_pct + policy.codex_return_hysteresis_pct;
  if (codexWeekly.observation.exhausted === true || codexWeekly.observation.remaining_pct <= returnFloor) {
    return deny('CODEX_WEEKLY_QUOTA_NOT_RESET_NO_RETURN', {
      required_above_pct: returnFloor,
      remaining_pct: codexWeekly.observation.remaining_pct
    });
  }

  return {
    allow: true,
    code: 'RETURN_TO_ORIGINAL_CODEX_ALLOWED',
    reset_verified: true,
    no_retry: true,
    codex_weekly_observation: codexWeekly.observation,
    receiver_proof: receiver.normalized
  };
}

module.exports = {
  SUPPORTED_USAGE_SOURCES,
  USAGE_WINDOWS,
  EVALUATION_ACTIONS,
  DEFAULT_POLICY,
  normalizePolicy,
  validateUsageObservation,
  selectAuthoritativeObservation,
  checkAgyGemini5hAvailability,
  evaluateControllerAction
};
