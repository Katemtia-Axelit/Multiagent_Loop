'use strict';

// Task-scoped adapter from Cursor's project afterAgentResponse hook to the
// existing one-shot Codex UIA receiver. The receiver remains responsible for
// proving Plan/Build completion from task-bound artifacts and traces.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const {DATA_ROOT,CODE_ROOT,TRACE_ROOT,PROJECTS_ROOT}=require('../core/paths.js');
const runtimeQuiescence=require('../core/runtime-quiescence.js');
const firstHook=require('../core/first-hook-profile.js');
const {readActiveBinding,readTaskBinding}=require('../core/cursor-wake-binding-store.js');
const poolStore=require('../core/worker-pool-store.js');
const continuationContract=require('../core/wake-continuation-contract.js');
const isolatedBinding=require('../core/isolated-hook-binding.js');

const TOKEN=/^[A-Z0-9_]{12,110}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHASES=new Set(['PlanReady','BuildComplete','BuildAnomaly']);

function normalizeWorkspace(value){
  if(typeof value!=='string'||!value.trim())return '';
  let normalized=value.trim().replace(/^\/([a-z]):\//i,'$1:/').replace(/\//g,'\\');
  try{return path.resolve(normalized).replace(/[\\/]+$/,'').toLowerCase()}catch{return ''}
}
function safeToken(value){return typeof value==='string'&&TOKEN.test(value)}
function bindingPath(root){return path.join(root,'state','cursor-wake-binding.json')}
function claimKey(binding,event){
  return crypto.createHash('sha256').update([
    binding.task_token,binding.phase,event.conversation_id,event.generation_id
  ].join('\n')).digest('hex');
}
function traceRootForWorkspace(workspace,traceRoot=TRACE_ROOT){
  const project=path.win32.basename(String(workspace||'').replace(/[\\/]+$/,''));
  if(!project||project==='.'||project==='..')throw Error('TRACE_PROJECT_BINDING_INVALID');
  return path.join(traceRoot,project);
}
function writeExclusive(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const fd=fs.openSync(file,'wx');
  try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n','utf8')}finally{fs.closeSync(fd)}
}
const MAX_REJECTION_RECORDS=32;
function eventFingerprint(binding,event){
  const roots=Array.isArray(event.workspace_roots)?event.workspace_roots.slice(0,8).map(x=>
    crypto.createHash('sha256').update(String(x).slice(0,2048)).digest('hex')):[];
  const safe=[binding.task_token,binding.phase,event.hook_event_name||null,event.conversation_id||null,
    event.generation_id||null,event.model||null,roots];
  return crypto.createHash('sha256').update(JSON.stringify(safe)).digest('hex');
}
function boundedText(value,max=80){return typeof value==='string'?value.slice(0,max).replace(/[\u0000-\u001f\u007f]/g,' '):null}
function recordRejectedOutcome(root,binding,event,checked,now=()=>new Date()){
  const dir=path.join(root,'state','cursor-wake-event-rejections');
  fs.mkdirSync(dir,{recursive:true});
  const prefix=binding.task_token+'.'+binding.phase+'.';
  const fingerprint=eventFingerprint(binding,event);
  const file=path.join(dir,prefix+fingerprint+'.json');
  const lock=path.join(dir,prefix+'audit.lock');
  let fd;
  try{fd=fs.openSync(lock,'wx')}catch(error){
    if(error.code==='EEXIST')return {recorded:false,status:'REJECTION_AUDIT_BUSY_NO_SEND'};
    throw error;
  }
  try{
    if(fs.existsSync(file))return {recorded:true,duplicate:true,file};
    const names=fs.readdirSync(dir).filter(n=>n.startsWith(prefix)&&n.endsWith('.json')&&!n.endsWith('.overflow.json'));
    if(names.length>=MAX_REJECTION_RECORDS){
      const overflow=path.join(dir,prefix+'overflow.json');
      if(!fs.existsSync(overflow))writeExclusive(overflow,{schema_version:1,task_id:binding.task_id,
        task_token:binding.task_token,phase:binding.phase,outcome:'UNKNOWN',reason_code:'REJECTION_AUDIT_CAP_REACHED',
        observed_at:now().toISOString(),no_retry:true});
      return {recorded:false,status:'REJECTION_AUDIT_CAP_REACHED_NO_SEND'};
    }
    const record={schema_version:1,record_kind:'REJECTED_INPUT',task_id:binding.task_id,task_token:binding.task_token,phase:binding.phase,
      outcome:'EXPLICIT_REJECTION',reason_code:checked.status,model_match:event.model===binding.expected_model,
      workspace_match:Array.isArray(event.workspace_roots)&&event.workspace_roots.length===1&&
        normalizeWorkspace(event.workspace_roots[0])===normalizeWorkspace(binding.expected_workspace),
      conversation_match:binding.conversation_id?event.conversation_id===binding.conversation_id:null,
      conversation_hash:UUID.test(event.conversation_id||'')?crypto.createHash('sha256').update(event.conversation_id).digest('hex'):null,
      generation_hash:UUID.test(event.generation_id||'')?crypto.createHash('sha256').update(event.generation_id).digest('hex'):null,
      event_fingerprint:fingerprint,observed_at:now().toISOString(),no_retry:true};
    try{writeExclusive(file,record);return {recorded:true,duplicate:false,file}}
    catch(error){if(error.code==='EEXIST')return {recorded:true,duplicate:true,file};throw error;}
  }finally{
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
const MAX_UNBOUND_HOOK_RECORDS=64;
function recordUnboundHookEntry(root,event,now=()=>new Date(),reason='NO_ACTIVE_WAKE_BINDING',binding=null){
  const dir=path.join(root,'state','cursor-wake-event-rejections');
  fs.mkdirSync(dir,{recursive:true});
  const hash=value=>crypto.createHash('sha256').update(String(value).slice(0,2048)).digest('hex');
  const workspaceHashes=Array.isArray(event.workspace_roots)?event.workspace_roots.slice(0,8).map(hash):[];
  const safe={reason,event_name:event.hook_event_name==='afterAgentResponse'?'afterAgentResponse':null,
    conversation_hash:typeof event.conversation_id==='string'?hash(event.conversation_id):null,
    generation_hash:typeof event.generation_id==='string'?hash(event.generation_id):null,
    model_hash:typeof event.model==='string'?hash(event.model):null,workspace_hashes:workspaceHashes};
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(safe)).digest('hex');
  const file=path.join(dir,'unbound.'+fingerprint+'.json');
  const lock=path.join(dir,'unbound.audit.lock');
  let fd;
  try{fd=fs.openSync(lock,'wx')}catch(error){
    if(error.code==='EEXIST')return {recorded:false,status:'UNBOUND_EVENT_AUDIT_BUSY_NO_SEND'};
    throw error;
  }
  try{
    if(fs.existsSync(file))return {recorded:true,duplicate:true,file};
    const names=fs.readdirSync(dir).filter(n=>n.startsWith('unbound.')&&n.endsWith('.json'));
    if(names.length>=MAX_UNBOUND_HOOK_RECORDS){
      const overflow=path.join(dir,'unbound.overflow.json');
      if(!fs.existsSync(overflow))writeExclusive(overflow,{schema_version:1,outcome:'UNKNOWN',
        reason_code:'UNBOUND_EVENT_AUDIT_CAP_REACHED',observed_at:now().toISOString(),no_retry:true});
      return {recorded:false,status:'UNBOUND_EVENT_AUDIT_CAP_REACHED_NO_SEND'};
    }
    const workspaceMatch=binding?Array.isArray(event.workspace_roots)&&event.workspace_roots.length===1&&normalizeWorkspace(event.workspace_roots[0])===normalizeWorkspace(binding.expected_workspace):null;
    const record={schema_version:1,record_kind:'HOOK_ENTRY',outcome:'UNKNOWN',reason_code:reason,binding_present:Boolean(binding),
      binding_phase:binding?.phase||null,model_match:binding?event.model===binding.expected_model:null,
      workspace_match:workspaceMatch,...safe,event_fingerprint:fingerprint,observed_at:now().toISOString(),no_retry:true};
    try{writeExclusive(file,record);return {recorded:true,duplicate:false,file}}
    catch(error){if(error.code==='EEXIST')return {recorded:true,duplicate:true,file};throw error;}
  }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
}
function inspectPhaseOutcome(root,token,phase){
  if(!safeToken(token)||!PHASES.has(phase))return {status:'UNKNOWN',reason_code:'QUERY_INVALID'};
  const prefix=token+'.'+phase+'.',dir=path.join(root,'state','cursor-wake-event-rejections');
  let names=[];try{names=fs.readdirSync(dir).filter(n=>n.startsWith(prefix)&&n.endsWith('.json'))}
  catch(error){if(error.code!=='ENOENT')return {status:'UNKNOWN',reason_code:'OUTCOME_READ_FAILED'};}
  if(fs.existsSync(path.join(dir,prefix+'audit.lock')))return {status:'UNKNOWN',reason_code:'REJECTION_AUDIT_BUSY'};
  if(names.includes(prefix+'overflow.json'))return {status:'UNKNOWN',reason_code:'REJECTION_AUDIT_CAP_REACHED'};
  const rejections=[];try{for(const name of names){const x=readJson(path.join(dir,name));if(x.task_token!==token||x.phase!==phase||x.outcome!=='EXPLICIT_REJECTION'||typeof x.reason_code!=='string')return {status:'UNKNOWN',reason_code:'OUTCOME_RECORD_INVALID'};rejections.push(x);}}
  catch{return {status:'UNKNOWN',reason_code:'OUTCOME_RECORD_INVALID'};}
  const claimDir=path.join(root,'state','cursor-wake-event-claims');let matched=false,unconfirmed=false;
  try{for(const name of fs.readdirSync(claimDir).filter(n=>n.endsWith('.json'))){
    const x=readJson(path.join(claimDir,name));
    if(x.task_token!==token||x.phase!==phase)continue;
    if(x.status!=='WAKE_CONFIRMED'){unconfirmed=true;continue;}
    const b=x.binding,e=x.event;
    const bindingValid=b&&b.state==='ARMED'&&b.no_retry===true&&b.task_id===x.task_id&&
      b.task_token===token&&b.phase===phase&&typeof b.expected_workspace==='string'&&
      typeof b.expected_model==='string'&&UUID.test(b.codex_thread_id||'');
    const eventValid=bindingValid&&e&&validate(e,b).status==='MATCHED_EVENT'&&
      x.conversation_id===e.conversation_id&&x.generation_id===e.generation_id&&
      x.model===e.model&&x.workspace===b.expected_workspace&&
      name===claimKey(b,e)+'.json';
    const receiptValid=x.no_retry===true&&x.receiver_status==='UIA_WAKE_CONFIRMED'&&
      x.receiver_ok===true&&x.receiver_exit_code===0;
    if(!eventValid||!receiptValid)return {status:'UNKNOWN',reason_code:'WAKE_CLAIM_IDENTITY_INVALID'};
    matched=true;
  }}
  catch(error){if(error.code!=='ENOENT')return {status:'UNKNOWN',reason_code:'CLAIM_READ_FAILED'};}
  if(fs.existsSync(path.join(dir,prefix+'audit.lock')))return {status:'UNKNOWN',reason_code:'REJECTION_AUDIT_BUSY'};
  if(matched)return {status:'MATCHED',rejection_count:rejections.length,reason_codes:[...new Set(rejections.map(x=>x.reason_code))]};
  if(unconfirmed)return {status:'UNKNOWN',reason_code:'MATCHED_EVENT_WAKE_UNCONFIRMED'};
  if(rejections.length)return {status:'EXPLICIT_REJECTION',rejection_count:rejections.length,reason_codes:[...new Set(rejections.map(x=>x.reason_code))]};
  return {status:'NO_EVENT_OBSERVED',certainty:'NOT_PROOF_OF_ABSENCE',rejection_count:0};
}
function updateJson(file,value){
  const tmp=file+'.'+process.pid+'.'+crypto.randomBytes(5).toString('hex')+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n','utf8');
  fs.renameSync(tmp,file);
}
function parseEvent(raw){
  const value=typeof raw==='string'?JSON.parse(raw):raw;
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('HOOK_EVENT_INVALID');
  return value;
}
function loadBindingForEvent(root,event,options={}){
  if(!fs.existsSync(poolStore.configPath(root))){
    if(options.isolatedArgs||options.isolated===true)return {binding:null,pool_isolated:true,ambiguous:false};
    return {binding:loadBinding(root),pool_isolated:false};
  }
  const leases=poolStore.readLeases(root);
  const workspace=normalizeWorkspace(event?.workspace_roots?.length===1?event.workspace_roots[0]:'');
  const candidates=leases.filter(l=>(['RESERVED','ACTIVE'].includes(l.state)||
    l.state==='UNKNOWN'&&l.no_retry===true&&l.unknown_reason_code==='BUILD_CLICK_UNCERTAIN')&&
    normalizeWorkspace(l.workspace_path)===workspace&&
    ['browser_key','target_key','window_id','cdp_page_id'].every(f=>!event[f]||!l[f]||event[f]===l[f])&&
    (!event.conversation_id||!l.conversation_id||l.conversation_id===event.conversation_id));
  if(candidates.length!==1)return {binding:null,pool_isolated:true,ambiguous:candidates.length>1};
  const lease=candidates[0];
  for(const field of ['browser_key','target_key','window_id','cdp_page_id']){
   if(event[field]&&lease[field]&&event[field]!==lease[field])
    return {binding:null,pool_isolated:true,ambiguous:false,identity_mismatch:true};
  }
  const source=readTaskBinding(root,lease.task_token);
  // An uncertain click never reopens a slot or authorizes a retry. Only an
  // independently proven terminal generation can resolve its hook target.
  if(lease.state==='UNKNOWN'){
   try{
    const intent=readJson(path.join(root,'state','cursor-build-invocations',lease.task_token+'.json'));
    if(source?.phase!=='BuildComplete'||source.state!=='ARMED'||source.no_retry!==true||
       source.task_id!==lease.task_id||source.conversation_id!==event.conversation_id||
       source.expected_model!==event.model||intent?.identity_sha256!==lease.identity_sha256||
       intent.worker_id!==lease.worker_id||intent.controller_id!==lease.controller_id)
      return {binding:null,pool_isolated:true};
    const {proof}=require('../core/reviewed-build-evidence.js').observedBuildDeviationEvidence(root,source,
      {traceRoot:options.traceRoot,projectsRoot:options.projectsRoot});
    if(proof.kind!=='OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY'||proof.generation_id!==event.generation_id)
      return {binding:null,pool_isolated:true};
   }catch{return {binding:null,pool_isolated:true}}
  }
  return {binding:source?.task_token===lease.task_token?{...source,expected_workspace:lease.workspace_path,
    expected_model:source.expected_model||null,plan_token:source.plan_token,
    codex_thread_id:source.codex_thread_id||lease.controller_id,
    codex_thread_title:source.codex_thread_title||lease.controller_id,
    plans_directory:source.plans_directory||'',no_retry:true,state:'ARMED'}:null,
    pool_isolated:true,lease};
}
function loadBinding(root){
  const value=readActiveBinding(root);
  if(!value)return null;
  if(value.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&value.no_retry===true)return null;
  if(!value||value.schema_version!==1||value.state!=='ARMED'||value.no_retry!==true||
      typeof value.task_id!=='string'||!safeToken(value.task_token)||
      !safeToken(value.plan_token)||value.plan_token===value.task_token||
      !PHASES.has(value.phase)||typeof value.expected_workspace!=='string'||
      typeof value.expected_model!=='string'||!value.expected_model.trim()||
      !UUID.test(value.codex_thread_id||'')||typeof value.codex_thread_title!=='string'||
      !value.codex_thread_title.trim()||typeof value.plans_directory!=='string'||
      !value.plans_directory.trim())throw Error('WAKE_BINDING_CONTRACT_INVALID');
  if(value.codex_wake_receipt_only!==undefined&&typeof value.codex_wake_receipt_only!=='boolean')
    throw Error('WAKE_BINDING_RECEIPT_ONLY_INVALID');
  if(value.conversation_id!=null&&!UUID.test(value.conversation_id))throw Error('WAKE_BINDING_CONVERSATION_INVALID');
  return value;
}
function validate(event,binding){
  if(event.hook_event_name!=='afterAgentResponse')return {status:'IGNORED_EVENT'};
  if(!UUID.test(event.conversation_id||'')||!UUID.test(event.generation_id||''))return {status:'INVALID_EVENT_IDENTITY'};
  if(typeof event.model!=='string'||event.model!==binding.expected_model)return {status:'EVENT_MODEL_MISMATCH'};
  if(!Array.isArray(event.workspace_roots)||event.workspace_roots.length!==1||
      normalizeWorkspace(event.workspace_roots[0])!==normalizeWorkspace(binding.expected_workspace))
    return {status:'EVENT_WORKSPACE_MISMATCH'};
  if(binding.conversation_id&&event.conversation_id!==binding.conversation_id)
    return {status:'EVENT_CONVERSATION_MISMATCH'};
  return {status:'MATCHED_EVENT'};
}
function wakerArgs(binding,event,script,traceRoot=TRACE_ROOT){
  const args=['-NoProfile','-ExecutionPolicy','Bypass','-File',script,
    '-TraceDirectory',traceRootForWorkspace(binding.expected_workspace,traceRoot),
    '-PlansDirectory',binding.plans_directory,
    '-ConversationId',event.conversation_id,'-ExpectedWorkspace',binding.expected_workspace,
    '-ExpectedModel',binding.expected_model,'-TaskId',binding.task_id,
    '-TaskToken',binding.task_token,'-PlanToken',binding.plan_token,
    '-Phase',binding.phase,'-CodexThreadId',binding.codex_thread_id,
    '-IdleWaitSeconds','600',
    '-CodexThreadTitle',binding.codex_thread_title,'-DiagnosticLog',
    '-ExpectedGenerationId',event.generation_id];
  if(binding.task_started_utc)args.push('-TaskStartedUtc',binding.task_started_utc);
  if(binding.codex_wake_receipt_only===true)args.push('-ReceiptOnly');
  return args;
}
function currentFileSha256(file){
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function sameClaimIdentity(claim,binding,event){
  const priorBinding=claim?.binding,priorEvent=claim?.event;
  return claim?.task_id===binding.task_id&&claim?.task_token===binding.task_token&&
    claim?.phase===binding.phase&&claim?.conversation_id===event.conversation_id&&
    claim?.generation_id===event.generation_id&&priorBinding?.task_id===binding.task_id&&
    priorBinding?.task_token===binding.task_token&&priorBinding?.phase===binding.phase&&
    priorBinding?.plan_token===binding.plan_token&&priorBinding?.expected_model===binding.expected_model&&
    normalizeWorkspace(priorBinding?.expected_workspace)===normalizeWorkspace(binding.expected_workspace)&&
    priorBinding?.codex_thread_id===binding.codex_thread_id&&
    priorBinding?.codex_thread_title===binding.codex_thread_title&&
    priorBinding?.plans_directory===binding.plans_directory&&
    priorBinding?.codex_wake_receipt_only===binding.codex_wake_receipt_only&&
    priorBinding?.task_started_utc===binding.task_started_utc&&
    priorBinding?.conversation_id===binding.conversation_id&&
    priorEvent?.hook_event_name===event.hook_event_name&&
    priorEvent?.conversation_id===event.conversation_id&&priorEvent?.generation_id===event.generation_id&&
    priorEvent?.model===event.model&&Array.isArray(priorEvent?.workspace_roots)&&
    priorEvent.workspace_roots.length===1&&
    normalizeWorkspace(priorEvent.workspace_roots[0])===normalizeWorkspace(binding.expected_workspace)&&
    (!claim?.isolated_callback||claim.isolated_callback.registration_sha256===binding?.preflight?.isolated_callback_registration_sha256);
}
function isProvenPlanMissingNoSend(claim,binding,event,waker){
  if(!sameClaimIdentity(claim,binding,event)||claim.no_retry!==true||
      claim.status!=='EXPECTED_GENERATION_PLAN_BINDING_MISSING'||
      claim.receiver_status!=='EXPECTED_GENERATION_PLAN_BINDING_MISSING'||
      claim.receiver_exit_code!==3||claim.receiver_ok!==false||claim.receiver_send_attempted!==false||
      claim.safe_no_send_retry_count!==0)return false;
  const stages=new Set(Array.isArray(claim.receiver_stages)?claim.receiver_stages:[]);
  if(!stages.has('expected_generation_found')||!stages.has('transcript_success_verified')||
      stages.has('uia_send_button_invoke_start')||stages.has('uia_send_button_invoke_returned')||
      stages.has('message_marker_readback_verified'))return false;
  const recordedSha=claim.receiver_failure_details?.component_sha256;
  if(typeof recordedSha!=='string'||! /^[a-f0-9]{64}$/i.test(recordedSha))return false;
  try{return currentFileSha256(waker)===recordedSha}catch{return false;}
}
function isProvenBusyTimeoutNoSend(claim,binding,event,waker){
  if(!sameClaimIdentity(claim,binding,event)||claim.no_retry!==true||
      claim.status!=='TARGET_BUSY_IDLE_TIMEOUT'||claim.receiver_status!=='TARGET_BUSY_IDLE_TIMEOUT'||
      claim.receiver_exit_code!==5||claim.receiver_ok!==false||claim.receiver_send_attempted!==false||
      claim.safe_no_send_retry_count!==0)return false;
  const stages=new Set(Array.isArray(claim.receiver_stages)?claim.receiver_stages:[]);
  if(!stages.has('expected_generation_found')||!stages.has('transcript_success_verified')||
      !stages.has('target_selection_readback_complete')||!stages.has('target_thread_busy_waiting')||
      stages.has('uia_send_button_invoke_start')||
      stages.has('uia_send_button_invoke_returned')||stages.has('message_marker_readback_verified'))return false;
  const recordedSha=claim.receiver_failure_details?.component_sha256;
  if(typeof recordedSha!=='string'||! /^[a-f0-9]{64}$/i.test(recordedSha))return false;
  try{return currentFileSha256(waker)===recordedSha}catch{return false;}
}
function provenNoSendRetryKind(claim,binding,event,waker){
  if(isProvenPlanMissingNoSend(claim,binding,event,waker))return 'PLAN_ARTIFACT_NOT_VISIBLE';
  if(isProvenBusyTimeoutNoSend(claim,binding,event,waker))return 'TARGET_BUSY_IDLE_TIMEOUT';
  return null;
}
function validateLatePlanEvidence(claim,waker,options={}){
  const executable=options.powerShellExe||'powershell.exe';
  let result;
  try{
    result=(options.validationSpawnSyncFn||options.spawnSyncFn||
      options.runClaimOptions?.spawnSyncFn||cp.spawnSync)(executable,
      [...wakerArgs(claim.binding,claim.event,waker,options.traceRoot),'-ValidateOnly'],{
        cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:30000,
        maxBuffer:2*1024*1024,env:process.env
      });
  }catch(error){
    return {status:'PLAN_VALIDATION_LAUNCH_FAILED_NO_SEND',error_code:
      String(error?.code||'LAUNCH_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'LAUNCH_FAILED'};
  }
  const lines=String(result.stdout||'').split(/\r?\n/).filter(Boolean);
  let receiver=null;
  for(let i=lines.length-1;i>=0;i--){try{receiver=JSON.parse(lines[i]);break}catch{}}
  if(result.status===0&&receiver?.code==='VALIDATED_NO_SEND'&&receiver?.ok===true&&
      receiver?.generation_id===claim.event.generation_id&&typeof receiver?.plan_file_name==='string'&&
      receiver.plan_file_name.trim())
    return {status:'PLAN_EVIDENCE_CONFIRMED_NO_SEND',plan_file_name:receiver.plan_file_name};
  if(result.status===3&&receiver?.code==='EXPECTED_GENERATION_PLAN_BINDING_MISSING')
    return {status:'PLAN_EVIDENCE_PENDING_NO_SEND'};
  return {status:'PLAN_VALIDATION_NOT_CONFIRMED_NO_SEND',receiver_code:
    typeof receiver?.code==='string'?receiver.code.slice(0,100):null,
    exit_code:typeof result.status==='number'?result.status:null};
}
function retryProvenNoSendClaim(claimFile,binding,event,options={}){
  const isIsolated=Boolean(options.isolatedArgs||options.isolated===true);
  const root=options.dataRoot||DATA_ROOT;
  const lockFile=claimFile+'.late-plan-retry.lock';
  let lockFd;
  try{lockFd=fs.openSync(lockFile,'wx')}catch(error){
    if(error.code==='EEXIST')return {status:'DUPLICATE_EVENT_RETRY_IN_PROGRESS_NO_SEND'};
    return {status:'DUPLICATE_EVENT_RETRY_LOCK_FAILED_NO_SEND'};
  }
  try{
    const previous=readJson(claimFile);
    const currentBinding=loadBinding(root);
    if(!currentBinding||validate(event,currentBinding).status!=='MATCHED_EVENT'||
        !sameClaimIdentity(previous,currentBinding,event))
      return {status:'DUPLICATE_EVENT_BINDING_CHANGED_NO_SEND',claim_file:claimFile};
    const waker=options.wakerPath||path.join(CODE_ROOT,'tools','probes','codex-uia-event-waker-once.ps1');
    const retryKind=provenNoSendRetryKind(previous,currentBinding,event,waker);
    if(!retryKind)
      return {status:'DUPLICATE_EVENT_NO_RETRY',claim_file:claimFile};
    const evidence=validateLatePlanEvidence(previous,waker,options);
    if(evidence.status!=='PLAN_EVIDENCE_CONFIRMED_NO_SEND')return {...evidence,claim_file:claimFile};
    let retrying=null;
    let transitionError=null;
    try{
      transitionError=runtimeQuiescence.withAdmission(root,'cursor-hook-late-plan-retry',()=>{
        const latest=readJson(claimFile);
        const latestBinding=loadBinding(root);
        if(!latestBinding||validate(event,latestBinding).status!=='MATCHED_EVENT'||
            !sameClaimIdentity(latest,latestBinding,event))
          return {status:'DUPLICATE_EVENT_BINDING_CHANGED_NO_SEND',claim_file:claimFile};
        if(!provenNoSendRetryKind(latest,latestBinding,event,waker))
          return {status:'DUPLICATE_EVENT_NO_RETRY',claim_file:claimFile};
        retrying={...latest,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',safe_no_send_retry_count:1,
          safe_no_send_retry_reason:retryKind,retry_started_at:new Date().toISOString(),
          late_plan_evidence:evidence,no_retry:true};
        try{updateJson(claimFile,retrying)}catch{
          return {status:'DUPLICATE_EVENT_RETRY_INTENT_WRITE_FAILED_NO_SEND',claim_file:claimFile};
        }
        return null;
      });
    }catch(error){
      return {status:error.message==='RUNTIME_QUIESCING_NO_SEND'?
        'RUNTIME_QUIESCING_NO_SEND':'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND',
        no_retry:true,claim_file:claimFile};
    }
    if(transitionError)return transitionError;
    let result;
    try{result=(options.runClaimFn||runClaim)(claimFile,{wakerPath:waker,dataRoot:root,
      enforceSendBoundary:true,
      ...(isIsolated?{
        isolatedArgs:options.isolatedArgs,
        consumerPath:options.consumerPath,
        installedAdapter:options.installedAdapter,
        trustedRepo:options.trustedRepo,
        verifyPinnedRuntimeFn:options.verifyPinnedRuntimeFn,
        productionRoot:options.productionRoot,
        requireHooksConfig:options.requireHooksConfig
      }:{}),traceRoot:options.traceRoot,
      ...(options.runClaimOptions||{})});}
    catch(error){
      result={...retrying,status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',
        receiver_error:String(error?.message||error).slice(0,250),completed_at:new Date().toISOString()};
      try{updateJson(claimFile,result)}catch{}
    }
    return {status:result.status,task_token:binding.task_token,phase:binding.phase,
      conversation_id:event.conversation_id,generation_id:event.generation_id,claim_file:claimFile,
      receiver_status:result.receiver_status||null,receiver_exit_code:result.receiver_exit_code??null,
      retry_kind:retryKind};
  }finally{
    fs.closeSync(lockFd);
    try{fs.unlinkSync(lockFile)}catch{}
  }
}
function reconcileLatePlanClaimsUnlocked(root=DATA_ROOT,options={}){
 const dir=path.join(root,"state","cursor-wake-event-claims");
 let names;
 try{names=fs.readdirSync(dir).filter(name=>name.endsWith(".json")).sort();}
 catch(error){if(error.code==="ENOENT")return {checked:0,eligible:0,plan_pending:0,
   wake_confirmed:0,validated_no_send:0,no_retry:0,unknown:0,reason_code:"NO_CLAIMS"};
   return {checked:0,eligible:0,plan_pending:0,wake_confirmed:0,validated_no_send:0,
     no_retry:0,unknown:1,reason_code:"CLAIM_SCAN_FAILED"};}
 const claims=[];
 for(const name of names){try{claims.push({name,claim:readJson(path.join(dir,name))})}catch{continue}}
 const tokens=[...new Set(claims.map(c=>c.claim?.task_token).filter(t=>typeof t==="string"&&/^[A-Z0-9_]{12,110}$/.test(t)))];
 if(!tokens.length)return {checked:0,eligible:0,plan_pending:0,wake_confirmed:0,validated_no_send:0,
   no_retry:0,unknown:0,reason_code:"NO_ACTIVE_PLAN_BINDING"};
 const bindings=[];
 for(const token of tokens){
  try{
   const binding=readTaskBinding(root,token);
   if(binding&&binding.phase==="PlanReady"&&binding.state==="ARMED")bindings.push(binding);
  }catch{}
 }
 if(!bindings.length){try{const b=loadBinding(root);if(b&&b.phase==="PlanReady"&&b.state==="ARMED")bindings.push(b)}catch{}}
 if(!bindings.length)return {checked:0,eligible:0,plan_pending:0,wake_confirmed:0,validated_no_send:0,
   no_retry:0,unknown:0,reason_code:"NO_ACTIVE_PLAN_BINDING"};
 const summary={checked:0,eligible:0,plan_pending:0,wake_confirmed:0,
   validated_no_send:0,busy_timeout_retry:0,no_retry:0,unknown:0,reason_code:null};
 for(const binding of bindings){
  for(const {name,claim} of claims){
    if(claim.task_token!==binding.task_token||claim.phase!=="PlanReady"||!claim.event)continue;
    summary.checked++;
    const event=claim.event;
    if(validate(event,binding).status!=="MATCHED_EVENT"||
        !provenNoSendRetryKind(claim,binding,event,
          options.wakerPath||path.join(CODE_ROOT,"tools","probes","codex-uia-event-waker-once.ps1")))continue;
    summary.eligible++;
    const outcome=retryProvenNoSendClaim(path.join(dir,name),binding,event,{...options,dataRoot:root});
    if(outcome.status==="PLAN_EVIDENCE_PENDING_NO_SEND")summary.plan_pending++;
    else if(outcome.status==="WAKE_CONFIRMED")summary.wake_confirmed++;
    else if(outcome.status==="VALIDATED_NO_SEND")summary.validated_no_send++;
    else if(outcome.status==="DUPLICATE_EVENT_RETRY_IN_PROGRESS_NO_SEND")summary.no_retry++;
    else summary.unknown++;
    summary.last_retry_status=String(outcome.status||"UNKNOWN").slice(0,80);
    if(outcome.retry_kind==="TARGET_BUSY_IDLE_TIMEOUT")summary.busy_timeout_retry++;
  }
 }
 return summary;
}
function reconcileLatePlanClaims(root=DATA_ROOT,options={}){
 try{runtimeQuiescence.withAdmission(root,'cursor-hook-late-plan-scan',()=>null);
  return reconcileLatePlanClaimsUnlocked(root,options);}
 catch(error){return {checked:0,eligible:0,plan_pending:0,wake_confirmed:0,validated_no_send:0,
  no_retry:0,unknown:1,reason_code:error.message==='RUNTIME_QUIESCING_NO_SEND'?
   'RUNTIME_QUIESCING_NO_SEND':'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND'};}
}
function readJson(file){
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('CLAIM_FILE_INVALID');
  return value;
}
function summarizeReceiverStages(stderr){
  const raw=String(stderr||'').split(/\r?\n/)
    .map(line=>line.match(/^UIA_WAKE_STAGE:([A-Za-z0-9_]+)$/)?.[1]).filter(Boolean);
  const counts=Object.create(null),ordered=[];
  for(const stage of raw){
    counts[stage]=(counts[stage]||0)+1;
    if(ordered.at(-1)!==stage)ordered.push(stage);
  }
  const stages=ordered.length<=80?ordered:[...ordered.slice(0,40),...ordered.slice(-40)];
  return {stages,counts:Object.fromEntries(Object.entries(counts).sort(([a],[b])=>a.localeCompare(b)))};
}
function summarizeReceiverDiagnostics(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const summary={};
  for(const key of ['title_matches','title_present','mode_matches','composer_unique','value_pattern_available']){
    if(typeof value[key]==='boolean')summary[key]=value[key];
  }
  for(const key of ['composer_visible','composer_enabled','composer_read_only']){
    if(typeof value[key]==='boolean')summary[key]=value[key];
  }
  if(Number.isInteger(value.composer_count)&&value.composer_count>=0)summary.composer_count=value.composer_count;
  if(Number.isInteger(value.composer_value_length)&&value.composer_value_length>=0)
    summary.composer_value_length=value.composer_value_length;
  for(const key of ['composer_value_read_state','composer_value_state'])
    if(['READABLE','READ_FAILED','EMPTY','WHITESPACE_ONLY','NONEMPTY'].includes(value[key]))summary[key]=value[key];
  const observedAt=typeof value.observed_at_utc==='string'&&Number.isFinite(Date.parse(value.observed_at_utc))?
    new Date(value.observed_at_utc).toISOString():null;
  if(observedAt)summary.observed_at_utc=observedAt;
  if(typeof value.composer_control_type==='string'&&/^[A-Za-z0-9_.]{1,80}$/.test(value.composer_control_type))
    summary.composer_control_type=value.composer_control_type;
  if(typeof value.expected_title==='string')summary.expected_title=value.expected_title.slice(0,180).replace(/[\u0000-\u001f\u007f]/g,' ');
  if(typeof value.observed_title==='string')summary.observed_title=value.observed_title.slice(0,180).replace(/[\u0000-\u001f\u007f]/g,' ');
  if(typeof value.observed_mode==='string')summary.observed_mode=value.observed_mode.slice(0,80).replace(/[\u0000-\u001f\u007f]/g,' ');
  return Object.keys(summary).length?summary:null;
}
const RECEIVER_FAILURE_TEXT_MAX=8192;
function redactFailureText(value){
  return String(value||'')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g,
      '[REDACTED_TOKEN]')
    .replace(/\b(api[_-]?key|password|secret|access[_-]?token)\b(\s*[:=]\s*)([^\s,;]+)/gi,
      '$1$2[REDACTED]')
    .slice(-RECEIVER_FAILURE_TEXT_MAX);
}
function receiverFailureDetails(claim,waker,receiver,result,launchError=null){
  const returnedError=receiver?.error;
  const errorObject=returnedError&&typeof returnedError==='object'&&!Array.isArray(returnedError)?returnedError:{};
  let componentSha256=null;
  try{componentSha256=crypto.createHash('sha256').update(fs.readFileSync(waker)).digest('hex')}catch{}
  const exitCode=typeof result?.status==='number'?result.status:null;
  const rawStderr=String(result?.stderr||'');
  const rawMessage=String(launchError?.message||
    (typeof returnedError==='string'?returnedError:errorObject.message)||receiver?.error_message||'');
  const rawStack=String(launchError?.stack||errorObject.stack||receiver?.stack||'');
  const stderr=redactFailureText(rawStderr);
  const message=redactFailureText(rawMessage);
  const stack=redactFailureText(rawStack);
  const code=String(launchError?.code||errorObject.code||receiver?.error_code||'').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80)||null;
  const name=String(launchError?.name||errorObject.name||receiver?.exception_name||'').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80)||null;
  const details={schema_version:1,task_id:claim.task_id||claim.binding?.task_id||null,
    task_token:claim.task_token||null,run_id:claim.run_id||claim.event?.run_id||null,
    phase:claim.phase||claim.binding?.phase||null,
    conversation_id:claim.event?.conversation_id||null,generation_id:claim.event?.generation_id||null,
    captured_at:new Date().toISOString(),component:'codex-uia-event-waker',
    component_sha256:componentSha256,node_version:process.version,
    receiver_code:typeof receiver?.code==='string'?receiver.code.slice(0,100):null,
    exit_code:exitCode,signal:typeof result?.signal==='string'?result.signal.slice(0,40):null,
    error_code:code,exception_name:name,message:message||null,stack:stack||null,
    stderr_excerpt:stderr||null,text_truncated:[rawMessage,rawStack,rawStderr]
      .some(x=>x.length>RECEIVER_FAILURE_TEXT_MAX)};
  return details;
}
function safeIsolatedErrorCode(error,fallback='ISOLATED_HOOK_IDENTITY_REJECTED_NO_SEND'){
  return String(error?.code||error?.message||fallback).replace(/[^A-Z0-9_]/gi,'').slice(0,64)||fallback;
}
function validateIsolatedConsumer(event,options={}){
  const iso=options.isolatedArgs;
  if(!iso||iso.mode!=='ISOLATED')throw Object.assign(new Error('ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND'),{code:'ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND',no_retry:true});
  const validated=isolatedBinding.validateIsolatedHookContext({
    dataRoot:iso.dataRoot,
    workspace:iso.workspace,
    taskToken:iso.taskToken,
    registrationSha256:iso.registrationSha256||null,
    event,
    consumerPath:options.consumerPath||__filename,
    installedAdapter:options.installedAdapter,
    trustedRepo:options.trustedRepo,
    verifyPinnedRuntimeFn:options.verifyPinnedRuntimeFn,
    productionRoot:options.productionRoot,
    requireHooksConfig:options.requireHooksConfig!==false
  });
  if(options.dataRoot&&isolatedBinding.normPlatformPath(options.dataRoot)!==isolatedBinding.normPlatformPath(validated.dataRoot)){
    throw Object.assign(new Error('ISOLATED_HOOK_DATA_ROOT_MISMATCH_NO_SEND'),{code:'ISOLATED_HOOK_DATA_ROOT_MISMATCH_NO_SEND',no_retry:true});
  }
  return validated;
}
function runClaim(claimFile,options={}){
  const claim=readJson(claimFile);
  if(claim.status!=='WAKE_RECEIVER_RUNNING_NO_RETRY'||claim.no_retry!==true||
      !claim.binding||!claim.event)throw Error('CLAIM_NOT_RUNNABLE_NO_RETRY');
  const isIsolatedClaim=Boolean(claim.isolated_callback||options.isolatedArgs||options.isolated===true);
  if(isIsolatedClaim){
    if(!options.dataRoot){
      const refused={...claim,status:'ISOLATED_HOOK_DATA_ROOT_REQUIRED_NO_SEND',
        receiver_status:'ISOLATED_HOOK_DATA_ROOT_REQUIRED_NO_SEND',
        receiver_exit_code:null,receiver_ok:false,receiver_send_attempted:false,
        receiver_send_method:null,completed_at:new Date().toISOString()};
      updateJson(claimFile,refused);
      return refused;
    }
    try{
      isolatedBinding.assertIsolatedHookDataRoot(options.dataRoot,{productionRoot:options.productionRoot});
    }catch(error){
      const code=safeIsolatedErrorCode(error,'ISOLATED_HOOK_DATA_ROOT_INVALID_NO_SEND');
      const refused={...claim,status:code,receiver_status:code,
        receiver_exit_code:null,receiver_ok:false,receiver_send_attempted:false,
        receiver_send_method:null,completed_at:new Date().toISOString()};
      updateJson(claimFile,refused);
      return refused;
    }
  }
  if((options.enforceSendBoundary===true&&options.dataRoot)||isIsolatedClaim){
    let boundaryFailure=null;
    try{
      boundaryFailure=runtimeQuiescence.withAdmission(options.dataRoot,'cursor-hook-send-boundary',()=>{
        try{require('../core/stopped-writer-recovery.js').assertTaskNotFenced(options.dataRoot,claim.task_token)}
        catch{return 'STOPPED_WRITER_FENCED_NO_RETRY'}
        if(isIsolatedClaim){
          const isoClaim=claim.isolated_callback;
          if(!isoClaim||!isoClaim.workspace||!isoClaim.task_token||!isoClaim.registration_sha256){
            return 'ISOLATED_HOOK_CLAIM_IDENTITY_INVALID_NO_SEND';
          }
          if(options.isolatedArgs){
            const argIso=options.isolatedArgs;
            if(argIso.mode!=='ISOLATED'||
               isolatedBinding.normPlatformPath(argIso.dataRoot)!==isolatedBinding.normPlatformPath(options.dataRoot)||
               isolatedBinding.normalizeWorkspace(argIso.workspace)!==isolatedBinding.normalizeWorkspace(isoClaim.workspace)||
               argIso.taskToken!==isoClaim.task_token||
               (argIso.registrationSha256&&argIso.registrationSha256!==isoClaim.registration_sha256)){
              return 'ISOLATED_HOOK_CLAIM_IDENTITY_MISMATCH_NO_SEND';
            }
          }
          let validated;
          try{
            validated=isolatedBinding.validateIsolatedHookContext({
              dataRoot:options.dataRoot,
              workspace:isoClaim.workspace,
              taskToken:isoClaim.task_token,
              registrationSha256:isoClaim.registration_sha256,
              event:claim.event,
              consumerPath:options.consumerPath||__filename,
              installedAdapter:options.installedAdapter,
              trustedRepo:options.trustedRepo,
              verifyPinnedRuntimeFn:options.verifyPinnedRuntimeFn,
              productionRoot:options.productionRoot,
              requireHooksConfig:options.requireHooksConfig!==false
            });
          }catch(error){
            return safeIsolatedErrorCode(error,'ISOLATED_HOOK_BOUNDARY_MISMATCH_NO_SEND');
          }
          if(validated.lease.lease_epoch!==isoClaim.lease_epoch||
             validated.registration.consumer_sha256!==isoClaim.consumer_sha256){
            return 'ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND';
          }
        }
        const selected=loadBindingForEvent(options.dataRoot,claim.event,options);
        const currentBinding=selected.binding;
        if(!currentBinding||validate(claim.event,currentBinding).status!=='MATCHED_EVENT'||
            !sameClaimIdentity(claim,currentBinding,claim.event))
          return 'CLAIM_BINDING_CHANGED_NO_SEND';
        return null;
      });
    }catch(error){
      boundaryFailure=error.message==='RUNTIME_QUIESCING_NO_SEND'?
        'RUNTIME_QUIESCING_NO_SEND':'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND';
    }
    if(boundaryFailure){
      const refused={...claim,status:boundaryFailure,receiver_status:boundaryFailure,
        receiver_exit_code:null,receiver_ok:false,receiver_send_attempted:false,
        receiver_send_method:null,completed_at:new Date().toISOString()};
      updateJson(claimFile,refused);
      return refused;
    }
  }
  const waker=options.wakerPath||path.join(CODE_ROOT,'tools','probes','codex-uia-event-waker-once.ps1');
  const executable=options.powerShellExe||'powershell.exe';
  const childEnv=options.dataRoot?{...process.env,CONTROLLER_LOOP_ROOT:options.dataRoot}:process.env;
  let result;
  try{
    result=(options.spawnSyncFn||cp.spawnSync)(executable,
      wakerArgs(claim.binding,claim.event,waker,options.traceRoot),{
        cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:720000,
        maxBuffer:2*1024*1024,env:childEnv
      });
  }catch(error){
    const failed={...claim,status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',
      receiver_error:String(error?.message||error).slice(0,250),
      completed_at:new Date().toISOString()};
    try{failed.receiver_failure_details=receiverFailureDetails(claim,waker,null,null,error)}
    catch{failed.receiver_failure_detail_state='CAPTURE_FAILED'}
    updateJson(claimFile,failed);
    return failed;
  }
  const lines=String(result.stdout||'').split(/\r?\n/).filter(Boolean);
  let receiver=null;
  for(let i=lines.length-1;i>=0;i--){try{receiver=JSON.parse(lines[i]);break}catch{}}
  let status='RECEIVER_EXITED_NO_RETRY';
  if(result.status===0&&receiver?.code==='UIA_WAKE_CONFIRMED'&&receiver?.ok===true)status='WAKE_CONFIRMED';
  else if(result.status===0&&receiver?.code==='VALIDATED_NO_SEND'&&receiver?.ok===true)status='VALIDATED_NO_SEND';
  else if(receiver?.code)status=String(receiver.code).slice(0,100);
  const stageSummary=summarizeReceiverStages(result.stderr);
  const completed={...claim,status,receiver_exit_code:typeof result.status==='number'?result.status:null,
    receiver_status:receiver?.code||null,receiver_ok:receiver?.ok===true,
    receiver_send_method:receiver?.send_method==='UIA_INVOKE_NO_FOCUS'?receiver.send_method:null,
    receiver_focus_was_changed:typeof receiver?.focus_was_changed==='boolean'?receiver.focus_was_changed:null,
    receiver_composer_empty_after_send:typeof receiver?.composer_empty_after_send==='boolean'?
      receiver.composer_empty_after_send:null,
    receiver_machine_message_length:Number.isInteger(receiver?.machine_message_length)&&
      receiver.machine_message_length>=0?receiver.machine_message_length:null,
    receiver_machine_message_sha256:typeof receiver?.machine_message_sha256==='string'&&
      /^[a-f0-9]{64}$/i.test(receiver.machine_message_sha256)?receiver.machine_message_sha256.toUpperCase():null,
    receiver_current_composer_matches_machine_message:
      typeof receiver?.current_composer_matches_machine_message==='boolean'?
        receiver.current_composer_matches_machine_message:null,
    receiver_composer_matched_machine_message_before_cleanup:
      typeof receiver?.composer_matched_machine_message_before_cleanup==='boolean'?
        receiver.composer_matched_machine_message_before_cleanup:null,
    receiver_draft_cleanup:['NOT_EXACT_DRAFT_PRESERVED','CLEARED','CLEAR_READBACK_FAILED','CLEAR_FAILED'].includes(
      receiver?.draft_cleanup)?receiver.draft_cleanup:null,
    receiver_stages:stageSummary.stages,receiver_stage_counts:stageSummary.counts,
     receiver_diagnostics:summarizeReceiverDiagnostics(receiver?.diagnostics),
    receiver_error:result.error?String(result.error.message||result.error).slice(0,250):null,
    completed_at:new Date().toISOString()};
  const stageSet=new Set(stageSummary.stages);
  const sendStarted=stageSet.has('uia_send_button_invoke_start')||
    stageSet.has('uia_send_button_invoke_returned')||stageSet.has('message_marker_readback_verified');
  const explicitBusyNoSend=status==='TARGET_BUSY_IDLE_TIMEOUT'&&result.status===5&&
    receiver?.code==='TARGET_BUSY_IDLE_TIMEOUT'&&receiver?.ok===false&&receiver?.send_attempted===false&&
    stageSet.has('target_thread_busy_waiting')&&!sendStarted;
  const explicitComposerNoSend=status==='COMPOSER_NOT_EMPTY'&&result.status===4&&
    receiver?.code==='COMPOSER_NOT_EMPTY'&&receiver?.ok===false&&
    stageSet.has('post_idle_composer_pattern_verified')&&!sendStarted&&receiver?.send_attempted!==true;
  const explicitDraftMismatchNoSend=status==='DRAFT_READBACK_MISMATCH_NO_SEND'&&result.status===4&&
    receiver?.code==='DRAFT_READBACK_MISMATCH_NO_SEND'&&receiver?.ok===false&&
    receiver?.send_attempted!==true&&stageSet.has('draft_written')&&
    !stageSet.has('draft_readback_verified')&&!sendStarted;
  const explicitInvokeUnavailableNoSend=status==='SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND'&&result.status===4&&receiver?.code==='SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND'&&receiver?.ok===false&&receiver?.send_attempted===false&&!sendStarted&&typeof receiver?.machine_message_sha256==='string'&&/^[a-f0-9]{64}$/i.test(receiver.machine_message_sha256);
  completed.receiver_send_attempted=explicitBusyNoSend||explicitComposerNoSend||explicitDraftMismatchNoSend||explicitInvokeUnavailableNoSend?false:
    (receiver?.send_attempted===true||sendStarted)?true:status==='EXPECTED_GENERATION_PLAN_BINDING_MISSING'&&
    result.status===3&&receiver?.code==='EXPECTED_GENERATION_PLAN_BINDING_MISSING'&&receiver?.ok===false&&
    stageSet.has('expected_generation_found')&&stageSet.has('transcript_success_verified')&&
    !sendStarted?false:null;
  if(receiver?.send_attempted===true)completed.receiver_send_attempted=true;
  if(!['WAKE_CONFIRMED','VALIDATED_NO_SEND'].includes(status)){
    try{completed.receiver_failure_details=receiverFailureDetails(claim,waker,receiver,result)}
    catch{completed.receiver_failure_detail_state='CAPTURE_FAILED'}
  }
  updateJson(claimFile,completed);
  if(!['WAKE_CONFIRMED','VALIDATED_NO_SEND','WAKE_RECEIVER_RUNNING_NO_RETRY'].includes(status)&&
      options.escalateWakeFailure!==false){
    try{
      const escalation=(options.escalateWakeFailure||require('../dispatcher/wake-failure-escalation.js').escalateWakeFailure)(
        completed,claimFile,{dataRoot:options.dataRoot, ...(options.escalationOptions||{})});
      completed.dispatcher_escalation={attempted:true,code:String(escalation?.code||'ESCALATION_RESULT_UNKNOWN').slice(0,100),
        event_message_id:typeof escalation?.event_message_id==='string'?escalation.event_message_id:null,
        system_event_message_id:typeof escalation?.system_event_message_id==='string'?escalation.system_event_message_id:null,
        comment_id:Number.isSafeInteger(escalation?.comment_id)?escalation.comment_id:null,
        recipient_received:false,recipient_processed:false};
    }catch(error){
      completed.dispatcher_escalation={attempted:true,code:'ESCALATION_THROWN_NO_RETRY',
        error_code:String(error?.code||'ESCALATION_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80),
        recipient_received:false,recipient_processed:false};
    }
    updateJson(claimFile,completed);
  }
  if(['WAKE_CONFIRMED','VALIDATED_NO_SEND'].includes(status)&&options.escalateRunnerPhaseTerminal!==false){
    try{
      const escalation=(options.escalateRunnerPhaseTerminal||
        require('../dispatcher/wake-failure-escalation.js').escalateRunnerPhaseTerminal)(
        completed,claimFile,{dataRoot:options.dataRoot,...(options.escalationOptions||{})});
      completed.dispatcher_terminal_event={attempted:true,
        code:String(escalation?.code||'ESCALATION_RESULT_UNKNOWN').slice(0,100),
        event_message_id:typeof escalation?.event_message_id==='string'?escalation.event_message_id:null,
        system_event_message_id:typeof escalation?.system_event_message_id==='string'?escalation.system_event_message_id:null,
        comment_id:Number.isSafeInteger(escalation?.comment_id)?escalation.comment_id:null,
        recipient_received:false,recipient_processed:false};
    }catch(error){
      completed.dispatcher_terminal_event={attempted:true,code:'ESCALATION_THROWN_NO_RETRY',
        error_code:String(error?.code||'ESCALATION_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80),
        recipient_received:false,recipient_processed:false};
    }
    updateJson(claimFile,completed);
  }
  // Bounded #32 continuation: one identity-bound escalation only when the exact
  // persisted claim proves pre-send refusal or an unclaimed real terminal.
  if(options.escalateContinuationRequired!==false){
    try{
      const decision=continuationContract.classifyContinuation({
        claim:completed,claimFile,binding:completed.binding,
        lease:options.lease||null,settlements:options.settlements||[],
        responses:options.responses||[],transcript:options.transcript||[]
      });
      if((decision.status==='CONTINUATION_NO_MATCHING_CLAIM'||
          decision.status==='CONTINUATION_UNCERTAIN_NO_RETRY')&&completed.binding){
        const claimed=false;
        const observed=continuationContract.classifyObservedContinuation({
          binding:completed.binding,lease:options.lease||null,
          settlements:options.settlements||[],responses:options.responses||[],
          transcript:options.transcript||[],handoffs:options.handoffs||[],
          dispatch:options.dispatch||null,task:options.task||null,
          planArtifact:options.planArtifact||null,claimPresent:claimed
        });
        const details=observed.status==='CONTINUATION_UNCLAIMED_REAL_TERMINAL'
          ?continuationContract.buildObservedContinuationDetails({binding:completed.binding,decision:observed,
            registeredTarget:options.registeredTarget||null})
          :null;
        if(details&&continuationContract.observedEventMessageId(details)){
          const escalation=(options.escalateContinuationRequired||(()=>require('../dispatcher/wake-failure-escalation.js')
            .escalateContinuationRequired(null,null,{dataRoot:(options.dataRoot||DATA_ROOT),
              ...(options.escalationOptions||{}),observedContinuation:details,
              registeredTarget:options.registeredTarget||null})))(null,null,
            {dataRoot:options.dataRoot||DATA_ROOT,...(options.escalationOptions||{}),
              observedContinuation:details,registeredTarget:options.registeredTarget||null});
          completed.dispatcher_continuation={attempted:true,decision:observed.status,
            code:String(escalation?.code||'ESCALATION_RESULT_UNKNOWN').slice(0,100),
            event_message_id:typeof escalation?.event_message_id==='string'?escalation.event_message_id:null,
            system_event_message_id:typeof escalation?.system_event_message_id==='string'?escalation.system_event_message_id:null,
            comment_id:Number.isSafeInteger(escalation?.comment_id)?escalation.comment_id:null,
            recipient_received:false,recipient_processed:false};
          updateJson(claimFile,completed);
          return completed;
        }
      }
      if(['CONTINUATION_PRE_SEND_REFUSAL','CONTINUATION_UNCLAIMED_REAL_TERMINAL'].includes(decision.status)){
        const escalation=(options.escalateContinuationRequired||
          require('../dispatcher/wake-failure-escalation.js').escalateContinuationRequired)(
          completed,claimFile,{dataRoot:options.dataRoot,...(options.escalationOptions||{})});
        completed.dispatcher_continuation={attempted:true,decision:decision.status,
          code:String(escalation?.code||'ESCALATION_RESULT_UNKNOWN').slice(0,100),
          event_message_id:typeof escalation?.event_message_id==='string'?escalation.event_message_id:null,
          system_event_message_id:typeof escalation?.system_event_message_id==='string'?escalation.system_event_message_id:null,
          comment_id:Number.isSafeInteger(escalation?.comment_id)?escalation.comment_id:null,
          recipient_received:false,recipient_processed:false};
        updateJson(claimFile,completed);
      }
    }catch(error){
      completed.dispatcher_continuation={attempted:true,code:'ESCALATION_THROWN_NO_RETRY',
        error_code:String(error?.code||'ESCALATION_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80),
        recipient_received:false,recipient_processed:false};
      updateJson(claimFile,completed);
    }
  }
  return completed;
}
function recordHookIngress(root,event,reason,binding,now=()=>new Date()){
  const dir=path.join(root,'state','cursor-hook-ingress');
  fs.mkdirSync(dir,{recursive:true});
  const hash=value=>crypto.createHash('sha256').update(String(value||'').slice(0,2048)).digest('hex');
  const safe={event_name:event?.hook_event_name==='afterAgentResponse'?'afterAgentResponse':null,
    reason_code:reason,conversation_hash:event?.conversation_id?hash(event.conversation_id):null,
    generation_hash:event?.generation_id?hash(event.generation_id):null,
    model_hash:event?.model?hash(event.model):null,
    workspace_hashes:Array.isArray(event?.workspace_roots)?event.workspace_roots.slice(0,8).map(hash):[],
    task_token:binding?.task_token||null};
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify(safe)).digest('hex');
  const file=path.join(dir,fingerprint+'.json');
  const record={schema_version:1,record_kind:'HOOK_ENTRY',outcome:'UNKNOWN',
    reason_code:reason,observed_at:now().toISOString(),no_retry:true,
    ...safe,ingress_sha256:fingerprint};
  try{
    const fd=fs.openSync(file,'wx');
    try{fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8')}finally{fs.closeSync(fd)}
    return {recorded:true,duplicate:false,file};
  }catch(error){
    if(error.code==='EEXIST')return {recorded:false,duplicate:true,file};
    return {recorded:false,status:'HOOK_INGRESS_WRITE_FAILED_NO_SEND'};
  }
}
function prepareConsumeTransition(raw,options={}){
  const root=options.dataRoot||DATA_ROOT;
  const event=parseEvent(raw);
  const isIsolated=Boolean(options.isolatedArgs||options.isolated===true);
  let validatedIsolated=null;
  if(isIsolated){
    try{
      validatedIsolated=validateIsolatedConsumer(event,options);
    }catch(error){
      const code=safeIsolatedErrorCode(error,'ISOLATED_HOOK_IDENTITY_REJECTED_NO_SEND');
      return {kind:'DONE',result:{status:code,error_code:code,no_retry:true}};
    }
    if(!options.dataRoot)return prepareConsumeTransition(raw,{...options,dataRoot:validatedIsolated.dataRoot});
  }
  const hookEntry=recordHookIngress(root,event,event.hook_event_name==='afterAgentResponse'?'HOOK_ENTRY_AFTER_AGENT_RESPONSE':'HOOK_ENTRY_IGNORED',null,options.now);
  const selected=loadBindingForEvent(root,event,options);
  const binding=selected.binding;
  try{require('../core/stopped-writer-recovery.js').assertTaskNotFenced(root,binding?.task_token)}
  catch{return {kind:'DONE',result:{status:'STOPPED_WRITER_FENCED_NO_RETRY',no_retry:true}}}
  if(validatedIsolated&&(!binding||!selected.lease||
     binding.task_token!==validatedIsolated.registration.task_token||
     selected.lease.lease_epoch!==validatedIsolated.lease.lease_epoch)){
    return {kind:'DONE',result:{status:'ISOLATED_HOOK_TASK_BINDING_MISMATCH_NO_SEND',no_retry:true}};
  }
  if(!binding){
    if(event.hook_event_name!=='afterAgentResponse')return {kind:'DONE',result:{status:'IGNORED_EVENT',hook_entry_recorded:hookEntry.recorded}};
    const reason=selected.pool_isolated?
      (selected.ambiguous?'POOL_TARGET_AMBIGUOUS_NO_SEND':'POOL_TARGET_NOT_BOUND_NO_SEND'):
      'NO_ACTIVE_WAKE_BINDING';
    if(options.validateOnly)return {kind:'DONE',result:{status:reason,no_retry:true,hook_entry_recorded:hookEntry.recorded}};
    try{const ingress=recordUnboundHookEntry(root,event,options.now,reason,null);
      if(ingress.status)return {kind:'DONE',result:{status:ingress.status,no_retry:true}};
      return {kind:'DONE',result:{status:reason,ingress_recorded:ingress.recorded,
        duplicate_ingress:ingress.duplicate===true,hook_entry_recorded:hookEntry.recorded,
        binding_present:false,no_retry:true}};
    }catch(error){return {kind:'DONE',result:{status:'UNBOUND_EVENT_AUDIT_WRITE_FAILED_NO_SEND',no_retry:true,
      error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'}};}
  }
  if(binding.expected_model===firstHook.PENDING&&binding.first_hook_pending===true){
    if(options.validateOnly)return {kind:'DONE',result:{status:'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND',no_retry:true}};
    try{
      const result=firstHook.capture(root,binding,event,options.now);
      if(options.firstHookNotify!==false){
        const notice=(options.notifyFirstHook||require('../dispatcher/first-hook-notice.js').notifyFirstHook)(root,binding,
          binding.phase,event.conversation_id,event.generation_id,options.firstHookNoticeOptions||{});
        return {kind:'DONE',result:{...result,notice}};
      }
      return {kind:'DONE',result};
    }
    catch(error){return {kind:'DONE',result:{status:'FIRST_HOOK_CANDIDATE_REJECTED_NO_SEND',
      reason:String(error.message||error).slice(0,100),no_retry:true}};}
  }
  const checked=validate(event,binding);
  if(binding.conversation_id==null&&event.hook_event_name==='afterAgentResponse'&&checked.status!=='MATCHED_EVENT'){
    if(options.validateOnly)return {kind:'DONE',result:{...checked,no_retry:true}};
    try{const ingress=recordUnboundHookEntry(root,event,options.now,checked.status,binding);
      if(ingress.status)return {kind:'DONE',result:{status:ingress.status,no_retry:true}};
      return {kind:'DONE',result:{...checked,ingress_recorded:ingress.recorded,duplicate_ingress:ingress.duplicate===true,
        binding_present:true,no_retry:true}};
    }catch(error){return {kind:'DONE',result:{status:'UNBOUND_EVENT_AUDIT_WRITE_FAILED_NO_SEND',no_retry:true,
      error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'}};}
  }
  if(options.validateOnly){
    if(checked.status!=='MATCHED_EVENT')return {kind:'DONE',result:checked};
    return {kind:'DONE',result:{status:'VALIDATED_NO_SEND',task_token:binding.task_token,
      phase:binding.phase,conversation_id:event.conversation_id,generation_id:event.generation_id}};
  }
  if(checked.status!=='MATCHED_EVENT'){
    if(checked.status==='IGNORED_EVENT')return {kind:'DONE',result:checked};
    try{const outcome=recordRejectedOutcome(root,binding,event,checked,options.now);
      if(outcome.status)return {kind:'DONE',result:{status:outcome.status,task_token:binding.task_token,phase:binding.phase,no_retry:true}};
      return {kind:'DONE',result:{...checked,task_token:binding.task_token,phase:binding.phase,rejection_recorded:outcome.recorded,
        duplicate_rejection:outcome.duplicate===true,hook_entry_recorded:hookEntry.recorded,
        rejection_file:outcome.file,record_kind:'REJECTED_INPUT',no_retry:true}};
    }catch(error){return {kind:'DONE',result:{status:'REJECTION_AUDIT_WRITE_FAILED_NO_SEND',task_token:binding.task_token,
      phase:binding.phase,no_retry:true,error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'}};}
  }
  const key=claimKey(binding,event);
  const claims=path.join(root,'state','cursor-wake-event-claims',key+'.json');
  const safeEvent={hook_event_name:event.hook_event_name,conversation_id:event.conversation_id,
    generation_id:event.generation_id,model:event.model,
    workspace_roots:event.workspace_roots.slice(),timestamp:typeof event.timestamp==='string'?event.timestamp:null};
  const claim={schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',task_id:binding.task_id,
    task_token:binding.task_token,phase:binding.phase,conversation_id:event.conversation_id,
    generation_id:event.generation_id,workspace:binding.expected_workspace,model:event.model,
    ...(selected.lease?{worker_id:selected.lease.worker_id,controller_id:selected.lease.controller_id,
     identity_sha256:selected.lease.identity_sha256,
     ...(selected.lease.browser_key?{browser_key:selected.lease.browser_key}:{}),
     ...(selected.lease.target_key?{target_key:selected.lease.target_key}:{}),
     ...(selected.lease.window_id?{window_id:selected.lease.window_id}:{}),
     ...(selected.lease.cdp_page_id?{cdp_page_id:selected.lease.cdp_page_id}:{})}:{}),
    ...(validatedIsolated?{isolated_callback:{
      schema_version:1,
      data_root:validatedIsolated.dataRoot,
      workspace:validatedIsolated.workspace,
      task_token:validatedIsolated.registration.task_token,
      registration_sha256:validatedIsolated.registration.registration_sha256,
      lease_epoch:validatedIsolated.lease.lease_epoch,
      runtime_root:validatedIsolated.registration.runtime_root,
      runtime_commit:validatedIsolated.registration.runtime_commit,
      consumer:validatedIsolated.registration.consumer,
      consumer_sha256:validatedIsolated.registration.consumer_sha256
    }}:{}),
    binding,event:safeEvent,claimed_at:(options.now||(()=>new Date()))().toISOString(),
    safe_no_send_retry_count:0,no_retry:true};
  try{writeExclusive(claims,claim)}catch(error){
    if(error.code==='EEXIST')return {kind:'RETRY_CLAIM',claims,binding,event};
    throw error;
  }
  const waker=options.wakerPath||path.join(CODE_ROOT,'tools','probes','codex-uia-event-waker-once.ps1');
  if(!fs.existsSync(waker)){
    updateJson(claims,{...claim,status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',
      error:'WAKE_RECEIVER_MISSING',updated_at:new Date().toISOString()});
    return {kind:'DONE',result:{status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',task_token:binding.task_token,
      phase:binding.phase,claim_file:claims,error:'WAKE_RECEIVER_MISSING'}};
  }
  return {kind:'RUN_CLAIM',claims,claim,binding,event,waker};
}
function consume(raw,options={}){
  const isIsolated=Boolean(options.isolatedArgs||options.isolated===true);
  if(isIsolated){
    let event;
    try{event=parseEvent(raw);}catch{return {status:'HOOK_EVENT_INVALID_NO_SEND',no_retry:true};}
    let validated;
    try{
      validated=validateIsolatedConsumer(event,options);
    }catch(error){
      const code=safeIsolatedErrorCode(error,'ISOLATED_HOOK_IDENTITY_REJECTED_NO_SEND');
      return {status:code,error_code:code,no_retry:true};
    }
    options={...options,dataRoot:validated.dataRoot};
  }
  const root=options.dataRoot||DATA_ROOT;
  let transition;
  if(options.validateOnly){
    transition=prepareConsumeTransition(raw,options);
  }else{
    try{
      transition=runtimeQuiescence.withAdmission(root,'cursor-hook-wake-consumer',
        ()=>prepareConsumeTransition(raw,options));
    }catch(error){
      return {status:error.message==='RUNTIME_QUIESCING_NO_SEND'?'RUNTIME_QUIESCING_NO_SEND':'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND',
        no_retry:true,error_code:String(error.code||error.message||'ADMISSION_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,48)};
    }
  }
  if(transition.kind==='DONE')return transition.result;
  if(transition.kind==='RETRY_CLAIM')
    return retryProvenNoSendClaim(transition.claims,transition.binding,transition.event,{...options,dataRoot:root});
  const {claims,claim,binding,event,waker}=transition;
  try{
    const result=(options.runClaimFn||runClaim)(claims,{
      wakerPath:waker,
      dataRoot:root,
      enforceSendBoundary:true,
      ...(isIsolated?{
        isolatedArgs:options.isolatedArgs,
        consumerPath:options.consumerPath,
        installedAdapter:options.installedAdapter,
        trustedRepo:options.trustedRepo,
        verifyPinnedRuntimeFn:options.verifyPinnedRuntimeFn,
        productionRoot:options.productionRoot,
        requireHooksConfig:options.requireHooksConfig
      }:{}),
      ...(options.runClaimOptions||{})
    });
    return {status:result.status,task_token:binding.task_token,
      phase:binding.phase,conversation_id:event.conversation_id,
      generation_id:event.generation_id,claim_file:claims,
      receiver_status:result.receiver_status||null,
      receiver_exit_code:result.receiver_exit_code??null};
  }catch(error){
    updateJson(claims,{...claim,status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',
      error:String(error?.message||error).slice(0,300),updated_at:new Date().toISOString()});
    return {status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',task_token:binding.task_token,
      phase:binding.phase,claim_file:claims,error:String(error?.message||error).slice(0,300)};
  }
}

if(require.main===module){
  try{
    const isolatedArgs=isolatedBinding.parseIsolatedHookArgs(process.argv.slice(2),process.env,{
      allowFlags:['--validate-only','--run-claim']
    });
    if(process.argv[2]==='--run-claim'){
      const result=runClaim(process.argv[3],isolatedArgs.mode==='ISOLATED'
        ?{dataRoot:isolatedArgs.dataRoot,isolatedArgs,enforceSendBoundary:true}:{});
      process.stdout.write(JSON.stringify({status:result.status,task_token:result.task_token,
        phase:result.phase,conversation_id:result.conversation_id,
        generation_id:result.generation_id,receiver_status:result.receiver_status,
        receiver_exit_code:result.receiver_exit_code})+'\n');
    }else{
      const raw=fs.readFileSync(0,'utf8');
      const result=consume(raw,{validateOnly:process.argv.includes('--validate-only'),
        ...(isolatedArgs.mode==='ISOLATED'?{dataRoot:isolatedArgs.dataRoot,isolatedArgs}:{})});
      process.stdout.write(JSON.stringify(result)+'\n');
    }
  }catch(error){
    const errCode=String(error?.code||error?.message||'').startsWith('ISOLATED_HOOK_')
      ?safeIsolatedErrorCode(error):'HOOK_CONSUMER_ERROR_NO_SEND';
    process.stdout.write(JSON.stringify({status:errCode,no_retry:true,
      error:String(error?.message||error).slice(0,300)})+'\n');
    process.exitCode=1;
  }
}

function readJsonBounded(file,maxBytes=256*1024){
  try{
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.isSymbolicLink()||st.size>maxBytes)return null;
    const value=JSON.parse(fs.readFileSync(file,'utf8'));
    return value&&typeof value==='object'&&!Array.isArray(value)?value:null;
  }catch{return null;}
}
function readVerifiedStoppedBuild(root,token,missing){
  const dir=path.join(root,'state','worker-pool','recovery-evidence');
  const statusFile=path.join(dir,token+'.stopped-build-status.json');
  const proofFile=path.join(dir,token+'.stopped-build.json');
  const status=readJsonBounded(statusFile,8192);
  if(!status)return null;
  if(status.kind!=='STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY'||
     status.task_token!==token||status.no_retry!==true||
     status.terminal_status!=='SUCCESS'||
     !/^[A-F0-9]{64}$/.test(status.evidence_sha256||'')||
     !/^[0-9a-f-]{36}$/i.test(status.generation_id||'')){
    missing.push('STOPPED_BUILD_STATUS_INVALID');
    return null;
  }
  try{
    const ps=fs.lstatSync(proofFile);
    if(!ps.isFile()||ps.isSymbolicLink()||ps.size>24*1024*1024){
      missing.push('STOPPED_BUILD_PROOF_INVALID');
      return null;
    }
    const digest=crypto.createHash('sha256').update(fs.readFileSync(proofFile)).digest('hex').toUpperCase();
    if(digest!==status.evidence_sha256){
      missing.push('STOPPED_BUILD_PROOF_HASH_MISMATCH');
      return null;
    }
    const proof=JSON.parse(fs.readFileSync(proofFile,'utf8'));
    if(proof.kind!==status.kind||proof.task_token!==token||proof.task_id!==status.task_id||
       proof.generation_id!==status.generation_id||proof.response_at!==status.response_at||
       proof.terminal_status!==status.terminal_status||proof.no_retry!==true){
      missing.push('STOPPED_BUILD_PROOF_IDENTITY_MISMATCH');
      return null;
    }
    return status;
  }catch{
    missing.push('STOPPED_BUILD_PROOF_UNREADABLE');
    return null;
  }
}
function inspectDispatchState(root,token,options={}){
  const now=Number.isFinite(options.now)?options.now:Date.now();
  const missing=[];
  if(!root||typeof root!=='string'||typeof token!=='string'||!/^[A-Z0-9][A-Z0-9_-]{2,127}$/.test(token)){
    return continuationContract.classifyDispatchState({
      now,extra_missing_evidence:['DISPATCH_STATE_QUERY_INVALID']
    });
  }
  const preClickRefusals=[];
  const refusal=readJsonBounded(path.join(root,'state','cursor-build-refusals',token+'.json'),32*1024);
  if(refusal)preClickRefusals.push(refusal);
  const buildInvocations=[];
  const invocation=readJsonBounded(path.join(root,'state','cursor-build-invocations',token+'.json'),256*1024);
  if(invocation)buildInvocations.push(invocation);
  const focusFreeJournals=[];
  const journal=readJsonBounded(path.join(root,'state','cursor-focus-free',token.replace(/:/g,'_')+'.json'),256*1024);
  if(journal)focusFreeJournals.push(journal);
  const wakeClaims=[];
  const claimDir=path.join(root,'state','cursor-wake-event-claims');
  try{
    const names=fs.readdirSync(claimDir).filter(n=>n.endsWith('.json')).slice(0,200);
    for(const name of names){
      const claim=readJsonBounded(path.join(claimDir,name),256*1024);
      if(claim?.task_token===token)wakeClaims.push(claim);
    }
  }catch(error){
    if(error.code!=='ENOENT')missing.push('CLAIM_DIR_READ_FAILED');
  }
  const rejections=[];
  const rejDir=path.join(root,'state','cursor-wake-event-rejections');
  try{
    const prefix=token+'.';
    const names=fs.readdirSync(rejDir)
      .filter(n=>n.startsWith(prefix)&&n.endsWith('.json')&&!n.endsWith('.overflow.json'))
      .slice(0,64);
    for(const name of names){
      const rej=readJsonBounded(path.join(rejDir,name),64*1024);
      if(rej?.task_token===token)rejections.push(rej);
    }
  }catch(error){
    if(error.code!=='ENOENT')missing.push('REJECTION_DIR_READ_FAILED');
  }
  const stoppedBuilds=[];
  const stopped=readVerifiedStoppedBuild(root,token,missing);
  if(stopped)stoppedBuilds.push(stopped);
  let binding=null;
  const scoped=readJsonBounded(path.join(root,'state','cursor-wake-bindings',token+'.json'),64*1024);
  if(scoped?.binding?.task_token===token)binding=scoped.binding;
  let lease=null;
  let poolAmbiguous=false;
  const leaseDir=path.join(root,'state','worker-pool','leases');
  try{
    const names=fs.readdirSync(leaseDir).filter(n=>n.endsWith('.json')).slice(0,64);
    const matches=[];
    for(const name of names){
      const rec=readJsonBounded(path.join(leaseDir,name),64*1024);
      if(rec?.task_token===token)matches.push(rec);
    }
    if(matches.length===1)lease=matches[0];
    else if(matches.length>1)poolAmbiguous=true;
  }catch(error){
    if(error.code!=='ENOENT')missing.push('LEASE_DIR_READ_FAILED');
  }
  return continuationContract.classifyDispatchState({
    task_id:options.taskId||binding?.task_id||lease?.task_id||refusal?.task_id||invocation?.task_id||journal?.task_id||null,
    task_token:token,
    conversation_id:options.conversationId||binding?.conversation_id||lease?.conversation_id||invocation?.conversation_id||null,
    generation_id:options.generationId||null,
    target_thread_id:options.targetThreadId||binding?.codex_thread_id||lease?.controller_id||null,
    expected_workspace:options.expectedWorkspace||binding?.expected_workspace||lease?.workspace_path||null,
    expected_draft_sha256:options.expectedDraftSha256||null,
    now,
    freshMs:options.freshMs,
    unique_target:options.uniqueTarget,
    pool_ambiguous:poolAmbiguous,
    binding,
    lease,
    preClickRefusals,
    rejections,
    focusFreeJournals,
    buildInvocations,
    wakeClaims,
    stoppedBuilds,
    settlements:Array.isArray(options.settlements)?options.settlements:[],
    extra_missing_evidence:missing
  });
}

module.exports={normalizeWorkspace,traceRootForWorkspace,bindingPath,parseEvent,loadBinding,loadBindingForEvent,validate,wakerArgs,
  summarizeReceiverStages,summarizeReceiverDiagnostics,runClaim,consume,inspectPhaseOutcome,inspectDispatchState,
  reconcileLatePlanClaims,isProvenPlanMissingNoSend,isProvenBusyTimeoutNoSend,
  continuationContract};
