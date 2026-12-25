'use strict';
// Pure wake-continuation decision contract (#32).
// Classifies exact persisted wake claims and real terminal evidence without
// ever inventing a claim, a receipt, or a native handoff.
const crypto = require('node:crypto');

const TOKEN = /^[A-Z0-9_]{12,110}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const PHASES = new Set(['PlanReady', 'BuildComplete']);
const DRAFT_STAGES = new Set([
  'draft_written', 'uia_send_button_invoke_start', 'uia_send_button_invoke_returned',
  'message_marker_readback_verified'
]);
const PROVEN_REFUSAL_STATUSES = new Set([
  'TARGET_THREAD_OR_MODE_MISMATCH', 'COMPOSER_NOT_EMPTY', 'TARGET_BUSY_IDLE_TIMEOUT',
  'EXPECTED_GENERATION_PLAN_BINDING_MISSING', 'VALIDATED_NO_SEND'
]);
const UNKNOWN_RECEIVER_STATUSES = new Set([
  'SEND_UNCERTAIN_NO_RETRY', 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY', 'ESCALATION_THROWN_NO_RETRY'
]);
const UNCLAIMED_REAL_TERMINAL = 'UNCLAIMED_REAL_TERMINAL';

const sha = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
const shaJson = value => sha(JSON.stringify(value));
const norm = value => String(value || '').trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\').toLowerCase();
const safeToken = (value, max = 160) =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value) ? value.slice(0, max) : null;

function claimIdFor(claim) {
  const conversation = claim?.event?.conversation_id || claim?.conversation_id;
  const generation = claim?.event?.generation_id || claim?.generation_id;
  if (!TOKEN.test(claim?.task_token || '') || !PHASES.has(claim?.phase) ||
      !UUID.test(conversation || '') || !UUID.test(generation || '')) return null;
  return crypto.createHash('sha256').update([
    claim.task_token, claim.phase, conversation, generation
  ].join('\n')).digest('hex');
}

function stageSet(claim) {
  return new Set(Array.isArray(claim?.receiver_stages)
    ? claim.receiver_stages.filter(s => typeof s === 'string') : []);
}

function provenPreSendRefusal(claim) {
  if (!claim || claim.no_retry !== true || !PROVEN_REFUSAL_STATUSES.has(claim.receiver_status) ||
      claim.receiver_send_attempted !== false || claim.receiver_ok === true) return false;
  if (claim.status === 'VALIDATED_NO_SEND') return claim.receiver_ok === true;
  const stages = stageSet(claim);
  if ([...DRAFT_STAGES].some(s => stages.has(s))) return false;
  if (claim.receiver_status === 'TARGET_THREAD_OR_MODE_MISMATCH')
    return claim.receiver_exit_code === 4 && stages.has('initial_control_tree_read') &&
      claim.receiver_diagnostics?.title_matches === false;
  if (claim.receiver_status === 'COMPOSER_NOT_EMPTY')
    return claim.receiver_exit_code === 4 && stages.has('post_idle_composer_pattern_verified');
  if (claim.receiver_status === 'TARGET_BUSY_IDLE_TIMEOUT')
    return claim.receiver_exit_code === 5 && stages.has('target_thread_busy_waiting');
  if (claim.receiver_status === 'EXPECTED_GENERATION_PLAN_BINDING_MISSING')
    return claim.receiver_exit_code === 3 && stages.has('expected_generation_found') &&
      stages.has('transcript_success_verified');
  return false;
}

function unconfirmedSend(claim) {
  if (!claim || claim.no_retry !== true) return true;
  if (claim.receiver_send_attempted === null || claim.receiver_send_attempted === undefined) return true;
  if (UNKNOWN_RECEIVER_STATUSES.has(claim.receiver_status)) return true;
  const stages = stageSet(claim);
  if (claim.receiver_send_attempted === true && claim.status !== 'WAKE_CONFIRMED' &&
      !stages.has('message_marker_readback_verified')) return true;
  return false;
}

function settledByReview(claim, settlements) {
  if (!claim || !Array.isArray(settlements)) return false;
  const token = claim.task_token;
  const conversation = claim.event?.conversation_id || claim.conversation_id;
  const generation = claim.event?.generation_id || claim.generation_id;
  return settlements.some(s => {
    if (!s || s.no_retry !== true) return false;
    const settlementToken = s.task_token || s.evidence?.task_token;
    if (settlementToken && settlementToken !== token) return false;
    if (s.review?.decision !== 'ACCEPTED' && !/REVIEWED|SETTLED|ACCEPTED/.test(s.status || '')) return false;
    if (s.evidence?.conversation_id && s.evidence.conversation_id !== conversation) return false;
    if (s.evidence?.generation_id && s.evidence.generation_id !== generation) return false;
    return true;
  });
}

