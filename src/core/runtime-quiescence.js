'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const ACTIVE_SEND_STATES=new Set(['STARTING','RUNNER_STARTING','RUNNER_RUNNING',
  'RECEIPT_RECONCILIATION_FAILED']);
const TERMINAL_DECISION_STATES=new Set(['NEEDS_CONTROLLER_DECISION','DISPATCH_FAILED','NO_HANDOFF',
  'CONTROLLER_READY','DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_RECEIPT_CONFIRMED','SETTLED','TOKEN_MISMATCH','READY']);
const ACTIVE_DECISION_STATES=new Set(['STARTING','RUNNER_STARTING','RUNNER_RUNNING',
  'RECEIPT_RECONCILIATION_FAILED']);
const STALE_DECISION_TASK_STATES=new Set(['NEEDS_CONTROLLER_DECISION','DISPATCH_FAILED','NO_HANDOFF',
  'TOKEN_MISMATCH','DISPATCH_EVIDENCE_MISMATCH','TIMEOUT']);
// A first start of registered read-only observer services is distinct from a
// cutover/restart. It requires complete process absence of the selected
// services and zero live sends/receivers, while unrelated historical records
// remain untouched. A maintenance-bound cutover still uses the full scope.
const FIRST_START_STATUSES=new Set(['PROVEN_ABSENT']);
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
  require('./runtime-disaster-recovery.js').assertResumeAllowed(root,maintenanceId);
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
const AGY_MAX_FILE_BYTES=8*1024*1024;
const AGY_MAX_TOTAL_BYTES=64*1024*1024;
const AGY_UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGY_INVOCATION_RE=/^agy_inv_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGY_CLI_ACTIVE_STATUSES=new Set(['SPAWNING_NO_RETRY']);
const AGY_CLI_TERMINAL_STATUSES=new Set(['COMPLETED','FAILED_UNKNOWN_NO_RETRY','FAILED_NOT_SUBMITTED']);
const AGY_BUILD_ACTIVE_STATUSES=new Set(['BUILD_EXEC_INTENT_NO_RETRY']);
const AGY_BUILD_TERMINAL_STATUSES=new Set(['BUILD_EXEC_COMPLETED','BUILD_EXEC_UNCERTAIN_NO_RETRY']);
const FIRST_START_TERMINAL_RUNTIME_STATUSES=new Set([...TERMINAL_DECISION_STATES,
  'RECEIPT_CONFIRMED','SPAWN_FAILED_NO_RETRY','DECIDED_NO_RETRY_SEND_UNCERTAIN','DECISION_REQUIRED']);

