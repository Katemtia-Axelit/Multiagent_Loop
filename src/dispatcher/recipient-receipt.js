'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { readMessage, recordPath } = require('./message-store.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function writeRecord(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, filePath);
}

function recordDotReadback(messageId, commentId, sourceEventId, options = {}) {
  if (!UUID.test(messageId || '') || !UUID.test(sourceEventId || '') ||
      !Number.isSafeInteger(commentId) || commentId < 1)
    return { ok: false, code: 'RECIPIENT_RECEIPT_ARGUMENT_INVALID' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, messageId);
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const commentMatches = record => record.system_event_delivery?.comment_id === commentId &&
    record.system_event_delivery?.target_repo === 'Katemtia-Axelit/Multiagent_Loop' &&
    Number.isSafeInteger(record.system_event_delivery?.target_issue) &&
    record.system_event_delivery?.comment_url ===
      `https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/${record.system_event_delivery.target_issue}#issuecomment-${commentId}`;
  const matches = record => record.kind === 'system_event' && record.source?.role === 'dispatcher' &&
    record.target?.role === 'dot' && record.delivery_state === 'GITHUB_COMMENT_CREATED_UNREAD' &&
    commentMatches(record);
  const existingReceipt = loaded.record.recipient_receipts?.find(receipt =>
    receipt.comment_id === commentId && receipt.source_event_id === sourceEventId && receipt.confirmed_by === 'dot');
  if (loaded.record.delivery_state === 'DOT_READBACK_CONFIRMED' && commentMatches(loaded.record) && existingReceipt)
    return { ok: true, code: 'RECIPIENT_RECEIPT_ALREADY_RECORDED', message_id: messageId,
      receipt_id: existingReceipt.receipt_id };
  if (!matches(loaded.record)) return { ok: false, code: 'RECIPIENT_RECEIPT_BINDING_MISMATCH_NO_WRITE' };

  const lock = filePath + '.recipient-receipt.lock';
  let lockFd;
  try { lockFd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error?.code === 'EEXIST' ? 'RECIPIENT_RECEIPT_LOCKED_NO_WRITE' : 'RECIPIENT_RECEIPT_LOCK_FAILED_NO_WRITE' }; }
  try {
    const current = readMessage(messageId, { dataRoot });
    if (!current.ok || !matches(current.record))
      return { ok: false, code: 'RECIPIENT_RECEIPT_STATE_CHANGED_NO_WRITE' };
    const prior = current.record.recipient_receipts || [];
    const same = prior.find(receipt => receipt.comment_id === commentId &&
      receipt.source_event_id === sourceEventId && receipt.confirmed_by === 'dot');
    if (same && prior.length === 1) return { ok: true, code: 'RECIPIENT_RECEIPT_ALREADY_RECORDED',
      message_id: messageId, receipt_id: same.receipt_id };
    if (prior.length) return { ok: false, code: 'RECIPIENT_RECEIPT_CONFLICT_NO_WRITE' };
    const receiptId = crypto.createHash('sha256')
      .update(`${messageId}|${commentId}|${sourceEventId}|dot`).digest('hex').toUpperCase();
    const receipt = { receipt_id: receiptId, comment_id: commentId, source_event_id: sourceEventId,
      confirmed_by: 'dot', confirmation_channel: 'direct_dot_controller_message',
      confirmation_basis: 'explicit_reported_local_readback',
      recorded_at: (options.now || (() => new Date().toISOString()))() };
    const delivery = { ...current.record.system_event_delivery,
      state: 'DOT_READBACK_CONFIRMED', transport_state: 'GITHUB_COMMENT_CREATED_UNREAD',
      recipient_received: true, recipient_processed: true, recipient_receipt_id: receiptId };
    const record = { ...current.record, delivery_state: 'DOT_READBACK_CONFIRMED', identity_bound: undefined,
      recipient_received: true, recipient_processed: true, recipient_receipts: [receipt],
      system_event_delivery: delivery };
    delete record.identity_bound;
    writeRecord(filePath, record);
    return { ok: true, code: 'RECIPIENT_RECEIPT_RECORDED', message_id: messageId,
      receipt_id: receiptId, recipient_received: true, recipient_processed: true };
  } catch (error) {
    return { ok: false, code: 'RECIPIENT_RECEIPT_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

module.exports = { recordDotReadback };
