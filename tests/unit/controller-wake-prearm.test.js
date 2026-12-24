'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {CODE_ROOT}=require('../../src/core/paths.js');
const batchSupervisor=require('../../src/batch/batch-supervisor.js');
const {createDispatchReceiptEvidence}=require('../../src/transport/dispatch-receipt-evidence.js');
const {readTaskBinding}=require('../../src/core/cursor-wake-binding-store.js');
const {preparePlanWakeBinding,armBuildWakeBinding,recordRecipientWakeReceipt,recordManualPlanReadyAck,inspectFailedBuild,
 settleFailedBuild,inspectPreSubmitFailure,settlePreSubmitFailure,contract}=require('../../src/dispatch/controller-dispatch-task.js');

const profile={model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true};
const prior={schema_version:1,state:'ARMED',no_retry:true,
 task_id:'DOT-INFRA-36-UIA-READBACK-20261219-07',
 task_token:'DOT_INFRA_36_UIA_READBACK_20261219_07',
 plan_token:'PLAN_INFRA_36_UIA_READBACK_20261219_07',phase:'BuildComplete',
 expected_workspace:'',expected_model:'claude-opus-5-5-xhigh-fast',
 codex_thread_id:'e9f00000-0000-4000-8000-000000000001',
 codex_thread_title:'Multiagent Loop Infrastructure Codex',
 plans_directory:'C:\\cursor\\plans',
 conversation_id:'e9f00000-0000-4000-8000-000000000002',
 task_started_utc:'2026-12-18T20:46:30.253Z'};

function writeWakeHooks(workspace){
 const adapter=path.join(CODE_ROOT,'src','watchers','cursor-lifecycle-hook.js');
 const relative=path.relative(workspace,adapter).split(path.sep).join('/');
 const command=`node "${relative}"`;
 fs.writeFileSync(path.join(workspace,'.cursor','hooks.json'),JSON.stringify({version:1,hooks:{
  afterAgentResponse:[{command,timeout:900}],stop:[{command,timeout:900}],sessionEnd:[{command,timeout:900}]
 }}));
}

