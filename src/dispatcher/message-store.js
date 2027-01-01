'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { formatAgentInstruction } = require('../core/cu-screen-policy.js');
const { createStore } = require('../transport/cu-screen-policy-store.js');
const { agyOriginalControllerRoute, agyGeminiControllerRoute } = require('../core/dispatcher-notification-route.js');
const agyContract = require('../core/agy-cli-contract.js');
const registry = require('../core/workspace-registry.js');
const {
  LOGICAL_ID_RE,
  validateControllerIdentity,
  canonicalControllerIdentity,
  controllerIdentityEqual,
  validateHandoverRecord,
  canTransitionControlState
} = require('../core/controller-client-identity.js');
const { evaluateControllerAction } = require('../core/controller-quota-policy.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(['main_controller', 'dispatcher', 'sub_controller', 'runner', 'worker', 'dot']);
const KINDS = new Set(['user_message', 'task_handoff', 'task_receipt', 'system_event']);
const DISPATCHER_RULE_VERSION = 'dispatcher-handoff-v1';
const hash = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
const isoNow = () => new Date().toISOString();
function safeDiagnostic(value) {
  return String(value || '').replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g,
      '[REDACTED_TOKEN]')
    .replace(/\b[A-Z]:\\[^\r\n]*/gi, '[PATH]').replace(/\s+/g, ' ').slice(0, 240);
}

function validateEnvelope(value) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['ENVELOPE_INVALID'];
  if (value.schema_version !== 1) errors.push('SCHEMA_VERSION_INVALID');
  if (typeof value.message_id !== 'string' || !UUID.test(value.message_id)) errors.push('MESSAGE_ID_INVALID');
  if (!KINDS.has(value.kind)) errors.push('MESSAGE_KIND_INVALID');
  for (const key of ['source', 'target']) {
    const role = value[key]?.role;
    if (!ROLES.has(role)) errors.push(key.toUpperCase() + '_ROLE_INVALID');
  }
  if (typeof value.source?.id !== 'string' || !value.source.id.trim()) errors.push('SOURCE_ID_REQUIRED');
  if (typeof value.target?.id !== 'string' || !value.target.id.trim()) errors.push('TARGET_ID_REQUIRED');
  if (typeof value.body !== 'string' || value.body.length === 0) errors.push('BODY_REQUIRED');
  if (value.body?.includes('\u0000')) errors.push('BODY_CONTAINS_NUL');
  if (['task_handoff', 'task_receipt'].includes(value.kind) &&
      (typeof value.task_id !== 'string' || !value.task_id.trim())) errors.push('TASK_ID_REQUIRED_FOR_TASK_MESSAGE');
  if (value.reply_to_message_id !== undefined && (value.kind !== 'task_receipt' || !UUID.test(value.reply_to_message_id)))
    errors.push('RECEIPT_REPLY_ID_INVALID');
  if (value.project_id !== undefined && (typeof value.project_id !== 'string' || !value.project_id.trim()))
    errors.push('PROJECT_ID_INVALID');
  // Dot task receipts use the canonical Dispatcher identity. A repository slug
  // (owner/repo), PR number or private thread UUID must not masquerade as the
  // project id / Dot target and then fail later at outbox routing.
  if (value.kind === 'task_receipt' && value.target?.role === 'dot') {
    if (value.target.id !== 'main-controller') errors.push('DOT_RECEIPT_TARGET_CANONICAL_REQUIRED');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(value.project_id || '') || UUID.test(value.project_id || ''))
      errors.push('DOT_RECEIPT_PROJECT_ID_NOT_CANONICAL');
  }
  for (const key of ['task_id', 'run_id']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || !value[key].trim()))
      errors.push(key.toUpperCase() + '_INVALID');
  }
  let ctrlNorm = null;
  if (value.controller_identity !== undefined) {
    const checked = validateControllerIdentity(value.controller_identity, {
      requireExecutionControl: value.kind === 'task_handoff',
      requireSessionId: true
    });
    if (!checked.ok) errors.push(checked.code);
    else ctrlNorm = checked.normalized;
  }
  if (value.origin_controller !== undefined) {
    const originChecked = validateControllerIdentity(value.origin_controller, {
      requireExecutionControl: true,
      requireSessionId: true
    });
    if (!originChecked.ok || originChecked.normalized.client_kind !== 'codex') {
      errors.push('ORIGIN_CONTROLLER_INVALID');
    } else if (ctrlNorm && ctrlNorm.logical_controller_id !== originChecked.normalized.logical_controller_id) {
      errors.push('CONTROLLER_ORIGIN_LOGICAL_ID_MISMATCH');
    }
  }
  if (ctrlNorm?.client_kind === 'agy-cli' && ctrlNorm.role_mode === 'EXECUTION_CONTROL' &&
      value.kind === 'task_handoff' && value.origin_controller === undefined) {
    errors.push('ORIGIN_CONTROLLER_REQUIRED_FOR_AGY_CONTROL');
  }
  return [...new Set(errors)];
}

function policySuffix(targetRole, dataRoot) {
  if (targetRole === 'dot') return {
    kind: 'DISPATCHER_ROLE_POLICY', schema_version: 1, role: 'dot', revision: 1,
    text: 'Recipient role: Dot/main controller. Preserve the complete original receipt as authoritative content. Distinguish transport acceptance, recipient receipt, and processing; keep unsupported facts UNKNOWN. Do not infer task success from delivery.'
  };
  if (!['sub_controller', 'runner', 'worker'].includes(targetRole)) return null;
  const preference = createStore({ dataRoot }).read();
  return {
    kind: 'CU_SCREEN_PREFERENCE',
    schema_version: preference.schemaVersion,
    status: preference.status,
    mode: preference.mode,
    effective_mode: preference.effectiveMode,
    revision: preference.revision,
    text: formatAgentInstruction(preference)
  };
}

function handoffTail(envelope, rolePolicy) {
  if (!envelope.task_id) return null;
  const metadata = { message_id: envelope.message_id, task_id: envelope.task_id,
    rule_version: DISPATCHER_RULE_VERSION };
  const policyRevision = rolePolicy ? `${rolePolicy.kind}:${rolePolicy.revision ?? rolePolicy.schema_version}` : 'none';
  return { ...metadata, role_policy_revision: policyRevision,
    text: [
      `Dispatcher handoff identity: message_id=${metadata.message_id} task_id=${metadata.task_id} rule_version=${metadata.rule_version}.`,
      'In the first response, include the following exact standalone line without punctuation, then immediately continue the assigned work in this same turn. This ACK is an intermediate receipt only; never end the turn after emitting it:',
      `DISPATCHER_ACK message_id=${metadata.message_id} task_id=${metadata.task_id} rule_version=${metadata.rule_version}`,
      'The ACK confirms functional handoff only; it does not claim the task is complete or its business result is delivered.'
    ].join('\n') };
}

function receiptLevels() {
  return { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
    L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false };
}

