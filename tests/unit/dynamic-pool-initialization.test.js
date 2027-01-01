'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../../src/core/worker-pool-store.js');
const dispatch = require('../../src/dispatch/controller-dispatch-task.js');
const registry = require('../../src/core/workspace-registry.js');

function fixture(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-init-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'runtime');
  const workspace = path.join(base, 'workspace');
  fs.mkdirSync(root);
  fs.mkdirSync(workspace);
  return { root, workspace };
}
function register(root, workspace) {
  return store.registerDynamicWorkspace(root, {
    id: 'test-independent', path: workspace, purpose: 'synthetic test', registered_by: 'unit-test',
    resource: { worker_id: 'test-independent-worker', project_id: 'test-project', controller_id: 'test-controller' }
  }, { confirmation: 'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED', expectedRevision: 0 });
}
const query = workspace => ({ workspace, executor: 'agy-cli', worker_id: 'test-independent-worker' });

test('registered dynamic resources cannot silently use legacy single-slot dispatch', async t => {
  const { root, workspace } = fixture(t);
  assert.equal(register(root, workspace).ok, true);
  assert.equal(fs.existsSync(store.configPath(root)), false);
  for (const call of [
    () => dispatch.selectPoolResource(root, query(workspace)),
    () => dispatch.assertPoolLease(root, query(workspace), { requireActive: true }),
    () => dispatch.preflight({}, query(workspace), { root }),
    () => dispatch.run({}, query(workspace), { root }),
    () => dispatch.armBuildWakeBinding({}, query(workspace), { root })
  ]) assert.throws(call, /DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND/);
  await assert.rejects(dispatch.invokeBuildOnce({}, query(workspace), { root }), /DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND/);
  assert.equal(store.acquireSlotLease(root, { task_id: 'task-test-000001', task_token: 'TOKEN_TEST_000001',
    worker_id: 'test-independent-worker', owner: 'unit-test', executor: 'agy-cli' }).code,
  'DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND');
  assert.equal(fs.existsSync(path.join(root, 'state', 'dispatch-auto')), false);
  assert.deepEqual(store.readLeases(root), []);
});

test('initialized dynamic pool resolves its registered resource and acquires an exact lease', t => {
  const { root, workspace } = fixture(t);
  assert.equal(register(root, workspace).ok, true);
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [] },
    { confirmation: 'POOL_CONFIG_UPDATE_AUTHORIZED' });
  assert.equal(dispatch.selectPoolResource(root, query(workspace)).worker_id, 'test-independent-worker');
  assert.throws(() => dispatch.assertPoolLease(root, query(workspace), { requireActive: true }), /POOL_LEASE_MISSING/);
  const acquired = store.acquireSlotLease(root, { task_id: 'task-test-000001', task_token: 'TOKEN_TEST_000001',
    worker_id: 'test-independent-worker', owner: 'unit-test', executor: 'agy-cli' });
  assert.equal(acquired.ok, true);
  const actual = dispatch.assertPoolLease(root, { ...query(workspace), task_id: 'task-test-000001',
    task_token: 'TOKEN_TEST_000001' }, { requireActive: true });
  assert.equal(actual.lease.workspace_write_owner, 'test-independent-worker');
  assert.equal(actual.lease.lease_epoch, acquired.lease.lease_epoch);
  assert.equal(store.acquireSlotLease(root, { task_id: 'task-test-000002', task_token: 'TOKEN_TEST_000002',
    worker_id: 'test-independent-worker', owner: 'unit-test', executor: 'agy-cli' }).ok, false);
});

test('legacy roots remain unchanged and unreadable dynamic registries fail closed', t => {
  const { root, workspace } = fixture(t);
  assert.equal(dispatch.selectPoolResource(root, query(workspace)), null);
  const file = registry.dynamicRegistryPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{invalid');
  assert.throws(() => dispatch.selectPoolResource(root, query(workspace)), /DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND/);
});