function defaultIsPidAlive(pid){
 if(!Number.isSafeInteger(pid)||pid<1)return null;
 try{process.kill(pid,0);return true}
 catch(error){return error.code==='ESRCH'?false:null}
}
function isValidAgyQuotaRecord(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 if(value.schema_version===2&&value.executor==='agy-cli'&&
    ['NO_ACTIVE_EXHAUSTION','ACTIVE','EXHAUSTED'].includes(value.status))return true;
 return value.status==='EXHAUSTED'&&value.failure_category==='QUOTA_EXHAUSTED'&&
  value.overage_policy==='DENY_PAID_OVERAGE';
}
function verifyAgyRunnerPidAbsent(pid,record,terminalMs,isPidAlive){
 if(pid===null)return true;
 if(!Number.isSafeInteger(pid)||pid<1)return false;
 return isPidAlive(pid,record,terminalMs)===false;
}
function inspectAgyExecutionRecords(root,{isPidAlive=defaultIsPidAlive,
  maxBytes=AGY_MAX_FILE_BYTES,maxTotalBytes=AGY_MAX_TOTAL_BYTES}={}){
 const summary={total_files:0,verified_terminal:0,active:0,quota_records:0,
  unknown_status:0,missing_stop_proof:0,identity_mismatch:0,parse_error:0,
  oversized:0,symlink_or_non_file:0,live_or_unverified_pid:0,dir_unreadable:0};
 const checkPid=typeof isPidAlive==='function'?isPidAlive:defaultIsPidAlive;
 let active=0,unreadable=0,totalBytes=0;
 function readBoundedJson(file,limitBytes){
  let stat;
  try{stat=fs.lstatSync(file)}catch{unreadable++;summary.parse_error++;return null}
  if(!stat.isFile()||stat.isSymbolicLink()){unreadable++;summary.symlink_or_non_file++;return null}
  if(stat.size>limitBytes||totalBytes+stat.size>maxTotalBytes){unreadable++;summary.oversized++;return null}
  totalBytes+=stat.size;
  try{
   const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)){unreadable++;summary.parse_error++;return null}
   return parsed;
  }catch{unreadable++;summary.parse_error++;return null}
 }
 function listDir(dir){
  try{
   const stat=fs.lstatSync(dir);
   if(!stat.isDirectory()||stat.isSymbolicLink()){unreadable++;summary.dir_unreadable++;return null}
   return fs.readdirSync(dir).filter(x=>x.endsWith('.json')).sort();
  }catch(error){
   if(error.code==='ENOENT')return [];
   unreadable++;summary.dir_unreadable++;return null;
  }
 }
 const cliDir=path.join(root,'state','agy-cli');
 const cliNames=listDir(cliDir);
 if(cliNames){
  for(const name of cliNames){
   summary.total_files++;
   const file=path.join(cliDir,name);
   if(name==='quota-status.json'){
    const quota=readBoundedJson(file,128*1024);
    if(!quota)continue;
    if(isValidAgyQuotaRecord(quota))summary.quota_records++;
    else{unreadable++;summary.identity_mismatch++}
    continue;
   }
   const match=name.match(/^([A-Za-z0-9_.-]{6,160})\.(plan|agent)\.json$/);
   const value=readBoundedJson(file,maxBytes);
   if(!value)continue;
   if(!match||value.schema_version!==1||value.executor!=='agy-cli'||value.phase!==match[2]||
      value.task_token!==match[1]||typeof value.task_id!=='string'||!value.task_id||
      typeof value.status!=='string'||!value.status){
    unreadable++;summary.identity_mismatch++;continue;
   }
   if(value.no_retry!==true){unreadable++;summary.missing_stop_proof++;continue}
   if(AGY_CLI_ACTIVE_STATUSES.has(value.status)){active++;summary.active++;continue}
   if(!AGY_CLI_TERMINAL_STATUSES.has(value.status)){unreadable++;summary.unknown_status++;continue}
   const completedMs=Date.parse(value.completed_at||'');
   const startedOk=value.started_at===undefined||
    (Number.isFinite(Date.parse(value.started_at))&&completedMs>=Date.parse(value.started_at));
   const fieldsOk=value.status==='COMPLETED'
    ?(value.submission_state==='SUBMITTED'&&value.model_verified===true&&
      AGY_UUID_RE.test(value.conversation_id||'')&&AGY_INVOCATION_RE.test(value.local_invocation_id||''))
    :value.status==='FAILED_UNKNOWN_NO_RETRY'
     ?(value.submission_state==='UNKNOWN'&&typeof value.error_code==='string'&&value.error_code.length>0)
     :(value.submission_state==='NOT_SUBMITTED'&&typeof value.error_code==='string'&&value.error_code.length>0);
   if(!Number.isFinite(completedMs)||!startedOk||!fieldsOk){
    unreadable++;summary.missing_stop_proof++;continue;
   }
   if(!verifyAgyRunnerPidAbsent(value.runner_pid,value,completedMs,checkPid)){
    unreadable++;summary.live_or_unverified_pid++;continue;
   }
   summary.verified_terminal++;
  }
 }
 const buildDir=path.join(root,'state','agy-build-invocations');
 const buildNames=listDir(buildDir);
 if(buildNames){
  for(const name of buildNames){
   summary.total_files++;
   const file=path.join(buildDir,name);
   const match=name.match(/^([A-Za-z0-9_.-]{6,160})\.json$/);
   const value=readBoundedJson(file,maxBytes);
   if(!value)continue;
   if(!match||value.schema_version!==1||value.executor!=='agy-cli'||value.task_token!==match[1]||
      typeof value.task_id!=='string'||!value.task_id||typeof value.status!=='string'||!value.status){
    unreadable++;summary.identity_mismatch++;continue;
   }
   if(value.no_retry!==true){unreadable++;summary.missing_stop_proof++;continue}
   if(AGY_BUILD_ACTIVE_STATUSES.has(value.status)){active++;summary.active++;continue}
   if(!AGY_BUILD_TERMINAL_STATUSES.has(value.status)){unreadable++;summary.unknown_status++;continue}
   const isCompleted=value.status==='BUILD_EXEC_COMPLETED';
   const terminalRaw=isCompleted?value.completed_at:value.failed_at;
   const terminalMs=Date.parse(terminalRaw||'');
   const createdOk=value.created_at===undefined||
    (Number.isFinite(Date.parse(value.created_at))&&terminalMs>=Date.parse(value.created_at));
   const fieldsOk=isCompleted
    ?(value.submission_state==='SUBMITTED'&&value.outcome==='AGY_BUILD_STREAM_COMPLETED'&&
      value.model_verified===true&&AGY_UUID_RE.test(value.observed_conversation_id||'')&&
      value.conversation_id===value.observed_conversation_id&&AGY_INVOCATION_RE.test(value.local_invocation_id||''))
    :(typeof value.outcome==='string'&&value.outcome.length>0&&
      typeof value.submission_state==='string'&&value.submission_state.length>0);
   if(!Number.isFinite(terminalMs)||!createdOk||!fieldsOk){
    unreadable++;summary.missing_stop_proof++;continue;
   }
   if(!verifyAgyRunnerPidAbsent(value.runner_pid,value,terminalMs,checkPid)){
    unreadable++;summary.live_or_unverified_pid++;continue;
   }
   summary.verified_terminal++;
  }
 }
 return {active,unreadable,summary};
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
function inspect(root,options={}){
 const state=readState(root);
 const send=countMatchingJson(path.join(root,'state','dispatch-auto-runtime'),
  value=>ACTIVE_SEND_STATES.has(String(value?.status||'')));
 const receivers=countMatchingJson(path.join(root,'state','cursor-wake-event-claims'),
  value=>value?.status===RUNNING_RECEIVER);
 const agy=inspectAgyExecutionRecords(root,options);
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
  active_agy_executions:agy.active,
  unreadable_agy_executions:agy.unreadable,
  agy_execution_summary:agy.summary,
  updated_entry_points_gate_installed:true,
  updated_source_admission_drained:quiescing&&admissionLock==='ABSENT'&&send.count===0&&send.unknown===0&&
   intents.unresolved===0&&intents.unknown===0&&
   receivers.count===0&&receivers.unknown===0&&
   agy.active===0&&agy.unreadable===0,
  legacy_services_gate_aware:false,
  shared_ui_lock_file:sharedUiLockFile(root),
  shared_ui_lease:probeSharedUiLease(root),
  cursor_writes:'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF',
  services:'UNVERIFIED_USE_CUTOVER_PROCESSES',cutover_ready:false};
}

