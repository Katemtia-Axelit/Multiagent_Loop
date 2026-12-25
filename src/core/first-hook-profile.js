'use strict';
// First-use evidence is task-scoped until a controller explicitly reviews it.
// No unknown model is ever accepted by the normal wake consumer.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {checkProfile,label}=require('./cursor-model-profile.js');
const {TRACE_ROOT}=require('./paths.js');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const PENDING='FIRST_HOOK_REVIEW_REQUIRED';
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const profileHash=p=>{checkProfile(p);return sha(JSON.stringify([p.model,p.context,p.reasoning,p.fast,p.thinking??null]))};
const norm=p=>path.resolve(p||'').toLowerCase();
function fail(code){throw Error(code)}
function read(file,max=32*1024*1024){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>max)fail('FIRST_HOOK_EVIDENCE_FILE_INVALID');
 return fs.readFileSync(file,'utf8');
}
function json(file){return JSON.parse(read(file,256*1024))}
function optional(file){try{return json(file)}catch(e){if(e.code==='ENOENT')return null;throw e}}
function once(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const fd=fs.openSync(file,'wx');
 try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n','utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
function file(root,kind,token,phase){
 if(!TOKEN.test(token||'')||!['PlanReady','BuildComplete'].includes(phase))fail('FIRST_HOOK_IDENTITY_INVALID');
 return path.join(root,'state','cursor-first-hook',kind,token+'.'+phase+'.json');
}
function candidateFile(root,token,phase,conversation,generation){
 if(!UUID.test(conversation||'')||!UUID.test(generation||''))fail('FIRST_HOOK_IDENTITY_INVALID');
 return file(root,'candidates',token,phase).replace(/\.json$/,'.'+conversation+'.'+generation+'.json');
}
function mappingFile(root,profile){return path.join(root,'state','cursor-first-hook','profiles',profileHash(profile)+'.json')}
function approvedModel(root,profile,options={}){
 const r=optional(mappingFile(root,profile));
 if(!r)return null;
 if(r.status!=='CONTROLLER_REVIEWED_FIRST_HOOK'||r.profile_sha256!==profileHash(profile)||
    !UUID.test(r.review_turn_id||'')||!UUID.test(r.codex_thread_id||'')||
    !UUID.test(r.conversation_id||'')||!UUID.test(r.generation_id||'')||
    !matchesProfileFamily(profile,r.model)||!r.evidence_sha256)fail('FIRST_HOOK_MAPPING_INVALID');
 if(options.codexThreadId&&r.codex_thread_id!==options.codexThreadId)fail('FIRST_HOOK_MAPPING_TARGET_MISMATCH');
 if(options.taskId&&r.task_id&&r.task_id!==options.taskId)fail('FIRST_HOOK_MAPPING_TASK_MISMATCH');
 return r.model;
}
function verifyApprovedPicker(root,profile,proof){
 const a=optional(mappingFile(root,profile));
 if(a&&a.status==='CONTROLLER_REVIEWED_FIRST_HOOK'&&profile.context==='picker'&&
    a.observed_context!==proof.observed_context)fail('FIRST_HOOK_PICKER_CONTEXT_CHANGED');
 return proof;
}
function matchesInvocationModel(inv,model,root){
 if(inv?.expected_model===model&&typeof model==='string'&&model!==PENDING)return true;
 if(inv?.expected_model!==PENDING||!/^[a-f0-9]{64}$/i.test(inv.first_hook_profile_sha256||''))return false;
 const f=path.join(root,'state','cursor-first-hook','profiles',inv.first_hook_profile_sha256+'.json');
 let a;try{a=json(f)}catch{return false}
 return a.status==='CONTROLLER_REVIEWED_FIRST_HOOK'&&a.profile_sha256===inv.first_hook_profile_sha256&&
  a.task_id===inv.task_id&&a.task_token===inv.task_token&&a.plan_token===inv.plan_token&&
  a.phase==='BuildComplete'&&a.conversation_id===inv.conversation_id&&a.model===model&&
  UUID.test(a.generation_id||'')&&UUID.test(a.review_turn_id||'')&&UUID.test(a.codex_thread_id||'')&&!!a.evidence_sha256;
}
function matchesProfileFamily(profile,model){
 if(!validModel(model))return false;
 const family=profile.model.toLowerCase().replace(/[^a-z0-9]/g,'');
 let i=0,seen='';
 while(i<model.length&&seen.length<family.length){const c=model[i++].toLowerCase();if(/[a-z0-9]/.test(c))seen+=c;}
 if(seen!==family||(i<model.length&&/[a-z0-9]/i.test(model[i])))return false;
 const suffix=model.slice(i).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
 const efforts=suffix.filter(x=>['none','minimal','low','medium','high','xhigh','max'].includes(x));
 const wanted=profile.reasoning==='Extra High'?'xhigh':profile.reasoning.toLowerCase();
 return efforts.length<=1&&(!efforts.length||efforts[0]===wanted)&&(!suffix.includes('fast')||profile.fast);
}
function validModel(s){return typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{1,127}$/.test(s)&&s!==PENDING}
function pickerProof(profile,verified,at=new Date().toISOString()){
 if(!verified||verified.verified!==true||verified.label!==label(profile)||
    verified.context!==profile.context||verified.reasoning!==profile.reasoning||
    verified.fast!==profile.fast||(profile.thinking!==undefined&&verified.thinking!==profile.thinking))
  fail('FIRST_HOOK_PICKER_NOT_VERIFIED');
 if(profile.context==='picker'&&(!/^\d+[KM]$/i.test(verified.observed_context||'')||
    !['FAST_UNCHECKED','NO_FAST_CONTROL_IN_MENU'].includes(verified.fast_evidence)))fail('FIRST_HOOK_PICKER_CONTEXT_UNVERIFIED');
 return {profile_sha256:profileHash(profile),label:verified.label,context:verified.context,
  ...(profile.context==='picker'?{observed_context:verified.observed_context,fast_evidence:verified.fast_evidence}:{}),
  reasoning:verified.reasoning,fast:verified.fast,...(profile.thinking===undefined?{}:{thinking:verified.thinking}),
  observed_at:at,source:'CURSOR_PICKER_VERIFIED_BEFORE_SUBMIT'};
}
function capture(root,b,event,now=()=>new Date(),provenance=null){
 if(b.expected_model!==PENDING||b.first_hook_pending!==true||!b.first_hook_profile_sha256||
    event.hook_event_name!=='afterAgentResponse'||!UUID.test(event.conversation_id||'')||
    !UUID.test(event.generation_id||'')||!validModel(event.model)||
    !Array.isArray(event.workspace_roots)||event.workspace_roots.length!==1||
    norm(event.workspace_roots[0])!==norm(b.expected_workspace)||
    (b.conversation_id&&b.conversation_id!==event.conversation_id))fail('FIRST_HOOK_EVENT_IDENTITY_MISMATCH');
 const timestamp=event.timestamp?Date.parse(event.timestamp):null,started=Date.parse(b.task_started_utc||'');
 if(!Number.isFinite(started)||(timestamp!==null&&(!Number.isFinite(timestamp)||timestamp<started)))
  fail('FIRST_HOOK_EVENT_TIME_INVALID');
 const candidate={schema_version:1,status:'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND',
  task_id:b.task_id,task_token:b.task_token,plan_token:b.plan_token,phase:b.phase,
  workspace:b.expected_workspace,profile_sha256:b.first_hook_profile_sha256,
  codex_thread_id:b.codex_thread_id,observed_at:now().toISOString(),
  ...(provenance?{provenance}:{}),
  event:{hook_event_name:event.hook_event_name,conversation_id:event.conversation_id,
   generation_id:event.generation_id,model:event.model,workspace_roots:event.workspace_roots.slice(),
   timestamp:typeof event.timestamp==='string'?event.timestamp:null},no_retry:true};
 const f=candidateFile(root,b.task_token,b.phase,event.conversation_id,event.generation_id);
 try{once(f,candidate)}catch(e){
  if(e.code!=='EEXIST')throw e;
  const prior=json(f);
  if(JSON.stringify(prior.event)!==JSON.stringify(candidate.event)||prior.task_id!==b.task_id||
     prior.profile_sha256!==candidate.profile_sha256)fail('FIRST_HOOK_MULTIPLE_EVENTS_NO_SEND');
 }
 return {status:'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND',candidate_file:f,no_retry:true};
}
function rows(file){return read(file).split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l.replace(/^\uFEFF/,'')))}
function exactPrompt(body,prompt){
 const wrapped=body.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
 return (wrapped?wrapped[1]:body).replace(/\s+/g,'')===prompt.replace(/\s+/g,'');
}
// Read the original native records again at review time. A candidate alone is
// never proof of the requested model, task, or actual dispatch.
function reviewEvidence({root,traceRoot=TRACE_ROOT,m,e,b,phase,conversationId,generationId,reviewTurnId,controllerConfirmed,inspectOnly=false}){
 if((!inspectOnly&&(controllerConfirmed!==true||!UUID.test(reviewTurnId||'')))||!UUID.test(b?.codex_thread_id||'')||
    !UUID.test(conversationId||'')||!UUID.test(generationId||''))fail('FIRST_HOOK_REVIEW_REQUIRED');
 const profile=phase==='PlanReady'?e.phase_model_profiles.plan:e.phase_model_profiles.build;
 const c=json(candidateFile(root,m.task_token,phase,conversationId,generationId)),ev=c.event;
 if(c.status!=='FIRST_HOOK_REVIEW_REQUIRED_NO_SEND'||c.task_id!==m.task_id||c.task_token!==m.task_token||
    c.plan_token!==m.plan_token||c.phase!==phase||c.profile_sha256!==profileHash(profile)||
    c.codex_thread_id!==b.codex_thread_id||norm(c.workspace)!==norm(e.workspace)||
    ev.conversation_id!==conversationId||ev.generation_id!==generationId||!validModel(ev.model)||
    b.phase!==phase||b.expected_model!==PENDING||b.first_hook_pending!==true||
    b.first_hook_profile_sha256!==profileHash(profile)||b.task_token!==m.task_token||
    b.task_id!==m.task_id||b.plan_token!==m.plan_token||norm(b.expected_workspace)!==norm(e.workspace)||
    (b.conversation_id&&b.conversation_id!==conversationId))fail('FIRST_HOOK_REVIEW_BINDING_MISMATCH');
 const envFile=path.join(root,'envelopes',m.task_token+'.json'),dispatch=json(path.join(root,'dispatches',m.task_token+'.json'));
 const envHash=sha(read(envFile));
 if(dispatch.status!=='SUBMITTED'||dispatch.task_id!==m.task_id||dispatch.task_token!==m.task_token||
    dispatch.envelope_sha256!==envHash||sha(JSON.stringify(e,null,2)+'\n')!==envHash)
  fail('FIRST_HOOK_DISPATCH_MISMATCH');
 let picker,started,sourceHash;
 if(phase==='PlanReady'){
  const journal=json(dispatch.transport_journal);
  if(journal.state!=='CONFIRMED'||journal.task_token!==m.task_token||journal.task_id!==m.task_id||
     journal.requested_mode!=='Plan'||journal.verified_mode!=='Plan'||
     journal.prompt_hash!==crypto.createHash('sha256').update(e.prompt).digest('hex')||
     journal.workspace_sha256!==crypto.createHash('sha256').update(norm(e.workspace)).digest('hex'))
   fail('FIRST_HOOK_JOURNAL_MISMATCH');
  picker=journal.first_hook_picker_proof;started=journal.submit_intent_at;sourceHash=sha(read(dispatch.transport_journal));
 }else{
  const inv=json(path.join(root,'state','cursor-build-invocations',m.task_token+'.json'));
  if(inv.task_id!==m.task_id||inv.task_token!==m.task_token||inv.plan_token!==m.plan_token||
     inv.conversation_id!==conversationId||!['BUILD_CLICK_SUBMITTED','BUILD_CLICK_SUBMITTED_NO_RETRY'].includes(inv.status)||
     norm(inv.workspace)!==norm(e.workspace)||inv.expected_model!==PENDING||
     inv.first_hook_profile_sha256!==profileHash(profile)||inv.plan_generation_id!==b.build_armed_from_generation||
     inv.plan_sha256!==b.build_plan_sha256||!inv.plan_sha256||
     sha(read(inv.plan_file,200000))!==inv.plan_sha256)fail('FIRST_HOOK_BUILD_INTENT_MISMATCH');
  picker=inv.first_hook_picker_proof;started=inv.created_at;sourceHash=sha(JSON.stringify(inv));
 }
 const familyMatches=matchesProfileFamily(profile,ev.model);
 if(!familyMatches&&!inspectOnly)fail('FIRST_HOOK_MODEL_FAMILY_OR_EFFORT_MISMATCH');
 const wanted=pickerProof(profile,{...picker,verified:true},picker?.observed_at);
 if(!picker||!Number.isFinite(Date.parse(picker.observed_at))||picker.source!==wanted.source||picker.profile_sha256!==wanted.profile_sha256||
    !Number.isFinite(Date.parse(started))||Date.parse(picker.observed_at)>Date.parse(started)||
    (ev.timestamp&&Date.parse(ev.timestamp)<Date.parse(started)))fail('FIRST_HOOK_PICKER_EVIDENCE_MISMATCH');
 const dir=path.join(traceRoot,path.win32.basename(e.workspace),conversationId);
 const responses=rows(path.join(dir,'responses.jsonl')).filter(r=>r.conversation_id===conversationId&&r.generation_id===generationId);
 if(responses.length!==1||responses[0].model!==ev.model||responses[0].hook_event_name!=='afterAgentResponse'||
    typeof responses[0].transcript_path!=='string')fail('FIRST_HOOK_RESPONSE_NOT_UNIQUE');
 if(c.provenance&&(c.provenance.source!=='RECORDED_CURSOR_RESPONSE_PROJECTION'||
    c.provenance.response_sha256!==sha(JSON.stringify(responses[0]))))fail('FIRST_HOOK_SOURCE_CHANGED');
 const responseTime=Date.parse(responses[0].timestamp||''),observedTime=Date.parse(c.observed_at||'');
 if(!Number.isFinite(responseTime)||!Number.isFinite(observedTime)||responseTime<Date.parse(started)||
    responseTime>observedTime+60000||(ev.timestamp&&ev.timestamp!==responses[0].timestamp))
  fail('FIRST_HOOK_RESPONSE_TIME_MISMATCH');
 const tx=responses[0].transcript_path;
 if(path.win32.basename(tx).toLowerCase()!==conversationId.toLowerCase()+'.jsonl'||
    path.win32.basename(path.win32.dirname(tx)).toLowerCase()!==conversationId.toLowerCase())
  fail('FIRST_HOOK_TRANSCRIPT_IDENTITY_MISMATCH');
 let planEvidence=null;
 if(phase==='PlanReady'){
  let candidates=[];
  for(const name of fs.readdirSync(b.plans_directory).filter(n=>n.endsWith('.plan.md'))){
   const f=path.join(b.plans_directory,name),st=fs.lstatSync(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size>200000||st.mtimeMs<Date.parse(started)||st.mtimeMs>responseTime+60000)continue;
   const body=read(f,200000);
   if(body.includes(m.task_id)&&body.includes(m.task_token)&&body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token)candidates.push(f);
  }
  const selected=require('./plan-artifact-proof.js').selectPlanArtifact(candidates,tx,m.task_token);
  if(!selected)fail('FIRST_HOOK_PLAN_ARTIFACT_NOT_UNIQUE');
  planEvidence=sha(read(selected,200000));
 }
 const textOf=r=>Array.isArray(r.message?.content)?r.message.content.filter(x=>x.type==='text').map(x=>x.text).join(''):'';
 const candidateDir=path.dirname(candidateFile(root,m.task_token,phase,conversationId,generationId));
 const siblings=fs.readdirSync(candidateDir).filter(n=>n.startsWith(m.task_token+'.'+phase+'.')&&n.endsWith('.json'));
 if(siblings.length>32)fail('FIRST_HOOK_CANDIDATE_LIMIT');
 for(const name of siblings){
  const other=json(path.join(candidateDir,name));
  if(other.event?.conversation_id===conversationId&&other.event?.generation_id===generationId)continue;
  if(other.task_id!==m.task_id||other.task_token!==m.task_token||other.phase!==phase)continue;
  const oc=other.event?.conversation_id,og=other.event?.generation_id;
  if(!UUID.test(oc||'')||!UUID.test(og||''))fail('FIRST_HOOK_CANDIDATE_AMBIGUOUS');
  const rr=rows(path.join(traceRoot,path.win32.basename(e.workspace),oc,'responses.jsonl'))
   .filter(r=>r.conversation_id===oc&&r.generation_id===og);
  if(rr.length!==1||typeof rr[0].transcript_path!=='string')fail('FIRST_HOOK_CANDIDATE_AMBIGUOUS');
  const ot=rr[0].transcript_path;
  if(path.win32.basename(ot).toLowerCase()!==oc.toLowerCase()+'.jsonl'||
     path.win32.basename(path.win32.dirname(ot)).toLowerCase()!==oc.toLowerCase())fail('FIRST_HOOK_CANDIDATE_AMBIGUOUS');
  if(rows(ot).some(r=>r.role==='user'&&exactPrompt(textOf(r),e.prompt)))fail('FIRST_HOOK_MULTIPLE_TASK_EVENTS');
 }
 const transcript=rows(tx);
 const prompts=transcript.map((r,i)=>r.role==='user'&&exactPrompt(textOf(r),e.prompt)?i:-1).filter(i=>i>=0);
 if(prompts.length!==1)fail('FIRST_HOOK_PROMPT_NOT_UNIQUE');
 if(phase==='PlanReady'){
  const following=transcript.slice(prompts[0]+1),nextUser=following.findIndex(r=>r.role==='user');
  const segment=nextUser<0?following:following.slice(0,nextUser);
  const ends=segment.filter(r=>r.type==='turn_ended');
  if(responses[0].text!==''||ends.length!==1||ends[0].status!=='success')fail('FIRST_HOOK_PLAN_TERMINAL_NOT_UNIQUE');
 }else{
  const response=responses[0],matches=transcript.map((r,i)=>r.role==='assistant'&&textOf(r)===response.text?i:-1).filter(i=>i>=0);
  if(typeof response.text!=='string'||!response.text||matches.length!==1||matches[0]<=prompts[0])fail('FIRST_HOOK_BUILD_RESPONSE_NOT_UNIQUE');
  const boundary=transcript.slice(matches[0]+1).find(r=>r.type==='turn_ended'||r.role==='user'||r.role==='assistant');
  if(boundary?.type!=='turn_ended'||boundary.status!=='success')fail('FIRST_HOOK_BUILD_TERMINAL_NOT_PROVEN');
 }
 return {profile,picker,familyMatches,model:ev.model,candidate:c,evidence_sha256:sha(JSON.stringify({
  candidate_sha256:sha(JSON.stringify(c)),envelope_sha256:envHash,source_sha256:sourceHash,
  response_sha256:sha(JSON.stringify(responses[0])),transcript_sha256:sha(read(tx)),
  picker_sha256:sha(JSON.stringify(picker)),plan_sha256:planEvidence}))};
}
module.exports={PENDING,profileHash,approvedModel,pickerProof,verifyApprovedPicker,capture,reviewEvidence,once,file,candidateFile,mappingFile,sha,validModel,matchesProfileFamily,matchesInvocationModel};
