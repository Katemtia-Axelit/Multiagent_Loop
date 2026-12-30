'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {revisionPrompt,revisionPlanMatchesBinding,verifiedRevisionTarget,submitRevision}=require('../../src/driver/submit-reviewed-plan-revision');
const marker='PLAN_REVISION_REQUEST_11111111-1111-4111-8111-111111111111';
const token='DOT_TEST_TASK_20261226',plan='DOT_TEST_PLAN_20261226',id='DOT-TEST-TASK-20261226';
test('revision requires the observed Cursor target of the exact cross-executor lease',()=>{
 const lease={worker_id:'agy-learning-worker-4',workspace_path:'C:/fixture/learn',
  window_id:'7082242',cdp_page_id:'DF4B47C67376EC26A4874A02BDA8480F',browser_key:'browser',target_key:'target'};
 const target={...lease,executor:'cursor',identity_observed:true,owner_pid:123,process_started_at:'2026-12-28T00:00:00Z'};
 const options={target,windowId:lease.window_id,cdpPageId:lease.cdp_page_id,browserKey:lease.browser_key,targetKey:lease.target_key};
 assert.equal(verifiedRevisionTarget(options,lease),target);
 for(const k of ['window_id','cdp_page_id','browser_key','target_key']){
  assert.throws(()=>verifiedRevisionTarget(options,{...lease,[k]:null}),/REVISION_LEASE_TARGET_MISMATCH/);
  assert.throws(()=>verifiedRevisionTarget(options,{...lease,[k]:'other'}),/REVISION_LEASE_TARGET_MISMATCH/);
 }
 assert.throws(()=>verifiedRevisionTarget({...options,target:{...target,worker_id:'other'}},lease),/REVISION_TARGET_UNPROVEN/);
 assert.throws(()=>verifiedRevisionTarget({...options,target:{...target,executor:'agy-cli'}},lease),/REVISION_TARGET_UNPROVEN/);
 assert.throws(()=>verifiedRevisionTarget({...options,target:{...target,identity_observed:false}},lease),/REVISION_TARGET_UNPROVEN/);
 assert.throws(()=>verifiedRevisionTarget({...options,target:{...target,owner_pid:null}},lease),/REVISION_PHYSICAL_IDENTITY_UNPROVEN/);
});
test('revision prompt preserves task and exact Plan token without requesting a Build',()=>{
 const prompt=revisionPrompt(marker,token,id,plan,'Limit changes to the approved application files.');
 assert.ok(prompt.startsWith(marker+'\nTASK_TOKEN: '+token+'\nTASK_ID: '+id+'\n'));
 assert.ok(prompt.includes('\nPLAN_TOKEN: '+plan+'\n'));
 assert.ok(prompt.includes('Do not Build'));
});
test('rejects ambiguous markers, missing contracts and nested revision requests',()=>{
 assert.throws(()=>revisionPrompt('bad',token,id,plan,'A sufficiently long request'));
 assert.throws(()=>revisionPrompt(marker,token,id,'','A sufficiently long request'));
 assert.throws(()=>revisionPrompt(marker,token,id,plan,'A request with '+marker));
});
test('no controller confirmation fails before any file or UI operation',async()=>{
 await assert.rejects(submitRevision(token,'A'.repeat(64),'11111111-1111-4111-8111-111111111111','missing',false),
  /REVISION_REVIEW_REQUIRED/);
});
test('reviewed revision accepts a pending conversation only with a verified exact Plan identity',()=>{
 const conversation='11111111-1111-4111-8111-111111111111',sha='A'.repeat(64);
 const proof={conversation_id:conversation,plan_sha256:sha};
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:null},sha),true);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:conversation},sha),true);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:'other'},sha),false);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:null},'B'.repeat(64)),false);
 assert.equal(revisionPlanMatchesBinding({...proof,conversation_id:null},{conversation_id:null},sha),false);
});

