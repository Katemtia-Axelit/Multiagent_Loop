'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { INFRA, LEARNING, messageRoute } = require('../core/dispatcher-notification-route.js');
const { DATA_ROOT } = require('../core/paths.js');
const continuationContract = require('../core/wake-continuation-contract.js');
const { readMessage, recordPath } = require('./message-store.js');
const { verifyPullRequestTarget, postIssueComment } = require('../transport/github-issue-comment.js');
const agyContract = require('../core/agy-cli-contract.js');
const { receiptAwareRoute } = require('./task-receipt-carrier.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGY_LOCAL_INVOCATION = /^agy_inv_[0-9a-f-]{36}$/i;
const AGY_TERMINAL_EVENT_TYPES = new Set(['runner-phase-terminal', 'runner-wake-failure']);
const detailsConversation = value => agyContract.isValidUuid(value) ? value : null;

function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex').toUpperCase(); }
function sha256File(filePath) { return sha256(fs.readFileSync(filePath)); }

function normalizePlanSha256(value) {
  return /^[a-f0-9]{64}$/i.test(value || '') ? String(value).toUpperCase() : null;
}

function workspacesMatch(a, b) {
  if (typeof a !== 'string' || !a || typeof b !== 'string' || !b) return false;
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function readAgyLedgerEntries(ledgerDir, taskToken) {
  let names;
  try { names = fs.readdirSync(ledgerDir).filter(n => n.endsWith('.json')); }
  catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, entries: [] };
    return { ok: false, code: 'AGY_WAKE_LEDGER_UNREADABLE_NO_SEND' };
  }
  const entries = [];
  for (const name of names) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(path.join(ledgerDir, name), 'utf8')); }
    catch { return { ok: false, code: 'AGY_WAKE_LEDGER_CORRUPT_NO_SEND' }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return { ok: false, code: 'AGY_WAKE_LEDGER_CORRUPT_NO_SEND' };
    if (parsed.task_token === taskToken) entries.push(parsed);
  }
  return { ok: true, entries };
}

