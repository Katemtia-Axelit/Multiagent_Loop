'use strict';
/**
 * agy-cli-driver.js
 * ---------------------------------------------------------------------------
 * Thin process adapter (`driver` -> `core`) for the Antigravity CLI executor.
 *
 * - Resolves the `agy` executable via `src/core/workspace-registry.js`
 *   (`tools.agy`, overridable with `CONTROLLER_LOOP_TOOL_AGY`).
 * - Never uses `shell: true`, never mutates global settings, never enables
 *   paid overage, and never persists private reasoning/thinking blocks.
 * - Streams `stream-json` stdout through `src/core/agy-cli-contract.js` into
 *   a bounded sanitized JSONL file under `DATA_ROOT/state/agy-cli/`.
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const registry = require('../core/workspace-registry.js');
const agyContract = require('../core/agy-cli-contract.js');

const DEFAULT_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const DEFAULT_PROBE_TIMEOUT_MS = 15 * 1000;
const MAX_STDERR_BYTES = 32 * 1024;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function resolveAgyExecutable(overrideExe = null) {
  const exe = overrideExe || registry.toolPath('agy');
  if (!exe || typeof exe !== 'string') throw new Error('AGY_TOOL_PATH_UNRESOLVED');
  return path.resolve(exe);
}

function spawnSpec(exe, args) {
  const lower = exe.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs')) {
    return { command: process.execPath, args: [exe, ...args] };
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return { command: comspec, args: ['/d', '/c', exe, ...args] };
  }
  return { command: exe, args };
}

/**
 * Read-only CLI version probe. Makes zero model calls and consumes zero quota.
 */
function probeVersion({ agyExe = null, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  const exe = resolveAgyExecutable(agyExe);
  if (!fs.existsSync(exe)) {
    return { ok: false, code: 'AGY_BINARY_NOT_FOUND', exe_path: exe, version: null };
  }
  const spec = spawnSpec(exe, ['--version']);
  const result = cp.spawnSync(spec.command, spec.args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    shell: false
  });
  if (result.error) {
    return {
      ok: false,
      code: String(result.error.code || 'AGY_PROBE_SPAWN_FAILED'),
      exe_path: exe,
      version: null
    };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      code: 'AGY_PROBE_NONZERO_' + String(result.status),
      exe_path: exe,
      version: null
    };
  }
  const version = agyContract.redactSecrets((result.stdout || '').split(/\r?\n/).find(Boolean) || '', 80) || null;
  return { ok: true, code: 'AGY_CLI_READY', exe_path: exe, version };
}

const NATIVE_USAGE_BUCKETS = Object.freeze({
  'gemini-weekly': Object.freeze({ group: 'gemini', window: 'weekly' }),
  'gemini-5h': Object.freeze({ group: 'gemini', window: '5h' }),
  '3p-weekly': Object.freeze({ group: 'claude-third-party', window: 'weekly' }),
  '3p-5h': Object.freeze({ group: 'claude-third-party', window: '5h' })
});

function normalizeUsageNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : null;
}

function fractionToPercent(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    return null;
  }
  if (fraction === 0) return 0;
  if (fraction === 1) return 100;
  const text = String(fraction);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (match) {
    const digits = (match[1] + (match[2] || '')).replace(/^0+(?=\d)/, '');
    const scale = (match[2] || '').length - 2;
    if (scale <= 0) {
      return Number(digits + '0'.repeat(-scale));
    }
    const split = digits.length - scale;
    const scaled = split > 0
      ? digits.slice(0, split) + '.' + digits.slice(split)
      : '0.' + '0'.repeat(-split) + digits;
    const pct = Number(scaled);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100) return pct;
  }
  return fraction * 100;
}

