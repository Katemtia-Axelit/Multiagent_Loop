#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path');
const { DATA_ROOT: ROOT, PROJECTS_ROOT: PROJECTS } = require('../core/paths.js');
const { readTaskBinding } = require('../core/cursor-wake-binding-store.js');
const { classifySlotContinuation } = require('../core/cursor-terminal-evidence.js');
const STATES=path.join(ROOT,'state'), REVIEWS=path.join(ROOT,'reviews'), TASKS=path.join(ROOT,'tasks');
const terminal=new Set(['CONTROLLER_READY','DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF','TOKEN_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH']);
function json(p){try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}}
function listJson(d){try{return fs.readdirSync(d).filter(x=>x.endsWith('.json')).map(x=>path.join(d,x))}catch{return[]}}
function walk(d,out=[]){let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return out}for(const e of es){const p=path.join(d,e.name);if(e.isDirectory()){if(e.name!=='subagents')walk(p,out)}else if(e.isFile()&&e.name.endsWith('.jsonl')&&p.includes(path.sep+'agent-transcripts'+path.sep))out.push(p)}return out}
function containsNearStart(p,t){try{const fd=fs.openSync(p,'r'),st=fs.fstatSync(fd),n=Math.min(st.size,262144),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,0);fs.closeSync(fd);return b.toString('utf8').includes(t)}catch{return false}}
function findTranscript(t){const m=walk(PROJECTS).filter(p=>containsNearStart(p,t)).map(p=>({p,m:fs.statSync(p).mtimeMs})).sort((a,b)=>b.m-a.m);return m[0]?.p||null}
function askState(p){if(!p)return null;const rows=[];for(const l of fs.readFileSync(p,'utf8').split(/\r?\n/)){try{if(l.trim())rows.push(JSON.parse(l))}catch{}}let ask=null,idx=-1;for(let i=0;i<rows.length;i++){const r=rows[i];if(r?.role!=='assistant'||!Array.isArray(r?.message?.content))continue;for(const x of r.message.content){if(x?.type==='tool_use'&&x?.name==='AskQuestion'){ask=x.input||{};idx=i}}}if(!ask)return null;let progressed=false;for(let i=idx+1;i<rows.length;i++){const r=rows[i];if(r&&(r.role==='assistant'||r.role==='user')){progressed=true;break}}return {pending:!progressed,input:ask,transcript:p}}

