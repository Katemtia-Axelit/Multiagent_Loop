'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const store = require('../../src/core/worker-pool-store.js');
const binding = require('../../src/core/cursor-wake-binding-store.js');
const messages = require('../../src/dispatcher/message-store.js');
const carrier = require('../../src/dispatcher/task-receipt-carrier.js');
const archived = require('../../src/dispatcher/archived-task-receipt.js');
const outbox = require('../../src/dispatcher/system-event-outbox.js');
const { INFRA } = require('../../src/core/dispatcher-notification-route.js');
const sha = x => crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const controller = '01a2c256-8147-7d53-84f4-7bd85d819d8f';
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'archived-receipt-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'runtime'), ws = path.join(base, 'workspace');
  fs.mkdirSync(root); fs.mkdirSync(ws);
  const workspace = fs.realpathSync.native(ws), worker = 'fixture-worker', wid = 'fixture-workspace';
  const task = 'LITORBIT-ARCHIVE-TEST-20270102', token = task.replace(/-/g, '_');
  const reg = store.registerDynamicWorkspace(root, { id: wid, path: workspace, purpose: 'synthetic',
    resource: { worker_id: worker, project_id: 'Litorbit', controller_id: controller } },
  { confirmation: 'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED', expectedRevision: 0 });
  assert.equal(reg.ok, true);
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [] });
  const id = { worker_id: worker, project_id: 'Litorbit', workspace_id: wid, workspace_path: workspace,
    controller_id: controller, task_id: task, task_token: token, executor: 'agy-cli' };
  assert.equal(store.acquireSlotLease(root, id).ok, true);
  assert.equal(store.acquireWorkspaceWriteLock(root, id).ok, true);
  const active = { schema_version: 1, task_id: task, task_token: token, phase: 'PlanReady',
    state: 'ARMED', no_retry: true, expected_workspace: workspace };
  binding.writeTaskBinding(root, active);
  const sources = {};
  const taskBytes = Buffer.from(JSON.stringify({ task_id: task, task_token: token }));
  fs.mkdirSync(path.join(root, 'envelopes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'envelopes', token + '.json'), taskBytes);
  for (const [key, parts, value] of [
    ['task', ['tasks', token + '.json'], { task_id: task, task_token: token }],
    ['dispatch_intent', ['state','dispatch-auto',token + '.json'], { task_id: task, task_token: token,
      status: 'SEND_INTENT_NO_AUTO_RETRY', envelope_sha256: sha(taskBytes), project_id: 'Litorbit',
      controller_id: controller, worker_id: worker, workspace_id: wid }],
    ['runtime', ['state','dispatch-auto-runtime',token + '.json'], { task_id: task, task_token: token,
      no_retry: true, state: 'NEEDS_CONTROLLER_DECISION', runner_exited_at: new Date().toISOString() }]
  ]) {
    const file = path.join(root, ...parts), bytes = Buffer.from(JSON.stringify(value));
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes);
    sources[key] = { present: true, size_bytes: bytes.length, sha256: sha(bytes) };
  }
  sources.dispatch_receipt = { present: false };
  assert.equal(store.markSlotUnknown(root, id).ok, true);
  const current = binding.readTaskBinding(root, token);
  const archive = { schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
    task_id: task, task_token: token, workspace, delivery_outcome: 'UNKNOWN', no_retry: true,
    archived_at: new Date().toISOString(), binding_sha256: binding.bindingDigest(current),
    authorization: { source: 'USER_DIRECT', confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
    source_snapshot: { workspace_id: wid, sources, binding_sha256: binding.bindingDigest(current) } };
  binding.archiveActiveBinding(root, { taskId: task, taskToken: token, expectedWorkspace: workspace,
    expectedActiveSha256: binding.bindingDigest(current), archiveRecord: archive });
  assert.equal(store.releaseArchivedTaskSlot(root, id, {
    confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
    probe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true })
  }).ok, true);
  function receipt(reply) {
    const message_id = crypto.randomUUID();
    const env = { schema_version: 1, message_id, kind: 'task_receipt',
      source: { role: 'sub_controller', id: controller }, target: { role: 'dot', id: 'main-controller' },
      project_id: 'Litorbit', task_id: task, body: 'Synthetic failure remains UNKNOWN',
      ...(reply ? { reply_to_message_id: reply } : {}) };
    assert.equal(messages.ingestEnvelope(env, { dataRoot: root }).ok, true);
    return messages.readMessage(message_id, { dataRoot: root }).record;
  }
  const original = receipt();
  return { root, task, token, original, receipt };
}
test('new supplementary receipt binds an archived failure; original remains unsent', t => {
  const f = fixture(t), newer = f.receipt(f.original.message_id);
  assert.equal(carrier.resolveTaskReceiptCarrier(f.original, f.root), null);
  const route = carrier.resolveTaskReceiptCarrier(newer, f.root);
  assert.equal(route.issue, 125);
  assert.equal(route.archived_receipt_proof.original_message_id, f.original.message_id);
  let calls = 0, posted;
  const options = { dataRoot: f.root, verifyTarget: () => ({ ok: true }), postComment: (_r, _i, body) => {
    calls++; posted = body; return { ok: true, comment_id: 123,
      url: 'https://github.com/' + INFRA + '/pull/125#issuecomment-123' };
  } };
  assert.equal(outbox.publishSystemEvent(newer.message_id, INFRA, 125, options).code, 'GITHUB_COMMENT_CREATED_UNREAD');
  assert.ok(posted.includes('UNKNOWN_NO_RETRY') && posted.includes(f.original.message_id));
  assert.ok(!posted.includes('Synthetic failure'));
  const second = f.receipt(f.original.message_id);
  assert.equal(outbox.publishSystemEvent(second.message_id, INFRA, 125, options).code,
    'ARCHIVED_RECEIPT_ALREADY_CLAIMED_OR_UNKNOWN_NO_SEND');
  assert.equal(calls, 1);
  const original = messages.readMessage(f.original.message_id, { dataRoot: f.root }).record;
  assert.equal(original.system_event_delivery, undefined);
  assert.equal(original.receipt_levels.L3_EXACT_READBACK, false);
});
test('identity, source changes and unproven releases fail closed', t => {
  const f = fixture(t), newer = f.receipt(f.original.message_id);
  assert.ok(archived.resolveArchivedReceipt(newer, f.root));
  assert.equal(carrier.resolveTaskReceiptCarrier({ ...newer, source: { ...newer.source, id: crypto.randomUUID() } }, f.root), null);
  const file = path.join(f.root, 'state','dispatch-auto',f.token + '.json');
  const original = fs.readFileSync(file);
  fs.appendFileSync(file, ' ');
  assert.equal(archived.resolveArchivedReceipt(newer, f.root), null);
  fs.writeFileSync(file, original);
  const dir = path.join(store.poolDir(f.root), 'recovery-evidence');
  const receipt = fs.readdirSync(dir).find(n => n.endsWith('.receipt.json'));
  const release = path.join(dir, receipt);
  const data = JSON.parse(fs.readFileSync(release)); data.evidence.lease_sha256 = '0'.repeat(64);
  fs.writeFileSync(release, JSON.stringify(data));
  assert.equal(archived.resolveArchivedReceipt(newer, f.root), null);
});
test('normal ingress publishes a new supplement once and preserves an unknown POST', t => {
  const f = fixture(t), { main } = require('../../src/dispatcher/dispatcher-cli.js');
  const envelope = { schema_version: 1, message_id: crypto.randomUUID(), kind: 'task_receipt',
    source: { role: 'sub_controller', id: controller }, target: { role: 'dot', id: 'main-controller' },
    project_id: 'Litorbit', task_id: f.task, reply_to_message_id: f.original.message_id,
    body: 'Synthetic supplement: original outcome remains unknown' };
  const file = path.join(f.root, 'supplement-input.json');
  fs.writeFileSync(file, JSON.stringify(envelope));
  let posts = 0;
  const options = { dataRoot: f.root, receiptPublishOptions: { verifyTarget: () => ({ ok: true }),
    postComment: () => { posts++; return { ok: false, code: 'NETWORK_UNKNOWN' }; } } };
  const result = main(['ingest', file], options);
  assert.equal(result.ok, false);
  assert.equal(result.message_id, envelope.message_id);
  assert.equal(result.publication_state, 'SEND_INTENT_OR_OUTCOME_UNKNOWN_NO_RETRY');
  assert.equal(main(['ingest', file], options).code, 'TASK_RECEIPT_ALREADY_STORED_NO_RETRY');
  assert.equal(posts, 1);
  assert.equal(messages.readMessage(f.original.message_id, { dataRoot: f.root }).record.system_event_delivery, undefined);
});

