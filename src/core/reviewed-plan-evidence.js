'use strict';
// A committed, accepted Plan is product evidence, even if its wake telemetry
// was never captured. This path does not create a hook or recipient claim.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ARCHIVE_TERMINAL=Symbol('archive-terminal');
const ARCHIVE_NATIVE=Symbol('archive-native-plan');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const check=(ok,code)=>{if(!ok)throw Error(code)};
function bytes(file,max=32*1024*1024){
 const st=fs.lstatSync(file);
 check(st.isFile()&&!st.isSymbolicLink()&&st.size<=max,'REVIEWED_PLAN_FILE_INVALID');
 return fs.readFileSync(file);
}
const json=file=>JSON.parse(bytes(file,4*1024*1024));
const workspace=x=>path.resolve(x||'').toLowerCase();
// Cursor may mark Plan todos completed after an authorized Build. Return the
// exact original bytes only when the original digest proves that sole change.
function verifiedPlanBytes(content, expectedSha, completedBuild=false) {
 const original=Buffer.isBuffer(content)?content:Buffer.from(content);
 if(sha(original)===expectedSha)return original;
 if(!completedBuild)return null;
 const text=original.toString('utf8'),front=text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
 if(!front)return null;
 const restored=Buffer.from(front.replace(/status: completed/g,'status: pending')+text.slice(front.length));
 return sha(restored)===expectedSha?restored:null;
}
function reviewedPlan({root,m,e,binding,expectedModel,completedBuild=false,expectedDecision='ACCEPTED',archiveTerminal=false}){
 check(/^[A-Z0-9_]{12,110}$/.test(m.task_token||'')&&binding?.task_id===m.task_id&&
  binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
  UUID.test(binding.codex_thread_id||'')&&workspace(binding.expected_workspace)===workspace(e.workspace),
  'REVIEWED_PLAN_BINDING_INVALID');
 const file=path.join(root,'collections',m.task_token+'.json'),cbytes=bytes(file,4*1024*1024),
  c=JSON.parse(cbytes),digest=sha(cbytes),state=json(path.join(root,'state',m.task_token+'.json')),
  review=json(path.join(root,'reviews',m.task_token+'.json')),
  dispatchFile=path.join(root,'dispatches',m.task_token+'.json'),dispatch=json(dispatchFile);
 const id=c.identity,r=c.response_evidence,p=c.plan_artifact,commit=state.collection_commit;
 check(c.task_token===m.task_token&&c.envelope?.task_id===m.task_id&&c.envelope.mode==='Plan'&&
  workspace(id?.workspace)===workspace(e.workspace)&&UUID.test(id?.conversation_id||'')&&
  UUID.test(id?.generation_id||'')&&(!binding.conversation_id||binding.conversation_id===id.conversation_id)&&
  r?.conversation_id===id.conversation_id&&r.generation_id===id.generation_id&&r.model===expectedModel&&
  state.state==='CONTROLLER_READY'&&state.task_token===m.task_token&&state.collection_sha256===digest&&
  commit?.status==='COMMITTED'&&commit.task_id===m.task_id&&commit.task_token===m.task_token&&
  commit.collection_sha256===digest&&commit.transaction_id===c.collection_commit_transaction_id&&
  commit.conversation_id===id.conversation_id&&commit.generation_id===id.generation_id&&
  review.task_id===m.task_id&&review.task_token===m.task_token&&
  ['ACCEPTED','NEEDS_FOLLOWUP'].includes(expectedDecision)&&review.decision===expectedDecision&&
  review.collection_sha256===digest&&path.resolve(review.collection_path)===path.resolve(file)&&
  dispatch.status==='SUBMITTED'&&dispatch.task_id===m.task_id&&dispatch.task_token===m.task_token&&
  (dispatch.conversation_id===id.conversation_id||
   (dispatch.conversation_id==null&&dispatch.conversation_binding_pending===true&&
    c.dispatch?.conversation_id==null&&c.dispatch?.conversation_binding_pending===true&&
    c.dispatch?.status==='SUBMITTED'))&&dispatch.verified_mode==='Plan'&&
  c.dispatch?.envelope_sha256===dispatch.envelope_sha256&&
  dispatch.envelope_sha256===sha(bytes(path.join(root,'envelopes',m.task_token+'.json'))),
  'REVIEWED_PLAN_COLLECTION_NOT_PROVEN');
 check(p?.sha256&&p.token_verified===true&&p.mode==='Plan'&&
  workspace(path.dirname(path.resolve(p.path)))===workspace(binding.plans_directory)&&
  (archiveTerminal===ARCHIVE_TERMINAL||!!verifiedPlanBytes(bytes(p.path,200000),p.sha256,completedBuild))&&
  (archiveTerminal===ARCHIVE_TERMINAL||completedBuild||sha(bytes(c.transcript.path))===c.transcript.sha256),
  'REVIEWED_PLAN_ARTIFACT_CHANGED');
 const body=bytes(p.path,200000).toString('utf8');
 check(body.includes(m.task_id)&&body.includes(m.task_token)&&
  (archiveTerminal===ARCHIVE_NATIVE||body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token),
  'REVIEWED_PLAN_TOKEN_MISMATCH');
 const revision=c.revision_evidence;
 if(revision){
  check(revision.source==='CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION'&&
   /^PLAN_REVISION_REQUEST_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(revision.marker||'')&&
   UUID.test(revision.review_message_id||'')&&/^[A-F0-9]{64}$/.test(revision.response_sha256||''),
   'REVIEWED_PLAN_REVISION_IDENTITY_INVALID');
  if(revision.revision_kind==='UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO'||
     revision.revision_kind==='UNBOUND_MISSING_TASK_ID'||
     revision.original_collection_sha256===null){
   const commonOk=revision.original_collection_absent===true&&revision.original_collection_sha256===null&&
    revision.original_accepted===false&&
    UUID.test(revision.original_generation_id||'')&&revision.original_generation_id!==id.generation_id&&
    /^[A-F0-9]{64}$/.test(revision.original_plan_sha256||'')&&revision.original_plan_sha256!==p.sha256&&
    /^[A-F0-9]{64}$/.test(revision.original_handoff_sha256||'')&&
    /^[A-F0-9]{64}$/.test(revision.original_response_sha256||'')&&
    /^[A-F0-9]{64}$/.test(revision.original_transcript_sha256||'');
   const kindOk=(revision.revision_kind==='UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO'&&
     revision.original_token_verified===false)||
    (revision.revision_kind==='UNBOUND_MISSING_TASK_ID'&&
     revision.original_token_verified===true&&revision.original_task_id_verified===false&&
     /^[A-F0-9]{64}$/.test(revision.original_claim_sha256||''));
   check(commonOk&&kindOk,'REVIEWED_PLAN_REVISION_IDENTITY_INVALID');
  }
 }
 return {conversation_id:id.conversation_id,generation_id:id.generation_id,model:r.model,
  revision_marker:revision?.marker||null,
  plan_file:p.path,plan_sha256:p.sha256,collection_sha256:digest,
  source:expectedDecision==='ACCEPTED'?'COMMITTED_ACCEPTED_PLAN_COLLECTION_NO_WAKE':'COMMITTED_FOLLOWUP_PLAN_COLLECTION'};
}