function fixture({hook=true,existingBinding=true,previousClaims=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-wake-prearm-'));
 const workspace=path.join(root,'workspace');
 fs.mkdirSync(path.join(workspace,'.cursor'),{recursive:true});
 if(hook){
  writeWakeHooks(workspace);
 }
 fs.mkdirSync(path.join(root,'state'),{recursive:true});
 const plansDirectory=path.join(root,'plans');fs.mkdirSync(plansDirectory,{recursive:true});
 const template={...prior,expected_workspace:workspace,plans_directory:plansDirectory};
 const bindingFile=path.join(root,'state','cursor-wake-binding.json');
 if(existingBinding)fs.writeFileSync(bindingFile,JSON.stringify(template));
 if(previousClaims){
  const dir=path.join(root,'state','cursor-wake-event-claims');fs.mkdirSync(dir,{recursive:true});
  const base={task_id:template.task_id,task_token:template.task_token,workspace,
   model:template.expected_model,conversation_id:template.conversation_id,
   status:'WAKE_CONFIRMED',no_retry:true,receiver_exit_code:0};
  fs.writeFileSync(path.join(dir,'prior-plan.json'),JSON.stringify({...base,phase:'PlanReady'}));
  fs.writeFileSync(path.join(dir,'prior-build.json'),JSON.stringify({...base,phase:'BuildComplete'}));
 }
 return {root,workspace,bindingFile,template};
}
function request(f,overrides={}){
 return {root:f.root,workspace:f.workspace,template:f.template,bindingFile:f.bindingFile,m:{task_id:'DOT-INFRA-36-PREARM-TEST-20261219-01',
   task_token:'DOT_INFRA_36_PREARM_TEST_20261219_01',
   plan_token:'PLAN_INFRA_36_PREARM_TEST_20261219_01',model_profile:profile},
  e:{mode:'Plan',workspace:f.workspace,model_profile:profile},
  options:{root:f.root,workspace:f.workspace,codeRoot:CODE_ROOT,
   now:()=>new Date('2026-12-19T12:00:00.000Z')},...overrides};
}
function call(f,overrides){const x=request(f,overrides);return preparePlanWakeBinding(x.m,x.e,x.options)}
function planReadyFixture(f){
 const x=request(f),binding={...f.template,task_id:x.m.task_id,task_token:x.m.task_token,
  plan_token:x.m.plan_token,phase:'PlanReady',conversation_id:null,
  expected_model:'claude-opus-5-5-xhigh-fast'};
 fs.writeFileSync(f.bindingFile,JSON.stringify(binding));
 fs.writeFileSync(path.join(f.template.plans_directory,'verified.plan.md'),
  'TASK_ID: '+x.m.task_id+'\nTASK_TOKEN: '+x.m.task_token+'\nPLAN_TOKEN: '+x.m.plan_token+'\n');
 const claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 fs.mkdirSync(claimDir,{recursive:true});
 const claim={task_id:x.m.task_id,task_token:x.m.task_token,phase:'PlanReady',status:'WAKE_CONFIRMED',no_retry:true,
  receiver_exit_code:0,receiver_status:'UIA_WAKE_CONFIRMED',conversation_id:'a1b2c3d4-1234-4234-8234-123456789abc',
  generation_id:'b1b2c3d4-1234-4234-8234-123456789abc',workspace:f.workspace,model:'claude-opus-5-5-xhigh-fast',
  event:{hook_event_name:'afterAgentResponse',conversation_id:'a1b2c3d4-1234-4234-8234-123456789abc',
   generation_id:'b1b2c3d4-1234-4234-8234-123456789abc',model:'claude-opus-5-5-xhigh-fast',
   workspace_roots:[cursorWorkspacePath(f.workspace)]}};
 const claimFile=path.join(claimDir,'plan-ready.json');
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 return {...x,binding,claim,claimFile};
}
function cursorWorkspacePath(value){
 const match=value.match(/^([a-z]):[\\/](.*)$/i);
 return match?'/'+match[1].toLowerCase()+':/'+match[2].replace(/[\\/]+/g,'/'):value;
}
function terminalBuildMismatchFixture(f,overrides={},workspace=f.workspace){
 const taskId='DOT-INFRA-32-E2E-1219-2116',taskToken='DOT_INFRA_ML32_E2E_1219_2116',
  planToken='DOT_INFRA_ML32_PLAN_1219_2116',batchId='DOT_INFRA_ML32_BATCH_1219_2116',
  conversation='8171cfd9-a2e3-4974-8501-a7e352aa6ac9',planGeneration='367d7b45-063e-4408-b932-ce2c088259f9',
  buildGeneration='1afb8def-6e7f-4f56-87ab-735ad2b3ccd6';
 const planFile=path.join(f.template.plans_directory,'ml32.plan.md');
 fs.writeFileSync(planFile,'TASK_ID: '+taskId+'\nTASK_TOKEN: '+taskToken+'\nPLAN_TOKEN: '+planToken+'\n');
 const planSha=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
 const binding={...f.template,expected_workspace:workspace,task_id:taskId,task_token:taskToken,plan_token:planToken,phase:'BuildComplete',
  expected_model:'gemini-4-neon-high',plan_expected_model:'claude-opus-5-5-xhigh-fast',
  build_expected_model:'gemini-4-neon-high',conversation_id:conversation,
  build_armed_from_generation:planGeneration,build_plan_file:planFile,build_plan_sha256:planSha};
 fs.writeFileSync(f.bindingFile,JSON.stringify(binding));
 const task={schema_version:1,task_id:taskId,task_token:taskToken,batch_id:batchId,mode:'Plan',workspace};
 fs.mkdirSync(path.join(f.root,'tasks'),{recursive:true});fs.writeFileSync(path.join(f.root,'tasks',taskToken+'.json'),JSON.stringify(task));
 const state={schema_version:1,task_token:taskToken,state:'CONTROLLER_READY',collection_sha256:null,
  collection_commit:{status:'COMMITTED',transaction_id:'tx-ml32',task_id:taskId,task_token:taskToken,
   batch_id:batchId,collection_path:'collections/'+taskToken+'.json',collection_sha256:null,
   conversation_id:conversation,generation_id:buildGeneration}};
 const collection={schema_version:1,task_token:taskToken,collection_commit_transaction_id:'tx-ml32',
  identity:{conversation_id:conversation,generation_id:buildGeneration,workspace:cursorWorkspacePath(workspace)},
  response_evidence:{conversation_id:conversation,generation_id:buildGeneration,workspace_root:cursorWorkspacePath(workspace),
   model:'claude-opus-5-5-xhigh-fast',final_response_text:'Verified terminal result.\nTASK_TOKEN: '+taskToken}};
 fs.mkdirSync(path.join(f.root,'collections'),{recursive:true});
 const collectionFile=path.join(f.root,'collections',taskToken+'.json');
 fs.writeFileSync(collectionFile,JSON.stringify(collection,null,2)+'\n');
 const collectionSha=crypto.createHash('sha256').update(fs.readFileSync(collectionFile)).digest('hex').toUpperCase();
 state.collection_sha256=collectionSha;state.collection_commit.collection_sha256=collectionSha;
 fs.mkdirSync(path.join(f.root,'state'),{recursive:true});fs.writeFileSync(path.join(f.root,'state',taskToken+'.json'),JSON.stringify(state));
 const invocation={schema_version:1,no_retry:true,task_id:taskId,task_token:taskToken,plan_token:planToken,
  expected_model:'gemini-4-neon-high',conversation_id:conversation,workspace,status:'BUILD_CLICK_SUBMITTED',
  plan_generation_id:planGeneration,plan_ready_confirmation:'AUTOMATIC_WAKE_CONFIRMED',
  plan_file:planFile,plan_sha256:planSha};
 fs.mkdirSync(path.join(f.root,'state','cursor-build-invocations'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'state','cursor-build-invocations',taskToken+'.json'),JSON.stringify(invocation));
 const claim={schema_version:1,task_id:taskId,task_token:taskToken,phase:'PlanReady',status:'WAKE_CONFIRMED',
  no_retry:true,receiver_exit_code:0,workspace,model:'claude-opus-5-5-xhigh-fast',
  conversation_id:conversation,generation_id:planGeneration,
  event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:planGeneration}};
 const claimsDir=path.join(f.root,'state','cursor-wake-event-claims');fs.mkdirSync(claimsDir,{recursive:true});
 fs.writeFileSync(path.join(claimsDir,taskToken+'.PlanReady.json'),JSON.stringify(claim));
 const row={sequence:1,task_token:taskToken,task_id:taskId,resolution:'COMPLETED_WITH_FOLLOWUP',
  resolution_note:'Terminal Build model mismatch; preserve and do not replay.'};
 const snapshot=[{task_token:taskToken,task_id:taskId,resolution:row.resolution,task_state:'CONTROLLER_READY',
  current_collection_sha256:collectionSha}];
 const ledger={schema_version:1,batch_id:batchId,status:'CLOSED',tasks:[row],closed_at:'2026-12-19T18:18:23.948Z',
  closure_snapshot:snapshot,closure_digest:crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').toUpperCase()};
 fs.mkdirSync(path.join(f.root,'batch-ledgers'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'batch-ledgers',batchId+'.json'),JSON.stringify(ledger));
 const result={binding,task,taskToken,planFile,planSha,collection,collectionSha,invocation,claim,ledger};
 for(const [key,value] of Object.entries(overrides)){
  if(key==='binding'){result.binding={...result.binding,...value};fs.writeFileSync(f.bindingFile,JSON.stringify(result.binding))}
  else if(key==='collection'){result.collection={...result.collection,...value};fs.writeFileSync(collectionFile,JSON.stringify(result.collection,null,2)+'\n');
   const newSha=crypto.createHash('sha256').update(fs.readFileSync(collectionFile)).digest('hex').toUpperCase();
   result.collectionSha=newSha;const updated=JSON.parse(fs.readFileSync(path.join(f.root,'state',taskToken+'.json'),'utf8'));
   updated.collection_sha256=newSha;updated.collection_commit.collection_sha256=newSha;
   fs.writeFileSync(path.join(f.root,'state',taskToken+'.json'),JSON.stringify(updated));
   result.ledger.closure_snapshot[0].current_collection_sha256=newSha;
   result.ledger.closure_digest=crypto.createHash('sha256').update(JSON.stringify(result.ledger.closure_snapshot)).digest('hex').toUpperCase();
   fs.writeFileSync(path.join(f.root,'batch-ledgers',batchId+'.json'),JSON.stringify(result.ledger));}
  else if(key==='invocation'){result.invocation={...result.invocation,...value};
   fs.writeFileSync(path.join(f.root,'state','cursor-build-invocations',taskToken+'.json'),JSON.stringify(result.invocation))}
  else if(key==='claim'){result.claim={...result.claim,...value};
   fs.writeFileSync(path.join(claimsDir,taskToken+'.PlanReady.json'),JSON.stringify(result.claim))}
 }
 return result;
}
function infrastructureSettledPlanFailure(f){
 const taskId='DOT-INFRA-RUNNER-SMOKE-20261219-01';
 const taskToken='DOT_INFRA_RUNNER_SMOKE_20261219_01';
 const planToken='PLAN_INFRA_RUNNER_SMOKE_20261219_01';
 const binding={...f.template,task_id:taskId,task_token:taskToken,plan_token:planToken,
  phase:'PlanReady',conversation_id:null};
 fs.writeFileSync(f.bindingFile,JSON.stringify(binding));
 fs.writeFileSync(path.join(f.template.plans_directory,'prior.plan.md'),
  'TASK_ID: '+taskId+'\nTASK_TOKEN: '+taskToken+'\nPLAN_TOKEN: '+planToken+'\n');
 const claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 fs.mkdirSync(claimDir,{recursive:true});
 fs.writeFileSync(path.join(claimDir,'prior-mismatch.json'),JSON.stringify({
  task_id:taskId,task_token:taskToken,phase:'PlanReady',status:'TARGET_THREAD_OR_MODE_MISMATCH',
  no_retry:true,receiver_exit_code:4,receiver_ok:false,receiver_send_method:null,
  receiver_focus_was_changed:null,workspace:f.workspace,model:binding.expected_model,
  conversation_id:'a1b2c3d4-1234-4234-8234-123456789abc',
  generation_id:'b1b2c3d4-1234-4234-8234-123456789abc',
  event:{hook_event_name:'afterAgentResponse',conversation_id:'a1b2c3d4-1234-4234-8234-123456789abc',
   generation_id:'b1b2c3d4-1234-4234-8234-123456789abc'},
  receiver_stages:['script_started','initial_control_tree_read'],
  receiver_diagnostics:{title_matches:true,mode_matches:false,composer_count:0}
 }));
 fs.writeFileSync(path.join(f.root,'state',taskToken+'.json'),JSON.stringify({task_token:taskToken,
  state:'DISPATCH_FAILED',detail:{failure_code:'PLANREADY_TARGET_THREAD_OR_MODE_MISMATCH'}}));
 const row={sequence:1,task_token:taskToken,task_id:taskId,resolution:'DISPATCH_BLOCKED_INFRASTRUCTURE',
  resolution_note:'PlanReady receiver exited before send; preserve as consumed.'};
 const snapshot=[{task_token:taskToken,task_id:taskId,resolution:row.resolution,
  resolution_note:row.resolution_note,task_state:'DISPATCH_FAILED',current_collection_sha256:null,
  review_decision:null,review_file_sha256:null,review_collection_sha256:null,collection_path:null,review_path:null}];
 const ledger={schema_version:1,batch_id:'DOT_INFRA_RUNNER_SMOKE_BATCH_20261219_01',status:'CLOSED',
  tasks:[row],closed_at:'2026-12-19T03:54:16.294Z',closure_snapshot:snapshot,
  closure_digest:crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').toUpperCase()};
 const batchDir=path.join(f.root,'batch-ledgers');fs.mkdirSync(batchDir,{recursive:true});
 fs.writeFileSync(path.join(batchDir,ledger.batch_id+'.json'),JSON.stringify(ledger));
 return {binding,taskToken};
}
function preSubmitModelEditFailure(f){
 const taskId='DOT-INFRA-38-RUNTIME-20261219-1852',taskToken='DOT_INFRA_38_RUNTIME_20261219_1852',
  planToken='PLAN_INFRA_38_RUNTIME_20261219_1852',batchId='DOT_INFRA_38_RUNTIME_BATCH_20261219_1852';
 const binding={...f.template,task_id:taskId,task_token:taskToken,plan_token:planToken,
  phase:'PlanReady',conversation_id:null,expected_model:'claude-opus-5-5-xhigh-fast',
  plan_expected_model:'claude-opus-5-5-xhigh-fast',build_expected_model:'gemini-4-neon-high',batch_id:batchId};
 fs.writeFileSync(f.bindingFile,JSON.stringify(binding));
 const task={schema_version:1,task_id:taskId,task_token:taskToken,batch_id:batchId,
  workspace:f.workspace,mode:'Plan',prompt:'TASK_TOKEN: '+taskToken+'\nSynthetic fixture only.'};
 const taskFile=path.join(f.root,'tasks');fs.mkdirSync(taskFile,{recursive:true});
 fs.writeFileSync(path.join(taskFile,taskToken+'.json'),JSON.stringify(task));
 const taskSha=crypto.createHash('sha256').update(fs.readFileSync(path.join(taskFile,taskToken+'.json'))).digest('hex').toUpperCase();
 const intentDir=path.join(f.root,'state','dispatch-auto');fs.mkdirSync(intentDir,{recursive:true});
 fs.writeFileSync(path.join(intentDir,taskToken+'.json'),JSON.stringify({task_token:taskToken,task_id:taskId,
  status:'SEND_INTENT_NO_AUTO_RETRY',requested_mode:'Plan',envelope_sha256:taskSha,
  created_at:'2026-12-19T18:56:39.000Z'}));
 const runtimeDir=path.join(f.root,'state','dispatch-auto-runtime');fs.mkdirSync(runtimeDir,{recursive:true});
 fs.writeFileSync(path.join(runtimeDir,taskToken+'.json'),JSON.stringify({task_token:taskToken,task_id:taskId,
  status:'DECISION_REQUIRED',no_retry:true,envelope_sha256:taskSha,runner_exit_code:2,
  runner_exited_at:'2026-12-19T19:05:55.353Z'}));
 fs.writeFileSync(path.join(f.root,'state',taskToken+'.json'),JSON.stringify({task_token:taskToken,
  state:'NEEDS_CONTROLLER_DECISION',detail:{reason:'PAUSED_NO_RETRY'}}));
 const journalDir=path.join(f.root,'state','cursor-focus-free');fs.mkdirSync(journalDir,{recursive:true});
 fs.writeFileSync(path.join(journalDir,taskToken+'.json'),JSON.stringify({task_token:taskToken,task_id:taskId,
  state:'PAUSED_NO_RETRY',failed_from:'NEW_CHAT_INTENT',failure_code:'MODEL_EDIT_RETRIES_EXHAUSTED:Runtime.callFunctionOn timed out',
  requested_mode:'Plan',verified_mode:null,prompt_hash:crypto.createHash('sha256').update(task.prompt).digest('hex').toUpperCase()}));
 batchSupervisor.open(f.root,batchId,'pre-submit failure settlement fixture');
 batchSupervisor.add(f.root,batchId,taskToken,taskId,'Synthetic no-retry dispatch failure.');
 return {binding,task,taskId,taskToken,planToken,batchId};
}
function settledReceiptOnlyPlanPrior(f){
 const taskId='DOT-INFRA-RUNNER-SMOKE-20261219-07';
 const taskToken='DOT_INFRA_RUNNER_SMOKE_20261219_07';
 const planToken='PLAN_INFRA_RUNNER_SMOKE_20261219_07';
 const batchId='DOT_INFRA_RUNNER_SMOKE_BATCH_20261219_07';
 const conversation='a1b2c3d4-1234-4234-8234-123456789abc';
 const generation='b1b2c3d4-1234-4234-8234-123456789abc';
 const binding={...f.template,task_id:taskId,task_token:taskToken,plan_token:planToken,
  phase:'PlanReady',conversation_id:null,codex_wake_receipt_only:true,batch_id:batchId};
 fs.writeFileSync(f.bindingFile,JSON.stringify(binding));
 const tasks=path.join(f.root,'tasks');fs.mkdirSync(tasks,{recursive:true});
 fs.writeFileSync(path.join(tasks,taskToken+'.json'),JSON.stringify({task_id:taskId,task_token:taskToken,
  batch_id:batchId,workspace:f.workspace}));
 const claimDir=path.join(f.root,'state','cursor-wake-event-claims');fs.mkdirSync(claimDir,{recursive:true});
 const claim={task_id:taskId,task_token:taskToken,phase:'PlanReady',status:'WAKE_CONFIRMED',no_retry:true,
  receiver_ok:true,receiver_status:'UIA_WAKE_CONFIRMED',receiver_exit_code:0,
  receiver_send_method:'UIA_INVOKE_NO_FOCUS',receiver_focus_was_changed:false,
  receiver_composer_empty_after_send:true,receiver_stages:['session_binding_verified','transcript_success_verified',
   'plan_binding_verified','target_thread_and_composer_verified','uia_send_button_invoke_returned',
   'message_marker_readback_verified'],
  conversation_id:conversation,generation_id:generation,workspace:f.workspace,model:binding.expected_model,
  claimed_at:'2026-12-19T12:01:00.000Z',completed_at:'2026-12-19T12:02:00.000Z',
  binding:{task_id:taskId,task_token:taskToken,expected_workspace:f.workspace,expected_model:binding.expected_model,
   codex_thread_id:binding.codex_thread_id,codex_thread_title:binding.codex_thread_title},
  event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,
   workspace_roots:[f.workspace],model:binding.expected_model}};
 fs.writeFileSync(path.join(claimDir,'receipt-only-plan.json'),JSON.stringify(claim));
 const state={task_token:taskToken,state:'DISPATCH_RECEIPT_CONFIRMED',detail:{}};
 state.detail.receipt_evidence=createDispatchReceiptEvidence(f.root,taskToken,'DISPATCH_RECEIPT_CONFIRMED','PlanReady');
 fs.writeFileSync(path.join(f.root,'state',taskToken+'.json'),JSON.stringify(state));
 batchSupervisor.open(f.root,batchId,'settled receipt-only Plan fixture');
 batchSupervisor.add(f.root,batchId,taskToken,taskId,'Verify an explicitly settled receipt-only Plan.');
 batchSupervisor.resolve(f.root,batchId,taskToken,'DISPATCH_RECEIPT_CONFIRMED','PlanReady readback confirmed.');
 batchSupervisor.close(f.root,batchId);
 return {binding,taskToken};
}
function armBuild(f,overrides={}){
 const x=planReadyFixture(f);
 return {x,result:armBuildWakeBinding(x.m,x.e,{...x.options,...overrides})};
}
function uncertainPriorForReceipt(f){
 const planFile=path.join(f.template.plans_directory,'prior.plan.md');
 fs.writeFileSync(planFile,'TASK_ID: '+f.template.task_id+'\nTASK_TOKEN: '+f.template.task_token+
  '\nPLAN_TOKEN: '+f.template.plan_token+'\n');
 const manualFile=path.join(f.root,'state','cursor-wake-manual-receipts',f.template.task_token+'.json');
 fs.mkdirSync(path.dirname(manualFile),{recursive:true});
 const planGeneration='a1b2c3d4-1234-4234-8234-123456789abc';
 const buildGeneration='b1b2c3d4-1234-4234-8234-123456789abc';
 const conversation=f.template.conversation_id;
 fs.writeFileSync(manualFile,JSON.stringify({status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,
  source:'CURRENT_CODEX_USER_MESSAGE',task_id:f.template.task_id,task_token:f.template.task_token,
  conversation_id:conversation,generation_id:planGeneration,workspace:f.workspace,
  model:f.template.expected_model,plan_file:planFile,plan_sha256:require('crypto').createHash('sha256')
   .update(fs.readFileSync(planFile)).digest('hex').toUpperCase()}));
 const dir=path.join(f.root,'state','cursor-wake-event-claims');fs.mkdirSync(dir,{recursive:true});
 const base={task_id:f.template.task_id,task_token:f.template.task_token,no_retry:true,
  conversation_id:conversation,workspace:f.workspace,model:f.template.expected_model};
 fs.writeFileSync(path.join(dir,'prior-plan.json'),JSON.stringify({...base,phase:'PlanReady',
  status:'SEND_UNCERTAIN_NO_RETRY',receiver_exit_code:5,receiver_ok:false,
  receiver_send_method:'UIA_INVOKE_NO_FOCUS',receiver_focus_was_changed:false,
  claimed_at:'2026-12-19T12:00:00.000Z',completed_at:'2026-12-19T12:03:00.000Z',
  generation_id:planGeneration,event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,
   generation_id:planGeneration}}));
 fs.writeFileSync(path.join(dir,'prior-build.json'),JSON.stringify({...base,phase:'BuildComplete',
  status:'SEND_UNCERTAIN_NO_RETRY',receiver_exit_code:5,receiver_ok:false,
  receiver_send_method:'UIA_INVOKE_NO_FOCUS',receiver_focus_was_changed:false,
  generation_id:buildGeneration,claimed_at:'2026-12-19T12:00:00.000Z',completed_at:'2026-12-19T12:03:00.000Z',
  event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:buildGeneration}}));
 const m={task_id:f.template.task_id,task_token:f.template.task_token,plan_token:f.template.plan_token,
  model_profile:profile};
 const e={mode:'Plan',workspace:f.workspace,model_profile:profile};
 return {m,e,conversation,planGeneration,buildGeneration,turnId:'d1b2c3d4-1234-4234-8234-123456789abc',
  messageId:'e1b2c3d4-1234-4234-8234-123456789abc'};
}
function controllerReviewedPriorWithConfirmedBuild(f){
 const x=uncertainPriorForReceipt(f),planFile=path.join(f.template.plans_directory,'prior.plan.md');
 const planSha=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
 f.template.build_plan_file=planFile;f.template.build_plan_sha256=planSha;
 f.template.build_armed_from_generation=x.planGeneration;fs.writeFileSync(f.bindingFile,JSON.stringify(f.template));
 const dir=path.join(f.root,'state','cursor-wake-event-claims');
 const plan={task_id:f.template.task_id,task_token:f.template.task_token,phase:'PlanReady',
  status:'SESSION_MODEL_MISMATCH',receiver_status:'SESSION_MODEL_MISMATCH',receiver_exit_code:2,
  receiver_send_attempted:false,receiver_stages:['script_started','trace_root_verified','plans_root_verified'],
  no_retry:true,receiver_ok:false,workspace:f.workspace,model:f.template.expected_model,
  conversation_id:x.conversation,generation_id:x.planGeneration,
  event:{hook_event_name:'afterAgentResponse',conversation_id:x.conversation,generation_id:x.planGeneration,
   model:f.template.expected_model}};
 const build={task_id:f.template.task_id,task_token:f.template.task_token,phase:'BuildComplete',
  status:'WAKE_CONFIRMED',receiver_status:'UIA_WAKE_CONFIRMED',receiver_exit_code:0,no_retry:true,
  workspace:f.workspace,model:f.template.expected_model,conversation_id:x.conversation,generation_id:x.buildGeneration,
  event:{hook_event_name:'afterAgentResponse',conversation_id:x.conversation,generation_id:x.buildGeneration,
   model:f.template.expected_model}};
 const manual={schema_version:1,status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,
  source:'CONTROLLER_VERIFIED_CODEX_REVIEW',task_id:f.template.task_id,task_token:f.template.task_token,
  plan_token:f.template.plan_token,codex_thread_id:f.template.codex_thread_id,
  codex_review_turn_id:'f1b2c3d4-1234-4234-8234-123456789abc',conversation_id:x.conversation,
  generation_id:x.planGeneration,workspace:f.workspace,model:f.template.expected_model,
  plan_file:planFile,plan_sha256:planSha,auto_receiver_status:plan.status,auto_receiver_exit_code:plan.receiver_exit_code};
 fs.writeFileSync(path.join(dir,'prior-plan.json'),JSON.stringify(plan));
 fs.writeFileSync(path.join(dir,'prior-build.json'),JSON.stringify(build));
 fs.writeFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',f.template.task_token+'.json'),JSON.stringify(manual));
 return {x,planFile,plan,build,manual};
}