function loadDriverWithRoots({root,traceRoot,projectsRoot}){
 const prev={r:process.env.CONTROLLER_LOOP_ROOT,t:process.env.CONTROLLER_LOOP_TRACE_ROOT,p:process.env.CONTROLLER_LOOP_PROJECTS_ROOT};
 const targets=['../../src/core/paths.js','../../src/core/plan-artifact-proof.js','../../src/core/cursor-task-transcript.js',
  '../../src/core/reviewed-plan-evidence.js','../../src/core/worker-pool-store.js','../../src/driver/submit-reviewed-plan-revision.js'];
 const saved=new Map();
 for(const rel of targets){const k=require.resolve(rel);saved.set(k,require.cache[k]);delete require.cache[k];}
 process.env.CONTROLLER_LOOP_ROOT=root;process.env.CONTROLLER_LOOP_TRACE_ROOT=traceRoot;process.env.CONTROLLER_LOOP_PROJECTS_ROOT=projectsRoot;
 const driver=require('../../src/driver/submit-reviewed-plan-revision.js');
 const pool=require('../../src/core/worker-pool-store.js');
 return {
  driver,pool,
  restore(){
   for(const [k,v] of saved.entries()){if(v)require.cache[k]=v;else delete require.cache[k];}
   if(prev.r===undefined)delete process.env.CONTROLLER_LOOP_ROOT;else process.env.CONTROLLER_LOOP_ROOT=prev.r;
   if(prev.t===undefined)delete process.env.CONTROLLER_LOOP_TRACE_ROOT;else process.env.CONTROLLER_LOOP_TRACE_ROOT=prev.t;
   if(prev.p===undefined)delete process.env.CONTROLLER_LOOP_PROJECTS_ROOT;else process.env.CONTROLLER_LOOP_PROJECTS_ROOT=prev.p;
  }
 };
}

test('unboundTypo prove and submitRevision enforce confirmation, single-shot claim, exclusive pool slot, and eligibility',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'submit-unbound-typo-'));
 t.mock.method(os,'homedir',()=>tmp);
 const root=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),projectsRoot=path.join(tmp,'projects');
 const plansDir=path.join(tmp,'.cursor','plans');
 const loaded=loadDriverWithRoots({root,traceRoot,projectsRoot});
 try{
  const tok='DOT_INFRA_DRV_UNBOUND_20261229_0250';
  const typo='DOT_INFRA_DRV_UNBOUNE_20261229_0250';
  const id='DOT-INFRA-DRV-UNBOUND-20261229-0250';
  const pt='DOT_INFRA_DRV_UNBOUND_PLAN_20261229_0250';
  const cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333',workspace=path.join(tmp,'ws','proj');
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${tok}\nPLAN_TOKEN: ${pt}\n`;
  const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(root,'tasks',tok+'.json');
  put(taskFile,{task_token:tok,task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   phase_model_profiles:{plan:{model:'GPT-6.2 Astra',reasoning:'Max',fast:false,context:'272K'}}});
  put(path.join(root,'dispatch-plans',tok+'.json'),{task_token:tok,task_id:id,plan_token:pt});
  put(path.join(root,'dispatches',tok+'.json'),{status:'SUBMITTED',task_token:tok,task_id:id,requested_mode:'Plan',
   verified_mode:'Plan',no_retry:true,conversation_id:cid,envelope_sha256:sha(fs.readFileSync(taskFile)),updated_at:new Date(Date.now()-10000).toISOString()});
  put(path.join(root,'state',tok+'.json'),{task_token:tok,state:'NO_HANDOFF'});
  const binding={state:'ARMED',phase:'PlanReady',no_retry:true,task_id:id,task_token:tok,plan_token:pt,
   codex_thread_id:thread,expected_workspace:workspace,plans_directory:plansDir,conversation_id:cid,
   plan_expected_model:'gpt-6.2-astra-max',binding_scope_version:1};
  put(path.join(root,'state','cursor-wake-bindings',tok+'.json'),{schema_version:1,scope_version:1,
   record_kind:'BINDING_SNAPSHOT',task_id:id,task_token:tok,workspace,phase:'PlanReady',conversation_id:cid,binding});
  const planBody=`# Plan\nTASK_ID: ${id}\nTASK_TOKEN: ${typo}\nPLAN_TOKEN: ${pt}`;
  const planFile=path.join(plansDir,'drv.plan.md');
  put(planFile,'---\nname: Driver Typo Plan\nisProject: false\n---\n\n'+planBody+'\n');
  const origSha=sha(fs.readFileSync(planFile));
  const tx=path.join(projectsRoot,'proj','agent-transcripts',cid,cid+'.jsonl');
  put(tx,[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{name:'Driver Typo Plan',plan:planBody}}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ].join('\n')+'\n');
  const traceDir=path.join(traceRoot,'proj',cid);
  put(path.join(traceDir,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',conversation_id:cid,
   generation_id:gen,model:'gpt-6.2-astra-max',workspace_root:workspace,transcript_path:tx,timestamp:new Date().toISOString(),text:''})+'\n');
  put(path.join(traceDir,'handoffs','h.md'),`| Conversation ID | ${cid} |\n| Generation ID | ${gen} |\n`);

  let leases=[{state:'ACTIVE',task_token:tok,task_id:id,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  let locks=[{task_token:tok,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  t.mock.method(loaded.pool,'readLeases',()=>leases);
  t.mock.method(loaded.pool,'readWorkspaceLocks',()=>locks);

  await assert.rejects(loaded.driver.submitRevision(tok,origSha,thread,'missing',false,{unboundTypo:true}),/REVISION_REVIEW_REQUIRED/);
  const proved=loaded.driver.prove(tok,origSha,{unboundTypo:true});
  assert.equal(proved.proof.typo_token,typo);
  assert.equal(proved.proof.accepted,false);

  // Negative: missing slot, existing intent, existing collection/review/build, TOKEN_MISMATCH.
  leases=[];
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundTypo:true}),/REVISION_SLOT_NOT_EXCLUSIVE/);
  leases=[{state:'ACTIVE',task_token:tok,task_id:id,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  put(path.join(root,'recovery-evidence',tok+'.plan-revision-intent.json'),{});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundTypo:true}),/REVISION_ALREADY_CLAIMED_NO_RETRY/);
  fs.unlinkSync(path.join(root,'recovery-evidence',tok+'.plan-revision-intent.json'));
  put(path.join(root,'collections',tok+'.json'),{});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundTypo:true}),/UNBOUND_TYPO_REVISION_NOT_ELIGIBLE/);
  fs.unlinkSync(path.join(root,'collections',tok+'.json'));
  put(path.join(root,'state',tok+'.json'),{task_token:tok,state:'TOKEN_MISMATCH'});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundTypo:true}),/UNBOUND_TYPO_DISPATCH_OR_STATE_INVALID/);
 }finally{loaded.restore();fs.rmSync(tmp,{recursive:true,force:true})}
});