function nativeTargetObservation(messageId, threadId, status, evidenceId, lastTurnId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(threadId || '') ||
      !['IDLE', 'ACTIVE', 'UNKNOWN'].includes(status) ||
      typeof evidenceId !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(evidenceId) ||
      !['none', undefined].includes(lastTurnId) && !UUID.test(lastTurnId || '') ||
      (status === 'ACTIVE' && !UUID.test(lastTurnId || '')))
    return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  if (!nativeThreadTarget(loaded.record) || loaded.record.target.id !== threadId)
    return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_BINDING_MISMATCH_NO_WRITE' };
  const allowedStates = new Set(['ACCEPTED_LOCAL_NOT_SENT', 'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND',
    'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND', 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND']);
  if (!allowedStates.has(loaded.record.delivery_state))
    return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_AFTER_SEND_NO_WRITE' };
  const observation = { evidence_id: evidenceId, thread_id: threadId, status,
    last_turn_id: lastTurnId || 'none', observed_at: (options.now || isoNow)() };
  const lock = filePath + '.native-send.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_TARGET_OBSERVATION_LOCKED_NO_WRITE' :
      'NATIVE_TARGET_OBSERVATION_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const current = readMessage(messageId, { dataRoot });
    if (!current.ok || !nativeThreadTarget(current.record) || current.record.target.id !== threadId ||
        !allowedStates.has(current.record.delivery_state))
      return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_STATE_CHANGED_NO_WRITE' };
    const prior = current.record.native_target_observations || [];
    const existing = prior.find(item => item.evidence_id === evidenceId);
    if (existing) {
      const same = existing.thread_id === threadId && existing.status === status &&
        existing.last_turn_id === observation.last_turn_id;
      return same ? { ok: true, code: 'NATIVE_TARGET_OBSERVATION_ALREADY_RECORDED', message_id: messageId,
        status: existing.status, send_started: false } :
        { ok: false, code: 'NATIVE_TARGET_OBSERVATION_CONFLICT_NO_WRITE' };
    }
    const deliveryState = status === 'ACTIVE' ? 'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND' :
      status === 'UNKNOWN' ? 'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND' : 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND';
    writeRecord(filePath, { ...current.record, delivery_state: deliveryState,
      no_retry: false, native_target_observations: [...prior, observation] });
    return { ok: true, code: deliveryState, message_id: messageId, target_thread_id: threadId,
      status, observation_id: evidenceId, last_turn_id: observation.last_turn_id,
      send_started: false, recipient_received: false, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordPath(dataRoot, messageId) {
  return path.join(dataRoot, 'dispatcher', 'messages', messageId + '.json');
}

function identityDigest(envelope) {
  const ctrl = envelope.controller_identity ? canonicalControllerIdentity(envelope.controller_identity) : null;
  const origin = envelope.origin_controller ? canonicalControllerIdentity(envelope.origin_controller) : null;
  const identity = {
    message_id: envelope.message_id,
    kind: envelope.kind,
    source: { role: envelope.source.role, id: envelope.source.id },
    target: { role: envelope.target.role, id: envelope.target.id },
    project_id: envelope.project_id || null,
    task_id: envelope.task_id || null,
    run_id: envelope.run_id || null,
    ...(envelope.reply_to_message_id ? { reply_to_message_id: envelope.reply_to_message_id } : {}),
    ...(ctrl ? { controller_identity: ctrl } : {}),
    ...(origin ? { origin_controller: origin } : {})
  };
  return hash(JSON.stringify(identity));
}

function writeRecordExclusive(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    // Publish the complete record without replacing a concurrent first writer.
    fs.linkSync(temp, filePath);
  } finally { try { fs.unlinkSync(temp); } catch {} }
}

function writeRecord(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, filePath);
}

// A tiny index for the control panel. It is written only after exact L3
// recipient readback of a message that carried the CU policy. The record
// deliberately contains no message body or task text.
function recordPolicyConsumption(dataRoot, message) {
  const policy = message.system_information;
  if (policy?.kind !== 'CU_SCREEN_PREFERENCE') return { status: 'NOT_APPLICABLE' };
  const directory = path.join(dataRoot, 'dispatcher', 'policy-consumption');
  const filePath = path.join(directory, message.message_id + '.json');
  const record = {
    schema_version: 1,
    message_id: message.message_id,
    target_role: message.target.role,
    policy_revision: policy.revision,
    preference_status: policy.status,
    mode: policy.mode,
    effective_mode: policy.effective_mode,
    final_body_sha256: message.final_body_sha256,
    confirmed_at: message.recipient_receipts?.[0]?.confirmed_at,
    confirmation_basis: 'exact_message_text_readback'
  };
  if (typeof record.confirmed_at !== 'string') return { status: 'UNKNOWN', reason: 'READBACK_TIME_MISSING' };
  try {
    fs.mkdirSync(directory, { recursive: true });
    if (fs.existsSync(filePath)) {
      const existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const same = Object.keys(record).every((key) => existing[key] === record[key]);
      return same ? { status: 'RECORDED' } : { status: 'CONFLICT' };
    }
    writeRecord(filePath, record);
    return { status: 'RECORDED' };
  } catch (error) {
    return { status: 'UNKNOWN', reason: typeof error?.code === 'string' ? error.code : 'INDEX_WRITE_FAILED' };
  }
}

function ingestEnvelope(envelope, options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || isoNow;
  const errors = validateEnvelope(envelope);
  if (errors.length) return { ok: false, code: 'ENVELOPE_REJECTED', errors };

  const originalBodySha256 = hash(envelope.body);
  const filePath = recordPath(dataRoot, envelope.message_id);
  let suffix;
  try { suffix = policySuffix(envelope.target.role, dataRoot); }
  catch (error) {
    return { ok: false, code: 'SYSTEM_INFO_READ_FAILED', error_code: error?.code || 'READ_FAILED', no_send: true };
  }
  const handoff = handoffTail(envelope, suffix);
  const systemInformation = suffix ? { ...suffix, ...(handoff ? { handoff } : {}) } :
    (handoff ? { kind: 'DISPATCHER_HANDOFF', schema_version: 1, handoff } : null);
  const tailText = [suffix?.text, handoff?.text].filter(Boolean).join('\n');
  const finalBody = envelope.body + (tailText ? '\n\n【系统信息】\n' + tailText : '\n\n【系统信息】 无');
  const record = {
    schema_version: 2,
    message_id: envelope.message_id,
    kind: envelope.kind,
    source: envelope.source,
    target: envelope.target,
    project_id: envelope.project_id || null,
    task_id: envelope.task_id || null,
    run_id: envelope.run_id || null,
    ...(envelope.reply_to_message_id ? { reply_to_message_id: envelope.reply_to_message_id } : {}),
    ...(envelope.controller_identity ? { controller_identity: canonicalControllerIdentity(envelope.controller_identity) } : {}),
    ...(envelope.origin_controller ? { origin_controller: canonicalControllerIdentity(envelope.origin_controller) } : {}),
    created_at: envelope.created_at || now(),
    received_at: now(),
    original_body: envelope.body,
    original_body_sha256: originalBodySha256,
    identity_sha256: identityDigest(envelope),
    system_information: systemInformation,
    receipt_levels: receiptLevels(),
    final_body: finalBody,
    final_body_sha256: hash(finalBody),
    delivery_state: 'ACCEPTED_LOCAL_NOT_SENT',
    recipient_received: false,
    recipient_processed: false,
    no_auto_send: true
  };
  // Every new project receipt uses the new contract, including when its
  // registry is unavailable or its controller is invalid. Never downgrade it.
  // The store only records intent; it does not perform external actions.
  if (require('./task-receipt-carrier.js').isProjectTaskReceipt(envelope))
    record.task_receipt_outbox = { schema_version: 1, state: 'PENDING', message_id: envelope.message_id };

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    return { ok: true, code: 'ACCEPTED_LOCAL_NOT_SENT', message_id: envelope.message_id,
      record_sha256: hash(JSON.stringify(record)), original_body_sha256: originalBodySha256,
      final_body_sha256: record.final_body_sha256, target: envelope.target, file_path: filePath };
  } catch (error) {
    if (error?.code === 'EEXIST') {
      let existing;
      try { existing = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { existing = null; }
      if (!existing) return { ok: false, code: 'MESSAGE_ID_RECORD_UNREADABLE_NO_RETRY', message_id: envelope.message_id };
      if (existing.message_id !== envelope.message_id || existing.original_body_sha256 !== originalBodySha256 ||
          existing.identity_sha256 !== identityDigest(envelope))
        return { ok: false, code: 'MESSAGE_ID_CONFLICT_NO_RETRY', message_id: envelope.message_id };
      return { ok: true, code: 'MESSAGE_ALREADY_ACCEPTED_NOT_SENT', message_id: envelope.message_id,
        delivery_state: existing.delivery_state };
    }
    return { ok: false, code: 'MESSAGE_RECORD_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED',
      message_id: envelope.message_id, no_send: true };
  }
}

function readMessage(messageId, options = {}) {
  if (typeof messageId !== 'string' || !UUID.test(messageId)) return { ok: false, code: 'MESSAGE_ID_INVALID' };
  const filePath = recordPath(options.dataRoot || DATA_ROOT, messageId);
  try {
    const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (![1, 2].includes(record.schema_version) || record.message_id !== messageId ||
        typeof record.original_body !== 'string' || typeof record.final_body !== 'string' ||
        hash(record.original_body) !== record.original_body_sha256 || hash(record.final_body) !== record.final_body_sha256)
      return { ok: false, code: 'MESSAGE_RECORD_INVALID_NO_RETRY' };
    if (record.schema_version === 1) record.identity_bound = false;
    else record.identity_bound = typeof record.identity_sha256 === 'string';
    return { ok: true, code: 'MESSAGE_READ', record };
  } catch (error) {
    return { ok: false, code: error?.code === 'ENOENT' ? 'MESSAGE_NOT_FOUND' : 'MESSAGE_RECORD_UNREADABLE' };
  }
}

function nativeThreadTarget(record) {
  return record?.schema_version === 2 && record.identity_bound === true &&
    ['sub_controller', 'dot'].includes(record.target?.role) && UUID.test(record.target?.id || '') &&
    record.identity_sha256 === identityDigest(record) &&
    typeof record.final_body === 'string' && hash(record.final_body) === record.final_body_sha256;
}

function recordNativeIngressReceipt(messageId, sourceThreadId, targetThreadId, recipientTurnId,
  sourceEventId, finalBodySha256, mode, priorTurnId, options = {}) {
  const evidenceIdValid = typeof sourceEventId === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(sourceEventId);
  const priorValid = priorTurnId === 'none' || UUID.test(priorTurnId || '');
  if (!UUID.test(messageId || '') || !UUID.test(sourceThreadId || '') || !UUID.test(targetThreadId || '') ||
      !UUID.test(recipientTurnId || '') || !evidenceIdValid || !/^[A-F0-9]{64}$/.test(finalBodySha256 || '') ||
      !['IDLE_NEW_TURN', 'ACTIVE_TURN'].includes(mode) || !priorValid ||
      (mode === 'IDLE_NEW_TURN' && priorTurnId === recipientTurnId))
    return { ok: false, code: 'NATIVE_INGRESS_RECEIPT_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current) || current.source?.role !== 'main_controller' || current.source.id !== sourceThreadId ||
      current.target?.role !== 'sub_controller' || current.target.id !== targetThreadId ||
      current.final_body_sha256 !== finalBodySha256)
    return { ok: false, code: 'NATIVE_INGRESS_RECEIPT_BINDING_MISMATCH_NO_WRITE' };
  const receipt = { source: 'CODEX_APP_READ_THREAD', source_event_id: sourceEventId,
    source_thread_id: sourceThreadId, target_thread_id: targetThreadId,
    recipient_turn_id: recipientTurnId, mode, prior_turn_id: priorTurnId,
    final_body_sha256: finalBodySha256, received_at: (options.now || isoNow)() };
  if (['NATIVE_INGRESS_RECEIVED', 'NATIVE_INGRESS_PROCESSED'].includes(current.delivery_state) &&
      current.recipient_receipts?.length === 1) {
    const existing = current.recipient_receipts[0];
    const same = existing.source === receipt.source && existing.source_event_id === sourceEventId &&
      existing.source_thread_id === sourceThreadId && existing.target_thread_id === targetThreadId &&
      existing.recipient_turn_id === recipientTurnId && existing.mode === mode &&
      existing.prior_turn_id === receipt.prior_turn_id && existing.final_body_sha256 === finalBodySha256;
    return same ?
      { ok: true, code: 'NATIVE_INGRESS_RECEIPT_ALREADY_RECORDED', message_id: messageId,
        recipient_received: true, recipient_processed: current.recipient_processed === true } :
      { ok: false, code: 'NATIVE_INGRESS_RECEIPT_CONFLICT_NO_WRITE' };
  }
  if (current.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' || current.recipient_receipts?.length)
    return { ok: false, code: 'NATIVE_INGRESS_RECEIPT_STATE_MISMATCH_NO_WRITE' };
  const lock = filePath + '.native-ingress.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_INGRESS_RECEIPT_LOCKED_NO_WRITE' :
      'NATIVE_INGRESS_RECEIPT_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' ||
        latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== finalBodySha256 || latest.record.recipient_receipts?.length)
      return { ok: false, code: 'NATIVE_INGRESS_RECEIPT_STATE_CHANGED_NO_WRITE' };
    const levels = { ...(latest.record.receipt_levels || receiptLevels()),
      ...(mode === 'IDLE_NEW_TURN' ? { L1_NEW_TURN: true } : {}), L3_EXACT_READBACK: true };
    writeRecord(filePath, { ...latest.record, delivery_state: 'NATIVE_INGRESS_RECEIVED', receipt_levels: levels,
      recipient_received: true, recipient_processed: false, recipient_receipts: [receipt] });
    return { ok: true, code: 'NATIVE_INGRESS_RECEIVED', message_id: messageId,
      source_event_id: sourceEventId, recipient_turn_id: recipientTurnId,
      mode, receipt_levels: levels, recipient_received: true, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_INGRESS_RECEIPT_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordNativeIngressProcessed(messageId, recipientTurnId, processorTurnId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(recipientTurnId || '') ||
      !UUID.test(processorTurnId || '') || processorTurnId !== recipientTurnId)
    return { ok: false, code: 'NATIVE_INGRESS_PROCESS_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (current.delivery_state === 'NATIVE_INGRESS_PROCESSED' &&
      current.native_ingress_processing?.processor_turn_id === processorTurnId)
    return { ok: true, code: 'NATIVE_INGRESS_PROCESS_ALREADY_RECORDED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  if (current.delivery_state !== 'NATIVE_INGRESS_RECEIVED' || current.recipient_received !== true ||
      current.recipient_processed !== false || current.recipient_receipts?.[0]?.recipient_turn_id !== recipientTurnId)
    return { ok: false, code: 'NATIVE_INGRESS_PROCESS_BINDING_MISMATCH_NO_WRITE' };
  const lock = filePath + '.native-ingress.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_INGRESS_PROCESS_LOCKED_NO_WRITE' :
      'NATIVE_INGRESS_PROCESS_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'NATIVE_INGRESS_RECEIVED' ||
        latest.record.recipient_receipts?.[0]?.recipient_turn_id !== recipientTurnId ||
        latest.record.identity_sha256 !== current.identity_sha256)
      return { ok: false, code: 'NATIVE_INGRESS_PROCESS_STATE_CHANGED_NO_WRITE' };
    writeRecord(filePath, { ...latest.record, delivery_state: 'NATIVE_INGRESS_PROCESSED',
      recipient_received: true, recipient_processed: true,
      native_ingress_processing: { processor_turn_id: processorTurnId,
        processed_at: (options.now || isoNow)(), evidence: 'recipient_turn_started_work' } });
    return { ok: true, code: 'NATIVE_INGRESS_PROCESSED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  } catch (error) {
    return { ok: false, code: 'NATIVE_INGRESS_PROCESS_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function beginNativeSend(messageId, options = {}) {
  if (typeof messageId !== 'string' || !UUID.test(messageId)) return { ok: false, code: 'MESSAGE_ID_INVALID' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  if (!nativeThreadTarget(loaded.record)) return { ok: false, code: 'NATIVE_SEND_TARGET_INVALID_NO_WRITE' };
  const unsentStates = new Set(['ACCEPTED_LOCAL_NOT_SENT', 'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND',
    'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND', 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND']);
  if (!unsentStates.has(loaded.record.delivery_state))
    return { ok: false, code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY', message_id: messageId,
      delivery_state: loaded.record.delivery_state };
  const observations = loaded.record.native_target_observations || [];
  const latestObservation = observations[observations.length - 1];
  if (!latestObservation || latestObservation.thread_id !== loaded.record.target.id || latestObservation.status !== 'IDLE')
    return { ok: false, code: latestObservation?.status === 'ACTIVE' ? 'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND' :
      'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND', message_id: messageId, send_started: false };
  const sendNow = new Date((options.now || isoNow)()).getTime();
  const observedAt = new Date(latestObservation.observed_at).getTime();
  if (!Number.isFinite(sendNow) || !Number.isFinite(observedAt) || sendNow < observedAt || sendNow - observedAt > 60_000)
    return { ok: false, code: 'NATIVE_TARGET_IDLE_OBSERVATION_STALE_NO_SEND', message_id: messageId,
      send_started: false };

  const lock = filePath + '.native-send.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_SEND_LOCKED_NO_WRITE' : 'NATIVE_SEND_LOCK_FAILED_NO_WRITE',
      message_id: messageId };
  }
  try {
    const current = readMessage(messageId, { dataRoot });
    if (!current.ok || !unsentStates.has(current.record.delivery_state) ||
        current.record.identity_sha256 !== loaded.record.identity_sha256 ||
        current.record.final_body_sha256 !== loaded.record.final_body_sha256 ||
        !nativeThreadTarget(current.record))
      return { ok: false, code: 'NATIVE_SEND_STATE_CHANGED_NO_WRITE', message_id: messageId };
    const latest = (current.record.native_target_observations || []).at(-1);
    if (!latest || latest.evidence_id !== latestObservation.evidence_id || latest.status !== 'IDLE' ||
        latest.thread_id !== current.record.target.id || latest.observed_at !== latestObservation.observed_at)
      return { ok: false, code: 'NATIVE_TARGET_OBSERVATION_CHANGED_NO_SEND', message_id: messageId };
    const intent = { ...current.record, delivery_state: 'NATIVE_SEND_INTENT', no_retry: true,
      send_intent_at: (options.now || isoNow)(), send_adapter: 'CODEX_APP_TOOL',
      native_transport: { adapter: 'CODEX_APP_TOOL', target_thread_id: current.record.target.id,
        final_body_sha256: current.record.final_body_sha256,
        idle_observation: { evidence_id: latest.evidence_id, observed_at: latest.observed_at,
          prior_turn_id: latest.last_turn_id } } };
    writeRecord(filePath, intent);
    return { ok: true, code: 'NATIVE_SEND_INTENT_PREPARED', message_id: messageId,
      target_thread_id: intent.target.id, final_body: intent.final_body,
      final_body_sha256: intent.final_body_sha256, recipient_received: false, recipient_processed: false,
      no_retry: true };
  } catch (error) {
    return { ok: false, code: 'NATIVE_SEND_INTENT_WRITE_FAILED_NO_SEND', error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordNativeSendAccepted(messageId, threadId, turnId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(threadId || '') || !UUID.test(turnId || ''))
    return { ok: false, code: 'NATIVE_SEND_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current)) return { ok: false, code: 'NATIVE_SEND_TARGET_INVALID_NO_WRITE' };
  if (current.delivery_state === 'NATIVE_SEND_ACCEPTED_UNVERIFIED' &&
      current.native_transport?.target_thread_id === threadId && current.native_transport?.sender_turn_id === turnId)
    return { ok: true, code: 'NATIVE_SEND_ACCEPTANCE_ALREADY_RECORDED', message_id: messageId,
      recipient_received: current.receipt_levels?.L1_NEW_TURN === true, recipient_processed: false,
      receipt_levels: current.receipt_levels || receiptLevels() };
  if (!nativeThreadTarget(current) || current.delivery_state !== 'NATIVE_SEND_INTENT' || current.no_retry !== true ||
      current.send_adapter !== 'CODEX_APP_TOOL' || current.target?.id !== threadId ||
      current.native_transport?.target_thread_id !== threadId ||
      current.native_transport?.final_body_sha256 !== current.final_body_sha256)
    return { ok: false, code: current.delivery_state === 'SEND_OUTCOME_UNKNOWN_NO_RETRY' ?
      'NATIVE_SEND_OUTCOME_ALREADY_FINAL_NO_WRITE' : 'NATIVE_SEND_BINDING_MISMATCH_NO_WRITE' };
  if (current.native_transport.idle_observation?.prior_turn_id !== 'none' &&
      current.native_transport.idle_observation?.prior_turn_id === turnId)
    return { ok: false, code: 'NATIVE_SEND_DID_NOT_CREATE_NEW_TURN_NO_WRITE' };
  const lock = filePath + '.native-send.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_SEND_LOCKED_NO_WRITE' : 'NATIVE_SEND_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || !nativeThreadTarget(latest.record) || latest.record.delivery_state !== 'NATIVE_SEND_INTENT' ||
        latest.record.native_transport?.target_thread_id !== threadId ||
        latest.record.native_transport?.final_body_sha256 !== latest.record.final_body_sha256 ||
        (latest.record.native_transport.idle_observation?.prior_turn_id !== 'none' &&
          latest.record.native_transport.idle_observation?.prior_turn_id === turnId))
      return { ok: false, code: 'NATIVE_SEND_STATE_CHANGED_NO_WRITE' };
    const sent = { ...latest.record, delivery_state: 'NATIVE_SEND_ACCEPTED_UNVERIFIED',
      native_transport: { ...latest.record.native_transport, sender_turn_id: turnId,
        sender_accepted_at: (options.now || isoNow)(), new_turn_confirmed: true,
        prior_turn_id: latest.record.native_transport.idle_observation.prior_turn_id },
      receipt_levels: { ...(latest.record.receipt_levels || receiptLevels()),
        L0_TOOL_ACCEPTED: true, L1_NEW_TURN: true },
      recipient_received: true, recipient_processed: false };
    writeRecord(filePath, sent);
    return { ok: true, code: 'NATIVE_SEND_ACCEPTED_UNVERIFIED', message_id: messageId,
      sender_turn_id: turnId, recipient_received: true, recipient_processed: false,
      receipt_levels: { L0_TOOL_ACCEPTED: true, L1_NEW_TURN: true,
        L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false } };
  } catch (error) {
    return { ok: false, code: 'NATIVE_SEND_ACCEPTANCE_WRITE_FAILED_NO_RETRY', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordNativeHandoffAck(messageId, threadId, turnId, ackText, sourceEventId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(threadId || '') || !UUID.test(turnId || '') ||
      typeof ackText !== 'string' || typeof sourceEventId !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,160}$/.test(sourceEventId))
    return { ok: false, code: 'NATIVE_HANDOFF_ACK_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  const handoff = current.system_information?.handoff;
  const expected = handoff && `DISPATCHER_ACK message_id=${messageId} task_id=${current.task_id} rule_version=${handoff.rule_version}`;
  if (!nativeThreadTarget(current) || current.target?.role !== 'sub_controller' || current.target.id !== threadId ||
      !['task_handoff', 'task_receipt'].includes(current.kind) || !current.task_id ||
      handoff?.message_id !== messageId ||
      handoff?.task_id !== current.task_id || handoff.rule_version !== DISPATCHER_RULE_VERSION ||
      !current.final_body.includes(expected) ||
      current.native_transport?.sender_turn_id !== turnId || current.native_transport?.new_turn_confirmed !== true ||
      !current.receipt_levels?.L1_NEW_TURN)
    return { ok: false, code: 'NATIVE_HANDOFF_ACK_BINDING_MISMATCH_NO_WRITE' };
  if (ackText !== expected) return { ok: false, code: 'NATIVE_HANDOFF_ACK_CONTENT_MISMATCH_NO_WRITE' };
  const existing = current.handoff_ack;
  if (existing) {
    const same = existing.source_event_id === sourceEventId && existing.turn_id === turnId && existing.ack_text === ackText;
    return same ? { ok: true, code: 'NATIVE_HANDOFF_ACK_ALREADY_RECORDED', message_id: messageId,
      recipient_received: true, recipient_processed: false, receipt_level: 'L2_ANCHORED_ACK' } :
      { ok: false, code: 'NATIVE_HANDOFF_ACK_CONFLICT_NO_WRITE' };
  }
  const lock = filePath + '.native-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_HANDOFF_ACK_LOCKED_NO_WRITE' :
    'NATIVE_HANDOFF_ACK_LOCK_FAILED_NO_WRITE' }; }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.identity_sha256 !== current.identity_sha256 || latest.record.handoff_ack ||
        latest.record.target?.id !== threadId || latest.record.native_transport?.sender_turn_id !== turnId ||
        latest.record.system_information?.handoff?.rule_version !== handoff.rule_version ||
        latest.record.receipt_levels?.L1_NEW_TURN !== true)
      return { ok: false, code: 'NATIVE_HANDOFF_ACK_STATE_CHANGED_NO_WRITE' };
    const ack = { source: 'CODEX_APP_READ_THREAD', source_event_id: sourceEventId,
      thread_id: threadId, turn_id: turnId, message_id: messageId, task_id: current.task_id,
      rule_version: handoff.rule_version, ack_text: ackText,
      ack_sha256: hash(ackText), confirmation_basis: 'exact_fixed_ack_observed_in_recipient_turn',
      recorded_at: (options.now || isoNow)() };
    writeRecord(filePath, { ...latest.record, handoff_ack: ack,
      receipt_levels: { ...(latest.record.receipt_levels || receiptLevels()), L2_ANCHORED_ACK: true },
      recipient_received: true, recipient_processed: false });
    return { ok: true, code: 'NATIVE_HANDOFF_ACK_RECORDED', message_id: messageId,
      task_id: current.task_id, turn_id: turnId, rule_version: handoff.rule_version,
      receipt_level: 'L2_ANCHORED_ACK', recipient_received: true, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_HANDOFF_ACK_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordNativeSendUnknown(messageId, errorCode, options = {}) {
  if (!UUID.test(messageId || '') || typeof errorCode !== 'string' || !/^[A-Z][A-Z0-9_]{2,79}$/.test(errorCode))
    return { ok: false, code: 'NATIVE_SEND_UNKNOWN_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  if (!nativeThreadTarget(loaded.record) || loaded.record.delivery_state !== 'NATIVE_SEND_INTENT' ||
      loaded.record.no_retry !== true ||
      loaded.record.send_adapter !== 'CODEX_APP_TOOL')
    return { ok: false, code: 'NATIVE_SEND_UNKNOWN_STATE_MISMATCH_NO_WRITE' };
  const lock = filePath + '.native-send.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_SEND_LOCKED_NO_WRITE' : 'NATIVE_SEND_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || !nativeThreadTarget(latest.record) || latest.record.delivery_state !== 'NATIVE_SEND_INTENT' ||
        latest.record.native_transport?.final_body_sha256 !== latest.record.final_body_sha256)
      return { ok: false, code: 'NATIVE_SEND_STATE_CHANGED_NO_WRITE' };
    writeRecord(filePath, { ...latest.record, delivery_state: 'SEND_OUTCOME_UNKNOWN_NO_RETRY',
      native_transport: { ...latest.record.native_transport, outcome: 'UNKNOWN', error_code: errorCode,
        outcome_recorded_at: (options.now || isoNow)() }, recipient_received: false, recipient_processed: false });
    return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', message_id: messageId, error_code: errorCode,
      recipient_received: false, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_SEND_UNKNOWN_WRITE_FAILED_NO_RETRY', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordNativeRecipientReadback(messageId, threadId, turnId, recipientMessageId,
  finalBodySha256, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(threadId || '') || !UUID.test(turnId || '') ||
      typeof recipientMessageId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(recipientMessageId) ||
      !/^[A-F0-9]{64}$/.test(finalBodySha256 || ''))
    return { ok: false, code: 'NATIVE_RECIPIENT_RECEIPT_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current)) return { ok: false, code: 'NATIVE_RECIPIENT_TARGET_INVALID_NO_WRITE' };
  const existing = current.recipient_receipts?.find(x => x?.source === 'CODEX_APP_READ_THREAD');
  if (current.delivery_state === 'NATIVE_RECIPIENT_READBACK_CONFIRMED' && existing &&
      existing.thread_id === threadId && existing.turn_id === turnId &&
      existing.recipient_message_id === recipientMessageId && existing.final_body_sha256 === finalBodySha256)
    return { ok: true, code: 'NATIVE_RECIPIENT_READBACK_ALREADY_CONFIRMED', message_id: messageId,
      recipient_received: true, recipient_processed: false,
      policy_consumption: recordPolicyConsumption(dataRoot, current) };
  if (!nativeThreadTarget(current) || current.delivery_state !== 'NATIVE_SEND_ACCEPTED_UNVERIFIED' ||
      current.target?.id !== threadId ||
      current.native_transport?.sender_turn_id !== turnId ||
      current.native_transport?.target_thread_id !== threadId || current.final_body_sha256 !== finalBodySha256)
    return { ok: false, code: current.final_body_sha256 !== finalBodySha256 ?
      'NATIVE_RECIPIENT_BODY_MISMATCH_NO_WRITE' : 'NATIVE_RECIPIENT_BINDING_MISMATCH_NO_WRITE' };
  if (current.recipient_receipts?.length)
    return { ok: false, code: 'NATIVE_RECIPIENT_RECEIPT_CONFLICT_NO_WRITE' };
  if (current.native_transport.idle_observation?.prior_turn_id !== 'none' &&
      current.native_transport.idle_observation?.prior_turn_id === turnId)
    return { ok: false, code: 'NATIVE_RECIPIENT_TURN_NOT_NEW_NO_WRITE' };
  const lock = filePath + '.native-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_RECIPIENT_RECEIPT_LOCKED_NO_WRITE' :
      'NATIVE_RECIPIENT_RECEIPT_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || !nativeThreadTarget(latest.record) ||
        latest.record.delivery_state !== 'NATIVE_SEND_ACCEPTED_UNVERIFIED' ||
        latest.record.native_transport?.sender_turn_id !== turnId || latest.record.target?.id !== threadId ||
        latest.record.final_body_sha256 !== finalBodySha256 || latest.record.recipient_receipts?.length)
      return { ok: false, code: 'NATIVE_RECIPIENT_STATE_CHANGED_NO_WRITE' };
    if (latest.record.native_transport.idle_observation?.prior_turn_id !== 'none' &&
        latest.record.native_transport.idle_observation?.prior_turn_id === turnId)
      return { ok: false, code: 'NATIVE_RECIPIENT_TURN_NOT_NEW_NO_WRITE' };
    const receiptId = hash(`${messageId}|${threadId}|${turnId}|${recipientMessageId}|${finalBodySha256}|CODEX_APP_READ_THREAD`);
    const receipt = { receipt_id: receiptId, source: 'CODEX_APP_READ_THREAD', thread_id: threadId,
      turn_id: turnId, recipient_message_id: recipientMessageId, final_body_sha256: finalBodySha256,
      confirmed_at: (options.now || isoNow)(), confirmation_basis: 'exact_message_text_readback' };
    writeRecord(filePath, { ...latest.record, delivery_state: 'NATIVE_RECIPIENT_READBACK_CONFIRMED',
      receipt_levels: { ...(latest.record.receipt_levels || receiptLevels()), L3_EXACT_READBACK: true },
      recipient_received: true, recipient_processed: false, recipient_receipts: [receipt] });
    const policyConsumption = recordPolicyConsumption(dataRoot, {
      ...latest.record, recipient_receipts: [receipt]
    });
    return { ok: true, code: 'NATIVE_RECIPIENT_READBACK_CONFIRMED', message_id: messageId,
      receipt_id: receiptId, recipient_received: true, recipient_processed: false,
      receipt_level: 'L3_EXACT_READBACK', policy_consumption: policyConsumption };
  } catch (error) {
    return { ok: false, code: 'NATIVE_RECIPIENT_RECEIPT_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function isProductionDataRoot(dataRoot) {
  const actual = path.resolve(dataRoot);
  const production = path.resolve(DATA_ROOT);
  return process.platform === 'win32' ? actual.toLowerCase() === production.toLowerCase() : actual === production;
}

function executeCodexQueue(dataRoot, filePath, current, adapterName, options = {}) {
  const now = options.now || isoNow;
  const lock = filePath + '.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'MESSAGE_QUEUE_LOCKED_NO_SEND' : 'MESSAGE_QUEUE_LOCK_FAILED_NO_SEND',
      message_id: current.message_id };
  }
  try {
    const latest = readMessage(current.message_id, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' ||
        latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== current.final_body_sha256)
      return { ok: false, code: 'MESSAGE_STATE_CHANGED_NO_SEND', message_id: current.message_id };
    const intent = { ...latest.record, delivery_state: 'SEND_INTENT', no_retry: true,
      send_intent_at: now(), send_adapter: adapterName,
      recipient_received: false, recipient_processed: false };
    writeRecord(filePath, intent);
  } catch (error) {
    return { ok: false, code: 'SEND_INTENT_WRITE_FAILED_NO_SEND', error_code: error?.code || 'WRITE_FAILED',
      message_id: current.message_id };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }

  let result;
  try {
    const run = options.runQueue || require('node:child_process').spawnSync;
    result = run(options.codexPath || 'codex', ['queue', '--thread', current.target.id,
      '--message', current.final_body, '--resume'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  } catch (error) { result = { error, status: null, stdout: '', stderr: '' }; }
  const code = result?.status === 0 && !result?.error ? 'QUEUE_ACCEPTED_UNVERIFIED' : 'SEND_OUTCOME_UNKNOWN_NO_RETRY';
  const rawDiagnostic = result?.error?.message || result?.stderr || result?.stdout || '';
  const diagnostic = safeDiagnostic(rawDiagnostic);
  const detectedCode = String(result?.error?.code || diagnostic.match(/\b[A-Z][A-Z0-9_]{2,79}\b/)?.[0] ||
    (result?.status === 0 ? '' : 'CODEX_QUEUE_NONZERO')).slice(0, 80) || null;
  const resumeWarning = /failed resume|resume failed/i.test(String(result?.stderr || '') + String(result?.stdout || ''));
  let final;
  try {
    const latest = readMessage(current.message_id, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'SEND_INTENT')
      return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', message_id: current.message_id };
    final = { ...latest.record, delivery_state: code, send_finished_at: now(),
      send_exit_code: Number.isInteger(result?.status) ? result.status : null,
      send_error_code: code === 'QUEUE_ACCEPTED_UNVERIFIED' ? null : detectedCode,
      send_error_summary: code === 'QUEUE_ACCEPTED_UNVERIFIED' ? null : diagnostic || 'NO_DIAGNOSTIC_OUTPUT',
      resume_warning: resumeWarning,
      recipient_received: false, recipient_processed: false };
    writeRecord(filePath, final);
  } catch (error) {
    return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', error_code: error?.code || 'RECORD_UPDATE_FAILED',
      message_id: current.message_id };
  }
  return { ok: code === 'QUEUE_ACCEPTED_UNVERIFIED', code, message_id: current.message_id,
    thread_id: current.target.id, send_adapter: adapterName, exit_code: final.send_exit_code,
    resume_warning: final.resume_warning, recipient_received: false, recipient_processed: false,
    no_retry: true };
}

function queueMarker(messageId, options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (current.schema_version !== 2 || !current.identity_bound)
    return { ok: false, code: 'MESSAGE_IDENTITY_UNBOUND_NO_SEND', message_id: messageId };
  if (current.target?.role !== 'sub_controller' || !UUID.test(current.target?.id || '') ||
      !/^DISPATCHER_PROBE:[A-Z0-9_-]{8,80}$/.test(current.original_body))
    return { ok: false, code: 'MARKER_ONLY_ADAPTER_REQUIRES_EXACT_THREAD', message_id: messageId };
  if (current.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT')
    return { ok: false, code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY', message_id: messageId,
      delivery_state: current.delivery_state };
  return executeCodexQueue(dataRoot, filePath, current, 'CODEX_QUEUE_MARKER_ONLY', options);
}

function queueAgyContinuation(messageId, options = {}) {
  if (typeof messageId !== 'string' || !UUID.test(messageId)) return { ok: false, code: 'MESSAGE_ID_INVALID' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current) || current.target?.role !== 'sub_controller')
    return { ok: false, code: 'AGY_CONTINUATION_TARGET_INVALID_NO_SEND', message_id: messageId };
  if (current.controller_identity &&
      (current.controller_identity.client_kind !== 'codex' ||
       current.controller_identity.session_id !== current.target.id))
    return { ok: false, code: 'AGY_CONTINUATION_CLIENT_MISMATCH_NO_SEND', message_id: messageId, no_retry: true };
  let details;
  try { details = JSON.parse(current.original_body); } catch { details = null; }
  const route = agyOriginalControllerRoute(current, details);
  const wakeTarget = details?.wake_target;
  const wakeTargetValid = wakeTarget === undefined || (wakeTarget && typeof wakeTarget === 'object' &&
    !Array.isArray(wakeTarget) &&
    wakeTarget.mismatch !== true &&
    wakeTarget.select_or_click_wrong_thread !== true &&
    wakeTarget.expected_thread_id === route?.target_thread_id &&
    (wakeTarget.conversation_id ?? null) === (route?.conversation_id ?? null) &&
    wakeTarget.local_invocation_id === route?.local_invocation_id &&
    (wakeTarget.expected_workspace === undefined ||
      (typeof wakeTarget.expected_workspace === 'string' &&
       hash(wakeTarget.expected_workspace.toLowerCase()) === route?.workspace_sha256)));
  if (!route || route.project_id !== current.project_id || route.task_id !== current.task_id ||
      route.target_thread_id !== current.target.id || !wakeTargetValid)
    return { ok: false, code: 'AGY_CONTINUATION_IDENTITY_INVALID_NO_SEND', message_id: messageId };
  if (current.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT')
    return { ok: false, code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY', message_id: messageId,
      delivery_state: current.delivery_state, recipient_received: current.recipient_received === true,
      recipient_processed: current.recipient_processed === true };
  if (options.offlineBlock === true ||
      (options.offlineBlock !== false && process.env.CONTROLLER_LOOP_WAKE_OFFLINE === '1')) {
    try {
      const observation = { observed_at: (options.now || isoNow)(), stage: 'CODEX_QUEUE_NO_SEND',
        code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND' };
      const updated = { ...current,
        transport_observations: [...(current.transport_observations || []), observation].slice(-10) };
      delete updated.identity_bound;
      writeRecord(filePath, updated);
    } catch {}
    return { ok: false, code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND', stage: 'CODEX_QUEUE_NO_SEND',
      message_id: messageId, thread_id: current.target.id, delivery_state: current.delivery_state,
      recipient_received: false, recipient_processed: false, no_retry: true };
  }
  if (!isProductionDataRoot(dataRoot) && typeof options.runQueue !== 'function') {
    return { ok: false, code: 'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND',
      message_id: messageId, thread_id: current.target.id, delivery_state: current.delivery_state,
      recipient_received: false, recipient_processed: false, no_retry: true };
  }
  return executeCodexQueue(dataRoot, filePath, current, 'CODEX_QUEUE_ORIGINAL_CONTROLLER', options);
}

function recordQueueContinuationReadback(messageId, threadId, recipientTurnId, sourceEventId,
  finalBodySha256, priorTurnId, options = {}) {
  const evidenceIdValid = typeof sourceEventId === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(sourceEventId);
  const priorValid = priorTurnId === 'none' || UUID.test(priorTurnId || '');
  if (!UUID.test(messageId || '') || !UUID.test(threadId || '') || !UUID.test(recipientTurnId || '') ||
      !evidenceIdValid || !/^[A-F0-9]{64}$/.test(finalBodySha256 || '') || !priorValid)
    return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current) || current.target?.role !== 'sub_controller' ||
      current.target.id !== threadId || current.send_adapter !== 'CODEX_QUEUE_ORIGINAL_CONTROLLER')
    return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_BINDING_MISMATCH_NO_WRITE' };
  if (current.final_body_sha256 !== finalBodySha256)
    return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_BODY_MISMATCH_NO_WRITE' };
  const newTurnObserved = priorTurnId !== 'none' && priorTurnId !== recipientTurnId;
  const receipt = { source: 'CODEX_APP_READ_THREAD', source_event_id: sourceEventId,
    target_thread_id: threadId, recipient_turn_id: recipientTurnId,
    prior_turn_id: priorTurnId, new_turn_observed: newTurnObserved,
    final_body_sha256: finalBodySha256, confirmation_basis: 'exact_message_text_readback',
    received_at: (options.now || isoNow)() };
  if (['NATIVE_RECIPIENT_READBACK_CONFIRMED', 'NATIVE_INGRESS_PROCESSED'].includes(current.delivery_state) &&
      current.recipient_receipts?.length === 1) {
    const existing = current.recipient_receipts[0];
    const same = existing.source === receipt.source && existing.source_event_id === sourceEventId &&
      existing.target_thread_id === threadId && existing.recipient_turn_id === recipientTurnId &&
      existing.prior_turn_id === priorTurnId && existing.final_body_sha256 === finalBodySha256;
    return same ? { ok: true, code: 'QUEUE_CONTINUATION_READBACK_ALREADY_RECORDED', message_id: messageId,
      recipient_received: true, recipient_processed: current.recipient_processed === true } :
      { ok: false, code: 'QUEUE_CONTINUATION_READBACK_CONFLICT_NO_WRITE' };
  }
  if (current.delivery_state !== 'QUEUE_ACCEPTED_UNVERIFIED' || current.recipient_receipts?.length)
    return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_STATE_MISMATCH_NO_WRITE' };
  const lock = filePath + '.native-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'QUEUE_CONTINUATION_READBACK_LOCKED_NO_WRITE' :
      'QUEUE_CONTINUATION_READBACK_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'QUEUE_ACCEPTED_UNVERIFIED' ||
        latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== finalBodySha256 || latest.record.recipient_receipts?.length)
      return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_STATE_CHANGED_NO_WRITE' };
    const levels = { ...(latest.record.receipt_levels || receiptLevels()),
      ...(newTurnObserved ? { L1_NEW_TURN: true } : {}), L3_EXACT_READBACK: true };
    const toWrite = { ...latest.record, delivery_state: 'NATIVE_RECIPIENT_READBACK_CONFIRMED',
      receipt_levels: levels, recipient_received: true, recipient_processed: false,
      recipient_receipts: [receipt] };
    delete toWrite.identity_bound;
    writeRecord(filePath, toWrite);
    return { ok: true, code: 'NATIVE_RECIPIENT_READBACK_CONFIRMED', message_id: messageId,
      target_thread_id: threadId, recipient_turn_id: recipientTurnId,
      receipt_levels: levels, recipient_received: true, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'QUEUE_CONTINUATION_READBACK_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordQueueContinuationProcessed(messageId, recipientTurnId, processorTurnId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(recipientTurnId || '') ||
      !UUID.test(processorTurnId || '') || processorTurnId !== recipientTurnId)
    return { ok: false, code: 'QUEUE_CONTINUATION_PROCESS_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (current.send_adapter !== 'CODEX_QUEUE_ORIGINAL_CONTROLLER')
    return { ok: false, code: 'QUEUE_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE' };
  if (current.delivery_state === 'NATIVE_INGRESS_PROCESSED' &&
      current.native_ingress_processing?.processor_turn_id === processorTurnId)
    return { ok: true, code: 'QUEUE_CONTINUATION_PROCESS_ALREADY_RECORDED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  if (current.delivery_state !== 'NATIVE_RECIPIENT_READBACK_CONFIRMED' || current.recipient_received !== true ||
      current.recipient_processed !== false || current.recipient_receipts?.[0]?.recipient_turn_id !== recipientTurnId)
    return { ok: false, code: 'QUEUE_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE' };
  const lock = filePath + '.native-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'QUEUE_CONTINUATION_PROCESS_LOCKED_NO_WRITE' :
      'QUEUE_CONTINUATION_PROCESS_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'NATIVE_RECIPIENT_READBACK_CONFIRMED' ||
        latest.record.recipient_receipts?.[0]?.recipient_turn_id !== recipientTurnId ||
        latest.record.identity_sha256 !== current.identity_sha256)
      return { ok: false, code: 'QUEUE_CONTINUATION_PROCESS_STATE_CHANGED_NO_WRITE' };
    const toWrite = { ...latest.record, delivery_state: 'NATIVE_INGRESS_PROCESSED',
      recipient_received: true, recipient_processed: true,
      native_ingress_processing: { processor_turn_id: processorTurnId,
        processed_at: (options.now || isoNow)(), evidence: 'recipient_turn_started_work' } };
    delete toWrite.identity_bound;
    writeRecord(filePath, toWrite);
    return { ok: true, code: 'NATIVE_INGRESS_PROCESSED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  } catch (error) {
    return { ok: false, code: 'QUEUE_CONTINUATION_PROCESS_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function controllerControlPath(dataRoot, logicalControllerId) {
  if (typeof logicalControllerId !== 'string' || !LOGICAL_ID_RE.test(logicalControllerId)) {
    throw Error('CONTROLLER_LOGICAL_ID_INVALID');
  }
  const safeSlug = logicalControllerId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  const digest = hash(logicalControllerId).slice(0, 12).toLowerCase();
  return path.join(dataRoot, 'dispatcher', 'controller-control', `${safeSlug}__${digest}.json`);
}

function readControllerControlState(logicalControllerId, options = {}) {
  if (typeof logicalControllerId !== 'string' || !LOGICAL_ID_RE.test(logicalControllerId)) {
    return { ok: false, code: 'CONTROLLER_LOGICAL_ID_INVALID' };
  }
  const filePath = controllerControlPath(options.dataRoot || DATA_ROOT, logicalControllerId);
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512 * 1024) {
      return { ok: false, code: 'CONTROLLER_CONTROL_RECORD_UNSAFE' };
    }
    const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const checked = validateHandoverRecord(record, { now: options.now || isoNow, maxReceiverAgeMs: Number.MAX_SAFE_INTEGER });
    if (!checked.ok) return { ok: false, code: checked.code };
    return { ok: true, code: 'CONTROLLER_CONTROL_READ', record, file_path: filePath };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: true, code: 'CONTROLLER_CONTROL_NOT_INITIALIZED', record: null, file_path: filePath };
    }
    return { ok: false, code: 'CONTROLLER_CONTROL_UNREADABLE' };
  }
}

function receiverProofMatches(a, b) {
  if (!a || typeof a !== 'object' || Array.isArray(a) ||
      !b || typeof b !== 'object' || Array.isArray(b)) return false;
  const parseMs = (v) => {
    if (typeof v !== 'string' || !v.trim()) return null;
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
  };
  const aMs = parseMs(a.observed_at);
  const bMs = parseMs(b.observed_at);
  if (aMs === null || bMs === null || aMs !== bMs) return false;
  const trimStr = (v) => (typeof v === 'string' ? v.trim() : null);
  return a.verified === b.verified &&
    trimStr(a.source) === trimStr(b.source) &&
    a.logical_controller_id === b.logical_controller_id &&
    a.client_kind === b.client_kind &&
    a.session_id === b.session_id &&
    (a.evidence_sha256 ?? null) === (b.evidence_sha256 ?? null) &&
    (a.idle === false) === (b.idle === false) &&
    (a.quiescent === false) === (b.quiescent === false);
}

function commitControlTransition(kind, record, options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || isoNow;
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      typeof record.logical_controller_id !== 'string' || !LOGICAL_ID_RE.test(record.logical_controller_id)) {
    return { ok: false, code: 'HANDOVER_RECORD_SCHEMA_INVALID', no_retry: true };
  }
  const quotaInput = options.quotaInput;
  if (!quotaInput || typeof quotaInput !== 'object' || Array.isArray(quotaInput)) {
    return { ok: false, code: 'CONTROLLER_QUOTA_AUTHORIZATION_REQUIRED_NO_SWITCH', no_retry: true };
  }
  if (kind === 'RETURN') {
    if (record.boundary_kind !== 'RESET_VERIFIED_RETURN' ||
        record.control_plane?.state !== 'RETURN_COMMITTED' ||
        record.reset_verified !== true) {
      return { ok: false, code: 'RETURN_REQUIRES_VERIFIED_RESET', no_retry: true };
    }
  } else {
    if (record.control_plane?.state !== 'HANDOVER_COMMITTED' ||
        record.boundary_kind === 'RESET_VERIFIED_RETURN' ||
        record.reset_verified === true) {
      return { ok: false, code: 'HANDOVER_COMMIT_STATE_REQUIRED', no_retry: true };
    }
  }
  const expectedAction = kind === 'RETURN' ? 'EVALUATE_RETURN_TO_ORIGIN' : 'EVALUATE_HANDOVER';
  if (quotaInput.action !== undefined && quotaInput.action !== expectedAction) {
    return { ok: false, code: 'QUOTA_INPUT_ACTION_MISMATCH_NO_SWITCH', no_retry: true };
  }
  if (quotaInput.currentController !== undefined &&
      !controllerIdentityEqual(quotaInput.currentController, record.from_controller)) {
    return { ok: false, code: 'QUOTA_INPUT_SOURCE_MISMATCH_NO_SWITCH', no_retry: true };
  }
  if (quotaInput.originController !== undefined &&
      !controllerIdentityEqual(quotaInput.originController, record.origin_controller)) {
    return { ok: false, code: 'QUOTA_INPUT_ORIGIN_MISMATCH_NO_SWITCH', no_retry: true };
  }
  if (quotaInput.targetController !== undefined &&
      !controllerIdentityEqual(quotaInput.targetController, record.to_controller)) {
    return { ok: false, code: 'QUOTA_INPUT_TARGET_MISMATCH_NO_SWITCH', no_retry: true };
  }
  if (quotaInput.receiverProof !== undefined &&
      !receiverProofMatches(quotaInput.receiverProof, record.receiver_proof)) {
    return { ok: false, code: 'QUOTA_INPUT_RECEIVER_MISMATCH_NO_SWITCH', no_retry: true };
  }

  const filePath = controllerControlPath(dataRoot, record.logical_controller_id);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lock = filePath + '.control.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return {
      ok: false,
      code: error?.code === 'EEXIST' ? 'CONTROLLER_CONTROL_LOCKED_NO_SWITCH' : 'CONTROLLER_CONTROL_LOCK_FAILED_NO_SWITCH',
      no_retry: true
    };
  }
  try {
    const currentRes = readControllerControlState(record.logical_controller_id, { dataRoot, now });
    if (!currentRes.ok) return { ...currentRes, no_retry: true };
    const current = currentRes.record;
    const transition = canTransitionControlState({ current, next: record, now });
    if (!transition.ok) {
      return { ok: false, code: transition.code, no_retry: true };
    }
    let handoverAt = quotaInput.handoverAt;
    if (kind === 'RETURN') {
      if (!current || typeof current.recorded_at !== 'string') {
        return { ok: false, code: 'RETURN_PRIOR_HANDOVER_REQUIRED_NO_SWITCH', no_retry: true };
      }
      const priorHandoverMs = Date.parse(current.recorded_at);
      if (handoverAt !== undefined && handoverAt !== null) {
        const inputHandoverMs = typeof handoverAt === 'string' ? Date.parse(handoverAt) : NaN;
        if (!Number.isFinite(inputHandoverMs) || inputHandoverMs !== priorHandoverMs) {
          return { ok: false, code: 'QUOTA_INPUT_HANDOVER_TIMESTAMP_MISMATCH_NO_SWITCH', no_retry: true };
        }
      }
      handoverAt = current.recorded_at;
    }
    const quotaEval = evaluateControllerAction({
      ...quotaInput,
      policy: undefined,
      action: expectedAction,
      currentController: record.from_controller,
      originController: record.origin_controller,
      targetController: record.to_controller,
      receiverProof: record.receiver_proof,
      ...(kind === 'RETURN' ? { handoverAt } : {}),
      now
    });
    if (!quotaEval || quotaEval.allow !== true || (kind === 'RETURN' && quotaEval.reset_verified !== true)) {
      return {
        ok: false,
        code: quotaEval?.code || 'CONTROLLER_QUOTA_AUTHORIZATION_REQUIRED_NO_SWITCH',
        no_retry: true
      };
    }
    const stored = { ...record, record_sha256: undefined };
    delete stored.record_sha256;
    writeRecord(filePath, stored);
    return {
      ok: true,
      code: kind === 'RETURN' ? 'CONTROLLER_RETURN_COMMITTED' : 'CONTROLLER_HANDOVER_COMMITTED',
      logical_controller_id: stored.logical_controller_id,
      project_id: stored.project_id,
      handover_epoch: stored.handover_epoch,
      boundary_kind: stored.boundary_kind,
      acting_controller: stored.control_plane.acting_controller,
      origin_controller: stored.origin_controller,
      file_path: filePath,
      record_sha256: hash(JSON.stringify(stored)),
      no_retry: true
    };
  } catch (error) {
    return { ok: false, code: 'CONTROLLER_CONTROL_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED', no_retry: true };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function commitControllerHandover(record, options = {}) {
  return commitControlTransition('HANDOVER', record, options);
}

function commitControllerReturn(record, options = {}) {
  return commitControlTransition('RETURN', record, options);
}

function spawnAgyCliContinuation(sessionId, modelSpec, prompt, options = {}) {
  const built = agyContract.buildAgyArgs({
    phase: 'build',
    model: modelSpec.model,
    effort: modelSpec.effort,
    conversationId: sessionId,
    prompt
  });
  const runner = options.runAgyCli || ((exe, args, spawnOpts) => {
    const cp = require('node:child_process');
    const resolved = exe || registry.toolPath('agy');
    if (!resolved) throw Error('AGY_TOOL_PATH_UNRESOLVED');
    const lower = resolved.toLowerCase();
    if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
      const comspec = process.env.ComSpec || 'cmd.exe';
      return cp.spawnSync(comspec, ['/d', '/c', resolved, ...args], spawnOpts);
    }
    return cp.spawnSync(resolved, args, spawnOpts);
  });
  return runner(options.agyExe || null, built.args, {
    encoding: 'utf8',
    timeout: options.timeoutMs || 60000,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
    shell: false
  });
}

