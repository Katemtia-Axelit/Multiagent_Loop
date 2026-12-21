'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const test=require('node:test');
const {questionHandoff}=require('../../src/collect/controller-inbox.js');
const {writeActiveBinding}=require('../../src/core/cursor-wake-binding-store.js');
const {messageFor}=require('../../src/transport/focus-free-transport.js');

const token='TEST_QUESTION_HANDOFF_20261221';
const conversation='00000000-0000-4000-8000-000000000121';
const generation='00000000-0000-4000-8000-000000000122';
const question={question:'Which local fixture layout should be used?',options:['A','B']};
function put(root,rel,value){const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;}
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-question-handoff-'));
 const projectsRoot=path.join(root,'cursor-projects');
 const workspace=path.join(root,'workspace','study-tool');
 const transcript=path.join(projectsRoot,'study-tool','agent-transcripts',conversation,conversation+'.jsonl');
 fs.mkdirSync(path.dirname(transcript),{recursive:true});
 fs.writeFileSync(transcript,JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'AskQuestion',input:question}]}})+'\n');
 const task={schema_version:1,task_id:'QUESTION-HANDOFF-TEST',task_token:token,workspace,batch_id:'BATCH_Q'};
 const receipt={schema_version:1,task_id:task.task_id,task_token:token,status:'SUBMITTED',workspace,
  conversation_id:conversation,generation_id:generation,no_retry:true};
 const detail={reason:'CURSOR_ASK_QUESTION',transcript_path:transcript,question};
 const state={schema_version:1,task_token:token,state:'NEEDS_CONTROLLER_DECISION',updated_at:'2026-12-21T22:00:00.000Z',detail};
 put(root,'tasks/'+token+'.json',task);put(root,'dispatches/'+token+'.json',receipt);put(root,'state/'+token+'.json',state);
 const binding={task_id:task.task_id,task_token:token,run_id:'RUN_Q',plan_token:'PLAN_QUESTION_HANDOFF_20261221',
  phase:'PlanReady',expected_workspace:workspace,expected_model:'test-model',conversation_id:conversation,
  generation_id:generation,codex_thread_id:'e9f00000-0000-4000-8000-000000000121',codex_thread_title:'test thread'};
 writeActiveBinding(root,binding);
 const event={schema_version:1,event_id:'EVENT_QUESTION_1',event_type:'TASK_NEEDS_CONTROLLER_DECISION',task_token:token,
  batch_id:'BATCH_Q',emitted_at:'2026-12-21T22:00:01.000Z',detail};put(root,'events/EVENT_QUESTION_1.json',event);
 return {root,projectsRoot,workspace,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}

test('returns only a task-bound question reference by default and exposes the question only on explicit local read',()=>{
 const f=fixture();try{
  const ref=questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(ref.ok,true);assert.equal(ref.code,'QUESTION_HANDOFF_AVAILABLE');
  assert.equal(ref.event_id,'EVENT_QUESTION_1');assert.equal(ref.original_codex_thread_id,'e9f00000-0000-4000-8000-000000000121');
  assert.equal(ref.question_included,false);assert.equal(JSON.stringify(ref).includes(question.question),false);
  const local=questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot,includeQuestion:true});
  assert.deepEqual(local.question,question);assert.equal(local.question_included,true);
 }finally{f.cleanup()}
});

test('fails closed on mismatched session binding or missing live question event',()=>{
 const f=fixture();try{
  const bad={task_id:'QUESTION-HANDOFF-TEST',task_token:token,run_id:'RUN_Q',plan_token:'PLAN_QUESTION_HANDOFF_20261221',
   phase:'PlanReady',expected_workspace:f.workspace,expected_model:'test-model',conversation_id:conversation,
   generation_id:'00000000-0000-4000-8000-000000000123',codex_thread_id:'e9f00000-0000-4000-8000-000000000121',
   codex_thread_title:'test thread'};
  writeActiveBinding(f.root,bad);
  assert.equal(questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot}).code,'TASK_SESSION_BINDING_UNVERIFIED');
  writeActiveBinding(f.root,{...bad,generation_id:generation});
  fs.rmSync(path.join(f.root,'events','EVENT_QUESTION_1.json'));
  assert.equal(questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot}).code,'QUESTION_EVENT_NOT_FOUND');
 }finally{f.cleanup()}
});

test('bridge notification points to the local read-only entry without embedding question text',()=>{
 const event={event_id:'EVENT_QUESTION_1',event_type:'TASK_NEEDS_CONTROLLER_DECISION',task_token:token,
  detail:{reason:'CURSOR_ASK_QUESTION',question}};
 const text=messageFor(event,'local-event.json');
 assert.match(text,/controller-inbox\.js question --token TEST_QUESTION_HANDOFF_20261221/);
 assert.match(text,/不表示原 Codex 已收到/);
 assert.equal(text.includes(question.question),false);
});

test('rejects an old same-question event and an answered transcript',()=>{
 const f=fixture();try{
  const eventFile=path.join(f.root,'events','EVENT_QUESTION_1.json');
  const event=JSON.parse(fs.readFileSync(eventFile,'utf8'));
  event.emitted_at='2026-12-21T21:59:59.000Z';fs.writeFileSync(eventFile,JSON.stringify(event));
  assert.equal(questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot}).code,'QUESTION_EVENT_NOT_FOUND');
  event.emitted_at='2026-12-21T22:00:01.000Z';fs.writeFileSync(eventFile,JSON.stringify(event));
  fs.appendFileSync(path.join(f.projectsRoot,'study-tool','agent-transcripts',conversation,conversation+'.jsonl'),
   JSON.stringify({role:'user',message:{content:[{type:'text',text:'answered'}]}})+'\n');
  assert.equal(questionHandoff(token,{root:f.root,projectsRoot:f.projectsRoot}).code,'QUESTION_NO_LONGER_CURRENT');
 }finally{f.cleanup()}
});