function matchesRegisteredTarget({claim, claimFile, binding, lease}) {
  const expectedId = claimIdFor(claim);
  if (!expectedId || typeof claimFile !== 'string' ||
      claimFile.replace(/\\/g, '/').toLowerCase().split('/').pop() !== expectedId + '.json')
    return {ok: false, code: 'CONTINUATION_CLAIM_IDENTITY_INVALID_NO_SEND'};
  if (claim.no_retry !== true || claim.status === 'WAKE_CONFIRMED')
    return {ok: false, code: 'CONTINUATION_CLAIM_NOT_ELIGIBLE_NO_SEND'};
  if (!binding || binding.task_token !== claim.task_token || binding.task_id !== claim.task_id ||
      binding.phase !== claim.phase || binding.no_retry !== true ||
      binding.codex_thread_id !== claim.binding?.codex_thread_id ||
      binding.plan_token !== claim.binding?.plan_token ||
      norm(binding.expected_workspace) !== norm(claim.binding?.expected_workspace) ||
      !UUID.test(binding.codex_thread_id || ''))
    return {ok: false, code: 'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND'};
  if (lease && (lease.state !== 'ACTIVE' && lease.state !== 'RESERVED'))
    return {ok: false, code: 'CONTINUATION_LEASE_NOT_ACTIVE_NO_SEND'};
  if (lease && lease.task_token && lease.task_token !== claim.task_token)
    return {ok: false, code: 'CONTINUATION_LEASE_IDENTITY_MISMATCH_NO_SEND'};
  return {ok: true, claimId: expectedId};
}

function classifyContinuation({claim = null, claimFile = null, binding = null, lease = null,
  settlements = [], responses = [], transcript = []} = {}) {
  const identity = matchesRegisteredTarget({claim, claimFile, binding, lease});
  if (!identity.ok) return {status: identity.code, no_retry: true};
  if (settledByReview(claim, settlements)) return {status: 'CONTINUATION_SETTLED_NO_SEND', no_retry: true,
    claim_id: identity.claimId, task_token: claim.task_token, phase: claim.phase};
  if (unconfirmedSend(claim)) return {status: 'CONTINUATION_UNCERTAIN_NO_RETRY', no_retry: true,
    claim_id: identity.claimId, task_token: claim.task_token, phase: claim.phase,
    send_state: 'UNKNOWN'};
  if (provenPreSendRefusal(claim)) return {status: 'CONTINUATION_PRE_SEND_REFUSAL', no_retry: true,
    claim_id: identity.claimId, task_token: claim.task_token, phase: claim.phase,
    send_state: 'NOT_SENT', continuation_class: 'PRE_SEND_REFUSAL'};
  const conversation = claim.event?.conversation_id || claim.conversation_id;
  const generation = claim.event?.generation_id || claim.generation_id;
  const exactResponses = Array.isArray(responses) ? responses.filter(r =>
    r.conversation_id === conversation && r.generation_id === generation &&
    r.hook_event_name === 'afterAgentResponse') : [];
  const ending = Array.isArray(transcript) ? transcript.at(-1) : null;
  const realTerminal = exactResponses.length === 1 &&
    typeof exactResponses[0].transcript_path === 'string' &&
    ending?.type === 'turn_ended' && ending.status === 'success' &&
    claim.receiver_status === 'UIA_WAKE_CONFIRMED';
  if (!realTerminal) return {status: 'CONTINUATION_UNCERTAIN_NO_RETRY', no_retry: true,
    claim_id: identity.claimId, task_token: claim.task_token, phase: claim.phase,
    send_state: 'UNKNOWN'};
  return {status: 'CONTINUATION_UNCLAIMED_REAL_TERMINAL', no_retry: true,
    claim_id: identity.claimId, task_token: claim.task_token, phase: claim.phase,
    send_state: 'CONFIRMED', continuation_class: UNCLAIMED_REAL_TERMINAL};
}

