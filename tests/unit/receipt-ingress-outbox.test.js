'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { main } = require('../../src/dispatcher/dispatcher-cli.js');
const { ingestEnvelope, readMessage, recordPath } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { receiptAwareRoute } = require('../../src/dispatcher/task-receipt-carrier.js');
const { bindReceiptTask } = require('../helpers/receipt-task-fixture.cjs');
const { LEARNING, INFRA } = require('../../src/core/dispatcher-notification-route.js');
const controller = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
function envelope(task = 'DOT_LEARN_EXAM_METADATA_20270102_0210') {
  return { schema_version: 1, message_id: crypto.randomUUID(), kind: 'task_receipt',
    source: { role: 'sub_controller', id: controller }, target: { role: 'dot', id: 'main-controller' },
    project_id: 'super-automation-learning-tool', task_id: task, body: 'Synthetic private receipt' };
}
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-ingress-'));
  return { root, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}
function input(root, env) {
  const file = path.join(root, 'input-' + env.message_id + '.json');
  fs.writeFileSync(file, JSON.stringify(env)); return file;
}
test('new registered ingress publishes once after durable UUID and SEND_INTENT', () => {
  const t = setup();
  try {
    const env = envelope();
    bindReceiptTask(t.root, { project_id: env.project_id, controller_id: controller, task_id: env.task_id });
    let posts = 0;
    const options = { dataRoot: t.root, receiptPublishOptions: {
      verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, body) => {
        posts++;
        const saved = readMessage(env.message_id, { dataRoot: t.root }).record;
        assert.equal(saved.task_receipt_outbox.message_id, env.message_id);
        assert.equal(saved.system_event_delivery.state, 'SEND_INTENT');
        assert.equal(repo, LEARNING); assert.equal(issue, 136);
        assert.ok(!body.includes(env.body));
        return { ok: true, comment_id: 123, url: 'https://github.com/' + repo + '/pull/136#issuecomment-123' };
      }
    } };
    const file = input(t.root, env);
    const result = main(['ingest', file], options);
    assert.equal(result.receipt_outbox.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(readMessage(env.message_id, { dataRoot: t.root }).record.receipt_levels.L3_EXACT_READBACK, false);
    const duplicate = main(['ingest', file], options);
    assert.equal(duplicate.code, 'TASK_RECEIPT_ALREADY_STORED_NO_RETRY');
    assert.equal(duplicate.publication_state, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(result.code, 'TASK_RECEIPT_COMMENT_CREATED_UNREAD');
    assert.equal(result.retry_policy, 'RETAIN_UUID_NO_REPOST');
    assert.equal(main(['publish-task-receipt', env.message_id], options).ok, false);
    assert.equal(posts, 1);
  } finally { t.close(); }
});
test('interrupted pending ingress requires explicit recovery; ambiguous post is never retried', () => {
  const t = setup();
  try {
    const env = envelope();
    bindReceiptTask(t.root, { project_id: env.project_id, controller_id: controller, task_id: env.task_id });
    assert.equal(ingestEnvelope(env, { dataRoot: t.root }).ok, true);
    let posts = 0;
    const options = { dataRoot: t.root, receiptPublishOptions: {
      verifyTarget: () => ({ ok: true }), postComment: () => { posts++; return { ok: false, code: 'NETWORK_UNKNOWN' }; }
    } };
    assert.equal(main(['ingest', input(t.root, env)], options).publication_state, 'PENDING_NO_SEND');
    assert.equal(posts, 0);
    assert.equal(main(['publish-task-receipt', env.message_id], options).code, 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(main(['publish-task-receipt', env.message_id], options).code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(posts, 1);
    assert.equal(readMessage(env.message_id, { dataRoot: t.root }).record.receipt_levels.L3_EXACT_READBACK, false);
  } finally { t.close(); }
});
test('new Litorbit ingress uses its own carrier and rejects changed dispatch evidence', () => {
  const t = setup();
  try {
    const env = { ...envelope('LITORBIT_LOCAL_CONTROLS_0102_7D2F9A60'), project_id: 'Litorbit',
      source: { role: 'sub_controller', id: '01a2c256-8147-7d53-84f4-7bd85d819d8f' } };
    const { token } = bindReceiptTask(t.root, { project_id: env.project_id,
      controller_id: env.source.id, task_id: env.task_id });
    let posts = 0;
    const options = { dataRoot: t.root, receiptPublishOptions: { verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue) => { posts++; assert.equal(repo, INFRA); assert.equal(issue, 125);
        return { ok: true, comment_id: 456, url: 'https://github.com/' + repo + '/pull/125#issuecomment-456' }; } } };
    assert.equal(main(['ingest', input(t.root, env)], options).receipt_outbox.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(posts, 1);
    const dispatchFile = path.join(t.root, 'dispatches', token + '.json');
    const dispatch = JSON.parse(fs.readFileSync(dispatchFile)); dispatch.pool_identity.controller_id = controller;
    fs.writeFileSync(dispatchFile, JSON.stringify(dispatch));
    const source = readMessage(env.message_id, { dataRoot: t.root }).record;
    assert.equal(receiptAwareRoute(source, INFRA, 125, t.root), null);
    assert.equal(main(['publish-task-receipt', env.message_id], options).ok, false);
    assert.equal(posts, 1);
  } finally { t.close(); }
});
test('new learning ingress cannot downgrade on missing, corrupt or mismatched registration', () => {
  for (const failure of ['missing', 'corrupt', 'wrong-controller']) {
    const t = setup();
    try {
      const env = envelope('DOT-LEARN-114-AR03-BACKEND-20261223-2112');
      if (failure !== 'missing') {
        bindReceiptTask(t.root, { project_id: env.project_id, controller_id: controller, task_id: env.task_id });
        if (failure === 'corrupt')
          fs.writeFileSync(path.join(t.root, 'state', 'worker-pool', 'dynamic-registry.v1.json'), '{');
        else env.source.id = crypto.randomUUID();
      }
      let calls = 0;
      const options = { dataRoot: t.root, receiptPublishOptions: {
        verifyTarget: () => { calls++; return { ok: true }; },
        postComment: () => { calls++; return { ok: true }; }
      } };
      const result = main(['ingest', input(t.root, env)], options);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'TASK_RECEIPT_STORED_DELIVERY_UNVERIFIED_NO_RETRY');
      assert.equal(result.message_id, env.message_id);
      assert.equal(result.publication_state, 'PENDING_NO_SEND');
      assert.equal(result.receipt_outbox.code, 'TASK_RECEIPT_CARRIER_NOT_PROVEN_NO_SEND');
      const saved = readMessage(env.message_id, { dataRoot: t.root }).record;
      assert.ok(saved.task_receipt_outbox);
      assert.equal(receiptAwareRoute(saved, LEARNING, 136, t.root), null);
      const stripped = { ...saved }; delete stripped.task_receipt_outbox;
      assert.equal(receiptAwareRoute(stripped, LEARNING, 136, t.root), null);
      assert.equal(calls, 0);
    } finally { t.close(); }
  }
});
test('automatic ingress reports an ambiguous POST with the original UUID and no repost', () => {
  const t = setup();
  try {
    const env = envelope();
    bindReceiptTask(t.root, { project_id: env.project_id, controller_id: controller, task_id: env.task_id });
    let posts = 0;
    const options = { dataRoot: t.root, receiptPublishOptions: {
      verifyTarget: () => ({ ok: true }), postComment: () => { posts++; return { ok: false, code: 'NETWORK_UNKNOWN' }; }
    } };
    const file = input(t.root, env), result = main(['ingest', file], options);
    assert.equal(result.ok, false);
    assert.equal(result.message_id, env.message_id);
    assert.equal(result.publication_state, 'SEND_INTENT_OR_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(result.retry_policy, 'RETAIN_UUID_NO_REPOST');
    assert.equal(main(['ingest', file], options).publication_state, result.publication_state);
    assert.equal(main(['publish-task-receipt', env.message_id], options).ok, false);
    assert.equal(posts, 1);
  } finally { t.close(); }
});
test('legacy learning route remains title constrained; queued and cross-project records cannot fall back', () => {
  const t = setup();
  try {
    const env = envelope('DOT-LEARN-114-AR03-BACKEND-20261223-2112');
    assert.equal(ingestEnvelope(env, { dataRoot: t.root }).ok, true);
    // Fixture for an actual record written by the previous release.
    const file = recordPath(t.root, env.message_id);
    const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete prior.task_receipt_outbox;
    fs.writeFileSync(file, JSON.stringify(prior));
    const legacy = readMessage(env.message_id, { dataRoot: t.root }).record;
    assert.equal(legacy.task_receipt_outbox, undefined);
    const route = receiptAwareRoute(legacy, LEARNING, 136, t.root);
    assert.equal(route.title_marker, 'DOT-LEARN-114');
    assert.equal(receiptAwareRoute(legacy, INFRA, 125, t.root), null);
    assert.equal(receiptAwareRoute({ ...legacy, source: { ...legacy.source, id: crypto.randomUUID() } },
      LEARNING, 136, t.root), null);
    assert.equal(receiptAwareRoute({ ...legacy, task_receipt_outbox: { schema_version: 1,
      state: 'PENDING', message_id: env.message_id } }, LEARNING, 136, t.root), null);
    let posts = 0;
    const result = publishSystemEvent(env.message_id, LEARNING, 136, { dataRoot: t.root,
      verifyTarget: (_repo, _issue, opts) => ({ ok: opts.requiredTitleMarker === 'DOT-LEARN-114' }),
      postComment: () => { posts++; return { ok: true, comment_id: 1,
        url: 'https://github.com/' + LEARNING + '/pull/136#issuecomment-1' }; } });
    assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD'); assert.equal(posts, 1);
    // An older receipt can still refer to its original title-bound PR even
    // when a newer registered carrier for the same task exists.
    bindReceiptTask(t.root, { project_id: env.project_id, controller_id: controller, task_id: env.task_id });
    assert.equal(receiptAwareRoute(legacy, LEARNING, 114, t.root).title_marker, 'DOT-LEARN-114');
    assert.equal(receiptAwareRoute(legacy, LEARNING, 999, t.root), null);
  } finally { t.close(); }
});
