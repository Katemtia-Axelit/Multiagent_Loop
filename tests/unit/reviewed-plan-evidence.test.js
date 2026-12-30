'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 path=require('node:path'),os=require('node:os');
const {reviewedPlan}=require('../../src/core/reviewed-plan-evidence.js');
const {sha}=require('../../src/core/first-hook-profile.js');
test('accepted collection is independent of wake telemetry and remains bound to exact bytes',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reviewed-plan-'));
 try{
  const token='TEST_REVIEWED_PLAN_1234',id='DOT-INFRA-TEST-1234',
   cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222',
   thread='33333333-3333-4333-8333-333333333333',workspace=path.join(root,'workspace'),
   plans=path.join(root,'plans'),plan=path.join(plans,'test.plan.md'),tx=path.join(root,'transcript.jsonl');
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  put(plan,id+'\n'+token+'\nPLAN_TOKEN: PLAN_REVIEWED_1234\n');put(tx,'terminal');
  const envelope=path.join(root,'envelopes',token+'.json');put(envelope,{task_id:id});
  const envHash=sha(fs.readFileSync(envelope)),model='gpt-6.2-astra-max';
  const c={task_token:token,envelope:{task_id:id,mode:'Plan'},identity:{workspace,conversation_id:cid,generation_id:gen},
   response_evidence:{conversation_id:cid,generation_id:gen,model},plan_artifact:{path:plan,sha256:sha(fs.readFileSync(plan)),token_verified:true,mode:'Plan'},
   transcript:{path:tx,sha256:sha(fs.readFileSync(tx))},dispatch:{envelope_sha256:envHash,status:'SUBMITTED',conversation_id:null,conversation_binding_pending:true},collection_commit_transaction_id:'tx'};
  const cf=path.join(root,'collections',token+'.json');put(cf,c);const digest=sha(fs.readFileSync(cf));
  put(path.join(root,'state',token+'.json'),{state:'CONTROLLER_READY',task_token:token,collection_sha256:digest,
   collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:digest,transaction_id:'tx',conversation_id:cid,generation_id:gen}});
  put(path.join(root,'reviews',token+'.json'),{task_id:id,task_token:token,decision:'ACCEPTED',collection_sha256:digest,collection_path:cf});
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_id:id,task_token:token,conversation_id:cid,verified_mode:'Plan',envelope_sha256:envHash});
  const args={root,m:{task_id:id,task_token:token,plan_token:'PLAN_REVIEWED_1234'},e:{workspace},
   binding:{task_id:id,task_token:token,plan_token:'PLAN_REVIEWED_1234',codex_thread_id:thread,expected_workspace:workspace,plans_directory:plans},expectedModel:model};
  assert.equal(reviewedPlan(args).generation_id,gen);
  const originalPlan=fs.readFileSync(plan);
  fs.appendFileSync(plan,'changed');
  assert.throws(()=>reviewedPlan({...args,archiveTerminal:true}),/REVIEWED_PLAN_ARTIFACT_CHANGED/);
  fs.writeFileSync(plan,originalPlan);
  const dispatchFile=path.join(root,'dispatches',token+'.json'),dispatch=JSON.parse(fs.readFileSync(dispatchFile));
  put(dispatchFile,{...dispatch,conversation_id:null,conversation_binding_pending:true});
  assert.equal(reviewedPlan(args).generation_id,gen);
  put(dispatchFile,{...dispatch,conversation_id:'conflicting',conversation_binding_pending:true});
  assert.throws(()=>reviewedPlan(args),/COLLECTION_NOT_PROVEN/);
  put(dispatchFile,dispatch);
  assert.throws(()=>reviewedPlan({...args,expectedModel:'other'}),/COLLECTION_NOT_PROVEN/);
  // A reviewed revision has its own generation, while the actual wake remains
  // the original confirmed generation. The second receiver must prove no send.
  const rev={source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
   marker:'PLAN_REVISION_REQUEST_33333333-3333-4333-8333-333333333333',
   review_message_id:thread,response_sha256:'A'.repeat(64)};
  put(cf,{...c,revision_evidence:rev});
  const revisedHash=sha(fs.readFileSync(cf));
  const stateFile=path.join(root,'state',token+'.json'),reviewFile=path.join(root,'reviews',token+'.json');
  const state=JSON.parse(fs.readFileSync(stateFile)),review=JSON.parse(fs.readFileSync(reviewFile));
  put(stateFile,{...state,collection_sha256:revisedHash,collection_commit:{...state.collection_commit,collection_sha256:revisedHash}});
  put(reviewFile,{...review,collection_sha256:revisedHash});
  const original='44444444-4444-4444-8444-444444444444';
  args.binding.conversation_id=cid;args.binding.build_armed_from_generation=original;
  const claim=(generation,status)=>({phase:'PlanReady',task_id:id,task_token:token,no_retry:true,workspace,
   conversation_id:cid,generation_id:generation,model,event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:generation,model,workspace_roots:[workspace]},
   binding:{task_id:id,task_token:token,plan_token:args.m.plan_token,expected_model:model,expected_workspace:workspace,
    codex_thread_id:thread,conversation_id:cid},status,receiver_status:status,
   receiver_exit_code:0,receiver_ok:true,claimed_at:status==='WAKE_CONFIRMED'?'2026-01-01T00:00:00Z':'2026-01-01T00:00:02Z',
   completed_at:status==='WAKE_CONFIRMED'?'2026-01-01T00:00:01Z':'2026-01-01T00:00:03Z'});
  const wake={...claim(original,'WAKE_CONFIRMED'),receiver_status:'UIA_WAKE_CONFIRMED',receiver_send_attempted:true,
   receiver_send_method:'UIA_INVOKE_NO_FOCUS',receiver_stages:['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']};
  const duplicate={...claim(gen,'DUPLICATE_NO_SEND'),receiver_send_attempted:null,receiver_send_method:null,
   receiver_stages:['expected_generation_found','transcript_success_verified','plan_binding_verified','bound_generation_validated','target_selection_readback_complete']};
  args.binding.plan_ready_claim_selection={schema_version:1,selected_claim_sha256:sha(JSON.stringify(wake)),
   excluded_claim_sha256:[sha(JSON.stringify(duplicate))]};
  const prove=claims=>require('../../src/core/reviewed-plan-evidence.js').reviewedRevisionForBinding({...args,claims});
  assert.equal(prove([wake,duplicate]).generation_id,gen);
  assert.throws(()=>prove([wake,{...duplicate,receiver_send_attempted:true}]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([wake,{...duplicate,generation_id:original}]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([wake,duplicate,{...duplicate}]),/CLAIMS_NOT_PROVEN/);
  // A confirmed revised generation can follow an original pre-send refusal.
  args.binding.build_armed_from_generation=gen;
  const revisedWake={...wake,generation_id:gen,event:{...wake.event,generation_id:gen},
   binding:{...wake.binding,conversation_id:null},claimed_at:'2026-01-01T00:00:02Z'};
  const refused={...claim(original,'COMPOSER_NOT_EMPTY'),receiver_exit_code:4,receiver_ok:false,
   receiver_send_attempted:false,receiver_send_method:null,claimed_at:'2026-01-01T00:00:00Z',completed_at:'2026-01-01T00:00:01Z',receiver_stages:['post_idle_composer_pattern_verified']};
  const selected=prove([refused,revisedWake]).revision_claim_selection;
  args.binding.phase='BuildComplete';args.binding.reviewed_revision_claim_selection=selected;
  assert.equal(prove([refused,revisedWake]).generation_id,gen);
  assert.throws(()=>prove([{...refused,receiver_send_attempted:true},revisedWake]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([refused,{...revisedWake,model:'other'}]),/CLAIMS_NOT_PROVEN/);
  // Exact reviewed revision 0045 shape: original EXPECTED_GENERATION_PLAN_BINDING_MISSING
  // and revision DRAFT_READBACK_MISMATCH_NO_SEND, both proven NOT_SENT.
  delete args.binding.phase;delete args.binding.reviewed_revision_claim_selection;
  const origMissing={...claim(original,'EXPECTED_GENERATION_PLAN_BINDING_MISSING'),receiver_exit_code:3,
   receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
   claimed_at:'2026-01-01T00:00:00Z',completed_at:'2026-01-01T00:00:01Z',
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified']};
  const revDraftMismatch={...claim(gen,'DRAFT_READBACK_MISMATCH_NO_SEND'),receiver_exit_code:4,
   receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
   binding:{...claim(gen,'DRAFT_READBACK_MISMATCH_NO_SEND').binding,conversation_id:null},
   claimed_at:'2026-01-01T00:00:02Z',completed_at:'2026-01-01T00:00:03Z',
   receiver_stages:['expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','target_thread_and_composer_verified','post_idle_composer_pattern_verified',
    'draft_written','draft_cleanup_cleared']};
  const noWakeRes=prove([origMissing,revDraftMismatch]);
  assert.equal(noWakeRes.generation_id,gen);
  assert.equal(noWakeRes.wake_confirmed,false);
  assert.equal(noWakeRes.revision_claim_selection.selected_claim_sha256,sha(JSON.stringify(revDraftMismatch)));
  assert.deepEqual(noWakeRes.revision_claim_selection.excluded_claim_sha256,[sha(JSON.stringify(origMissing))]);
  args.binding.phase='BuildComplete';args.binding.reviewed_revision_claim_selection=noWakeRes.revision_claim_selection;
  assert.equal(prove([origMissing,revDraftMismatch]).generation_id,gen);
  assert.throws(()=>prove([origMissing,{...revDraftMismatch,receiver_send_attempted:true}]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([origMissing,{...revDraftMismatch,status:'SEND_UNCERTAIN_NO_RETRY',receiver_status:'SEND_UNCERTAIN_NO_RETRY'}]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([origMissing,{...revDraftMismatch,receiver_stages:[...revDraftMismatch.receiver_stages,'draft_readback_verified']}]),/CLAIMS_NOT_PROVEN/);
  assert.throws(()=>prove([origMissing,revDraftMismatch,{...revDraftMismatch}]),/CLAIMS_NOT_PROVEN/);
  args.binding.reviewed_revision_claim_selection={...noWakeRes.revision_claim_selection,selected_claim_sha256:'0'.repeat(64)};
  assert.throws(()=>prove([origMissing,revDraftMismatch]),/SELECTION_CHANGED/);
  delete args.binding.phase;delete args.binding.reviewed_revision_claim_selection;
  // A real confirmed revision may follow the exact missing-ID refusal.
  const claimFile=path.join(root,'state','cursor-wake-event-claims','original.json');
  put(claimFile,origMissing);
  const missingRev={...rev,revision_kind:'UNBOUND_MISSING_TASK_ID',original_collection_absent:true,
   original_collection_sha256:null,original_accepted:false,original_token_verified:true,
   original_task_id_verified:false,original_generation_id:original,original_plan_sha256:'B'.repeat(64),
   original_handoff_sha256:'C'.repeat(64),original_response_sha256:'D'.repeat(64),
   original_transcript_sha256:'E'.repeat(64),original_claim_sha256:sha(fs.readFileSync(claimFile))};
  put(cf,{...c,revision_evidence:missingRev});
  const missingDigest=sha(fs.readFileSync(cf));
  put(stateFile,{...state,collection_sha256:missingDigest,collection_commit:{...state.collection_commit,collection_sha256:missingDigest}});
  put(reviewFile,{...review,collection_sha256:missingDigest});
  const confirmedSelection=prove([origMissing,revisedWake]).revision_claim_selection;
  assert.equal(confirmedSelection.selected_claim_sha256,sha(JSON.stringify(revisedWake)));
  assert.deepEqual(confirmedSelection.excluded_claim_sha256,[sha(JSON.stringify(origMissing))]);
  assert.throws(()=>prove([{...origMissing,receiver_send_attempted:true},revisedWake]),/CLAIMS_NOT_PROVEN/);
  put(claimFile,{...origMissing,completed_at:'changed'});
  assert.throws(()=>prove([origMissing,revisedWake]),/CLAIMS_NOT_PROVEN/);
  put(claimFile,origMissing);
  put(cf,{...c,revision_evidence:rev});
  put(stateFile,{...state,collection_sha256:revisedHash,collection_commit:{...state.collection_commit,collection_sha256:revisedHash}});
  put(reviewFile,{...review,collection_sha256:revisedHash});
  delete args.binding.phase;delete args.binding.reviewed_revision_claim_selection;
  delete args.binding.conversation_id;delete args.binding.build_armed_from_generation;
  put(plan,'changed');assert.throws(()=>reviewedPlan(args),/ARTIFACT_CHANGED/);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('completed Build tolerates only hash-proven Plan todo status changes',()=>{
 const {verifiedPlanBytes}=require('../../src/core/reviewed-plan-evidence.js');
 const original='---\ntodos:\n  - status: pending\n---\nPlan body\n';
 const digest=sha(original),completed=original.replace('status: pending','status: completed');
 assert.equal(verifiedPlanBytes(completed,digest,false),null);
 assert.equal(verifiedPlanBytes(completed,digest,true).toString(),original);
 assert.equal(verifiedPlanBytes(completed.replace('Plan body','changed'),digest,true),null);
 assert.equal(verifiedPlanBytes(original,digest,false).toString(),original);
});

test('closed read-only Plan follow-up requires native terminal, exact review and released resources',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'closed-plan-'));
 t.mock.method(os,'homedir',()=>root);
 try{
  const {closedPlanFollowup}=require('../../src/core/reviewed-plan-evidence.js');
  const token='TEST_CLOSED_PLAN_1234',id='DOT-INFRA-TEST-1234',batch='TEST_BATCH_1234',
   cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222',
   workspace=path.join(root,'workspace'),plans=path.join(root,'.cursor','plans'),plan=path.join(plans,'test.plan.md'),
   tx=path.join(root,'transcript.jsonl'),model='gpt-6.2-astra-max',now=new Date(Date.now()+10000).toISOString();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const f=(dir,name=token+'.json')=>path.join(root,dir,name),digest=x=>sha(fs.readFileSync(x));
  put(plan,id+'\n'+token+'\nPLAN_TOKEN: PLAN_TEST_1234\n');
  const prompt='original prompt',response='[Plan]('+plan.replace(/\\/g,'/')+')';
  put(tx,JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}})+'\n'+
   JSON.stringify({type:'turn_ended',status:'success'})+'\n');
  const profile={model:'GPT-6.2 Astra',reasoning:'Max',fast:false,context:'272K'};
  put(f('tasks'),{task_token:token,task_id:id,batch_id:batch,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,phase_model_profiles:{plan:profile}});
  put(f('dispatch-plans'),{task_token:token,task_id:id,plan_token:'PLAN_TEST_1234'});
  const dispatch={task_token:token,task_id:id,status:'SUBMITTED',no_retry:true,requested_mode:'Plan',verified_mode:'Plan',envelope_sha256:digest(f('tasks'))};
  put(f('dispatches'),dispatch);
  const identity={workspace,conversation_id:cid,generation_id:gen},r={...identity,model,timestamp:now,final_response_text:response};
  const trace=path.join(root,'.cursor','agent-traces','workspace',cid,'responses.jsonl');
  put(trace,JSON.stringify({...identity,workspace_root:workspace,transcript_path:tx,model,timestamp:now,hook_event_name:'afterAgentResponse',text:response})+'\n');
  const cf=f('collections');put(cf,{task_token:token,identity,response_evidence:r,dispatch,
   envelope:{task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace},transcript:{path:tx,sha256:digest(tx)},collection_commit_transaction_id:'txn'});
  const ch=digest(cf);put(f('state'),{task_token:token,state:'CONTROLLER_READY',collection_sha256:ch,
   collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:ch,transaction_id:'txn',conversation_id:cid,generation_id:gen}});
  put(f('reviews'),{task_id:id,task_token:token,batch_id:batch,decision:'NEEDS_FOLLOWUP',collection_path:cf,collection_sha256:ch});
  const snap=[{task_id:id,task_token:token,resolution:'COMPLETED_WITH_FOLLOWUP',current_collection_sha256:ch,
   review_decision:'NEEDS_FOLLOWUP',review_file_sha256:digest(f('reviews'))}];
  put(f('batch-ledgers',batch+'.json'),{batch_id:batch,status:'CLOSED',
   tasks:[{task_token:token,task_id:id,resolution:'COMPLETED_WITH_FOLLOWUP'}],closure_snapshot:snap,closure_digest:sha(JSON.stringify(snap))});
  const args={root,token,expectedWorkspace:workspace};
  assert.equal(closedPlanFollowup(args)?.generation_id,gen);
  assert.equal(closedPlanFollowup({...args,expectedWorkspace:path.join(root,'other')}),null);
  const pool=require('../../src/core/worker-pool-store.js'),next='TEST_NEXT_PLAN_1234',nextId='DOT-NEXT-1234';
  put(f('dispatch-plans',next+'.json'),{task_token:next,task_id:nextId,workspace,resolves_prior_task_token:token});
  t.mock.method(pool,'readLeases',()=>[{task_token:next,task_id:nextId,worker_id:'worker-1',
   workspace_path:workspace,state:'ACTIVE',lease_epoch:2}]);
  t.mock.method(pool,'readWorkspaceLocks',()=>[{task_token:next,worker_id:'worker-1',
   workspace_path:workspace,lease_epoch:2,owner:'dispatch-task-run'}]);
  assert.equal(closedPlanFollowup(args),null);
  assert.equal(closedPlanFollowup({...args,successorToken:next})?.generation_id,gen);
  assert.equal(closedPlanFollowup({...args,successorToken:'TEST_WRONG_PLAN_1234'}),null);
  put(tx,JSON.stringify({type:'turn_ended',status:'success'}));
  assert.equal(closedPlanFollowup(args),null);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('archive recognizes only the exact native model-unavailable error',()=>{
 const {isModelUnavailableTerminal}=require('../../src/core/reviewed-plan-evidence.js');
 assert.equal(isModelUnavailableTerminal({text:'[当前模型暂不可用，请发送 继续 或新开对话 (1798359061315-aafe1ed6)]'}),true);
 assert.equal(isModelUnavailableTerminal({text:'Model unavailable'}),false);
 assert.equal(isModelUnavailableTerminal({text:'[当前模型暂不可用，请发送 继续 或新开对话 (1798359061315-aafe1ed6)] done'}),false);
});

test('unboundTypoPlanForRevision validates uncollected single-char typo CreatePlan and fails closed on conflicts',()=>{
 const {unboundTypoPlanForRevision}=require('../../src/core/reviewed-plan-evidence.js');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'unbound-rev-ev-'));
 try{
  const token='DOT_INFRA_UNBOUND_EV_20261229_0250';
  const typo='DOT_INFRA_UNBOUND_EW_20261229_0250';
  const id='DOT-INFRA-UNBOUND-EV-20261229-0250';
  const planToken='DOT_INFRA_UNBOUND_EV_PLAN_20261229_0250';
  const cid='11111111-1111-4111-8111-111111111111';
  const gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333';
  const workspace=path.join(root,'ws','proj'),traceRoot=path.join(root,'traces'),plansDir=path.join(root,'plans');
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`;
  const sent=new Date(Date.now()-10000).toISOString(),respAt=new Date(Date.now()-2000).toISOString();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(root,'tasks',token+'.json');
  put(taskFile,{task_token:token,task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   phase_model_profiles:{plan:{model:'GPT-6.2 Astra',reasoning:'Max',fast:false,context:'272K'}}});
  const envSha=sha(fs.readFileSync(taskFile));
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_token:token,task_id:id,
   requested_mode:'Plan',verified_mode:'Plan',no_retry:true,conversation_id:cid,envelope_sha256:envSha,updated_at:sent});
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'NO_HANDOFF'});
  const planBody=`# Plan\nTASK_ID: ${id}\nTASK_TOKEN: ${typo}\nPLAN_TOKEN: ${planToken}`;
  const planFile=path.join(plansDir,'typo.plan.md');
  put(planFile,'---\nname: Typo Plan\nisProject: false\n---\n\n'+planBody+'\n');
  const originalSha=sha(fs.readFileSync(planFile));
  const tx=path.join(root,'projects','proj','agent-transcripts',cid,cid+'.jsonl');
  put(tx,[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{name:'Typo Plan',plan:planBody}}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ].join('\n')+'\n');
  const traceDir=path.join(traceRoot,'proj',cid);
  put(path.join(traceDir,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',conversation_id:cid,
   generation_id:gen,model:'gpt-6.2-astra-max',workspace_root:workspace,transcript_path:tx,timestamp:respAt,text:''})+'\n');
  put(path.join(traceDir,'handoffs','h.md'),`| Conversation ID | ${cid} |\n| Generation ID | ${gen} |\n`);
  const args={root,m:{task_id:id,task_token:token,plan_token:planToken},e:{workspace},
   binding:{state:'ARMED',phase:'PlanReady',no_retry:true,task_id:id,task_token:token,plan_token:planToken,
    codex_thread_id:thread,expected_workspace:workspace,plans_directory:plansDir,conversation_id:cid},
   expectedModel:'gpt-6.2-astra-max',originalSha,findTranscripts:()=>({matches:[{path:tx}]}),traceRoot,plansDir};
  const proof=unboundTypoPlanForRevision(args);
  assert.equal(proof.accepted,false);
  assert.equal(proof.original_collection_absent,true);
  assert.equal(proof.typo_token,typo);
  assert.equal(proof.plan_sha256,originalSha);
  // Negative cases: TOKEN_MISMATCH state, existing collection/review/build/intent, wrong sha/model/conversation.
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'TOKEN_MISMATCH'});
  assert.throws(()=>unboundTypoPlanForRevision(args),/UNBOUND_TYPO_DISPATCH_OR_STATE_INVALID/);
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'DISPATCHED'});
  assert.equal(unboundTypoPlanForRevision(args).generation_id,gen);
  assert.throws(()=>unboundTypoPlanForRevision({...args,originalSha:'A'.repeat(64)}),/UNBOUND_TYPO_CANDIDATE_MISMATCH/);
  assert.throws(()=>unboundTypoPlanForRevision({...args,expectedModel:'other'}),/UNBOUND_TYPO_CANDIDATE_MISMATCH/);
  assert.throws(()=>unboundTypoPlanForRevision({...args,binding:{...args.binding,conversation_id:'44444444-4444-4444-8444-444444444444'}}),/UNBOUND_TYPO_CANDIDATE_MISMATCH/);
  put(path.join(root,'collections',token+'.json'),{});
  assert.throws(()=>unboundTypoPlanForRevision(args),/UNBOUND_TYPO_REVISION_NOT_ELIGIBLE/);
  fs.unlinkSync(path.join(root,'collections',token+'.json'));
  put(path.join(root,'reviews',token+'.json'),{});
  assert.throws(()=>unboundTypoPlanForRevision(args),/UNBOUND_TYPO_REVISION_NOT_ELIGIBLE/);
  fs.unlinkSync(path.join(root,'reviews',token+'.json'));
  put(path.join(root,'state','cursor-build-invocations',token+'.json'),{});
  assert.throws(()=>unboundTypoPlanForRevision(args),/UNBOUND_TYPO_REVISION_NOT_ELIGIBLE/);
  fs.unlinkSync(path.join(root,'state','cursor-build-invocations',token+'.json'));
  put(path.join(root,'recovery-evidence',token+'.plan-revision-intent.json'),{});
  assert.throws(()=>unboundTypoPlanForRevision(args),/UNBOUND_TYPO_REVISION_NOT_ELIGIBLE/);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('reviewedPlan enforces strict unbound-typo provenance invariants when original_collection_sha256 is null',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reviewed-unbound-'));
 try{
  const token='DOT_INFRA_UNBOUND_RP_20261229_0250',id='DOT-INFRA-UNBOUND-RP-20261229-0250',
   planToken='DOT_INFRA_UNBOUND_RP_PLAN_20261229_0250',
   cid='11111111-1111-4111-8111-111111111111',origGen='22222222-2222-4222-8222-222222222222',
   revGen='33333333-3333-4333-8333-333333333333',thread='44444444-4444-4444-8444-444444444444',
   workspace=path.join(root,'ws'),plans=path.join(root,'plans'),plan=path.join(plans,'rev.plan.md'),tx=path.join(root,'tx.jsonl');
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  put(plan,id+'\n'+token+'\nPLAN_TOKEN: '+planToken+'\n');put(tx,'tx');
  const envelope=path.join(root,'envelopes',token+'.json');put(envelope,{task_id:id});
  const envHash=sha(fs.readFileSync(envelope)),model='gpt-6.2-astra-max',planSha=sha(fs.readFileSync(plan));
  const rev={source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
   revision_kind:'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO',
   original_collection_absent:true,original_collection_sha256:null,
   original_accepted:false,original_token_verified:false,
   original_generation_id:origGen,original_plan_sha256:'B'.repeat(64),
   original_handoff_sha256:'C'.repeat(64),original_response_sha256:'D'.repeat(64),
   original_transcript_sha256:'E'.repeat(64),
   marker:'PLAN_REVISION_REQUEST_'+thread,review_message_id:thread,response_sha256:'A'.repeat(64)};
  const cf=path.join(root,'collections',token+'.json');
  const writeRev=(override)=>{
   put(cf,{task_token:token,envelope:{task_id:id,mode:'Plan'},identity:{workspace,conversation_id:cid,generation_id:revGen},
    response_evidence:{conversation_id:cid,generation_id:revGen,model},plan_artifact:{path:plan,sha256:planSha,token_verified:true,mode:'Plan'},
    transcript:{path:tx,sha256:sha(fs.readFileSync(tx))},dispatch:{envelope_sha256:envHash,status:'SUBMITTED',conversation_id:cid},
    collection_commit_transaction_id:'tx',revision_evidence:{...rev,...override}});
   const digest=sha(fs.readFileSync(cf));
   put(path.join(root,'state',token+'.json'),{state:'CONTROLLER_READY',task_token:token,collection_sha256:digest,
    collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:digest,transaction_id:'tx',conversation_id:cid,generation_id:revGen}});
   put(path.join(root,'reviews',token+'.json'),{task_id:id,task_token:token,decision:'ACCEPTED',collection_sha256:digest,collection_path:cf});
  };
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_id:id,task_token:token,conversation_id:cid,verified_mode:'Plan',envelope_sha256:envHash});
  const args={root,m:{task_id:id,task_token:token,plan_token:planToken},e:{workspace},
   binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:thread,expected_workspace:workspace,plans_directory:plans},expectedModel:model};
  writeRev({});
  assert.equal(reviewedPlan(args).generation_id,revGen);
  for(const bad of [{revision_kind:'OTHER'},{original_accepted:true},{original_generation_id:revGen},
   {original_plan_sha256:planSha},{original_transcript_sha256:'bad'}]){
   writeRev(bad);
   assert.throws(()=>reviewedPlan(args),/REVIEWED_PLAN_REVISION_IDENTITY_INVALID/);
  }
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});


