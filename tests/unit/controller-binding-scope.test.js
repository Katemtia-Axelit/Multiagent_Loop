'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../../src/core/worker-pool-store.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');

const ENV_KEYS = ['CONTROLLER_LOOP_WS_MAIN', 'CONTROLLER_LOOP_WS_TRAINING', 'CONTROLLER_LOOP_WS_AR03', 'CONTROLLER_LOOP_ROOT'];
const THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const OTHER_THREAD = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
const THIRD_THREAD = '01a2790c-625d-79a1-b728-68899efd09e8';
const THREADS = [THREAD, OTHER_THREAD, THIRD_THREAD];
const CONV = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
const SHA = 'A'.repeat(64);

function envFor(count = 2) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-bindings-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
  const ids = ['main', 'training', 'ar03'].slice(0, count);
  const dirs = ids.map(id => fs.mkdtempSync(path.join(base, id + '-')));
  for (const id of ids) process.env['CONTROLLER_LOOP_WS_' + id.toUpperCase()] = dirs[ids.indexOf(id)];
  process.env.CONTROLLER_LOOP_ROOT = root;
  const resources = dirs.map((dir, i) => ({
    worker_id: 'worker-' + (i + 1), project_id: 'project-' + (i + 1),
    workspace_id: ids[i], workspace_path: dir,
    controller_id: THREADS[i], source_controller_id: 'main-controller',
    target_controller_id: THREADS[i],
    session_scope: 'isolated', status: 'REGISTERED'
  }));
  store.writeConfig(root, { schema_version: 1, capacity: resources.length, resources });
  return { base, root, dirs, resources,
    cleanup() {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fs.rmSync(base, { recursive: true, force: true });
    } };
}

function identity(resource, n) {
  return { worker_id: resource.worker_id, project_id: resource.project_id,
    workspace_id: resource.workspace_id, workspace_path: resource.workspace_path,
    controller_id: resource.controller_id, task_id: 'DOT-SCOPE-' + n,
    task_token: 'DOT_SCOPE_TOKEN_' + String(n).padStart(10, '0'),
    run_id: 'run-' + n, conversation_id: CONV, generation_id: 'gen-' + n,
    owner: 'synthetic-scope' };
}

function scopedBinding(id, overrides = {}) {
  return { schema_version: 1, task_id: id.task_id, task_token: id.task_token,
    phase: 'PlanReady', state: 'ARMED', no_retry: true,
    expected_workspace: id.workspace_path, expected_model: 'claude-opus-5-5-xhigh-fast',
    plan_token: 'DOT_PLAN_TOKEN_' + id.task_token.slice(-12),
    codex_thread_id: id.controller_id, codex_thread_title: 'Registered Project Codex',
    plans_directory: path.join(id.workspace_path, 'plans'),
    conversation_id: id.conversation_id, generation_id: id.generation_id,
    ...overrides };
}

test('two live different-workspace bindings never block or replace each other via the global pointer', (t) => {
  const env = envFor(2);
  t.after(env.cleanup);
  const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
  assert.equal(store.acquireSlotLease(env.root, a).ok, true);
  assert.equal(store.acquireSlotLease(env.root, b).ok, true);
  const first = bindingStore.writeTaskBinding(env.root, scopedBinding(a), { expectedTaskSha256: bindingStore.bindingDigest(null) });
  assert.equal(first.binding.binding_scope_version, 1);
  const second = bindingStore.writeTaskBinding(env.root, scopedBinding(b), { expectedTaskSha256: bindingStore.bindingDigest(null) });
  assert.equal(second.binding.binding_scope_version, 1);
  assert.equal(bindingStore.readCompatibilityPointer(env.root).task_token, a.task_token);
  assert.equal(bindingStore.readActiveBindingForTask(env.root, a.task_token).task_token, a.task_token);
  assert.equal(bindingStore.readActiveBindingForTask(env.root, b.task_token).task_token, b.task_token);
  const advancedA = { ...bindingStore.readActiveBindingForTask(env.root, a.task_token), phase: 'BuildComplete' };
  bindingStore.writeTaskBinding(env.root, advancedA, { expectedTaskSha256: bindingStore.bindingDigest(first.binding) });
  assert.equal(bindingStore.readCompatibilityPointer(env.root).task_token, a.task_token);
  assert.equal(bindingStore.readActiveBindingForTask(env.root, b.task_token).phase, 'PlanReady');
  assert.throws(() => bindingStore.writeTaskBinding(env.root, { ...advancedA, phase: 'PlanReady' },
    { expectedTaskSha256: bindingStore.bindingDigest(null) }), /TASK_WAKE_BINDING_CHANGED_NO_RETRY/);
  assert.throws(() => bindingStore.writeTaskBinding(env.root, { ...advancedA, expected_workspace: b.workspace_path },
    { expectedTaskSha256: bindingStore.bindingDigest(advancedA) }), /TASK_WAKE_BINDING_SCOPE_CONFLICT_NO_RETRY/);
});

