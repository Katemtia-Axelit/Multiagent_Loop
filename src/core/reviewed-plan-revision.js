'use strict';
// Explicit controller-reviewed same-conversation revision. Never creates a hook or wake claim.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {DATA_ROOT:root,TRACE_ROOT:defaultTraceRoot}=require('./paths.js');
const {matchesProfileFamily}=require('./first-hook-profile.js');
const {extractTaskTokenTypo,hasExactTokenAndMissingTaskId,selectPlanArtifactFromRows}=require('./plan-artifact-proof.js');
const {readUniqueMissingBindingClaim}=require('./reviewed-plan-evidence.js');
const {readTaskBinding}=require('./cursor-wake-binding-store.js');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const check=(v,c)=>{if(!v)throw Error(c)};
function read(f,max=32*1024*1024){const s=fs.lstatSync(f);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=max,'REVISION_FILE_INVALID');return fs.readFileSync(f)}
const json=f=>JSON.parse(read(f));
const rows=f=>read(f).toString('utf8').split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x.replace(/^\uFEFF/,'')));
const norm=x=>path.win32.normalize((x||'').replace(/^\/(?=[A-Za-z]:)/,'')).toLowerCase();
const text=x=>(x.message?.content||[]).filter(i=>i.type==='text').map(i=>i.text||'').join('');
const unwrap=x=>x.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||x;
const compact=x=>x.replace(/\s+/g,'');
function verifyRevisionSegment(transcript,{originalPrompt,marker,promptSha,responseText,planSha,planFile=null,originalPlan=null,originalPlanFile=null,nativeWrites=null}){
 const users=transcript.map((x,i)=>x.role==='user'&&unwrap(text(x)).includes(marker)?i:-1).filter(i=>i>=0);
 const original=transcript.find(x=>x.role==='user');
 check(original&&compact(unwrap(text(original)))===compact(originalPrompt)&&users.length===1&&users[0]>transcript.indexOf(original),
  'REVISION_PROMPT_NOT_UNIQUE');
 const revision=transcript.slice(users[0]+1),next=revision.findIndex(x=>x.role==='user');
 const segment=next<0?revision:revision.slice(0,next);
 check(sha(unwrap(text(transcript[users[0]])))===promptSha,'REVISION_PROMPT_HASH_MISMATCH');
 const ends=segment.filter(x=>x.type==='turn_ended'),matches=segment.filter(x=>x.role==='assistant'&&text(x)===responseText);
 check(ends.length===1&&ends[0].status==='success'&&typeof responseText==='string',
  'REVISION_TERMINAL_NOT_PROVEN');
 // Replay only exact, ordered native StrReplace operations against the
 // preserved original. A matching final digest alone cannot authorize edits.
 const tools=segment.filter(x=>x.role==='assistant').flatMap(x=>x.message?.content||[])
  .filter(i=>i.type==='tool_use');
 const edits=tools.filter(i=>i.name==='StrReplace');
 if(edits.length){
  check((responseText===''||matches.length===1)&&Buffer.isBuffer(originalPlan)&&
   typeof originalPlanFile==='string'&&path.win32.isAbsolute(originalPlanFile)&&
   !tools.some(i=>['Write','CreatePlan','ApplyPatch'].includes(i.name)),
   'REVISION_REPLACE_BASELINE_INVALID');
  let body=originalPlan.toString('utf8');
  for(const edit of edits){
   const input=edit.input||{},old=input.old_string,replacement=input.new_string;
   check(typeof input.path==='string'&&norm(input.path)===norm(originalPlanFile)&&
    typeof old==='string'&&old.length>0&&typeof replacement==='string'&&
    (input.replace_all===undefined||input.replace_all===false),'REVISION_REPLACE_INPUT_INVALID');
   const at=body.indexOf(old);
   if(at<0){
    // A failed native replacement can leave the file unchanged. Accept it
    // only when the complete ordered successful write trace proves every
    // actual state transition and the final reviewed digest still matches.
    check(Array.isArray(nativeWrites),'REVISION_REPLACE_NOT_UNIQUE');
    let replay=originalPlan.toString('utf8'), wi=0, skipped=0;
    for(const op of edits){
     const v=op.input||{},o=v.old_string,n=v.new_string;
     check(typeof v.path==='string'&&norm(v.path)===norm(originalPlanFile)&&
      typeof o==='string'&&o.length>0&&typeof n==='string'&&
      (v.replace_all===undefined||v.replace_all===false),'REVISION_REPLACE_INPUT_INVALID');
     const pos=replay.indexOf(o);
     if(pos<0){skipped++;continue}
     check(pos===replay.lastIndexOf(o),'REVISION_REPLACE_NOT_UNIQUE');
     const next=replay.slice(0,pos)+n+replay.slice(pos+o.length);
     if(next!==replay){
      const w=nativeWrites[wi++];
      check(w?.tool_name==='Write'&&w.tool_output?.success===true&&
       norm(w.tool_input?.file_path)===norm(originalPlanFile)&&
       norm(w.tool_output?.file_path)===norm(originalPlanFile)&&w.tool_input?.content===next,
       'REVISION_NATIVE_WRITE_NOT_PROVEN');
     }
     replay=next;
    }
    check(skipped>0&&wi===nativeWrites.length&&sha(replay)===planSha,'REVISION_REPLACE_HASH_MISMATCH');
    return originalPlanFile;
   }
   check(at===body.lastIndexOf(old),'REVISION_REPLACE_NOT_UNIQUE');
   body=body.slice(0,at)+replacement+body.slice(at+old.length);
  }
  check(sha(body)===planSha,'REVISION_REPLACE_HASH_MISMATCH');
  return originalPlanFile;
 }
 // Native CreatePlan may emit an empty afterAgentResponse. Require the exact
 // reviewed artifact and the unique native tool input in this revision segment.
 if(responseText===''&&planFile){
  const creates=segment.filter(x=>x.role==='assistant').flatMap(x=>x.message?.content||[])
   .filter(i=>i.type==='tool_use'&&i.name==='CreatePlan'&&typeof i.input?.plan==='string');
  const bytes=read(planFile,200000);
  const body=bytes.toString('utf8').replace(/\r\n/g,'\n');
  const divider=body.indexOf('\n---\n');
  check(sha(bytes)===planSha&&divider>=0&&creates.length===1&&
   body.slice(divider+5).trim()===creates[0].input.plan.replace(/\r\n/g,'\n').trim(),
   'REVISION_CREATEPLAN_NOT_PROVEN');
  return planFile;
 }
 check(responseText.length>0&&matches.length===1,'REVISION_TERMINAL_NOT_PROVEN');
 const writes=segment.filter(x=>x.role==='assistant').flatMap(x=>x.message?.content||[])
  .filter(i=>i.type==='tool_use'&&i.name==='Write'&&typeof i.input?.contents==='string'&&sha(i.input.contents)===planSha);
 check(writes.length===1,'REVISION_WRITE_NOT_UNIQUE');
 return writes[0].input.path;
}
// A pending dispatch can be corroborated only by the exact original collection
// and revision intent checked later in probeReviewedRevision.
function dispatchConversationMatches(dispatch,conversation){
 return dispatch.conversation_id===conversation ||
  (dispatch.conversation_id==null && dispatch.conversation_binding_pending===true);
}
function probeReviewedRevision(token,{conversation,generation,marker,planSha,reviewId,confirmed,unboundTypo=false,unboundMissingTaskId=false,traceRoot=null,plansDir=null}){
 check(/^[A-Z0-9_]{12,110}$/.test(token)&&uuid.test(conversation)&&uuid.test(generation)&&
  /^PLAN_REVISION_REQUEST_[0-9a-f-]{36}$/i.test(marker)&&/^[A-F0-9]{64}$/.test(planSha)&&
  uuid.test(reviewId)&&confirmed===true,'REVISION_REVIEW_REQUIRED');
 check(!(unboundTypo&&unboundMissingTaskId),'REVISION_ORIGIN_CONFLICT');
 const task=json(path.join(root,'tasks',token+'.json')),dispatch=json(path.join(root,'dispatches',token+'.json'));
 check(task.task_token===token&&task.mode==='Plan'&&dispatch.status==='SUBMITTED'&&
  dispatch.task_id===task.task_id&&dispatch.task_token===token&&dispatchConversationMatches(dispatch,conversation)&&
  dispatch.verified_mode==='Plan'&&dispatch.requested_mode==='Plan'&&
  dispatch.envelope_sha256===sha(read(path.join(root,'tasks',token+'.json'))),'REVISION_DISPATCH_MISMATCH');
 const dir=path.join(root,'recovery-evidence');
 const intent=json(path.join(dir,token+'.plan-revision-intent.json'));
 const result=json(path.join(dir,token+'.plan-revision-result.json'));
 check(intent.task_token===token&&intent.task_id===task.task_id&&intent.conversation_id===conversation&&intent.marker===marker&&
  intent.no_retry===true&&result.task_token===token&&result.conversation_id===conversation&&result.marker===marker&&
  result.send_attempted===true&&result.confirmation==='REVISION_MARKER_RENDERED','REVISION_INTENT_MISMATCH');
 const isUnboundIntent=intent.origin_kind==='UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO';
 const isMissingTaskIdIntent=intent.origin_kind==='UNBOUND_MISSING_TASK_ID';
 check(!intent.origin_kind||isUnboundIntent||isMissingTaskIdIntent,'REVISION_ORIGIN_MISMATCH');
 check(Boolean(unboundTypo)===isUnboundIntent,isUnboundIntent?'REVISION_UNBOUND_FLAG_REQUIRED':'REVISION_ORIGIN_MISMATCH');
 check(Boolean(unboundMissingTaskId)===isMissingTaskIdIntent,isMissingTaskIdIntent?'REVISION_UNBOUND_FLAG_REQUIRED':'REVISION_ORIGIN_MISMATCH');
 const backup=fs.readdirSync(dir).filter(n=>n===token+'.original-plan-'+intent.plan_sha256+'.md');
 check(backup.length===1&&sha(read(path.join(dir,backup[0]),200000))===intent.plan_sha256,'REVISION_ORIGINAL_NOT_PRESERVED');
 const project=path.win32.basename(task.workspace),trace=path.join(traceRoot||defaultTraceRoot,project,conversation);
 const allResponses=rows(path.join(trace,'responses.jsonl'));
 const responses=allResponses.filter(r=>r.conversation_id===conversation&&r.generation_id===generation);
 check(responses.length===1,'REVISION_RESPONSE_NOT_UNIQUE');
 const r=responses[0],tx=r.transcript_path;
 check(typeof tx==='string'&&path.win32.basename(tx).toLowerCase()===conversation+'.jsonl'&&
  path.win32.basename(path.win32.dirname(tx)).toLowerCase()===conversation&&
  norm(r.workspace_root)===norm(task.workspace)&&
  r.hook_event_name==='afterAgentResponse'&&matchesProfileFamily(task.phase_model_profiles.plan,r.model)&&
  Date.parse(r.timestamp)>=Date.parse(intent.created_at),'REVISION_RESPONSE_IDENTITY_MISMATCH');
 const plans=plansDir||path.join(os.homedir(),'.cursor','plans');
 const matchingFiles=r.text===''?fs.readdirSync(plans).filter(n=>n.endsWith('.plan.md')).map(n=>path.join(plans,n))
  .filter(f=>{try{return sha(read(f,200000))===planSha}catch{return false}}):[];
 check(r.text!==''||matchingFiles.length===1,'REVISION_ARTIFACT_NOT_UNIQUE');
 const handoffFiles=fs.readdirSync(path.join(trace,'handoffs')).filter(n=>n.endsWith('.md')).map(n=>path.join(trace,'handoffs',n));
 const handoffsFor=(gen)=>handoffFiles.filter(f=>{
  const s=read(f).toString('utf8');
  return new RegExp('^\\|\\s*Conversation ID\\s*\\|\\s*'+conversation+'\\s*\\|','mi').test(s)&&
   new RegExp('^\\|\\s*Generation ID\\s*\\|\\s*'+gen+'\\s*\\|','mi').test(s);
 });
 const txRows=rows(tx);
 const nativeWrites=rows(path.join(trace,'tools.jsonl')).filter(w=>w.conversation_id===conversation&&
  w.generation_id===generation&&w.tool_name==='Write');
 const planToken=task.prompt.match(/^PLAN_TOKEN:\s*([A-Z0-9_]+)\s*$/m)?.[1];
 const backupFile=path.join(dir,backup[0]),backupBytes=read(backupFile,200000);
 if(isUnboundIntent){
  const collectionPath=path.join(root,'collections',token+'.json');
  if(fs.existsSync(collectionPath)){
   const existing=json(collectionPath);
   check(existing.revision_evidence?.revision_kind==='UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO'&&
    existing.revision_evidence?.marker===marker&&existing.identity?.generation_id===generation&&
    existing.plan_artifact?.sha256===planSha,'REVISION_COLLECTION_ALREADY_EXISTS');
  }
  check(!fs.existsSync(path.join(root,'reviews',token+'.json'))&&
   !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),'REVISION_REVIEW_OR_BUILD_EXISTS');
  check(intent.original_collection_absent===true&&intent.original_collection_sha256===null&&
   intent.original_accepted===false&&intent.original_token_verified===false&&
   intent.review_id===reviewId&&
   uuid.test(intent.original_generation_id||'')&&intent.original_generation_id!==generation&&
   /^[A-F0-9]{64}$/.test(intent.original_handoff_sha256||'')&&
   /^[A-F0-9]{64}$/.test(intent.original_response_sha256||'')&&
   /^[A-F0-9]{64}$/.test(intent.original_transcript_sha256||'')&&
   typeof intent.original_plan_path==='string'&&
   norm(path.dirname(path.resolve(intent.original_plan_path)))===norm(plans)&&
   intent.original_plan_path.endsWith('.plan.md')&&planSha!==intent.plan_sha256,'REVISION_UNBOUND_ORIGIN_INVALID');
  const backupBody=backupBytes.toString('utf8');
  check(planToken&&backupBody.includes(task.task_id)&&
   backupBody.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+planToken,'REVISION_ORIGINAL_PLAN_IDENTITY_MISMATCH');
  const typoInfo=extractTaskTokenTypo(backupBody,token);
  check(typoInfo&&typoInfo.typo_token===intent.original_plan_typo_token,'REVISION_ORIGINAL_TYPO_MISMATCH');
  const revUserIndices=txRows.map((x,i)=>x.role==='user'&&unwrap(text(x)).includes(marker)?i:-1).filter(i=>i>=0);
  check(revUserIndices.length===1,'REVISION_PROMPT_NOT_UNIQUE');
  const preRows=txRows.slice(0,revUserIndices[0]);
  // The native transcript can grow, but its original byte prefix must remain
  // the exact transcript captured before the one-shot revision.
  const raw=read(tx,32*1024*1024),prefixHash=crypto.createHash('sha256');
  let start=0,prefixMatches=0;
  while(start<raw.length){
   const end=raw.indexOf(10,start);if(end<0)break;
   const line=raw.subarray(start,end+1);
   if(line.toString('utf8').includes(marker))break;
   prefixHash.update(line);
   if(prefixHash.copy().digest('hex').toUpperCase()===intent.original_transcript_sha256)prefixMatches++;
   start=end+1;
  }
  check(prefixMatches===1,'REVISION_ORIGINAL_TRANSCRIPT_CHANGED');
  check(selectPlanArtifactFromRows([backupFile],preRows,typoInfo.typo_token,{requireCreatePlan:true})===backupFile,
   'REVISION_ORIGINAL_CREATEPLAN_NOT_PROVEN');
  const origResps=allResponses.filter(x=>x.conversation_id===conversation&&x.generation_id===intent.original_generation_id);
  check(origResps.length===1&&sha(JSON.stringify(origResps[0]))===intent.original_response_sha256,'REVISION_ORIGINAL_RESPONSE_MISMATCH');
  const origHandoffs=handoffsFor(intent.original_generation_id);
  check(origHandoffs.length===1&&sha(read(origHandoffs[0]))===intent.original_handoff_sha256,'REVISION_ORIGINAL_HANDOFF_MISMATCH');
  check(norm(intent.original_transcript_path)===norm(tx),'REVISION_ORIGINAL_TRANSCRIPT_MISMATCH');
  const writePath=verifyRevisionSegment(txRows,{originalPrompt:task.prompt,marker,promptSha:intent.prompt_sha256,
   responseText:r.text,planSha,planFile:matchingFiles[0]||null,
   originalPlan:backupBytes,originalPlanFile:intent.original_plan_path,nativeWrites});
  const file=path.resolve(writePath);
  check(norm(path.dirname(file))===norm(plans)&&file.endsWith('.plan.md')&&sha(read(file,200000))===planSha,
   'REVISION_ARTIFACT_MISMATCH');
  const body=read(file,200000).toString('utf8');
  check(body.includes(task.task_id)&&body.includes(token)&&!body.includes(typoInfo.typo_token)&&
   body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+planToken,'REVISION_PLAN_TOKEN_MISMATCH');
  const handoffs=handoffsFor(generation);
  check(handoffs.length===1,'REVISION_HANDOFF_NOT_UNIQUE');
  return {type:'CURSOR_REVIEWED_PLAN_REVISION',task_token:token,conversation_id:conversation,generation_id:generation,
   project,workspace:task.workspace,transcript_path:tx,response_path:path.join(trace,'responses.jsonl'),response_time:r.timestamp,
   handoff_path:handoffs[0],handoff_sha256:sha(read(handoffs[0])),plan_path:file,plan_sha256:planSha,plan_bytes:Buffer.byteLength(body),
   verified_mode:'Plan',token_in_plan:true,final_response_empty:false,
   revision_review:{source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
    revision_kind:'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO',
    original_collection_absent:true,original_collection_sha256:null,
    original_accepted:false,original_token_verified:false,
    original_generation_id:intent.original_generation_id,original_plan_sha256:intent.plan_sha256,
    original_handoff_sha256:intent.original_handoff_sha256,original_response_sha256:intent.original_response_sha256,
    original_transcript_sha256:intent.original_transcript_sha256,
    original_plan_typo_token:intent.original_plan_typo_token,
    original_plan_typo_edit_kind:intent.original_plan_typo_edit_kind,
    original_plan_typo_edit_index:intent.original_plan_typo_edit_index,
    review_message_id:reviewId,marker,
    intent_sha256:sha(read(path.join(dir,token+'.plan-revision-intent.json'))),response_sha256:sha(JSON.stringify(r))}};
 }
 if(isMissingTaskIdIntent){
  const collectionPath=path.join(root,'collections',token+'.json');
  if(fs.existsSync(collectionPath)){
   const existing=json(collectionPath);
   check(existing.revision_evidence?.revision_kind==='UNBOUND_MISSING_TASK_ID'&&
    existing.revision_evidence?.marker===marker&&existing.identity?.generation_id===generation&&
    existing.plan_artifact?.sha256===planSha,'REVISION_COLLECTION_ALREADY_EXISTS');
  }
  check(!fs.existsSync(path.join(root,'reviews',token+'.json'))&&
   !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),'REVISION_REVIEW_OR_BUILD_EXISTS');
  const binding=readTaskBinding(root,token);
  const expectedModel=binding?.plan_expected_model||binding?.expected_model;
  check(binding?.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
   !binding.build_armed_from_generation&&binding.task_id===task.task_id&&binding.task_token===token&&
   binding.plan_token===planToken&&uuid.test(binding.codex_thread_id||'')&&
   norm(binding.expected_workspace)===norm(task.workspace)&&
   (!binding.conversation_id||binding.conversation_id===conversation)&&
   expectedModel&&r.model===expectedModel,'REVISION_BINDING_INVALID');
  check(intent.original_collection_absent===true&&intent.original_collection_sha256===null&&
   intent.original_accepted===false&&intent.original_token_verified===true&&
   intent.original_task_id_verified===false&&intent.review_id===reviewId&&
   uuid.test(intent.original_generation_id||'')&&intent.original_generation_id!==generation&&
   /^[A-F0-9]{64}$/.test(intent.original_handoff_sha256||'')&&
   /^[A-F0-9]{64}$/.test(intent.original_response_sha256||'')&&
   /^[A-F0-9]{64}$/.test(intent.original_transcript_sha256||'')&&
   /^[A-F0-9]{64}$/.test(intent.original_claim_sha256||'')&&
   typeof intent.original_plan_path==='string'&&
   norm(path.dirname(path.resolve(intent.original_plan_path)))===norm(plans)&&
   intent.original_plan_path.endsWith('.plan.md')&&planSha!==intent.plan_sha256,'REVISION_UNBOUND_ORIGIN_INVALID');
  const origClaim=readUniqueMissingBindingClaim(root,{
   m:{task_id:task.task_id,task_token:token,plan_token:planToken},e:task,binding,expectedModel,
   conversationId:conversation,generationId:intent.original_generation_id,claimSha256:intent.original_claim_sha256
  });
  check(origClaim&&origClaim.sha256===intent.original_claim_sha256,'REVISION_ORIGINAL_CLAIM_MISMATCH');
  const backupBody=backupBytes.toString('utf8');
  check(hasExactTokenAndMissingTaskId(backupBody,token,task.task_id,planToken),'REVISION_ORIGINAL_PLAN_IDENTITY_MISMATCH');
  const revUserIndices=txRows.map((x,i)=>x.role==='user'&&unwrap(text(x)).includes(marker)?i:-1).filter(i=>i>=0);
  check(revUserIndices.length===1,'REVISION_PROMPT_NOT_UNIQUE');
  const preRows=txRows.slice(0,revUserIndices[0]);
  const raw=read(tx,32*1024*1024),prefixHash=crypto.createHash('sha256');
  let start=0,prefixMatches=0;
  while(start<raw.length){
   const end=raw.indexOf(10,start);if(end<0)break;
   const line=raw.subarray(start,end+1);
   if(line.toString('utf8').includes(marker))break;
   prefixHash.update(line);
   if(prefixHash.copy().digest('hex').toUpperCase()===intent.original_transcript_sha256)prefixMatches++;
   start=end+1;
  }
  check(prefixMatches===1,'REVISION_ORIGINAL_TRANSCRIPT_CHANGED');
  check(selectPlanArtifactFromRows([backupFile],preRows,token,{requireCreatePlan:true})===backupFile,
   'REVISION_ORIGINAL_CREATEPLAN_NOT_PROVEN');
  const origResps=allResponses.filter(x=>x.conversation_id===conversation&&x.generation_id===intent.original_generation_id);
  check(origResps.length===1&&origResps[0].text===''&&origResps[0].model===expectedModel&&
   sha(JSON.stringify(origResps[0]))===intent.original_response_sha256,'REVISION_ORIGINAL_RESPONSE_MISMATCH');
  const origHandoffs=handoffsFor(intent.original_generation_id);
  check(origHandoffs.length===1&&sha(read(origHandoffs[0]))===intent.original_handoff_sha256,'REVISION_ORIGINAL_HANDOFF_MISMATCH');
  check(norm(intent.original_transcript_path)===norm(tx),'REVISION_ORIGINAL_TRANSCRIPT_MISMATCH');
  const writePath=verifyRevisionSegment(txRows,{originalPrompt:task.prompt,marker,promptSha:intent.prompt_sha256,
   responseText:r.text,planSha,planFile:matchingFiles[0]||null,
   originalPlan:backupBytes,originalPlanFile:intent.original_plan_path,nativeWrites});
  const file=path.resolve(writePath);
  check(norm(path.dirname(file))===norm(plans)&&file.endsWith('.plan.md')&&sha(read(file,200000))===planSha,
   'REVISION_ARTIFACT_MISMATCH');
  const body=read(file,200000).toString('utf8');
  check(body.includes(task.task_id)&&body.includes(token)&&
   body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+planToken,'REVISION_PLAN_TOKEN_MISMATCH');
  const handoffs=handoffsFor(generation);
  check(handoffs.length===1,'REVISION_HANDOFF_NOT_UNIQUE');
  return {type:'CURSOR_REVIEWED_PLAN_REVISION',task_token:token,conversation_id:conversation,generation_id:generation,
   project,workspace:task.workspace,transcript_path:tx,response_path:path.join(trace,'responses.jsonl'),response_time:r.timestamp,
   handoff_path:handoffs[0],handoff_sha256:sha(read(handoffs[0])),plan_path:file,plan_sha256:planSha,plan_bytes:Buffer.byteLength(body),
   verified_mode:'Plan',token_in_plan:true,final_response_empty:false,
   revision_review:{source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
    revision_kind:'UNBOUND_MISSING_TASK_ID',
    original_collection_absent:true,original_collection_sha256:null,
    original_accepted:false,original_token_verified:true,original_task_id_verified:false,
    original_generation_id:intent.original_generation_id,original_plan_sha256:intent.plan_sha256,
    original_handoff_sha256:intent.original_handoff_sha256,original_response_sha256:intent.original_response_sha256,
    original_transcript_sha256:intent.original_transcript_sha256,
    original_claim_sha256:intent.original_claim_sha256,
    review_message_id:reviewId,marker,
    intent_sha256:sha(read(path.join(dir,token+'.plan-revision-intent.json'))),response_sha256:sha(JSON.stringify(r))}};
 }
 const currentCollection=json(path.join(root,'collections',token+'.json'));
 const previousSha=currentCollection.revision_evidence?.previous_collection_sha256;
 const originalFile=previousSha&&/^[A-F0-9]{64}$/.test(previousSha)
  ?path.join(root,'collections','history',token+'.'+previousSha+'.json'):path.join(root,'collections',token+'.json');
 const originalBytes=read(originalFile);
 if(previousSha)check(sha(originalBytes)===previousSha,'REVISION_ORIGINAL_COLLECTION_HASH_MISMATCH');
 const originalCollection=JSON.parse(originalBytes);
 check(originalCollection.task_token===token&&originalCollection.envelope?.task_id===task.task_id&&
  norm(originalCollection.identity?.workspace)===norm(task.workspace)&&originalCollection.identity?.conversation_id===conversation&&
  originalCollection.plan_artifact?.sha256===intent.plan_sha256&&
  typeof originalCollection.plan_artifact.path==='string','REVISION_ORIGINAL_COLLECTION_MISMATCH');
 const writePath=verifyRevisionSegment(txRows,{originalPrompt:task.prompt,marker,promptSha:intent.prompt_sha256,
  responseText:r.text,planSha,planFile:matchingFiles[0]||null,
  originalPlan:backupBytes,originalPlanFile:originalCollection.plan_artifact.path,nativeWrites});
 const file=path.resolve(writePath);
 check(norm(path.dirname(file))===norm(plans)&&file.endsWith('.plan.md')&&sha(read(file,200000))===planSha,
  'REVISION_ARTIFACT_MISMATCH');
 const body=read(file,200000).toString('utf8');
 check(body.includes(task.task_id)&&body.includes(token)&&body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+planToken,
  'REVISION_PLAN_TOKEN_MISMATCH');
 const handoffs=handoffsFor(generation);
 check(handoffs.length===1,'REVISION_HANDOFF_NOT_UNIQUE');
 return {type:'CURSOR_REVIEWED_PLAN_REVISION',task_token:token,conversation_id:conversation,generation_id:generation,
  project,workspace:task.workspace,transcript_path:tx,response_path:path.join(trace,'responses.jsonl'),response_time:r.timestamp,
  handoff_path:handoffs[0],handoff_sha256:sha(read(handoffs[0])),plan_path:file,plan_sha256:planSha,plan_bytes:Buffer.byteLength(body),
  verified_mode:'Plan',token_in_plan:true,final_response_empty:false,
  revision_review:{source:'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
   original_collection_sha256:sha(originalBytes),original_plan_sha256:intent.plan_sha256,
   review_message_id:reviewId,marker,
   intent_sha256:sha(read(path.join(dir,token+'.plan-revision-intent.json'))),response_sha256:sha(JSON.stringify(r))}};
}
module.exports={probeReviewedRevision,verifyRevisionSegment,dispatchConversationMatches};
