'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {resolveObservedBuildRecovery}=require('../../src/core/observed-build-recovery.js');
const {observedBuildDeviationEvidence}=require('../../src/core/reviewed-build-evidence.js');
const {settleObservedBuild,verifyOperatorArchive}=require('../../src/dispatch/controller-dispatch-task.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const shaLower=x=>crypto.createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const shaJsonLower=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const UUID_A='11111111-1111-4111-8111-111111111111';
const UUID_B='22222222-2222-4222-8222-222222222222';
const UUID_C='33333333-3333-4333-8333-333333333333';
const THREAD='44444444-4444-4444-8444-444444444444';
const TURN='55555555-5555-4555-8555-555555555555';
const WORK_MODEL='claude-sonnet-5-6-low';
const put=(f,v,padded=false)=>{
 fs.mkdirSync(path.dirname(f),{recursive:true});
 const text=typeof v==='string'?v:JSON.stringify(v,null,2)+'\n';
 fs.writeFileSync(f,padded?'\0'.repeat(64)+text:text);
 return text;
};
const rows=f=>fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
function slotFixture({token='DOT_OBSERVED_RECOVERY_TEST_2131',id='DOT-OBSERVED-RECOVERY-TEST-2131',
 planToken='DOT_OBSERVED_RECOVERY_TEST_PLAN_2131',conversation=UUID_A,gen=UUID_C,
 workspaceName='workspace-one',model=WORK_MODEL,tailPrefix='TASK_TOKEN: ',tokenlessSummary=false,
 paddedArchive=false}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'observed-recovery-'));
 const traceRoot=path.join(root,'trace'),projectsRoot=path.join(root,'projects');
 const workspace=path.join(root,workspaceName),planFile=path.join(root,'plan.md');
 const tx=path.join(projectsRoot,conversation,conversation+'.jsonl');
 const original='---\nstatus: pending\n---\n'+id+'\n'+token+'\nPLAN_TOKEN: '+planToken+'\n';
 const current=original.replace('status: pending','status: completed');
 put(planFile,current);
 const b={schema_version:1,state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',phase:'BuildComplete',
  no_retry:true,task_id:id,task_token:token,plan_token:planToken,expected_workspace:workspace,
  conversation_id:conversation,codex_thread_id:THREAD,plans_directory:path.dirname(planFile),
  build_armed_from_generation:UUID_B,build_plan_file:planFile,build_plan_sha256:sha(original),
  plan_expected_model:model,build_expected_model:model,expected_model:model,
  plan_ready_confirmation:'MANUAL_USER_MESSAGE',conversation_bound:true};
 const task={task_id:id,task_token:token,mode:'Plan',workspace,prompt:'Build '+token+' exactly'};
 put(path.join(root,'tasks',token+'.json'),task);
 const coll={task_token:token,envelope:{task_id:id},collection_commit_transaction_id:'tx',
  identity:{conversation_id:conversation,generation_id:UUID_B,workspace},
  plan_artifact:{token_verified:true,path:planFile,sha256:sha(original)}};
 const collFile=path.join(root,'collections',token+'.json');put(collFile,coll);
 const digest=sha(fs.readFileSync(collFile,'utf8'));
 const state={task_token:token,state:'CONTROLLER_READY',collection_sha256:digest,
  collection_commit:{status:'COMMITTED',collection_sha256:digest,task_id:id,task_token:token,transaction_id:'tx'}};
 put(path.join(root,'state',token+'.json'),state);
 const intentAt='2026-12-27T00:00:00.000Z';
 const inv={schema_version:1,status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',
  outcome:'UNKNOWN_NO_GENERATION_START_PROOF',no_retry:true,task_id:id,task_token:token,
  plan_token:planToken,conversation_id:conversation,workspace,plan_file:planFile,
  plan_sha256:sha(original),plan_generation_id:UUID_B,expected_model:model,
  build_intent_at:intentAt,created_at:intentAt,
  click_evidence:{clicked:true,task_id:id,conversation_id:conversation,plan_tab_selected:true,
   plan_name:'plan.md',hit_evidence:{build_point:{x:120,y:80}}}};
 const invFile=path.join(root,'state','cursor-build-invocations',token+'.json');
 const invText=put(invFile,inv);
 const archFields={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_id:id,
  task_token:token,run_id:'run-1',workspace,phase:'BuildComplete',delivery_outcome:'UNKNOWN',
  no_retry:true,authorization:{source:'USER_DIRECT',
   confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
  operator_observation:{status:'USER_CONFIRMED_STOPPED',conversation_bound:true},
  binding_sha256:'',archived_at:'2026-12-27T00:10:00.000Z',
  source_snapshot:{sources:[],binding_sha256:''}};
 const archiveFile=path.join(root,'state','cursor-wake-binding-archives',token+'.json');
 const archiveSha=shaJsonLower(archFields);
 archFields.binding_sha256=archiveSha;
 archFields.source_snapshot.binding_sha256=archiveSha;
 b.operator_archive_sha256=shaJsonLower(archFields);
 const archiveText=put(archiveFile,archFields,paddedArchive);
 b.operator_archived_at=archFields.archived_at;
 const scoped={schema_version:1,scope_version:1,record_kind:'BINDING_SNAPSHOT',task_id:id,
  task_token:token,workspace,phase:'BuildComplete',conversation_id:conversation,
  generation_id:UUID_B,updated_at:archFields.archived_at,binding:b};
 put(path.join(root,'state','cursor-wake-bindings',token+'.json'),scoped);
 put(path.join(root,'state','cursor-wake-binding.json'),b);
 const reply='Implemented everything.\n'+tailPrefix+token;
 const response={hook_event_name:'afterAgentResponse',conversation_id:conversation,
  generation_id:gen,workspace_root:workspace,model,timestamp:'2026-12-27T00:20:00.000Z',
  transcript_path:tx,text:reply};
 const traceDir=path.join(traceRoot,path.win32.basename(workspace),conversation);
 const stamp='2026-12-27T00-20-00_'+gen.slice(0,12)+'.md';
 const handoffFile=path.join(traceDir,'handoffs',stamp);
 put(handoffFile,'handoff for '+gen);
 const handoffSha=sha(fs.readFileSync(handoffFile,'utf8'));
 const txRows=[{role:'user',message:{content:[{type:'text',text:'<user_query>\n'+task.prompt+'\n</user_query>'}]}},
  {role:'assistant',message:{content:[{type:'text',text:reply}]}},
  {type:'turn_ended',status:'success'}];
 put(tx,txRows.map(x=>JSON.stringify(x)).join('\n')+'\n');
 const responseFile=path.join(traceDir,'responses.jsonl');
 const responseLines=[JSON.stringify(response)];
 if(tokenlessSummary)responseLines.push(JSON.stringify({...response,
  generation_id:'92c6b223-2fbe-46e1-b938-3e0616aa9c91',
  timestamp:'2026-12-27T00:20:28.000Z',text:''}));
 put(responseFile,responseLines.join('\n')+'\n');
 const files={root,traceRoot,projectsRoot,workspace,planFile,tx,responseFile,handoffFile,
  handoffSha,archiveText,invText,invFile,b,task,coll,response,reply,original,current,
  taskFile:path.join(root,'tasks',token+'.json'),inv,stamp};
 return files;
}
function change(f,file,patch){
 const before=fs.readFileSync(file,'utf8');
 if(file.endsWith('.jsonl')){
  const lines=before.split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
  const next=typeof patch==='function'?patch(lines[0],lines):{...lines[0],...patch};
  fs.writeFileSync(file,(Array.isArray(next)?next:[next]).map(x=>JSON.stringify(x)).join('\n')+'\n','utf8');
 }else{
  const value=JSON.parse(before);
  const next=typeof patch==='function'?patch(value):{...value,...patch};
  fs.writeFileSync(file,JSON.stringify(next,null,2)+'\n','utf8');
 }
 return ()=>fs.writeFileSync(file,before,'utf8');
}