let passed=0;
function check(name,fn){
 const f=fixture();
 try{fn(f);passed++;console.log('PASS '+name)}finally{fs.rmSync(f.root,{recursive:true,force:true})}
}

check('valid Plan preflight arms exact task token and inherits the settled project Codex target',f=>{
 const result=call(f);
 const binding=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(result.listener_verified,true);
 assert.equal(result.previous_task_disposition,'BUILD_WAKE_CONFIRMED');
 assert.equal(binding.task_id,'DOT-INFRA-36-PREARM-TEST-20261219-01');
 assert.equal(binding.plan_token,'PLAN_INFRA_36_PREARM_TEST_20261219_01');
 assert.equal(binding.phase,'PlanReady');assert.equal(binding.conversation_id,null);
 assert.equal(binding.expected_model,'claude-opus-5-5-xhigh-fast');
 assert.equal(binding.codex_thread_id,f.template.codex_thread_id);
 assert.equal(binding.task_started_utc,'2026-12-19T12:00:00.000Z');
});

check('Plan contract injects the exact terminal token format required by the receiver',f=>{
 const m={task_id:'DOT-INFRA-36-PREARM-TEST-20261219-01',task_token:'DOT_INFRA_36_PREARM_TEST_20261219_01',
  plan_token:'PLAN_INFRA_36_PREARM_PLAN_20261219_01',batch_id:'DOT_INFRA_36_PREARM_BATCH_20261219_01',
  purpose:'Verify the deterministic Plan wake token contract.',mode:'Plan',mutation:'READ_ONLY',
  model_profile:profile,workspace:CODE_ROOT,allowed_write_files:[],deliverables:['A verified native Plan'],
  max_tool_calls:8,max_debug_cycles:0};
 const body='Review the Plan wake pre-arm. Run the focused test and report its exact result. '.repeat(4);
 const envelope=contract(m,body);
 assert.ok(envelope.prompt.includes('PLAN_TOKEN: '+m.plan_token));
 assert.ok(envelope.prompt.includes('Plan 文件最后一行必须严格为：PLAN_TOKEN: '+m.plan_token));
 assert.equal(envelope.prompt.trimEnd().split(/\r?\n/).at(-1),'TASK_TOKEN: '+m.task_token);
 assert.throws(()=>contract({...m,plan_token:undefined},body),/PLAN_TOKEN_REQUIRED/);
});

for(const [name,opts,requestChange,expected] of [
 ['missing Hook registration',{hook:false},null,'WAKE_HOOK_CONFIG_UNAVAILABLE'],
 ['missing prior authorized Codex target',{existingBinding:false},null,'WAKE_TARGET_BINDING_UNAVAILABLE'],
 ['prior task lacks terminal Build wake',{previousClaims:false},x=>{
  const dir=path.join(x.root,'state','cursor-wake-event-claims');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'prior-plan.json'),JSON.stringify({task_token:x.template.task_token,
   phase:'PlanReady',status:'WAKE_CONFIRMED',no_retry:true}));
  },'PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE'],
 ['explicit terminal Plan binding failure with no Plan artifact can be reconciled',
  {previousClaims:false},x=>{
   x.template.phase='PlanReady';x.template.conversation_id=null;
   fs.writeFileSync(x.bindingFile,JSON.stringify(x.template));
   x.m.resolves_prior_task_token=x.template.task_token;
   const dir=path.join(x.root,'state','cursor-wake-event-claims');fs.mkdirSync(dir,{recursive:true});
   fs.writeFileSync(path.join(dir,'prior-plan-failed.json'),JSON.stringify({task_token:x.template.task_token,
    phase:'PlanReady',status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',no_retry:true}));
  },''],
 ['missing terminal Plan token',{},x=>{x.m.plan_token=undefined},'PLAN_TOKEN_REQUIRED'],
 ['wrong project binding',{},x=>{x.options.workspace=path.join(x.workspace,'other')},'WAKE_HOOK_CONFIG_UNAVAILABLE']
]){
 const f=fixture(opts);
 try{
 const x=request(f);if(requestChange)requestChange(x);
  if(expected)assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),new RegExp(expected));
  else assert.equal(preparePlanWakeBinding(x.m,x.e,x.options).previous_task_disposition,
   'PLAN_WAKE_FAILURE_REVIEWED_BY_NEXT_TASK');
  if(opts.existingBinding===false)assert.equal(fs.existsSync(f.bindingFile),false);
  else assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).task_token,
   expected?f.template.task_token:'DOT_INFRA_36_PREARM_TEST_20261219_01');
 assert.equal(fs.existsSync(path.join(f.root,'state','dispatch-auto')) ,false);
   passed++;console.log('PASS '+name+(expected?' fails before replacing the binding':' is explicitly reconciled'));
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
}

check('a prior running claim cannot be replaced',f=>{
 const dir=path.join(f.root,'state','cursor-wake-event-claims');
 fs.writeFileSync(path.join(dir,'prior-plan.json'),JSON.stringify({
  task_token:f.template.task_token,phase:'PlanReady',status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true
 }));
 assert.throws(()=>call(f),/PRIOR_WAKE_CLAIM_UNSETTLED_NO_RETRY/);
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).task_token,f.template.task_token);
});

check('a task may route its wake receipt to one explicitly bound Codex test thread',f=>{
 const x=request(f);x.m.codex_thread_id='e9f00000-0000-4000-8000-000000000003';
 x.m.codex_thread_title='保持测试会话静默';x.m.codex_wake_receipt_only=true;
 x.m.codex_wake_disposition='RECEIPT_ONLY_PROBE';
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 const binding=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(result.listener_verified,true);
 assert.equal(binding.codex_thread_id,x.m.codex_thread_id);
 assert.equal(binding.codex_thread_title,x.m.codex_thread_title);
 assert.equal(binding.codex_wake_receipt_only,true);
 assert.equal(binding.codex_wake_disposition,'RECEIPT_ONLY_PROBE');
 assert.equal(binding.codex_wake_disposition_source,'MANIFEST');
 assert.equal(binding.preflight.codex_wake_target_source,'MANIFEST_OVERRIDE');
});

check('ordinary task wakes default to phase-specific continuation, not receipt-only',f=>{
 const x=request(f);
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 const binding=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(result.listener_verified,true);
 assert.equal(binding.codex_wake_disposition,'CONTINUE_EXISTING_TASK');
 assert.equal(binding.codex_wake_disposition_source,'DEFAULT');
 assert.equal(binding.codex_wake_receipt_only,false);
});

check('receipt-only requires explicit probe disposition and cannot be inferred from a target override',f=>{
 const x=request(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.m.codex_thread_id='e9f00000-0000-4000-8000-000000000003';
 x.m.codex_thread_title='保持测试会话静默';x.m.codex_wake_receipt_only=true;
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/RECEIPT_ONLY_DISPOSITION_REQUIRED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 x.m.codex_wake_disposition='RECEIPT_ONLY_PROBE';x.m.codex_wake_receipt_only=false;
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/RECEIPT_ONLY_PROBE_MUST_BE_EXPLICIT/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('a partial or malformed Codex wake target override fails before changing the binding',f=>{
 const before=fs.readFileSync(f.bindingFile,'utf8'),x=request(f);
 x.m.codex_thread_id='e9f00000-0000-4000-8000-000000000003';
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/INVALID_CODEX_WAKE_TARGET_OVERRIDE/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 x.m.codex_thread_title='保持测试会话静默';x.m.codex_thread_id='bad';
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/INVALID_CODEX_WAKE_TARGET_OVERRIDE/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 x.m.codex_thread_id=undefined;x.m.codex_thread_title=undefined;x.m.codex_wake_receipt_only=true;
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/RECEIPT_ONLY_REQUIRES_EXPLICIT_CODEX_TARGET/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('a malformed prior Plan is blocked until its exact task token is explicitly reviewed',f=>{
 f.template.phase='PlanReady';f.template.conversation_id=null;
 fs.writeFileSync(f.bindingFile,JSON.stringify(f.template));
 const dir=path.join(f.root,'state','cursor-wake-event-claims');
 fs.rmSync(path.join(dir,'prior-build.json'),{force:true});
 fs.rmSync(path.join(dir,'prior-plan.json'),{force:true});
 fs.writeFileSync(path.join(dir,'prior-plan-failed.json'),JSON.stringify({
  task_token:f.template.task_token,phase:'PlanReady',status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',no_retry:true
 }));
 fs.writeFileSync(path.join(f.template.plans_directory,'malformed.plan.md'),
  'Contains '+f.template.plan_token+' but omits the task token.\n'+f.template.plan_token+'\n');
 assert.throws(()=>call(f),/PRIOR_PLAN_FAILURE_REVIEW_REQUIRED/);
 const x=request(f);x.m.resolves_prior_task_token=f.template.task_token;
 assert.equal(preparePlanWakeBinding(x.m,x.e,x.options).previous_task_disposition,
  'PLAN_WAKE_FAILURE_REVIEWED_BY_NEXT_TASK');
});

check('a closed, proven pre-send PlanReady infrastructure failure can be settled only by exact prior token',f=>{
 const prior=infrastructureSettledPlanFailure(f),before=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>call(f),/PRIOR_PLAN_FAILURE_REVIEW_REQUIRED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 const x=request(f);x.m.resolves_prior_task_token=prior.taskToken;
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 assert.equal(result.previous_task_disposition,'PLAN_WAKE_FAILURE_INFRASTRUCTURE_SETTLED');
 const next=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(next.preflight.prior_task_resolution_token,prior.taskToken);
 assert.equal(next.task_token,x.m.task_token);
});

check('a post-idle thread reselect failure remains explicitly reconcilable when the title matched',f=>{
 const prior=infrastructureSettledPlanFailure(f),claimFile=path.join(f.root,'state','cursor-wake-event-claims','prior-mismatch.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
 claim.receiver_stages=['script_started','chatgpt_window_found','target_thread_busy_waiting',
  'target_thread_idle_readback_complete','post_idle_target_reselect_returned'];
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const x=request(f);x.m.resolves_prior_task_token=prior.taskToken;
 assert.equal(preparePlanWakeBinding(x.m,x.e,x.options).previous_task_disposition,
  'PLAN_WAKE_FAILURE_INFRASTRUCTURE_SETTLED');
});

check('PlanReady infrastructure settlement rejects send-stage evidence and corrupt closure',f=>{
 const prior=infrastructureSettledPlanFailure(f),x=request(f);
 x.m.resolves_prior_task_token=prior.taskToken;
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims','prior-mismatch.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
 claim.receiver_stages.push('uia_send_button_invoke_start');fs.writeFileSync(claimFile,JSON.stringify(claim));
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/PRIOR_PLAN_FAILURE_SEND_STAGE_PRESENT/);
 claim.receiver_stages=['target_selection_readback_complete'];fs.writeFileSync(claimFile,JSON.stringify(claim));
 const batchFile=path.join(f.root,'batch-ledgers','DOT_INFRA_RUNNER_SMOKE_BATCH_20261219_01.json');
 const ledger=JSON.parse(fs.readFileSync(batchFile,'utf8'));ledger.closure_digest='BAD';
 fs.writeFileSync(batchFile,JSON.stringify(ledger));
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/PRIOR_PLAN_FAILURE_BATCH_NOT_CLOSED/);
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).task_token,prior.taskToken);
});

check('Build wake binds only after a confirmed PlanReady claim and unique task Plan',f=>{
 const {x,result}=armBuild(f,{now:()=>new Date('2026-12-19T12:05:00.000Z')});
 const binding=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(result.stage,'BUILD_WAKE_ARMED');
 assert.equal(result.conversation_id,x.claim.conversation_id);
 assert.equal(binding.phase,'BuildComplete');
 assert.equal(binding.conversation_id,x.claim.conversation_id);
 assert.equal(binding.build_armed_from_generation,x.claim.generation_id);
 assert.equal(binding.task_started_utc,'2026-12-19T12:05:00.000Z');
});

check('uncertain no-focus sender can be reconciled by a time-bound native recipient turn without rewriting its claim',f=>{
 const priorClaim=uncertainPriorForReceipt(f),dir=path.join(f.root,'state','cursor-wake-event-claims');
 const before=fs.readFileSync(path.join(dir,'prior-build.json'),'utf8');
 const receipt=recordRecipientWakeReceipt(priorClaim.m,priorClaim.e,{root:f.root,workspace:f.workspace,
  phase:'BuildComplete',conversationId:priorClaim.conversation,generationId:priorClaim.buildGeneration,
  codexThreadId:f.template.codex_thread_id,turnId:priorClaim.turnId,userMessageId:priorClaim.messageId,
  turnStartedAt:'2026-12-19T12:02:00.000Z',payloadVariant:'LITERAL_BACKSLASH_LINES',
  now:()=>new Date('2026-12-19T12:04:00.000Z')});
 assert.equal(receipt.stage,'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN_NO_RETRY');
 assert.equal(fs.readFileSync(path.join(dir,'prior-build.json'),'utf8'),before);
 const x=request(f);x.m.resolves_prior_task_token=f.template.task_token;
 const next=preparePlanWakeBinding(x.m,x.e,x.options);
 assert.equal(next.previous_task_disposition,'RECIPIENT_TURN_RECONCILED_SENDER_UNCERTAIN');
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).preflight.prior_task_resolution_token,
  f.template.task_token);
});

