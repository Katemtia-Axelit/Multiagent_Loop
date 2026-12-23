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
    schema_version: 1,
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
      if (existing.message_id !== envelope.message_id || existing.original_body_sha256 !== originalBodySha256)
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
    if (record.schema_version !== 1 || record.message_id !== messageId ||
        typeof record.original_body !== 'string' || typeof record.final_body !== 'string' ||
        hash(record.original_body) !== record.original_body_sha256 || hash(record.final_body) !== record.final_body_sha256)
      return { ok: false, code: 'MESSAGE_RECORD_INVALID_NO_RETRY' };
    return { ok: true, code: 'MESSAGE_READ', record };
  } catch (error) {
    return { ok: false, code: error?.code === 'ENOENT' ? 'MESSAGE_NOT_FOUND' : 'MESSAGE_RECORD_UNREADABLE' };
  }
}

module.exports = { validateEnvelope, ingestEnvelope, readMessage, recordPath };
