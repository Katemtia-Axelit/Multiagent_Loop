'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const {inspectArchivedStoppedSends,inspectArchivedChildExits,verifyArchivedCompatibilityPointer}=require('../../src/core/archived-stopped-send.js');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'archived-send-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const token='TEST_TASK_TOKEN', task='TEST-TASK';
  const put=(p,value)=>{
    const file=path.join(root,p);fs.mkdirSync(path.dirname(file),{recursive:true});
    const bytes=Buffer.from(typeof value==='string'?value:JSON.stringify(value));
    fs.writeFileSync(file,bytes);return {present:true,size_bytes:bytes.length,sha256:sha(bytes)};
  };
  const sources={
    task:put('tasks/'+token+'.json',{task_token:token,task_id:task}),
    dispatch_intent:put('state/dispatch-auto/'+token+'.json',{task_token:token,task_id:task,status:'SEND_INTENT_NO_AUTO_RETRY'}),
    runtime:put('state/dispatch-auto-runtime/'+token+'.json',{task_token:token,task_id:task,status:'RUNNER_RUNNING',no_retry:true,runner_pid:123,supervisor_pid:456}),
    worker_log:put('logs/dispatch-workers/'+token+'.log',''),
    dispatch_receipt:{present:false}
  };
  const lock=JSON.stringify({owner:'cursor-primary-task-runner:send',pid:123,acquired_at:'2026-01-01T00:00:00Z'});
  const lockSha=sha(lock), name='A'.repeat(64)+'.1234-abcd';
  const receipt=JSON.stringify({code:'DEAD_SEND_LEASE_QUARANTINED',no_retry:true,task_settled:false,
    sha256:lockSha,evidence:{acquired_at:'2026-01-01T00:00:00Z'}});
  put('state/runtime-admission-lock-evidence/'+name+'.lock',lock);
  put('state/runtime-admission-lock-evidence/'+name+'.receipt.json',receipt);
  const archive={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_token:token,task_id:task,
    delivery_outcome:'UNKNOWN',no_retry:true,authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
    operator_observation:{status:'USER_CONFIRMED_STOPPED'},
    stopped_unbound_send_evidence:{kind:'STOPPED_UNBOUND_SEND_UNKNOWN',runner_pid:123,supervisor_pid:456,
      quarantine_receipt_sha256:sha(receipt),quarantined_lock_sha256:lockSha},
    source_snapshot:{conversation_bound:false,generation_bound:false,
      occupancy:{matching_task_process_count:0,shared_ui_lease_available:true},sources}};
  const archivePath='state/cursor-wake-binding-archives/'+token+'.json';
  put(archivePath,archive);
  const checks={inventory:()=>({complete:true,matches:0}),signalAbsent:()=>true,taskProcessAbsent:()=>true};
  return {root,token,put,archive,archivePath,checks};
}
test('only exact archived dead send is eligible for first-start observation',t=>{
  const f=fixture(t);
  assert.deepEqual(inspectArchivedStoppedSends(f.root,f.checks),{proven:1,unproven:0});
  assert.deepEqual(inspectArchivedStoppedSends(f.root,{...f.checks,signalAbsent:()=>false}),{proven:0,unproven:1});
  assert.deepEqual(inspectArchivedStoppedSends(f.root,{...f.checks,taskProcessAbsent:()=>false}),{proven:0,unproven:1});
  f.put('logs/dispatch-workers/'+f.token+'.log','new activity');
  assert.deepEqual(inspectArchivedStoppedSends(f.root,f.checks),{proven:0,unproven:1});
});
test('missing authorization or changed identity cannot admit a send',t=>{
  const f=fixture(t);f.archive.authorization.source='UNKNOWN';f.put(f.archivePath,f.archive);
  assert.deepEqual(inspectArchivedStoppedSends(f.root,f.checks),{proven:0,unproven:1});
});
test('a compatibility pointer must match its scoped binding and exact archive',t=>{
  const f=fixture(t), store=require('../../src/core/cursor-wake-binding-store.js');
  const archive={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_id:'TEST-TASK',
    task_token:f.token,workspace:'workspace',delivery_outcome:'UNKNOWN',no_retry:true,archived_at:'2026-01-01T00:00:00Z'};
  const binding={state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',task_id:'TEST-TASK',task_token:f.token,
    expected_workspace:'workspace',phase:'PlanReady',no_retry:true,operator_archived_at:archive.archived_at,
    operator_archive_sha256:store.bindingDigest(archive)};
  f.put('state/cursor-wake-binding-archives/'+f.token+'.json',archive);
  f.put('state/cursor-wake-binding.json',binding);
  f.put('state/cursor-wake-bindings/'+f.token+'.json',{schema_version:1,scope_version:1,
    record_kind:'BINDING_SNAPSHOT',task_id:'TEST-TASK',task_token:f.token,phase:'PlanReady',workspace:'workspace',binding});
  assert.equal(verifyArchivedCompatibilityPointer(f.root),true);
  f.put('state/cursor-wake-binding.json',{...binding,state:'ARMED'});
  assert.equal(verifyArchivedCompatibilityPointer(f.root),false);
  f.put('state/cursor-wake-binding.json',binding);
  f.put('state/cursor-wake-binding-archives/'+f.token+'.json',{...archive,no_retry:false});
  assert.equal(verifyArchivedCompatibilityPointer(f.root),false);
});
test('CHILD_EXITED_WITHOUT_RECEIPT is verified separately from RUNNER_RUNNING and rejects missing archive, tamper, or live binding/process',t=>{
  const f=fixture(t);
  const token='CHILD_EXIT_TOKEN_1415', taskId='DOT-CHILD-1415';
  const sources={
    task:f.put('tasks/'+token+'.json',{task_token:token,task_id:taskId}),
    dispatch_intent:f.put('state/dispatch-auto/'+token+'.json',{task_token:token,task_id:taskId,status:'SEND_INTENT_NO_AUTO_RETRY'}),
    runtime:f.put('state/dispatch-auto-runtime/'+token+'.json',{task_token:token,task_id:taskId,status:'CHILD_EXITED_WITHOUT_RECEIPT',no_retry:true,runner_pid:777,supervisor_pid:888}),
    worker_log:f.put('logs/dispatch-workers/'+token+'.log',''),
    dispatch_receipt:{present:false}
  };
  const archive={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_token:token,task_id:taskId,
    workspace:'ws',delivery_outcome:'UNKNOWN',no_retry:true,archived_at:'2026-12-28T00:00:00.000Z',
    authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
    operator_observation:{status:'USER_CONFIRMED_STOPPED'},
    source_snapshot:{conversation_bound:false,generation_bound:false,occupancy:{matching_task_process_count:0},sources}};
  const archivePath='state/cursor-wake-binding-archives/'+token+'.json';
  f.put(archivePath,archive);
  const runtimeBefore=fs.readFileSync(path.join(f.root,'state/dispatch-auto-runtime/'+token+'.json'),'utf8');

  // Existing RUNNER_RUNNING accounting remains unchanged.
  assert.deepEqual(inspectArchivedStoppedSends(f.root,f.checks),{proven:1,unproven:0});
  const ok=inspectArchivedChildExits(f.root,f.checks);
  assert.equal(ok.proven,1);
  assert.equal(ok.unproven,0);
  assert.equal(ok.items[0].status,'PROVEN');
  assert.equal(fs.readFileSync(path.join(f.root,'state/dispatch-auto-runtime/'+token+'.json'),'utf8'),runtimeBefore);
  assert.equal(fs.existsSync(path.join(f.root,'events')),false);

  // Live process or task process fails closed.
  assert.equal(inspectArchivedChildExits(f.root,{...f.checks,signalAbsent:()=>false}).items[0].reason,'PROCESS_LIVE_OR_UNKNOWN');
  assert.equal(inspectArchivedChildExits(f.root,{...f.checks,taskProcessAbsent:()=>false}).items[0].reason,'TASK_PROCESS_PRESENT');

  // Live binding fails closed.
  f.put('state/cursor-wake-binding.json',{state:'ARMED',task_id:taskId,task_token:token,expected_workspace:'ws',phase:'PlanReady',no_retry:true});
  assert.equal(inspectArchivedChildExits(f.root,f.checks).items[0].reason,'LIVE_BINDING_PRESENT');
  fs.rmSync(path.join(f.root,'state/cursor-wake-binding.json'));

  // Hash tamper fails closed.
  f.put('logs/dispatch-workers/'+token+'.log','tampered');
  assert.equal(inspectArchivedChildExits(f.root,f.checks).items[0].reason,'HASH_MISMATCH');

  // Missing archive (0439-style) stays blocked.
  const missingToken='CHILD_EXIT_MISSING_0439';
  f.put('state/dispatch-auto/'+missingToken+'.json',{task_token:missingToken,task_id:'DOT-0439',status:'SEND_INTENT_NO_AUTO_RETRY'});
  f.put('state/dispatch-auto-runtime/'+missingToken+'.json',{task_token:missingToken,task_id:'DOT-0439',status:'CHILD_EXITED_WITHOUT_RECEIPT',no_retry:true,runner_pid:999});
  const missing=inspectArchivedChildExits(f.root,f.checks);
  assert.equal(missing.unproven,2);
  assert.equal(missing.items.find(x=>x.task_token===missingToken).reason,'MISSING_ARCHIVE');
  assert.equal(fs.existsSync(path.join(f.root,'events')),false);
});
