'use strict';
/**
 * cursor-primary-target-resolution.test.js
 *
 * Synthetic unit tests for observed target resolution, safe EnsureWorkspaceWindow
 * and fail-closed identity propagation. Uses temp roots and synthetic PS fixtures;
 * never mutates a live browser, profile, account, model or outbound transport.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths');
const store = require('../../src/core/worker-pool-store.js');
const pool = require('../../src/core/worker-resource-pool.js');
const target = require('../../src/core/worker-resource-target.js');
const dispatch = require('../../src/dispatch/controller-dispatch-task.js');

const SCRIPT = path.join(CODE_ROOT, 'src', 'driver', 'cursor-primary-cdp-cutover.ps1');
const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_ROOT'];

function withRoot(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'target-resolution-'));
  const root = path.join(base, 'data-root');
  const wsMain = path.join(base, 'ws-main');
  const wsTraining = path.join(base, 'ws-training');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(wsMain, { recursive: true });
  fs.mkdirSync(wsTraining, { recursive: true });
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  process.env.CONTROLLER_LOOP_ROOT = root;
  process.env.CONTROLLER_LOOP_WS_MAIN = wsMain;
  process.env.CONTROLLER_LOOP_WS_TRAINING = wsTraining;
  try { return fn({ base, root, wsMain, wsTraining }); }
  finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(base, { recursive: true, force: true });
  }
}
function configure(root, wsMain, wsTraining, count = 1) {
  const resources = [
    { worker_id: 'worker-one', project_id: 'project-one', workspace_id: 'main',
      workspace_path: wsMain, controller_id: 'controller-one', target_controller_id: 'controller-one' },
    { worker_id: 'worker-two', project_id: 'project-two', workspace_id: 'training',
      workspace_path: wsTraining, controller_id: 'controller-two', target_controller_id: 'controller-two' }
  ].slice(0, count);
  store.writeConfig(root, { schema_version: 1, capacity: 3, resources },
    { confirmation: 'POOL_CONFIG_UPDATE_AUTHORIZED' });
  return resources;
}
function runPs(stage, inventory, pages, extra = [], workspace = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'target-ps-'));
  const inv = path.join(dir, 'inv.json'), cdp = path.join(dir, 'cdp.json');
  fs.writeFileSync(inv, JSON.stringify(inventory));
  fs.writeFileSync(cdp, JSON.stringify(pages));
  try {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-Stage', stage, ...(workspace ? ['-Workspace', workspace] : []),
      '-SyntheticInventoryFile', inv, '-SyntheticCdpPagesFile', cdp, ...extra];
    const r = cp.spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: 30000, windowsHide: true });
    const line = String(r.stdout || '').trim().split(/\r?\n/).pop() || '';
    let report = null; try { report = JSON.parse(line); } catch {}
    return { status: r.status, report };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const win = (handle, title, extra = {}) => ({
  handle, pid: 4242, title, class: 'Chrome_WidgetWin_1', rect: [0, 0, 100, 100],
  uia_exact_workspace_match: true, ...extra
});
const page = (targetId, title) => ({ target_id: targetId, title, url: 'vscode-file://vscode-app/workspace' });

test('synthetic same-PID multi-window resolution binds exact HWND/targetId and compares expected values',
  { skip: process.platform !== 'win32' }, () => withRoot(() => {
    const wsMain = 'D:\\synthetic\\Multiagent_Loop';
    const inventory = [win('11111', 'Cursor', { uia_exact_workspace_match: false }),
      win('22222', wsMain + ' - Multiagent_Loop - Cursor')];
    const pages = [page('PAGE_OTHER', 'Other - Cursor'),
      page('PAGE_22222222', wsMain + ' - Multiagent_Loop - Cursor')];
    const safe = runPs('VerifyTarget', inventory, pages,
      ['-ExpectedWindowId', '22222', '-ExpectedCdpPageId', 'PAGE_22222222'], wsMain);
    assert.equal(safe.status, 0, JSON.stringify(safe));
    assert.equal(safe.report.target_window_id, '22222');
    assert.equal(safe.report.cdp_page_id, 'PAGE_22222222');
    assert.equal(safe.report.window_id, undefined, 'expected HWND is never echoed as window_id');
    const stale = runPs('VerifyTarget', inventory, pages, ['-ExpectedWindowId', '11111'], wsMain);
    assert.equal(stale.status, 6);
    assert.equal(stale.report.code, 'TARGET_WINDOW_ID_MISMATCH');
  }));

test('safe EnsureWorkspaceWindow reuses an existing window and never closes or replaces it',
  { skip: process.platform !== 'win32' }, () => withRoot(() => {
    const wsMain = 'D:\\synthetic\\Multiagent_Loop';
    const inventory = [win('11111', 'Cursor'), win('22222', wsMain + ' - Multiagent_Loop - Cursor')];
    const pages = [page('PAGE_22222222', wsMain + ' - Multiagent_Loop - Cursor')];
    const reused = runPs('EnsureWorkspaceWindow', inventory, pages, [], wsMain);
    assert.equal(reused.status, 0, JSON.stringify(reused));
    assert.equal(reused.report.code, 'WORKSPACE_WINDOW_ALREADY_PRESENT');
    assert.equal(reused.report.window_id, '22222');
    assert.equal(reused.report.launched, false);
    assert.equal(reused.report.forced_kill, false);
    const unproven = runPs('EnsureWorkspaceWindow', [win('11111', 'Cursor')], [], [], wsMain);
    assert.equal(unproven.status, 6);
    assert.equal(unproven.report.code, 'TARGET_WORKSPACE_ABSENCE_UNPROVEN');
  }));

test('pool leases and workspace locks carry observed identity; wrong target fails closed',
  { skip: process.platform !== 'win32' }, () => withRoot(({ root, wsMain, wsTraining }) => {
    configure(root, wsMain, wsTraining, 2);
    const observations = [
      { worker_id: 'worker-one', window_id: '22222', cdp_page_id: 'PAGE_11111111',
        workspace_path: wsMain, evidence: true },
      { worker_id: 'worker-two', window_id: '33333', cdp_page_id: 'PAGE_22222222',
        workspace_path: wsTraining, evidence: true }
    ];
    const acquired = store.acquireSlotLease(root, {
      worker_id: 'worker-one', project_id: 'project-one', workspace_path: wsMain,
      task_id: 'task-one', task_token: 'TOKEN_ONE_1234567890'
    }, { observationsByWorker: observations });
    assert.equal(acquired.ok, true);
    assert.equal(acquired.lease.window_id, '22222');
    assert.equal(acquired.lease.cdp_page_id, 'PAGE_11111111');
    assert.equal(acquired.workspace_lock.window_id, '22222');
    assert.equal(acquired.workspace_lock.target_key, acquired.lease.target_key);
    assert.equal(store.verifyIdentity(root, {
      worker_id: 'worker-one', task_id: 'task-one', task_token: 'TOKEN_ONE_1234567890',
      workspace_path: wsMain, window_id: '99999'
    }).code, 'POOL_TARGET_IDENTITY_MISMATCH');
    assert.equal(store.verifyIdentity(root, {
      worker_id: 'worker-one', task_id: 'task-one', task_token: 'TOKEN_ONE_1234567890',
      workspace_path: wsMain, window_id: '22222', cdp_page_id: 'PAGE_11111111'
    }).ok, true);
    const cfg = store.readConfig(root);
    const second = pool.canAdmit(cfg, store.readLeases(root), store.readWorkspaceLocks(root),
      { worker_id: 'worker-two', workspace_path: wsTraining },
      { registeredWorkspaces: ['main', 'training'],
        targets: target.validateTargets(cfg, require('../../src/core/workspace-registry.js'), observations).resources });
    assert.equal(second.ok, true, 'second slot is admitted while first holds its independent lease');
    const unknown = store.markSlotUnknown(root, {
      worker_id: 'worker-one', task_id: 'task-one', task_token: 'TOKEN_ONE_1234567890', workspace_path: wsMain
    }, { reason_code: 'POOL_TARGET_OBSERVATION_UNPROVEN' });
    assert.equal(unknown.ok, true);
    assert.equal(unknown.lease.state, 'UNKNOWN');
  }));

test('dispatcher preflight observes target before send and fails closed on mismatch', () => withRoot(({ root, wsMain }) => {
  configure(root, wsMain, wsMain, 1);
  const envelope = { workspace: wsMain, task_id: 'task-one', task_token: 'TOKEN_ONE_1234567890' };
  const observed = target.resolveResourceTarget(store.readConfig(root).resources[0],
    require('../../src/core/workspace-registry.js'),
    [{ worker_id: 'worker-one', window_id: '22222', cdp_page_id: 'PAGE_11111111',
      workspace_path: wsMain, evidence: true }]);
  const ready = dispatch.preflight({ task_id: envelope.task_id, task_token: envelope.task_token, mode: 'Plan' },
    envelope, { root, prepareFn: () => ({ sha256: 'ABC' }),
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: 'ABC' }),
      ensureWindowFn: () => ({ code: 'WORKSPACE_WINDOW_ALREADY_PRESENT', window_id: '22222' }),
      observeTargetFn: () => observed });
  assert.equal(ready.observed_target.window_id, '22222');
  assert.equal(ready.observed_target.cdp_page_id, 'PAGE_11111111');
  assert.throws(() => dispatch.preflight({ task_id: envelope.task_id, task_token: envelope.task_token, mode: 'Plan' },
    envelope, { root, prepareFn: () => ({ sha256: 'ABC' }),
      invokeFn: () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: 'ABC' }),
      ensureWindowFn: () => ({ code: 'WORKSPACE_WINDOW_ALREADY_PRESENT' }),
      observeTargetFn: () => { throw Error('TARGET_PAGE_ID_MISMATCH'); } }),
    /TARGET_PAGE_ID_MISMATCH/);
}));
