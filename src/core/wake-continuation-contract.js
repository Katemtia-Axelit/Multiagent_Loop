'use strict';
// Pure wake-continuation decision contract (#32).
// Classifies exact persisted wake claims and real terminal evidence without
// ever inventing a claim, a receipt, or a native handoff.
const crypto = require('node:crypto');
const path = require('node:path');
const firstHook = require('./first-hook-profile.js');
const externalActionEvidence = require('./external-action-evidence.js');

const TOKEN = /^[A-Z0-9_]{12,110}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const PLAN_TOKEN_LINE = /^PLAN_TOKEN: ([A-Z0-9_]{12,110})$/;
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
const DISPATCH_STATE_CONTRACT_ID = 'DISPATCH_STATE_READ_MODEL_V1';
const DISPATCH_STATE_FRESH_MS = 120000;
const DISPATCH_STATES = Object.freeze({
  PROVEN_MACHINE_DRAFT_NOT_SENT: 'PROVEN_MACHINE_DRAFT_NOT_SENT',
  PROVEN_PRE_SEND_REFUSAL: 'PROVEN_PRE_SEND_REFUSAL',
  SEND_ATTEMPT_UNKNOWN: 'SEND_ATTEMPT_UNKNOWN',
  SENT_OR_RUNNING: 'SENT_OR_RUNNING',
  TERMINAL: 'TERMINAL',
  UNKNOWN: 'UNKNOWN'
});
const SEND_STAGES = new Set([
  'uia_send_button_invoke_start', 'uia_send_button_invoke_returned',
  'message_marker_readback_verified'
]);
const DRAFT_CLEANUP_VALUES = new Set([
  'NOT_EXACT_DRAFT_PRESERVED', 'CLEARED', 'CLEAR_READBACK_FAILED', 'CLEAR_FAILED'
]);
const FOCUS_FREE_PRE_DRAFT_STATES = new Set([
  'PREPARE_INTENT', 'NEW_CHAT_INTENT', 'NEW_CHAT_VERIFIED', 'MODE_CHANGE_INTENT', 'MODE_VERIFIED'
]);
const FOCUS_FREE_DRAFT_STATES = new Set(['COMPOSER_WRITE_INTENT', 'PREPARED']);
const FOCUS_FREE_CONFIRMATIONS = new Set([
  'EXACT_RESPONSE_AND_HISTORICAL_HANDOFF', 'CURSOR_USER_TRANSCRIPT_CONFIRMED', 'UNIQUE_CHAT_TOKEN_VISIBLE'
]);
const COMPOSER_BLOCKING_STATUSES = new Set([
  'COMPOSER_NOT_EMPTY', 'COMPOSER_NOT_UNIQUELY_EMPTY'
]);
const DISPATCH_STATE_RANK = Object.freeze({
  UNKNOWN: 0,
  PROVEN_PRE_SEND_REFUSAL: 1,
  PROVEN_MACHINE_DRAFT_NOT_SENT: 2,
  SEND_ATTEMPT_UNKNOWN: 3,
  SENT_OR_RUNNING: 4,
  TERMINAL: 5
});
const MAX_MISSING_EVIDENCE = 16;
const MAX_TIMELINE_RECORDS = 16;
const MAX_SUPERSEDED_HISTORY = 8;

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
  const terminal = ending?.type === 'turn_ended'
    ? ending
    : (Array.isArray(transcript) ? [...transcript].reverse().find(r =>
        r?.type === 'turn_ended' && r?.status === 'success') : null);
  if (exact.length !== 1 || typeof exact[0].transcript_path !== 'string' ||
      terminal?.type !== 'turn_ended' || terminal.status !== 'success')
    return {status: 'NO_CONTINUATION_ELIGIBLE', no_retry: true};
  return {status: 'UNCLAIMED_REAL_TERMINAL_OBSERVED', no_retry: true,
    continuation_class: UNCLAIMED_REAL_TERMINAL,
    conversation_id: conversationId, generation_id: generationId,
    target_thread_id: binding.codex_thread_id,
    evidence_sha256: shaJson({response: exact[0], terminal}),
    claim_id: null, claim_file: null,
    receiver_status: 'OBSERVED_REAL_TERMINAL_NO_CLAIM',
    send_state: 'UNKNOWN', receipt_claimed: false};
}

function verifiedIdentity(binding, lease = null, poolBindings = []) {
  if (!binding || binding.state !== 'ARMED' || !TOKEN.test(binding.task_token || '') || typeof binding.task_id !== 'string' ||
      !PHASES.has(binding.phase) || binding.no_retry !== true ||
      !UUID.test(binding.codex_thread_id || '') || typeof binding.expected_workspace !== 'string') return null;
  if (lease && (lease.task_token !== binding.task_token ||
      (lease.controller_id && UUID.test(lease.controller_id) && lease.controller_id !== binding.codex_thread_id) ||
      !['ACTIVE', 'RESERVED'].includes(lease.state))) return null;
  if (Array.isArray(poolBindings) && poolBindings.length > 1 &&
      !poolBindings.some(b => b && b.task_token === binding.task_token)) return null;
  return {
    task_id: binding.task_id, task_token: binding.task_token, phase: binding.phase,
    conversation_id: binding.conversation_id || null, generation_id: binding.generation_id || null,
    target_thread_id: binding.codex_thread_id,
    target_thread_source: safeToken(binding.codex_wake_target_source ||
      binding.preflight?.codex_wake_target_source || 'REGISTERED_TASK_BINDING'),
    model: safeToken(binding.expected_model || binding.model || null),
    workspace_sha256: sha(binding.expected_workspace.toLowerCase()),
    plan_token: safeToken(binding.plan_token),
    plan_sha256: SHA256.test(binding.build_plan_sha256 || binding.plan_sha256 || '')
      ? String(binding.build_plan_sha256 || binding.plan_sha256).toUpperCase() : null
  };
}

function planArtifactIdentity(planArtifact, binding, {conversationId, generationId, dispatch = null}) {
  if (!planArtifact || typeof planArtifact.content !== 'string' ||
      !UUID.test(conversationId || '') || !UUID.test(generationId || '')) return null;
  const expectedToken = dispatch?.plan_token || binding?.plan_token ||
    binding?.preflight?.manual_receipt?.plan_token || null;
  if (!safeToken(expectedToken)) return null;
  const content = planArtifact.content;
  const lastLine = content.trimEnd().split(/\r?\n/).at(-1) || '';
  const match = lastLine.match(PLAN_TOKEN_LINE);
  if (!match || match[1] !== expectedToken) return null;
  if (binding?.task_id && !content.includes(binding.task_id)) return null;
  if (binding?.task_token && !content.includes(binding.task_token)) return null;
  const planSha = sha(content);
  if (planArtifact.sha256 && SHA256.test(planArtifact.sha256) &&
      planArtifact.sha256.toUpperCase() !== planSha) return null;
  const dispatchPlanSha = dispatch?.plan_sha256 || binding?.preflight?.manual_receipt?.plan_sha256;
  const shaMatches = dispatchPlanSha && SHA256.test(dispatchPlanSha)
    ? dispatchPlanSha.toUpperCase() === planSha : true;
  if (!shaMatches) return null;
  return {plan_sha256: planSha, plan_token: expectedToken,
    plan_path: typeof planArtifact.path === 'string' ? safeToken(planArtifact.path, 160) : null,
    response_time: typeof planArtifact.response_time === 'string' ? planArtifact.response_time : null,
    file_mtime: planArtifact.mtime_ms};
}