const { recordDotReadback, recordDotTaskReceiptReadback } = require('../../src/dispatcher/recipient-receipt.js');
const { receiptAwareRoute } = require('../../src/dispatcher/task-receipt-carrier.js');
function assertSupplementReadback(f, newer, eventId, commentId) {
  const source = messages.readMessage(newer.message_id, { dataRoot: f.root }).record;
  assert.equal(receiptAwareRoute(source, INFRA, 125, f.root)?.archived_receipt_proof.original_message_id,
    f.original.message_id);
  const dotEvent = crypto.randomUUID();
  assert.equal(recordDotReadback(eventId, commentId, dotEvent, { dataRoot: f.root }).code,
    'RECIPIENT_RECEIPT_RECORDED');
  assert.equal(recordDotTaskReceiptReadback(newer.message_id, eventId, commentId, dotEvent,
    source.final_body_sha256, { dataRoot: f.root }).code, 'TASK_RECEIPT_READBACK_CONFIRMED');
  const confirmed = messages.readMessage(newer.message_id, { dataRoot: f.root }).record;
  assert.equal(confirmed.receipt_levels.L3_EXACT_READBACK, true);
  assert.equal(confirmed.receipt_levels.L1_NEW_TURN, false);
  assert.equal(confirmed.receipt_levels.L2_ANCHORED_ACK, false);
  assert.equal(confirmed.recipient_processed, false);
  assert.equal(confirmed.recipient_receipts[0].final_body_sha256, source.final_body_sha256);
  assert.equal(messages.readMessage(f.original.message_id, { dataRoot: f.root }).record.system_event_delivery, undefined);
  assert.equal(messages.readMessage(f.original.message_id, { dataRoot: f.root }).record.receipt_levels.L3_EXACT_READBACK, false);
  return confirmed;
}
test('archived supplement normal comment retains route through ordered exact L3 readback', t => {
  const f = fixture(t), newer = f.receipt(f.original.message_id);
  const originalBytes = fs.readFileSync(messages.recordPath(f.root, f.original.message_id));
  let posts = 0;
  const sent = outbox.publishSystemEvent(newer.message_id, INFRA, 125, { dataRoot: f.root,
    verifyTarget: () => ({ ok: true }), postComment: () => { posts++; return { ok: true, comment_id: 246,
      url: 'https://github.com/' + INFRA + '/pull/125#issuecomment-246' }; } });
  assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
  const confirmed = assertSupplementReadback(f, newer, sent.system_event_message_id, 246);
  assert.equal(confirmed.receipt_levels.L0_TOOL_ACCEPTED, true);
  assert.equal(posts, 1);
  assert.deepEqual(fs.readFileSync(messages.recordPath(f.root, f.original.message_id)), originalBytes);
});
test('ambiguous archived supplement reconciles by authenticated read only and reaches L3 without repost', t => {
  const f = fixture(t), newer = f.receipt(f.original.message_id);
  const originalBytes = fs.readFileSync(messages.recordPath(f.root, f.original.message_id));
  let posts = 0, posted;
  const sent = outbox.publishSystemEvent(newer.message_id, INFRA, 125, { dataRoot: f.root,
    verifyTarget: () => ({ ok: true }), postComment: (_repo, _issue, body) => {
      posts++; posted = body; return { ok: false, code: 'NETWORK_UNKNOWN' }; } });
  assert.equal(sent.code, 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY');
  const unknown = messages.readMessage(newer.message_id, { dataRoot: f.root }).record;
  assert.equal(unknown.receipt_levels.L0_TOOL_ACCEPTED, false);
  const reconciled = outbox.reconcileSystemEvent(newer.message_id, { dataRoot: f.root,
    verifyTarget: () => ({ ok: true }), readApi: endpoint => endpoint === 'user'
      ? { ok: true, data: { id: 9 } }
      : { ok: true, data: [{ id: 247, user: { id: 9 }, body: posted,
        html_url: 'https://github.com/' + INFRA + '/pull/125#issuecomment-247' }] } });
  assert.equal(reconciled.code, 'GITHUB_COMMENT_RECONCILED_UNREAD');
  assert.equal(reconciled.event_message_id, unknown.system_event_delivery.event_message_id);
  const confirmed = assertSupplementReadback(f, newer, reconciled.event_message_id, 247);
  assert.equal(confirmed.receipt_levels.L0_TOOL_ACCEPTED, false);
  assert.equal(posts, 1);
  assert.deepEqual(fs.readFileSync(messages.recordPath(f.root, f.original.message_id)), originalBytes);
});
