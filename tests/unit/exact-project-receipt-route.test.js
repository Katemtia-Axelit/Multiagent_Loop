'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { bindReceiptTask } = require('../helpers/receipt-task-fixture.cjs');
const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
const { resolveTaskReceiptCarrier } = require('../../src/dispatcher/task-receipt-carrier.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { recordDotReadback, recordDotTaskReceiptReadback } = require('../../src/dispatcher/recipient-receipt.js');
const { INFRA, LEARNING } = require('../../src/core/dispatcher-notification-route.js');
const cases = [
  { project_id: 'Litorbit', controller_id: '01a2c256-8147-7d53-84f4-7bd85d819d8f',
    task_id: 'LITORBIT_LOCAL_CONTROLS_0102_7D2F9A60', repo: INFRA, issue: 125 },
  { project_id: 'super-automation-learning-tool', controller_id: '01a2a25e-3161-7a01-8e1e-49986b27bed8',
    task_id: 'DOT_LEARN_EXAM_METADATA_20270102_0210', repo: LEARNING, issue: 136 }
];
test('registered task receipts use fixed project carriers, hash-only outbox and ordered explicit L3', () => {
  for (const c of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-carrier-'));
    try {
      const taskId = c.task_id;
      const { token } = bindReceiptTask(root, { ...c, task_id: taskId });
      const id = crypto.randomUUID(), dot = crypto.randomUUID();
      const env = { schema_version: 1, message_id: id, kind: 'task_receipt',
        source: { role: 'sub_controller', id: c.controller_id }, target: { role: 'dot', id: 'main-controller' },
        project_id: c.project_id, task_id: taskId, body: 'Synthetic private receipt' };
      assert.equal(ingestEnvelope(env, { dataRoot: root }).ok, true);
      const source = readMessage(id, { dataRoot: root }).record;
      assert.equal(resolveTaskReceiptCarrier(source, root).issue, c.issue);
      for (const bad of [{ ...source, source: { ...source.source, id: crypto.randomUUID() } },
        { ...source, project_id: 'unregistered' }, { ...source, task_id: 'UNREGISTERED_TASK_123' },
        { ...source, final_body_sha256: '0'.repeat(64) }])
        assert.equal(resolveTaskReceiptCarrier(bad, root), null);
      let calls = 0, comment;
      const opts = { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: (_r, _i, body) => {
        calls++; comment = body; return { ok: true, comment_id: 123,
          url: 'https://github.com/' + c.repo + '/pull/' + c.issue + '#issuecomment-123' }; } };
      assert.equal(publishSystemEvent(id, c.repo, c.issue + 1, opts).ok, false);
      const sent = publishSystemEvent(id, c.repo, c.issue, opts);
      assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
      assert.ok(!comment.includes(env.body));
      assert.ok(comment.includes('project_id: ' + c.project_id));
      assert.equal(publishSystemEvent(id, c.repo, c.issue, opts).ok, false);
      assert.equal(calls, 1);
      const unread = readMessage(id, { dataRoot: root }).record;
      assert.deepEqual(unread.receipt_levels, { L0_TOOL_ACCEPTED: true, L1_NEW_TURN: false,
        L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false });
      assert.equal(recordDotTaskReceiptReadback(id, sent.system_event_message_id, 123, dot,
        source.final_body_sha256, { dataRoot: root }).ok, false);
      assert.equal(recordDotReadback(sent.system_event_message_id, 123, dot, { dataRoot: root }).ok, true);
      assert.equal(recordDotTaskReceiptReadback(id, sent.system_event_message_id, 123, dot,
        source.final_body_sha256, { dataRoot: root }).ok, true);
      const result = readMessage(id, { dataRoot: root }).record;
      assert.equal(result.receipt_levels.L3_EXACT_READBACK, true);
      assert.equal(result.receipt_levels.L1_NEW_TURN, false);
      assert.equal(result.receipt_levels.L2_ANCHORED_ACK, false);
      assert.equal(result.recipient_processed, false);
      const dispatch = path.join(root, 'dispatches', token + '.json');
      const d = JSON.parse(fs.readFileSync(dispatch)); d.pool_identity.controller_id = crypto.randomUUID();
      fs.writeFileSync(dispatch, JSON.stringify(d));
      assert.equal(resolveTaskReceiptCarrier(source, root), null);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('ambiguous publish is not retried and reconciliation does not imply Dot readback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-unknown-'));
  try {
    const c = cases[0], taskId = 'LITORBIT-NEW-RECEIPT-20270102';
    bindReceiptTask(root, { ...c, task_id: taskId });
    const id = crypto.randomUUID();
    ingestEnvelope({ schema_version: 1, message_id: id, kind: 'task_receipt',
      source: { role: 'sub_controller', id: c.controller_id }, target: { role: 'dot', id: 'main-controller' },
      project_id: c.project_id, task_id: taskId, body: 'Synthetic receipt' }, { dataRoot: root });
    let calls = 0, posted;
    const options = { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: (_r, _n, body) => {
      calls++; posted = body; return { ok: false, code: 'NETWORK_UNKNOWN' }; } };
    assert.equal(publishSystemEvent(id, c.repo, c.issue, options).ok, false);
    assert.equal(publishSystemEvent(id, c.repo, c.issue, options).ok, false);
    assert.equal(calls, 1);
    const { reconcileSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
    const result = reconcileSystemEvent(id, { ...options, readApi: endpoint => endpoint === 'user'
      ? { ok: true, data: { id: 7 } } : { ok: true, data: [{ id: 123, user: { id: 7 }, body: posted,
        html_url: 'https://github.com/' + c.repo + '/pull/' + c.issue + '#issuecomment-123' }] } });
    assert.equal(result.code, 'GITHUB_COMMENT_RECONCILED_UNREAD');
    const source = readMessage(id, { dataRoot: root }).record;
    assert.equal(source.recipient_received, false);
    assert.equal(source.receipt_levels.L3_EXACT_READBACK, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