function sendAgyControllerContinuation(messageId, options = {}) {
  if (typeof messageId !== 'string' || !UUID.test(messageId)) {
    return { ok: false, code: 'MESSAGE_ID_INVALID', no_retry: true };
  }
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || isoNow;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;

  if (!nativeThreadTarget(current) || current.target?.role !== 'sub_controller') {
    return { ok: false, code: 'AGY_CONTROLLER_CONTINUATION_TARGET_INVALID_NO_SEND', message_id: messageId, no_retry: true };
  }
  let details = null;
  try { details = JSON.parse(current.original_body); } catch { details = null; }
  const route = agyGeminiControllerRoute(current, details);
  if (!route) {
    return { ok: false, code: 'AGY_CONTROLLER_CONTINUATION_IDENTITY_INVALID_NO_SEND', message_id: messageId, no_retry: true };
  }
  const modelSpec = agyContract.ALLOWED_MODELS[route.controller_identity.model];
  if (!modelSpec) {
    return { ok: false, code: 'AGY_CONTROLLER_MODEL_UNSUPPORTED', message_id: messageId, no_retry: true };
  }

  const controlRes = readControllerControlState(route.logical_controller_id, { dataRoot, now });
  if (!controlRes.ok) {
    return { ok: false, code: controlRes.code, message_id: messageId, no_retry: true };
  }
  if (!controlRes.record) {
    return { ok: false, code: 'AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND', message_id: messageId, no_retry: true };
  }
  const controlRecord = controlRes.record;
  const cp = controlRecord.control_plane;
  const originMatches = !current.origin_controller ||
    controllerIdentityEqual(controlRecord.origin_controller, current.origin_controller);
  if (controlRecord.logical_controller_id !== route.logical_controller_id ||
      controlRecord.boundary_kind === 'RESET_VERIFIED_RETURN' ||
      controlRecord.reset_verified === true ||
      cp?.state !== 'HANDOVER_COMMITTED' ||
      cp?.active_controllers_count !== 1 ||
      !controllerIdentityEqual(cp?.acting_controller, route.controller_identity) ||
      controlRecord.origin_controller?.client_kind !== 'codex' ||
      !originMatches) {
    return { ok: false, code: 'AGY_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND', message_id: messageId, no_retry: true };
  }

  if (current.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT') {
    return {
      ok: false,
      code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY',
      message_id: messageId,
      delivery_state: current.delivery_state,
      recipient_received: current.recipient_received === true,
      recipient_processed: current.recipient_processed === true,
      no_retry: true
    };
  }
  if (options.offlineBlock === true ||
      (options.offlineBlock !== false && process.env.CONTROLLER_LOOP_WAKE_OFFLINE === '1')) {
    return {
      ok: false,
      code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND',
      stage: 'AGY_CLI_CONTINUATION_NO_SEND',
      message_id: messageId,
      session_id: route.controller_identity.session_id,
      delivery_state: current.delivery_state,
      recipient_received: false,
      recipient_processed: false,
      no_retry: true
    };
  }
  if (!isProductionDataRoot(dataRoot) && typeof options.runAgyCli !== 'function') {
    return {
      ok: false,
      code: 'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND',
      message_id: messageId,
      session_id: route.controller_identity.session_id,
      delivery_state: current.delivery_state,
      recipient_received: false,
      recipient_processed: false,
      no_retry: true
    };
  }

  const lock = filePath + '.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return {
      ok: false,
      code: error?.code === 'EEXIST' ? 'MESSAGE_QUEUE_LOCKED_NO_SEND' : 'MESSAGE_QUEUE_LOCK_FAILED_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' ||
        latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== current.final_body_sha256) {
      return { ok: false, code: 'MESSAGE_STATE_CHANGED_NO_SEND', message_id: messageId, no_retry: true };
    }
    const intentRecord = {
      ...latest.record,
      delivery_state: 'SEND_INTENT',
      no_retry: true,
      send_intent_at: now(),
      send_adapter: 'AGY_CLI_CONTROLLER_CONTINUATION',
      recipient_received: false,
      recipient_processed: false
    };
    delete intentRecord.identity_bound;
    writeRecord(filePath, intentRecord);
  } catch (error) {
    return {
      ok: false,
      code: 'SEND_INTENT_WRITE_FAILED_NO_SEND',
      error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId,
      no_retry: true
    };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }

  let result;
  try {
    result = spawnAgyCliContinuation(route.controller_identity.session_id, modelSpec, current.final_body, options);
  } catch (error) {
    result = { error, status: null, stdout: '', stderr: '' };
  }

  const parsedEvents = String(result?.stdout || '')
    .split(/\r?\n/)
    .map((line) => agyContract.parseStreamJsonLine(line))
    .filter(Boolean);
  const reduced = agyContract.reduceStreamEvents(parsedEvents, {
    requestedModel: modelSpec.model,
    taskToken: route.task_token || undefined,
    phase: 'build'
  });

  const confirmed = result?.status === 0 && !result?.error &&
    !reduced.result_is_error &&
    /^success$/i.test(reduced.result_status || '') &&
    reduced.conversation_id === route.controller_identity.session_id &&
    reduced.model_verified === true;

  const deliveryState = confirmed ? 'AGY_CONTINUATION_ACCEPTED_UNVERIFIED' : 'SEND_OUTCOME_UNKNOWN_NO_RETRY';
  const diagnostic = safeDiagnostic(result?.error?.message || result?.stderr || reduced.errors?.[0]?.sanitized_message || '');

  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'SEND_INTENT') {
      return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', message_id: messageId, no_retry: true };
    }
    const updated = {
      ...latest.record,
      delivery_state: deliveryState,
      send_finished_at: now(),
      send_exit_code: Number.isInteger(result?.status) ? result.status : null,
      send_error_code: confirmed ? null : (result?.error?.code || reduced.errors?.[0]?.error_code || 'AGY_CLI_CONTINUATION_UNKNOWN'),
      send_error_summary: confirmed ? null : (diagnostic || 'NO_DIAGNOSTIC_OUTPUT'),
      agy_transport: {
        session_id: route.controller_identity.session_id,
        logical_controller_id: route.logical_controller_id,
        requested_model: modelSpec.model,
        observed_model: reduced.observed_model,
        provider_generation_id: reduced.provider_generation_id ?? null,
        response_sha256: reduced.response_sha256 ?? null
      },
      receipt_levels: {
        ...(latest.record.receipt_levels || receiptLevels()),
        ...(confirmed ? { L0_TOOL_ACCEPTED: true } : {})
      },
      recipient_received: false,
      recipient_processed: false,
      no_retry: true
    };
    delete updated.identity_bound;
    writeRecord(filePath, updated);
    return {
      ok: confirmed,
      code: deliveryState,
      message_id: messageId,
      logical_controller_id: route.logical_controller_id,
      session_id: route.controller_identity.session_id,
      send_adapter: 'AGY_CLI_CONTROLLER_CONTINUATION',
      receipt_levels: updated.receipt_levels,
      recipient_received: false,
      recipient_processed: false,
      no_retry: true
    };
  } catch (error) {
    return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', error_code: error?.code || 'RECORD_UPDATE_FAILED', message_id: messageId, no_retry: true };
  }
}

