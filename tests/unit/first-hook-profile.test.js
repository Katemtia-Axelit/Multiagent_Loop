'use strict';
// All evidence, state and transport are isolated. This test never publishes or operates Cursor.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const first=require('../../src/core/first-hook-profile.js');
const {writeActiveBinding,readActiveBinding}=require('../../src/core/cursor-wake-binding-store.js');
const {reviewFirstHook}=require('../../src/dispatch/controller-dispatch-task.js');
const consumer=require('../../src/watchers/cursor-hook-wake-consumer.js');
const conv='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222',
 thread='33333333-3333-4333-8333-333333333333',turn='44444444-4444-4444-8444-444444444444';
const profile={model:'GPT-6.2 Astra',context:'272K',reasoning:'Max',fast:false};
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'first-hook-test-')),traceRoot=path.join(root,'trace'),
  workspace=path.join(root,'project'),plans=path.join(root,'plans'),token='TEST_FIRST_HOOK_1234',
  m={task_id:'DOT-INFRA-32-TEST-1234',task_token:token,plan_token:'PLAN_FIRST_HOOK_1234',model_profile:profile,mode:'Plan',
   first_hook_observation:['PlanReady']},started=new Date(Date.now()-10000).toISOString();
 const e={task_id:m.task_id,task_token:token,workspace,mode:'Plan',model_profile:profile,
  phase_model_profiles:{plan:profile,build:profile},prompt:'TASK_TOKEN: '+token+'\nTASK_ID: '+m.task_id+'\noriginal prompt'};
 const b={schema_version:1,state:'ARMED',no_retry:true,task_id:m.task_id,task_token:token,plan_token:m.plan_token,
  phase:'PlanReady',expected_model:first.PENDING,plan_expected_model:first.PENDING,expected_workspace:workspace,
  codex_thread_id:thread,codex_thread_title:'test',plans_directory:plans,conversation_id:null,
  task_started_utc:started,first_hook_pending:true,first_hook_profile_sha256:first.profileHash(profile)};
 const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v,null,2)+'\n')};
 fs.mkdirSync(plans,{recursive:true});fs.mkdirSync(workspace,{recursive:true});
 writeActiveBinding(root,b);
 const env=path.join(root,'envelopes',token+'.json');put(env,e);
 const journal=path.join(root,'journal.json');
 const picker=first.pickerProof(profile,{label:'GPT-6.2 Astra Max',context:'272K',reasoning:'Max',fast:false,verified:true},
  new Date(Date.now()-9000).toISOString());
 put(journal,{state:'CONFIRMED',task_token:token,task_id:m.task_id,requested_mode:'Plan',verified_mode:'Plan',
  prompt_hash:crypto.createHash('sha256').update(e.prompt).digest('hex'),
  workspace_sha256:crypto.createHash('sha256').update(path.resolve(workspace).toLowerCase()).digest('hex'),
  submit_intent_at:new Date(Date.now()-8000).toISOString(),first_hook_picker_proof:picker});
 put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_id:m.task_id,task_token:token,
  envelope_sha256:first.sha(fs.readFileSync(env)),transport_journal:journal});
 const tx=path.join(root,'transcripts',conv,conv+'.jsonl');
 put(tx,[{role:'user',message:{content:[{type:'text',text:e.prompt}]}},{type:'turn_ended',status:'success'}]
  .map(x=>JSON.stringify(x)).join('\n')+'\n');
 const event={hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,
  model:'gpt-6-2-astra-max',workspace_roots:[workspace],timestamp:new Date(Date.now()-1000).toISOString()};
 const responses=path.join(traceRoot,path.win32.basename(workspace),conv,'responses.jsonl');
 put(responses,{...event,text:'',transcript_path:tx} instanceof Array?'':JSON.stringify({...event,text:'',transcript_path:tx})+'\n');
 put(path.join(plans,'test.plan.md'),m.task_id+'\n'+token+'\nPLAN_TOKEN: '+m.plan_token+'\n');
 return {root,traceRoot,m,e,b,event,put,responses,tx,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('first-use capture never wakes; exact reviewed evidence binds the same event once',()=>{
 const f=fixture();try{
  const captured=consumer.consume(f.event,{dataRoot:f.root,firstHookNotify:false});
  assert.equal(captured.status,'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND');
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-event-claims')),false);
  const proof=first.reviewEvidence({...f,b:f.b,phase:'PlanReady',conversationId:conv,generationId:gen,inspectOnly:true});
  const candidateSha=first.sha(JSON.stringify(proof.candidate));let calls=0;
  const options={root:f.root,traceRoot:f.traceRoot,phase:'PlanReady',conversationId:conv,generationId:gen,
   threadId:thread,turnId:turn,candidateSha,controllerConfirmed:true,consumeFn:(ev)=>{
    calls++;assert.deepEqual(ev,f.event);return {status:'TEST_CONSUMER_ONLY'};}};
  assert.throws(()=>reviewFirstHook(f.m,f.e,{...options,threadId:conv}),/TARGET_MISMATCH/);
  assert.throws(()=>reviewFirstHook(f.m,f.e,{...options,candidateSha:'0'.repeat(64)}),/CANDIDATE_REVIEW_MISMATCH/);
  assert.equal(calls,0);
  const result=reviewFirstHook(f.m,f.e,options);
  assert.equal(result.replay_status,'TEST_CONSUMER_ONLY');assert.equal(calls,1);
  assert.equal(readActiveBinding(f.root).expected_model,f.event.model);
  assert.equal(first.approvedModel(f.root,profile),f.event.model);
  assert.throws(()=>reviewFirstHook(f.m,f.e,options));assert.equal(calls,1);
 }finally{f.cleanup()}
});
test('mismatched model, changed prompt, duplicate response and missing picker fail closed',()=>{
 const f=fixture();try{
  const capture=event=>first.capture(f.root,f.b,event);
  capture(f.event);
  const opts={...f,b:f.b,phase:'PlanReady',conversationId:conv,generationId:gen,inspectOnly:true};
  assert.equal(first.matchesProfileFamily(profile,'gpt-6-2-astra-medium'),false);
  assert.equal(first.matchesProfileFamily(profile,'gpt-6-2-sol-max'),false);
  assert.equal(first.matchesProfileFamily(profile,f.event.model),true);
  f.put(f.responses,JSON.stringify({...f.event,text:'',transcript_path:f.tx})+'\n'.repeat(1)+
   JSON.stringify({...f.event,text:'',transcript_path:f.tx})+'\n');
  assert.throws(()=>first.reviewEvidence(opts),/RESPONSE_NOT_UNIQUE/);
  assert.throws(()=>first.pickerProof(profile,{verified:true,label:'wrong'}),/PICKER_NOT_VERIFIED/);
 }finally{f.cleanup()}
});
test('observed-only profile requires actual context and fast evidence',()=>{
 const p={model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:false};
 const v={verified:true,label:'Claude Sonnet 5.6 Low',context:'picker',reasoning:'Low',fast:false};
 assert.throws(()=>first.pickerProof(p,v),/CONTEXT_UNVERIFIED/);
 assert.equal(first.pickerProof(p,{...v,observed_context:'300K',fast_evidence:'FAST_UNCHECKED'}).observed_context,'300K');
 assert.equal(first.matchesProfileFamily(p,'claude-sonnet-5-6-low'),true);
});

test('first Build observation binds the original click and preserves its pending intent',()=>{
 const f=fixture();try{
  const {bindingDigest}=require('../../src/core/cursor-wake-binding-store.js');
  const current=readActiveBinding(f.root),plan=path.join(f.b.plans_directory,'test.plan.md'),
   planHash=first.sha(fs.readFileSync(plan)),prior='55555555-5555-4555-8555-555555555555';
  f.m.first_hook_observation=['BuildComplete'];
  const b={...current,phase:'BuildComplete',conversation_id:conv,build_armed_from_generation:prior,
   build_plan_sha256:planHash,build_plan_file:plan};
  writeActiveBinding(f.root,b,{expectedActiveSha256:bindingDigest(current)});
  const picker=first.pickerProof(profile,{verified:true,label:'GPT-6.2 Astra Max',context:'272K',
   reasoning:'Max',fast:false},new Date(Date.now()-7000).toISOString());
  const inv={status:'BUILD_CLICK_SUBMITTED',no_retry:true,task_id:f.m.task_id,task_token:f.m.task_token,
   plan_token:f.m.plan_token,conversation_id:conv,plan_generation_id:prior,workspace:f.e.workspace,
   plan_file:plan,plan_sha256:planHash,expected_model:first.PENDING,
   first_hook_profile_sha256:first.profileHash(profile),first_hook_picker_proof:picker,
   created_at:new Date(Date.now()-5000).toISOString()};
  f.put(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json'),inv);
  f.put(f.tx,[{role:'user',message:{content:[{type:'text',text:f.e.prompt}]}},
   {type:'turn_ended',status:'success'},{role:'assistant',message:{content:[{type:'text',text:'done'}]}},
   {type:'turn_ended',status:'success'}].map(x=>JSON.stringify(x)).join('\n')+'\n');
  f.put(f.responses,JSON.stringify({...f.event,text:'done',transcript_path:f.tx})+'\n');
  assert.equal(consumer.consume(f.event,{dataRoot:f.root,firstHookNotify:false}).status,'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND');
  const proof=first.reviewEvidence({...f,b,phase:'BuildComplete',conversationId:conv,generationId:gen,inspectOnly:true});
  const result=reviewFirstHook(f.m,f.e,{root:f.root,traceRoot:f.traceRoot,phase:'BuildComplete',
   conversationId:conv,generationId:gen,threadId:thread,turnId:turn,controllerConfirmed:true,
   candidateSha:first.sha(JSON.stringify(proof.candidate)),consumeFn:()=>({status:'TEST_CONSUMER_ONLY'})});
  assert.equal(result.replay_status,'TEST_CONSUMER_ONLY');
  assert.equal(first.matchesInvocationModel(inv,f.event.model,f.root),true);
  assert.equal(first.matchesInvocationModel({...inv,task_token:'OTHER_TASK_1234'},f.event.model,f.root),false);
  assert.equal(first.matchesInvocationModel(inv,'gpt-6-2-astra-high',f.root),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json'))).expected_model,first.PENDING);
 }finally{f.cleanup()}
});

test('wrong family stays rejected and only a verified notice can be published',()=>{
 const f=fixture();try{
  const notice=require('../../src/dispatcher/first-hook-notice.js').notifyFirstHook;
  let publishes=0,ingests=0;
  const options={traceRoot:f.traceRoot,ingest:()=>{ingests++;return {ok:true}},
   publish:()=>{publishes++;return {ok:true,code:'TEST_NO_NETWORK',comment_id:123}}};
  assert.equal(notice(f.root,f.b,'PlanReady',conv,gen,options).code,'FIRST_HOOK_NOTICE_EVIDENCE_NOT_READY_NO_SEND');
  assert.equal(publishes,0);assert.equal(ingests,0);
  const wrong={...f.event,model:'gpt-6-2-sol-max'};
  f.put(f.responses,JSON.stringify({...wrong,text:'',transcript_path:f.tx})+'\n');
  first.capture(f.root,f.b,wrong);
  const p=first.reviewEvidence({...f,b:f.b,phase:'PlanReady',conversationId:conv,generationId:gen,inspectOnly:true});
  assert.equal(p.familyMatches,false);
  assert.equal(notice(f.root,f.b,'PlanReady',conv,gen,options).code,'TEST_NO_NETWORK');
  assert.equal(publishes,1);assert.equal(ingests,1);
  assert.throws(()=>reviewFirstHook(f.m,f.e,{root:f.root,traceRoot:f.traceRoot,phase:'PlanReady',
   conversationId:conv,generationId:gen,threadId:thread,turnId:turn,controllerConfirmed:true,
   candidateSha:first.sha(JSON.stringify(p.candidate)),consumeFn:()=>{throw Error('must not send')}}),
   /MODEL_FAMILY_OR_EFFORT_MISMATCH/);
  assert.equal(first.approvedModel(f.root,profile),null);
 }finally{f.cleanup()}
});

test('continuation requires the exact approved evidence and no existing wake claim',()=>{
 const f=fixture();try{
  first.capture(f.root,f.b,f.event);
  const p=first.reviewEvidence({...f,b:f.b,phase:'PlanReady',conversationId:conv,generationId:gen,inspectOnly:true});
  const common={root:f.root,traceRoot:f.traceRoot,phase:'PlanReady',conversationId:conv,generationId:gen,
   threadId:thread,turnId:turn,controllerConfirmed:true};
  reviewFirstHook(f.m,f.e,{...common,candidateSha:first.sha(JSON.stringify(p.candidate)),
   consumeFn:()=>({status:'TEST_PRE_CLAIM_FAILURE'})});
  const {continueFirstHook}=require('../../src/dispatch/controller-dispatch-task.js');
  let calls=0;
  assert.throws(()=>continueFirstHook(f.m,f.e,{...common,turnId:conv}),/APPROVAL_MISMATCH/);
  const r=continueFirstHook(f.m,f.e,{...common,consumeFn:()=>{calls++;return {status:'TEST_NO_NETWORK'}}});
  assert.equal(r.replay_status,'TEST_NO_NETWORK');assert.equal(calls,1);
  assert.throws(()=>continueFirstHook(f.m,f.e,{...common,consumeFn:()=>{calls++;}}),/RECOVERY_ALREADY_CLAIMED/);
  assert.equal(calls,1);
 }finally{f.cleanup()}
});

test('review hands the original event to the real claim gate without a UI or network sender',()=>{
 const f=fixture();try{
  first.capture(f.root,f.b,f.event);
  const p=first.reviewEvidence({...f,b:f.b,phase:'PlanReady',conversationId:conv,generationId:gen,inspectOnly:true});
  let receiverCalls=0;
  const result=reviewFirstHook(f.m,f.e,{root:f.root,traceRoot:f.traceRoot,phase:'PlanReady',
   conversationId:conv,generationId:gen,threadId:thread,turnId:turn,controllerConfirmed:true,
   candidateSha:first.sha(JSON.stringify(p.candidate)),consumeFn:(event,opts)=>consumer.consume(event,{...opts,
    firstHookNotify:false,runClaimFn:()=>{receiverCalls++;return {status:'TEST_RECEIVER_NO_SEND'}}})});
  assert.equal(result.replay_status,'TEST_RECEIVER_NO_SEND');assert.equal(receiverCalls,1);
  const {continueFirstHook}=require('../../src/dispatch/controller-dispatch-task.js');
  assert.throws(()=>continueFirstHook(f.m,f.e,{root:f.root,traceRoot:f.traceRoot,phase:'PlanReady',
   conversationId:conv,generationId:gen,threadId:thread,turnId:turn,controllerConfirmed:true,
   consumeFn:()=>{receiverCalls++;}}),/CLAIM_EXISTS_NO_RETRY/);
  assert.equal(receiverCalls,1);
 }finally{f.cleanup()}
});
test('two task-bound generations remain ambiguous',()=>{
 const f=fixture();try{
  const other={...f.event,generation_id:'66666666-6666-4666-8666-666666666666'};
  first.capture(f.root,f.b,f.event);first.capture(f.root,f.b,other);
  fs.appendFileSync(f.responses,JSON.stringify({...other,text:'',transcript_path:f.tx})+'\n');
  assert.throws(()=>first.reviewEvidence({...f,b:f.b,phase:'PlanReady',conversationId:conv,
   generationId:gen,inspectOnly:true}),/MULTIPLE_TASK_EVENTS/);
 }finally{f.cleanup()}
});

test('approvedModel requires controller-reviewed identity and target, unapproved E3 stays pending',()=>{
 const f=fixture();try{
  const reviewed={status:'CONTROLLER_REVIEWED_FIRST_HOOK',model:f.event.model,
   profile_sha256:first.profileHash(profile),review_turn_id:turn,codex_thread_id:thread,
   conversation_id:conv,generation_id:gen,evidence_sha256:'A'.repeat(64),observed_context:'272K'};
  f.put(first.mappingFile(f.root,profile),reviewed);
  const e3={model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:false};
  assert.equal(first.approvedModel(f.root,profile,{codexThreadId:thread}),f.event.model);
  assert.throws(()=>first.approvedModel(f.root,profile,{codexThreadId:conv}),/MAPPING_TARGET_MISMATCH/);
  assert.equal(first.approvedModel(f.root,e3),null);
  assert.equal(first.verifyApprovedPicker(f.root,e3,{observed_context:'300K'}).observed_context,'300K');
  f.put(first.mappingFile(f.root,e3),{...reviewed,model:'claude-sonnet-5-6-low',
   profile_sha256:first.profileHash(e3),status:'CONTROLLER_REVIEWED_FIRST_HOOK',observed_context:'300K'});
  assert.equal(first.approvedModel(f.root,e3,{codexThreadId:thread}),'claude-sonnet-5-6-low');
  f.put(first.mappingFile(f.root,profile),{...reviewed,status:'UNREVIEWED_OBSERVATION'});
  assert.throws(()=>first.approvedModel(f.root,profile),/FIRST_HOOK_MAPPING_INVALID/);
 }finally{f.cleanup()}
});
test('model lookup reuses the exact reviewed profile across controllers without granting target approval',()=>{
 const f=fixture();try{
  const {hookFor}=require('../../src/dispatch/controller-dispatch-task.js');
  const p={model:'Claude Opus 5.6',context:'picker',reasoning:'High',fast:false};
  const reviewed={status:'CONTROLLER_REVIEWED_FIRST_HOOK',model:'claude-opus-5-6-high',
   profile_sha256:first.profileHash(p),review_turn_id:turn,codex_thread_id:thread,
   conversation_id:conv,generation_id:gen,evidence_sha256:'A'.repeat(64),observed_context:'300K'};
  f.put(first.mappingFile(f.root,p),reviewed);
  for(const id of [thread,conv]){
   assert.equal(hookFor({model_profile:p,codex_thread_id:id},'PlanReady',f.root),'claude-opus-5-6-high');
   assert.equal(hookFor({model_profile:p,codex_thread_id:id},'BuildComplete',f.root),'claude-opus-5-6-high');
  }
  assert.throws(()=>first.approvedModel(f.root,p,{codexThreadId:conv}),/MAPPING_TARGET_MISMATCH/);
  const sonnet={model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:false};
  assert.equal(first.approvedModel(f.root,sonnet),null);
  assert.equal(hookFor({model_profile:sonnet,first_hook_observation:['PlanReady']},'PlanReady',f.root,true),'claude-sonnet-5-6-low');
  const other={model:'GPT-6.2 Sol',context:'272K',reasoning:'Medium',fast:false};
  assert.equal(first.approvedModel(f.root,other),null);
  assert.equal(hookFor({model_profile:other,first_hook_observation:['PlanReady']},'PlanReady',f.root,true),first.PENDING);
 }finally{f.cleanup()}
});