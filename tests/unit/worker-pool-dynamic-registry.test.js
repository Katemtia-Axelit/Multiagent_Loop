'use strict';

/**
 * Dynamic workspace registry sidecar: public resolution, guarded registration,
 * legacy-reader compatibility and active-lease preservation.
 *
 * Every root, workspace, tool and profile path is a temporary directory; env
 * overrides are saved/restored. No network, no child process, no production
 * DATA_ROOT, config or lease.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const registry = require('../../src/core/workspace-registry.js');
const pool = require('../../src/core/worker-resource-pool.js');
const store = require('../../src/core/worker-pool-store.js');
const quiescence = require('../../src/core/runtime-quiescence.js');
const { CODE_ROOT } = require('../../src/core/paths.js');

const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_TOOL_AGY',
  'CONTROLLER_LOOP_TOOL_CURSOR', 'APPDATA', 'CONTROLLER_LOOP_ROOT'];
const CONFIRM = 'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED';
const savedEnv = {};
const created = [];
let mainWs, trainingWs;

const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function mk(label) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wpdr-' + label + '-')));
  created.push(dir);
  return dir;
}

test.before(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  const base = mk('env');
  mainWs = mk('main');
  trainingWs = mk('training');
  process.env.CONTROLLER_LOOP_WS_MAIN = mainWs;
  process.env.CONTROLLER_LOOP_WS_TRAINING = trainingWs;
  process.env.CONTROLLER_LOOP_TOOL_AGY = path.join(base, 'agy.exe');
  process.env.CONTROLLER_LOOP_TOOL_CURSOR = path.join(base, 'cursor.exe');
  process.env.APPDATA = path.join(base, 'appdata');
  delete process.env.CONTROLLER_LOOP_ROOT;
});
test.after(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
  }
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

const legacyConfig = () => ({ schema_version: 1, capacity: 2, resources: [
  { worker_id: 'legacy-main-w', project_id: 'proj-main', workspace_id: 'main',
    workspace_path: mainWs, controller_id: 'ctl-main', executor: 'agy-cli' },
  { worker_id: 'legacy-train-w', project_id: 'proj-train', workspace_id: 'training',
    workspace_path: trainingWs, controller_id: 'ctl-train', executor: 'agy-cli' }
] });
function newRoot() {
  const root = mk('root');
  store.writeConfig(root, legacyConfig());
  return root;
}
const request = (id, p, worker = 'agy-slot3-w') => ({ id, path: p, purpose: 'unit test workspace',
  registered_by: 'unit-test',
  resource: { worker_id: worker, project_id: 'proj-agy', controller_id: 'ctl-' + worker } });
const guard = (expectedRevision = 0) => ({ confirmation: CONFIRM, expectedRevision });
const leaseReq = (worker, n) => ({ task_id: 'task-' + n, task_token: 'TOKEN_UNIT_TEST_' + n,
  worker_id: worker, owner: 'unit-test' });
const sidecar = root => registry.dynamicRegistryPath(root);
const writeSidecar = (root, value) => {
  fs.mkdirSync(path.dirname(sidecar(root)), { recursive: true });
  fs.writeFileSync(sidecar(root), typeof value === 'string' ? value : JSON.stringify(value));
};
const entry = p => ({ path: p, kind: 'workspace', executor: 'agy-cli', purpose: 'x' });
const rawResource = (worker, id, p, extra = {}) => ({ worker_id: worker, project_id: 'proj-agy',
  workspace_id: id, workspace_path: p, controller_id: 'ctl-' + worker, executor: 'agy-cli',
  status: 'REGISTERED', ...extra });
const doc = (workspaces, resources, revision = 1) => ({ schema_version: 1, kind: 'DYNAMIC_WORKSPACE_REGISTRY',
  revision, workspaces, resources });
const staticIds = () => registry.forRoot(null).workspaceIds();

test('no sidecar: readConfig equals the legacy static config and static API is unchanged', () => {
  const root = newRoot();
  assert.deepEqual(store.readConfig(root), store.readLegacyConfig(root));
  assert.equal(store.readConfig(root).resources.length, 2);
  const view = registry.forRoot(root);
  assert.deepEqual(view.workspaceIds(), Object.keys(registry.manifest().workspaces));
  assert.equal(view.workspacePath('main'), path.resolve(mainWs));
  assert.equal(view.workspacePath('agy-slot3'), null);
  assert.deepEqual(view.describe('main'), { id: 'main', kind: 'workspace', path: path.resolve(mainWs),
    branch: null, purpose: registry.manifest().workspaces.main.purpose });
  assert.equal(view.describe('agy-slot3').id, null);
  assert.deepEqual(view.validateWorkspaceBinding(mainWs), []);
});

test('registration resolves through the public explicit-root view and validation', () => {
  const root = newRoot();
  const dir = mk('agy');
  const result = store.registerDynamicWorkspace(root, request('agy-slot3', dir), guard(0));
  assert.equal(result.ok, true);
  assert.equal(result.code, 'DYNAMIC_WORKSPACE_REGISTERED');
  assert.equal(result.revision, 1);
  const view = registry.forRoot(root);
  const ids = staticIds();
  assert.deepEqual(view.workspaceIds(), [...ids, 'agy-slot3']);
  assert.equal(view.workspacePath('agy-slot3'), path.resolve(dir));
  assert.equal(view.workspaceIdFor(dir), 'agy-slot3');
  assert.deepEqual(view.describe('agy-slot3'), { id: 'agy-slot3', kind: 'workspace', path: path.resolve(dir),
    branch: null, purpose: 'unit test workspace', dynamic: true });
  assert.equal(view.describeWorkspace(dir).id, 'agy-slot3');
  assert.deepEqual(view.validateWorkspaceBinding(dir), []);
  assert.deepEqual(view.validateWorkspaceBinding(mk('other')), ['WORKSPACE_NOT_ALLOWLISTED']);
  const surveyed = view.survey().workspaces.find(w => w.id === 'agy-slot3');
  assert.equal(surveyed.dynamic, true);
  assert.deepEqual(surveyed.issues, []);
  // The legacy static-only view never sees it.
  const legacyView = registry.forRoot(null);
  assert.equal(legacyView.workspacePath('agy-slot3'), null);
  assert.equal(legacyView.workspaceIdFor(dir), null);
  assert.deepEqual(legacyView.validateWorkspaceBinding(dir), ['WORKSPACE_NOT_ALLOWLISTED']);
  assert.deepEqual(registry.dynamicRegistryStatus(root).workspace_ids, ['agy-slot3']);
});

test('default public exports resolve the DATA_ROOT sidecar', () => {
  const root = newRoot();
  const dir = mk('agy-default');
  assert.equal(store.registerDynamicWorkspace(root, request('agy-default', dir), guard(0)).ok, true);
  const keys = [require.resolve('../../src/core/paths.js'), require.resolve('../../src/core/workspace-registry.js')];
  const before = process.env.CONTROLLER_LOOP_ROOT;
  process.env.CONTROLLER_LOOP_ROOT = root;
  for (const key of keys) delete require.cache[key];
  try {
    const fresh = require('../../src/core/workspace-registry.js');
    assert.equal(fresh.workspacePath('agy-default'), path.resolve(dir));
    assert.deepEqual(fresh.workspaceIds().slice(-1), ['agy-default']);
    assert.equal(fresh.workspaceIdFor(dir), 'agy-default');
    assert.equal(fresh.describe('agy-default').dynamic, true);
    assert.equal(fresh.describeWorkspace(dir).id, 'agy-default');
    assert.deepEqual(fresh.validateWorkspaceBinding(dir), []);
    assert.equal(fresh.workspacePath('main'), path.resolve(mainWs));
  } finally {
    if (before === undefined) delete process.env.CONTROLLER_LOOP_ROOT; else process.env.CONTROLLER_LOOP_ROOT = before;
    for (const key of keys) delete require.cache[key];
  }
});

test('legacy reader compatibility: config.json is untouched and a dynamic id there is rejected', () => {
  const root = newRoot();
  const configBytes = sha(store.configPath(root));
  const dir = mk('agy-compat');
  assert.equal(store.registerDynamicWorkspace(root, request('agy-compat', dir), guard(0)).ok, true);
  assert.equal(sha(store.configPath(root)), configBytes);
  const raw = JSON.parse(fs.readFileSync(store.configPath(root), 'utf8'));
  assert.equal(raw.resources.length, 2);
  // What a released reader does: fixed static manifest, config.json only.
  assert.equal(pool.validateConfig(raw, { registeredWorkspaces: staticIds() }).resources.length, 2);
  assert.equal(store.readLegacyConfig(root).resources.length, 2);
  // New readers merge the sidecar.
  const merged = store.readConfig(root);
  assert.equal(merged.resources.length, 3);
  assert.equal(merged.capacity, 3);
  assert.deepEqual(merged.resources.map(r => r.worker_id), ['legacy-main-w', 'legacy-train-w', 'agy-slot3-w']);
  // Writing the dynamic id into config.json is refused, so old readers never see it.
  assert.throws(() => store.writeConfig(root, merged), /POOL_WORKSPACE_NOT_REGISTERED/);
  assert.equal(sha(store.configPath(root)), configBytes);
  const poisoned = { ...raw, capacity: 3, resources: [...raw.resources, merged.resources[2]] };
  assert.throws(() => pool.validateConfig(poisoned, { registeredWorkspaces: staticIds() }),
    /POOL_WORKSPACE_NOT_REGISTERED/);
  const other = mk('poisoned');
  fs.mkdirSync(path.dirname(store.configPath(other)), { recursive: true });
  fs.writeFileSync(store.configPath(other), JSON.stringify(poisoned));
  assert.throws(() => store.readConfig(other), /POOL_WORKSPACE_NOT_REGISTERED/);
});

test('live-style active lease is preserved byte-for-byte and the new resource is admitted', () => {
  const root = newRoot();
  const first = store.acquireSlotLease(root, leaseReq('legacy-main-w', '000001'));
  assert.equal(first.code, 'POOL_SLOT_LEASED');
  const leaseFile = store.leasePath(root, 'legacy-main-w');
  const lockFile = store.workspaceLockPath(root, mainWs);
  const configBytes = sha(store.configPath(root));
  const [leaseBytes, lockBytes] = [sha(leaseFile), sha(lockFile)];

  const dir = mk('agy-live');
  assert.equal(store.registerDynamicWorkspace(root, request('agy-live', dir, 'agy-live-w'), guard(0)).ok, true);
  assert.equal(sha(leaseFile), leaseBytes);
  assert.equal(sha(lockFile), lockBytes);
  assert.equal(sha(store.configPath(root)), configBytes);
  assert.equal(store.verifyIdentity(root, { worker_id: 'legacy-main-w', task_id: 'task-000001',
    task_token: 'TOKEN_UNIT_TEST_000001', workspace_path: mainWs }).ok, true);

  const second = store.acquireSlotLease(root, leaseReq('agy-live-w', '000002'));
  assert.equal(second.code, 'POOL_SLOT_LEASED');
  assert.equal(second.lease.workspace_id, 'agy-live');
  assert.equal(second.lease.executor, 'agy-cli');
  assert.equal(store.readLeases(root).length, 2);
  assert.equal(sha(leaseFile), leaseBytes);
  assert.equal(store.acquireSlotLease(root, leaseReq('agy-live-w', '000003')).code, 'POOL_SLOT_BUSY_OR_UNKNOWN');
  assert.equal(store.renewSlotLease(root, { worker_id: 'legacy-main-w', task_id: 'task-000001',
    task_token: 'TOKEN_UNIT_TEST_000001', workspace_path: mainWs }).ok, true);
  assert.equal(store.releaseSlotLease(root, { worker_id: 'agy-live-w', task_id: 'task-000002',
    task_token: 'TOKEN_UNIT_TEST_000002', workspace_path: dir }).ok, true);
});

test('registration guards: confirmation, revision CAS, held pool lock, quiescence', () => {
  const root = newRoot();
  const dir = mk('agy-guards');
  assert.throws(() => store.registerDynamicWorkspace(root, request('agy-guards', dir), { expectedRevision: 0 }),
    /DYNAMIC_REGISTRATION_CONFIRMATION_REQUIRED/);
  assert.throws(() => store.registerDynamicWorkspace(root, request('agy-guards', dir), { confirmation: CONFIRM }),
    /DYNAMIC_REGISTRY_EXPECTED_REVISION_REQUIRED/);
  assert.equal(store.registerDynamicWorkspace(root, request('agy-guards', dir), guard(5)).code,
    'DYNAMIC_REGISTRY_REVISION_CONFLICT');
  fs.writeFileSync(store.poolLockPath(root), '{}');
  assert.throws(() => store.registerDynamicWorkspace(root, request('agy-guards', dir), guard(0)), /POOL_LOCK_BUSY/);
  fs.unlinkSync(store.poolLockPath(root));
  quiescence.begin(root, { reason: 'UNIT_TEST_DRAIN' });
  assert.equal(store.registerDynamicWorkspace(root, request('agy-guards', dir), guard(0)).code,
    'RUNTIME_QUIESCING_NO_REGISTER');
  assert.equal(fs.existsSync(sidecar(root)), false);

  const open = newRoot();
  assert.equal(store.registerDynamicWorkspace(open, request('agy-guards', dir), guard(0)).revision, 1);
  const bytes = sha(sidecar(open));
  // identical retry is an idempotent no-op even with a stale revision
  const again = store.registerDynamicWorkspace(open, request('agy-guards', dir), guard(0));
  assert.equal(again.code, 'DYNAMIC_WORKSPACE_ALREADY_REGISTERED');
  assert.equal(sha(sidecar(open)), bytes);
  assert.equal(store.registerDynamicWorkspace(open, request('agy-guards-2', mk('agy-guards2'), 'agy-two-w'),
    guard(1)).revision, 2);
});

test('registration rejects shadowing, duplicates and unsafe paths without writing', () => {
  const root = newRoot();
  const dir = mk('agy-invalid');
  const code = (req, g = guard(0)) => store.registerDynamicWorkspace(root, req, g).code;
  assert.equal(code(request('main', dir)), 'DYNAMIC_WORKSPACE_ID_SHADOWS_STATIC');
  assert.equal(code(request('MAIN', dir)), 'DYNAMIC_WORKSPACE_ID_INVALID');
  assert.equal(code(request('Agy-Upper', dir)), 'DYNAMIC_WORKSPACE_ID_INVALID');
  assert.equal(code(request('shadow-main', mainWs)), 'DYNAMIC_WORKSPACE_PATH_SHADOWED');
  assert.equal(code(request('shadow-code', CODE_ROOT)), 'DYNAMIC_WORKSPACE_PATH_SHADOWED');
  const nestedStatic = path.join(mainWs, 'nested');
  fs.mkdirSync(nestedStatic);
  assert.equal(code(request('nested-static', nestedStatic)), 'DYNAMIC_WORKSPACE_PATH_SHADOWED');
  assert.equal(code(request('relative-ws', path.join('relative', 'dir'))), 'DYNAMIC_WORKSPACE_PATH_NOT_ABSOLUTE');
  assert.equal(code(request('dotdot-ws', dir + path.sep + '..' + path.sep + path.basename(dir))),
    'DYNAMIC_WORKSPACE_PATH_NOT_ABSOLUTE');
  assert.equal(code(request('missing-ws', path.join(dir, 'nope'))), 'DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY');
  const file = path.join(dir, 'file.txt');
  fs.writeFileSync(file, 'x');
  assert.equal(code(request('file-ws', file)), 'DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY');
  const link = path.join(mk('links'), 'link');
  let linked = true;
  try { fs.symlinkSync(dir, link, 'junction'); } catch { linked = false; }
  if (linked) assert.equal(code(request('link-ws', link)), 'DYNAMIC_WORKSPACE_SYMLINK');
  assert.equal(code(request('bad-resource', dir, 'x')), 'DYNAMIC_REGISTRATION_REJECTED');
  // legacy worker id (case-insensitive) is protected
  assert.equal(code(request('dup-legacy', dir, 'LEGACY-main-w')), 'DYNAMIC_REGISTRATION_REJECTED');
  assert.equal(fs.existsSync(sidecar(root)), false);

  assert.equal(store.registerDynamicWorkspace(root, request('agy-first', dir), guard(0)).ok, true);
  const bytes = sha(sidecar(root));
  assert.equal(code(request('agy-first', mk('moved')), guard(1)), 'DYNAMIC_WORKSPACE_ID_DUPLICATE');
  assert.equal(code(request('agy-other', dir, 'agy-other-w'), guard(1)), 'DYNAMIC_WORKSPACE_PATH_DUPLICATE');
  const nestedDynamic = path.join(dir, 'nested');
  fs.mkdirSync(nestedDynamic);
  assert.equal(code(request('nested-dynamic', nestedDynamic, 'agy-nested-w'), guard(1)), 'DYNAMIC_WORKSPACE_PATH_DUPLICATE');
  assert.equal(code(request('agy-third', mk('third'), 'agy-slot3-w'), guard(1)), 'DYNAMIC_REGISTRATION_REJECTED');
  assert.equal(sha(sidecar(root)), bytes);
});

test('registration is refused while a lease or workspace lock exists for the new worker or path', () => {
  const root = newRoot();
  const staleDir = mk('stale');
  const staleLease = { schema_version: 1, worker_id: 'agy-stale-w', project_id: 'proj-agy',
    workspace_id: 'agy-stale', workspace_path: staleDir, task_token: 'TOKEN_UNIT_TEST_STALE',
    task_id: 'task-stale', controller_id: 'ctl-stale', state: 'ACTIVE', lease_epoch: 1 };
  pool.validateLease(staleLease);
  fs.mkdirSync(path.dirname(store.leasePath(root, 'agy-stale-w')), { recursive: true });
  fs.writeFileSync(store.leasePath(root, 'agy-stale-w'), JSON.stringify(staleLease));
  assert.equal(store.registerDynamicWorkspace(root, request('agy-stale', staleDir, 'agy-stale-w'), guard(0)).code,
    'DYNAMIC_REGISTRATION_ACTIVE_LEASE');
  const lockedDir = mk('locked');
  const lock = { schema_version: 1, workspace_path: lockedDir, worker_id: 'other-worker-w',
    task_token: 'TOKEN_UNIT_TEST_LOCKED', lease_epoch: 1, owner: 'unit-test' };
  pool.validateWorkspaceLock(lock);
  fs.mkdirSync(path.dirname(store.workspaceLockPath(root, lockedDir)), { recursive: true });
  fs.writeFileSync(store.workspaceLockPath(root, lockedDir), JSON.stringify(lock));
  assert.equal(store.registerDynamicWorkspace(root, request('agy-locked', lockedDir, 'agy-locked-w'), guard(0)).code,
    'DYNAMIC_REGISTRATION_ACTIVE_LEASE');
  assert.equal(fs.existsSync(sidecar(root)), false);
});

test('read time: invalid, shadowing or conflicting sidecar entries fail closed; legacy stays readable', () => {
  const root = newRoot();
  const good = mk('good');
  const dup = mk('dup');
  const file = path.join(mk('files'), 'f.txt');
  fs.writeFileSync(file, 'x');
  writeSidecar(root, doc({
    'training': entry(dup),
    'sneaky-ws': entry(trainingWs),
    'relative-ws': entry(path.join('rel', 'dir')),
    'missing-ws': entry(path.join(good, 'nope')),
    'file-ws': entry(file),
    'bad kind': entry(good),
    'cursor-ws': { ...entry(mk('cur')), executor: 'unsupported' },
    'agy-good': entry(good),
    'agy-dup': entry(good)
  }, [
    rawResource('legacy-main-w', 'agy-good', good),
    rawResource('agy-static-w', 'training', trainingWs),
    rawResource('agy-mismatch-w', 'agy-good', dup),
    rawResource('agy-cursor-w', 'agy-good', good, { executor: 'cursor' }),
    rawResource('agy-ok-w', 'agy-good', good)
  ]));
  const status = registry.dynamicRegistryStatus(root);
  const text = status.issues.join('|');
  for (const code of ['DYNAMIC_WORKSPACE_ID_SHADOWS_STATIC:training', 'DYNAMIC_WORKSPACE_PATH_SHADOWED:sneaky-ws',
    'DYNAMIC_WORKSPACE_PATH_NOT_ABSOLUTE:relative-ws', 'DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY:missing-ws',
    'DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY:file-ws', 'DYNAMIC_WORKSPACE_ID_INVALID:bad kind',
    'DYNAMIC_WORKSPACE_EXECUTOR_INVALID:cursor-ws', 'DYNAMIC_WORKSPACE_PATH_DUPLICATE:agy-dup'])
    assert.ok(text.includes(code), code + ' in ' + text);
  assert.deepEqual(status.workspace_ids, ['agy-good']);
  const view = registry.forRoot(root);
  assert.equal(view.workspacePath('training'), path.resolve(trainingWs));
  assert.equal(view.workspacePath('sneaky-ws'), null);
  const merged = store.readConfig(root);
  assert.deepEqual(merged.resources.map(r => r.worker_id), ['legacy-main-w', 'legacy-train-w', 'agy-ok-w']);
  const issues = merged.dynamic_issues.join('|');
  for (const code of ['DYNAMIC_RESOURCE_WORKER_DUPLICATE:legacy-main-w', 'DYNAMIC_RESOURCE_WORKSPACE_NOT_DYNAMIC:agy-static-w',
    'DYNAMIC_RESOURCE_PATH_MISMATCH:agy-mismatch-w', 'DYNAMIC_RESOURCE_EXECUTOR_INVALID:agy-cursor-w'])
    assert.ok(issues.includes(code), code + ' in ' + issues);
});

test('auditable idle retirement and re-registration preserve legacy readers, active leases and lock bytes', () => {
  const root = newRoot();
  const dir = mk('multiagent-agy-3');
  const req = request('multiagent-agy-3', dir, 'agy-infra-worker-3');
  assert.equal(store.registerDynamicWorkspace(root, req, guard(0)).ok, true);
  const learningLease = { schema_version: 1, worker_id: 'legacy-train-w', project_id: 'proj-train',
    workspace_id: 'training', workspace_path: trainingWs, task_token: 'DOT_LEARN_142_LEGACY_GUARD_CORRECTION_20261228_0210',
    task_id: 'DOT-LEARN-142', controller_id: 'ctl-train', state: 'ACTIVE', lease_epoch: 1 };
  pool.validateLease(learningLease);
  fs.mkdirSync(path.dirname(store.leasePath(root, 'legacy-train-w')), { recursive: true });
  const learningLeasePath = store.leasePath(root, 'legacy-train-w');
  fs.writeFileSync(learningLeasePath, JSON.stringify(learningLease));
  const learningLock = { schema_version: 1, workspace_path: trainingWs, worker_id: 'legacy-train-w',
    task_token: learningLease.task_token, lease_epoch: 1, owner: 'unit-test' };
  pool.validateWorkspaceLock(learningLock);
  const learningLockPath = store.workspaceLockPath(root, trainingWs);
  fs.mkdirSync(path.dirname(learningLockPath), { recursive: true });
  fs.writeFileSync(learningLockPath, JSON.stringify(learningLock));
  const beforeConfig = fs.readFileSync(store.configPath(root));
  const beforeLearningLease = fs.readFileSync(learningLeasePath);
  const beforeLearningLock = fs.readFileSync(learningLockPath);

  const reg = registry.readDynamicRegistry(root);
  const resource = reg.resources.find(r => r.worker_id === 'agy-infra-worker-3');
  const expectedSha = crypto.createHash('sha256').update(JSON.stringify(resource)).digest('hex').toUpperCase();
  const retireRequest = { workspace_id: 'multiagent-agy-3', worker_id: 'agy-infra-worker-3' };
  const retireGuard = { confirmation: 'DYNAMIC_WORKSPACE_RETIRE_AUTHORIZED', expectedRevision: 1,
    expectedResourceSha256: expectedSha, reason: 'OPERATOR_IDLE_RESOURCE_RETIREMENT' };

  // Reject wrong confirmation, CAS conflict, wrong resource SHA, and missing SHA.
  assert.throws(() => store.retireDynamicWorkspace(root, retireRequest, { ...retireGuard, confirmation: 'NO' }),
    /DYNAMIC_RETIRE_CONFIRMATION_REQUIRED/);
  assert.equal(store.retireDynamicWorkspace(root, retireRequest, { ...retireGuard, expectedRevision: 0 }).code,
    'DYNAMIC_RETIREMENT_REVISION_CONFLICT');
  assert.equal(store.retireDynamicWorkspace(root, retireRequest, { ...retireGuard, expectedResourceSha256: 'A'.repeat(64) }).code,
    'DYNAMIC_RETIREMENT_RESOURCE_SHA_MISMATCH');
  assert.equal(store.retireDynamicWorkspace(root, retireRequest, { ...retireGuard, expectedResourceSha256: null }).code,
    'DYNAMIC_RETIREMENT_RESOURCE_SHA_MISMATCH');

  // UNKNOWN lease on the exact dynamic worker blocks retirement with zero mutation.
  const sidecarBytes = fs.readFileSync(sidecar(root));
  const unknownLease = { ...learningLease, worker_id: 'agy-infra-worker-3', workspace_id: 'multiagent-agy-3',
    workspace_path: dir, task_token: 'TOKEN_UNIT_TEST_UNKNOWN', state: 'UNKNOWN',
    no_retry: true, controller_id: 'ctl-3' };
  pool.validateLease(unknownLease);
  fs.mkdirSync(path.dirname(store.leasePath(root, 'agy-infra-worker-3')), { recursive: true });
  fs.writeFileSync(store.leasePath(root, 'agy-infra-worker-3'), JSON.stringify(unknownLease));
  assert.equal(store.retireDynamicWorkspace(root, retireRequest, retireGuard).code,
    'DYNAMIC_RETIREMENT_ACTIVE_OR_UNKNOWN_LEASE');
  assert.deepEqual(fs.readFileSync(sidecar(root)), sidecarBytes);
  fs.unlinkSync(store.leasePath(root, 'agy-infra-worker-3'));

  // Workspace write lock on the dynamic path also blocks retirement.
  const dynamicLock = { ...learningLock, workspace_path: dir, worker_id: 'other-w', task_token: 'TOKEN_UNIT_TEST_LOCK2' };
  pool.validateWorkspaceLock(dynamicLock);
  fs.writeFileSync(store.workspaceLockPath(root, dir), JSON.stringify(dynamicLock));
  assert.equal(store.retireDynamicWorkspace(root, retireRequest, retireGuard).code,
    'DYNAMIC_RETIREMENT_WORKSPACE_LOCK_PRESENT');
  assert.deepEqual(fs.readFileSync(sidecar(root)), sidecarBytes);
  fs.unlinkSync(store.workspaceLockPath(root, dir));

  // Successful idle retirement emits an immutable receipt and leaves legacy evidence byte-identical.
  const retired = store.retireDynamicWorkspace(root, retireRequest, retireGuard);
  assert.equal(retired.ok, true);
  assert.equal(retired.revision, 2);
  const receipt = JSON.parse(fs.readFileSync(retired.receipt, 'utf8'));
  assert.equal(receipt.code, 'DYNAMIC_IDLE_WORKSPACE_RETIRED');
  assert.equal(receipt.lease_count_matching, 0);
  assert.equal(receipt.workspace_lock_count_matching, 0);
  assert.equal(receipt.before_sha256, crypto.createHash('sha256').update(sidecarBytes).digest('hex').toUpperCase());
  assert.equal(receipt.after_sha256, crypto.createHash('sha256').update(fs.readFileSync(sidecar(root))).digest('hex').toUpperCase());
  assert.deepEqual(fs.readFileSync(store.configPath(root)), beforeConfig);
  assert.deepEqual(fs.readFileSync(learningLeasePath), beforeLearningLease);
  assert.deepEqual(fs.readFileSync(learningLockPath), beforeLearningLock);
  assert.deepEqual(registry.forRoot(root).workspaceIds(), staticIds());
  assert.equal(registry.forRoot(root).workspacePath('multiagent-agy-3'), null);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids, ['multiagent-agy-3']);
  assert.equal(store.readConfig(root).resources.length, 2);

  // Re-registering a retired workspace at revision CAS 2 admits a new task.
  assert.equal(store.registerDynamicWorkspace(root, req, guard(2)).ok, true);
  const revived = registry.forRoot(root);
  assert.ok(revived.workspaceIds().includes('multiagent-agy-3'));
  assert.equal(revived.workspacePath('multiagent-agy-3'), path.resolve(dir));
  assert.equal(store.acquireSlotLease(root, leaseReq('agy-infra-worker-3', '000011')).ok, true);
});

test('retirement and re-registration retain every other retired workspace entry and active lease protection', () => {
  const root = newRoot();
  const dirA = mk('multiagent-agy-3');
  const dirB = mk('multiagent-agy-4');
  const dirC = mk('multiagent-agy-5');
  const reqA = request('multiagent-agy-3', dirA, 'agy-infra-worker-3');
  const reqB = request('multiagent-agy-4', dirB, 'agy-infra-worker-4');
  const reqC = request('multiagent-agy-5', dirC, 'agy-infra-worker-5');

  const learningLease = { schema_version: 1, worker_id: 'legacy-train-w', project_id: 'proj-train',
    workspace_id: 'training', workspace_path: trainingWs, task_token: 'DOT_LEARN_142_LEGACY_GUARD_CORRECTION_20261228_0210',
    task_id: 'DOT-LEARN-142', controller_id: 'ctl-train', state: 'ACTIVE', lease_epoch: 1 };
  pool.validateLease(learningLease);
  fs.mkdirSync(path.dirname(store.leasePath(root, 'legacy-train-w')), { recursive: true });
  const learningLeasePath = store.leasePath(root, 'legacy-train-w');
  fs.writeFileSync(learningLeasePath, JSON.stringify(learningLease));
  const learningLock = { schema_version: 1, workspace_path: trainingWs, worker_id: 'legacy-train-w',
    task_token: learningLease.task_token, lease_epoch: 1, owner: 'unit-test' };
  pool.validateWorkspaceLock(learningLock);
  fs.mkdirSync(path.dirname(store.workspaceLockPath(root, trainingWs)), { recursive: true });
  const learningLockPath = store.workspaceLockPath(root, trainingWs);
  fs.writeFileSync(learningLockPath, JSON.stringify(learningLock));
  const beforeConfig = fs.readFileSync(store.configPath(root));
  const beforeLease = fs.readFileSync(learningLeasePath);
  const beforeLock = fs.readFileSync(learningLockPath);

  assert.equal(store.registerDynamicWorkspace(root, reqA, guard(0)).ok, true);
  assert.equal(store.registerDynamicWorkspace(root, reqB, guard(1)).ok, true);
  assert.equal(store.registerDynamicWorkspace(root, reqC, guard(2)).ok, true);

  const retire = (req, revision) => {
    const reg = registry.readDynamicRegistry(root);
    const resource = reg.resources.find(r => r.worker_id === req.resource.worker_id);
    const expectedResourceSha256 = crypto.createHash('sha256').update(JSON.stringify(resource)).digest('hex').toUpperCase();
    return store.retireDynamicWorkspace(root,
      { workspace_id: req.id, worker_id: req.resource.worker_id, retired_by: 'unit-test' },
      { confirmation: 'DYNAMIC_WORKSPACE_RETIRE_AUTHORIZED', expectedRevision: revision,
        expectedResourceSha256, retired_by: 'unit-test',
        reason: 'OPERATOR_IDLE_RESOURCE_RETIREMENT' });
  };
  const rA = retire(reqA, 3);
  assert.equal(rA.ok, true);
  const rB = retire(reqB, 4);
  assert.equal(rB.ok, true);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids,
    ['multiagent-agy-3', 'multiagent-agy-4']);
  // Active lease/lock protection keeps the learning lease and lock byte-identical
  // (and is enforced directly by the dedicated registration guard tests).
  assert.equal(fs.readFileSync(store.leasePath(root, 'legacy-train-w')).toString(), JSON.stringify(learningLease));
  const rC = retire(reqC, 5);
  assert.equal(rC.ok, true);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids,
    ['multiagent-agy-3', 'multiagent-agy-4', 'multiagent-agy-5']);
  assert.deepEqual(fs.readFileSync(store.configPath(root)), beforeConfig);
  assert.deepEqual(fs.readFileSync(learningLeasePath), beforeLease);
  assert.deepEqual(fs.readFileSync(learningLockPath), beforeLock);
  assert.equal(store.readLease(root, 'legacy-train-w').state, 'ACTIVE');
  assert.equal(store.readWorkspaceLock(root, trainingWs).worker_id, 'legacy-train-w');

  // Re-register A at revision 6; B and C must remain retired with identities intact.
  assert.equal(store.registerDynamicWorkspace(root, reqA, guard(6)).ok, true);
  const status = registry.dynamicRegistryStatus(root);
  assert.deepEqual(status.retired_workspace_ids, ['multiagent-agy-4', 'multiagent-agy-5']);
  const reg = registry.readDynamicRegistry(root);
  assert.equal(reg.retired['multiagent-agy-4'].workspace_state, 'RETIRED');
  assert.equal(reg.retired['multiagent-agy-4'].path, dirB);
  assert.equal(reg.retired['multiagent-agy-4'].retired_by, 'unit-test');
  assert.equal(reg.retired['multiagent-agy-5'].workspace_state, 'RETIRED');
  assert.equal(reg.retired['multiagent-agy-5'].path, dirC);
  assert.equal(reg.retired['multiagent-agy-5'].retired_by, 'unit-test');
  assert.equal(registry.forRoot(root).workspacePath('multiagent-agy-3'), path.resolve(dirA));
  assert.equal(registry.forRoot(root).workspacePath('multiagent-agy-4'), null);
  assert.equal(registry.forRoot(root).workspacePath('multiagent-agy-5'), null);
  assert.equal(registry.dynamicRegistryStatus(root).issues.length, 0);
  assert.equal(store.acquireSlotLease(root, leaseReq('agy-infra-worker-3', '000021')).ok, true);
  assert.deepEqual(fs.readFileSync(learningLeasePath), beforeLease);
});

test('read time: env override onto a dynamic path wins statically and excludes the dynamic entry', () => {
  const root = newRoot();
  const dir = mk('agy-env');
  assert.equal(store.registerDynamicWorkspace(root, request('agy-env', dir), guard(0)).ok, true);
  const before = process.env.CONTROLLER_LOOP_WS_TRAINING;
  process.env.CONTROLLER_LOOP_WS_TRAINING = dir;
  try {
    const view = registry.forRoot(root);
    assert.equal(view.workspacePath('agy-env'), null);
    assert.equal(view.workspaceIdFor(dir), 'training');
    assert.ok(registry.dynamicRegistryStatus(root).issues.includes('DYNAMIC_WORKSPACE_PATH_SHADOWED:agy-env'));
  } finally {
    process.env.CONTROLLER_LOOP_WS_TRAINING = before;
  }
});

test('corrupt, oversized or unsupported sidecars never break static resolution or legacy leases', () => {
  const bad = [
    ['not json', '{nope', 'DYNAMIC_REGISTRY_UNREADABLE'],
    ['oversized', ' '.repeat(70 * 1024), 'DYNAMIC_REGISTRY_UNREADABLE'],
    ['wrong schema', JSON.stringify({ ...doc({}, []), schema_version: 2 }), 'DYNAMIC_REGISTRY_SCHEMA_UNSUPPORTED'],
    ['wrong kind', JSON.stringify({ ...doc({}, []), kind: 'OTHER' }), 'DYNAMIC_REGISTRY_SCHEMA_UNSUPPORTED'],
    ['bad revision', JSON.stringify({ ...doc({}, []), revision: 0 }), 'DYNAMIC_REGISTRY_SCHEMA_UNSUPPORTED']
  ];
  for (const [label, content, issue] of bad) {
    const root = newRoot();
    writeSidecar(root, content);
    const status = registry.dynamicRegistryStatus(root);
    assert.deepEqual(status.issues, [issue], label);
    assert.deepEqual(status.workspace_ids, [], label);
    assert.deepEqual(registry.forRoot(root).workspaceIds(), staticIds(), label);
    const config = store.readConfig(root);
    assert.deepEqual(config.resources, store.readLegacyConfig(root).resources, label);
    assert.equal(store.acquireSlotLease(root, leaseReq('legacy-train-w', '000010')).code, 'POOL_SLOT_LEASED', label);
    assert.equal(store.registerDynamicWorkspace(root, request('agy-bad', mk('bad')), guard(0)).code,
      'DYNAMIC_REGISTRY_UNHEALTHY', label);
  }
});

test('a registered workspace that later becomes invalid is not admitted', () => {
  const root = newRoot();
  const dir = mk('agy-gone');
  assert.equal(store.registerDynamicWorkspace(root, request('agy-gone', dir, 'agy-gone-w'), guard(0)).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(store.readConfig(root).resources.length, 2);
  const result = store.acquireSlotLease(root, leaseReq('agy-gone-w', '000012'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'POOL_WORKSPACE_NOT_REGISTERED');
  assert.deepEqual(store.readLeases(root), []);
});

test('dynamic sidecar opt-in capabilities fail closed when invalid while keeping live registration and retired entries intact', () => {
  const root = newRoot();
  const dirOk = mk('agy-cap-ok');
  const dirBad = mk('agy-cap-bad');
  const retiredDir = mk('agy-cap-retired');
  const beforeConfig = fs.readFileSync(store.configPath(root));
  const legacyLease = store.acquireSlotLease(root, leaseReq('legacy-train-w', '000090'));
  assert.equal(legacyLease.ok, true);
  const leaseBytes = fs.readFileSync(store.leasePath(root, 'legacy-train-w'));

  writeSidecar(root, doc({
    'agy-cap-retired': { ...entry(retiredDir), workspace_state: 'RETIRED',
      retired_at: '2026-12-28T00:00:00.000Z', retirement_reason: 'OPERATOR_IDLE_RESOURCE_RETIREMENT' },
    'agy-cap-bad': { ...entry(dirBad), capabilities: { executors: ['cursor', 'invalid'] } },
    'agy-cap-ok': { ...entry(dirOk), capabilities: { executors: ['cursor', 'agy-cli'] } }
  }, [
    rawResource('agy-cap-bad-w', 'agy-cap-bad', dirBad, { capabilities: { executors: ['cursor', 'invalid'] } }),
    rawResource('agy-cap-ok-w', 'agy-cap-ok', dirOk, { capabilities: { executors: ['cursor', 'agy-cli'] } })
  ], 3));

  const status = registry.dynamicRegistryStatus(root);
  assert.deepEqual(status.workspace_ids, ['agy-cap-ok']);
  assert.deepEqual(status.retired_workspace_ids, ['agy-cap-retired']);
  assert.ok(status.issues.includes('DYNAMIC_WORKSPACE_CAPABILITIES_INVALID:agy-cap-bad'));
  assert.deepEqual(registry.forRoot(root).describe('agy-cap-ok'), {
    id: 'agy-cap-ok', kind: 'workspace', path: path.resolve(dirOk),
    branch: null, purpose: 'x', dynamic: true
  });

  // Cross-executor Cursor Run on the opted-in dynamic workspace fails closed without independent observation.
  const noObs = store.acquireSlotLease(root, { ...leaseReq('agy-cap-ok-w', '000091'), executor: 'cursor' });
  assert.equal(noObs.ok, false);
  assert.equal(noObs.code, 'POOL_TARGET_OBSERVATION_UNPROVEN');

  // With valid Cursor observation, it acquires a Cursor lease without touching legacy config, retired entries or live leases.
  const withObs = store.acquireSlotLease(root, { ...leaseReq('agy-cap-ok-w', '000092'), executor: 'cursor' }, {
    observationsByWorker: [{ worker_id: 'agy-cap-ok-w', window_id: '456789', cdp_page_id: 'CURSORPAGE1234',
      workspace_path: dirOk, evidence: true }]
  });
  assert.equal(withObs.ok, true);
  assert.equal(withObs.lease.executor, 'cursor');
  assert.equal(withObs.lease.cross_executor, true);
  assert.equal(withObs.lease.resource_executor, 'agy-cli');
  assert.deepEqual(fs.readFileSync(store.configPath(root)), beforeConfig);
  assert.deepEqual(fs.readFileSync(store.leasePath(root, 'legacy-train-w')), leaseBytes);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids, ['agy-cap-retired']);
});

test('registerDynamicWorkspace persists explicit opt-in capabilities identically on entry and resource with capability-aware idempotence', () => {
  const root = newRoot();
  const dirDefault = mk('agy-cap-default');
  const dirTop = mk('agy-cap-top');
  const dirRes = mk('agy-cap-res');
  const configBytes = sha(store.configPath(root));
  const caps = { executors: ['cursor', 'agy-cli'] };

  // Default registration keeps existing AGY-only behavior with no capabilities property.
  const defResult = store.registerDynamicWorkspace(root, request('agy-cap-default', dirDefault, 'agy-cap-def-w'), guard(0));
  assert.equal(defResult.ok, true);
  assert.equal(defResult.revision, 1);

  // Explicit capabilities on top-level request persist identically on both entry and resource.
  const topReq = { ...request('agy-cap-top', dirTop, 'agy-cap-top-w'), capabilities: caps };
  const topResult = store.registerDynamicWorkspace(root, topReq, guard(1));
  assert.equal(topResult.ok, true);
  assert.equal(topResult.code, 'DYNAMIC_WORKSPACE_REGISTERED');
  assert.equal(topResult.revision, 2);

  // Explicit capabilities on resource persist identically on both entry and resource.
  const resReq = request('agy-cap-res', dirRes, 'agy-cap-res-w');
  resReq.resource.capabilities = caps;
  const resResult = store.registerDynamicWorkspace(root, resReq, guard(2));
  assert.equal(resResult.ok, true);
  assert.equal(resResult.revision, 3);

  const reg = registry.readDynamicRegistry(root);
  assert.deepEqual(reg.issues, []);
  assert.equal(reg.workspaces['agy-cap-default'].capabilities, undefined);
  assert.equal(reg.resources.find(r => r.worker_id === 'agy-cap-def-w').capabilities, undefined);
  for (const [id, wid] of [['agy-cap-top', 'agy-cap-top-w'], ['agy-cap-res', 'agy-cap-res-w']]) {
    assert.equal(reg.workspaces[id].executor, 'agy-cli');
    assert.deepEqual(reg.workspaces[id].capabilities, caps);
    const res = reg.resources.find(r => r.worker_id === wid);
    assert.equal(res.executor, 'agy-cli');
    assert.deepEqual(res.capabilities, caps);
  }
  assert.equal(sha(store.configPath(root)), configBytes);

  // Idempotent retry with identical capability set (including reordered executors) is a no-op.
  const bytes = sha(sidecar(root));
  const retrySame = store.registerDynamicWorkspace(root,
    { ...request('agy-cap-top', dirTop, 'agy-cap-top-w'), capabilities: { executors: ['agy-cli', 'cursor'] } },
    guard(0));
  assert.equal(retrySame.ok, true);
  assert.equal(retrySame.code, 'DYNAMIC_WORKSPACE_ALREADY_REGISTERED');
  assert.equal(retrySame.no_op, true);
  assert.equal(retrySame.revision, 3);
  assert.equal(sha(sidecar(root)), bytes);

  // Retrying with different/widened/narrowed capabilities never returns no-op and never mutates.
  assert.equal(store.registerDynamicWorkspace(root,
    { ...request('agy-cap-default', dirDefault, 'agy-cap-def-w'), capabilities: caps },
    guard(3)).code, 'DYNAMIC_WORKSPACE_ID_DUPLICATE');
  assert.equal(store.registerDynamicWorkspace(root,
    request('agy-cap-top', dirTop, 'agy-cap-top-w'),
    guard(0)).code, 'DYNAMIC_REGISTRY_REVISION_CONFLICT');
  assert.equal(store.registerDynamicWorkspace(root,
    { ...request('agy-cap-top', dirTop, 'agy-cap-top-w'), capabilities: { executors: ['agy-cli'] } },
    guard(3)).code, 'DYNAMIC_WORKSPACE_ID_DUPLICATE');
  assert.equal(sha(sidecar(root)), bytes);
});

test('guarded retire and re-register of idle dynamic workspace with opt-in capabilities requires real Cursor window evidence', () => {
  const root = newRoot();
  const dir = mk('agy-cap-cycle');
  const otherRetiredDir = mk('agy-cap-other-retired');
  const legacyLease = store.acquireSlotLease(root, leaseReq('legacy-train-w', '000101'));
  assert.equal(legacyLease.ok, true);
  const legacyLeaseFile = store.leasePath(root, 'legacy-train-w');
  const legacyLockFile = store.workspaceLockPath(root, trainingWs);
  const beforeConfig = fs.readFileSync(store.configPath(root));
  const beforeLease = fs.readFileSync(legacyLeaseFile);
  const beforeLock = fs.readFileSync(legacyLockFile);

  const otherReq = request('agy-cap-other-retired', otherRetiredDir, 'agy-cap-other-w');
  assert.equal(store.registerDynamicWorkspace(root, otherReq, guard(0)).ok, true);
  const retireResource = (id, wid, rev) => {
    const reg = registry.readDynamicRegistry(root);
    const resource = reg.resources.find(r => r.worker_id === wid);
    const expectedResourceSha256 = crypto.createHash('sha256').update(JSON.stringify(resource)).digest('hex').toUpperCase();
    return store.retireDynamicWorkspace(root, { workspace_id: id, worker_id: wid, retired_by: 'unit-test' }, {
      confirmation: 'DYNAMIC_WORKSPACE_RETIRE_AUTHORIZED', expectedRevision: rev, expectedResourceSha256,
      reason: 'OPERATOR_IDLE_RESOURCE_RETIREMENT'
    });
  };
  assert.equal(retireResource('agy-cap-other-retired', 'agy-cap-other-w', 1).ok, true);

  // Register initially without capabilities, then retire and re-register with opt-in Cursor + AGY capabilities.
  const baseReq = request('agy-cap-cycle', dir, 'agy-cap-cycle-w');
  assert.equal(store.registerDynamicWorkspace(root, baseReq, guard(2)).ok, true);
  assert.equal(retireResource('agy-cap-cycle', 'agy-cap-cycle-w', 3).ok, true);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids,
    ['agy-cap-other-retired', 'agy-cap-cycle']);

  const caps = { executors: ['cursor', 'agy-cli'] };
  const reregReq = { ...baseReq, capabilities: caps, resource: { ...baseReq.resource, capabilities: caps } };
  const revived = store.registerDynamicWorkspace(root, reregReq, guard(4));
  assert.equal(revived.ok, true);
  assert.equal(revived.revision, 5);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids, ['agy-cap-other-retired']);

  // Cursor cross-executor acquisition fails closed without real window observation.
  const unproven = store.acquireSlotLease(root, { ...leaseReq('agy-cap-cycle-w', '000102'), executor: 'cursor' });
  assert.equal(unproven.ok, false);
  assert.equal(unproven.code, 'POOL_TARGET_OBSERVATION_UNPROVEN');

  // With valid observation, acquires a Cursor cross-executor lease while preserving legacy evidence and retired entries.
  const proven = store.acquireSlotLease(root, { ...leaseReq('agy-cap-cycle-w', '000103'), executor: 'cursor' }, {
    observationsByWorker: [{ worker_id: 'agy-cap-cycle-w', window_id: '789012', cdp_page_id: 'CURSORPAGE5678',
      workspace_path: dir, evidence: true }]
  });
  assert.equal(proven.ok, true);
  assert.equal(proven.lease.executor, 'cursor');
  assert.equal(proven.lease.cross_executor, true);
  assert.equal(proven.lease.resource_executor, 'agy-cli');
  assert.deepEqual(fs.readFileSync(store.configPath(root)), beforeConfig);
  assert.deepEqual(fs.readFileSync(legacyLeaseFile), beforeLease);
  assert.deepEqual(fs.readFileSync(legacyLockFile), beforeLock);
  assert.deepEqual(registry.dynamicRegistryStatus(root).retired_workspace_ids, ['agy-cap-other-retired']);
});

test('Cursor override keeps one logical controller across separate registered workspaces', () => {
  const root = mk('root-cross-controller');
  const legacy = legacyConfig();
  legacy.resources[0].executor = 'cursor';
  store.writeConfig(root, legacy);
  const dir = mk('agy-cross-controller');
  const req = request('agy-cross-controller', dir, 'agy-cross-controller-w');
  req.resource.controller_id = 'ctl-main';
  req.capabilities = { executors: ['cursor', 'agy-cli'] };
  assert.equal(store.registerDynamicWorkspace(root, req, guard(0)).ok, true);
  const before = fs.readFileSync(store.configPath(root));
  const requestRun = { ...leaseReq('agy-cross-controller-w', '000104'), executor: 'cursor' };
  const observed = { worker_id: 'agy-cross-controller-w', window_id: '789012',
    cdp_page_id: 'CURSORPAGE5678', workspace_path: dir, evidence: true };
  assert.equal(store.acquireSlotLease(root, requestRun).code, 'POOL_TARGET_OBSERVATION_UNPROVEN');
  assert.equal(store.acquireSlotLease(root, requestRun, {
    observationsByWorker: [{ ...observed, workspace_path: mainWs }]
  }).code, 'POOL_TARGET_WORKSPACE_MISMATCH');
  const acquired = store.acquireSlotLease(root, requestRun, { observationsByWorker: [observed] });
  assert.equal(acquired.ok, true);
  assert.equal(acquired.lease.controller_id, 'ctl-main');
  assert.equal(acquired.lease.workspace_path, dir);
  assert.equal(acquired.lease.cross_executor, true);
  assert.equal(store.acquireSlotLease(root, requestRun, { observationsByWorker: [observed] }).code,
    'POOL_SLOT_BUSY_OR_UNKNOWN');
  assert.deepEqual(fs.readFileSync(store.configPath(root)), before);
});

test('registerDynamicWorkspace rejects malformed, contradictory capabilities and active leases without writing', () => {
  const root = newRoot();
  const dir = mk('agy-cap-neg');
  const code = (req, g = guard(0)) => store.registerDynamicWorkspace(root, req, g).code;

  const badCaps = [
    null, {}, [], 'cursor',
    { executors: [] },
    { executors: ['cursor', 'invalid'] },
    { executors: ['cursor', 'cursor'] },
    { executors: ['cursor', 'agy-cli'], extra: true },
    { executors: ['cursor'] } // contradicts AGY-executor dynamic registration; never silently widened
  ];
  for (const capabilities of badCaps) {
    assert.equal(code({ ...request('agy-cap-neg', dir, 'agy-cap-neg-w'), capabilities }),
      'DYNAMIC_WORKSPACE_CAPABILITIES_INVALID');
    const resReq = request('agy-cap-neg', dir, 'agy-cap-neg-w');
    resReq.resource.capabilities = capabilities;
    assert.equal(code(resReq), 'DYNAMIC_WORKSPACE_CAPABILITIES_INVALID');
  }

  // Contradictory top-level vs resource capability sets.
  const mismatch = request('agy-cap-neg', dir, 'agy-cap-neg-w');
  mismatch.capabilities = { executors: ['agy-cli'] };
  mismatch.resource.capabilities = { executors: ['cursor', 'agy-cli'] };
  assert.equal(code(mismatch), 'DYNAMIC_WORKSPACE_CAPABILITIES_MISMATCH');

  // Contradictory executor declarations on registration.
  assert.equal(code({ ...request('agy-cap-neg', dir, 'agy-cap-neg-w'), executor: 'unsupported' }),
    'DYNAMIC_WORKSPACE_EXECUTOR_INVALID');
  const badResExec = request('agy-cap-neg', dir, 'agy-cap-neg-w');
  badResExec.resource.executor = 'cursor';
  assert.equal(code(badResExec), 'DYNAMIC_RESOURCE_EXECUTOR_INVALID');
  assert.equal(fs.existsSync(sidecar(root)), false);

  // Active lease blocks capability registration without writing sidecar.
  const activeDir = mk('agy-cap-active');
  const activeLease = { schema_version: 1, worker_id: 'agy-cap-active-w', project_id: 'proj-agy',
    workspace_id: 'agy-cap-active', workspace_path: activeDir, task_token: 'TOKEN_UNIT_TEST_ACTIVE_CAP',
    task_id: 'task-active-cap', controller_id: 'ctl-active', state: 'ACTIVE', lease_epoch: 1 };
  pool.validateLease(activeLease);
  fs.mkdirSync(path.dirname(store.leasePath(root, 'agy-cap-active-w')), { recursive: true });
  fs.writeFileSync(store.leasePath(root, 'agy-cap-active-w'), JSON.stringify(activeLease));
  assert.equal(code({ ...request('agy-cap-active', activeDir, 'agy-cap-active-w'),
    capabilities: { executors: ['cursor', 'agy-cli'] } }), 'DYNAMIC_REGISTRATION_ACTIVE_LEASE');
  assert.equal(fs.existsSync(sidecar(root)), false);
});

test('same controller can register separate AGY slots and hold independent exact leases', () => {
  const root = newRoot(), a = mk('shared-a'), b = mk('shared-b');
  const req = (id, dir, worker) => ({ ...request(id, dir, worker),
    resource: { worker_id: worker, project_id: 'proj-agy', controller_id: 'ctl-shared' } });
  assert.equal(store.registerDynamicWorkspace(root, req('shared-slot-a', a, 'shared-worker-a'), guard(0)).ok, true);
  assert.equal(store.registerDynamicWorkspace(root, req('shared-slot-b', b, 'shared-worker-b'), guard(1)).ok, true);
  const first = store.acquireSlotLease(root, leaseReq('shared-worker-a', '000201'));
  assert.equal(first.ok, true);
  const second = store.acquireSlotLease(root, leaseReq('shared-worker-b', '000202'));
  assert.equal(second.ok, true);
  assert.notEqual(first.lease.target_key, second.lease.target_key);
  assert.equal(store.acquireSlotLease(root, { ...leaseReq('shared-worker-b', '000203'), workspace_path: a }).ok, false);
  assert.equal(store.acquireSlotLease(root, leaseReq('shared-worker-a', '000204')).code, 'POOL_SLOT_BUSY_OR_UNKNOWN');
  assert.equal(store.acquireSlotLease(root, { ...leaseReq('shared-worker-b', '000205'), executor: 'cursor' }).ok, false);
});

test('cross-executor leases reject reused physical Cursor windows or pages across distinct AGY slots', () => {
  const root = newRoot(), a = mk('physical-a'), b = mk('physical-b');
  const req = (id, dir, worker) => ({ ...request(id, dir, worker),
    resource: { worker_id: worker, project_id: 'proj-agy', controller_id: 'ctl-shared' },
    capabilities: { executors: ['agy-cli', 'cursor'] } });
  assert.equal(store.registerDynamicWorkspace(root, req('physical-slot-a', a, 'physical-worker-a'), guard(0)).ok, true);
  assert.equal(store.registerDynamicWorkspace(root, req('physical-slot-b', b, 'physical-worker-b'), guard(1)).ok, true);
  const obs = (worker_id, workspace_path, window_id, cdp_page_id) => ({
    worker_id, workspace_path, window_id, cdp_page_id, evidence: true });
  const first = store.acquireSlotLease(root, { ...leaseReq('physical-worker-a', '000301'), executor: 'cursor' },
    { observationsByWorker: [obs('physical-worker-a', a, '123456', 'PAGE_AAAAAAAA')] });
  assert.equal(first.ok, true);
  const attempt = (window, page) => store.acquireSlotLease(root,
    { ...leaseReq('physical-worker-b', '000302'), executor: 'cursor' },
    { observationsByWorker: [obs('physical-worker-b', b, window, page)] });
  assert.equal(attempt('123456', 'PAGE_BBBBBBBB').code, 'POOL_SLOT_BUSY_OR_UNKNOWN');
  assert.equal(attempt('654321', 'PAGE_AAAAAAAA').code, 'POOL_SLOT_BUSY_OR_UNKNOWN');
  assert.equal(attempt('654321', 'PAGE_BBBBBBBB').ok, true);
});