test('settleTaskSlot archives the exact task snapshot and releases lease/lock in one transaction', (t) => {
  const env = envFor(2);
  t.after(env.cleanup);
  const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
  const la = store.acquireSlotLease(env.root, a), lb = store.acquireSlotLease(env.root, b);
  assert.equal(la.ok, true);
  assert.equal(lb.ok, true);
  bindingStore.writeTaskBinding(env.root, scopedBinding(a));
  bindingStore.writeTaskBinding(env.root, scopedBinding(b));
  assert.equal(store.acquireWorkspaceWriteLock(env.root, a).ok, true);
  assert.equal(store.acquireWorkspaceWriteLock(env.root, b).ok, true);

  const settled = store.settleTaskSlot(env.root, a, { archive: { disposition: 'TASK_ACCEPTED_NO_REPLAY' } });
  assert.equal(settled.ok, true);
  assert.equal(settled.code, 'POOL_TASK_SETTLED_AND_SLOT_RELEASED');
  assert.equal(settled.disposition, 'TASK_ACCEPTED_NO_REPLAY');
  const snapshot = bindingStore.readTaskBinding(env.root, a.task_token);
  const snapshotRecord = JSON.parse(fs.readFileSync(bindingStore.taskBindingPath(env.root, a.task_token), 'utf8'));
  assert.equal(snapshot.state, 'SETTLED');
  assert.equal(snapshot.settlement_disposition, 'TASK_ACCEPTED_NO_REPLAY');
  assert.equal(snapshotRecord.settlement.disposition, 'TASK_ACCEPTED_NO_REPLAY');
  assert.equal(snapshotRecord.settlement.lease_epoch, la.lease.lease_epoch);
  assert.equal(snapshotRecord.settlement.no_retry, true);
  assert.equal(store.readLease(env.root, a.worker_id), null);
  assert.equal(store.readWorkspaceLock(env.root, a.workspace_path), null);
  assert.equal(store.readLease(env.root, b.worker_id).state, 'ACTIVE');
  assert.equal(store.readWorkspaceLock(env.root, b.workspace_path).task_token, b.task_token);
  assert.equal(bindingStore.readTaskBinding(env.root, b.task_token).state, 'ARMED');

  // UNKNOWN stays isolated with no auto-release even when settlement is requested.
  assert.equal(store.markSlotUnknown(env.root, b, { reason_code: 'DELIVERY_UNCERTAIN' }).ok, true);
  const isolated = store.settleTaskSlot(env.root, b);
  assert.equal(isolated.ok, false);
  assert.equal(isolated.code, 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE');
  assert.equal(store.readLease(env.root, b.worker_id).state, 'UNKNOWN');
  assert.equal(store.readWorkspaceLock(env.root, b.workspace_path).task_token, b.task_token);
  assert.equal(bindingStore.readTaskBinding(env.root, b.task_token).state, 'ARMED');
});

test('explicit archived UNKNOWN release preserves the other live slot and original evidence', (t) => {
  const env = envFor(2); t.after(env.cleanup);
  const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
  for (const id of [a, b]) {
    assert.equal(store.acquireSlotLease(env.root, id).ok, true);
    bindingStore.writeTaskBinding(env.root, scopedBinding(id));
    assert.equal(store.acquireWorkspaceWriteLock(env.root, id).ok, true);
  }
  assert.equal(store.markSlotUnknown(env.root, a).ok, true);
  const current = bindingStore.readTaskBinding(env.root, a.task_token);
  const archive = { schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
    task_id: a.task_id, task_token: a.task_token, workspace: a.workspace_path,
    delivery_outcome: 'UNKNOWN', no_retry: true, archived_at: new Date().toISOString(),
    binding_sha256: bindingStore.bindingDigest(current),
    authorization: { source: 'USER_DIRECT', confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' } };
  bindingStore.archiveActiveBinding(env.root, { taskId: a.task_id, taskToken: a.task_token,
    expectedWorkspace: a.workspace_path, expectedActiveSha256: bindingStore.bindingDigest(current), archiveRecord: archive });
  const opts = { confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
    probe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true }) };
  assert.throws(() => store.releaseArchivedTaskSlot(env.root, a, { ...opts, confirmation: 'NO' }), /CONFIRMATION_REQUIRED/);
  assert.equal(store.releaseArchivedTaskSlot(env.root, a, { ...opts,
    probe: () => ({ matching_task_process_count: 1, shared_ui_lease_available: true }) }).ok, false);
  assert.equal(store.readLease(env.root, a.worker_id).state, 'UNKNOWN');
  const result = store.releaseArchivedTaskSlot(env.root, a, opts);
  assert.equal(result.code, 'POOL_ARCHIVED_TASK_SLOT_RELEASED_NO_RETRY');
  assert.equal(store.readLease(env.root, a.worker_id), null);
  assert.equal(store.readWorkspaceLock(env.root, a.workspace_path), null);
  assert.equal(bindingStore.readTaskBinding(env.root, a.task_token).state, 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY');
  assert.equal(store.readLease(env.root, b.worker_id).state, 'ACTIVE');
  assert.equal(store.readWorkspaceLock(env.root, b.workspace_path).task_token, b.task_token);
});

test('archived ACTIVE Plan-only slot requires unchanged exact evidence and no Build', (t) => {
  const env = envFor(2); t.after(env.cleanup);
  const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2);
  for (const id of [a, b]) {
    assert.equal(store.acquireSlotLease(env.root, id).ok, true);
    bindingStore.writeTaskBinding(env.root, scopedBinding(id));
    assert.equal(store.acquireWorkspaceWriteLock(env.root, id).ok, true);
  }
  const current = bindingStore.readTaskBinding(env.root, a.task_token);
  const files = {
    task: ['tasks', a.task_token + '.json'],
    dispatch_intent: ['state', 'dispatch-auto', a.task_token + '.json'],
    runtime: ['state', 'dispatch-auto-runtime', a.task_token + '.json'],
    dispatch_receipt: ['dispatches', a.task_token + '.json'],
    worker_log: ['logs', 'dispatch-workers', a.task_token + '.log']
  };
  const write = (parts, data) => {
    const f = path.join(env.root, ...parts);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data));
    return f;
  };
  const sources = {};
  for (const [name, parts] of Object.entries(files)) {
    const f = write(parts, { task_token: a.task_token });
    const bytes = fs.readFileSync(f);
    sources[name] = { present: true, size_bytes: bytes.length,
      sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex').toUpperCase() };
  }
  write(['state', a.task_token + '.json'], { task_token: a.task_token, state: 'CONTROLLER_READY' });
  write(['state', 'cursor-wake-event-claims', 'plan.json'], {
    task_id: a.task_id, task_token: a.task_token, workspace: a.workspace_path,
    phase: 'PlanReady', status: 'WAKE_CONFIRMED', no_retry: true
  });
  const archive = { schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
    task_id: a.task_id, task_token: a.task_token, workspace: a.workspace_path,
    delivery_outcome: 'UNKNOWN', no_retry: true, archived_at: new Date().toISOString(),
    binding_sha256: bindingStore.bindingDigest(current),
    authorization: { source: 'USER_DIRECT', scope: 'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING',
      confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
    source_snapshot: { phase: 'PlanReady', sources, lifecycle: {
      task_state: 'CONTROLLER_READY', dispatch_intent_status: 'SEND_INTENT_NO_AUTO_RETRY',
      runtime_status: 'RECEIPT_CONFIRMED', runner_exit_code: 0, receipt_status: 'SUBMITTED',
      claim_count: 1, claims: [{ phase: 'PlanReady', status: 'WAKE_CONFIRMED', no_retry: true }]
    } } };
  bindingStore.archiveActiveBinding(env.root, { taskId: a.task_id, taskToken: a.task_token,
    expectedWorkspace: a.workspace_path, expectedActiveSha256: bindingStore.bindingDigest(current),
    archiveRecord: archive });
  const opts = { confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
    probe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true }) };
  const build = write(['state', 'cursor-build-invocations', a.task_token + '.json'], {});
  assert.equal(store.releaseArchivedTaskSlot(env.root, a, opts).code, 'ARCHIVED_ACTIVE_PLAN_ONLY_NOT_PROVEN');
  fs.unlinkSync(build);
  const task = path.join(env.root, ...files.task), original = fs.readFileSync(task);
  fs.writeFileSync(task, 'changed');
  assert.equal(store.releaseArchivedTaskSlot(env.root, a, opts).code, 'ARCHIVED_ACTIVE_PLAN_ONLY_NOT_PROVEN');
  fs.writeFileSync(task, original);
  assert.equal(store.releaseArchivedTaskSlot(env.root, a, { ...opts,
    probe: () => ({ matching_task_process_count: 1, shared_ui_lease_available: true }) }).ok, false);
  assert.equal(store.releaseArchivedTaskSlot(env.root, a, opts).code, 'POOL_ARCHIVED_TASK_SLOT_RELEASED_NO_RETRY');
  assert.equal(store.readLease(env.root, a.worker_id), null);
  assert.equal(store.readLease(env.root, b.worker_id).state, 'ACTIVE');
  assert.equal(bindingStore.readTaskBinding(env.root, a.task_token).state, 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY');
});