function selectActualWorkGeneration({binding, responses = [], handoffs = [], settlements = [],
  dispatch = null, task = null, planArtifact = null}) {
  const conversationId = typeof binding?.conversation_id === 'string' ? binding.conversation_id : null;
  if (!UUID.test(conversationId || '')) return {status: 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND'};
  const rows = Array.isArray(responses) ? responses.filter(r =>
    r.conversation_id === conversationId && r.hook_event_name === 'afterAgentResponse' &&
    UUID.test(r.generation_id || '')) : [];
  if (!rows.length) return {status: 'CONTINUATION_NO_GENERATION_NO_SEND'};
  const expectedToken = binding.task_token;
  const expectedPlanToken = dispatch?.plan_token || binding.plan_token ||
    binding.preflight?.manual_receipt?.plan_token || null;
  const handoffRows = Array.isArray(handoffs) ? handoffs : [];
  const settledGenerations = new Set(Array.isArray(settlements) ? settlements
    .filter(s => s?.no_retry === true && (s.task_token || s.evidence?.task_token) === expectedToken)
    .map(s => s.evidence?.generation_id || s.generation_id).filter(UUID.test) : []);
  // A later reviewed settlement of the same registered task is authoritative for
  // its own generation; generations produced after it are not part of that settlement.
  const settledAt = Array.isArray(settlements) ? settlements
    .filter(s => s?.no_retry === true && (s.task_token || s.evidence?.task_token) === expectedToken)
    .map(s => Date.parse(s.settled_at || s.review?.settled_at || s.observed_at || ''))
    .filter(Number.isFinite).sort((a, b) => b - a)[0] : undefined;
  const tokenInText = text => typeof text === 'string' && text.includes(expectedToken);
  const planTokenInText = text => typeof text === 'string' && !!expectedPlanToken && text.includes(expectedPlanToken);
  const normWorkspace = value => typeof value === 'string'
    ? value.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\').replace(/[\\/]+$/, '').toLowerCase() : null;
  const fs = require('node:fs');
  const intentAt = Number.isFinite(Date.parse(binding.build_intent_at || ''))
    ? Date.parse(binding.build_intent_at) : null;
  const intentFile = typeof binding.build_intent_file === 'string' ? binding.build_intent_file : null;
  const intentRoot = typeof binding.intent_data_root === 'string' ? binding.intent_data_root : null;
  let intentRecord = null;
  if (intentFile) {
    const resolved = intentRoot ? path.join(intentRoot, intentFile)
      : (path.isAbsolute(intentFile) ? intentFile : null);
    if (resolved) { try { intentRecord = JSON.parse(fs.readFileSync(resolved, 'utf8')); } catch {} }
  }
  const intentAtFromRecord = Number.isFinite(Date.parse(intentRecord?.created_at || ''))
    ? Date.parse(intentRecord.created_at) : null;
  const startedAt = Math.max(...[intentAt, intentAtFromRecord].filter(Number.isFinite), -Infinity);
  const afterIntent = row => !Number.isFinite(startedAt) ||
    (Number.isFinite(Date.parse(row.timestamp || '')) && Date.parse(row.timestamp) >= startedAt);
  const expectedBuildModel = binding.expected_model || binding.build_expected_model || null;
  const buildModelMatches = row => !expectedBuildModel || expectedBuildModel === firstHook.PENDING ||
    !row.model || row.model === expectedBuildModel;
  const dispatchEvidence = Boolean(dispatch && dispatch.task_token === expectedToken &&
    (!dispatch.task_id || dispatch.task_id === binding.task_id) &&
    dispatch.status === 'SUBMITTED' &&
    dispatch.conversation_id === conversationId &&
    (!task || (task.task_token === expectedToken && !task.task_id ||
      task.task_id === binding.task_id) &&
      (!task.workspace || norm(task.workspace) === norm(binding.expected_workspace))) &&
    (!binding.preflight?.manual_receipt ||
      binding.preflight.manual_receipt.generation_id === rows[0].generation_id));
  const confirmedDispatch = Boolean(dispatchEvidence && !binding.plan_token && !binding.preflight?.manual_receipt);
  const candidates = [];
  for (const row of rows) {
    if (!afterIntent(row) || !buildModelMatches(row)) continue;
    const handoff = handoffRows.find(h => h.conversation_id === conversationId &&
      h.generation_id === row.generation_id);
    const text = typeof row.text === 'string' ? row.text : '';
    const emptyResponse = text.trim() === '';
    const tokenEvidence = tokenInText(text) || tokenInText(handoff?.final_response_text) || tokenInText(handoff?.text);
    const planEvidence = planTokenInText(text) || planTokenInText(handoff?.final_response_text) ||
      planTokenInText(handoff?.text);
    const dispatchReviewed = dispatch?.plan_ready_generation && dispatch.plan_ready_generation === row.generation_id;
    const manualReviewed = binding.preflight?.manual_receipt?.generation_id === row.generation_id;
    const planProven = emptyResponse && !!planArtifactIdentity(planArtifact, binding, {
      conversationId, generationId: row.generation_id, dispatch
    });
    const genuineWork = Boolean(handoff) ||
      (dispatchEvidence && rows[0].generation_id === row.generation_id && !rows.slice(1).length) ||
      tokenEvidence || planProven || Boolean(dispatchReviewed || manualReviewed);
    if (!genuineWork) continue;
    if (settledGenerations.has(row.generation_id)) continue;
    const responseTime = Number.isFinite(Date.parse(row.timestamp || '')) ? Date.parse(row.timestamp) : 0;
    const handoffTime = Number.isFinite(Date.parse(handoff?.timestamp || handoff?.generated_at || ''))
      ? Date.parse(handoff.timestamp || handoff.generated_at) : 0;
    candidates.push({row, handoff, confirmedDispatch, tokenEvidence, emptyResponse, planProven,
      dispatchReviewed, manualReviewed, responseTime, handoffTime});
  }
  if (!candidates.length) return {status: 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND'};
  // More than one genuine work generation requires independent artifact review.
  // Later tokenless summaries are excluded above and never override the actual work.
  // A genuine task-bound plan artifact proves the exact work generation even when
  // a subsequent tokenless summary/refusal exists (#197-like evidence).
  const artifactProven = candidates.filter(c => c.planProven);
  const distinct = [...new Set((artifactProven.length ? artifactProven : candidates).map(c => c.row.generation_id))];
  if (distinct.length !== 1) return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND'};
  const chosen = (artifactProven.length ? artifactProven : candidates)
    .find(c => c.row.generation_id === distinct[0]);
  const chosenTime = Math.max(chosen.responseTime, chosen.handoffTime);
  if (Number.isFinite(settledAt) && chosenTime > settledAt)
    return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND'};
  const laterWriting = rows.some(r => r.generation_id !== chosen.row.generation_id &&
    Number.isFinite(Date.parse(r.timestamp || '')) && Date.parse(r.timestamp) > chosenTime &&
    (typeof r.text === 'string' ? r.text.trim() !== '' : false) &&
    !settledGenerations.has(r.generation_id) &&
    !tokenInText(r.text) && !planTokenInText(r.text));
  if (laterWriting)
    return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND'};
  return {status: 'SELECTED', candidate: chosen, rows};
}

function observedFallback({binding, responses = [], transcript = [], claimPresent = false}) {
  const conversationId = binding?.conversation_id;
  const matching = responses.filter(r => r.conversation_id === conversationId &&
    r.hook_event_name === 'afterAgentResponse' && UUID.test(r.generation_id || ''));
  const distinctGenerations = [...new Set(matching.map(r => r.generation_id))];
  if (distinctGenerations.length !== 1) return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND', no_retry: true};
  return observedRealTerminal({binding, conversationId, generationId: distinctGenerations[0],
    responses, transcript, claimPresent});
}

function classifyObservedContinuation({binding = null, lease = null, settlements = [], responses = [],
  transcript = [], handoffs = [], dispatch = null, task = null, planArtifact = null,
  claimPresent = false, poolBindings = [], observedFallbackOnly = false} = {}) {
  const identity = verifiedIdentity(binding, lease, []);
  if (!identity) return {status: 'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND', no_retry: true};
  // Multi-slot ambiguity applies only when distinct live bindings are supplied.
  if (Array.isArray(poolBindings) && poolBindings.length > 1)
    return {status: 'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND', no_retry: true};
  if (observedFallbackOnly) return {status: 'NO_CONTINUATION_ELIGIBLE', no_retry: true,
    reason_code: 'POOL_TARGET_AMBIGUOUS_NO_SEND'};
  const conversation = binding.conversation_id;
  if (claimPresent) return {status: 'NO_CONTINUATION_ELIGIBLE', no_retry: true};
  if (settledByReview({task_token: binding.task_token, phase: binding.phase,
    event: {conversation_id: conversation, generation_id: null}}, settlements))
    return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND', no_retry: true,
      reason_code: 'REVIEWED_SETTLEMENT_NEEDS_INDEPENDENT_ARTIFACT_REVIEW'};
  const selected = selectActualWorkGeneration({binding, responses, handoffs, settlements, dispatch, task, planArtifact});
  if (selected.status !== 'SELECTED') {
    if (selected.status === 'CONTINUATION_NO_GENERATION_NO_SEND' ||
        (selected.status === 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND' &&
          !dispatch?.conversation_id && !task?.task_id && !planArtifact && handoffs.length === 0))
      return {...selected, ...observedFallback({binding, responses, transcript, claimPresent}), no_retry: true};
    if (selected.status === 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND' &&
        (!dispatch || dispatch.conversation_id !== conversation) &&
        (!task || !task.task_id) && !planArtifact && handoffs.length === 0 &&
        responses.length === 1 && responses[0].generation_id &&
          observedRealTerminal({binding, conversationId: conversation,
            generationId: responses[0].generation_id, responses, transcript, claimPresent}).status ===
          'UNCLAIMED_REAL_TERMINAL_OBSERVED')
      return observedFallback({binding, responses, transcript, claimPresent});
    return {...selected, no_retry: true};
  }
  const {candidate} = selected;
  const generation = candidate.row.generation_id;
  const exactRows = selected.rows.filter(r => r.generation_id === generation);
  if (exactRows.length !== 1) return {status: 'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND', no_retry: true};
  const response = candidate.row;
  const ending = Array.isArray(transcript) ? transcript.at(-1) : null;
  const terminal = ending?.type === 'turn_ended'
    ? ending
    : (Array.isArray(transcript) ? [...transcript].reverse().find(r =>
        r?.type === 'turn_ended' && r?.status === 'success') : null);
  if (terminal?.type !== 'turn_ended' || terminal.status !== 'success')
    return {status: 'CONTINUATION_UNCERTAIN_NO_RETRY', no_retry: true, send_state: 'UNKNOWN'};
  if (typeof response.transcript_path !== 'string' || !response.transcript_path.trim())
    return {status: 'CONTINUATION_UNCERTAIN_NO_RETRY', no_retry: true, send_state: 'UNKNOWN'};
  const artifact = planArtifactIdentity(planArtifact, binding, {conversationId: conversation,
    generationId: generation, dispatch});
  const needsArtifact = binding.phase === 'PlanReady' || candidate.emptyResponse ||
    Boolean(binding.plan_token);
  if (needsArtifact && !artifact)
    return {...observedFallback({binding, responses, transcript, claimPresent}),
      no_retry: true, send_state: 'UNKNOWN'};
  const evidence = {
    response: {conversation_id: response.conversation_id, generation_id: response.generation_id,
      transcript_path: response.transcript_path, timestamp: response.timestamp || null,
      model: response.model || null, hook_event_name: response.hook_event_name, text_sha256: sha(response.text || '')},
    terminal,
    handoff: candidate.handoff ? {generation_id: candidate.handoff.generation_id,
      conversation_id: candidate.handoff.conversation_id, model: candidate.handoff.model || null,
      timestamp: candidate.handoff.timestamp || null} : null,
    dispatch: dispatch ? {task_token: dispatch.task_token, task_id: dispatch.task_id,
      conversation_id: dispatch.conversation_id, status: dispatch.status,
      envelope_sha256: dispatch.envelope_sha256 || null} : null,
    plan: artifact,
    identity
  };
  return {status: 'CONTINUATION_UNCLAIMED_REAL_TERMINAL', no_retry: true,
    continuation_class: UNCLAIMED_REAL_TERMINAL,
    conversation_id: conversation, generation_id: generation,
    target_thread_id: identity.target_thread_id,
    evidence_sha256: shaJson(evidence),
    claim_id: null, claim_file: null,
    receiver_status: 'OBSERVED_REAL_TERMINAL_NO_CLAIM',
    send_state: 'UNKNOWN', receipt_claimed: false,
    model: safeToken(response.model || candidate.handoff?.model || identity.model),
    plan_sha256: artifact?.plan_sha256 || identity.plan_sha256,
    evidence};
}

function buildObservedContinuationDetails({binding, decision, evidence = {}, registeredTarget = null}) {
  const identity = verifiedIdentity(binding, null, evidence.poolBindings);
  if (!identity || !decision || decision.status !== 'CONTINUATION_UNCLAIMED_REAL_TERMINAL' ||
      decision.claim_id !== null || decision.send_state !== 'UNKNOWN') return null;
  const evidenceSha = SHA256.test(decision.evidence_sha256 || '') ? decision.evidence_sha256.toUpperCase() : null;
  if (!evidenceSha || !UUID.test(decision.conversation_id || '') || !UUID.test(decision.generation_id || ''))
    return null;
  const target = registeredTarget && UUID.test(registeredTarget.codex_thread_id || '') &&
    registeredTarget.codex_thread_id === identity.target_thread_id &&
    registeredTarget.task_id === identity.task_id &&
    registeredTarget.task_token === identity.task_token &&
    registeredTarget.conversation_id === identity.conversation_id &&
    registeredTarget.workspace_sha256 === identity.workspace_sha256 &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(registeredTarget.project_id || '')
    ? registeredTarget : null;
  const details = {
    schema_version: 1,
    event_type: 'runner-continuation-required',
    task_id: safeToken(identity.task_id),
    task_token: safeToken(identity.task_token),
    phase: identity.phase,
    run_id: safeToken(binding.run_id || null),
    conversation_id: decision.conversation_id,
    generation_id: decision.generation_id,
    claim_id: null,
    claim_status: null,
    receiver_status: 'OBSERVED_REAL_TERMINAL_NO_CLAIM',
    receiver_exit_code: null,
    send_state: 'UNKNOWN',
    receiver_stage: null,
    target_thread_id: identity.target_thread_id,
    target_thread_source: identity.target_thread_source,
    model: safeToken(decision.model || identity.model),
    workspace_sha256: identity.workspace_sha256,
    plan_token: identity.plan_token,
    plan_sha256: SHA256.test(decision.plan_sha256 || '') ? decision.plan_sha256.toUpperCase() : identity.plan_sha256,
    recommended_action: 'CONTROLLER_REVIEW_REAL_TERMINAL_NO_CLAIM',
    review_turn_id: null,
    review_turn_source: 'NATIVE_TARGET_READ_REQUIRED',
    continuation_class: UNCLAIMED_REAL_TERMINAL,
    evidence_sha256: evidenceSha,
    continuation_instruction: 'Real terminal evidence only, not a Codex receipt: read native target turn first and reconcile by exact authenticated readback; do not invent a claim, do not create a second slot, and do not resend on UNKNOWN.'
  };
  if (target) details.registered_target = target;
  if (typeof binding.acting_controller_id === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(binding.acting_controller_id))
    details.acting_controller_id = binding.acting_controller_id;
  if (typeof binding.review_receiver === 'string' && /^(?:dot|sub_controller|main_controller|codex)$/.test(binding.review_receiver))
    details.review_receiver = binding.review_receiver;
  details.observed_event_message_id = observedEventMessageId(details);
  return details;
}

function observedEventMessageId(details) {
  if (!details || details.claim_id !== null || details.send_state !== 'UNKNOWN' ||
      details.continuation_class !== UNCLAIMED_REAL_TERMINAL || !SHA256.test(details.evidence_sha256 || ''))
    return null;
  const bytes = sha(`${details.event_type}:${details.task_id}:${details.phase}:${details.conversation_id}:${details.generation_id}:${details.target_thread_id}:${details.evidence_sha256}`)
    .slice(0, 32);
  const hex = bytes.toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20)}`;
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

function registeredTargetFromBinding(binding, projectId, options = {}) {
  const identity = verifiedIdentity(binding, options.lease, options.poolBindings);
  if (!identity || typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(projectId))
    return null;
  const conversation = binding.conversation_id;
  if (!UUID.test(conversation || '') || !UUID.test(options.generation_id || '')) return null;
  return Object.freeze({
    codex_thread_id: identity.target_thread_id,
    target_thread_source: identity.target_thread_source,
    task_id: identity.task_id,
    task_token: identity.task_token,
    project_id: projectId,
    conversation_id: conversation,
    workspace_sha256: identity.workspace_sha256,
    generation_id: options.generation_id,
    plan_sha256: options.plan_sha256 || identity.plan_sha256 || null
  });
}

function dsToken(value) {
  return typeof value === 'string' && /^[A-Z0-9][A-Z0-9_-]{2,127}$/.test(value) ? value : null;
}

function dsTaskId(value) {
  return typeof value === 'string' && /^[A-Z0-9][A-Z0-9_.-]{2,128}$/.test(value) ? value : null;
}

function dsUuid(value) {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

function dsSha(value) {
  return typeof value === 'string' && SHA256.test(value) ? value.toUpperCase() : null;
}

function dsCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,96}$/.test(value) ? value : null;
}

function normWs(value) {
  return typeof value === 'string' && value.trim() ? norm(value).replace(/[\\/]+$/, '') : null;
}

function addMissing(missing, code) {
  const safe = dsCode(code);
  if (safe && missing.length < MAX_MISSING_EVIDENCE && !missing.includes(safe)) missing.push(safe);
}

function pickTimestamp(values, now, missing) {
  const hasNow = Number.isFinite(now);
  let best = null;
  let futureSeen = false;
  for (const raw of values) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) continue;
    if (hasNow && ms > now) {
      futureSeen = true;
      continue;
    }
    if (best === null || ms > best.ms) best = { iso: new Date(ms).toISOString(), ms };
  }
  if (futureSeen) addMissing(missing, 'FUTURE_TIMESTAMP_IGNORED');
  if (best === null) addMissing(missing, 'EVIDENCE_TIMESTAMP_MISSING');
  return { at: best ? best.iso : null, at_ms: best ? best.ms : null, future: futureSeen };
}

function classifyDispatchState(input = {}) {
  const missing = [];
  if (Array.isArray(input.extra_missing_evidence)) {
    for (const item of input.extra_missing_evidence) addMissing(missing, item);
  }
  const now = Number.isFinite(input.now) ? input.now : NaN;
  const freshMs = Number.isSafeInteger(input.freshMs) && input.freshMs > 0
    ? input.freshMs : DISPATCH_STATE_FRESH_MS;
  const expectedToken = dsToken(input.task_token || input.binding?.task_token || input.lease?.task_token);
  const expectedTaskId = dsTaskId(input.task_id || input.binding?.task_id || input.lease?.task_id);
  const expectedConv = dsUuid(input.conversation_id || input.binding?.conversation_id || input.lease?.conversation_id);
  const expectedGen = dsUuid(input.generation_id || input.binding?.generation_id || input.lease?.generation_id);
  const expectedThread = dsUuid(input.target_thread_id || input.binding?.codex_thread_id || input.lease?.controller_id);
  const expectedWsRaw = input.expected_workspace || input.binding?.expected_workspace || input.lease?.workspace_path || null;
  const expectedWs = normWs(expectedWsRaw);
  const expectedWsSha = typeof expectedWsRaw === 'string' && expectedWsRaw.trim()
    ? sha(path.resolve(expectedWsRaw).toLowerCase()) : null;
  const expectedDraftSha = dsSha(input.expected_draft_sha256 || input.binding?.expected_draft_sha256);
  const poolAmbiguous = input.pool_ambiguous === true;
  const explicitUniqueTarget = typeof input.unique_target === 'boolean' ? input.unique_target : null;
  let identityConflict = false;

  const checkIdentity = (rec, { checkConv = false, checkThread = false } = {}) => {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return false;
    if (expectedToken && rec.task_token && rec.task_token !== expectedToken) return false;
    if (expectedTaskId && rec.task_id && rec.task_id !== expectedTaskId) {
      identityConflict = true;
      addMissing(missing, 'TASK_ID_CONFLICT');
      return false;
    }
    const recWs = normWs(rec.workspace || rec.expected_workspace || rec.binding?.expected_workspace);
    if (expectedWs && recWs && recWs !== expectedWs) {
      identityConflict = true;
      addMissing(missing, 'WORKSPACE_CONFLICT');
      return false;
    }
    const recWsSha = dsSha(rec.workspace_sha256);
    if (expectedWsSha && recWsSha && recWsSha !== expectedWsSha) {
      identityConflict = true;
      addMissing(missing, 'WORKSPACE_CONFLICT');
      return false;
    }
    if (checkConv) {
      const recConv = dsUuid(rec.event?.conversation_id || rec.conversation_id);
      if (expectedConv && recConv && recConv !== expectedConv) {
        identityConflict = true;
        addMissing(missing, 'CONVERSATION_CONFLICT');
        return false;
      }
    }
    if (checkThread) {
      const recThread = dsUuid(rec.binding?.codex_thread_id || rec.target_thread_id);
      if (expectedThread && recThread && recThread !== expectedThread) {
        identityConflict = true;
        addMissing(missing, 'TARGET_THREAD_CONFLICT');
        return false;
      }
    }
    return true;
  };

  const timeline = [];
  const push = (entry) => timeline.push(entry);

  for (const r of Array.isArray(input.preClickRefusals) ? input.preClickRefusals : []) {
    if (!checkIdentity(r)) continue;
    if (r.record_kind !== 'PRE_CLICK_REFUSAL' || r.attempt !== 'PRE_CLICK' || r.no_retry !== true) {
      addMissing(missing, 'PRE_CLICK_REFUSAL_INVALID');
      continue;
    }
    const ts = pickTimestamp([r.observed_at], now, missing);
    const sub = dsCode(String(r.status || '').split(':').slice(0, 2).join(':')) || 'PRE_CLICK_REFUSAL';
    push({
      kind: 'PRE_CLICK_REFUSAL',
      classified_state: DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL,
      sub_status: sub,
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(r.conversation_id),
      generation_id: dsUuid(r.generation_id),
      send_attempted: false,
      draft_written: false,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'UNKNOWN',
      user_draft_protected: true,
      independent_receipt: false,
      mismatched_event: false
    });
  }

  for (const r of Array.isArray(input.rejections) ? input.rejections : []) {
    if (!checkIdentity(r)) continue;
    if (r.outcome !== 'EXPLICIT_REJECTION' || r.no_retry !== true) continue;
    const ts = pickTimestamp([r.observed_at], now, missing);
    const mismatched = r.conversation_match === false || r.workspace_match === false || r.model_match === false;
    push({
      kind: 'EVENT_REJECTION',
      classified_state: DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL,
      sub_status: dsCode(r.reason_code) || 'EXPLICIT_REJECTION',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(r.conversation_id),
      generation_id: dsUuid(r.generation_id),
      send_attempted: false,
      draft_written: false,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'UNKNOWN',
      user_draft_protected: true,
      independent_receipt: false,
      mismatched_event: mismatched
    });
  }

  for (const j of Array.isArray(input.focusFreeJournals) ? input.focusFreeJournals : []) {
    if (!checkIdentity(j)) continue;
    const ts = pickTimestamp([j.confirmed_at, j.updated_at, j.submit_intent_at, j.prepared_at, j.started_at], now, missing);
    const draftSha = dsSha(j.draft_sha256 || j.prompt_hash);
    const jState = dsCode(j.state);
    const failedFrom = dsCode(j.failed_from);
    const cleanup = DRAFT_CLEANUP_VALUES.has(j.draft_cleanup) ? j.draft_cleanup : null;
    const failureCode = dsCode(j.failure_code);
    const base = {
      kind: 'FOCUS_FREE_JOURNAL',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(j.conversation_id),
      generation_id: dsUuid(j.generation_id),
      draft_sha256: draftSha,
      draft_cleanup: cleanup,
      user_draft_protected: true,
      mismatched_event: false
    };
    if (jState === 'CONFIRMED' && typeof j.confirmed_at === 'string' &&
        FOCUS_FREE_CONFIRMATIONS.has(j.confirmation) && j.independent_receipt === true) {
      push({ ...base, classified_state: DISPATCH_STATES.SENT_OR_RUNNING, sub_status: 'CONFIRMED',
        send_attempted: true, draft_written: true, composer_matches_machine_draft: null,
        composer_ownership: 'NONE', independent_receipt: true });
    } else if (jState === 'SUBMITTING' || jState === 'AMBIGUOUS_NO_RETRY' ||
        (typeof j.submit_intent_at === 'string' && j.submit_intent_at)) {
      addMissing(missing, 'INDEPENDENT_SEND_RECEIPT_MISSING');
      push({ ...base, classified_state: DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN,
        sub_status: jState || 'AMBIGUOUS_NO_RETRY', send_attempted: true,
        draft_written: j.draft_written === true ? true : (draftSha ? true : null),
        composer_matches_machine_draft: typeof j.composer_matches_machine_draft === 'boolean'
          ? j.composer_matches_machine_draft : null,
        composer_ownership: 'UNKNOWN', independent_receipt: false });
    } else if (FOCUS_FREE_DRAFT_STATES.has(jState) ||
        (jState === 'PAUSED_NO_RETRY' && FOCUS_FREE_DRAFT_STATES.has(failedFrom))) {
      const sendAttempted = j.send_attempted === true ? true
        : (j.send_attempted === false ? false : null);
      if (sendAttempted !== false) {
        addMissing(missing, 'SEND_ATTEMPT_STATE_UNKNOWN');
        push({ ...base, classified_state: DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN,
          sub_status: failureCode || jState || 'PAUSED_NO_RETRY',
          send_attempted: sendAttempted, draft_written: j.draft_written === true ? true : null,
          composer_matches_machine_draft: null, composer_ownership: 'UNKNOWN', independent_receipt: false });
      } else if (!draftSha) {
        addMissing(missing, 'ORIGINAL_DRAFT_HASH_MISSING');
        push({ ...base, classified_state: DISPATCH_STATES.UNKNOWN,
          sub_status: failureCode || jState || 'DRAFT_HASH_MISSING',
          send_attempted: false, draft_written: j.draft_written === true ? true : null,
          composer_matches_machine_draft: null, composer_ownership: 'UNKNOWN', independent_receipt: false });
      } else {
        const mismatch = j.composer_matches_machine_draft === false ||
          cleanup === 'NOT_EXACT_DRAFT_PRESERVED' || cleanup === 'CLEAR_FAILED' ||
          cleanup === 'CLEAR_READBACK_FAILED' ||
          failureCode === 'PROMPT_VERIFY_FAILED' || failureCode === 'PRE_SUBMIT_EDITOR_CHANGED';
        const cleared = cleanup === 'CLEARED' && j.composer_matches_machine_draft === false;
        const hashMismatch = Boolean(expectedDraftSha && draftSha !== expectedDraftSha);
        const ownership = cleared ? 'CLEARED_BY_EXACT_MATCH'
          : (mismatch || hashMismatch) ? 'UNKNOWN_OR_USER'
          : (failedFrom === 'COMPOSER_WRITE_INTENT' && j.draft_written === null) ? 'UNKNOWN'
          : 'PROVEN_MACHINE_DRAFT';
        push({ ...base, classified_state: DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT,
          sub_status: failureCode || jState || 'PAUSED_NO_RETRY',
          send_attempted: false, draft_written: typeof j.draft_written === 'boolean' ? j.draft_written : true,
          composer_matches_machine_draft: typeof j.composer_matches_machine_draft === 'boolean'
            ? j.composer_matches_machine_draft : (mismatch ? false : null),
          draft_cleanup: cleanup || (mismatch && !cleared ? 'NOT_EXACT_DRAFT_PRESERVED' : null),
          composer_ownership: ownership, independent_receipt: false });
      }
    } else if (FOCUS_FREE_PRE_DRAFT_STATES.has(jState) ||
        (jState === 'PAUSED_NO_RETRY' && FOCUS_FREE_PRE_DRAFT_STATES.has(failedFrom))) {
      const sendAttempted = j.send_attempted === true ? true
        : (j.send_attempted === false ? false : null);
      push({ ...base,
        classified_state: sendAttempted === false ? DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL : DISPATCH_STATES.UNKNOWN,
        sub_status: failureCode || jState || 'PAUSED_NO_RETRY',
        send_attempted: sendAttempted, draft_written: false, composer_matches_machine_draft: null,
        composer_ownership: 'UNKNOWN', independent_receipt: false });
    } else {
      addMissing(missing, 'FOCUS_FREE_JOURNAL_INCOMPLETE');
      push({ ...base, classified_state: DISPATCH_STATES.UNKNOWN, sub_status: jState || 'UNKNOWN',
        send_attempted: typeof j.send_attempted === 'boolean' ? j.send_attempted : null,
        draft_written: typeof j.draft_written === 'boolean' ? j.draft_written : null,
        composer_matches_machine_draft: null, composer_ownership: 'UNKNOWN', independent_receipt: false });
    }
  }

  for (const inv of Array.isArray(input.buildInvocations) ? input.buildInvocations : []) {
    if (!checkIdentity(inv)) continue;
    const ts = pickTimestamp([inv.completed_at, inv.updated_at, inv.submitted_at, inv.build_intent_at, inv.created_at], now, missing);
    const invStatus = dsCode(inv.status);
    const base = {
      kind: 'BUILD_INVOCATION',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(inv.conversation_id),
      generation_id: dsUuid(inv.generation_id || inv.plan_generation_id),
      draft_written: null,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'NONE',
      user_draft_protected: true,
      mismatched_event: false
    };
    if (invStatus === 'BUILD_CLICK_SUBMITTED' && inv.click_evidence?.clicked === true) {
      push({ ...base, classified_state: DISPATCH_STATES.SENT_OR_RUNNING, sub_status: 'BUILD_CLICK_SUBMITTED',
        send_attempted: true, independent_receipt: true });
    } else if (invStatus === 'BUILD_CLICK_UNCERTAIN_NO_RETRY') {
      addMissing(missing, 'INDEPENDENT_SEND_RECEIPT_MISSING');
      push({ ...base, classified_state: DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN,
        sub_status: 'BUILD_CLICK_UNCERTAIN_NO_RETRY', send_attempted: true, independent_receipt: false });
    } else {
      addMissing(missing, 'INVOCATION_EVIDENCE_INCOMPLETE');
      push({ ...base, classified_state: DISPATCH_STATES.UNKNOWN,
        sub_status: invStatus || 'INVOCATION_EVIDENCE_INCOMPLETE',
        send_attempted: null, independent_receipt: false });
    }
  }

  for (const c of Array.isArray(input.wakeClaims) ? input.wakeClaims : []) {
    if (!checkIdentity(c, { checkConv: true, checkThread: true })) continue;
    const ts = pickTimestamp([c.completed_at, c.retry_started_at, c.claimed_at, c.event?.timestamp], now, missing);
    const stages = stageSet(c);
    const sendStarted = [...SEND_STAGES].some(s => stages.has(s));
    const draftSha = dsSha(c.receiver_machine_message_sha256);
    const cleanup = DRAFT_CLEANUP_VALUES.has(c.receiver_draft_cleanup) ? c.receiver_draft_cleanup : null;
    const status = dsCode(c.status || c.receiver_status);
    const conv = dsUuid(c.event?.conversation_id || c.conversation_id);
    const gen = dsUuid(c.event?.generation_id || c.generation_id);
    const base = {
      kind: 'WAKE_CLAIM',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: conv, generation_id: gen,
      draft_sha256: draftSha, draft_cleanup: cleanup,
      user_draft_protected: true, mismatched_event: false
    };
    if (c.status === 'WAKE_CONFIRMED' && c.receiver_status === 'UIA_WAKE_CONFIRMED' &&
        c.receiver_ok === true && c.receiver_exit_code === 0 &&
        (stages.has('message_marker_readback_verified') || c.receiver_send_attempted === true)) {
      push({ ...base, classified_state: DISPATCH_STATES.SENT_OR_RUNNING, sub_status: 'WAKE_CONFIRMED',
        send_attempted: true, draft_written: true, composer_matches_machine_draft: null,
        composer_ownership: 'NONE', independent_receipt: stages.has('message_marker_readback_verified') });
    } else if (UNKNOWN_RECEIVER_STATUSES.has(c.status) || UNKNOWN_RECEIVER_STATUSES.has(c.receiver_status) ||
        (c.receiver_send_attempted === true && c.status !== 'WAKE_CONFIRMED' && !stages.has('message_marker_readback_verified')) ||
        (sendStarted && c.status !== 'WAKE_CONFIRMED') ||
        c.status === 'WAKE_RECEIVER_RUNNING_NO_RETRY') {
      addMissing(missing, 'INDEPENDENT_SEND_RECEIPT_MISSING');
      push({ ...base, classified_state: DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN,
        sub_status: status || 'SEND_ATTEMPT_UNKNOWN',
        send_attempted: c.receiver_send_attempted === true || sendStarted ? true : null,
        draft_written: stages.has('draft_written') ? true : null,
        composer_matches_machine_draft: typeof c.receiver_current_composer_matches_machine_message === 'boolean'
          ? c.receiver_current_composer_matches_machine_message : null,
        composer_ownership: 'UNKNOWN', independent_receipt: false });
    } else if (stages.has('draft_written') || c.status === 'DRAFT_READBACK_MISMATCH_NO_SEND' ||
        c.status === 'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND' ||
        c.receiver_status === 'DRAFT_READBACK_MISMATCH_NO_SEND' ||
        c.receiver_status === 'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND') {
      if (c.no_retry !== true || c.receiver_send_attempted !== false || sendStarted || c.receiver_ok === true) {
        addMissing(missing, 'SEND_ATTEMPT_STATE_UNKNOWN');
        push({ ...base, classified_state: DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN,
          sub_status: status || 'DRAFT_SEND_STATE_UNKNOWN',
          send_attempted: c.receiver_send_attempted === true ? true : null,
          draft_written: true,
          composer_matches_machine_draft: typeof c.receiver_current_composer_matches_machine_message === 'boolean'
            ? c.receiver_current_composer_matches_machine_message : null,
          composer_ownership: 'UNKNOWN', independent_receipt: false });
      } else if (!draftSha) {
        addMissing(missing, 'ORIGINAL_DRAFT_HASH_MISSING');
        push({ ...base, classified_state: DISPATCH_STATES.UNKNOWN,
          sub_status: status || 'ORIGINAL_DRAFT_HASH_MISSING',
          send_attempted: false, draft_written: true,
          composer_matches_machine_draft: typeof c.receiver_current_composer_matches_machine_message === 'boolean'
            ? c.receiver_current_composer_matches_machine_message : null,
          composer_ownership: 'UNKNOWN', independent_receipt: false });
      } else {
        const matches = typeof c.receiver_current_composer_matches_machine_message === 'boolean'
          ? c.receiver_current_composer_matches_machine_message : null;
        const hashMismatch = Boolean(expectedDraftSha && draftSha !== expectedDraftSha);
        const ownership = (cleanup === 'CLEARED' && matches === false) ? 'CLEARED_BY_EXACT_MATCH'
          : (cleanup === 'NOT_EXACT_DRAFT_PRESERVED' || cleanup === 'CLEAR_FAILED' ||
             cleanup === 'CLEAR_READBACK_FAILED' || hashMismatch || matches === false) ? 'UNKNOWN_OR_USER'
          : matches === true ? 'PROVEN_MACHINE_DRAFT' : 'UNKNOWN';
        push({ ...base, classified_state: DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT,
          sub_status: status || 'PROVEN_MACHINE_DRAFT_NOT_SENT',
          send_attempted: false, draft_written: true,
          composer_matches_machine_draft: matches,
          composer_ownership: ownership, independent_receipt: false });
      }
    } else if (provenPreSendRefusal(c) ||
        (COMPOSER_BLOCKING_STATUSES.has(c.status) && c.receiver_send_attempted === false &&
          !sendStarted && c.no_retry === true)) {
      push({ ...base, classified_state: DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL,
        sub_status: status || 'PRE_SEND_REFUSAL', send_attempted: false, draft_written: false,
        composer_matches_machine_draft: null, composer_ownership: 'UNKNOWN', independent_receipt: false });
    } else {
      addMissing(missing, 'WAKE_CLAIM_UNCLASSIFIED');
      push({ ...base, classified_state: DISPATCH_STATES.UNKNOWN, sub_status: status || 'UNKNOWN',
        send_attempted: typeof c.receiver_send_attempted === 'boolean' ? c.receiver_send_attempted : null,
        draft_written: null, composer_matches_machine_draft: null,
        composer_ownership: 'UNKNOWN', independent_receipt: false });
    }
  }

  for (const s of Array.isArray(input.stoppedBuilds) ? input.stoppedBuilds : []) {
    if (!checkIdentity(s)) continue;
    if ((s.kind !== 'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY' &&
         s.source !== 'ARCHIVED_NATIVE_BUILD_TERMINAL') ||
        s.no_retry !== true || s.terminal_status !== 'SUCCESS') continue;
    const ts = pickTimestamp([s.response_at, s.observed_at], now, missing);
    push({
      kind: 'STOPPED_BUILD_TERMINAL',
      classified_state: DISPATCH_STATES.TERMINAL,
      sub_status: 'ARCHIVED_NATIVE_BUILD_TERMINAL',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(s.conversation_id),
      generation_id: dsUuid(s.generation_id),
      send_attempted: null,
      draft_written: null,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'NONE',
      user_draft_protected: true,
      independent_receipt: false,
      mismatched_event: false
    });
  }

  for (const s of Array.isArray(input.settlements) ? input.settlements : []) {
    if (!s || s.no_retry !== true) continue;
    const tok = s.task_token || s.evidence?.task_token;
    if (expectedToken && tok && tok !== expectedToken) continue;
    if (s.review?.decision !== 'ACCEPTED' && !/REVIEWED|SETTLED|ACCEPTED/.test(s.status || '')) continue;
    const ts = pickTimestamp([s.settled_at, s.review?.settled_at, s.observed_at], now, missing);
    push({
      kind: 'SETTLEMENT',
      classified_state: DISPATCH_STATES.TERMINAL,
      sub_status: dsCode(s.status) || 'REVIEWED_SETTLEMENT',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: dsUuid(s.evidence?.conversation_id || s.conversation_id),
      generation_id: dsUuid(s.evidence?.generation_id || s.generation_id),
      send_attempted: null,
      draft_written: null,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'NONE',
      user_draft_protected: true,
      independent_receipt: true,
      mismatched_event: false
    });
  }

  for (const r of Array.isArray(input.responses) ? input.responses : []) {
    if (!r || r.hook_event_name !== 'afterAgentResponse') continue;
    const rConv = dsUuid(r.conversation_id);
    const rGen = dsUuid(r.generation_id);
    if (!rConv || !rGen) continue;
    if (expectedConv && rConv !== expectedConv) continue;
    const ts = pickTimestamp([r.timestamp], now, missing);
    push({
      kind: 'AGENT_RESPONSE',
      classified_state: DISPATCH_STATES.SENT_OR_RUNNING,
      sub_status: 'AGENT_RESPONSE_OBSERVED',
      at: ts.at, at_ms: ts.at_ms,
      conversation_id: rConv, generation_id: rGen,
      send_attempted: true,
      draft_written: true,
      draft_sha256: null,
      composer_matches_machine_draft: null,
      draft_cleanup: null,
      composer_ownership: 'NONE',
      user_draft_protected: true,
      independent_receipt: false,
      mismatched_event: false
    });
  }

  const timed = timeline.filter(x => x.at_ms !== null)
    .sort((a, b) => a.at_ms - b.at_ms || DISPATCH_STATE_RANK[a.classified_state] - DISPATCH_STATE_RANK[b.classified_state]);
  const untimed = timeline.filter(x => x.at_ms === null);

  let winner = null;
  let sequenceStatus = 'NONE';
  let conflict = false;

  if (timeline.length === 1) {
    winner = timeline[0];
    sequenceStatus = 'SINGLE';
  } else if (timed.length === 0 && untimed.length > 0) {
    sequenceStatus = 'TIE_OR_MISSING_TIMESTAMP';
    addMissing(missing, 'EVIDENCE_TIMESTAMP_MISSING');
    const states = new Set(untimed.map(x => x.classified_state));
    if (states.size === 1) {
      winner = untimed.at(-1);
    } else if (states.has(DISPATCH_STATES.UNKNOWN) || states.has(DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN)) {
      winner = untimed.find(x => x.classified_state === DISPATCH_STATES.UNKNOWN) ||
        untimed.find(x => x.classified_state === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN);
    } else {
      winner = [...untimed].sort((a, b) =>
        DISPATCH_STATE_RANK[b.classified_state] - DISPATCH_STATE_RANK[a.classified_state])[0];
    }
  } else if (timed.length > 0) {
    const validNonRefusal = timed.filter(x =>
      x.classified_state !== DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL &&
      x.classified_state !== DISPATCH_STATES.UNKNOWN);
    const maxMs = timed.at(-1).at_ms;
    let latestGroup = timed.filter(x => x.at_ms === maxMs);
    const matchingLatest = latestGroup.filter(x => !x.mismatched_event);
    if (matchingLatest.length > 0) {
      latestGroup = matchingLatest;
    } else if (validNonRefusal.length > 0) {
      const altMax = validNonRefusal.at(-1).at_ms;
      latestGroup = validNonRefusal.filter(x => x.at_ms === altMax);
    }
    const nonRefusalLatest = latestGroup.filter(x => x.classified_state !== DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL);
    const distinctNonRefusalStates = new Set(nonRefusalLatest.map(x => x.classified_state));
    const distinctNonRefusalGens = new Set(nonRefusalLatest.map(x => x.generation_id).filter(Boolean));
    if (distinctNonRefusalStates.size > 1 && distinctNonRefusalGens.size > 1) {
      conflict = true;
      sequenceStatus = 'CONFLICT';
      addMissing(missing, 'SEQUENCE_CONFLICT_DETECTED');
    } else {
      winner = [...latestGroup].sort((a, b) =>
        DISPATCH_STATE_RANK[b.classified_state] - DISPATCH_STATE_RANK[a.classified_state])[0];
      sequenceStatus = untimed.length > 0 ? 'TIE_OR_MISSING_TIMESTAMP' : 'ORDERED';
    }
    if (!conflict && untimed.some(x =>
        x.classified_state === DISPATCH_STATES.UNKNOWN ||
        x.classified_state === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN)) {
      const untimedBlocker = untimed.find(x => x.classified_state === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN) ||
        untimed.find(x => x.classified_state === DISPATCH_STATES.UNKNOWN);
      if (winner && (winner.classified_state === DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL ||
          winner.classified_state === DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT)) {
        winner = untimedBlocker;
      }
      sequenceStatus = 'TIE_OR_MISSING_TIMESTAMP';
    }
  }

  let finalState = conflict ? DISPATCH_STATES.UNKNOWN : (winner ? winner.classified_state : DISPATCH_STATES.UNKNOWN);
  if ((identityConflict || poolAmbiguous) &&
      finalState !== DISPATCH_STATES.TERMINAL && finalState !== DISPATCH_STATES.SENT_OR_RUNNING) {
    finalState = DISPATCH_STATES.UNKNOWN;
    if (poolAmbiguous) addMissing(missing, 'POOL_TARGET_AMBIGUOUS');
  }
  if (!timeline.length) addMissing(missing, 'NO_DISPATCH_EVIDENCE');

  const supersededHistory = [];
  if (winner && !conflict && (
      winner.classified_state === DISPATCH_STATES.SENT_OR_RUNNING ||
      winner.classified_state === DISPATCH_STATES.TERMINAL ||
      winner.classified_state === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN ||
      winner.classified_state === DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT)) {
    for (const r of timeline) {
      if (r === winner) continue;
      const isHistoricalRefusal = r.classified_state === DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL ||
        r.kind === 'PRE_CLICK_REFUSAL' || r.kind === 'EVENT_REJECTION';
      if (!isHistoricalRefusal) continue;
      if (r.at_ms !== null && winner.at_ms !== null && r.at_ms > winner.at_ms) continue;
      if (supersededHistory.length >= MAX_SUPERSEDED_HISTORY) break;
      supersededHistory.push({
        kind: r.kind,
        sub_status: r.sub_status,
        at: r.at,
        generation_id: r.generation_id,
        superseded_by_kind: winner.kind,
        superseded_by_state: winner.classified_state,
        superseded_by_at: winner.at,
        superseded_by_generation_id: winner.generation_id
      });
    }
  }

  const sendAttempted = conflict ? null : (winner ? winner.send_attempted : null);
  const independentReceipt = conflict ? false : Boolean(winner?.independent_receipt);
  const deliveryOutcome = (finalState === DISPATCH_STATES.SENT_OR_RUNNING)
    ? (independentReceipt ? 'CONFIRMED' : 'UNKNOWN')
    : (finalState === DISPATCH_STATES.TERMINAL)
      ? (winner?.kind === 'STOPPED_BUILD_TERMINAL' ? 'UNKNOWN' : (independentReceipt ? 'CONFIRMED' : 'UNKNOWN'))
      : (finalState === DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT ||
         finalState === DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL)
        ? (sendAttempted === false ? 'NOT_SENT' : 'UNKNOWN')
        : 'UNKNOWN';

  const observedAt = winner?.at || (timed.length ? timed.at(-1).at : null);
  let freshness = 'UNKNOWN';
  if (Number.isFinite(now) && observedAt) {
    const obsMs = Date.parse(observedAt);
    freshness = obsMs > now ? 'UNKNOWN' : (now - obsMs <= freshMs ? 'FRESH' : 'STALE');
  }
  if (freshness === 'STALE') addMissing(missing, 'EVIDENCE_EXPIRED');
  const evidenceKind = (freshness === 'FRESH' &&
      finalState !== DISPATCH_STATES.TERMINAL && finalState !== DISPATCH_STATES.UNKNOWN)
    ? 'LIVE_EVIDENCE'
    : (freshness === 'STALE' || finalState === DISPATCH_STATES.TERMINAL) ? 'SAVED_HISTORY' : 'UNKNOWN';
  const isLive = freshness === 'FRESH' && evidenceKind === 'LIVE_EVIDENCE';

  const draftSha = winner?.draft_sha256 || null;
  const expectedDraftShaMatch = (expectedDraftSha && draftSha) ? (draftSha === expectedDraftSha) : null;
  const composerOwnership = conflict ? 'UNKNOWN' : (winner?.composer_ownership || 'UNKNOWN');
  const userDraftProtected = winner ? winner.user_draft_protected !== false : true;
  const hasUnknownSendAttempt = timeline.some(r =>
    r !== winner && r.classified_state === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN);
  const hasLaterAttemptOrUnknown = hasUnknownSendAttempt || timeline.some(r => r !== winner && (
    r.send_attempted === true ||
    r.classified_state === DISPATCH_STATES.SENT_OR_RUNNING ||
    r.classified_state === DISPATCH_STATES.TERMINAL
  ) && (r.at_ms === null || winner?.at_ms === null || r.at_ms >= winner.at_ms));
  const uniqueTarget = (poolAmbiguous || identityConflict) ? false : explicitUniqueTarget;

  let recoverySuggestion = {
    allowed: false,
    auto_replay: false,
    max_attempts: 0,
    action: null,
    via: null,
    reason_code: 'EVIDENCE_INSUFFICIENT_NO_RETRY'
  };
  if (conflict) recoverySuggestion.reason_code = 'SEQUENCE_CONFLICT_NO_RETRY';
  else if (identityConflict) recoverySuggestion.reason_code = 'TARGET_IDENTITY_CONFLICT_NO_RETRY';
  else if (poolAmbiguous || uniqueTarget === false) recoverySuggestion.reason_code = 'TARGET_NOT_UNIQUE_NO_RETRY';
  else if (finalState === DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN) recoverySuggestion.reason_code = 'SEND_ATTEMPT_UNKNOWN_NO_REPLAY';
  else if (finalState === DISPATCH_STATES.SENT_OR_RUNNING) recoverySuggestion.reason_code = 'ALREADY_SENT_OR_RUNNING';
  else if (finalState === DISPATCH_STATES.TERMINAL) recoverySuggestion.reason_code = 'ALREADY_TERMINAL';
  else if (finalState === DISPATCH_STATES.UNKNOWN) recoverySuggestion.reason_code = 'EVIDENCE_INSUFFICIENT_NO_RETRY';
  else if (sendAttempted !== false) recoverySuggestion.reason_code = 'SEND_ATTEMPT_STATE_NOT_FALSE';
  else if (!expectedToken) recoverySuggestion.reason_code = 'TASK_TOKEN_MISSING';
  else if (freshness !== 'FRESH') {
    recoverySuggestion.reason_code = freshness === 'STALE' ? 'EVIDENCE_STALE_NO_RECOVERY' : 'EVIDENCE_TIMESTAMP_UNKNOWN';
  } else if (hasLaterAttemptOrUnknown) recoverySuggestion.reason_code = 'LATER_ATTEMPT_EXISTS_NO_REPLAY';
  else if (uniqueTarget !== true || !expectedTaskId || !expectedThread || !expectedWs)
    recoverySuggestion.reason_code = 'TARGET_NOT_PROVEN_UNIQUE_NO_RETRY';
  else if (finalState === DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT) {
    if (!draftSha) recoverySuggestion.reason_code = 'ORIGINAL_DRAFT_HASH_MISSING';
    else if (expectedDraftShaMatch === false) recoverySuggestion.reason_code = 'DRAFT_HASH_MISMATCH_USER_DRAFT_PROTECTED';
    else if (expectedDraftShaMatch !== true) recoverySuggestion.reason_code = 'DRAFT_HASH_UNPROVEN_USER_DRAFT_PROTECTED';
    else if (composerOwnership !== 'PROVEN_MACHINE_DRAFT' && composerOwnership !== 'CLEARED_BY_EXACT_MATCH') {
      recoverySuggestion.reason_code = 'USER_DRAFT_PROTECTED_NO_OVERWRITE';
    } else {
      recoverySuggestion = {
        allowed: true,
        auto_replay: false,
        max_attempts: 1,
        action: 'CONTROLLER_REVIEW_AND_SINGLE_SUPPORTED_RECOVERY',
        via: 'EXISTING_SUPPORTED_RUNNER_OR_SINGLE_FORMAL_HANDOFF',
        reason_code: 'PROVEN_MACHINE_DRAFT_NOT_SENT_UNIQUE_TARGET'
      };
    }
  } else if (finalState === DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL) {
    if (COMPOSER_BLOCKING_STATUSES.has(winner?.sub_status)) {
      recoverySuggestion.reason_code = 'USER_DRAFT_PROTECTED_NO_OVERWRITE';
    } else if (winner?.kind === 'EVENT_REJECTION') {
      recoverySuggestion.reason_code = 'EVENT_REJECTION_NO_AUTO_RECOVERY';
    } else {
      recoverySuggestion = {
        allowed: true,
        auto_replay: false,
        max_attempts: 1,
        action: 'CONTROLLER_REVIEW_AND_SINGLE_SUPPORTED_RECOVERY',
        via: 'EXISTING_SUPPORTED_RUNNER_OR_SINGLE_FORMAL_HANDOFF',
        reason_code: 'PROVEN_PRE_SEND_REFUSAL_UNIQUE_TARGET'
      };
    }
  }

  const orderedRecords = [...timed, ...untimed].slice(-MAX_TIMELINE_RECORDS).map(r => ({
    kind: r.kind,
    state: r.classified_state,
    sub_status: r.sub_status,
    at: r.at,
    generation_id: r.generation_id,
    send_attempted: r.send_attempted
  }));

  const externalAction = externalActionEvidence.summarizeExternalAction({
    state: finalState,
    sub_status: conflict ? 'SEQUENCE_CONFLICT' : (winner?.sub_status || null),
    delivery_outcome: deliveryOutcome,
    send_attempted: sendAttempted,
    independent_receipt: independentReceipt,
    no_retry: true,
    observed_at: observedAt,
    freshness,
    evidence_kind: evidenceKind,
    is_live: isLive,
    target_identity: {
      task_id: expectedTaskId,
      task_token: expectedToken,
      conversation_id: dsUuid(winner?.conversation_id || expectedConv),
      generation_id: dsUuid(winner?.generation_id || expectedGen),
      target_thread_id: expectedThread,
      unique_target: uniqueTarget,
      identity_conflict: identityConflict
    },
    draft_protection: {
      draft_written: winner ? winner.draft_written : null,
      machine_draft_sha256: draftSha,
      expected_draft_sha256_match: expectedDraftShaMatch,
      composer_matches_machine_draft: winner ? winner.composer_matches_machine_draft : null,
      draft_cleanup: winner ? winner.draft_cleanup : null,
      composer_ownership: composerOwnership,
      user_draft_protected: userDraftProtected
    },
    ordering: {
      sequence_status: sequenceStatus
    },
    winner_kind: winner?.kind || null,
    winner_sub_status: winner?.sub_status || null,
    ui_bubble_present: input.ui_bubble_present === true,
    caller_confirmed: input.caller_confirmed === true
  });

  return {
    schema_version: 1,
    contract_id: DISPATCH_STATE_CONTRACT_ID,
    read_only: true,
    no_retry: true,
    state: finalState,
    sub_status: conflict ? 'SEQUENCE_CONFLICT' : (winner?.sub_status || null),
    delivery_outcome: deliveryOutcome,
    send_attempted: sendAttempted,
    independent_receipt: independentReceipt,
    observed_at: observedAt,
    freshness,
    evidence_kind: evidenceKind,
    is_live: isLive,
    target_identity: {
      task_id: expectedTaskId,
      task_token: expectedToken,
      conversation_id: dsUuid(winner?.conversation_id || expectedConv),
      generation_id: dsUuid(winner?.generation_id || expectedGen),
      target_thread_id: expectedThread,
      unique_target: uniqueTarget,
      identity_conflict: identityConflict
    },
    draft_protection: {
      draft_written: winner ? winner.draft_written : null,
      machine_draft_sha256: draftSha,
      expected_draft_sha256_match: expectedDraftShaMatch,
      composer_matches_machine_draft: winner ? winner.composer_matches_machine_draft : null,
      draft_cleanup: winner ? winner.draft_cleanup : null,
      composer_ownership: composerOwnership,
      user_draft_protected: userDraftProtected
    },
    ordering: {
      basis: 'VERIFIED_EVIDENCE_TIMESTAMP_AND_GENERATION',
      sequence_status: sequenceStatus,
      earliest_evidence_at: timed.length ? timed[0].at : null,
      latest_evidence_at: timed.length ? timed.at(-1).at : null,
      record_count: timeline.length,
      superseded_count: supersededHistory.length,
      records: orderedRecords
    },
    superseded_history: supersededHistory,
    missing_evidence: missing,
    recovery_suggestion: recoverySuggestion,
    external_action: externalAction
  };
}

module.exports = {
  claimIdFor, provenPreSendRefusal, unconfirmedSend, settledByReview, matchesRegisteredTarget,
  classifyContinuation, observedRealTerminal, buildContinuationDetails,
  verifiedIdentity, planArtifactIdentity, selectActualWorkGeneration, observedFallback,
  classifyObservedContinuation, buildObservedContinuationDetails, observedEventMessageId,
  registeredTargetFromBinding,
  classifyDispatchState, DISPATCH_STATE_CONTRACT_ID, DISPATCH_STATE_FRESH_MS, DISPATCH_STATES,
  DRAFT_STAGES, UNCLAIMED_REAL_TERMINAL
};
