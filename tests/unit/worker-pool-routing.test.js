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
const targetContract = require('../../src/core/worker-resource-target.js');
const registry = require('../../src/core/workspace-registry.js');
const dispatchTask = require('../../src/dispatch/controller-dispatch-task.js');

const UUID = n => String(n).padStart(8, '0') + '-1111-4111-8111-' + String(n).padStart(12, '0');
const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_WS_AR03',
  'CONTROLLER_LOOP_ROOT', 'CONTROLLER_LOOP_TOOL_AGY', 'CONTROLLER_LOOP_TOOL_CURSOR', 'APPDATA'];

function envFor(count = 2) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-routing-')));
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

test('cross-executor target derivation produces distinct identities, rejects bad observations/tampering, and blocks second writers', () => {
  const env = envFor(2);
  try {
    const toolDir = path.join(env.base, 'tools');
    fs.mkdirSync(toolDir, { recursive: true });
    process.env.CONTROLLER_LOOP_TOOL_AGY = path.join(toolDir, 'agy.exe');
    process.env.CONTROLLER_LOOP_TOOL_CURSOR = path.join(toolDir, 'cursor.exe');
    process.env.APPDATA = path.join(env.base, 'appdata');

    // Slot 1 defaults to cursor with explicit opt-in for agy-cli and pinned default target_key.
    // Slot 2 defaults to agy-cli with explicit opt-in for cursor and pinned default target_key.
    const cfg = store.readConfig(env.root);
    cfg.resources[0] = { ...cfg.resources[0], executor: 'cursor', target_key: 'CURSOR_PINNED_DEFAULT_KEY_01',
      capabilities: { executors: ['cursor', 'agy-cli'] } };
    cfg.resources[1] = { ...cfg.resources[1], executor: 'agy-cli', target_key: 'AGY_PINNED_DEFAULT_KEY_02',
      capabilities: { executors: ['cursor', 'agy-cli'] } };
    store.writeConfig(env.root, cfg);

    // 1. Opted-in cross-executor AGY Run on Slot 1 derives AGY target (never reusing CURSOR_PINNED_DEFAULT_KEY_01).
    const slot1CursorDefault = targetContract.resolveResourceTarget(cfg.resources[0], registry.forRoot(env.root), null);
    const agyOnSlot1 = { ...identity(cfg.resources[0], 301), executor: 'agy-cli' };
    // Reject AGY Run if caller supplies Cursor window/page fields.
    const agyWithWindow = store.acquireSlotLease(env.root, { ...agyOnSlot1, window_id: '12345' });
    assert.equal(agyWithWindow.ok, false);
    assert.equal(agyWithWindow.code, 'POOL_TARGET_IDENTITY_MISMATCH');

    const leasedAgy1 = store.acquireSlotLease(env.root, agyOnSlot1);
    assert.equal(leasedAgy1.ok, true);
    assert.equal(leasedAgy1.lease.executor, 'agy-cli');
    assert.equal(leasedAgy1.lease.cross_executor, true);
    assert.equal(leasedAgy1.lease.resource_executor, 'cursor');
    assert.equal(leasedAgy1.lease.window_id, null);
    assert.equal(leasedAgy1.lease.cdp_page_id, null);
    assert.equal(leasedAgy1.lease.cdp_port, null);
    assert.notEqual(leasedAgy1.lease.browser_key, slot1CursorDefault.browser_key);
    assert.notEqual(leasedAgy1.lease.target_key, slot1CursorDefault.target_key);
    assert.notEqual(leasedAgy1.lease.target_key, 'CURSOR_PINNED_DEFAULT_KEY_01');
    assert.ok(leasedAgy1.lease.target_binding_sha256);

    // Second writer using Cursor on Slot 1 is blocked while AGY holds the slot.
    const secondCursor = store.acquireSlotLease(env.root, { ...identity(cfg.resources[0], 302), executor: 'cursor' });
    assert.equal(secondCursor.ok, false);
    assert.equal(secondCursor.code, 'POOL_SLOT_BUSY_OR_UNKNOWN');

    // Tampering with selected-executor lease identity is caught on every mutation.
    const leaseFile1 = store.leasePath(env.root, cfg.resources[0].worker_id);
    const savedLease1 = fs.readFileSync(leaseFile1, 'utf8');
    const tamperedTarget = { ...leasedAgy1.lease, target_key: 'CURSOR_PINNED_DEFAULT_KEY_01' };
    fs.writeFileSync(leaseFile1, JSON.stringify(tamperedTarget));
    assert.equal(store.verifyIdentity(env.root, agyOnSlot1).code, 'POOL_LEASE_TARGET_BINDING_MISMATCH');
    assert.equal(store.renewSlotLease(env.root, agyOnSlot1).code, 'POOL_LEASE_TARGET_BINDING_MISMATCH');
    assert.equal(store.markSlotUnknown(env.root, agyOnSlot1).code, 'POOL_LEASE_TARGET_BINDING_MISMATCH');
    assert.equal(store.releaseSlotLease(env.root, agyOnSlot1).code, 'POOL_LEASE_TARGET_BINDING_MISMATCH');
    fs.writeFileSync(leaseFile1, savedLease1);

    // Mark Slot 1 UNKNOWN and verify Cursor cannot acquire or switch it.
    assert.equal(store.markSlotUnknown(env.root, agyOnSlot1, { reason_code: 'AGY_DELIVERY_UNCERTAIN' }).ok, true);
    assert.equal(store.acquireSlotLease(env.root, { ...identity(cfg.resources[0], 303), executor: 'cursor' }).code,
      'POOL_SLOT_BUSY_OR_UNKNOWN');

    // 2. Opted-in cross-executor Cursor Run on Slot 2 rejects missing/wrong Cursor observation.
    const slot2AgyDefault = targetContract.resolveResourceTarget(cfg.resources[1], registry.forRoot(env.root), null);
    const cursorOnSlot2 = { ...identity(cfg.resources[1], 304), executor: 'cursor' };
    assert.equal(store.acquireSlotLease(env.root, cursorOnSlot2).code, 'POOL_TARGET_OBSERVATION_UNPROVEN');
    assert.equal(store.acquireSlotLease(env.root, cursorOnSlot2, {
      observationsByWorker: [{ worker_id: cfg.resources[1].worker_id, window_id: '223344', cdp_page_id: 'PAGEABCD1234',
        workspace_path: cfg.resources[1].workspace_path, evidence: false }]
    }).code, 'POOL_TARGET_OBSERVATION_UNPROVEN');
    assert.equal(store.acquireSlotLease(env.root, cursorOnSlot2, {
      observationsByWorker: [{ worker_id: cfg.resources[1].worker_id, window_id: '223344', cdp_page_id: 'PAGEABCD1234',
        workspace_path: cfg.resources[0].workspace_path, evidence: true }]
    }).code, 'POOL_TARGET_WORKSPACE_MISMATCH');
    assert.equal(store.readLease(env.root, cfg.resources[1].worker_id), null);

    // Valid independent Cursor observation succeeds with distinct browser_key & target_key.
    const leasedCursor2 = store.acquireSlotLease(env.root, cursorOnSlot2, {
      observationsByWorker: [{ worker_id: cfg.resources[1].worker_id, window_id: '223344', cdp_page_id: 'PAGEABCD1234',
        workspace_path: cfg.resources[1].workspace_path, evidence: true }]
    });
    assert.equal(leasedCursor2.ok, true);
    assert.equal(leasedCursor2.lease.executor, 'cursor');
    assert.equal(leasedCursor2.lease.cross_executor, true);
    assert.equal(leasedCursor2.lease.resource_executor, 'agy-cli');
    assert.equal(leasedCursor2.lease.window_id, '223344');
    assert.equal(leasedCursor2.lease.cdp_page_id, 'PAGEABCD1234');
    assert.notEqual(leasedCursor2.lease.browser_key, slot2AgyDefault.browser_key);
    assert.notEqual(leasedCursor2.lease.target_key, slot2AgyDefault.target_key);
    assert.notEqual(leasedCursor2.lease.target_key, 'AGY_PINNED_DEFAULT_KEY_02');

    // Second writer (agy-cli) blocked while Cursor holds Slot 2; release works when untampered.
    assert.equal(store.acquireSlotLease(env.root, { ...identity(cfg.resources[1], 305), executor: 'agy-cli' }).code,
      'POOL_SLOT_BUSY_OR_UNKNOWN');
    assert.equal(store.verifyIdentity(env.root, { ...cursorOnSlot2, target_key: 'AGY_PINNED_DEFAULT_KEY_02' }).code,
      'POOL_TARGET_IDENTITY_MISMATCH');
    assert.equal(store.releaseSlotLease(env.root, cursorOnSlot2).ok, true);
  } finally { env.cleanup(); }
});