function recordAgyControllerContinuationReadback(messageId, sessionId, responseId, sourceEventId,
  finalBodySha256, options = {}) {
  const evidenceIdValid = typeof sourceEventId === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(sourceEventId);
  const responseIdValid = typeof responseId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(responseId);
  if (!UUID.test(messageId || '') || !UUID.test(sessionId || '') || !responseIdValid ||
      !evidenceIdValid || !/^[A-F0-9]{64}$/.test(finalBodySha256 || '')) {
    return { ok: false, code: 'AGY_CONTINUATION_READBACK_ARGUMENT_INVALID_NO_WRITE', no_retry: true };
  }
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (!nativeThreadTarget(current) || current.target?.role !== 'sub_controller' ||
      current.target.id !== sessionId || current.send_adapter !== 'AGY_CLI_CONTROLLER_CONTINUATION' ||
      current.controller_identity?.client_kind !== 'agy-cli' ||
      current.controller_identity?.session_id !== sessionId) {
    return { ok: false, code: 'AGY_CONTINUATION_READBACK_BINDING_MISMATCH_NO_WRITE', no_retry: true };
  }
  if (current.final_body_sha256 !== finalBodySha256) {
    return { ok: false, code: 'AGY_CONTINUATION_READBACK_BODY_MISMATCH_NO_WRITE', no_retry: true };
  }
  const receipt = {
    source: 'AGY_CLI_CONVERSATION_READBACK',
    source_event_id: sourceEventId,
    session_id: sessionId,
    response_id: responseId,
    final_body_sha256: finalBodySha256,
    confirmation_basis: 'exact_message_text_readback',
    received_at: (options.now || isoNow)()
  };
  if (['NATIVE_RECIPIENT_READBACK_CONFIRMED', 'NATIVE_INGRESS_PROCESSED'].includes(current.delivery_state) &&
      current.recipient_receipts?.length === 1) {
    const existing = current.recipient_receipts[0];
    const same = existing.source === receipt.source && existing.source_event_id === sourceEventId &&
      existing.session_id === sessionId && existing.response_id === responseId &&
      existing.final_body_sha256 === finalBodySha256;
    return same
      ? { ok: true, code: 'AGY_CONTINUATION_READBACK_ALREADY_RECORDED', message_id: messageId,
          recipient_received: true, recipient_processed: current.recipient_processed === true }
      : { ok: false, code: 'AGY_CONTINUATION_READBACK_CONFLICT_NO_WRITE', no_retry: true };
  }
  if (current.delivery_state !== 'AGY_CONTINUATION_ACCEPTED_UNVERIFIED' || current.recipient_receipts?.length) {
    return { ok: false, code: 'AGY_CONTINUATION_READBACK_STATE_MISMATCH_NO_WRITE', no_retry: true };
  }
  const lock = filePath + '.agy-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'AGY_CONTINUATION_READBACK_LOCKED_NO_WRITE' :
      'AGY_CONTINUATION_READBACK_LOCK_FAILED_NO_WRITE', no_retry: true };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'AGY_CONTINUATION_ACCEPTED_UNVERIFIED' ||
        latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== finalBodySha256 || latest.record.recipient_receipts?.length) {
      return { ok: false, code: 'AGY_CONTINUATION_READBACK_STATE_CHANGED_NO_WRITE', no_retry: true };
    }
    const levels = { ...(latest.record.receipt_levels || receiptLevels()), L3_EXACT_READBACK: true };
    const toWrite = {
      ...latest.record,
      delivery_state: 'NATIVE_RECIPIENT_READBACK_CONFIRMED',
      receipt_levels: levels,
      recipient_received: true,
      recipient_processed: false,
      recipient_receipts: [receipt]
    };
    delete toWrite.identity_bound;
    writeRecord(filePath, toWrite);
    return {
      ok: true,
      code: 'NATIVE_RECIPIENT_READBACK_CONFIRMED',
      message_id: messageId,
      session_id: sessionId,
      response_id: responseId,
      receipt_levels: levels,
      recipient_received: true,
      recipient_processed: false
    };
  } catch (error) {
    return { ok: false, code: 'AGY_CONTINUATION_READBACK_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordAgyControllerContinuationProcessed(messageId, responseId, processorId, options = {}) {
  const validId = v => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v);
  if (!UUID.test(messageId || '') || !validId(responseId) || !validId(processorId) || processorId !== responseId) {
    return { ok: false, code: 'AGY_CONTINUATION_PROCESS_ARGUMENT_INVALID_NO_WRITE', no_retry: true };
  }
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const current = loaded.record;
  if (current.send_adapter !== 'AGY_CLI_CONTROLLER_CONTINUATION') {
    return { ok: false, code: 'AGY_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE', no_retry: true };
  }
  if (current.delivery_state === 'NATIVE_INGRESS_PROCESSED' &&
      current.native_ingress_processing?.processor_turn_id === processorId) {
    return { ok: true, code: 'AGY_CONTINUATION_PROCESS_ALREADY_RECORDED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  }
  if (current.delivery_state !== 'NATIVE_RECIPIENT_READBACK_CONFIRMED' || current.recipient_received !== true ||
      current.recipient_processed !== false || current.recipient_receipts?.[0]?.response_id !== responseId) {
    return { ok: false, code: 'AGY_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE', no_retry: true };
  }
  const lock = filePath + '.agy-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'AGY_CONTINUATION_PROCESS_LOCKED_NO_WRITE' :
      'AGY_CONTINUATION_PROCESS_LOCK_FAILED_NO_WRITE', no_retry: true };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'NATIVE_RECIPIENT_READBACK_CONFIRMED' ||
        latest.record.recipient_receipts?.[0]?.response_id !== responseId ||
        latest.record.identity_sha256 !== current.identity_sha256) {
      return { ok: false, code: 'AGY_CONTINUATION_PROCESS_STATE_CHANGED_NO_WRITE', no_retry: true };
    }
    const toWrite = {
      ...latest.record,
      delivery_state: 'NATIVE_INGRESS_PROCESSED',
      recipient_received: true,
      recipient_processed: true,
      native_ingress_processing: {
        processor_turn_id: processorId,
        processed_at: (options.now || isoNow)(),
        evidence: 'recipient_turn_started_work'
      }
    };
    delete toWrite.identity_bound;
    writeRecord(filePath, toWrite);
    return { ok: true, code: 'NATIVE_INGRESS_PROCESSED', message_id: messageId,
      recipient_received: true, recipient_processed: true };
  } catch (error) {
    return { ok: false, code: 'AGY_CONTINUATION_PROCESS_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function canonicalIdentityDigest(record, messageId) {
  const envelope = {
    message_id: messageId,
    kind: record.kind,
    source: record.source,
    target: record.target,
    project_id: record.project_id || null,
    task_id: record.task_id || null,
    run_id: record.run_id || null,
    ...(record.reply_to_message_id ? { reply_to_message_id: record.reply_to_message_id } : {}),
    ...(record.controller_identity ? { controller_identity: canonicalControllerIdentity(record.controller_identity) } : {}),
    ...(record.origin_controller ? { origin_controller: canonicalControllerIdentity(record.origin_controller) } : {})
  };
  return identityDigest(envelope);
}

function isShadowRecord(record, messageId) {
  return Boolean(record && typeof record === 'object' && !Array.isArray(record) &&
    record.schema_version === 2 && record.message_id === messageId &&
    record.shadow_route?.schema_version === 1 &&
    ['SHADOW_ACCEPTED_LOCAL_NOT_SENT', 'SHADOW_RECEIPT_CONFIRMED'].includes(record.delivery_state));
}

function validateShadowRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request))
    return { ok: false, code: 'SHADOW_REQUEST_INVALID_NO_WRITE', no_send: true };
  if (request.schema_version !== 1) return { ok: false, code: 'SHADOW_SCHEMA_INVALID_NO_WRITE', no_send: true };
  if (request.task_id !== 'DOT-INFRA-311-SHADOW-DISPATCH-20261229-1900')
    return { ok: false, code: 'SHADOW_TASK_ID_MISMATCH_NO_WRITE', no_send: true };
  if (request.task_token !== 'DOT_INFRA_311_SHADOW_DISPATCH_20261229_1900')
    return { ok: false, code: 'SHADOW_TASK_TOKEN_MISMATCH_NO_WRITE', no_send: true };
  if (request.plan_token !== 'DOT_INFRA_311_SHADOW_PLAN_20261229_1900')
    return { ok: false, code: 'SHADOW_PLAN_TOKEN_MISMATCH_NO_WRITE', no_send: true };
  if (typeof request.request_id !== 'string' || !/^[A-Z0-9_]{12,110}$/.test(request.request_id))
    return { ok: false, code: 'SHADOW_REQUEST_ID_INVALID_NO_WRITE', no_send: true };
  if (!UUID.test(request.session_id || ''))
    return { ok: false, code: 'SHADOW_SESSION_ID_INVALID_NO_WRITE', no_send: true };
  if (typeof request.body !== 'string' || !request.body.length || request.body.includes('\u0000'))
    return { ok: false, code: 'SHADOW_BODY_INVALID_NO_WRITE', no_send: true };
  const bodySha256 = hash(request.body);
  if (request.body_sha256 !== bodySha256 || !/^[A-F0-9]{64}$/.test(request.body_sha256 || ''))
    return { ok: false, code: 'SHADOW_BODY_SHA256_MISMATCH_NO_WRITE', no_send: true };
  const controllerCheck = validateControllerIdentity(request.observed_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!controllerCheck.ok || controllerCheck.normalized.client_kind !== 'codex' ||
      controllerCheck.normalized.session_id !== request.session_id)
    return { ok: false, code: 'SHADOW_CONTROLLER_IDENTITY_INVALID_NO_WRITE', no_send: true };
  if (request.request_sha256 !== hash(JSON.stringify([
    request.task_token, request.task_id, request.request_id, request.session_id, bodySha256,
    JSON.stringify(controllerCheck.normalized)
  ])))
    return { ok: false, code: 'SHADOW_REQUEST_SHA256_MISMATCH_NO_WRITE', no_send: true };
  return { ok: true, bodySha256, controller: controllerCheck.normalized };
}

function ingestShadowDeputyRequest(request, options = {}) {
  const checked = validateShadowRequest(request);
  if (!checked.ok) return checked;
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || isoNow;
  const messageId = (() => {
    const hex = hash(JSON.stringify([
      request.task_token, request.request_id, request.session_id, checked.bodySha256
    ])).slice(0, 32).toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  })();
  const requestIdentitySha256 = hash(JSON.stringify({
    task_token: request.task_token,
    task_id: request.task_id,
    request_id: request.request_id,
    session_id: request.session_id,
    observed_controller: checked.controller,
    body_sha256: checked.bodySha256
  }));
  const decision = {
    body_sha256: checked.bodySha256,
    decision: 'SHADOW_ACCEPTED_LOCAL_NOT_SENT',
    message_id: messageId,
    no_auto_send: true,
    no_retry: true,
    production_handover_committed: false,
    recipient_processed: false,
    recipient_received: false,
    request_id: request.request_id,
    session_id: request.session_id,
    task_id: request.task_id,
    task_token: request.task_token
  };
  const anchoredAck = JSON.stringify(decision);
  const decisionSha256 = hash(anchoredAck);
  const finalBody = request.body + '\n\nSHADOW_DECISION ' + anchoredAck;
  const filePath = recordPath(dataRoot, messageId);
  const record = {
    schema_version: 2,
    message_id: messageId,
    kind: 'system_event',
    source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: request.session_id },
    project_id: 'Multiagent_Loop',
    task_id: request.task_id,
    run_id: request.request_id,
    created_at: now(),
    received_at: now(),
    original_body: request.body,
    original_body_sha256: checked.bodySha256,
    identity_sha256: null,
    system_information: null,
    receipt_levels: receiptLevels(),
    final_body: finalBody,
    final_body_sha256: hash(finalBody),
    delivery_state: 'SHADOW_ACCEPTED_LOCAL_NOT_SENT',
    recipient_received: false,
    recipient_processed: false,
    no_auto_send: true,
    no_retry: true,
    shadow_route: {
      schema_version: 1,
      task_id: request.task_id,
      task_token: request.task_token,
      plan_token: request.plan_token,
      request_id: request.request_id,
      request_sha256: request.request_sha256,
      request_identity_sha256: requestIdentitySha256,
      session_id: request.session_id,
      actor_session_id: request.session_id,
      observed_controller: checked.controller,
      body_sha256: checked.bodySha256,
      decision_sha256: decisionSha256,
      anchored_ack: anchoredAck,
      structured_decision: decision,
      no_send: true,
      production_handover_committed: false
    }
  };
  const envelopeIdentitySha256 = canonicalIdentityDigest(record, messageId);
  record.identity_sha256 = envelopeIdentitySha256;
  if (!fs.existsSync(filePath)) {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeRecordExclusive(filePath, record);
      return { ok: true, code: 'SHADOW_ACCEPTED_LOCAL_NOT_SENT', message_id: messageId,
        identity_sha256: envelopeIdentitySha256, request_identity_sha256: requestIdentitySha256,
        decision_sha256: decisionSha256,
        original_body_sha256: checked.bodySha256, final_body_sha256: record.final_body_sha256,
        no_auto_send: true, no_retry: true, recipient_received: false, recipient_processed: false,
        production_handover_committed: false };
    } catch (error) {
      if (error?.code !== 'EEXIST') return { ok: false, code: 'SHADOW_RECORD_WRITE_FAILED_NO_WRITE',
        error_code: error?.code || 'WRITE_FAILED', message_id: messageId, no_send: true };
      // Another writer published first. Verify its exact identity below.
    }
  }
  {
    let existing;
    try { existing = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { existing = null; }
    if (!isShadowRecord(existing, messageId))
      return { ok: false, code: 'SHADOW_REQUEST_CONFLICT_NO_RETRY', message_id: messageId, no_send: true };
    const route = existing.shadow_route;
    const same = existing.message_id === messageId &&
      existing.identity_sha256 === envelopeIdentitySha256 &&
      existing.identity_sha256 === canonicalIdentityDigest(existing, messageId) &&
      existing.original_body_sha256 === checked.bodySha256 &&
      existing.final_body_sha256 === record.final_body_sha256 &&
      existing.final_body === finalBody &&
      existing.task_id === request.task_id &&
      existing.run_id === request.request_id &&
      existing.target?.id === request.session_id &&
      existing.no_auto_send === true && existing.no_retry === true &&
      existing.recipient_processed === false &&
      route.request_identity_sha256 === requestIdentitySha256 &&
      route.request_sha256 === request.request_sha256 &&
      route.task_id === request.task_id &&
      route.task_token === request.task_token &&
      route.request_id === request.request_id &&
      route.plan_token === request.plan_token &&
      route.session_id === request.session_id &&
      route.body_sha256 === checked.bodySha256 &&
      route.decision_sha256 === decisionSha256 &&
      route.anchored_ack === anchoredAck &&
      JSON.stringify(route.structured_decision) === anchoredAck &&
      route.no_send === true && route.production_handover_committed === false &&
      controllerIdentityEqual(route.observed_controller, checked.controller);
    return same ?
      { ok: true, code: 'SHADOW_REQUEST_ALREADY_ACCEPTED_NO_SEND', message_id: messageId,
        identity_sha256: envelopeIdentitySha256, request_identity_sha256: requestIdentitySha256,
        decision_sha256: decisionSha256,
        original_body_sha256: checked.bodySha256, final_body_sha256: existing.final_body_sha256,
        delivery_state: existing.delivery_state, no_auto_send: true, no_retry: true,
        recipient_received: existing.recipient_received, recipient_processed: existing.recipient_processed,
        production_handover_committed: false } :
      { ok: false, code: 'SHADOW_REQUEST_CONFLICT_NO_RETRY', message_id: messageId, no_send: true };
  }
}

