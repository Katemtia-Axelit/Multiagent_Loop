'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isValidUuid, isValidLocalInvocationId, resolveAgyProfile, scanSecretPatterns } = require('./agy-cli-contract.js');
const hash = data => crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const check = (condition, code) => { if (!condition) throw Error(code); };
const tokenPattern = /^[A-Z][A-Z0-9_]{2,150}$/;
const SHA256_RE = /^[A-F0-9]{64}$/;
const PARTIAL_HANDOFF_KIND = 'AGY_STOPPED_PARTIAL_HANDOFF';
const PARTIAL_HANDOFF_CLASSIFICATIONS = Object.freeze({
  COMPLETE_VERIFIED_PLAN: 'COMPLETE_VERIFIED_PLAN',
  BOUNDED_PARTIAL_VISIBLE: 'BOUNDED_PARTIAL_VISIBLE',
  NO_USABLE_OUTPUT: 'NO_USABLE_OUTPUT'
});
const MAX_PARTIAL_EXCERPT_CHARS = 6000;
const MAX_EVIDENCE_FILE_BYTES = 4 * 1024 * 1024;
const ACTIVE_RUNTIME_STATUSES = new Set([
  'STARTING',
  'RUNNER_STARTING',
  'RUNNER_RUNNING',
  'RECEIPT_RECONCILIATION_FAILED'
]);

function normalizeWorkspace(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cursorDrivePath = value.trim().match(/^\/([a-z]):[\\/](.*)$/i);
  const normalized = cursorDrivePath
    ? cursorDrivePath[1] + ':\\' + cursorDrivePath[2].replace(/[\\/]+/g, '\\')
    : value.trim();
  return path.resolve(normalized).toLowerCase();
}

function readRegularBoundedFile(filePath, maxBytes, errorCode) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw Error(errorCode + '_MISSING');
    throw error;
  }
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size >= 0 && stat.size <= maxBytes, errorCode + '_UNSAFE');
  return fs.readFileSync(filePath);
}

