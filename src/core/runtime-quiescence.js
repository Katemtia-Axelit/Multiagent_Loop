'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const ACTIVE_SEND_STATES=new Set(['STARTING','RUNNER_STARTING','RUNNER_RUNNING',
  'RECEIPT_RECONCILIATION_FAILED']);
const RUNNING_RECEIVER='WAKE_RECEIVER_RUNNING_NO_RETRY';

function statePath(root){return path.join(root,'state','runtime-maintenance.json');}
function lockPath(root){return path.join(root,'state','runtime-maintenance-admission.lock');}
function controlLockPath(root){return path.join(root,'state','runtime-maintenance-control.lock');}
function writeAtomic(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.'+process.pid+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
 const fd=fs.openSync(tmp,'wx');
 try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 finally{fs.closeSync(fd)}
 try{fs.renameSync(tmp,file)}catch(error){try{fs.unlinkSync(tmp)}catch{}throw error}
}
function recordAdmissionRollbackBoundary(root,maintenanceId,at){
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(maintenanceId))
  throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
 const file=path.join(root,'state','runtime-maintenance-transactions',maintenanceId+'.json');
 let value;
 try{
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)throw Error('MAINTENANCE_TRANSACTION_INVALID');
  value=JSON.parse(fs.readFileSync(file,'utf8'));
 }catch(error){if(error.code==='ENOENT')return false;throw Error('MAINTENANCE_TRANSACTION_INVALID')}
 if(value?.schema_version!==1||value.maintenance_id!==maintenanceId||
    value.scope!=='REGISTERED_RUNTIME_SERVICES_AND_EXISTING_DATA_ROOT')throw Error('MAINTENANCE_TRANSACTION_INVALID');
 if(!value.new_runtime_admission_opened_at){
  writeAtomic(file,{...value,new_runtime_admission_opened_at:at,
   rollback_boundary:'RECONCILE_NEW_RUN_AND_RECEIPT_EVIDENCE_BEFORE_ROLLBACK'});
 }
 return true;
}
function readState(root){
 const file=statePath(root);
 try{
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16*1024)throw Error('RUNTIME_QUIESCENCE_RECORD_INVALID');
  let value;
  try{value=JSON.parse(fs.readFileSync(file,'utf8'))}catch{throw Error('RUNTIME_QUIESCENCE_RECORD_INVALID')}
  if(value?.schema_version!==1||!['OPEN','DRAINING'].includes(value.state)||
      typeof value.maintenance_id!=='string'||!value.maintenance_id||
      typeof value.updated_at!=='string')throw Error('RUNTIME_QUIESCENCE_RECORD_INVALID');
  return value;
 }catch(error){if(error.code==='ENOENT')return null;throw error}
}
function acquireLease(root,owner='unknown',file=lockPath(root)){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 let fd;
 try{fd=fs.openSync(file,'wx')}catch(error){
  if(error.code==='EEXIST')throw Error('RUNTIME_ADMISSION_BUSY');
  throw error;
 }
 try{
  fs.writeFileSync(fd,JSON.stringify({owner:String(owner).slice(0,80),pid:process.pid,
   acquired_at:new Date().toISOString()})+'\n','utf8');
  return {release(){try{fs.closeSync(fd)}catch{}try{fs.unlinkSync(file)}catch{}}};
 }catch(error){try{fs.closeSync(fd)}catch{}try{fs.unlinkSync(file)}catch{}throw error}
}
function acquireAdmission(root,owner='unknown'){
 const lease=acquireLease(root,owner);
 try{const state=readState(root);if(state&&state.state!=='OPEN')throw Error('RUNTIME_QUIESCING_NO_SEND');return lease}
 catch(error){lease.release();throw error}
}
function withAdmission(root,operation,fn){
 if(typeof fn!=='function')throw Error('RUNTIME_ADMISSION_CALLBACK_REQUIRED');
 const lease=acquireAdmission(root,operation);
 try{return fn()}finally{lease.release()}
}
async function withAdmissionAsync(root,operation,fn,{maxWaitMs=5000,retryDelayMs=25}={}){
 if(typeof fn!=='function')throw Error('RUNTIME_ADMISSION_CALLBACK_REQUIRED');
 const boundedWait=Math.max(0,Math.min(15000,Number(maxWaitMs)||0));
 const boundedDelay=Math.max(5,Math.min(250,Number(retryDelayMs)||25));
 const deadline=Date.now()+boundedWait;
 let lease=null;
 while(true){
  try{
   lease=acquireAdmission(root,operation);
   break;
  }catch(error){
   if(error?.message!=='RUNTIME_ADMISSION_BUSY'||Date.now()>=deadline)throw error;
   await new Promise(resolve=>setTimeout(resolve,boundedDelay));
  }
 }
 try{return fn()}finally{lease.release()}
}
function withSlotAdmission(root,workerId,operation,fn){
 if(typeof fn!=='function')throw Error('RUNTIME_SLOT_ADMISSION_CALLBACK_REQUIRED');
 const globalLease=acquireAdmission(root,operation);
 try{
  const store=require('./worker-pool-store.js');
  const result=store.acquireSlotLease(root,{worker_id:workerId,owner:operation});
  if(!result.ok)throw Error(result.code);
  try{return fn(result)}
  finally{store.releaseSlotLease(root,{worker_id:workerId,task_token:result.lease.task_token})}
 }finally{globalLease.release()}
}
function begin(root,{reason,operator='operator',now=()=>new Date()}={}){
 if(typeof reason!=='string'||!/^[A-Z][A-Z0-9_]{2,63}$/.test(reason))throw Error('RUNTIME_QUIESCENCE_REASON_CODE_REQUIRED');
 const lease=acquireLease(root,'maintenance-begin',controlLockPath(root));
 try{
  const prior=readState(root);
  if(prior?.state==='DRAINING')return {...prior,idempotent:true};
  const at=now().toISOString();
  const priorId=prior?.maintenance_id||null;
  const priorFile=priorId?path.join(root,'state','runtime-maintenance-transactions',priorId+'.json'):null;
  const priorTransactionPresent=priorFile?fs.existsSync(priorFile):false;
  const record={schema_version:1,state:'DRAINING',maintenance_id:crypto.randomUUID(),
   operator:String(operator||'operator').slice(0,80),reason_code:reason,started_at:at,updated_at:at,
   admission:'CLOSED',cursor_writes:'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF',
   supersedes_maintenance_id:priorTransactionPresent?priorId:null,
   superseded_transaction_disposition:priorTransactionPresent?'PRESERVED_AS_NONCURRENT_REQUIRES_INSPECTION':
    priorId?'NO_TRANSACTION_RECORD_FOUND':'NO_PRIOR_TRANSACTION'};
  writeAtomic(statePath(root),record);
  return record;
 }finally{lease.release()}
}
function resume(root,maintenanceId,{now=()=>new Date()}={}){
 if(typeof maintenanceId!=='string'||!maintenanceId)throw Error('RUNTIME_QUIESCENCE_ID_REQUIRED');
 const lease=acquireLease(root,'maintenance-resume',controlLockPath(root));
 try{
  const prior=readState(root);
  if(!prior||prior.state!=='DRAINING')throw Error('RUNTIME_NOT_QUIESCING');
  if(prior.maintenance_id!==maintenanceId)throw Error('RUNTIME_QUIESCENCE_ID_MISMATCH');
  const resumedAt=now().toISOString();
  recordAdmissionRollbackBoundary(root,maintenanceId,resumedAt);
  const record={...prior,state:'OPEN',admission:'OPEN',resumed_at:resumedAt,
   updated_at:resumedAt};
  writeAtomic(statePath(root),record);
  return record;
 }finally{lease.release()}
}
function acquireMaintenanceControl(root,owner='maintenance-transaction'){
 return acquireLease(root,owner,controlLockPath(root));
}
function countMatchingJson(dir,predicate){
 let names;
 try{names=fs.readdirSync(dir).filter(x=>x.endsWith('.json'))}
 catch(error){if(error.code==='ENOENT')return {count:0,unknown:0};return {count:0,unknown:1}}
 let count=0,unknown=0;
 for(const name of names){
  try{
   const file=path.join(dir,name),stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024){unknown++;continue}
   const value=JSON.parse(fs.readFileSync(file,'utf8'));if(predicate(value))count++
  }
  catch{unknown++}
 }
 return {count,unknown};
}
function scanIntents(root){
 const dir=path.join(root,'state','dispatch-auto');
 let names;
 try{names=fs.readdirSync(dir).filter(x=>x.endsWith('.json'))}
 catch(error){return error.code==='ENOENT'?{count:0,unresolved:0,unknown:0}:{count:0,unresolved:0,unknown:1}}
 let count=0,unresolved=0,unknown=0;
 for(const name of names){
  try{
   const file=path.join(dir,name),stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024){unknown++;continue}
   const intent=JSON.parse(fs.readFileSync(file,'utf8'));
   if(intent?.status!=='SEND_INTENT_NO_AUTO_RETRY')continue;
   count++;
   const token=path.basename(name,'.json');
   if(intent.task_token!==token||typeof intent.task_id!=='string'){unresolved++;continue}
   const runtimeFile=path.join(root,'state','dispatch-auto-runtime',token+'.json');
   const runtimeStat=fs.lstatSync(runtimeFile);
   if(!runtimeStat.isFile()||runtimeStat.isSymbolicLink()||runtimeStat.size>128*1024){unresolved++;continue}
   const runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
   if(runtime.task_token!==token||runtime.task_id!==intent.task_id)unresolved++;
  }catch(error){if(error.code==='ENOENT')unresolved++;else unknown++}
 }
 return {count,unresolved,unknown};
}
function sharedUiLockFile(root){
 const file=path.join(root,'dispatch-ui.lock');
 try{const stat=fs.lstatSync(file);return stat.isFile()&&!stat.isSymbolicLink()?'PRESENT':'UNKNOWN'}
 catch(error){if(error.code==='ENOENT')return 'ABSENT';return 'UNKNOWN'}
}
function probeSharedUiLease(root,{platform=process.platform,openSync=fs.openSync,closeSync=fs.closeSync,lstatSync=fs.lstatSync}={}){
 if(platform!=='win32')return 'UNKNOWN_PLATFORM_FILESHARE_CONTRACT';
 const file=path.join(root,'dispatch-ui.lock');
 try{const stat=lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())return 'UNKNOWN_UNSAFE_LOCK_PATH'}
 catch(error){return error.code==='ENOENT'?'ABSENT':'UNKNOWN_LOCK_PATH_READ_FAILED'}
 let fd;
 try{fd=openSync(file,'r');return 'ABSENT'}
 catch(error){return ['EBUSY','EACCES','EPERM'].includes(error.code)?'HELD_OR_ACCESS_DENIED':'UNKNOWN_LOCK_PROBE_FAILED'}
 finally{if(fd!==undefined)try{closeSync(fd)}catch{}}
}
function admissionLockState(root){
 try{
  const stat=fs.lstatSync(lockPath(root));
  return stat.isFile()&&!stat.isSymbolicLink()?'PRESENT_UNKNOWN_LIVE_OR_STALE':'UNKNOWN';
 }catch(error){return error.code==='ENOENT'?'ABSENT':'UNKNOWN'}
}
function inspect(root){
 const state=readState(root);
 const send=countMatchingJson(path.join(root,'state','dispatch-auto-runtime'),
  value=>ACTIVE_SEND_STATES.has(String(value?.status||'')));
 const receivers=countMatchingJson(path.join(root,'state','cursor-wake-event-claims'),
  value=>value?.status===RUNNING_RECEIVER);
 const agyPlan=countMatchingJson(path.join(root,'state','agy-cli'),
  value=>value?.status==='SPAWNING_NO_RETRY');
 const agyBuild=countMatchingJson(path.join(root,'state','agy-build-invocations'),
  value=>value?.status==='BUILD_EXEC_INTENT_NO_RETRY');
 const intents=scanIntents(root);
 const admissionLock=admissionLockState(root);
 const quiescing=state?.state==='DRAINING';
 return {state:state?.state||'OPEN',maintenance_id:state?.maintenance_id||null,
  admission:quiescing?'CLOSED':'OPEN',admission_lock:admissionLock,
  task_dispatch_gate:quiescing?'CLOSED_MAINTENANCE':admissionLock==='ABSENT'
   ?'OPEN_TASK_PREFLIGHT_REQUIRED':'BUSY_OR_UNKNOWN',
  task_preflight_required:true,
  active_send_records:send.count,unreadable_send_records:send.unknown,
  send_intent_records:intents.count,unmatched_send_intents:intents.unresolved,
  unreadable_send_intents:intents.unknown,
  running_receiver_claims:receivers.count,unreadable_receiver_claims:receivers.unknown,
  active_agy_executions:agyPlan.count+agyBuild.count,
  unreadable_agy_executions:agyPlan.unknown+agyBuild.unknown,
  updated_entry_points_gate_installed:true,
  updated_source_admission_drained:quiescing&&admissionLock==='ABSENT'&&send.count===0&&send.unknown===0&&
   intents.unresolved===0&&intents.unknown===0&&
   receivers.count===0&&receivers.unknown===0&&
   agyPlan.count===0&&agyPlan.unknown===0&&
   agyBuild.count===0&&agyBuild.unknown===0,
  legacy_services_gate_aware:false,
  shared_ui_lock_file:sharedUiLockFile(root),
  shared_ui_lease:probeSharedUiLease(root),
  cursor_writes:'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF',
  services:'UNVERIFIED_USE_CUTOVER_PROCESSES',cutover_ready:false};
}

module.exports={statePath,lockPath,controlLockPath,readState,acquireAdmission,withAdmission,
 withAdmissionAsync,withSlotAdmission,acquireMaintenanceControl,writeAtomic,begin,resume,inspect,probeSharedUiLease};