check('next Plan preflight settles a recipient-confirmed PlanReady plus confirmed BuildComplete pair',f=>{
 const p=uncertainPriorForReceipt(f),dir=path.join(f.root,'state','cursor-wake-event-claims');
 fs.rmSync(path.join(f.root,'state','cursor-wake-manual-receipts',f.template.task_token+'.json'),{force:true});
 const bindingFile=path.join(f.root,'state','cursor-wake-binding.json'),binding=JSON.parse(fs.readFileSync(bindingFile,'utf8'));
 binding.phase='PlanReady';binding.conversation_id=null;fs.writeFileSync(bindingFile,JSON.stringify(binding));
 const buildFile=path.join(dir,'prior-build.json'),build=JSON.parse(fs.readFileSync(buildFile,'utf8'));
 build.status='WAKE_CONFIRMED';build.receiver_status='UIA_WAKE_CONFIRMED';build.receiver_exit_code=0;
 fs.writeFileSync(buildFile,JSON.stringify(build));
 recordRecipientWakeReceipt(p.m,p.e,{root:f.root,workspace:f.workspace,phase:'PlanReady',
  conversationId:p.conversation,generationId:p.planGeneration,codexThreadId:f.template.codex_thread_id,
  turnId:p.turnId,userMessageId:p.messageId,turnStartedAt:'2026-12-19T12:02:00.000Z',
  payloadVariant:'LITERAL_BACKSLASH_LINES'});
 binding.phase='BuildComplete';binding.conversation_id=p.conversation;
 binding.build_armed_from_generation=p.planGeneration;fs.writeFileSync(bindingFile,JSON.stringify(binding));
 const next=request(f);next.m.resolves_prior_task_token=f.template.task_token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'RECIPIENT_TURN_RECONCILED_SENDER_UNCERTAIN');
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).preflight.prior_task_resolution_token,
  f.template.task_token);
});

check('controller-reviewed pre-send PlanReady failure plus confirmed BuildComplete has a truthful exact-token continuation path',f=>{
 const prior=controllerReviewedPriorWithConfirmedBuild(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const beforePlan=fs.readFileSync(path.join(claimDir,'prior-plan.json'),'utf8');
 const beforeBuild=fs.readFileSync(path.join(claimDir,'prior-build.json'),'utf8');
 const beforeManual=fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',
  f.template.task_token+'.json'),'utf8');
 const next=request(f);
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_RECIPIENT_RECEIPT_REVIEW_REQUIRED/);
 next.m.resolves_prior_task_token=f.template.task_token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'CONTROLLER_REVIEWED_PLAN_READY_BUILD_WAKE_CONFIRMED');
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).preflight.prior_task_resolution_token,
  f.template.task_token);
 assert.equal(fs.readFileSync(path.join(claimDir,'prior-plan.json'),'utf8'),beforePlan);
 assert.equal(fs.readFileSync(path.join(claimDir,'prior-build.json'),'utf8'),beforeBuild);
 assert.equal(fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',
  f.template.task_token+'.json'),'utf8'),beforeManual);
 assert.equal(prior.manual.source,'CONTROLLER_VERIFIED_CODEX_REVIEW');
});

