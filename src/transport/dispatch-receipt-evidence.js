'use strict';

// Read-only verification for dispatch-only batch settlements. A receipt is
// evidence that a message reached its bound Codex thread; it is not evidence
// that a code artifact was reviewed or accepted.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHASES = new Set(['PlanReady', 'BuildComplete']);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const maybe = file => { try { return read(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const safe = value => String(value).replace(/[^A-Za-z0-9_.-]+/g, '_');
const normalizedPath = value => {
  const text = String(value || '').replace(/^\/([a-z]:)/i, '$1').replace(/[\\/]+/g, path.sep);
  return path.resolve(text).toLowerCase();
};
const matchesPath = (a, b) => normalizedPath(a) === normalizedPath(b);

function invariant(ok, code) {
  if (!ok) throw new Error(code);
}

function claimsFor(root, token, phase) {
  const dir = path.join(root, 'state', 'cursor-wake-event-claims');
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const name of fs.readdirSync(dir).filter(value => value.endsWith('.json'))) {
    const file = path.join(dir, name);
    const claim = maybe(file);
    if (claim?.task_token === token && claim?.phase === phase) found.push({ file, claim });
  }
  return found;
}

function verifyCommon(root, token, phase, claim) {
  const task = maybe(path.join(root, 'tasks', safe(token) + '.json'));
  invariant(task?.task_token === token, 'RECEIPT_TASK_ENVELOPE_MISSING_OR_MISMATCH');
  invariant(PHASES.has(phase) && claim.phase === phase, 'RECEIPT_PHASE_MISMATCH');
  invariant(claim.task_id === task.task_id && claim.binding?.task_id === task.task_id &&
    claim.binding?.task_token === token, 'RECEIPT_TASK_IDENTITY_MISMATCH');
  invariant(matchesPath(claim.workspace, task.workspace) &&
    matchesPath(claim.binding?.expected_workspace, task.workspace), 'RECEIPT_WORKSPACE_MISMATCH');
  invariant(claim.model === claim.binding?.expected_model && claim.event?.model === claim.model,
    'RECEIPT_MODEL_MISMATCH');
  invariant(claim.event?.hook_event_name === 'afterAgentResponse' &&
    claim.event?.conversation_id === claim.conversation_id && UUID.test(claim.conversation_id || '') &&
    claim.event?.generation_id === claim.generation_id && UUID.test(claim.generation_id || ''),
  'RECEIPT_CURSOR_EVENT_IDENTITY_MISMATCH');
  invariant(UUID.test(claim.binding?.codex_thread_id || '') &&
    typeof claim.binding?.codex_thread_title === 'string' && claim.binding.codex_thread_title.trim(),
  'RECEIPT_CODEX_TARGET_MISSING');
  const claimedAt = Date.parse(claim.claimed_at || ''), completedAt = Date.parse(claim.completed_at || '');
  invariant(claim.no_retry === true && Number.isFinite(claimedAt) && Number.isFinite(completedAt) &&
    completedAt >= claimedAt && new Date(claimedAt).toISOString() === claim.claimed_at &&
    new Date(completedAt).toISOString() === claim.completed_at,
  'RECEIPT_CLAIM_NOT_TERMINAL_OR_RETRYABLE');
  const roots = claim.event?.workspace_roots;
  invariant(Array.isArray(roots) && roots.some(rootPath => matchesPath(rootPath, task.workspace)),
    'RECEIPT_EVENT_WORKSPACE_MISMATCH');
  return task;
}

function verifySenderConfirmed(root, token, phase, record) {
  const { file, claim } = record;
  const task = verifyCommon(root, token, phase, claim);
  invariant(claim.status === 'WAKE_CONFIRMED' && claim.receiver_ok === true &&
    claim.receiver_status === 'UIA_WAKE_CONFIRMED' && claim.receiver_exit_code === 0,
  'SENDER_RECEIPT_NOT_CONFIRMED');
  invariant(claim.receiver_send_method === 'UIA_INVOKE_NO_FOCUS' &&
    claim.receiver_focus_was_changed === false &&
    Array.isArray(claim.receiver_stages) &&
    ['session_binding_verified', 'transcript_success_verified', 'plan_binding_verified',
      'target_thread_and_composer_verified', 'uia_send_button_invoke_returned',
      'message_marker_readback_verified'].every(stage => claim.receiver_stages.includes(stage)) &&
    claim.receiver_composer_empty_after_send === true,
  'SENDER_RECEIPT_EVIDENCE_INCOMPLETE');
  const relative = path.relative(root, file);
  return {
    schema_version: 1,
    resolution: 'DISPATCH_RECEIPT_CONFIRMED',
    evidence_kind: 'CURSOR_HOOK_UIA_WAKE_CLAIM',
    task_id: task.task_id,
    task_token: token,
    phase,
    conversation_id: claim.conversation_id,
    generation_id: claim.generation_id,
    codex_thread_id: claim.binding.codex_thread_id,
    claim_path: relative,
    claim_sha256: sha256(file),
    observed_at: claim.completed_at,
    no_retry: true
  };
}

