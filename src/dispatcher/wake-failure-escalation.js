'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DATA_ROOT } = require('../core/paths.js');
const continuationContract = require('../core/wake-continuation-contract.js');
const { ingestEnvelope } = require('./message-store.js');
const { queueAgyContinuation } = require('./message-store.js');
const { publishSystemEvent, readAgyLedgerEntries,
  verifyAgyOriginalControllerPlanPrerequisite } = require('./system-event-outbox.js');
const { INFRA, LEARNING, LEARNING_ROUTE_REGISTRY, messageRoute, agyOriginalControllerRoute } = require('../core/dispatcher-notification-route.js');
const agyContract = require('../core/agy-cli-contract.js');
const poolStore = require('../core/worker-pool-store.js');
const bindingStore = require('../core/cursor-wake-binding-store.js');

const AGY_WAKE_SOURCE = { role: 'runner', id: 'cursor-hook-wake-consumer' };
const AGY_TERMINAL_EVENT_TYPES = new Set(['runner-phase-terminal', 'runner-wake-failure']);
const detailsConversation = value => agyContract.isValidUuid(value) ? value : null;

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

// AGY terminal wake IDs use the same deterministic derivation as the outbox's
// eventMessageId so the ingested message ID and the outbox's independently
// re-derived ID agree.
function agyEventMessageId(seed) {
  const digest = crypto.createHash('sha256').update(seed).digest('hex').toUpperCase();
  const bytes = Buffer.from(digest.slice(0, 32), 'hex');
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

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function loadAndVerifyAgyTerminalEvidence(eventType, options = {}) {
  const phase = options.phase;
  if (!AGY_TERMINAL_EVENT_TYPES.has(eventType)) return { ok: false, code: 'AGY_WAKE_EVENT_TYPE_INVALID_NO_SEND' };
  if (!['PlanReady', 'BuildComplete', 'DirectAgent'].includes(phase))
    return { ok: false, code: 'AGY_WAKE_PHASE_INVALID_NO_SEND' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const journalPath = path.join(dataRoot, 'state', 'agy-cli', options.taskToken + '.plan.json');
  const buildPath = path.join(dataRoot, 'state', 'agy-build-invocations', options.taskToken + '.json');
  const agentPath = path.join(dataRoot, 'state', 'agy-cli', options.taskToken + '.agent.json');
  const recordPath = phase === 'PlanReady' ? journalPath : phase === 'BuildComplete' ? buildPath : agentPath;
  let record;
  try { record = JSON.parse(fs.readFileSync(recordPath, 'utf8')); }
  catch { return { ok: false, code: 'AGY_WAKE_EVIDENCE_UNREADABLE_NO_SEND', evidence_file: recordPath }; }
  if (!record || typeof record !== 'object' || record.executor !== agyContract.EXECUTOR_ID ||
      record.no_retry !== true || record.task_token !== options.taskToken || typeof record.task_id !== 'string' || !record.task_id)
    return { ok: false, code: 'AGY_WAKE_EVIDENCE_INVALID_NO_SEND', evidence_file: recordPath };

  const isDirectAgent = phase === 'DirectAgent';
  const binding = isDirectAgent ? null : bindingStore.scopedBinding(dataRoot, options.taskToken);
  if (!isDirectAgent) {
    if (!binding || binding.executor !== agyContract.EXECUTOR_ID || binding.no_retry !== true ||
        binding.task_id !== record.task_id || binding.task_token !== record.task_token ||
        binding.phase !== phase ||
        binding.codex_thread_id !== options.targetThreadId ||
        (binding.codex_wake_target_source ?? null) !== (options.targetThreadSource ?? null) ||
        (binding.codex_thread_title ?? null) !== (options.targetThreadTitle ?? null))
      return { ok: false, code: 'AGY_WAKE_BINDING_MISMATCH_NO_SEND' };
  }
  const hasPoolConfig = fs.existsSync(poolStore.configPath(dataRoot));
  const lease = hasPoolConfig
    ? poolStore.readLeases(dataRoot).find(l => l.task_token === record.task_token) : null;
  if (options.workerId && (!lease || lease.worker_id !== options.workerId))
    return { ok: false, code: 'AGY_WAKE_POOL_LEASE_MISMATCH_NO_SEND' };
  if (isDirectAgent) {
    if (!agyContract.isValidUuid(options.targetThreadId || ''))
      return { ok: false, code: 'AGY_WAKE_BINDING_MISMATCH_NO_SEND' };
    if (hasPoolConfig) {
      if (!lease || lease.controller_id !== options.targetThreadId ||
          (lease.executor || 'cursor') !== agyContract.EXECUTOR_ID ||
          (lease.task_id && lease.task_id !== record.task_id) ||
          (record.workspace && lease.workspace_path &&
            path.resolve(lease.workspace_path).toLowerCase() !== path.resolve(record.workspace).toLowerCase()))
        return { ok: false, code: 'AGY_WAKE_CONTROLLER_MISMATCH_NO_SEND' };
    } else {
      let manifest = null;
      try { manifest = JSON.parse(fs.readFileSync(path.join(dataRoot, 'dispatch-plans', options.taskToken + '.json'), 'utf8')); }
      catch {}
      if (!manifest || manifest.codex_thread_id !== options.targetThreadId)
        return { ok: false, code: 'AGY_WAKE_BINDING_MISMATCH_NO_SEND' };
    }
  } else if (lease && (lease.controller_id !== binding.codex_thread_id ||
      (lease.task_id && lease.task_id !== record.task_id))) {
    return { ok: false, code: 'AGY_WAKE_CONTROLLER_MISMATCH_NO_SEND' };
  }

  const targetThreadId = isDirectAgent ? options.targetThreadId : binding.codex_thread_id;
  const targetThreadSource = isDirectAgent
    ? (options.targetThreadSource ?? (lease ? 'POOL_LEASE_CONTROLLER' : 'MANIFEST_OVERRIDE'))
    : (binding.codex_wake_target_source ?? null);
  const targetThreadTitle = isDirectAgent
    ? (options.targetThreadTitle ?? null)
    : (binding.codex_thread_title ?? null);
  const conversationId = phase === 'BuildComplete'
    ? (record.observed_conversation_id || record.conversation_id || null)
    : (record.conversation_id || null);
  const localInvocationId = record.local_invocation_id;
  const requestedModel = phase === 'BuildComplete'
    ? (record.requested_model || binding?.expected_model) : record.requested_model;
  const observedModel = record.observed_model || requestedModel;
  const providerGenerationId = record.provider_generation_id ?? null;
  const planToken = isDirectAgent ? null : (record.plan_token || binding?.plan_token || null);
  const planSha256Raw = isDirectAgent ? null : (record.plan_sha256 || binding?.build_plan_sha256 || null);
  const planSha256 = /^[a-f0-9]{64}$/i.test(planSha256Raw || '')
    ? String(planSha256Raw).toUpperCase() : null;
  const workspace = record.workspace || binding?.expected_workspace || null;
  const workspaceSha256 = typeof workspace === 'string'
    ? crypto.createHash('sha256').update(workspace.toLowerCase()).digest('hex').toUpperCase() : null;
  const confirmed = eventType === 'runner-phase-terminal';
  const terminalOk = confirmed
    ? (agyContract.isValidUuid(conversationId) && agyContract.isValidLocalInvocationId(localInvocationId) &&
      (phase === 'PlanReady'
        ? record.status === 'COMPLETED' && record.submission_state === 'SUBMITTED' &&
          record.model_verified === true &&
          (planToken === null || (record.plan_file && fs.existsSync(record.plan_file) &&
            sha256File(record.plan_file) === String(record.plan_sha256 || '').toUpperCase()))
        : phase === 'BuildComplete'
          ? record.status === 'BUILD_EXEC_COMPLETED' && record.submission_state === 'SUBMITTED' &&
            record.model_verified === true &&
            (planToken === null || (record.plan_file && fs.existsSync(record.plan_file) &&
              sha256File(record.plan_file) === String(record.plan_sha256 || '').toUpperCase()))
          : record.status === 'COMPLETED' && record.submission_state === 'SUBMITTED' &&
            record.model_verified === true && record.scope_diff_verdict?.status === 'WITHIN_FROZEN_SCOPE'))
    : (agyContract.isValidLocalInvocationId(localInvocationId) &&
      (record.submission_state === 'UNKNOWN'
        ? record.status === (phase === 'BuildComplete' ? 'BUILD_EXEC_UNCERTAIN_NO_RETRY' : 'FAILED_UNKNOWN_NO_RETRY')
        : record.submission_state === 'NOT_SUBMITTED' &&
          record.status === (phase === 'BuildComplete' ? 'BUILD_EXEC_UNCERTAIN_NO_RETRY' : 'FAILED_NOT_SUBMITTED')));
  if (!terminalOk)
    return { ok: false, code: confirmed ? 'AGY_WAKE_TERMINAL_NOT_PROVEN_NO_SEND' : 'AGY_WAKE_UNKNOWN_NOT_PROVEN_NO_SEND' };

  const sendState = confirmed ? 'CONFIRMED' : (record.submission_state === 'NOT_SUBMITTED' ? 'NOT_SENT' : 'UNKNOWN');
  const receiverStatus = confirmed
    ? (phase === 'PlanReady' ? 'AGY_CLI_PLAN_READY_CONFIRMED'
      : phase === 'BuildComplete' ? 'AGY_CLI_BUILD_COMPLETE_CONFIRMED'
        : 'AGY_CLI_DIRECT_AGENT_CONFIRMED')
    : (sendState === 'NOT_SENT' ? 'AGY_CLI_NOT_SUBMITTED_NO_RETRY' : 'AGY_CLI_UNKNOWN_NO_RETRY');
  const ledgerDirName = options.ledgerDirName || 'agy-terminal-wake-events';
  const ledgerDir = path.join(dataRoot, 'state', ledgerDirName);
  const ledgerRead = readAgyLedgerEntries(ledgerDir, record.task_token);
  if (!ledgerRead.ok) return { ok: false, code: ledgerRead.code };
  const ledger = ledgerRead.entries;
  if (ledger.some(r => (confirmed && r.receiver_status === receiverStatus) ||
      r.local_invocation_id === localInvocationId))
    return { ok: false, code: 'AGY_WAKE_DUPLICATE_NO_SEND', receiver_status: receiverStatus };

  const errorCode = confirmed ? null : (record.error_code || record.outcome ||
    (sendState === 'NOT_SENT' ? 'AGY_SUBMISSION_NOT_SUBMITTED_NO_RETRY' : 'AGY_SUBMISSION_UNKNOWN_NO_RETRY'));
  const recommendedAction = phase === 'PlanReady' ? 'REVIEW_PLAN_AND_RECORD_RECEIPT'
    : phase === 'BuildComplete' ? 'REVIEW_BUILD_COLLECTION' : 'REVIEW_DIRECT_AGENT_COLLECTION';
  const evidenceSource = phase === 'PlanReady' ? 'agy-cli-plan-journal'
    : phase === 'BuildComplete' ? 'agy-cli-build-invocation' : 'agy-cli-direct-agent-journal';
  const details = {
    schema_version: 1, event_type: eventType, executor: agyContract.EXECUTOR_ID,
    task_id: record.task_id, task_token: record.task_token, phase,
    conversation_id: detailsConversation(conversationId),
    local_invocation_id: localInvocationId, provider_generation_id: providerGenerationId,
    claim_id: null, claim_status: null, receiver_status: receiverStatus,
    receiver_exit_code: null, receiver_stage: null, send_state: sendState,
    target_thread_id: targetThreadId,
    target_thread_source: targetThreadSource,
    target_thread_title: targetThreadTitle,
    observed_thread_title: null, recipient_received: false, no_retry: true,
    model: observedModel, workspace_sha256: workspaceSha256,
    plan_token: planToken, plan_sha256: planSha256,
    recommended_action: recommendedAction,
    review_turn_id: null, review_turn_source: 'NATIVE_TARGET_READ_REQUIRED',
    ...(confirmed ? {} : { error_code: safeToken(errorCode) }),
    wake_target: {
      mismatch: false, expected_thread_id: targetThreadId,
      expected_thread_title: targetThreadTitle,
      observed_thread_title: null, conversation_id: detailsConversation(conversationId),
      expected_workspace: workspace, expected_model: observedModel,
      wake_send_state: sendState,
      recipient_received: false, no_retry: true, select_or_click_wrong_thread: false,
      ...(localInvocationId ? { local_invocation_id: localInvocationId } : {}),
      ...(providerGenerationId ? { provider_generation_id: providerGenerationId } : {})
    }
  };
  if ((confirmed && !details.conversation_id) || !details.target_thread_id || !details.model ||
      !details.workspace_sha256 || !details.local_invocation_id)
    return { ok: false, code: 'AGY_WAKE_IDENTITY_INCOMPLETE_NO_SEND' };
  const learningRule = LEARNING_ROUTE_REGISTRY.find(rule => rule.task_id_pattern.test(record.task_id));
  if (learningRule) {
    if (!lease || lease.project_id !== learningRule.project_id ||
        !learningRule.source_ids.includes(targetThreadId))
      return { ok: false, code: 'AGY_WAKE_PROJECT_BINDING_MISMATCH_NO_SEND' };
  }
  const projectId = learningRule ? learningRule.project_id
    : (lease?.project_id && /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(lease.project_id)
      ? lease.project_id : 'Multiagent_Loop');
  if (confirmed && phase === 'BuildComplete') {
    if (ledgerDirName === 'agy-original-controller-continuations') {
      const prereq = verifyAgyOriginalControllerPlanPrerequisite({
        dataRoot,
        taskToken: record.task_token,
        taskId: record.task_id,
        projectId,
        workspace,
        workspaceSha256,
        conversationId,
        targetThreadId,
        targetThreadSource,
        buildLocalInvocationId: localInvocationId,
        planToken,
        planSha256,
        originalLedgerEntries: ledger
      });
      if (!prereq.ok)
        return { ...prereq, observed_count: prereq.observed_count ?? ledger.length };
    } else if (ledgerDirName === 'agy-terminal-wake-events') {
      // A queue entry is not evidence of a legacy GitHub delivery.
      if (ledger.length !== 1 || ledger[0].phase !== 'PlanReady' ||
          ledger[0].receiver_status !== 'AGY_CLI_PLAN_READY_CONFIRMED' ||
          ledger[0].local_invocation_id === localInvocationId) {
        return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', observed_count: ledger.length };
      }
    }
  }
  return { ok: true, dataRoot, phase, record, binding, lease, learningRule, projectId,
    targetThreadId, receiverStatus, localInvocationId, details, ledgerDir, evidenceSource };
}

function agyWakeTerminalOutcome(eventType, options = {}) {
  const verified = loadAndVerifyAgyTerminalEvidence(eventType, {
    ...options, ledgerDirName: 'agy-terminal-wake-events'
  });
  if (!verified.ok) return verified;
  const { dataRoot, phase, record, learningRule, details, receiverStatus, localInvocationId, ledgerDir } = verified;
  const confirmed = eventType === 'runner-phase-terminal';
  const eventSeed = [record.task_id, record.task_token, phase,
    details.conversation_id || 'NO_CONVERSATION', localInvocationId].join('\n');
  const messageId = agyEventMessageId(`agy-cli:${eventType}:${eventSeed}`);
  let destination = projectDestinationForTask(record.task_id, options.issueNumber || 125);
  if (learningRule) {
    destination = { repo: learningRule.repo, default_pr: learningRule.fallback_prs[0],
      project_id: learningRule.project_id };
  }
  const projectIdInBody = destination.project_id;
  const envelope = { schema_version: 1, message_id: messageId, kind: 'system_event',
    source: AGY_WAKE_SOURCE, target: { role: 'dot', id: 'main-controller' }, project_id: projectIdInBody,
    task_id: record.task_id, observed_event_message_id: messageId,
    body: JSON.stringify({ ...details, project_id: projectIdInBody,
      observed_event_message_id: messageId }) };
  const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
  if (!accepted.ok) return { ok: false, code: confirmed ? 'AGY_WAKE_EVENT_PERSIST_FAILED' : 'AGY_WAKE_FAILURE_EVENT_PERSIST_FAILED',
    event_message_id: messageId, error_code: accepted.code };
  const route = messageRoute(envelope, destination.repo, destination.default_pr, {
    details: { ...details, project_id: projectIdInBody }
  });
  if (!route) return { ok: false, code: 'AGY_WAKE_PROJECT_ROUTE_UNVERIFIED_NO_SEND',
    event_message_id: messageId, no_retry: true, wake_send_state: 'NOT_SENT', recipient_received: false };
  const ledgerFile = path.join(ledgerDir, messageId + '.json');
  const sent = (options.publishSystemEvent || publishSystemEvent)(messageId, destination.repo, destination.default_pr, {
    dataRoot, ...(options.transportOptions ? { transportOptions: options.transportOptions } : {}),
    ...(options.verifyTarget ? { verifyTarget: options.verifyTarget } : {}),
    ...(options.postComment ? { postComment: options.postComment } : {}),
    ...(options.now ? { now: options.now } : {})
  });
  // A synthetic test transport that refuses before any network call must not
  // consume the task's terminal wake ledger slot; the true terminal event was
  // never published.
  if (sent.ok === true || sent.code === 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND') {
    try {
      fs.mkdirSync(ledgerDir, { recursive: true });
      const fd = fs.openSync(ledgerFile, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ schema_version: 1, task_token: record.task_token,
        phase, receiver_status: receiverStatus, local_invocation_id: localInvocationId,
        conversation_id: details.conversation_id, event_message_id: messageId,
        system_event_message_id: sent.system_event_message_id || null,
        observed_at: (options.now || (() => new Date().toISOString()))() }, null, 2) + '\n', 'utf8'); }
      finally { fs.closeSync(fd); }
    } catch (error) {
      if (error?.code !== 'EEXIST')
        return { ok: false, code: 'AGY_WAKE_LEDGER_WRITE_FAILED_NO_SEND', event_message_id: messageId,
          system_event_message_id: sent.system_event_message_id || null };
    }
  }
  return { ok: sent.ok === true, no_retry: true, code: sent.code, event_message_id: messageId,
    system_event_message_id: sent.system_event_message_id || null,
    comment_id: sent.comment_id || null, comment_url: sent.comment_url || null,
    task_id: record.task_id, task_token: record.task_token, claim_id: null,
    phase, send_state: details.send_state, receiver_status: receiverStatus,
    local_invocation_id: localInvocationId, conversation_id: details.conversation_id,
    model: details.model, target_thread_id: details.target_thread_id,
    recipient_received: false, wake_target: details.wake_target,
    target_repo: destination.repo, target_pr: destination.default_pr };
}

