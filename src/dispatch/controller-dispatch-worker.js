#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const ROOT = process.env.CONTROLLER_LOOP_ROOT || __dirname;
let readTaskBinding=null,legacyActiveBinding=null;
try{
 ({readTaskBinding,legacyActiveBinding}=require('../core/cursor-wake-binding-store.js'));
}catch{}
if(!readTaskBinding&&process.env.CONTROLLER_LOOP_CODE_ROOT){
 const codeRoot=path.resolve(process.env.CONTROLLER_LOOP_CODE_ROOT);
 const store=path.join(codeRoot,'src','core','cursor-wake-binding-store.js');
 if(fs.existsSync(store))({readTaskBinding,legacyActiveBinding}=require(store));
}
/**
 * Resolve a sibling script. This module is copied into the runtime data root
 * on its own, so its siblings may be either next to it or in the code tree.
 *
 * The code tree is located relative to this file when this module still
 * lives in the repository, and falls back to the runtime data root when it
 * has been copied out to run.
 */
function resolveSibling(name){
  const local=path.join(__dirname,name);
  if(fs.existsSync(local))return local;
  const rel=name.includes('controller-loop')?['collect']:['driver'];
  const candidate=path.join(__dirname,'..','..','src',...rel,name);
  if(fs.existsSync(candidate))return candidate;
  return local;
}
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const token=process.argv[2];
if(!TOKEN.test(token||'')){process.stderr.write('INVALID_TOKEN\n');process.exit(2)}
const runtimeFile=path.join(ROOT,'state','dispatch-auto-runtime',token+'.json');
const logDir=path.join(ROOT,'logs','dispatch-workers');
const logFile=path.join(logDir,token+'.log');
const receiptFile=path.join(ROOT,'dispatches',token+'.json');
const taskFile=path.join(ROOT,'tasks',token+'.json');
const stateFile=path.join(ROOT,'state',token+'.json');
function read(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
const FAILURE_TEXT_MAX=8192;
function safeFailureText(value){
 return String(value||'')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [REDACTED]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,})\b/g,'[REDACTED_TOKEN]')
  .replace(/\b(api[_-]?key|password|secret|access[_-]?token)\b(\s*[:=]\s*)([^\s,;]+)/gi,'$1$2[REDACTED]')
  .replace(/\b[A-Za-z]:\\[^\r\n]*/g,'[PATH]')
  .slice(-FAILURE_TEXT_MAX);
}
function controllerFailureDetails(args,result,reason,errorOverride=null){
 const error=result?.error||errorOverride,task=read(taskFile),receipt=read(receiptFile);
 let componentSha256=null;
 try{componentSha256=crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex').toUpperCase()}catch{}
 const rawMessage=String(error?.message||reason||'CONTROLLER_TOOL_FAILED');
 const rawStack=String(error?.stack||'');
 const rawStderr=String(result?.stderr||'');
 return {schema_version:1,component:'controller-dispatch-worker',component_sha256:componentSha256,
  node_version:process.version,task_id:task?.task_id||null,task_token:token,run_id:receipt?.run_id||task?.run_id||null,
  phase:'RUNNER_RECEIPT_RECONCILIATION',operation:['mark','dispatch-event'].includes(args?.[0])?args[0]:'UNKNOWN',
  captured_at:new Date().toISOString(),reason,
  exit_code:typeof result?.status==='number'?result.status:null,
  signal:typeof result?.signal==='string'?result.signal.slice(0,40):null,
  error_code:typeof error?.code==='string'?error.code.replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80):null,
  exception_name:typeof error?.name==='string'?error.name.replace(/[^A-Za-z0-9_.-]/g,'').slice(0,80):null,
  message:safeFailureText(rawMessage)||null,stack_excerpt:safeFailureText(rawStack)||null,
  stderr_excerpt:safeFailureText(rawStderr)||null,
  text_truncated:[rawMessage,rawStack,rawStderr].some(x=>x.length>FAILURE_TEXT_MAX)};
}
function controllerFailure(args,result,reason){
 const error=new Error(reason+':'+(typeof result?.status==='number'?result.status:'NO_EXIT_CODE'));
 error.failure_details=controllerFailureDetails(args,result,reason);
 return error;
}
function writeRuntime(patch){
 const prior=read(runtimeFile)||{schema_version:1,task_token:token,no_retry:true};
 const next=Object.assign({},prior,patch||{},{updated_at:new Date().toISOString()});
 const tmp=runtimeFile+'.'+process.pid+'.'+Math.random().toString(16).slice(2)+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n','utf8');
 fs.renameSync(tmp,runtimeFile);
 return next;
}
function runController(args){
 const result=cp.spawnSync(process.execPath,[resolveSibling('controller-loop.js'),...args],{
  cwd: ROOT,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2*1024*1024
 });
 if(result.error)throw controllerFailure(args,result,'CONTROLLER_TOOL_SPAWN_FAILED');
 if(result.status!==0)throw controllerFailure(args,result,'CONTROLLER_TOOL_NONZERO');
 let out;try{out=JSON.parse(result.stdout)}catch{throw controllerFailure(args,result,'CONTROLLER_TOOL_INVALID_JSON')}
 if(!out?.ok)throw controllerFailure(args,result,'CONTROLLER_TOOL_NOT_OK');
 return out;
}
function reconcileWakeBinding(root,taskToken,taskId){
 if(typeof readTaskBinding!=='function')return {status:'WAKE_BINDING_READER_UNAVAILABLE',conversation_bound:false,no_retry:true};
 let binding=null,activeMismatch=false;
 try{
  const active=legacyActiveBinding(root,taskToken);
  const poolMode=fs.existsSync(require('node:path').join(root,'state','worker-pool','config.json'));
  // Legacy single-slot mode treats a foreign global pointer as a task mismatch.
  // Pool mode ignores the informational pointer: task-scoped bindings are authoritative.
  activeMismatch=!poolMode&&active&&active.task_token!==taskToken&&(active.task_id!==taskId||!taskId);
  binding=readTaskBinding(root,taskToken)||active;
 }catch{return {status:'WAKE_BINDING_INVALID',conversation_bound:false,no_retry:true}}
 if(activeMismatch)return {status:'WAKE_BINDING_TASK_MISMATCH',conversation_bound:false,no_retry:true};
 if(!binding)return {status:'WAKE_BINDING_NOT_FOUND',conversation_bound:false,no_retry:true};
 if(binding.task_token!==taskToken||binding.task_id!==taskId)return {status:'WAKE_BINDING_TASK_MISMATCH',conversation_bound:false,no_retry:true};
 if(binding.state!=='ARMED'||binding.no_retry!==true||!['PlanReady','BuildComplete','BuildAnomaly'].includes(binding.phase)||
    !binding.expected_workspace||!binding.expected_model||
    (binding.conversation_id!=null&&!UUID.test(binding.conversation_id)))
  return {status:'WAKE_BINDING_INVALID',conversation_bound:false,no_retry:true};
 return {status:UUID.test(binding.conversation_id||'')?'CONVERSATION_BOUND':'WAITING_FOR_CONVERSATION_BINDING',
  phase:binding.phase,conversation_bound:UUID.test(binding.conversation_id||''),no_retry:true};
}
function reconcileReceipt(){
 const receipt=read(receiptFile),task=read(taskFile),state=read(stateFile);
 if(!receipt||receipt.task_token!==token||receipt.status!=='SUBMITTED'){
  if(state?.state==='NEEDS_CONTROLLER_DECISION')return {status:'DECISION_REQUIRED',state:state.state,receipt_missing:true};
  if(state?.state==='DISPATCH_FAILED')return {status:'DISPATCH_FAILED',state:state.state,receipt_missing:true};
  return {status:'CHILD_EXITED_WITHOUT_RECEIPT',receipt_missing:true,state:state?.state||null};
 }
 if(!task)return {status:'RECEIPT_IDENTITY_CONFLICT',manual_review_required:true};
 const envelopeSha=require('crypto').createHash('sha256').update(fs.readFileSync(taskFile)).digest('hex').toUpperCase();
 if(receipt.task_id!==task.task_id||receipt.requested_mode!==task.mode||
    receipt.verified_mode!==task.mode||receipt.envelope_sha256!==envelopeSha)
  return {status:'RECEIPT_IDENTITY_CONFLICT',manual_review_required:true};
 if(!state)return {status:'RECEIPT_WRITTEN_STATE_MISSING',manual_review_required:true};
 let controllerResult=null;
 if(state.state==='READY'){
  const detail={reason:'DETACHED_DISPATCH_WORKER_RECEIPT_RECONCILIATION',no_retry:true,
   recovered_after_timeout:receipt.recovered_after_timeout===true};
  controllerResult=runController(['mark',token,'DISPATCHED',JSON.stringify(detail)]);
 }else if(state.state==='NEEDS_CONTROLLER_DECISION'){
  controllerResult=runController(['dispatch-event',token]);
  return {status:'RECEIPT_CONFIRMED_DECISION_REQUIRED',receipt_path:receiptFile,
   receipt_sha256:require('crypto').createHash('sha256').update(fs.readFileSync(receiptFile)).digest('hex').toUpperCase(),
   event_path:controllerResult.event||controllerResult.path||null,state:state.state,
   wake_binding_reconciliation:reconcileWakeBinding(ROOT,token,task.task_id)};
 }else if(['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(state.state)){
  controllerResult=runController(['dispatch-event',token]);
 }else{
  return {status:state.state==='DISPATCH_FAILED'?'DISPATCH_FAILED':'RECEIPT_WRITTEN_NONACTIONABLE_STATE',
   state:state.state,receipt_path:receiptFile,receipt_sha256:require('crypto').createHash('sha256').update(fs.readFileSync(receiptFile)).digest('hex').toUpperCase(),
   manual_review_required:state.state==='DISPATCH_FAILED'};
 }
 return {status:'RECEIPT_CONFIRMED',receipt_path:receiptFile,
  receipt_sha256:require('crypto').createHash('sha256').update(fs.readFileSync(receiptFile)).digest('hex').toUpperCase(),
  event_path:controllerResult.event||controllerResult.path||null,
  wake_binding_reconciliation:reconcileWakeBinding(ROOT,token,task.task_id)};
}
function main(){
 fs.mkdirSync(logDir,{recursive:true});
 fs.mkdirSync(path.dirname(runtimeFile),{recursive:true});
  const receivedAt=new Date().toISOString();
  writeRuntime({status:'RUNNER_STARTING',supervisor_pid:process.pid,runner_received_at:receivedAt,
   runner_received_task_token:token,runner_receive_result:'ACCEPTED',log_file:logFile});
 const fd=fs.openSync(logFile,'a');
 let closed=false;
 const close=()=>{if(!closed){closed=true;try{fs.closeSync(fd)}catch{}}};
 let child;
 const envelopeRecord=read(path.join(ROOT,'envelopes',token+'.json'));
 const isAgyExecutor=envelopeRecord?.executor==='agy-cli'||process.env.CONTROLLER_LOOP_EXECUTOR==='agy-cli';
 const runnerScript=isAgyExecutor?'agy-primary-task-runner.js':'cursor-primary-task-runner.js';
 try{
  child=cp.spawn(process.execPath,[resolveSibling(runnerScript),'send',token],{
   cwd: ROOT,windowsHide:true,stdio:['ignore',fd,fd],
   env:{...process.env,...(process.env.CONTROLLER_LOOP_WORKER_ID?
    {CONTROLLER_LOOP_WORKER_ID:process.env.CONTROLLER_LOOP_WORKER_ID}:{}),
    ...(isAgyExecutor?{CONTROLLER_LOOP_EXECUTOR:'agy-cli'}:{})}
  });
 }catch(e){
  close();writeRuntime({status:'SPAWN_FAILED_NO_RETRY',error:String(e.message||e).slice(0,500)});
  process.exitCode=1;return;
 }
 child.once('spawn',()=>{
  const current=read(runtimeFile);
  if(!current||['STARTING','SUPERVISOR_RUNNING','RUNNER_STARTING'].includes(current.status))
   writeRuntime({status:'RUNNER_RUNNING',runner_pid:child.pid||null,runner_started_at:new Date().toISOString()});
 });
 child.once('error',e=>{
  close();writeRuntime({status:'SPAWN_FAILED_NO_RETRY',error:String(e.message||e).slice(0,500),
   failed_at:new Date().toISOString()});process.exitCode=1;
 });
 child.once('exit',(code,signal)=>{
  close();
  try{
   const recovered=reconcileReceipt();
   writeRuntime({...recovered,runner_exit_code:code,runner_signal:signal||null,
    runner_exited_at:new Date().toISOString()});
   if(!['RECEIPT_CONFIRMED','RECEIPT_CONFIRMED_DECISION_REQUIRED','DECISION_REQUIRED'].includes(recovered.status))process.exitCode=1;
  }catch(e){
   writeRuntime({status:'RECEIPT_RECONCILIATION_FAILED',error:String(e.message||e).slice(0,700),
    failure_details:e.failure_details||controllerFailureDetails([],null,'UNCLASSIFIED_RECONCILIATION_EXCEPTION',e),
    runner_exit_code:code,runner_signal:signal||null,runner_exited_at:new Date().toISOString()});
   process.exitCode=1;
  }
 });
}
main();
