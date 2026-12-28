'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
  path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {archivedReviewedRevisionNoSendEvidence:prove}=require('../../src/core/worker-pool-store');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
test('archived reviewed revision releases only two exact stopped pre-send claims',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'archived-revision-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v));return f};
  const file=(dir,name)=>path.join(root,dir,name),token='TEST_REVIEWED_REVISION_1234',id='DOT-TEST-REVISION-1234',
    gen='22222222-2222-4222-8222-222222222222',orig='44444444-4444-4444-8444-444444444444',
    cid='11111111-1111-4111-8111-111111111111',thread='33333333-3333-4333-8333-333333333333',
    workspace=path.join(root,'workspace'),plans=path.join(root,'plans'),model='gpt-6.2-sol-high',planToken='PLAN_REVIEWED_1234';
  const lease={state:'ACTIVE',no_retry:true,task_id:id,task_token:token,workspace_path:workspace};
  const binding={state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',phase:'PlanReady',task_id:id,task_token:token,
    plan_token:planToken,codex_thread_id:thread,expected_workspace:workspace,plans_directory:plans,plan_expected_model:model};
  put(file('dispatch-plans',token+'.json'),{task_id:id,task_token:token,plan_token:planToken,mode:'Plan',executor:'cursor',mutation:'READ_ONLY'});
  const plan=put(path.join(plans,'test.plan.md'),id+'\n'+token+'\nPLAN_TOKEN: '+planToken+'\n');
  const tx=put(path.join(root,'transcript.jsonl'),'terminal');
  const env=put(file('envelopes',token+'.json'),{}),envHash=sha(fs.readFileSync(env));
  const collection={task_token:token,envelope:{task_id:id,mode:'Plan'},identity:{workspace,conversation_id:cid,generation_id:gen},
    response_evidence:{conversation_id:cid,generation_id:gen,model},plan_artifact:{path:plan,sha256:sha(fs.readFileSync(plan)),token_verified:true,mode:'Plan'},
    transcript:{path:tx,sha256:sha(fs.readFileSync(tx))},dispatch:{envelope_sha256:envHash,status:'SUBMITTED',conversation_id:cid},
    collection_commit_transaction_id:'txn',revision_evidence:{source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
      marker:'PLAN_REVISION_REQUEST_'+thread,review_message_id:thread,response_sha256:'A'.repeat(64),
      revision_kind:'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO',original_collection_absent:true,original_collection_sha256:null,
      original_accepted:false,original_token_verified:false,original_generation_id:orig,original_plan_sha256:'B'.repeat(64),
      original_handoff_sha256:'C'.repeat(64),original_response_sha256:'D'.repeat(64),original_transcript_sha256:'E'.repeat(64)}};
  const cf=put(file('collections',token+'.json'),collection),digest=sha(fs.readFileSync(cf));
  put(file('state',token+'.json'),{task_token:token,state:'CONTROLLER_READY',collection_sha256:digest,
    collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:digest,transaction_id:'txn',conversation_id:cid,generation_id:gen}});
  put(file('reviews',token+'.json'),{task_id:id,task_token:token,decision:'ACCEPTED',collection_sha256:digest,collection_path:cf});
  put(file('dispatches',token+'.json'),{status:'SUBMITTED',task_id:id,task_token:token,conversation_id:cid,verified_mode:'Plan',envelope_sha256:envHash});
  const sources={};
  for(const [key,dir,name] of [['task','tasks',token+'.json'],['dispatch_intent','state/dispatch-auto',token+'.json'],
    ['runtime','state/dispatch-auto-runtime',token+'.json'],['dispatch_receipt','dispatches',token+'.json'],
    ['worker_log','logs/dispatch-workers',token+'.log']]){
    const f=file(dir,name);if(!fs.existsSync(f))put(f,{token});
    const b=fs.readFileSync(f);sources[key]={present:true,size_bytes:b.length,sha256:sha(b)};
  }
  const claim=(g,status,stages,exit,attempt,at,end)=>({task_id:id,task_token:token,phase:'PlanReady',no_retry:true,
    workspace,conversation_id:cid,generation_id:g,model,status,receiver_status:status,receiver_exit_code:exit,receiver_ok:false,
    receiver_send_attempted:attempt,receiver_send_method:null,receiver_stages:stages,claimed_at:at,completed_at:end,
    binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:thread,expected_workspace:workspace},
    event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:g,model,workspace_roots:[workspace]}});
  const a=claim(orig,'EXPECTED_GENERATION_PLAN_BINDING_MISSING',['transcript_success_verified'],3,false,'2026-01-01T00:00:00Z','2026-01-01T00:00:01Z');
  const b=claim(gen,'DRAFT_READBACK_MISMATCH_NO_SEND',['plan_binding_verified','bound_generation_validated','draft_written'],4,null,'2026-01-01T00:00:02Z','2026-01-01T00:00:03Z');
  const claims=path.join(root,'state','cursor-wake-event-claims'),af=put(path.join(claims,'a.json'),a),bf=put(path.join(claims,'b.json'),b);
  const record={source_snapshot:{phase:'PlanReady',sources,lifecycle:{task_state:'CONTROLLER_READY',
    dispatch_intent_status:'SEND_INTENT_NO_AUTO_RETRY',runtime_status:'RECEIPT_CONFIRMED',runner_exit_code:0,
    receipt_status:'SUBMITTED',claim_count:2,claims:[a,b].map(c=>({phase:c.phase,status:c.status,no_retry:true}))}}};
  const baseline=()=>({head:'a'.repeat(40),dirty:[]}),check=()=>prove(root,lease,binding,record,baseline);
  assert.equal(check(),true);
  put(bf,{...b,receiver_send_attempted:true});assert.equal(check(),false);
  put(bf,{...b,receiver_stages:[...b.receiver_stages,'uia_send_button_invoke_start']});assert.equal(check(),false);
  put(bf,{...b,conversation_id:thread});assert.equal(check(),false);
  put(bf,b);put(path.join(root,'state','cursor-build-invocations',token+'.json'),{});
  assert.equal(check(),false);
  fs.unlinkSync(path.join(root,'state','cursor-build-invocations',token+'.json'));
  put(af,{...a,generation_id:gen});assert.equal(check(),false);
  put(af,a);put(path.join(claims,'extra.json'),b);assert.equal(check(),false);
});
