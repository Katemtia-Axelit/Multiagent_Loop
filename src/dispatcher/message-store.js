'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { formatAgentInstruction } = require('../core/cu-screen-policy.js');
const { createStore } = require('../transport/cu-screen-policy-store.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(['main_controller', 'dispatcher', 'sub_controller', 'runner', 'worker', 'dot']);
const KINDS = new Set(['user_message', 'task_handoff', 'task_receipt', 'system_event']);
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
  if (value.project_id !== undefined && (typeof value.project_id !== 'string' || !value.project_id.trim()))
    errors.push('PROJECT_ID_INVALID');
  for (const key of ['task_id', 'run_id']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || !value[key].trim()))
      errors.push(key.toUpperCase() + '_INVALID');
  }
  return [...new Set(errors)];
}

function policySuffix(targetRole, dataRoot) {
  if (!['sub_controller', 'runner', 'worker'].includes(targetRole)) return null;
  const preference = createStore({ dataRoot }).read();
  return {
    kind: 'CU_SCREEN_PREFERENCE',
    schema_version: preference.schemaVersion,
    status: preference.status,
    revision: preference.revision,
    text: formatAgentInstruction(preference)
  };
}

function recordPath(dataRoot, messageId) {
  return path.join(dataRoot, 'dispatcher', 'messages', messageId + '.json');
}

function identityDigest(envelope) {
  const identity = {
    message_id: envelope.message_id,
    kind: envelope.kind,
    source: { role: envelope.source.role, id: envelope.source.id },
    target: { role: envelope.target.role, id: envelope.target.id },
    project_id: envelope.project_id || null,
    task_id: envelope.task_id || null,
    run_id: envelope.run_id || null
  };
  return hash(JSON.stringify(identity));
}

function writeRecord(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, filePath);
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
  const finalBody = suffix ? envelope.body + '\n\n--- System information ---\n' + suffix.text : envelope.body;
  const record = {
    schema_version: 2,
    message_id: envelope.message_id,
    kind: envelope.kind,
    source: envelope.source,
    target: envelope.target,
    project_id: envelope.project_id || null,
    task_id: envelope.task_id || null,
    run_id: envelope.run_id || null,
    created_at: envelope.created_at || now(),
    received_at: now(),
    original_body: envelope.body,
    original_body_sha256: originalBodySha256,
    identity_sha256: identityDigest(envelope),
    system_information: suffix,
    final_body: finalBody,
    final_body_sha256: hash(finalBody),
    delivery_state: 'ACCEPTED_LOCAL_NOT_SENT',
    recipient_received: false,
    recipient_processed: false,
    no_auto_send: true
  };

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