function verifyRecipientConfirmed(root, token, phase, record) {
  const { file, claim } = record;
  const task = verifyCommon(root, token, phase, claim);
  invariant(claim.status === 'SEND_UNCERTAIN_NO_RETRY' && claim.receiver_exit_code === 5 &&
    claim.receiver_send_method === 'UIA_INVOKE_NO_FOCUS' && claim.receiver_focus_was_changed === false,
  'RECIPIENT_RECEIPT_REQUIRES_UNCERTAIN_NO_RETRY_SENDER');
  const receiptFile = path.join(root, 'state', 'cursor-wake-recipient-receipts', token + '.' + phase + '.json');
  const receipt = maybe(receiptFile);
  invariant(receipt?.schema_version === 1 && receipt.status === 'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN' &&
    receipt.no_retry === true && receipt.sender_attribution === 'UNKNOWN' &&
    receipt.source === 'CODEX_APP_READ_THREAD' && receipt.task_id === task.task_id &&
    receipt.task_token === token && receipt.phase === phase &&
    receipt.conversation_id === claim.conversation_id && receipt.generation_id === claim.generation_id &&
    receipt.codex_thread_id === claim.binding.codex_thread_id && matchesPath(receipt.workspace, task.workspace) &&
    receipt.model === claim.model && UUID.test(receipt.turn_id || '') && UUID.test(receipt.user_message_id || ''),
  'RECIPIENT_RECEIPT_IDENTITY_MISMATCH');
  const turnAt = Date.parse(receipt.turn_started_at || ''), claimedAt = Date.parse(claim.claimed_at || ''),
    completedAt = Date.parse(claim.completed_at || '');
  invariant(Number.isFinite(turnAt) && new Date(turnAt).toISOString() === receipt.turn_started_at &&
    Number.isFinite(claimedAt) && Number.isFinite(completedAt) && turnAt >= claimedAt && turnAt <= completedAt,
  'RECIPIENT_RECEIPT_OUTSIDE_SENDER_WINDOW');
  return {
    schema_version: 1,
    resolution: 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN',
    evidence_kind: 'CODEX_APP_RECIPIENT_READBACK',
    task_id: task.task_id,
    task_token: token,
    phase,
    conversation_id: claim.conversation_id,
    generation_id: claim.generation_id,
    codex_thread_id: claim.binding.codex_thread_id,
    claim_path: path.relative(root, file),
    claim_sha256: sha256(file),
    recipient_receipt_path: path.relative(root, receiptFile),
    recipient_receipt_sha256: sha256(receiptFile),
    turn_id: receipt.turn_id,
    user_message_id: receipt.user_message_id,
    observed_at: receipt.turn_started_at,
    sender_attribution: 'UNKNOWN',
    no_retry: true
  };
}

function createDispatchReceiptEvidence(root, token, resolution, phase) {
  invariant(resolution === 'DISPATCH_RECEIPT_CONFIRMED' ||
    resolution === 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN', 'DISPATCH_RECEIPT_RESOLUTION_INVALID');
  invariant(PHASES.has(phase), 'RECEIPT_PHASE_REQUIRED');
  const records = claimsFor(root, token, phase);
  invariant(records.length === 1, records.length ? 'RECEIPT_CLAIM_NOT_UNIQUE' : 'RECEIPT_CLAIM_NOT_FOUND');
  return resolution === 'DISPATCH_RECEIPT_CONFIRMED'
    ? verifySenderConfirmed(root, token, phase, records[0])
    : verifyRecipientConfirmed(root, token, phase, records[0]);
}

function verifyStoredDispatchReceiptEvidence(root, token, state, resolution) {
  const proof = state?.detail?.receipt_evidence;
  invariant(state?.state === (resolution === 'DISPATCH_RECEIPT_CONFIRMED'
    ? 'DISPATCH_RECEIPT_CONFIRMED' : 'RECIPIENT_RECEIPT_CONFIRMED'), 'RECEIPT_STATE_RESOLUTION_MISMATCH');
  invariant(proof?.task_token === token && proof.resolution === resolution, 'RECEIPT_STATE_PROOF_MISMATCH');
  const current = createDispatchReceiptEvidence(root, token, resolution, proof.phase);
  invariant(JSON.stringify(current) === JSON.stringify(proof), 'RECEIPT_EVIDENCE_CHANGED_AFTER_SETTLEMENT');
  return current;
}

module.exports = { createDispatchReceiptEvidence, verifyStoredDispatchReceiptEvidence };
