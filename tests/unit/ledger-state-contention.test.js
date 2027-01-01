'use strict';
// Exercise the real canonical lock with independent Node processes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const ownership = require('../../src/core/batch-token-ownership.js');

test('a state transition waits for a concurrent ledger mutation before writing', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ledgerDir = path.join(root, 'batch-ledgers');
  fs.mkdirSync(ledgerDir, { recursive: true });
  fs.writeFileSync(path.join(ledgerDir, 'BATCH_STATE_TEST.json'), JSON.stringify({
    batch_id: 'BATCH_STATE_TEST', status: 'OPEN',
    tasks: [{ task_id: 'TEST-STATE-TASK', task_token: 'STATE_TEST_TOKEN_001' }]
  }));
  const ownershipPath = require.resolve('../../src/core/batch-token-ownership.js');
  const controllerPath = require.resolve('../../src/collect/controller-loop.js');
  const holder = cp.spawn(process.execPath, ['-e', [
    'const {withLedgerMutationLock}=require(process.argv[1]);',
    'withLedgerMutationLock(process.argv[2],{operation:"TEST_HOLDER"},()=>{',
    'process.stdout.write("LOCKED\\n");',
    'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);});'
  ].join(''), ownershipPath, root], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise((resolve, reject) => {
    holder.on('error', reject);
    holder.on('close', code => code === 0 ? resolve() : reject(Error('holder exit ' + code)));
  });
  await new Promise((resolve, reject) => {
    holder.stdout.once('data', resolve);
    holder.once('error', reject);
    holder.once('exit', code => reject(Error('holder exited before locking: ' + code)));
  });
  const script = 'try{const s=require(process.argv[1]);s.writeState("STATE_TEST_TOKEN_001","READY");' +
    'console.log("READY")}catch(e){console.error(e.code||e.message);process.exitCode=1}';
  const result = cp.spawnSync(process.execPath, ['-e', script, controllerPath], {
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root, CONTROLLER_LOOP_DATA_ROOT: root },
    encoding: 'utf8', timeout: 10000
  });
  await closed;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'state', 'STATE_TEST_TOKEN_001.json'))).state, 'READY');
});

test('contended locks are not removed or retried indefinitely', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-busy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'batch-ledgers');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.controller-lifecycle.lock');
  const original = JSON.stringify({ pid: process.pid, nonce: 'synthetic-owner' });
  fs.writeFileSync(lock, original);
  assert.throws(() => ownership.withLedgerMutationLock(root, {
    operation: 'TASK_STATE_TRANSITION', contention_wait_ms: 100
  }, () => assert.fail('must not enter callback')), /BATCH_LEDGER_LOCK_BUSY/);
  assert.equal(fs.readFileSync(lock, 'utf8'), original);
  const foreign = JSON.stringify({ pid: 2147483647, nonce: 'unknown-owner' });
  fs.writeFileSync(lock, foreign);
  const start = performance.now();
  assert.throws(() => ownership.withLedgerMutationLock(root, {
    operation: 'TASK_STATE_TRANSITION', contention_wait_ms: 60
  }, () => assert.fail('must not enter callback')), /BATCH_LEDGER_LOCK_BUSY/);
  assert.ok(performance.now() - start < 2000);
  assert.equal(fs.readFileSync(lock, 'utf8'), foreign);
  assert.throws(() => ownership.withLedgerMutationLock(root, {
    operation: 'TASK_STATE_TRANSITION', contention_wait_ms: 5001
  }, () => {}), /LOCK_CONTENTION_WAIT_INVALID/);
});
