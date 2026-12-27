'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),
 path=require('node:path'),crypto=require('node:crypto');
const {observedBuildDeviationEvidence}=require('../../src/dispatch/controller-dispatch-task.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'observed-build-')),traceRoot=path.join(root,'trace'),
  workspace=path.join(root,'workspace'),token='DOT_TEST_OBSERVED_BUILD_20261224',id='DOT-TEST-OBSERVED-BUILD',
  conv='11111111-1111-4111-8111-111111111111',pg='22222222-2222-4222-8222-222222222222',
  gen='33333333-3333-4333-8333-333333333333',pt='PLAN_TEST_OBSERVED_BUILD',
  planFile=path.join(root,'plan.md'),tx=path.join(root,'transcripts',conv,conv+'.jsonl');
 const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
 const original='---\nstatus: pending\n---\n'+id+'\n'+token+'\nPLAN_TOKEN: '+pt;
 const current=original.replace('status: pending','status: completed');put(planFile,current);
 const b={state:'ARMED',phase:'BuildComplete',no_retry:true,task_id:id,task_token:token,plan_token:pt,
  expected_workspace:workspace,conversation_id:conv,codex_thread_id:'44444444-4444-4444-8444-444444444444',
  build_armed_from_generation:pg,plan_expected_model:'plan-high',build_expected_model:'expected-high',
  build_plan_file:planFile,build_plan_sha256:sha(original)};
 const task={task_id:id,task_token:token,mode:'Plan',workspace,prompt:'original '+token};
 put(path.join(root,'tasks',token+'.json'),task);
 const coll={task_token:token,envelope:{task_id:id},identity:{conversation_id:conv,generation_id:pg,workspace},
  plan_artifact:{token_verified:true,path:planFile,sha256:sha(original)},collection_commit_transaction_id:'tx'};
 put(path.join(root,'collections',token+'.json'),coll);
 const digest=sha(JSON.stringify(coll));
 put(path.join(root,'state',token+'.json'),{task_token:token,state:'CONTROLLER_READY',collection_sha256:digest,
  collection_commit:{status:'COMMITTED',collection_sha256:digest,task_id:id,task_token:token,transaction_id:'tx'}});
 const inv={status:'BUILD_CLICK_SUBMITTED',no_retry:true,task_id:id,task_token:token,plan_token:pt,
  conversation_id:conv,workspace,plan_file:planFile,plan_sha256:sha(original),plan_generation_id:pg,
  expected_model:'expected-high',created_at:'2026-12-24T10:00:00.000Z',
  click_evidence:{clicked:true,task_id:id,conversation_id:conv,plan_tab_selected:true,plan_name:'plan.md'}};
 const invFile=path.join(root,'state','cursor-build-invocations',token+'.json');put(invFile,inv);
 put(path.join(root,'state','cursor-wake-event-claims','plan.json'),{task_id:id,task_token:token,phase:'PlanReady',
  workspace,status:'WAKE_CONFIRMED',receiver_exit_code:0,no_retry:true,conversation_id:conv,generation_id:pg,model:'plan-high',event:{hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:pg,model:'plan-high'}});
 const reply='Finished\nTASK_TOKEN: '+token;
 const response={hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,
  workspace_root:workspace,model:'other-high',timestamp:'2026-12-24T11:00:00.000Z',transcript_path:tx,text:reply};
 const rf=path.join(traceRoot,path.win32.basename(workspace),conv,'responses.jsonl');
 put(rf,JSON.stringify(response)+'\n');
 const message=(role,text)=>({role,message:{content:[{type:'text',text}]}});
 put(tx,[message('user',task.prompt),message('assistant',reply),{type:'turn_ended',status:'success'}].map(JSON.stringify).join('\n')+'\n');
 return {root,traceRoot,b,planFile,rf,response,tx,invFile,inv,put,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('review evidence preserves plan and recognizes only reversible todo status changes',()=>{
 const f=fixture();try{
  const p=observedBuildDeviationEvidence(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.root});
  assert.equal(p.proof.observed_model,'other-high');assert.equal(p.proof.plan_frontmatter_status_only,true);
  f.put(f.planFile,fs.readFileSync(f.planFile,'utf8')+' changed');
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.root}),/PLAN_CHANGED/);
 }finally{f.close()}
});
test('ambiguous response and unproven click fail closed',()=>{
 const f=fixture();try{
  f.put(f.rf,JSON.stringify(f.response)+'\n'+JSON.stringify(f.response)+'\n');
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.root}),/RESPONSE_NOT_UNIQUE/);
  f.put(f.rf,JSON.stringify(f.response)+'\n');f.inv.click_evidence.clicked=false;f.put(f.invFile,f.inv);
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.root}),/INVOCATION_INVALID/);
 }finally{f.close()}
});

