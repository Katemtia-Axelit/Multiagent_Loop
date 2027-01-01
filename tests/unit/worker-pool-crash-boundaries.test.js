'use strict';
// Real child-process exits in a synthetic DATA_ROOT. No transport or model.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

if (process.argv[2] === '--child') {
  const [root, workspace, n, point] = process.argv.slice(3);
  const store = require('../../src/core/worker-pool-store.js');
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    const normalized = String(to).replace(/\\/g, '/');
    const lease = normalized.includes('/worker-pool/leases/');
    const lock = normalized.includes('/worker-pool/workspace-locks/');
    if (point === 'before-lease' && lease) process.exit(77);
    const result = rename(from, to);
    if ((point === 'after-lease' && lease) || (point === 'after-lock' && lock)) process.exit(77);
    return result;
  };
  try {
    const result = store.acquireSlotLease(root, {
      worker_id: 'crash-worker', task_id: 'task-' + n,
      task_token: 'CRASH_TEST_TOKEN_' + n, owner: 'isolated-test',
      workspace_path: workspace
    });
    console.log(JSON.stringify({ ok: result.ok, code: result.code }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, code: error.code || error.message }));
  }
} else {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const store = require('../../src/core/worker-pool-store.js');
  function fixture(t) {
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pool-crash-')));
    const root = path.join(base, 'data');
    const workspace = path.join(base, 'workspace');
    fs.mkdirSync(workspace);
    const previous = process.env.CONTROLLER_LOOP_WS_MAIN;
    process.env.CONTROLLER_LOOP_WS_MAIN = workspace;
    t.after(() => {
      if (previous === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
      else process.env.CONTROLLER_LOOP_WS_MAIN = previous;
      fs.rmSync(base, { recursive: true, force: true });
    });
    store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [{
      worker_id: 'crash-worker', project_id: 'crash-project', workspace_id: 'main',
      workspace_path: workspace, controller_id: 'crash-controller', executor: 'agy-cli'
    }] });
    const args = (n, point) => [__filename, '--child', root, workspace, String(n), point];
    const env = { ...process.env, CONTROLLER_LOOP_ROOT: root };
    return { root, workspace, args, env };
  }
  for (const point of ['before-lease', 'after-lease', 'after-lock']) {
    test('synthetic abrupt exit ' + point + ' retains locks and refuses a restart', t => {
      const f = fixture(t);
      const crashed = spawnSync(process.execPath, f.args(1, point), { env: f.env, encoding: 'utf8', timeout: 10000 });
      assert.equal(crashed.status, 77, crashed.stderr);
      assert.equal(store.readLeases(f.root).length, point === 'before-lease' ? 0 : 1);
      assert.equal(store.readWorkspaceLocks(f.root).length, point === 'after-lock' ? 1 : 0);
      const restarted = spawnSync(process.execPath, f.args(2, 'none'), { env: f.env, encoding: 'utf8', timeout: 10000 });
      assert.equal(restarted.status, 0, restarted.stderr);
      assert.deepEqual(JSON.parse(restarted.stdout), { ok: false, code: 'BATCH_LEDGER_LOCK_BUSY' });
    });
  }
  test('concurrent independent processes cannot both acquire the same writer', async t => {
    const f = fixture(t);
    const run = n => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, f.args(n, 'none'), { env: f.env });
      let out = '', err = '';
      child.stdout.on('data', b => { out += b; });
      child.stderr.on('data', b => { err += b; });
      child.on('error', reject);
      child.on('close', code => {
        if (code !== 0) return reject(Error(err || 'child exit ' + code));
        try { resolve(JSON.parse(out)); } catch (error) { reject(error); }
      });
    });
    const results = await Promise.all([run(1), run(2)]);
    assert.equal(results.filter(r => r.ok).length, 1, JSON.stringify(results));
    assert.equal(store.readLeases(f.root).length, 1);
    assert.equal(store.readWorkspaceLocks(f.root).length, 1);
  });
}
