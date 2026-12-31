'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const TOKEN=/^[A-Z0-9_]{12,110}$/;
const DEFAULT_WORKER_ID='single-slot';
// Optional pool facade: when DATA_ROOT/state/worker-pool/config.json exists,
// task-indexed bindings are resolved through the bounded resource pool while
// the legacy single-slot pointer remains intact for capacity=1 compatibility.
function poolStore(){return require('./worker-pool-store.js')}
function poolConfigPresent(root){
 try{return fs.existsSync(poolStore().configPath(root))}catch{return false}
}
const activeBindingPath=root=>path.join(root,'state','cursor-wake-binding.json');
const forceArchivePath=(root,token)=>{
 if(!TOKEN.test(token||''))throw Error('WAKE_BINDING_TASK_TOKEN_INVALID');
 return path.join(root,'state','cursor-wake-binding-archives',token+'.json');
};
const taskBindingPath=(root,token)=>{
 if(!TOKEN.test(token||''))throw Error('WAKE_BINDING_TASK_TOKEN_INVALID');
 return path.join(root,'state','cursor-wake-bindings',token+'.json');
};

function readJsonFile(file,maxBytes=32*1024){
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxBytes)throw Error('WAKE_BINDING_FILE_INVALID');
 const value=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('WAKE_BINDING_RECORD_INVALID');
 return value;
}
function readMaybe(file,maxBytes=32*1024){try{return readJsonFile(file,maxBytes)}catch(error){if(error.code==='ENOENT')return null;throw error}}
function writeAtomic(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const temp=file+'.'+process.pid+'.'+Math.random().toString(16).slice(2)+'.tmp';
 let fd;
 try{
  fd=fs.openSync(temp,'wx');
  fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n','utf8');
  fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  fs.renameSync(temp,file);
 }catch(error){
  if(fd!==undefined)try{fs.closeSync(fd)}catch{}
  try{fs.unlinkSync(temp)}catch{}
  throw error;
 }
}
function sameScope(a,b){
 return a?.task_id===b?.task_id&&a?.task_token===b?.task_token&&
  a?.plan_token===b?.plan_token&&path.resolve(a?.expected_workspace||'').toLowerCase()===
  path.resolve(b?.expected_workspace||'').toLowerCase();
}
function bindingDigest(value){return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')}
function validateScopedRecord(record,binding){
 return record?.schema_version===1&&record.scope_version===1&&
  record.record_kind==='BINDING_SNAPSHOT'&&
  record.task_id===binding.task_id&&record.task_token===binding.task_token&&
  record.phase===binding.phase&&record.workspace===binding.expected_workspace&&
  JSON.stringify(record.binding)===JSON.stringify(binding);
}
function makeRecord(active,updatedAt=new Date().toISOString()){
 return {schema_version:1,scope_version:1,record_kind:'BINDING_SNAPSHOT',
  task_id:active.task_id,task_token:active.task_token,run_id:active.run_id||null,
  workspace:active.expected_workspace,phase:active.phase,
  conversation_id:active.conversation_id||null,generation_id:active.generation_id||null,
  updated_at:updatedAt,binding:active};
}
function syncCompatibilityPointer(root,binding){
 const file=activeBindingPath(root);
 const active={...binding,binding_scope_version:1};
 const current=readMaybe(file,16*1024);
  // In pool mode the global pointer is informational last-armed single slot:
 // never overwrite an ARMED pointer owned by a different live task.
 if(poolConfigPresent(root)&&current?.state==='ARMED'&&current.task_token!==active.task_token)return;
  writeAtomic(file,active);
}
function writeTaskSnapshot(root,active,updatedAt){
 require('./stopped-writer-recovery.js').assertTaskNotFenced(root,active.task_token);
 const file=taskBindingPath(root,active.task_token);
 const record=makeRecord(active,updatedAt);
 writeAtomic(file,record);
 return {task_file:file,record};
}

function readActiveBinding(root,{duringWrite=false}={}){
 const lockFile=activeBindingPath(root)+'.lock';
 if(!duringWrite&&fs.existsSync(lockFile))throw Error('WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND');
 const active=readMaybe(activeBindingPath(root),16*1024);
 if(!active)return null;
 if(active.binding_scope_version!==1)return active; // Backward compatible legacy record.
 if(poolConfigPresent(root)){
  // Pool mode: the global pointer is informational only; never fail closed
  // because another live workspace advanced it.
  return active;
 }
 const scoped=readMaybe(taskBindingPath(root,active.task_token),64*1024);
 if(!validateScopedRecord(scoped,active))throw Error('ACTIVE_WAKE_BINDING_SCOPE_MISMATCH');
 return active;
}
function readActiveBindingForTask(root,token){
 return readTaskBinding(root,token);
}
function writeTaskBinding(root,binding,{expectedTaskSha256,skipCompatPointer=false}={}){
 if(!binding||!TOKEN.test(binding.task_token||'')||typeof binding.task_id!=='string'||
   !binding.expected_workspace||!binding.phase)throw Error('WAKE_BINDING_SCOPE_REQUIRED');
 const lockFile=taskBindingPath(root,binding.task_token)+'.lock';
 fs.mkdirSync(path.dirname(lockFile),{recursive:true});
 let fd;
 try{fd=fs.openSync(lockFile,'wx')}catch(error){
  if(error.code==='EEXIST')throw Error('TASK_WAKE_BINDING_LOCK_BUSY_NO_RETRY');
  throw error;
 }
 try{
  require('./stopped-writer-recovery.js').assertTaskNotFenced(root,binding.task_token);
  const previous=readTaskBinding(root,binding.task_token);
  if(expectedTaskSha256!==undefined&&bindingDigest(previous)!==expectedTaskSha256)
   throw Error('TASK_WAKE_BINDING_CHANGED_NO_RETRY');
  if(previous&&!sameScope(previous,binding))throw Error('TASK_WAKE_BINDING_SCOPE_CONFLICT_NO_RETRY');
  const active={...binding,binding_scope_version:1};
  const written=writeTaskSnapshot(root,active);
  if(!skipCompatPointer)syncCompatibilityPointer(root,active);
  return {...written,binding:active,active_file:activeBindingPath(root)};
 }finally{fs.closeSync(fd);try{fs.unlinkSync(lockFile)}catch{}}
}
function readTaskBinding(root,token){
 const scoped=readMaybe(taskBindingPath(root,token),64*1024);
 if(!scoped)return null;
 if(scoped.schema_version!==1||scoped.scope_version!==1||scoped.record_kind!=='BINDING_SNAPSHOT'||
   scoped.task_token!==token||scoped.binding?.task_token!==token||
   scoped.task_id!==scoped.binding.task_id||scoped.phase!==scoped.binding.phase||
   scoped.workspace!==scoped.binding.expected_workspace)throw Error('TASK_WAKE_BINDING_SCOPE_INVALID');
 return scoped.binding;
}
function scopedBinding(root,token){
 try{return readTaskBinding(root,token)}catch{return null}
}
function readCompatibilityPointer(root){
 try{return readMaybe(activeBindingPath(root),16*1024)}catch{return null}
}
function legacyActiveBinding(root,expectedToken){
 const active=(()=>{try{return readActiveBinding(root)}catch{return null}})();
 return active?active:null;
}
function writeActiveBinding(root,binding,{expectedActiveSha256}={}){
 if(!binding||!TOKEN.test(binding.task_token||'')||typeof binding.task_id!=='string'||
   !binding.expected_workspace||!binding.phase)throw Error('WAKE_BINDING_SCOPE_REQUIRED');
 const lockFile=activeBindingPath(root)+'.lock';
 fs.mkdirSync(path.dirname(lockFile),{recursive:true});
 let fd;
 try{fd=fs.openSync(lockFile,'wx')}catch(error){
  if(error.code==='EEXIST')throw Error('WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND');
  throw error;
 }
 try{
  require('./stopped-writer-recovery.js').assertTaskNotFenced(root,binding.task_token);
  const current=readActiveBinding(root,{duringWrite:true});
  if(expectedActiveSha256!==undefined&&bindingDigest(current) !== expectedActiveSha256)
   throw Error('ACTIVE_WAKE_BINDING_CHANGED_NO_RETRY');
  const active={...binding,binding_scope_version:1};
  const file=taskBindingPath(root,active.task_token);
  const previous=readTaskBinding(root,active.task_token);
  if(previous){
   if(!sameScope(previous,active))throw Error('TASK_WAKE_BINDING_SCOPE_CONFLICT_NO_RETRY');
  }
  if(current&&current.task_token!==active.task_token)preserveTaskBinding(root,current);
  writeTaskSnapshot(root,active);
  writeAtomic(activeBindingPath(root),active);
  return {active_file:activeBindingPath(root),task_file:file,binding:active};
 }finally{fs.closeSync(fd);try{fs.unlinkSync(lockFile)}catch{}}
}
function preserveTaskBinding(root,binding){
 if(!binding||!TOKEN.test(binding.task_token||''))throw Error('WAKE_BINDING_TASK_TOKEN_INVALID');
 require('./stopped-writer-recovery.js').assertTaskNotFenced(root,binding.task_token);
 const existing=readTaskBinding(root,binding.task_token);
 if(existing){
  const normalizedExisting={...existing};delete normalizedExisting.binding_scope_version;
  const normalizedPrior={...binding};delete normalizedPrior.binding_scope_version;
  if(!sameScope(existing,binding)||JSON.stringify(normalizedExisting)!==JSON.stringify(normalizedPrior))
   throw Error('TASK_WAKE_BINDING_ARCHIVE_CONFLICT');
  return {task_file:taskBindingPath(root,binding.task_token),already_present:true};
 }
 const archived={...binding,binding_scope_version:1};
 const record={schema_version:1,scope_version:1,record_kind:'BINDING_SNAPSHOT',task_id:archived.task_id,
  task_token:archived.task_token,run_id:archived.run_id||null,workspace:archived.expected_workspace,
  phase:archived.phase,conversation_id:archived.conversation_id||null,
  generation_id:archived.generation_id||null,updated_at:new Date().toISOString(),binding:archived};
 const file=taskBindingPath(root,archived.task_token);
 writeAtomic(file,record);
 return {task_file:file,already_present:false};
}

function writeExclusiveOrVerify(file,value){
 const expected=JSON.stringify(value,null,2)+'\n';
 try{
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const fd=fs.openSync(file,'wx');
  try{fs.writeFileSync(fd,expected,'utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  return false;
 }catch(error){
  if(error.code!=='EEXIST')throw error;
  const existing=fs.readFileSync(file,'utf8');
  if(existing!==expected)throw Error('OPERATOR_BINDING_ARCHIVE_CONFLICT');
  return true;
 }
}

function archiveActiveBinding(root,{taskId,taskToken,expectedWorkspace,expectedActiveSha256,
 archiveRecord}={}){
 if(!TOKEN.test(taskToken||'')||typeof taskId!=='string'||!expectedWorkspace||
   !archiveRecord||archiveRecord.kind!=='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'||
   archiveRecord.task_id!==taskId||archiveRecord.task_token!==taskToken||
   archiveRecord.workspace!==expectedWorkspace||archiveRecord.delivery_outcome!=='UNKNOWN'||
   archiveRecord.no_retry!==true||typeof archiveRecord.archived_at!=='string')
  throw Error('OPERATOR_BINDING_ARCHIVE_CONTRACT_INVALID');
 const activeFile=activeBindingPath(root);
 const scopedMode=poolConfigPresent(root);
 const lockFile=(scopedMode?taskBindingPath(root,taskToken):activeFile)+'.lock';
 fs.mkdirSync(path.dirname(lockFile),{recursive:true});
 let fd;
 try{fd=fs.openSync(lockFile,'wx')}catch(error){
  if(error.code==='EEXIST')throw Error('WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND');
  throw error;
 }
 try{
  const current=scopedMode?readTaskBinding(root,taskToken):readMaybe(activeFile,16*1024);
  require('./stopped-writer-recovery.js').assertTaskNotFenced(root,taskToken);
  if(!current||current.task_id!==taskId||current.task_token!==taskToken||
    path.resolve(current.expected_workspace||'').toLowerCase()!==path.resolve(expectedWorkspace).toLowerCase()||
    current.no_retry!==true)throw Error('OPERATOR_BINDING_ARCHIVE_TARGET_MISMATCH');
  const archiveFile=forceArchivePath(root,taskToken);
  const archiveSha=bindingDigest(archiveRecord);
  const alreadyArchived=current.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&
   current.operator_archive_sha256===archiveSha;
  if(alreadyArchived){
   const existing=readMaybe(archiveFile,128*1024);
   if(!existing||JSON.stringify(existing)!==JSON.stringify(archiveRecord))
    throw Error('OPERATOR_BINDING_ARCHIVE_RECORD_MISMATCH');
   const scoped=readMaybe(taskBindingPath(root,taskToken),64*1024);
   if(!validateScopedRecord(scoped,current))throw Error('ACTIVE_WAKE_BINDING_SCOPE_MISMATCH');
   return {stage:'OPERATOR_BINDING_ALREADY_ARCHIVED',binding:current,archive_file:archiveFile,
    archive_sha256:archiveSha,active_file:activeFile};
  }
  if(current.state!=='ARMED')throw Error('OPERATOR_BINDING_NOT_ARMED_NO_RETRY');
  if(expectedActiveSha256!==undefined&&bindingDigest(current)!==expectedActiveSha256)
   throw Error('ACTIVE_WAKE_BINDING_CHANGED_NO_RETRY');
  if(archiveRecord.binding_sha256!==bindingDigest(current))
   throw Error('OPERATOR_BINDING_ARCHIVE_SOURCE_CHANGED_NO_RETRY');
  writeExclusiveOrVerify(archiveFile,archiveRecord);
  const archived={...current,state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',no_retry:true,
   operator_archived_at:archiveRecord.archived_at,operator_archive_sha256:archiveSha,
   binding_scope_version:1};
  const scoped={schema_version:1,scope_version:1,record_kind:'BINDING_SNAPSHOT',
   task_id:archived.task_id,task_token:archived.task_token,run_id:archived.run_id||null,
   workspace:archived.expected_workspace,phase:archived.phase,
   conversation_id:archived.conversation_id||null,generation_id:archived.generation_id||null,
   updated_at:archiveRecord.archived_at,binding:archived};
  // The task snapshot is written first. A crash between the two atomic writes
  // makes readers fail closed; a repeated exact archive can complete the pointer.
  writeAtomic(taskBindingPath(root,taskToken),scoped);
  if(!scopedMode)writeAtomic(activeFile,archived);
  else{
   // The compatibility pointer may belong to another task.
   let pointerFd;
   try{pointerFd=fs.openSync(activeFile+'.lock','wx')}
   catch(error){if(error.code!=='EEXIST')throw error}
   if(pointerFd!==undefined)try{
    const pointer=readMaybe(activeFile,16*1024);
    if(pointer?.task_token===taskToken&&bindingDigest(pointer)===bindingDigest(current))
     writeAtomic(activeFile,archived);
   }finally{fs.closeSync(pointerFd);try{fs.unlinkSync(activeFile+'.lock')}catch{}}
  }
  return {stage:'OPERATOR_FORCE_ARCHIVED_UNKNOWN_NO_RETRY',binding:archived,
   archive_file:archiveFile,archive_sha256:archiveSha,active_file:activeFile};
 }finally{fs.closeSync(fd);try{fs.unlinkSync(lockFile)}catch{}}
}

function readBindingForTask(root,token){
 if(!poolConfigPresent(root))return null;
 try{return poolStore().readBindingForTask(root,token)}catch{return null}
}
function activePoolBindings(root){
 if(!poolConfigPresent(root))return [];
 try{
  const store=poolStore();
  return store.readLeases(root).filter(l=>['RESERVED','ACTIVE'].includes(l.state))
   .map(l=>({...l,binding:store.readBindingForTask(root,l.task_token)?.resource||null}));
 }catch{return []}
}
module.exports={activeBindingPath,taskBindingPath,forceArchivePath,readActiveBinding,
 readActiveBindingForTask,readTaskBinding,scopedBinding,legacyActiveBinding,readCompatibilityPointer,writeTaskBinding,
 writeActiveBinding,preserveTaskBinding,archiveActiveBinding,bindingDigest,
 readBindingForTask,activePoolBindings,DEFAULT_WORKER_ID};

