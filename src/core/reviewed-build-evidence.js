'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths.js');
const {resolveObservedBuildRecovery}=require('./observed-build-recovery.js');
const firstHook=require('./first-hook-profile.js');
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const shaFile=f=>sha(fs.readFileSync(f));
function assert(v,code){if(!v)throw Error(code)}
function readMaybe(f){try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}}
function canonicalWorkspacePath(value){
 if(typeof value!=='string'||!value.trim())return null;
 const cursorDrivePath=value.match(/^\/([a-z]):[\\/](.*)$/i);
 const normalized=cursorDrivePath
  ?cursorDrivePath[1]+':\\'+cursorDrivePath[2].replace(/[\\/]+/g,'\\')
  :value;
 return path.resolve(normalized).toLowerCase();
}
function claimRows(root,taskToken){
 const dir=path.join(root,'state','cursor-wake-event-claims');
 if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir).filter(name=>name.endsWith('.json')).flatMap(name=>{
  try{
   const file=path.join(dir,name),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size>64*1024)return [];
   const value=JSON.parse(fs.readFileSync(file,'utf8'));
   return value?.task_token===taskToken?[value]:[];
  }catch{return []}
 });
}
function observedBuildDeviationEvidence(root,b,{traceRoot=TRACE_ROOT,projectsRoot=PROJECTS_ROOT,allowSettled=false}={}){
 // The operator-archived UNKNOWN recovery path is strictly narrower than the
 // ARMED / BUILD_CLICK_SUBMITTED model-deviation path: exact observed terminal
 // work generation, never a blanket acceptance of missing generation proof.
 if(b?.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'){
   const token=b?.task_token;
   const check=(v,c)=>assert(v,'OBSERVED_BUILD_'+c);
   check(TOKEN.test(token||'')&&UUID.test(b.conversation_id||'')&&UUID.test(b.codex_thread_id||'')&&
     b.phase==='BuildComplete'&&b.no_retry===true,'BINDING_INVALID');
   const inv=readMaybe(path.join(root,'state','cursor-build-invocations',token+'.json'));
   check(inv?.status==='BUILD_CLICK_UNCERTAIN_NO_RETRY'&&
     inv.outcome==='UNKNOWN_NO_GENERATION_START_PROOF'&&inv.no_retry===true,'INVOCATION_NOT_UNKNOWN');
   if(!allowSettled)
     check(!readMaybe(path.join(root,'state','cursor-wake-failure-settlements',token+'.BuildComplete.json')),
       'SETTLEMENT_EXISTS');
   return resolveObservedBuildRecovery(root,b,{traceRoot,projectsRoot});
 }
 const check=(v,c)=>assert(v,'OBSERVED_BUILD_'+c);
 const read=f=>{const st=fs.lstatSync(f);check(st.isFile()&&!st.isSymbolicLink()&&st.size<=32*1024*1024,'FILE_INVALID');
  return fs.readFileSync(f,'utf8')};
 const rows=f=>read(f).split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x.replace(/^\uFEFF/,'')));
 const token=b?.task_token;
 check(b?.state==='ARMED'&&b.phase==='BuildComplete'&&b.no_retry===true&&TOKEN.test(token||'')&&
  UUID.test(b.conversation_id||'')&&UUID.test(b.codex_thread_id||''),'BINDING_INVALID');
 const taskFile=path.join(root,'tasks',token+'.json'),stateFile=path.join(root,'state',token+'.json'),
  collectionFile=path.join(root,'collections',token+'.json'),invFile=path.join(root,'state','cursor-build-invocations',token+'.json');
 const task=readMaybe(taskFile),state=readMaybe(stateFile),collection=readMaybe(collectionFile),inv=readMaybe(invFile);
 const claims=claimRows(root,token),pc=claims.filter(c=>c.phase==='PlanReady'),bc=claims.filter(c=>c.phase==='BuildComplete');
 const revision=inv?.reviewed_plan_generation_id?require('./reviewed-plan-evidence.js').reviewedRevisionForBinding({
  root,m:{task_id:b.task_id,task_token:token,plan_token:b.plan_token},e:{workspace:b.expected_workspace},
  binding:b,expectedModel:b.plan_expected_model,claims,completedBuild:true}):null;
 if(revision)check(revision.generation_id===inv.reviewed_plan_generation_id&&
  revision.plan_sha256===b.build_plan_sha256,'REVISION_INVALID');
 const digest=shaFile(collectionFile),ws=canonicalWorkspacePath(b.expected_workspace),plan=collection?.plan_artifact;
 check(task?.task_id===b.task_id&&task.task_token===token&&task.mode==='Plan'&&
  canonicalWorkspacePath(task.workspace)===ws&&state?.state==='CONTROLLER_READY'&&state.task_token===token&&
  state.collection_commit?.status==='COMMITTED'&&state.collection_sha256===digest&&
  state.collection_commit.collection_sha256===digest&&state.collection_commit.task_id===b.task_id&&
  state.collection_commit.task_token===token&&state.collection_commit.transaction_id===collection?.collection_commit_transaction_id&&
  collection.task_token===token&&collection.envelope?.task_id===b.task_id&&
  collection.identity?.conversation_id===b.conversation_id&&collection.identity.generation_id===(revision?.generation_id||b.build_armed_from_generation)&&
  canonicalWorkspacePath(collection.identity.workspace)===ws&&plan?.token_verified===true&&
  canonicalWorkspacePath(plan.path)===canonicalWorkspacePath(b.build_plan_file)&&plan.sha256===b.build_plan_sha256,'PLAN_COLLECTION_INVALID');
 check(typeof plan.path==='string','PLAN_CHANGED');
 const planText=read(plan.path),currentPlanSha=sha(planText);
 // Cursor may mark only frontmatter todos completed during Build. Prove the
 // original bytes by reversing those status values in memory.
 const front=planText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
 const restored=front?front.replace(/status: completed/g,'status: pending')+planText.slice(front.length):null;
 check(currentPlanSha===plan.sha256||(restored&&sha(restored)===plan.sha256),'PLAN_CHANGED');
 check(planText.includes(b.task_id)&&planText.includes(token)&&
  planText.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+b.plan_token,'PLAN_IDENTITY_INVALID');
 const manualNoSend=claims.length===1&&pc.length===1&&b.plan_ready_confirmation==='MANUAL_USER_MESSAGE'&&
  pc[0].status==='TARGET_THREAD_OR_MODE_MISMATCH'&&pc[0].receiver_exit_code===4&&
  pc[0].receiver_send_attempted!==true&&Array.isArray(pc[0].receiver_stages)&&
  !pc[0].receiver_stages.some(s=>/draft_written|invoke_start|send_attempt/i.test(s))&&
  pc[0].task_id===b.task_id&&pc[0].conversation_id===b.conversation_id&&
  pc[0].generation_id===b.build_armed_from_generation&&canonicalWorkspacePath(pc[0].workspace)===ws&&
  pc[0].model===b.plan_expected_model&&pc[0].no_retry===true;
 const acceptedNoWake=(manualNoSend||claims.length===0&&b.plan_ready_confirmation==='REVIEWED_COMMITTED_PLAN_NO_WAKE')?
  require('./reviewed-plan-evidence.js').reviewedPlan({root,m:{task_id:b.task_id,task_token:token,plan_token:b.plan_token},
   e:{workspace:b.expected_workspace},binding:b,expectedModel:b.plan_expected_model,completedBuild:true}):null;
 // A genuine BuildComplete wake is separate from the PlanReady claim.
 // It is evidence of controller wake, never proof that the Build click returned.
 const confirmedBuild=bc.length===1&&inv?.status==='BUILD_CLICK_UNCERTAIN_NO_RETRY'&&
  bc[0].status==='WAKE_CONFIRMED'&&bc[0].receiver_exit_code===0&&bc[0].receiver_status==='UIA_WAKE_CONFIRMED'&&
  bc[0].no_retry===true&&bc[0].task_id===b.task_id&&bc[0].task_token===token&&
  bc[0].conversation_id===b.conversation_id&&bc[0].generation_id!==b.build_armed_from_generation&&
  bc[0].model===b.build_expected_model&&canonicalWorkspacePath(bc[0].workspace)===ws&&
  bc[0].binding?.task_token===token&&bc[0].binding?.plan_token===b.plan_token&&
  bc[0].binding?.build_plan_sha256===b.build_plan_sha256&&
  bc[0].binding?.codex_thread_id===b.codex_thread_id&&
  bc[0].identity_sha256===inv.identity_sha256&&bc[0].worker_id===inv.worker_id&&bc[0].controller_id===inv.controller_id&&
  bc[0].event?.hook_event_name==='afterAgentResponse'&&bc[0].event.conversation_id===b.conversation_id&&
  bc[0].event.generation_id===bc[0].generation_id&&bc[0].event.model===bc[0].model&&
  Date.parse(bc[0].claimed_at)>=Date.parse(inv.created_at);
 check(bc.length===(confirmedBuild?1:0)&&claims.length===pc.length+bc.length,'CLAIMS_CONFLICT');
 check((acceptedNoWake&&acceptedNoWake.generation_id===b.build_armed_from_generation&&
  acceptedNoWake.plan_sha256===b.build_plan_sha256)||((revision?pc.length===2:pc.length===1)&&
  pc.some(c=>c.status==='WAKE_CONFIRMED'&&c.receiver_exit_code===0&&c.conversation_id===b.conversation_id&&
   c.generation_id===b.build_armed_from_generation&&c.model===(b.plan_expected_model||b.expected_model)&&c.no_retry===true&&
   canonicalWorkspacePath(c.workspace)===ws&&c.event?.hook_event_name==='afterAgentResponse'&&
   c.event.conversation_id===b.conversation_id&&c.event.generation_id===c.generation_id&&c.event.model===c.model)),'CLAIMS_CONFLICT');
 const unknownIntent=inv?.status==='BUILD_CLICK_UNCERTAIN_NO_RETRY'&&
  ['UNKNOWN_NO_RETRY','UNKNOWN_NO_GENERATION_START_PROOF'].includes(inv.outcome)&&
  inv.activation_surface==='ORIGINAL_EDITOR_TOP_BUILD'&&inv.input_dispatch==='CDP_MOUSE_TRUSTED_POINTER'&&
  inv.element_click_count===0&&Number.isFinite(Date.parse(inv.build_intent_at||''))&&
  inv.build_intent_at===inv.created_at;
 const submitted=inv?.status==='BUILD_CLICK_SUBMITTED'&&inv.click_evidence?.clicked===true&&
  inv.click_evidence.task_id===b.task_id&&inv.click_evidence.conversation_id===b.conversation_id&&
  inv.click_evidence.plan_tab_selected===true&&inv.click_evidence.plan_name===path.basename(b.build_plan_file);
 check((unknownIntent||submitted)&&inv.no_retry===true&&inv.task_id===b.task_id&&inv.task_token===token&&
  inv.plan_token===b.plan_token&&inv.conversation_id===b.conversation_id&&
  canonicalWorkspacePath(inv.workspace)===ws&&inv.plan_file===b.build_plan_file&&inv.plan_sha256===b.build_plan_sha256&&
  inv.plan_generation_id===b.build_armed_from_generation&&inv.expected_model===b.build_expected_model,'INVOCATION_INVALID');
 const dir=path.join(traceRoot,path.win32.basename(b.expected_workspace),b.conversation_id);
 const responses=rows(path.join(dir,'responses.jsonl'));
 const exact=responses.filter(r=>r.hook_event_name==='afterAgentResponse'&&r.conversation_id===b.conversation_id&&
  UUID.test(r.generation_id||'')&&r.generation_id!==b.build_armed_from_generation&&r.generation_id!==revision?.generation_id&&
  canonicalWorkspacePath(r.workspace_root)===ws&&Date.parse(r.timestamp)>=Date.parse(inv.created_at)&&
  typeof r.text==='string'&&(unknownIntent?r.model===b.build_expected_model&&
   r.text.trimEnd().split(/\r?\n/).at(-1)?.replace(/`/g,'')==='TASK_TOKEN: '+token:
   acceptedNoWake?firstHook.matchesProfileFamily(task.phase_model_profiles.build,r.model):
   r.text.trimEnd().split(/\r?\n/).at(-1)==='TASK_TOKEN: '+token));
 check(acceptedNoWake?exact.length>=1&&exact.length<=2&&
  new Set(exact.map(x=>x.generation_id)).size===exact.length&&
  exact.every((x,i)=>i===0||Date.parse(x.timestamp)>Date.parse(exact[i-1].timestamp)):
  exact.length===1,'RESPONSE_NOT_UNIQUE');
 // Prefer the unique actual task handoff over later tokenless background summaries.
 const work=exact.filter(x=>x.text.trimEnd().split(/\r?\n/).at(-1)?.replace(/`/g,'')==='TASK_TOKEN: '+token);
 check(work.length===1||(work.length===0&&exact.length===1),'RESPONSE_WORK_GENERATION_AMBIGUOUS');
 const r=work[0]||exact[0];
 if(confirmedBuild)check(bc[0].generation_id===r.generation_id,'BUILD_CLAIM_GENERATION_MISMATCH');
 check(firstHook.validModel(r.model)&&(unknownIntent||acceptedNoWake||r.model!==b.build_expected_model)&&typeof r.transcript_path==='string'&&
  path.win32.basename(r.transcript_path).toLowerCase()===b.conversation_id.toLowerCase()+'.jsonl'&&
  path.win32.basename(path.win32.dirname(r.transcript_path)).toLowerCase()===b.conversation_id.toLowerCase(),'MODEL_OR_TRANSCRIPT_INVALID');
 const relative=path.relative(fs.realpathSync(projectsRoot),fs.realpathSync(r.transcript_path));
 check(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative),'TRANSCRIPT_OUTSIDE_PROJECTS');
 const tx=rows(r.transcript_path),text=x=>Array.isArray(x?.message?.content)?
  x.message.content.filter(y=>y.type==='text').map(y=>y.text||'').join(''):'';
 const prompts=tx.filter(x=>x.role==='user'&&
  (text(x).match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||text(x)).replace(/\s+/g,'')===
   String(task.prompt||'').replace(/\s+/g,''));
 const hits=tx.map((x,i)=>x.role==='assistant'&&
  (unknownIntent?text(x).trim()===r.text.trim():text(x)===r.text)?i:-1).filter(i=>i>=0);
 check(prompts.length>=1&&hits.length===1&&tx.findIndex(x=>x===prompts[0])<hits[0],'TRANSCRIPT_IDENTITY_AMBIGUOUS');
 const boundary=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
 check(boundary?.type==='turn_ended'&&boundary.status==='success','TERMINAL_NOT_PROVEN');
 const proof={schema_version:1,kind:unknownIntent?'OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY':'OBSERVED_TERMINAL_BUILD_MODEL_DEVIATION',
  ...(unknownIntent?{delivery_outcome:'UNKNOWN_NO_RETRY'}:{}),no_retry:true,task_id:b.task_id,
  task_token:token,plan_token:b.plan_token,conversation_id:b.conversation_id,generation_id:r.generation_id,
  workspace:b.expected_workspace,expected_model:b.build_expected_model,observed_model:r.model,
  plan_sha256:b.build_plan_sha256,current_plan_sha256:currentPlanSha,
  plan_frontmatter_status_only:currentPlanSha!==plan.sha256,plan_collection_sha256:digest,invocation_sha256:shaFile(invFile),
  ...(confirmedBuild?{build_wake_claim_sha256:sha(JSON.stringify(bc[0])),build_wake_status:'WAKE_CONFIRMED'}:{}),
  plan_claim_sha256:acceptedNoWake?null:sha(JSON.stringify(pc.find(c=>c.generation_id===b.build_armed_from_generation))),
  reviewed_plan_collection_sha256:acceptedNoWake?.collection_sha256||null,response_sha256:sha(JSON.stringify(r)),
  matching_prompt_count:prompts.length,terminal_sha256:sha(JSON.stringify(boundary))};
 return {proof,evidence_sha256:sha(JSON.stringify(proof))};
}

