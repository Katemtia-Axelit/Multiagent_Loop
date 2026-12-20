'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const TOKEN=/^[A-Z0-9_]{12,110}$/;
const activeBindingPath=root=>path.join(root,'state','cursor-wake-binding.json');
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
function readActiveBinding(root,{duringWrite=false}={}){
 const lockFile=activeBindingPath(root)+'.lock';
 if(!duringWrite&&fs.existsSync(lockFile))throw Error('WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND');
 const active=readMaybe(activeBindingPath(root),16*1024);
 if(!active)return null;
 if(active.binding_scope_version!==1)return active; // Backward compatible legacy record.
 const scoped=readMaybe(taskBindingPath(root,active.task_token),64*1024);
 if(!validateScopedRecord(scoped,active))throw Error('ACTIVE_WAKE_BINDING_SCOPE_MISMATCH');
 return active;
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
function writeActiveBinding(root,binding,{expectedActiveSha256}={}){
 if(!binding||!TOKEN.test(binding.task_token||'')||typeof binding.task_id!=='string'||
   !binding.expected_workspace||!binding.phase)throw Error('WAKE_BINDING_SCOPE_REQUIRED');
 const lockFile=activeBindingPath(root)+'.lock';
 fs.mkdirSync(path.dirname(lockFile),{recursive:true});
 let fd;
 try{fd=fs.openSync(lockFile,'wx')}catch(error){
  if(error.code==='EEXIST')throw Error('WAKE_BINDING_LOCK_BUSY_NO_RETRY');
  throw error;
 }
 try{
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
  const record={schema_version:1,scope_version:1,record_kind:'BINDING_SNAPSHOT',task_id:active.task_id,
   task_token:active.task_token,run_id:active.run_id||null,workspace:active.expected_workspace,
   phase:active.phase,conversation_id:active.conversation_id||null,
   generation_id:active.generation_id||null,updated_at:new Date().toISOString(),binding:active};
  writeAtomic(file,record);
  writeAtomic(activeBindingPath(root),active);
  return {active_file:activeBindingPath(root),task_file:file,binding:active};
 }finally{fs.closeSync(fd);try{fs.unlinkSync(lockFile)}catch{}}
}
function preserveTaskBinding(root,binding){
 if(!binding||!TOKEN.test(binding.task_token||''))throw Error('WAKE_BINDING_TASK_TOKEN_INVALID');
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

module.exports={activeBindingPath,taskBindingPath,readActiveBinding,readTaskBinding,
 writeActiveBinding,preserveTaskBinding,bindingDigest};
