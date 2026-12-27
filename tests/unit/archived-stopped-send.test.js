'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const {inspectArchivedStoppedSends}=require('../../src/core/archived-stopped-send.js');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'archived-send-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const token='TEST_TASK', task='TEST-TASK';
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
