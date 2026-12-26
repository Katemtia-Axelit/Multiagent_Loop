'use strict';
// Pure wake-continuation decision contract (#32).
// Classifies exact persisted wake claims and real terminal evidence without
// ever inventing a claim, a receipt, or a native handoff.
const crypto = require('node:crypto');
const path = require('node:path');
const firstHook = require('./first-hook-profile.js');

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

module.exports = {
  claimIdFor, provenPreSendRefusal, unconfirmedSend, settledByReview, matchesRegisteredTarget,
  classifyContinuation, observedRealTerminal, buildContinuationDetails,
  verifiedIdentity, planArtifactIdentity, selectActualWorkGeneration, observedFallback,
  classifyObservedContinuation, buildObservedContinuationDetails, observedEventMessageId,
  registeredTargetFromBinding,
  DRAFT_STAGES, UNCLAIMED_REAL_TERMINAL
};