test('failed native wake cannot release an active slot with an unproven archive proof', t => {
  const env=envFor(1); t.after(env.cleanup);
  const a=identity(env.resources[0],1);
  assert.equal(store.acquireSlotLease(env.root,a).ok,true);
  const binding=scopedBinding(a);
  bindingStore.writeTaskBinding(env.root,binding);
  assert.equal(store.acquireWorkspaceWriteLock(env.root,a).ok,true);
  const current=bindingStore.readTaskBinding(env.root,a.task_token);
  const put=(parts,value)=>{
    const file=path.join(env.root,...parts);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));return file;
  };
  const sources={};
  for(const [name,parts] of Object.entries({
    task:['tasks',a.task_token+'.json'],dispatch_intent:['state','dispatch-auto',a.task_token+'.json'],
    runtime:['state','dispatch-auto-runtime',a.task_token+'.json'],
    dispatch_receipt:['dispatches',a.task_token+'.json'],
    worker_log:['logs','dispatch-workers',a.task_token+'.log']
  })){
    const b=fs.readFileSync(put(parts,{task_token:a.task_token}));
    sources[name]={present:true,size_bytes:b.length,sha256:require('node:crypto').createHash('sha256').update(b).digest('hex').toUpperCase()};
  }
  const status='EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE';
  put(['state',a.task_token+'.json'],{task_token:a.task_token,state:'CONTROLLER_READY'});
  put(['state','cursor-wake-event-claims','claim.json'],{task_id:a.task_id,task_token:a.task_token,
    workspace:a.workspace_path,phase:'PlanReady',status,no_retry:true});
  const archive={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
    task_id:a.task_id,task_token:a.task_token,workspace:a.workspace_path,delivery_outcome:'UNKNOWN',
    no_retry:true,archived_at:new Date().toISOString(),binding_sha256:bindingStore.bindingDigest(current),
    authorization:{source:'USER_DIRECT',scope:'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING',
      confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
    reviewed_plan_terminal_evidence:{wake_outcome:'NOT_SENT',disposition:'ARCHIVE_ONLY_UNKNOWN_NO_RETRY'},
    source_snapshot:{phase:'PlanReady',sources,lifecycle:{task_state:'CONTROLLER_READY',
      dispatch_intent_status:'SEND_INTENT_NO_AUTO_RETRY',runtime_status:'RECEIPT_CONFIRMED',runner_exit_code:0,
      receipt_status:'SUBMITTED',claim_count:1,claims:[{phase:'PlanReady',status,no_retry:true}]}}};
  bindingStore.archiveActiveBinding(env.root,{taskId:a.task_id,taskToken:a.task_token,
    expectedWorkspace:a.workspace_path,expectedActiveSha256:bindingStore.bindingDigest(current),archiveRecord:archive});
  const result=store.releaseArchivedTaskSlot(env.root,a,{confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
    probe:()=>({matching_task_process_count:0,shared_ui_lease_available:true})});
  assert.equal(result.code,'ARCHIVED_ACTIVE_PLAN_ONLY_NOT_PROVEN');
  assert.equal(store.readLease(env.root,a.worker_id).state,'ACTIVE');
});