test('pure resolver accepts genuine terminal Build generation with exact bindings',()=>{
 const f=slotFixture({tokenlessSummary:true,paddedArchive:true});
 try{
  const {proof,evidence_sha256}=resolveObservedBuildRecovery(f.root,f.b,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot});
  assert.equal(evidence_sha256,shaJsonLower(proof));
  assert.equal(proof.kind,'OBSERVED_TERMINAL_BUILD_GENERATION_NO_REPLAY');
  assert.equal(proof.observed_model,WORK_MODEL);
  assert.equal(proof.generation_id,f.response.generation_id);
  assert.equal(proof.handoff_file,f.stamp);
  assert.equal(proof.handoff_sha256,f.handoffSha);
  assert.equal(proof.matching_prompt_count,1);
  assert.equal(proof.plan_frontmatter_status_only,true);
  assert.equal(proof.invocation_sha256,sha(f.invText));
  assert.equal(proof.archive_sha256,f.b.operator_archive_sha256);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('rejects tokenless alternate summary as non-work and wrong generation or conversation',()=>{
 const f=slotFixture({tokenlessSummary:true});
 const resolve=()=>resolveObservedBuildRecovery(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.projectsRoot});
 try{
  assert.equal(resolve().proof.generation_id,UUID_C);
  const nonempty=change(f,f.responseFile,(_,lines)=>[lines[0],{...lines[1],text:'alternate summary'}]);
  assert.throws(resolve,/ALTERNATE_NONEMPTY_SUMMARY/);nonempty();
  const wrongConv=change(f,f.responseFile,value=>({...value,conversation_id:UUID_B}));
  assert.throws(resolve,/WORK_GENERATION_NOT_UNIQUE/);wrongConv();
  const wrongModel=change(f,f.responseFile,value=>({...value,model:'other-model'}));
  assert.throws(resolve,/ALTERNATE_NONEMPTY_SUMMARY|WORK_GENERATION_NOT_UNIQUE/);wrongModel();
  assert.equal(resolve().proof.generation_id,UUID_C);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('rejects wrong workspace, transcript, handoff and invocation status',()=>{
 const f=slotFixture();
 try{
  const bad={...f.b,expected_workspace:path.join(f.root,'other')};
  assert.throws(()=>resolveObservedBuildRecovery(f.root,bad,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot}),/ARCHIVE_AUTHORIZATION_INVALID/);
  const outside=path.join(f.root,'outside');fs.mkdirSync(outside,{recursive:true});
  const externalTx=path.join(outside,'x.jsonl');
  fs.writeFileSync(externalTx,fs.readFileSync(f.tx,'utf8'),'utf8');
  change(f,f.responseFile,value=>({...value,transcript_path:externalTx}));
  assert.throws(()=>resolveObservedBuildRecovery(f.root,f.b,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot}),/TRANSCRIPT_OUTSIDE_PROJECTS/);
  const undoOutside=change(f,f.responseFile,value=>({...value,transcript_path:f.tx}));
  fs.unlinkSync(f.handoffFile);
  assert.throws(()=>resolveObservedBuildRecovery(f.root,f.b,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot}),/HANDOFF_MISSING/);
  undoOutside();
  change(f,f.invFile,{status:'BUILD_CLICK_SUBMITTED',outcome:'GENERATION_START_OBSERVED'});
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot}),/INVOCATION_NOT_UNKNOWN/);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});