function resolveNativeUsageGroupName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim().toLowerCase();
  if (trimmed === 'gemini models') return 'gemini';
  if (trimmed === 'claude and gpt models') return 'claude-third-party';
  return null;
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractNativeUsageObservations(parsed, observedAt, evidenceSha) {
  if (!isPlainObject(parsed.command) ||
      parsed.status !== 'SUCCESS' ||
      parsed.command.name !== 'usage' ||
      !isPlainObject(parsed.command.data) ||
      !Array.isArray(parsed.command.data.groups)) {
    return { ok: false, code: 'AGY_USAGE_FIELDS_UNAVAILABLE', observations: [] };
  }

  const observations = [];
  const seenBucketIds = new Set();
  const seenGroupWindows = new Set();

  for (const groupEntry of parsed.command.data.groups) {
    if (!isPlainObject(groupEntry)) {
      return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
    }
    const group = resolveNativeUsageGroupName(groupEntry.name);
    if (!group) {
      return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
    }
    if (!Array.isArray(groupEntry.buckets)) {
      return { ok: false, code: 'AGY_USAGE_FIELDS_UNAVAILABLE', observations: [] };
    }
    for (const bucket of groupEntry.buckets) {
      if (!isPlainObject(bucket)) {
        return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
      }
      const bucketId = typeof bucket.id === 'string' ? bucket.id : null;
      const spec = bucketId && Object.prototype.hasOwnProperty.call(NATIVE_USAGE_BUCKETS, bucketId)
        ? NATIVE_USAGE_BUCKETS[bucketId]
        : null;
      if (!spec) {
        return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
      }
      if (spec.group !== group || bucket.window !== spec.window) {
        return { ok: false, code: 'AGY_USAGE_BUCKET_MISMATCH', observations: [] };
      }
      const groupWindowKey = `${group}:${spec.window}`;
      if (seenBucketIds.has(bucketId) || seenGroupWindows.has(groupWindowKey)) {
        return { ok: false, code: 'AGY_USAGE_DUPLICATE_BUCKET', observations: [] };
      }
      const remainingPct = fractionToPercent(bucket.remaining_fraction);
      if (remainingPct === null) {
        return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
      }
      let resetAt = null;
      if (bucket.reset_time !== undefined && bucket.reset_time !== null) {
        resetAt = normalizeUsageResetIso(bucket.reset_time);
        if (!resetAt) {
          return { ok: false, code: 'AGY_USAGE_RESET_TIME_INVALID', observations: [] };
        }
      }
      let exhausted = remainingPct === 0;
      if (bucket.exhausted !== undefined) {
        if (typeof bucket.exhausted !== 'boolean') {
          return { ok: false, code: 'AGY_USAGE_BUCKET_INVALID', observations: [] };
        }
        if (bucket.exhausted !== (remainingPct === 0)) {
          return { ok: false, code: 'AGY_USAGE_CONTRADICTORY_BUCKET', observations: [] };
        }
        exhausted = bucket.exhausted;
      }
      seenBucketIds.add(bucketId);
      seenGroupWindows.add(groupWindowKey);
      observations.push({
        source: 'AGY_CLI_USAGE_JSON',
        client_kind: 'agy-cli',
        group,
        window: spec.window,
        bucket_id: bucketId,
        observed_at: observedAt,
        remaining_pct: remainingPct,
        exhausted,
        reset_at: resetAt,
        evidence_sha256: evidenceSha
      });
    }
  }

  if (!observations.length) {
    return { ok: false, code: 'AGY_USAGE_FIELDS_UNAVAILABLE', observations: [] };
  }
  return { ok: true, code: 'AGY_USAGE_OBSERVED', observations };
}

