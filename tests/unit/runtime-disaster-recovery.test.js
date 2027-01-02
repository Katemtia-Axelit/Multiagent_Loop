'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const recovery = require('../../src/core/runtime-disaster-recovery.js');

test('unknown outcomes never authorize retries or release of the old writer', () => {
  for (const evidenceKind of ['PLAN_UNKNOWN', 'BUILD_NOT_SENT', 'PROVIDER_SUCCESS_RUNNER_TIMEOUT']) {
    const decision = recovery.decideHandover({
      admission_closed: true, services_stopped: true, writers_stopped: true,
      source_unchanged: true, artifacts_preserved: true, launchers_fenced: true,
      identity_matches: true, evidence_kind: evidenceKind
    });
    assert.equal(decision.handover, true);
    assert.equal(decision.outcome, 'UNKNOWN');
    assert.equal(decision.no_retry, true);
    assert.equal(decision.release_old_lease, false);
  }
});

test('each missing independent proof blocks handover', () => {
  const facts = { admission_closed: true, services_stopped: true, writers_stopped: true,
    source_unchanged: true, artifacts_preserved: true, launchers_fenced: true,
    identity_matches: true, evidence_kind: 'PLAN_UNKNOWN' };
  for (const key of Object.keys(facts).filter(key => key !== 'evidence_kind')) {
    assert.equal(recovery.decideHandover({ ...facts, [key]: false }).handover, false, key);
  }
  assert.equal(recovery.decideHandover({ ...facts, evidence_kind: 'CALLER_SAYS_STOPPED' }).handover, false);
});

// Reuse the native evidence fixtures. Only OS process observations and the
// pool identity adapter are synthetic; all evidence files and Git snapshots
// are read by the production evidence reader.
const { fixture } = require('./stopped-writer-evidence.test.js');
const pool = require('../../src/core/worker-pool-store.js');
const q = require('../../src/core/runtime-quiescence.js');
const tx = require('../../src/core/runtime-maintenance-transaction.js');
const evidence = require('../../src/core/stopped-writer-evidence.js');
const services = require('../../src/core/runtime-services.js');
const taskScope = require('../../src/core/runtime-path-scope.js');
const stopped = require('../../src/core/stopped-writer-recovery.js');
const id = '12345678-1234-4123-8123-123456789abc', auth = 'USER-APPROVED-TEST';
const inv = () => ({ complete: true, matching_writers: 0, ui_send_active: false });
const processes = () => ({ process_inventory_status: 'COMPLETE',
  services: services.SERVICES.map(s => ({ id: s.id, probe_status: 'PROVEN_ABSENT' })) });
function scenario(t, kind, run) {
  fixture(kind, ({ root, workspace, lease, lock }) => {
    const put = (file, value) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    };
    const code = path.join(path.dirname(root), 'code');
    put(path.join(code, 'src', 'example.js'), 'module.exports = 1;');
    put(path.join(code, 'package.json'), '{}'); put(path.join(code, 'package-lock.json'), '{}');
    put(pool.configPath(root), '{}');
    put(pool.leasePath(root, lease.worker_id), lease);
    put(pool.workspaceLockPath(root, workspace), lock);
    for (const s of services.SERVICES) put(path.join(root, s.legacy), 'legacy ' + s.id);
    t.mock.method(pool, 'readLeases', () => [lease]);
    t.mock.method(pool, 'readWorkspaceLocks', () => [lock]);
    t.mock.method(pool, 'readWorkspaceLock', () => lock);
    t.mock.method(pool, 'verifyIdentity', () => ({ ok: true, lease }));
    t.mock.method(taskScope, 'inspectActiveTasks', () => ({ errors: [], count: 1,
      tasks: [{ task_id: lease.task_id, task_token: lease.task_token }] }));
    const inspect = q.inspect;
    t.mock.method(q, 'inspect', (...args) => inspect(args[0], { isPidAlive: () => false }));
    q.begin(root, { reason: 'SYNTHETIC_RECOVERY_TEST' });
    const maintenanceId = q.readState(root).maintenance_id;
    tx.prepare(root, { maintenanceId, authorizationReference: auth, processProbe: processes });
    const deps = { services: processes, cursor: () => ({ status: 'COMPLETE', process_count: 0, root_count: 0,
      descendant_process_count: 0, known_hook_process_count: 0, relevant_process_count: 0 }),
      codeRoot: code, registeredRoot: () => code,
      inspectTask: (r, l, k, opts) => evidence.inspectStoppedWriter(r, l, k, { ...opts, processInventory: inv }) };
    const facts = recovery.observe(root, maintenanceId, auth, deps);
    const options = { maintenanceId, authorizationReference: auth, expectedSha: facts.observation_sha256,
      confirmation: recovery.CONFIRM };
    run({ root, workspace, lease, lock, deps, facts, options, maintenanceId });
  });
}
for (const kind of ['preflight', 'archive', 'agent']) {
  test('sealed handover preserves old authority and fences ' + kind, t => scenario(t, kind, s => {
    const { root, lease, deps, options, maintenanceId } = s;
    recovery.prepare(root, options, deps);
    assert.equal(recovery.prepare(root, options, deps).phase, 'PREPARED');
    assert.throws(() => q.resume(root, maintenanceId), /HANDOVER_INCOMPLETE/);
    assert.equal(recovery.seal(root, options, deps).phase, 'SEALED');
    assert.throws(() => q.resume(root, maintenanceId), /CUTOVER_NOT_VERIFIED/);
    assert.equal(recovery.seal(root, options, deps).phase, 'SEALED');
    const cert = recovery.bound(root, tx.readTransaction(root, maintenanceId));
    assert.equal(cert.tasks[0].outcome, 'UNKNOWN');
    assert.equal(cert.tasks[0].no_retry, true);
    assert.ok(fs.existsSync(pool.leasePath(root, lease.worker_id)));
    assert.ok(fs.existsSync(pool.workspaceLockPath(root, lease.workspace_path)));
    assert.throws(() => stopped.assertTaskNotFenced(root, lease.task_token), /TASK_FENCED_NO_RETRY/);
    assert.equal(recovery.rollback(root, { maintenanceId, confirmation: recovery.ROLLBACK }, deps).phase, 'ROLLED_BACK');
    assert.equal(recovery.certificate(root), null);
    for (const s of services.SERVICES) assert.equal(fs.readFileSync(path.join(root, s.legacy), 'utf8'), 'legacy ' + s.id);
  }));
}
test('crash during fencing resumes without replacing original evidence', t => scenario(t, 'agent', s => {
  const { root, deps, options, maintenanceId } = s;
  recovery.prepare(root, options, deps);
  let count = 0;
  assert.throws(() => recovery.seal(root, options, { ...deps, afterLauncher: () => {
    if (++count === 1) throw Error('SIMULATED_CRASH');
  } }), /SIMULATED_CRASH/);
  assert.throws(() => recovery.assertHandoverReady(root, tx.readTransaction(root, maintenanceId)), /HANDOVER_INCOMPLETE/);
  assert.equal(recovery.seal(root, options, deps).phase, 'SEALED');
}));