function scanFirstStartIntents(root,options={}){
 const dir=path.join(root,'state','dispatch-auto');
 const resolveDecision=options.resolveDecision||(()=>null);
 const verifiedChildExitTokens=options.verifiedChildExitTokens instanceof Set?options.verifiedChildExitTokens:new Set();
 let names;
 try{names=fs.readdirSync(dir).filter(x=>x.endsWith('.json'))}
 catch(error){return error.code==='ENOENT'?{count:0,unresolved:0,unknown:0,decision_settled:0,archived_child_exits_settled:0}:{count:0,unresolved:0,unknown:1,decision_settled:0,archived_child_exits_settled:0}}
 let count=0,unresolved=0,unknown=0,decisionSettled=0,archivedChildExitsSettled=0;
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
   let runtime=null;
   try{
    const runtimeStat=fs.lstatSync(runtimeFile);
    if(!runtimeStat.isFile()||runtimeStat.isSymbolicLink()||runtimeStat.size>AGY_MAX_FILE_BYTES){unresolved++;continue}
    runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
   }catch(error){if(error.code!=='ENOENT'){unresolved++;continue}}
   if(runtime){
    if(runtime.task_token!==token||runtime.task_id!==intent.task_id)unresolved++;
    else if(ACTIVE_SEND_STATES.has(String(runtime.status||'')))continue;
    else if(runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.no_retry===true&&
            verifiedChildExitTokens.has(token))archivedChildExitsSettled++;
    else if(runtime.no_retry===false||!runtime.status||
            !FIRST_START_TERMINAL_RUNTIME_STATUSES.has(String(runtime.status)))unresolved++;
    else decisionSettled++;
    continue;
   }
   const decision=resolveDecision(token,intent);
   const decisionStatus=decision?.status||(!decision?.no_retry&&decision?.state?decision.state:null);
   if(decisionStatus&&TERMINAL_DECISION_STATES.has(String(decisionStatus))&&
      decision.task_token===token&&(!decision.task_id||decision.task_id===intent.task_id)&&
      decision.no_retry!==false&&!ACTIVE_SEND_STATES.has(String(decisionStatus))){
    decisionSettled++;
    continue;
   }
   unresolved++;
  }catch(error){if(error.code==='ENOENT')unresolved++;else unknown++}
 }
 return {count,unresolved,unknown,decision_settled:decisionSettled,archived_child_exits_settled:archivedChildExitsSettled};
}
function readTerminalDecision(root,token,intent){
 const file=path.join(root,'state',token+'.json');
 let stat;
 try{stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)return null;}
 catch{return null}
 try{
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!value||value.task_token!==token||(intent.task_id&&value.task_id&&value.task_id!==intent.task_id))return null;
  return value;
 }catch{return null}
}
const {inspectArchivedStoppedSends,inspectArchivedChildExits,verifyArchivedCompatibilityPointer}=require("./archived-stopped-send.js");
function inspectFirstStart(root,options={}){
 const errors=[];
 const status=inspect(root,options);
 if(status.state==='DRAINING')errors.push('MAINTENANCE_DRAINING_REQUIRES_CUTOVER');
 if(status.admission_lock!=='ABSENT')errors.push('ADMISSION_LOCK_NOT_CLEAR');
 const archived=inspectArchivedStoppedSends(root,options);
 const childExits=inspectArchivedChildExits(root,options);
 const firstIntents=scanFirstStartIntents(root,{
  resolveDecision:(token,intent)=>readTerminalDecision(root,token,intent),
  verifiedChildExitTokens:childExits.proven_tokens
 });
 if(archived.unproven!==0||status.unreadable_send_records!==0)errors.push('SEND_RECORDS_NOT_CLEAR');
 if(childExits.unproven!==0)errors.push('ARCHIVED_CHILD_EXITS_NOT_PROVEN');
 if(status.active_agy_executions!==0||status.unreadable_agy_executions!==0)errors.push('AGY_EXECUTION_DRAIN_NOT_PROVEN');
 if(status.running_receiver_claims!==0||status.unreadable_receiver_claims!==0)errors.push('RECEIVER_CLAIMS_NOT_CLEAR');
 if(firstIntents.unresolved!==0||firstIntents.unknown!==0)errors.push('UNMATCHED_SEND_INTENTS_PRESENT');
 if(status.shared_ui_lease==='HELD_OR_ACCESS_DENIED'||status.shared_ui_lease==='UNKNOWN_LOCK_PROBE_FAILED'||
    status.shared_ui_lease==='UNKNOWN_UNSAFE_LOCK_PATH'||status.shared_ui_lease==='UNKNOWN_PLATFORM_FILESHARE_CONTRACT')
  errors.push('SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
 const processes=options.processes;
 if(!processes||typeof processes!=='object')errors.push('PROCESS_INVENTORY_NOT_PROVIDED');
 else if(processes.process_inventory_status!=='COMPLETE')errors.push('PROCESS_INVENTORY_INCOMPLETE');
 let observed=Array.isArray(processes?.services)?processes.services:[];
 const requested=Array.isArray(options.serviceIds)&&options.serviceIds.length>0
  ?options.serviceIds:require('./runtime-services.js').SERVICES.map((s)=>s.id);
 const registry=Array.isArray(options.services)?options.services:require('./runtime-services.js').SERVICES;
 const requestedSet=new Set(requested);
 if(requestedSet.size!==requested.length||requested.some((id)=>!registry.some((s)=>s.id===id)))
  errors.push('REQUESTED_SERVICE_NOT_REGISTERED');
 const observedMap=new Map(observed.map((entry)=>[entry.id,entry]));
 const selected=[];
 for(const id of requested){
  const entry=observedMap.get(id);
  if(!entry){errors.push('PROCESS_INVENTORY_MISSING_SERVICE');continue}
  const probe=String(entry.probe_status||'UNKNOWN');
  if(!FIRST_START_STATUSES.has(probe))errors.push('SERVICE_NOT_PROVEN_ABSENT:'+id+':'+probe);
  if(entry.from_repo===true||entry.from_legacy===true||entry.from_other_root===true||
     entry.match_scope==='OTHER_ROOT'||(Number.isInteger(entry.pid)&&entry.pid>0))
   errors.push('SERVICE_PROCESS_PRESENT:'+id);
  selected.push({id,probe_status:probe,pid:entry.pid??null,from_repo:entry.from_repo??null,
   from_other_root:entry.from_other_root===true});
  const registered=registry.find((s)=>s.id===id);
  if(registered?.pid_file&&typeof options.pidRead==='function'){
   const pid=options.pidRead(path.join(root,registered.pid_file));
   if(pid!==null&&pid!==undefined&&Number.isInteger(pid)&&pid>0&&
      (options.isPidAlive?.(pid)!==false)){
    // A live or unverifiable PID in the service's own pid file is never
    // treated as stale; only an explicitly dead PID is admissible.
    errors.push('STALE_PID_FILE_NOT_STALE:'+id);
   }
  }
 }
 if(observed.length!==registry.length||observed.some((entry)=>!registry.some((s)=>s.id===entry.id)))
  errors.push('PROCESS_INVENTORY_REGISTRY_MISMATCH');
 const activeTasks=options.activeTasks;
 const activeTaskList=Array.isArray(activeTasks?.tasks)?activeTasks.tasks:[];
 if(!activeTasks)errors.push('ACTIVE_TASK_SCAN_NOT_PROVIDED');
 else{
  if(activeTasks.errors?.length)errors.push('ACTIVE_TASK_SCAN_NOT_CLEAR');
  const pending=activeTaskList.filter((task)=>
   !STALE_DECISION_TASK_STATES.has(String(task.state))&&
   !childExits.proven_tokens.has(task.task_token));
  if(pending.length)errors.push('ACTIVE_TASKS_PRESENT');
 }
 const bindings=Array.isArray(options.activeBindings)?options.activeBindings:
  (options.binding?[options.binding]:[]);
 const ownCodeRoot=path.resolve(options.codeRoot||require('./paths.js').CODE_ROOT);
 for(const binding of bindings){
  if(!binding||binding.state!=='ARMED'||binding.multi_task)continue;
  const workspace=path.resolve(String(binding.expected_workspace||''));
  if(!workspace||workspace===path.resolve(root)||workspace===ownCodeRoot)
   continue;
  const taskScoped=!!binding.task_token&&!!binding.codex_thread_id&&
   activeTaskList.some((task)=>task.task_token===binding.task_token&&
    STALE_DECISION_TASK_STATES.has(String(task.state)));
  if(!taskScoped)errors.push('FOREIGN_ARMED_WORKSPACE_BINDING');
 }
 const activeBindings=Array.isArray(options.activeBindings)?options.activeBindings:
  (options.binding?[options.binding]:[]);
 return {ok:errors.length===0,errors,mode:'SCOPED_FIRST_START_ADMISSION',
  read_only:true,cutover_performed:false,side_effects:[],
  requested_service_ids:requested,services:selected,maintenance:status,
  archived_stopped_send_records:archived.proven,
  archived_child_exit_records:childExits.proven,
  archived_child_exit_unproven:childExits.unproven,
  archived_child_exit_details:childExits.items,
  first_start_unmatched_send_intents:firstIntents.unresolved,
  archived_compatibility_pointer_verified:activeBindings.length===0&&verifyArchivedCompatibilityPointer(root),
  active_bindings_checked:activeBindings.filter((b)=>b&&b.state==='ARMED').length};
}
module.exports={statePath,lockPath,controlLockPath,readState,acquireAdmission,withAdmission,
 withAdmissionAsync,withSlotAdmission,acquireMaintenanceControl,writeAtomic,begin,resume,inspect,inspectFirstStart,inspectAgyExecutionRecords,probeSharedUiLease};
