'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {writeActiveBinding}=require('../../src/core/cursor-wake-binding-store.js');

test('controller inbox surfaces exact native waiting state without question text',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-native-inbox-'));
 try{
  const token='TEST_NATIVE_INBOX_TASK_0001',taskId='TEST-NATIVE-INBOX',conversation='00000000-0000-4000-8000-000000000099';
  const workspace=path.join(root,'workspace');fs.mkdirSync(workspace,{recursive:true});
  const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value))};
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'DISPATCHED'});
  put(path.join(root,'tasks',token+'.json'),{task_token:token,task_id:taskId,workspace});
  put(path.join(root,'dispatches',token+'.json'),{task_token:token,task_id:taskId,status:'SUBMITTED',no_retry:true,
   workspace,conversation_id:conversation});
  writeActiveBinding(root,{state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
   expected_workspace:workspace,phase:'PlanReady',conversation_id:conversation,generation_id:null});
  put(path.join(root,'state','controller-watchdog','tracker.json'),{schema_version:1,items:{[token]:{
   native_interaction:{status:'WAITING_FOR_ANSWER',source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',
    observed_at:'2026-12-24T00:00:00.000Z',task_outcome:'UNKNOWN',no_retry:true,
    conversation_id:conversation,generation_id:null,event_id:'native-event-0001',resume_control_count:0}}}});
  const cli=path.join(__dirname,'../../src/collect/controller-inbox.js');
  const result=cp.spawnSync(process.execPath,[cli,'--token',token],{encoding:'utf8',timeout:20000,windowsHide:true,
   env:{...process.env,CONTROLLER_LOOP_ROOT:root}});
  assert.equal(result.status,0,result.error?.code||result.stderr);
  const output=JSON.parse(result.stdout),row=output.items[0];
  assert.equal(row.action,'INSPECT_NATIVE_QUESTION');
  assert.equal(row.question,null);
  assert.equal(row.native_interaction.conversation_id,conversation);
  assert.equal(row.native_interaction.generation_id,null);
  assert.equal(row.slot_continuation.read_only,true);
  assert.equal(row.slot_continuation.wake_sent,false);
  assert.equal(row.slot_continuation.no_retry,true);
  assert.equal(['SLOT_CONTINUATION_UNCERTAIN_NO_RETRY','SLOT_NO_TERMINAL_EVIDENCE'].includes(row.slot_continuation.status),true);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('controller inbox attaches read-only slot continuation to ready and dispatched rows without changing actions',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-slot-inbox-'));
 try{
  const token='TEST_SLOT_INBOX_TASK_0002',taskId='TEST-SLOT-INBOX',conversation='00000000-0000-4000-8000-000000000098';
  const workspace=path.join(root,'workspace');fs.mkdirSync(workspace,{recursive:true});
  const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value))};
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'CONTROLLER_READY'});
  put(path.join(root,'tasks',token+'.json'),{task_token:token,task_id:taskId,workspace});
  put(path.join(root,'dispatches',token+'.json'),{task_token:token,task_id:taskId,status:'SUBMITTED',no_retry:true,
   workspace,conversation_id:conversation});
  writeActiveBinding(root,{state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
   expected_workspace:workspace,phase:'BuildComplete',conversation_id:conversation,generation_id:null});
  const cli=path.join(__dirname,'../../src/collect/controller-inbox.js');
  const run=()=>cp.spawnSync(process.execPath,[cli,'--token',token],{encoding:'utf8',timeout:20000,windowsHide:true,
   env:{...process.env,CONTROLLER_LOOP_ROOT:root}});
  const first=run();
  assert.equal(first.status,0,first.error?.code||first.stderr);
  const row1=JSON.parse(first.stdout).items[0];
  assert.equal(row1.action,'REVIEW_RESULT');
  assert.equal(row1.slot_continuation.task_token,token);
  assert.equal(row1.slot_continuation.read_only,true);
  assert.equal(row1.slot_continuation.wake_sent,false);
  assert.equal(row1.slot_continuation.claim_created,false);
  assert.equal(row1.slot_continuation.slot_released,false);
  assert.equal(row1.slot_continuation.conversation_id,conversation);
  assert.equal(row1.native_interaction,null);
  // Running inbox must not write claims, leases or wake files.
  const stateBefore=fs.readdirSync(path.join(root,'state')).sort();
  const second=run();
  assert.equal(second.status,0,second.error?.code||second.stderr);
  const row2=JSON.parse(second.stdout).items[0];
  assert.equal(row2.action,'REVIEW_RESULT');
  assert.deepEqual(fs.readdirSync(path.join(root,'state')).sort(),stateBefore);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