// Archive-only evidence. The original accepted collection remains immutable.
// A changed Plan never becomes an accepted Build or permission to send.
function isModelUnavailableTerminal(r) {
 return typeof r?.text==='string'&&
  /^\[当前模型暂不可用，请发送 继续 或新开对话 \(\d+-[0-9a-f]+\)\]$/.test(r.text.trim());
}
// Prove the native CreatePlan and its separate, transcript-authored marker.
// This is strictly an archive proof; reviewedPlan's normal Build checks remain
// unchanged. All inputs below are re-read from the committed collection.
function proveNativePlanArchive({root,m,e,binding,original,traceRoot,projectsRoot}) {
 const canonical=x=>typeof x==='string'?workspace(x.replace(/^\/([a-z]):\//i,'$1:/')):null;
 const rows=file=>bytes(file).toString('utf8').replace(/^\0+/,'').split(/\r?\n/)
  .filter(Boolean).map(x=>JSON.parse(x.replace(/^\uFEFF/,'')));
 const normalize=s=>s.replace(/\r\n/g,'\n').trimEnd();
 const collection=json(path.join(root,'collections',m.task_token+'.json'));
 check(binding.phase==='PlanReady'&&!binding.build_armed_from_generation&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json')),
  'ARCHIVE_NATIVE_BUILD_PRESENT');
 const transcript=fs.realpathSync(collection.transcript.path),projects=fs.realpathSync(projectsRoot);
 const relative=path.relative(projects,transcript);
 check(relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)&&
  path.win32.basename(transcript).toLowerCase()===original.conversation_id.toLowerCase()+'.jsonl'&&
  sha(bytes(transcript))===collection.transcript.sha256,'ARCHIVE_NATIVE_TRANSCRIPT_INVALID');
 const native=bytes(original.plan_file,200000),body=native.toString('utf8');
 check(sha(native)===original.plan_sha256&&body.includes(m.task_id)&&body.includes(m.task_token),
  'ARCHIVE_NATIVE_PLAN_CHANGED');
 const trace=path.join(traceRoot,path.win32.basename(e.workspace),original.conversation_id);
 const responses=rows(path.join(trace,'responses.jsonl'));
 const matches=responses.filter(r=>r.hook_event_name==='afterAgentResponse'&&
  r.conversation_id===original.conversation_id&&r.generation_id===original.generation_id&&
  r.model===original.model&&canonical(r.workspace_root)===canonical(e.workspace)&&
  r.timestamp===collection.response_evidence.timestamp&&r.text===''&&
  canonical(r.transcript_path)===canonical(transcript));
 check(matches.length===1&&responses.at(-1)===matches[0],'ARCHIVE_NATIVE_RESPONSE_NOT_UNIQUE');
 const response=matches[0],tx=rows(transcript),end=tx.at(-1);
 check(end?.type==='turn_ended'&&end.status==='success','ARCHIVE_NATIVE_TERMINAL_NOT_PROVEN');
 const tools=rows(path.join(trace,'tools.jsonl'));
 check(!tools.some(x=>Date.parse(x.timestamp)>Date.parse(response.timestamp)),
  'ARCHIVE_NATIVE_LATER_ACTIVITY');
 const calls=tx.flatMap(x=>Array.isArray(x.message?.content)?x.message.content:[])
  .filter(x=>x.type==='tool_use');
 const plans=calls.filter(x=>x.name==='CreatePlan');
 const front=body.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
 check(plans.length===1&&typeof plans[0].input?.plan==='string'&&front&&
  normalize(body.slice(front[0].length)).trimStart()===normalize(plans[0].input.plan).trimStart(),
  'ARCHIVE_NATIVE_CREATE_PLAN_MISMATCH');
 const rel='.codex/PLAN_'+m.plan_token+'.md';
 const planInput=plans[0].input.plan;
 check(planInput.includes(']('+rel+')'),'ARCHIVE_NATIVE_MARKER_REFERENCE_MISSING');
 const markerFile=path.resolve(e.workspace,...rel.split('/'));
 check(canonical(fs.realpathSync(markerFile))===canonical(markerFile),
  'ARCHIVE_NATIVE_MARKER_PATH_INVALID');
 const writes=calls.filter(x=>['Write','StrReplace'].includes(x.name)&&
  canonical(x.input?.path)===canonical(markerFile));
 check(writes.length>=1&&writes[0].name==='Write'&&typeof writes[0].input.contents==='string'&&
  writes.slice(1).every(x=>x.name==='StrReplace'),'ARCHIVE_NATIVE_MARKER_WRITE_INVALID');
 let authored=writes[0].input.contents;
 for(const w of writes.slice(1)){
  const {old_string:old,new_string:next}=w.input;
  check(typeof old==='string'&&old.length>0&&typeof next==='string'&&
   authored.split(old).length===2,'ARCHIVE_NATIVE_MARKER_WRITE_INVALID');
  authored=authored.replace(old,()=>next);
 }
 const marker=bytes(markerFile,200000),markerBody=marker.toString('utf8');
 check(normalize(markerBody)===normalize(authored)&&markerBody.includes(m.task_id)&&
  markerBody.includes(m.task_token)&&markerBody.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token,
  'ARCHIVE_NATIVE_MARKER_CHANGED');
 const claimDir=path.join(root,'state','cursor-wake-event-claims');
 const claims=fs.readdirSync(claimDir).filter(n=>n.endsWith('.json')).map(n=>json(path.join(claimDir,n)))
  .filter(c=>c.task_token===m.task_token&&c.phase==='PlanReady');
 const c=claims[0],event=c?.event;
 check(claims.length===1&&c.task_id===m.task_id&&c.conversation_id===original.conversation_id&&
  c.generation_id===original.generation_id&&c.model===original.model&&canonical(c.workspace)===canonical(e.workspace)&&
  c.binding?.task_id===m.task_id&&c.binding.task_token===m.task_token&&c.binding.plan_token===m.plan_token&&
  c.binding.codex_thread_id===binding.codex_thread_id&&c.binding.expected_model===original.model&&
  canonical(c.binding.expected_workspace)===canonical(e.workspace)&&
  c.status==='EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE'&&c.receiver_status===c.status&&
  c.receiver_exit_code===3&&c.receiver_ok===false&&c.no_retry===true&&
  c.receiver_send_attempted!==true&&c.receiver_send_method==null&&
  Array.isArray(c.receiver_stages)&&!c.receiver_stages.some(s=>/send_button_invoke|enter_sent|message_marker_readback/i.test(s))&&
  event?.hook_event_name==='afterAgentResponse'&&event.conversation_id===original.conversation_id&&
  event.generation_id===original.generation_id&&event.model===original.model&&
  Array.isArray(event.workspace_roots)&&event.workspace_roots.length===1&&
  canonical(event.workspace_roots[0])===canonical(e.workspace),
  'ARCHIVE_NATIVE_NO_SEND_NOT_PROVEN');
 return {original_plan_sha256:original.plan_sha256,current_plan_sha256:sha(native),
  marker_sha256:sha(marker),collection_sha256:original.collection_sha256,
  conversation_id:original.conversation_id,plan_generation_id:original.generation_id,
  terminal_generation_id:original.generation_id,observed_model:original.model,
  terminal_outcome:'SUCCESSFUL_RESPONSE',response_sha256:sha(JSON.stringify(response)),
  terminal_sha256:sha(JSON.stringify(end)),wake_outcome:'NOT_SENT',
  disposition:'ARCHIVE_ONLY_UNKNOWN_NO_RETRY'};
}
function reviewedPlanForStoppedArchive({root,m,e,binding}) {
 let original;
 try{original=reviewedPlan({root,m,e,binding,expectedModel:binding.plan_expected_model,archiveTerminal:ARCHIVE_TERMINAL})}
 catch(error){
  if(error.message!=='REVIEWED_PLAN_TOKEN_MISMATCH')throw error;
  // Native CreatePlan can keep its marker in the separately written .codex
  // artifact. This proof is archive-only and never authorizes a Build wake.
  original=reviewedPlan({root,m,e,binding,expectedModel:binding.plan_expected_model,archiveTerminal:ARCHIVE_NATIVE});
  const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths.js');
  return proveNativePlanArchive({root,m,e,binding,original,traceRoot:TRACE_ROOT,projectsRoot:PROJECTS_ROOT});
 }
 const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths.js');
 const firstHook=require('./first-hook-profile.js');
 const canonical=x=>{
  if(typeof x!=='string'||!x)return null;
  return workspace(x.replace(/^\/([a-z]):\//i,'$1:/'));
 };
 const readRows=file=>bytes(file,32*1024*1024).toString('utf8').replace(/^\0+/,'')
  .split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x.replace(/^\uFEFF/,'')));
 const trace=path.join(TRACE_ROOT,path.win32.basename(e.workspace),original.conversation_id);
 const responses=readRows(path.join(trace,'responses.jsonl'));
 // An unavailable-model terminal is a failure, never a successful Build.
 // Only the last exact native error may establish stopped archival evidence.
 const unavailable=isModelUnavailableTerminal;
 const last=responses.at(-1);
 const candidates=responses.filter(r=>r.hook_event_name==='afterAgentResponse'&&
  r.conversation_id===original.conversation_id&&UUID.test(r.generation_id||'')&&
  r.generation_id!==original.generation_id&&canonical(r.workspace_root)===canonical(e.workspace)&&
  firstHook.validModel(r.model)&&Date.parse(r.timestamp)>Date.parse(binding.task_started_utc)&&
  typeof r.text==='string'&&(r.text.trimEnd().split(/\r?\n/).at(-1)==='TASK_TOKEN: '+m.task_token||
   (r===last&&unavailable(r))));
 check(candidates.length===1,'ARCHIVE_TERMINAL_RESPONSE_NOT_UNIQUE');
 const r=candidates[0],transcript=fs.realpathSync(r.transcript_path),projects=fs.realpathSync(PROJECTS_ROOT);
 const relative=path.relative(projects,transcript);
 check(relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)&&
  path.win32.basename(transcript).toLowerCase()===original.conversation_id.toLowerCase()+'.jsonl',
  'ARCHIVE_TERMINAL_TRANSCRIPT_INVALID');
 const tx=readRows(transcript),text=x=>Array.isArray(x?.message?.content)?
  x.message.content.filter(y=>y.type==='text').map(y=>y.text||'').join(''):'';
 const hits=tx.map((x,i)=>x.role==='assistant'&&text(x)===r.text?i:-1).filter(i=>i>=0);
 check(hits.length===1,'ARCHIVE_TERMINAL_TRANSCRIPT_AMBIGUOUS');
 const end=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
 check(end?.type==='turn_ended'&&end.status==='success','ARCHIVE_TERMINAL_NOT_PROVEN');
 const tools=readRows(path.join(trace,'tools.jsonl'));
 check(!tools.some(x=>Date.parse(x.timestamp)>Date.parse(r.timestamp)),
  'ARCHIVE_TERMINAL_LATER_ACTIVITY');
 const current=bytes(original.plan_file,200000),body=current.toString('utf8');
 check(body.includes(m.task_id)&&body.includes(m.task_token)&&
  body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token,'ARCHIVE_CURRENT_PLAN_IDENTITY_MISMATCH');
 return {original_plan_sha256:original.plan_sha256,current_plan_sha256:sha(current),
  collection_sha256:original.collection_sha256,conversation_id:original.conversation_id,
  plan_generation_id:original.generation_id,terminal_generation_id:r.generation_id,
  observed_model:r.model,terminal_outcome:unavailable(r)?'MODEL_UNAVAILABLE':'SUCCESSFUL_RESPONSE',
  model_error_request_id:unavailable(r)?r.text.trim().match(/\((\d+-[0-9a-f]+)\)/)?.[1]:null,
  response_sha256:sha(JSON.stringify(r)),terminal_sha256:sha(JSON.stringify(end)),
  disposition:'ARCHIVE_ONLY_UNKNOWN_NO_RETRY'};
}

