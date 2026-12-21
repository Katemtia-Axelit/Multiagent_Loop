#!/usr/bin/env node
'use strict';
// Existing 60-second observer for Cursor-ChatGPT Controller.
// It never sends Cursor prompts, mutates formal task state, or retries a dispatch.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const { DATA_ROOT: ROOT, TRACE_ROOT } = require('../core/paths.js');
const { reconcileLatePlanClaims } = require('./cursor-hook-wake-consumer.js');
const { detectPendingAskQuestion } = require('../collect/controller-loop.js');
const { userTranscript } = require('../driver/cursor-primary-task-runner.js');
const { readActiveBinding, writeActiveBinding, bindingDigest } = require('../core/cursor-wake-binding-store.js');
const COMPONENT_VERSION=require('../../package.json').version;
const EVENT_TYPE='TASK_CONTROLLER_STALL_WATCHDOG';
const STALE_MS=5*60_000,REPEAT_MS=5*60_000,POLL_MS=60_000,LEASE_MS=120_000;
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
function traceProgressSample(root,task,receipt,state,previous,now,opts={}){
 const binding=read(path.join(root,'state','cursor-wake-binding.json'));
 const bound=binding?.task_token===receipt?.task_token&&
  binding?.conversation_id===receipt?.conversation_id;
 const file=cursorToolTracePath(receipt,opts.traceRoot);
 const at=stamp(now),base={schema_version:1,event_id:crypto.randomUUID(),
  task_token:receipt?.task_token||state?.task_token||null,task_id:task?.task_id||receipt?.task_id||null,
  run_id:receipt?.run_id||null,phase:bound?binding.phase||'UNKNOWN':'UNKNOWN',
  task_state:state?.state||'UNKNOWN',conversation_id:receipt?.conversation_id||null,
  generation_id:bound?(binding.generation_id||receipt?.generation_id||null):receipt?.generation_id||null,
  sampled_at:at,sample_interval_ms:POLL_MS,component_version:COMPONENT_VERSION,
  interaction_status:opts.interactionStatus||'UNKNOWN',
  source:'PINNED_CURSOR_TOOLS_TRACE_STAT',trace_content_read:false};
 let current;
 if(!file)return {record:{...base,status:'UNAVAILABLE',reason_code:'TRACE_BINDING_UNAVAILABLE',
   baseline:!previous?.trace_sample,bytes_total:null,delta_bytes:null,file_cursor:null},
  tracker:{status:'UNAVAILABLE',sampled_at:at,reason_code:'TRACE_BINDING_UNAVAILABLE',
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
 const record={...base,status,baseline,reason_code:rotated?'TRACE_FILE_ROTATED':
   baseline?'BASELINE_CAPTURED':null,bytes_total:current.bytes_total,delta_bytes:deltaBytes,
   file_cursor:{identity:current.file_identity,size_bytes:current.bytes_total,mtime_ms:current.mtime_ms},
   cursor_changed:cursorChanged};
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
  const submittedAt=Date.parse(receipt.updated_at||'');
  if(!Number.isFinite(submittedAt)){items.push({task_token:token,status:'RECEIPT_TIME_INVALID'});continue}
  let match;
  try{match=userTranscript(token,task.task_id,submittedAt,task.prompt,opts.transcriptRoot||null,task.workspace)}
  catch(error){items.push({task_token:token,status:error?.message==='MULTIPLE_USER_TRANSCRIPTS'?'AMBIGUOUS':'TRANSCRIPT_UNAVAILABLE'});continue}
  if(!match){items.push({task_token:token,status:'TRANSCRIPT_NOT_YET_VISIBLE'});continue}
  let binding;
  try{binding=readActiveBinding(root)}catch(error){
   items.push({task_token:token,status:'ACTIVE_BINDING_UNAVAILABLE',error_code:String(error.code||error.message||'BINDING_READ_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)});continue;
  }
  if(!binding||binding.task_token!==token||binding.task_id!==task.task_id||
     path.win32.resolve(binding.expected_workspace||'').toLowerCase()!==path.win32.resolve(task.workspace).toLowerCase()||
     binding.no_retry!==true||binding.state!=='ARMED'||
     !['PlanReady','BuildComplete','BuildAnomaly'].includes(binding.phase)){
   items.push({task_token:token,status:'ACTIVE_BINDING_SCOPE_MISMATCH'});continue;
  }
  if(binding.conversation_id&&binding.conversation_id!==match.conversation_id){
   items.push({task_token:token,status:'CONVERSATION_BINDING_CONFLICT'});continue;
  }
  if(opts.dryRun){items.push({task_token:token,status:'WOULD_BIND_UNIQUE_TRANSCRIPT'});continue}
  try{
   if(!binding.conversation_id)writeActiveBinding(root,{...binding,conversation_id:match.conversation_id},
    {expectedActiveSha256:bindingDigest(binding)});
   const currentText=fs.readFileSync(receiptFile,'utf8'),current=JSON.parse(currentText);
   if(current.task_token!==token||current.task_id!==task.task_id||current.workspace!==task.workspace||
      current.status!=='SUBMITTED'||current.no_retry!==true||
      (current.conversation_id&&current.conversation_id!==match.conversation_id))
    throw Error('RECEIPT_CHANGED_DURING_BINDING');
   if(!current.conversation_id){
    const next={...current,conversation_id:match.conversation_id,conversation_binding_pending:false,
     conversation_binding:{kind:'CURSOR_USER_TRANSCRIPT',proof_format:match.proof_format,
      observed_at:new Date().toISOString()}};
    atomic(receiptFile,next);
   }
   items.push({task_token:token,status:'BOUND_UNIQUE_TRANSCRIPT'});
  }catch(error){items.push({task_token:token,status:'BINDING_WRITE_FAILED',
   error_code:String(error.code||error.message||'BINDING_WRITE_FAILED').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,48)});}
 }
 return {checked:items.length,bound:items.filter(x=>x.status==='BOUND_UNIQUE_TRANSCRIPT').length,items};
}
function pendingFor(root,token){
 for(const dir of ['events','events/inflight']){
  const dirPath=path.join(root,dir);
  let files=[];try{files=fs.readdirSync(dirPath).filter(x=>x.endsWith('.json'))}catch{}
  for(const f of files){
   const e=read(path.join(dirPath,f));
   if(e?.task_token===token&&
      ['TASK_CONTROLLER_READY','TASK_CONTROLLER_STALL_WATCHDOG'].includes(e.event_type))return true;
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
 const jobs=[],alerts=[],historical=[],traceSamples=[];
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
   const source=transcriptPath(root,receipt.conversation_id,opts.projectsRoot);
   const transcript=source?stat(source):null;
   const toolsSource=cursorToolTracePath(receipt,opts.traceRoot);
   const toolsTrace=toolsSource?stat(toolsSource):null;
   const collection=stat(path.join(root,'collections',token+'.json'));
   const question=receipt.conversation_id&&source?detectPendingAskQuestion(source):null;
   const interactionStatus=question?.status||'UNKNOWN';
   const waitingForAnswer=interactionStatus==='WAITING_FOR_ANSWER';
   const signature=sha(JSON.stringify({state:state.state,outputs,transcript,toolsTrace,collection,interactionStatus}));
   const candidate=[start,Date.parse(state.updated_at||'')];
   for(const x of outputs)if(x.file)candidate.push(x.file.mtime);
   if(transcript)candidate.push(transcript.mtime);
   if(toolsTrace)candidate.push(toolsTrace.mtime);
   if(collection)candidate.push(collection.mtime);
   const observedAt=Math.min(now,Math.max(start,...candidate.filter(Number.isFinite)));
   // Do not wake over ancient unresolved ledgers. Long jobs with recent output still qualify.
   if(now-observedAt>48*60*60_000){historical.push({token,batch_id:batch.batch_id,last_evidence_at:stamp(observedAt)});continue}
   const old=previous[token];
   const sampled=traceProgressSample(root,task,receipt,state,old,now,{...opts,interactionStatus});
   traceSamples.push(sampled.record);
   const changed=!old||old.signature!==signature;
   const lastProgress=changed?Math.max(start,observedAt):Math.min(now,Math.max(start,Date.parse(old.last_progress_at||'')||start));
   const lastAlert=old&&old.signature===signature?Date.parse(old.last_alert_at||''):NaN;
   const idle=now-lastProgress;
   const outstanding=pendingFor(root,token);
   const due=!waitingForAnswer&&idle>=STALE_MS&&!paused&&!active&&!outstanding&&
       (!Number.isFinite(lastAlert)||now-lastAlert>=REPEAT_MS);
   next[token]={signature,last_progress_at:stamp(lastProgress),last_alert_at:old?.signature===signature?old.last_alert_at||null:null,
     batch_id:batch.batch_id,state:state.state,conversation_id:receipt.conversation_id,
     progress_kind:waitingForAnswer?'cursor-question':collection?'collection':toolsTrace?'cursor-tools':transcript?'cursor-transcript':outputs.some(x=>x.file)?'deliverables':'dispatch',
     interaction_status:interactionStatus,waiting_for_answer:waitingForAnswer,
     trace_sample:sampled.tracker};
   jobs.push({token,batch_id:batch.batch_id,state:state.state,idle_seconds:Math.max(0,Math.floor(idle/1000)),
    controller_lease:active,paused,pending_event:outstanding,alarm_due:due,
    progress_kind:waitingForAnswer?'cursor-question':collection?'collection':toolsTrace?'cursor-tools':transcript?'cursor-transcript':outputs.some(x=>x.file)?'deliverables':'dispatch',
    interaction_status:interactionStatus,waiting_for_answer:waitingForAnswer});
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
   active_tasks:jobs.length,jobs,historical_unresolved:historical,alerts_due:alerts.length},
  tracker:{schema_version:1,checked_at:stamp(now),items:next},alerts,trace_samples:traceSamples};
}
function emit(root,event,now=Date.now()){
 const dir=path.join(root,'events');fs.mkdirSync(dir,{recursive:true});
 const short=sha(event.task_token+'|'+event.detail.observed_signature+'|'+Math.floor(now/REPEAT_MS));
 const id=stamp(now).replace(/[:.]/g,'-')+'_'+process.pid+'_'+short;
 const file=path.join(dir,id+'.json');
 atomic(file,{...event,event_id:id,emitted_at:stamp(now)});
 return file;
}
function cycle(root=ROOT,now=Date.now(),dry=false,opts={}){
 const conversationBindingReconciliation=reconcilePendingConversationBindings(root,{...opts,dryRun:dry});
 const result=inspect(root,now,opts);
 if(dry)return {...result.status,dry_run:true,events_emitted:0,conversation_binding_reconciliation:conversationBindingReconciliation};
 const sampleWrites=appendTraceSamples(root,result.trace_samples||[],result.tracker);
 atomic(trackerFile(root),result.tracker);
 const files=[];
 for(const e of result.alerts)files.push(emit(root,e,now));
 const latePlanReconciliation=reconcileLatePlanClaims(root,{traceRoot:opts.traceRoot});
 const outcome={...result.status,dry_run:false,events_emitted:files.length,event_files:files,
   trace_samples_written:sampleWrites.written,trace_sample_write_failures:sampleWrites.failed,
   conversation_binding_reconciliation:conversationBindingReconciliation,
   late_plan_reconciliation:latePlanReconciliation};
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
  if(cmd==='serve'){run();setInterval(run,POLL_MS)}
  else console.log(JSON.stringify(command(cmd,args),null,2));
 }catch(e){console.error(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1}
}
module.exports={EVENT_TYPE,STALE_MS,REPEAT_MS,LEASE_MS,safeOutput,traceProgressSample,
 reconcilePendingConversationBindings,inspect,cycle,command};