test('unboundMissingTaskId prove and submitRevision enforce confirmation, unique no-send claim, no Build, exclusive pool slot, and eligibility',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'submit-unbound-missing-id-'));
 t.mock.method(os,'homedir',()=>tmp);
 const root=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),projectsRoot=path.join(tmp,'projects');
 const plansDir=path.join(tmp,'.cursor','plans');
 const loaded=loadDriverWithRoots({root,traceRoot,projectsRoot});
 try{
  const tok='DOT_INFRA_DRV_MISSID_20261230_1440';
  const id='DOT-INFRA-DRV-MISSID-20261230-1440';
  const pt='DOT_INFRA_DRV_MISSID_PLAN_20261230_1440';
  const cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333',workspace=path.join(tmp,'ws','proj');
  const model='gemini-helium-high';
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${tok}\nPLAN_TOKEN: ${pt}\n`;
  const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(root,'tasks',tok+'.json');
  put(taskFile,{task_token:tok,task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   phase_model_profiles:{plan:{model:'Gemini Helium',reasoning:'High',fast:false,context:'default'}}});
  put(path.join(root,'dispatch-plans',tok+'.json'),{task_token:tok,task_id:id,plan_token:pt});
  put(path.join(root,'dispatches',tok+'.json'),{status:'SUBMITTED',task_token:tok,task_id:id,requested_mode:'Plan',
   verified_mode:'Plan',no_retry:true,conversation_id:cid,envelope_sha256:sha(fs.readFileSync(taskFile)),updated_at:new Date(Date.now()-10000).toISOString()});
  put(path.join(root,'state',tok+'.json'),{task_token:tok,state:'NO_HANDOFF'});
  const binding={state:'ARMED',phase:'PlanReady',no_retry:true,task_id:id,task_token:tok,plan_token:pt,
   codex_thread_id:thread,expected_workspace:workspace,plans_directory:plansDir,conversation_id:cid,
   plan_expected_model:model,binding_scope_version:1};
  const bindingFile=path.join(root,'state','cursor-wake-bindings',tok+'.json');
  const writeBinding=(patch={})=>put(bindingFile,{schema_version:1,scope_version:1,
   record_kind:'BINDING_SNAPSHOT',task_id:id,task_token:tok,workspace,phase:'PlanReady',conversation_id:cid,binding:{...binding,...patch}});
  writeBinding();
  const baseClaim={task_id:id,task_token:tok,phase:'PlanReady',no_retry:true,conversation_id:cid,generation_id:gen,
   model,workspace,status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',receiver_status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',
   receiver_exit_code:3,receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified'],
   event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:gen,model,workspace_roots:[workspace]},
   binding:{task_id:id,task_token:tok,plan_token:pt,codex_thread_id:thread,expected_model:model,
    expected_workspace:workspace,conversation_id:cid}};
  const claimFile=path.join(root,'state','cursor-wake-event-claims',gen+'.json');
  put(claimFile,baseClaim);
  const expectedClaimSha=sha(fs.readFileSync(claimFile));
  const planBody=`# Plan\nTASK_TOKEN: ${tok}\nPLAN_TOKEN: ${pt}`;
  const planFile=path.join(plansDir,'drv-missing-id.plan.md');
  put(planFile,'---\nname: Driver Missing Id Plan\nisProject: false\n---\n\n'+planBody+'\n');
  const origSha=sha(fs.readFileSync(planFile));
  const tx=path.join(projectsRoot,'proj','agent-transcripts',cid,cid+'.jsonl');
  put(tx,[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{name:'Driver Missing Id Plan',plan:planBody}}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ].join('\n')+'\n');
  const traceDir=path.join(traceRoot,'proj',cid);
  put(path.join(traceDir,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',conversation_id:cid,
   generation_id:gen,model,workspace_root:workspace,transcript_path:tx,timestamp:new Date().toISOString(),text:''})+'\n');
  put(path.join(traceDir,'handoffs','h.md'),`| Conversation ID | ${cid} |\n| Generation ID | ${gen} |\n`);

  let leases=[{state:'ACTIVE',task_token:tok,task_id:id,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  let locks=[{task_token:tok,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  t.mock.method(loaded.pool,'readLeases',()=>leases);
  t.mock.method(loaded.pool,'readWorkspaceLocks',()=>locks);

  await assert.rejects(loaded.driver.submitRevision(tok,origSha,thread,'missing',false,{unboundMissingTaskId:true}),/REVISION_REVIEW_REQUIRED/);
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundTypo:true,unboundMissingTaskId:true}),/REVISION_ORIGIN_CONFLICT/);
  const proved=loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true});
  assert.equal(proved.proof.accepted,false);
  assert.equal(proved.proof.token_in_plan,true);
  assert.equal(proved.proof.task_id_in_plan,false);
  assert.equal(proved.proof.original_claim_sha256,expectedClaimSha);

  // Negative: sent/unknown claim, duplicate claim, missing claim, build present, non-exclusive slot, existing intent/collection, TOKEN_MISMATCH.
  put(claimFile,{...baseClaim,receiver_send_attempted:true});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN/);
  put(claimFile,{...baseClaim,receiver_exit_code:0});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN/);
  put(claimFile,{...baseClaim,receiver_stages:[...baseClaim.receiver_stages,'uia_send_button_invoke_start']});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN/);
  put(claimFile,baseClaim);
  const extraClaim=path.join(root,'state','cursor-wake-event-claims','extra.json');
  put(extraClaim,{...baseClaim,generation_id:'44444444-4444-4444-8444-444444444444'});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN/);
  fs.unlinkSync(extraClaim);
  fs.unlinkSync(claimFile);
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN/);
  put(claimFile,baseClaim);
  const buildInv=path.join(root,'state','cursor-build-invocations',tok+'.json');
  put(buildInv,{});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/REVISION_BINDING_INVALID/);
  fs.unlinkSync(buildInv);
  writeBinding({build_armed_from_generation:gen});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/REVIEWED_PLAN_BINDING_INVALID/);
  writeBinding();
  leases=[];
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/REVISION_SLOT_NOT_EXCLUSIVE/);
  leases=[{state:'ACTIVE',task_token:tok,task_id:id,worker_id:'w1',lease_epoch:1,workspace_path:workspace}];
  put(path.join(root,'recovery-evidence',tok+'.plan-revision-intent.json'),{});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/REVISION_ALREADY_CLAIMED_NO_RETRY/);
  fs.unlinkSync(path.join(root,'recovery-evidence',tok+'.plan-revision-intent.json'));
  put(path.join(root,'collections',tok+'.json'),{});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_REVISION_NOT_ELIGIBLE/);
  fs.unlinkSync(path.join(root,'collections',tok+'.json'));
  put(path.join(root,'state',tok+'.json'),{task_token:tok,state:'TOKEN_MISMATCH'});
  assert.throws(()=>loaded.driver.prove(tok,origSha,{unboundMissingTaskId:true}),/UNBOUND_MISSING_TASK_ID_DISPATCH_OR_STATE_INVALID/);
 }finally{loaded.restore();fs.rmSync(tmp,{recursive:true,force:true})}
});
