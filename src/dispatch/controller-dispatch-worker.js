#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const ROOT = process.env.CONTROLLER_LOOP_ROOT || __dirname;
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
 if(result.error)throw Error('CONTROLLER_TOOL_ERROR:'+String(result.error.message||result.error));
 if(result.status!==0)throw Error('CONTROLLER_TOOL_NONZERO:'+String(result.stdout||result.stderr).slice(0,700));
 let out;try{out=JSON.parse(result.stdout)}catch{throw Error('CONTROLLER_TOOL_INVALID_JSON')}
 if(!out?.ok)throw Error('CONTROLLER_TOOL_NOT_OK:'+JSON.stringify(out).slice(0,700));
 return out;
}
function reconcileWakeBinding(root,taskToken,taskId){
 const file=path.join(root,'state','cursor-wake-binding.json');
 const binding=read(file);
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
 try{
  child=cp.spawn(process.execPath,[resolveSibling('cursor-primary-task-runner.js'),'send',token],{
   cwd: ROOT,windowsHide:true,stdio:['ignore',fd,fd],env:process.env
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
    runner_exit_code:code,runner_signal:signal||null,runner_exited_at:new Date().toISOString()});
   process.exitCode=1;
  }
 });
}
main();
