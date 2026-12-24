'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths.js');
const observer = require('../../src/core/runtime-observer-ownership.js');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('isolated observer drains once, retains fence, and verifies replacement', { timeout: 25000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'observer-ownership-'));
  const data = path.join(tmp, 'data'), rollback = path.join(tmp, 'rollback'), children = [];
  const id = 'controller-activity-watchdog';
  const file = path.join(data, 'state', 'runtime-observer-ownership', id);
  async function waitFor(fn) {
    for (let n = 0; n < 100; n++) { try { const value = fn(); if (value) return value; } catch {} await sleep(100); }
    throw Error('isolated observer timeout');
  }
  function launch() {
    const started_at = new Date().toISOString();
    const child = spawn(process.execPath, ['-e',
      "const o=require('./src/core/runtime-observer-ownership.js');o.installCapture();" +
      "o.runObserver('controller-activity-watchdog',()=>require('./src/core/scope-policy.js'),10000)"],
      { cwd: CODE_ROOT, env: { ...process.env, CONTROLLER_LOOP_ROOT: data }, stdio: 'ignore', windowsHide: true });
    children.push(child);
    return { child, row: { pid: child.pid, started_at } };
  }
  try {
    fs.mkdirSync(rollback);
    for (const name of ['src', 'package.json', 'package-lock.json'])
      fs.cpSync(path.join(CODE_ROOT, name), path.join(rollback, name), { recursive: true });
    const tree = observer.sourceTree(rollback);
    assert.equal(tree, observer.sourceTree(CODE_ROOT));
    const first = launch();
    const current = await waitFor(() => {
      const status = observer.observe(data, id, first.row);
      return status.status === 'LOADED_MODULES_MATCH' && status;
    });
    assert.equal(current.source_tree_sha256, tree);
    assert.equal(observer.requestStop(data, id, first.row, current.instance_id,
      'STOP_OBSERVER_' + current.instance_id, CODE_ROOT).code, 'OBSERVER_ROLLBACK_SOURCE_NOT_VERIFIED_NO_WRITE');
    assert.equal(observer.requestStop(data, id, first.row, current.instance_id,
      'STOP_OBSERVER_' + current.instance_id, rollback).ok, true);
    await waitFor(() => first.child.exitCode !== null);
    assert.equal(observer.stopped(data, id, current.instance_id, null).ok, true);
    assert.equal(fs.existsSync(file + '.stop.json'), true);
    const second = launch();
    await waitFor(() => observer.observe(data, id, second.row).status === 'LOADED_MODULES_MATCH');
    assert.equal(observer.complete(data, id, current.instance_id, second.row, '0'.repeat(64)).ok, false);
    assert.equal(observer.complete(data, id, current.instance_id, second.row, tree).ok, true);
    assert.equal(fs.existsSync(file + '.stop.json'), false);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await sleep(150);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