function validateShadowReceipt(messageId, ack, record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      !isShadowRecord(record, messageId) || !ack || typeof ack !== 'object' || Array.isArray(ack))
    return { ok: false, code: 'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE', no_retry: true };
  if (!UUID.test(ack.session_id || '') || !UUID.test(ack.turn_id || '') ||
      !/^[A-Za-z0-9._:-]{1,160}$/.test(ack.source_event_id || '') ||
      !/^[A-F0-9]{64}$/.test(ack.body_sha256 || '') ||
      !/^[A-F0-9]{64}$/.test(ack.decision_sha256 || ''))
    return { ok: false, code: 'SHADOW_RECEIPT_ARGUMENT_INVALID_NO_WRITE', no_retry: true };
  const route = record.shadow_route;
  if (record.identity_sha256 !== canonicalIdentityDigest(record, messageId) ||
      hash(record.original_body) !== record.original_body_sha256 ||
      hash(record.final_body) !== record.final_body_sha256 ||
      record.no_auto_send !== true || record.no_retry !== true ||
      record.recipient_processed !== false ||
      route.no_send !== true || route.production_handover_committed !== false ||
      route.session_id !== ack.session_id || route.actor_session_id !== ack.session_id ||
      route.body_sha256 !== ack.body_sha256 || record.original_body_sha256 !== ack.body_sha256 ||
      route.decision_sha256 !== ack.decision_sha256 ||
      record.final_body_sha256 !== hash(record.original_body + '\n\nSHADOW_DECISION ' + route.anchored_ack) ||
      route.decision_sha256 !== hash(route.anchored_ack) ||
      typeof route.anchored_ack !== 'string' || !record.final_body.includes(route.anchored_ack) ||
      typeof ack.anchored_ack !== 'string' || ack.anchored_ack !== route.anchored_ack ||
      !record.final_body.includes(ack.anchored_ack) ||
      !ack.structured_decision || typeof ack.structured_decision !== 'object' ||
      JSON.stringify(ack.structured_decision) !== route.anchored_ack ||
      (ack.decision_line !== undefined && ack.decision_line !== ack.anchored_ack) ||
      ack.turn_id === ack.session_id)
    return { ok: false, code: 'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE', no_retry: true };
  return { ok: true, route };
}

function recordShadowDeputyReceipt(messageId, ack, options = {}) {
  if (!UUID.test(messageId || ''))
    return { ok: false, code: 'SHADOW_RECEIPT_MESSAGE_ID_INVALID_NO_WRITE', no_retry: true };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded.ok ? loaded : { ...loaded, no_retry: true };
  const checked = validateShadowReceipt(messageId, ack, loaded.record);
  if (!checked.ok) return checked;
  const current = loaded.record;
  const receipt = {
    receipt_id: hash(JSON.stringify([messageId, ack.session_id, ack.body_sha256,
      ack.decision_sha256, ack.turn_id, ack.source_event_id, 'SHADOW_DEPUTY_ACK'])),
    source: 'SHADOW_DEPUTY_ACK',
    confirmed_by: 'restricted_deputy',
    confirmation_basis: 'exact_body_hash_and_anchored_structured_decision_line',
    source_event_id: ack.source_event_id,
    turn_id: ack.turn_id,
    session_id: ack.session_id,
    body_sha256: ack.body_sha256,
    decision_sha256: ack.decision_sha256,
    anchored_ack_sha256: hash(ack.anchored_ack),
    recorded_at: (options.now || isoNow)()
  };
  if (current.delivery_state === 'SHADOW_RECEIPT_CONFIRMED' && current.recipient_receipts?.length === 1) {
    const existing = current.recipient_receipts[0];
    const same = existing.receipt_id === receipt.receipt_id &&
      existing.source === receipt.source && existing.confirmed_by === receipt.confirmed_by &&
      existing.source_event_id === receipt.source_event_id && existing.turn_id === receipt.turn_id &&
      existing.session_id === receipt.session_id && existing.body_sha256 === receipt.body_sha256 &&
      existing.decision_sha256 === receipt.decision_sha256 &&
      existing.anchored_ack_sha256 === receipt.anchored_ack_sha256;
    return same ?
      { ok: true, code: 'SHADOW_RECEIPT_ALREADY_CONFIRMED', message_id: messageId,
        receipt_id: existing.receipt_id, recipient_received: true, recipient_processed: false,
        production_handover_committed: false } :
      { ok: false, code: 'SHADOW_RECEIPT_CONFLICT_NO_WRITE', message_id: messageId, no_retry: true };
  }
  if (current.delivery_state !== 'SHADOW_ACCEPTED_LOCAL_NOT_SENT' || current.recipient_receipts?.length ||
      current.recipient_received !== false)
    return { ok: false, code: 'SHADOW_RECEIPT_STATE_MISMATCH_NO_WRITE', message_id: messageId, no_retry: true };
  const lock = filePath + '.shadow-receipt.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'SHADOW_RECEIPT_LOCKED_NO_WRITE' :
      'SHADOW_RECEIPT_LOCK_FAILED_NO_WRITE', message_id: messageId, no_retry: true };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok) return { ok: false, code: 'SHADOW_RECEIPT_STATE_CHANGED_NO_WRITE', message_id: messageId, no_retry: true };
    const latestChecked = validateShadowReceipt(messageId, ack, latest.record);
    if (!latestChecked.ok) return latestChecked;
    if (latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.final_body_sha256 !== current.final_body_sha256)
      return { ok: false, code: 'SHADOW_RECEIPT_STATE_CHANGED_NO_WRITE', message_id: messageId, no_retry: true };
    if (latest.record.delivery_state === 'SHADOW_RECEIPT_CONFIRMED' &&
        latest.record.recipient_receipts?.length === 1) {
      const existing = latest.record.recipient_receipts[0];
      const same = existing.receipt_id === receipt.receipt_id &&
        existing.source_event_id === receipt.source_event_id && existing.turn_id === receipt.turn_id &&
        existing.session_id === receipt.session_id && existing.body_sha256 === receipt.body_sha256 &&
        existing.decision_sha256 === receipt.decision_sha256 &&
        existing.anchored_ack_sha256 === receipt.anchored_ack_sha256;
      return same ?
        { ok: true, code: 'SHADOW_RECEIPT_ALREADY_CONFIRMED', message_id: messageId,
          receipt_id: existing.receipt_id, recipient_received: true, recipient_processed: false,
          production_handover_committed: false } :
        { ok: false, code: 'SHADOW_RECEIPT_CONFLICT_NO_WRITE', message_id: messageId, no_retry: true };
    }
    if (latest.record.delivery_state !== 'SHADOW_ACCEPTED_LOCAL_NOT_SENT' ||
        latest.record.recipient_receipts?.length || latest.record.recipient_received !== false)
      return { ok: false, code: 'SHADOW_RECEIPT_STATE_CHANGED_NO_WRITE', message_id: messageId, no_retry: true };
    writeRecord(filePath, { ...latest.record, delivery_state: 'SHADOW_RECEIPT_CONFIRMED',
      receipt_levels: { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
        L2_ANCHORED_ACK: true, L3_EXACT_READBACK: true },
      recipient_received: true, recipient_processed: false, no_auto_send: true, no_retry: true,
      shadow_route: { ...latest.record.shadow_route, production_handover_committed: false },
      recipient_receipts: [receipt] });
    return { ok: true, code: 'SHADOW_RECEIPT_CONFIRMED', message_id: messageId,
      receipt_id: receipt.receipt_id, recipient_received: true, recipient_processed: false,
      production_handover_committed: false };
  } catch (error) {
    return { ok: false, code: 'SHADOW_RECEIPT_WRITE_FAILED_NO_WRITE', error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId, no_retry: true };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

const TOKEN_RE = /^[A-Z0-9_]{12,110}$/;
const TASK_ID_RE = /^[A-Z0-9-]{10,110}$/;
const SHA256_RE = /^[A-F0-9]{64}$/;
const AGY_INVOCATION_RE = /^agy_inv_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISOLATED_MAX_DECISION_AGE_MS = 5 * 60 * 1000;
const ISOLATED_MAX_FUTURE_SKEW_MS = 60 * 1000;
const ISOLATED_PUBLIC_DECISION_MAX_EVIDENCE_BYTES = 4 * 1024 * 1024;
const ISOLATED_PUBLIC_DECISION_MAX_RESPONSE_CHARS = agyContract.MAX_VISIBLE_RESPONSE_EVENT_CHARS;
const OBSERVED_FALLBACK = '1970-01-01T00:00:00.000Z';

const DEFAULT_PRODUCTION_DATA_ROOT = path.join(os.homedir(), '.cursor', 'controller-loop');

function normPlatformPath(value) {
  const resolved = path.resolve(String(value || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveExistingPrefixRealpath(target) {
  const abs = path.resolve(String(target || ''));
  const parts = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cur);
      return parts.length ? path.join(real, ...parts.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      parts.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isSameOrDescendantPath(candidate, base) {
  const rel = path.relative(normPlatformPath(base), normPlatformPath(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkIsolatedDataRoot(dataRoot) {
  if (typeof dataRoot !== 'string' || !dataRoot.trim()) {
    return { ok: false, code: 'ISOLATED_DATA_ROOT_REQUIRED_NO_SEND' };
  }
  const resolved = path.resolve(dataRoot);
  const prodLiteral = DEFAULT_PRODUCTION_DATA_ROOT;
  const prodReal = resolveExistingPrefixRealpath(prodLiteral);
  const actualReal = resolveExistingPrefixRealpath(resolved);
  if (isSameOrDescendantPath(resolved, prodLiteral) ||
      isSameOrDescendantPath(resolved, prodReal) ||
      isSameOrDescendantPath(actualReal, prodLiteral) ||
      isSameOrDescendantPath(actualReal, prodReal)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND' };
  }
  try {
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) {
      let targetReal = null;
      try {
        targetReal = fs.realpathSync.native(resolved);
      } catch {
        try {
          const rawTarget = fs.readlinkSync(resolved);
          targetReal = resolveExistingPrefixRealpath(path.resolve(path.dirname(resolved), rawTarget));
        } catch {}
      }
      if (targetReal && (
          isSameOrDescendantPath(targetReal, prodLiteral) ||
          isSameOrDescendantPath(targetReal, prodReal))) {
        return { ok: false, code: 'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND' };
      }
      return { ok: false, code: 'ISOLATED_DATA_ROOT_SYMLINK_FORBIDDEN_NO_SEND' };
    }
    if (!st.isDirectory()) {
      return { ok: false, code: 'ISOLATED_DATA_ROOT_NOT_DIRECTORY_NO_SEND' };
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      return { ok: false, code: 'ISOLATED_DATA_ROOT_UNSAFE_NO_SEND' };
    }
  }
  return { ok: true, code: 'ISOLATED_DATA_ROOT_VALID', resolved: actualReal };
}

function canonicalJsonValue(value) {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalJsonValue(value[key]);
    }
    return out;
  }
  return value;
}

function computeRunnerManifestSha256(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const copy = { ...manifest };
  delete copy.isolated_deputy_dispatch;
  if (copy.controller_identity !== undefined) {
    const normCtrl = canonicalControllerIdentity(copy.controller_identity);
    if (normCtrl) copy.controller_identity = normCtrl;
  }
  return hash(JSON.stringify(canonicalJsonValue(copy)));
}

function computeIsolatedDecisionSha256(decision) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return null;
  const copy = { ...decision };
  if (copy.origin_controller !== undefined) {
    const normOrigin = canonicalControllerIdentity(copy.origin_controller);
    if (normOrigin) copy.origin_controller = normOrigin;
  }
  if (copy.deputy_controller !== undefined) {
    const normDeputy = canonicalControllerIdentity(copy.deputy_controller);
    if (normDeputy) copy.deputy_controller = normDeputy;
  }
  if (copy.controller_identity !== undefined) {
    const normCtrl = canonicalControllerIdentity(copy.controller_identity);
    if (normCtrl) copy.controller_identity = normCtrl;
  }
  return hash(JSON.stringify(canonicalJsonValue(copy)));
}

function readPublicEvidenceBytes(filePath, code) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    throw Error(error?.code === 'ENOENT' ? code + '_MISSING' : code + '_UNREADABLE');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 ||
      stat.size > ISOLATED_PUBLIC_DECISION_MAX_EVIDENCE_BYTES) {
    throw Error(code + '_UNSAFE');
  }
  return fs.readFileSync(filePath);
}

function readPublicEvidenceJson(bytes, code) {
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error(code + '_INVALID');
    return parsed;
  } catch {
    throw Error(code + '_INVALID_JSON');
  }
}

// Hash of the authorization-critical decision excluding proof hashes that
// depend on the public response itself (avoids circular response digests) and
// the caller-supplied `verified` flag (never trusted as evidence).
function computeIsolatedDecisionBindingSha256(decision) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return null;
  const copy = { ...decision };
  if (copy.origin_controller !== undefined) {
    const normOrigin = canonicalControllerIdentity(copy.origin_controller);
    if (normOrigin) copy.origin_controller = normOrigin;
  }
  if (copy.deputy_controller !== undefined) {
    const normDeputy = canonicalControllerIdentity(copy.deputy_controller);
    if (normDeputy) copy.deputy_controller = normDeputy;
  }
  if (copy.controller_identity !== undefined) {
    const normCtrl = canonicalControllerIdentity(copy.controller_identity);
    if (normCtrl) copy.controller_identity = normCtrl;
  }
  if (copy.agy_session_proof && typeof copy.agy_session_proof === 'object' &&
      !Array.isArray(copy.agy_session_proof)) {
    const sp = { ...copy.agy_session_proof };
    delete sp.response_sha256;
    delete sp.events_sha256;
    delete sp.verified;
    copy.agy_session_proof = sp;
  }
  return hash(JSON.stringify(canonicalJsonValue(copy)));
}

function normalizePublicDecisionEvidenceFilter(raw) {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { invalid: true };
  const allowed = new Set([
    'task_token', 'task_id', 'conversation_id', 'local_invocation_id',
    'requested_model', 'observed_model', 'response_sha256',
    'events_sha256', 'response_chars', 'structured_decision_sha256',
    'decision_sha256'
  ]);
  const filter = {};
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { invalid: true };
    const value = raw[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') return { invalid: true };
    filter[key] = key === 'response_sha256' || key === 'events_sha256' ||
      key === 'structured_decision_sha256' || key === 'decision_sha256'
      ? value.toUpperCase()
      : value;
  }
  return filter;
}

function matchesPublicDecisionEvidenceFilter(filter, evidence) {
  if (!filter) return true;
  const normalized = {
    task_token: evidence.task_token,
    task_id: evidence.task_id,
    conversation_id: evidence.conversation_id,
    local_invocation_id: evidence.local_invocation_id,
    requested_model: evidence.requested_model,
    observed_model: evidence.observed_model,
    response_sha256: evidence.response_sha256,
    events_sha256: evidence.events_sha256,
    response_chars: String(evidence.response_chars),
    structured_decision_sha256: evidence.structured_decision_sha256,
    decision_sha256: evidence.decision_sha256
  };
  return Object.entries(filter).every(([key, value]) => normalized[key] === value);
}

