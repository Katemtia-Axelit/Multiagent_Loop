'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {verifyRevisionSegment}=require('../../src/core/reviewed-plan-revision.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const msg=(role,text)=>({role,message:{content:[{type:'text',text}]}});
function fixture(){
 const originalPrompt='original task',marker='PLAN_REVISION_REQUEST_11111111-1111-4111-8111-111111111111',
  prompt=marker+' revise',body='actual plan',responseText='completed';
 return {args:{originalPrompt,marker,promptSha:sha(prompt),planSha:sha(body),responseText},
  tx:[msg('user',originalPrompt),msg('assistant','old'),{type:'turn_ended',status:'success'},
   msg('user',prompt),{role:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{path:'plan.plan.md',contents:body}}]}},
   msg('assistant',responseText),{type:'turn_ended',status:'success'}]};
}
test('binds revision to its own response and write, preserving earlier turn',()=>{
 const {tx,args}=fixture();assert.equal(verifyRevisionSegment(tx,args),'plan.plan.md');
});
test('rejects wrong prompt, artifact, response and ambiguous revisions',()=>{
 const {tx,args}=fixture();
 for(const change of [{promptSha:sha('other')},{planSha:sha('other')},{responseText:'old'}])
  assert.throws(()=>verifyRevisionSegment(tx,{...args,...change}),/REVISION_/);
 assert.throws(()=>verifyRevisionSegment([...tx,msg('user',args.marker)],args),/REVISION_PROMPT_NOT_UNIQUE/);
 assert.throws(()=>verifyRevisionSegment(tx.map(x=>x.type==='turn_ended'?{...x,status:'error'}:x),args),/REVISION_TERMINAL_NOT_PROVEN/);
});
test('accepts only the exact native CreatePlan artifact for an empty response',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'revision-plan-')),file=path.join(dir,'native.plan.md');
 try{
  const {tx,args}=fixture(),body='actual plan',bytes='---\nname: test\n---\n\n'+body+'\n';
  fs.writeFileSync(file,bytes);tx[4]={role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{plan:body}}]}};
  const a={...args,responseText:'',planFile:file,planSha:sha(bytes)};
  assert.equal(verifyRevisionSegment(tx,a),file);
  assert.throws(()=>verifyRevisionSegment(tx,{...a,planSha:sha('other')}),/REVISION_CREATEPLAN_NOT_PROVEN/);
  assert.throws(()=>verifyRevisionSegment(tx.map((x,i)=>i===4?{...x,message:{content:[{type:'tool_use',name:'CreatePlan',input:{plan:'other'}}]}}:x),a),/REVISION_CREATEPLAN_NOT_PROVEN/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('replays only unique ordered StrReplace edits on the exact original Plan',()=>{
 const path=require('node:path'),os=require('node:os');
 const {tx,args}=fixture(),file=path.join(os.tmpdir(),'original.plan.md');
 const edit=(old_string,new_string,extra={})=>({role:'assistant',message:{content:[
  {type:'tool_use',name:'StrReplace',input:{path:file,old_string,new_string,...extra}}]}});
 const segment=[...tx.slice(0,4),edit('alpha','gamma'),edit('gamma beta','final'),...tx.slice(5)];
 const a={...args,originalPlan:Buffer.from('alpha beta'),originalPlanFile:file,planSha:sha('final')};
 assert.equal(verifyRevisionSegment(segment,a),file);
 assert.throws(()=>verifyRevisionSegment(segment,{...a,planSha:sha('other')}),/REVISION_REPLACE_HASH_MISMATCH/);
 assert.throws(()=>verifyRevisionSegment(segment,{...a,originalPlan:Buffer.from('alpha alpha beta')}),/REVISION_REPLACE_NOT_UNIQUE/);
 for(const bad of [edit('alpha','gamma',{replace_all:true}),edit('alpha','gamma',{path:file+'-other'})]){
  const altered=[...segment];altered[4]=bad;
  assert.throws(()=>verifyRevisionSegment(altered,a),/REVISION_REPLACE_INPUT_INVALID/);
 }
 const mixed=[...segment];mixed.splice(4,0,tx[4]);
 assert.throws(()=>verifyRevisionSegment(mixed,a),/REVISION_REPLACE_BASELINE_INVALID/);
});
test('pending dispatch requires explicit pending status and never accepts a different bound conversation',()=>{
 const {dispatchConversationMatches:matches}=require('../../src/core/reviewed-plan-revision');
 const c='11111111-1111-4111-8111-111111111111';
 assert.equal(matches({conversation_id:c},c),true);
 assert.equal(matches({conversation_id:null,conversation_binding_pending:true},c),true);
 assert.equal(matches({conversation_id:null,conversation_binding_pending:false},c),false);
 assert.equal(matches({conversation_id:'different',conversation_binding_pending:true},c),false);
});


test('requires complete successful native writes to tolerate an absent replacement',()=>{
 const path=require('node:path'),os=require('node:os'),file=path.join(os.tmpdir(),'original.plan.md');
 const {tx,args}=fixture();
 const edit=(old_string,new_string)=>({role:'assistant',message:{content:[
  {type:'tool_use',name:'StrReplace',input:{path:file,old_string,new_string}}]}});
 const write=content=>({tool_name:'Write',tool_input:{file_path:file,content},tool_output:{file_path:file,success:true}});
 const segment=[...tx.slice(0,4),edit('alpha','gamma'),edit('absent','ignored'),edit('gamma beta','final'),...tx.slice(5)];
 const a={...args,originalPlan:Buffer.from('alpha beta'),originalPlanFile:file,planSha:sha('final'),
  nativeWrites:[write('gamma beta'),write('final')]};
 assert.equal(verifyRevisionSegment(segment,a),file);
 for(const nativeWrites of [null,[],[write('gamma beta')],[write('gamma beta'),{...write('final'),tool_output:{file_path:file,success:false}}],
  [write('gamma beta'),write('different')],[write('gamma beta'),write('final'),write('extra')]]){
  assert.throws(()=>verifyRevisionSegment(segment,{...a,nativeWrites}),/REVISION_/);
 }
 assert.throws(()=>verifyRevisionSegment(segment,{...a,planSha:sha('other')}),/REVISION_REPLACE_HASH_MISMATCH/);
});

function loadRevisionModulesWithRoots({root,traceRoot,projectsRoot}){
 const prev={r:process.env.CONTROLLER_LOOP_ROOT,t:process.env.CONTROLLER_LOOP_TRACE_ROOT,p:process.env.CONTROLLER_LOOP_PROJECTS_ROOT};
 const targets=['../../src/core/paths.js','../../src/core/plan-artifact-proof.js','../../src/core/cursor-task-transcript.js',
  '../../src/core/reviewed-plan-evidence.js','../../src/core/reviewed-plan-revision.js','../../src/collect/controller-loop.js'];
 const savedCache=new Map();
 for(const rel of targets){const k=require.resolve(rel);savedCache.set(k,require.cache[k]);delete require.cache[k];}
 process.env.CONTROLLER_LOOP_ROOT=root;process.env.CONTROLLER_LOOP_TRACE_ROOT=traceRoot;process.env.CONTROLLER_LOOP_PROJECTS_ROOT=projectsRoot;
 const revision=require('../../src/core/reviewed-plan-revision.js');
 const controller=require('../../src/collect/controller-loop.js');
 const evidence=require('../../src/core/reviewed-plan-evidence.js');
 return {
  revision,controller,evidence,
  restore(){
   for(const [k,v] of savedCache.entries()){if(v)require.cache[k]=v;else delete require.cache[k];}
   if(prev.r===undefined)delete process.env.CONTROLLER_LOOP_ROOT;else process.env.CONTROLLER_LOOP_ROOT=prev.r;
   if(prev.t===undefined)delete process.env.CONTROLLER_LOOP_TRACE_ROOT;else process.env.CONTROLLER_LOOP_TRACE_ROOT=prev.t;
   if(prev.p===undefined)delete process.env.CONTROLLER_LOOP_PROJECTS_ROOT;else process.env.CONTROLLER_LOOP_PROJECTS_ROOT=prev.p;
  }
 };
}

test('probeReviewedRevision and collectPlanArtifact support unbound 1-char typo revisions with growing transcript and reject invalid states',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'unbound-rev-e2e-'));
 t.mock.method(os,'homedir',()=>tmp);
 const root=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),projectsRoot=path.join(tmp,'projects');
 const plansDir=path.join(tmp,'.cursor','plans');
 const loaded=loadRevisionModulesWithRoots({root,traceRoot,projectsRoot});
 try{
  const token='DOT_INFRA_UNBOUND_E2E_20261229_0250';
  const typo='DOT_INFRA_UNBOUND_E2F_20261229_0250';
  const id='DOT-INFRA-UNBOUND-E2E-20261229-0250';
  const planToken='DOT_INFRA_UNBOUND_E2E_PLAN_20261229_0250';
  const batchId='TEST_UNBOUND_BATCH_20261229';
  const cid='11111111-1111-4111-8111-111111111111';
  const origGen='22222222-2222-4222-8222-222222222222';
  const revGen='33333333-3333-4333-8333-333333333333';
  const reviewId='44444444-4444-4444-8444-444444444444';
  const marker='PLAN_REVISION_REQUEST_55555555-5555-4555-8555-555555555555';
  const workspace=path.join(tmp,'ws','proj');
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`;
  const revPrompt=marker+'\nTASK_TOKEN: '+token+'\nFix typo';
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(root,'tasks',token+'.json');
  put(taskFile,{task_token:token,task_id:id,batch_id:batchId,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   subagent_policy:'DENY_INTERNAL',phase_model_profiles:{plan:{model:'GPT-6.2 Astra',reasoning:'Max',fast:false,context:'272K'}}});
  put(path.join(root,'envelopes',token+'.json'),fs.readFileSync(taskFile,'utf8'));
  const envSha=sha(fs.readFileSync(taskFile));
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_token:token,task_id:id,requested_mode:'Plan',
   verified_mode:'Plan',no_retry:true,conversation_id:cid,envelope_sha256:envSha,updated_at:'2026-01-01T00:00:00Z'});
  put(path.join(root,'batch-ledgers',batchId+'.json'),{batch_id:batchId,status:'OPEN',tasks:[{task_token:token,task_id:id}]});
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'NO_HANDOFF'});
  const origBody=`# Plan\nTASK_ID: ${id}\nTASK_TOKEN: ${typo}\nPLAN_TOKEN: ${planToken}`;
  const origFileContent='---\nname: Unbound Plan\nisProject: false\n---\n\n'+origBody+'\n';
  const revFileContent=origFileContent.replace(typo,token);
  const planFile=path.join(plansDir,'unbound.plan.md');
  put(planFile,revFileContent);
  const origSha=sha(origFileContent),revSha=sha(revFileContent);
  const recDir=path.join(root,'recovery-evidence');
  put(path.join(recDir,token+'.original-plan-'+origSha+'.md'),origFileContent);
  const tx=path.join(projectsRoot,'proj','agent-transcripts',cid,cid+'.jsonl');
  // Transcript includes original turn AND appended revision turn (grew after original snapshot).
  const preTxRows=[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{name:'Unbound Plan',plan:origBody}}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ];
  const origTxSha=sha(preTxRows.join('\n')+'\n');
  const revTxRows=[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:revPrompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'StrReplace',input:{path:planFile,old_string:typo,new_string:token}}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'text',text:'Revision complete'}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ];
  put(tx,[...preTxRows,...revTxRows].join('\n')+'\n');
  const traceDir=path.join(traceRoot,'proj',cid);
  const origResp={hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:origGen,
   model:'gpt-6.2-astra-max',workspace_root:workspace,transcript_path:tx,timestamp:'2026-01-01T00:01:00Z',text:''};
  const revResp={hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:revGen,
   model:'gpt-6.2-astra-max',workspace_root:workspace,transcript_path:tx,timestamp:'2026-01-01T00:03:00Z',text:'Revision complete'};
  put(path.join(traceDir,'responses.jsonl'),JSON.stringify(origResp)+'\n'+JSON.stringify(revResp)+'\n');
  put(path.join(traceDir,'tools.jsonl'),'');
  const origHandoff=path.join(traceDir,'handoffs','h1.md'),revHandoff=path.join(traceDir,'handoffs','h2.md');
  put(origHandoff,`| Conversation ID | ${cid} |\n| Generation ID | ${origGen} |\n`);
  put(revHandoff,`| Conversation ID | ${cid} |\n| Generation ID | ${revGen} |\n`);
  const intentObj={schema_version:1,task_token:token,task_id:id,conversation_id:cid,marker,plan_sha256:origSha,
   prompt_sha256:sha(revPrompt),review_id:reviewId,created_at:'2026-01-01T00:02:00Z',no_retry:true,
   origin_kind:'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO',original_collection_absent:true,original_collection_sha256:null,
   original_accepted:false,original_token_verified:false,original_generation_id:origGen,
   original_handoff_sha256:sha(fs.readFileSync(origHandoff)),original_response_sha256:sha(JSON.stringify(origResp)),
   original_transcript_path:tx,original_transcript_sha256:origTxSha,original_plan_path:planFile,
   original_plan_typo_token:typo,original_plan_typo_edit_kind:'SUBSTITUTION',original_plan_typo_edit_index:20};
  put(path.join(recDir,token+'.plan-revision-intent.json'),intentObj);
  const resultObj={...intentObj,send_attempted:true,confirmation:'REVISION_MARKER_RENDERED'};
  put(path.join(recDir,token+'.plan-revision-result.json'),resultObj);

  const probeArgs={conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundTypo:true,traceRoot,plansDir};
  const proved=loaded.revision.probeReviewedRevision(token,probeArgs);
  assert.equal(proved.revision_review.revision_kind,'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO');
  assert.equal(proved.revision_review.original_collection_sha256,null);
  assert.equal(proved.revision_review.original_accepted,false);
  const originalTx=fs.readFileSync(tx,'utf8');
  put(tx,originalTx.replace('{"role":','{ "role":'));
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_ORIGINAL_TRANSCRIPT_CHANGED/);
  put(tx,originalTx);

  // Flag mismatch and negative guards fail closed.
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,unboundTypo:false}),/REVISION_UNBOUND_FLAG_REQUIRED/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,generation:origGen}),/REVISION_RESPONSE_IDENTITY_MISMATCH/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,planSha:origSha}),/REVISION_UNBOUND_ORIGIN_INVALID/);
  put(path.join(recDir,token+'.plan-revision-result.json'),{...resultObj,confirmation:'UNKNOWN_NO_RETRY'});
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_INTENT_MISMATCH/);
  put(path.join(recDir,token+'.plan-revision-result.json'),resultObj);
  put(planFile,revFileContent+'\n'+typo);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,planSha:sha(fs.readFileSync(planFile))}),/REVISION_REPLACE_HASH_MISMATCH/);
  put(planFile,revFileContent);

  // TOKEN_MISMATCH state must be rejected by collectPlanArtifact.
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'TOKEN_MISMATCH'});
  const prevExit=process.exitCode;
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundTypo:true});
  assert.equal(process.exitCode,1);process.exitCode=prevExit;

  // NO_HANDOFF transitions via existing LATE_HANDOFF_RECOVERY edge and commits first collection.
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'NO_HANDOFF'});
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundTypo:true});
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8')).state,'CONTROLLER_READY');
  const col=JSON.parse(fs.readFileSync(path.join(root,'collections',token+'.json'),'utf8'));
  assert.equal(col.revision_evidence.original_collection_sha256,null);
  assert.equal(col.revision_evidence.original_accepted,false);
  // Idempotent re-collect succeeds; duplicate distinct unbound revision is refused.
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundTypo:true});
  assert.equal(process.exitCode,prevExit);
  // Normal reviewTask accepts revised collection and reviewedPlan validates it.
  loaded.controller.reviewTask(token,'ACCEPTED','verified typo fixed');
  const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
  assert.equal(review.decision,'ACCEPTED');
  const rp=loaded.evidence.reviewedPlan({root,m:{task_id:id,task_token:token,plan_token:planToken},e:{workspace},
   binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:reviewId,expected_workspace:workspace,plans_directory:plansDir},
   expectedModel:'gpt-6.2-astra-max'});
  assert.equal(rp.generation_id,revGen);
 }finally{loaded.restore();fs.rmSync(tmp,{recursive:true,force:true})}
});