function matchesReviewedEvidence(record,current){
 const serialized=JSON.stringify(record?.evidence);
 if(typeof serialized!=='string'||sha(serialized)!==record.evidence_sha256)return false;
 if(record.evidence_sha256===current.evidence_sha256&&serialized===JSON.stringify(current.proof))return true;
 // Earlier records predate this nullable field. Preserve their original key
 // order and require every other byte and the original digest to match.
 if(Object.hasOwn(record.evidence,'reviewed_plan_collection_sha256')||
    (Object.hasOwn(current.proof,'reviewed_plan_collection_sha256')&&
     current.proof.reviewed_plan_collection_sha256!==null))return false;
 const legacy={...current.proof};delete legacy.reviewed_plan_collection_sha256;
 return serialized===JSON.stringify(legacy)&&record.evidence_sha256===sha(JSON.stringify(legacy));
}
function verifyReviewedBuildSettlement(root,b,record,{traceRoot=TRACE_ROOT,projectsRoot=PROJECTS_ROOT}={}){
 assert(record?.schema_version===1&&
  (record.status==='REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY'||
   record.status==='REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'&&
   record.evidence?.kind==='OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY')&&
  record.no_retry===true&&record.review?.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
  record.review.codex_thread_id===b.codex_thread_id&&UUID.test(record.review.turn_id||'')&&
  ['ACCEPTED','NEEDS_FOLLOWUP'].includes(record.review.decision),'OBSERVED_BUILD_REVIEW_INVALID');
 const current=observedBuildDeviationEvidence(root,b,{traceRoot,projectsRoot,allowSettled:true});
 assert((record.status==='REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY')===
  (current.proof.kind==='OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY'),'OBSERVED_BUILD_REVIEW_KIND_MISMATCH');
 assert(matchesReviewedEvidence(record,current),'OBSERVED_BUILD_EVIDENCE_CHANGED');
 return b.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'?
  'REVIEWED_OBSERVED_BUILD_RECOVERY_SETTLED':record.status==='REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'
  ?'REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_SETTLED':'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED';
}
module.exports={observedBuildDeviationEvidence,verifyReviewedBuildSettlement,matchesReviewedEvidence};