test('settlement requires the bound controller review and preserves original evidence',()=>{
 const f=fixture();try{
  const {settleObservedBuild}=require('../../src/dispatch/controller-dispatch-task.js');
  const binding=path.join(f.root,'state','cursor-wake-binding.json');f.put(binding,f.b);
  const before=fs.readFileSync(f.planFile,'utf8');
  const opts={root:f.root,traceRoot:f.traceRoot,projectsRoot:f.root,threadId:f.b.codex_thread_id,
   turnId:'55555555-5555-4555-8555-555555555555',decision:'NEEDS_FOLLOWUP',controllerConfirmed:true};
  const task={task_id:f.b.task_id,task_token:f.b.task_token};
  assert.throws(()=>settleObservedBuild(task,{...opts,threadId:f.b.conversation_id}),/REVIEW_REQUIRED/);
  assert.throws(()=>settleObservedBuild(task,{...opts,controllerConfirmed:false}),/REVIEW_REQUIRED/);
  const result=settleObservedBuild(task,opts);
  assert.equal(result.stage,'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY');
  assert.equal(settleObservedBuild(task,opts).evidence_sha256,result.evidence_sha256);
  assert.equal(fs.readFileSync(f.planFile,'utf8'),before);
  assert.equal(fs.readFileSync(binding,'utf8'),JSON.stringify(f.b));
 }finally{f.close()}
});

test('prior gate accepts only verified reviewed settlement when wake claims are absent',()=>{
 const f=fixture();try{
  const {previousBindingSettled}=require('../../src/dispatch/controller-dispatch-task.js');
  fs.unlinkSync(path.join(f.root,'state','cursor-wake-event-claims','plan.json'));
  f.put(path.join(f.root,'state','cursor-wake-failure-settlements',f.b.task_token+'.BuildComplete.json'),
   {schema_version:1,status:'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',no_retry:true});
  assert.throws(()=>previousBindingSettled(f.root,f.b,undefined),/PRIOR_BUILD_FAILURE_REVIEW_REQUIRED/);
  assert.throws(()=>previousBindingSettled(f.root,f.b,f.b.task_token),/OBSERVED_BUILD_REVIEW_INVALID/);
 }finally{f.close()}
});

test('reviewed settlement with a retained claim still requires valid evidence',()=>{
 const f=fixture();try{
  const {previousBindingSettled}=require('../../src/dispatch/controller-dispatch-task.js');
  f.put(path.join(f.root,'state','cursor-wake-failure-settlements',f.b.task_token+'.BuildComplete.json'),
   {schema_version:1,status:'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',no_retry:true});
  assert.throws(()=>previousBindingSettled(f.root,f.b,f.b.task_token),/OBSERVED_BUILD_REVIEW_INVALID/);
 }finally{f.close()}
});

test('reviewed settlement with retained no-send claim never triggers a duplicate continuation',()=>{
 const f=fixture();try{
  const {settleObservedBuild,continuationDecision}=require('../../src/dispatch/controller-dispatch-task.js');
  const c=require('../../src/core/wake-continuation-contract.js');
  const binding=path.join(f.root,'state','cursor-wake-binding.json');f.put(binding,f.b);
  const opts={root:f.root,traceRoot:f.traceRoot,projectsRoot:f.root,threadId:f.b.codex_thread_id,
   turnId:'55555555-5555-4555-8555-555555555555',decision:'ACCEPTED',controllerConfirmed:true};
  const settled=settleObservedBuild({task_id:f.b.task_id,task_token:f.b.task_token},opts);
  const settlement=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-failure-settlements',
   f.b.task_token+'.BuildComplete.json')));
  assert.equal(settled.stage,'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY');
  const registered={...f.b,codex_wake_target_source:'REGISTERED_TASK_BINDING'};
  const claim={schema_version:1,status:'COMPOSER_NOT_EMPTY',no_retry:true,
   task_id:settlement.evidence.task_id,task_token:registered.task_token,phase:registered.phase,
   receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,receiver_send_attempted:false,
   receiver_stages:['post_idle_composer_pattern_verified'],binding:{...registered,task_id:settlement.evidence.task_id},
   event:{hook_event_name:'afterAgentResponse',conversation_id:f.b.conversation_id,
    generation_id:f.response.generation_id,model:'other-high'}};
  const cid=c.claimIdFor(claim);
  assert.ok(cid);
  const file=path.join(f.root,'state','cursor-wake-event-claims',cid+'.json');
  f.put(file,claim);
  const decision=continuationDecision({claim,claimFile:file,binding:{...registered,task_id:settlement.evidence.task_id},
   settlements:[settlement],responses:[],transcript:[]});
  assert.equal(decision.status,'CONTINUATION_SETTLED_NO_SEND');
  assert.equal(decision.settlement_excluded,true);
 }finally{f.close()}
});

