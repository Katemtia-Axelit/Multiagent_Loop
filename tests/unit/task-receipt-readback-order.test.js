'use strict';

/**
 * Regression tests for #366: ordering, exact binding, idempotency, and stale/conflict
 * guards in recordDotTaskReceiptReadback using the real message-store and routing contracts.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { INFRA, messageRoute } = require('../../src/core/dispatcher-notification-route.js');
const { ingestEnvelope, readMessage, recordPath } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { recordDotReadback, recordDotTaskReceiptReadback } = require('../../src/dispatcher/recipient-receipt.js');

const SUB_CONTROLLER_ID = '01a2785c-625d-79a1-b728-68899efd09e7';
const ISSUE_NUMBER = 96;

function makeTempRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readRaw(dataRoot, messageId) {
  return fs.readFileSync(recordPath(dataRoot, messageId), 'utf8');
}

function setupTaskReceipt(dataRoot, { messageId, commentId, body, now }) {
  const accepted = ingestEnvelope({
    schema_version: 1,
    message_id: messageId,
    kind: 'task_receipt',
    source: { role: 'sub_controller', id: SUB_CONTROLLER_ID },
    target: { role: 'dot', id: 'main-controller' },
    project_id: 'Multiagent_Loop',
    task_id: 'DOT-INFRA-86-DISPATCHER-20261222',
    run_id: 'RUN-RECEIPT-ORDER-366',
    body
  }, { dataRoot, now });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.code, 'ACCEPTED_LOCAL_NOT_SENT');

  const storedSource = readMessage(messageId, { dataRoot }).record;
  assert.ok(messageRoute(storedSource, INFRA, ISSUE_NUMBER));

  const published = publishSystemEvent(messageId, INFRA, ISSUE_NUMBER, {
    dataRoot,
    now,
    verifyTarget: () => ({ ok: true, code: 'GITHUB_TARGET_VERIFIED' }),
    postComment: () => ({
      ok: true,
      code: 'GITHUB_COMMENT_CREATED_UNREAD',
      comment_id: commentId,
      url: `https://github.com/${INFRA}/pull/${ISSUE_NUMBER}#issuecomment-${commentId}`
    })
  });
  assert.equal(published.ok, true);
  assert.equal(published.code, 'GITHUB_COMMENT_CREATED_UNREAD');

  return {
    sourceMessageId: messageId,
    eventMessageId: published.system_event_message_id,
    finalBodySha256: storedSource.final_body_sha256,
    commentId
  };
}

test('task receipt readback enforces event readback ordering, exact binding, idempotency, and leaves processed false', () => {
  const root = makeTempRoot('mal-receipt-order-366-');
  const now = () => '2026-12-31T12:55:00.000Z';
  try {
    const first = setupTaskReceipt(root, {
      messageId: '11111111-1111-4111-8111-111111111111',
      commentId: 1366,
      body: 'Synthetic #366 task receipt: ordering and exact binding check.',
      now
    });
    const other = setupTaskReceipt(root, {
      messageId: '44444444-4444-4444-8444-444444444444',
      commentId: 1367,
      body: 'Synthetic #366 unrelated task receipt for cross-event binding rejection.',
      now
    });
    const dotEventId = '22222222-2222-4222-8222-222222222222';
    const otherDotEventId = '55555555-5555-4555-8555-555555555555';
    const wrongDotEventId = '33333333-3333-4333-8333-333333333333';

    const beforeEventReadback = readRaw(root, first.sourceMessageId);

    // Ordering: cannot record task-receipt L3 readback before the system_event itself is read back.
    const outOfOrder = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      dotEventId,
      first.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(outOfOrder.ok, false);
    assert.equal(outOfOrder.code, 'TASK_RECEIPT_READBACK_BINDING_MISMATCH_NO_WRITE');
    assert.equal(readRaw(root, first.sourceMessageId), beforeEventReadback);

    // Confirm both system_event records via the real Dot readback contract.
    assert.equal(
      recordDotReadback(first.eventMessageId, first.commentId, dotEventId, { dataRoot: root, now }).code,
      'RECIPIENT_RECEIPT_RECORDED'
    );
    assert.equal(
      recordDotReadback(other.eventMessageId, other.commentId, otherDotEventId, { dataRoot: root, now }).code,
      'RECIPIENT_RECEIPT_RECORDED'
    );

    const beforeRejections = readRaw(root, first.sourceMessageId);

    // Invalid argument format rejected without write.
    const badHashArg = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      dotEventId,
      'not-a-sha256',
      { dataRoot: root, now }
    );
    assert.equal(badHashArg.ok, false);
    assert.equal(badHashArg.code, 'TASK_RECEIPT_READBACK_ARGUMENT_INVALID_NO_WRITE');

    // Wrong body hash rejected without write.
    const wrongHash = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      dotEventId,
      '0'.repeat(64),
      { dataRoot: root, now }
    );
    assert.equal(wrongHash.ok, false);
    assert.equal(wrongHash.code, 'TASK_RECEIPT_READBACK_BODY_MISMATCH_NO_WRITE');

    // Wrong comment id rejected without write.
    const wrongComment = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId + 1,
      dotEventId,
      first.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(wrongComment.ok, false);
    assert.equal(wrongComment.code, 'TASK_RECEIPT_READBACK_BINDING_MISMATCH_NO_WRITE');

    // Wrong dot source event id rejected without write.
    const wrongEventId = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      wrongDotEventId,
      first.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(wrongEventId.ok, false);
    assert.equal(wrongEventId.code, 'TASK_RECEIPT_READBACK_BINDING_MISMATCH_NO_WRITE');

    // Cross-bound confirmed system_event message id rejected without write.
    const wrongEventMessage = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      other.eventMessageId,
      other.commentId,
      otherDotEventId,
      first.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(wrongEventMessage.ok, false);
    assert.equal(wrongEventMessage.code, 'TASK_RECEIPT_READBACK_BINDING_MISMATCH_NO_WRITE');

    // Source record remains byte-for-byte unchanged across all rejected calls.
    assert.equal(readRaw(root, first.sourceMessageId), beforeRejections);

    // First valid readback succeeds and keeps recipient_processed false.
    const confirmed = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      dotEventId,
      first.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.code, 'TASK_RECEIPT_READBACK_CONFIRMED');
    assert.equal(confirmed.recipient_received, true);
    assert.equal(confirmed.recipient_processed, false);
    assert.equal(confirmed.receipt_level, 'L3_EXACT_READBACK');

    const afterConfirmRaw = readRaw(root, first.sourceMessageId);
    const afterConfirm = readMessage(first.sourceMessageId, { dataRoot: root }).record;
    assert.equal(afterConfirm.delivery_state, 'DOT_TASK_RECEIPT_READBACK_CONFIRMED');
    assert.equal(afterConfirm.recipient_received, true);
    assert.equal(afterConfirm.recipient_processed, false);
    assert.equal(afterConfirm.receipt_levels.L3_EXACT_READBACK, true);
    assert.equal(afterConfirm.recipient_receipts.length, 1);
    assert.equal(afterConfirm.recipient_receipts[0].system_event_message_id, first.eventMessageId);
    assert.equal(afterConfirm.recipient_receipts[0].comment_id, first.commentId);
    assert.equal(afterConfirm.recipient_receipts[0].dot_event_id, dotEventId);
    assert.equal(afterConfirm.recipient_receipts[0].final_body_sha256, first.finalBodySha256);
    assert.equal(afterConfirm.recipient_receipts[0].confirmed_by, 'dot');
    assert.equal(afterConfirm.recipient_receipts[0].recorded_at, '2026-12-31T12:55:00.000Z');

    // Idempotent duplicate returns ALREADY_RECORDED without rewriting the source record.
    const duplicate = recordDotTaskReceiptReadback(
      first.sourceMessageId,
      first.eventMessageId,
      first.commentId,
      dotEventId,
      first.finalBodySha256,
      { dataRoot: root, now: () => '2026-12-31T13:00:00.000Z' }
    );
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.code, 'TASK_RECEIPT_READBACK_ALREADY_RECORDED');
    assert.equal(duplicate.recipient_received, true);
    assert.equal(duplicate.recipient_processed, false);
    assert.equal(readRaw(root, first.sourceMessageId), afterConfirmRaw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stale receipt conflict and active lock reject without mutating the source record', () => {
  const root = makeTempRoot('mal-receipt-conflict-366-');
  const now = () => '2026-12-31T12:56:00.000Z';
  try {
    const item = setupTaskReceipt(root, {
      messageId: '66666666-6666-4666-8666-666666666666',
      commentId: 1368,
      body: 'Synthetic #366 task receipt: stale evidence conflict and lock guard.',
      now
    });
    const dotEventId = '77777777-7777-4777-8777-777777777777';
    assert.equal(
      recordDotReadback(item.eventMessageId, item.commentId, dotEventId, { dataRoot: root, now }).code,
      'RECIPIENT_RECEIPT_RECORDED'
    );

    const sourceFile = recordPath(root, item.sourceMessageId);
    const lockFile = sourceFile + '.recipient-receipt.lock';
    const beforeLockRaw = readRaw(root, item.sourceMessageId);

    // Active lock prevents writes without mutating the source.
    fs.writeFileSync(lockFile, 'synthetic-lock', 'utf8');
    const locked = recordDotTaskReceiptReadback(
      item.sourceMessageId,
      item.eventMessageId,
      item.commentId,
      dotEventId,
      item.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(locked.ok, false);
    assert.equal(locked.code, 'TASK_RECEIPT_READBACK_LOCKED_NO_WRITE');
    assert.equal(readRaw(root, item.sourceMessageId), beforeLockRaw);
    fs.unlinkSync(lockFile);

    // Seed a stale/conflicting receipt entry on the synthetic source record.
    const conflictingSource = JSON.parse(beforeLockRaw);
    conflictingSource.recipient_received = true;
    conflictingSource.recipient_processed = false;
    conflictingSource.recipient_receipts = [{
      receipt_id: 'F'.repeat(64),
      source: 'STALE_SYNTHETIC_EVIDENCE',
      recorded_at: '2026-12-30T00:00:00.000Z'
    }];
    fs.writeFileSync(sourceFile, JSON.stringify(conflictingSource, null, 2) + '\n', 'utf8');
    const beforeConflictRaw = readRaw(root, item.sourceMessageId);

    const conflict = recordDotTaskReceiptReadback(
      item.sourceMessageId,
      item.eventMessageId,
      item.commentId,
      dotEventId,
      item.finalBodySha256,
      { dataRoot: root, now }
    );
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'TASK_RECEIPT_READBACK_CONFLICT_NO_WRITE');
    assert.equal(readRaw(root, item.sourceMessageId), beforeConflictRaw);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
