'use strict';
/**
 * Focus-free Cursor dispatch contract and crash-safe state machine.
 *
 * This is a transport-independent core. A real Cursor driver must separately
 * prove its no-focus behavior before enablement. No CLI, UIA SetFocus, SendKeys,
 * global clipboard, window activation or Browser profile copying here.
 *
 * A partial UI mutation is ambiguous: NEVER automatically replay this token.
 */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {acquireSharedCursorLock}=require('../core/cursor-shared-lock.js');
const firstHook=require('../core/first-hook-profile.js');
const normalize=s=>String(s||'').replace(/\s+/g,'');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const tokenRe=/^[A-Za-z0-9_.:-]{8,}$/;
const fields=['schema_version','task_id','task_token','workspace','mode','chat','mutation',
 'subagent_policy','handoff_policy','prompt'];
const allowedModes=new Set(['Agent','Ask','Plan','Debug']);
const NETWORK_CODES=new Set(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH',
 'EAI_AGAIN','ECONNABORTED','ERR_NETWORK','ERR_CONNECTION_CLOSED','ERR_CONNECTION_RESET']);
function classifyDispatchFailure(error,stage){
 const message=String(error?.message||error||'Unknown dispatch failure');
 const supplied=String(error?.code||'').toUpperCase();
 const embedded=message.match(/\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ECONNABORTED|ERR_NETWORK|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET)\b/i)?.[1]?.toUpperCase();
 const networkCode=NETWORK_CODES.has(supplied)?supplied:NETWORK_CODES.has(embedded)?embedded:null;
 const code=networkCode||(/^[A-Z][A-Z0-9_.-]{2,79}$/.test(supplied)?supplied:
  (message.match(/^([A-Z][A-Z0-9_.-]{2,79})(?::|$)/)?.[1]||'DISPATCH_FAILED'));
 const safeMessage=message.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g,'[REDACTED_TOKEN]')
  .replace(/\b[A-Z]:\\[^\r\n]*/gi,'[PATH]').replace(/\s+/g,' ').slice(0,400);
 return {failure_stage:String(stage||'UNKNOWN').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)||'UNKNOWN',
  failure_category:networkCode?'NETWORK_TRANSPORT':'EXECUTION',failure_code:code,
  exception_name:String(error?.name||'Error').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48),
  failure_message:safeMessage};
}
function validateEnvelope(e){
 const issues=[];
 if(!e||typeof e!=='object'||Array.isArray(e))return ['INVALID_ENVELOPE'];
 for(const f of fields)if(e[f]===undefined||e[f]===null)issues.push('MISSING_'+f.toUpperCase());
 if(e.schema_version!==1)issues.push('INVALID_SCHEMA_VERSION');
 if(typeof e.task_id!=='string'||!e.task_id.trim())issues.push('INVALID_TASK_ID');
 if(typeof e.task_token!=='string'||!tokenRe.test(e.task_token))issues.push('INVALID_TASK_TOKEN');
 if(typeof e.workspace!=='string'||!path.win32.isAbsolute(e.workspace)&&!path.isAbsolute(e.workspace))
   issues.push('INVALID_WORKSPACE');
 if(!allowedModes.has(e.mode))issues.push('UNSUPPORTED_MODE');
 if(e.mode!=='Agent'&&e.mutation!=='READ_ONLY')issues.push('NATIVE_MODE_REQUIRES_READ_ONLY');
 if(e.chat!=='NEW')issues.push('REQUIRES_NEW_TOP_LEVEL_CHAT');
 if(!['READ_ONLY','ALLOW'].includes(e.mutation))issues.push('INVALID_MUTATION');
 if(e.subagent_policy!=='DENY_INTERNAL')issues.push('SUBAGENTS_FORBIDDEN');
 if(e.handoff_policy!=='HISTORICAL_BY_TASK_TOKEN')issues.push('HANDOFF_POLICY_INVALID');
 if(typeof e.prompt!=='string'||!e.prompt.trim()||
    typeof e.task_token!=='string'||!e.prompt.includes(e.task_token))
   issues.push('PROMPT_TASK_TOKEN_MISSING');
 return [...new Set(issues)];
}
function atomicJson(file,obj){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.'+process.pid+'.'+crypto.randomBytes(4).toString('hex')+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n','utf8');
 // Windows may transiently deny replacement while another process has the
 // destination open without FILE_SHARE_DELETE. Retry boundedly, but never
 // fall back to copy-overwrite: the journal update must remain atomic.
 let lastError;
 for(let attempt=0;attempt<6;attempt++){
  try{fs.renameSync(tmp,file);return}
  catch(err){
   if(!['EPERM','EACCES','EBUSY'].includes(err.code))throw err;
   lastError=err;
   if(attempt<5)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50*(attempt+1));
  }
 }
 // Preserve the complete temp file as recovery evidence if the target remains locked.
 throw lastError;
}
function read(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function preflightDiagnostic(report,error=null){
 const diagnostic={};
 for(const [key,type] of Object.entries({
  no_focus_capability:'boolean',workspace_matches:'number',editor_count:'number',
  input_empty:'boolean',new_agent_invokable:'boolean',mode_dropdown_invokable:'boolean',
  assistant_busy:'boolean',main_minimized:'boolean',main_is_foreground:'boolean',
  validation_error_count:'number'
 })){
  if(report&&typeof report[key]===type)diagnostic[key]=report[key];
 }
 if(error){
  const code=typeof error.code==='string'&&/^[A-Z0-9_.-]{1,100}$/.test(error.code)?error.code:null;
  const message=String(error.message||'');
  diagnostic.inspection_error_code=code||(/^[A-Z0-9_.-]{1,120}$/.test(message)?message:'CLIENT_INSPECTION_FAILED');
  diagnostic.exception_name=typeof error.name==='string'&&/^[A-Za-z0-9_.-]{1,80}$/.test(error.name)?error.name:'Error';
 }
 return diagnostic;
}
function failedPreflight(code,report,error=null){
 return {ok:false,code,stage:'CLIENT_PREFLIGHT',first_manual_breakpoint:code,
  manual_handoff_required:true,no_retry:true,diagnostic:preflightDiagnostic(report,error)};
}
function preflightFailureReceipt(preflight){
 const code=String(preflight?.code||'CLIENT_PREFLIGHT_FAILED').replace(/[^A-Za-z0-9_.-]/g,'_').slice(0,120);
 return {ok:false,code:'PRIMARY_CLIENT_PREFLIGHT_REFUSED_'+code,
  stage:preflight?.stage||'CLIENT_PREFLIGHT',
  first_manual_breakpoint:preflight?.first_manual_breakpoint||code,
  manual_handoff_required:preflight?.manual_handoff_required===true,
  diagnostic:preflight?.diagnostic||{},no_auto_retry:true};
}
function requireReady(report){
 if(!report||report.no_focus_capability!==true)throw Error('NO_FOCUS_TRANSPORT_UNPROVEN');
 if(report.workspace_matches!==1)throw Error('WORKSPACE_WINDOW_NOT_UNIQUE');
 if(report.editor_count!==1||report.input_empty!==true)throw Error('COMPOSER_NOT_UNIQUELY_EMPTY');
 if(report.new_agent_invokable!==true||report.mode_dropdown_invokable!==true)
   throw Error('NEW_CHAT_OR_MODE_UNAVAILABLE');
 if(report.assistant_busy===true)throw Error('CURSOR_AGENT_BUSY');
}
class OneShotDispatcher{
 constructor({root,driver,transport='CURSOR_FOCUS_FREE_EXPERIMENT'}){
  if(!root||!driver)throw Error('ROOT_AND_DRIVER_REQUIRED');
  this.root=root;this.driver=driver;this.transport=String(transport);
 }
 journalFile(token){
  if(!tokenRe.test(token))throw Error('INVALID_TASK_TOKEN');
  return path.join(this.root,'state','cursor-focus-free',token.replace(/:/g,'_')+'.json');
 }
 async verifyNetworkRecovery(e){
  const issues=validateEnvelope(e);
  if(issues.length)return {ok:false,code:'INVALID_ENVELOPE',no_retry:true};
  const file=this.journalFile(e.task_token),prior=read(file);
  if(!prior)return {ok:false,code:'NO_PRIOR_DISPATCH_JOURNAL',no_retry:true};
  if(!['AMBIGUOUS_NO_RETRY','PAUSED_NO_RETRY'].includes(prior.state)||
     prior.failure_category!=='NETWORK_TRANSPORT'||prior.no_retry===false)
   return {ok:false,code:'NO_MATCHING_NETWORK_FAILURE',no_retry:true};
  if(prior.transport!==this.transport)
   return {ok:false,code:prior.transport?'RECOVERY_FAILURE_CHANNEL_MISMATCH':'RECOVERY_FAILURE_CHANNEL_UNKNOWN',
    failure_channel:prior.transport||'UNKNOWN',probe_channel:this.transport,task_outcome:'UNKNOWN',no_retry:true};
  const workspaceHash=sha(path.resolve(e.workspace).toLowerCase());
  if(prior.task_id!==e.task_id||prior.requested_mode!==e.mode||prior.prompt_hash!==sha(e.prompt)||
     prior.workspace_sha256!==workspaceHash)
   return {ok:false,code:'RECOVERY_TASK_IDENTITY_MISMATCH',no_retry:true};
  if(prior.network_recovery_event_id)
   return {ok:true,code:'NETWORK_RECOVERY_ALREADY_RECORDED',event_id:prior.network_recovery_event_id,
    task_outcome:'UNKNOWN',no_retry:true};
  let report;
  try{report=await this.driver.inspect(e.workspace)}
  catch(error){return {ok:false,code:'RECOVERY_CHANNEL_PROBE_FAILED',
   failure:classifyDispatchFailure(error,'NETWORK_RECOVERY_PROBE'),task_outcome:'UNKNOWN',no_retry:true}}
  if(report?.no_focus_capability!==true||report?.workspace_matches!==1)
   return {ok:false,code:'RECOVERY_CHANNEL_IDENTITY_UNVERIFIED',task_outcome:'UNKNOWN',no_retry:true};
  let observedAt=new Date().toISOString();
  const eventId=sha(e.task_token+'|'+prior.updated_at+'|'+workspaceHash+'|'+this.transport).slice(0,24);
  const eventFile=path.join(this.root,'events','network-recovery',eventId+'.json');
  const event={schema_version:1,event_id:eventId,event_type:'TASK_NETWORK_CHANNEL_RECOVERED',
   task_id:e.task_id,task_token:e.task_token,observed_at:observedAt,
   failure_channel:prior.transport,probe_channel:this.transport,failure_at:prior.updated_at||null,
   failure_stage:prior.failure_stage,failure_code:prior.failure_code,
   workspace_sha256:workspaceHash,channel_identity:'EXACT_WORKSPACE_MATCH',
   task_outcome:'UNKNOWN',delivery_state:'UNKNOWN_NO_RETRY'};
  if(fs.existsSync(eventFile)){
   const existing=read(eventFile);
   if(!existing||existing.event_id!==eventId||existing.task_token!==e.task_token||
      existing.workspace_sha256!==workspaceHash)
    return {ok:false,code:'RECOVERY_EVENT_COLLISION',task_outcome:'UNKNOWN',no_retry:true};
   observedAt=existing.observed_at||observedAt;
  }else atomicJson(eventFile,event);
  const updated={...prior,network_recovery_event_id:eventId,network_recovered_at:observedAt,
   network_recovery_channel:this.transport,network_recovery_workspace_sha256:workspaceHash,
   task_outcome:'UNKNOWN',no_retry:true};
  atomicJson(file,updated);
  return {ok:true,code:'NETWORK_CHANNEL_RECOVERED_TASK_STILL_UNKNOWN',event_id:eventId,
   event_file:eventFile,task_outcome:'UNKNOWN',no_retry:true};
 }
 async preflight(e){
  const errors=validateEnvelope(e);
  if(errors.length)return failedPreflight('INVALID_ENVELOPE',{validation_error_count:errors.length});
  if(!fs.existsSync(e.workspace))return failedPreflight('WORKSPACE_NOT_FOUND');
  const journal=this.journalFile(e.task_token);
  if(fs.existsSync(journal))return failedPreflight('TOKEN_ALREADY_ATTEMPTED_NO_RETRY',{prior_state:read(journal)?.state});
  let report;
  try{report=await this.driver.inspect(e.workspace)}
  catch(error){return failedPreflight('CLIENT_INSPECTION_FAILED',null,error)}
  try{requireReady(report)}catch(err){return failedPreflight(err.message,report)}
  return {ok:true,code:'READY_FOR_FOCUS_FREE_DISPATCH',mode:e.mode,
    token:e.task_token,prompt_hash:sha(e.prompt),report};
 }
 async dispatch(e){
  const check=await this.preflight(e);
  if(!check.ok)return check;
  const file=this.journalFile(e.task_token);
  // The original dispatch.ps1 holds the SAME dispatch-ui.lock with FileShare.None.
  // A Windows FileStream lease is released by the OS on process crash.
  let sharedLock;
  try{sharedLock=await acquireSharedCursorLock(this.root,e.task_token,
   {waitMs:800,browserKey:this.driver.browserKey||null})}
  catch{return {ok:false,code:'CURSOR_DISPATCH_LOCKED'}}
  // Recheck after entering the *shared* lock: the UI may have changed while waiting.
  try{requireReady(await this.driver.inspect(e.workspace))}
  catch(err){await sharedLock.release();return {ok:false,code:'LOCKED_PREFLIGHT_'+String(err.message||err)}}
  const uuidRe=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const promptSha=sha(e.prompt);
  const progress={schema_version:1,task_token:e.task_token,task_id:e.task_id,
   requested_mode:e.mode,prompt_hash:promptSha,draft_sha256:null,draft_written:false,
   send_attempted:false,independent_receipt:false,delivery_outcome:'NOT_SENT',
   user_draft_protected:true,composer_matches_machine_draft:null,draft_cleanup:null,
   ...(uuidRe.test(e.conversation_id||'')?{conversation_id:e.conversation_id.toLowerCase()}:{}),
   ...(uuidRe.test(e.generation_id||'')?{generation_id:e.generation_id.toLowerCase()}:{}),
   transport:this.transport,
   workspace_sha256:sha(path.resolve(e.workspace).toLowerCase()),
   state:'PREPARE_INTENT',started_at:new Date().toISOString()};
  // Intent written before *any* UI mutation. A crash is never auto-replayed.
  try{
   fs.mkdirSync(path.dirname(file),{recursive:true});
   const fd=fs.openSync(file,'wx');fs.closeSync(fd);
  }catch(err){await sharedLock.release();return {ok:false,code:'TOKEN_ALREADY_ATTEMPTED_NO_RETRY'}}
  const persist=(state,fields={})=>{
   Object.assign(progress,fields,{state,updated_at:new Date().toISOString()});
   atomicJson(file,progress);
  };
  try{
   persist('NEW_CHAT_INTENT');
   const created=await this.driver.newChat(e);
   if(created?.created!==true||created?.unique!==true)throw Error('NEW_CHAT_NOT_UNIQUELY_PROVEN');
   persist('NEW_CHAT_VERIFIED');
   persist('MODE_CHANGE_INTENT');
   await this.driver.selectMode(e.mode);
   if(await this.driver.readMode()!==e.mode)throw Error('MODE_VERIFY_FAILED');
   persist('MODE_VERIFIED',{verified_mode:e.mode});
   if(e.first_hook_observation?.includes('PlanReady')){
    if(typeof this.driver.verifyTaskModel!=='function')throw Error('FIRST_HOOK_PICKER_UNSUPPORTED');
    const picker=firstHook.verifyApprovedPicker(this.root,e.model_profile,
     firstHook.pickerProof(e.model_profile,await this.driver.verifyTaskModel()));
    persist('MODE_VERIFIED',{first_hook_picker_proof:picker});
   }
   persist('COMPOSER_WRITE_INTENT',{send_attempted:false,delivery_outcome:'NOT_SENT',draft_written:null,draft_sha256:promptSha});
   await this.driver.writePrompt(e.prompt);
   persist('COMPOSER_WRITE_INTENT',{send_attempted:false,delivery_outcome:'NOT_SENT',draft_written:true,draft_sha256:promptSha});
   const actual=await this.driver.readPrompt();
   if(normalize(actual)!==normalize(e.prompt)){
    progress.composer_matches_machine_draft=false;
    progress.draft_cleanup='NOT_EXACT_DRAFT_PRESERVED';
    progress.user_draft_protected=true;
    throw Error('PROMPT_VERIFY_FAILED');
   }
   persist('PREPARED',{prepared_at:new Date().toISOString(),send_attempted:false,delivery_outcome:'NOT_SENT',
    draft_written:true,draft_sha256:promptSha,composer_matches_machine_draft:true,user_draft_protected:true});
   const state=await this.driver.inspect(e.workspace);
   if(state?.no_focus_capability!==true||state?.assistant_busy===true)
     throw Error('PRE_SUBMIT_GUARD_FAILED');
   if(normalize(await this.driver.readPrompt())!==normalize(e.prompt)){
    progress.composer_matches_machine_draft=false;
    progress.draft_cleanup='NOT_EXACT_DRAFT_PRESERVED';
    progress.user_draft_protected=true;
    throw Error('PRE_SUBMIT_EDITOR_CHANGED');
   }
   // Durable intent precedes the *only* submit call, even if the UI times out.
   persist('SUBMITTING',{submit_intent_at:new Date().toISOString(),send_attempted:true,
    independent_receipt:false,delivery_outcome:'UNKNOWN'});
   await this.driver.submit(e);
   // The UI composer is free once click completed; waiting for the model/Handoff
   // must not serialize unrelated Cursor top-level Agent conversations.
   await sharedLock.release();sharedLock=null;
   const proof=await this.driver.confirm(e.task_token);
   if(proof?.new_chat!==true||
      (proof?.unique_visible_token!==true&&proof?.verified_handoff!==true&&
       proof?.verified_submission_transcript!==true))
     throw Error('SUBMISSION_NOT_PROVEN');
   const confirmation=proof?.verified_handoff===true?'EXACT_RESPONSE_AND_HISTORICAL_HANDOFF':
     proof?.verified_submission_transcript===true?'CURSOR_USER_TRANSCRIPT_CONFIRMED':'UNIQUE_CHAT_TOKEN_VISIBLE';
   persist('CONFIRMED',{confirmed_at:new Date().toISOString(),confirmation,
     send_attempted:true,independent_receipt:true,delivery_outcome:'CONFIRMED',
     evidence:proof?.evidence||null});
   return {ok:true,code:'CONFIRMED',task_token:e.task_token,journal:file};
  }catch(err){
   const former=progress.state;
   const state=former==='SUBMITTING'?'AMBIGUOUS_NO_RETRY':'PAUSED_NO_RETRY';
   persist(state,{failed_from:former,no_retry:true,
    send_attempted:former==='SUBMITTING',
    independent_receipt:false,
    delivery_outcome:former==='SUBMITTING'?'UNKNOWN':'NOT_SENT',
    ...classifyDispatchFailure(err,former)});
   return {ok:false,code:state,reason:progress.failure_code,task_token:e.task_token,journal:file};
  }finally{
   // Both dispatchers release the same native Windows file-share lease.
   if(sharedLock)await sharedLock.release();
  }
 }
}
module.exports={OneShotDispatcher,validateEnvelope,requireReady,preflightDiagnostic,preflightFailureReceipt,
 normalize,sha,atomicJson,read,classifyDispatchFailure};