function readJsonStrict(file){try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>1024*1024)return null;return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function normalizeWorkspace(value){try{return path.resolve(String(value||'')).replace(/[\\/]+$/,'').toLowerCase()}catch{return ''}}
function networkRecoveryHandoff(token,{root=ROOT,projectsRoot=PROJECTS}={}){
 if(typeof token!=='string'||!/^[A-Z0-9_]{12,110}$/.test(token))return {ok:false,code:'TASK_TOKEN_INVALID'};
 const state=readJsonStrict(path.join(root,'state',token+'.json'));
 const task=readJsonStrict(path.join(root,'tasks',token+'.json'));
 const receipt=readJsonStrict(path.join(root,'dispatches',token+'.json'));
 if(!state||state.task_token!==token||!task||task.task_token!==token||!receipt||receipt.task_token!==token)
  return {ok:false,code:'TASK_RECORDS_MISSING_OR_MISMATCHED'};
 if(!['DISPATCHED','RUNNING'].includes(state.state))
  return {ok:true,code:state.state==='NEEDS_CONTROLLER_DECISION'?'NETWORK_RECOVERY_SUPPRESSED_PENDING_QUESTION':'NETWORK_RECOVERY_NOT_ACTIVE',candidate:false};
 if(receipt.status!=='SUBMITTED'||receipt.no_retry!==true||receipt.task_id!==task.task_id||
    normalizeWorkspace(receipt.workspace)!==normalizeWorkspace(task.workspace))
  return {ok:false,code:'DISPATCH_RECEIPT_BINDING_INVALID'};
 if(receipt.pool_identity?.worker_id){
  const lease=require('../core/worker-pool-store.js').readLease(root,receipt.pool_identity.worker_id);
  const poolIdentity=receipt.pool_identity;
  const targetFields=['browser_key','target_key','window_id','cdp_page_id'];
  const targetMismatch=targetFields.some(f=>lease[f]!==undefined&&poolIdentity[f]!==undefined&&lease[f]!==poolIdentity[f]);
  if(!lease||lease.task_token!==token||lease.task_id!==task.task_id||
     lease.identity_sha256!==poolIdentity.identity_sha256||targetMismatch||
     path.resolve(lease.workspace_path).toLowerCase()!==path.resolve(task.workspace).toLowerCase())
   return {ok:false,code:'POOL_RECEIPT_IDENTITY_MISMATCH'};
 }
 let binding;
 try{binding=readTaskBinding(root,token)}catch{return {ok:false,code:'TASK_BINDING_INVALID'}}
 if(!binding||binding.task_id!==task.task_id||binding.task_token!==token||
    normalizeWorkspace(binding.expected_workspace)!==normalizeWorkspace(task.workspace)||
    !binding.conversation_id||(receipt.conversation_id&&binding.conversation_id!==receipt.conversation_id))
  return {ok:true,code:'NETWORK_RECOVERY_IDENTITY_UNKNOWN',candidate:false};
 const log=path.join(root,'state','controller-watchdog','transcript-errors',token+'.jsonl');
 let rows=[];
 try{const st=fs.statSync(log);if(!st.isFile()||st.size>4*1024*1024)return {ok:true,code:'NETWORK_ERROR_LOG_TOO_LARGE',candidate:false};
  rows=fs.readFileSync(log,'utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line))}
 catch(error){return {ok:true,code:error.code==='ENOENT'?'NO_NETWORK_ERROR_EVIDENCE':'NETWORK_ERROR_LOG_UNAVAILABLE',candidate:false}}
 const candidates=rows.filter(row=>row?.schema_version===1&&row.event_type==='CURSOR_TURN_ERROR_OBSERVED'&&
  row.task_token===token&&row.task_id===task.task_id&&row.conversation_id===binding.conversation_id&&
  row.error_category==='NETWORK_TRANSPORT'&&row.no_retry===true&&row.task_outcome==='UNKNOWN'&&
  row.source==='PINNED_CURSOR_AGENT_TRANSCRIPT_JSONL'&&Number.isSafeInteger(row.line_offset_bytes)&&row.line_offset_bytes>=0&&
  Number.isFinite(Date.parse(row.observed_at||'')));
 if(!candidates.length)return {ok:true,code:'NO_NETWORK_ERROR_EVIDENCE',candidate:false};
 const candidate=candidates.sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at)||a.line_offset_bytes-b.line_offset_bytes).at(-1);
 let projectsReal,transcriptCandidates=[];
 try{
  projectsReal=fs.realpathSync(projectsRoot);
  for(const entry of fs.readdirSync(projectsReal,{withFileTypes:true}))if(entry.isDirectory()){
   const candidatePath=path.join(projectsReal,entry.name,'agent-transcripts',binding.conversation_id,binding.conversation_id+'.jsonl');
   try{if(fs.lstatSync(candidatePath).isFile())transcriptCandidates.push(fs.realpathSync(candidatePath))}catch{}
  }
 }catch{return {ok:true,code:'BOUND_TRANSCRIPT_UNAVAILABLE',candidate:false}}
 if(transcriptCandidates.length!==1)return {ok:true,code:transcriptCandidates.length?'BOUND_TRANSCRIPT_AMBIGUOUS':'BOUND_TRANSCRIPT_UNAVAILABLE',candidate:false};
 const transcript=transcriptCandidates[0];
 const rel=path.relative(projectsReal,transcript);
 if(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel))return {ok:true,code:'BOUND_TRANSCRIPT_OUTSIDE_ROOT',candidate:false};
 let stat,fd,line='';
 try{
  stat=fs.statSync(transcript);if(!stat.isFile()||stat.size<=candidate.line_offset_bytes)return {ok:true,code:'BOUND_TRANSCRIPT_CHANGED_OR_UNREADABLE',candidate:false};
  fd=fs.openSync(transcript,'r');const buf=Buffer.alloc(65536),n=fs.readSync(fd,buf,0,buf.length,candidate.line_offset_bytes);
  const end=buf.subarray(0,n).indexOf(0x0a);if(end<0)return {ok:true,code:'BOUND_TRANSCRIPT_ERROR_ROW_UNAVAILABLE',candidate:false};
  line=buf.subarray(0,end).toString('utf8');
 }catch{return {ok:true,code:'BOUND_TRANSCRIPT_ERROR_ROW_UNAVAILABLE',candidate:false}}
 finally{if(fd!==undefined)try{fs.closeSync(fd)}catch{}}
 let errorRow;try{errorRow=JSON.parse(line)}catch{return {ok:true,code:'BOUND_TRANSCRIPT_ERROR_ROW_INVALID',candidate:false}}
 const networkError=/connection failed repeatedly|\b(?:network|connection) (?:error|failed|lost|closed|reset|timed out)\b|\bERR_(?:NETWORK|CONNECTION_[A-Z_]+)\b/i;
 if(errorRow?.type!=='turn_ended'||errorRow.status!=='error'||!networkError.test(String(errorRow.error||'')))
  return {ok:true,code:'BOUND_TRANSCRIPT_ERROR_ROW_MISMATCH',candidate:false};
 const verifiedErrorCode=/connection failed repeatedly/i.test(String(errorRow.error||''))?
  'CURSOR_CONNECTION_FAILED_REPEATEDLY':'CURSOR_NETWORK_OR_CONNECTION_ERROR';
 if(candidate.error_code!==verifiedErrorCode)return {ok:true,code:'BOUND_TRANSCRIPT_ERROR_CLASSIFICATION_MISMATCH',candidate:false};
 // A later terminal row supersedes a historical error. Never offer Resume for a resolved turn.
 let latestTerminal=null;
 try{
  const tailStart=Math.max(0,stat.size-1024*1024),tailBytes=Buffer.alloc(stat.size-tailStart);
  fd=fs.openSync(transcript,'r');fs.readSync(fd,tailBytes,0,tailBytes.length,tailStart);fs.closeSync(fd);fd=undefined;
  const tail=tailBytes.toString('utf8');let offset=tailStart,activityAfterError=false;
  for(const raw of tail.split(/\r?\n/)){
   const rowOffset=offset;offset+=Buffer.byteLength(raw,'utf8')+1;
   try{const row=JSON.parse(raw);if(rowOffset>candidate.line_offset_bytes&&row?.type==='turn_started')activityAfterError=true;
    if(row?.type==='turn_ended')latestTerminal=row}catch{}
  }
  if(activityAfterError)return {ok:true,code:'NETWORK_FAILURE_SUPERSEDED_BY_LATER_TURN',candidate:false};
 }catch{return {ok:true,code:'BOUND_TRANSCRIPT_TAIL_UNAVAILABLE',candidate:false}}
 if(latestTerminal?.type!=='turn_ended'||latestTerminal.status!=='error'||!networkError.test(String(latestTerminal.error||'')))
  return {ok:true,code:'NETWORK_FAILURE_SUPERSEDED_OR_UNCONFIRMED',candidate:false};
 return {ok:true,code:'NETWORK_RESUME_REVIEW_REQUIRED',candidate:true,task_id:task.task_id,task_token:token,
  conversation_id:binding.conversation_id,generation_id:null,phase:candidate.phase||'UNKNOWN',event_id:candidate.event_id,
  error_code:candidate.error_code,error_category:candidate.error_category,observed_at:candidate.observed_at,
  transcript_event_timestamp:null,task_outcome:'UNKNOWN',no_retry:true,
  action:'VERIFY_CURRENT_SAME_SESSION_RESUME_ONLY',requires_current_ui_verification:true,auto_resume:false};
}
function questionHandoff(token,{root=ROOT,includeQuestion=false,projectsRoot=PROJECTS}={}){
 if(typeof token!=='string'||!/^[A-Z0-9_]{12,110}$/.test(token))return {ok:false,code:'TASK_TOKEN_INVALID'};
 const state=readJsonStrict(path.join(root,'state',token+'.json'));
 const task=readJsonStrict(path.join(root,'tasks',token+'.json'));
 const receipt=readJsonStrict(path.join(root,'dispatches',token+'.json'));
 if(!state||state.task_token!==token||!task||task.task_token!==token||!receipt||receipt.task_token!==token)
  return {ok:false,code:'TASK_RECORDS_MISSING_OR_MISMATCHED'};
 if(state.state!=='NEEDS_CONTROLLER_DECISION'||state.detail?.reason!=='CURSOR_ASK_QUESTION'||
    !state.detail?.question||typeof state.detail.question!=='object')
  return {ok:false,code:'QUESTION_NOT_CURRENTLY_PENDING'};
 if(receipt.status!=='SUBMITTED'||receipt.no_retry!==true||receipt.task_id!==task.task_id||
    normalizeWorkspace(receipt.workspace)!==normalizeWorkspace(task.workspace))
  return {ok:false,code:'DISPATCH_RECEIPT_BINDING_INVALID'};
 if(receipt.pool_identity?.worker_id){
  const lease=require('../core/worker-pool-store.js').readLease(root,receipt.pool_identity.worker_id);
  const poolIdentity=receipt.pool_identity;
  const targetFields=['browser_key','target_key','window_id','cdp_page_id'];
  const targetMismatch=targetFields.some(f=>lease[f]!==undefined&&poolIdentity[f]!==undefined&&lease[f]!==poolIdentity[f]);
  if(!lease||lease.task_token!==token||lease.task_id!==task.task_id||
     lease.identity_sha256!==poolIdentity.identity_sha256||targetMismatch||
     path.resolve(lease.workspace_path).toLowerCase()!==path.resolve(task.workspace).toLowerCase())
   return {ok:false,code:'POOL_RECEIPT_IDENTITY_MISMATCH'};
 }
 let binding;
 try{binding=readTaskBinding(root,token)}catch{return {ok:false,code:'TASK_BINDING_INVALID'}}
 if(!binding||binding.task_id!==task.task_id||binding.task_token!==token||
    normalizeWorkspace(binding.expected_workspace)!==normalizeWorkspace(task.workspace)||
    !binding.conversation_id||!binding.generation_id||
    (receipt.conversation_id&&receipt.conversation_id!==binding.conversation_id)||
    (receipt.generation_id&&receipt.generation_id!==binding.generation_id))
  return {ok:false,code:'TASK_SESSION_BINDING_UNVERIFIED'};
 const transcript=state.detail.transcript_path;
 let transcriptRoot,absolute;
 try{transcriptRoot=fs.realpathSync(projectsRoot);absolute=fs.realpathSync(String(transcript||''))}catch{return {ok:false,code:'QUESTION_TRANSCRIPT_UNAVAILABLE'}}
 const relative=path.relative(transcriptRoot,absolute);
 const parts=relative.split(path.sep);
 if(!transcript||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative)||
    !parts.includes('agent-transcripts')||!parts.includes(binding.conversation_id))
  return {ok:false,code:'QUESTION_TRANSCRIPT_BINDING_MISMATCH'};
 const live=askState(transcript);
 if(!live?.pending||JSON.stringify(live.input)!==JSON.stringify(state.detail.question))
  return {ok:false,code:'QUESTION_NO_LONGER_CURRENT'};
 const locations=['events','events/inflight','events/sent'];
 const matches=[];
 for(const rel of locations){const dir=path.join(root,rel);let names=[];try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.json'))}catch{}
  for(const name of names){const file=path.join(dir,name),event=readJsonStrict(file);
   if(event?.event_type==='TASK_NEEDS_CONTROLLER_DECISION'&&event.task_token===token&&
      event.detail?.reason==='CURSOR_ASK_QUESTION'&&
      event.detail?.transcript_path===transcript&&
      Number.isFinite(Date.parse(event.emitted_at||''))&&
      Date.parse(event.emitted_at)>=Date.parse(state.updated_at||'')&&
      JSON.stringify(event.detail?.question)===JSON.stringify(state.detail.question))
    matches.push({event,file,delivery_state:rel==='events'?'PENDING':rel==='events/inflight'?'IN_FLIGHT':'SENT'});
  }
 }
 if(matches.length!==1)return {ok:false,code:matches.length?'QUESTION_EVENT_AMBIGUOUS':'QUESTION_EVENT_NOT_FOUND',matches:matches.length};
 const match=matches[0];
 const result={ok:true,code:'QUESTION_HANDOFF_AVAILABLE',task_id:task.task_id,task_token:token,
  run_id:binding.run_id||receipt.run_id||null,workspace:task.workspace,conversation_id:binding.conversation_id,
  generation_id:binding.generation_id,original_codex_thread_id:binding.codex_thread_id||null,
  event_id:match.event.event_id||path.basename(match.file,'.json'),event_state:match.delivery_state,
  question_available:true,question_included:includeQuestion};
 if(includeQuestion)result.question=state.detail.question;
 return result;
}
if(require.main===module){
const args=process.argv.slice(2);
if(args[0]==='question'){
 const tokenIndex=args.indexOf('--token'),token=tokenIndex>=0?args[tokenIndex+1]:null;
 const result=questionHandoff(token,{includeQuestion:args.includes('--include-question')});
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
 if(!result.ok)process.exitCode=1;
 process.exit();
}
if(args[0]==='network-recovery'){
 const tokenIndex=args.indexOf('--token'),token=tokenIndex>=0?args[tokenIndex+1]:null;
 const result=networkRecoveryHandoff(token);
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
 if(!result.ok)process.exitCode=1;
 process.exit();
}
let allowedTokens=null;
const tokenIdx=args.indexOf('--token');
if(tokenIdx>=0&&args[tokenIdx+1]) allowedTokens=new Set([args[tokenIdx+1]]);
const batchIdx=args.indexOf('--batch');
if(batchIdx>=0&&args[batchIdx+1]){
  const bp=path.join(ROOT,'batch-ledgers',String(args[batchIdx+1]).replace(/[^A-Za-z0-9_.-]+/g,'_')+'.json');
  const b=json(bp);
  if(!b){console.error(JSON.stringify({ok:false,code:'UNKNOWN_BATCH',path:bp},null,2));process.exit(1)}
  allowedTokens=new Set((b.tasks||[]).map(t=>t.token||t.task_token).filter(Boolean));
}
const rows=[];
for(const sp of listJson(STATES)){const s=json(sp);if(!s?.task_token)continue;const token=s.task_token;if(allowedTokens&&!allowedTokens.has(token))continue;const review=json(path.join(REVIEWS,path.basename(sp)));let action=null,liveQuestion=null,nativeInteraction=null;
 if(s.state==='NEEDS_CONTROLLER_DECISION'){action='ANSWER_CURSOR_QUESTION'}
 else if(s.state==='CONTROLLER_READY'&&!review){action='REVIEW_RESULT'}
 else if(['DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF','TOKEN_MISMATCH','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT'].includes(s.state)){action='RESOLVE_FAILURE'}
 else if(['DISPATCHED','RUNNING'].includes(s.state)){const tp=findTranscript(token);liveQuestion=askState(tp);if(liveQuestion?.pending)action='ANSWER_CURSOR_QUESTION'}
  if(!action&&['DISPATCHED','RUNNING'].includes(s.state)){
   const recovery=networkRecoveryHandoff(token);
   if(recovery.ok&&recovery.candidate)action='VERIFY_NETWORK_RESUME';
  }
  if(!action&&['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(s.state)){
   const tracker=json(path.join(ROOT,'state','controller-watchdog','tracker.json'));
   const observed=tracker?.items?.[token]?.native_interaction;
   const task=json(path.join(TASKS,token+'.json')),receipt=json(path.join(ROOT,'dispatches',token+'.json'));
   let binding=null;try{binding=readTaskBinding(ROOT,token)}catch{}
   const boundConversation=receipt?.conversation_id||binding?.conversation_id;
   if(task?.task_token===token&&receipt?.task_token===token&&receipt.status==='SUBMITTED'&&receipt.no_retry===true&&
      receipt.task_id===task.task_id&&normalizeWorkspace(receipt.workspace)===normalizeWorkspace(task.workspace)&&
      binding?.task_id===task.task_id&&binding.task_token===token&&binding.state==='ARMED'&&binding.no_retry===true&&
      normalizeWorkspace(binding.expected_workspace)===normalizeWorkspace(task.workspace)&&
      (!receipt.conversation_id||!binding.conversation_id||receipt.conversation_id===binding.conversation_id)&&
      boundConversation===observed?.conversation_id&&observed&&observed.task_outcome==='UNKNOWN'&&observed.no_retry===true&&
      ['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(observed.status)&&
      observed.conversation_id&&observed.event_id){
    nativeInteraction={status:observed.status,source:observed.source,observed_at:observed.observed_at,
     conversation_id:observed.conversation_id,generation_id:observed.generation_id||null,
     resume_control_count:observed.resume_control_count??null,event_id:observed.event_id};
    if(observed.status==='NETWORK_FAILURE_VISIBLE'&&observed.resume_control_count===1)
     nativeInteraction.supported_one_shot_resume_command='node src/driver/cursor-primary-task-runner.js resume-network-once '+token+' '+observed.event_id;
    action=observed.status==='WAITING_FOR_ANSWER'?'INSPECT_NATIVE_QUESTION':'VERIFY_NATIVE_RECOVERY_STATE';
   }
  }
  if(action)rows.push({task_token:token,state:s.state,action,review:review?.decision||null,
   question:liveQuestion?.input||s.detail?.question||null,native_interaction:nativeInteraction,
   ...(['CONTROLLER_READY','DISPATCHED','RUNNING'].includes(s.state)?{
    slot_continuation:classifySlotContinuation(ROOT,token,{traceRoot:undefined,projectsRoot:PROJECTS})}:{}),
   updated_at:s.updated_at||null})
}
rows.sort((a,b)=>String(a.updated_at).localeCompare(String(b.updated_at)));
console.log(JSON.stringify({ok:true,code:'CONTROLLER_INBOX',count:rows.length,items:rows},null,2));
}
 module.exports={questionHandoff,networkRecoveryHandoff};