function normalizeUsageResetIso(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function extractWindowEntry(raw, fallbackGroup, observedAt, evidenceSha) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const rawGroup = raw.group || raw.provider_group || raw.providerGroup ||
    (typeof raw.model === 'string' ? agyContract.providerGroupOf(raw.model) : null) || fallbackGroup;
  const group = ['gemini', 'claude-third-party'].includes(rawGroup)
    ? rawGroup
    : (rawGroup && rawGroup.includes('gemini') ? 'gemini'
      : rawGroup && rawGroup.includes('claude') ? 'claude-third-party' : null);
  if (!group) return [];

  const out = [];
  const windows = [
    ['weekly', raw.weekly || raw.windows?.weekly || null],
    ['5h', raw['5h'] || raw.five_hour || raw.windows?.['5h'] || raw.windows?.five_hour || null]
  ];
  for (const [windowName, winObj] of windows) {
    if (!winObj || typeof winObj !== 'object' || Array.isArray(winObj)) continue;
    const remainingPct = normalizeUsageNumber(
      winObj.remaining_pct ?? winObj.remaining_percent ?? winObj.percent_remaining ?? winObj.remaining
    );
    const exhausted = typeof winObj.exhausted === 'boolean'
      ? winObj.exhausted
      : (remainingPct === 0 ? true : (remainingPct !== null ? false : null));
    if (remainingPct === null && exhausted === null) continue;
    out.push({
      source: 'AGY_CLI_USAGE_JSON',
      client_kind: 'agy-cli',
      group,
      window: windowName,
      observed_at: observedAt,
      remaining_pct: remainingPct,
      exhausted,
      reset_at: normalizeUsageResetIso(winObj.reset_at ?? winObj.resets_at ?? winObj.resetAt ?? null),
      evidence_sha256: evidenceSha
    });
  }
  return out;
}

/**
 * Read-only account usage probe via `agy usage --json`.
 * Never infers remaining quota from invocation token usage, never logs
 * credentials, and never enables paid overage. Fails closed (`UNKNOWN`) on any
 * missing, non-zero, unparseable, or incomplete response.
 */
function probeUsage({
  agyExe = null,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  now = () => new Date(),
  spawnSyncFn = cp.spawnSync
} = {}) {
  const observedAt = (now instanceof Date ? now : now()).toISOString();
  const exe = resolveAgyExecutable(agyExe);
  if (spawnSyncFn === cp.spawnSync && !fs.existsSync(exe)) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: 'AGY_BINARY_NOT_FOUND',
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      observations: [],
      groups: {},
      no_retry: true
    };
  }
  const spec = spawnSpec(exe, ['usage', '--json']);
  let result;
  try {
    result = spawnSyncFn(spec.command, spec.args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      shell: false
    });
  } catch (error) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: String(error?.code || 'AGY_USAGE_PROBE_SPAWN_FAILED'),
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      observations: [],
      groups: {},
      no_retry: true
    };
  }
  if (result?.error) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: String(result.error.code || 'AGY_USAGE_PROBE_SPAWN_FAILED'),
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      error_summary: agyContract.redactSecrets(result.error.message || '', 200),
      observations: [],
      groups: {},
      no_retry: true
    };
  }
  if (result?.status !== 0) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: 'AGY_USAGE_PROBE_NONZERO_' + String(result?.status ?? 'UNKNOWN'),
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      error_summary: agyContract.redactSecrets(result?.stderr || result?.stdout || '', 200),
      observations: [],
      groups: {},
      no_retry: true
    };
  }

  let parsed;
  const rawStdout = String(result.stdout || '');
  try {
    parsed = JSON.parse(rawStdout);
  } catch {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: 'AGY_USAGE_JSON_INVALID',
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      observations: [],
      groups: {},
      no_retry: true
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: 'AGY_USAGE_JSON_INVALID',
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      observations: [],
      groups: {},
      no_retry: true
    };
  }

  const evidenceSha = crypto.createHash('sha256')
    .update(agyContract.redactSecrets(rawStdout, 256 * 1024))
    .digest('hex')
    .toUpperCase();
  const hasNativeEnvelope = Object.prototype.hasOwnProperty.call(parsed, 'command');
  let observations = [];
  if (hasNativeEnvelope) {
    const native = extractNativeUsageObservations(parsed, observedAt, evidenceSha);
    if (!native.ok) {
      return {
        ok: false,
        status: 'UNKNOWN',
        code: native.code,
        source: 'AGY_CLI_USAGE_JSON',
        observed_at: observedAt,
        evidence_sha256: evidenceSha,
        observations: [],
        groups: {},
        no_retry: true
      };
    }
    observations = native.observations;
  } else if (Array.isArray(parsed.groups)) {
    for (const entry of parsed.groups) {
      observations.push(...extractWindowEntry(entry, null, observedAt, evidenceSha));
    }
  } else if (parsed.groups && typeof parsed.groups === 'object') {
    for (const [groupKey, entry] of Object.entries(parsed.groups)) {
      observations.push(...extractWindowEntry(entry, groupKey, observedAt, evidenceSha));
    }
  } else {
    observations.push(...extractWindowEntry(parsed, null, observedAt, evidenceSha));
  }

  if (!observations.length) {
    return {
      ok: false,
      status: 'UNKNOWN',
      code: 'AGY_USAGE_FIELDS_UNAVAILABLE',
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: observedAt,
      evidence_sha256: evidenceSha,
      observations: [],
      groups: {},
      no_retry: true
    };
  }

  const groups = {};
  for (const obs of observations) {
    groups[obs.group] = groups[obs.group] || {};
    groups[obs.group][obs.window] = {
      remaining_pct: obs.remaining_pct,
      exhausted: obs.exhausted,
      reset_at: obs.reset_at
    };
  }

  return {
    ok: true,
    status: 'OBSERVED',
    code: 'AGY_USAGE_OBSERVED',
    source: 'AGY_CLI_USAGE_JSON',
    observed_at: observedAt,
    evidence_sha256: evidenceSha,
    observations,
    groups,
    no_retry: true
  };
}

