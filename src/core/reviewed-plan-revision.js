'use strict';
// Explicit controller-reviewed same-conversation revision. Never creates a hook or wake claim.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {DATA_ROOT:root}=require('./paths.js');
const {matchesProfileFamily}=require('./first-hook-profile.js');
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
function probeReviewedRevision(token,{conversation,generation,marker,planSha,reviewId,confirmed}){
 check(/^[A-Z0-9_]{12,110}$/.test(token)&&uuid.test(conversation)&&uuid.test(generation)&&
  /^PLAN_REVISION_REQUEST_[0-9a-f-]{36}$/i.test(marker)&&/^[A-F0-9]{64}$/.test(planSha)&&
  uuid.test(reviewId)&&confirmed===true,'REVISION_REVIEW_REQUIRED');
 const task=json(path.join(root,'tasks',token+'.json')),dispatch=json(path.join(root,'dispatches',token+'.json'));
 check(task.task_token===token&&task.mode==='Plan'&&dispatch.status==='SUBMITTED'&&
  dispatch.task_id===task.task_id&&dispatch.task_token===token&&dispatchConversationMatches(dispatch,conversation)&&
  dispatch.verified_mode==='Plan'&&dispatch.requested_mode==='Plan'&&
  dispatch.envelope_sha256===sha(read(path.join(root,'tasks',token+'.json'))),'REVISION_DISPATCH_MISMATCH');
 const dir=path.join(os.homedir(),'.cursor','controller-loop','recovery-evidence');
 const intent=json(path.join(dir,token+'.plan-revision-intent.json'));
 const result=json(path.join(dir,token+'.plan-revision-result.json'));
 check(intent.task_token===token&&intent.task_id===task.task_id&&intent.conversation_id===conversation&&intent.marker===marker&&
  intent.no_retry===true&&result.task_token===token&&result.conversation_id===conversation&&result.marker===marker&&
  result.send_attempted===true&&result.confirmation==='REVISION_MARKER_RENDERED','REVISION_INTENT_MISMATCH');
 const backup=fs.readdirSync(dir).filter(n=>n===token+'.original-plan-'+intent.plan_sha256+'.md');
 check(backup.length===1&&sha(read(path.join(dir,backup[0]),200000))===intent.plan_sha256,'REVISION_ORIGINAL_NOT_PRESERVED');
 const project=path.win32.basename(task.workspace),trace=path.join(os.homedir(),'.cursor','agent-traces',project,conversation);
 const responses=rows(path.join(trace,'responses.jsonl')).filter(r=>r.conversation_id===conversation&&r.generation_id===generation);
 check(responses.length===1,'REVISION_RESPONSE_NOT_UNIQUE');
 const r=responses[0],tx=r.transcript_path;
 check(typeof tx==='string'&&path.win32.basename(tx).toLowerCase()===conversation+'.jsonl'&&
  path.win32.basename(path.win32.dirname(tx)).toLowerCase()===conversation&&
  norm(r.workspace_root)===norm(task.workspace)&&
  r.hook_event_name==='afterAgentResponse'&&matchesProfileFamily(task.phase_model_profiles.plan,r.model)&&
  Date.parse(r.timestamp)>=Date.parse(intent.created_at),'REVISION_RESPONSE_IDENTITY_MISMATCH');
 const plans=path.join(os.homedir(),'.cursor','plans');
 const matchingFiles=r.text===''?fs.readdirSync(plans).filter(n=>n.endsWith('.plan.md')).map(n=>path.join(plans,n))
  .filter(f=>{try{return sha(read(f,200000))===planSha}catch{return false}}):[];
 check(r.text!==''||matchingFiles.length===1,'REVISION_ARTIFACT_NOT_UNIQUE');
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
 const writePath=verifyRevisionSegment(rows(tx),{originalPrompt:task.prompt,marker,promptSha:intent.prompt_sha256,
  responseText:r.text,planSha,planFile:matchingFiles[0]||null,
  originalPlan:read(path.join(dir,backup[0]),200000),originalPlanFile:originalCollection.plan_artifact.path,
  nativeWrites:rows(path.join(trace,'tools.jsonl')).filter(w=>w.conversation_id===conversation&&
   w.generation_id===generation&&w.tool_name==='Write')});
 const file=path.resolve(writePath);
 check(norm(path.dirname(file))===norm(plans)&&file.endsWith('.plan.md')&&sha(read(file,200000))===planSha,
  'REVISION_ARTIFACT_MISMATCH');
 const body=read(file,200000).toString('utf8'),planToken=task.prompt.match(/^PLAN_TOKEN: ([A-Z0-9_]+)\s*$/m)?.[1];
 check(body.includes(task.task_id)&&body.includes(token)&&body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+planToken,
  'REVISION_PLAN_TOKEN_MISMATCH');
 const handoffs=fs.readdirSync(path.join(trace,'handoffs')).filter(n=>n.endsWith('.md')).map(n=>path.join(trace,'handoffs',n))
  .filter(f=>{const s=read(f).toString('utf8');return new RegExp('^\\|\\s*Conversation ID\\s*\\|\\s*'+conversation+'\\s*\\|','mi').test(s)&&
   new RegExp('^\\|\\s*Generation ID\\s*\\|\\s*'+generation+'\\s*\\|','mi').test(s)});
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