test('two independent token-scoped slots do not cross-bind',()=>{
 const a=slotFixture({token:'DOT_OBSERVED_RECOVERY_TEST_2131',id:'DOT-OBSERVED-RECOVERY-TEST-2131',
  planToken:'DOT_OBSERVED_RECOVERY_TEST_PLAN_2131',conversation:UUID_A,gen:UUID_C,
  workspaceName:'workspace-one',tailPrefix:'TASK_TOKEN: '});
 const b=slotFixture({token:'DOT_OBSERVED_RECOVERY_TEST_1840',id:'DOT-OBSERVED-RECOVERY-TEST-1840',
  planToken:'DOT_OBSERVED_RECOVERY_TEST_PLAN_1840',conversation:UUID_B,gen:'66666666-6666-4666-8666-666666666666',
  workspaceName:'workspace-two',tailPrefix:''});
 try{
  const pa=resolveObservedBuildRecovery(a.root,a.b,{traceRoot:a.traceRoot,projectsRoot:a.projectsRoot});
  const pb=resolveObservedBuildRecovery(b.root,b.b,{traceRoot:b.traceRoot,projectsRoot:b.projectsRoot});
  assert.equal(pa.proof.task_token,a.b.task_token);assert.equal(pb.proof.task_token,b.b.task_token);
  assert.equal(pa.proof.conversation_id,UUID_A);assert.equal(pb.proof.conversation_id,UUID_B);
  assert.notEqual(pa.evidence_sha256,pb.evidence_sha256);
  assert.throws(()=>resolveObservedBuildRecovery(a.root,b.b,
   {traceRoot:a.traceRoot,projectsRoot:a.projectsRoot}),/ARCHIVE_AUTHORIZATION_INVALID|WORK_GENERATION_NOT_UNIQUE/);
 }finally{fs.rmSync(a.root,{recursive:true,force:true});fs.rmSync(b.root,{recursive:true,force:true})}
});