function parsePublicDecisionResponse(text, { taskToken, taskId, decisionSha256, bindingSha256 = null }) {
  if (typeof text !== 'string' || text.length === 0 ||
      text.length > ISOLATED_PUBLIC_DECISION_MAX_RESPONSE_CHARS ||
      !agyContract.scanSecretPatterns(text).ok ||
      !text.includes(taskId) || !text.includes(taskToken) ||
      !text.includes('ISOLATED_DEPUTY_DECISION ')) {
    return null;
  }
  if (!SHA256_RE.test(decisionSha256 || '')) return null;
  let decisionPayload = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = 'ISOLATED_DEPUTY_DECISION ';
    const idx = line.indexOf(marker);
    if (idx < 0) continue;
    try {
      const parsed = JSON.parse(line.slice(idx + marker.length).trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
          (bindingSha256 !== null && bindingSha256 !== undefined
            ? computeIsolatedDecisionBindingSha256(parsed) === bindingSha256
            : computeIsolatedDecisionSha256(parsed) === decisionSha256)) {
        if (decisionPayload) return null;
        decisionPayload = parsed;
      }
    } catch {}
  }
  if (!decisionPayload) return null;
  return {
    decision_payload: decisionPayload,
    declared_decision_sha256: decisionSha256,
    declared_binding_sha256: bindingSha256,
    conversation_id: decisionPayload.agy_session_proof?.conversation_id ?? null,
    local_invocation_id: decisionPayload.agy_session_proof?.local_invocation_id ?? null,
    model: decisionPayload.deputy_controller?.model ?? null
  };
}
function resolvePublicAgyResultResponse(parsedEvents, { responseSha256, responseChars }) {
  let rawResultText = null;
  const resultEvents = [];
  for (const [index, line] of parsedEvents.rawLines.entries()) {
    const value = JSON.parse(line.replace(/^\uFEFF/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_EVENT');
    if (value.type !== 'result') continue;
    const normalized = parsedEvents.events[index];
    if (!normalized || normalized.type !== 'result') throw Error('INVALID_EVENT');
    resultEvents.push(normalized);
    let resultText = typeof normalized._visible_response === 'string' ? normalized._visible_response : null;
    if (resultText === null && typeof value.visible_response_sanitized === 'string' &&
        typeof value.response_sha256 === 'string' &&
        value.visible_response_truncated !== true && value.redacted !== true &&
        value.diagnostic_only !== true &&
        hash(value.visible_response_sanitized) === value.response_sha256) {
      resultText = value.visible_response_sanitized;
    }
    normalized._visible_response = resultText;
    if (normalized.response_sha256 === null) {
      normalized.response_sha256 = typeof value.response_sha256 === 'string'
        ? value.response_sha256.toUpperCase() : null;
      normalized.response_chars = Number.isInteger(value.response_chars)
        ? value.response_chars : 0;
    }
    if (rawResultText !== null) throw Error('MULTIPLE_RESPONSES');
    rawResultText = resultText;
  }
  if (resultEvents.length !== 1 || typeof rawResultText !== 'string' || rawResultText.length === 0 ||
      rawResultText.length > ISOLATED_PUBLIC_DECISION_MAX_RESPONSE_CHARS ||
      rawResultText.length !== responseChars || hash(rawResultText) !== responseSha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_RESPONSE_HASH_MISMATCH_NO_WRITE', no_send: true };
  }
  const projected = agyContract.sanitizeVisibleResponse(rawResultText);
  if (projected.truncated || projected.text !== rawResultText || resultEvents[0].visible_response_truncated === true) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_RESPONSE_TRUNCATED_NO_WRITE', no_send: true };
  }
  return {
    ok: true,
    response: rawResultText,
    events: parsedEvents.events,
    resultEvents,
    responseSha256,
    responseChars: rawResultText.length
  };
}

function parsePublicAgyEventsLines(rawLines) {
  const events = [];
  for (const [index, line] of rawLines.entries()) {
    const value = JSON.parse(line.replace(/^\uFEFF/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_EVENT');
    const normalized = agyContract.parseStreamJsonLine(line, { seq: index + 1, nowIso: () => OBSERVED_FALLBACK });
    if (!normalized || normalized.type === 'error') throw Error('INVALID_EVENT');
    events.push(normalized || value);
  }
  return { rawLines, events };
}

// Independently verify an AGY public invocation/journal against its bounded
// public event stream. Never trusts caller-supplied `agy_session_proof.verified`.
function verifyIsolatedPublicAgyJournal({
  dataRoot,
  response: expectedResponse = null,
  journal = null,
  taskToken,
  taskId,
  conversationId,
  localInvocationId,
  expectedModel: expectedModelArg = null,
  responseSha256,
  eventsSha256 = null,
  decisionSha256,
  bindDecisionSha256 = decisionSha256,
  maxAgeMs = ISOLATED_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = ISOLATED_MAX_FUTURE_SKEW_MS,
  observedAt = null,
  now
}) {
  if (!dataRoot || !taskToken || !taskId || !conversationId || !localInvocationId ||
      !expectedModelArg && !decisionSha256 || !SHA256_RE.test(responseSha256 || '') ||
      !SHA256_RE.test(decisionSha256 || '') ||
      !agyContract.isValidUuid(conversationId) ||
      !agyContract.isValidLocalInvocationId(localInvocationId)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_REQUIRED_NO_WRITE', no_send: true };
  }
  if (eventsSha256 !== null && eventsSha256 !== undefined && !SHA256_RE.test(eventsSha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_REQUIRED_NO_WRITE', no_send: true };
  }
  const rootCheck = checkIsolatedDataRoot(dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_send: true };
  const root = rootCheck.resolved;
  const journalFile = path.join(root, 'state', 'agy-cli', taskToken + '.agent.json');
  let journalBytes = null;
  if (journal === null) {
    try {
      journalBytes = readPublicEvidenceBytes(journalFile, 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL');
      journal = readPublicEvidenceJson(journalBytes, 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL');
    } catch (error) {
      return { ok: false, code: error.message, no_send: true };
    }
  } else if (!journal || typeof journal !== 'object' || Array.isArray(journal)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL_MISMATCH_NO_WRITE', no_send: true };
  } else {
    try {
      journalBytes = readPublicEvidenceBytes(journalFile, 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL');
    } catch (error) {
      return { ok: false, code: error.message, no_send: true };
    }
  }
  const expectedModel = expectedModelArg || null;
  if (journal.redacted === true || journal.diagnostic_only === true ||
      journal.executor !== 'agy-cli' || journal.phase !== 'agent' || journal.mode !== 'Agent' ||
      journal.task_token !== taskToken || journal.task_id !== taskId ||
      journal.status !== 'COMPLETED' || journal.submission_state !== 'SUBMITTED' ||
      journal.no_retry !== true || journal.exit_code !== 0 ||
      journal.model_verified !== true || journal.requested_model !== expectedModel ||
      journal.observed_model !== expectedModel || journal.local_invocation_id !== localInvocationId ||
      journal.conversation_id !== conversationId ||
      journal.events_truncated === true || (journal.events_dropped_count || 0) !== 0 ||
      journal.visible_response_truncated === true || journal.visible_response_complete !== true ||
      journal.response_sha256 !== responseSha256 ||
      !Number.isSafeInteger(journal.response_chars) || journal.response_chars <= 0 ||
      !SHA256_RE.test(journal.events_sha256 || '') ||
      typeof journal.events_file !== 'string' || journal.events_file.trim() === '' ||
      (eventsSha256 !== null && eventsSha256 !== undefined && journal.events_sha256 !== eventsSha256)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL_MISMATCH_NO_WRITE', no_send: true };
  }
  const eventsFile = path.join(root, 'state', 'agy-cli', taskToken + '.agent.events.jsonl');
  if (normPlatformPath(journal.events_file) !== normPlatformPath(eventsFile) ||
      (journal.journal_file !== undefined && normPlatformPath(journal.journal_file) !== normPlatformPath(journalFile))) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_NON_PUBLIC_EVENTS_NO_WRITE', no_send: true };
  }
  let eventsBytes;
  try {
    eventsBytes = readPublicEvidenceBytes(eventsFile, 'ISOLATED_DEPUTY_PUBLIC_AGY_EVENTS');
  } catch (error) {
    return { ok: false, code: error.message, no_send: true };
  }
  if (journalBytes !== null) {
    let onDiskJournal;
    try {
      onDiskJournal = readPublicEvidenceJson(journalBytes, 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL');
    } catch (error) {
      return { ok: false, code: error.message, no_send: true };
    }
    if (JSON.stringify(canonicalJsonValue(onDiskJournal)) !== JSON.stringify(canonicalJsonValue(journal))) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_JOURNAL_MISMATCH_NO_WRITE', no_send: true };
    }
  }
  if (hash(eventsBytes) !== journal.events_sha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVENTS_CHANGED_NO_WRITE', no_send: true };
  }
  const rawLines = eventsBytes.toString('utf8').split(/\r?\n/).filter((line) => line.trim().length > 0);
  let parsedEvents;
  let responseResult;
  try {
    parsedEvents = parsePublicAgyEventsLines(rawLines);
    responseResult = resolvePublicAgyResultResponse(parsedEvents, {
      responseSha256,
      responseChars: journal.response_chars
    });
  } catch {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVENTS_INVALID_NO_WRITE', no_send: true };
  }
  if (!responseResult.ok) return responseResult;
  const parsed = parsedEvents.events;
  const reduced = agyContract.reduceStreamEvents(parsed, {
    requestedModel: expectedModel,
    taskToken,
    phase: 'agent'
  });
  const resultEvents = parsed.filter((event) => event.type === 'result');
  const initEvents = parsed.filter((event) => event.type === 'init');
  if (initEvents.length !== 1 || resultEvents.length !== 1 ||
      reduced.result_status !== 'SUCCESS' || reduced.result_is_error === true ||
      reduced.conversation_mismatch === true || reduced.conversation_id !== conversationId ||
      reduced.observed_model !== expectedModel || reduced.model_verified !== true ||
      reduced.visible_response_complete !== true || reduced.response_length_verified !== true ||
      reduced.response_sha256_verified !== true ||
      reduced.response_sha256 !== responseSha256 ||
      reduced.response_chars !== journal.response_chars ||
      reduced.terminal_last_line_token !== true || reduced.stream_anomaly_reasons.length > 0 ||
      reduced.errors.length > 0 ||
      reduced.step_updates.some((step) => step.is_error === true) ||
      parsed.some((event) => event.conversation_id && event.conversation_id !== conversationId)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_STREAM_INVALID_NO_WRITE', no_send: true };
  }
  const response = responseResult.response;
  if (expectedResponse !== null && expectedResponse !== undefined && typeof expectedResponse === 'string' && expectedResponse !== responseResult.response) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_RESPONSE_HASH_MISMATCH_NO_WRITE', no_send: true };
  }
  const boundDecision = parsePublicDecisionResponse(response, { taskToken, taskId, decisionSha256, bindingSha256: bindDecisionSha256 });

  if (!boundDecision || boundDecision.conversation_id !== conversationId ||
      boundDecision.local_invocation_id !== localInvocationId ||
      boundDecision.model !== expectedModel) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_DECISION_NOT_BOUND_NO_WRITE', no_send: true };
  }
  const decisionPayload = boundDecision.decision_payload;
  const spObservedMs = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
  const nowMs = now === undefined ? null : parseNowMs(now);
  const journalObservedMs = Date.parse(journal.completed_at || journal.finished_at || journal.observed_at || '');
  if (now !== undefined && Number.isFinite(spObservedMs) && (nowMs === null || !Number.isFinite(nowMs))) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_TIMESTAMP_INVALID_NO_WRITE', no_send: true };
  }
  if (Number.isFinite(spObservedMs) && Number.isFinite(journalObservedMs) &&
      Math.abs(spObservedMs - journalObservedMs) > 1000) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_OBSERVATION_MISMATCH_NO_WRITE', no_send: true };
  }
  if (nowMs !== null && Number.isFinite(nowMs)) {
    if ((Number.isFinite(spObservedMs) && spObservedMs > nowMs + maxFutureSkewMs) ||
        (Number.isFinite(journalObservedMs) && journalObservedMs > nowMs + maxFutureSkewMs)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_FUTURE_NO_WRITE', no_send: true };
    }
    if (Number.isFinite(spObservedMs) && nowMs - spObservedMs > maxAgeMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_STALE_NO_WRITE', no_send: true };
    }
  }
  return {
    ok: true,
    task_token: taskToken,
    task_id: taskId,
    requested_model: expectedModel,
    response: responseResult.response,
    journal_file: journalFile,
    journal_sha256: journalBytes ? hash(journalBytes) : (journal.journal_sha256 || null),
    events_file: eventsFile,
    events_sha256: journal.events_sha256,
    response_sha256: responseSha256,
    response_chars: journal.response_chars,
    structured_decision_sha256: decisionSha256,
    conversation_id: conversationId,
    local_invocation_id: localInvocationId,
    observed_model: expectedModel,
    observed_at: Number.isFinite(journalObservedMs) ? new Date(journalObservedMs).toISOString() : null,
    decision_payload: decisionPayload
  };
}

// Verify externally produced public AGY journal/events/response evidence
// without reading private data roots or trusting caller-supplied `verified`.
function verifyIsolatedPublicEvidenceObject({
  evidence,
  response: expectedResponse = null,
  dataRoot,
  taskToken,
  taskId,
  conversationId,
  localInvocationId,
  expectedModel,
  responseSha256,
  eventsSha256 = null,
  decisionSha256,
  bindDecisionSha256 = decisionSha256,
  maxAgeMs = ISOLATED_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = ISOLATED_MAX_FUTURE_SKEW_MS,
  observedAt = null,
  now
}) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
      evidence.verified === false || evidence.kind !== 'PUBLIC_AGY_DECISION_EVIDENCE' ||
      evidence.schema_version !== 1 || evidence.terminal_verifiable !== true ||
      evidence.truncated === true || evidence.redacted === true ||
      evidence.diagnostic_only === true || evidence.length_verified !== true ||
      evidence.sha256_verified !== true || evidence.model_verified !== true ||
      evidence.visible_response_truncated === true || evidence.events_truncated === true ||
      (evidence.events_dropped_count || 0) !== 0 ||
      evidence.exit_code !== 0 || evidence.status !== 'COMPLETED' ||
      evidence.submission_state !== 'SUBMITTED' || evidence.no_retry !== true ||
      evidence.executor !== 'agy-cli' || evidence.phase !== 'agent' || evidence.mode !== 'Agent' ||
      evidence.task_token !== taskToken || evidence.task_id !== taskId ||
      evidence.conversation_id !== conversationId ||
      evidence.local_invocation_id !== localInvocationId ||
      evidence.requested_model !== expectedModel || evidence.observed_model !== expectedModel ||
      evidence.response_sha256 !== responseSha256 ||
      (!SHA256_RE.test(responseSha256 || '') || !SHA256_RE.test(decisionSha256 || '')) ||
      (eventsSha256 !== null && eventsSha256 !== undefined && evidence.events_sha256 !== eventsSha256) ||
      !SHA256_RE.test(evidence.events_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
  }
  const rootCheck = dataRoot ? checkIsolatedDataRoot(dataRoot) : null;
  if (!rootCheck || !rootCheck.ok) {
    return { ok: false, code: rootCheck ? rootCheck.code : 'ISOLATED_DATA_ROOT_REQUIRED_NO_SEND', no_send: true };
  }
  if (!Array.isArray(evidence.events) || evidence.events.length === 0 ||
      (evidence.journal_file !== undefined && normPlatformPath(evidence.journal_file) !==
        normPlatformPath(path.join(rootCheck.resolved, 'state', 'agy-cli', taskToken + '.agent.json'))) ||
      (evidence.events_file !== undefined && normPlatformPath(evidence.events_file) !==
        normPlatformPath(path.join(rootCheck.resolved, 'state', 'agy-cli', taskToken + '.agent.events.jsonl')))) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
  }
  const rawResponse = evidence.visible_response;

  if (expectedResponse !== null && expectedResponse !== undefined && typeof expectedResponse === 'string' && expectedResponse !== rawResponse) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_RESPONSE_HASH_MISMATCH_NO_WRITE', no_send: true };
  }
  const boundDecision = parsePublicDecisionResponse(rawResponse, { taskToken, taskId, decisionSha256, bindingSha256: bindDecisionSha256 });
  if (!boundDecision || boundDecision.conversation_id !== conversationId ||
      boundDecision.local_invocation_id !== localInvocationId ||
      boundDecision.model !== expectedModel ||
      ((Number.isSafeInteger(evidence.response_chars) ? evidence.response_chars : null) !== rawResponse.length) ||
      hash(rawResponse) !== responseSha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_RESPONSE_HASH_MISMATCH_NO_WRITE', no_send: true };
  }
  if (Array.isArray(evidence.events) && evidence.events.length > 0) {
    let parsedEvents;
    let responseResult;
    try {
      const eventLines = evidence.events.map((event) => JSON.stringify(event));
      parsedEvents = parsePublicAgyEventsLines(eventLines);
      responseResult = resolvePublicAgyResultResponse(parsedEvents, {
        responseSha256,
        responseChars: rawResponse.length
      });
    } catch {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVENTS_INVALID_NO_WRITE', no_send: true };
    }
    if (!responseResult.ok) return responseResult;
    const eventsBytes = Buffer.from(evidence.events.map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8');
    if (hash(eventsBytes) !== evidence.events_sha256) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVENTS_CHANGED_NO_WRITE', no_send: true };
    }
    const reduced = agyContract.reduceStreamEvents(parsedEvents.events, {
      requestedModel: expectedModel,
      taskToken,
      phase: 'agent'
    });
    if (reduced.result_status !== 'SUCCESS' || reduced.result_is_error === true ||
        reduced.conversation_mismatch === true || reduced.conversation_id !== conversationId ||
        reduced.observed_model !== expectedModel || reduced.model_verified !== true ||
        reduced.visible_response_complete !== true || reduced.response_sha256 !== responseSha256 ||
        reduced.response_chars !== rawResponse.length || reduced.terminal_last_line_token !== true) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_STREAM_INVALID_NO_WRITE', no_send: true };
    }
  }
  const decisionPayload = boundDecision.decision_payload;
  const spObservedMs = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
  const nowMs = now === undefined ? null : parseNowMs(now);
  const evObservedMs = typeof evidence.observed_at === 'string' ? Date.parse(evidence.observed_at) : NaN;
  if (Number.isFinite(spObservedMs) && Number.isFinite(evObservedMs) &&
      Math.abs(spObservedMs - evObservedMs) > 1000) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_OBSERVATION_MISMATCH_NO_WRITE', no_send: true };
  }
  if (nowMs !== null && Number.isFinite(nowMs)) {
    if ((Number.isFinite(spObservedMs) && spObservedMs > nowMs + maxFutureSkewMs) ||
        (Number.isFinite(evObservedMs) && evObservedMs > nowMs + maxFutureSkewMs)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_FUTURE_NO_WRITE', no_send: true };
    }
    if (Number.isFinite(spObservedMs) && nowMs - spObservedMs > maxAgeMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_STALE_NO_WRITE', no_send: true };
    }
  }
  return {
    ok: true,
    task_token: taskToken,
    task_id: taskId,
    requested_model: expectedModel,
    journal_sha256: evidence.journal_sha256 || null,
    events_sha256: evidence.events_sha256,
    response_sha256: responseSha256,
    response_chars: rawResponse.length,
    structured_decision_sha256: decisionSha256,
    conversation_id: conversationId,
    local_invocation_id: localInvocationId,
    observed_model: expectedModel,
    observed_at: Number.isFinite(evObservedMs) ? new Date(evObservedMs).toISOString() : null,
    decision_payload: decisionPayload
  };
}

function resolveIsolatedPublicDecisionEvidence({
  decision,
  context,
  dataRoot,
  options = {}
}) {
  const sp = decision.agy_session_proof;

  const filter = normalizePublicDecisionEvidenceFilter(options.publicEvidenceFilter);
  if (filter?.invalid) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_FILTER_INVALID_NO_WRITE', no_send: true };
  }
  const deputy = canonicalControllerIdentity(context.deputy_controller);
  const expectedModel = agyContract.ALLOWED_MODELS[deputy?.model]?.model;
  const expectedSpModel = sp?.model === expectedModel || sp?.model === deputy?.model
    ? expectedModel
    : null;
  if (!expectedSpModel) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_MISMATCH_NO_WRITE', no_send: true };
  }
  const shared = {
    dataRoot,
    response: options.publicAgyResponse,
    taskToken: context.task_token,
    taskId: context.task_id,
    conversationId: sp.conversation_id,
    localInvocationId: sp.local_invocation_id,
    expectedModel,
    responseSha256: sp.response_sha256,
    eventsSha256: sp.events_sha256 ?? null,
    decisionSha256: context.decision_sha256,
    bindDecisionSha256: computeIsolatedDecisionBindingSha256(decision),
    maxAgeMs: options.maxDecisionAgeMs ?? ISOLATED_MAX_DECISION_AGE_MS,
    maxFutureSkewMs: options.maxFutureSkewMs ?? ISOLATED_MAX_FUTURE_SKEW_MS,
    observedAt: sp.observed_at,
    now: options.now
  };
  let checked;
  if (options.publicAgyEvidence !== undefined && options.publicAgyEvidence !== null) {
    checked = verifyIsolatedPublicEvidenceObject({ ...shared, evidence: options.publicAgyEvidence });
    if (checked.ok) {
      const disk = verifyIsolatedPublicAgyJournal(shared);
      if (!disk.ok || disk.response_sha256 !== checked.response_sha256 ||
          disk.events_sha256 !== checked.events_sha256 ||
          (checked.journal_sha256 && disk.journal_sha256 !== checked.journal_sha256)) {
        return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_CONFLICT_NO_WRITE', no_send: true };
      }
    }
    if (checked.ok && filter && !matchesPublicDecisionEvidenceFilter(filter, checked)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
    }
    if (checked.ok && options.publicAgyJournal !== undefined && options.publicAgyJournal !== null) {
      const journalChecked = verifyIsolatedPublicAgyJournal({ ...shared, journal: options.publicAgyJournal });
      if (!journalChecked.ok || journalChecked.response_sha256 !== checked.response_sha256 ||
          journalChecked.events_sha256 !== checked.events_sha256 ||
          journalChecked.structured_decision_sha256 !== checked.structured_decision_sha256) {
        return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_CONFLICT_NO_WRITE', no_send: true };
      }
    }
    return checked;
  }
  if (options.publicAgyJournal !== undefined && options.publicAgyJournal !== null) {
    checked = verifyIsolatedPublicAgyJournal({ ...shared, journal: options.publicAgyJournal });
    if (checked.ok && filter && !matchesPublicDecisionEvidenceFilter(filter, checked)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
    }
    return checked;
  }
  if (typeof dataRoot === 'string' && dataRoot.trim() &&
      checkIsolatedDataRoot(dataRoot).ok &&
      agyContract.isValidUuid(shared.conversationId) &&
      agyContract.isValidLocalInvocationId(shared.localInvocationId)) {
    checked = verifyIsolatedPublicAgyJournal(shared);
    if (checked.ok && filter && !matchesPublicDecisionEvidenceFilter(filter, checked)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
    }
    return checked;
  }
  return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_REQUIRED_NO_WRITE', no_send: true };
}