/**
 * Execute one Antigravity CLI turn (`plan`, `build`, or `agent`) and capture
 * sanitized `stream-json` events into `DATA_ROOT/state/agy-cli/<TOKEN>.<phase>.events.jsonl`.
 */
function executeAgyRun({
  root,
  taskToken,
  phase,
  workspace,
  model,
  effort,
  conversationId = null,
  prompt,
  planToken = null,
  localInvocationId,
  promptDelivery = agyContract.DEFAULT_PROMPT_DELIVERY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  agyExe = null
} = {}) {
  if (!root || !agyContract.TOKEN.test(taskToken || '')) {
    return Promise.reject(new Error('AGY_DRIVER_IDENTITY_INVALID'));
  }
  if (!agyContract.isValidLocalInvocationId(localInvocationId)) {
    return Promise.reject(new Error('AGY_LOCAL_INVOCATION_ID_INVALID'));
  }
  try { require('../core/stopped-writer-recovery.js').assertTaskNotFenced(root, taskToken); }
  catch (error) { return Promise.reject(error); }

  const exe = resolveAgyExecutable(agyExe);
  const built = agyContract.buildAgyArgs({
    phase,
    model,
    effort,
    conversationId,
    prompt,
    promptDelivery
  });

  const eventsDir = path.join(root, 'state', 'agy-cli');
  const eventsFile = path.join(eventsDir, `${taskToken}.${phase}.events.jsonl`);
  fs.mkdirSync(eventsDir, { recursive: true });

  // Exclusive create prevents silently overwriting an existing phase stream.
  let eventsFd;
  try {
    eventsFd = fs.openSync(eventsFile, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      return Promise.reject(new Error('AGY_EVENTS_FILE_ALREADY_EXISTS_NO_RETRY'));
    }
    return Promise.reject(error);
  }

  let eventsBytes = 0;
  let eventsTruncated = false;
  let eventsDroppedCount = 0;
  let firstTruncatedSeq = null;
  let seq = 0;
  let visibleDeltaChars = 0;
  const parsedEvents = [];
  let stdoutRemainder = '';
  let stderrText = '';
  let timedOut = false;
  let spawnError = null;
  let settled = false;

  function persistSanitizedEvent(ev) {
    if (!ev || eventsFd === null) return;
    const diskRecord = { ...ev };
    delete diskRecord._visible_response;
    delete diskRecord._visible_delta;
    const line = JSON.stringify(diskRecord) + '\n';
    const bytes = Buffer.byteLength(line, 'utf8');
    if (eventsBytes + bytes > agyContract.MAX_EVENTS_FILE_BYTES) {
      eventsTruncated = true;
      eventsDroppedCount++;
      if (firstTruncatedSeq === null && Number.isInteger(ev.seq)) {
        firstTruncatedSeq = ev.seq;
      }
      return;
    }
    fs.writeSync(eventsFd, line, null, 'utf8');
    eventsBytes += bytes;
  }

  function processLine(rawLine) {
    const ev = agyContract.parseStreamJsonLine(rawLine, { workspace, seq: ++seq });
    if (!ev) return;
    if (typeof ev._visible_delta === 'string') {
      visibleDeltaChars += ev._visible_delta.length;
      if (visibleDeltaChars > agyContract.MAX_VISIBLE_STREAM_CHARS) {
        ev._visible_delta = null;
        ev.visible_delta_truncated = true;
      }
    }
    parsedEvents.push(ev);
    persistSanitizedEvent(ev);
  }

  function closeEventsFd() {
    if (eventsFd !== null) {
      try { fs.fsyncSync(eventsFd); } catch {}
      try { fs.closeSync(eventsFd); } catch {}
      eventsFd = null;
    }
  }

  return new Promise((resolve) => {
    const spec = spawnSpec(exe, built.args);
    let child;
    try {
      child = cp.spawn(spec.command, spec.args, {
        cwd: workspace,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env }
      });
    } catch (error) {
      spawnError = error;
      const reduced = agyContract.reduceStreamEvents(parsedEvents, {
        requestedModel: built.model,
        taskToken,
        planToken,
        phase
      });
      const streamAnomaly = agyContract.summarizeStreamAnomaly(parsedEvents, reduced, {
        eventsTruncated,
        eventsDroppedCount,
        firstTruncatedSeq
      });
      closeEventsFd();
      resolve({
        local_invocation_id: localInvocationId,
        prompt_delivery: built.prompt_delivery,
        prompt_sha256: built.prompt_sha256,
        prompt_chars: built.prompt_chars,
        requested_model: built.model,
        requested_effort: built.effort,
        exit_code: null,
        signal: null,
        timed_out: false,
        spawn_error: error,
        stderr: '',
        events_file: eventsFile,
        events_sha256: sha256File(eventsFile),
        events_truncated: eventsTruncated,
        events_dropped_count: eventsDroppedCount,
        first_truncated_seq: firstTruncatedSeq,
        stream_anomaly: streamAnomaly,
        visible_excerpt: null,
        reduced
      });
      return;
    }

    if (built.stdin_payload !== null) {
      child.stdin.write(built.stdin_payload, 'utf8');
    }
    child.stdin.end();

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdoutRemainder += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutRemainder.indexOf('\n')) >= 0) {
        const line = stdoutRemainder.slice(0, idx);
        stdoutRemainder = stdoutRemainder.slice(idx + 1);
        processLine(line);
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderrText.length < MAX_STDERR_BYTES) {
        stderrText += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES - stderrText.length);
      }
    });

    const finalize = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdoutRemainder.trim()) {
        processLine(stdoutRemainder);
        stdoutRemainder = '';
      }
      const reduced = agyContract.reduceStreamEvents(parsedEvents, {
        requestedModel: built.model,
        taskToken,
        planToken,
        phase
      });
      const streamAnomaly = agyContract.summarizeStreamAnomaly(parsedEvents, reduced, {
        eventsTruncated,
        eventsDroppedCount,
        firstTruncatedSeq
      });
      const visibleExcerpt = (reduced.visible_response_truncated === true || reduced.result_is_error === true || eventsTruncated) &&
        typeof reduced.visible_response === 'string' && reduced.visible_response.length > 0
        ? agyContract.sanitizeVisibleExcerpt(reduced.visible_response)
        : null;
      const shouldPersistProjection = !eventsTruncated && !reduced.conversation_mismatch &&
        typeof reduced.visible_response === 'string' && reduced.visible_response.length > 0 && (
          (reduced.visible_response_source === 'agent_response' && !reduced.result_is_error) ||
          (reduced.visible_response_source === 'result' && reduced.visible_response_truncated === true)
        );
      if (shouldPersistProjection) {
        const projection = agyContract.sanitizeVisibleResponse(reduced.visible_response, agyContract.MAX_VISIBLE_STREAM_CHARS);
        const projectionSha256 = typeof projection.text === 'string' ? agyContract.sha256(projection.text) : null;
        const lengthVerified = !projection.truncated && !projection.redacted &&
          typeof projection.text === 'string' && projection.text.length === reduced.response_chars;
        const sha256Verified = !projection.truncated && !projection.redacted &&
          Boolean(projectionSha256 && reduced.response_sha256 && projectionSha256 === reduced.response_sha256);
        const hasValidTerminalToken = phase === 'plan'
          ? reduced.plan_token_last_line === true
          : reduced.terminal_last_line_token === true;
        const terminalVerifiable = Boolean(
          !reduced.result_is_error &&
          !reduced.conversation_mismatch &&
          streamAnomaly.tool_error_count === 0 &&
          agyContract.isValidUuid(reduced.conversation_id) &&
          reduced.model_verified === true &&
          !projection.truncated &&
          !projection.redacted &&
          lengthVerified &&
          sha256Verified &&
          hasValidTerminalToken
        );
        persistSanitizedEvent({
          type: 'visible_stream_projection',
          conversation_id: reduced.conversation_id,
          projection_source: reduced.visible_response_source,
          projection_max_chars: agyContract.MAX_VISIBLE_STREAM_CHARS,
          response_sha256: reduced.response_sha256,
          response_chars: reduced.response_chars,
          projection_chars: typeof projection.text === 'string' ? projection.text.length : 0,
          projection_sha256: projectionSha256,
          redacted: projection.redacted,
          length_verified: lengthVerified,
          sha256_verified: sha256Verified,
          diagnostic_only: !terminalVerifiable,
          terminal_verifiable: terminalVerifiable,
          visible_response_sanitized: projection.text,
          visible_response_truncated: projection.truncated
        });
      }
      if (streamAnomaly.stream_ambiguous && !eventsTruncated) {
        persistSanitizedEvent({
          type: 'visible_diagnostic_summary',
          conversation_id: reduced.conversation_id,
          stream_anomaly: streamAnomaly,
          visible_excerpt: visibleExcerpt
        });
      }
      const finalStreamAnomaly = agyContract.summarizeStreamAnomaly(parsedEvents, reduced, {
        eventsTruncated,
        eventsDroppedCount,
        firstTruncatedSeq
      });
      closeEventsFd();
      resolve({
        local_invocation_id: localInvocationId,
        prompt_delivery: built.prompt_delivery,
        prompt_sha256: built.prompt_sha256,
        prompt_chars: built.prompt_chars,
        requested_model: built.model,
        requested_effort: built.effort,
        exit_code: code,
        signal: signal || null,
        timed_out: timedOut,
        spawn_error: spawnError,
        stderr: agyContract.redactSecrets(stderrText, 2000),
        events_file: eventsFile,
        events_sha256: sha256File(eventsFile),
        events_truncated: eventsTruncated,
        events_dropped_count: eventsDroppedCount,
        first_truncated_seq: firstTruncatedSeq,
        stream_anomaly: finalStreamAnomaly,
        visible_excerpt: visibleExcerpt,
        reduced
      });
    };

    child.once('error', (error) => {
      spawnError = error;
      finalize(null, null);
    });

    child.once('close', (code, signal) => {
      finalize(code, signal);
    });
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  resolveAgyExecutable,
  probeVersion,
  probeUsage,
  executeAgyRun
};
