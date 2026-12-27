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