function continueAgyToOriginalController(eventType, options = {}) {
  const verified = loadAndVerifyAgyTerminalEvidence(eventType, {
    ...options, ledgerDirName: 'agy-original-controller-continuations'
  });
  if (!verified.ok) return { ...verified, no_retry: true };
  const { dataRoot, phase, record, projectId, targetThreadId, details,
    receiverStatus, localInvocationId, ledgerDir, evidenceSource } = verified;
  const eventSeed = [record.task_id, record.task_token, phase,
    details.conversation_id || 'NO_CONVERSATION', localInvocationId].join('\n');
  const messageId = agyEventMessageId(`agy-cli:original-controller:${eventType}:${eventSeed}`);
  const bodyDetails = {
    ...details,
    project_id: projectId,
    observed_event_message_id: messageId,
    continuation_channel: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
    evidence_source: evidenceSource
  };
  const envelope = {
    schema_version: 1,
    message_id: messageId,
    kind: 'system_event',
    source: AGY_WAKE_SOURCE,
    target: { role: 'sub_controller', id: targetThreadId },
    project_id: projectId,
    task_id: record.task_id,
    observed_event_message_id: messageId,
    body: JSON.stringify(bodyDetails)
  };
  const route = agyOriginalControllerRoute(envelope, bodyDetails);
  if (!route)
    return { ok: false, no_retry: true, code: 'AGY_ORIGINAL_CONTROLLER_ROUTE_UNVERIFIED_NO_SEND',
      event_message_id: messageId, recipient_received: false, recipient_processed: false };
  const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
  if (!accepted.ok)
    return { ok: false, no_retry: true, code: 'AGY_ORIGINAL_CONTROLLER_PERSIST_FAILED_NO_SEND',
      event_message_id: messageId, error_code: accepted.code,
      recipient_received: false, recipient_processed: false };
  const sent = (options.queueContinuation || queueAgyContinuation)(messageId, {
    dataRoot,
    ...(options.runQueue ? { runQueue: options.runQueue } : {}),
    ...(options.codexPath ? { codexPath: options.codexPath } : {}),
    ...(options.offlineBlock !== undefined ? { offlineBlock: options.offlineBlock } : {}),
    ...(options.now ? { now: options.now } : {})
  });
  const queueAttempted = ['QUEUE_ACCEPTED_UNVERIFIED', 'SEND_OUTCOME_UNKNOWN_NO_RETRY'].includes(sent.code);
  if (queueAttempted) {
    const ledgerFile = path.join(ledgerDir, messageId + '.json');
    try {
      fs.mkdirSync(ledgerDir, { recursive: true });
      const fd = fs.openSync(ledgerFile, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({
          schema_version: 1,
          task_token: record.task_token,
          task_id: record.task_id,
          project_id: projectId,
          phase,
          receiver_status: receiverStatus,
          local_invocation_id: localInvocationId,
          conversation_id: details.conversation_id,
          target_thread_id: targetThreadId,
          target_thread_source: details.target_thread_source ?? null,
          model: details.model ?? null,
          workspace_sha256: details.workspace_sha256 ?? null,
          plan_token: details.plan_token ?? null,
          plan_sha256: details.plan_sha256 ?? null,
          event_message_id: messageId,
          delivery_state: sent.code,
          send_adapter: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
          resume_warning: Boolean(sent.resume_warning),
          evidence_source: evidenceSource,
          observed_at: (options.now || (() => new Date().toISOString()))()
        }, null, 2) + '\n', 'utf8');
      } finally { fs.closeSync(fd); }
    } catch (error) {
      if (error?.code !== 'EEXIST')
        return { ok: false, no_retry: true, code: 'AGY_ORIGINAL_CONTROLLER_LEDGER_WRITE_FAILED_NO_SEND',
          event_message_id: messageId, recipient_received: false, recipient_processed: false };
    }
  }
  const blockers = [];
  if (sent.code === 'QUEUE_ACCEPTED_UNVERIFIED') {
    blockers.push('QUEUE_ACCEPTED_UNVERIFIED', 'RECIPIENT_READBACK_UNVERIFIED', 'RECIPIENT_PROCESSING_UNVERIFIED');
    if (sent.resume_warning) blockers.push('CODEX_RESUME_WARNING');
  } else {
    blockers.push(sent.code || 'QUEUE_NOT_SENT');
    if (sent.resume_warning) blockers.push('CODEX_RESUME_WARNING');
  }
  return {
    ok: sent.ok === true,
    no_retry: true,
    code: sent.code,
    event_message_id: messageId,
    task_id: record.task_id,
    task_token: record.task_token,
    project_id: projectId,
    phase,
    send_state: details.send_state,
    receiver_status: receiverStatus,
    local_invocation_id: localInvocationId,
    conversation_id: details.conversation_id,
    model: details.model,
    target_thread_id: targetThreadId,
    accepted_local: true,
    queue_attempted: queueAttempted,
    delivery_state: queueAttempted ? sent.code : (sent.delivery_state || 'ACCEPTED_LOCAL_NOT_SENT'),
    send_adapter: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
    resume_warning: Boolean(sent.resume_warning),
    recipient_received: false,
    recipient_processed: false,
    evidence_source: evidenceSource,
    blockers
  };
}

function publishRunnerPhaseEvent(claim, claimFile, eventType, options = {}) {
  if (options.agyTerminalWake) {
    const request = { ...options.agyTerminalWake, phase: options.agyTerminalWake.phase ||
      (claim && claim.phase) };
    if (request.eventType && request.eventType !== eventType)
      return { ok: false, code: 'AGY_WAKE_EVENT_TYPE_MISMATCH_NO_SEND' };
    return agyWakeTerminalOutcome(eventType, { ...options, ...request });
  }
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

module.exports = { escalateRunnerPhaseTerminal, escalateWakeFailure, escalateContinuationRequired,
  continueAgyToOriginalController };
