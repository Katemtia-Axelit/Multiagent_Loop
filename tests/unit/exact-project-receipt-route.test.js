'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { messageRoute, INFRA, LEARNING } = require('../../src/core/dispatcher-notification-route.js');
const receipt = (project_id, id, task_id) => ({ kind: 'task_receipt', project_id, task_id,
  source: { role: 'sub_controller', id }, target: { role: 'dot', id: 'main-controller' } });
const lito = receipt('Litorbit', '01a2c256-8147-7d53-84f4-7bd85d819d8f', 'LITORBIT-THEME-DIRECT-0102-56E91A7C');
const learn = receipt('super-automation-learning-tool', '01a2a25e-3161-7a01-8e1e-49986b27bed8', 'DOT-LEARN-EXAM-BANK-FIX-20270102-0115');
test('registered theme and exam receipts route only to their explicit destinations', () => {
  assert.equal(messageRoute(lito, INFRA, 125)?.issue, 125);
  assert.equal(messageRoute(learn, LEARNING, 136)?.issue, 136);
  assert.equal(messageRoute(lito, INFRA, 126), null);
  assert.equal(messageRoute(learn, LEARNING, 125), null);
  assert.equal(messageRoute(lito, LEARNING, 136), null);
  assert.equal(messageRoute(learn, INFRA, 125), null);
});
test('receipt routing rejects wrong controller, project, task, target or kind', () => {
  for (const r of [ { ...lito, source: { ...lito.source, id: learn.source.id } },
    { ...lito, project_id: 'Other' }, { ...lito, task_id: 'LITORBIT-OTHER-0102-56E91A7C' },
    { ...lito, target: { role: 'dot', id: 'other' } }, { ...lito, kind: 'system_event' },
    { ...learn, source: { ...learn.source, id: lito.source.id } } ]) {
    assert.equal(messageRoute(r, r.project_id === 'super-automation-learning-tool' ? LEARNING : INFRA,
      r.project_id === 'super-automation-learning-tool' ? 136 : 125), null);
  }
});

test('project receipts publish hash-only events and require ordered explicit Dot readback', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { randomUUID } = require('node:crypto');
  const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
  const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
  const { recordDotReadback, recordDotTaskReceiptReadback } = require('../../src/dispatcher/recipient-receipt.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-receipt-route-'));
  try {
    for (const [fixture, repo, number] of [[lito, INFRA, 125], [learn, LEARNING, 136]]) {
      const id = randomUUID(), dot = randomUUID();
      const envelope = { ...fixture, schema_version: 1, message_id: id, body: 'Synthetic exact receipt 文字' };
      assert.equal(ingestEnvelope(envelope, { dataRoot: root }).ok, true);
      const source = readMessage(id, { dataRoot: root }).record;
      let calls = 0, posted;
      const options = { dataRoot: root, verifyTarget: () => ({ ok: true }),
        postComment: (_repo, _number, body) => { calls++; posted = body; return { ok: true, comment_id: 123,
          url: `https://github.com/${repo}/pull/${number}#issuecomment-123` }; } };
      const sent = publishSystemEvent(id, repo, number, options);
      assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
      assert.ok(!posted.includes(source.original_body));
      assert.match(posted, /record_sha256: [A-F0-9]{64}/);
      assert.ok(posted.includes(`project_id: ${fixture.project_id}`));
      assert.equal(publishSystemEvent(id, repo, number, options).ok, false);
      assert.equal(calls, 1);
      assert.equal(recordDotTaskReceiptReadback(id, sent.system_event_message_id, 123, dot,
        source.final_body_sha256, { dataRoot: root }).ok, false);
      assert.equal(recordDotReadback(sent.system_event_message_id, 123, dot, { dataRoot: root }).ok, true);
      assert.equal(recordDotTaskReceiptReadback(id, sent.system_event_message_id, 123, dot,
        source.final_body_sha256, { dataRoot: root }).ok, true);
      const result = readMessage(id, { dataRoot: root }).record;
      assert.equal(result.receipt_levels.L3_EXACT_READBACK, true);
      assert.equal(result.recipient_processed, false);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