function reviewedNoSendBuildFixture(f){
 const prior=controllerReviewedPriorWithConfirmedBuild(f),token=f.template.task_token,batch=token;
 const build={...prior.build,status:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',
  receiver_status:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',receiver_exit_code:4,receiver_ok:false,
  receiver_send_attempted:false,receiver_send_method:null,
  receiver_stages:['session_binding_verified','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','target_thread_and_composer_verified','draft_readback_verified']};
 const write=(dir,value)=>{fs.mkdirSync(path.join(f.root,dir),{recursive:true});
  fs.writeFileSync(path.join(f.root,dir,token+'.json'),JSON.stringify(value));};
 fs.writeFileSync(path.join(f.root,'state','cursor-wake-event-claims','prior-build.json'),JSON.stringify(build));
 const collection={task_token:token,collected_at:'2026-12-23T17:26:08.512Z',
  response_evidence:{timestamp:'2026-12-23T17:25:54.798Z'},
  envelope:{task_id:f.template.task_id},collection_commit_transaction_id:'test-transaction',
  identity:{conversation_id:build.conversation_id,generation_id:build.generation_id,workspace:f.workspace}};
 write('collections',collection);
 const hash=crypto.createHash('sha256').update(fs.readFileSync(path.join(f.root,'collections',token+'.json'))).digest('hex').toUpperCase();
 write('tasks',{task_id:f.template.task_id,task_token:token,batch_id:batch});
 write('state',{task_token:token,state:'CONTROLLER_READY',collection_sha256:hash,
  collection_commit:{status:'COMMITTED',task_id:f.template.task_id,task_token:token,batch_id:batch,
   collection_sha256:hash,transaction_id:'test-transaction',collection_path:'collections/'+token+'.json',
   conversation_id:build.conversation_id,generation_id:build.generation_id}});
 write('reviews',{task_id:f.template.task_id,task_token:token,batch_id:batch,decision:'ACCEPTED',
  reviewed_at:'2026-12-23T17:38:27.834Z',
  collection_path:path.join(f.root,'collections',token+'.json'),collection_sha256:hash});
 write('state/cursor-build-invocations',{status:'BUILD_CLICK_SUBMITTED',no_retry:true,task_id:f.template.task_id,
  task_token:token,conversation_id:build.conversation_id,expected_model:build.model,plan_sha256:f.template.build_plan_sha256});
 batchSupervisor.open(f.root,batch,'independent reviewed Build');
 batchSupervisor.add(f.root,batch,token,f.template.task_id,'reviewed product work');
 batchSupervisor.resolve(f.root,batch,token,'ACCEPTED','actual independent review');
 batchSupervisor.close(f.root,batch);
 return {build,token};
}
function markBuildSenderUncertain(f,old,{includeAck=true}={}){
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims','prior-build.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
 Object.assign(claim,{status:'SEND_UNCERTAIN_NO_RETRY',receiver_status:'SEND_UNCERTAIN_NO_RETRY',
  receiver_exit_code:5,receiver_ok:false,receiver_send_attempted:true,receiver_send_method:'UIA_INVOKE_NO_FOCUS',
  receiver_focus_was_changed:false,receiver_stages:['script_started','session_binding_verified',
   'trace_root_verified','plans_root_verified','uia_send_button_invoke_start']});
 claim.event.model=claim.model;
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const target=f.template.codex_thread_id,messageId='f9f24d9a-49d9-43f0-8832-96f94b8f57d3',turnId='e5f24d9a-49d9-43f0-8832-96f94b8f57d4';
 const ackText=`DISPATCHER_ACK message_id=${messageId} task_id=${f.template.task_id} rule_version=dispatcher-handoff-v1`;
 const ack={source:'CODEX_APP_READ_THREAD',source_event_id:'msg-reviewed-build-test',thread_id:target,
  turn_id:turnId,message_id:messageId,task_id:f.template.task_id,rule_version:'dispatcher-handoff-v1',
  ack_text:ackText,ack_sha256:crypto.createHash('sha256').update(ackText).digest('hex').toUpperCase(),
  confirmation_basis:'exact_fixed_ack_observed_in_recipient_turn',recorded_at:'2026-12-23T17:34:02.819Z'};
 const message={schema_version:2,message_id:messageId,kind:'task_handoff',identity_bound:true,
  source:{role:'dot',id:'main-controller'},target:{role:'sub_controller',id:target},
  project_id:'super-automation-learning-tool',task_id:f.template.task_id,run_id:old.token,
  final_body:'Reviewed task handoff fixture',recipient_received:true,recipient_processed:false,
  receipt_levels:{L1_NEW_TURN:true,L2_ANCHORED_ACK:true},handoff_ack:ack};
 message.final_body_sha256=crypto.createHash('sha256').update(message.final_body).digest('hex').toUpperCase();
 const identity={message_id:message.message_id,kind:message.kind,source:message.source,target:message.target,
  project_id:message.project_id,task_id:message.task_id,run_id:message.run_id};
 message.identity_sha256=crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex').toUpperCase();
 const dir=path.join(f.root,'dispatcher','messages');fs.mkdirSync(dir,{recursive:true});
 if(includeAck)fs.writeFileSync(path.join(dir,messageId+'.json'),JSON.stringify(message));
 return claimFile;
}
check('reviewed committed Build collection permits exact-token continuation despite explicit no-send wake',f=>{
 const old=reviewedNoSendBuildFixture(f),file=path.join(f.root,'state','cursor-wake-event-claims','prior-build.json');
 const before=fs.readFileSync(file,'utf8'),next=request(f);next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'BUILD_COLLECTION_REVIEWED_WAKE_NO_SEND');
 assert.equal(fs.readFileSync(file,'utf8'),before);
});
check('controller-reviewed COMPOSER_NOT_EMPTY Build with committed NEEDS_FOLLOWUP collection permits exact-token correction',f=>{
 const old=reviewedNoSendBuildFixture(f),claimFile=path.join(f.root,'state','cursor-wake-event-claims','prior-build.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
 Object.assign(claim,{status:'COMPOSER_NOT_EMPTY',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
  receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
  receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read',
   'target_thread_idle_readback_complete','target_thread_and_composer_verified','post_idle_composer_pattern_verified']});
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const reviewFile=path.join(f.root,'reviews',old.token+'.json'),review=JSON.parse(fs.readFileSync(reviewFile,'utf8'));
 review.decision='NEEDS_FOLLOWUP';fs.writeFileSync(reviewFile,JSON.stringify(review));
 const batchFile=path.join(f.root,'batch-ledgers',old.token+'.json'),batch=JSON.parse(fs.readFileSync(batchFile,'utf8'));
 batch.status='OPEN';delete batch.closed_at;
 batch.tasks[0].resolution=null;batch.tasks[0].resolution_note=null;delete batch.closure_snapshot;delete batch.closure_digest;
 fs.writeFileSync(batchFile,JSON.stringify(batch));
 batchSupervisor.resolve(f.root,old.token,old.token,'COMPLETED_WITH_FOLLOWUP','Reviewed collection requires follow-up correction');
 batchSupervisor.close(f.root,old.token);
 const before=fs.readFileSync(claimFile,'utf8'),next=request(f);next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'BUILD_COLLECTION_REVIEWED_WAKE_NO_SEND');
 assert.equal(fs.readFileSync(claimFile,'utf8'),before);
});
check('settled Build selects the collection generation and preserves a second exact no-send claim',f=>{
 const old=reviewedNoSendBuildFixture(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const source=JSON.parse(fs.readFileSync(path.join(claimDir,'prior-build.json'),'utf8'));
 Object.assign(source,{status:'COMPOSER_NOT_EMPTY',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
  receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
  receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read',
   'target_thread_idle_readback_complete','target_thread_and_composer_verified','post_idle_composer_pattern_verified']});
 source.generation_id='11111111-2222-4333-8444-555555555555';
 source.event.generation_id=source.generation_id;
 const secondFile=path.join(claimDir,'prior-build-second-generation.json');
 fs.writeFileSync(secondFile,JSON.stringify(source));
 const before=fs.readFileSync(secondFile,'utf8'),next=request(f);next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'BUILD_COLLECTION_REVIEWED_WAKE_NO_SEND');
 assert.equal(fs.readFileSync(secondFile,'utf8'),before);
});
for(const [label,sendAttempted] of [['send status unknown',null],['send was attempted',true]])
check('settled Build refuses an additional claim when '+label,f=>{
 const old=reviewedNoSendBuildFixture(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const source=JSON.parse(fs.readFileSync(path.join(claimDir,'prior-build.json'),'utf8'));
 source.generation_id='11111111-2222-4333-8444-555555555555';source.event.generation_id=source.generation_id;
 source.receiver_send_attempted=sendAttempted;
 source.receiver_send_method=sendAttempted===true?'UIA_INVOKE_NO_FOCUS':null;
 fs.writeFileSync(path.join(claimDir,'prior-build-second-generation.json'),JSON.stringify(source));
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_EXTRA_CLAIM_NOT_PROVEN_NO_SEND/);
});
check('settled Build refuses two claims for the committed generation',f=>{
 const old=reviewedNoSendBuildFixture(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const source=JSON.parse(fs.readFileSync(path.join(claimDir,'prior-build.json'),'utf8'));
 fs.writeFileSync(path.join(claimDir,'prior-build-duplicate-generation.json'),JSON.stringify(source));
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE/);
});
check('closed reviewed collection settles transport-only Plan and Build no-send claims for a new task',f=>{
 const old=reviewedNoSendBuildFixture(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const planFile=path.join(claimDir,'prior-plan.json'),plan=JSON.parse(fs.readFileSync(planFile,'utf8'));
 Object.assign(plan,{status:'COMPOSER_NOT_EMPTY',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
  receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
  receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read',
   'target_thread_idle_readback_complete','target_thread_and_composer_verified','post_idle_composer_pattern_verified']});
 fs.writeFileSync(planFile,JSON.stringify(plan));
 fs.rmSync(path.join(f.root,'state','cursor-wake-manual-receipts',old.token+'.json'),{force:true});
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'REVIEWED_COLLECTION_SETTLED_TRANSPORT_NO_SEND');
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).preflight.prior_task_resolution_token,old.token);
 assert.equal(JSON.parse(fs.readFileSync(planFile,'utf8')).receiver_send_attempted,false);
});
function reviewedPlanOnlyFixture(f){
 const token=f.template.task_token,taskId=f.template.task_id,conversation=f.template.conversation_id,
  generation='b1b2c3d4-1234-4234-8234-123456789abc',batchId='TEST_PLAN_ONLY_BATCH_20261224';
 const hash=data=>crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
 const write=(file,obj)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(obj,null,2)+'\n')};
 const binding={...f.template,phase:'PlanReady'};write(f.bindingFile,binding);
 const claimDir=path.join(f.root,'state','cursor-wake-event-claims');fs.rmSync(claimDir,{recursive:true,force:true});
 const claim={task_id:taskId,task_token:token,phase:'PlanReady',status:'COMPOSER_NOT_EMPTY',
  receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,receiver_ok:false,receiver_send_attempted:false,
  receiver_send_method:null,no_retry:true,workspace:f.workspace,model:binding.expected_model,
  conversation_id:conversation,generation_id:generation,receiver_stages:['session_binding_verified',
   'transcript_success_verified','plan_binding_verified','bound_generation_validated',
   'target_thread_idle_readback_complete','target_thread_and_composer_verified','post_idle_composer_pattern_verified'],
  event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,model:binding.expected_model}};
 const claimFile=path.join(claimDir,'plan.json');write(claimFile,claim);
 const taskFile=path.join(f.root,'tasks',token+'.json');
 write(taskFile,{task_id:taskId,task_token:token,batch_id:batchId,mode:'Plan',mutation:'READ_ONLY',workspace:f.workspace});
 const planFile=path.join(binding.plans_directory,'reviewed.plan.md');
 fs.writeFileSync(planFile,`TASK_ID: ${taskId}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${binding.plan_token}\n`);
 const collectionFile=path.join(f.root,'collections',token+'.json');
 const collection={task_token:token,collection_commit_transaction_id:'tx-plan-only',
  identity:{conversation_id:conversation,generation_id:generation,workspace:f.workspace},
  envelope:{task_id:taskId,mode:'Plan',mutation:'READ_ONLY',workspace:f.workspace},
  dispatch:{task_token:token,status:'SUBMITTED',no_retry:true,verified_mode:'Plan',envelope_sha256:hash(fs.readFileSync(taskFile))},
  response_evidence:{conversation_id:conversation,generation_id:generation,model:binding.expected_model},
  plan_artifact:{path:planFile,sha256:hash(fs.readFileSync(planFile)),mode:'Plan',token_verified:true,final_response_empty:true}};
 write(collectionFile,collection);const digest=hash(fs.readFileSync(collectionFile));
 write(path.join(f.root,'state',token+'.json'),{task_token:token,state:'CONTROLLER_READY',collection_sha256:digest,
  collection_commit:{status:'COMMITTED',transaction_id:'tx-plan-only',task_id:taskId,task_token:token,
   batch_id:batchId,collection_sha256:digest,conversation_id:conversation,generation_id:generation}});
 const reviewFile=path.join(f.root,'reviews',token+'.json');
 write(reviewFile,{task_id:taskId,task_token:token,batch_id:batchId,collection_path:collectionFile,
  collection_sha256:digest,decision:'NEEDS_FOLLOWUP'});
 const row={task_token:token,task_id:taskId,resolution:'COMPLETED_WITH_FOLLOWUP'};
 const snapshot=[{...row,current_collection_sha256:digest,review_collection_sha256:digest,
  review_decision:'NEEDS_FOLLOWUP',review_file_sha256:hash(fs.readFileSync(reviewFile))}];
 const ledgerFile=path.join(f.root,'batch-ledgers',batchId+'.json');
 write(ledgerFile,{batch_id:batchId,status:'CLOSED',tasks:[row],closure_snapshot:snapshot,closure_digest:hash(JSON.stringify(snapshot))});
 return {token,claimFile,planFile,ledgerFile};
}
check('reviewed Plan-only follow-up releases exactly its token without a Build or wake replay',f=>{
 const old=reviewedPlanOnlyFixture(f),before=fs.readFileSync(old.claimFile,'utf8'),next=request(f);
 next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'PLAN_ONLY_REVIEWED_NEEDS_FOLLOWUP_NO_SEND');
 assert.equal(fs.readFileSync(old.claimFile,'utf8'),before);
});
for(const [label,mutate] of [
 ['unknown send',old=>{const c=JSON.parse(fs.readFileSync(old.claimFile));c.receiver_send_attempted=null;fs.writeFileSync(old.claimFile,JSON.stringify(c));}],
 ['changed plan',old=>fs.appendFileSync(old.planFile,'changed')],
 ['open batch',old=>{const b=JSON.parse(fs.readFileSync(old.ledgerFile));b.status='OPEN';fs.writeFileSync(old.ledgerFile,JSON.stringify(b));}]
])check('Plan-only follow-up rejects '+label,f=>{
 const old=reviewedPlanOnlyFixture(f);mutate(old);const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_PLAN_/);
});
check('reviewed collection does not settle a Plan claim with unknown send state',f=>{
 const old=reviewedNoSendBuildFixture(f),claimDir=path.join(f.root,'state','cursor-wake-event-claims');
 const planFile=path.join(claimDir,'prior-plan.json'),plan=JSON.parse(fs.readFileSync(planFile,'utf8'));
 Object.assign(plan,{status:'COMPOSER_NOT_EMPTY',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
  receiver_ok:false,receiver_send_attempted:null,receiver_send_method:null,
  receiver_stages:['session_binding_verified','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','target_thread_idle_readback_complete','target_thread_and_composer_verified',
   'post_idle_composer_pattern_verified']});
 fs.writeFileSync(planFile,JSON.stringify(plan));
 fs.rmSync(path.join(f.root,'state','cursor-wake-manual-receipts',old.token+'.json'),{force:true});
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_WAKE_NOT_CONFIRMED/);
});
check('reviewed COMPOSER_NOT_EMPTY correction rejects missing no-send proof',f=>{
 const old=reviewedNoSendBuildFixture(f),claimFile=path.join(f.root,'state','cursor-wake-event-claims','prior-build.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));
 Object.assign(claim,{status:'COMPOSER_NOT_EMPTY',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
  receiver_ok:false,receiver_send_attempted:true,receiver_send_method:'UIA_INVOKE_NO_FOCUS',
  receiver_stages:['session_binding_verified','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','target_thread_idle_readback_complete','target_thread_and_composer_verified',
   'post_idle_composer_pattern_verified','uia_send_button_invoke_start']});
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_NO_SEND_NOT_PROVEN/);
});
check('accepted collection plus exact Dispatcher L2 settles sender-uncertain Build without rewriting the claim',f=>{
 const old=reviewedNoSendBuildFixture(f),claimFile=markBuildSenderUncertain(f,old);
 const before=fs.readFileSync(claimFile,'utf8'),next=request(f);next.m.resolves_prior_task_token=old.token;
 const result=preparePlanWakeBinding(next.m,next.e,next.options);
 assert.equal(result.previous_task_disposition,'BUILD_COLLECTION_REVIEWED_SENDER_UNCERTAIN');
 assert.equal(fs.readFileSync(claimFile,'utf8'),before);
});
check('reviewed sender-uncertain Build remains blocked without matching Dispatcher L2',f=>{
 const old=reviewedNoSendBuildFixture(f);markBuildSenderUncertain(f,old,{includeAck:false});
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_REVIEW_HANDOFF_L2_NOT_UNIQUE/);
});
check('reviewed sender-uncertain Build remains blocked when matching Dispatcher L2 is duplicated',f=>{
 const old=reviewedNoSendBuildFixture(f);markBuildSenderUncertain(f,old);
 const dir=path.join(f.root,'dispatcher','messages'),first=JSON.parse(fs.readFileSync(
  path.join(dir,'f9f24d9a-49d9-43f0-8832-96f94b8f57d3.json'),'utf8'));
 first.message_id='a9f24d9a-49d9-43f0-8832-96f94b8f57d3';
 first.handoff_ack.message_id=first.message_id;first.handoff_ack.turn_id='b9f24d9a-49d9-43f0-8832-96f94b8f57d3';
 first.handoff_ack.source_event_id='msg-reviewed-build-duplicate';
 first.handoff_ack.ack_text=`DISPATCHER_ACK message_id=${first.message_id} task_id=${f.template.task_id} rule_version=dispatcher-handoff-v1`;
 first.handoff_ack.ack_sha256=crypto.createHash('sha256').update(first.handoff_ack.ack_text).digest('hex').toUpperCase();
 const identity={message_id:first.message_id,kind:first.kind,source:first.source,target:first.target,
  project_id:first.project_id,task_id:first.task_id,run_id:first.run_id};
 first.identity_sha256=crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex').toUpperCase();
 fs.writeFileSync(path.join(dir,first.message_id+'.json'),JSON.stringify(first));
 const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_REVIEW_HANDOFF_L2_NOT_UNIQUE/);
});
for(const [label,mutate] of [
 ['send started',f=>{const file=path.join(f.root,'state','cursor-wake-event-claims','prior-build.json');
  const c=JSON.parse(fs.readFileSync(file));c.receiver_stages.push('uia_send_button_invoke_start');fs.writeFileSync(file,JSON.stringify(c));}],
 ['collection changed',f=>fs.appendFileSync(path.join(f.root,'collections',f.template.task_token+'.json'),' ')],
 ['review changed',f=>{const file=path.join(f.root,'reviews',f.template.task_token+'.json');
  const r=JSON.parse(fs.readFileSync(file));r.decision='REJECTED';fs.writeFileSync(file,JSON.stringify(r));}]
])check('reviewed no-send continuation rejects '+label,f=>{
 const old=reviewedNoSendBuildFixture(f);mutate(f);const next=request(f);next.m.resolves_prior_task_token=old.token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_/);
});

for(const [name,mutate] of [
 ['wrong reviewing thread',x=>{x.manual.codex_thread_id='00000000-0000-4000-8000-000000000099'}],
 ['changed Plan hash',x=>{x.manual.plan_sha256='0'.repeat(64)}]
])check('controller-reviewed continuation rejects '+name,f=>{
 const prior=controllerReviewedPriorWithConfirmedBuild(f),manualFile=path.join(f.root,'state','cursor-wake-manual-receipts',
  f.template.task_token+'.json'),manual=JSON.parse(fs.readFileSync(manualFile,'utf8'));
 mutate({manual,prior});fs.writeFileSync(manualFile,JSON.stringify(manual));
 const before=fs.readFileSync(f.bindingFile,'utf8'),next=request(f);
 next.m.resolves_prior_task_token=f.template.task_token;
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRIOR_BUILD_WAKE_NOT_CONFIRMED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('PlanReady recipient-thread evidence arms Build while preserving uncertain sender attribution',f=>{
 const x=planReadyFixture(f);
 x.claim.status='SEND_UNCERTAIN_NO_RETRY';x.claim.receiver_exit_code=5;x.claim.receiver_ok=false;
 x.claim.receiver_send_method='UIA_INVOKE_NO_FOCUS';x.claim.receiver_focus_was_changed=false;
 x.claim.claimed_at='2026-12-19T12:00:00.000Z';x.claim.completed_at='2026-12-19T12:03:00.000Z';
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 const before=fs.readFileSync(x.claimFile,'utf8');
 recordRecipientWakeReceipt(x.m,x.e,{root:f.root,workspace:f.workspace,phase:'PlanReady',
  conversationId:x.claim.conversation_id,generationId:x.claim.generation_id,
  codexThreadId:f.template.codex_thread_id,turnId:'c1b2c3d4-1234-4234-8234-123456789abc',
  userMessageId:'d1b2c3d4-1234-4234-8234-123456789abc',turnStartedAt:'2026-12-19T12:02:00.000Z',
  payloadVariant:'LITERAL_BACKSLASH_LINES'});
 const armed=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(armed.plan_ready_confirmation,'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN');
 assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).phase,'BuildComplete');
});