test('capacity 3 is config-driven with three distinct workspaces and same-workspace conflict rejection', (t) => {
  const env = envFor(3);
  t.after(env.cleanup);
  const a = identity(env.resources[0], 1), b = identity(env.resources[1], 2), c = identity(env.resources[2], 3);
  assert.equal(store.acquireSlotLease(env.root, a).ok, true);
  assert.equal(store.acquireSlotLease(env.root, b).ok, true);
  assert.equal(store.acquireSlotLease(env.root, c).ok, true);
  for (const id of [a, b, c]) bindingStore.writeTaskBinding(env.root, scopedBinding(id));
  assert.equal(bindingStore.readActiveBindingForTask(env.root, c.task_token).task_token, c.task_token);
  const sameWorkspace = store.acquireSlotLease(env.root, { ...identity(env.resources[0], 9) });
  assert.equal(sameWorkspace.ok, false);
  assert.equal(store.readLease(env.root, a.worker_id).task_token, a.task_token);
});

test('registered and acting routing fields stay separate with Dot acting receiver and no Codex fabrication', () => {
  const route = require('../../src/core/dispatcher-notification-route.js');
  const registered = { codex_thread_id: OTHER_THREAD, task_id: 'DOT-LEARN-110-AR03-BACKEND-20261224-2315',
    task_token: 'DOT_LEARN_110_AR03_BACKEND_20261224_2315', project_id: 'super-automation-learning-tool',
    conversation_id: CONV, workspace_sha256: SHA, target_thread_source: 'REGISTERED_TASK_BINDING' };
  const record = { schema_version: 1, kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'sub_controller', id: OTHER_THREAD },
    project_id: registered.project_id, task_id: registered.task_id,
    registered_target: registered, acting_controller_id: 'main-controller', review_receiver: 'dot' };
  const result = route.messageRoute(record, route.INFRA, 32, { details: { registered_target: registered } });
  assert.equal(result.registered_controller_id, OTHER_THREAD);
  assert.equal(result.acting_controller_id, 'main-controller');
  assert.equal(result.review_receiver, 'dot');
  assert.equal(result.target_thread_id, OTHER_THREAD);
  assert.equal(result.task_token, registered.task_token);
  assert.equal(route.messageRoute({ ...record, acting_controller_id: 'fabricated-codex-thread' }, route.INFRA, 32,
    { details: { registered_target: registered } }), null);
  assert.equal(route.messageRoute({ ...record, review_receiver: 'codex' }, route.INFRA, 32,
    { details: { registered_target: registered } }), null);
});