function readOptionalRegularJson(filePath, errorCode, maxBytes = 1024 * 1024) {
  try {
    fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const bytes = readRegularBoundedFile(filePath, maxBytes, errorCode);
  try {
    return { parsed: JSON.parse(bytes.toString('utf8')), sha256: hash(bytes) };
  } catch {
    throw Error(errorCode + '_INVALID_JSON');
  }
}

function partialHandoffPaths(root, token) {
  check(tokenPattern.test(token), 'AGY_PARTIAL_HANDOFF_TOKEN_INVALID');
  const dir = path.join(root, 'state', 'agy-partial-handoffs');
  return {
    manifestFile: path.join(dir, token + '.json'),
    excerptFile: path.join(dir, token + '.partial.md'),
    manifestRel: `state/agy-partial-handoffs/${token}.json`,
    excerptRel: `state/agy-partial-handoffs/${token}.partial.md`
  };
}

function assertSecretClean(text, code = 'AGY_PARTIAL_HANDOFF_SECRET_REJECTED') {
  const scan = scanSecretPatterns(text);
  check(scan.ok, code);
}

function assembleBoundedPartialExcerpt({ prefix, head, tail, responseChars, visibleTruncated, maxChars = MAX_PARTIAL_EXCERPT_CHARS }) {
  const safeMax = Number.isInteger(maxChars) && maxChars >= 256 && maxChars <= MAX_PARTIAL_EXCERPT_CHARS
    ? maxChars
    : MAX_PARTIAL_EXCERPT_CHARS;
  const gapMarker = '\n...[TRUNCATED_OMITTED_TEXT_NOT_RECONSTRUCTED]...\n';
  const primary = typeof prefix === 'string' && prefix.length > 0
    ? prefix
    : (typeof head === 'string' && head.length > 0 ? head : '');
  const trailing = typeof tail === 'string' && tail.length > 0 ? tail : '';
  check(primary.length > 0 || trailing.length > 0, 'AGY_PARTIAL_HANDOFF_NO_VISIBLE_TEXT');
  if (!trailing) {
    if (primary.length <= safeMax) return { text: primary, truncated: Boolean(visibleTruncated || primary.length < responseChars) };
    const headKeep = Math.max(128, safeMax - gapMarker.length);
    return { text: primary.slice(0, headKeep) + gapMarker, truncated: true };
  }
  if (!primary) {
    if (trailing.length <= safeMax) return { text: trailing, truncated: true };
    const tailKeep = Math.max(128, safeMax - gapMarker.length);
    return { text: gapMarker + trailing.slice(-tailKeep), truncated: true };
  }
  if (primary.endsWith(trailing) && primary.length >= responseChars && !visibleTruncated) {
    if (primary.length <= safeMax) return { text: primary, truncated: false };
  }
  // Never fabricate or reconstruct unverified middle text between bounded segments.
  const combinedDirect = primary.endsWith(trailing) ? primary : null;
  if (combinedDirect && combinedDirect.length <= safeMax) {
    return { text: combinedDirect, truncated: Boolean(visibleTruncated || combinedDirect.length < responseChars) };
  }
  const available = Math.max(256, safeMax - gapMarker.length);
  const headBudget = Math.floor(available * 0.65);
  const tailBudget = available - headBudget;
  const boundedHead = primary.slice(0, headBudget);
  const boundedTail = trailing.slice(-tailBudget);
  return { text: boundedHead + gapMarker + boundedTail, truncated: true };
}

// Recover only the public result projection. The original journal and event
// stream stay immutable. A matching full-response digest is mandatory.
function verifyPublicPlan(root, token, task, journal) {
  check(tokenPattern.test(token) && task?.task_token === token &&
    task.executor === 'agy-cli' && task.mode === 'Plan' &&
    journal?.task_token === token && journal.task_id === task.task_id &&
    journal.status === 'FAILED_UNKNOWN_NO_RETRY' &&
    journal.error_code === 'AGY_RESPONSE_TOKEN_MISMATCH' &&
    journal.submission_state === 'UNKNOWN' && journal.no_retry === true &&
    journal.exit_code === 0 && journal.model_verified === true &&
    typeof task.workspace === 'string' && path.resolve(journal.workspace) === path.resolve(task.workspace) &&
    isValidUuid(journal.conversation_id) && isValidLocalInvocationId(journal.local_invocation_id) &&
    journal.requested_model === resolveAgyProfile(task.phase_model_profiles?.plan || task.plan_model_profile || task.model_profile).model &&
    journal.requested_model === journal.observed_model &&
    journal.visible_response_truncated === true && journal.events_truncated === false,
  'AGY_PUBLIC_PLAN_IDENTITY_INVALID');
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  check(path.resolve(journal.events_file) === path.resolve(eventsFile) &&
    hash(fs.readFileSync(eventsFile)) === journal.events_sha256, 'AGY_PUBLIC_PLAN_EVENTS_CHANGED');
  const events = fs.readFileSync(eventsFile, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const one = type => {
    const rows = events.filter(e => e.type === type);
    check(rows.length === 1, 'AGY_PUBLIC_PLAN_EVENT_NOT_UNIQUE');
    return rows[0];
  };
  const init = one('init'), result = one('result'), summary = one('visible_diagnostic_summary');
  check(init.conversation_id === journal.conversation_id && init.model === journal.observed_model &&
    result.conversation_id === journal.conversation_id && result.status === 'SUCCESS' &&
    result.is_error === false && result.visible_response_truncated === true &&
    summary.conversation_id === journal.conversation_id &&
    summary.stream_anomaly?.reason_codes?.length === 1 &&
    summary.stream_anomaly.reason_codes[0] === 'TRUNCATED_DISK_PROJECTION' &&
    !events.some(e => (e.conversation_id && e.conversation_id !== journal.conversation_id) ||
      (e.type === 'step_update' && e.is_error === true)), 'AGY_PUBLIC_PLAN_STREAM_INVALID');
  const prefix = result.visible_response_sanitized, tail = summary.visible_excerpt?.tail;
  let body = null;
  if (typeof prefix === 'string' && typeof tail === 'string' && prefix.length > 0 &&
      tail.length > 0 && result.response_chars <= 65536) {
    let overlap = Math.min(prefix.length, tail.length);
    while (overlap && prefix.slice(-overlap) !== tail.slice(0, overlap)) overlap--;
    if (overlap > 0 && (prefix.length + tail.length - overlap) === result.response_chars) {
      body = prefix + tail.slice(overlap);
    }
  }
  if (body === null) {
    const projections = events.filter(e => e.type === 'visible_stream_projection');
    check(projections.length === 1, 'AGY_PUBLIC_PLAN_PROJECTION_INVALID');
    const proj = projections[0];
    check(proj.conversation_id === journal.conversation_id &&
      proj.visible_response_truncated === false &&
      proj.redacted !== true &&
      proj.diagnostic_only !== true &&
      proj.length_verified !== false &&
      proj.sha256_verified !== false &&
      proj.response_chars === result.response_chars &&
      proj.response_sha256 === result.response_sha256 &&
      result.response_chars <= 65536 &&
      typeof proj.visible_response_sanitized === 'string' &&
      proj.visible_response_sanitized.length === result.response_chars,
    'AGY_PUBLIC_PLAN_PROJECTION_INVALID');
    body = proj.visible_response_sanitized;
  }
  check(typeof body === 'string' && body.length === result.response_chars && hash(body) === result.response_sha256 &&
    tokenPattern.test(journal.plan_token || '') && (!task.plan_token || journal.plan_token === task.plan_token) &&
    body.trimEnd().split(/\r?\n/).at(-1) === 'PLAN_TOKEN: ' + journal.plan_token &&
    body.includes(task.task_id) && body.includes(token), 'AGY_PUBLIC_PLAN_HASH_OR_FOOTER_INVALID');
  return { body, sha256: hash(body), events_sha256: journal.events_sha256 };
}

function recoveryPath(root, token) {
  check(tokenPattern.test(token), 'AGY_PUBLIC_PLAN_TOKEN_INVALID');
  return path.join(root, 'state', 'agy-plan-recoveries', token + '.json');
}
function readEffectiveAgyPlan(root, token, task) {
  const file = recoveryPath(root, token);
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  if (!fs.existsSync(journalFile)) return null;
  const journal = json(journalFile);
  if (!fs.existsSync(file)) return journal;
  const record = json(file), verified = verifyPublicPlan(root, token, task, journal);
  const planFile = path.join(root, 'state', 'agy-plans', token + '.plan.md');
  check(record.kind === 'VERIFIED_PUBLIC_PLAN_PROJECTION_RECOVERY' && record.no_retry === true &&
    record.task_id === task.task_id && record.task_token === token &&
    record.journal_sha256 === hash(fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.json'))) &&
    record.events_sha256 === verified.events_sha256 && record.plan_sha256 === verified.sha256 &&
    record.plan_file === planFile && hash(fs.readFileSync(planFile)) === verified.sha256,
  'AGY_PUBLIC_PLAN_RECOVERY_CHANGED');
  if (record.workspace_baseline_sha256) {
    readBoundAgyBaseline(root, token, {
      expected_workspace: task.workspace,
      derived_scope_base: { head: journal.baseline_head, sha256: record.workspace_baseline_sha256 }
    });
  }
  return { ...journal, status: 'COMPLETED', submission_state: 'SUBMITTED',
    response_sha256: verified.sha256, response_chars: verified.body.length,
    plan_file: planFile, plan_sha256: verified.sha256, recovery_evidence_file: file };
}
// A failed local runner may omit its dispatch receipt even though the exact
// public CLI result proves execution. Keep that distinction in the evidence.
function readEffectiveAgyDispatch(root, token, task) {
  const receipt = path.join(root, 'dispatches', token + '.json');
  if (fs.existsSync(receipt)) return json(receipt);
  const recovery = recoveryPath(root, token);
  if (!fs.existsSync(recovery)) return null;
  const journal = readEffectiveAgyPlan(root, token, task);
  const envelopeFile = path.join(root, 'envelopes', token + '.json');
  const taskFile = path.join(root, 'tasks', token + '.json');
  const intentFile = path.join(root, 'state', 'dispatch-auto', token + '.json');
  const runtimeFile = path.join(root, 'state', 'dispatch-auto-runtime', token + '.json');
  const envelope = json(envelopeFile), intent = json(intentFile), runtime = json(runtimeFile);
  const envelopeSha = hash(fs.readFileSync(envelopeFile));
  check(journal?.recovery_evidence_file === recovery && envelope.task_id === task.task_id &&
    envelope.task_token === token && envelope.executor === 'agy-cli' && envelope.mode === 'Plan' &&
    path.resolve(envelope.workspace) === path.resolve(task.workspace) &&
    hash(fs.readFileSync(taskFile)) === envelopeSha && hash(envelope.prompt) === journal.canonical_prompt_sha256 &&
    intent.task_id === task.task_id && intent.task_token === token && intent.executor === 'agy-cli' &&
    intent.requested_mode === 'Plan' && intent.status === 'SEND_INTENT_NO_AUTO_RETRY' &&
    intent.envelope_sha256 === envelopeSha && runtime.task_id === task.task_id &&
    runtime.task_token === token && runtime.envelope_sha256 === envelopeSha &&
    runtime.status === 'DECISION_REQUIRED' && runtime.runner_exit_code === 2 &&
    runtime.no_retry === true && runtime.receipt_missing === true &&
    runtime.runner_received_task_token === token && runtime.runner_receive_result === 'ACCEPTED' &&
    typeof runtime.runner_exited_at === 'string', 'AGY_RECOVERED_DISPATCH_EVIDENCE_INVALID');
  return { status: 'AGY_PUBLIC_RESULT_VERIFIED', executor: 'agy-cli', verified_mode: 'Plan',
    task_id: task.task_id, task_token: token, conversation_id: journal.conversation_id,
    envelope_sha256: envelopeSha, evidence_file: recovery, no_retry: true };
}
// A dirty workspace is recoverable only against the exact pre-dispatch snapshot
// already bound to this task. Git status alone cannot establish content identity.
function readBoundAgyBaseline(root, token, binding) {
  check(/^[A-Z0-9_]{12,110}$/.test(token || ''), 'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  const file = path.join(root, 'state', 'frozen-build-scopes', token + '.base.json');
  const bytes = readRegularBoundedFile(file, 2 * 1024 * 1024, 'AGY_PUBLIC_PLAN_BASELINE');
  check(hash(bytes) === binding?.derived_scope_base?.sha256, 'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  const frozen = JSON.parse(bytes.toString('utf8'));
  check(frozen.task_token === token && frozen.head === binding.derived_scope_base.head &&
    normalizeWorkspace(frozen.workspace) === normalizeWorkspace(binding.expected_workspace),
  'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  return frozen;
}

function verifyAgyRecoveryWorkspace(root, token, binding, current, expectedHead) {
  check(current && current.head === expectedHead && Array.isArray(current.dirty),
    'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  if (!binding?.derived_scope_base) {
    check(current.dirty.length === 0, 'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
    return null;
  }
  const frozen = readBoundAgyBaseline(root, token, binding);
  check(frozen.head === expectedHead && Array.isArray(frozen.dirty) &&
    frozen.dirty.every(item => typeof item.path === 'string' &&
      SHA256_RE.test(item.sha256 || '')) &&
    JSON.stringify(frozen.dirty) === JSON.stringify(current.dirty),
  'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  return binding.derived_scope_base.sha256;
}

function recoverAgyPublicPlan(root, token, task, binding, baseline, confirmedSha) {
  check(binding?.executor === 'agy-cli' && binding.state === 'ARMED' && binding.phase === 'PlanReady' &&
    binding.task_id === task.task_id && binding.task_token === token && binding.plan_token === task.plan_token &&
    path.resolve(binding.expected_workspace) === path.resolve(task.workspace) &&
    !fs.existsSync(path.join(root, 'state', 'agy-build-invocations', token + '.json')) &&
    !fs.existsSync(path.join(root, 'collections', token + '.json')),
  'AGY_PUBLIC_PLAN_RECOVERY_BINDING_INVALID');
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  const journal = json(journalFile), verified = verifyPublicPlan(root, token, task, journal);
  check(confirmedSha === verified.sha256, 'AGY_PUBLIC_PLAN_REVIEW_HASH_MISMATCH');
  const base = baseline(task.workspace);
  const baselineSha = verifyAgyRecoveryWorkspace(root, token, binding, base, journal.baseline_head);
  const planFile = path.join(root, 'state', 'agy-plans', token + '.plan.md');
  const file = recoveryPath(root, token);
  check(!fs.existsSync(file) && !fs.existsSync(planFile), 'AGY_PUBLIC_PLAN_RECOVERY_EXISTS_NO_RETRY');
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(planFile, verified.body, { flag: 'wx' });
  const record = { kind: 'VERIFIED_PUBLIC_PLAN_PROJECTION_RECOVERY', task_id: task.task_id,
    task_token: token, journal_sha256: hash(fs.readFileSync(journalFile)),
    events_sha256: verified.events_sha256, plan_sha256: verified.sha256, plan_file: planFile,
    ...(baselineSha ? { workspace_baseline_sha256: baselineSha } : {}),
    no_retry: true, reviewed_at: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return record;
}

/**
 * Read-only classification of a stopped `FAILED_UNKNOWN_NO_RETRY` AGY Plan
 * invocation against immutable disk artifacts:
 *   - COMPLETE_VERIFIED_PLAN: delegates to PR302 `verifyPublicPlan`
 *   - BOUNDED_PARTIAL_VISIBLE: 1955-like non-ambiguous partial sanitized text
 *   - NO_USABLE_OUTPUT: 0036-like empty (or empty ambiguous) stopped run
 * Rejects identity/hash mismatches, unsafe paths, secret-bearing visible text,
 * and ambiguous nonempty streams. Never reads private reasoning or mutates files.
 */
function classifyAgyPublicOutput(root, token, task, { maxExcerptChars = MAX_PARTIAL_EXCERPT_CHARS } = {}) {
  check(tokenPattern.test(token) && task?.task_token === token &&
    typeof task.task_id === 'string' && task.task_id.length > 0 &&
    task.executor === 'agy-cli' && task.mode === 'Plan' &&
    typeof task.workspace === 'string' && task.workspace.trim().length > 0,
  'AGY_PARTIAL_HANDOFF_TASK_IDENTITY_INVALID');

  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  const journalBytes = readRegularBoundedFile(journalFile, MAX_EVIDENCE_FILE_BYTES, 'AGY_PARTIAL_HANDOFF_JOURNAL');
  const journalSha256 = hash(journalBytes);
  let journal;
  try {
    journal = JSON.parse(journalBytes.toString('utf8'));
  } catch {
    throw Error('AGY_PARTIAL_HANDOFF_JOURNAL_INVALID_JSON');
  }

  const expectedModel = resolveAgyProfile(task.phase_model_profiles?.plan || task.plan_model_profile || task.model_profile).model;
  check(journal && typeof journal === 'object' && !Array.isArray(journal) &&
    (journal.executor === undefined || journal.executor === 'agy-cli') &&
    (journal.phase === undefined || journal.phase === 'plan') &&
    (journal.mode === undefined || journal.mode === 'Plan') &&
    journal.task_token === token && journal.task_id === task.task_id &&
    journal.status === 'FAILED_UNKNOWN_NO_RETRY' &&
    journal.submission_state === 'UNKNOWN' && journal.no_retry === true &&
    journal.model_verified === true &&
    journal.requested_model === expectedModel && journal.observed_model === expectedModel &&
    normalizeWorkspace(journal.workspace) === normalizeWorkspace(task.workspace) &&
    isValidUuid(journal.conversation_id) && isValidLocalInvocationId(journal.local_invocation_id) &&
    journal.events_truncated === false && (journal.events_dropped_count || 0) === 0 &&
    typeof journal.events_file === 'string' &&
    path.resolve(journal.events_file) === path.resolve(eventsFile) &&
    SHA256_RE.test(journal.events_sha256 || ''),
  'AGY_PARTIAL_HANDOFF_JOURNAL_IDENTITY_INVALID');

  const storedTask = readOptionalRegularJson(path.join(root, 'tasks', token + '.json'), 'AGY_PARTIAL_HANDOFF_SOURCE_TASK');
  if (storedTask) {
    const t = storedTask.parsed;
    check(t?.task_token === token && t.task_id === task.task_id &&
      t.executor === 'agy-cli' && t.mode === 'Plan' &&
      normalizeWorkspace(t.workspace) === normalizeWorkspace(task.workspace),
    'AGY_PARTIAL_HANDOFF_SOURCE_TASK_MISMATCH');
  }
  const storedEnvelope = readOptionalRegularJson(path.join(root, 'envelopes', token + '.json'), 'AGY_PARTIAL_HANDOFF_SOURCE_ENVELOPE');
  if (storedEnvelope) {
    const env = storedEnvelope.parsed;
    check(env?.task_token === token && env.task_id === task.task_id &&
      env.executor === 'agy-cli' && env.mode === 'Plan' &&
      normalizeWorkspace(env.workspace) === normalizeWorkspace(task.workspace) &&
      (!journal.canonical_prompt_sha256 || (typeof env.prompt === 'string' && hash(env.prompt) === journal.canonical_prompt_sha256)),
    'AGY_PARTIAL_HANDOFF_SOURCE_ENVELOPE_MISMATCH');
  }
  const storedRuntime = readOptionalRegularJson(
    path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
    'AGY_PARTIAL_HANDOFF_SOURCE_RUNTIME'
  );
  if (storedRuntime) {
    const rt = storedRuntime.parsed;
    check(rt?.task_token === token && rt.task_id === task.task_id &&
      rt.no_retry === true && !ACTIVE_RUNTIME_STATUSES.has(String(rt.status || '')),
    'AGY_PARTIAL_HANDOFF_SOURCE_RUNTIME_ACTIVE_OR_MISMATCH');
  }
  check(!fs.existsSync(path.join(root, 'state', 'agy-build-invocations', token + '.json')) &&
    !fs.existsSync(path.join(root, 'collections', token + '.json')),
  'AGY_PARTIAL_HANDOFF_DOWNSTREAM_EXISTS');

  const eventsBytes = readRegularBoundedFile(eventsFile, MAX_EVIDENCE_FILE_BYTES, 'AGY_PARTIAL_HANDOFF_EVENTS');
  const eventsSha256 = hash(eventsBytes);
  check(eventsSha256 === journal.events_sha256, 'AGY_PARTIAL_HANDOFF_EVENTS_CHANGED');
  const rawLines = eventsBytes.toString('utf8').split(/\r?\n/).filter(l => l.trim().length > 0);
  check(rawLines.length > 0, 'AGY_PARTIAL_HANDOFF_EVENTS_EMPTY');
  let events;
  try {
    events = rawLines.map(line => JSON.parse(line.replace(/^\uFEFF/, '')));
  } catch {
    throw Error('AGY_PARTIAL_HANDOFF_EVENTS_PARSE_FAILED');
  }
  const inits = events.filter(e => e.type === 'init');
  const results = events.filter(e => e.type === 'result');
  const summaries = events.filter(e => e.type === 'visible_diagnostic_summary');
  check(inits.length === 1 && results.length === 1 && summaries.length <= 1, 'AGY_PARTIAL_HANDOFF_EVENT_NOT_UNIQUE');
  const init = inits[0], result = results[0], summary = summaries[0] || null;
  check(init.conversation_id === journal.conversation_id && init.model === journal.observed_model &&
    result.conversation_id === journal.conversation_id &&
    (!summary || summary.conversation_id === journal.conversation_id) &&
    !events.some(e => e.conversation_id && e.conversation_id !== journal.conversation_id),
  'AGY_PARTIAL_HANDOFF_CONVERSATION_MISMATCH');
  check(Number.isSafeInteger(result.response_chars) && result.response_chars >= 0, 'AGY_PARTIAL_HANDOFF_RESPONSE_CHARS_INVALID');
  if (result.response_sha256 !== undefined && result.response_sha256 !== null) {
    check(SHA256_RE.test(result.response_sha256), 'AGY_PARTIAL_HANDOFF_RESPONSE_SHA_INVALID');
  }

  const stepErrors = events
    .filter(e => e.type === 'step_update' && e.is_error === true)
    .map(e => ({
      seq: Number.isInteger(e.seq) ? e.seq : null,
      step_index: Number.isInteger(e.step_index) ? e.step_index : null,
      step_type: typeof e.step_type === 'string' ? e.step_type : null,
      tool_name: typeof e.tool_name === 'string' ? e.tool_name : null,
      state: typeof e.state === 'string' ? e.state : null,
      error_stage: typeof e.error_stage === 'string' ? e.error_stage : 'UNKNOWN',
      error_type: typeof e.error_type === 'string' ? e.error_type : null,
      error_code: typeof e.error_code === 'string' ? e.error_code : null,
      error_classification: typeof e.error_classification === 'string' ? e.error_classification : 'UNKNOWN',
      provider_reason_present: e.provider_reason_present === true
    }));
  const firstToolError = stepErrors.length > 0 ? stepErrors[0] : null;
  const repeatedToolCounts = {};
  for (const se of stepErrors) {
    const key = se.tool_name || 'UNKNOWN_TOOL';
    repeatedToolCounts[key] = (repeatedToolCounts[key] || 0) + 1;
  }
  const toolErrorNames = [...new Set(stepErrors.map(s => s.tool_name).filter(Boolean))];
  const summaryReasons = Array.isArray(summary?.stream_anomaly?.reason_codes)
    ? summary.stream_anomaly.reason_codes.filter(r => typeof r === 'string' && r.trim())
    : [];

  // Reuse PR302 complete Plan verification first without duplicating or loosening it.
  if (journal.error_code === 'AGY_RESPONSE_TOKEN_MISMATCH' && journal.exit_code === 0 &&
      journal.visible_response_truncated === true && result.status === 'SUCCESS' &&
      result.is_error === false && stepErrors.length === 0 &&
      summaryReasons.length === 1 && summaryReasons[0] === 'TRUNCATED_DISK_PROJECTION') {
    try {
      const verified = verifyPublicPlan(root, token, task, journal);
      return {
        classification: PARTIAL_HANDOFF_CLASSIFICATIONS.COMPLETE_VERIFIED_PLAN,
        usable_text: true,
        verified,
        task_id: task.task_id,
        task_token: token,
        workspace: path.resolve(task.workspace),
        requested_model: journal.requested_model,
        observed_model: journal.observed_model,
        conversation_id: journal.conversation_id,
        local_invocation_id: journal.local_invocation_id,
        journal_file: journalFile,
        journal_sha256: journalSha256,
        events_file: eventsFile,
        events_sha256: eventsSha256,
        recommended_action: 'recover-agy-visible-plan'
      };
    } catch (error) {
      if (!['AGY_PUBLIC_PLAN_HASH_OR_FOOTER_INVALID', 'AGY_PUBLIC_PLAN_PROJECTION_INVALID'].includes(error.message)) {
        throw error;
      }
    }
  }

  const visibleSanitized = typeof result.visible_response_sanitized === 'string' ? result.visible_response_sanitized : '';
  const excerptHead = typeof summary?.visible_excerpt?.head === 'string' ? summary.visible_excerpt.head : '';
  const excerptTail = typeof summary?.visible_excerpt?.tail === 'string' ? summary.visible_excerpt.tail : '';
  const reasonCodes = [...new Set([
    ...summaryReasons,
    ...(typeof journal.error_code === 'string' && journal.error_code ? [journal.error_code] : [])
  ])].sort();

  // Exact bound stopped 0036 empty (or empty ambiguous) public response -> metadata-only NO_USABLE_OUTPUT.
  if (result.response_chars === 0) {
    check(visibleSanitized.length === 0, 'AGY_PARTIAL_HANDOFF_CONTRADICTORY_EMPTY_RESPONSE');
    return {
      classification: PARTIAL_HANDOFF_CLASSIFICATIONS.NO_USABLE_OUTPUT,
      usable_text: false,
      unverified_partial_context: true,
      reconstructed: false,
      task_id: task.task_id,
      task_token: token,
      workspace: path.resolve(task.workspace),
      requested_model: journal.requested_model,
      observed_model: journal.observed_model,
      conversation_id: journal.conversation_id,
      local_invocation_id: journal.local_invocation_id,
      journal_file: journalFile,
      journal_sha256: journalSha256,
      events_file: eventsFile,
      events_sha256: eventsSha256,
      response_chars: 0,
      response_sha256: result.response_sha256 ?? null,
      truncated: false,
      excerpt_text: '',
      excerpt_sha256: null,
      excerpt_chars: 0,
      tool_error_count: stepErrors.length,
      tool_error_names: toolErrorNames,
      first_tool_error: firstToolError,
      repeated_tool_counts: repeatedToolCounts,
      error_code: journal.error_code || null,
      failure_category: journal.failure_category || null,
      reason_codes: reasonCodes,
      original_status: 'FAILED_UNKNOWN_NO_RETRY',
      original_submission_state: 'UNKNOWN',
      no_retry: true
    };
  }

  // Never consume an ambiguous nonempty stream.
  const hasNonTruncationAnomaly = summaryReasons.some(r => r !== 'TRUNCATED_DISK_PROJECTION');
  const streamAmbiguousFlag = summary?.stream_anomaly?.stream_ambiguous === true &&
    (summaryReasons.length === 0 || hasNonTruncationAnomaly);
  const sanitizedStreamAmbiguous = typeof journal.sanitized_error === 'string' &&
    journal.sanitized_error.startsWith('AGY_VISIBLE_STREAM_AMBIGUOUS');
  check(!hasNonTruncationAnomaly && !streamAmbiguousFlag && !sanitizedStreamAmbiguous &&
    stepErrors.length === 0 && result.status === 'SUCCESS' && result.is_error === false &&
    journal.exit_code === 0,
  'AGY_PARTIAL_HANDOFF_AMBIGUOUS_NONEMPTY_STREAM');

  check(visibleSanitized.length > 0 || excerptHead.length > 0 || excerptTail.length > 0,
    'AGY_PARTIAL_HANDOFF_NO_VISIBLE_TEXT');
  if (visibleSanitized && excerptHead) {
    check(visibleSanitized.startsWith(excerptHead) || excerptHead.startsWith(visibleSanitized),
      'AGY_PARTIAL_HANDOFF_PROJECTION_CONTRADICTION');
  }
  for (const candidate of [visibleSanitized, excerptHead, excerptTail]) {
    if (candidate) assertSecretClean(candidate, 'AGY_PARTIAL_HANDOFF_SECRET_REJECTED');
  }

  const assembled = assembleBoundedPartialExcerpt({
    prefix: visibleSanitized,
    head: excerptHead,
    tail: excerptTail,
    responseChars: result.response_chars,
    visibleTruncated: Boolean(journal.visible_response_truncated || result.visible_response_truncated),
    maxChars: maxExcerptChars
  });
  assertSecretClean(assembled.text, 'AGY_PARTIAL_HANDOFF_SECRET_REJECTED');
  const excerptSha256 = hash(assembled.text);

  return {
    classification: PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE,
    usable_text: true,
    unverified_partial_context: true,
    reconstructed: false,
    task_id: task.task_id,
    task_token: token,
    workspace: path.resolve(task.workspace),
    requested_model: journal.requested_model,
    observed_model: journal.observed_model,
    conversation_id: journal.conversation_id,
    local_invocation_id: journal.local_invocation_id,
    journal_file: journalFile,
    journal_sha256: journalSha256,
    events_file: eventsFile,
    events_sha256: eventsSha256,
    response_chars: result.response_chars,
    response_sha256: result.response_sha256 ?? null,
    truncated: assembled.truncated,
    excerpt_text: assembled.text,
    excerpt_sha256: excerptSha256,
    excerpt_chars: assembled.text.length,
    tool_error_count: 0,
    tool_error_names: [],
    error_code: journal.error_code || null,
    failure_category: journal.failure_category || null,
    reason_codes: [...new Set([...reasonCodes, 'UNVERIFIED_PARTIAL_CONTEXT'])].sort(),
    original_status: 'FAILED_UNKNOWN_NO_RETRY',
    original_submission_state: 'UNKNOWN',
    no_retry: true
  };
}

function retainAgyPartialHandoff(root, token, task, expectedEventsSha256, {
  now = () => new Date(),
  maxExcerptChars = MAX_PARTIAL_EXCERPT_CHARS
} = {}) {
  check(SHA256_RE.test(expectedEventsSha256 || ''), 'AGY_PARTIAL_HANDOFF_EVENTS_SHA_INVALID');
  const classified = classifyAgyPublicOutput(root, token, task, { maxExcerptChars });
  check(classified.events_sha256 === expectedEventsSha256, 'AGY_PARTIAL_HANDOFF_EVENTS_SHA_MISMATCH');
  check(classified.classification !== PARTIAL_HANDOFF_CLASSIFICATIONS.COMPLETE_VERIFIED_PLAN,
    'AGY_PARTIAL_HANDOFF_USE_PR302_RECOVERY');
  check(!fs.existsSync(path.join(root, 'state', 'agy-plans', token + '.plan.md')) &&
    !fs.existsSync(recoveryPath(root, token)),
  'AGY_PARTIAL_HANDOFF_COMPLETE_RECOVERY_EXISTS');

  const { manifestFile, excerptFile, manifestRel, excerptRel } = partialHandoffPaths(root, token);
  check(!fs.existsSync(manifestFile) && !fs.existsSync(excerptFile), 'AGY_PARTIAL_HANDOFF_EXISTS_NO_OVERWRITE');
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });

  const isPartial = classified.classification === PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE;
  if (isPartial) {
    const fdEx = fs.openSync(excerptFile, 'wx', 0o600);
    try {
      fs.writeFileSync(fdEx, classified.excerpt_text, 'utf8');
      fs.fsyncSync(fdEx);
    } finally {
      fs.closeSync(fdEx);
    }
  }

  const record = {
    schema_version: 1,
    kind: PARTIAL_HANDOFF_KIND,
    classification: classified.classification,
    usable_text: classified.usable_text,
    unverified_partial_context: true,
    reconstructed: false,
    original_status: 'FAILED_UNKNOWN_NO_RETRY',
    original_submission_state: 'UNKNOWN',
    no_retry: true,
    source_task_id: classified.task_id,
    source_task_token: classified.task_token,
    task_id: classified.task_id,
    task_token: classified.task_token,
    workspace: classified.workspace,
    requested_model: classified.requested_model,
    observed_model: classified.observed_model,
    model_verified: true,
    conversation_id: classified.conversation_id,
    local_invocation_id: classified.local_invocation_id,
    journal_file: classified.journal_file,
    journal_sha256: classified.journal_sha256,
    events_file: classified.events_file,
    events_sha256: classified.events_sha256,
    response_chars: classified.response_chars,
    response_sha256: classified.response_sha256,
    truncated: classified.truncated,
    excerpt_file: isPartial ? excerptRel : null,
    excerpt_sha256: classified.excerpt_sha256,
    excerpt_chars: classified.excerpt_chars,
    excerpt_text: classified.excerpt_text,
    tool_error_count: classified.tool_error_count,
    tool_error_names: classified.tool_error_names,
    error_code: classified.error_code,
    failure_category: classified.failure_category,
    reason_codes: classified.reason_codes,
    manifest_rel: manifestRel,
    reviewed_at: now().toISOString()
  };

  const fd = fs.openSync(manifestFile, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return record;
}

function readAgyPartialHandoff(root, token, task) {
  const { manifestFile, excerptFile } = partialHandoffPaths(root, token);
  const bytes = readRegularBoundedFile(manifestFile, MAX_EVIDENCE_FILE_BYTES, 'AGY_PARTIAL_HANDOFF_MANIFEST');
  let record;
  try {
    record = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Error('AGY_PARTIAL_HANDOFF_MANIFEST_INVALID_JSON');
  }
  const live = classifyAgyPublicOutput(root, token, task);
  check(record?.schema_version === 1 && record.kind === PARTIAL_HANDOFF_KIND &&
    record.classification === live.classification &&
    record.unverified_partial_context === true && record.reconstructed === false &&
    record.original_status === 'FAILED_UNKNOWN_NO_RETRY' &&
    record.original_submission_state === 'UNKNOWN' && record.no_retry === true &&
    record.task_token === token && record.task_id === task.task_id &&
    record.source_task_token === token && record.source_task_id === task.task_id &&
    normalizeWorkspace(record.workspace) === normalizeWorkspace(task.workspace) &&
    record.requested_model === live.requested_model && record.observed_model === live.observed_model &&
    record.conversation_id === live.conversation_id && record.local_invocation_id === live.local_invocation_id &&
    record.journal_sha256 === live.journal_sha256 && record.events_sha256 === live.events_sha256 &&
    record.excerpt_sha256 === live.excerpt_sha256 && record.excerpt_chars === live.excerpt_chars &&
    record.excerpt_text === live.excerpt_text,
  'AGY_PARTIAL_HANDOFF_RECORD_CHANGED');

  if (record.classification === PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE) {
    assertSecretClean(record.excerpt_text, 'AGY_PARTIAL_HANDOFF_SECRET_REJECTED');
    if (record.excerpt_file) {
      check(path.resolve(root, record.excerpt_file) === path.resolve(excerptFile), 'AGY_PARTIAL_HANDOFF_EXCERPT_PATH_INVALID');
      const exBytes = readRegularBoundedFile(excerptFile, MAX_EVIDENCE_FILE_BYTES, 'AGY_PARTIAL_HANDOFF_EXCERPT');
      check(hash(exBytes) === record.excerpt_sha256 && exBytes.toString('utf8') === record.excerpt_text,
        'AGY_PARTIAL_HANDOFF_EXCERPT_CHANGED');
    }
  } else {
    check(record.excerpt_file === null && record.excerpt_sha256 === null && record.excerpt_chars === 0 && record.excerpt_text === '',
      'AGY_PARTIAL_HANDOFF_EMPTY_RECORD_INVALID');
  }
  return record;
}

module.exports = {
  PARTIAL_HANDOFF_KIND,
  PARTIAL_HANDOFF_CLASSIFICATIONS,
  MAX_PARTIAL_EXCERPT_CHARS,
  verifyPublicPlan,
  verifyAgyRecoveryWorkspace,
  readEffectiveAgyPlan,
  readEffectiveAgyDispatch,
  recoverAgyPublicPlan,
  classifyAgyPublicOutput,
  retainAgyPartialHandoff,
  readAgyPartialHandoff
};