test('missing-ID revision selects only the unique exact original no-send claim',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'original-claim-'));
 try{
  const dir=path.join(root,'state','cursor-wake-event-claims');fs.mkdirSync(dir,{recursive:true});
  const cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222',
   later='33333333-3333-4333-8333-333333333333',thread='44444444-4444-4444-8444-444444444444',
   m={task_id:'TEST-TASK',task_token:'TEST_TASK_123456',plan_token:'TEST_PLAN_123456'},
   e={workspace:path.join(root,'workspace')},model='test-model',
   binding={codex_thread_id:thread},cb={...m,expected_model:model,expected_workspace:e.workspace,codex_thread_id:thread},
   event=g=>({hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:g,model,workspace_roots:[e.workspace]});
  const original={...m,phase:'PlanReady',no_retry:true,workspace:e.workspace,model,conversation_id:cid,generation_id:gen,
   binding:cb,event:event(gen),status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',
   receiver_status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',receiver_exit_code:3,receiver_ok:false,
   receiver_send_attempted:false,receiver_send_method:null,claimed_at:'2026-01-01T00:00:00Z',completed_at:'2026-01-01T00:00:01Z',
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified']};
  const refused={...original,generation_id:later,event:event(later),status:'COMPOSER_NOT_EMPTY',
   receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,claimed_at:'2026-01-01T00:00:02Z',
   completed_at:'2026-01-01T00:00:03Z',receiver_stages:['target_sidebar_invoke_start','post_idle_composer_pattern_verified']};
  const put=(name,c)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(c));
  const select=require('../../src/core/reviewed-plan-evidence').readUniqueMissingBindingClaim;
  put('original',original);put('later',refused);
  const args={m,e,binding,expectedModel:model,conversationId:cid,generationId:gen,claimSha256:sha(JSON.stringify(original))};
  assert.equal(select(root,args)?.sha256,args.claimSha256);
  assert.equal(select(root,{...args,claimSha256:'A'.repeat(64)}),null);
  assert.equal(select(root,{...args,generationId:later}),null);
  for(const bad of [{receiver_send_attempted:true},{status:'UNKNOWN'},{conversation_id:later},
                    {task_id:'OTHER'},{receiver_stages:['send_button_invoke_start','post_idle_composer_pattern_verified']}]){
   put('later',{...refused,...bad});assert.equal(select(root,args),null);
  }
  put('later',refused);put('duplicate',original);
  assert.equal(select(root,args),null);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
