 'use strict';
 const test = require('node:test');
 const assert = require('node:assert/strict');
 const { decideStoppedWriter } = require('../../src/core/stopped-writer-recovery.js');
 test('fence publication works without hard links and never replaces a published fence', t => {
   const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
   const recovery = require('../../src/core/stopped-writer-recovery.js');
   const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fence-publication-'));
   const token = 'TOKEN_FENCE_TEST_000001';
   const link = t.mock.method(fs, 'linkSync', () => { throw Object.assign(Error('hard links denied'), { code: 'EPERM' }); });
   try {
     const value = { schema_version: 1, task_token: token, kind: 'STOPPED_WRITER_FENCE_NO_RETRY', no_retry: true };
     recovery.writeFence(root, token, value);
     assert.deepEqual(recovery.readFence(root, token), value);
     assert.throws(() => recovery.writeFence(root, token, { ...value, changed: true }));
     assert.deepEqual(recovery.readFence(root, token), value);
   } finally { link.mock.restore(); fs.rmSync(root, { recursive: true, force: true }); }
 });
 test('an incomplete fence blocks writes and failed publication cannot release a slot', t => {
   const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
   const recovery = require('../../src/core/stopped-writer-recovery.js');
   const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fence-incomplete-'));
   const token = 'TOKEN_FENCE_TEST_000002';
   const value = { schema_version: 1, task_token: token, kind: 'STOPPED_WRITER_FENCE_NO_RETRY', no_retry: true };
   const rename = t.mock.method(fs, 'renameSync', () => { throw Error('SIMULATED_PUBLISH_FAILURE'); });
   try {
     assert.throws(() => recovery.writeFence(root, token, value), /SIMULATED_PUBLISH_FAILURE/);
     assert.equal(recovery.readFence(root, token), null);
     rename.mock.restore();
     const dir = path.dirname(recovery.fencePath(root, token));
     fs.mkdirSync(dir);
     assert.throws(() => recovery.readFence(root, token), /FENCE_INCOMPLETE/);
     assert.throws(() => recovery.assertTaskNotFenced(root, token), /FENCED_NO_RETRY/);
     assert.throws(() => recovery.writeFence(root, token, value), /FENCE_EXISTS/);
     assert.equal(fs.existsSync(recovery.fencePath(root, token)), false);
   } finally { rename.mock.restore(); fs.rmSync(root, { recursive: true, force: true }); }
 });
 const hash = 'A'.repeat(64);
 const identity = { task_id: 'TASK-123', task_token: 'TASK_TOKEN_123', worker_id: 'worker-1',
   controller_id: 'controller-1', workspace_id: 'workspace-1', workspace_path: 'D:\\work',
   lease_epoch: 1, identity_sha256: hash };
 const facts = () => ({
   lease: { ...identity, state: 'ACTIVE', no_retry: true, workspace_write_owner: 'worker-1' },
   lock: { ...identity, owner: 'worker-1' },
   observed: { ...identity, lock_owner: 'worker-1' },
   outcome: 'UNKNOWN', no_retry: true,
   source_hashes_verified: true, authorization_verified: true,
   writer_inventory: { complete: true, matching_writers: 0, ui_send_active: false },
   external_action: 'UNKNOWN', fence_verified: true,
   evidence_kind: 'ARCHIVED_PLAN_UNKNOWN'
 });
 test('outcome and exclusive write authority are independent for the three observed failures', () => {
   for (const [kind, outcome, action] of [
     ['LOCAL_BUILD_PREFLIGHT_REJECTED', 'UNKNOWN', 'BUILD_NOT_SENT'],
     ['ARCHIVED_PLAN_UNKNOWN', 'UNKNOWN', 'UNKNOWN'],
     ['AGY_SUCCESS_RUNNER_TIMEOUT', 'SUCCESS', 'SUBMITTED']
   ]) {
     const f = facts(); Object.assign(f, { evidence_kind: kind, provider_outcome: outcome, external_action: action });
     const d = decideStoppedWriter(f);
     assert.equal(d.release, true);
     assert.equal(d.outcome, 'UNKNOWN');
     assert.equal(d.no_retry, true);
     assert.equal(d.authorizes_new_release, false);
   }
 });
 test('requires exact current authority, independent stop evidence and a fence', () => {
   for (const change of [
     f => f.writer_inventory.matching_writers = 1,
     f => f.writer_inventory.complete = false,
     f => f.writer_inventory.ui_send_active = true,
     f => f.observed.workspace_path = 'D:\\other',
     f => f.observed.lease_epoch++,
     f => f.observed.controller_id = 'other',
     f => f.lock.owner = 'other',
     f => f.source_hashes_verified = false,
     f => f.authorization_verified = false,
     f => f.fence_verified = false,
     f => f.evidence_kind = 'TIMEOUT_ONLY',
     f => f.no_retry = false
   ]) {
     const f = facts(); change(f);
     assert.equal(decideStoppedWriter(f).release, false);
   }
 });

 test('pool fence survives an interrupted release and blocks old writers and duplicate events', t => {
   const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
   const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-writer-pool-'));
   const keys = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING',
     'CONTROLLER_LOOP_TOOL_AGY', 'CONTROLLER_LOOP_TOOL_CURSOR', 'APPDATA'];
   const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
   const ws = path.join(dir, 'main'), other = path.join(dir, 'other'), root = path.join(dir, 'data');
   fs.mkdirSync(ws); fs.mkdirSync(other);
   Object.assign(process.env, { CONTROLLER_LOOP_WS_MAIN: ws, CONTROLLER_LOOP_WS_TRAINING: other,
     CONTROLLER_LOOP_TOOL_AGY: path.join(dir, 'agy.exe'), CONTROLLER_LOOP_TOOL_CURSOR: path.join(dir, 'cursor.exe'),
     APPDATA: dir });
   const pool = require('../../src/core/worker-pool-store.js');
   const evidence = require('../../src/core/stopped-writer-evidence.js');
   const recovery = require('../../src/core/stopped-writer-recovery.js');
   const workspaceScope = require('../../src/transport/derived-build-scope-store.js');
   try {
     pool.writeConfig(root, { schema_version: 1, capacity: 2, resources: [
       { worker_id: 'test-main-w', project_id: 'proj-main', workspace_id: 'main', workspace_path: ws,
         controller_id: 'ctl-main', executor: 'agy-cli' },
       { worker_id: 'test-other-w', project_id: 'proj-other', workspace_id: 'training', workspace_path: other,
         controller_id: 'ctl-other', executor: 'agy-cli' }
     ] });
     const req = { task_id: 'task-000001', task_token: 'TOKEN_UNIT_TEST_000001',
       worker_id: 'test-main-w', owner: 'unit-test' };
     const acquired = pool.acquireSlotLease(root, req);
     assert.equal(acquired.ok, true);
     const lease = acquired.lease;
     const identity = { ...req, workspace_path: ws };
     const sources = { journal: 'A'.repeat(64) };
     let writers = 0;
     const fake = t.mock.method(evidence, 'inspectStoppedWriter', (_root, l, k) => ({
       observed: { ...l, lock_owner: k.owner }, provider_outcome: 'SUCCESS', outcome: 'UNKNOWN',
       external_action: 'SUBMITTED', evidence_kind: 'AGY_SUCCESS_RUNNER_TIMEOUT',
       source_hashes_verified: true, authorization_verified: true, no_retry: true,
       writer_inventory: { complete: true, matching_writers: writers, ui_send_active: false },
       sources, workspace_snapshot: { head: 'a'.repeat(40), dirty: [], artifacts: [] }
     }));
     const preview = pool.stoppedWriterSlot(root, identity, { inspectOnly: true, workspaceScope });
     assert.equal(preview.ok, true);
     assert.equal(recovery.readFence(root, req.task_token), null);
     const opts = { confirmation: 'USER_CONFIRMED_STOPPED_WRITER_NO_RETRY', expected: preview.expected, workspaceScope };
     writers = 1;
     assert.equal(pool.stoppedWriterSlot(root, identity, opts).code, 'STOPPED_WRITER_NOT_PROVEN');
     assert.equal(recovery.readFence(root, req.task_token), null);
     writers = 0;
     assert.equal(pool.stoppedWriterSlot(root, identity, { ...opts,
       expected: { ...preview.expected, lease_epoch: 99 } }).code, 'STOPPED_WRITER_CAS_MISMATCH');
     const publishFailure = t.mock.method(fs, 'renameSync', () => { throw Error('SIMULATED_PUBLISH_FAILURE'); });
     assert.throws(() => pool.stoppedWriterSlot(root, identity, opts), /SIMULATED_PUBLISH_FAILURE/);
     publishFailure.mock.restore();
     assert.ok(pool.readLease(root, req.worker_id));
     assert.ok(pool.readWorkspaceLock(root, ws));
     assert.equal(recovery.readFence(root, req.task_token), null);
     const partial = recovery.fencePath(root, req.task_token);
     fs.mkdirSync(path.dirname(partial));
     fs.writeFileSync(partial, '{"schema_version":');
     assert.throws(() => pool.stoppedWriterSlot(root, identity, opts));
     assert.ok(pool.readLease(root, req.worker_id));
     assert.ok(pool.readWorkspaceLock(root, ws));
     assert.equal(fs.readFileSync(partial, 'utf8'), '{"schema_version":');
     fs.unlinkSync(partial); fs.rmdirSync(path.dirname(partial));
     const unlink = fs.unlinkSync, leaseFile = pool.leasePath(root, req.worker_id);
     const failure = t.mock.method(fs, 'unlinkSync', file => {
       if (file === leaseFile) throw Error('SIMULATED_CRASH_AFTER_LOCK_REMOVAL');
       return unlink(file);
     });
     assert.throws(() => pool.stoppedWriterSlot(root, identity, opts), /SIMULATED_CRASH/);
     failure.mock.restore();
     assert.ok(pool.readLease(root, req.worker_id));
     assert.equal(pool.readWorkspaceLock(root, ws), null);
     assert.ok(recovery.readFence(root, req.task_token));
     assert.throws(() => pool.renewSlotLease(root, identity), /STOPPED_WRITER_FENCED_NO_RETRY/);
     const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
     assert.throws(() => bindingStore.writeTaskBinding(root, { task_id: req.task_id, task_token: req.task_token,
       expected_workspace: ws, phase: 'PlanReady' }), /STOPPED_WRITER_FENCED_NO_RETRY/);
     assert.throws(() => pool.acquireSlotLease(root, req), /STOPPED_WRITER_FENCED_NO_RETRY/);
     const open = fs.openSync;
     const receiptFailure = t.mock.method(fs, 'openSync', (...args) => {
       if (String(args[0]).endsWith('.stopped-writer.receipt.json')) throw Error('SIMULATED_RECEIPT_CRASH');
       return open(...args);
     });
     assert.throws(() => pool.stoppedWriterSlot(root, identity, opts), /SIMULATED_RECEIPT_CRASH/);
     receiptFailure.mock.restore();
     assert.equal(pool.readLease(root, req.worker_id), null);
     const done = pool.stoppedWriterSlot(root, identity, opts);
     assert.equal(done.code, 'STOPPED_WRITER_ALREADY_RELEASED_NO_RETRY');
     assert.equal(pool.stoppedWriterSlot(root, identity, opts).code, 'STOPPED_WRITER_ALREADY_RELEASED_NO_RETRY');
     assert.equal(recovery.readFence(root, req.task_token).outcome, 'UNKNOWN');
     assert.equal(pool.acquireSlotLease(root, { ...req, task_id: 'task-000002',
       task_token: 'TOKEN_UNIT_TEST_000002' }).ok, true);
     assert.ok(fake.mock.callCount() >= 4);
   } finally {
     for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
     fs.rmSync(dir, { recursive: true, force: true });
   }
 });
