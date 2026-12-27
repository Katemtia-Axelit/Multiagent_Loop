'use strict';
/**
 * worker-pool-routing.test.js
 *
 * Synthetic/tempfile validation of exact-slot event routing, dedup,
 * out-of-order receipts, UNKNOWN isolation and drain/recovery.
 * No production transport or production DATA_ROOT mutation.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../../src/core/worker-pool-store.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
const hookConsumer = require('../../src/watchers/cursor-hook-wake-consumer.js');
const pool = require('../../src/core/worker-resource-pool.js');
const recipientReceipt = require('../../src/dispatcher/recipient-receipt.js');
const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { readRunSummaries } = require('../../src/viz/gui/control-run-summary.js');

const UUID = n => String(n).padStart(8, '0') + '-1111-4111-8111-' + String(n).padStart(12, '0');
const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_WS_AR03', 'CONTROLLER_LOOP_ROOT'];

function envFor(count = 2) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-routing-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  const ids = ['main', 'training', 'ar03'].slice(0, count);
  const dirs = ids.map(id => fs.mkdtempSync(path.join(base, id + '-')));
  for (let i = 0; i < ids.length; i++)
    process.env['CONTROLLER_LOOP_WS_' + ids[i].toUpperCase()] = dirs[i];
  process.env.CONTROLLER_LOOP_ROOT = root;
  const resources = dirs.map((dir, i) => ({
    worker_id: 'worker-' + (i + 1), project_id: 'project-' + (i + 1),
    workspace_id: ids[i], workspace_path: dir,
    controller_id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    source_controller_id: 'main-controller',
    target_controller_id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    session_scope: 'isolated', status: 'REGISTERED', executor: 'agy-cli'
  }));
  store.writeConfig(root, { schema_version: 1, capacity: resources.length, resources });
  return { base, root, dirs, resources,
    cleanup() {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fs.rmSync(base, { recursive: true, force: true });
    } };
}
function identity(resource, n) {
  return { worker_id: resource.worker_id, project_id: resource.project_id,
    workspace_id: resource.workspace_id, workspace_path: resource.workspace_path,
    controller_id: resource.controller_id, task_id: 'DOT-POOL-' + n,
    task_token: 'DOT_POOL_TOKEN_' + String(n).padStart(10, '0'),
    run_id: UUID(n + 100), conversation_id: UUID(n + 200),
    generation_id: UUID(n + 300), event_id: UUID(n + 400), owner: 'synthetic-routing' };
}
function armBinding(root, id, model = 'synthetic-model-high') {
  bindingStore.writeActiveBinding(root, {
    schema_version: 1, task_id: id.task_id, task_token: id.task_token,
    phase: 'PlanReady', state: 'ARMED', no_retry: true,
    expected_workspace: id.workspace_path, expected_model: model,
    plan_token: 'DOT_PLAN_TOKEN_' + id.task_token.slice(-12),
    codex_thread_id: id.controller_id, codex_thread_title: id.controller_id,
    plans_directory: path.join(id.workspace_path, 'plans')
  });
}
function hookEvent(id, { model = 'synthetic-model-high', generation = null, conversation = null } = {}) {
  return { hook_event_name: 'afterAgentResponse', conversation_id: conversation || id.conversation_id,
    generation_id: generation || id.generation_id, model,
    workspace_roots: [id.workspace_path], source: 'PINNED_CURSOR_HOOK' };
}

test('verifyIdentity enforces executor binding while keeping legacy Cursor leases compatible', () => {
  const env = envFor(2);
  try {
    const legacyConfig=store.readConfig(env.root);
    legacyConfig.resources.forEach(r=>{delete r.executor});
    store.writeConfig(env.root,legacyConfig);
    const base = identity(env.resources[0], 55);
    const legacy = store.acquireSlotLease(env.root, base);
    assert.equal(legacy.ok, true);
    assert.equal(legacy.lease.executor, undefined);
    assert.equal(store.verifyIdentity(env.root, { ...base, executor: 'cursor' }).ok, true);
    const crossExecutor = store.verifyIdentity(env.root, { ...base, executor: 'agy-cli' });
    assert.equal(crossExecutor.ok, false);
    assert.equal(crossExecutor.code, 'POOL_LEASE_EXECUTOR_MISMATCH');
    assert.equal(crossExecutor.no_retry, true);
    assert.equal(store.releaseSlotLease(env.root, { ...base, executor: 'agy-cli' }).ok, false);
    assert.equal(store.releaseSlotLease(env.root, base).ok, true);

    const agy = identity(env.resources[1], 56);
    agy.executor = 'agy-cli';
    const agyConfig=store.readConfig(env.root);
    agyConfig.resources[1].executor='agy-cli';
    store.writeConfig(env.root,agyConfig);
    const acquired = store.acquireSlotLease(env.root, agy);
    assert.equal(acquired.ok, true);
    assert.equal(acquired.lease.executor, 'agy-cli');
    assert.equal(store.verifyIdentity(env.root, { ...agy, executor: 'agy-cli' }).ok, true);
    const wrong = store.verifyIdentity(env.root, { ...agy, executor: 'cursor' });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.code, 'POOL_LEASE_EXECUTOR_MISMATCH');
    assert.equal(store.markSlotUnknown(env.root, agy, { reason_code: 'DELIVERY_UNCERTAIN' }).ok, true);
    assert.equal(store.verifyIdentity(env.root, agy).ok, true);
    assert.equal(store.releaseSlotLease(env.root, agy).code, 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE');
    const settle = store.settleTaskSlot(env.root, agy);
    assert.equal(settle.ok, false);
    assert.equal(settle.no_retry, true);
    assert.equal(store.acquireWorkspaceWriteLock(env.root, agy).ok, false);
    assert.equal(store.readLease(env.root, agy.worker_id).state, 'UNKNOWN');
    assert.equal(store.readWorkspaceLock(env.root, agy.workspace_path).task_token, agy.task_token);
    assert.equal(store.releaseSlotLease(env.root, base).ok, false);
  } finally { env.cleanup(); }
});

test('exact identity, dedup and cross-target rejection on independent slots', () => {
  const env = envFor(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    assert.equal(store.acquireSlotLease(env.root, b).ok, true);
    armBinding(env.root, a); armBinding(env.root, b);
    const eventA = hookEvent(a), eventB = hookEvent(b);
    const first = hookConsumer.consume(eventA, { dataRoot: env.root, firstHookNotify: false, validateOnly: true });
    assert.equal(first.status, 'VALIDATED_NO_SEND');
    assert.equal(eventA.conversation_id, a.conversation_id);
    const wrongTarget = hookConsumer.consume({ ...eventA, workspace_roots: [b.workspace_path] },
      { dataRoot: env.root, firstHookNotify: false, validateOnly: true });
    assert.equal(wrongTarget.no_retry, true);
    assert.equal(wrongTarget.status, 'POOL_TARGET_NOT_BOUND_NO_SEND');
    const replay = hookConsumer.consume(eventA, { dataRoot: env.root, firstHookNotify: false, validateOnly: true });
    assert.equal(replay.status, 'VALIDATED_NO_SEND');
    assert.equal(replay.task_token, a.task_token);
    const wrongGeneration = hookConsumer.consume({ ...eventA, model: 'other-model' },
      { dataRoot: env.root, firstHookNotify: false, validateOnly: false,
        runClaimFn: () => ({ status: 'CLAIM_NOT_INVOKED' }) });
    assert.equal(wrongGeneration.status, 'EVENT_MODEL_MISMATCH');
    assert.notEqual(pool.poolIdentityKey(a, env.resources[0]), pool.poolIdentityKey(b, env.resources[1]));
    assert.equal(eventB.conversation_id !== eventA.conversation_id, true);
  } finally { env.cleanup(); }
});

test('out-of-order completions route to original target receipts without cross-wiring', () => {
  const env = envFor(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    const la = store.acquireSlotLease(env.root, a), lb = store.acquireSlotLease(env.root, b);
    assert.equal(la.ok, true); assert.equal(lb.ok, true);
    const messageId = r => UUID(r === 'a' ? 700 : 701), sourceEventId = r => UUID(r === 'a' ? 702 : 703);
    const commentId = r => (r === 'b' ? 912 : 911);
    for (const which of ['b', 'a']) {
      const envelope = ingestEnvelope({ schema_version: 1, message_id: messageId(which),
        kind: 'system_event', source: { role: 'main_controller', id: 'dot-marker-probe' },
        target: { role: 'sub_controller', id: 'local-dispatcher-probe' },
        body: 'DISPATCHER_PROBE:POOL_ROUTING_' + which.toUpperCase() }, { dataRoot: env.root });
      assert.equal(envelope.ok, true);
      const sent = publishSystemEvent(envelope.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
        { dataRoot: env.root, verifyTarget: () => ({ ok: true }),
          postComment: () => ({ ok: true, comment_id: commentId(which),
            url: `https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/92#issuecomment-${commentId(which)}` }) });
      assert.equal(sent.ok, true);
      const slot = which === 'a' ? a : b, lease = which === 'a' ? la : lb;
      const readback = recipientReceipt.recordDotReadback(sent.system_event_message_id, commentId(which),
        sourceEventId(which), { dataRoot: env.root, worker_id: slot.worker_id,
          controller_id: slot.controller_id, identity_sha256: lease.identity_sha256 });
      assert.equal(readback.code, 'RECIPIENT_RECEIPT_RECORDED');
      const stored = readMessage(sent.system_event_message_id, { dataRoot: env.root }).record;
      assert.equal(stored.recipient_receipts[0].worker_id, slot.worker_id);
      assert.equal(stored.recipient_receipts[0].controller_id, slot.controller_id);
      assert.equal(stored.recipient_receipts[0].target_identity_sha256, lease.identity_sha256);
    }
    // Dynamic panel projects both registered resources with their own worker/lease identity.
    const panel = readRunSummaries({ dataRoot: env.root, now: Date.parse('2026-12-24T10:02:00Z') });
    assert.equal(panel.projects.length, 2);
    assert.deepEqual(panel.projects.map(p => p.worker_id).sort(), ['worker-1', 'worker-2']);
    assert.equal(JSON.stringify(panel).includes('PRIVATE'), false);
  } finally { env.cleanup(); }
});

test('UNKNOWN isolation freezes only affected slot and write lock while the other settles', () => {
  const env = envFor(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    assert.equal(store.acquireSlotLease(env.root, b).ok, true);
    assert.equal(store.markSlotUnknown(env.root, a, { reason_code: 'DELIVERY_UNCERTAIN' }).ok, true);
    const unknown = store.readLease(env.root, 'worker-1');
    assert.equal(unknown.state, 'UNKNOWN');
    assert.equal(unknown.no_retry, true);
    assert.equal(store.readWorkspaceLock(env.root, a.workspace_path).task_token, a.task_token);
    assert.equal(store.acquireSlotLease(env.root, identity(env.resources[0], 3)).ok, false);
    assert.equal(store.releaseSlotLease(env.root, b).ok, true);
    assert.equal(store.readLease(env.root, 'worker-2'), null);
    assert.equal(store.inspectPool(env.root).unknown_leases, 1);
    const replay = hookConsumer.consume(hookEvent(a), { dataRoot: env.root, validateOnly: true });
    assert.equal(replay.no_retry, true);
    assert.notEqual(replay.status, 'FIRST_HOOK_CANDIDATE_CAPTURED');
  } finally { env.cleanup(); }
});

test('no new admission during DRAINING; recovery quarantines only proven-dead UNKNOWN with evidence', () => {
  const env = envFor(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    assert.equal(store.markSlotUnknown(env.root, a, { reason_code: 'FAULT_UNKNOWN' }).ok, true);
    const quiescence = require('../../src/core/runtime-quiescence.js');
    const fence = quiescence.begin(env.root, { reason: 'SAFE_DRAIN_TEST' });
    assert.equal(store.acquireSlotLease(env.root, b).ok, false);
    assert.throws(() => quiescence.withSlotAdmission(env.root, 'worker-2', 'test', () => {}), /RUNTIME_QUIESCING_NO_SEND/);
    const preserved = store.drainAndRecover(env.root, { maintenanceId: fence.maintenance_id,
      confirmation: 'POOL_DRAIN_RECOVERY_CONFIRMED', archiveLease: () => false });
    assert.equal(preserved.ok, true);
    assert.equal(preserved.quarantined.length, 0);
    assert.equal(store.readLease(env.root, 'worker-1').state, 'UNKNOWN');
    const recovered = store.drainAndRecover(env.root, { maintenanceId: fence.maintenance_id,
      confirmation: 'POOL_DRAIN_RECOVERY_CONFIRMED', archiveLease: lease => lease.state === 'UNKNOWN' });
    assert.equal(recovered.quarantined.length, 1);
    assert.ok(recovered.quarantined[0].evidence.lease_sha256);
    assert.ok(recovered.quarantined[0].evidence.lock_sha256);
    assert.equal(store.readWorkspaceLock(env.root, a.workspace_path), null);
    assert.equal(quiescence.resume(env.root, fence.maintenance_id).state, 'OPEN');
    assert.equal(store.acquireSlotLease(env.root, identity(env.resources[1], 9)).ok, true);
  } finally { env.cleanup(); }
});