test('explicit settled predecessor is scoped independently of another live workspace lease', (t) => {
  const env = envFor(2);
  t.after(env.cleanup);
  const dispatch = require('../../src/dispatch/controller-dispatch-task.js');
  const { CODE_ROOT } = require('../../src/core/paths.js');
  const infra = identity(env.resources[0], 1), next = identity(env.resources[1], 2);
  const prior = identity(env.resources[1], 3);
  assert.equal(store.acquireSlotLease(env.root, infra).ok, true);
  assert.equal(store.acquireSlotLease(env.root, next).ok, true);
  const saved = bindingStore.writeTaskBinding(env.root, scopedBinding(prior, { phase: 'BuildComplete' })).binding;
  bindingStore.writeTaskBinding(env.root, scopedBinding(infra));
  const manifest = { task_id: next.task_id, task_token: next.task_token,
    plan_token: 'PLAN_SCOPE_NEXT_20261226', resolves_prior_task_token: prior.task_token };
  const envelope = { mode: 'Plan', workspace: next.workspace_path };
  assert.deepEqual(dispatch.activePredecessorBinding(env.root, manifest, envelope), saved);
  assert.equal(dispatch.activePoolScopeBinding(env.root, manifest, envelope), null);
  assert.equal(dispatch.activePredecessorBinding(env.root,
    { ...manifest, resolves_prior_task_token: 'DOT_SCOPE_MISSING_20261226' }, envelope), null);
  assert.equal(dispatch.activePredecessorBinding(env.root,
    { ...manifest, resolves_prior_task_token: undefined }, envelope), null);
  const hook = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  for (const dir of env.dirs) {
    fs.mkdirSync(path.join(dir, '.cursor'), { recursive: true });
    const entry = [{ command: 'node "' + hook + '"', timeout: 900 }];
    fs.writeFileSync(path.join(dir, '.cursor', 'hooks.json'), JSON.stringify({
      hooks: { afterAgentResponse: entry, stop: entry, sessionEnd: entry }
    }));
  }
  assert.throws(() => dispatch.preparePlanWakeBinding(manifest,
    { ...envelope, workspace: infra.workspace_path }, { root: env.root }), /CROSS_WORKSPACE_CODEX_TARGET_REQUIRED/);
  fs.mkdirSync(path.join(env.root, 'dispatches'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'dispatches', prior.task_token + '.json'), '{}');
  assert.throws(() => dispatch.preparePlanWakeBinding(manifest, envelope, { root: env.root }), /PRIOR_TASK_OUTCOME_UNKNOWN_NO_RETRY/);
  assert.equal(bindingStore.readTaskBinding(env.root, next.task_token), null);
});

