'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), cp=require('node:child_process');
const {digest,decideStoppedWriter}=require('../../src/core/stopped-writer-recovery.js');
const evidence=require('../../src/core/stopped-writer-evidence.js');
const bindings=require('../../src/core/cursor-wake-binding-store.js');
const scope=require('../../src/transport/derived-build-scope-store.js');
const token='SYNTHETIC_UNBOUND_PLAN_0001', taskId='SYNTHETIC-TASK-0001';
const conversation='12345678-1234-4123-8123-123456789abc';
function fixture(run){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-unbound-plan-'));
  const root=path.join(dir,'data'), workspace=path.join(dir,'workspace');
  fs.mkdirSync(workspace);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:workspace,stdio:'pipe',encoding:'utf8'});
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v,null,2)+'\n');return digest(fs.readFileSync(f));};
  const file=d=>path.join(root,d,token+'.json');
  const lease={task_id:taskId,task_token:token,worker_id:'worker-one',controller_id:'controller-one',
    workspace_id:'workspace-one',workspace_path:workspace,lease_epoch:1,identity_sha256:'A'.repeat(64),
    workspace_write_owner:'worker-one',state:'UNKNOWN',no_retry:true,executor:'agy-cli'};
  const lock={task_token:token,worker_id:'worker-one',workspace_path:workspace,lease_epoch:1,owner:'dispatch-task-run'};
  try{
    git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
    const profile={model:'Gemini Helium',context:'default',reasoning:'High',fast:false};
    const env={task_id:taskId,task_token:token,workspace,worker_id:'worker-one',mode:'Plan',mutation:'READ_ONLY',
      executor:'agy-cli',model_profile:profile,phase_model_profiles:{plan:profile}};
    const envSha=put(file('envelopes'),env);put(file('tasks'),env);
    put(file('state'),{task_token:token,state:'NEEDS_CONTROLLER_DECISION'});
    const runtime={task_id:taskId,task_token:token,no_retry:true,status:'DECISION_REQUIRED',state:'NEEDS_CONTROLLER_DECISION',
      envelope_sha256:envSha,receipt_missing:true,runner_received_task_token:token,runner_receive_result:'ACCEPTED',
      runner_pid:123,supervisor_pid:456,runner_exit_code:2,runner_exited_at:'2026-12-31T00:00:01Z'};
    put(file('state/dispatch-auto-runtime'),runtime);
    put(file('state/dispatch-auto'),{task_id:taskId,task_token:token,status:'SEND_INTENT_NO_AUTO_RETRY',
      envelope_sha256:envSha,worker_id:'worker-one',controller_id:'controller-one',workspace_id:'workspace-one'});
    bindings.writeActiveBinding(root,{task_id:taskId,task_token:token,executor:'agy-cli',state:'ARMED',phase:'PlanReady',
      no_retry:true,expected_workspace:workspace,conversation_id:null,generation_id:null});
    const events=path.join(root,'state','agy-cli',token+'.plan.events.jsonl');
    const eventSha=put(events,[{type:'init',model:'gemini-helium-high',conversation_id:conversation},
      {type:'result',status:'SUCCESS',is_error:false,conversation_id:conversation}].map(JSON.stringify).join('\n')+'\n');
    const journal={executor:'agy-cli',mode:'Plan',phase:'plan',task_id:taskId,task_token:token,workspace,
      status:'FAILED_UNKNOWN_NO_RETRY',submission_state:'UNKNOWN',no_retry:true,error_code:'AGY_RESPONSE_TOKEN_MISMATCH',
      failure_category:'UNKNOWN_OUTCOME',exit_code:0,model_verified:true,requested_model:'gemini-helium-high',
      observed_model:'gemini-helium-high',local_invocation_id:'agy_inv_'+conversation,conversation_id:conversation,
      runner_pid:123,events_file:events,events_sha256:eventSha,events_truncated:false,events_dropped_count:0,
      baseline_head:scope.baseline(workspace).head};
    const jf=path.join(root,'state','agy-cli',token+'.plan.json');put(jf,journal);
    const inspect=(inventory=()=>({complete:true,matching_writers:0,ui_send_active:false}))=>
      evidence.inspectStoppedWriter(root,lease,lock,{workspaceScope:scope,processInventory:inventory});
    run({inspect,put,jf,journal,events,runtime,root,workspace,file});
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test('unbound AGY Plan may be fenced as UNKNOWN, never promoted to success',()=>fixture(({inspect})=>{
  const f=inspect();assert.equal(f.evidence_kind,'AGY_PLAN_IDENTITY_UNCONFIRMED');
  assert.equal(f.outcome,'UNKNOWN');assert.equal(f.external_action,'UNKNOWN');
  assert.equal(decideStoppedWriter({...f,lease:{...f.observed,state:'UNKNOWN',no_retry:true,
    workspace_write_owner:'worker-one'},lock:{task_token:token,worker_id:'worker-one',
    workspace_path:f.observed.workspace_path,lease_epoch:1,owner:'dispatch-task-run'},fence_verified:false}).release,false);
}));
for(const [name,mutate] of [
  ['wrong session',x=>x.put(x.jf,{...x.journal,conversation_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})],
  ['wrong model',x=>x.put(x.jf,{...x.journal,observed_model:'other'})],
  ['no runner exit',x=>x.put(x.file('state/dispatch-auto-runtime'),{...x.runtime,runner_exited_at:null})],
  ['changed event',x=>x.put(x.events,'{}\n')],
  ['build intent',x=>x.put(x.file('state/agy-build-invocations'),{})],
  ['dirty workspace',x=>x.put(path.join(x.workspace,'new.txt'),'unpreserved')]
]) test('unbound Plan rejects '+name,()=>fixture(x=>{mutate(x);assert.throws(()=>x.inspect());}));