check('recipient receipt rejects a turn outside the uncertain sender window',f=>{
 const p=uncertainPriorForReceipt(f);
 assert.throws(()=>recordRecipientWakeReceipt(p.m,p.e,{root:f.root,workspace:f.workspace,
  phase:'BuildComplete',conversationId:p.conversation,generationId:p.buildGeneration,
  codexThreadId:f.template.codex_thread_id,turnId:p.turnId,userMessageId:p.messageId,
  turnStartedAt:'2026-12-19T12:04:00.000Z',payloadVariant:'LITERAL_BACKSLASH_LINES'}),
  /RECIPIENT_WAKE_TURN_OUTSIDE_SEND_WINDOW/);
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-recipient-receipts',
  f.template.task_token+'.BuildComplete.json')),false);
});

check('unconfirmed PlanReady claim fails before changing the binding',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.claim.status='WAKE_RECEIVER_RUNNING_NO_RETRY';fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/PLAN_READY_WAKE_NOT_CONFIRMED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('controller-verified review receipt resumes exact busy-timeout Plan without rewriting receiver claim',f=>{
 const x=planReadyFixture(f),thread=f.template.codex_thread_id,turn='d1b2c3d4-1234-4234-8234-123456789abc';
 x.claim.status='TARGET_BUSY_IDLE_TIMEOUT';x.claim.receiver_status='TARGET_BUSY_IDLE_TIMEOUT';
 x.claim.receiver_exit_code=5;x.claim.receiver_ok=false;x.claim.receiver_stages=['expected_generation_found',
  'transcript_success_verified','target_selection_readback_complete','target_thread_busy_waiting'];
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
 recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
  generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true});
 const armed=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
 assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
 const receipt=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json'),'utf8'));
 assert.equal(receipt.source,'CONTROLLER_VERIFIED_CODEX_REVIEW');assert.equal(receipt.codex_thread_id,thread);
 assert.equal(receipt.codex_review_turn_id,turn);
});

check('controller-verified review resumes exact pre-send session model mismatch without rewriting receiver claim',f=>{
 const x=planReadyFixture(f),thread=f.template.codex_thread_id,turn='e1b2c3d4-1234-4234-8234-123456789abc';
 x.claim.status='SESSION_MODEL_MISMATCH';x.claim.receiver_status='SESSION_MODEL_MISMATCH';
 x.claim.receiver_exit_code=2;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;
 x.claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
 recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
  generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true});
 const armed=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
 assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
 const receipt=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json'),'utf8'));
 assert.equal(receipt.source,'CONTROLLER_VERIFIED_CODEX_REVIEW');assert.equal(receipt.codex_thread_id,thread);
 assert.equal(receipt.codex_review_turn_id,turn);assert.equal(receipt.auto_receiver_status,'SESSION_MODEL_MISMATCH');
});

check('controller-reviewed COMPOSER_NOT_EMPTY resumes only with explicit preserve disposition and exact no-send evidence',f=>{
 const x=planReadyFixture(f),turn='e2b2c3d4-1234-4234-8234-123456789abc';
 x.claim.status='COMPOSER_NOT_EMPTY';x.claim.receiver_status='COMPOSER_NOT_EMPTY';
 x.claim.receiver_exit_code=4;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;x.claim.receiver_send_method=null;
 x.claim.receiver_stages=['session_binding_verified','expected_generation_found','transcript_success_verified',
  'plan_binding_verified','bound_generation_validated','target_thread_idle_readback_complete',
  'target_thread_and_composer_verified','post_idle_composer_pattern_verified'];
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
 const review={...x.options,conversationId:x.claim.conversation_id,generationId:x.claim.generation_id,
  codexReviewTurnId:turn,controllerConfirmed:true};
 assert.throws(()=>recordManualPlanReadyAck(x.m,x.e,review),/MANUAL_PLAN_ACK_COMPOSER_DISPOSITION_REQUIRED/);
 recordManualPlanReadyAck(x.m,x.e,{...review,composerDisposition:'PRESERVE_UNINSPECTED'});
 const armed=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
 assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
 const receipt=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json'),'utf8'));
 assert.equal(receipt.composer_status,'COMPOSER_NOT_EMPTY');
 assert.equal(receipt.composer_disposition,'PRESERVE_UNINSPECTED');
 assert.equal(Object.hasOwn(receipt,'composer_text'),false);
});

check('COMPOSER_NOT_EMPTY review receipt rejects send-attempt or incomplete target/composer evidence',f=>{
 for(const change of ['send-attempted','missing-idle-readback']){
  const x=planReadyFixture(f),turn='f2b2c3d4-1234-4234-8234-123456789abc';
  x.claim.status='COMPOSER_NOT_EMPTY';x.claim.receiver_status='COMPOSER_NOT_EMPTY';
  x.claim.receiver_exit_code=4;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;x.claim.receiver_send_method=null;
  x.claim.receiver_stages=['session_binding_verified','expected_generation_found','transcript_success_verified',
   'plan_binding_verified','bound_generation_validated','target_thread_idle_readback_complete',
   'target_thread_and_composer_verified','post_idle_composer_pattern_verified'];
  if(change==='send-attempted'){
   x.claim.receiver_send_attempted=true;x.claim.receiver_stages.push('uia_send_button_invoke_start');
  }else x.claim.receiver_stages=x.claim.receiver_stages.filter(stage=>stage!=='target_thread_idle_readback_complete');
  fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
  assert.throws(()=>recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
   generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true,
   composerDisposition:'PRESERVE_UNINSPECTED'}),/MANUAL_PLAN_ACK_EVENT_MISMATCH/);
  assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json')),false);
 }
});

check('controller-reviewed pre-send recovery uses the shared evidence contract for a new error code',f=>{
 const x=planReadyFixture(f),turn='e3b2c3d4-1234-4234-8234-123456789abc';
 x.claim.status='FUTURE_PRE_SEND_FAILURE';x.claim.receiver_status=x.claim.status;
 x.claim.receiver_exit_code=7;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;x.claim.receiver_send_method=null;
 x.claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
 recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
  generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true});
 const armed=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(armed.plan_ready_confirmation,'MANUAL_USER_MESSAGE');
 assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
});

check('shared pre-send evidence contract rejects unknown send or no verified checkpoint',f=>{
 for(const change of ['send-start','no-checkpoint','nonterminal-checkpoint']){
  const x=planReadyFixture(f),turn='f3b2c3d4-1234-4234-8234-123456789abc';
  x.claim.status='FUTURE_PRE_SEND_FAILURE';x.claim.receiver_status=x.claim.status;
  x.claim.receiver_exit_code=7;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;x.claim.receiver_send_method=null;
  x.claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
  if(change==='send-start'){
   x.claim.receiver_stages.push('uia_send_button_invoke_start');
  }else if(change==='no-checkpoint')x.claim.receiver_stages=['script_started'];
  else x.claim.receiver_stages.push('diagnostic_only_stage');
  fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
  assert.throws(()=>recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
   generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true}),/MANUAL_PLAN_ACK_EVENT_MISMATCH/);
  assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json')),false);
 }
});

check('session model mismatch cannot be manually resumed when the exact event model differs or sending started',f=>{
 for(const sabotage of ['wrong-event-model','send-started']){
  const x=planReadyFixture(f),turn='f1b2c3d4-1234-4234-8234-123456789abc';
  x.claim.status='SESSION_MODEL_MISMATCH';x.claim.receiver_status='SESSION_MODEL_MISMATCH';
  x.claim.receiver_exit_code=2;x.claim.receiver_ok=false;x.claim.receiver_send_attempted=null;
  x.claim.receiver_stages=['script_started','trace_root_verified','plans_root_verified'];
  if(sabotage==='wrong-event-model')x.claim.event.model='other-model';
  else{x.claim.receiver_send_attempted=true;x.claim.receiver_stages.push('uia_send_button_invoke_start');}
  fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));const before=fs.readFileSync(x.claimFile,'utf8');
  assert.throws(()=>recordManualPlanReadyAck(x.m,x.e,{...x.options,conversationId:x.claim.conversation_id,
   generationId:x.claim.generation_id,codexReviewTurnId:turn,controllerConfirmed:true}),/MANUAL_PLAN_ACK_EVENT_MISMATCH/);
  assert.equal(fs.readFileSync(x.claimFile,'utf8'),before);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-manual-receipts',x.m.task_token+'.json')),false);
 }
});

check('a closed receipt-only PlanReady binding is replaced only after exact prior-token reconciliation',f=>{
 const prior=settledReceiptOnlyPlanPrior(f),before=fs.readFileSync(f.bindingFile,'utf8');
 const x=request(f);
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/PRIOR_PLAN_RECEIPT_REVIEW_REQUIRED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 x.m.resolves_prior_task_token=prior.taskToken;
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 assert.equal(result.previous_task_disposition,'PLAN_READY_RECEIPT_SETTLED');
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).preflight.prior_task_resolution_token,prior.taskToken);
});