function validateStructuredIsolatedDecision(decision, context, options = {}) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_REQUIRED_NO_WRITE', no_send: true };
  }
  if (decision.schema_version !== 1 ||
      decision.kind !== 'ISOLATED_DEPUTY_DECISION' ||
      decision.mode !== 'ISOLATED_DEPUTY_DISPATCH') {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_SCHEMA_INVALID_NO_WRITE', no_send: true };
  }
  if (decision.production_handover_committed !== false ||
      decision.no_auto_send !== true ||
      decision.no_retry !== true) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_SAFETY_FLAG_INVALID_NO_WRITE', no_send: true };
  }
  if (!context ||
      decision.task_id !== context.task_id ||
      decision.task_token !== context.task_token ||
      decision.plan_token !== context.plan_token ||
      decision.request_id !== context.request_id ||
      decision.target_batch_id !== context.target_batch_id ||
      normalizeWorkspaceCompare(decision.target_workspace) !== normalizeWorkspaceCompare(context.target_workspace)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_BINDING_MISMATCH_NO_WRITE', no_send: true };
  }
  if (!SHA256_RE.test(decision.body_sha256 || '') ||
      decision.body_sha256 !== context.body_sha256 ||
      !SHA256_RE.test(decision.runner_manifest_sha256 || '') ||
      decision.runner_manifest_sha256 !== context.runner_manifest_sha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_HASH_MISMATCH_NO_WRITE', no_send: true };
  }
  const origin = canonicalControllerIdentity(context.origin_controller);
  const deputy = canonicalControllerIdentity(context.deputy_controller);
  if (!origin || !deputy ||
      !controllerIdentityEqual(decision.origin_controller, origin) ||
      !controllerIdentityEqual(decision.deputy_controller, deputy) ||
      decision.origin_session_id !== origin.session_id ||
      decision.deputy_session_id !== deputy.session_id ||
      decision.deputy_session_id === decision.origin_session_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_CONTROLLER_MISMATCH_NO_WRITE', no_send: true };
  }
  const modelSpec = agyContract.ALLOWED_MODELS[deputy.model];
  if (!modelSpec || agyContract.providerGroupOf(modelSpec.model) !== 'gemini') {
    return { ok: false, code: 'ISOLATED_DEPUTY_MUST_BE_AGY_GEMINI_NO_WRITE', no_send: true };
  }
  const issuedMs = typeof decision.issued_at === 'string' ? Date.parse(decision.issued_at) : NaN;
  const ctxIssuedMs = typeof context.decision_issued_at === 'string' ? Date.parse(context.decision_issued_at) : NaN;
  if (!Number.isFinite(issuedMs) || !Number.isFinite(ctxIssuedMs) || issuedMs !== ctxIssuedMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_TIMESTAMP_INVALID_NO_WRITE', no_send: true };
  }
  const sp = decision.agy_session_proof;
  if (!sp || typeof sp !== 'object' || Array.isArray(sp)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_UNVERIFIED_NO_WRITE', no_send: true };
  }
  if (typeof sp.source !== 'string' || !sp.source.trim()) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_PROVENANCE_REQUIRED_NO_WRITE', no_send: true };
  }
  if (sp.client_kind !== 'agy-cli' ||
      sp.session_id !== deputy.session_id ||
      sp.logical_controller_id !== deputy.logical_controller_id ||
      (sp.model !== deputy.model && sp.model !== modelSpec.model)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_MISMATCH_NO_WRITE', no_send: true };
  }
  if (!AGY_INVOCATION_RE.test(sp.local_invocation_id || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_INVOCATION_INVALID_NO_WRITE', no_send: true };
  }
  if (!SHA256_RE.test(sp.events_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_HASH_INVALID_NO_WRITE', no_send: true };
  }
  if (!SHA256_RE.test(sp.response_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_HASH_INVALID_NO_WRITE', no_send: true };
  }
  const computedSha = computeIsolatedDecisionSha256(decision);
  if (!SHA256_RE.test(context.decision_sha256 || '') || computedSha !== context.decision_sha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_SHA256_MISMATCH_NO_WRITE', no_send: true };
  }
  const bindingSha256 = computeIsolatedDecisionBindingSha256(decision);
  const spObservedMs = typeof sp.observed_at === 'string' ? Date.parse(sp.observed_at) : NaN;
  if (!Number.isFinite(spObservedMs)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_TIMESTAMP_INVALID_NO_WRITE', no_send: true };
  }
  if (options.checkFreshness !== false) {
    const nowMs = parseNowMs(options.now);
    const maxAgeMs = options.maxDecisionAgeMs ?? ISOLATED_MAX_DECISION_AGE_MS;
    const maxSkewMs = options.maxFutureSkewMs ?? ISOLATED_MAX_FUTURE_SKEW_MS;
    if (nowMs === null) {
      return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_TIMESTAMP_INVALID_NO_WRITE', no_send: true };
    }
    if (issuedMs > nowMs + maxSkewMs || spObservedMs > nowMs + maxSkewMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_FUTURE_NO_SEND', no_send: true };
    }
    if (nowMs - issuedMs > maxAgeMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND', no_send: true };
    }
    if (nowMs - spObservedMs > maxAgeMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_AGY_SESSION_STALE_NO_SEND', no_send: true };
    }
  }
  const verifiedEvidence = resolveIsolatedPublicDecisionEvidence({
    decision,
    context: { ...context, decision_sha256: computedSha },
    dataRoot: options.dataRoot,
    options
  });
  if (!verifiedEvidence.ok) return verifiedEvidence;
  if (verifiedEvidence.task_token !== context.task_token ||
      verifiedEvidence.task_id !== context.task_id ||
      (verifiedEvidence.conversation_id !== undefined && verifiedEvidence.conversation_id !== sp.conversation_id) ||
      (verifiedEvidence.local_invocation_id !== undefined && verifiedEvidence.local_invocation_id !== sp.local_invocation_id) ||
      (verifiedEvidence.requested_model !== undefined && verifiedEvidence.requested_model !== modelSpec.model) ||
      (verifiedEvidence.observed_model !== undefined && verifiedEvidence.observed_model !== modelSpec.model) ||
      verifiedEvidence.response_sha256 !== sp.response_sha256 ||
      (sp.events_sha256 !== undefined && verifiedEvidence.events_sha256 !== sp.events_sha256)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_EVIDENCE_MISMATCH_NO_WRITE', no_send: true };
  }
  if (verifiedEvidence.decision_payload &&
      computeIsolatedDecisionBindingSha256(verifiedEvidence.decision_payload) !==
      computeIsolatedDecisionBindingSha256(decision)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PUBLIC_AGY_DECISION_NOT_BOUND_NO_WRITE', no_send: true };
  }
  return { ok: true, decision_sha256: computedSha, session_proof: sp, public_evidence: verifiedEvidence };
}

function computeIsolatedDeputyRequestSha256(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return null;
  const origin = canonicalControllerIdentity(request.origin_controller);
  const deputy = canonicalControllerIdentity(request.deputy_controller);
  const bodySha256 = typeof request.body === 'string' ? hash(request.body) : request.body_sha256;
  if (!origin || !deputy || !SHA256_RE.test(bodySha256 || '')) return null;
  return hash(JSON.stringify({
    schema_version: 1,
    mode: 'ISOLATED_DEPUTY_DISPATCH',
    task_id: request.task_id,
    task_token: request.task_token,
    plan_token: request.plan_token,
    request_id: request.request_id,
    target_workspace: request.target_workspace,
    target_batch_id: request.target_batch_id,
    decision_issued_at: request.decision_issued_at,
    decision_sha256: request.decision_sha256,
    runner_manifest_sha256: request.runner_manifest_sha256,
    body_sha256: bodySha256,
    origin_controller: origin,
    deputy_controller: deputy
  }));
}

function parseNowMs(nowOption) {
  const raw = typeof nowOption === 'function' ? nowOption() : nowOption;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return Date.now();
}

function isIsolatedDeputyRecord(record, messageId, options = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const route = record.isolated_deputy_route;
  if (record.schema_version !== 2 || record.message_id !== messageId) return false;
  if (!route || typeof route !== 'object' || Array.isArray(route)) return false;
  if (route.schema_version !== 1 || route.mode !== 'ISOLATED_DEPUTY_DISPATCH') return false;
  if (route.production_handover_committed !== false) return false;
  if (!['ISOLATED_DEPUTY_ACCEPTED_NOT_SENT', 'ISOLATED_DEPUTY_DISPATCH_INTENT',
    'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND', 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY']
    .includes(record.delivery_state)) return false;
  if (typeof record.original_body !== 'string' || typeof record.final_body !== 'string') return false;
  if (hash(record.original_body) !== record.original_body_sha256 ||
      hash(record.final_body) !== record.final_body_sha256) return false;
  if (route.body_sha256 !== record.original_body_sha256) return false;
  if (typeof route.anchored_ack !== 'string' ||
      record.final_body !== record.original_body + '\n\nISOLATED_DEPUTY_DECISION ' + route.anchored_ack) return false;
  if (record.identity_sha256 !== canonicalIdentityDigest(record, messageId)) return false;
  if (!controllerIdentityEqual(record.controller_identity, route.deputy_controller) ||
      !controllerIdentityEqual(record.origin_controller, route.origin_controller)) return false;
  const decCheck = validateStructuredIsolatedDecision(route.structured_decision, {
    task_id: route.task_id,
    task_token: route.task_token,
    plan_token: route.plan_token,
    request_id: route.request_id,
    target_workspace: route.target_workspace,
    target_batch_id: route.target_batch_id,
    body_sha256: route.body_sha256,
    runner_manifest_sha256: route.runner_manifest_sha256,
    decision_sha256: route.decision_sha256,
    decision_issued_at: route.decision_issued_at,
    origin_controller: route.origin_controller,
    deputy_controller: route.deputy_controller
  }, { checkFreshness: false, ...options });
  if (!decCheck.ok) return false;
  return true;
}

function validateIsolatedDeputyRequest(request, options = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_REQUEST_INVALID_NO_WRITE', no_send: true };
  }
  if (request.schema_version !== 1 || request.mode !== 'ISOLATED_DEPUTY_DISPATCH') {
    return { ok: false, code: 'ISOLATED_DEPUTY_SCHEMA_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.task_id !== 'string' || !TASK_ID_RE.test(request.task_id)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_TASK_ID_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.task_token !== 'string' || !TOKEN_RE.test(request.task_token)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_TASK_TOKEN_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.plan_token !== 'string' || !TOKEN_RE.test(request.plan_token) ||
      request.plan_token === request.task_token) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PLAN_TOKEN_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.request_id !== 'string' || !TOKEN_RE.test(request.request_id)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_REQUEST_ID_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.target_workspace !== 'string' || !request.target_workspace.trim()) {
    return { ok: false, code: 'ISOLATED_DEPUTY_WORKSPACE_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.target_batch_id !== 'string' || !/^[A-Z0-9_]{10,110}$/.test(request.target_batch_id)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_BATCH_ID_INVALID_NO_WRITE', no_send: true };
  }
  if (typeof request.body !== 'string' || !request.body.length || request.body.includes('\u0000')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_BODY_INVALID_NO_WRITE', no_send: true };
  }
  const bodySha256 = hash(request.body);
  if (!SHA256_RE.test(request.body_sha256 || '') || request.body_sha256 !== bodySha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_BODY_SHA256_MISMATCH_NO_WRITE', no_send: true };
  }
  if (!SHA256_RE.test(request.decision_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_SHA256_INVALID_NO_WRITE', no_send: true };
  }
  if (!SHA256_RE.test(request.runner_manifest_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_MANIFEST_SHA256_INVALID_NO_WRITE', no_send: true };
  }
  const issuedMs = typeof request.decision_issued_at === 'string' ? Date.parse(request.decision_issued_at) : NaN;
  const nowMs = parseNowMs(options.now);
  const maxAgeMs = options.maxDecisionAgeMs ?? ISOLATED_MAX_DECISION_AGE_MS;
  const maxSkewMs = options.maxFutureSkewMs ?? ISOLATED_MAX_FUTURE_SKEW_MS;
  if (!Number.isFinite(issuedMs) || nowMs === null) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_TIMESTAMP_INVALID_NO_WRITE', no_send: true };
  }
  if (issuedMs > nowMs + maxSkewMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_FUTURE_NO_SEND', no_send: true };
  }
  if (nowMs - issuedMs > maxAgeMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND', no_send: true };
  }
  const originCheck = validateControllerIdentity(request.origin_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!originCheck.ok || originCheck.normalized.client_kind !== 'codex') {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_CONTROLLER_INVALID_NO_WRITE', no_send: true };
  }
  const deputyCheck = validateControllerIdentity(request.deputy_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!deputyCheck.ok) {
    return { ok: false, code: deputyCheck.code, no_send: true };
  }
  if (deputyCheck.normalized.client_kind !== 'agy-cli') {
    return { ok: false, code: 'ISOLATED_DEPUTY_MUST_BE_AGY_GEMINI_NO_WRITE', no_send: true };
  }
  if (deputyCheck.normalized.logical_controller_id !== originCheck.normalized.logical_controller_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_LOGICAL_ID_MISMATCH_NO_WRITE', no_send: true };
  }
  if (deputyCheck.normalized.session_id === originCheck.normalized.session_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_SESSION_COLLISION_NO_WRITE', no_send: true };
  }
  const decisionCheck = validateStructuredIsolatedDecision(request.structured_decision, {
    task_id: request.task_id,
    task_token: request.task_token,
    plan_token: request.plan_token,
    request_id: request.request_id,
    target_workspace: request.target_workspace,
    target_batch_id: request.target_batch_id,
    body_sha256: bodySha256,
    runner_manifest_sha256: request.runner_manifest_sha256,
    decision_sha256: request.decision_sha256,
    decision_issued_at: new Date(issuedMs).toISOString(),
    origin_controller: originCheck.normalized,
    deputy_controller: deputyCheck.normalized
  }, {
    now: options.now,
    maxDecisionAgeMs: options.maxDecisionAgeMs,
    maxFutureSkewMs: options.maxFutureSkewMs,
    checkFreshness: true,
    ...(options.dataRoot !== undefined ? { dataRoot: options.dataRoot } : {}),
    ...(options.publicAgyResponse !== undefined ? { publicAgyResponse: options.publicAgyResponse } : {}),
    ...(options.publicAgyEvidence !== undefined ? { publicAgyEvidence: options.publicAgyEvidence } : {}),
    ...(options.publicAgyJournal !== undefined ? { publicAgyJournal: options.publicAgyJournal } : {}),
    ...(options.publicEvidenceFilter !== undefined ? { publicEvidenceFilter: options.publicEvidenceFilter } : {})
  });
  const expectedReqSha = computeIsolatedDeputyRequestSha256(request);
  if (!SHA256_RE.test(request.request_sha256 || '') || request.request_sha256 !== expectedReqSha) {
    return { ok: false, code: 'ISOLATED_DEPUTY_REQUEST_SHA256_MISMATCH_NO_WRITE', no_send: true };
  }
  if (!decisionCheck.ok) {
    return decisionCheck;
  }
  return {
    ok: true,
    bodySha256,
    decisionIssuedAt: new Date(issuedMs).toISOString(),
    originController: originCheck.normalized,
    deputyController: deputyCheck.normalized
  };
}

function ingestIsolatedDeputyRequest(request, options = {}) {
  const rootCheck = checkIsolatedDataRoot(options.dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_send: true };
  const dataRoot = rootCheck.resolved;
  const now = options.now || isoNow;
  const checked = validateIsolatedDeputyRequest(request, {
    now,
    maxDecisionAgeMs: options.maxDecisionAgeMs,
    ...(options.publicAgyResponse !== undefined ? { publicAgyResponse: options.publicAgyResponse } : {}),
    ...(options.publicAgyEvidence !== undefined ? { publicAgyEvidence: options.publicAgyEvidence } : {}),
    ...(options.publicAgyJournal !== undefined ? { publicAgyJournal: options.publicAgyJournal } : {}),
    ...(options.publicEvidenceFilter !== undefined ? { publicEvidenceFilter: options.publicEvidenceFilter } : {}),
    dataRoot
  });
  if (!checked.ok) return checked;


  const messageId = (() => {
    const hex = hash(JSON.stringify([
      request.task_token, request.request_id, checked.deputyController.session_id, checked.bodySha256
    ])).slice(0, 32).toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  })();
  const requestIdentitySha256 = hash(JSON.stringify({
    task_token: request.task_token,
    task_id: request.task_id,
    plan_token: request.plan_token,
    request_id: request.request_id,
    target_workspace: request.target_workspace,
    target_batch_id: request.target_batch_id,
    origin_controller: checked.originController,
    deputy_controller: checked.deputyController,
    body_sha256: checked.bodySha256,
    decision_sha256: request.decision_sha256,
    runner_manifest_sha256: request.runner_manifest_sha256
  }));
  const anchoredAck = JSON.stringify({
    body_sha256: checked.bodySha256,
    decision: 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT',
    decision_issued_at: checked.decisionIssuedAt,
    decision_sha256: request.decision_sha256,
    deputy_session_id: checked.deputyController.session_id,
    message_id: messageId,
    no_auto_send: true,
    no_retry: true,
    origin_session_id: checked.originController.session_id,
    plan_token: request.plan_token,
    production_handover_committed: false,
    request_id: request.request_id,
    runner_manifest_sha256: request.runner_manifest_sha256,
    task_id: request.task_id,
    task_token: request.task_token
  });
  const finalBody = request.body + '\n\nISOLATED_DEPUTY_DECISION ' + anchoredAck;
  const filePath = recordPath(dataRoot, messageId);
  const record = {
    schema_version: 2,
    message_id: messageId,
    kind: 'system_event',
    source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: checked.deputyController.session_id },
    project_id: 'Multiagent_Loop',
    task_id: request.task_id,
    run_id: request.request_id,
    controller_identity: checked.deputyController,
    origin_controller: checked.originController,
    created_at: now(),
    received_at: now(),
    original_body: request.body,
    original_body_sha256: checked.bodySha256,
    identity_sha256: null,
    system_information: null,
    receipt_levels: receiptLevels(),
    final_body: finalBody,
    final_body_sha256: hash(finalBody),
    delivery_state: 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT',
    recipient_received: false,
    recipient_processed: false,
    no_auto_send: true,
    no_retry: true,
    isolated_deputy_route: {
      schema_version: 1,
      mode: 'ISOLATED_DEPUTY_DISPATCH',
      task_id: request.task_id,
      task_token: request.task_token,
      plan_token: request.plan_token,
      request_id: request.request_id,
      request_sha256: request.request_sha256,
      request_identity_sha256: requestIdentitySha256,
      target_workspace: request.target_workspace,
      target_batch_id: request.target_batch_id,
      origin_controller: checked.originController,
      deputy_controller: checked.deputyController,
      body_sha256: checked.bodySha256,
      decision_issued_at: checked.decisionIssuedAt,
      decision_sha256: request.decision_sha256,
      structured_decision: canonicalJsonValue(request.structured_decision),
      runner_manifest_sha256: request.runner_manifest_sha256,
      anchored_ack: anchoredAck,
      no_auto_send: true,
      no_retry: true,
      production_handover_committed: false
    }
  };
  const envelopeIdentitySha256 = canonicalIdentityDigest(record, messageId);
  record.identity_sha256 = envelopeIdentitySha256;
  if (!fs.existsSync(filePath)) {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      writeRecordExclusive(filePath, record);
      return {
        ok: true,
        code: 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT',
        message_id: messageId,
        identity_sha256: envelopeIdentitySha256,
        request_identity_sha256: requestIdentitySha256,
        decision_sha256: request.decision_sha256,
        runner_manifest_sha256: request.runner_manifest_sha256,
        original_body_sha256: checked.bodySha256,
        final_body_sha256: record.final_body_sha256,
        no_auto_send: true,
        no_retry: true,
        recipient_received: false,
        recipient_processed: false,
        production_handover_committed: false
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        return {
          ok: false,
          code: 'ISOLATED_DEPUTY_RECORD_WRITE_FAILED_NO_WRITE',
          error_code: error?.code || 'WRITE_FAILED',
          message_id: messageId,
          no_send: true
        };
      }
    }
  }
  let existing;
  try { existing = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { existing = null; }

  if (!isIsolatedDeputyRecord(existing, messageId, { dataRoot })) {
    return { ok: false, code: 'ISOLATED_DEPUTY_CONFLICT_NO_RETRY', message_id: messageId, no_send: true };
  }
  const route = existing.isolated_deputy_route;
  const same = existing.identity_sha256 === envelopeIdentitySha256 &&
    existing.original_body_sha256 === checked.bodySha256 &&
    existing.final_body_sha256 === record.final_body_sha256 &&
    existing.task_id === request.task_id &&
    existing.run_id === request.request_id &&
    route.request_identity_sha256 === requestIdentitySha256 &&
    route.request_sha256 === request.request_sha256 &&
    route.decision_issued_at === checked.decisionIssuedAt &&
    route.decision_sha256 === request.decision_sha256 &&
    JSON.stringify(canonicalJsonValue(route.structured_decision)) ===
      JSON.stringify(canonicalJsonValue(request.structured_decision)) &&
    route.runner_manifest_sha256 === request.runner_manifest_sha256 &&
    route.anchored_ack === anchoredAck;
  return same
    ? {
        ok: true,
        code: 'ISOLATED_DEPUTY_ALREADY_ACCEPTED_NO_SEND',
        message_id: messageId,
        identity_sha256: envelopeIdentitySha256,
        request_identity_sha256: requestIdentitySha256,
        decision_sha256: request.decision_sha256,
        runner_manifest_sha256: request.runner_manifest_sha256,
        original_body_sha256: checked.bodySha256,
        final_body_sha256: existing.final_body_sha256,
        delivery_state: existing.delivery_state,
        no_auto_send: true,
        no_retry: true,
        recipient_received: existing.recipient_received,
        recipient_processed: existing.recipient_processed,
        production_handover_committed: false
      }
    : { ok: false, code: 'ISOLATED_DEPUTY_CONFLICT_NO_RETRY', message_id: messageId, no_send: true };
}

function readIsolatedDeputyDispatch(messageId, options = {}) {
  const rootCheck = checkIsolatedDataRoot(options.dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_retry: true };
  const publicOptions = {
    dataRoot: rootCheck.resolved,
    ...(options.publicAgyResponse !== undefined ? { publicAgyResponse: options.publicAgyResponse } : {}),
    ...(options.publicAgyEvidence !== undefined ? { publicAgyEvidence: options.publicAgyEvidence } : {}),
    ...(options.publicAgyJournal !== undefined ? { publicAgyJournal: options.publicAgyJournal } : {}),
    ...(options.publicEvidenceFilter !== undefined ? { publicEvidenceFilter: options.publicEvidenceFilter } : {})
  };
  if (typeof messageId !== 'string' || !UUID.test(messageId)) {
    return { ok: false, code: 'MESSAGE_ID_INVALID', no_retry: true };
  }
  const filePath = recordPath(rootCheck.resolved, messageId);
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
      return { ok: false, code: 'ISOLATED_DEPUTY_RECORD_UNSAFE_NO_RETRY', no_retry: true };
    }
    const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isIsolatedDeputyRecord(record, messageId, { dataRoot: rootCheck.resolved, ...publicOptions })) {
      return { ok: false, code: 'ISOLATED_DEPUTY_RECORD_INVALID_NO_RETRY', no_retry: true };
    }
    return { ok: true, code: 'ISOLATED_DEPUTY_DISPATCH_READ', record, file_path: filePath };
  } catch (error) {
    return {
      ok: false,
      code: error?.code === 'ENOENT' ? 'MESSAGE_NOT_FOUND' : 'MESSAGE_RECORD_UNREADABLE',
      no_retry: true
    };
  }
}

