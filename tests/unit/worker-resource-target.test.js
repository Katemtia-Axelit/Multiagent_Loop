'use strict';
/**
 * worker-resource-target.test.js
 *
 * Synthetic contract tests for two-layer browser/target identity. No I/O side
 * effects, no live browser, no outbound transport.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const contract = require('../../src/core/worker-resource-target.js');

const workspace = 'D:\\Axelit\\.工作\\Multiagent_Loop';
const other = 'D:\\Axelit\\.工作\\other_project';
const registry = {
  workspacePath: id => (id === 'main' ? workspace : id === 'other' ? other : null),
  toolPath: id => (id === 'cursor' ? 'D:\\Axelit\\cursor\\Cursor.exe' : null)
};
const hash = s => crypto.createHash('sha256').update(s).digest('hex').toUpperCase();
const observed = (worker, window, page, ws = workspace) => ({
  worker_id: worker, window_id: String(window), cdp_page_id: page,
  workspace_path: ws, evidence: true
});
const resource = (worker, wsId = 'main', pathArg = workspace, controller = 'main-controller') => ({
  worker_id: worker, project_id: 'proj-1', workspace_id: wsId,
  workspace_path: pathArg, controller_id: controller,
  target_controller_id: 'worker-controller'
});

test('browserIdentity is registry-backed and rejects unauthorized profiles', () => {
  const a = contract.browserIdentity(registry);
  assert.equal(a.browser_key, hash(JSON.stringify(['127.0.0.1', 41383,
    contract.normalizeProfile(process.env.APPDATA + '\\Cursor'),
    contract.norm('D:\\Axelit\\cursor\\Cursor.exe')])));
  assert.throws(() => contract.browserIdentity(registry, { profile_path: 'D:\\elsewhere\\profile' }),
    /POOL_TARGET_UNAUTHORIZED_PROFILE/);
});

test('observed HWND and CDP targetId bind identity_sha256 and reject echoed placeholders', () => {
  const r = resource('worker-one');
  const obs = observed('worker-one', 22222, 'PAGE_11111111');
  const bound = contract.resolveResourceTarget(r, registry, obs);
  assert.equal(bound.identity_observed, true);
  assert.equal(bound.window_id, '22222');
  assert.equal(bound.cdp_page_id, 'PAGE_11111111');
  assert.equal(bound.identity_sha256, contract.targetKeyHash(bound));
  assert.equal(contract.validateTarget(r, registry, obs).window_id, '22222');
  assert.throws(() => contract.validateTarget({...r, window_id: '99999'}, registry, obs),
    /POOL_TARGET_IDENTITY_MISMATCH/);
  assert.throws(() => contract.validateTarget({...r, cdp_page_id: 'PAGE_WRONG_WRONG'}, registry, obs),
    /POOL_TARGET_IDENTITY_MISMATCH/);
  assert.throws(() => contract.validateTarget(r, registry, {...obs, evidence: false}),
    /POOL_TARGET_OBSERVATION_UNPROVEN/);
});

test('capacity 3 validates generically without a special case for 2', () => {
  const config = { resources: [
    resource('worker-one', 'main', workspace),
    resource('worker-two', 'other', other),
    resource('worker-three', 'third', 'D:\\Axelit\\.工作\\third')
  ].map((r, i) => ({ ...r, controller_id: 'controller-' + i }))};
  const reg3 = { ...registry, workspacePath: id =>
    id === 'main' ? workspace : id === 'other' ? other :
      id === 'third' ? 'D:\\Axelit\\.工作\\third' : null };
  const obs = [
    observed('worker-one', 11111, 'PAGE_AAAAAAAA', workspace),
    observed('worker-two', 22222, 'PAGE_BBBBBBBB', other),
    observed('worker-three', 33333, 'PAGE_CCCCCCCC', 'D:\\Axelit\\.工作\\third')
  ];
  const result = contract.validateTargets(config, reg3, obs);
  assert.equal(result.resources.length, 3);
  assert.equal(new Set(result.resources.map(r => r.window_id)).size, 3);
  assert.equal(new Set(result.resources.map(r => r.cdp_page_id)).size, 3);
  // Duplicate observed HWND/page across slots fails closed.
  assert.throws(() => contract.validateTargets(config, reg3,
    [obs[0], obs[1], {...obs[2], window_id: '11111'}]), /POOL_TARGET_DUPLICATE_WINDOW/);
  assert.throws(() => contract.validateTargets(config, reg3,
    [obs[0], obs[1], {...obs[2], cdp_page_id: 'PAGE_AAAAAAAA'}]), /POOL_TARGET_DUPLICATE_PAGE/);
});

test('unknown workspace, wrong workspace path and duplicate workspace/controller fail closed', () => {
  assert.throws(() => contract.validateTarget(resource('worker-one', 'unknown', workspace), registry),
    /POOL_TARGET_NOT_REGISTERED/);
  assert.throws(() => contract.validateTarget(resource('worker-one', 'main', other), registry),
    /POOL_TARGET_WORKSPACE_MISMATCH/);
  assert.throws(() => contract.validateTargets({ resources: [
    resource('worker-one', 'main', workspace), resource('worker-two', 'main', workspace)
  ]}, registry), /POOL_TARGET_DUPLICATE_WORKSPACE/);
  assert.throws(() => contract.validateTargets({ resources: [
    resource('worker-one', 'main', workspace), resource('worker-two', 'other', other, 'main-controller')
  ]}, registry), /POOL_TARGET_DUPLICATE_CONTROLLER/);
  assert.throws(() => contract.resolveTargetForWorkspace({ resources: [] }, workspace, registry),
    /POOL_TARGET_NOT_REGISTERED/);
});


test('independent AGY slots may share a controller while ambiguous targets remain forbidden', () => {
  const agyRegistry = { ...registry, toolPath: id => id === 'agy' ? 'D:\\tools\\agy.exe' : 'D:\\tools\\Cursor.exe' };
  const a = { ...resource('worker-one', 'main', workspace, 'controller-shared'), executor: 'agy-cli' };
  const b = { ...resource('worker-two', 'other', other, 'controller-shared'), executor: 'agy-cli' };
  const config = { resources: [a, b] };
  assert.equal(contract.validateTargets(config, agyRegistry).resources.length, 2);
  for (const change of [
    { project_id: 'different-project' }, { target_controller_id: 'different-owner' },
    { source_controller_id: 'different-source' }, { workspace_id: 'main', workspace_path: workspace },
    { slot_id: 'worker-one' }, { target_key: contract.validateTarget(a, agyRegistry).target_key }
  ]) assert.throws(() => contract.validateTargets({ resources: [a, { ...b, ...change }] }, agyRegistry));
  assert.equal(contract.resolveRunTargets(config, agyRegistry, 'worker-two', 'cursor',
    observed('worker-two', 22222, 'PAGE_BBBBBBBB', other))[1].identity_observed, true);
  assert.throws(() => contract.validateTargets({ resources: [
    { ...a, executor: 'cursor' }, { ...b, executor: 'cursor' }
  ] }, agyRegistry), /POOL_TARGET_DUPLICATE_CONTROLLER/);
});
