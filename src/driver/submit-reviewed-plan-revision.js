'use strict';
// One authorized revision of an existing reviewed Plan. Never creates a chat.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {DATA_ROOT:root}=require('../core/paths');
const {readTaskBinding}=require('../core/cursor-wake-binding-store');
const {reviewedPlan,unboundTypoPlanForRevision,unboundMissingTaskIdPlanForRevision}=require('../core/reviewed-plan-evidence');
const pool=require('../core/worker-pool-store');
const {acquireAdmission}=require('../core/runtime-quiescence');
const {acquireSharedCursorLock}=require('../core/cursor-shared-lock');
const {PrimaryCursorCDPDriver}=require('./cursor-primary-cdp-driver');
const {driverOptionsFor}=require('./cursor-primary-task-runner');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const check=(v,c)=>{if(!v)throw Error(c)};
const norm=x=>path.resolve(x||'').toLowerCase();
function bytes(file,max=200000){
 const s=fs.lstatSync(file);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=max,'REVISION_FILE_INVALID');
 return fs.readFileSync(file);
}
const json=f=>JSON.parse(bytes(f,4*1024*1024));
function once(file,data){
 const fd=fs.openSync(file,'wx');
 try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
const record=(f,o)=>once(f,JSON.stringify(o,null,2)+'\n');
function revisionPrompt(marker,token,taskId,planToken,request){
 check(/^PLAN_REVISION_REQUEST_[0-9a-f-]{36}$/i.test(marker)&&UUID.test(marker.slice(22))&&
  /^[A-Z0-9_]{12,110}$/.test(token)&&/^[A-Z0-9_]{12,110}$/.test(planToken)&&
  typeof request==='string'&&request.trim().length>=20&&request.length<=8000&&
  !/PLAN_REVISION_REQUEST_[0-9a-f-]{36}/i.test(request),'REVISION_REQUEST_INVALID');
 return marker+'\nTASK_TOKEN: '+token+'\nTASK_ID: '+taskId+'\n'+
  'Revise only the existing Plan in this conversation. Remain in Plan mode. Do not Build or edit the workspace.\n'+
  'Preserve the original task. End the revised Plan with this exact line:\nPLAN_TOKEN: '+planToken+'\n'+request.trim();
}
// A committed reviewed Plan can retain a pending dispatch conversation.
// reviewedPlan has already verified its task, model, artifact and commit identity.
function revisionPlanMatchesBinding(proof,binding,originalSha){
 return UUID.test(proof?.conversation_id||'')&&proof.plan_sha256===originalSha&&
  (binding.conversation_id===null||binding.conversation_id===proof.conversation_id);
}
function verifiedRevisionTarget(options,lease){
 const target=options?.target;
 check(target&&options.windowId&&options.cdpPageId&&target.identity_observed===true&&
  (target.executor||'cursor')==='cursor'&&target.worker_id===lease?.worker_id&&
  norm(target.workspace_path)===norm(lease?.workspace_path),'REVISION_TARGET_UNPROVEN');
 for(const k of ['window_id','cdp_page_id','browser_key','target_key']){
  const observed={window_id:options.windowId,cdp_page_id:options.cdpPageId,
   browser_key:options.browserKey,target_key:options.targetKey}[k];
  check(typeof lease?.[k]==='string'&&lease[k].length>0&&lease[k]===observed&&
   target[k]===observed,'REVISION_LEASE_TARGET_MISMATCH');
 }
 check(Number.isInteger(target.owner_pid)&&target.owner_pid>0&&target.process_started_at,
  'REVISION_PHYSICAL_IDENTITY_UNPROVEN');
 return target;
}
function prove(token,originalSha,{unboundTypo=false,unboundMissingTaskId=false}={}){
 check(!(unboundTypo&&unboundMissingTaskId),'REVISION_ORIGIN_CONFLICT');
 check(/^[A-Z0-9_]{12,110}$/.test(token||'')&&/^[A-F0-9]{64}$/.test(originalSha||''),'REVISION_ID_INVALID');
 const file=(dir)=>path.join(root,dir,token+'.json');
 const e=json(file('tasks')),m=json(file('dispatch-plans')),binding=readTaskBinding(root,token);
 check(e.task_token===token&&m.task_token===token&&m.task_id===e.task_id&&e.mode==='Plan'&&
  e.mutation==='READ_ONLY'&&binding?.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),'REVISION_BINDING_INVALID');
 const recoveryDir=path.join(root,'recovery-evidence');
 check(!fs.existsSync(path.join(recoveryDir,token+'.plan-revision-intent.json'))&&
  !fs.existsSync(path.join(recoveryDir,token+'.plan-revision-result.json')),'REVISION_ALREADY_CLAIMED_NO_RETRY');
 const profile=e.phase_model_profiles?.plan||e.model_profile;
 const expectedModel=binding.plan_expected_model||binding.expected_model;
 const proof=unboundTypo
  ?unboundTypoPlanForRevision({root,m,e,binding,expectedModel,originalSha})
  :unboundMissingTaskId
  ?unboundMissingTaskIdPlanForRevision({root,m,e,binding,expectedModel,originalSha})
  :reviewedPlan({root,m,e,binding,expectedModel,expectedDecision:'NEEDS_FOLLOWUP'});
 check(revisionPlanMatchesBinding(proof,binding,originalSha),
  'REVISION_PLAN_ID_MISMATCH');
 const leases=pool.readLeases(root).filter(l=>l.task_token===token||norm(l.workspace_path)===norm(e.workspace));
 const locks=pool.readWorkspaceLocks(root).filter(l=>l.task_token===token||norm(l.workspace_path)===norm(e.workspace));
 check(leases.length===1&&locks.length===1&&leases[0].state==='ACTIVE'&&leases[0].task_token===token&&
  leases[0].task_id===e.task_id&&locks[0].task_token===token&&locks[0].worker_id===leases[0].worker_id&&
  locks[0].lease_epoch===leases[0].lease_epoch,'REVISION_SLOT_NOT_EXCLUSIVE');
 return {e,m,binding,profile,proof,lease:leases[0]};
}
async function submitRevision(token,originalSha,reviewId,requestFile,confirmed,{unboundTypo=false,unboundMissingTaskId=false}={}){
 check(confirmed===true&&UUID.test(reviewId||''),'REVISION_REVIEW_REQUIRED');
 check(!(unboundTypo&&unboundMissingTaskId),'REVISION_ORIGIN_CONFLICT');
 const request=bytes(requestFile,8000).toString('utf8');
 const admission=acquireAdmission(root,'submit-reviewed-plan-revision');
 let lock,driver,created=false,attempted=false,resultFile,base;
 try{
  let p=prove(token,originalSha,{unboundTypo,unboundMissingTaskId});
  const options=driverOptionsFor(root,{...p.e,worker_id:p.lease.worker_id},{pendingObservation:true,modelProfile:p.profile});
  const physical=verifiedRevisionTarget(options,p.lease);
  lock=await acquireSharedCursorLock(root,token,{browserKey:options.browserKey});
  p=prove(token,originalSha,{unboundTypo,unboundMissingTaskId});
  driver=new PrimaryCursorCDPDriver(options);
  // The registered-target verifier independently observed this physical identity.
  // Subsequent guards check continuity of that same HWND, process and CDP page.
  driver.boundPhysical={handle:physical.window_id,page:physical.cdp_page_id,pid:physical.owner_pid,
   started:physical.process_started_at};
  driver.boundChat=p.proof.conversation_id;
  const before=driver.osGuard();
  const verify=async(full=true)=>{
   const ids=await driver.selectedChatIds();
   check(ids.length===1&&ids[0]===p.proof.conversation_id&&await driver.readMode()==='Plan',
    'REVISION_SELECTED_CHAT_OR_MODE_CHANGED');
   if(full)await driver.verifyTaskModel();else await driver.guardModel();
  };
  await verify();
  const obs=await driver.observeInteraction({conversationId:p.proof.conversation_id});
  check(obs.status==='NO_NATIVE_INTERACTION_OBSERVED'&&obs.assistant_busy===false&&
   (await driver.readPrompt()).trim()==='','REVISION_COMPOSER_NOT_IDLE');
  const marker='PLAN_REVISION_REQUEST_'+crypto.randomUUID();
  const prompt=revisionPrompt(marker,token,p.e.task_id,p.m.plan_token,request);
  const dir=path.join(root,'recovery-evidence');
  fs.mkdirSync(dir,{recursive:true});
  const intentFile=path.join(dir,token+'.plan-revision-intent.json');
  resultFile=path.join(dir,token+'.plan-revision-result.json');
  check(!fs.existsSync(intentFile)&&!fs.existsSync(resultFile),'REVISION_ALREADY_CLAIMED_NO_RETRY');
  const original=bytes(p.proof.plan_file);
  check(sha(original)===originalSha,'REVISION_ORIGINAL_CHANGED');
  const backup=path.join(dir,token+'.original-plan-'+originalSha+'.md');
  if(fs.existsSync(backup))check(sha(bytes(backup))===originalSha,'REVISION_BACKUP_CONFLICT');
  else once(backup,original);
  base={schema_version:1,task_token:token,task_id:p.e.task_id,conversation_id:p.proof.conversation_id,
   marker,plan_sha256:originalSha,prompt_sha256:sha(prompt),review_id:reviewId,
   created_at:new Date().toISOString(),no_retry:true,
   ...(unboundTypo?{
    origin_kind:'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO',
    original_collection_absent:true,original_collection_sha256:null,
    original_accepted:false,original_token_verified:false,
    original_generation_id:p.proof.generation_id,
    original_handoff_sha256:p.proof.handoff_sha256,
    original_response_sha256:p.proof.response_sha256,
    original_transcript_path:p.proof.transcript_path,
    original_transcript_sha256:p.proof.transcript_sha256,
    original_plan_path:p.proof.plan_file,
    original_plan_typo_token:p.proof.typo_token,
    original_plan_typo_edit_kind:p.proof.edit_kind,
    original_plan_typo_edit_index:p.proof.edit_index
   }:unboundMissingTaskId?{
    origin_kind:'UNBOUND_MISSING_TASK_ID',
    original_collection_absent:true,original_collection_sha256:null,
    original_accepted:false,original_token_verified:true,original_task_id_verified:false,
    original_generation_id:p.proof.generation_id,
    original_handoff_sha256:p.proof.handoff_sha256,
    original_response_sha256:p.proof.response_sha256,
    original_transcript_path:p.proof.transcript_path,
    original_transcript_sha256:p.proof.transcript_sha256,
    original_plan_path:p.proof.plan_file,
    original_claim_sha256:p.proof.original_claim_sha256
   }:{})};
  record(intentFile,base);created=true;
  await driver.writePrompt(prompt);
  await verify(false);
  check(await driver.readPrompt()===prompt,'REVISION_DRAFT_CHANGED_NO_SEND');
  const current=driver.osGuard();
  check(before.main_is_foreground===current.main_is_foreground&&before.main_minimized===current.main_minimized,
   'REVISION_FOCUS_CHANGED_NO_SEND');
  attempted=true;
  await driver.submit(p.e);
  const page=await driver.getPage(),deadline=Date.now()+8000;
  let rendered=false;
  do{
   const ack=await page.evaluate(marker=>{
    const editors=[...document.querySelectorAll('.aislash-editor-input')];
    const nodes=[...document.querySelectorAll('body *')].filter(x=>x.children.length===0&&
     !x.closest('.aislash-editor-input,script,style,nav')&&String(x.innerText||x.textContent||'').includes(marker));
    return {empty:editors.length===1&&!(editors[0].innerText||'').trim(),count:nodes.length};
   },marker);
   if(ack.empty&&ack.count===1){rendered=true;break}
   await new Promise(r=>setTimeout(r,250));
  }while(Date.now()<deadline);
  record(resultFile,{...base,send_attempted:true,confirmation:rendered?'REVISION_MARKER_RENDERED':'UNKNOWN_NO_RETRY',
   completed_at:new Date().toISOString()});
  return {ok:rendered,task_token:token,marker,confirmation:rendered?'REVISION_MARKER_RENDERED':'UNKNOWN_NO_RETRY',no_retry:true};
 }catch(error){
  if(created&&!fs.existsSync(resultFile)){
   try{record(resultFile,{...base,send_attempted:attempted?null:false,confirmation:'UNKNOWN_NO_RETRY',
    error:String(error.message||error).slice(0,160),completed_at:new Date().toISOString()})}catch{}
  }
  throw error;
 }finally{
  try{await driver?.close()}finally{try{await lock?.release()}finally{admission.release()}}
 }
}
if(require.main===module){
 const args=process.argv.slice(2);
 Promise.resolve().then(()=>{
  if(args.length===5&&args[4]==='CONTROLLER_CONFIRMED'){
   const [token,sha256,reviewId,requestFile]=args;
   return submitRevision(token,sha256,reviewId,requestFile,true);
  }
  if(args.length===6&&args[4]==='UNBOUND_SINGLE_CHAR_TYPO'&&args[5]==='CONTROLLER_CONFIRMED'){
   const [token,sha256,reviewId,requestFile]=args;
   return submitRevision(token,sha256,reviewId,requestFile,true,{unboundTypo:true});
  }
  if(args.length===6&&args[4]==='UNBOUND_MISSING_TASK_ID'&&args[5]==='CONTROLLER_CONFIRMED'){
   const [token,sha256,reviewId,requestFile]=args;
   return submitRevision(token,sha256,reviewId,requestFile,true,{unboundMissingTaskId:true});
  }
  throw Error('USAGE: node submit-reviewed-plan-revision.js TOKEN ORIGINAL_SHA REVIEW_TURN_ID REQUEST_FILE [UNBOUND_SINGLE_CHAR_TYPO|UNBOUND_MISSING_TASK_ID] CONTROLLER_CONFIRMED');
 }).then(result=>{console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1})
  .catch(error=>{console.error(JSON.stringify({ok:false,error:String(error.message||error),no_retry:true}));process.exitCode=1});
}
module.exports={revisionPrompt,revisionPlanMatchesBinding,verifiedRevisionTarget,prove,submitRevision};
