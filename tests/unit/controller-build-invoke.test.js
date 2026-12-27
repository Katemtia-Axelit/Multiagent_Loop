'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {invokeBuildOnce,recordManualPlanReadyAck,recordRecipientWakeReceipt,armBuildWakeBinding,freezeBuildScope}=require('../../src/dispatch/controller-dispatch-task.js');
const scopeStore=require('../../src/transport/derived-build-scope-store.js');

const profile={model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true};
const task={task_id:'DOT-INFRA-36-BUILD-INVOKE-TEST-20261219-01',
 task_token:'DOT_INFRA_36_BUILD_INVOKE_TEST_20261219_01',
 plan_token:'PLAN_INFRA_36_BUILD_INVOKE_TEST_20261219_01',model_profile:profile};
const conversation='a1b2c3d4-1234-4234-8234-123456789abc';
const generation='b1b2c3d4-1234-4234-8234-123456789abc';
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-build-invoke-'));
 const workspace=path.join(root,'workspace'),plans=path.join(root,'plans');
 fs.mkdirSync(plans,{recursive:true});
 const planFile=path.join(plans,'task.plan.md');
 fs.writeFileSync(planFile,'TASK_ID: '+task.task_id+'\nTASK_TOKEN: '+task.task_token+
  '\nPLAN_TOKEN: '+task.plan_token+'\n');
 const planSha=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
 const binding={schema_version:1,state:'ARMED',no_retry:true,task_id:task.task_id,
  task_token:task.task_token,plan_token:task.plan_token,phase:'BuildComplete',
  expected_workspace:workspace,expected_model:'claude-opus-5-5-xhigh-fast',
  codex_thread_id:'e9f00000-0000-4000-8000-000000000001',plans_directory:plans,
  build_plan_file:planFile,build_plan_sha256:planSha,plan_ready_confirmation:'AUTOMATIC_WAKE_CONFIRMED',
  conversation_id:conversation,build_armed_from_generation:generation};
 fs.mkdirSync(path.join(root,'state'),{recursive:true});
 fs.writeFileSync(path.join(root,'state','cursor-wake-binding.json'),JSON.stringify(binding));
 const claimDir=path.join(root,'state','cursor-wake-event-claims');fs.mkdirSync(claimDir,{recursive:true});
 fs.writeFileSync(path.join(claimDir,'plan.json'),JSON.stringify({task_id:task.task_id,
  task_token:task.task_token,phase:'PlanReady',status:'WAKE_CONFIRMED',no_retry:true,
  receiver_exit_code:0,receiver_status:'UIA_WAKE_CONFIRMED',workspace,model:'claude-opus-5-5-xhigh-fast',conversation_id:conversation,
  generation_id:generation,event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,
   generation_id:generation,model:'claude-opus-5-5-xhigh-fast',workspace_roots:[workspace]}}));
 const e={mode:'Plan',workspace,model_profile:profile};
 const envelopeFile=path.join(root,'envelopes',task.task_token+'.json');
 fs.mkdirSync(path.dirname(envelopeFile),{recursive:true});
 const envelopeText=JSON.stringify(e,null,2)+'\n';fs.writeFileSync(envelopeFile,envelopeText);
 const envelopeSha=crypto.createHash('sha256').update(envelopeText).digest('hex').toUpperCase();
 const receiptFile=path.join(root,'dispatches',task.task_token+'.json');
 fs.mkdirSync(path.dirname(receiptFile),{recursive:true});
 fs.writeFileSync(receiptFile,JSON.stringify({task_id:task.task_id,task_token:task.task_token,
  status:'SUBMITTED',envelope_sha256:envelopeSha}));
 return {root,workspace,planFile,envelopeFile,receiptFile,m:{...task},e};
}
function makeDriver(f,behavior={}){
 return ()=>({
  async configureModelProfile(){behavior.composerModelProfiles=(behavior.composerModelProfiles||0)+1},
  async configurePlanBuildModelProfile(){behavior.planBuildModelProfiles=(behavior.planBuildModelProfiles||0)+1},
  async inspectPlanBuild(args){behavior.inspections=(behavior.inspections||[]).concat([args]);
   if(behavior.notReady)throw Error('fixture target unavailable');return {ready:true,clicked:false,
    conversation_id:args.conversationId,plan_name:path.basename(args.planFile),task_id:args.taskId,
    plan_tab_selected:!behavior.unselected||behavior.selected===true,
    requires_plan_selection:!!behavior.unselected&&behavior.selected!==true,
    build_model:behavior.build_model||require('../../src/core/cursor-model-profile.js').label(profile),
    activation_surface:behavior.activation_surface||'ORIGINAL_EDITOR_TOP_BUILD',
    input_dispatch:behavior.input_dispatch||'CDP_MOUSE_TRUSTED_POINTER',
    element_click_count:behavior.element_click_count??0,
    hit_evidence:behavior.hit_evidence||{candidate_count:1,unique_build_control:1,
     build_point:behavior.build_point||{x:20,y:20},candidate_hits:[]}}},
  async selectPlanBuildTab(args){behavior.selections=(behavior.selections||[]).concat([args]);
   const selection_changed=!!behavior.unselected&&!behavior.selected;behavior.selected=true;return {selected:true,selection_changed,conversation_id:args.conversationId,
    plan_name:path.basename(args.planFile)}},
  async invokePlanBuild(args){behavior.calls=(behavior.calls||[]).concat([args]);
   if(behavior.error)throw Error('fixture uncertain');
   return {clicked:true,conversation_id:args.conversationId,
    activation_surface:behavior.activation_surface||'ORIGINAL_EDITOR_TOP_BUILD',
    input_dispatch:behavior.input_dispatch||'CDP_MOUSE_TRUSTED_POINTER',
    element_click_count:behavior.element_click_count??0,
    generation_started:true,generation_id:behavior.generation_id||'c1b2c3d4-1234-4234-8234-123456789abc',
    conversation_id:args.conversationId,observed_at:new Date().toISOString(),
    source:'FIXTURE_GENERATION_START'}},
  async close(){behavior.closed=(behavior.closed||0)+1}
 });
}
async function run(){
 let passed=0;
 const test=async(name,fn)=>{const f=fixture();try{await fn(f);passed++;console.log('PASS '+name)}finally{fs.rmSync(f.root,{recursive:true,force:true})}};
 await test('single trusted pointer action has hit-tested point and durable intent persisted before invoke',async f=>{
  const behavior={};let seenPoint=null,intentBeforeInvoke=false;
  const factory=makeDriver(f,behavior);
  const wrapped=()=>{
   const driver=factory();
   const inspect=driver.inspectPlanBuild;
   driver.inspectPlanBuild=async args=>{
    const inspected=await inspect(args);
    assert.equal(inspected.clicked,false);
    seenPoint=inspected.hit_evidence?.build_point;
    assert.equal(seenPoint?.x,20);assert.equal(seenPoint?.y,20);
    intentBeforeInvoke=!fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json'));
    return inspected;
   };
   return driver;
  };
  const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,driverFactory:wrapped});
  assert.equal(out.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(behavior.calls.length,1);
  assert.equal(seenPoint.x,20);assert.equal(seenPoint.y,20);
  assert.equal(intentBeforeInvoke,true,'intent must be persisted before the single pointer action');
  const persisted=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')));
  assert.equal(persisted.activation_surface,'ORIGINAL_EDITOR_TOP_BUILD');
  assert.equal(persisted.input_dispatch,'CDP_MOUSE_TRUSTED_POINTER');
  assert.equal(persisted.element_click_count,0);
 });
 await test('reviewed derived scope arms and invokes once without changing the Plan evidence',async f=>{
  const {spawnSync}=require('node:child_process');
  fs.mkdirSync(path.join(f.workspace,'src','timer'),{recursive:true});
  fs.writeFileSync(path.join(f.workspace,'src','timer','start.js'),'old');
  const git=(...args)=>{const r=spawnSync('git',args,{cwd:f.workspace,encoding:'utf8',windowsHide:true});
   assert.equal(r.status,0,r.stderr);return r.stdout};
  git('init');git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','base');
  const policy={kind:'DERIVED_PLAN_V1',modules:['src/timer'],forbidden_paths:[]};
  f.m.build_scope_policy=policy;f.e.derived_build_scope=policy;
  const text=JSON.stringify(f.e,null,2)+'\n';fs.writeFileSync(f.envelopeFile,text);
  const dispatch=JSON.parse(fs.readFileSync(f.receiptFile));dispatch.envelope_sha256=scopeStore.hash(text);
  fs.writeFileSync(f.receiptFile,JSON.stringify(dispatch));
  const proposal={schema_version:1,files:[{path:'src/timer/start.js',intent:'MODIFY',owner:'timer',reason:'shared guard'}],
   interfaces:['start delegates to timer'],invariants:['one active timer']};
  fs.writeFileSync(f.planFile,'TASK_ID: '+task.task_id+'\nTASK_TOKEN: '+task.task_token+
   '\n```build-scope-proposal-v1\n'+JSON.stringify(proposal)+'\n```\nPLAN_TOKEN: '+task.plan_token+'\n');
  const planSha=scopeStore.hash(fs.readFileSync(f.planFile));
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile));binding.phase='PlanReady';
  binding.derived_scope_base=scopeStore.saveBase(f.root,task.task_token,f.workspace);
  fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile));
  Object.assign(claim,{receiver_ok:true,receiver_send_attempted:true,receiver_send_method:'UIA_INVOKE_NO_FOCUS',
   receiver_stages:['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']});
  fs.writeFileSync(claimFile,JSON.stringify(claim));
  const batch='TEST_DERIVED_BATCH_20261224';
  const write=(file,obj)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(obj))};
  const collection={task_token:task.task_token,collection_commit_transaction_id:'tx',envelope:{task_id:task.task_id},
   identity:{workspace:f.workspace,conversation_id:conversation,generation_id:generation},
   plan_artifact:{path:f.planFile,sha256:planSha},derived_scope_proposal_sha256:scopeStore.hash(JSON.stringify(proposal))};
  const collectionFile=path.join(f.root,'collections',task.task_token+'.json');write(collectionFile,collection);
  const digest=scopeStore.hash(fs.readFileSync(collectionFile));
  write(path.join(f.root,'state',task.task_token+'.json'),{collection_sha256:digest,collection_commit:{status:'COMMITTED',
   task_id:task.task_id,task_token:task.task_token,transaction_id:'tx',collection_sha256:digest}});
  write(path.join(f.root,'batch-ledgers',batch+'.json'),{batch_id:batch,status:'OPEN',tasks:[{task_id:task.task_id,task_token:task.task_token}]});
  const reviewFile=path.join(f.root,'reviews',task.task_token+'.json');
  write(reviewFile,{task_id:task.task_id,task_token:task.task_token,batch_id:batch,decision:'ACCEPTED',
   collection_path:collectionFile,collection_sha256:digest});
  const reviewSha=scopeStore.hash(fs.readFileSync(reviewFile));
  assert.throws(()=>armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace}),/ENOENT|FROZEN/);
  // A reviewed pre-send refusal can leave the active Plan binding without a
  // conversation. Its exact claim and controller receipt must supply it.
  binding.conversation_id=null;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  assert.throws(()=>freezeBuildScope(f.m,f.e,reviewSha,{root:f.root}),/DERIVED_SCOPE_BINDING_INVALID/);
  Object.assign(claim,{status:'TARGET_THREAD_OR_MODE_MISMATCH',receiver_status:'TARGET_THREAD_OR_MODE_MISMATCH',
   receiver_exit_code:4,receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'expected_generation_found','transcript_success_verified','plan_binding_verified','bound_generation_validated',
    'before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read']});
  fs.writeFileSync(claimFile,JSON.stringify(claim));
  const manualFile=path.join(f.root,'state','cursor-wake-manual-receipts',task.task_token+'.json');
  const manual={status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,task_id:task.task_id,
   task_token:task.task_token,conversation_id:conversation,generation_id:generation,
   codex_thread_id:binding.codex_thread_id,codex_review_turn_id:'c1b2c3d4-1234-4234-8234-123456789abc',
   workspace:path.resolve(f.workspace),model:claim.model,source:'CONTROLLER_VERIFIED_CODEX_REVIEW',
   auto_receiver_status:claim.status,auto_receiver_exit_code:4,plan_file:f.planFile,plan_sha256:planSha};
  write(manualFile,{...manual,codex_thread_id:'d1b2c3d4-1234-4234-8234-123456789abc'});
  assert.throws(()=>freezeBuildScope(f.m,f.e,reviewSha,{root:f.root}),/DERIVED_SCOPE_PLAN_HANDOFF_UNCONFIRMED/);
  write(manualFile,manual);
  freezeBuildScope(f.m,f.e,reviewSha,{root:f.root});
  assert.equal(armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace}).stage,'BUILD_WAKE_ARMED');
  const behavior={};const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,driverFactory:makeDriver(f,behavior)});
  assert.equal(behavior.calls.length,1);
  const intent=JSON.parse(fs.readFileSync(out.intent_file));
  assert.deepEqual(intent.build_write_scope,['src/timer/start.js']);
  assert.equal(intent.frozen_build_scope_sha256,scopeStore.hash(fs.readFileSync(scopeStore.frozenPath(f.root,task.task_token))));
  assert.equal(scopeStore.hash(fs.readFileSync(collectionFile)),digest);
 });
 await test('invokes one Build only after exact PlanReady binding and writes durable intent',async f=>{
  const behavior={};const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior),now:()=>new Date('2026-12-19T12:00:00.000Z')});
  assert.equal(out.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');assert.equal(out.build_event_pending,true);
  assert.equal(behavior.calls.length,1);assert.equal(behavior.closed,1);
  assert.equal(behavior.inspections.length,1);
  assert.equal(behavior.planBuildModelProfiles,1,'Build configures the Plan toolbar model profile');
  assert.equal(behavior.composerModelProfiles||0,0,'Build does not configure the composer model picker');
  assert.equal(behavior.calls[0].conversationId,conversation);
  assert.equal(behavior.calls[0].planFile,f.planFile);
  const intent=JSON.parse(fs.readFileSync(out.intent_file,'utf8'));
  assert.equal(intent.status,'BUILD_CLICK_SUBMITTED');assert.equal(intent.plan_generation_id,generation);
  assert.equal(intent.build_mutation,'READ_ONLY');assert.deepEqual(intent.build_write_scope,[]);
  assert.equal(intent.expected_build_model_label,'Claude Opus 5.5 1M Extra High Fast');
  assert.equal(intent.observed_build_model_label,intent.expected_build_model_label);
  assert.equal(intent.expected_model,'claude-opus-5-5-xhigh-fast');
  assert.equal(intent.outcome,'GENERATION_START_OBSERVED');
  assert.equal(intent.generation_evidence.generation_id,'c1b2c3d4-1234-4234-8234-123456789abc');
 });
 await test('a unique unselected exact Plan reaches the guarded single invocation',async f=>{
  const behavior={unselected:true};
  const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(out.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(behavior.inspections.length,1);
  assert.equal(behavior.inspections[0].conversationId,conversation);
  assert.equal(behavior.selections.length,1);
  assert.equal(behavior.calls.length,1);
  const intent=JSON.parse(fs.readFileSync(out.intent_file,'utf8'));
  assert.equal(intent.status,'BUILD_CLICK_SUBMITTED');
  assert.equal(intent.target_check.initial_plan_tab_selected,false);
  assert.equal(intent.target_check.plan_tab_selection.selected,true);
  assert.equal(intent.target_check.plan_tab_selected,true);
 });
 await test('same-session proven no-send claim is preserved while one successful PlanReady arms and invokes once',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile));binding.phase='PlanReady';
  fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const good=JSON.parse(fs.readFileSync(claimFile));
  good.receiver_ok=true;good.receiver_send_attempted=true;good.receiver_send_method='UIA_INVOKE_NO_FOCUS';
  good.receiver_stages=['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified'];
  good.binding={...binding};good.claimed_at='2026-12-23T12:14:55.976Z';
  fs.writeFileSync(claimFile,JSON.stringify(good));
  const old={...good,generation_id:'c1b2c3d4-1234-4234-8234-123456789abc',
   event:{...good.event,generation_id:'c1b2c3d4-1234-4234-8234-123456789abc'},
   status:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',receiver_status:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',
   receiver_exit_code:4,receiver_ok:false,receiver_send_attempted:null,receiver_send_method:null,
   receiver_stages:['session_binding_verified','expected_generation_found','transcript_success_verified',
    'plan_binding_verified','bound_generation_validated','target_thread_and_composer_verified',
    'draft_written','draft_readback_verified'],completed_at:'2026-12-23T12:14:43.535Z'};
  const oldFile=path.join(path.dirname(claimFile),'old.json');fs.writeFileSync(oldFile,JSON.stringify(old));
  const before=fs.readFileSync(oldFile,'utf8');
  const {selectPlanReadyClaims}=require('../../src/dispatch/controller-dispatch-task');
  const duplicate={...old,status:'DUPLICATE_NO_SEND',receiver_status:'DUPLICATE_NO_SEND',
   receiver_exit_code:0,receiver_ok:true,claimed_at:'2026-12-23T12:15:00.000Z',
   completed_at:'2026-12-23T12:15:01.000Z',
   receiver_stages:['session_binding_verified','expected_generation_found','transcript_success_verified',
    'plan_binding_verified','bound_generation_validated','target_sidebar_invoke_start',
    'target_sidebar_invoke_returned','target_selection_readback_complete']};
  const confirmed={...good,completed_at:'2026-12-23T12:14:57.000Z'};
  assert.equal(selectPlanReadyClaims([confirmed,duplicate],binding).claims[0],confirmed);
  for(const patch of [{receiver_send_attempted:true},{receiver_send_method:'UIA_INVOKE_NO_FOCUS'},
   {receiver_stages:[...duplicate.receiver_stages,'draft_written']},
   {claimed_at:'2026-12-23T12:14:56.000Z'},{model:'wrong-model'}])
   assert.throws(()=>selectPlanReadyClaims([confirmed,{...duplicate,...patch}],binding),/PLAN_READY_CLAIM_SELECTION/);
  for(const patch of [
   {receiver_send_attempted:true}, {receiver_status:'SEND_UNCERTAIN_NO_RETRY'},
   {conversation_id:'d1b2c3d4-1234-4234-8234-123456789abc'}, {model:'wrong-model'},
   {receiver_stages:[...old.receiver_stages,'uia_send_button_invoke_start']},
   {completed_at:'2026-12-23T12:15:59.000Z'},
   {binding:{...old.binding,plan_token:'WRONG_PLAN_TOKEN'}}]){
   fs.writeFileSync(oldFile,JSON.stringify({...old,...patch}));
   assert.throws(()=>armBuildWakeBinding(f.m,f.e,{root:f.root}),/PLAN_READY_CLAIM_SELECTION/);
   assert.equal(JSON.parse(fs.readFileSync(bindingFile)).phase,'PlanReady');
  }
  fs.writeFileSync(oldFile,JSON.stringify({...good,generation_id:old.generation_id,
   event:{...good.event,generation_id:old.generation_id}}));
  assert.throws(()=>armBuildWakeBinding(f.m,f.e,{root:f.root}),/PLAN_READY_CLAIM_SELECTION/);
  fs.writeFileSync(oldFile,before);
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root});assert.equal(armed.stage,'BUILD_WAKE_ARMED');
  const proof=JSON.parse(fs.readFileSync(bindingFile)).plan_ready_claim_selection;
  assert.equal(proof.excluded_claim_sha256.length,1);
  assert.equal(armBuildWakeBinding(f.m,f.e,{root:f.root}).stage,'BUILD_WAKE_ALREADY_ARMED');
  const behavior={};await invokeBuildOnce(f.m,f.e,{root:f.root,driverFactory:makeDriver(f,behavior)});
  assert.equal(behavior.calls.length,1);assert.equal(fs.readFileSync(oldFile,'utf8'),before);
  old.receiver_send_attempted=true;fs.writeFileSync(oldFile,JSON.stringify(old));
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,driverFactory:makeDriver(f,{})}),/PLAN_READY_CLAIM_SELECTION/);
 });
 await test('Build may use only the original task-bound phase write profile',async f=>{
  f.e.phase_write_profiles={plan:{mutation:'READ_ONLY',write_scope:[]},
   build:{mutation:'ALLOW',write_scope:['src/collect/controller-lifecycle-inspect.js']}};
  const canonical=JSON.stringify(f.e,null,2)+'\n';fs.writeFileSync(f.envelopeFile,canonical);
  const receipt=JSON.parse(fs.readFileSync(f.receiptFile,'utf8'));
  receipt.envelope_sha256=crypto.createHash('sha256').update(canonical).digest('hex').toUpperCase();
  fs.writeFileSync(f.receiptFile,JSON.stringify(receipt));
  const behavior={};const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  const intent=JSON.parse(fs.readFileSync(out.intent_file,'utf8'));
  assert.equal(intent.build_mutation,'ALLOW');
  assert.deepEqual(intent.build_write_scope,['src/collect/controller-lifecycle-inspect.js']);
  f.e.phase_write_profiles.build.write_scope.push('src/dispatch/controller-dispatch-task.js');
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,{})}),/BUILD_ENVELOPE_BINDING_MISMATCH_NO_RETRY/);
 });
 await test('reacquires only the bound page for a detached read without another click',async()=>{
  const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
  const driver=Object.create(PrimaryCursorCDPDriver.prototype);let reads=0,guards=0,selections=0;
  driver.cdpPageId='bound-page';driver.osGuard=()=>{guards++};
  driver.getPage=async()=>({evaluate:async()=>{reads++;throw Error('Attempted to use detached Frame')}});
  driver.browser={pages:async()=>['same-bound-page']};
  driver.selectTargetPage=async pages=>{assert.deepEqual(pages,['same-bound-page']);selections++;
   return {evaluate:async()=>{reads++;return {stop_generating_count:0,selected_conversation_ids:[],observed_at:new Date().toISOString()}}}};
  assert.equal(await driver.readBuildGenerationEvidence({conversationId:conversation}),null);
  assert.equal(reads,2);assert.equal(selections,1);assert.equal(guards,2);
 });
 await test('awaits generation evidence and preserves returned click if observation fails',async f=>{
  const behavior={};const base=makeDriver(f,behavior);let observed=false;
  const factory=()=>{const driver=base();delete driver.invokePlanBuild;
   driver.invokePlanBuild=async()=>({clicked:true,conversation_id:conversation,
    activation_surface:'ORIGINAL_EDITOR_TOP_BUILD',input_dispatch:'CDP_MOUSE_TRUSTED_POINTER',element_click_count:0});
   driver.readBuildGenerationMarker=async()=>{observed=true;await new Promise(r=>setTimeout(r,10));throw Error('detached frame')};
   return driver};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,driverFactory:factory}),/BUILD_CLICK_UNCERTAIN_NO_RETRY/);
  assert.equal(observed,true);
  const record=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')));
  assert.equal(record.click_evidence.clicked,true);assert.equal(record.error,'detached frame');
  assert.equal(record.no_retry,true);
 });
 await test('breadcrumb-only activation is refused before durable intent or any pointer',async f=>{
  const behavior={activation_surface:'PLAN_BREADCRUMB_BUILD'};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN/);
  assert.equal((behavior.calls||[]).length,0);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('no generation-start proof is recorded as one uncertain non-retryable intent',async f=>{
  const behavior={generation_unverified:true};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior),now:()=>new Date('2026-12-19T12:00:00.000Z'),
   buildGenerationEvidence:{generation_started:false}}),/BUILD_CLICK_UNCERTAIN_NO_RETRY/);
  assert.equal(behavior.calls.length,1);
  const p=path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json');
  const intent=JSON.parse(fs.readFileSync(p,'utf8'));
  assert.equal(intent.status,'BUILD_CLICK_UNCERTAIN_NO_RETRY');
  assert.equal(intent.outcome,'UNKNOWN_NO_GENERATION_START_PROOF');
  assert.equal(intent.no_retry,true);
  assert.equal(intent.generation_evidence.generation_started,false);
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,{})}),/BUILD_CLICK_ALREADY_CLAIMED_NO_RETRY/);
  assert.equal(behavior.calls.length,1);
 });
 await test('pre-click refusal persists exact identity and performs zero clicks',async f=>{
  const behavior={notReady:true};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/fixture target unavailable/);
  assert.equal((behavior.calls||[]).length,0);
  const p=path.join(f.root,'state','cursor-build-refusals',f.m.task_token+'.json');
  assert.equal(fs.existsSync(p),true);
  const refusal=JSON.parse(fs.readFileSync(p,'utf8'));
  assert.equal(refusal.record_kind,'PRE_CLICK_REFUSAL');
  assert.equal(refusal.status,'fixture target unavailable');
  assert.equal(refusal.no_retry,true);
  assert.equal(refusal.conversation_id,conversation);
  assert.equal(refusal.plan_sha256,crypto.createHash('sha256').update(fs.readFileSync(f.planFile)).digest('hex').toUpperCase());
  assert.equal(refusal.workspace,path.resolve(f.workspace));
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('existing or uncertain click intent cannot be replayed',async f=>{
  const dir=path.join(f.root,'state','cursor-build-invocations');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,f.m.task_token+'.json'),JSON.stringify({status:'BUILD_CLICK_UNCERTAIN_NO_RETRY'}));
  const behavior={};await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_CLICK_ALREADY_CLAIMED_NO_RETRY/);
  assert.equal((behavior.calls||[]).length,0);
 });
 await test('wrong session generation fails before intent and before the driver',async f=>{
  const binding=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-binding.json'),'utf8'));
  binding.conversation_id='c1b2c3d4-1234-4234-8234-123456789abc';
  fs.writeFileSync(path.join(f.root,'state','cursor-wake-binding.json'),JSON.stringify(binding));
  const behavior={};await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_PLAN_READY_EVENT_MISMATCH_NO_RETRY/);
  assert.equal((behavior.calls||[]).length,0);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('ambiguous Plan artifact fails before click',async f=>{
  fs.writeFileSync(path.join(path.dirname(f.planFile),'duplicate.plan.md'),fs.readFileSync(f.planFile));
  const behavior={};await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE/);
  assert.equal((behavior.calls||[]).length,0);
 });
 await test('changed Plan artifact fails against the reviewed Build binding',async f=>{
  const original=fs.readFileSync(f.planFile,'utf8');
  fs.writeFileSync(f.planFile,original.replace('TASK_TOKEN: '+f.m.task_token,
   'POST_REVIEW_CHANGE\nTASK_TOKEN: '+f.m.task_token));const behavior={};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_PLAN_ARTIFACT_CHANGED_NO_RETRY/);
  assert.equal((behavior.calls||[]).length,0);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('missing live Build control fails before durable click intent',async f=>{
  const behavior={notReady:true};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/fixture target unavailable/);
  assert.equal((behavior.calls||[]).length,0);assert.equal(behavior.closed,1);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('uncertain driver result is durable and prohibits a second click',async f=>{
  const behavior={error:true};await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_CLICK_UNCERTAIN_NO_RETRY/);
  assert.equal(behavior.calls.length,1);assert.equal(behavior.closed,1);
  const p=path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json');
  assert.equal(JSON.parse(fs.readFileSync(p,'utf8')).status,'BUILD_CLICK_UNCERTAIN_NO_RETRY');
  behavior.error=false;await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_CLICK_ALREADY_CLAIMED_NO_RETRY/);
  assert.equal(behavior.calls.length,1);
 });
 await test('manual PlanReady message is separately recorded without rewriting the failed auto claim',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;delete binding.build_plan_file;delete binding.build_plan_sha256;
  delete binding.plan_ready_confirmation;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
  claim.status='SEND_UNCERTAIN_NO_RETRY';claim.receiver_status='SEND_UNCERTAIN_NO_RETRY';
  claim.receiver_exit_code=5;claim.receiver_ok=false;fs.writeFileSync(claimFile,JSON.stringify(claim));
  const before=fs.readFileSync(claimFile,'utf8');
  const ack=recordManualPlanReadyAck(f.m,f.e,{root:f.root,workspace:f.workspace,
   conversationId:conversation,generationId:generation,now:()=>new Date('2026-12-19T12:00:00.000Z')});
  assert.equal(ack.stage,'MANUAL_PLAN_READY_ACKNOWLEDGED_NO_RETRY');
  assert.equal(fs.readFileSync(claimFile,'utf8'),before);
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace,
   now:()=>new Date('2026-12-19T12:01:00.000Z')});
  assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
  const behavior={};const built=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(built.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(JSON.parse(fs.readFileSync(claimFile,'utf8')).status,'SEND_UNCERTAIN_NO_RETRY');
  assert.equal(JSON.parse(fs.readFileSync(built.intent_file,'utf8')).plan_ready_confirmation,'MANUAL_USER_MESSAGE');
 });
 await test('controller-reviewed session-model mismatch receipt authorizes the exact reviewed Plan once',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;delete binding.build_plan_file;delete binding.build_plan_sha256;
  delete binding.plan_ready_confirmation;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
  claim.status='SESSION_MODEL_MISMATCH';claim.receiver_status='SESSION_MODEL_MISMATCH';
  claim.receiver_exit_code=2;claim.receiver_ok=false;claim.receiver_send_attempted=null;
  claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
  fs.writeFileSync(claimFile,JSON.stringify(claim));const before=fs.readFileSync(claimFile,'utf8');
  const turn='c1b2c3d4-1234-4234-8234-123456789abc';
  recordManualPlanReadyAck(f.m,f.e,{root:f.root,workspace:f.workspace,conversationId:conversation,
   generationId:generation,codexReviewTurnId:turn,controllerConfirmed:true});
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace});
  assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
  const behavior={};
  const built=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(built.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(behavior.calls.length,1);
  assert.equal(fs.readFileSync(claimFile,'utf8'),before);
  const intent=JSON.parse(fs.readFileSync(built.intent_file,'utf8'));
  assert.equal(intent.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
  assert.equal(intent.plan_generation_id,generation);
 });
 await test('controller-reviewed COMPOSER_NOT_EMPTY preserves unknown composer and allows only the exact reviewed Plan once',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;delete binding.build_plan_file;delete binding.build_plan_sha256;
  delete binding.plan_ready_confirmation;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
  claim.status='COMPOSER_NOT_EMPTY';claim.receiver_status='COMPOSER_NOT_EMPTY';
  claim.receiver_exit_code=4;claim.receiver_ok=false;claim.receiver_send_attempted=null;claim.receiver_send_method=null;
  claim.receiver_stages=['session_binding_verified','expected_generation_found','transcript_success_verified',
   'plan_binding_verified','bound_generation_validated','target_thread_idle_readback_complete',
   'target_thread_and_composer_verified','post_idle_composer_pattern_verified'];
  fs.writeFileSync(claimFile,JSON.stringify(claim));const before=fs.readFileSync(claimFile,'utf8');
  const turn='d1b2c3d4-1234-4234-8234-123456789abc';
  recordManualPlanReadyAck(f.m,f.e,{root:f.root,workspace:f.workspace,conversationId:conversation,
   generationId:generation,codexReviewTurnId:turn,controllerConfirmed:true,
   composerDisposition:'PRESERVE_UNINSPECTED'});
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace});
  assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
  const behavior={};const built=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(built.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');assert.equal(behavior.calls.length,1);
  assert.equal(fs.readFileSync(claimFile,'utf8'),before);
  const receipt=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',task.task_token+'.json'),'utf8'));
  assert.equal(receipt.composer_disposition,'PRESERVE_UNINSPECTED');
  assert.equal(Object.hasOwn(receipt,'composer_text'),false);
 });
 await test('controller review receipt from another thread cannot authorize Build after session-model mismatch',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;delete binding.build_plan_file;delete binding.build_plan_sha256;
  delete binding.plan_ready_confirmation;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
  claim.status='SESSION_MODEL_MISMATCH';claim.receiver_status='SESSION_MODEL_MISMATCH';
  claim.receiver_exit_code=2;claim.receiver_ok=false;claim.receiver_send_attempted=null;
  claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
  fs.writeFileSync(claimFile,JSON.stringify(claim));
  recordManualPlanReadyAck(f.m,f.e,{root:f.root,workspace:f.workspace,conversationId:conversation,
   generationId:generation,codexReviewTurnId:'c1b2c3d4-1234-4234-8234-123456789abc',controllerConfirmed:true});
  armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace});
  const receiptFile=path.join(f.root,'state','cursor-wake-manual-receipts',f.m.task_token+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.codex_thread_id='f9f00000-0000-4000-8000-000000000002';
  fs.writeFileSync(receiptFile,JSON.stringify(receipt));
  const behavior={};
  await assert.rejects(invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)}),/BUILD_PLAN_READY_EVENT_MISMATCH_NO_RETRY/);
  assert.equal((behavior.calls||[]).length,0);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')),false);
 });
 await test('recipient-thread PlanReady evidence permits one Build while preserving uncertain sender claim',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;delete binding.build_plan_file;delete binding.build_plan_sha256;
  delete binding.plan_ready_confirmation;fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const claimFile=path.join(f.root,'state','cursor-wake-event-claims','plan.json');
  const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
  claim.status='SEND_UNCERTAIN_NO_RETRY';claim.receiver_exit_code=5;claim.receiver_ok=false;
  claim.receiver_status='SEND_UNCERTAIN_NO_RETRY';claim.receiver_send_method='UIA_INVOKE_NO_FOCUS';
  claim.receiver_focus_was_changed=false;claim.claimed_at='2026-12-19T12:00:00.000Z';
  claim.completed_at='2026-12-19T12:03:00.000Z';fs.writeFileSync(claimFile,JSON.stringify(claim));
  const before=fs.readFileSync(claimFile,'utf8');
  recordRecipientWakeReceipt(f.m,f.e,{root:f.root,workspace:f.workspace,phase:'PlanReady',
   conversationId:claim.conversation_id,generationId:claim.generation_id,
   codexThreadId:binding.codex_thread_id,turnId:'c1b2c3d4-1234-4234-8234-123456789abc',
   userMessageId:'d1b2c3d4-1234-4234-8234-123456789abc',turnStartedAt:'2026-12-19T12:02:00.000Z',
   payloadVariant:'LITERAL_BACKSLASH_LINES'});
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace});
  assert.equal(armed.plan_ready_confirmation,'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN');
  const behavior={};const built=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(built.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');assert.equal(behavior.calls.length,1);
  assert.equal(fs.readFileSync(claimFile,'utf8'),before);
  assert.equal(JSON.parse(fs.readFileSync(built.intent_file,'utf8')).plan_ready_confirmation,
   'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN');
 });
 await test('confirmed post-intent generation is reported separately from UNKNOWN no-generation proof',async f=>{
  const behavior={};let intentBeforeInvoke=false;
  const traceRoot=fs.mkdtempSync(path.join(os.tmpdir(),'build-generation-trace-'));
  const traceDir=path.join(traceRoot,path.basename(f.workspace),conversation);
  fs.mkdirSync(traceDir,{recursive:true});
  const newGeneration='c1b2c3d4-1234-4234-8234-123456789abc';
  fs.writeFileSync(path.join(traceDir,'responses.jsonl'),JSON.stringify({
   hook_event_name:'afterAgentResponse',conversation_id:conversation,
   generation_id:newGeneration,workspace_root:f.workspace,
   timestamp:'2026-12-27T11:20:00.000Z'})+'\n');
  const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior),traceRoot,
   buildGenerationEvidence:{generation_started:true,generation_id:newGeneration,
    conversation_id:conversation,observed_at:'2026-12-27T11:20:00.000Z',
    source:'CURSOR_TRACEROOT_POST_INTENT_RESPONSE',generation_confirmed:true},
   now:()=>new Date('2026-12-27T11:19:00.000Z')});
  assert.equal(out.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(out.generation_confirmed,true);
  assert.equal(out.generation_id,newGeneration);
  assert.equal(out.activation_surface,'ORIGINAL_EDITOR_TOP_BUILD');
  assert.equal(out.no_retry,true);
  assert.equal(behavior.calls.length,1);
  const persisted=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')));
  assert.equal(persisted.status,'BUILD_CLICK_SUBMITTED');
  assert.equal(persisted.outcome,'GENERATION_START_OBSERVED');
  assert.equal(persisted.generation_evidence.generation_confirmed,true);
  assert.equal(persisted.generation_evidence.generation_id,newGeneration);
  const binding=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-binding.json')));
  assert.equal(binding.build_generation_confirmed,true);
  assert.equal(binding.build_generation_id,newGeneration);
  fs.rmSync(traceRoot,{recursive:true,force:true});
 });
 await test('a reviewed committed Plan supersedes an earlier quota-failed PlanReady generation without re-arming',async f=>{
  const bindingFile=path.join(f.root,'state','cursor-wake-binding.json');
  const binding=JSON.parse(fs.readFileSync(bindingFile));
  const earlierQuota='d1b2c3d4-1234-4234-8234-123456789abc';
  const claimDir=path.join(f.root,'state','cursor-wake-event-claims');
  fs.writeFileSync(path.join(claimDir,'quota.json'),JSON.stringify({task_id:task.task_id,
   task_token:task.task_token,phase:'PlanReady',status:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',no_retry:true,
   workspace:f.workspace,model:'claude-opus-5-5-xhigh-fast',conversation_id:conversation,
   generation_id:earlierQuota,receiver_exit_code:4,receiver_send_attempted:false,
   event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,
    generation_id:earlierQuota,model:'claude-opus-5-5-xhigh-fast',workspace_roots:[f.workspace]}}));
  // The original PlanReady snapshot may predate collection/review.
  binding.committed_plan_generation_id=earlierQuota;
  binding.earlier_failed_generation_ids=[earlierQuota];
  binding.generation_isolation='REVIEWED_COMMITTED_PLAN_SEPARATED_FROM_EARLIER_FAILURE';
  binding.plan_ready_confirmation='DOT_SYSTEM_EVENT_REVIEWED';
  fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const collectionFile=path.join(f.root,'collections',f.m.task_token+'.json');
  const stateFile=path.join(f.root,'state',f.m.task_token+'.json');
  const reviewFile=path.join(f.root,'reviews',f.m.task_token+'.json');
  const transcriptFile=path.join(f.root,'state','transcript.jsonl');
  const planSha=crypto.createHash('sha256').update(fs.readFileSync(f.planFile)).digest('hex').toUpperCase();
  fs.writeFileSync(transcriptFile,'{"type":"assistant"}\n');
  const collection={schema_version:1,task_token:f.m.task_token,envelope:{task_id:f.m.task_id,mode:'Plan'},
   dispatch:{status:'SUBMITTED',envelope_sha256:JSON.parse(fs.readFileSync(f.receiptFile)).envelope_sha256},
   identity:{conversation_id:conversation,generation_id:generation,workspace:f.workspace},
   response_evidence:{conversation_id:conversation,generation_id:generation,model:binding.expected_model},
   plan_artifact:{path:f.planFile,sha256:planSha,token_verified:true,mode:'Plan'},
   transcript:{path:transcriptFile,sha256:crypto.createHash('sha256').update(fs.readFileSync(transcriptFile)).digest('hex').toUpperCase()},
   collection_commit_transaction_id:'COMMIT_TXN_1'};
  const collectionBytes=Buffer.from(JSON.stringify(collection,null,2)+'\n');
  fs.mkdirSync(path.dirname(collectionFile),{recursive:true});
  fs.writeFileSync(collectionFile,collectionBytes);
  const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
  const digest=sha(collectionBytes);
  const commit={status:'COMMITTED',task_id:f.m.task_id,task_token:f.m.task_token,
   collection_sha256:digest,transaction_id:'COMMIT_TXN_1',conversation_id:conversation,generation_id:generation};
  fs.writeFileSync(stateFile,JSON.stringify({task_token:f.m.task_token,state:'CONTROLLER_READY',
   collection_sha256:digest,collection_commit:commit}));
  fs.mkdirSync(path.dirname(reviewFile),{recursive:true});
  fs.writeFileSync(reviewFile,JSON.stringify({task_id:f.m.task_id,task_token:f.m.task_token,
   decision:'ACCEPTED',collection_sha256:digest,collection_path:collectionFile}));
  fs.unlinkSync(path.join(claimDir,'plan.json'));
  const dispatchRecord=JSON.parse(fs.readFileSync(f.receiptFile,'utf8'));
  dispatchRecord.verified_mode='Plan';dispatchRecord.conversation_id=conversation;
  fs.writeFileSync(f.receiptFile,JSON.stringify(dispatchRecord,null,2)+'\n');
  await assert.rejects(()=>invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,{})}),/COMMITTED_PLAN_GENERATION_MISMATCH_NO_RETRY/);
  delete binding.committed_plan_generation_id;
  // A reviewed committed Plan can precede the conversation binding as well.
  binding.phase='PlanReady';binding.conversation_id=null;
  delete binding.build_armed_from_generation;
  fs.writeFileSync(bindingFile,JSON.stringify(binding));
  const armed=armBuildWakeBinding(f.m,f.e,{root:f.root,workspace:f.workspace});
  assert.equal(armed.stage,'BUILD_WAKE_ARMED');
  const behavior={};
  const out=await invokeBuildOnce(f.m,f.e,{root:f.root,workspace:f.workspace,
   driverFactory:makeDriver(f,behavior)});
  assert.equal(out.stage,'BUILD_CLICK_SUBMITTED_NO_RETRY');
  assert.equal(out.plan_generation_id,generation);
  assert.equal(behavior.calls.length,1);
  const persisted=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-build-invocations',f.m.task_token+'.json')));
  assert.equal(persisted.plan_generation_id,generation);
  assert.equal(persisted.plan_ready_confirmation,'DOT_SYSTEM_EVENT_REVIEWED');
 });
 console.log('RESULT: '+passed+' passed, 0 failed');
}
run().catch(error=>{console.error(error.stack||error);process.exitCode=1});