function beginNativeSend(messageId, options = {}) {
  if (typeof messageId !== 'string' || !UUID.test(messageId)) return { ok: false, code: 'MESSAGE_ID_INVALID' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  if (!nativeThreadTarget(loaded.record)) return { ok: false, code: 'NATIVE_SEND_TARGET_INVALID_NO_WRITE' };
  if (loaded.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT')
    return { ok: false, code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY', message_id: messageId,
      delivery_state: loaded.record.delivery_state };

  const lock = filePath + '.native-send.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'NATIVE_SEND_LOCKED_NO_WRITE' : 'NATIVE_SEND_LOCK_FAILED_NO_WRITE',
      message_id: messageId };
  }
  try {
    const current = readMessage(messageId, { dataRoot });
    if (!current.ok || current.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' ||
        current.record.identity_sha256 !== loaded.record.identity_sha256 ||
        current.record.final_body_sha256 !== loaded.record.final_body_sha256 ||
        !nativeThreadTarget(current.record))
      return { ok: false, code: 'NATIVE_SEND_STATE_CHANGED_NO_WRITE', message_id: messageId };
    const intent = { ...current.record, delivery_state: 'NATIVE_SEND_INTENT', no_retry: true,
      send_intent_at: (options.now || isoNow)(), send_adapter: 'CODEX_APP_TOOL',
      native_transport: { adapter: 'CODEX_APP_TOOL', target_thread_id: current.record.target.id,
        final_body_sha256: current.record.final_body_sha256 } };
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
      recipient_received: false, recipient_processed: false };
  if (!nativeThreadTarget(current) || current.delivery_state !== 'NATIVE_SEND_INTENT' || current.no_retry !== true ||
      current.send_adapter !== 'CODEX_APP_TOOL' || current.target?.id !== threadId ||
      current.native_transport?.target_thread_id !== threadId ||
      current.native_transport?.final_body_sha256 !== current.final_body_sha256)
    return { ok: false, code: current.delivery_state === 'SEND_OUTCOME_UNKNOWN_NO_RETRY' ?
      'NATIVE_SEND_OUTCOME_ALREADY_FINAL_NO_WRITE' : 'NATIVE_SEND_BINDING_MISMATCH_NO_WRITE' };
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
        latest.record.native_transport?.final_body_sha256 !== latest.record.final_body_sha256)
      return { ok: false, code: 'NATIVE_SEND_STATE_CHANGED_NO_WRITE' };
    const sent = { ...latest.record, delivery_state: 'NATIVE_SEND_ACCEPTED_UNVERIFIED',
      native_transport: { ...latest.record.native_transport, sender_turn_id: turnId,
        sender_accepted_at: (options.now || isoNow)() }, recipient_received: false, recipient_processed: false };
    writeRecord(filePath, sent);
    return { ok: true, code: 'NATIVE_SEND_ACCEPTED_UNVERIFIED', message_id: messageId,
      sender_turn_id: turnId, recipient_received: false, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_SEND_ACCEPTANCE_WRITE_FAILED_NO_RETRY', error_code: error?.code || 'WRITE_FAILED' };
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
      recipient_received: true, recipient_processed: false };
  if (!nativeThreadTarget(current) || current.delivery_state !== 'NATIVE_SEND_ACCEPTED_UNVERIFIED' ||
      current.target?.id !== threadId ||
      current.native_transport?.sender_turn_id !== turnId ||
      current.native_transport?.target_thread_id !== threadId || current.final_body_sha256 !== finalBodySha256)
    return { ok: false, code: current.final_body_sha256 !== finalBodySha256 ?
      'NATIVE_RECIPIENT_BODY_MISMATCH_NO_WRITE' : 'NATIVE_RECIPIENT_BINDING_MISMATCH_NO_WRITE' };
  if (current.recipient_receipts?.length)
    return { ok: false, code: 'NATIVE_RECIPIENT_RECEIPT_CONFLICT_NO_WRITE' };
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
    const receiptId = hash(`${messageId}|${threadId}|${turnId}|${recipientMessageId}|${finalBodySha256}|CODEX_APP_READ_THREAD`);
    const receipt = { receipt_id: receiptId, source: 'CODEX_APP_READ_THREAD', thread_id: threadId,
      turn_id: turnId, recipient_message_id: recipientMessageId, final_body_sha256: finalBodySha256,
      confirmed_at: (options.now || isoNow)(), confirmation_basis: 'exact_message_text_readback' };
    writeRecord(filePath, { ...latest.record, delivery_state: 'NATIVE_RECIPIENT_READBACK_CONFIRMED',
      recipient_received: true, recipient_processed: false, recipient_receipts: [receipt] });
    return { ok: true, code: 'NATIVE_RECIPIENT_READBACK_CONFIRMED', message_id: messageId,
      receipt_id: receiptId, recipient_received: true, recipient_processed: false };
  } catch (error) {
    return { ok: false, code: 'NATIVE_RECIPIENT_RECEIPT_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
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

  const lock = filePath + '.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'MESSAGE_QUEUE_LOCKED_NO_SEND' : 'MESSAGE_QUEUE_LOCK_FAILED_NO_SEND',
      message_id: messageId };
  }
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'ACCEPTED_LOCAL_NOT_SENT' ||
        latest.record.identity_sha256 !== current.identity_sha256)
      return { ok: false, code: 'MESSAGE_STATE_CHANGED_NO_SEND', message_id: messageId };
    const intent = { ...latest.record, delivery_state: 'SEND_INTENT', send_intent_at: isoNow(),
      send_adapter: 'CODEX_QUEUE_MARKER_ONLY', recipient_received: false, recipient_processed: false };
    writeRecord(filePath, intent);
  } catch (error) {
    return { ok: false, code: 'SEND_INTENT_WRITE_FAILED_NO_SEND', error_code: error?.code || 'WRITE_FAILED',
      message_id: messageId };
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
  let final;
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.delivery_state !== 'SEND_INTENT')
      return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', message_id: messageId };
    final = { ...latest.record, delivery_state: code, send_finished_at: isoNow(),
      send_exit_code: Number.isInteger(result?.status) ? result.status : null,
      send_error_code: code === 'QUEUE_ACCEPTED_UNVERIFIED' ? null : detectedCode,
      send_error_summary: code === 'QUEUE_ACCEPTED_UNVERIFIED' ? null : diagnostic || 'NO_DIAGNOSTIC_OUTPUT',
      resume_warning: /failed resume|resume failed/i.test(String(result?.stderr || '') + String(result?.stdout || '')),
      recipient_received: false, recipient_processed: false };
    writeRecord(filePath, final);
  } catch (error) {
    return { ok: false, code: 'SEND_OUTCOME_UNKNOWN_NO_RETRY', error_code: error?.code || 'RECORD_UPDATE_FAILED',
      message_id: messageId };
  }
  return { ok: code === 'QUEUE_ACCEPTED_UNVERIFIED', code, message_id: messageId,
    thread_id: current.target.id, exit_code: final.send_exit_code, resume_warning: final.resume_warning,
    recipient_received: false, recipient_processed: false };
}

module.exports = { validateEnvelope, ingestEnvelope, readMessage, beginNativeSend, recordNativeSendAccepted,
  recordNativeSendUnknown, recordNativeRecipientReadback, queueMarker, recordPath };
