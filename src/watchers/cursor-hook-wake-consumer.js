'use strict';

// Task-scoped adapter from Cursor's project afterAgentResponse hook to the
// existing one-shot Codex UIA receiver. The receiver remains responsible for
// proving Plan/Build completion from task-bound artifacts and traces.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const {DATA_ROOT,CODE_ROOT,TRACE_ROOT,PROJECTS_ROOT}=require('../core/paths.js');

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
    const record={schema_version:1,task_id:binding.task_id,task_token:binding.task_token,phase:binding.phase,
      outcome:'EXPLICIT_REJECTION',reason_code:checked.status,
      model_match:event.model===binding.expected_model,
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
    const record={schema_version:1,outcome:'UNKNOWN',reason_code:reason,binding_present:Boolean(binding),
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
function loadBinding(root){
  const file=bindingPath(root);
  if(!fs.existsSync(file))return null;
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16*1024)throw Error('WAKE_BINDING_FILE_INVALID');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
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
function wakerArgs(binding,event,script){
  const args=['-NoProfile','-ExecutionPolicy','Bypass','-File',script,
    '-TraceDirectory',traceRootForWorkspace(binding.expected_workspace),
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
  if(Number.isInteger(value.composer_count)&&value.composer_count>=0)summary.composer_count=value.composer_count;
  if(typeof value.expected_title==='string')summary.expected_title=value.expected_title.slice(0,180).replace(/[\u0000-\u001f\u007f]/g,' ');
  if(typeof value.observed_title==='string')summary.observed_title=value.observed_title.slice(0,180).replace(/[\u0000-\u001f\u007f]/g,' ');
  if(typeof value.observed_mode==='string')summary.observed_mode=value.observed_mode.slice(0,80).replace(/[\u0000-\u001f\u007f]/g,' ');
  return Object.keys(summary).length?summary:null;
}
function runClaim(claimFile,options={}){
  const claim=readJson(claimFile);
  if(claim.status!=='WAKE_RECEIVER_RUNNING_NO_RETRY'||claim.no_retry!==true||
      !claim.binding||!claim.event)throw Error('CLAIM_NOT_RUNNABLE_NO_RETRY');
  const waker=options.wakerPath||path.join(CODE_ROOT,'tools','probes','codex-uia-event-waker-once.ps1');
  const executable=options.powerShellExe||'powershell.exe';
  let result;
  try{
    result=(options.spawnSyncFn||cp.spawnSync)(executable,
      wakerArgs(claim.binding,claim.event,waker),{
        cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:720000,
        maxBuffer:2*1024*1024,env:process.env
      });
  }catch(error){
    const failed={...claim,status:'RECEIVER_LAUNCH_FAILED_NO_RETRY',
      receiver_error:String(error?.message||error).slice(0,250),
      completed_at:new Date().toISOString()};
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
    receiver_stages:stageSummary.stages,receiver_stage_counts:stageSummary.counts,
     receiver_diagnostics:summarizeReceiverDiagnostics(receiver?.diagnostics),
    receiver_error:result.error?String(result.error.message||result.error).slice(0,250):null,
    completed_at:new Date().toISOString()};
  updateJson(claimFile,completed);
  return completed;
}
function consume(raw,options={}){
  const root=options.dataRoot||DATA_ROOT;
  const event=parseEvent(raw);
  const binding=loadBinding(root);
  if(!binding){
    if(event.hook_event_name!=='afterAgentResponse')return {status:'IGNORED_EVENT'};
    const reason='NO_ACTIVE_WAKE_BINDING';
    if(options.validateOnly)return {status:reason,no_retry:true};
    try{const ingress=recordUnboundHookEntry(root,event,options.now,reason,null);
      if(ingress.status)return {status:ingress.status,no_retry:true};
      return {status:reason,ingress_recorded:ingress.recorded,
        duplicate_ingress:ingress.duplicate===true,binding_present:false,no_retry:true};
    }catch(error){return {status:'UNBOUND_EVENT_AUDIT_WRITE_FAILED_NO_SEND',no_retry:true,
      error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'};}
  }
  const checked=validate(event,binding);
  if(binding.conversation_id==null&&event.hook_event_name==='afterAgentResponse'&&checked.status!=='MATCHED_EVENT'){
    if(options.validateOnly)return {...checked,no_retry:true};
    try{const ingress=recordUnboundHookEntry(root,event,options.now,checked.status,binding);
      if(ingress.status)return {status:ingress.status,no_retry:true};
      return {...checked,ingress_recorded:ingress.recorded,duplicate_ingress:ingress.duplicate===true,
        binding_present:true,no_retry:true};
    }catch(error){return {status:'UNBOUND_EVENT_AUDIT_WRITE_FAILED_NO_SEND',no_retry:true,
      error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'};}
  }
  if(options.validateOnly){
    if(checked.status!=='MATCHED_EVENT')return checked;
    return {status:'VALIDATED_NO_SEND',task_token:binding.task_token,
      phase:binding.phase,conversation_id:event.conversation_id,generation_id:event.generation_id};
  }
  if(checked.status!=='MATCHED_EVENT'){
    if(checked.status==='IGNORED_EVENT')return checked;
    try{const outcome=recordRejectedOutcome(root,binding,event,checked,options.now);
      if(outcome.status)return {status:outcome.status,task_token:binding.task_token,phase:binding.phase,no_retry:true};
      return {...checked,task_token:binding.task_token,phase:binding.phase,rejection_recorded:outcome.recorded,
        duplicate_rejection:outcome.duplicate===true};
    }catch(error){return {status:'REJECTION_AUDIT_WRITE_FAILED_NO_SEND',task_token:binding.task_token,
      phase:binding.phase,no_retry:true,error_code:String(error.code||'WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'WRITE_FAILED'};}
  }
  const key=claimKey(binding,event);
  const claims=path.join(root,'state','cursor-wake-event-claims',key+'.json');
  const safeEvent={hook_event_name:event.hook_event_name,conversation_id:event.conversation_id,
    generation_id:event.generation_id,model:event.model,
    workspace_roots:event.workspace_roots.slice(),timestamp:typeof event.timestamp==='string'?event.timestamp:null};
  const claim={schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',task_id:binding.task_id,
    task_token:binding.task_token,phase:binding.phase,conversation_id:event.conversation_id,
    generation_id:event.generation_id,workspace:binding.expected_workspace,model:event.model,
    binding,event:safeEvent,claimed_at:(options.now||(()=>new Date()))().toISOString(),no_retry:true};
  try{writeExclusive(claims,claim)}catch(error){
    if(error.code==='EEXIST')return {status:'DUPLICATE_EVENT_NO_RETRY',claim_file:claims};
    throw error;
  }
  try{
    const waker=options.wakerPath||path.join(CODE_ROOT,'tools','probes','codex-uia-event-waker-once.ps1');
    if(!fs.existsSync(waker))throw Error('WAKE_RECEIVER_MISSING');
    const result=(options.runClaimFn||runClaim)(claims,{
      wakerPath:waker,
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
    if(process.argv[2]==='--run-claim'){
      const result=runClaim(process.argv[3]);
      process.stdout.write(JSON.stringify({status:result.status,task_token:result.task_token,
        phase:result.phase,conversation_id:result.conversation_id,
        generation_id:result.generation_id,receiver_status:result.receiver_status,
        receiver_exit_code:result.receiver_exit_code})+'\n');
    }else{
      const raw=fs.readFileSync(0,'utf8');
      const result=consume(raw,{validateOnly:process.argv.includes('--validate-only')});
      process.stdout.write(JSON.stringify(result)+'\n');
    }
  }catch(error){
    process.stdout.write(JSON.stringify({status:'HOOK_CONSUMER_ERROR_NO_SEND',
      error:String(error?.message||error).slice(0,300)})+'\n');
    process.exitCode=1;
  }
}

module.exports={normalizeWorkspace,traceRootForWorkspace,bindingPath,parseEvent,loadBinding,validate,wakerArgs,
  summarizeReceiverStages,summarizeReceiverDiagnostics,runClaim,consume,inspectPhaseOutcome};
