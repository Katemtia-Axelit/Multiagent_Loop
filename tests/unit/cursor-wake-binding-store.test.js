'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {activeBindingPath,taskBindingPath,readActiveBinding,readTaskBinding,
  writeActiveBinding,bindingDigest}=require('../../src/core/cursor-wake-binding-store.js');
const {consume}=require('../../src/watchers/cursor-hook-wake-consumer.js');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wake-binding-store-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return root;
}
function binding(taskId,token,workspace,phase='PlanReady'){
 return {schema_version:1,state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
  plan_token:'PLAN_'+token,phase,expected_workspace:workspace,expected_model:'claude-opus-5-5-xhigh-fast',
  codex_thread_id:'11111111-1111-4111-8111-111111111111',codex_thread_title:'Project Codex',
  plans_directory:path.join(workspace,'plans'),conversation_id:null,generation_id:null};
}

test('legacy active binding remains readable before task-scoped storage is enabled',(t)=>{
 const root=fixture(t),legacy=binding('DOT-LEGACY-TASK-20261220','DOT_LEGACY_TASK_20261220',path.join(root,'old'));
 fs.mkdirSync(path.dirname(activeBindingPath(root)),{recursive:true});
 fs.writeFileSync(activeBindingPath(root),JSON.stringify(legacy));
 assert.deepEqual(readActiveBinding(root),legacy);
});

test('settled prior binding is retained per task while one active scope advances',(t)=>{
 const root=fixture(t);
 const old=binding('DOT-OLD-TASK-20261220','DOT_OLD_TASK_20261220',path.join(root,'old'));
 const next=binding('DOT-NEW-TASK-20261220','DOT_NEW_TASK_20261220',path.join(root,'new'));
 fs.mkdirSync(path.dirname(activeBindingPath(root)),{recursive:true});
 fs.writeFileSync(activeBindingPath(root),JSON.stringify(old));
 const expected=bindingDigest(old);
 writeActiveBinding(root,next,{expectedActiveSha256:expected});

 assert.equal(readActiveBinding(root).task_token,next.task_token);
 assert.equal(readTaskBinding(root,old.task_token).task_id,old.task_id);
 assert.equal(readTaskBinding(root,next.task_token).task_id,next.task_id);
 assert.equal(JSON.parse(fs.readFileSync(taskBindingPath(root,old.task_token),'utf8')).record_kind,'BINDING_SNAPSHOT');
 assert.equal(readTaskBinding(root,old.task_token).expected_workspace,old.expected_workspace);
 assert.equal(readTaskBinding(root,old.task_token).conversation_id,old.conversation_id);
});

test('late event for the retained prior workspace cannot claim or wake through the new active scope',(t)=>{
 const root=fixture(t);
 const old=binding('DOT-OLD-TASK-20261220','DOT_OLD_TASK_20261220',path.join(root,'old'));
 old.conversation_id='22222222-2222-4222-8222-222222222222';
 const next=binding('DOT-NEW-TASK-20261220','DOT_NEW_TASK_20261220',path.join(root,'new'));
 next.conversation_id='33333333-3333-4333-8333-333333333333';
 fs.mkdirSync(path.dirname(activeBindingPath(root)),{recursive:true});
 fs.writeFileSync(activeBindingPath(root),JSON.stringify(old));
 writeActiveBinding(root,next,{expectedActiveSha256:bindingDigest(old)});
 let senderCalls=0;
 const result=consume({hook_event_name:'afterAgentResponse',
  conversation_id:old.conversation_id,generation_id:'44444444-4444-4444-8444-444444444444',
  model:old.expected_model,workspace_roots:[old.expected_workspace]},
  {dataRoot:root,runClaimFn:()=>{senderCalls++;return {status:'WAKE_CONFIRMED'}}});
 assert.equal(result.status,'EVENT_WORKSPACE_MISMATCH');
 assert.equal(senderCalls,0);
 assert.equal(readTaskBinding(root,old.task_token).task_id,old.task_id);
 assert.equal(readActiveBinding(root).task_token,next.task_token);
 assert.equal(fs.existsSync(path.join(root,'state','cursor-wake-event-claims')),false);
});

test('stale concurrent writer cannot replace the active workspace binding',(t)=>{
 const root=fixture(t);
 const old=binding('DOT-OLD-TASK-20261220','DOT_OLD_TASK_20261220',path.join(root,'old'));
 const first=binding('DOT-FIRST-TASK-20261220','DOT_FIRST_TASK_20261220',path.join(root,'first'));
 const second=binding('DOT-SECOND-TASK-20261220','DOT_SECOND_TASK_20261220',path.join(root,'second'));
 fs.mkdirSync(path.dirname(activeBindingPath(root)),{recursive:true});
 fs.writeFileSync(activeBindingPath(root),JSON.stringify(old));
 const expected=bindingDigest(old);
 writeActiveBinding(root,first,{expectedActiveSha256:expected});
 assert.throws(()=>writeActiveBinding(root,second,{expectedActiveSha256:expected}),
  /ACTIVE_WAKE_BINDING_CHANGED_NO_RETRY/);
 assert.equal(readActiveBinding(root).task_token,first.task_token);
});

test('active pointer fails closed when its task-scoped record is missing or mismatched',(t)=>{
 const root=fixture(t),active=binding('DOT-ACTIVE-TASK-20261220','DOT_ACTIVE_TASK_20261220',path.join(root,'active'));
 fs.mkdirSync(path.dirname(activeBindingPath(root)),{recursive:true});
 fs.writeFileSync(activeBindingPath(root),JSON.stringify({...active,binding_scope_version:1}));
 assert.throws(()=>readActiveBinding(root),/ACTIVE_WAKE_BINDING_SCOPE_MISMATCH/);
});

test('readers fail closed while the active pointer and task record are being rotated',(t)=>{
 const root=fixture(t),lock=activeBindingPath(root)+'.lock';
 fs.mkdirSync(path.dirname(lock),{recursive:true});fs.writeFileSync(lock,'writer');
 assert.throws(()=>readActiveBinding(root),/WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND/);
});
