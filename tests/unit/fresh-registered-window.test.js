'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../../src/core/worker-pool-store.js');
const { freshRegisteredWindowIdentity: prove } = require('../../src/driver/cursor-primary-existing-window-proof.js');

test('fresh window requires exact registered unused task, empty selected Agent and workspace evidence', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-window-'));
  const workspace = path.join(base, 'workspace'), root = path.join(base, 'data');
  fs.mkdirSync(workspace); fs.mkdirSync(root); fs.writeFileSync(path.join(workspace, 'src'), '');
  const old = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = workspace;
  t.after(() => {
    if (old === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = old;
    fs.rmSync(base, { recursive: true, force: true });
  });
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [{
    worker_id: 'worker-1', project_id: 'project-1', workspace_id: 'main',
    workspace_path: workspace, controller_id: 'controller-1', status: 'REGISTERED'
  }] });
  const token = 'DOT_FRESH_WINDOW_TEST_01', task = 'DOT-FRESH-WINDOW-01';
  const write = (dir, value) => {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, token + '.json'), JSON.stringify(value));
  };
  write('dispatch-plans', { task_token: token, task_id: task, workspace });
  const envelope = { task_token: token, task_id: task, workspace, chat: 'NEW', mode: 'Plan',
    prompt: 'TASK_TOKEN: ' + token + '\nTASK_ID: ' + task + '\n' };
  write('envelopes', envelope);
  const view = { selectedLabel: 'New Agent', selected: ['a1111111-1111-4111-8111-111111111111'],
    empty: true, busy: false, workspaceChildren: ['src'] };
  assert.deepEqual(prove(workspace, token, view, root), { token, worker_id: 'worker-1' });
  for (const override of [{ selectedLabel: 'old chat' }, { empty: false }, { busy: true },
    { workspaceChildren: ['../src'] }, { workspaceChildren: [] }, { selected: [] }])
    assert.equal(prove(workspace, token, { ...view, ...override }, root), null);
  write('envelopes', { ...envelope, task_id: 'OTHER-TASK' });
  assert.equal(prove(workspace, token, view, root), null);
  write('envelopes', envelope);
  write('dispatches', { task_token: token });
  assert.equal(prove(workspace, token, view, root), null);
});

test('fresh window allows AGY-default resource with explicit cursor capability and rejects absent/invalid capability or wrong identity', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-window-xexec-'));
  const workspace = path.join(base, 'workspace'), otherWorkspace = path.join(base, 'other');
  const root = path.join(base, 'data');
  fs.mkdirSync(workspace); fs.mkdirSync(otherWorkspace); fs.mkdirSync(root);
  fs.writeFileSync(path.join(workspace, 'src'), '');
  fs.writeFileSync(path.join(otherWorkspace, 'src'), '');
  const old = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = workspace;
  t.after(() => {
    if (old === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = old;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const token = 'DOT_FRESH_WINDOW_XEXEC_01', task = 'DOT-FRESH-WINDOW-XEXEC-01';
  const write = (dir, name, value) => {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, name), JSON.stringify(value));
  };
  const baseResource = {
    worker_id: 'worker-agy-1', project_id: 'project-1', workspace_id: 'main',
    workspace_path: workspace, controller_id: 'controller-1',
    executor: 'agy-cli', status: 'REGISTERED'
  };
  const envelope = {
    task_token: token, task_id: task, workspace, worker_id: 'worker-agy-1',
    chat: 'NEW', mode: 'Plan',
    prompt: 'TASK_TOKEN: ' + token + '\nTASK_ID: ' + task + '\n'
  };
  const view = {
    selectedLabel: 'New Agent', selected: ['a1111111-1111-4111-8111-111111111111'],
    empty: true, busy: false, workspaceChildren: ['src']
  };
  write('dispatch-plans', token + '.json', { task_token: token, task_id: task, workspace });
  write('envelopes', token + '.json', envelope);

  // Positive: AGY-default with explicit cursor capability
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [
    { ...baseResource, capabilities: { executors: ['agy-cli', 'cursor'] } }
  ] });
  assert.deepEqual(prove(workspace, token, view, root), { token, worker_id: 'worker-agy-1' });

  // Negative: wrong worker_id or wrong workspace
  write('envelopes', token + '.json', { ...envelope, worker_id: 'worker-other' });
  assert.equal(prove(workspace, token, view, root), null);
  write('envelopes', token + '.json', envelope);
  assert.equal(prove(otherWorkspace, token, view, root), null);

  // Negative: non-empty composer or busy
  assert.equal(prove(workspace, token, { ...view, empty: false }, root), null);
  assert.equal(prove(workspace, token, { ...view, busy: true }, root), null);

  // Negative: absent capability on AGY-default resource
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [baseResource] });
  assert.equal(prove(workspace, token, view, root), null);

  // Negative: capability list excluding cursor
  store.writeConfig(root, { schema_version: 1, capacity: 1, resources: [
    { ...baseResource, capabilities: { executors: ['agy-cli'] } }
  ] });
  assert.equal(prove(workspace, token, view, root), null);

  // Negative: invalid capability persisted on disk
  write('state/worker-pool', 'config.json', { schema_version: 1, capacity: 1, resources: [
    { ...baseResource, capabilities: { executors: ['cursor', 'invalid'] } }
  ] });
  assert.equal(prove(workspace, token, view, root), null);
  write('state/worker-pool', 'config.json', { schema_version: 1, capacity: 1, resources: [
    { ...baseResource, capabilities: { executors: [] } }
  ] });
  assert.equal(prove(workspace, token, view, root), null);
});