check('receipt-only PlanReady prior with mutated claim evidence remains blocked',f=>{
 const prior=settledReceiptOnlyPlanPrior(f),x=request(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.m.resolves_prior_task_token=prior.taskToken;
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims','receipt-only-plan.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));claim.completed_at='2026-12-19T12:02:30.000Z';
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/RECEIPT_EVIDENCE_CHANGED_AFTER_SETTLEMENT/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('wrong event generation fails before changing the binding',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.claim.event.generation_id='c1b2c3d4-1234-4234-8234-123456789abc';
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/PLAN_READY_EVENT_IDENTITY_MISMATCH/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('wrong conversation fails before changing the binding',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.claim.conversation_id='c1b2c3d4-1234-4234-8234-123456789abc';
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/PLAN_READY_EVENT_IDENTITY_MISMATCH/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('wrong PlanReady model fails before changing the binding',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 x.claim.model='gemini-4-neon-high';fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/PLAN_READY_EVENT_IDENTITY_MISMATCH/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('missing task-bound Plan token fails before changing the binding',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 fs.writeFileSync(path.join(f.template.plans_directory,'verified.plan.md'),
  'TASK_ID: '+x.m.task_id+'\nPLAN_TOKEN: '+x.m.plan_token+'\n');
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('two valid task Plan artifacts fail closed',f=>{
 const x=planReadyFixture(f),before=fs.readFileSync(f.bindingFile,'utf8');
 fs.writeFileSync(path.join(f.template.plans_directory,'duplicate.plan.md'),
  'TASK_ID: '+x.m.task_id+'\nTASK_TOKEN: '+x.m.task_token+'\nPLAN_TOKEN: '+x.m.plan_token+'\n');
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('terminal wrong-model Build accepts Cursor /drive:/ workspace identity and settles once without sending',f=>{
 const prior=terminalBuildMismatchFixture(f),before=fs.readFileSync(f.bindingFile,'utf8'),
  m={task_id:prior.binding.task_id,task_token:prior.taskToken,plan_token:prior.binding.plan_token,
   mode:'Plan',model_profile:profile,build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  e={mode:'Plan',workspace:f.workspace};
 const inspected=inspectFailedBuild(m,e,{root:f.root});
 assert.equal(inspected.stage,'TERMINAL_BUILD_MODEL_MISMATCH_READY');
 assert.equal(inspected.expected_model,'gemini-4-neon-high');
 assert.equal(inspected.observed_model,'claude-opus-5-5-xhigh-fast');
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 const settled=settleFailedBuild(m,e,{root:f.root,now:()=>new Date('2026-12-20T00:00:00.000Z')});
 assert.equal(settled.stage,'TERMINAL_BUILD_FAILURE_SETTLED');
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 const record=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-failure-settlements',prior.taskToken+'.BuildComplete.json'),'utf8'));
 assert.equal(record.status,'TERMINAL_BUILD_FAILED_MODEL_MISMATCH');assert.equal(record.no_retry,true);
 assert.equal(settleFailedBuild(m,e,{root:f.root}).stage,'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED');
 assert.equal(fs.readFileSync(path.join(f.root,'state','cursor-wake-event-claims',prior.taskToken+'.PlanReady.json'),'utf8'),
  JSON.stringify(prior.claim));
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-event-claims',prior.taskToken+'.BuildComplete.json')),false);
});

check('terminal wrong-model Build settles after exact controller-reviewed PlanReady recovery without changing the timed-out claim',f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,mode:'Plan',model_profile:profile,
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},e={mode:'Plan',workspace:f.workspace};
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims',prior.taskToken+'.PlanReady.json'),
  claim={...prior.claim,status:'TARGET_BUSY_IDLE_TIMEOUT',
  receiver_status:'TARGET_BUSY_IDLE_TIMEOUT',receiver_exit_code:5,receiver_ok:false,receiver_send_attempted:null,
  receiver_stages:['expected_generation_found','transcript_success_verified','target_thread_busy_waiting']};
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const claimBefore=fs.readFileSync(claimFile,'utf8');
 const manualFile=path.join(f.root,'state','cursor-wake-manual-receipts',prior.taskToken+'.json');
 fs.mkdirSync(path.dirname(manualFile),{recursive:true});
 fs.writeFileSync(manualFile,JSON.stringify({schema_version:1,task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,
  source:'CONTROLLER_VERIFIED_CODEX_REVIEW',codex_thread_id:prior.binding.codex_thread_id,
  codex_review_turn_id:'d1b2c3d4-1234-4234-8234-123456789abc',conversation_id:prior.binding.conversation_id,
  generation_id:prior.binding.build_armed_from_generation,workspace:f.workspace,
  model:'claude-opus-5-5-xhigh-fast',plan_file:prior.planFile,plan_sha256:prior.planSha,
  auto_receiver_status:'TARGET_BUSY_IDLE_TIMEOUT',auto_receiver_exit_code:5}));
 const invocationFile=path.join(f.root,'state','cursor-build-invocations',prior.taskToken+'.json');
 const invocation=JSON.parse(fs.readFileSync(invocationFile,'utf8'));
 invocation.plan_ready_confirmation='MANUAL_USER_MESSAGE';invocation.plan_generation_id=prior.binding.build_armed_from_generation;
 fs.writeFileSync(invocationFile,JSON.stringify(invocation));
 const inspected=inspectFailedBuild(m,e,{root:f.root});
 assert.equal(inspected.stage,'TERMINAL_BUILD_MODEL_MISMATCH_READY');
 const settled=settleFailedBuild(m,e,{root:f.root});
 assert.equal(settled.stage,'TERMINAL_BUILD_FAILURE_SETTLED');
 assert.equal(fs.readFileSync(claimFile,'utf8'),claimBefore,'historical receiver claim is immutable');
 const record=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-failure-settlements',prior.taskToken+'.BuildComplete.json'),'utf8'));
 assert.match(record.evidence.source_sha256.manual_plan_receipt,/^[A-F0-9]{64}$/);
 assert.equal(record.no_retry,true);
});

check('terminal model rejection can be separately settled while its batch remains open and unreviewed',f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,mode:'Plan',model_profile:profile,
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},e={mode:'Plan',workspace:f.workspace};
 const batchFile=path.join(f.root,'batch-ledgers',prior.ledger.batch_id+'.json');
 const openLedger=JSON.parse(fs.readFileSync(batchFile,'utf8'));
 openLedger.status='OPEN';delete openLedger.closed_at;delete openLedger.closure_snapshot;delete openLedger.closure_digest;
 delete openLedger.tasks[0].resolution;delete openLedger.tasks[0].resolution_note;
 fs.writeFileSync(batchFile,JSON.stringify(openLedger));
 assert.equal(inspectFailedBuild(m,e,{root:f.root}).stage,'TERMINAL_BUILD_MODEL_MISMATCH_READY');
 const settled=settleFailedBuild(m,e,{root:f.root});
 assert.equal(settled.stage,'TERMINAL_BUILD_FAILURE_SETTLED');
 const settlementFile=path.join(f.root,'state','cursor-wake-failure-settlements',prior.taskToken+'.BuildComplete.json');
 const record=JSON.parse(fs.readFileSync(settlementFile,'utf8'));
 assert.equal(record.status,'TERMINAL_BUILD_FAILED_MODEL_MISMATCH');
 assert.ok(record.evidence.source_sha256.batch_membership);
 assert.equal(JSON.parse(fs.readFileSync(batchFile,'utf8')).status,'OPEN','failure settlement does not close or accept the batch');
 const changedLedger=JSON.parse(fs.readFileSync(batchFile,'utf8'));changedLedger.updated_at='later';
 fs.writeFileSync(batchFile,JSON.stringify(changedLedger));
 assert.equal(inspectFailedBuild(m,e,{root:f.root}).stage,'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED');
 const closedLedger={...changedLedger,status:'CLOSED',closed_at:'2026-12-22T00:00:00.000Z',
  tasks:[{...changedLedger.tasks[0],resolution:'NEEDS_FOLLOWUP',resolution_note:'Build model mismatch'}],
  closure_snapshot:prior.ledger.closure_snapshot};
 closedLedger.closure_digest=crypto.createHash('sha256').update(JSON.stringify(closedLedger.closure_snapshot)).digest('hex').toUpperCase();
 fs.writeFileSync(batchFile,JSON.stringify(closedLedger));
 assert.equal(inspectFailedBuild(m,e,{root:f.root}).stage,'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED',
  'later ordinary batch closure does not invalidate a prior failure settlement');
});

for(const [name,alter] of [
 ['wrong reviewing thread',receipt=>receipt.codex_thread_id='a1b2c3d4-1234-4234-8234-123456789abc'],
 ['malformed reviewing turn',receipt=>receipt.codex_review_turn_id='not-a-turn'],
 ['wrong Plan hash',receipt=>receipt.plan_sha256='0'.repeat(64)],
 ['send-start evidence',receipt=>receipt.codex_review_turn_id=receipt.codex_review_turn_id]
])check('controller-reviewed terminal settlement rejects '+name,f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,mode:'Plan',model_profile:profile,
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},e={mode:'Plan',workspace:f.workspace};
 const claim={...prior.claim,status:'TARGET_BUSY_IDLE_TIMEOUT',receiver_status:'TARGET_BUSY_IDLE_TIMEOUT',
  receiver_exit_code:5,receiver_ok:false,receiver_send_attempted:null,
  receiver_stages:['expected_generation_found','transcript_success_verified','target_thread_busy_waiting']};
 if(name==='send-start evidence')claim.receiver_stages.push('uia_send_button_invoke_start');
 alter(claim);
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims',prior.taskToken+'.PlanReady.json');
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 const manualFile=path.join(f.root,'state','cursor-wake-manual-receipts',prior.taskToken+'.json');
 fs.mkdirSync(path.dirname(manualFile),{recursive:true});
 const receipt={schema_version:1,task_id:prior.binding.task_id,task_token:prior.taskToken,plan_token:prior.binding.plan_token,
  status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,source:'CONTROLLER_VERIFIED_CODEX_REVIEW',
  codex_thread_id:prior.binding.codex_thread_id,codex_review_turn_id:'d1b2c3d4-1234-4234-8234-123456789abc',
  conversation_id:prior.binding.conversation_id,generation_id:prior.binding.build_armed_from_generation,
  workspace:f.workspace,model:'claude-opus-5-5-xhigh-fast',plan_file:prior.planFile,plan_sha256:prior.planSha,
  auto_receiver_status:'TARGET_BUSY_IDLE_TIMEOUT',auto_receiver_exit_code:5};
 if(name!=='send-start evidence')alter(receipt);
 fs.writeFileSync(manualFile,JSON.stringify(receipt));
 const invocationFile=path.join(f.root,'state','cursor-build-invocations',prior.taskToken+'.json');
 const invocation=JSON.parse(fs.readFileSync(invocationFile,'utf8'));
 invocation.plan_ready_confirmation='MANUAL_USER_MESSAGE';invocation.plan_generation_id=prior.binding.build_armed_from_generation;
 fs.writeFileSync(invocationFile,JSON.stringify(invocation));
 assert.throws(()=>settleFailedBuild(m,e,{root:f.root}),/BUILD_FAILURE_PLAN_BINDING_MISMATCH/);
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-failure-settlements',prior.taskToken+'.BuildComplete.json')),false);
});

for(const [name,overrides,expected] of [
 ['correct model is not a failed Build', {collection:{response_evidence:{model:'gemini-4-neon-high'}}},'BUILD_FAILURE_TERMINAL_RESPONSE_NOT_PROVEN'],
 ['wrong Cursor conversation is rejected', {collection:{identity:{conversation_id:'a1b2c3d4-1234-4234-8234-123456789abc'}}},'BUILD_FAILURE_TERMINAL_RESPONSE_NOT_PROVEN'],
 ['response generation mismatch is rejected', {collection:{response_evidence:{generation_id:'a1b2c3d4-1234-4234-8234-123456789abc'}}},'BUILD_FAILURE_TERMINAL_RESPONSE_NOT_PROVEN'],
 ['uncertain Build invocation is not terminal evidence', {invocation:{status:'BUILD_CLICK_UNCERTAIN_NO_RETRY'}},'BUILD_FAILURE_INVOCATION_NOT_CONFIRMED']
])check(name,f=>{
 const prior=terminalBuildMismatchFixture(f,overrides),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,model_profile:profile,
  mode:'Plan',build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  e={mode:'Plan',workspace:f.workspace},before=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>settleFailedBuild(m,e,{root:f.root}),new RegExp(expected));
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-failure-settlements',prior.taskToken+'.BuildComplete.json')),false);
});

check('wrong Plan session or generation and duplicate Build claim cannot settle',f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,model_profile:profile,
  mode:'Plan',build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  e={mode:'Plan',workspace:f.workspace};
 const claimFile=path.join(f.root,'state','cursor-wake-event-claims',prior.taskToken+'.PlanReady.json');
 const claim=JSON.parse(fs.readFileSync(claimFile,'utf8'));claim.conversation_id='a1b2c3d4-1234-4234-8234-123456789abc';
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 assert.throws(()=>settleFailedBuild(m,e,{root:f.root}),/BUILD_FAILURE_PLAN_BINDING_MISMATCH/);
 claim.conversation_id=prior.binding.conversation_id;claim.generation_id='a1b2c3d4-1234-4234-8234-123456789abc';
 fs.writeFileSync(claimFile,JSON.stringify(claim));
 assert.throws(()=>settleFailedBuild(m,e,{root:f.root}),/BUILD_FAILURE_PLAN_BINDING_MISMATCH/);
 claim.generation_id=prior.binding.build_armed_from_generation;fs.writeFileSync(claimFile,JSON.stringify(claim));
 fs.writeFileSync(path.join(path.dirname(claimFile),prior.taskToken+'.BuildComplete.json'),JSON.stringify({...claim,phase:'BuildComplete'}));
 assert.throws(()=>settleFailedBuild(m,e,{root:f.root}),/BUILD_FAILURE_EVENT_CLAIMS_CONFLICT/);
});

check('next task requires exact prior-token reconciliation and archives the old binding before rotation',f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,model_profile:profile,
  mode:'Plan',build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  e={mode:'Plan',workspace:f.workspace};
 settleFailedBuild(m,e,{root:f.root});
 const x=request(f),before=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/PRIOR_BUILD_FAILURE_REVIEW_REQUIRED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),JSON.stringify(before));
 x.m.resolves_prior_task_token=prior.taskToken;
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 assert.equal(result.previous_task_disposition,'TERMINAL_BUILD_FAILURE_MODEL_MISMATCH_SETTLED');
 const archive=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-binding-history',prior.taskToken+'.json'),'utf8'));
 assert.equal(archive.task_token,prior.taskToken);assert.equal(archive.binding_sha256,
  crypto.createHash('sha256').update(JSON.stringify(before)).digest('hex').toUpperCase());
 assert.equal(JSON.parse(fs.readFileSync(f.bindingFile,'utf8')).task_token,x.m.task_token);
});

check('settled prior task can bind a different registered workspace only with an explicit Codex target',f=>{
 const prior=terminalBuildMismatchFixture(f),oldManifest={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,model_profile:profile,mode:'Plan',
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  oldEnvelope={mode:'Plan',workspace:f.workspace};
 settleFailedBuild(oldManifest,oldEnvelope,{root:f.root});
 const x=request(f),nextWorkspace=path.join(f.root,'next-project');
 fs.mkdirSync(path.join(nextWorkspace,'.cursor'),{recursive:true});
 writeWakeHooks(nextWorkspace);
 x.m.resolves_prior_task_token=prior.taskToken;
 x.e.workspace=nextWorkspace;x.options.workspace=nextWorkspace;
 x.options.workspaceIdForFn=()=> 'main';
 const activeBefore=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/CROSS_WORKSPACE_CODEX_TARGET_REQUIRED/);
 x.m.codex_thread_id='22222222-2222-4222-8222-222222222222';
 x.m.codex_thread_title='Learning Tool Codex';
 x.options.cursorPlansDirectory=f.template.plans_directory;
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,{...x.options,workspaceIdForFn:()=>null}),
  /WAKE_TARGET_WORKSPACE_NOT_REGISTERED/);
 const before=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),activeBefore);
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,{...x.options,cursorPlansDirectory:path.join(f.root,'unverified-plans')}),
  /CROSS_WORKSPACE_PLAN_DIRECTORY_UNVERIFIED/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),JSON.stringify(before));
 const result=preparePlanWakeBinding(x.m,x.e,x.options);
 const active=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 assert.equal(result.previous_task_disposition,'TERMINAL_BUILD_FAILURE_MODEL_MISMATCH_SETTLED');
 assert.equal(active.expected_workspace,nextWorkspace);
 assert.equal(active.plans_directory,f.template.plans_directory);
 assert.equal(active.codex_thread_id,x.m.codex_thread_id);
 assert.equal(readTaskBinding(f.root,prior.taskToken).task_id,prior.binding.task_id);
});