test('settlement requires controller confirmation, preserves original UNKNOWN bytes and attaches observed_build only to archive',()=>{
 const f=slotFixture();
 try{
  const task={task_id:f.b.task_id,task_token:f.b.task_token};
  const opts={root:f.root,traceRoot:f.traceRoot,projectsRoot:f.projectsRoot,
   threadId:f.b.codex_thread_id,turnId:TURN,decision:'ACCEPTED',controllerConfirmed:true};
  const before={inv:f.invText,archive:f.archiveText,task:fs.readFileSync(f.taskFile,'utf8'),
   state:fs.readFileSync(path.join(f.root,'state',f.b.task_token+'.json'),'utf8'),
   coll:fs.readFileSync(path.join(f.root,'collections',f.b.task_token+'.json'),'utf8'),
   binding:fs.readFileSync(path.join(f.root,'state','cursor-wake-binding.json'),'utf8')};
  assert.throws(()=>settleObservedBuild(task,{...opts,controllerConfirmed:false}),/REVIEW_REQUIRED/);
  assert.throws(()=>settleObservedBuild(task,{...opts,decision:'UNKNOWN'}),/REVIEW_REQUIRED/);
  assert.throws(()=>settleObservedBuild(task,{...opts,threadId:UUID_A}),/REVIEW_REQUIRED/);
  assert.equal(verifyOperatorArchive(f.root,f.b,f.b.task_token),
   'PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY');
  const first=settleObservedBuild(task,opts);
  assert.equal(first.stage,'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY');
  assert.equal(first.observed_build_attached,true);
  assert.equal(verifyOperatorArchive(f.root,f.b,f.b.task_token),
   'PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY');
  assert.equal(fs.readFileSync(f.invFile,'utf8'),before.inv);
  assert.equal(fs.readFileSync(f.taskFile,'utf8'),before.task);
  assert.equal(fs.readFileSync(path.join(f.root,'state',f.b.task_token+'.json'),'utf8'),before.state);
  assert.equal(fs.readFileSync(path.join(f.root,'collections',f.b.task_token+'.json'),'utf8'),before.coll);
  assert.equal(fs.readFileSync(path.join(f.root,'state','cursor-wake-binding.json'),'utf8'),before.binding);
  const archive=JSON.parse(fs.readFileSync(path.join(f.root,'state','cursor-wake-binding-archives',f.b.task_token+'.json'),'utf8'));
  assert.equal(archive.observed_build.evidence_sha256,first.evidence_sha256);
  assert.equal(archive.observed_build.review.decision,'ACCEPTED');
  assert.deepEqual(archive.observed_build.review,{codex_thread_id:f.b.codex_thread_id,
   turn_id:TURN,decision:'ACCEPTED',source:'CONTROLLER_VERIFIED_CODEX_REVIEW'});
  const {observed_build,...original}=archive;
  assert.equal(shaJsonLower(original),f.b.operator_archive_sha256);
  assert.equal(settleObservedBuild(task,opts).evidence_sha256,first.evidence_sha256);
  assert.throws(()=>observedBuildDeviationEvidence(f.root,f.b,
   {traceRoot:f.traceRoot,projectsRoot:f.projectsRoot}),/SETTLEMENT_EXISTS/);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});


test('binds a tokenless native work response to frozen successful writes and rejects active summaries',()=>{
 const f=slotFixture();
 try{
  const token=f.b.task_token,dir=path.dirname(f.responseFile),scope=['src/file.js'];
  const frozen=path.join(f.root,'state','frozen-build-scopes',token+'.json');
  put(frozen,{task_id:f.b.task_id,task_token:token,plan_sha256:f.b.build_plan_sha256,
   proposal:{files:scope.map(path=>({path}))}});
  change(f,f.invFile,{frozen_build_scope_sha256:sha(fs.readFileSync(frozen)),build_write_scope:scope});
  const reply='Implementation complete.',summary='Background checks completed.';
  const response={...f.response,text:reply},summaryRow={...response,
   generation_id:'92c6b223-2fbe-46e1-b938-3e0616aa9c91',timestamp:'2026-12-27T00:20:28.000Z',text:summary};
  put(f.responseFile,[response,summaryRow].map(x=>JSON.stringify(x)).join('\n')+'\n');
  const msg=text=>({role:'assistant',message:{content:[{type:'text',text}]}});
  put(f.tx,[{role:'user',message:{content:[{type:'text',text:f.task.prompt}]}},msg(reply),
   {type:'turn_ended',status:'success'},msg(summary),{type:'turn_ended',status:'success'}]
   .map(x=>JSON.stringify(x)).join('\n')+'\n');
  const target=path.join(f.workspace,scope[0]),tool={conversation_id:f.b.conversation_id,
   generation_id:response.generation_id,tool_name:'Write',timestamp:'2026-12-27T00:20:00.000Z',
   tool_input:{file_path:target},tool_output:{file_path:target,success:true}};
  const tools=path.join(dir,'tools.jsonl');put(tools,JSON.stringify(tool)+'\n');
  const resolve=()=>resolveObservedBuildRecovery(f.root,f.b,{traceRoot:f.traceRoot,projectsRoot:f.projectsRoot});
  assert.equal(resolve().proof.generation_id,response.generation_id);
  assert.ok(resolve().proof.native_write_evidence_sha256);
  const undo=change(f,tools,(_,lines)=>[...lines,{...tool,generation_id:summaryRow.generation_id}]);
  assert.throws(resolve,/ALTERNATE_NONEMPTY_SUMMARY|WORK_GENERATION_NOT_UNIQUE/);undo();
  change(f,tools,{tool_output:{file_path:target,success:false}});
  assert.throws(resolve,/WORK_GENERATION_NOT_UNIQUE/);
 }finally{fs.rmSync(f.root,{recursive:true,force:true})}
});
