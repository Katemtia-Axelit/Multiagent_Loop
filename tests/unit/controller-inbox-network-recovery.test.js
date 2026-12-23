'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {networkRecoveryHandoff}=require('../../src/collect/controller-inbox.js');
const {writeActiveBinding}=require('../../src/core/cursor-wake-binding-store.js');

function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-network-recovery-'));
 const projectsRoot=path.join(root,'cursor-projects'),workspace=path.join(root,'workspace');
 const token='TEST_NETWORK_RESUME_TASK_0001',taskId='TEST-NETWORK-RESUME',conversation='00000000-0000-4000-8000-000000000091';
 fs.mkdirSync(workspace,{recursive:true});
 const transcript=path.join(projectsRoot,'encoded-project','agent-transcripts',conversation,conversation+'.jsonl');
 fs.mkdirSync(path.dirname(transcript),{recursive:true});
 const errorRow=JSON.stringify({type:'turn_ended',status:'error',error:'Connection failed repeatedly',private_message:'not logged'});
 fs.writeFileSync(transcript,errorRow+'\n','utf8');
 fs.mkdirSync(path.join(root,'state','controller-watchdog','transcript-errors'),{recursive:true});
 fs.writeFileSync(path.join(root,'state','controller-watchdog','transcript-errors',token+'.jsonl'),JSON.stringify({
  schema_version:1,event_id:'event-network-1',event_type:'CURSOR_TURN_ERROR_OBSERVED',task_id:taskId,task_token:token,
  conversation_id:conversation,phase:'BuildComplete',generation_id:null,source:'PINNED_CURSOR_AGENT_TRANSCRIPT_JSONL',
  line_offset_bytes:0,transcript_event_type:'turn_ended',transcript_status:'error',transcript_event_timestamp:null,
  observed_at:'2026-12-23T17:02:00.000Z',error_category:'NETWORK_TRANSPORT',
  error_code:'CURSOR_CONNECTION_FAILED_REPEATEDLY',task_outcome:'UNKNOWN',no_retry:true
 })+'\n','utf8');
 fs.mkdirSync(path.join(root,'state'),{recursive:true});
 fs.writeFileSync(path.join(root,'state',token+'.json'),JSON.stringify({task_token:token,state:'RUNNING'}));
 fs.mkdirSync(path.join(root,'tasks'),{recursive:true});
 fs.writeFileSync(path.join(root,'tasks',token+'.json'),JSON.stringify({task_token:token,task_id:taskId,workspace}));
 fs.mkdirSync(path.join(root,'dispatches'),{recursive:true});
 fs.writeFileSync(path.join(root,'dispatches',token+'.json'),JSON.stringify({task_token:token,task_id:taskId,status:'SUBMITTED',
  no_retry:true,workspace,conversation_id:conversation}));
 writeActiveBinding(root,{state:'ARMED',no_retry:true,task_id:taskId,task_token:token,expected_workspace:workspace,
  expected_model:'gemini-4-neon-high',phase:'BuildComplete',conversation_id:conversation,generation_id:null,
  task_started_utc:'2026-12-23T17:00:00.000Z'});
 return {root,projectsRoot,workspace,token,transcript,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}

test('network turn error is surfaced only for the exact active task and current unresolved turn',()=>{
 const f=fixture();
 try{
  const result=networkRecoveryHandoff(f.token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(result.code,'NETWORK_RESUME_REVIEW_REQUIRED');
  assert.equal(result.candidate,true);
  assert.equal(result.action,'VERIFY_CURRENT_SAME_SESSION_RESUME_ONLY');
  assert.equal(result.auto_resume,false);
  assert.equal(result.task_outcome,'UNKNOWN');
  assert.equal(result.no_retry,true);
  assert.equal(result.generation_id,null);
  assert.equal(JSON.stringify(result).includes('private_message'),false);
  fs.appendFileSync(f.transcript,JSON.stringify({type:'turn_started'})+'\n');
  const resumed=networkRecoveryHandoff(f.token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(resumed.code,'NETWORK_FAILURE_SUPERSEDED_BY_LATER_TURN');
  assert.equal(resumed.candidate,false);
  fs.writeFileSync(f.transcript,errorRowForTest()+'\n');
  fs.appendFileSync(f.transcript,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
  const resolved=networkRecoveryHandoff(f.token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(resolved.code,'NETWORK_FAILURE_SUPERSEDED_OR_UNCONFIRMED');
  assert.equal(resolved.candidate,false);
 }finally{f.cleanup()}
});

function errorRowForTest(){return JSON.stringify({type:'turn_ended',status:'error',error:'Connection failed repeatedly'})}

test('question, unknown identity and unrelated terminal state suppress recovery action',()=>{
 const f=fixture();
 try{
  const stateFile=path.join(f.root,'state',f.token+'.json');
  fs.writeFileSync(stateFile,JSON.stringify({task_token:f.token,state:'NEEDS_CONTROLLER_DECISION'}));
  const question=networkRecoveryHandoff(f.token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(question.code,'NETWORK_RECOVERY_SUPPRESSED_PENDING_QUESTION');
  assert.equal(question.candidate,false);
  fs.writeFileSync(stateFile,JSON.stringify({task_token:f.token,state:'RUNNING'}));
  const bindingFile=path.join(f.root,'state','cursor-wake-bindings',f.token+'.json');
  const record=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  record.binding.conversation_id='00000000-0000-4000-8000-000000000092';
  record.conversation_id=record.binding.conversation_id;
  fs.writeFileSync(bindingFile,JSON.stringify(record));
  const mismatch=networkRecoveryHandoff(f.token,{root:f.root,projectsRoot:f.projectsRoot});
  assert.equal(mismatch.code,'NETWORK_RECOVERY_IDENTITY_UNKNOWN');
  assert.equal(mismatch.candidate,false);
 }finally{f.cleanup()}
});

test('supported inbox CLI returns the same read-only recovery candidate',()=>{
 const f=fixture();
 try{
  const cli=path.join(__dirname,'../../src/collect/controller-inbox.js');
  const result=cp.spawnSync(process.execPath,[cli,'network-recovery','--token',f.token],{
   env:{...process.env,CONTROLLER_LOOP_ROOT:f.root,CONTROLLER_LOOP_PROJECTS_ROOT:f.projectsRoot},
   encoding:'utf8',timeout:5000,windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const value=JSON.parse(result.stdout);
  assert.equal(value.code,'NETWORK_RESUME_REVIEW_REQUIRED');
  assert.equal(value.conversation_id,'00000000-0000-4000-8000-000000000091');
  assert.equal(value.auto_resume,false);
 }finally{f.cleanup()}
});
