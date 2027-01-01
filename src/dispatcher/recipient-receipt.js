'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { INFRA, LEARNING } = require('../core/dispatcher-notification-route.js');
const { DATA_ROOT } = require('../core/paths.js');
const { readMessage, recordPath } = require('./message-store.js');
const { receiptAwareRoute } = require('./task-receipt-carrier.js');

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
    [INFRA, LEARNING].includes(record.system_event_delivery?.target_repo) &&
    Number.isSafeInteger(record.system_event_delivery?.target_issue) &&
    record.system_event_delivery?.comment_url ===
      `https://github.com/${record.system_event_delivery.target_repo}/pull/${record.system_event_delivery.target_issue}#issuecomment-${commentId}`;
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
      worker_id: options.worker_id || loaded.record.recipient_receipt_target?.worker_id || null,
      controller_id: options.controller_id || loaded.record.recipient_receipt_target?.controller_id || null,
      target_identity_sha256: options.identity_sha256 || loaded.record.recipient_receipt_target?.identity_sha256 || null,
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

function recordDotTaskReceiptReadback(sourceMessageId, eventMessageId, commentId, sourceEventId,
  finalBodySha256, options = {}) {
  if (!UUID.test(sourceMessageId || '') || !UUID.test(eventMessageId || '') || !UUID.test(sourceEventId || '') ||
      !Number.isSafeInteger(commentId) || commentId < 1 || !/^[A-F0-9]{64}$/.test(finalBodySha256 || ''))
    return { ok: false, code: 'TASK_RECEIPT_READBACK_ARGUMENT_INVALID_NO_WRITE' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const filePath = recordPath(dataRoot, sourceMessageId);
  const sourceLoaded = readMessage(sourceMessageId, { dataRoot });
  if (!sourceLoaded.ok) return sourceLoaded;
  const source = sourceLoaded.record;
  const eventLoaded = readMessage(eventMessageId, { dataRoot });
  if (!eventLoaded.ok) return eventLoaded;
  const event = eventLoaded.record;
  const commentMatches = record => Number.isSafeInteger(record.system_event_delivery?.target_issue) &&
    [INFRA, LEARNING].includes(record.system_event_delivery?.target_repo) &&
    record.system_event_delivery?.comment_id === commentId &&
    record.system_event_delivery?.comment_url ===
      `https://github.com/${record.system_event_delivery.target_repo}/pull/${record.system_event_delivery.target_issue}#issuecomment-${commentId}`;
  const routeValid = receiptAwareRoute(source, source.system_event_delivery?.target_repo,
    source.system_event_delivery?.target_issue, dataRoot);
  const sourceMatches = !!routeValid && source.kind === 'task_receipt' && source.source?.role === 'sub_controller' &&
    source.target?.role === 'dot' && source.final_body_sha256 === finalBodySha256 &&
    source.system_event_delivery?.event_message_id === eventMessageId &&
    source.system_event_delivery?.state === 'GITHUB_COMMENT_CREATED_UNREAD' && commentMatches(source);
  const eventReceipt = event.recipient_receipts?.find(receipt => receipt.comment_id === commentId &&
    receipt.source_event_id === sourceEventId && receipt.confirmed_by === 'dot');
  const eventMatches = event.kind === 'system_event' && event.target?.role === 'dot' &&
    event.event_source_message_id === sourceMessageId && event.delivery_state === 'DOT_READBACK_CONFIRMED' &&
    commentMatches(event) && eventReceipt;
  if (!sourceMatches || !eventMatches)
    return { ok: false, code: source.final_body_sha256 !== finalBodySha256 ?
      'TASK_RECEIPT_READBACK_BODY_MISMATCH_NO_WRITE' : 'TASK_RECEIPT_READBACK_BINDING_MISMATCH_NO_WRITE' };
  const receiptId = crypto.createHash('sha256')
    .update(`${sourceMessageId}|${eventMessageId}|${commentId}|${sourceEventId}|${finalBodySha256}|dot-task-receipt`)
    .digest('hex').toUpperCase();
  const existing = source.recipient_receipts?.find(receipt => receipt.receipt_id === receiptId);
  if (source.delivery_state === 'DOT_TASK_RECEIPT_READBACK_CONFIRMED' && existing)
    return { ok: true, code: 'TASK_RECEIPT_READBACK_ALREADY_RECORDED', message_id: sourceMessageId,
      recipient_received: true, recipient_processed: false };
  if (source.recipient_receipts?.length || source.recipient_received)
    return { ok: false, code: 'TASK_RECEIPT_READBACK_CONFLICT_NO_WRITE' };
  const lockPath = filePath + '.recipient-receipt.lock';
  let lockFd;
  try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) {
    return { ok: false, code: error?.code === 'EEXIST' ? 'TASK_RECEIPT_READBACK_LOCKED_NO_WRITE' :
      'TASK_RECEIPT_READBACK_LOCK_FAILED_NO_WRITE' };
  }
  try {
    const latest = readMessage(sourceMessageId, { dataRoot });
    if (!latest.ok || latest.record.identity_sha256 !== source.identity_sha256 ||
        latest.record.final_body_sha256 !== finalBodySha256 || latest.record.recipient_receipts?.length ||
        latest.record.system_event_delivery?.event_message_id !== eventMessageId ||
        latest.record.system_event_delivery?.comment_id !== commentId ||
        latest.record.system_event_delivery?.state !== 'GITHUB_COMMENT_CREATED_UNREAD' ||
        !commentMatches(latest.record))
      return { ok: false, code: 'TASK_RECEIPT_READBACK_STATE_CHANGED_NO_WRITE' };
    const receipt = { receipt_id: receiptId, source: 'DIRECT_DOT_CONTROLLER_MESSAGE',
      system_event_message_id: eventMessageId, comment_id: commentId, dot_event_id: sourceEventId,
      final_body_sha256: finalBodySha256, confirmed_by: 'dot',
      confirmation_basis: 'explicit_reported_exact_message_text_and_system_information_readback',
      recorded_at: (options.now || (() => new Date().toISOString()))() };
    writeRecord(filePath, { ...latest.record, delivery_state: 'DOT_TASK_RECEIPT_READBACK_CONFIRMED',
      receipt_levels: { ...(latest.record.receipt_levels || {
        L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false, L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false
      }), L3_EXACT_READBACK: true },
      recipient_received: true, recipient_processed: false, recipient_receipts: [receipt] });
    return { ok: true, code: 'TASK_RECEIPT_READBACK_CONFIRMED', message_id: sourceMessageId,
      receipt_id: receiptId, recipient_received: true, recipient_processed: false,
      receipt_level: 'L3_EXACT_READBACK' };
  } catch (error) {
    return { ok: false, code: 'TASK_RECEIPT_READBACK_WRITE_FAILED', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lockPath); } catch {} }
}

module.exports = { recordDotReadback, recordDotTaskReceiptReadback };