test('sealed handover rejects missing or changed retained originals on readback', t => scenario(t, 'agent', s => {
  const { root, deps, options, maintenanceId } = s;
  recovery.prepare(root, options, deps);
  recovery.seal(root, options, deps);
  const transaction = tx.readTransaction(root, maintenanceId);
  const cert = recovery.bound(root, transaction);
  assert.ok(cert);
  const hashes = [cert.launchers.find(l => l.original_sha256).original_sha256,
    cert.tasks[0].evidence.sources.task,
    cert.tasks[0].evidence.workspace_snapshot.artifacts[0].sha256];
  for (const hash of hashes) {
    const file = path.join(root, '.runtime-disaster-handover', 'blobs', hash + '.blob');
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, 'synthetic-corruption');
    assert.throws(() => recovery.bound(root, transaction), /BACKUP_INVALID/);
    assert.throws(() => recovery.assertHandoverReady(root, transaction), /BACKUP_INVALID/);
    fs.unlinkSync(file);
    assert.throws(() => recovery.bound(root, transaction), /BACKUP_INVALID/);
    fs.writeFileSync(file, original);
    assert.ok(recovery.bound(root, transaction));
  }
}));
test('live writers, changed evidence, and stale CAS fail without publishing', t => scenario(t, 'agent', s => {
  const { root, deps, options, maintenanceId, lease } = s;
  assert.throws(() => recovery.prepare(root, { ...options, expectedSha: 'B'.repeat(64) }, deps), /CAS_MISMATCH/);
  const busy = { ...deps, inspectTask: (r,l,k,opts) => evidence.inspectStoppedWriter(r,l,k,
    { ...opts, processInventory: () => ({ ...inv(), matching_writers: 1 }) }) };
  assert.throws(() => recovery.prepare(root, options, busy), /NOT_PROVEN/);
  recovery.prepare(root, options, deps);
  fs.appendFileSync(pool.leasePath(root, lease.worker_id), ' ');
  assert.throws(() => recovery.seal(root, options, deps), /SOURCE_CHANGED/);
  assert.equal(recovery.certificate(root), null);
  assert.throws(() => recovery.observe(root, maintenanceId, 'OTHER-AUTH', deps), /ADMISSION_NOT_DRAINED/);
}));
test('a modified journal cannot redirect a launcher or authorize rollback', t => scenario(t, 'preflight', s => {
  const { root, deps, options, maintenanceId } = s;
  recovery.prepare(root, options, deps);
  const file = path.join(root, '.runtime-disaster-handover', 'journal.json');
  const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  journal.launchers[0].relative = '../outside.js';
  fs.writeFileSync(file, JSON.stringify(journal));
  assert.throws(() => recovery.seal(root, options, deps), /JOURNAL_INVALID/);
  assert.throws(() => recovery.rollback(root, { maintenanceId, confirmation: recovery.ROLLBACK }, deps), /JOURNAL_INVALID/);
  assert.equal(fs.existsSync(path.join(root, '..', 'outside.js')), false);
}));
test('legacy service without a cooperative owner is never stopped', t => scenario(t, 'preflight', s => {
  const serviceId = 'late-handoff-reconciler';
  const deps = { ...s.deps, services: () => ({ process_inventory_status: 'COMPLETE',
    services: [{ id: serviceId, probe_status: 'IDENTIFIED_RUNNING', from_repo: true,
      matching_processes: 1, pid: 12345 }] }) };
  const request = { maintenanceId: s.maintenanceId, authorizationReference: auth, serviceId,
    instanceId: id, rollbackRoot: path.dirname(s.root), confirmation: 'STOP_OBSERVER_' + id };
  assert.equal(recovery.requestCooperativeStop(s.root, request, deps).ok, false);
  assert.throws(() => recovery.requestCooperativeStop(s.root,
    { ...request, serviceId: 'visible-tab-relay' }, deps), /STOP_CONFIRMATION_REQUIRED/);
  assert.equal(fs.existsSync(path.join(s.root, 'state', 'runtime-observer-ownership',
    serviceId + '.stop.json')), false);
}));