function validateAuthSnapshotForIsolatedIntent(authSnapshot, route) {
  if (!authSnapshot || typeof authSnapshot !== 'object' || Array.isArray(authSnapshot)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_AUTH_SNAPSHOT_REQUIRED_NO_SEND' };
  }
  if (authSnapshot.quota_decision_code !== 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED') {
    return { ok: false, code: 'ISOLATED_DEPUTY_QUOTA_AUTH_REQUIRED_NO_SEND' };
  }
  const originProofSha = authSnapshot.origin_proof_sha256 || authSnapshot.receiver_proof_sha256;
  if (!SHA256_RE.test(originProofSha || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_PROOF_HASH_REQUIRED_NO_SEND' };
  }
  if (authSnapshot.isolated_quiescence_verified !== true && authSnapshot.boundary_ok !== true) {
    return { ok: false, code: 'ISOLATED_DEPUTY_QUIESCENCE_AUTH_REQUIRED_NO_SEND' };
  }
  if (authSnapshot.production_handover_committed !== false) {
    return { ok: false, code: 'ISOLATED_DEPUTY_PRODUCTION_HANDOVER_FORBIDDEN_NO_SEND' };
  }
  if (authSnapshot.decision_sha256 !== undefined && authSnapshot.decision_sha256 !== route.decision_sha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_MISMATCH_NO_SEND' };
  }
  if (authSnapshot.runner_manifest_sha256 !== undefined &&
      authSnapshot.runner_manifest_sha256 !== route.runner_manifest_sha256) {
    return { ok: false, code: 'ISOLATED_DEPUTY_MANIFEST_MISMATCH_NO_SEND' };
  }
  if (authSnapshot.envelope_sha256 !== undefined && !SHA256_RE.test(authSnapshot.envelope_sha256 || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ENVELOPE_HASH_INVALID_NO_SEND' };
  }
  return { ok: true, originProofSha };
}

function beginIsolatedDeputyDispatch(messageId, options = {}) {
  const rootCheck = checkIsolatedDataRoot(options.dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_retry: true };
  if (typeof messageId !== 'string' || !UUID.test(messageId)) {
    return { ok: false, code: 'MESSAGE_ID_INVALID', no_retry: true };
  }
  const dataRoot = rootCheck.resolved;
  const loaded = readIsolatedDeputyDispatch(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const initialRoute = loaded.record.isolated_deputy_route;
  const authCheck = validateAuthSnapshotForIsolatedIntent(options.authSnapshot, initialRoute);
  if (!authCheck.ok) return { ok: false, code: authCheck.code, message_id: messageId, no_retry: true };

  const filePath = loaded.file_path;
  const lock = filePath + '.isolated-dispatch.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return {
      ok: false,
      code: error?.code === 'EEXIST' ? 'ISOLATED_DEPUTY_LOCKED_NO_SEND' : 'ISOLATED_DEPUTY_LOCK_FAILED_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }
  try {
    const latest = readIsolatedDeputyDispatch(messageId, { dataRoot });
    if (!latest.ok) return latest;
    const current = latest.record;
    if (current.delivery_state !== 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT') {
      return {
        ok: false,
        code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY',
        message_id: messageId,
        delivery_state: current.delivery_state,
        no_retry: true
      };
    }
    if (current.identity_sha256 !== loaded.record.identity_sha256 ||
        current.final_body_sha256 !== loaded.record.final_body_sha256) {
      return { ok: false, code: 'ISOLATED_DEPUTY_STATE_CHANGED_NO_SEND', message_id: messageId, no_retry: true };
    }
    const route = current.isolated_deputy_route;
    const decCheck = validateStructuredIsolatedDecision(route.structured_decision, {
      task_id: route.task_id,
      task_token: route.task_token,
      plan_token: route.plan_token,
      request_id: route.request_id,
      target_workspace: route.target_workspace,
      target_batch_id: route.target_batch_id,
      body_sha256: route.body_sha256,
      runner_manifest_sha256: route.runner_manifest_sha256,
      decision_sha256: route.decision_sha256,
      decision_issued_at: route.decision_issued_at,
      origin_controller: route.origin_controller,
      deputy_controller: route.deputy_controller
    }, {
      dataRoot,
      now: options.now,
      maxDecisionAgeMs: options.maxDecisionAgeMs,
      maxFutureSkewMs: options.maxFutureSkewMs,
      ...(options.publicAgyResponse !== undefined ? { publicAgyResponse: options.publicAgyResponse } : {}),
      ...(options.publicAgyEvidence !== undefined ? { publicAgyEvidence: options.publicAgyEvidence } : {}),
      ...(options.publicAgyJournal !== undefined ? { publicAgyJournal: options.publicAgyJournal } : {}),
      ...(options.publicEvidenceFilter !== undefined ? { publicEvidenceFilter: options.publicEvidenceFilter } : {}),
      checkFreshness: true
    });
    if (!decCheck.ok) {
      return { ok: false, code: decCheck.code, message_id: messageId, no_retry: true };
    }
    const nowMs = parseNowMs(options.now);
    const issuedMs = Date.parse(route.decision_issued_at);
    const maxAgeMs = options.maxDecisionAgeMs ?? ISOLATED_MAX_DECISION_AGE_MS;
    const maxSkewMs = options.maxFutureSkewMs ?? ISOLATED_MAX_FUTURE_SKEW_MS;
    if (nowMs === null || !Number.isFinite(issuedMs) ||
        issuedMs > nowMs + maxSkewMs || nowMs - issuedMs > maxAgeMs) {
      return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND', message_id: messageId, no_retry: true };
    }
    const intentAt = new Date(nowMs).toISOString();
    const authSnapshot = {
      quota_decision_code: options.authSnapshot.quota_decision_code,
      origin_proof_sha256: authCheck.originProofSha,
      receiver_proof_sha256: authCheck.originProofSha,
      isolated_quiescence_verified: true,
      boundary_ok: true,
      production_handover_committed: false,
      ...(options.authSnapshot.envelope_sha256 ? { envelope_sha256: options.authSnapshot.envelope_sha256 } : {})
    };
    const nextRecord = {
      ...current,
      delivery_state: 'ISOLATED_DEPUTY_DISPATCH_INTENT',
      no_retry: true,
      send_intent_at: intentAt,
      send_adapter: 'ISOLATED_DEPUTY_CURSOR_RUNNER',
      recipient_received: false,
      recipient_processed: false,
      isolated_dispatch_intent: {
        auth_snapshot: authSnapshot,
        decision_sha256: route.decision_sha256,
        runner_manifest_sha256: route.runner_manifest_sha256,
        intended_at: intentAt
      }
    };
    delete nextRecord.identity_bound;
    writeRecord(filePath, nextRecord);
    return {
      ok: true,
      code: 'ISOLATED_DEPUTY_DISPATCH_INTENT',
      message_id: messageId,
      task_token: route.task_token,
      task_id: route.task_id,
      decision_sha256: route.decision_sha256,
      runner_manifest_sha256: route.runner_manifest_sha256,
      send_intent_at: intentAt,
      no_retry: true,
      production_handover_committed: false
    };
  } catch (error) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_INTENT_WRITE_FAILED_NO_SEND',
      error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId,
      no_retry: true
    };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function normalizeWorkspaceCompare(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cursorDrivePath = value.match(/^\/([a-z]):[\\/](.*)$/i);
  const normalized = cursorDrivePath
    ? cursorDrivePath[1] + ':\\' + cursorDrivePath[2].replace(/[\\/]+/g, '\\')
    : value;
  const resolved = path.resolve(normalized);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function validateIsolatedReceiptPayload(receiptPayload) {
  if (!receiptPayload || typeof receiptPayload !== 'object' || Array.isArray(receiptPayload)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_INVALID_NO_WRITE' };
  }
  if (receiptPayload.status === 'SHADOW_RECEIPT_CONFIRMED' ||
      receiptPayload.source === 'SHADOW_DEPUTY_ACK' ||
      receiptPayload.confirmed_by === 'restricted_deputy') {
    return { ok: false, code: 'ISOLATED_DEPUTY_STORE_ONLY_RECEIPT_FORBIDDEN_NO_WRITE' };
  }
  if (receiptPayload.status !== undefined && receiptPayload.status !== 'SUBMITTED') {
    return { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_STATUS_INVALID_NO_WRITE' };
  }
  if (typeof receiptPayload.task_token !== 'string' || !TOKEN_RE.test(receiptPayload.task_token) ||
      typeof receiptPayload.task_id !== 'string' || !TASK_ID_RE.test(receiptPayload.task_id) ||
      typeof receiptPayload.workspace !== 'string' || !receiptPayload.workspace.trim() ||
      !SHA256_RE.test(receiptPayload.envelope_sha256 || '') ||
      !SHA256_RE.test(receiptPayload.decision_sha256 || '') ||
      receiptPayload.no_retry !== true ||
      !['CURSOR_USER_TRANSCRIPT_CONFIRMED', 'CURSOR_DOM_SUBMISSION_ACK'].includes(receiptPayload.submission_proof)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_INVALID_NO_WRITE' };
  }
  if (receiptPayload.submission_proof === 'CURSOR_USER_TRANSCRIPT_CONFIRMED' &&
      !UUID.test(receiptPayload.conversation_id || '')) {
    return { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_CONVERSATION_REQUIRED_NO_WRITE' };
  }
  return { ok: true };
}

function recordIsolatedDeputyDispatchResult(messageId, receiptPayload, options = {}) {
  const rootCheck = checkIsolatedDataRoot(options.dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_retry: true };
  if (typeof messageId !== 'string' || !UUID.test(messageId)) {
    return { ok: false, code: 'MESSAGE_ID_INVALID', no_retry: true };
  }
  const payloadCheck = validateIsolatedReceiptPayload(receiptPayload);
  if (!payloadCheck.ok) return { ok: false, code: payloadCheck.code, message_id: messageId, no_retry: true };

  const dataRoot = rootCheck.resolved;
  const loaded = readIsolatedDeputyDispatch(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const filePath = loaded.file_path;
  const lock = filePath + '.isolated-dispatch.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return {
      ok: false,
      code: error?.code === 'EEXIST' ? 'ISOLATED_DEPUTY_LOCKED_NO_WRITE' : 'ISOLATED_DEPUTY_LOCK_FAILED_NO_WRITE',
      message_id: messageId,
      no_retry: true
    };
  }
  try {
    const latest = readIsolatedDeputyDispatch(messageId, { dataRoot });
    if (!latest.ok) return latest;
    const current = latest.record;
    const route = current.isolated_deputy_route;
    if (current.delivery_state === 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY') {
      return {
        ok: false,
        code: 'ISOLATED_DEPUTY_OUTCOME_ALREADY_FINAL_NO_WRITE',
        message_id: messageId,
        delivery_state: current.delivery_state,
        no_retry: true
      };
    }
    if (current.delivery_state === 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND') {
      const existing = current.runner_receipt;
      const same = existing &&
        existing.task_token === receiptPayload.task_token &&
        existing.task_id === receiptPayload.task_id &&
        existing.envelope_sha256 === receiptPayload.envelope_sha256 &&
        existing.decision_sha256 === receiptPayload.decision_sha256 &&
        existing.submission_proof === receiptPayload.submission_proof &&
        (existing.conversation_id ?? null) === (receiptPayload.conversation_id ?? null);
      return same
        ? {
            ok: true,
            code: 'ISOLATED_DEPUTY_RECEIPT_ALREADY_BOUND',
            message_id: messageId,
            receipt_levels: current.receipt_levels,
            recipient_received: current.recipient_received,
            recipient_processed: false,
            production_handover_committed: false,
            no_retry: true
          }
        : { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_CONFLICT_NO_WRITE', message_id: messageId, no_retry: true };
    }
    if (current.delivery_state !== 'ISOLATED_DEPUTY_DISPATCH_INTENT' || current.no_retry !== true) {
      return {
        ok: false,
        code: 'ISOLATED_DEPUTY_RECEIPT_STATE_MISMATCH_NO_WRITE',
        message_id: messageId,
        delivery_state: current.delivery_state,
        no_retry: true
      };
    }
    const intendedEnvelopeSha = current.isolated_dispatch_intent?.auth_snapshot?.envelope_sha256;
    if (receiptPayload.task_token !== route.task_token ||
        receiptPayload.task_id !== route.task_id ||
        normalizeWorkspaceCompare(receiptPayload.workspace) !== normalizeWorkspaceCompare(route.target_workspace) ||
        receiptPayload.decision_sha256 !== route.decision_sha256 ||
        (intendedEnvelopeSha && receiptPayload.envelope_sha256 !== intendedEnvelopeSha)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_RECEIPT_BINDING_MISMATCH_NO_WRITE', message_id: messageId, no_retry: true };
    }
    const levels = {
      L0_TOOL_ACCEPTED: true,
      L1_NEW_TURN: receiptPayload.submission_proof === 'CURSOR_USER_TRANSCRIPT_CONFIRMED',
      L2_ANCHORED_ACK: false,
      L3_EXACT_READBACK: false
    };
    const recordedAt = (options.now || isoNow)();
    const boundReceipt = {
      schema_version: 1,
      status: 'SUBMITTED',
      task_token: receiptPayload.task_token,
      task_id: receiptPayload.task_id,
      workspace: route.target_workspace,
      envelope_sha256: receiptPayload.envelope_sha256,
      decision_sha256: receiptPayload.decision_sha256,
      submission_proof: receiptPayload.submission_proof,
      conversation_id: receiptPayload.conversation_id || null,
      conversation_binding_pending: !receiptPayload.conversation_id,
      transport_journal: receiptPayload.transport_journal || null,
      no_retry: true,
      recorded_at: typeof recordedAt === 'string' ? recordedAt : new Date(recordedAt).toISOString()
    };
    const nextRecord = {
      ...current,
      delivery_state: 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND',
      receipt_levels: levels,
      recipient_received: false,
      recipient_processed: false,
      no_retry: true,
      runner_receipt: boundReceipt,
      isolated_deputy_route: { ...route, production_handover_committed: false }
    };
    delete nextRecord.identity_bound;
    writeRecord(filePath, nextRecord);
    return {
      ok: true,
      code: 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND',
      message_id: messageId,
      task_token: route.task_token,
      task_id: route.task_id,
      submission_proof: boundReceipt.submission_proof,
      envelope_sha256: boundReceipt.envelope_sha256,
      decision_sha256: boundReceipt.decision_sha256,
      receipt_levels: levels,
      recipient_received: false,
      recipient_processed: false,
      production_handover_committed: false,
      no_retry: true
    };
  } catch (error) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_RECEIPT_WRITE_FAILED_NO_WRITE',
      error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId,
      no_retry: true
    };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function recordIsolatedDeputyDispatchUnknown(messageId, errorCode, diagnostic = '', options = {}) {
  const rootCheck = checkIsolatedDataRoot(options.dataRoot);
  if (!rootCheck.ok) return { ok: false, code: rootCheck.code, no_retry: true };
  if (typeof messageId !== 'string' || !UUID.test(messageId) ||
      typeof errorCode !== 'string' || !/^[A-Z][A-Z0-9_]{2,79}$/.test(errorCode)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_UNKNOWN_ARGUMENT_INVALID_NO_WRITE', no_retry: true };
  }
  const dataRoot = rootCheck.resolved;
  const loaded = readIsolatedDeputyDispatch(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const filePath = loaded.file_path;
  const lock = filePath + '.isolated-dispatch.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return {
      ok: false,
      code: error?.code === 'EEXIST' ? 'ISOLATED_DEPUTY_LOCKED_NO_WRITE' : 'ISOLATED_DEPUTY_LOCK_FAILED_NO_WRITE',
      message_id: messageId,
      no_retry: true
    };
  }
  try {
    const latest = readIsolatedDeputyDispatch(messageId, { dataRoot });
    if (!latest.ok) return latest;
    const current = latest.record;
    if (['ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND', 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY']
      .includes(current.delivery_state)) {
      return {
        ok: false,
        code: 'ISOLATED_DEPUTY_OUTCOME_ALREADY_FINAL_NO_WRITE',
        message_id: messageId,
        delivery_state: current.delivery_state,
        no_retry: true
      };
    }
    if (current.delivery_state !== 'ISOLATED_DEPUTY_DISPATCH_INTENT') {
      return {
        ok: false,
        code: 'ISOLATED_DEPUTY_UNKNOWN_STATE_MISMATCH_NO_WRITE',
        message_id: messageId,
        delivery_state: current.delivery_state,
        no_retry: true
      };
    }
    const recordedAt = (options.now || isoNow)();
    const nextRecord = {
      ...current,
      delivery_state: 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY',
      no_retry: true,
      recipient_received: false,
      recipient_processed: false,
      isolated_dispatch_outcome: {
        outcome: 'UNKNOWN',
        error_code: errorCode,
        diagnostic: safeDiagnostic(diagnostic),
        recorded_at: typeof recordedAt === 'string' ? recordedAt : new Date(recordedAt).toISOString()
      },
      isolated_deputy_route: { ...current.isolated_deputy_route, production_handover_committed: false }
    };
    delete nextRecord.identity_bound;
    writeRecord(filePath, nextRecord);
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY',
      message_id: messageId,
      error_code: errorCode,
      diagnostic: nextRecord.isolated_dispatch_outcome.diagnostic,
      recipient_received: false,
      recipient_processed: false,
      production_handover_committed: false,
      no_retry: true
    };
  } catch (error) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_UNKNOWN_WRITE_FAILED_NO_WRITE',
      error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId,
      no_retry: true
    };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

module.exports = { validateEnvelope, ingestEnvelope, readMessage, messageIdentityDigest: identityDigest, nativeTargetObservation, beginNativeSend,
  recordNativeIngressReceipt, recordNativeIngressProcessed, recordNativeSendAccepted, recordNativeSendUnknown,
  recordNativeRecipientReadback, recordNativeHandoffAck, queueMarker, queueAgyContinuation,
  recordQueueContinuationReadback, recordQueueContinuationProcessed, recordPath,
  controllerControlPath, readControllerControlState, commitControllerHandover, commitControllerReturn,
  sendAgyControllerContinuation, recordAgyControllerContinuationReadback, recordAgyControllerContinuationProcessed,
  ingestShadowDeputyRequest, recordShadowDeputyReceipt,
  checkIsolatedDataRoot, computeRunnerManifestSha256, computeIsolatedDeputyRequestSha256,
  computeIsolatedDecisionSha256, computeIsolatedDecisionBindingSha256,
  parsePublicDecisionResponse, resolvePublicAgyResultResponse,
  validateStructuredIsolatedDecision,
  verifyIsolatedPublicAgyJournal, verifyIsolatedPublicEvidenceObject,
  ingestIsolatedDeputyRequest, readIsolatedDeputyDispatch, beginIsolatedDeputyDispatch,
  recordIsolatedDeputyDispatchResult, recordIsolatedDeputyDispatchUnknown };