function verifyAgyOriginalControllerPlanPrerequisite({
  dataRoot,
  taskToken,
  taskId,
  projectId,
  workspace,
  workspaceSha256 = null,
  conversationId,
  targetThreadId,
  targetThreadSource = null,
  buildLocalInvocationId,
  planToken = null,
  planSha256 = null,
  originalLedgerEntries = null
}) {
  if (!dataRoot || !taskToken || !taskId || !projectId || !targetThreadId ||
      !agyContract.isValidUuid(conversationId) ||
      !agyContract.isValidLocalInvocationId(buildLocalInvocationId))
    return { ok: false, code: 'AGY_WAKE_IDENTITY_INCOMPLETE_NO_SEND' };

  const normalizedBuildPlanSha = normalizePlanSha256(planSha256);
  const resolvedWorkspaceSha = workspaceSha256 ||
    (typeof workspace === 'string' && workspace ? sha256(workspace.toLowerCase()) : null);
  if (!normalizedBuildPlanSha || !resolvedWorkspaceSha)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_IDENTITY_INCOMPLETE' };

  let entries = originalLedgerEntries;
  if (!Array.isArray(entries)) {
    const ledgerRead = readAgyLedgerEntries(
      path.join(dataRoot, 'state', 'agy-original-controller-continuations'),
      taskToken
    );
    if (!ledgerRead.ok) return ledgerRead;
    entries = ledgerRead.entries;
  }

  const planEntries = entries.filter(r =>
    r.phase === 'PlanReady' || r.receiver_status === 'AGY_CLI_PLAN_READY_CONFIRMED'
  );
  if (planEntries.length !== 1)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND',
      observed_count: planEntries.length, reason: 'ORIGINAL_PLAN_READY_COUNT_INVALID' };
  const priorPlan = planEntries[0];
  if (priorPlan.phase !== 'PlanReady' ||
      priorPlan.receiver_status !== 'AGY_CLI_PLAN_READY_CONFIRMED' ||
      priorPlan.send_adapter !== 'CODEX_QUEUE_ORIGINAL_CONTROLLER' ||
      priorPlan.evidence_source !== 'agy-cli-plan-journal' ||
      !['QUEUE_ACCEPTED_UNVERIFIED', 'SEND_OUTCOME_UNKNOWN_NO_RETRY'].includes(priorPlan.delivery_state) ||
      !agyContract.isValidLocalInvocationId(priorPlan.local_invocation_id))
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_INVALID' };

  if (priorPlan.local_invocation_id === buildLocalInvocationId)
    return { ok: false, code: 'AGY_WAKE_DUPLICATE_NO_SEND', reason: 'BUILD_INVOCATION_NOT_DISTINCT' };

  if (priorPlan.task_token !== taskToken ||
      priorPlan.task_id !== taskId ||
      priorPlan.project_id !== projectId ||
      priorPlan.conversation_id !== conversationId ||
      priorPlan.target_thread_id !== targetThreadId)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_IDENTITY_MISMATCH' };

  if (priorPlan.target_thread_source != null &&
      priorPlan.target_thread_source !== (targetThreadSource ?? null))
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_ROUTE_MISMATCH' };
  if (priorPlan.workspace_sha256 != null &&
      priorPlan.workspace_sha256 !== resolvedWorkspaceSha)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_WORKSPACE_MISMATCH' };
  if (priorPlan.plan_token != null &&
      priorPlan.plan_token !== (planToken ?? null))
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_PLAN_TOKEN_MISMATCH' };
  if (priorPlan.plan_sha256 != null &&
      normalizePlanSha256(priorPlan.plan_sha256) !== normalizedBuildPlanSha)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'ORIGINAL_PLAN_READY_PLAN_HASH_MISMATCH' };

  const journalPath = path.join(dataRoot, 'state', 'agy-cli', taskToken + '.plan.json');
  let planJournal;
  try { planJournal = JSON.parse(fs.readFileSync(journalPath, 'utf8')); }
  catch { return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_JOURNAL_UNREADABLE' }; }
  if (!planJournal || typeof planJournal !== 'object' || Array.isArray(planJournal) ||
      planJournal.executor !== agyContract.EXECUTOR_ID ||
      planJournal.no_retry !== true ||
      planJournal.phase !== 'plan' ||
      planJournal.status !== 'COMPLETED' ||
      planJournal.submission_state !== 'SUBMITTED' ||
      planJournal.model_verified !== true ||
      planJournal.task_token !== taskToken ||
      planJournal.task_id !== taskId ||
      (planJournal.project_id !== undefined && planJournal.project_id !== projectId) ||
      !agyContract.isValidUuid(planJournal.conversation_id) ||
      planJournal.conversation_id !== conversationId ||
      !agyContract.isValidLocalInvocationId(planJournal.local_invocation_id) ||
      planJournal.local_invocation_id !== priorPlan.local_invocation_id ||
      planJournal.local_invocation_id === buildLocalInvocationId ||
      (planJournal.plan_token ?? null) !== (planToken ?? null) ||
      !workspacesMatch(planJournal.workspace, workspace))
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_JOURNAL_IDENTITY_MISMATCH' };

  const planModel = planJournal.observed_model || planJournal.requested_model || null;
  if (typeof planModel !== 'string' || !planModel ||
      (priorPlan.model != null && priorPlan.model !== planModel))
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_MODEL_MISMATCH' };

  const normalizedJournalPlanSha = normalizePlanSha256(planJournal.plan_sha256);
  if (!normalizedJournalPlanSha || normalizedJournalPlanSha !== normalizedBuildPlanSha ||
      !planJournal.plan_file || typeof planJournal.plan_file !== 'string')
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_HASH_MISMATCH' };
  let actualPlanSha;
  try {
    const stat = fs.lstatSync(planJournal.plan_file);
    if (!stat.isFile() || stat.isSymbolicLink())
      return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_FILE_INVALID' };
    actualPlanSha = sha256File(planJournal.plan_file);
  } catch {
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_FILE_UNREADABLE' };
  }
  if (actualPlanSha !== normalizedJournalPlanSha)
    return { ok: false, code: 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND', reason: 'PLAN_FILE_HASH_MISMATCH' };

  return {
    ok: true,
    prior_plan_event_message_id: priorPlan.event_message_id || null,
    plan_local_invocation_id: planJournal.local_invocation_id,
    plan_sha256: normalizedJournalPlanSha,
    plan_model: planModel,
    delivery_state: priorPlan.delivery_state
  };
}

function observedEvidenceMatches(details, dataRoot) {
  if (details?.claim_id !== null || details.send_state !== 'UNKNOWN' ||
      details.continuation_class !== continuationContract.UNCLAIMED_REAL_TERMINAL ||
      !(details.running_claim_exists === false || details.running_claim_exists === undefined) ||
      !/^[a-f0-9]{64}$/i.test(details.evidence_sha256 || '') ||
      !details.registered_target ||
      details.registered_target.codex_thread_id !== details.target_thread_id ||
      details.registered_target.task_id !== details.task_id ||
      details.registered_target.conversation_id !== details.conversation_id ||
      details.registered_target.workspace_sha256 !== details.workspace_sha256 ||
      details.registered_target.project_id !== details.project_id ||
      !UUID.test(details.registered_target.generation_id || '') ||
      details.registered_target.generation_id !== details.generation_id ||
      continuationContract.observedEventMessageId(details) !== details.observed_event_message_id) return false;
  try {
    const claimDir = path.join(dataRoot, 'state', 'cursor-wake-event-claims');
    const claims = fs.readdirSync(claimDir).filter(n => n.endsWith('.json'));
    for (const name of claims) {
      const claim = JSON.parse(fs.readFileSync(path.join(claimDir, name), 'utf8'));
      if (claim.task_token === details.task_token && claim.phase === details.phase &&
          claim.no_retry === true) return false;
    }
    return true;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

function agyTerminalEvidenceMatches(details, dataRoot) {
  if (!AGY_TERMINAL_EVENT_TYPES.has(details?.event_type) || details?.executor !== agyContract.EXECUTOR_ID ||
      details?.claim_id !== null || !AGY_LOCAL_INVOCATION.test(details?.local_invocation_id || '') ||
      !['PlanReady', 'BuildComplete', 'DirectAgent'].includes(details.phase))
    return false;
  const confirmed = details.event_type === 'runner-phase-terminal';
  if (confirmed ? details.send_state !== 'CONFIRMED' : !['UNKNOWN', 'NOT_SENT'].includes(details.send_state))
    return false;
  const expectedReceiverStatus = confirmed
    ? (details.phase === 'PlanReady' ? 'AGY_CLI_PLAN_READY_CONFIRMED'
      : details.phase === 'BuildComplete' ? 'AGY_CLI_BUILD_COMPLETE_CONFIRMED'
        : 'AGY_CLI_DIRECT_AGENT_CONFIRMED')
    : (details.send_state === 'NOT_SENT' ? 'AGY_CLI_NOT_SUBMITTED_NO_RETRY' : 'AGY_CLI_UNKNOWN_NO_RETRY');
  if (details.receiver_status !== expectedReceiverStatus) return false;
  const ledgerDir = path.join(dataRoot, 'state', 'agy-terminal-wake-events');
  const ledgerRead = readAgyLedgerEntries(ledgerDir, details.task_token);
  if (!ledgerRead.ok) return false;
  const ledger = ledgerRead.entries;
  if (confirmed) {
    if (ledger.length !== (details.phase === 'BuildComplete' ? 1 : 0)) return false;
    if (ledger.some(r => r.receiver_status === expectedReceiverStatus ||
        r.local_invocation_id === details.local_invocation_id))
      return false;
    if (details.phase === 'BuildComplete') {
      if (ledger.length === 1) {
        if (ledger[0].phase !== 'PlanReady' ||
            ledger[0].receiver_status !== 'AGY_CLI_PLAN_READY_CONFIRMED' ||
            ledger[0].local_invocation_id === details.local_invocation_id)
          return false;
      } else if (ledger.length !== 0) {
        return false;
      }
    } else if (ledger.length !== 0) {
      return false;
    }
  } else if (ledger.some(r => r.local_invocation_id === details.local_invocation_id)) {
    return false;
  }
  const eventSeed = [details.task_id, details.task_token, details.phase,
    details.conversation_id || 'NO_CONVERSATION', details.local_invocation_id].join('\n');
  const legacySeed = [details.task_id, details.task_token, details.phase,
    details.conversation_id, details.local_invocation_id].join('\n');
  const expectedMessageId = eventMessageId(`agy-cli:${details.event_type}:${eventSeed}`);
  const legacyMessageId = eventMessageId(`agy-cli:${details.event_type}:${legacySeed}`);
  if (details.observed_event_message_id !== expectedMessageId &&
      details.observed_event_message_id !== legacyMessageId)
    return false;
  const isDirectAgent = details.phase === 'DirectAgent';
  let binding = null;
  if (!isDirectAgent) {
    try { binding = require('../core/cursor-wake-binding-store.js').readTaskBinding(dataRoot, details.task_token); }
    catch { return false; }
    if (!binding || binding.executor !== agyContract.EXECUTOR_ID || binding.no_retry !== true ||
        binding.task_id !== details.task_id || binding.task_token !== details.task_token ||
        binding.phase !== details.phase ||
        (binding.project_id !== undefined && binding.project_id !== details.project_id) ||
        binding.codex_thread_id !== details.target_thread_id ||
        (binding.codex_wake_target_source ?? null) !== (details.target_thread_source ?? null) ||
        (binding.codex_thread_title ?? null) !== (details.target_thread_title ?? null) ||
        details.workspace_sha256 !== (typeof binding.expected_workspace === 'string'
          ? sha256(binding.expected_workspace.toLowerCase()) : null))
      return false;
  }
  if (fs.existsSync(require('../core/worker-pool-store.js').configPath(dataRoot))) {
    const lease = require('../core/worker-pool-store.js').readLeases(dataRoot)
      .find(l => l.task_token === details.task_token);
    if (lease && (lease.controller_id !== details.target_thread_id ||
        (lease.project_id && lease.project_id !== details.project_id) ||
        (typeof lease.workspace_path === 'string' &&
          sha256(lease.workspace_path.toLowerCase()) !== details.workspace_sha256 &&
          sha256(path.resolve(lease.workspace_path).toLowerCase()) !== details.workspace_sha256) ||
        (lease.task_id && lease.task_id !== details.task_id)))
      return false;
  }
  const recordPath = details.phase === 'PlanReady'
    ? path.join(dataRoot, 'state', 'agy-cli', details.task_token + '.plan.json')
    : details.phase === 'BuildComplete'
      ? path.join(dataRoot, 'state', 'agy-build-invocations', details.task_token + '.json')
      : path.join(dataRoot, 'state', 'agy-cli', details.task_token + '.agent.json');
  let record;
  try { record = JSON.parse(fs.readFileSync(recordPath, 'utf8')); } catch { return false; }
  const conversationId = details.phase === 'BuildComplete'
    ? (record.observed_conversation_id || record.conversation_id || null) : (record.conversation_id || null);
  const observedModel = record.observed_model || (details.phase === 'BuildComplete'
    ? (record.requested_model || binding?.expected_model) : record.requested_model);
  const planToken = isDirectAgent ? null : (record.plan_token || binding?.plan_token || null);
  const planSha256 = isDirectAgent ? null : (/^[a-f0-9]{64}$/i.test(record.plan_sha256 || '')
    ? String(record.plan_sha256).toUpperCase() : null);
  if (record.executor !== agyContract.EXECUTOR_ID || record.task_id !== details.task_id ||
      record.task_token !== details.task_token || record.no_retry !== true ||
      (record.project_id !== undefined && record.project_id !== details.project_id) ||
      conversationId !== details.conversation_id ||
      record.local_invocation_id !== details.local_invocation_id ||
      (record.provider_generation_id ?? null) !== (details.provider_generation_id ?? null) ||
      observedModel !== details.model ||
      planToken !== details.plan_token || planSha256 !== details.plan_sha256 ||
      (record.workspace && details.wake_target?.expected_workspace !== record.workspace) ||
      (isDirectAgent && details.workspace_sha256 !== (typeof record.workspace === 'string'
        ? sha256(record.workspace.toLowerCase()) : null)))
    return false;
  const terminalOk = confirmed
    ? (details.phase === 'DirectAgent'
      ? record.status === 'COMPLETED' && record.submission_state === 'SUBMITTED' &&
        record.model_verified === true && agyContract.isValidUuid(conversationId) &&
        record.scope_diff_verdict?.status === 'WITHIN_FROZEN_SCOPE'
      : record.status === (details.phase === 'PlanReady' ? 'COMPLETED' : 'BUILD_EXEC_COMPLETED') &&
        record.submission_state === 'SUBMITTED' && record.model_verified === true &&
        agyContract.isValidUuid(conversationId) &&
        (planToken === null || record.plan_file && fs.existsSync(record.plan_file) &&
          sha256File(record.plan_file) === String(record.plan_sha256 || '').toUpperCase()))
    : (details.send_state === 'NOT_SENT'
      ? (record.status === (details.phase === 'BuildComplete' ? 'BUILD_EXEC_UNCERTAIN_NO_RETRY' : 'FAILED_NOT_SUBMITTED') &&
        record.submission_state === 'NOT_SUBMITTED')
      : (record.status === (details.phase === 'BuildComplete' ? 'BUILD_EXEC_UNCERTAIN_NO_RETRY' : 'FAILED_UNKNOWN_NO_RETRY') &&
        record.submission_state === 'UNKNOWN'));
  if (!terminalOk) return false;
  const expectedAction = details.phase === 'PlanReady' ? 'REVIEW_PLAN_AND_RECORD_RECEIPT'
    : details.phase === 'BuildComplete' ? 'REVIEW_BUILD_COLLECTION' : 'REVIEW_DIRECT_AGENT_COLLECTION';
  const target = details.wake_target;
  if (!target || target.mismatch !== false || target.recipient_received !== false ||
      target.wake_send_state !== details.send_state ||
      target.expected_thread_id !== details.target_thread_id ||
      target.expected_thread_title !== (details.target_thread_title ?? null) ||
      target.conversation_id !== details.conversation_id ||
      target.expected_workspace !== (record.workspace || null) ||
      target.expected_model !== details.model ||
      target.select_or_click_wrong_thread !== false ||
      (details.local_invocation_id && target.local_invocation_id !== details.local_invocation_id) ||
      ((details.provider_generation_id ?? null) && target.provider_generation_id !== details.provider_generation_id) ||
      details.recommended_action !== expectedAction ||
      details.review_turn_id !== null || details.review_turn_source !== 'NATIVE_TARGET_READ_REQUIRED')
    return false;
  return true;
}

function runnerClaimEvidenceMatches(details, dataRoot) {
  if (details?.executor === agyContract.EXECUTOR_ID && details?.claim_id === null &&
      AGY_LOCAL_INVOCATION.test(details?.local_invocation_id || ''))
    return agyTerminalEvidenceMatches(details, dataRoot);
  if (details?.claim_id === null && details.send_state === 'UNKNOWN' &&
      details.continuation_class === continuationContract.UNCLAIMED_REAL_TERMINAL)
    return observedEvidenceMatches(details, dataRoot);
  try {
    const key = crypto.createHash('sha256').update([
      details.task_token, details.phase, details.conversation_id, details.generation_id
    ].join('\n')).digest('hex');
    if (key !== details.claim_id) return false;
    const file = path.join(dataRoot, 'state', 'cursor-wake-event-claims', key + '.json');
    const claim = JSON.parse(fs.readFileSync(file, 'utf8'));
    const check = (value, expected) => value === expected;
    if (claim.no_retry !== true || claim.task_id !== details.task_id || claim.task_token !== details.task_token ||
        claim.phase !== details.phase || claim.status !== details.claim_status ||
        claim.event?.conversation_id !== details.conversation_id || claim.event?.generation_id !== details.generation_id ||
        claim.binding?.codex_thread_id !== details.target_thread_id ||
        (claim.binding?.codex_wake_target_source ?? null) !== details.target_thread_source ||
        claim.binding?.plan_token !== details.plan_token ||
        details.workspace_sha256 !== (typeof claim.binding?.expected_workspace === 'string'
          ? sha256(claim.binding.expected_workspace.toLowerCase()) : null) ||
        details.receiver_status !== (claim.receiver_status || claim.status) ||
        details.receiver_exit_code !== (Number.isInteger(claim.receiver_exit_code) ? claim.receiver_exit_code : null) ||
        details.model !== (claim.model || claim.event?.model || claim.binding?.expected_model || null)) return false;
    if (details.event_type === 'runner-phase-terminal')
      return details.claim_status === 'WAKE_CONFIRMED' && claim.receiver_ok === true &&
        claim.receiver_status === 'UIA_WAKE_CONFIRMED' && claim.receiver_send_attempted === true &&
        Array.isArray(claim.receiver_stages) && claim.receiver_stages.includes('message_marker_readback_verified') ||
        details.claim_status === 'VALIDATED_NO_SEND' && claim.receiver_ok === true &&
        claim.receiver_send_attempted === false;
    if (details.event_type === 'runner-wake-failure')
      return details.send_state === (claim.receiver_send_attempted === false ? 'NOT_SENT' :
        claim.receiver_send_attempted === true ? 'SEND_ATTEMPTED' : 'UNKNOWN');
    if (details.event_type === 'runner-continuation-required') {
      return details.continuation_class === 'PRE_SEND_REFUSAL' &&
        details.send_state === 'NOT_SENT' &&
        details.receiver_status === (claim.receiver_status || claim.status) &&
        continuationContract.provenPreSendRefusal(claim) === true;
    }
    return false;
  } catch { return false; }
}

function eventMessageId(seed) {
  const bytes = Buffer.from(sha256(seed).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeRecord(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, filePath);
}

function eventBody(record, fingerprint, repo, issueNumber, eventType, route) {
  const lines = [
    `[DOT-WAKE] #${route.issue} ${route.marker} SYSTEM_EVENT`,
    `project_id: ${record.project_id === 'Litorbit' ? 'Litorbit' : route.repo.split('/')[1]}`,
    `task_id: ${/^[A-Z0-9_-]{1,110}$/.test(record.task_id || '') ? record.task_id : 'UNKNOWN'}`,
    `source: dispatcher.${eventType}`,
    `event_id: ${record.message_id}:${eventType}`,
    `message_id: ${record.message_id}`,
    `record_sha256: ${fingerprint}`,
    `outcome: ${record.delivery_state}`,
    `notification_target: ${repo}#${issueNumber}`
  ];
  if (route.archived_receipt_proof) {
    const proof = route.archived_receipt_proof;
    lines.push('receipt_kind: NEW_ARCHIVED_TASK_SUPPLEMENT', 'archived_outcome: UNKNOWN_NO_RETRY',
      'original_message_id: ' + proof.original_message_id, 'archive_sha256: ' + proof.archive_sha256,
      'release_sha256: ' + proof.release_sha256, 'lease_identity_sha256: ' + proof.lease_identity_sha256);
  }
  if (eventType === 'runner-first-hook-review') {
    let details; try { details = JSON.parse(record.original_body); } catch {}
    for (const key of ['phase', 'task_token', 'conversation_id', 'generation_id', 'model',
      'profile_sha256', 'evidence_sha256', 'candidate_sha256', 'wake_send_state', 'recommended_action']) {
      const value = details?.[key];
      if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value)) lines.push(key + ': ' + value);
    }
  }
  if (eventType === 'runner-wake-failure' || eventType === 'runner-phase-terminal' ||
      eventType === 'runner-continuation-required') {
    let details;
    try { details = JSON.parse(record.original_body); } catch {}
    if (details?.schema_version === 1 && details?.event_type === eventType) {
      for (const [label, key] of [
        ['phase', 'phase'], ['task_token', 'task_token'], ['run_id', 'run_id'], ['conversation_id', 'conversation_id'],
        ['generation_id', 'generation_id'], ['claim_id', 'claim_id'],
        ['observed_event_message_id', 'observed_event_message_id'],
        ['target_thread_id', 'target_thread_id'], ['claim_status', 'claim_status'],
        ['receiver_status', 'receiver_status'],
        ['receiver_exit_code', 'receiver_exit_code'], ['send_state', 'send_state'],
        ['receiver_stage', 'receiver_stage'], ['plan_token', 'plan_token'],
        ['plan_sha256', 'plan_sha256'], ['recommended_action', 'recommended_action'],
        ['workspace_sha256', 'workspace_sha256'], ['review_turn_id', 'review_turn_id'],
        ['review_turn_source', 'review_turn_source'], ['error_code', 'error_code'],
        ['observed_event_message_id', 'observed_event_message_id'],
        ['local_invocation_id', 'local_invocation_id'], ['provider_generation_id', 'provider_generation_id'],
        ['continuation_class', 'continuation_class'], ['evidence_sha256', 'evidence_sha256'],
        ['continuation_instruction', 'continuation_instruction'], ['executor', 'executor']
      ]) {
        const value = details[key];
        if (typeof value === 'string' && (key === 'continuation_instruction'
          ? /^[A-Za-z0-9_.:;,()\/+ -]{1,500}$/.test(value)
          : /^[A-Za-z0-9_.:-]{1,160}$/.test(value))) lines.push(`${label}: ${value}`);
        else if (label === 'receiver_exit_code' && Number.isInteger(value)) lines.push(`${label}: ${value}`);
        else if ((label === 'review_turn_id' || label === 'claim_id') && value === null)
          lines.push(`${label}: UNKNOWN`);
      }
      if (details.wake_target && typeof details.wake_target === 'object' && !Array.isArray(details.wake_target)) {
        const target = details.wake_target;
        lines.push('wake_send_state: ' + (['CONFIRMED', 'NOT_SENT', 'SEND_ATTEMPTED', 'UNKNOWN'].includes(target.wake_send_state)
          ? target.wake_send_state : 'UNKNOWN'));
        lines.push('recipient_received: ' + (target.recipient_received === true ? 'TRUE' : 'FALSE'));
        lines.push('wake_target: ' + JSON.stringify(target));
      }
      if (typeof details.acting_controller_id === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(details.acting_controller_id))
        lines.push('acting_controller_id: ' + details.acting_controller_id);
      if (typeof details.review_receiver === 'string' && /^(?:dot|sub_controller|main_controller|codex)$/.test(details.review_receiver))
        lines.push('review_receiver: ' + details.review_receiver);
      const source = details.composer_diagnostics;
      if (source && typeof source === 'object' && !Array.isArray(source)) {
        const composer = {};
        for (const key of ['composer_count', 'composer_value_length'])
          if (Number.isInteger(source[key]) && source[key] >= 0) composer[key] = source[key];
        if (['EMPTY', 'WHITESPACE_ONLY', 'NONEMPTY', 'READ_FAILED'].includes(source.composer_value_state))
          composer.value_state = source.composer_value_state;
        for (const [sourceKey, targetKey] of [['composer_unique', 'unique'], ['value_pattern_available', 'value_pattern_available'],
          ['composer_visible', 'visible'], ['composer_enabled', 'enabled'], ['composer_read_only', 'read_only']])
          if (typeof source[sourceKey] === 'boolean') composer[targetKey] = source[sourceKey];
        if (Object.keys(composer).length) lines.push(`composer_diagnostics: ${JSON.stringify(composer)}`);
      }
    }
  }
  if (eventType === 'runner-quota-exhausted') {
    const d=JSON.parse(record.original_body);
    for (const key of ['phase','task_token','conversation_id','generation_id','model','error_category',
      'error_code','source','source_sha256','response_timestamp','plan_sha256','target_thread_id'])
      if (typeof d[key]==='string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(d[key])) lines.push(key+': '+d[key]);
    lines.push('action: REVIEW_QUOTA_FAILURE_NO_RETRY');
  }
  lines.push('recipient_received: UNVERIFIED', 'recipient_processed: UNVERIFIED', '【系统信息】 无');
  return lines.join('\n');
}

function createEventRecord(source, messageId, body, now) {
  const sourceRef = { role: 'dispatcher', id: 'local-system-event-outbox' };
  const target = { role: 'dot', id: 'main-controller' };
  const identity = { message_id: messageId, kind: 'system_event', source: sourceRef, target,
    project_id: source.project_id || 'Multiagent_Loop', task_id: source.task_id || null, run_id: source.run_id || null };
  const stamp = now();
  return { schema_version: 2, ...identity, created_at: stamp, received_at: stamp,
    original_body: body, original_body_sha256: sha256(body),
    identity_sha256: sha256(JSON.stringify(identity)), final_body: body,
    final_body_sha256: sha256(body), system_information: null,
    receipt_levels: { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
      L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false },
    delivery_state: 'ACCEPTED_LOCAL_NOT_SENT', recipient_received: false,
    recipient_processed: false, no_auto_send: true,
    event_source_message_id: source.message_id };
}

function persistEventRecord(dataRoot, record) {
  const filePath = recordPath(dataRoot, record.message_id);
  try {
    fs.mkdirSync(require('node:path').dirname(filePath), { recursive: true });
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    return { ok: true, record };
  } catch (error) {
    if (error?.code !== 'EEXIST') return { ok: false, code: error?.code || 'EVENT_RECORD_WRITE_FAILED' };
    const existing = readMessage(record.message_id, { dataRoot });
    if (!existing.ok || existing.record.kind !== 'system_event' ||
        existing.record.source?.id !== 'local-system-event-outbox' ||
        existing.record.original_body_sha256 !== record.original_body_sha256 ||
        existing.record.identity_sha256 !== record.identity_sha256)
      return { ok: false, code: 'EVENT_MESSAGE_ID_CONFLICT_NO_SEND' };
    return { ok: true, record: existing.record };
  }
}

function publishSystemEvent(messageId, repo, issueNumber, options = {}) {
  if (![INFRA, LEARNING].includes(repo) ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    return { ok: false, code: 'SYSTEM_EVENT_TARGET_INVALID_NO_SEND' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const filePath = recordPath(dataRoot, messageId);
  const current = loaded.record;
  let initialDetails = null;
  try { initialDetails = JSON.parse(current.original_body); } catch {}
  const route = receiptAwareRoute(current, repo, issueNumber, dataRoot,
    initialDetails && typeof initialDetails === 'object' ? { details: initialDetails } : {});
  if (!route) return { ok: false, code: 'SYSTEM_EVENT_PROJECT_ROUTE_NOT_AUTHORIZED' };
  if (!['system_event', 'task_receipt'].includes(current.kind))
    return { ok: false, code: 'SYSTEM_EVENT_SOURCE_NOT_ELIGIBLE' };
  let eventType;
  if (current.kind === 'task_receipt' && current.source?.role === 'sub_controller' &&
      current.target?.role === 'dot' && current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' &&
      current.no_auto_send === true) eventType = 'task-receipt-accepted';
  else if (current.kind === 'system_event' && current.source?.role === 'main_controller' &&
      current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' &&
      current.no_auto_send === true) eventType = 'ingress-accepted';
  else if (current.kind === 'system_event' && current.source?.role === 'dot' &&
      ['QUEUE_ACCEPTED_UNVERIFIED', 'SEND_OUTCOME_UNKNOWN_NO_RETRY'].includes(current.delivery_state))
    eventType = 'queue-outcome';
  else if (current.kind === 'system_event' && current.source?.role === 'runner' &&
      current.source?.id === 'cursor-quota-observer' && current.project_id === 'Multiagent_Loop' &&
      current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT') {
    let details; try { details=JSON.parse(current.original_body); } catch {}
    if (details?.task_id !== current.task_id ||
        !require('../core/cursor-quota-evidence.js').verify(dataRoot,details,options))
      return {ok:false,code:'QUOTA_EVIDENCE_NOT_VERIFIED_NO_SEND'};
    eventType='runner-quota-exhausted';
  }
  else if (current.kind === 'system_event' && current.source?.role === 'runner' &&
      current.source?.id === 'cursor-hook-wake-consumer' && current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' &&
      (() => { try { return ['FIRST_HOOK_REVIEW_REQUIRED', 'FIRST_HOOK_MODEL_MISMATCH']
        .includes(JSON.parse(current.original_body).event_type); } catch { return false; } })()) {
    let details;
    try { details = JSON.parse(current.original_body); } catch {}
    if (current.target?.role !== 'dot' || current.target.id !== 'main-controller' ||
        current.project_id !== 'Multiagent_Loop' || details?.schema_version !== 1 ||
        details.task_id !== current.task_id || details.wake_send_state !== 'NOT_SENT' ||
        !/^[A-Z0-9_]{12,110}$/.test(details.task_token || '') ||
        !['PlanReady', 'BuildComplete'].includes(details.phase))
      return { ok: false, code: 'FIRST_HOOK_NOTICE_IDENTITY_INVALID_NO_SEND' };
    try {
      const first = require('../core/first-hook-profile.js');
      const b = require('../core/cursor-wake-binding-store.js').readTaskBinding(dataRoot, details.task_token);
      if (!b || b.task_id !== current.task_id || b.task_token !== details.task_token)
        return { ok: false, code: 'FIRST_HOOK_NOTICE_IDENTITY_INVALID_NO_SEND' };
      const m = { task_id: b.task_id, task_token: b.task_token, plan_token: b.plan_token };
      const e = JSON.parse(fs.readFileSync(path.join(dataRoot, 'envelopes', details.task_token + '.json'), 'utf8'));
      const proof = first.reviewEvidence({ root: dataRoot, ...(options.traceRoot ? { traceRoot: options.traceRoot } : {}),
        m, e, b, phase: details.phase, conversationId: details.conversation_id,
        generationId: details.generation_id, inspectOnly: true });
      if (m.task_id !== current.task_id || first.profileHash(proof.profile) !== details.profile_sha256 ||
          proof.evidence_sha256 !== details.evidence_sha256 || proof.model !== details.model ||
          first.sha(JSON.stringify(proof.candidate)) !== details.candidate_sha256 ||
          (proof.familyMatches ? 'FIRST_HOOK_REVIEW_REQUIRED' : 'FIRST_HOOK_MODEL_MISMATCH') !== details.event_type)
        return { ok: false, code: 'FIRST_HOOK_NOTICE_EVIDENCE_MISMATCH_NO_SEND' };
      eventType = 'runner-first-hook-review';
    } catch { return { ok: false, code: 'FIRST_HOOK_NOTICE_EVIDENCE_UNPROVEN_NO_SEND' }; }
  }
  else if (current.kind === 'system_event' && current.source?.role === 'runner' &&
      current.source?.id === 'cursor-hook-wake-consumer' && current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' &&
      (current.system_information?.kind === 'DISPATCHER_ROLE_POLICY' ||
        current.system_information?.kind === 'CU_SCREEN_PREFERENCE')) {
    let details;
    try { details = JSON.parse(current.original_body); } catch {}
    const agyTerminal = details?.executor === agyContract.EXECUTOR_ID && details?.claim_id === null &&
      AGY_LOCAL_INVOCATION.test(details?.local_invocation_id || '');
    const identityValid = details?.schema_version === 1 && details.task_id === current.task_id &&
      (!agyTerminal || details.project_id === current.project_id) &&
      /^[A-Z0-9_]{12,110}$/.test(details.task_token || '') &&
      (agyTerminal ? ['PlanReady', 'BuildComplete', 'DirectAgent'] : ['PlanReady', 'BuildComplete']).includes(details.phase) &&
      (details.claim_id === null
        ? (agyTerminal
          ? details.continuation_class === undefined &&
            details.local_invocation_id === details.wake_target?.local_invocation_id &&
            details.generation_id === undefined &&
            UUID.test(details.target_thread_id || '') &&
            (details.event_type === 'runner-phase-terminal'
              ? details.send_state === 'CONFIRMED' && details.claim_status === null &&
                details.receiver_exit_code === null && details.receiver_stage === null
              : ['UNKNOWN', 'NOT_SENT'].includes(details.send_state) && details.claim_status === null &&
                details.receiver_exit_code === null && details.receiver_stage === null)
          : details.continuation_class === 'UNCLAIMED_REAL_TERMINAL' &&
            details.send_state === 'UNKNOWN' &&
            details.claim_status === null &&
            details.receiver_exit_code === null &&
            details.receiver_stage === null)
        : /^[a-f0-9]{64}$/i.test(details.claim_id || '')) &&
      (agyTerminal && details.event_type === 'runner-wake-failure'
        ? (details.conversation_id === null || UUID.test(details.conversation_id || ''))
        : UUID.test(details.conversation_id || '')) &&
      (agyTerminal || UUID.test(details.generation_id || '')) &&
      UUID.test(details.target_thread_id || '') &&
      (details.claim_id !== null || details.observed_event_message_id === current.message_id);
    if (!identityValid) return { ok: false, code: 'RUNNER_EVENT_IDENTITY_INVALID_NO_SEND' };
    if (!current.system_event_delivery && !runnerClaimEvidenceMatches(details, dataRoot))
      return { ok: false, code: 'RUNNER_EVENT_CLAIM_NOT_VERIFIED_NO_SEND' };
    const route = messageRoute(current, repo, issueNumber, { details });
    if (!route || (details.claim_id === null &&
        (agyTerminal
          ? (route.target_thread_id !== details.target_thread_id ||
             route.project_id !== details.project_id ||
             route.task_id !== details.task_id ||
             route.conversation_id !== details.conversation_id ||
             route.workspace_sha256 !== details.workspace_sha256)
          : (route.target_thread_id !== undefined && route.target_thread_id !== details.target_thread_id ||
             route.project_id !== undefined && route.project_id !== details.project_id ||
             route.task_id !== undefined && route.task_id !== details.task_id ||
             route.conversation_id !== undefined && route.conversation_id !== details.conversation_id ||
             route.workspace_sha256 !== undefined && route.workspace_sha256 !== details.workspace_sha256 ||
             !route.target_thread_source || details.target_thread_source !== route.target_thread_source))))
      return { ok: false, code: 'RUNNER_EVENT_ROUTE_NOT_VERIFIED_NO_SEND' };
    if (details.event_type === 'runner-wake-failure' &&
        ['NOT_SENT', 'SEND_ATTEMPTED', 'UNKNOWN'].includes(details.send_state)) eventType = 'runner-wake-failure';
    else if (details.event_type === 'runner-continuation-required' &&
        details.continuation_class === 'PRE_SEND_REFUSAL' && details.send_state === 'NOT_SENT' &&
        details.review_turn_id === null && details.review_turn_source === 'NATIVE_TARGET_READ_REQUIRED' &&
        /^[A-Za-z0-9_.:-]{1,160}$/.test(details.evidence_sha256 || '') &&
        /^[A-Za-z0-9_.:;,()\/+ -]{1,500}$/.test(details.continuation_instruction || ''))
      eventType = 'runner-continuation-required';
    else if (details.event_type === 'runner-continuation-required' &&
        details.claim_id === null && details.continuation_class === 'UNCLAIMED_REAL_TERMINAL' &&
        details.send_state === 'UNKNOWN' && details.review_turn_id === null &&
        details.review_turn_source === 'NATIVE_TARGET_READ_REQUIRED' &&
        /^[A-F0-9]{64}$/.test(details.evidence_sha256 || '') &&
        /^[A-Za-z0-9_.:;,()\/+ -]{1,500}$/.test(details.continuation_instruction || ''))
      eventType = 'runner-continuation-required';
    else if (identityValid && details.event_type === 'runner-phase-terminal' &&
        ((agyTerminal && details.send_state === 'CONFIRMED' &&
          ['AGY_CLI_PLAN_READY_CONFIRMED', 'AGY_CLI_BUILD_COMPLETE_CONFIRMED', 'AGY_CLI_DIRECT_AGENT_CONFIRMED'].includes(details.receiver_status)) ||
        (!agyTerminal && details.claim_status === 'WAKE_CONFIRMED' &&
          details.receiver_status === 'UIA_WAKE_CONFIRMED' && details.send_state === 'CONFIRMED') ||
        (!agyTerminal && details.claim_status === 'VALIDATED_NO_SEND' && details.send_state === 'NOT_SENT')) &&
        details.review_turn_id === null && details.review_turn_source === 'NATIVE_TARGET_READ_REQUIRED')
      eventType = 'runner-phase-terminal';
    if (!eventType) return { ok: false, code: 'RUNNER_EVENT_SCHEMA_INVALID_NO_SEND', event_type: details.event_type,
      receiver_status: details.receiver_status, send_state: details.send_state,
      review_turn_unknown: details.review_turn_id === null,
      review_source_valid: details.review_turn_source === 'NATIVE_TARGET_READ_REQUIRED' };
  }
  else if (current.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' &&
      require('./turn-closeout.js').eventEligible(current, dataRoot)) eventType = 'turn-ended-without-receipt';
  else
    return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_NOT_TERMINAL' };
  if (current.system_event_delivery)
    return { ok: false, code: 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY',
      delivery_state: current.system_event_delivery.state };

  // A synthetic test transport that explicitly refuses before any network call
  // must never fall back to the authenticated production GitHub CLI.
  if (options.verifyTarget?.code === 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND' &&
      options.postComment?.code === 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND')
    return { ok: false, code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND', stage: 'TARGET_GET_NO_POST' };

  // Tests and dry runs routinely use isolated data roots. Never let a fixture
  // record escape that root through the authenticated production GitHub CLI.
  // An explicitly injected transport is the only allowed exception.
  const sameAsProductionRoot = (() => {
    const actual = path.resolve(dataRoot);
    const production = path.resolve(DATA_ROOT);
    return process.platform === 'win32' ? actual.toLowerCase() === production.toLowerCase() : actual === production;
  })();
  const explicitTransport = typeof options.postComment === 'function' ||
    typeof options.transportOptions?.run === 'function';
  if (!sameAsProductionRoot && !explicitTransport)
    return { ok: false, code: 'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND' };

  const lockPath = filePath + '.system-event.lock';
  let lockFd;
  try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error?.code === 'EEXIST' ? 'SYSTEM_EVENT_LOCKED_NO_SEND' : 'SYSTEM_EVENT_LOCK_FAILED_NO_SEND' }; }
  let body;
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.system_event_delivery || latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.delivery_state !== current.delivery_state)
      return { ok: false, code: 'SYSTEM_EVENT_STATE_CHANGED_NO_SEND' };
    const target = (options.verifyTarget || verifyPullRequestTarget)(repo, issueNumber,
      { ...(options.transportOptions || {}), requiredTitleMarker: route.title_marker || null });
    if (!target?.ok) {
      const observation = { observed_at: new Date().toISOString(), stage: 'TARGET_GET_NO_POST',
        code: target?.code || 'GITHUB_TARGET_READ_FAILED_NO_SEND', diagnostic: target?.diagnostic || null };
      const record = { ...latest.record,
        transport_observations: [...(latest.record.transport_observations || []), observation].slice(-10) };
      delete record.identity_bound;
      writeRecord(filePath, record);
      return { ok: false, code: observation.code, stage: observation.stage, diagnostic: observation.diagnostic };
    }
    // Claim the original unsent receipt once, across distinct supplementary
    // UUIDs. A crash after this point requires reconciliation, never a resend.
    if (route.archived_receipt_proof) {
      const archived = require('./archived-task-receipt.js');
      const proof = archived.resolveArchivedReceipt(latest.record, dataRoot);
      if (JSON.stringify(proof) !== JSON.stringify(route.archived_receipt_proof))
        return { ok: false, code: 'ARCHIVED_RECEIPT_PROOF_CHANGED_NO_SEND' };
      if (!archived.claimArchivedReceipt(dataRoot, latest.record, proof))
        return { ok: false, code: 'ARCHIVED_RECEIPT_ALREADY_CLAIMED_OR_UNKNOWN_NO_SEND' };
    }
    const fingerprint = sha256(JSON.stringify({ message_id: current.message_id, event_type: eventType,
      identity_sha256: current.identity_sha256, original_body_sha256: current.original_body_sha256,
      final_body_sha256: current.final_body_sha256, delivery_state: current.delivery_state,
      send_finished_at: current.send_finished_at || null, send_exit_code: current.send_exit_code ?? null,
      send_error_code: current.send_error_code || null }));
    body = eventBody(current, fingerprint, repo, issueNumber, eventType, route);
    const eventId = eventMessageId(current.message_id + ':' + eventType);
    const eventRecord = createEventRecord(current, eventId, body, options.now || (() => new Date().toISOString()));
    const persistedEvent = persistEventRecord(dataRoot, eventRecord);
    if (!persistedEvent.ok || persistedEvent.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT')
      return { ok: false, code: persistedEvent.code || 'EVENT_MESSAGE_ALREADY_ATTEMPTED_NO_RETRY' };
    const eventDelivery = { state: 'SEND_INTENT', adapter: 'GITHUB_ISSUE_COMMENT',
      event_message_id: eventId, target_repo: repo,
      target_issue: issueNumber, event_id: current.message_id + ':' + eventType,
      source_event_type: eventType, record_sha256: fingerprint,
      target_read_diagnostic: target.diagnostic || null,
      body_sha256: sha256(body), attempted_at: (options.now || (() => new Date().toISOString()))(),
      recipient_received: false, recipient_processed: false };
    const recordToWrite = { ...latest.record, system_event_delivery: eventDelivery };
    delete recordToWrite.identity_bound;
    writeRecord(filePath, recordToWrite);
  } catch (error) {
    return { ok: false, code: 'SYSTEM_EVENT_INTENT_WRITE_FAILED_NO_SEND', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lockPath); } catch {} }

  let sent;
  try { sent = (options.postComment || postIssueComment)(repo, issueNumber, body, options.transportOptions || {}); }
  catch (error) { sent = { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN', error_code: error?.code || 'POST_FAILED' }; }
  const updated = readMessage(messageId, { dataRoot });
  if (!updated.ok || updated.record.identity_sha256 !== current.identity_sha256 ||
      updated.record.system_event_delivery?.state !== 'SEND_INTENT')
    return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_UNKNOWN_NO_RETRY', message_id: messageId };
  const responseMatchesTarget = sent?.ok === true && Number.isSafeInteger(sent.comment_id) &&
    typeof sent.url === 'string' && (sent.url.startsWith(
      `https://github.com/${repo}/pull/${issueNumber}#issuecomment-`) ||
      (issueNumber === 32 && repo === INFRA &&
        sent.url.startsWith(`https://github.com/${repo}/issues/32#issuecomment-`)));
  const delivery = { ...updated.record.system_event_delivery,
    state: responseMatchesTarget ? 'GITHUB_COMMENT_CREATED_UNREAD' : 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY',
    finished_at: (options.now || (() => new Date().toISOString()))(),
    comment_id: Number.isSafeInteger(sent?.comment_id) ? sent.comment_id : null,
    comment_url: typeof sent?.url === 'string' ? sent.url : null,
    error_code: responseMatchesTarget ? null : String(sent?.code || 'GITHUB_COMMENT_RESPONSE_UNVERIFIED').slice(0, 80),
    transport_diagnostic: sent?.diagnostic || null,
    recipient_received: false, recipient_processed: false };
  try {
    const eventId = delivery.event_message_id;
    const eventRead = readMessage(eventId, { dataRoot });
    if (!eventRead.ok) throw Object.assign(new Error('EVENT_RECORD_READ_FAILED'), { code: eventRead.code });
    const eventToWrite = { ...eventRead.record, delivery_state: delivery.state,
      receipt_levels: { ...(eventRead.record.receipt_levels || {}), L0_TOOL_ACCEPTED: responseMatchesTarget },
      recipient_received: false, recipient_processed: false,
      system_event_delivery: { ...delivery } };
    delete eventToWrite.identity_bound;
    writeRecord(recordPath(dataRoot, eventId), eventToWrite);
    const recordToWrite = { ...updated.record, system_event_delivery: delivery,
      receipt_levels: { ...(updated.record.receipt_levels || {}),
        L0_TOOL_ACCEPTED: responseMatchesTarget || updated.record.receipt_levels?.L0_TOOL_ACCEPTED === true } };
    delete recordToWrite.identity_bound;
    writeRecord(filePath, recordToWrite);
  }
  catch (error) { return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_UNKNOWN_NO_RETRY',
    error_code: error?.code || 'RECORD_UPDATE_FAILED', message_id: messageId }; }
  return { ok: responseMatchesTarget, code: delivery.state, message_id: messageId,
    system_event_message_id: delivery.event_message_id,
    comment_id: delivery.comment_id, comment_url: delivery.comment_url,
    recipient_received: false, recipient_processed: false };
}

// Reconcile an existing ambiguous POST by reading the authorized PR only.
// Absence, pagination overflow, identity mismatch and duplicates remain UNKNOWN.
function reconcileSystemEvent(messageId, options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const source = loaded.record, delivery = source.system_event_delivery;
  if (!delivery || !['GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY', 'SEND_INTENT'].includes(delivery.state))
    return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_NOT_AMBIGUOUS_NO_WRITE' };
  const { target_repo: repo, target_issue: issue, event_message_id: eventId } = delivery;
  let sourceDetails = null;
  try { sourceDetails = JSON.parse(source.original_body); } catch {}
  const route = receiptAwareRoute(source, repo, issue, dataRoot,
    sourceDetails && typeof sourceDetails === 'object' ? { details: sourceDetails } : {});
  if (!route || ![INFRA, LEARNING].includes(repo) || !Number.isSafeInteger(issue) || issue < 1)
    return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_ROUTE_INVALID_NO_WRITE' };
  const eventRead = readMessage(eventId, { dataRoot });
  const event = eventRead.record;
  if (!eventRead.ok || event.kind !== 'system_event' || event.source?.role !== 'dispatcher' ||
      event.source?.id !== 'local-system-event-outbox' || event.event_source_message_id !== messageId ||
      event.target?.role !== 'dot' || event.target?.id !== 'main-controller' ||
      sha256(event.original_body || '') !== delivery.body_sha256 ||
      event.original_body_sha256 !== delivery.body_sha256 ||
      !Number.isFinite(Date.parse(delivery.attempted_at)))
    return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_BINDING_INVALID_NO_WRITE' };
  const { readApi } = require('../transport/github-issue-comment.js');
  const read = options.readApi || readApi;
  const target = (options.verifyTarget || verifyPullRequestTarget)(repo, issue,
    { ...(options.transportOptions || {}), requiredTitleMarker: route.title_marker || null });
  if (!target.ok) return { ok: false, code: target.code, diagnostic: target.diagnostic || null };
  const actor = read('user', options.transportOptions || {});
  if (!actor.ok || !Number.isSafeInteger(actor.data?.id))
    return { ok: false, code: 'GITHUB_ACTOR_UNKNOWN_NO_WRITE', diagnostic: actor.diagnostic || null };
  const matches = [];
  const since = encodeURIComponent(new Date(Date.parse(delivery.attempted_at) - 1000).toISOString());
  let complete = false;
  for (let page = 1; page <= 3; page++) {
    const result = read(`repos/${repo}/issues/${issue}/comments?since=${since}&per_page=100&page=${page}`,
      options.transportOptions || {});
    if (!result.ok || !Array.isArray(result.data))
      return { ok: false, code: 'GITHUB_COMMENT_READ_UNKNOWN_NO_WRITE', diagnostic: result.diagnostic || null };
    for (const comment of result.data) {
      if (comment?.user?.id === actor.data.id && typeof comment.body === 'string' &&
          sha256(comment.body) === delivery.body_sha256 && Number.isSafeInteger(comment.id) &&
          comment.html_url === `https://github.com/${repo}/pull/${issue}#issuecomment-${comment.id}`) matches.push(comment);
    }
    if (result.data.length < 100) { complete = true; break; }
  }
  if (!complete || matches.length !== 1) return { ok: false,
    code: !complete ? 'GITHUB_COMMENT_SCAN_INCOMPLETE_UNKNOWN_NO_WRITE' :
      matches.length ? 'GITHUB_COMMENT_MULTIPLE_UNKNOWN_NO_WRITE' : 'GITHUB_COMMENT_NOT_FOUND_UNKNOWN_NO_WRITE' };
  const file = recordPath(dataRoot, messageId), lock = file + '.system-event.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch { return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_LOCKED_NO_WRITE' }; }
  try {
    const latest = readMessage(messageId, { dataRoot }), latestEvent = readMessage(eventId, { dataRoot });
    if (!latest.ok || !latestEvent.ok || latest.record.identity_sha256 !== source.identity_sha256 ||
        JSON.stringify(latest.record.system_event_delivery) !== JSON.stringify(delivery) ||
        latestEvent.record.original_body_sha256 !== delivery.body_sha256)
      return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_STATE_CHANGED_NO_WRITE' };
    const comment = matches[0];
    const reconciled = { ...delivery, state: 'GITHUB_COMMENT_CREATED_UNREAD', comment_id: comment.id,
      comment_url: comment.html_url, reconciliation: { source: 'GITHUB_AUTHENTICATED_EXACT_BODY_READ',
        observed_at: new Date().toISOString(), actor_id: actor.data.id, body_sha256: delivery.body_sha256 } };
    writeRecord(recordPath(dataRoot, eventId), { ...latestEvent.record, identity_bound: undefined,
      delivery_state: reconciled.state, system_event_delivery: reconciled });
    writeRecord(file, { ...latest.record, identity_bound: undefined, system_event_delivery: reconciled });
    return { ok: true, code: 'GITHUB_COMMENT_RECONCILED_UNREAD', message_id: messageId,
      event_message_id: eventId, comment_id: comment.id, comment_url: comment.html_url,
      recipient_received: false, recipient_processed: false };
  } catch { return { ok: false, code: 'SYSTEM_EVENT_RECONCILIATION_WRITE_INCOMPLETE_NO_SEND' }; }
  finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

module.exports = { publishSystemEvent, reconcileSystemEvent,
  readAgyLedgerEntries, verifyAgyOriginalControllerPlanPrerequisite };