test('unknown click delivery requires an exact independently terminal task and never asserts a click',()=>{
 const f=fixture();try{
  const intent={...f.inv,status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',outcome:'UNKNOWN_NO_RETRY',
   activation_surface:'ORIGINAL_EDITOR_TOP_BUILD',input_dispatch:'CDP_MOUSE_TRUSTED_POINTER',
   element_click_count:0,build_intent_at:f.inv.created_at};
  delete intent.click_evidence;
  f.put(f.invFile,intent);f.response.model=f.b.build_expected_model;
  f.put(f.rf,JSON.stringify(f.response)+'\n');
  const opts={traceRoot:f.traceRoot,projectsRoot:f.root};
  const proof=observedBuildDeviationEvidence(f.root,f.b,opts).proof;
  assert.equal(proof.kind,'OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY');
  assert.equal(proof.delivery_outcome,'UNKNOWN_NO_RETRY');
  assert.equal(proof.generation_id,f.response.generation_id);
  f.response.model='other-high';f.put(f.rf,JSON.stringify(f.response)+'\n');
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,opts),/RESPONSE_NOT_UNIQUE/);
  f.response.model=f.b.build_expected_model;f.put(f.rf,JSON.stringify(f.response)+'\n');
  intent.input_dispatch='DOM_CLICK';f.put(f.invFile,intent);
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,opts),/INVOCATION_INVALID/);
 }finally{f.close()}
});


test('confirmed Build wake coexists with Plan claim only for the exact independently terminal generation',()=>{
 const f=fixture();try{
  const intent={...f.inv,status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',outcome:'UNKNOWN_NO_RETRY',
   activation_surface:'ORIGINAL_EDITOR_TOP_BUILD',input_dispatch:'CDP_MOUSE_TRUSTED_POINTER',
   element_click_count:0,build_intent_at:f.inv.created_at,identity_sha256:'lease-sha',
   worker_id:'learning-worker',controller_id:f.b.codex_thread_id};
  delete intent.click_evidence;f.put(f.invFile,intent);
  f.response.model=f.b.build_expected_model;f.put(f.rf,JSON.stringify(f.response)+'\n');
  const claim={task_id:f.b.task_id,task_token:f.b.task_token,phase:'BuildComplete',
   status:'WAKE_CONFIRMED',receiver_exit_code:0,receiver_status:'UIA_WAKE_CONFIRMED',no_retry:true,
   conversation_id:f.b.conversation_id,generation_id:f.response.generation_id,workspace:f.b.expected_workspace,
   model:f.b.build_expected_model,identity_sha256:'lease-sha',worker_id:'learning-worker',
   controller_id:f.b.codex_thread_id,claimed_at:'2026-12-24T11:00:00.000Z',
   binding:{...f.b},event:{hook_event_name:'afterAgentResponse',conversation_id:f.b.conversation_id,
    generation_id:f.response.generation_id,model:f.b.build_expected_model}};
  const file=path.join(f.root,'state','cursor-wake-event-claims','build.json');f.put(file,claim);
  const opts={traceRoot:f.traceRoot,projectsRoot:f.root};
  const proof=observedBuildDeviationEvidence(f.root,f.b,opts).proof;
  assert.equal(proof.build_wake_status,'WAKE_CONFIRMED');assert.ok(proof.build_wake_claim_sha256);
  claim.generation_id='66666666-6666-4666-8666-666666666666';claim.event.generation_id=claim.generation_id;f.put(file,claim);
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,opts),/BUILD_CLAIM_GENERATION_MISMATCH/);
  claim.identity_sha256='other-lease';f.put(file,claim);
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,opts),/CLAIMS_CONFLICT/);
 }finally{f.close()}
});