const MISSING_BINDING_REQUIRED_STAGES=[
 'script_started','trace_root_verified','plans_root_verified','session_binding_verified',
 'response_journal_read','expected_generation_found','transcript_success_verified'
];
function isNoSendMissingBindingClaim(c,{m,e,binding,expectedModel,conversationId=null,generationId=null,requireGenerationUuid=true}){
 const hookWorkspace=x=>workspace(typeof x==='string'&&/^\/[a-z]:[\\/]/i.test(x)?x.slice(1):x);
 if(!c||typeof c!=='object'||c.phase!=='PlanReady')return false;
 if(c.task_id!==m?.task_id||c.task_token!==m?.task_token||c.no_retry!==true)return false;
 if(conversationId!=null&&c.conversation_id!==conversationId)return false;
 if(generationId!=null&&c.generation_id!==generationId)return false;
 if(!UUID.test(c.conversation_id||'')||(requireGenerationUuid&&!UUID.test(c.generation_id||'')))return false;
 if(c.model!==expectedModel||workspace(c.workspace)!==workspace(e?.workspace))return false;
 const ev=c.event,cb=c.binding;
 if(ev?.hook_event_name!=='afterAgentResponse'||ev.conversation_id!==c.conversation_id||
    ev.generation_id!==c.generation_id||ev.model!==expectedModel||
    !Array.isArray(ev.workspace_roots)||ev.workspace_roots.length!==1||
    hookWorkspace(ev.workspace_roots[0])!==workspace(e?.workspace))return false;
 if(cb?.task_id!==m?.task_id||cb.task_token!==m?.task_token||cb.plan_token!==m?.plan_token||
    cb.expected_model!==expectedModel||workspace(cb.expected_workspace)!==workspace(e?.workspace)||
    cb.codex_thread_id!==binding?.codex_thread_id||
    (cb.conversation_id!=null&&cb.conversation_id!==c.conversation_id))return false;
 return c.status==='EXPECTED_GENERATION_PLAN_BINDING_MISSING'&&c.receiver_status===c.status&&
  c.receiver_exit_code===3&&c.receiver_ok===false&&c.receiver_send_attempted===false&&
  c.receiver_send_method==null&&Array.isArray(c.receiver_stages)&&
  c.receiver_stages.at(-1)==='transcript_success_verified'&&
  MISSING_BINDING_REQUIRED_STAGES.every(s=>c.receiver_stages.includes(s))&&
  !c.receiver_stages.some(s=>/invoke|draft|submit|enter_sent|message_marker/i.test(s));
}
function readUniqueMissingBindingClaim(root,{m,e,binding,expectedModel,conversationId=null,generationId=null,claimSha256=null}){
 if(!UUID.test(conversationId||'')||!UUID.test(generationId||'')||
    (claimSha256!==null&&!/^[A-F0-9]{64}$/.test(claimSha256)))return null;
 const claimDir=path.join(root,'state','cursor-wake-event-claims');
 let names=[];try{names=fs.readdirSync(claimDir).filter(n=>n.endsWith('.json'))}catch{return null}
 const matched=[],others=[];
 for(const name of names){
  const full=path.join(claimDir,name);
  try{
   const raw=bytes(full,1024*1024),c=JSON.parse(raw);
   if(c?.task_token===m?.task_token&&c?.phase==='PlanReady'){
    (c.generation_id===generationId?matched:others).push({path:full,raw,claim:c});
   }
  }catch{}
 }
 // A digest must never select among multiple claims for the same generation.
 if(matched.length!==1)return null;
 const original=matched[0],digest=sha(original.raw);
 if((claimSha256!==null&&digest!==claimSha256)||
    !isNoSendMissingBindingClaim(original.claim,{m,e,binding,expectedModel,conversationId,generationId,requireGenerationUuid:true}))return null;
 const hookWorkspace=x=>workspace(typeof x==='string'&&x[0]==='/'&&/^[a-z]:/i.test(x.slice(1))?x.slice(1):x);
 for(const {claim:c} of others){
  const ev=c.event,cb=c.binding;
  if(c.task_id!==m.task_id||c.no_retry!==true||c.conversation_id!==conversationId||
     !UUID.test(c.generation_id||'')||c.model!==expectedModel||workspace(c.workspace)!==workspace(e.workspace)||
     ev?.hook_event_name!=='afterAgentResponse'||ev.conversation_id!==conversationId||
     ev.generation_id!==c.generation_id||ev.model!==expectedModel||
     !Array.isArray(ev.workspace_roots)||ev.workspace_roots.length!==1||hookWorkspace(ev.workspace_roots[0])!==workspace(e.workspace)||
     cb?.task_id!==m.task_id||cb.task_token!==m.task_token||cb.plan_token!==m.plan_token||
     cb.expected_model!==expectedModel||workspace(cb.expected_workspace)!==workspace(e.workspace)||
     cb.codex_thread_id!==binding?.codex_thread_id||(cb.conversation_id!=null&&cb.conversation_id!==conversationId))return null;
  const refused=c.status==='COMPOSER_NOT_EMPTY'&&c.receiver_status===c.status&&c.receiver_exit_code===4&&
   c.receiver_ok===false&&c.receiver_send_attempted===false&&c.receiver_send_method==null&&
   Array.isArray(c.receiver_stages)&&c.receiver_stages.at(-1)==='post_idle_composer_pattern_verified'&&
   !c.receiver_stages.some(s=>/send_button_invoke|draft_written|submit|enter_sent|message_marker/i.test(s));
  const missing=isNoSendMissingBindingClaim(c,{m,e,binding,expectedModel,conversationId,requireGenerationUuid:true});
  if(!refused&&!missing)return null;
  if(!Number.isFinite(Date.parse(original.claim.completed_at))||
     !Number.isFinite(Date.parse(c.claimed_at))||Date.parse(c.claimed_at)<=Date.parse(original.claim.completed_at))return null;
 }
 return {path:original.path,sha256:digest,claim:original.claim};
}
// A reviewed revision is a different native generation from the original
// confirmed wake. The later hook may be a proven no-send duplicate.
function reviewedRevisionForBinding({root,m,e,binding,expectedModel,claims,completedBuild=false}) {
 const revision=reviewedPlan({root,m,e,binding,expectedModel,completedBuild});
 const hookWorkspace=x=>workspace(typeof x==='string'&&/^\/[a-z]:[\\/]/i.test(x)?x.slice(1):x);
 check(revision.revision_marker,'REVIEWED_REVISION_MARKER_REQUIRED');
 const plans=claims.filter(c=>c.phase==='PlanReady');
 // A revision may itself have the confirmed wake, while the original
 // generation was refused before send. Keep both actual claims intact.
 if(binding.build_armed_from_generation===revision.generation_id&&plans.length===2){
  const matches=c=>c.task_id===m.task_id&&c.task_token===m.task_token&&c.no_retry===true&&
   c.conversation_id===revision.conversation_id&&c.model===expectedModel&&
   workspace(c.workspace)===workspace(e.workspace)&&c.event?.hook_event_name==='afterAgentResponse'&&
   c.event.conversation_id===c.conversation_id&&c.event.generation_id===c.generation_id&&
   c.event.model===expectedModel&&Array.isArray(c.event.workspace_roots)&&c.event.workspace_roots.length===1&&
   hookWorkspace(c.event.workspace_roots[0])===workspace(e.workspace)&&c.binding?.task_id===m.task_id&&
   c.binding.task_token===m.task_token&&c.binding.plan_token===m.plan_token&&
   c.binding.expected_model===expectedModel&&workspace(c.binding.expected_workspace)===workspace(e.workspace)&&
   c.binding.codex_thread_id===binding.codex_thread_id&&
   (c.binding.conversation_id==null||c.binding.conversation_id===revision.conversation_id);
  const confirmed=plans.filter(c=>matches(c)&&c.generation_id===revision.generation_id&&
   c.status==='WAKE_CONFIRMED'&&c.receiver_status==='UIA_WAKE_CONFIRMED'&&c.receiver_exit_code===0&&
   c.receiver_ok===true&&c.receiver_send_attempted===true&&c.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&
   ['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']
    .every(s=>c.receiver_stages?.includes(s)));
  const origin=json(path.join(root,'collections',m.task_token+'.json')).revision_evidence;
  const originalClaimHashMatches=c=>{
   if(origin?.revision_kind!=='UNBOUND_MISSING_TASK_ID'||
      origin.original_generation_id!==c.generation_id||
      !/^[A-F0-9]{64}$/.test(origin.original_claim_sha256||'')||
      !isNoSendMissingBindingClaim(c,{m,e,binding,expectedModel,conversationId:revision.conversation_id}))return false;
   const dir=path.join(root,'state','cursor-wake-event-claims');
   return fs.readdirSync(dir).filter(n=>n.endsWith('.json')).filter(n=>{
    try{const raw=bytes(path.join(dir,n),1024*1024);
     return sha(raw)===origin.original_claim_sha256&&JSON.stringify(JSON.parse(raw))===JSON.stringify(c);
    }catch{return false;}
   }).length===1;
  };
  const refused=plans.filter(c=>matches(c)&&c.generation_id!==revision.generation_id&&
   ((c.status==='COMPOSER_NOT_EMPTY'&&c.receiver_status===c.status&&c.receiver_exit_code===4&&
    c.receiver_ok===false&&c.receiver_send_attempted===false&&c.receiver_send_method==null&&
    Array.isArray(c.receiver_stages)&&c.receiver_stages.at(-1)==='post_idle_composer_pattern_verified'&&
    !c.receiver_stages.some(s=>/send_button_invoke|enter_sent|message_marker_readback_verified|draft_written/.test(s)))||
    originalClaimHashMatches(c)));
  if(confirmed.length===1&&refused.length===1&&
   Number.isFinite(Date.parse(refused[0].completed_at))&&
   Date.parse(refused[0].completed_at)<Date.parse(confirmed[0].claimed_at)){
   const proof={schema_version:1,selected_claim_sha256:sha(JSON.stringify(confirmed[0])),
    excluded_claim_sha256:[sha(JSON.stringify(refused[0]))]};
   if(binding.phase==='BuildComplete')check(JSON.stringify(binding.reviewed_revision_claim_selection)===JSON.stringify(proof),
    'REVIEWED_REVISION_SELECTION_CHANGED');
   return {...revision,revision_claim_selection:proof};
  }
  const missingOriginal=plans.filter(c=>c.generation_id!==revision.generation_id&&
   isNoSendMissingBindingClaim(c,{m,e,binding,expectedModel,conversationId:revision.conversation_id,requireGenerationUuid:false}));
  const draftCleanupStages=new Set(['draft_cleanup_cleared','draft_cleanup_not_exact_draft_preserved',
   'draft_cleanup_clear_readback_failed','draft_cleanup_clear_failed']);
  const draftMismatchRevision=plans.filter(c=>matches(c)&&c.generation_id===revision.generation_id&&
   c.status==='DRAFT_READBACK_MISMATCH_NO_SEND'&&c.receiver_status===c.status&&
   c.receiver_exit_code===4&&c.receiver_ok===false&&c.receiver_send_attempted!==true&&
   c.receiver_send_method==null&&Array.isArray(c.receiver_stages)&&
   ['expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','target_thread_and_composer_verified',
    'post_idle_composer_pattern_verified','draft_written'].every(s=>c.receiver_stages.includes(s))&&
   (c.receiver_stages.at(-1)==='draft_written'||draftCleanupStages.has(c.receiver_stages.at(-1)))&&
   !c.receiver_stages.includes('draft_readback_verified')&&
   !c.receiver_stages.some(s=>/(?:uia_)?send_button_invoke_(?:start|returned)|enter_sent|message_marker_readback_verified|send_attempted/i.test(s)));
  check(missingOriginal.length===1&&draftMismatchRevision.length===1&&
   Number.isFinite(Date.parse(missingOriginal[0].completed_at))&&
   Number.isFinite(Date.parse(draftMismatchRevision[0].claimed_at))&&
   Date.parse(missingOriginal[0].completed_at)<Date.parse(draftMismatchRevision[0].claimed_at),
   'REVIEWED_REVISION_CLAIMS_NOT_PROVEN');
  const noWakeProof={schema_version:1,selected_claim_sha256:sha(JSON.stringify(draftMismatchRevision[0])),
   excluded_claim_sha256:[sha(JSON.stringify(missingOriginal[0]))]};
  if(binding.phase==='BuildComplete')check(JSON.stringify(binding.reviewed_revision_claim_selection)===JSON.stringify(noWakeProof),
   'REVIEWED_REVISION_SELECTION_CHANGED');
  return {...revision,revision_claim_selection:noWakeProof,wake_confirmed:false};
 }
 const same=c=>c.task_id===m.task_id&&c.task_token===m.task_token&&c.no_retry===true&&
  c.conversation_id===binding.conversation_id&&c.model===expectedModel&&
  workspace(c.workspace)===workspace(e.workspace)&&c.event?.hook_event_name==='afterAgentResponse'&&
  c.event.conversation_id===c.conversation_id&&c.event.generation_id===c.generation_id&&
  c.event.model===expectedModel&&Array.isArray(c.event.workspace_roots)&&c.event.workspace_roots.length===1&&
  hookWorkspace(c.event.workspace_roots[0])===workspace(e.workspace)&&c.binding?.task_id===m.task_id&&
  c.binding.task_token===m.task_token&&c.binding.plan_token===m.plan_token&&
  c.binding.expected_model===expectedModel&&workspace(c.binding.expected_workspace)===workspace(e.workspace)&&
  c.binding.codex_thread_id===binding.codex_thread_id&&c.binding.conversation_id===binding.conversation_id;
 const original=plans.filter(c=>same(c)&&c.generation_id===binding.build_armed_from_generation&&
  c.status==='WAKE_CONFIRMED'&&c.receiver_status==='UIA_WAKE_CONFIRMED'&&c.receiver_exit_code===0&&
  c.receiver_ok===true&&c.receiver_send_attempted===true&&c.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&
  ['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']
   .every(s=>c.receiver_stages?.includes(s)));
 const allowed=['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
  'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
  'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read',
  'target_sidebar_invoke_start','target_sidebar_invoke_returned','target_selection_readback_complete'];
 const duplicate=plans.filter(c=>same(c)&&c.generation_id===revision.generation_id&&
  c.generation_id!==binding.build_armed_from_generation&&c.status==='DUPLICATE_NO_SEND'&&
  c.receiver_status===c.status&&c.receiver_exit_code===0&&c.receiver_ok===true&&
  c.receiver_send_attempted===null&&c.receiver_send_method===null&&Array.isArray(c.receiver_stages)&&
  c.receiver_stages.every(s=>allowed.includes(s))&&
  ['expected_generation_found','transcript_success_verified','plan_binding_verified','bound_generation_validated',
   'target_selection_readback_complete'].every(s=>c.receiver_stages.includes(s))&&
  Number.isFinite(Date.parse(c.claimed_at))&&Number.isFinite(Date.parse(c.completed_at))&&
  Date.parse(original[0]?.completed_at)<Date.parse(c.claimed_at)&&Date.parse(c.claimed_at)<=Date.parse(c.completed_at));
 check(plans.length===2&&original.length===1&&duplicate.length===1,'REVIEWED_REVISION_CLAIMS_NOT_PROVEN');
 const selection=binding.plan_ready_claim_selection;
 check(selection?.schema_version===1&&selection.selected_claim_sha256===sha(JSON.stringify(original[0]))&&
  Array.isArray(selection.excluded_claim_sha256)&&selection.excluded_claim_sha256.length===1&&
  selection.excluded_claim_sha256[0]===sha(JSON.stringify(duplicate[0])),'REVIEWED_REVISION_SELECTION_CHANGED');
 return revision;
}
// A generic committed collection can retain a real Plan response without a
// plan_artifact or a wake claim. Prove that narrower case from its native
// response and exact linked file, and from the closed review and released slot.
function closedPlanFollowup({root,token,expectedWorkspace,binding=null,successorToken=null,diagnostic=false}) {
 try {
  check(/^[A-Z0-9_]{12,110}$/.test(token||''),'CLOSED_PLAN_TOKEN_INVALID');
  const os=require('node:os'),pool=require('./worker-pool-store.js');
  const norm=x=>path.win32.resolve(String(x||'').replace(/^\/(?=[A-Za-z]:)/,'')).toLowerCase();
  const file=(dir,name=token+'.json')=>path.join(root,dir,name);
  const taskBytes=bytes(file('tasks')),task=JSON.parse(taskBytes),manifest=json(file('dispatch-plans')),dispatch=json(file('dispatches'));
  const cb=bytes(file('collections'),4*1024*1024),c=JSON.parse(cb),digest=sha(cb);
  const state=json(file('state')),review=json(file('reviews')),id=c.identity,r=c.response_evidence;
  const commit=state.collection_commit;
  check(task.task_token===token&&task.mode==='Plan'&&task.mutation==='READ_ONLY'&&
   manifest.task_token===token&&manifest.task_id===task.task_id&&typeof manifest.plan_token==='string'&&
   norm(task.workspace)===norm(expectedWorkspace)&&(!binding||
    binding.task_token===token&&binding.task_id===task.task_id&&binding.phase==='PlanReady'&&
    binding.plan_token===manifest.plan_token&&norm(binding.expected_workspace)===norm(task.workspace))&&
   c.task_token===token&&c.envelope?.task_id===task.task_id&&c.envelope.mode==='Plan'&&
   c.envelope.mutation==='READ_ONLY'&&norm(c.envelope.workspace)===norm(task.workspace)&&
   norm(id?.workspace)===norm(task.workspace)&&UUID.test(id?.conversation_id||'')&&UUID.test(id?.generation_id||'')&&
   (!binding?.conversation_id||binding.conversation_id===id.conversation_id)&&
   dispatch.status==='SUBMITTED'&&dispatch.task_token===token&&dispatch.task_id===task.task_id&&
   dispatch.requested_mode==='Plan'&&dispatch.verified_mode==='Plan'&&dispatch.no_retry===true&&
   dispatch.envelope_sha256===sha(taskBytes)&&c.dispatch?.envelope_sha256===dispatch.envelope_sha256&&
   r?.conversation_id===id.conversation_id&&r.generation_id===id.generation_id&&
   state.task_token===token&&state.state==='CONTROLLER_READY'&&state.collection_sha256===digest&&
   commit?.status==='COMMITTED'&&commit.task_id===task.task_id&&commit.task_token===token&&
   commit.collection_sha256===digest&&commit.transaction_id===c.collection_commit_transaction_id&&
   commit.conversation_id===id.conversation_id&&commit.generation_id===id.generation_id&&
   review.task_id===task.task_id&&review.task_token===token&&review.decision==='NEEDS_FOLLOWUP'&&
   review.collection_sha256===digest&&path.resolve(review.collection_path)===path.resolve(file('collections'))&&
   !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),
   'CLOSED_PLAN_IDENTITY_INVALID');
  const members=require('./batch-token-ownership.js').findCanonicalMembership(root,token);
  check(members.length===1,'CLOSED_PLAN_BATCH_AMBIGUOUS');
  const {ledger,row}=members[0],snap=ledger.closure_snapshot?.filter(x=>(x.task_token||x.token)===token)||[];
  check(ledger.status==='CLOSED'&&ledger.batch_id===task.batch_id&&review.batch_id===ledger.batch_id&&
   row.task_id===task.task_id&&row.resolution==='COMPLETED_WITH_FOLLOWUP'&&snap.length===1&&
   ledger.closure_digest===sha(JSON.stringify(ledger.closure_snapshot))&&
   snap[0].current_collection_sha256===digest&&snap[0].review_decision==='NEEDS_FOLLOWUP'&&
   snap[0].review_file_sha256===sha(bytes(file('reviews'))),'CLOSED_PLAN_BATCH_NOT_CLOSED');
  const leases=pool.readLeases(root).filter(l=>l.task_token===token||norm(l.workspace_path)===norm(task.workspace));
  const locks=pool.readWorkspaceLocks(root).filter(l=>l.task_token===token||norm(l.workspace_path)===norm(task.workspace));
  // A dispatch may re-observe the target after reserving its own slot, before
  // any send intent. No other holder, or any prior holder, is acceptable.
  let reserved=false;
  if(successorToken&&/^[A-Z0-9_]{12,110}$/.test(successorToken)&&successorToken!==token&&leases.length===1&&locks.length===1){
   const next=json(file('dispatch-plans',successorToken+'.json')),l=leases[0],w=locks[0];
   const intent=fs.existsSync(path.join(root,'state','dispatch-auto',successorToken+'.json'))
    ?json(path.join(root,'state','dispatch-auto',successorToken+'.json')):null;
   const runtime=fs.existsSync(path.join(root,'state','dispatch-auto-runtime',successorToken+'.json'))
    ?json(path.join(root,'state','dispatch-auto-runtime',successorToken+'.json')):null;
   const active=intent?json(path.join(root,'state','cursor-wake-binding.json')):null;
   const beforeSpawn=intent&&intent.task_token===successorToken&&intent.task_id===next.task_id&&
    intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&active?.task_token===successorToken&&
    runtime?.task_token===successorToken&&(
     (runtime.supervisor_pid===null&&(runtime.status==='STARTING'||
      (runtime.status==='SPAWN_FAILED_NO_RETRY'&&runtime.error==='POOL_TARGET_OBSERVATION_UNPROVEN')))||
     (Number.isInteger(runtime.supervisor_pid)&&runtime.supervisor_pid>0&&
      ['RUNNER_STARTING','RUNNER_RUNNING'].includes(runtime.status))||
     (runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.runner_exit_code===1&&
      runtime.runner_signal===null&&runtime.runner_received_task_token===successorToken&&
      runtime.runner_receive_result==='ACCEPTED'&&typeof runtime.runner_exited_at==='string'&&
      fs.readFileSync(path.join(root,'logs','dispatch-workers',successorToken+'.log'),'utf8').trim()===
       '{"ok":false,"error":"POOL_TARGET_OBSERVATION_UNPROVEN","no_retry":true}' ||
       (runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.runner_exit_code===1&&
        runtime.runner_signal===null&&runtime.runner_received_task_token===successorToken&&
        /^\{"ok":false,"error":"PRIMARY_CDP_VERIFY_FAILED:POOL_TARGET_OBSERVATION_UNPROVEN:exit=6:win=\d+:listeners=1","no_retry":true\}$/.test(
         fs.readFileSync(path.join(root,'logs','dispatch-workers',successorToken+'.log'),'utf8').trim().split(/\r?\n/).at(-1)||''))));
   reserved=next.task_token===successorToken&&next.resolves_prior_task_token===token&&
    norm(next.workspace)===norm(task.workspace)&&l.task_token===successorToken&&l.task_id===next.task_id&&
    l.state==='ACTIVE'&&w.task_token===successorToken&&w.worker_id===l.worker_id&&
    w.lease_epoch===l.lease_epoch&&w.owner==='dispatch-task-run'&&
    (!intent||beforeSpawn)&&
    !fs.existsSync(path.join(root,'tasks',successorToken+'.json'))&&
    !fs.existsSync(path.join(root,'dispatches',successorToken+'.json'))&&
    !fs.existsSync(path.join(root,'state','cursor-focus-free',successorToken+'.json'));
  }
  check((leases.length===0&&locks.length===0)||reserved,'CLOSED_PLAN_RESOURCE_STILL_HELD');
  const txBytes=bytes(c.transcript.path),tx=txBytes.toString('utf8').trim().split(/\r?\n/).map(JSON.parse);
  const text=x=>(x?.message?.content||[]).filter(i=>i.type==='text').map(i=>i.text||'').join('');
  const unwrap=x=>x.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||x;
  check(sha(txBytes)===c.transcript.sha256&&tx.at(-1)?.type==='turn_ended'&&tx.at(-1).status==='success'&&
   unwrap(text(tx.find(x=>x.role==='user'))).replace(/\s/g,'')===task.prompt.replace(/\s/g,''),
   'CLOSED_PLAN_TERMINAL_NOT_PROVEN');
  const trace=path.join(os.homedir(),'.cursor','agent-traces',path.win32.basename(task.workspace),id.conversation_id,'responses.jsonl');
  const responses=bytes(trace).toString('utf8').trim().split(/\r?\n/).map(JSON.parse);
  const native=responses.filter(x=>x.conversation_id===id.conversation_id&&x.generation_id===id.generation_id);
  check(native.length===1&&native[0].hook_event_name==='afterAgentResponse'&&
   native[0].model===r.model&&native[0].timestamp===r.timestamp&&native[0].text===r.final_response_text&&
   require('./first-hook-profile.js').matchesProfileFamily(task.phase_model_profiles?.plan||task.model_profile,r.model)&&
   path.resolve(native[0].transcript_path||'')===path.resolve(c.transcript.path)&&
   norm(native[0].workspace_root)===norm(task.workspace)&&
   !responses.some(x=>Date.parse(x.timestamp)>Date.parse(r.timestamp)),
   'CLOSED_PLAN_NATIVE_RESPONSE_NOT_PROVEN');
  const plansDir=path.join(os.homedir(),'.cursor','plans');
  const links=[...String(r.final_response_text||'').matchAll(/\]\(([^)]+\.plan\.md)\)/g)]
   .map(m=>path.resolve(m[1].replace(/\//g,path.sep)))
   .filter(f=>norm(path.dirname(f))===norm(plansDir));
  const plans=[...new Set(links)].filter(f=>{
   try{const body=bytes(f,200000).toString('utf8');return body.includes(task.task_id)&&body.includes(token)&&
    body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+manifest.plan_token&&
    fs.statSync(f).mtimeMs<=Date.parse(r.timestamp);}catch{return false}
  });
  check(plans.length===1,'CLOSED_PLAN_ARTIFACT_NOT_PROVEN');
  return {conversation_id:id.conversation_id,generation_id:id.generation_id,plan_path:plans[0],
   plan_sha256:sha(bytes(plans[0],200000)),collection_sha256:digest,source:'CLOSED_REVIEWED_PLAN_NO_CLAIM'};
 } catch(error) {if(diagnostic)throw error;return null;}
}
// Unbound single-char TASK_TOKEN typo candidate when no original collection exists.
// Original remains unaccepted; only a controller-reviewed revision can bind it.
function unboundTypoPlanForRevision({root,m,e,binding,expectedModel,originalSha,findTranscripts=null,traceRoot=null,plansDir=null}){
 const token=m?.task_token;
 check(/^[A-Z0-9_]{12,110}$/.test(token||'')&&/^[A-F0-9]{64}$/.test(originalSha||'')&&
  binding?.task_id===m?.task_id&&binding.task_token===token&&binding.plan_token===m?.plan_token&&
  UUID.test(binding.codex_thread_id||'')&&workspace(binding.expected_workspace)===workspace(e?.workspace)&&
  binding.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
  (!binding.conversation_id||UUID.test(binding.conversation_id)),
  'REVIEWED_PLAN_BINDING_INVALID');
 check(!fs.existsSync(path.join(root,'collections',token+'.json'))&&
  !fs.existsSync(path.join(root,'reviews',token+'.json'))&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json'))&&
  !fs.existsSync(path.join(root,'recovery-evidence',token+'.plan-revision-intent.json'))&&
  !fs.existsSync(path.join(root,'recovery-evidence',token+'.plan-revision-result.json')),
  'UNBOUND_TYPO_REVISION_NOT_ELIGIBLE');
 const taskFile=path.join(root,'tasks',token+'.json'),task=json(taskFile),
  state=json(path.join(root,'state',token+'.json')),
  dispatch=json(path.join(root,'dispatches',token+'.json')),
  envFile=path.join(root,'envelopes',token+'.json');
 check(task.task_token===token&&task.task_id===m.task_id&&task.mode==='Plan'&&task.mutation==='READ_ONLY'&&
  workspace(task.workspace)===workspace(e.workspace)&&
  state.task_token===token&&state.collection_commit==null&&
  ['READY','DISPATCHED','RUNNING','NO_HANDOFF'].includes(state.state)&&
  dispatch.status==='SUBMITTED'&&dispatch.task_token===token&&dispatch.task_id===m.task_id&&
  dispatch.requested_mode==='Plan'&&dispatch.verified_mode==='Plan'&&dispatch.no_retry===true&&
  dispatch.envelope_sha256===sha(bytes(taskFile))&&
  (!fs.existsSync(envFile)||dispatch.envelope_sha256===sha(bytes(envFile))),
  'UNBOUND_TYPO_DISPATCH_OR_STATE_INVALID');
 const {probeUnboundTypoPlan}=require('./plan-artifact-proof.js');
 const {findTaskTranscript}=require('./cursor-task-transcript.js');
 const located=typeof findTranscripts==='function'?findTranscripts(token):findTaskTranscript(token);
 const probeOpts={expectedTaskId:m.task_id,expectedPlanToken:m.plan_token,dataRoot:root,
  ...(traceRoot?{traceRoot}:{}),...(plansDir?{plansDir}:{})};
 const matches=(located?.matches||[]).map(x=>probeUnboundTypoPlan(token,x.path,probeOpts)).filter(Boolean);
 check(matches.length===1,'UNBOUND_TYPO_CANDIDATE_NOT_UNIQUE');
 const proof=matches[0];
 check(proof.accepted===false&&proof.token_in_plan===false&&proof.original_collection_absent===true&&
  proof.plan_sha256===originalSha&&proof.model===expectedModel&&
  workspace(proof.workspace)===workspace(e.workspace)&&
  workspace(path.dirname(path.resolve(proof.plan_path)))===workspace(binding.plans_directory)&&
  (!binding.conversation_id||binding.conversation_id===proof.conversation_id)&&
  (dispatch.conversation_id===proof.conversation_id||
   (dispatch.conversation_id==null&&dispatch.conversation_binding_pending===true)),
  'UNBOUND_TYPO_CANDIDATE_MISMATCH');
 return {conversation_id:proof.conversation_id,generation_id:proof.generation_id,model:proof.model,
  plan_file:proof.plan_path,plan_sha256:proof.plan_sha256,
  handoff_path:proof.handoff_path,handoff_sha256:proof.handoff_sha256,
  response_sha256:proof.response_sha256,transcript_path:proof.transcript_path,
  transcript_sha256:proof.transcript_sha256,typo_token:proof.typo_token,
  edit_kind:proof.edit_kind,edit_index:proof.edit_index,
  accepted:false,original_collection_absent:true,
  source:'UNBOUND_SINGLE_CHAR_TYPO_CREATEPLAN_NO_COLLECTION'};
}
// Unbound Plan containing exact TASK_TOKEN and final PLAN_TOKEN but missing formal task_id.
// Requires unique no-send EXPECTED_GENERATION_PLAN_BINDING_MISSING claim and no Build.
function unboundMissingTaskIdPlanForRevision({root,m,e,binding,expectedModel,originalSha,findTranscripts=null,traceRoot=null,plansDir=null}){
 const token=m?.task_token;
 check(/^[A-Z0-9_]{12,110}$/.test(token||'')&&/^[A-F0-9]{64}$/.test(originalSha||'')&&
  binding?.task_id===m?.task_id&&binding.task_token===token&&binding.plan_token===m?.plan_token&&
  UUID.test(binding.codex_thread_id||'')&&workspace(binding.expected_workspace)===workspace(e?.workspace)&&
  binding.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
  !binding.build_armed_from_generation&&
  (!binding.conversation_id||UUID.test(binding.conversation_id)),
  'REVIEWED_PLAN_BINDING_INVALID');
 check(!fs.existsSync(path.join(root,'collections',token+'.json'))&&
  !fs.existsSync(path.join(root,'reviews',token+'.json'))&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json'))&&
  !fs.existsSync(path.join(root,'recovery-evidence',token+'.plan-revision-intent.json'))&&
  !fs.existsSync(path.join(root,'recovery-evidence',token+'.plan-revision-result.json')),
  'UNBOUND_MISSING_TASK_ID_REVISION_NOT_ELIGIBLE');
 const taskFile=path.join(root,'tasks',token+'.json'),task=json(taskFile),
  state=json(path.join(root,'state',token+'.json')),
  dispatch=json(path.join(root,'dispatches',token+'.json')),
  envFile=path.join(root,'envelopes',token+'.json');
 check(task.task_token===token&&task.task_id===m.task_id&&task.mode==='Plan'&&task.mutation==='READ_ONLY'&&
  workspace(task.workspace)===workspace(e.workspace)&&
  state.task_token===token&&state.collection_commit==null&&
  ['READY','DISPATCHED','RUNNING','NO_HANDOFF'].includes(state.state)&&
  dispatch.status==='SUBMITTED'&&dispatch.task_token===token&&dispatch.task_id===m.task_id&&
  dispatch.requested_mode==='Plan'&&dispatch.verified_mode==='Plan'&&dispatch.no_retry===true&&
  dispatch.envelope_sha256===sha(bytes(taskFile))&&
  (!fs.existsSync(envFile)||dispatch.envelope_sha256===sha(bytes(envFile))),
  'UNBOUND_MISSING_TASK_ID_DISPATCH_OR_STATE_INVALID');
  const {probeUnboundMissingTaskIdPlan}=require('./plan-artifact-proof.js');
 const {findTaskTranscript}=require('./cursor-task-transcript.js');
 const located=typeof findTranscripts==='function'?findTranscripts(token):findTaskTranscript(token);
 const probeOpts={expectedTaskId:m.task_id,expectedPlanToken:m.plan_token,dataRoot:root,
  ...(traceRoot?{traceRoot}:{}),...(plansDir?{plansDir}:{})};
 const matches=(located?.matches||[]).map(x=>probeUnboundMissingTaskIdPlan(token,x.path,probeOpts)).filter(Boolean);
 check(matches.length===1,'UNBOUND_MISSING_TASK_ID_CANDIDATE_NOT_UNIQUE');
 const proof=matches[0];
 const claimRecord=readUniqueMissingBindingClaim(root,{m,e,binding,expectedModel,
  conversationId:proof.conversation_id,generationId:proof.generation_id});
 check(claimRecord,'UNBOUND_MISSING_TASK_ID_CLAIM_NOT_PROVEN');
 check(proof.accepted===false&&proof.token_in_plan===true&&proof.task_id_in_plan===false&&
  proof.original_collection_absent===true&&
  proof.plan_sha256===originalSha&&proof.model===expectedModel&&
  workspace(proof.workspace)===workspace(e.workspace)&&
  workspace(path.dirname(path.resolve(proof.plan_path)))===workspace(binding.plans_directory)&&
  claimRecord.claim.conversation_id===proof.conversation_id&&
  claimRecord.claim.generation_id===proof.generation_id&&
  (!binding.conversation_id||binding.conversation_id===proof.conversation_id)&&
  (dispatch.conversation_id===proof.conversation_id||
   (dispatch.conversation_id==null&&dispatch.conversation_binding_pending===true)),
  'UNBOUND_MISSING_TASK_ID_CANDIDATE_MISMATCH');
 return {conversation_id:proof.conversation_id,generation_id:proof.generation_id,model:proof.model,
  plan_file:proof.plan_path,plan_sha256:proof.plan_sha256,
  handoff_path:proof.handoff_path,handoff_sha256:proof.handoff_sha256,
  response_sha256:proof.response_sha256,transcript_path:proof.transcript_path,
  transcript_sha256:proof.transcript_sha256,
  original_claim_path:claimRecord.path,original_claim_sha256:claimRecord.sha256,
  accepted:false,token_in_plan:true,task_id_in_plan:false,original_collection_absent:true,
  source:'UNBOUND_MISSING_TASK_ID_CREATEPLAN_NO_COLLECTION'};
}
module.exports={isModelUnavailableTerminal,reviewedPlanForStoppedArchive,proveNativePlanArchive,reviewedPlan,unboundTypoPlanForRevision,unboundMissingTaskIdPlanForRevision,isNoSendMissingBindingClaim,readUniqueMissingBindingClaim,reviewedRevisionForBinding,verifiedPlanBytes,closedPlanFollowup};
