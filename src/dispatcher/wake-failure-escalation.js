'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DATA_ROOT } = require('../core/paths.js');
const continuationContract = require('../core/wake-continuation-contract.js');
const { ingestEnvelope } = require('./message-store.js');
const { publishSystemEvent } = require('./system-event-outbox.js');
const { INFRA, LEARNING, messageRoute } = require('../core/dispatcher-notification-route.js');

// Resolve the registered project destination from the task identity itself.
// DOT-LEARN-* belongs to the learning controller's PR (136), never to infra PRs.
function projectDestinationForTask(taskId, fallbackIssue = 125) {
  const id = typeof taskId === 'string' ? taskId.toUpperCase().replace(/-/g, '_') : '';
  // The dispatcher registration only authorizes system_event runner messages
  // on the infra route (issue 86 / PR 125). Keep that authoritative route for
  // runner diagnostics while tagging the task's owning project in the body so
  // learning events never post to learning PRs or infra feature PRs.
  if (/^DOT_LEARN_\d{1,4}_[A-Z0-9_]+$/.test(id))
    return { repo: INFRA, issue: 86, default_pr: fallbackIssue,
      project_id: 'Multiagent_Loop', title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
  if (/^DOT_INFRA_\d{1,4}_[A-Z0-9_]+$/.test(id))
    return { repo: INFRA, issue: Number(/^DOT_INFRA_(\d{1,4})_/.exec(id)[1]),
      default_pr: fallbackIssue, project_id: 'Multiagent_Loop', title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
  return { repo: INFRA, issue: fallbackIssue, default_pr: fallbackIssue,
    project_id: 'Multiagent_Loop', title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' };
}

function wakeTargetIdentity(claim) {
  const binding = claim?.binding || {};
  const diagnostics = claim?.receiver_diagnostics || {};
  const observed = diagnostics.observed_title || null;
  const expected = diagnostics.expected_title || binding.codex_thread_title || null;
  const mismatch = claim?.status === 'TARGET_THREAD_OR_MODE_MISMATCH' ||
    claim?.receiver_status === 'TARGET_THREAD_OR_MODE_MISMATCH';
  return {
    mismatch,
    expected_thread_id: binding.codex_thread_id || null,
    expected_thread_title: expected,
    observed_thread_title: observed,
    conversation_id: claim?.event?.conversation_id || claim?.conversation_id || null,
    expected_workspace: binding.expected_workspace || null,
    expected_model: claim?.model || claim?.event?.model || binding.expected_model || null,
    wake_send_state: claim?.receiver_send_attempted === true ? 'SEND_ATTEMPTED' : 'NOT_SENT',
    recipient_received: false,
    no_retry: claim?.no_retry === true,
    select_or_click_wrong_thread: false
  };
}

function uuidFrom(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeToken(value, max = 160) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value) ? value.slice(0, max) : null;
}

function claimMatchesFile(claim, claimFile, dataRoot) {
  try {
    const conversation = claim?.event?.conversation_id || claim?.conversation_id;
    const generation = claim?.event?.generation_id || claim?.generation_id;
    const expected = crypto.createHash('sha256').update([
      claim?.task_token, claim?.phase, conversation, generation
    ].join('\n')).digest('hex');
    if (path.basename(claimFile) !== expected + '.json') return false;
    const expectedFile = path.resolve(dataRoot, 'state', 'cursor-wake-event-claims', expected + '.json');
    const suppliedFile = path.resolve(claimFile);
    const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
    if (normalize(suppliedFile) !== normalize(expectedFile)) return false;
    const recorded = JSON.parse(fs.readFileSync(claimFile, 'utf8'));
    return recorded.no_retry === true && recorded.task_id === claim.task_id &&
      recorded.task_token === claim.task_token && recorded.phase === claim.phase &&
      recorded.status === claim.status && recorded.event?.conversation_id === conversation &&
      recorded.event?.generation_id === generation &&
      recorded.binding?.codex_thread_id === claim.binding?.codex_thread_id &&
      recorded.binding?.plan_token === claim.binding?.plan_token &&
      recorded.binding?.expected_workspace === claim.binding?.expected_workspace &&
      (recorded.model || recorded.event?.model || recorded.binding?.expected_model) ===
        (claim.model || claim.event?.model || claim.binding?.expected_model) &&
      recorded.receiver_send_attempted === claim.receiver_send_attempted &&
      recorded.receiver_status === claim.receiver_status;
  } catch { return false; }
}

function publishRunnerPhaseEvent(claim, claimFile, eventType, options = {}) {
  const failure = eventType === 'runner-wake-failure';
  const dataRoot = options.dataRoot || DATA_ROOT;
  if (!claim || claim.no_retry !== true || typeof claim.task_id !== 'string' ||
      typeof claim.task_token !== 'string' || !['PlanReady', 'BuildComplete'].includes(claim.phase))
    return { ok: false, code: failure ? 'WAKE_FAILURE_EVENT_NOT_ELIGIBLE_NO_SEND' : 'RUNNER_PHASE_EVENT_NOT_ELIGIBLE_NO_SEND' };
  if (failure && ['WAKE_CONFIRMED', 'VALIDATED_NO_SEND', 'WAKE_RECEIVER_RUNNING_NO_RETRY'].includes(claim.status))
    return { ok: false, code: 'WAKE_FAILURE_EVENT_NOT_ELIGIBLE_NO_SEND' };
  if (!failure && !(claim.status === 'WAKE_CONFIRMED' && claim.receiver_ok === true &&
      claim.receiver_status === 'UIA_WAKE_CONFIRMED' && claim.receiver_send_attempted === true &&
      Array.isArray(claim.receiver_stages) && claim.receiver_stages.includes('message_marker_readback_verified')) &&
      !(claim.status === 'VALIDATED_NO_SEND' && claim.receiver_ok === true && claim.receiver_send_attempted === false))
    return { ok: false, code: 'RUNNER_PHASE_EVENT_SUCCESS_NOT_PROVEN_NO_SEND' };
  const claimId = require('node:path').basename(claimFile, '.json');
  if (!/^[a-f0-9]{64}$/i.test(claimId)) return { ok: false,
    code: failure ? 'WAKE_FAILURE_CLAIM_ID_INVALID_NO_SEND' : 'RUNNER_PHASE_CLAIM_ID_INVALID_NO_SEND' };
  if (!claimMatchesFile(claim, claimFile, dataRoot)) return { ok: false,
    code: failure ? 'WAKE_FAILURE_CLAIM_EVIDENCE_MISMATCH_NO_SEND' : 'RUNNER_PHASE_CLAIM_EVIDENCE_MISMATCH_NO_SEND' };
  const sendState = claim.status === 'WAKE_CONFIRMED' ? 'CONFIRMED' :
    claim.receiver_send_attempted === false ? 'NOT_SENT' :
      claim.receiver_send_attempted === true ? 'SEND_ATTEMPTED' : 'UNKNOWN';
  const details = {
    schema_version: 1, event_type: eventType, task_id: claim.task_id, task_token: safeToken(claim.task_token),
    phase: claim.phase, run_id: safeToken(claim.run_id || claim.binding?.run_id),
    conversation_id: safeToken(claim.event?.conversation_id || claim.conversation_id),
    generation_id: safeToken(claim.event?.generation_id || claim.generation_id),
    claim_id: claimId, claim_status: safeToken(claim.status),
    receiver_status: safeToken(claim.receiver_status || claim.status),
    receiver_exit_code: Number.isInteger(claim.receiver_exit_code) ? claim.receiver_exit_code : null,
    send_state: sendState,
    target_thread_id: safeToken(claim.binding?.codex_thread_id),
    target_thread_source: safeToken(claim.binding?.codex_wake_target_source),
    target_thread_title: safeToken(claim.binding?.codex_thread_title),
    observed_thread_title: safeToken(claim.receiver_diagnostics?.observed_title),
    recipient_received: false,
    no_retry: true,
    model: safeToken(claim.model || claim.event?.model || claim.binding?.expected_model),
    workspace_sha256: typeof claim.binding?.expected_workspace === 'string'
      ? crypto.createHash('sha256').update(claim.binding.expected_workspace.toLowerCase()).digest('hex').toUpperCase() : null,
    plan_token: safeToken(claim.binding?.plan_token),
    plan_sha256: /^[a-f0-9]{64}$/i.test(claim.binding?.build_plan_sha256 || claim.binding?.plan_sha256 || '')
      ? String(claim.binding?.build_plan_sha256 || claim.binding?.plan_sha256).toUpperCase() : null,
    recommended_action: claim.phase === 'PlanReady' ? 'REVIEW_PLAN_AND_RECORD_RECEIPT' : 'REVIEW_BUILD_COLLECTION',
    review_turn_id: null, review_turn_source: 'NATIVE_TARGET_READ_REQUIRED'
  };
  const lastStage = Array.isArray(claim.receiver_stages) ? claim.receiver_stages.at(-1) : null;
  if (typeof lastStage === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(lastStage))
    details.receiver_stage = lastStage;
  if (claim.receiver_status === 'COMPOSER_NOT_EMPTY' && claim.receiver_diagnostics &&
      typeof claim.receiver_diagnostics === 'object' && !Array.isArray(claim.receiver_diagnostics)) {
    const source = claim.receiver_diagnostics;
    const composer = {};
    for (const key of ['composer_count', 'composer_value_length'])
      if (Number.isInteger(source[key]) && source[key] >= 0) composer[key] = source[key];
    for (const key of ['composer_unique', 'value_pattern_available', 'composer_visible',
      'composer_enabled', 'composer_read_only'])
      if (typeof source[key] === 'boolean') composer[key] = source[key];
    for (const key of ['composer_value_read_state', 'composer_value_state'])
      if (['READABLE', 'READ_FAILED', 'EMPTY', 'WHITESPACE_ONLY', 'NONEMPTY'].includes(source[key]))
        composer[key] = source[key];
    if (typeof source.observed_at_utc === 'string' && Number.isFinite(Date.parse(source.observed_at_utc)))
      composer.observed_at_utc = new Date(source.observed_at_utc).toISOString();
    if (Object.keys(composer).length) details.composer_diagnostics = composer;
  }
  if (!details.conversation_id || !details.generation_id || !details.receiver_status || !details.target_thread_id)
    return { ok: false, code: failure ? 'WAKE_FAILURE_IDENTITY_INCOMPLETE_NO_SEND' : 'RUNNER_PHASE_IDENTITY_INCOMPLETE_NO_SEND', task_id: claim.task_id,
      claim_id: claimId, send_state: sendState };
  const messageId = uuidFrom(`${eventType}:${claim.task_id}:${claim.phase}:${claimId}`);
  const destination = projectDestinationForTask(claim.task_id, options.issueNumber || 125);
  const projectIdInBody = details.project_id || destination.project_id || 'Multiagent_Loop';
  const target = wakeTargetIdentity(claim);
  details.wake_target = target;
  const envelope = { schema_version: 1, message_id: messageId, kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' }, project_id: projectIdInBody,
    task_id: claim.task_id, ...(details.run_id ? { run_id: details.run_id } : {}),
    body: JSON.stringify({ ...details, project_id: projectIdInBody, wake_target: target }) };
  const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
  if (!accepted.ok) return { ok: false, code: failure ? 'WAKE_FAILURE_EVENT_PERSIST_FAILED' : 'RUNNER_PHASE_EVENT_PERSIST_FAILED', event_message_id: messageId,
    error_code: accepted.code };
  const route = messageRoute(envelope, destination.repo, destination.default_pr);
  if (!route) return { ok: false, code: 'WAKE_FAILURE_PROJECT_ROUTE_UNVERIFIED_NO_SEND',
    event_message_id: messageId, no_retry: true, wake_send_state: 'NOT_SENT', recipient_received: false };
  const sent = (options.publishSystemEvent || publishSystemEvent)(messageId,
    destination.repo, destination.default_pr, {
      dataRoot, ...(options.transportOptions ? { transportOptions: options.transportOptions } : {}),
      ...(options.verifyTarget ? { verifyTarget: options.verifyTarget } : {}),
      ...(options.postComment ? { postComment: options.postComment } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  return { ok: sent.ok === true, no_retry: true, code: sent.code, event_message_id: messageId,
    system_event_message_id: sent.system_event_message_id || null,
    comment_id: sent.comment_id || null, comment_url: sent.comment_url || null,
    task_id: claim.task_id, claim_id: claimId, phase: claim.phase, send_state: sendState,
    wake_send_state: target.wake_send_state, recipient_received: false,
    wake_target: target, target_repo: destination.repo, target_pr: destination.default_pr };
}

function escalateWakeFailure(claim, claimFile, options = {}) {
  return publishRunnerPhaseEvent(claim, claimFile, 'runner-wake-failure', options);
}

function escalateRunnerPhaseTerminal(claim, claimFile, options = {}) {
  return publishRunnerPhaseEvent(claim, claimFile, 'runner-phase-terminal', options);
}

function detailsPreSendRefusalGuard(claim, claimId, decision, options = {}) {
  if (!claimId || decision.send_state !== 'NOT_SENT' ||
      continuationContract.unconfirmedSend(claim) ||
      !continuationContract.provenPreSendRefusal(claim)) return false;
  const matchesFile = (options.claimMatchesFile || claimMatchesFile)(claim, options.claimFile || claim.claim_file, options.dataRoot || DATA_ROOT);
  return matchesFile === true;
}

function escalateContinuationRequired(claim, claimFile, options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const repo = 'Katemtia-Axelit/Multiagent_Loop';
  const issueNumber = 32;
  const observed = options.observedContinuation;
  if (observed && observed.claim_id === null && observed.send_state === 'UNKNOWN') {
    const details = observed.observed_event_message_id && observed.continuation_class === 'UNCLAIMED_REAL_TERMINAL'
    && /^[A-Fa-f0-9]{64}$/.test(observed.evidence_sha256 || '') && observed.target_thread_id
    ? observed
    : continuationContract.buildObservedContinuationDetails({
      binding: observed.binding || options.binding,
      decision: observed,
      registeredTarget: options.registeredTarget || observed.registered_target || null
    });
    const messageId = continuationContract.observedEventMessageId(details);
    if (!details || !messageId) return { ok: false, code: 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND', no_retry: true };
    const bodyDetails = {...details, project_id: details.registered_target?.project_id || 'Multiagent_Loop',
      registered_target: details.registered_target,
      _registered_route: details.registered_target ? {
        repo: 'Katemtia-Axelit/Multiagent_Loop', issue: 32,
        marker: 'DOT-INFRA-32-CONTINUATION-EVIDENCE-20261225-1148',
        title_marker: null, fallback_prs: [],
        target_thread_id: details.target_thread_id,
        target_thread_source: details.target_thread_source,
        project_id: details.project_id, task_id: details.task_id,
        task_token: details.task_token, conversation_id: details.conversation_id,
        workspace_sha256: details.workspace_sha256
      } : null};
    const envelope = { schema_version: 1, message_id: messageId, kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: details.target_thread_id },
      project_id: details.registered_target?.project_id || 'Multiagent_Loop',
      task_id: details.task_id, ...(details.run_id ? { run_id: details.run_id } : {}),
      registered_target: details.registered_target,
      acting_controller_id: details.acting_controller_id,
      review_receiver: details.review_receiver,
      body: JSON.stringify(bodyDetails) };
    const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
    if (!accepted.ok) return { ok: false, code: 'CONTINUATION_EVENT_PERSIST_FAILED',
      event_message_id: messageId, error_code: accepted.code, no_retry: true };
    const route = require('../core/dispatcher-notification-route.js')
      .messageRoute(envelope, repo, issueNumber, { details });
    const routedRepo = route?.repo || repo;
    const routedIssue = route?.issue || issueNumber;
    const sent = (options.publishSystemEvent || publishSystemEvent)(messageId, routedRepo, routedIssue, {
      dataRoot, ...(options.transportOptions ? { transportOptions: options.transportOptions } : {}),
      ...(options.verifyTarget ? { verifyTarget: options.verifyTarget } : {}),
      ...(options.postComment ? { postComment: options.postComment } : {}),
      ...(options.now ? { now: options.now } : {})
    });
    return { ok: sent.ok === true, no_retry: true, code: sent.code,
      event_message_id: messageId, system_event_message_id: sent.system_event_message_id || null,
      comment_id: sent.comment_id || null, comment_url: sent.comment_url || null,
      task_id: details.task_id, claim_id: null, phase: details.phase,
      send_state: details.send_state, continuation_class: details.continuation_class,
      recipient_received: false, recipient_processed: false };
  }
  const binding = options.binding || claim?.binding;
  const decision = continuationContract.classifyContinuation({
    claim, claimFile, binding, lease: options.lease || null,
    settlements: options.settlements || [],
    responses: options.responses || [], transcript: options.transcript || []
  });
  if (!['CONTINUATION_PRE_SEND_REFUSAL', 'CONTINUATION_UNCLAIMED_REAL_TERMINAL'].includes(decision.status))
    return { ok: false, code: decision.status || 'CONTINUATION_NOT_ELIGIBLE_NO_SEND', no_retry: true };
  const claimId = continuationContract.claimIdFor(claim);
  if (decision.status === 'CONTINUATION_PRE_SEND_REFUSAL' &&
      !(detailsPreSendRefusalGuard(claim, claimId, decision, {...options, claimFile}))) return { ok: false,
        code: 'CONTINUATION_PRE_SEND_REFUSAL_UNVERIFIED_NO_SEND', no_retry: true };
  const details = continuationContract.buildContinuationDetails({
    claim, claimId, evidence: {
      continuation_class: decision.continuation_class,
      receiver_status: options.receiverStatus || (decision.continuation_class === continuationContract.UNCLAIMED_REAL_TERMINAL
        ? 'OBSERVED_REAL_TERMINAL_NO_CLAIM' : claim.receiver_status),
      send_state: decision.send_state,
      evidence_sha256: options.evidenceSha256
    }
  });
  if (!details || !details.task_id || !details.conversation_id || !details.generation_id ||
      !details.target_thread_id || !details.receiver_status)
    return { ok: false, code: 'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND', no_retry: true };
  const messageId = uuidFrom(`${details.event_type}:${details.task_id}:${details.phase}:${claimId}`);
  const destination = projectDestinationForTask(details.task_id, options.issueNumber || 125);
  const projectIdInBody = details.project_id || 'Multiagent_Loop';
  const envelope = { schema_version: 1, message_id: messageId, kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' }, project_id: projectIdInBody,
    task_id: details.task_id, ...(details.run_id ? { run_id: details.run_id } : {}),
    body: JSON.stringify({ ...details, project_id: projectIdInBody }) };
  const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
  if (!accepted.ok) return { ok: false, code: 'CONTINUATION_EVENT_PERSIST_FAILED',
    event_message_id: messageId, error_code: accepted.code, no_retry: true };
  const route = messageRoute(envelope, destination.repo, destination.default_pr, { details });
  if (!route) return { ok: false, code: 'CONTINUATION_PROJECT_ROUTE_UNVERIFIED_NO_SEND',
    event_message_id: messageId, no_retry: true, wake_send_state: 'NOT_SENT', recipient_received: false };
  const sent = (options.publishSystemEvent || publishSystemEvent)(messageId,
    destination.repo, destination.default_pr, {
      dataRoot, ...(options.transportOptions ? { transportOptions: options.transportOptions } : {}),
      ...(options.verifyTarget ? { verifyTarget: options.verifyTarget } : {}),
      ...(options.postComment ? { postComment: options.postComment } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  return { ok: sent.ok === true, no_retry: true, code: sent.code, event_message_id: messageId,
    system_event_message_id: sent.system_event_message_id || null,
    comment_id: sent.comment_id || null, comment_url: sent.comment_url || null,
    task_id: details.task_id, claim_id: claimId, phase: details.phase,
    send_state: details.send_state, continuation_class: details.continuation_class,
    wake_send_state: details.send_state, recipient_received: false, recipient_processed: false,
    target_repo: destination.repo, target_pr: destination.default_pr };
}

module.exports = { escalateRunnerPhaseTerminal, escalateWakeFailure, escalateContinuationRequired };