function observedRealTerminal({binding, conversationId, generationId, responses = [], transcript = [], claimPresent = false}) {
  if (claimPresent || !binding || !UUID.test(conversationId || '') || !UUID.test(generationId || '') ||
      !UUID.test(binding.codex_thread_id || '')) return {status: 'NO_CONTINUATION_ELIGIBLE', no_retry: true};
  const exact = Array.isArray(responses) ? responses.filter(r =>
    r.conversation_id === conversationId && r.generation_id === generationId &&
    r.hook_event_name === 'afterAgentResponse') : [];
  const ending = Array.isArray(transcript) ? transcript.at(-1) : null;
  if (exact.length !== 1 || typeof exact[0].transcript_path !== 'string' ||
      ending?.type !== 'turn_ended' || ending.status !== 'success')
    return {status: 'NO_CONTINUATION_ELIGIBLE', no_retry: true};
  return {status: 'UNCLAIMED_REAL_TERMINAL_OBSERVED', no_retry: true,
    continuation_class: UNCLAIMED_REAL_TERMINAL,
    conversation_id: conversationId, generation_id: generationId,
    target_thread_id: binding.codex_thread_id,
    evidence_sha256: shaJson({response: exact[0], terminal: ending}),
    claim_id: null, claim_file: null,
    receiver_status: 'OBSERVED_REAL_TERMINAL_NO_CLAIM',
    send_state: 'UNKNOWN', receipt_claimed: false};
}

function buildContinuationDetails({claim, claimId, evidence = {}} = {}) {
  if (!claim || !SHA256.test(claimId || '')) return null;
  const conversation = claim.event?.conversation_id || claim.conversation_id;
  const generation = claim.event?.generation_id || claim.generation_id;
  const sendState = claim.receiver_send_attempted === false ? 'NOT_SENT' :
    claim.status === 'WAKE_CONFIRMED' ? 'CONFIRMED' : 'UNKNOWN';
  const continuationClass = provenPreSendRefusal(claim) ? 'PRE_SEND_REFUSAL' :
    evidence.continuation_class === UNCLAIMED_REAL_TERMINAL ? UNCLAIMED_REAL_TERMINAL : null;
  if (!continuationClass) return null;
  const lastStage = Array.isArray(claim.receiver_stages) ? claim.receiver_stages.at(-1) : null;
  return {
    schema_version: 1,
    event_type: 'runner-continuation-required',
    task_id: safeToken(claim.task_id),
    task_token: safeToken(claim.task_token),
    phase: claim.phase,
    run_id: safeToken(claim.run_id || claim.binding?.run_id),
    conversation_id: safeToken(conversation),
    generation_id: safeToken(generation),
    claim_id: claimId,
    claim_status: safeToken(claim.status),
    receiver_status: safeToken(evidence.receiver_status || claim.receiver_status || claim.status),
    receiver_exit_code: Number.isInteger(claim.receiver_exit_code) ? claim.receiver_exit_code : null,
    send_state: evidence.send_state || sendState,
    receiver_stage: typeof lastStage === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(lastStage) ? lastStage : null,
    target_thread_id: safeToken(claim.binding?.codex_thread_id),
    target_thread_source: safeToken(claim.binding?.codex_wake_target_source),
    model: safeToken(claim.model || claim.event?.model || claim.binding?.expected_model),
    workspace_sha256: typeof claim.binding?.expected_workspace === 'string'
      ? sha(claim.binding.expected_workspace.toLowerCase()) : null,
    plan_token: safeToken(claim.binding?.plan_token),
    plan_sha256: SHA256.test(claim.binding?.build_plan_sha256 || claim.binding?.plan_sha256 || '')
      ? String(claim.binding?.build_plan_sha256 || claim.binding?.plan_sha256).toUpperCase() : null,
    recommended_action: continuationClass === 'PRE_SEND_REFUSAL'
      ? 'CONTROLLER_REVIEW_AND_SINGLE_FORMAL_HANDOFF' : 'CONTROLLER_REVIEW_REAL_TERMINAL_NO_CLAIM',
    review_turn_id: null,
    review_turn_source: 'NATIVE_TARGET_READ_REQUIRED',
    continuation_class: continuationClass,
    evidence_sha256: typeof evidence.evidence_sha256 === 'string' && SHA256.test(evidence.evidence_sha256)
      ? evidence.evidence_sha256.toUpperCase() : shaJson({claim, claimId, evidence}),
    continuation_instruction: continuationClass === 'PRE_SEND_REFUSAL'
      ? 'Proven pre-send refusal only: read native target turn first, use at most one formal Dispatcher task_handoff to the exact registered target with DISPATCHER_ACK; stop with no_retry on SEND_UNCERTAIN or unknown delivery and reconcile by native readback only.'
      : 'Real terminal evidence only, not a Codex receipt: read native target turn first and reconcile by exact authenticated readback; do not invent a claim, do not create a second slot, and do not resend on UNKNOWN.'
  };
}

module.exports = {
  claimIdFor, provenPreSendRefusal, unconfirmedSend, settledByReview, matchesRegisteredTarget,
  classifyContinuation, observedRealTerminal, buildContinuationDetails,
  DRAFT_STAGES, UNCLAIMED_REAL_TERMINAL
};