test('probeReviewedRevision and collectPlanArtifact support unbound missing task_id revisions with unique no-send claim and reject invalid states',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'unbound-missing-id-e2e-'));
 t.mock.method(os,'homedir',()=>tmp);
 const root=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),projectsRoot=path.join(tmp,'projects');
 const plansDir=path.join(tmp,'.cursor','plans');
 const loaded=loadRevisionModulesWithRoots({root,traceRoot,projectsRoot});
 try{
  const token='DOT_INFRA_MISSID_E2E_20261230_1440';
  const id='DOT-INFRA-MISSID-E2E-20261230-1440';
  const planToken='DOT_INFRA_MISSID_E2E_PLAN_20261230_1440';
  const batchId='TEST_MISSID_BATCH_20261230';
  const cid='11111111-1111-4111-8111-111111111111';
  const origGen='22222222-2222-4222-8222-222222222222';
  const revGen='33333333-3333-4333-8333-333333333333';
  const reviewId='44444444-4444-4444-8444-444444444444';
  const threadId='66666666-6666-4666-8666-666666666666';
  const marker='PLAN_REVISION_REQUEST_55555555-5555-4555-8555-555555555555';
  const workspace=path.join(tmp,'ws','proj');
  const model='gemini-helium-high';
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`;
  const revPrompt=marker+'\nTASK_TOKEN: '+token+'\nTASK_ID: '+id+'\nAdd exact task_id';
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(root,'tasks',token+'.json');
  put(taskFile,{task_token:token,task_id:id,batch_id:batchId,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   subagent_policy:'DENY_INTERNAL',phase_model_profiles:{plan:{model:'Gemini Helium',reasoning:'High',fast:false,context:'default'}}});
  put(path.join(root,'envelopes',token+'.json'),fs.readFileSync(taskFile,'utf8'));
  const envSha=sha(fs.readFileSync(taskFile));
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_token:token,task_id:id,requested_mode:'Plan',
   verified_mode:'Plan',no_retry:true,conversation_id:cid,envelope_sha256:envSha,updated_at:'2026-01-01T00:00:00Z'});
  put(path.join(root,'batch-ledgers',batchId+'.json'),{batch_id:batchId,status:'OPEN',tasks:[{task_token:token,task_id:id}]});
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'NO_HANDOFF'});
  const binding={state:'ARMED',phase:'PlanReady',no_retry:true,task_id:id,task_token:token,plan_token:planToken,
   codex_thread_id:threadId,expected_workspace:workspace,plans_directory:plansDir,conversation_id:cid,
   plan_expected_model:model,binding_scope_version:1};
  put(path.join(root,'state','cursor-wake-bindings',token+'.json'),{schema_version:1,scope_version:1,
   record_kind:'BINDING_SNAPSHOT',task_id:id,task_token:token,workspace,phase:'PlanReady',conversation_id:cid,binding});
  const baseClaim={task_id:id,task_token:token,phase:'PlanReady',no_retry:true,conversation_id:cid,generation_id:origGen,
   model,workspace,status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',receiver_status:'EXPECTED_GENERATION_PLAN_BINDING_MISSING',
   receiver_exit_code:3,receiver_ok:false,receiver_send_attempted:false,receiver_send_method:null,
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified'],
   event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:origGen,model,workspace_roots:[workspace]},
   binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:threadId,expected_model:model,
    expected_workspace:workspace,conversation_id:cid}};
  const claimFile=path.join(root,'state','cursor-wake-event-claims',origGen+'.json');
  put(claimFile,baseClaim);
  const claimSha=sha(fs.readFileSync(claimFile));
  const origBody=`# Plan\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}`;
  const origFileContent='---\nname: Missing Id Plan\nisProject: false\n---\n\n'+origBody+'\n';
  const revFileContent=origFileContent.replace('# Plan','# Plan\nTASK_ID: '+id);
  const planFile=path.join(plansDir,'missing-id.plan.md');
  put(planFile,revFileContent);
  const origSha=sha(origFileContent),revSha=sha(revFileContent);
  const recDir=path.join(root,'recovery-evidence');
  put(path.join(recDir,token+'.original-plan-'+origSha+'.md'),origFileContent);
  const tx=path.join(projectsRoot,'proj','agent-transcripts',cid,cid+'.jsonl');
  const preTxRows=[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{name:'Missing Id Plan',plan:origBody}}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ];
  const origTxSha=sha(preTxRows.join('\n')+'\n');
  const revTxRows=[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:revPrompt}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'tool_use',name:'StrReplace',input:{path:planFile,old_string:'# Plan',new_string:'# Plan\nTASK_ID: '+id}}]}}),
   JSON.stringify({role:'assistant',message:{content:[{type:'text',text:'Revision complete'}]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ];
  put(tx,[...preTxRows,...revTxRows].join('\n')+'\n');
  const traceDir=path.join(traceRoot,'proj',cid);
  const origResp={hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:origGen,
   model,workspace_root:workspace,transcript_path:tx,timestamp:'2026-01-01T00:01:00Z',text:''};
  const revResp={hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:revGen,
   model,workspace_root:workspace,transcript_path:tx,timestamp:'2026-01-01T00:03:00Z',text:'Revision complete'};
  put(path.join(traceDir,'responses.jsonl'),JSON.stringify(origResp)+'\n'+JSON.stringify(revResp)+'\n');
  put(path.join(traceDir,'tools.jsonl'),'');
  const origHandoff=path.join(traceDir,'handoffs','h1.md'),revHandoff=path.join(traceDir,'handoffs','h2.md');
  put(origHandoff,`| Conversation ID | ${cid} |\n| Generation ID | ${origGen} |\n`);
  put(revHandoff,`| Conversation ID | ${cid} |\n| Generation ID | ${revGen} |\n`);
  const intentObj={schema_version:1,task_token:token,task_id:id,conversation_id:cid,marker,plan_sha256:origSha,
   prompt_sha256:sha(revPrompt),review_id:reviewId,created_at:'2026-01-01T00:02:00Z',no_retry:true,
   origin_kind:'UNBOUND_MISSING_TASK_ID',original_collection_absent:true,original_collection_sha256:null,
   original_accepted:false,original_token_verified:true,original_task_id_verified:false,
   original_generation_id:origGen,
   original_handoff_sha256:sha(fs.readFileSync(origHandoff)),original_response_sha256:sha(JSON.stringify(origResp)),
   original_transcript_path:tx,original_transcript_sha256:origTxSha,original_plan_path:planFile,
   original_claim_sha256:claimSha};
  put(path.join(recDir,token+'.plan-revision-intent.json'),intentObj);
  const resultObj={...intentObj,send_attempted:true,confirmation:'REVISION_MARKER_RENDERED'};
  put(path.join(recDir,token+'.plan-revision-result.json'),resultObj);

  const probeArgs={conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundMissingTaskId:true,traceRoot,plansDir};
  const proved=loaded.revision.probeReviewedRevision(token,probeArgs);
  assert.equal(proved.revision_review.revision_kind,'UNBOUND_MISSING_TASK_ID');
  assert.equal(proved.revision_review.original_collection_sha256,null);
  assert.equal(proved.revision_review.original_accepted,false);
  assert.equal(proved.revision_review.original_token_verified,true);
  assert.equal(proved.revision_review.original_task_id_verified,false);
  assert.equal(proved.revision_review.original_claim_sha256,claimSha);

  // Flag mismatches and tampered evidence fail closed.
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,unboundMissingTaskId:false}),/REVISION_UNBOUND_FLAG_REQUIRED/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,unboundTypo:true,unboundMissingTaskId:false}),/REVISION_ORIGIN_MISMATCH/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,unboundTypo:true}),/REVISION_ORIGIN_CONFLICT/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,generation:origGen}),/REVISION_RESPONSE_IDENTITY_MISMATCH/);
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,{...probeArgs,planSha:origSha}),/REVISION_UNBOUND_ORIGIN_INVALID/);
  const originalTx=fs.readFileSync(tx,'utf8');
  put(tx,originalTx.replace('{"role":','{ "role":'));
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_ORIGINAL_TRANSCRIPT_CHANGED/);
  put(tx,originalTx);
  put(claimFile,{...baseClaim,receiver_send_attempted:true});
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_ORIGINAL_CLAIM_MISMATCH/);
  const extraClaim=path.join(root,'state','cursor-wake-event-claims','extra.json');
  put(claimFile,baseClaim);
  put(extraClaim,{...baseClaim,generation_id:'77777777-7777-4777-8777-777777777777'});
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_ORIGINAL_CLAIM_MISMATCH/);
  fs.unlinkSync(extraClaim);
  const buildInv=path.join(root,'state','cursor-build-invocations',token+'.json');
  put(buildInv,{});
  assert.throws(()=>loaded.revision.probeReviewedRevision(token,probeArgs),/REVISION_REVIEW_OR_BUILD_EXISTS/);
  fs.unlinkSync(buildInv);

  // TOKEN_MISMATCH state must be rejected by collectPlanArtifact.
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'TOKEN_MISMATCH'});
  const prevExit=process.exitCode;
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundMissingTaskId:true});
  assert.equal(process.exitCode,1);process.exitCode=prevExit;

  // NO_HANDOFF transitions via LATE_HANDOFF_RECOVERY and commits first collection.
  put(path.join(root,'state',token+'.json'),{task_token:token,state:'NO_HANDOFF'});
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundMissingTaskId:true});
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8')).state,'CONTROLLER_READY');
  const colPath=path.join(root,'collections',token+'.json');
  const col=JSON.parse(fs.readFileSync(colPath,'utf8'));
  assert.equal(col.revision_evidence.revision_kind,'UNBOUND_MISSING_TASK_ID');
  assert.equal(col.revision_evidence.original_collection_sha256,null);
  assert.equal(col.revision_evidence.original_accepted,false);
  assert.equal(col.revision_evidence.original_token_verified,true);
  assert.equal(col.revision_evidence.original_task_id_verified,false);
  assert.equal(col.revision_evidence.original_claim_sha256,claimSha);
  // Idempotent re-collect succeeds.
  loaded.controller.collectPlanArtifact(token,null,{conversation:cid,generation:revGen,marker,planSha:revSha,reviewId,confirmed:true,unboundMissingTaskId:true});
  assert.equal(process.exitCode,prevExit);
  // Normal reviewTask accepts revised collection and reviewedPlan validates it.
  loaded.controller.reviewTask(token,'ACCEPTED','verified task_id added');
  const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
  assert.equal(review.decision,'ACCEPTED');
  const rp=loaded.evidence.reviewedPlan({root,m:{task_id:id,task_token:token,plan_token:planToken},e:{workspace},
   binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:threadId,expected_workspace:workspace,plans_directory:plansDir},
   expectedModel:model});
  assert.equal(rp.generation_id,revGen);
 }finally{loaded.restore();fs.rmSync(tmp,{recursive:true,force:true})}
});