test('offline dispatcher preflight and run validate per-run executor targets and block concurrent cross-executor writers', () => {
  const env = envFor(2);
  try {
    const toolDir = path.join(env.base, 'tools');
    fs.mkdirSync(toolDir, { recursive: true });
    process.env.CONTROLLER_LOOP_TOOL_AGY = path.join(toolDir, 'agy.exe');
    process.env.CONTROLLER_LOOP_TOOL_CURSOR = path.join(toolDir, 'cursor.exe');
    process.env.APPDATA = path.join(env.base, 'appdata');

    // Slot 1: opted-in (default agy-cli, allows cursor + agy-cli).
    // Slot 2: legacy cursor only (no opt-in capabilities).
    const cfg = store.readConfig(env.root);
    cfg.resources[0] = { ...cfg.resources[0], executor: 'agy-cli', capabilities: { executors: ['cursor', 'agy-cli'] } };
    cfg.resources[1] = { worker_id: cfg.resources[1].worker_id, project_id: cfg.resources[1].project_id,
      workspace_id: cfg.resources[1].workspace_id, workspace_path: cfg.resources[1].workspace_path,
      controller_id: cfg.resources[1].controller_id, status: 'REGISTERED' };
    store.writeConfig(env.root, cfg);

    const shaFake = 'A'.repeat(64);
    const probeUsageFn = ({ now = () => new Date() } = {}) => {
      const baseMs = (now instanceof Date ? now : now()).getTime();
      const observedAt = new Date(baseMs).toISOString();
      return {
        ok: true,
        status: 'OBSERVED',
        code: 'AGY_USAGE_OBSERVED',
        source: 'AGY_CLI_USAGE_JSON',
        observed_at: observedAt,
        evidence_sha256: shaFake,
        observations: [
          {
            source: 'AGY_CLI_USAGE_JSON',
            client_kind: 'agy-cli',
            group: 'gemini',
            window: 'weekly',
            observed_at: observedAt,
            remaining_pct: 80,
            exhausted: false,
            reset_at: new Date(baseMs + 7 * 24 * 60 * 60 * 1000).toISOString(),
            evidence_sha256: shaFake
          },
          {
            source: 'AGY_CLI_USAGE_JSON',
            client_kind: 'agy-cli',
            group: 'gemini',
            window: '5h',
            observed_at: observedAt,
            remaining_pct: 90,
            exhausted: false,
            reset_at: new Date(baseMs + 5 * 60 * 60 * 1000).toISOString(),
            evidence_sha256: shaFake
          }
        ]
      };
    };
    const makePair = (n, workspace, { executor, model, context, reasoning, fast }) => {
      const token = 'DOT_ROUTING_OFFLINE_' + String(n).padStart(6, '0');
      const planToken = 'DOT_ROUTING_PLAN_' + String(n).padStart(6, '0');
      const manifest = {
        schema_version: 1, task_token: token, task_id: 'DOT-ROUTE-' + n,
        batch_id: 'BATCH_OFFLINE_ROUTING_01', purpose: 'Offline per-run executor decoupling test.',
        model_profile: { model, context, reasoning, fast },
        mode: 'Plan', mutation: 'READ_ONLY', allowed_write_files: [],
        deliverables: ['plan'], max_tool_calls: 10, max_debug_cycles: 1,
        workspace, plan_token: planToken,
        ...(executor !== undefined ? { executor } : {})
      };
      const body = 'Offline test plan body ensuring minimum length requirement is satisfied cleanly without any mutation or external side effects in this unit test.';
      const envelope = dispatchTask.contract(manifest, body + ' ' + body, { root: env.root });
      return { m: manifest, e: envelope };
    };

    // Unconfigured Slot 2 rejects AGY Run in preflight (no implicit inference/fallback).
    const unoptedAgy = makePair(401, env.dirs[1], {
      executor: 'agy-cli', model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false
    });
    assert.throws(() => dispatchTask.preflight(unoptedAgy.m, unoptedAgy.e, {
      root: env.root,
      probeUsageFn,
      prepareFn: () => ({ stage: 'VALIDATED', sha256: shaFake }),
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_AGY_CLI_DISPATCH', sha256: shaFake, report: {} })
    }), /POOL_EXECUTOR_RESOURCE_NOT_REGISTERED_NO_SEND/);

    // Opted-in Slot 1 with explicit m.executor='cursor' keeps Cursor envelope unchanged (e.executor === undefined)
    // and fails closed in preflight/run when Cursor observation is missing or points to the wrong workspace.
    const cursorOnSlot1 = makePair(402, env.dirs[0], {
      executor: 'cursor', model: 'GPT-6 Astra', context: '272K', reasoning: 'High', fast: false
    });
    assert.equal(cursorOnSlot1.e.executor, undefined);
    assert.throws(() => dispatchTask.preflight(cursorOnSlot1.m, cursorOnSlot1.e, {
      root: env.root,
      prepareFn: () => ({ stage: 'VALIDATED', sha256: shaFake }),
      ensureWindowFn: () => ({ code: 'WORKSPACE_WINDOW_ALREADY_PRESENT', window_id: '778899' }),
      observeTargetFn: () => ({
        ...targetContract.resolveResourceTarget({ ...cfg.resources[0], executor: 'cursor' }, registry.forRoot(env.root),
          { worker_id: cfg.resources[0].worker_id, window_id: '778899', cdp_page_id: 'CURSORSLOT1PAGE', workspace_path: env.dirs[1], evidence: true }),
        workspace_path: env.dirs[1]
      }),
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: shaFake, report: {} })
    }), /POOL_TARGET_WORKSPACE_MISMATCH|POOL_TARGET_OBSERVATION_UNPROVEN/);

    // Valid Cursor observation succeeds in preflight and run, stamping lease.executor === 'cursor' + Cursor target.
    const validCursorTarget = (resource) => targetContract.resolveResourceTarget(
      { ...resource, executor: 'cursor' },
      registry.forRoot(env.root),
      { worker_id: resource.worker_id, window_id: '778899', cdp_page_id: 'CURSORSLOT1PAGE', workspace_path: env.dirs[0], evidence: true }
    );
    let ensureCount = 0;
    const preflightRes = dispatchTask.preflight(cursorOnSlot1.m, cursorOnSlot1.e, {
      root: env.root,
      prepareFn: () => ({ stage: 'VALIDATED', sha256: shaFake }),
      ensureWindowFn: () => { ensureCount += 1; return { code: 'WORKSPACE_WINDOW_ALREADY_PRESENT', window_id: '778899' }; },
      observeTargetFn: (root, e, res) => validCursorTarget(res),
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: shaFake, report: {} })
    });
    assert.equal(ensureCount, 1);
    assert.equal(preflightRes.observed_target.window_id, '778899');

    let startedWorker = 0;
    const runCursor = dispatchTask.run(cursorOnSlot1.m, cursorOnSlot1.e, {
      root: env.root,
      preflightFn: () => preflightRes,
      prepareBindingFn: () => ({ binding_file: path.join(env.root, 'synthetic-binding.json') }),
      observeTargetFn: (root, e, res) => validCursorTarget(res),
      startWorkerFn: () => { startedWorker += 1; return { stage: 'SUBMISSION_STARTED', code: 'PRIMARY_DISPATCH_STARTED' }; }
    });
    assert.equal(runCursor.stage, 'SUBMISSION_STARTED');
    assert.equal(startedWorker, 1);
    const liveLease = store.readLease(env.root, cfg.resources[0].worker_id);
    assert.equal(liveLease.executor, 'cursor');
    assert.equal(liveLease.cross_executor, true);
    assert.equal(liveLease.window_id, '778899');
    assert.equal(liveLease.cdp_page_id, 'CURSORSLOT1PAGE');
    assert.throws(() => dispatchTask.assertPoolLease(env.root, { ...cursorOnSlot1.e, executor: 'agy-cli' }),
      /POOL_LEASE_EXECUTOR_MISMATCH/);

    // Concurrent AGY Run on Slot 1 is blocked without writing dispatch-auto or starting worker.
    const agyOnSlot1 = makePair(403, env.dirs[0], {
      executor: 'agy-cli', model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false
    });
    let agyStarted = 0;
    assert.throws(() => dispatchTask.run(agyOnSlot1.m, agyOnSlot1.e, {
      root: env.root,
      probeUsageFn,
      preflightFn: () => ({ stage: 'PREFLIGHT', sha256: shaFake }),
      startWorkerFn: () => { agyStarted += 1; return { stage: 'SUBMISSION_STARTED' }; }
    }), /POOL_SLOT_BUSY_OR_UNKNOWN/);
    assert.equal(agyStarted, 0);
    assert.equal(fs.existsSync(path.join(env.root, 'state', 'dispatch-auto', agyOnSlot1.m.task_token + '.json')), false);

    // Release Cursor lease, then run AGY on Slot 1 (verifying CDP window hooks are NOT called for AGY).
    assert.equal(store.releaseSlotLease(env.root, {
      worker_id: cfg.resources[0].worker_id, task_id: cursorOnSlot1.m.task_id,
      task_token: cursorOnSlot1.m.task_token, workspace_path: env.dirs[0], executor: 'cursor'
    }).ok, true);

    let cdpCalledForAgy = 0;
    const agyPreflight = dispatchTask.preflight(agyOnSlot1.m, agyOnSlot1.e, {
      root: env.root,
      probeUsageFn,
      prepareFn: () => ({ stage: 'VALIDATED', sha256: shaFake }),
      ensureWindowFn: () => { cdpCalledForAgy += 1; return {}; },
      observeTargetFn: () => { cdpCalledForAgy += 1; return {}; },
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_AGY_CLI_DISPATCH', sha256: shaFake, report: {} })
    });
    assert.equal(cdpCalledForAgy, 0);
    assert.equal(agyPreflight.observed_target, undefined);

    const runAgy = dispatchTask.run(agyOnSlot1.m, agyOnSlot1.e, {
      root: env.root,
      probeUsageFn,
      preflightFn: () => agyPreflight,
      startWorkerFn: () => { agyStarted += 1; return { stage: 'SUBMISSION_STARTED', code: 'PRIMARY_DISPATCH_STARTED' }; }
    });
    assert.equal(runAgy.stage, 'SUBMISSION_STARTED');
    assert.equal(agyStarted, 1);
    const agyLease = store.readLease(env.root, cfg.resources[0].worker_id);
    assert.equal(agyLease.executor, 'agy-cli');
    assert.equal(agyLease.window_id, null);

    // Mark AGY lease UNKNOWN and confirm neither Cursor nor AGY can admit/switch.
    assert.equal(store.markSlotUnknown(env.root, {
      worker_id: cfg.resources[0].worker_id, task_id: agyOnSlot1.m.task_id,
      task_token: agyOnSlot1.m.task_token, workspace_path: env.dirs[0], executor: 'agy-cli'
    }, { reason_code: 'AGY_UNKNOWN_BLOCK' }).ok, true);
    const cursorRetryOnSlot1 = makePair(404, env.dirs[0], {
      executor: 'cursor', model: 'GPT-6 Astra', context: '272K', reasoning: 'High', fast: false
    });
    assert.throws(() => dispatchTask.run(cursorRetryOnSlot1.m, cursorRetryOnSlot1.e, {
      root: env.root,
      preflightFn: () => preflightRes,
      observeTargetFn: (root, e, res) => validCursorTarget(res),
      startWorkerFn: () => ({ stage: 'SUBMISSION_STARTED' })
    }), /POOL_SLOT_BUSY_OR_UNKNOWN/);
  } finally { env.cleanup(); }
});
