#!/usr/bin/env node
'use strict';
// Existing 60-second observer for Cursor-ChatGPT Controller.
// It never sends Cursor prompts, mutates formal task state, or retries a dispatch.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const { DATA_ROOT: ROOT, TRACE_ROOT } = require('../core/paths.js');
const { reconcileLatePlanClaims, continuationContract } = require('./cursor-hook-wake-consumer.js');
const poolStore=require('../core/worker-pool-store.js');
const { detectPendingAskQuestion } = require('../collect/controller-loop.js');
const { userTranscript } = require('../driver/cursor-primary-task-runner.js');
const bindingStore=require('../core/cursor-wake-binding-store.js');
const { readActiveBindingForTask:readTaskBinding, writeTaskBinding, bindingDigest } = bindingStore;
const COMPONENT_VERSION=require('../../package.json').version;
const EVENT_TYPE='TASK_CONTROLLER_STALL_WATCHDOG';
const STALE_MS=5*60_000,REPEAT_MS=5*60_000,POLL_MS=60_000,LEASE_MS=120_000;
const MAX_TRANSCRIPT_DELTA_BYTES=1024*1024;
const ALLOWED=new Set(['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY']);
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch{return null}};
const safe=t=>typeof t==='string'&&/^[A-Za-z0-9_.-]{8,160}$/.test(t);
const stamp=ms=>new Date(ms).toISOString();
const sha=t=>crypto.createHash('sha256').update(t).digest('hex').slice(0,16);
const stateDir=root=>path.join(root,'state','controller-watchdog');
const trackerFile=root=>path.join(stateDir(root),'tracker.json');
const settingsFile=root=>path.join(stateDir(root),'settings.json');
const heartbeatFile=root=>path.join(stateDir(root),'heartbeat.json');
const lastFile=root=>path.join(stateDir(root),'last-inspection.json');
function atomic(file,data){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const temp=file+'.'+process.pid+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
 fs.renameSync(temp,file);
}
const age=(text,now)=>{const n=Date.parse(text||'');return Number.isFinite(n)&&n<=now?now-n:Infinity};
const stat=f=>{try{const s=fs.statSync(f);return s.isFile()?{size:s.size,mtime:s.mtimeMs}:null}catch{return null}};
function safeOutput(workspace,rel){
 if(typeof workspace!=='string'||!path.win32.isAbsolute(workspace)||typeof rel!=='string'||path.win32.isAbsolute(rel))return null;
 const norm=path.win32.normalize(rel);
 if(!norm||norm==='.'||norm==='..'||norm.startsWith('..\\')||norm.includes(':')||norm.startsWith('\\'))return null;
 const full=path.win32.resolve(workspace,norm);
 const relative=path.win32.relative(workspace,full);
 return relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative)?full:null;
}
function transcriptPath(root,conversation,projectsRoot=path.join(os.homedir(),'.cursor','projects')){
 if(typeof conversation!=='string'||!(/^[a-f0-9-]{36}$/i).test(conversation))return null;
 // Cursor project path is installation-dependent; only inspect the single pinned producer transcript.
 const projectDir=projectsRoot;
 const dirs=(()=>{try{return fs.readdirSync(projectDir,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>x.name)}catch{return[]}})();
 const files=dirs.map(d=>path.join(projectDir,d,'agent-transcripts',conversation,conversation+'.jsonl'));
 return files.find(f=>fs.existsSync(f))||null;
}
// Cursor's user transcript may stay unchanged while the pinned Agent executes tools.
// Only the receipt's exact conversation + original workspace basename may supply a
// trace file; do not scan other conversations or treat arbitrary files as activity.
function cursorToolTracePath(receipt,traceRoot=TRACE_ROOT){
 const conversation=receipt?.conversation_id,workspace=receipt?.workspace;
 if(typeof conversation!=='string'||!/^[a-f0-9-]{36}$/i.test(conversation)||
    typeof workspace!=='string'||!path.win32.isAbsolute(workspace))return null;
 const project=path.win32.basename(path.win32.normalize(workspace));
 if(!project||project==='.'||project==='..'||project.includes('/')||
    project.includes('\\')||project.includes(':'))return null;
 return path.join(traceRoot,project,conversation,'tools.jsonl');
}
function sameWindowsPath(a,b){
 if(typeof a!=='string'||typeof b!=='string'||!path.win32.isAbsolute(a)||!path.win32.isAbsolute(b))return false;
 return path.win32.resolve(a).toLowerCase()===path.win32.resolve(b).toLowerCase();
}
// A SUBMITTED receipt may intentionally have no conversation ID because Cursor
// confirmed the prompt in the UI before a transcript became available. The
// exact active wake binding can supply that missing trace identity, but only
// when task, token and both workspace paths still agree. This observes one
// pinned session; it does not infer a task outcome or enable a retry.
function resolveTraceIdentity(task,receipt,binding){
 const token=receipt?.task_token,taskId=task?.task_id||receipt?.task_id;
 if(!safe(token)||token!==task?.task_token||
    (task?.task_id&&receipt?.task_id&&receipt.task_id!==task.task_id)||
    !sameWindowsPath(receipt?.workspace,task?.workspace))
  return {status:'UNAVAILABLE',reason_code:'TRACE_TASK_IDENTITY_UNVERIFIED',conversation_id:null,
   workspace:null,source:null,phase:'UNKNOWN',generation_id:null};
 const bindingMatches=binding?.state==='ARMED'&&binding?.no_retry===true&&
  binding.task_token===token&&binding.task_id===taskId&&
  ['PlanReady','BuildComplete','BuildAnomaly'].includes(binding.phase)&&
  sameWindowsPath(binding.expected_workspace,receipt.workspace)&&
  sameWindowsPath(receipt.workspace,task.workspace);
 const phaseBindingMatches=binding?.task_token===token&&
  binding?.conversation_id===receipt?.conversation_id;
 const receiptConversation=typeof receipt.conversation_id==='string'&&
  /^[a-f0-9-]{36}$/i.test(receipt.conversation_id)?receipt.conversation_id:null;
 const bindingConversation=bindingMatches&&typeof binding.conversation_id==='string'&&
  /^[a-f0-9-]{36}$/i.test(binding.conversation_id)?binding.conversation_id:null;
 if(receiptConversation&&bindingConversation&&receiptConversation!==bindingConversation)
  return {status:'UNAVAILABLE',reason_code:'TRACE_CONVERSATION_BINDING_CONFLICT',conversation_id:null,
   workspace:null,source:null,phase:'UNKNOWN',generation_id:null};
 if(receiptConversation)return {status:'BOUND',conversation_id:receiptConversation,workspace:receipt.workspace,
  source:'DISPATCH_RECEIPT',phase:phaseBindingMatches?binding.phase:'UNKNOWN',generation_id:phaseBindingMatches
   ?binding.generation_id||null:null};
 if(bindingConversation)return {status:'BOUND',conversation_id:bindingConversation,workspace:task.workspace,
  source:'EXACT_ACTIVE_WAKE_BINDING',phase:binding.phase,generation_id:binding.generation_id||null};
 return {status:'UNAVAILABLE',reason_code:'TRACE_BINDING_UNAVAILABLE',conversation_id:null,
  workspace:receipt.workspace,source:null,phase:'UNKNOWN',generation_id:null};
}
function redactDiagnosticText(value){
 return String(value||'').replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g,'[REDACTED_TOKEN]')
  .replace(/\b[A-Z]:\\[^\r\n]*/gi,'[PATH]').replace(/\s+/g,' ').slice(0,320);
}
function classifyTranscriptError(error){
 const message=String(error||'').trim();
 if(/connection failed repeatedly/i.test(message))return {category:'NETWORK_TRANSPORT',code:'CURSOR_CONNECTION_FAILED_REPEATEDLY'};
 if(/\b(?:network|connection) (?:error|failed|lost|closed|reset|timed out)\b|\bERR_(?:NETWORK|CONNECTION_[A-Z_]+)\b/i.test(message))
  return {category:'NETWORK_TRANSPORT',code:'CURSOR_NETWORK_OR_CONNECTION_ERROR'};
 return {category:'EXECUTION',code:'CURSOR_TURN_ENDED_ERROR'};
}
// Incrementally parse only newly appended transcript JSONL rows. Never persist
// user/assistant text; preserve a bounded structured error field and its byte
// location. Transcript rows do not reliably carry a generation or event time,
// so those remain null and any recovery still requires a current exact UI check.
function sampleTranscriptErrors(file,identity,previous,now){
 const at=stamp(now),prior=previous?.transcript_cursor;
 if(typeof file!=='string'||identity?.status!=='BOUND')return {cursor:{status:'UNAVAILABLE',
  reason_code:'TRANSCRIPT_BINDING_UNAVAILABLE',sampled_at:at,file_identity:null,offset_bytes:null},errors:[]};
 let st;
 try{st=fs.statSync(file);if(!st.isFile())throw Object.assign(Error('not file'),{code:'TRANSCRIPT_NOT_FILE'})}
 catch(error){const code=String(error.code||'TRANSCRIPT_STAT_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,48)||'TRANSCRIPT_STAT_FAILED';
  return {cursor:{status:error.code==='ENOENT'?'UNAVAILABLE':'SAMPLE_FAILED',reason_code:code,
   sampled_at:at,file_identity:null,offset_bytes:null},errors:[]}}
 const fileIdentity=sha([st.dev,st.ino,st.birthtimeMs].join('|'));
 if(!prior||prior.file_identity!==fileIdentity||!Number.isSafeInteger(prior.offset_bytes)||prior.offset_bytes>st.size)
  return {cursor:{status:prior?'ROTATED':'BASELINE',reason_code:prior?'TRANSCRIPT_FILE_ROTATED':'BASELINE_CAPTURED',
   sampled_at:at,file_identity:fileIdentity,offset_bytes:st.size},errors:[]};
 if(st.size===prior.offset_bytes)return {cursor:{status:'UNCHANGED',reason_code:null,sampled_at:at,
  file_identity:fileIdentity,offset_bytes:prior.offset_bytes},errors:[]};
 const requested=Math.min(st.size-prior.offset_bytes,MAX_TRANSCRIPT_DELTA_BYTES),buf=Buffer.alloc(requested);
 let fd,bytesRead;
 try{fd=fs.openSync(file,'r');bytesRead=fs.readSync(fd,buf,0,requested,prior.offset_bytes)}
 catch(error){return {cursor:{status:'SAMPLE_FAILED',reason_code:String(error.code||'TRANSCRIPT_READ_FAILED')
   .replace(/[^A-Z0-9_]/g,'').slice(0,48),sampled_at:at,file_identity:fileIdentity,offset_bytes:prior.offset_bytes},errors:[]}}
 finally{if(fd!==undefined)try{fs.closeSync(fd)}catch{}}
 const lastNewline=buf.subarray(0,bytesRead).lastIndexOf(0x0a);
 if(lastNewline<0)return {cursor:{status:'PARTIAL_LINE',reason_code:'TRANSCRIPT_JSONL_LINE_INCOMPLETE',
  sampled_at:at,file_identity:fileIdentity,offset_bytes:prior.offset_bytes},errors:[]};
 const completeBytes=lastNewline+1,text=buf.subarray(0,completeBytes).toString('utf8');
 const errors=[];let lineOffset=prior.offset_bytes;
 const lines=text.split('\n');lines.pop(); // final empty entry is the delimiter, not another JSONL row
 for(const line of lines){
  const start=lineOffset;lineOffset+=Buffer.byteLength(line,'utf8')+1;
  if(!line)continue;
  let row;try{row=JSON.parse(line)}catch{continue}
  if(row?.type!=='turn_ended'||row?.status!=='error')continue;
  const classified=classifyTranscriptError(row.error);
  const errorText=redactDiagnosticText(row.error);
  const eventId=sha([identity.conversation_id,fileIdentity,start,row.status,classified.code].join('|'));
  errors.push({schema_version:1,event_id:eventId,event_type:'CURSOR_TURN_ERROR_OBSERVED',
   task_id:identity.task_id||null,task_token:identity.task_token||null,
   conversation_id:identity.conversation_id,phase:identity.phase||'UNKNOWN',generation_id:null,
   source:'PINNED_CURSOR_AGENT_TRANSCRIPT_JSONL',source_file_role:'BOUND_CONVERSATION_TRANSCRIPT',
   line_offset_bytes:start,transcript_event_type:'turn_ended',transcript_status:'error',
   transcript_event_timestamp:null,observed_at:at,error_category:classified.category,
   error_code:classified.code,error_message:errorText,requires_current_ui_verification:true,
   task_outcome:'UNKNOWN',no_retry:true});
 }
 const capped=requested<st.size-prior.offset_bytes;
 return {cursor:{status:capped?'DELTA_LIMITED':'GROWING',reason_code:capped?'TRANSCRIPT_DELTA_LIMIT_REACHED':null,
  sampled_at:at,file_identity:fileIdentity,offset_bytes:prior.offset_bytes+completeBytes},errors};
}
function nativeInteractionObservation(root,task,receipt,binding,identity,opts={}){
 const at=stamp(opts.now??Date.now());
 const unknown=(reason,source='PRIMARY_CURSOR_CDP_DOM_READ_ONLY')=>({status:'UNKNOWN',reason_code:reason,
  source,observed_at:at,conversation_id:identity?.conversation_id||null,generation_id:identity?.generation_id||null,
  generation_bound:!!identity?.generation_id});
 if(identity?.status!=='BOUND'||!identity.conversation_id)return unknown('CONVERSATION_BINDING_UNAVAILABLE');
 if(binding?.task_token!==receipt?.task_token||binding?.task_id!==task?.task_id||binding?.state!=='ARMED'||
    binding?.no_retry!==true||!sameWindowsPath(binding.expected_workspace,task.workspace))
  return unknown('ACTIVE_BINDING_SCOPE_UNVERIFIED');
 if(typeof opts.nativeInteractionObserver==='function'){
  try{return opts.nativeInteractionObserver({root,task,receipt,binding,identity,observed_at:at})}
  catch(error){return unknown(String(error.code||error.message||'OBSERVER_FAILED').replace(/[^A-Z0-9_]/gi,'_').slice(0,48))}
 }
 if(opts.nativeInteractionObserver===false||path.resolve(root)!==path.resolve(ROOT))return unknown('NATIVE_OBSERVER_NOT_CONFIGURED');
 const runner=path.join(__dirname,'..','driver','cursor-primary-task-runner.js');
 let result;
 try{result=cp.spawnSync(process.execPath,[runner,'observe-interaction',receipt.task_token],{
   encoding:'utf8',timeout:25000,windowsHide:true,maxBuffer:64*1024})}
 catch(error){return unknown(String(error.code||'NATIVE_OBSERVER_START_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,48))}
 if(result.error)return unknown(String(result.error.code||'NATIVE_OBSERVER_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,48));
 if(result.status!==0)return unknown('NATIVE_OBSERVER_NONZERO');
 let value;try{value=JSON.parse(result.stdout)}catch{return unknown('NATIVE_OBSERVER_OUTPUT_INVALID')}
 if(value?.stage!=='INTERACTION_OBSERVATION'||value.task_token!==receipt.task_token||
    value.conversation_id!==identity.conversation_id||value.workspace_binding!=='EXACT_REGISTERED_TASK')
  return unknown(value?.reason_code||'NATIVE_OBSERVER_IDENTITY_MISMATCH');
 const allowed=new Set(['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING',
  'GENERATING','NO_NATIVE_INTERACTION_OBSERVED','UNKNOWN']);
 if(!allowed.has(value.status))return unknown('NATIVE_OBSERVER_STATUS_INVALID');
 return {status:value.status,reason_code:value.reason_code||null,source:value.source||'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',
  observed_at:value.observed_at||at,conversation_id:value.conversation_id,generation_id:value.generation_id||null,
  generation_bound:value.generation_bound===true,question_surface:value.question_surface||'NOT_OBSERVED',
  question_option_count:Number.isSafeInteger(value.question_option_count)?value.question_option_count:null,
  selected_question_option_count:Number.isSafeInteger(value.selected_question_option_count)?value.selected_question_option_count:null,
  network_failure_visible:value.network_failure_visible===true,agent_stopped_retrying_visible:value.agent_stopped_retrying_visible===true,
  resume_control_count:Number.isSafeInteger(value.resume_control_count)?value.resume_control_count:null,
  assistant_busy:value.assistant_busy===true,no_auto_action:true,task_outcome:'UNKNOWN',no_retry:true};
}
function appendTranscriptErrorEvents(root,events,tracker){
 let written=0,duplicates=0,failed=0;const failedTokens=new Set();
 for(const event of events){
  const file=path.join(stateDir(root),'transcript-errors',`${event.task_token}.jsonl`);
  try{
   fs.mkdirSync(path.dirname(file),{recursive:true});
   let seen=false;
   if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean)){
    try{if(JSON.parse(line).event_id===event.event_id){seen=true;break}}catch{}
   }
   if(seen){duplicates++;continue}
   fs.appendFileSync(file,JSON.stringify(event)+'\n',{encoding:'utf8',flag:'a'});written++;
  }catch(error){failed++;failedTokens.add(event.task_token);const item=tracker.items?.[event.task_token];if(item){
   item.transcript_error_log_status='WRITE_FAILED';
   item.transcript_error_log_error_code=String(error.code||'TRANSCRIPT_ERROR_LOG_WRITE_FAILED')
    .replace(/[^A-Z0-9_]/g,'').slice(0,48)||'TRANSCRIPT_ERROR_LOG_WRITE_FAILED';}}
 }
 // Do not advance past an observed error if its durable event could not be
 // written. The event ID is stable, so a retry after a successful append is
 // deduplicated even if the tracker write itself later fails.
 if(failedTokens.size){
  const previous=read(trackerFile(root))||{items:{}};
  for(const token of failedTokens){
   const item=tracker.items?.[token],old=previous.items?.[token];
   if(item&&old?.transcript_cursor)item.transcript_cursor=old.transcript_cursor;
  }
 }
 return {written,duplicates,failed,failed_tokens:[...failedTokens]};
}
function traceProgressSample(root,task,receipt,state,previous,now,opts={}){
 const binding=read(path.join(root,'state','cursor-wake-binding.json'));
 const identity=resolveTraceIdentity(task,receipt,binding);
 const bound=identity.status==='BOUND'&&identity.phase!=='UNKNOWN';
 const file=cursorToolTracePath(identity,opts.traceRoot);
 const at=stamp(now),interaction=opts.nativeInteraction||{},base={schema_version:1,event_id:crypto.randomUUID(),
  task_token:receipt?.task_token||state?.task_token||null,task_id:task?.task_id||receipt?.task_id||null,
  run_id:receipt?.run_id||null,phase:bound?identity.phase:'UNKNOWN',
  task_state:state?.state||'UNKNOWN',conversation_id:identity.conversation_id||null,
  generation_id:identity.generation_id||null,generation_bound:Boolean(identity.generation_id),
  trace_identity_source:identity.source,
  sampled_at:at,sample_interval_ms:POLL_MS,component_version:COMPONENT_VERSION,
  interaction_status:opts.interactionStatus||'UNKNOWN',
  question_observation_source:opts.questionObservationSource||'UNKNOWN',
  native_question_surface:opts.nativeQuestionSurface||'NOT_OBSERVED',
  native_interaction_status:interaction.status||'UNKNOWN',
  native_interaction_source:interaction.source||'UNKNOWN',
  native_interaction_reason_code:interaction.reason_code||null,
  execution_evidence_status:interaction.status==='GENERATING'?'ACTIVE_GENERATING_OBSERVED':
   ['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(interaction.status)?interaction.status:
   opts.interactionStatus==='WAITING_FOR_ANSWER'?'WAITING_FOR_ANSWER':
   opts.interactionStatus==='QUESTION_ANSWERED'?'QUESTION_ANSWERED':null,
  execution_evidence_source:['GENERATING','WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(interaction.status)?interaction.source||'PRIMARY_CURSOR_CDP_DOM_READ_ONLY':
   opts.interactionStatus==='WAITING_FOR_ANSWER'||opts.interactionStatus==='QUESTION_ANSWERED'?opts.questionObservationSource||'CURSOR_AGENT_TRANSCRIPT':null,
  observation_window_start_at:previous?.trace_sample?.sampled_at||null,
  observation_window_end_at:at,
  activity_accounting:['GENERATING','WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(interaction.status)||
   ['WAITING_FOR_ANSWER','QUESTION_ANSWERED'].includes(opts.interactionStatus)?
    'OBSERVED_STATUS_ONLY_NO_DURATION_INFERENCE':'UNKNOWN_UNLESS_EXPLICIT_ACTIVITY_EVIDENCE',
  active_activity_observed:interaction.status==='GENERATING',
  source:'PINNED_CURSOR_TOOLS_TRACE_STAT',trace_content_read:false};
 const interrupted=['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'];
 const priorInteraction=previous?.native_interaction;
 const transition=source=>({status:'ACTIVITY_OBSERVED_AFTER_INTERRUPTION',
  prior_status:priorInteraction.status,prior_observed_at:priorInteraction.observed_at||null,
  observed_at:at,prior_source:priorInteraction.source||null,activity_source:source,
  prior_generation_id:priorInteraction.generation_id||null,current_generation_id:identity.generation_id||null,
  interval_precision:'BOUNDED_BY_OBSERVATIONS_NO_DURATION_INFERENCE'});
 const priorInterruption=interrupted.includes(priorInteraction?.status)&&previous?.conversation_id===identity.conversation_id;
 if(priorInterruption&&interaction.status==='GENERATING')base.interruption_transition=transition(base.execution_evidence_source);
 let current;
 if(!file)return {record:{...base,status:'UNAVAILABLE',reason_code:identity.reason_code||'TRACE_BINDING_UNAVAILABLE',
   baseline:!previous?.trace_sample,bytes_total:null,delta_bytes:null,file_cursor:null},
  tracker:{status:'UNAVAILABLE',sampled_at:at,reason_code:identity.reason_code||'TRACE_BINDING_UNAVAILABLE',
   bytes_total:null,mtime_ms:null,file_identity:null}};
 try{
  const stat=fs.statSync(file);
  if(!stat.isFile())return {record:{...base,status:'UNAVAILABLE',reason_code:'TRACE_NOT_FILE',
    baseline:!previous?.trace_sample,bytes_total:null,delta_bytes:null,file_cursor:null},
   tracker:{status:'UNAVAILABLE',sampled_at:at,reason_code:'TRACE_NOT_FILE',
    bytes_total:null,mtime_ms:null,file_identity:null}};
  current={bytes_total:stat.size,mtime_ms:stat.mtimeMs,
   file_identity:sha([stat.dev,stat.ino,stat.birthtimeMs].join('|'))};
 }catch(error){
  const status=error.code==='ENOENT'?'UNAVAILABLE':'SAMPLE_FAILED';
  const reason=status==='UNAVAILABLE'?'TRACE_NOT_FOUND':
   String(error.code||'TRACE_STAT_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'TRACE_STAT_FAILED';
  const tracker={status,sampled_at:at,reason_code:reason,bytes_total:null,mtime_ms:null,file_identity:null};
  return {record:{...base,status,reason_code:reason,baseline:!previous?.trace_sample,
   bytes_total:null,delta_bytes:null,file_cursor:null},tracker};
 }
 const prior=previous?.trace_sample;
 const rotated=Boolean(prior&&prior.file_identity&&
  (prior.file_identity!==current.file_identity||current.bytes_total<prior.bytes_total));
 const baseline=!prior||!Number.isFinite(prior.bytes_total)||!Number.isFinite(prior.mtime_ms);
 const cursorChanged=!baseline&&!rotated&&
  (current.bytes_total!==prior.bytes_total||current.mtime_ms!==prior.mtime_ms);
 const status=rotated?'ROTATED':cursorChanged?'GROWING':'UNCHANGED';
 const deltaBytes=baseline||rotated?null:current.bytes_total-prior.bytes_total;
 const activeBytes=Number.isFinite(deltaBytes)&&deltaBytes>0;
 const record={...base,status,baseline,trace_activity_status:status,
   active_activity_observed:activeBytes||interaction.status==='GENERATING',reason_code:rotated?'TRACE_FILE_ROTATED':
   baseline?'BASELINE_CAPTURED':null,bytes_total:current.bytes_total,delta_bytes:deltaBytes,
   file_cursor:{identity:current.file_identity,size_bytes:current.bytes_total,mtime_ms:current.mtime_ms},
   cursor_changed:cursorChanged,
   execution_evidence_status:base.execution_evidence_status||
    (activeBytes?'ACTIVE_ACTIVITY_OBSERVED':'UNKNOWN'),
   execution_evidence_source:base.execution_evidence_source||
    (activeBytes?'PINNED_CURSOR_TOOLS_TRACE_STAT':null),
   activity_accounting:base.execution_evidence_status||activeBytes?'OBSERVED_STATUS_ONLY_NO_DURATION_INFERENCE':'UNKNOWN_NO_ACTIVE_TIME_CREDIT'};
 if(priorInterruption&&record.active_activity_observed&&!interrupted.includes(interaction.status))
  record.interruption_transition=transition(record.execution_evidence_source);
 return {record,tracker:{status,sampled_at:at,reason_code:record.reason_code,
   bytes_total:current.bytes_total,mtime_ms:current.mtime_ms,file_identity:current.file_identity}};
}
function appendTraceSamples(root,samples,tracker){
 let written=0,failed=0;
 for(const sample of samples){
  const day=sample.sampled_at.slice(0,10);
  const file=path.join(stateDir(root),'trace-samples',`${sample.task_token}.${day}.jsonl`);
  try{
   fs.mkdirSync(path.dirname(file),{recursive:true});
   fs.appendFileSync(file,JSON.stringify(sample)+'\n',{encoding:'utf8',flag:'a'});
   written++;
  }catch(error){
   failed++;
   const row=tracker.items?.[sample.task_token]?.trace_sample;
   if(row){row.log_status='WRITE_FAILED';row.log_error_code=
    String(error.code||'TRACE_SAMPLE_WRITE_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,40)||'TRACE_SAMPLE_WRITE_FAILED';}
  }
 }
 return {written,failed};
}
function nativePendingConversationObservation(root,task,receipt,binding,opts={}){
 const unknown=(reason,source='PRIMARY_CURSOR_CDP_TASK_MARKERS_READ_ONLY')=>({status:'UNKNOWN',
  reason_code:reason,source,observed_at:new Date().toISOString()});
 if(opts.nativePendingConversationObserver===false)return unknown('NATIVE_PENDING_OBSERVER_DISABLED');
 let value;
 try{
  if(typeof opts.nativePendingConversationObserver==='function')
   value=opts.nativePendingConversationObserver({task,receipt,binding});
  else{
   if(path.resolve(root)!==path.resolve(ROOT))return unknown('NATIVE_OBSERVER_NOT_CONFIGURED');
   const runner=path.join(__dirname,'..','driver','cursor-primary-task-runner.js');
   const result=cp.spawnSync(process.execPath,[runner,'observe-pending-conversation',receipt.task_token],
    {encoding:'utf8',timeout:25000,windowsHide:true,maxBuffer:64*1024});
   if(result.error)return unknown(String(result.error.code||'NATIVE_PENDING_OBSERVER_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,48));
   if(result.status!==0)return unknown('NATIVE_PENDING_OBSERVER_NONZERO');
   try{value=JSON.parse(result.stdout)}catch{return unknown('NATIVE_PENDING_OBSERVER_OUTPUT_INVALID')}
  }
 }catch(error){return unknown(String(error.code||error.message||'NATIVE_PENDING_OBSERVER_FAILED')
   .replace(/[^A-Z0-9_]/gi,'_').slice(0,48))}
 if(value?.ok!==true||value.stage!=='PENDING_CONVERSATION_OBSERVATION'||
    value.task_token!==receipt.task_token||value.task_id!==task.task_id||
    value.workspace_binding!=='EXACT_REGISTERED_TASK')return unknown('NATIVE_PENDING_OBSERVER_IDENTITY_MISMATCH');
 const allowed=new Set(['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING',
  'GENERATING','NO_NATIVE_INTERACTION_OBSERVED','UNKNOWN']);
 const validConversation=typeof value.conversation_id==='string'&&/^[a-f0-9-]{36}$/i.test(value.conversation_id);
 const exactMarkers=value.task_identity_source==='EXACT_TASK_AND_TOKEN_IN_SELECTED_CONVERSATION'&&
  value.task_marker_visible===true&&value.task_id_marker_visible===true&&
  value.task_marker_message_count===1&&value.selected_conversation_count===1&&
  value.no_focus===true&&value.focus_state_unchanged===true;
 if(!allowed.has(value.status)||!validConversation||!exactMarkers)
  return unknown(value.reason_code||(!validConversation?'PENDING_CONVERSATION_ID_UNVERIFIED':'TASK_MARKER_PROOF_INCOMPLETE'),
   typeof value.source==='string'?value.source:'PRIMARY_CURSOR_CDP_TASK_MARKERS_READ_ONLY');
 return {ok:true,status:value.status,reason_code:value.reason_code||null,
  source:value.source||'PRIMARY_CURSOR_CDP_TASK_MARKERS_READ_ONLY',observed_at:value.observed_at||new Date().toISOString(),
  conversation_id:value.conversation_id,task_identity_source:value.task_identity_source,
  task_marker_message_count:value.task_marker_message_count,selected_conversation_count:value.selected_conversation_count,
  question_surface:value.question_surface||'NOT_OBSERVED',question_option_count:value.question_option_count??null,
  generation_id:null,generation_bound:false,no_focus:true,focus_state_unchanged:true};
}
function reconcilePendingConversationBindings(root=ROOT,opts={}){
 const dir=path.join(root,'dispatches');let names=[];
 try{names=fs.readdirSync(dir).filter(name=>name.endsWith('.json'))}catch(error){
  if(error.code==='ENOENT')return {checked:0,bound:0,items:[]};
  return {checked:0,bound:0,items:[{status:'RECEIPT_SCAN_FAILED',error_code:String(error.code||'READ_FAILED').slice(0,40)}]};
 }
 const items=[];
 for(const name of names){
  const receiptFile=path.join(dir,name);let receipt,task;
  try{receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'))}catch{continue}
  if(receipt?.status!=='SUBMITTED'||receipt.conversation_id||receipt.conversation_binding_pending!==true)continue;
  const token=name.slice(0,-5),taskFile=path.join(root,'tasks',name);
  try{task=JSON.parse(fs.readFileSync(taskFile,'utf8'))}catch{items.push({task_token:token,status:'TASK_RECORD_UNAVAILABLE'});continue}
  if(receipt.task_token!==token||task.task_token!==token||receipt.task_id!==task.task_id||
     receipt.workspace!==task.workspace||receipt.no_retry!==true||typeof task.prompt!=='string'){
   items.push({task_token:token,status:'RECEIPT_TASK_IDENTITY_MISMATCH'});continue;
  }
  const state=read(path.join(root,'state',token+'.json'));
  if(state?.task_token!==token||!ALLOWED.has(state.state)){
   items.push({task_token:token,status:'TASK_STATE_NOT_ACTIVE'});continue;
  }
  let binding;
  try{binding=bindingStore.readTaskBinding(root,token)||bindingStore.legacyActiveBinding(root,token)}catch(error){
   items.push({task_token:token,status:'ACTIVE_BINDING_UNAVAILABLE',error_code:String(error.code||error.message||'BINDING_READ_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)});continue;
  }
  if(!binding||binding.task_token!==token||binding.task_id!==task.task_id||
     path.win32.resolve(binding.expected_workspace||'').toLowerCase()!==path.win32.resolve(task.workspace).toLowerCase()||
     binding.no_retry!==true||binding.state!=='ARMED'||
     !['PlanReady','BuildComplete','BuildAnomaly'].includes(binding.phase)){
   items.push({task_token:token,status:'ACTIVE_BINDING_SCOPE_MISMATCH'});continue;
  }
  const submittedAt=Date.parse(receipt.updated_at||'');
  if(!Number.isFinite(submittedAt)){items.push({task_token:token,status:'RECEIPT_TIME_INVALID'});continue}
  let match,proof=null,transcriptReason=null;
  try{match=userTranscript(token,task.task_id,submittedAt,task.prompt,opts.transcriptRoot||null,task.workspace)}
  catch(error){
   if(error?.message==='MULTIPLE_USER_TRANSCRIPTS'){
    items.push({task_token:token,status:'AMBIGUOUS'});continue;
   }
   transcriptReason=String(error?.code||error?.message||'TRANSCRIPT_UNAVAILABLE')
    .replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)||'TRANSCRIPT_UNAVAILABLE';
  }
  if(!match&&typeof binding.conversation_id==='string'&&/^[a-f0-9-]{36}$/i.test(binding.conversation_id))
   match={conversation_id:binding.conversation_id,proof_format:'EXACT_ACTIVE_WAKE_BINDING'};
  if(!match&&!opts.dryRun){
   const observed=nativePendingConversationObservation(root,task,receipt,binding,opts);
   if(observed.ok){match={conversation_id:observed.conversation_id,
    proof_format:'EXACT_TASK_AND_TOKEN_IN_SELECTED_CONVERSATION'};proof=observed;}
   else{items.push({task_token:token,status:'TRANSCRIPT_AND_NATIVE_BINDING_UNAVAILABLE',
    transcript_reason_code:transcriptReason,native_reason_code:observed.reason_code,
    source:observed.source,observed_at:observed.observed_at});continue}
  }
  if(!match){items.push({task_token:token,status:'TRANSCRIPT_NOT_YET_VISIBLE'});continue}
  if(binding.conversation_id&&binding.conversation_id!==match.conversation_id){
   items.push({task_token:token,status:'CONVERSATION_BINDING_CONFLICT'});continue;
  }
  if(opts.dryRun){items.push({task_token:token,status:'WOULD_BIND_UNIQUE_TRANSCRIPT'});continue}
  try{
   const currentText=fs.readFileSync(receiptFile,'utf8'),current=JSON.parse(currentText);
   if(current.task_token!==token||current.task_id!==task.task_id||current.workspace!==task.workspace||
      current.status!=='SUBMITTED'||current.no_retry!==true||
      current.conversation_id||current.conversation_binding_pending!==true)
    throw Error('RECEIPT_CHANGED_DURING_BINDING');
   if(!binding.conversation_id)writeTaskBinding(root,{...binding,conversation_id:match.conversation_id},
    {expectedTaskSha256:bindingDigest(binding)});
   const next={...current,conversation_id:match.conversation_id,conversation_binding_pending:false,
    conversation_binding:{kind:proof?'PRIMARY_CURSOR_CDP_TASK_MARKERS':
     match.proof_format==='EXACT_ACTIVE_WAKE_BINDING'?'EXACT_ACTIVE_WAKE_BINDING':'CURSOR_USER_TRANSCRIPT',
     proof_format:match.proof_format,observed_at:proof?.observed_at||new Date().toISOString(),
     ...(proof?{source:proof.source,native_status:proof.status,question_surface:proof.question_surface,
      question_option_count:proof.question_option_count,generation_id:null,generation_bound:false,
      task_marker_message_count:proof.task_marker_message_count,selected_conversation_count:proof.selected_conversation_count}:{} )}};
   atomic(receiptFile,next);
   items.push({task_token:token,status:proof?'BOUND_UNIQUE_NATIVE_TASK_MARKER':
    match.proof_format==='EXACT_ACTIVE_WAKE_BINDING'?'BOUND_FROM_ACTIVE_BINDING':'BOUND_UNIQUE_TRANSCRIPT',
    conversation_id:match.conversation_id,...(proof?{native_status:proof.status,source:proof.source,observed_at:proof.observed_at}:{})});
  }catch(error){items.push({task_token:token,status:'BINDING_WRITE_FAILED',
   error_code:String(error.code||error.message||'BINDING_WRITE_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)});}
 }
 return {checked:items.length,bound:items.filter(x=>
  ['BOUND_UNIQUE_TRANSCRIPT','BOUND_UNIQUE_NATIVE_TASK_MARKER','BOUND_FROM_ACTIVE_BINDING'].includes(x.status)).length,items};
}
function pendingFor(root,token){
 for(const dir of ['events','events/inflight']){
  const dirPath=path.join(root,dir);
  let files=[];try{files=fs.readdirSync(dirPath).filter(x=>x.endsWith('.json'))}catch{}
  for(const f of files){
   const e=read(path.join(dirPath,f));
   if(e?.task_token===token&&
      ['TASK_CONTROLLER_READY','TASK_CONTROLLER_STALL_WATCHDOG','TASK_CONTROLLER_INTERACTION_OBSERVED'].includes(e.event_type))return true;
  }
 }
 return false;
}
function inspect(root=ROOT,now=Date.now(),opts={}){
 const tracker=read(trackerFile(root))||{schema_version:1,items:{}};
 const previous=tracker.items||{},next={};
 const settings=read(settingsFile(root))||{};
 const beat=read(heartbeatFile(root))||{};
 const active=beat.active===true&&age(beat.at,now)<LEASE_MS;
 const paused=settings.paused===true;
 const jobs=[],alerts=[],interactionEvents=[],historical=[],traceSamples=[],transcriptErrors=[];
 let files=[];try{files=fs.readdirSync(path.join(root,'batch-ledgers')).filter(x=>x.endsWith('.json'))}catch{}
 const seen=new Set();
 for(const name of files){
  const batch=read(path.join(root,'batch-ledgers',name));
  if(!batch||batch.status!=='OPEN'||!Array.isArray(batch.tasks))continue;
  for(const row of batch.tasks){
   const token=row.task_token;
   if(!safe(token)||row.resolution||seen.has(token))continue;
   seen.add(token);
   const state=read(path.join(root,'state',token+'.json'));
   const receipt=read(path.join(root,'dispatches',token+'.json'));
   if(!state||!ALLOWED.has(state.state)||receipt?.status!=='SUBMITTED'||receipt.task_token!==token)continue;
   const start=Date.parse(receipt.updated_at||'');
   if(!Number.isFinite(start)||start>now)continue;
   const task=read(path.join(root,'tasks',token+'.json'));
   const outputs=(task?.deliverables||[]).slice(0,30).map(x=>{
    const p=safeOutput(task?.workspace,x);
    return p?{name:x,file:stat(p)}:{name:'invalid-path',file:null};
   });
   // The transcript is read-only; mtime+size tells whether tool execution is still evolving.
   const wakeBinding=read(path.join(root,'state','cursor-wake-binding.json'));
   const traceIdentity=resolveTraceIdentity(task,receipt,wakeBinding);
   const source=traceIdentity.conversation_id?transcriptPath(root,traceIdentity.conversation_id,opts.projectsRoot):null;
   const transcript=source?stat(source):null;
   const toolsSource=cursorToolTracePath(traceIdentity,opts.traceRoot);
   const toolsTrace=toolsSource?stat(toolsSource):null;
   const collection=stat(path.join(root,'collections',token+'.json'));
   const question=traceIdentity.conversation_id&&source?detectPendingAskQuestion(source):null;
   const interactionStatus=question?.status||'UNKNOWN';
   const questionObservationSource=question?.evidence_source||
    (traceIdentity.conversation_id?'BOUND_TRANSCRIPT_UNAVAILABLE':'NO_BOUND_TRANSCRIPT');
   const nativeInteraction=nativeInteractionObservation(root,task,receipt,wakeBinding,traceIdentity,{...opts,now});
   const nativeQuestionSurface=nativeInteraction.question_surface||question?.native_questions_surface||'NOT_OBSERVED';
   const waitingForAnswer=interactionStatus==='WAITING_FOR_ANSWER'||nativeInteraction.status==='WAITING_FOR_ANSWER';
   const signature=sha(JSON.stringify({state:state.state,outputs,transcript,toolsTrace,collection,
    interactionStatus,questionObservationSource,nativeQuestionSurface,nativeInteraction:nativeInteraction.status,
    nativeReason:nativeInteraction.reason_code,nativeQuestionOptions:nativeInteraction.question_option_count,
    nativeResumeCount:nativeInteraction.resume_control_count}));
   const candidate=[start,Date.parse(state.updated_at||'')];
   for(const x of outputs)if(x.file)candidate.push(x.file.mtime);
   if(transcript)candidate.push(transcript.mtime);
   if(toolsTrace)candidate.push(toolsTrace.mtime);
   if(collection)candidate.push(collection.mtime);
   const observedAt=Math.min(now,Math.max(start,...candidate.filter(Number.isFinite)));
   // Do not wake over ancient unresolved ledgers. Long jobs with recent output still qualify.
   if(now-observedAt>48*60*60_000){historical.push({token,batch_id:batch.batch_id,last_evidence_at:stamp(observedAt)});continue}
   const old=previous[token];
   const nativeEventStatus=['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(nativeInteraction.status)?
    nativeInteraction.status:null;
   const nativeEpisode=nativeEventStatus?(old?.native_interaction?.status===nativeEventStatus?
    (old.native_interaction.episode||1):(old?.native_interaction?.episode||0)+1):old?.native_interaction?.episode||0;
   const nativeEventId=nativeEventStatus?sha([token,traceIdentity.conversation_id,nativeEventStatus,
    nativeInteraction.reason_code||'',nativeEpisode].join('|')):null;
   const sampled=traceProgressSample(root,task,receipt,state,old,now,{...opts,interactionStatus,
    questionObservationSource,nativeQuestionSurface,nativeInteraction});
   traceSamples.push(sampled.record);
   const transcriptSample=sampleTranscriptErrors(source,{
    ...traceIdentity,task_id:task?.task_id||receipt?.task_id||null,task_token:token},old,now);
   transcriptErrors.push(...transcriptSample.errors);
   const changed=!old||old.signature!==signature;
   const lastProgress=changed?Math.max(start,observedAt):Math.min(now,Math.max(start,Date.parse(old.last_progress_at||'')||start));
   const lastAlert=old&&old.signature===signature?Date.parse(old.last_alert_at||''):NaN;
   const idle=now-lastProgress;
   const outstanding=pendingFor(root,token);
   const due=!waitingForAnswer&&idle>=STALE_MS&&!paused&&!active&&!outstanding&&
       (!Number.isFinite(lastAlert)||now-lastAlert>=REPEAT_MS);
   next[token]={signature,last_progress_at:stamp(lastProgress),last_alert_at:old?.signature===signature?old.last_alert_at||null:null,
     batch_id:batch.batch_id,state:state.state,conversation_id:traceIdentity.conversation_id,
     progress_kind:waitingForAnswer?'cursor-question':collection?'collection':toolsTrace?'cursor-tools':transcript?'cursor-transcript':outputs.some(x=>x.file)?'deliverables':'dispatch',
     interaction_status:interactionStatus,waiting_for_answer:waitingForAnswer,
     question_observation_source:questionObservationSource,native_question_surface:nativeQuestionSurface,
     native_interaction:{...nativeInteraction,event_id:nativeEventId,episode:nativeEpisode},
     trace_sample:sampled.tracker,transcript_cursor:transcriptSample.cursor};
   jobs.push({token,batch_id:batch.batch_id,state:state.state,idle_seconds:Math.max(0,Math.floor(idle/1000)),
    controller_lease:active,paused,pending_event:outstanding,alarm_due:due,
    progress_kind:waitingForAnswer?'cursor-question':collection?'collection':toolsTrace?'cursor-tools':transcript?'cursor-transcript':outputs.some(x=>x.file)?'deliverables':'dispatch',
    interaction_status:interactionStatus,waiting_for_answer:waitingForAnswer,
    question_observation_source:questionObservationSource,native_question_surface:nativeQuestionSurface,
    native_interaction_status:nativeInteraction.status,native_interaction_source:nativeInteraction.source,
    native_interaction_reason_code:nativeInteraction.reason_code,native_interaction_event_id:nativeEventId,
    native_resume_control_count:nativeInteraction.resume_control_count});
   if(nativeEventId&&old?.native_interaction?.event_id!==nativeEventId){
    interactionEvents.push({schema_version:1,event_type:'TASK_CONTROLLER_INTERACTION_OBSERVED',task_token:token,
     batch_id:batch.batch_id,detail:{reason:nativeEventStatus,source:nativeInteraction.source,
      observed_at:nativeInteraction.observed_at,conversation_id:traceIdentity.conversation_id,
      observed_signature:signature,
      generation_id:traceIdentity.generation_id||null,generation_bound:!!traceIdentity.generation_id,
      resume_control_count:nativeInteraction.resume_control_count??null,
      reason_code:nativeInteraction.reason_code||null,observation_id:nativeEventId,episode:nativeEpisode,
      no_auto_action:true,no_retry:true,task_outcome:'UNKNOWN'}});
   }
   if(due){
    const event={schema_version:1,event_type:EVENT_TYPE,task_token:token,batch_id:batch.batch_id,
      detail:{reason:'NO_PROVEN_PROGRESS_FOR_FIVE_MINUTES',source_state:state.state,
        elapsed_minutes:Math.floor(idle/60_000),threshold_minutes:5,observed_signature:signature,
        last_progress_at:stamp(lastProgress),no_retry:true,no_auto_stop:true}};
    alerts.push(event);
    next[token].last_alert_at=stamp(now);
   }
  }
 }
 return {status:{ok:true,checked_at:stamp(now),paused,reason:settings.reason||null,controller_lease:active,
   active_tasks:jobs.length,jobs,historical_unresolved:historical,alerts_due:alerts.length,
   interaction_events_due:interactionEvents.length,transcript_error_candidates:transcriptErrors.length},
  tracker:{schema_version:1,checked_at:stamp(now),items:next},alerts,interaction_events:interactionEvents,trace_samples:traceSamples,
  transcript_errors:transcriptErrors};
}
function emit(root,event,now=Date.now()){
 const dir=path.join(root,'events');fs.mkdirSync(dir,{recursive:true});
 if(event.event_type==='TASK_CONTROLLER_INTERACTION_OBSERVED'&&event.detail?.observation_id){
  for(const sub of ['', 'inflight', 'sent']){const base=path.join(dir,sub);let names=[];
   try{names=fs.readdirSync(base).filter(n=>n.endsWith('.json'))}catch{}
   for(const name of names){const candidate=path.join(base,name),old=read(candidate);
    if(old?.event_type===event.event_type&&old.task_token===event.task_token&&
      old.detail?.observation_id===event.detail.observation_id)return candidate;}}
 }
 const short=sha(event.event_type+'|'+event.task_token+'|'+event.detail.observed_signature+'|'+Math.floor(now/REPEAT_MS));
 const id=stamp(now).replace(/[:.]/g,'-')+'_'+process.pid+'_'+short;
 const file=path.join(dir,id+'.json');
 if(fs.existsSync(file))return file;
 atomic(file,{...event,event_id:id,emitted_at:stamp(now)});
 return file;
}
function planArtifactForBinding(root,binding,options={}){
 const dir=binding.plans_directory||path.join(os.homedir(),'.cursor','plans');
 if(typeof dir!=='string'||!path.isAbsolute(dir))return null;
 const planToken=binding.plan_token||binding.preflight?.manual_receipt?.plan_token||null;
 if(!planToken||!/^[A-Z0-9_]{12,110}$/.test(planToken))return null;
 let names=[];try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.plan.md'))}catch{return null}
 const candidates=[];
 for(const name of names.sort().reverse()){
  const file=path.join(dir,name);
  let content,st;
  try{content=fs.readFileSync(file,'utf8');st=fs.statSync(file)}catch{continue}
  const generationId=options.generation_id||(Array.isArray(options.responses)?options.responses:[]).find(r=>r.conversation_id===binding.conversation_id&&r.hook_event_name==="afterAgentResponse")?.generation_id||null;
  const match=continuationContract.planArtifactIdentity({content,path:file,sha256:options.plan_sha256,
    mtime_ms:st.mtimeMs},binding,{conversationId:binding.conversation_id,
    generationId,dispatch:options.dispatch});
  if(match)candidates.push({content,path:file,sha256:match.plan_sha256,mtime_ms:st.mtimeMs,
    response_time:match.response_time});
 }
 if(candidates.length!==1)return null;
 return candidates[0];
}
function handoffRowsForConversation(root,conversationId,traceRoot=TRACE_ROOT){
 const project=path.win32.basename(path.win32.normalize(root));
 const dir=path.join(traceRoot,project,conversationId||'','handoffs');
 const rows=[];
 try{for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.md')).sort()){
  const full=path.join(dir,name);
  const content=fs.readFileSync(full,'utf8');
  const gen=name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})/i)?.[1]||null;
  if(!gen)continue;
  const finalMatch=content.match(/##\s*4\.\s*Final Response[\s\S]*?(?=\n##\s|\s*$)/);
  rows.push({generation_id:gen,conversation_id:conversationId,
    timestamp:content.match(/\| Final Response \| (\d{4}-\d\d-\d\dT[^\s|]+) \|/)?.[1]||null,
    final_response_text:finalMatch?.[1]||''});
 }}catch{}
 return rows;
}
function dispatchEvidenceForBinding(root,binding){
 const file=path.join(root,'dispatches',binding.task_token+'.json');
 const dispatch=read(file);
 const plan=path.join(root,'dispatch-plans',binding.task_token+'.json');
 const planRecord=read(plan);
 const receipt=read(path.join(root,'state','dispatch-auto-runtime',binding.task_token+'.json'));
 if(!dispatch||dispatch.task_token!==binding.task_token)return null;
 const manifest=dispatch.manifest||planRecord||{};
 return {...dispatch,
   plan_token:dispatch.plan_token||manifest.plan_token||binding.plan_token||null,
   plan_sha256:dispatch.plan_sha256||manifest.plan_sha256||binding.preflight?.manual_receipt?.plan_sha256||null,
   plan_ready_generation:dispatch.plan_ready_generation||binding.preflight?.plan_ready_generation||null,
   runner_receive_result:receipt?.runner_receive_result||null};
}
function continuationDedupeFile(root,key){
 return path.join(root,'state','controller-watchdog','continuation-attempts',
   String(key).replace(/[^a-f0-9]/gi,'').slice(0,64)+'.json');
}
function projectIdForWorkspace(workspace) {
  if (typeof workspace !== 'string' || !path.win32.isAbsolute(workspace)) return null;
  const project = path.win32.basename(path.win32.normalize(workspace));
  return /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(project || '') ? project : null;
}
function assessContinuationRequired(root=ROOT,options={}){
 const leases=poolStore.configPath(root)?poolStore.readLeases(root):[];
 const activeLeases=leases.filter(l=>['ACTIVE','RESERVED'].includes(l.state));
 const tokens=options.task_token?[options.task_token]:
   (activeLeases.length?activeLeases.map(l=>l.task_token):
    (()=>{try{const a=bindingStore.readActiveBinding(root);return a?[a.task_token]:[]}catch{return []}})());
 if(!tokens.length)return {status:'NO_CONTINUATION_ELIGIBLE',no_retry:true,reason_code:'NO_ACTIVE_BINDING'};
 const assessments=[];
 for(const token of tokens){
  let binding;
  try{binding=bindingStore.readTaskBinding(root,token)||bindingStore.legacyActiveBinding(root,token)}catch{return {status:'NO_CONTINUATION_ELIGIBLE',no_retry:true,reason_code:'BINDING_INVALID'}}
  if(!binding||binding.state!=='ARMED'||binding.no_retry!==true||!['PlanReady','BuildComplete'].includes(binding.phase)||
     binding.task_token!==token)continue;
  const assessment=assessContinuationForBinding(root,binding,activeLeases,options);
  assessments.push(assessment);
 }
 if(!assessments.length)return {status:'NO_CONTINUATION_ELIGIBLE',no_retry:true,reason_code:'NO_ACTIVE_BINDING'};
 return assessments.length===1?assessments[0]:{status:'MULTI_TASK_CONTINUATION_ASSESSMENT',no_retry:true,
   task_count:assessments.length,assessments};
}
function registeredWakeTargetForBinding(binding, claim = null) {
 const b = claim?.binding || binding || {};
 const d = claim?.receiver_diagnostics || {};
 const expectedThreadTitle = d.expected_title || b.codex_thread_title || null;
 const observedThreadTitle = d.observed_title || null;
 const mismatch = claim?.status === 'TARGET_THREAD_OR_MODE_MISMATCH' ||
  claim?.receiver_status === 'TARGET_THREAD_OR_MODE_MISMATCH';
 return { read_only: true, slot_scoped: true, no_retry: true,
  codex_thread_id: b.codex_thread_id || null,
  codex_thread_title: expectedThreadTitle,
  workspace: b.expected_workspace || null,
  conversation_id: claim?.conversation_id || claim?.event?.conversation_id || b.conversation_id || null,
  model: claim?.model || claim?.event?.model || b.expected_model || null,
  observed_thread_title: observedThreadTitle,
  wake_send_state: claim?.receiver_send_attempted === true ? 'SEND_ATTEMPTED' : 'NOT_SENT',
  recipient_received: false,
  select_or_click_wrong_thread: false,
  mismatch };
}
function assessContinuationForBinding(root,binding,activeLeases,options){
 const lease=activeLeases.find(l=>l.task_token===binding.task_token)||null;
 const claimDir=path.join(root,'state','cursor-wake-event-claims');
 let names=[];try{names=fs.readdirSync(claimDir).filter(n=>n.endsWith('.json')).sort()}catch{}
 const claims=[];
 for(const name of names){
  const claim=read(path.join(claimDir,name));
  if(claim&&claim.task_token===binding.task_token&&claim.phase===binding.phase)claims.push({claim,file:path.join(claimDir,name)});
 }
 if(claims.length>1)return {status:'NO_CONTINUATION_ELIGIBLE',no_retry:true,reason_code:'MULTIPLE_CLAIMS_NO_SEND'};
 const settlements=[];
 try{for(const n of fs.readdirSync(path.join(root,'state','cursor-wake-failure-settlements')).filter(x=>x.endsWith('.json'))){
  const s=read(path.join(root,'state','cursor-wake-failure-settlements',n));if(s)settlements.push(s);
 }}catch{}
 const traceDir=path.join(options.traceRoot||TRACE_ROOT,path.win32.basename(binding.expected_workspace),binding.conversation_id||'');
 const responses=Array.isArray(options.responses)?options.responses:[];
 let transcript=Array.isArray(options.transcript)?options.transcript:[];
 if(responses.length===0){try{responses.push(...fs.readFileSync(path.join(traceDir,'responses.jsonl'),'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse))}catch{}}
 if(transcript.length===0){
  try{transcript=fs.readFileSync(path.join(path.dirname(traceDir),binding.conversation_id,binding.conversation_id+'.jsonl'),
   'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)}catch{}
  if(transcript.length===0){try{transcript=fs.readFileSync(path.join(traceDir,binding.conversation_id+'.jsonl'),
   'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)}catch{}}
 }
 const handoffs=options.handoffs||handoffRowsForConversation(root,binding.conversation_id,options.traceRoot||TRACE_ROOT);
 const dispatch=options.dispatch===null?null:(options.dispatch||dispatchEvidenceForBinding(root,binding));
 const task=options.task===null?null:(options.task||read(path.join(root,'tasks',binding.task_token+'.json')));
 let dedupeKey=continuationContract.claimIdFor(claims[0]?.claim||{},'');
 if(!dedupeKey){
  const evidenceSha='a'.repeat(64);
  const probe=continuationContract.buildObservedContinuationDetails({binding,decision:{
   status:'CONTINUATION_UNCLAIMED_REAL_TERMINAL',claim_id:null,send_state:'UNKNOWN',
   evidence_sha256:evidenceSha,conversation_id:binding.conversation_id,
   generation_id:responses.find(r=>r.conversation_id===binding.conversation_id&&r.hook_event_name==='afterAgentResponse')?.generation_id||null,
   model:null,plan_sha256:null}});
  dedupeKey=continuationContract.observedEventMessageId(probe)||'no-claim';
 }
 const dedupeFile=continuationDedupeFile(root,dedupeKey);
 const alreadyAttempted=fs.existsSync(dedupeFile);
 const escalateContinuation=(decision,details,claimFile=null,registeredTarget=null)=>{
  if(options.escalateContinuationRequired===false||options.dryRun)
   return {...decision,escalation_attempted:false,reason_code:'CONTINUATION_ELIGIBLE_NO_SEND'};
  if(alreadyAttempted)return {...decision,escalation_attempted:false,
   reason_code:'CONTINUATION_EVENT_ALREADY_ATTEMPTED_NO_RESEND',event_message_id:details?.observed_event_message_id||null};
  try{
   const escalator=options.escalateContinuationRequired||((c,f,o)=>require('../dispatcher/wake-failure-escalation.js')
     .escalateContinuationRequired(c,f,o));
   const result=details
     ? escalator(null,null,{dataRoot:root,...(options.escalationOptions||{}),
       observedContinuation:details,registeredTarget})
     : escalator(claims[0].claim,claimFile,{dataRoot:root,...(options.escalationOptions||{})});
   if(result?.code!=='CONTINUATION_IDENTITY_MISMATCH_NO_SEND'){
    try{fs.mkdirSync(path.dirname(dedupeFile),{recursive:true});
     fs.writeFileSync(dedupeFile,JSON.stringify({event_message_id:result?.event_message_id||null,
       observed_event_message_id:details?.observed_event_message_id||null,
       task_token:binding.task_token,phase:binding.phase,
       continuation_class:decision.continuation_class,no_retry:true,
       recorded_at:new Date().toISOString()})+'\n',{flag:'wx'});
    }catch(error){if(error.code!=='EEXIST')throw error}
   }
   return {...decision,escalation_attempted:true,code:String(result?.code||'ESCALATION_RESULT_UNKNOWN').slice(0,100),
     event_message_id:typeof result?.event_message_id==='string'?result.event_message_id:null,
     observed_event_message_id:details?.observed_event_message_id||null,
     recipient_received:false,recipient_processed:false};
  }catch(error){
   return {...decision,escalation_attempted:true,code:'ESCALATION_THROWN_NO_RETRY',
     error_code:String(error?.code||'ESCALATION_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80),
     recipient_received:false,recipient_processed:false};
  }
 };
 const wakeTarget=registeredWakeTargetForBinding(binding,claims[0]?.claim||null);
 if(claims.length===0){
 const planArtifact=options.planArtifact===null?null:(options.planArtifact||planArtifactForBinding(root,binding,{dispatch,responses,plan_sha256:dispatch?.plan_sha256||binding?.preflight?.manual_receipt?.plan_sha256||null}));
  const sameTaskLeases=activeLeases.filter(l=>l.task_token===binding.task_token);
  const distinctLeaseTasks=new Set(activeLeases.map(l=>l.task_token));
  const base={task_id:binding.task_id,task_token:binding.task_token,phase:binding.phase,
   already_attempted:alreadyAttempted,wake_target:wakeTarget,slot_released:false,wake_sent:false};
  const decision=continuationContract.classifyObservedContinuation({binding,lease:sameTaskLeases[0]||null,settlements,responses,
   transcript,handoffs,dispatch,task,planArtifact,claimPresent:false,
   observedFallbackOnly:sameTaskLeases.length>0&&distinctLeaseTasks.size>1});
  if(decision.status!=='CONTINUATION_UNCLAIMED_REAL_TERMINAL')
   return {...base,...decision,escalation_attempted:false};
  const projectId=options.projectId||projectIdForWorkspace(binding.expected_workspace);
  const registeredTarget=options.registeredTarget===null?null:
    (options.registeredTarget||continuationContract.registeredTargetFromBinding(binding,projectId,
      {lease,generation_id:decision.generation_id,plan_sha256:decision.plan_sha256}));
  const details=continuationContract.buildObservedContinuationDetails({binding,decision,
    registeredTarget:registeredTarget||undefined});
  if(!details||!details.registered_target||!continuationContract.observedEventMessageId(details))
   return {...base,...decision,status:'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND',escalation_attempted:false};
  const observedEventMessageId=continuationContract.observedEventMessageId(details);
  return {...base,...decision,observed_event_message_id:observedEventMessageId,
    ...escalateContinuation(decision,{...details,observed_event_message_id:observedEventMessageId},registeredTarget)};
 }
 const {claim,file}=claims[0];
 const decision=continuationContract.classifyContinuation({claim,claimFile:file,binding,lease,settlements,responses,transcript});
 if(!['CONTINUATION_PRE_SEND_REFUSAL','CONTINUATION_UNCLAIMED_REAL_TERMINAL'].includes(decision.status))
  return {...decision,task_id:binding.task_id,task_token:binding.task_token,phase:binding.phase,
   escalation_attempted:false,already_attempted:alreadyAttempted,wake_target:wakeTarget,
   slot_released:false,wake_sent:false};
 return {...decision,already_attempted:alreadyAttempted,task_id:binding.task_id,task_token:binding.task_token,
  phase:binding.phase,wake_target:wakeTarget,slot_released:false,wake_sent:false,
  ...escalateContinuation(decision,null,file)};
}
function cycle(root=ROOT,now=Date.now(),dry=false,opts={}){
 const conversationBindingReconciliation=reconcilePendingConversationBindings(root,{...opts,dryRun:dry});
 const result=inspect(root,now,opts);
 if(dry)return {...result.status,dry_run:true,events_emitted:0,conversation_binding_reconciliation:conversationBindingReconciliation};
 const sampleWrites=appendTraceSamples(root,result.trace_samples||[],result.tracker);
 const transcriptErrorWrites=appendTranscriptErrorEvents(root,result.transcript_errors||[],result.tracker);
 const files=[];
 for(const e of result.alerts)files.push(emit(root,e,now));
 for(const e of result.interaction_events||[])files.push(emit(root,e,now));
 atomic(trackerFile(root),result.tracker);
 const quotaOptions={...opts};
 if(path.resolve(root)===path.resolve(os.homedir(),'.cursor','controller-loop')&&!quotaOptions.publish)
  quotaOptions.publish=(item,file)=>require('../dispatcher/quota-escalation.js').publish(item,file,{dataRoot:root});
 let quotaObservation;
 try {quotaObservation=require('../core/cursor-quota-evidence.js').cycle(root,quotaOptions);}
 catch(e){quotaObservation={observed:0,published:0,code:'QUOTA_OBSERVATION_FAILED_NO_RETRY',
  error_code:String(e.code||'OBSERVATION_FAILED').replace(/[^A-Z0-9_]/gi,'').slice(0,40)};}
 const latePlanReconciliation=reconcileLatePlanClaims(root,{traceRoot:opts.traceRoot});
 const continuationAssessment=assessContinuationRequired(root,{...opts,traceRoot:opts.traceRoot,
   escalateContinuationRequired:opts.escalateContinuationRequired,
   assessContinuationRequired:opts.assessContinuationRequired});
 const outcome={...result.status,dry_run:false,events_emitted:files.length,event_files:files,
   trace_samples_written:sampleWrites.written,trace_sample_write_failures:sampleWrites.failed,
   transcript_error_records_written:transcriptErrorWrites.written,
   transcript_error_duplicate_records:transcriptErrorWrites.duplicates,
   transcript_error_write_failures:transcriptErrorWrites.failed,
   conversation_binding_reconciliation:conversationBindingReconciliation,
   quota_observation:quotaObservation,late_plan_reconciliation:latePlanReconciliation,
   continuation_assessment:continuationAssessment};
 atomic(lastFile(root),outcome);
 return outcome;
}
function command(cmd,args=[],root=ROOT){
 const now=Date.now();
 if(cmd==='status')return {settings:read(settingsFile(root))||{},heartbeat:read(heartbeatFile(root))||{},
  last:read(lastFile(root))||null};
 if(cmd==='pause'){
  const reason=args.join(' ').trim();
  if(!reason||reason.length>400)throw Error('PAUSE_REQUIRES_CONCISE_REASON');
  const o={schema_version:1,paused:true,reason,at:stamp(now)};atomic(settingsFile(root),o);
  return {ok:true,code:'PAUSED',...o};
 }
 if(cmd==='resume'){const o={schema_version:1,paused:false,reason:null,at:stamp(now)};
  atomic(settingsFile(root),o);return {ok:true,code:'RESUMED',...o}}
 if(cmd==='heartbeat'){
  const o={schema_version:1,active:true,at:stamp(now),lease_seconds:LEASE_MS/1000};
  atomic(heartbeatFile(root),o);return {ok:true,code:'CONTROLLER_ACTIVITY_RECORDED',expires_at:stamp(now+LEASE_MS)};
 }
 if(cmd==='idle'){const o={schema_version:1,active:false,at:stamp(now)};
  atomic(heartbeatFile(root),o);return {ok:true,code:'CONTROLLER_IDLE'}}
 if(cmd==='once'||cmd==='dry-run')return cycle(root,now,cmd==='dry-run');
 throw Error('USAGE: serve | once | dry-run | status | pause reason | resume | heartbeat | idle');
}
if(require.main===module){
 const [cmd='status',...args]=process.argv.slice(2);
 const run=()=>{try{const result=command('once');if(result.events_emitted)console.log(JSON.stringify(result))}
  catch(e){console.error('WATCHDOG_ERROR',e.stack||String(e))}};
 try{
  if(cmd==='serve')require('../core/runtime-observer-ownership.js').runObserver('controller-activity-watchdog',run,POLL_MS);
  else console.log(JSON.stringify(command(cmd,args),null,2));
 }catch(e){console.error(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1}
}
module.exports={EVENT_TYPE,STALE_MS,REPEAT_MS,LEASE_MS,safeOutput,traceProgressSample,resolveTraceIdentity,
 sampleTranscriptErrors,appendTranscriptErrorEvents,classifyTranscriptError,
 nativeInteractionObservation,reconcilePendingConversationBindings,assessContinuationRequired,inspect,cycle,command};
