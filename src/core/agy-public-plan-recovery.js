'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isValidUuid, isValidLocalInvocationId, resolveAgyProfile } = require('./agy-cli-contract.js');
const hash = data => crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const check = (condition, code) => { if (!condition) throw Error(code); };
const tokenPattern = /^[A-Z][A-Z0-9_]{2,150}$/;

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
    journal.requested_model === resolveAgyProfile(task.phase_model_profiles?.plan || task.model_profile).model &&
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
  check(typeof prefix === 'string' && typeof tail === 'string' && prefix.length > 0 &&
    tail.length > 0 && result.response_chars <= 65536, 'AGY_PUBLIC_PLAN_PROJECTION_INVALID');
  let overlap = Math.min(prefix.length, tail.length);
  while (overlap && prefix.slice(-overlap) !== tail.slice(0, overlap)) overlap--;
  const body = prefix + tail.slice(overlap);
  check(overlap > 0 && body.length === result.response_chars && hash(body) === result.response_sha256 &&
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
  check(base.head === journal.baseline_head && base.dirty.length === 0, 'AGY_PUBLIC_PLAN_WORKSPACE_CHANGED');
  const planFile = path.join(root, 'state', 'agy-plans', token + '.plan.md');
  const file = recoveryPath(root, token);
  check(!fs.existsSync(file) && !fs.existsSync(planFile), 'AGY_PUBLIC_PLAN_RECOVERY_EXISTS_NO_RETRY');
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(planFile, verified.body, { flag: 'wx' });
  const record = { kind: 'VERIFIED_PUBLIC_PLAN_PROJECTION_RECOVERY', task_id: task.task_id,
    task_token: token, journal_sha256: hash(fs.readFileSync(journalFile)),
    events_sha256: verified.events_sha256, plan_sha256: verified.sha256, plan_file: planFile,
    no_retry: true, reviewed_at: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  return record;
}
module.exports = { verifyPublicPlan, readEffectiveAgyPlan, readEffectiveAgyDispatch, recoverAgyPublicPlan };