check('unresolved prior binding still blocks a different workspace before rotation',f=>{
 const prior=terminalBuildMismatchFixture(f),x=request(f),nextWorkspace=path.join(f.root,'next-project');
 fs.mkdirSync(path.join(nextWorkspace,'.cursor'),{recursive:true});
 writeWakeHooks(nextWorkspace);
 x.m.codex_thread_id='22222222-2222-4222-8222-222222222222';
 x.m.codex_thread_title='Learning Tool Codex';
 x.e.workspace=nextWorkspace;x.options.workspace=nextWorkspace;
 x.options.workspaceIdForFn=()=> 'main';x.options.cursorPlansDirectory=f.template.plans_directory;
 const before=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 assert.equal(readTaskBinding(f.root,prior.taskToken),null);
});

check('evidence mutation after failure settlement blocks next-task binding replacement',f=>{
 const prior=terminalBuildMismatchFixture(f),m={task_id:prior.binding.task_id,task_token:prior.taskToken,
  plan_token:prior.binding.plan_token,mode:'Plan',model_profile:profile,
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}},
  e={mode:'Plan',workspace:f.workspace};
 settleFailedBuild(m,e,{root:f.root});
 const collectionFile=path.join(f.root,'collections',prior.taskToken+'.json'),collection=JSON.parse(fs.readFileSync(collectionFile,'utf8'));
 collection.response_evidence.final_response_text='Mutated after settlement.';
 fs.writeFileSync(collectionFile,JSON.stringify(collection,null,2)+'\n');
 const x=request(f);x.m.resolves_prior_task_token=prior.taskToken;const before=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/BUILD_FAILURE_COLLECTION_COMMIT_MISMATCH/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-binding-history',prior.taskToken+'.json')),false);
});

check('production CLI exposes read-only inspect and explicit one-shot failure settlement',f=>{
 const prior=terminalBuildMismatchFixture(f,{},CODE_ROOT);
 const task=prior.taskToken,taskId=prior.binding.task_id,planToken=prior.binding.plan_token;
 const manifest={schema_version:1,task_token:task,task_id:taskId,batch_id:prior.task.batch_id,
  purpose:'Verify explicit terminal Build failure recovery.',mode:'Plan',workspace:CODE_ROOT,mutation:'READ_ONLY',
  allowed_write_files:[],deliverables:['Bound failure settlement'],max_tool_calls:8,max_debug_cycles:0,
  plan_token:planToken,model_profile:profile,
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}};
 fs.mkdirSync(path.join(f.root,'dispatch-plans'),{recursive:true});fs.mkdirSync(path.join(f.root,'dispatch-prompts'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'dispatch-plans',task+'.json'),JSON.stringify(manifest));
 fs.writeFileSync(path.join(f.root,'dispatch-prompts',task+'.md'),
  'Inspect and settle this existing terminal wrong-model Build using only recorded evidence. '.repeat(3));
 const script=path.join(CODE_ROOT,'src','dispatch','controller-dispatch-task.js'),
  env={...process.env,CONTROLLER_LOOP_ROOT:f.root};
 const run=action=>spawnSync(process.execPath,[script,action,task],{cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:10000,env});
 const inspect=run('inspect-failed-build');assert.equal(inspect.status,0,inspect.stderr||inspect.stdout);
 assert.equal(JSON.parse(inspect.stdout).stage,'TERMINAL_BUILD_MODEL_MISMATCH_READY');
 assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-failure-settlements',task+'.BuildComplete.json')),false);
 const settle=run('settle-failed-build');assert.equal(settle.status,0,settle.stderr||settle.stdout);
 assert.equal(JSON.parse(settle.stdout).stage,'TERMINAL_BUILD_FAILURE_SETTLED');
});

check('repeated arm-build is idempotent for the same PlanReady event',f=>{
 const {x}=armBuild(f);
 const before=fs.readFileSync(f.bindingFile,'utf8');
 const again=armBuildWakeBinding(x.m,x.e,x.options);
 assert.equal(again.stage,'BUILD_WAKE_ALREADY_ARMED');
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),before);
});

check('BuildComplete binding for another generation cannot be reused',f=>{
 const {x}=armBuild(f),before=JSON.parse(fs.readFileSync(f.bindingFile,'utf8'));
 before.build_armed_from_generation='c1b2c3d4-1234-4234-8234-123456789abc';
 fs.writeFileSync(f.bindingFile,JSON.stringify(before));
 const mismatched=fs.readFileSync(f.bindingFile,'utf8');
 assert.throws(()=>armBuildWakeBinding(x.m,x.e,x.options),/ACTIVE_WAKE_BINDING_SCOPE_MISMATCH/);
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),mismatched);
});

check('fixed-file arm-build CLI binds the observed Plan event and is idempotent',f=>{
 const x=planReadyFixture(f),task=x.m;
 x.e.workspace=CODE_ROOT;
 x.binding.expected_workspace=CODE_ROOT;
 x.claim.workspace=CODE_ROOT;
 fs.writeFileSync(f.bindingFile,JSON.stringify(x.binding));
 fs.writeFileSync(x.claimFile,JSON.stringify(x.claim));
 const manifest={schema_version:1,task_token:task.task_token,task_id:task.task_id,
  batch_id:'DOT_INFRA_36_PREARM_BATCH_20261219_09',purpose:'Verify the fixed Build arming entry safely.',
  model_profile:profile,allowed_write_files:[],deliverables:['A verified Build wake binding'],
  mutation:'READ_ONLY',max_tool_calls:8,max_debug_cycles:0,mode:'Plan',workspace:CODE_ROOT,
  plan_token:task.plan_token};
 fs.mkdirSync(path.join(f.root,'dispatch-plans'),{recursive:true});
 fs.mkdirSync(path.join(f.root,'dispatch-prompts'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'dispatch-plans',task.task_token+'.json'),JSON.stringify(manifest));
 fs.writeFileSync(path.join(f.root,'dispatch-prompts',task.task_token+'.md'),
  'Run this bounded read-only verification of the already confirmed Plan event. Do not edit files or invoke Build. '.repeat(3));
 const script=path.join(CODE_ROOT,'src','dispatch','controller-dispatch-task.js');
 const env={...process.env,CONTROLLER_LOOP_ROOT:f.root};
 const run=()=>spawnSync(process.execPath,[script,'arm-build',task.task_token],
  {cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:10000,env});
 const first=run();
 assert.equal(first.status,0,first.stderr||first.stdout);
 assert.equal(JSON.parse(first.stdout).stage,'BUILD_WAKE_ARMED');
 const armed=fs.readFileSync(f.bindingFile,'utf8');
 assert.equal(JSON.parse(armed).conversation_id,x.claim.conversation_id);
 assert.equal(JSON.parse(armed).build_armed_from_generation,x.claim.generation_id);
 const second=run();
 assert.equal(second.status,0,second.stderr||second.stdout);
 assert.equal(JSON.parse(second.stdout).stage,'BUILD_WAKE_ALREADY_ARMED');
 assert.equal(fs.readFileSync(f.bindingFile,'utf8'),armed);
 assert.equal(fs.existsSync(path.join(f.root,'state','dispatch-auto',task.task_token+'.json')),false);
});

check('pre-submit CDP failure requires closed no-retry Batch then releases only the exact prior binding',f=>{
 const prior=preSubmitModelEditFailure(f);
 const m={task_id:prior.taskId,task_token:prior.taskToken,plan_token:prior.planToken,model_profile:profile};
 const e={mode:'Plan',workspace:f.workspace,model_profile:profile};
 assert.equal(inspectPreSubmitFailure(m,e,{root:f.root}).stage,'PRE_SUBMIT_FAILURE_BATCH_OPEN');
 assert.throws(()=>settlePreSubmitFailure(m,e,{root:f.root}),/PRE_SUBMIT_FAILURE_BATCH_MUST_BE_CLOSED/);
 batchSupervisor.resolve(f.root,prior.batchId,prior.taskToken,'INTERRUPTED_UNVERIFIED',
  'Runner exited before verified mode and composer write; no prompt send receipt; no-retry preserved.');
 batchSupervisor.close(f.root,prior.batchId);
 assert.equal(inspectPreSubmitFailure(m,e,{root:f.root}).stage,'PRE_SUBMIT_FAILURE_READY');
 assert.equal(settlePreSubmitFailure(m,e,{root:f.root}).stage,'PRE_SUBMIT_FAILURE_SETTLED');
 assert.equal(settlePreSubmitFailure(m,e,{root:f.root}).stage,'PRE_SUBMIT_FAILURE_ALREADY_SETTLED');
 const next=request(f,{m:{task_id:'DOT-INFRA-38-RUNTIME-20261219-1852-NEXT',
  task_token:'DOT_INFRA_38_RUNTIME_20261219_1852_NEXT',plan_token:'PLAN_INFRA_38_RUNTIME_20261219_1852_NEXT',
  model_profile:profile,resolves_prior_task_token:prior.taskToken},
  e:{mode:'Plan',workspace:f.workspace,model_profile:profile}});
 assert.equal(preparePlanWakeBinding(next.m,next.e,next.options).previous_task_disposition,
  'PRE_SUBMIT_DISPATCH_FAILURE_SETTLED_NO_REPLAY');
 assert.ok(fs.existsSync(path.join(f.root,'state','cursor-wake-binding-history',prior.taskToken+'.json')),
  'prior binding is archived before a new task replaces it');
});

check('pre-submit failure settlement rejects send-stage, dispatch receipt, claim, and changed evidence',f=>{
 const prior=preSubmitModelEditFailure(f),m={task_id:prior.taskId,task_token:prior.taskToken,
  plan_token:prior.planToken,model_profile:profile},e={mode:'Plan',workspace:f.workspace,model_profile:profile};
 const journal=path.join(f.root,'state','cursor-focus-free',prior.taskToken+'.json');
 const before=JSON.parse(fs.readFileSync(journal,'utf8'));
 fs.writeFileSync(journal,JSON.stringify({...before,failed_from:'SUBMITTING'}));
 assert.throws(()=>inspectPreSubmitFailure(m,e,{root:f.root}),/PRE_SUBMIT_FAILURE_STAGE_NOT_PROVEN/);
 fs.writeFileSync(journal,JSON.stringify(before));
 const receipt=path.join(f.root,'dispatches',prior.taskToken+'.json');
 fs.mkdirSync(path.dirname(receipt),{recursive:true});fs.writeFileSync(receipt,JSON.stringify({status:'SUBMITTED'}));
 assert.throws(()=>inspectPreSubmitFailure(m,e,{root:f.root}),/PRE_SUBMIT_FAILURE_DISPATCH_RECEIPT_EXISTS/);
 fs.rmSync(receipt);
 const claims=path.join(f.root,'state','cursor-wake-event-claims');fs.mkdirSync(claims,{recursive:true});
 fs.writeFileSync(path.join(claims,'conflict.json'),JSON.stringify({task_token:prior.taskToken}));
 assert.throws(()=>inspectPreSubmitFailure(m,e,{root:f.root}),/PRE_SUBMIT_FAILURE_EVENT_CLAIM_EXISTS/);
 fs.rmSync(path.join(claims,'conflict.json'));
 batchSupervisor.resolve(f.root,prior.batchId,prior.taskToken,'INTERRUPTED_UNVERIFIED','No verified prompt submission.');
 batchSupervisor.close(f.root,prior.batchId);
 settlePreSubmitFailure(m,e,{root:f.root});
 fs.writeFileSync(journal,JSON.stringify({...before,failure_code:'changed'}));
 const next=request(f,{m:{task_id:'DOT-INFRA-38-RUNTIME-20261219-1852-NEXT',
  task_token:'DOT_INFRA_38_RUNTIME_20261219_1852_NEXT',plan_token:'PLAN_INFRA_38_RUNTIME_20261219_1852_NEXT',
  model_profile:profile,resolves_prior_task_token:prior.taskToken},
  e:{mode:'Plan',workspace:f.workspace,model_profile:profile}});
 assert.throws(()=>preparePlanWakeBinding(next.m,next.e,next.options),/PRE_SUBMIT_FAILURE_STAGE_NOT_PROVEN/);
});

console.log('RESULT: '+passed+' passed, 0 failed');

require('node:test')('pool binding preparation consumes the caller lease without acquiring it twice',()=>{
 const f=fixture({previousClaims:false}),x=request(f),store=require('../../src/core/worker-pool-store.js');
 const old=process.env.CONTROLLER_LOOP_WS_MAIN;process.env.CONTROLLER_LOOP_WS_MAIN=f.workspace;
 try{
  const resource={worker_id:'test-worker',project_id:'test-project',workspace_id:'main',
   workspace_path:f.workspace,controller_id:'test-controller',status:'REGISTERED'};
  store.writeConfig(f.root,{schema_version:1,capacity:1,resources:[resource]});
  x.e={...x.e,task_id:x.m.task_id,task_token:x.m.task_token};
  const identity={...resource,task_id:x.m.task_id,task_token:x.m.task_token};
  assert.throws(()=>preparePlanWakeBinding(x.m,x.e,x.options),/POOL_LEASE_MISSING/);
  assert.equal(store.acquireSlotLease(f.root,identity).ok,true);
  assert.equal(preparePlanWakeBinding(x.m,x.e,x.options).previous_task_disposition,'PREVIOUS_BINDING_UNSTARTED');
  assert.equal(store.releaseSlotLease(f.root,identity).ok,true);
 }finally{
  if(old===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=old;
  fs.rmSync(f.root,{recursive:true,force:true});
 }
});