test('settled predecessor admission requires exact released resource and reviewed evidence', t => {
  const env=envFor(2); t.after(env.cleanup);
  const priorId=identity(env.resources[0],1), nextId=identity(env.resources[0],3);
  const otherId=identity(env.resources[1],2);
  assert.equal(store.acquireSlotLease(env.root,priorId).ok,true);
  bindingStore.writeTaskBinding(env.root,scopedBinding(priorId,{phase:'BuildComplete'}));
  assert.equal(store.settleTaskSlot(env.root,priorId,{archive:{disposition:'REVIEWED_BUILD_ACCEPTED_NO_REPLAY'}}).ok,true);
  assert.equal(store.acquireSlotLease(env.root,nextId).ok,true);
  assert.equal(store.acquireSlotLease(env.root,otherId).ok,true);
  const prior=bindingStore.readTaskBinding(env.root,priorId.task_token);
  const reviewFile=path.join(env.root,'state','cursor-wake-failure-settlements',priorId.task_token+'.BuildComplete.json');
  fs.mkdirSync(path.dirname(reviewFile),{recursive:true});
  fs.writeFileSync(reviewFile,JSON.stringify({review:{decision:'ACCEPTED',codex_thread_id:THREAD}}));
  const {settledPredecessorForVerification:check,previousBindingSettled}=require('../../src/dispatch/controller-dispatch-task.js');
  const m={task_token:nextId.task_token,resolves_prior_task_token:priorId.task_token,codex_thread_id:THREAD};
  const e={task_id:nextId.task_id,task_token:nextId.task_token,workspace:nextId.workspace_path};
  const candidate=check(env.root,prior,m,e);
  assert.equal(candidate.state,'ARMED');
  assert.equal(bindingStore.readTaskBinding(env.root,priorId.task_token).state,'SETTLED');
  // A pool settlement and an accepted label alone never replace the terminal proof.
  assert.notEqual(previousBindingSettled(env.root,candidate,priorId.task_token,nextId.task_token),'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED');
  assert.throws(()=>check(env.root,prior,{...m,codex_thread_id:OTHER_THREAD},e),/SCOPE_MISMATCH/);
  assert.throws(()=>check(env.root,prior,{...m,resolves_prior_task_token:nextId.task_token},e),/SCOPE_MISMATCH/);
  // A different epoch is not the successor's own lock.
  const lockFile=store.workspaceLockPath(env.root,e.workspace);
  const lock=JSON.parse(fs.readFileSync(lockFile,'utf8'));
  fs.writeFileSync(lockFile,JSON.stringify({...lock,lease_epoch:lock.lease_epoch+1}));
  assert.throws(()=>check(env.root,prior,m,e),/RESOURCE_BUSY/);
  assert.equal(store.readLease(env.root,otherId.worker_id).state,'ACTIVE');
});
