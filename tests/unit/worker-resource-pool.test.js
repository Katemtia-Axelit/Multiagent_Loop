'use strict';
/**
 * worker-resource-pool.test.js
 *
 * Synthetic/tempfile validation of the bounded, config-driven Worker pool.
 * No production transport, no production DATA_ROOT write, no source changes
 * required for capacity 3.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pool = require('../../src/core/worker-resource-pool.js');
const store = require('../../src/core/worker-pool-store.js');
const quiescence = require('../../src/core/runtime-quiescence.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
const ownership = require('../../src/core/batch-token-ownership.js');

const UUID = n => String(n).padStart(8, '0') + '-1111-4111-8111-' + String(n).padStart(12, '0');
const WORKSPACES = ['main', 'training', 'ar03'];
const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_WS_AR03', 'CONTROLLER_LOOP_ROOT'];

function tempEnv(count = 1) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-pool-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  const dirs = WORKSPACES.map(id => fs.mkdtempSync(path.join(base, id + '-')));
  for (let i = 0; i < WORKSPACES.length; i++)
    process.env['CONTROLLER_LOOP_WS_' + WORKSPACES[i].toUpperCase()] = dirs[i];
  process.env.CONTROLLER_LOOP_ROOT = root;
  const resources = Array.from({ length: count }, (_, i) => ({
    worker_id: 'worker-' + (i + 1), project_id: 'project-' + (i + 1),
    workspace_id: WORKSPACES[i], workspace_path: dirs[i],
    controller_id: 'sub-controller-' + (i + 1),
    source_controller_id: 'main-controller',
    target_controller_id: 'sub-controller-' + (i + 1),
    session_scope: 'isolated', status: 'REGISTERED'
  }));
  const config = { schema_version: 1, capacity: count, resources };
  store.writeConfig(root, config);
  const cleanup = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(base, { recursive: true, force: true });
  };
  return { base, root, dirs, resources, config, cleanup };
}
const identity = (resource, n) => ({
  worker_id: resource.worker_id, project_id: resource.project_id,
  workspace_id: resource.workspace_id, workspace_path: resource.workspace_path,
  controller_id: resource.controller_id, task_id: 'DOT-POOL-' + n,
  task_token: 'DOT_POOL_TOKEN_' + String(n).padStart(10, '0'),
  run_id: UUID(n + 100), conversation_id: UUID(n + 200),
  generation_id: UUID(n + 300), event_id: UUID(n + 400),
  owner: 'synthetic-test'
});

test('pure contract enforces default capacity 1 and rejects invalid config', () => {
  assert.equal(pool.capacityFor({ schema_version: 1, capacity: 1, resources: [] }), 1);
  assert.throws(() => pool.validateConfig({ schema_version: 1, capacity: 0, resources: [] }), /POOL_CAPACITY_INVALID/);
  assert.throws(() => pool.validateConfig({ schema_version: 1, capacity: 1, resources: [
    { worker_id: 'w1', project_id: 'p', workspace_id: 'main', workspace_path: 'C:\\tmp\\a', controller_id: 'c' },
    { worker_id: 'w2', project_id: 'p', workspace_id: 'training', workspace_path: 'C:\\tmp\\b', controller_id: 'c' }
  ] }), /POOL_RESOURCES_EXCEED_CAPACITY/);
  assert.equal(pool.normalizeWorkspace('D:/a/b/') === pool.normalizeWorkspace('d:\\a\\b'), true);
});

test('default capacity 1 + legacy single-slot binding compatibility', () => {
  const env = tempEnv(1);
  try {
    assert.equal(store.readConfig(env.root).capacity, 1);
    const token = 'DOT_LEGACY_SINGLE_20261224';
    const legacy = { schema_version: 1, task_token: token, task_id: 'DOT-LEGACY-1',
      state: 'ARMED', no_retry: true, expected_workspace: env.dirs[0], phase: 'PlanReady',
      codex_thread_id: UUID(1), codex_thread_title: 'legacy-thread' };
    bindingStore.writeActiveBinding(env.root, legacy);
    assert.equal(bindingStore.readActiveBinding(env.root).task_token, token);
    assert.equal(bindingStore.readTaskBinding(env.root, token).task_id, 'DOT-LEGACY-1');
    const first = store.acquireSlotLease(env.root, identity(env.resources[0], 1));
    assert.equal(first.ok, true);
    assert.equal(first.lease.state, 'ACTIVE');
    const second = store.acquireSlotLease(env.root, identity(env.resources[0], 2));
    assert.equal(second.ok, false);
    assert.equal(second.code, 'POOL_SLOT_BUSY_OR_UNKNOWN');
    assert.equal(store.readLease(env.root, 'worker-1').task_token, first.lease.task_token);
    assert.equal(store.releaseSlotLease(env.root, identity(env.resources[0], 1)).ok, true);
    assert.equal(store.readLease(env.root, 'worker-1'), null);
    assert.equal(store.readWorkspaceLock(env.root, env.dirs[0]), null);
  } finally { env.cleanup(); }
});

test('capacity 3 config admits three independent resources with executed overlap windows', () => {
  const env = tempEnv(3);
  try {
    const ids = [1, 2, 3].map(n => identity(env.resources[n - 1], n));
    const clock = n => new Date(Date.parse('2026-12-24T10:00:00Z') + n * 60000);
    const acquired = ids.map((id, i) => store.acquireSlotLease(env.root, id, { now: () => clock(i * 2) }));
    assert.deepEqual(acquired.map(x => x.ok), [true, true, true]);
    const poolSnapshot = store.inspectPool(env.root);
    assert.equal(poolSnapshot.capacity, 3);
    assert.equal(poolSnapshot.registered_resources, 3);
    assert.equal(poolSnapshot.active_leases, 3);
    assert.equal(poolSnapshot.workspace_locks.length, 3);
    assert.equal(new Set(poolSnapshot.workspace_locks.map(l => l.workspace_path)).size, 3);
    assert.equal(new Set(store.readLeases(env.root).map(l => l.identity_sha256)).size, 3);
    const released = ids.map((id, i) => store.releaseSlotLease(env.root, id, { now: () => clock(i * 2 + 1) }));
    assert.deepEqual(released.map(x => x.ok), [true, true, true]);
    assert.equal(store.inspectPool(env.root).active_leases, 0);
  } finally { env.cleanup(); }
});

test('reviewed direct Agent release requires proof and preserves independent leases', () => {
  const env = tempEnv(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    assert.equal(store.acquireSlotLease(env.root, b).ok, true);
    const denied = store.releaseSlotLease(env.root, a, { verifyDirectAgent: () => null });
    assert.equal(denied.code, 'DIRECT_AGENT_TERMINAL_NOT_PROVEN');
    assert.equal(store.readLease(env.root, 'worker-1').task_token, a.task_token);
    const released = store.releaseSlotLease(env.root, a, {
      verifyDirectAgent: lease => lease.task_token === a.task_token ? { kind: 'SYNTHETIC_REVIEWED_AGENT' } : null
    });
    assert.equal(released.code, 'REVIEWED_DIRECT_AGENT_SLOT_RELEASED');
    assert.equal(JSON.parse(fs.readFileSync(released.receipt, 'utf8')).task_token, a.task_token);
    assert.equal(store.readLease(env.root, 'worker-1'), null);
    assert.equal(store.readWorkspaceLock(env.root, env.dirs[0]), null);
    assert.equal(store.readLease(env.root, 'worker-2').task_token, b.task_token);
  } finally { env.cleanup(); }
});

test('same-workspace write conflict is rejected without half-written lease', () => {
  const env = tempEnv(2);
  try {
    assert.throws(() => store.writeConfig(env.root, { ...env.config, resources: [env.config.resources[0], { ...env.config.resources[1], workspace_path: env.dirs[0] }] }), /POOL_SHARED_WORKSPACE_RESOURCE_DUPLICATE/);
    const a = identity(env.resources[0], 1);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    // A slot bound to a different registered workspace cannot claim the first workspace path.
    const duplicateWorkspace = { ...identity(env.resources[1], 2), workspace_path: env.dirs[0] };
    assert.equal(store.acquireSlotLease(env.root, duplicateWorkspace).code, 'POOL_WORKSPACE_NOT_REGISTERED');
    // Direct workspace-lock conflict is rejected by the pure contract.
    assert.throws(() => pool.assertWorkspaceWritable(store.readWorkspaceLocks(env.root),
      { worker_id: 'worker-2', task_token: 'DOT_POOL_TOKEN_0000000002', workspace_path: env.dirs[0] }),
      /WORKSPACE_WRITE_CONFLICT/);
    assert.equal(store.readLease(env.root, 'worker-2'), null);
    assert.equal(store.readWorkspaceLock(env.root, env.dirs[0]).worker_id, 'worker-1');
    assert.equal(store.releaseSlotLease(env.root, a).ok, true);
  } finally { env.cleanup(); }
});

test('canonical ledger mutation and pool mutation serialize under one lock domain', () => {
  const env = tempEnv(1);
  try {
    const id = identity(env.resources[0], 7);
    const ledger = path.join(env.root, 'batch-ledgers', 'BATCH_CANONICAL.json');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(ledger, JSON.stringify({ schema_version: 1, batch_id: 'BATCH_CANONICAL', rows: [] }));
    let order = 0;
    const result = ownership.withPoolLedgerMutation(env.root, { operation: 'SYNTHETIC', task_token: id.task_token }, () => {
      order += 1;
      assert.equal(fs.existsSync(store.poolLockPath(env.root)), true);
      assert.equal(fs.existsSync(path.join(env.root, 'batch-ledgers', '.controller-lifecycle.lock')), true);
      const parsed = JSON.parse(fs.readFileSync(ledger, 'utf8'));
      parsed.rows.push({ task_token: id.task_token });
      fs.writeFileSync(ledger, JSON.stringify(parsed));
      return order;
    });
    assert.equal(result, 1);
    assert.equal(fs.existsSync(store.poolLockPath(env.root)), false);
  } finally { env.cleanup(); }
});

test('unconfigured data root keeps legacy single-slot mode', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-pool-legacy-'));
  try {
    assert.equal(bindingStore.readBindingForTask(base, 'DOT_POOL_TOKEN_0000000001'), null);
    assert.deepEqual(bindingStore.activePoolBindings(base), []);
    assert.equal(store.readConfig(base).capacity, 1);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('slot admission is blocked by global DRAINING while unrelated slots stay admitted when one is UNKNOWN', () => {
  const env = tempEnv(2);
  try {
    const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
    assert.equal(store.acquireSlotLease(env.root, a).ok, true);
    assert.equal(store.acquireSlotLease(env.root, b).ok, true);
    const unknown = store.markSlotUnknown(env.root, a, { reason_code: 'DELIVERY_UNCERTAIN' });
    assert.equal(unknown.ok, true);
    assert.equal(unknown.lease.no_retry, true);
    assert.equal(store.readWorkspaceLock(env.root, env.dirs[0]).worker_id, 'worker-1');
    assert.equal(store.releaseSlotLease(env.root, a).ok, false);
    assert.equal(store.renewSlotLease(env.root, a).ok, false);
    assert.equal(store.acquireSlotLease(env.root, identity(env.resources[0], 9)).ok, false);
    // Unrelated slot still settles.
    assert.equal(store.releaseSlotLease(env.root, b).ok, true);
    // Global maintenance fence blocks new admission.
    const fence = quiescence.begin(env.root, { reason: 'POOL_DRAIN_TEST' });
    assert.equal(fence.state, 'DRAINING');
    assert.equal(store.acquireSlotLease(env.root, identity(env.resources[1], 10)).ok, false);
    assert.throws(() => quiescence.withSlotAdmission(env.root, 'worker-1', 'test', () => {}), /RUNTIME_QUIESCING_NO_SEND/);
    const blocked = store.drainAndRecover(env.root, { maintenanceId: fence.maintenance_id,
      confirmation: 'POOL_DRAIN_RECOVERY_CONFIRMED', archiveLease: lease => lease.state === 'UNKNOWN' });
    assert.equal(blocked.ok, true);
    assert.equal(blocked.quarantined.length, 1);
    assert.equal(store.readLease(env.root, 'worker-1'), null);
    assert.equal(store.readWorkspaceLock(env.root, env.dirs[0]), null);
    assert.equal(fs.readdirSync(path.join(env.root, 'state', 'worker-pool', 'recovery-evidence')).length, 3);
    const resumed = quiescence.resume(env.root, fence.maintenance_id);
    assert.equal(resumed.state, 'OPEN');
    assert.equal(store.acquireSlotLease(env.root, identity(env.resources[1], 11)).ok, true);
  } finally { env.cleanup(); }
});

test('reviewed AGY lease recovery preserves unknown evidence and requires exact proof', () => {
  const env = tempEnv(1);
  try {
    env.resources[0].executor = 'agy-cli';
    store.writeConfig(env.root, { ...env.config, resources: env.resources });
    const req = { ...identity(env.resources[0], 1748), executor: 'agy-cli' };
    assert.equal(store.acquireSlotLease(env.root, req).ok, true);
    assert.equal(store.markSlotUnknown(env.root, req, { reason_code: 'AGY_RESPONSE_TOKEN_MISMATCH' }).ok, true);
    const options = { confirmation: 'CONTROLLER_CONFIRMED', verify: () => null };
    assert.equal(store.resumeReviewedAgyLease(env.root, req, options).code, 'REVIEWED_AGY_LEASE_PROOF_REQUIRED');
    assert.equal(store.readLease(env.root, req.worker_id).state, 'UNKNOWN');
    options.verify = () => ({ occupancy: { matching_task_process_count: 1, shared_ui_lease_available: true } });
    assert.equal(store.resumeReviewedAgyLease(env.root, req, options).ok, false);
    options.verify = () => ({ occupancy: { matching_task_process_count: 0, shared_ui_lease_available: true } });
    const result = store.resumeReviewedAgyLease(env.root, req, options);
    assert.equal(result.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(result.receipt, 'utf8')).prior_lease.state, 'UNKNOWN');
    assert.equal(store.readLease(env.root, req.worker_id).state, 'ACTIVE');
    assert.equal(store.resumeReviewedAgyLease(env.root, req, options).ok, false);
  } finally { env.cleanup(); }
});