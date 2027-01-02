'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../../src/core/worker-pool-store.js');
const registry = require('../../src/core/workspace-registry.js');

test('dynamic Cursor registration requires a physical target and fresh observed admission', t => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-cursor-')));
  const saved = Object.fromEntries(['APPDATA','CONTROLLER_LOOP_TOOL_CURSOR'].map(k => [k, process.env[k]]));
  t.after(() => {
    for (const [k,v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(base, {recursive:true,force:true});
  });
  process.env.APPDATA = path.join(base,'appdata');
  process.env.CONTROLLER_LOOP_TOOL_CURSOR = path.join(base,'cursor.exe');
  const root = path.join(base,'runtime'), ws = path.join(base,'workspace');
  fs.mkdirSync(ws); fs.mkdirSync(root);
  store.writeConfig(root, {schema_version:1,capacity:1,resources:[]});
  const req = {id:'cursor-new',path:ws,executor:'cursor',registered_by:'test',
    resource:{executor:'cursor',worker_id:'cursor-new-worker',project_id:'test-project',
      controller_id:'controller-test',slot_id:'cursor-new-slot',window_id:'12345',cdp_page_id:'ABCDEF123456',cdp_port:41383}};
  const guard = {confirmation:'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED',expectedRevision:0};
  const missing = structuredClone(req); delete missing.resource.cdp_page_id;
  assert.equal(store.registerDynamicWorkspace(root, missing, guard).ok, false);
  assert.equal(store.registerDynamicWorkspace(root, req, guard).ok, true);
  assert.equal(registry.forRoot(root).workspacePath('cursor-new'), ws);
  const ws2 = path.join(base,'other-workspace'); fs.mkdirSync(ws2);
  const duplicate = structuredClone(req);
  duplicate.id = 'cursor-other'; duplicate.path = ws2;
  Object.assign(duplicate.resource, {worker_id:'cursor-other-worker',controller_id:'controller-other',slot_id:'cursor-other-slot'});
  assert.equal(store.registerDynamicWorkspace(root, duplicate, {...guard,expectedRevision:1}).ok, false);
  assert.equal(registry.dynamicRegistryStatus(root).revision, 1);
  const lease = {task_id:'task-test',task_token:'CURSOR_TEST_TOKEN_1234',worker_id:'cursor-new-worker',owner:'test'};
  assert.equal(store.acquireSlotLease(root, lease).ok, false);
  const observed = {worker_id:'cursor-new-worker',workspace_path:ws,window_id:'12345',cdp_page_id:'ABCDEF123456',evidence:true};
  assert.equal(store.acquireSlotLease(root, lease, {observationsByWorker:{...observed,cdp_page_id:'BADPAGE1234'}}).ok, false);
  assert.equal(store.acquireSlotLease(root, lease, {observationsByWorker:observed}).ok, true);
});
