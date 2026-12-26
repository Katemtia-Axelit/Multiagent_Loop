'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths.js');
const bindingStore=require('./cursor-wake-binding-store.js');
const firstHook=require('./first-hook-profile.js');

// Pure, task-bound resolver for operator-archived UNKNOWN Build invocations
// whose real terminal work generation is independently visible in the
// configured trace and project roots. Never mutates historical evidence.
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORK_MODEL='claude-sonnet-5-6-low';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const shaFile=f=>sha(fs.readFileSync(f));
const shaJson=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
function archiveWithoutObserved(archive){
 // The single-field reviewed attachment is excluded from the authorization
 // digest, which stays bound to the original operator archive bytes.
 if(!Object.hasOwn(archive||{},'observed_build'))return archive;
 const {observed_build,...original}=archive;return original;
}
function assert(v,code){if(!v)throw Error('OBSERVED_BUILD_RECOVERY_'+code)}
function readMaybe(f,maxBytes=32*1024*1024){
 try{
  const st=fs.lstatSync(f);
  assert(st.isFile()&&!st.isSymbolicLink()&&st.size<=maxBytes,'FILE_INVALID');
  const text=fs.readFileSync(f,'utf8');
  // Some legacy archive files carry sparse zero-byte prefix padding; strip it
  // only when the remaining bytes are a single JSON document.
  const trimmed=text.replace(/^\u0000+/,'');
  return JSON.parse(trimmed);
 }catch(error){if(error.code==='ENOENT')return null;throw error}
}
function rows(f,maxBytes=32*1024*1024){
 const st=fs.lstatSync(f);
 assert(st.isFile()&&!st.isSymbolicLink()&&st.size<=maxBytes,'FILE_INVALID');
 let text=fs.readFileSync(f,'utf8');
 while(text.startsWith(String.fromCharCode(0)))text=text.slice(1);
 const parts=text.split(String.fromCharCode(10)).filter(Boolean);
 return parts.map(x=>JSON.parse(x.replace(String.fromCharCode(0xFEFF),'').replace(new RegExp(String.fromCharCode(13)+'$'),'')));
}
function canonicalWorkspacePath(value){
 if(typeof value!=='string'||!value.trim())return null;
 const cursorDrivePath=value.match(/^\/([a-z]):[\\/](.*)$/i);
 const normalized=cursorDrivePath
  ?cursorDrivePath[1]+':\\'+cursorDrivePath[2].replace(/[\\/]+/g,'\\')
  :value;
 return path.resolve(normalized).toLowerCase();
}
// A work generation ends with its task client/token tail (with or without the
// "TASK_TOKEN: " prefix, as Cursor renders both forms in real handoffs).
function tokenTail(text,token){
 const tail=String(text||'').trimEnd().split(/\r?\n/).at(-1);
 return tail?.replace(/`/g,'').trim()==='TASK_TOKEN: '+token||tail?.replace(/`/g,'').trim()===token;
}
function handoffFileName(r){
 // Cursor names handoffs <FinalResponseTimestamp>_<generation-prefix>.md with
 // the ISO timestamp's colons replaced by hyphens. Derive the exact expected
 // name from the handoff timestamp if present; otherwise from the response row.
 const stamp=String(r.handoff_timestamp||r.timestamp||'').slice(0,19).replace(/:/g,'-');
 return /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/.test(stamp)
  ?stamp+'_'+r.generation_id.slice(0,12)+'.md':null;
}
function handoffFileFor(r){
 // Cursor may also write handoffs using the project-local timestamp.
 if(!Number.isFinite(Date.parse(r.timestamp||'')))return null;
 const local=new Date(Date.parse(r.timestamp)-new Date().getTimezoneOffset()*60000);
 const pad=n=>String(n).padStart(2,'0');
 const stamp=local.getFullYear()+'-'+pad(local.getMonth()+1)+'-'+pad(local.getDate())+'T'+
  pad(local.getHours())+'-'+pad(local.getMinutes())+'-'+pad(local.getSeconds());
 return stamp+'_'+r.generation_id.slice(0,12)+'.md';
}
function observedHandoffRow(root,traceDir,generationId){
 const dir=path.join(traceDir,'handoffs');
 let entries;
 try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{return []}
 return entries.filter(x=>x.isFile()&&x.name.endsWith('_'+generationId.slice(0,12)+'.md'))
  .map(x=>{const file=path.join(dir,x.name),st=fs.lstatSync(file);
   return st.isFile()&&!st.isSymbolicLink()?{name:x.name,file,stamp:x.name.slice(0,19),
    sha256:shaFile(file)}:null}).filter(Boolean);
}
function observedWorkRow(root,b,{traceRoot=TRACE_ROOT,projectsRoot=PROJECTS_ROOT}={}){
 const check=(v,c)=>assert(v,c);
 const token=b?.task_token;
 check(TOKEN.test(token||'')&&UUID.test(b.conversation_id||'')&&UUID.test(b.codex_thread_id||'')&&
  b.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&b.phase==='BuildComplete'&&b.no_retry===true,
  'BINDING_INVALID');
 const ws=canonicalWorkspacePath(b.expected_workspace);
 check(ws,'WORKSPACE_INVALID');
 const archiveFile=bindingStore.forceArchivePath(root,token);
 const archive=readMaybe(archiveFile,128*1024);
 check(archive?.schema_version===1&&archive.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'&&
  archive.task_id===b.task_id&&archive.task_token===token&&canonicalWorkspacePath(archive.workspace)===ws&&
  archive.delivery_outcome==='UNKNOWN'&&archive.no_retry===true&&
  archive.authorization?.source==='USER_DIRECT'&&
  archive.authorization?.confirmation==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'&&
  /^[a-f0-9]{64}$/.test(archive.binding_sha256||'')&&
  archive.source_snapshot?.binding_sha256===archive.binding_sha256&&
  b.operator_archive_sha256===shaJson(archiveWithoutObserved(archive)),
  'ARCHIVE_AUTHORIZATION_INVALID');
 check(typeof archive.archived_at==='string'&&b.operator_archived_at===archive.archived_at&&
  archive.operator_observation?.status==='USER_CONFIRMED_STOPPED'&&
  archive.operator_observation?.conversation_bound===true,'ARCHIVE_OBSERVATION_INVALID');
 const taskFile=path.join(root,'tasks',token+'.json'),stateFile=path.join(root,'state',token+'.json'),
  collectionFile=path.join(root,'collections',token+'.json'),invFile=path.join(root,'state','cursor-build-invocations',token+'.json');
 const task=readMaybe(taskFile),state=readMaybe(stateFile),collection=readMaybe(collectionFile),inv=readMaybe(invFile);
 check(inv?.schema_version===1&&inv.no_retry===true&&
  inv.status==='BUILD_CLICK_UNCERTAIN_NO_RETRY'&&inv.outcome==='UNKNOWN_NO_GENERATION_START_PROOF'&&
  inv.task_id===b.task_id&&inv.task_token===token&&inv.plan_token===b.plan_token&&
  inv.conversation_id===b.conversation_id&&canonicalWorkspacePath(inv.workspace)===ws&&
  inv.expected_model===b.build_expected_model&&
  typeof inv.build_intent_at==='string'&&Number.isFinite(Date.parse(inv.build_intent_at)),
  'INVOCATION_INVALID');
 const collectionSha=shaFile(collectionFile),plan=collection?.plan_artifact;
 check(task?.task_id===b.task_id&&task.task_token===token&&task.mode==='Plan'&&
  canonicalWorkspacePath(task.workspace)===ws&&typeof task.prompt==='string'&&task.prompt.length>0&&
  state?.state==='CONTROLLER_READY'&&state.task_token===token&&
  state.collection_sha256===collectionSha&&state.collection_commit?.status==='COMMITTED'&&
  state.collection_commit.collection_sha256===collectionSha&&
  state.collection_commit.task_id===b.task_id&&state.collection_commit.task_token===token&&
  state.collection_commit.transaction_id===collection.collection_commit_transaction_id&&
  collection.task_token===token&&collection.envelope?.task_id===b.task_id&&
  collection.identity?.conversation_id===b.conversation_id&&
  canonicalWorkspacePath(collection.identity.workspace)===ws&&plan?.token_verified===true&&
  canonicalWorkspacePath(plan.path)===canonicalWorkspacePath(b.build_plan_file)&&
  plan.sha256===b.build_plan_sha256,'PLAN_COLLECTION_INVALID');
 const planText=fs.readFileSync(plan.path,'utf8');
 const currentPlanSha=sha(planText);
 const front=planText.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
 const restored=front?front.replace(/status: completed/g,'status: pending')+planText.slice(planText.indexOf(front)+front.length):null;
 check(currentPlanSha===b.build_plan_sha256||(restored&&sha(restored)===b.build_plan_sha256),'PLAN_CHANGED');
 check(planText.includes(b.task_id)&&planText.includes(token)&&
  planText.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+b.plan_token,'PLAN_IDENTITY_INVALID');
 const traceDir=path.join(traceRoot,path.win32.basename(b.expected_workspace),b.conversation_id);
 const responseFile=path.join(traceDir,'responses.jsonl');
 const responseRows=rows(responseFile);
 const postIntentPlanGens=new Set([b.build_armed_from_generation,collection.identity?.generation_id,
  inv.plan_generation_id,inv.reviewed_plan_generation_id].filter(x=>UUID.test(x||'')));
 const earlier=responseRows.filter(r=>r.hook_event_name==='afterAgentResponse'&&
  r.conversation_id===b.conversation_id&&UUID.test(r.generation_id||'')&&
  canonicalWorkspacePath(r.workspace_root)===ws);
 const postIntent=responseRows.filter(r=>r.hook_event_name==='afterAgentResponse'&&
  r.conversation_id===b.conversation_id&&UUID.test(r.generation_id||'')&&
  canonicalWorkspacePath(r.workspace_root)===ws&&
  Number.isFinite(Date.parse(r.timestamp||''))&&
  Date.parse(r.timestamp)>=Date.parse(inv.build_intent_at)&&
  !(r.model!==WORK_MODEL&&postIntentPlanGens.has(r.generation_id)));
 // Some native final responses omit the token. In that case bind the
 // work generation to successful native writes in the exact frozen scope;
 // the original prompt, terminal response and archive are verified below.
 const nativeToolFile=path.join(traceDir,'tools.jsonl');
 let nativeTools=[],nativeScope=null;
 if(fs.existsSync(nativeToolFile)&&typeof inv.frozen_build_scope_sha256==='string'){
  const frozenFile=path.join(root,'state','frozen-build-scopes',token+'.json');
  check(shaFile(frozenFile)===inv.frozen_build_scope_sha256,'FROZEN_SCOPE_HASH_MISMATCH');
  const frozen=readMaybe(frozenFile);
  check(frozen?.task_id===b.task_id&&frozen.task_token===token&&
   frozen.plan_sha256===b.build_plan_sha256&&Array.isArray(frozen.proposal?.files)&&
   JSON.stringify(frozen.proposal.files.map(x=>x.path))===JSON.stringify(inv.build_write_scope),
   'FROZEN_SCOPE_INVALID');
  nativeScope=new Set(inv.build_write_scope.map(p=>canonicalWorkspacePath(path.join(b.expected_workspace,p))));
  nativeTools=rows(nativeToolFile);
 }
 const writesFor=r=>nativeScope?nativeTools.filter(w=>w.conversation_id===b.conversation_id&&
  w.generation_id===r.generation_id&&w.tool_name==='Write'&&w.tool_output?.success===true&&
  typeof w.tool_input?.file_path==='string'&&
  canonicalWorkspacePath(w.tool_input.file_path)===canonicalWorkspacePath(w.tool_output.file_path)&&
  nativeScope.has(canonicalWorkspacePath(w.tool_input.file_path))&&
  Date.parse(w.timestamp)>=Date.parse(inv.build_intent_at)&&Date.parse(w.timestamp)<=Date.parse(r.timestamp)):[];
 const work=postIntent.filter(r=>r.model===WORK_MODEL&&typeof r.text==='string'&&r.text.trim().length>0&&
  (tokenTail(r.text,token)||writesFor(r).length>0));
 check(work.length===1,'WORK_GENERATION_NOT_UNIQUE');
 const r=work[0],nativeWrites=tokenTail(r.text,token)?[]:writesFor(r);
 const summaries=postIntent.filter(x=>x!==r);
 const nativeSummaries=summaries.filter(x=>typeof x.text==='string'&&x.text.trim().length>0);
 check(summaries.every(x=>typeof x.text==='string'&&(x.text.trim().length===0||
  nativeWrites.length>0&&x.model===WORK_MODEL&&Date.parse(x.timestamp)>Date.parse(r.timestamp)&&
  !x.text.includes(token)&&x.transcript_path===r.transcript_path&&
  !nativeTools.some(w=>w.generation_id===x.generation_id))),
  'ALTERNATE_NONEMPTY_SUMMARY');
 check(firstHook.validModel(r.model)&&r.model===b.build_expected_model&&
  typeof r.transcript_path==='string','MODEL_INVALID');
 const transcript=fs.realpathSync(r.transcript_path);
 const projects=fs.realpathSync(projectsRoot);
 const relative=path.relative(projects,transcript);
 check(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative),
  'TRANSCRIPT_OUTSIDE_PROJECTS');
 check(path.win32.basename(transcript).toLowerCase()===b.conversation_id.toLowerCase()+'.jsonl'&&
  path.win32.basename(path.win32.dirname(transcript)).toLowerCase()===b.conversation_id.toLowerCase(),
  'TRANSCRIPT_IDENTITY_INVALID');
 // The optional handoff prefix uses UTC ISO date-time with colons replaced
 // by hyphens (<FinalResponseTimestamp>_<generation-prefix>.md). Cursor may
 // also write a local-time stamp; accept at most those two exact candidates.
 const expectedNames=new Set([handoffFileName(r),handoffFileFor(r)].filter(Boolean));
 const handoffRows=observedHandoffRow(root,traceDir,r.generation_id)
  .filter(x=>expectedNames.has(x.name));
 check(handoffRows.length>=1,'HANDOFF_MISSING');
 const handoff=handoffRows.find(x=>x.name===handoffFileName(r))||handoffRows[0];
 const handoffName=handoff.name,handoffSha=handoff.sha256;
 const tx=rows(transcript);
 const text=x=>Array.isArray(x?.message?.content)?
  x.message.content.filter(y=>y.type==='text').map(y=>y.text||'').join(''):'';
 const norm=s=>String(s||'').replace(/\s+/g,'');
 const prompts=tx.map((x,i)=>({x,i})).filter(({x})=>x.role==='user'&&
  norm((text(x).match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||text(x)))===norm(task.prompt));
 const hits=tx.map((x,i)=>x.role==='assistant'&&text(x)===r.text?i:-1).filter(i=>i>=0);
 check(prompts.length===1&&hits.length===1&&prompts[0].i<hits[0],'TRANSCRIPT_IDENTITY_AMBIGUOUS');
 const boundary=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
 check(boundary?.type==='turn_ended'&&boundary.status==='success','TERMINAL_NOT_PROVEN');
 for(const summary of nativeSummaries){
  const matches=tx.map((x,i)=>x.role==='assistant'&&text(x)===summary.text?i:-1).filter(i=>i>=0);
  check(matches.length===1&&matches[0]>hits[0],'SUMMARY_TRANSCRIPT_AMBIGUOUS');
  let start=matches[0]-1;while(start>=0&&tx[start].type!=='turn_ended')start--;
  const end=tx.slice(matches[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
  check(start>=0&&end?.type==='turn_ended'&&end.status==='success'&&
   !tx.slice(start+1,matches[0]+1).some(x=>(x.message?.content||[]).some(c=>c.type==='tool_use'&&(!['GetDynamicTools','CallDynamicTool'].includes(c.name)||c.input?.namespace!=='cursor'||c.input?.toolName!=='TodoWrite'))),
   'SUMMARY_NOT_READ_ONLY_TERMINAL');
 }
 const proof={schema_version:1,kind:'OBSERVED_TERMINAL_BUILD_GENERATION_NO_REPLAY',no_retry:true,
  task_id:b.task_id,task_token:token,plan_token:b.plan_token,plan_sha256:b.build_plan_sha256,
  current_plan_sha256:currentPlanSha,plan_frontmatter_status_only:currentPlanSha!==b.build_plan_sha256,
  plan_collection_sha256:collectionSha,conversation_id:b.conversation_id,workspace:b.expected_workspace,
  expected_model:b.build_expected_model,observed_model:r.model,generation_id:r.generation_id,
  build_intent_at:inv.build_intent_at,response_timestamp:r.timestamp,
  response_sha256:shaJson(r),matching_prompt_count:prompts.length,terminal_sha256:shaJson(boundary),
  ...(nativeWrites.length?{native_write_evidence_sha256:shaJson(nativeWrites),
   summary_evidence_sha256:shaJson(nativeSummaries)}:{}),
  invocation_sha256:shaFile(invFile),archive_sha256:shaJson(archiveWithoutObserved(archive)),binding_sha256:archive.binding_sha256,
  handoff_file:handoffName,handoff_sha256:handoffSha};
 return {proof,evidence_sha256:shaJson(proof)};
}
function resolveObservedBuildRecovery(root,b,options={}){
 return observedWorkRow(root,b,options);
}
module.exports={resolveObservedBuildRecovery};
