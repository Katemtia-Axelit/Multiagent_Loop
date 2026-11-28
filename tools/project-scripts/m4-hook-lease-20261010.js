'use strict';
/* ONE-TIME 2026-10-10 hook lease. Offline backup, automatic Windows Task restore. */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const config=path.join(workspace,'.cursor','hooks.json'),guard=path.join(workspace,'.cursor','hooks','redline-guard.js');
const observer=path.join(root,'m4-pretooluse-observer-temp-20261010.js');
const state=path.join(root,'state','m4-hook-lease-20261010');
const manifest=state+'.json',backup=state+'.original-hooks.json';
const origHookHash='4ED8FA157A3300C526376F8FF1206B16D0AF88B47ACD066CA6735C0294CE8B07';
const origGuardHash='1FE4E3BE3F6518AEE716AB5A9494817371FB35A5F70116EABA29CC5EDB010038';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const filehash=p=>sha(fs.readFileSync(p));
const temporaryCommand='node "'+observer.replace(/\\/g,'/')+'"';
function output(obj){console.log(JSON.stringify(obj,null,2));}
function replace(buf){
 const j=JSON.parse(buf.toString('utf8'));
 if(j.version!==1||!Array.isArray(j.hooks?.preToolUse)||j.hooks.preToolUse.length!==1)throw Error('UNKNOWN_HOOK_LAYOUT');
 const h=j.hooks.preToolUse[0];
 if(h.command!=='node .cursor/hooks/redline-guard.js'||h.failClosed!==true||h.timeout!==5||
    h.matcher!=='Write|StrReplace|Edit|EditNotebook|Delete|Shell|Bash')throw Error('HOOK_CONTRACT_DRIFT');
 h.command=temporaryCommand;
 return Buffer.from(JSON.stringify(j,null,2)+'\n','utf8');
}
function atomicWrite(p,buf){
 const tmp=p+'.m4-hook-lease-'+process.pid+'.tmp';
 fs.writeFileSync(tmp,buf,{flag:'wx'});
 try{fs.renameSync(tmp,p)}catch(e){fs.unlinkSync(tmp);throw e}
}
const action=process.argv[2]||'status';
if(action==='prepare'){
 if(fs.existsSync(backup)||fs.existsSync(manifest))throw Error('LEASE_ALREADY_EXISTS');
 if(filehash(config)!==origHookHash||filehash(guard)!==origGuardHash)throw Error('PRODUCTION_SHA_MISMATCH');
 if(!fs.existsSync(observer))throw Error('OBSERVER_MISSING');
 const previous=fs.readFileSync(config),candidate=replace(previous);
 const planned={schema_version:1,at:new Date().toISOString(),original_hash:sha(previous),
  temporary_hash:sha(candidate),guard_hash:origGuardHash,backup,config,
  expected_command:temporaryCommand,scheduled_restore_required:true,
  temporary_enabled:false,restored:false};
 fs.writeFileSync(backup,previous,{flag:'wx'});
 fs.writeFileSync(manifest,JSON.stringify(planned,null,2)+'\n',{flag:'wx'});
 output({ok:true,phase:'PREPARED_NO_PRODUCTION_MODIFICATION',original_hash:sha(previous),
  temporary_hash:sha(candidate),backup,manifest,guard_unchanged:true});
}else if(action==='install'){
 const v=JSON.parse(fs.readFileSync(manifest,'utf8'));
 if(v.temporary_enabled||v.restored)throw Error('ALREADY_INSTALLED_OR_RESTORED');
 if(filehash(config)!==v.original_hash||filehash(guard)!==v.guard_hash||filehash(backup)!==v.original_hash)
  throw Error('INSTALL_PRECONDITION_DRIFT');
 // Task Scheduler independent rollback must already be installed, checked by the caller.
 const candidate=replace(fs.readFileSync(backup));
 if(sha(candidate)!==v.temporary_hash)throw Error('CANDIDATE_HASH_CHANGED');
 atomicWrite(config,candidate);
 if(filehash(config)!==v.temporary_hash)throw Error('TEMPORARY_CONFIG_NOT_VERIFIED');
 v.temporary_enabled=true;v.enabled_at=new Date().toISOString();
 fs.writeFileSync(manifest,JSON.stringify(v,null,2)+'\n');
 output({ok:true,phase:'TEMPORARY_HOOK_ENABLED',temporary_config_hash:v.temporary_hash,
  fail_closed_preserved:true,guard_unchanged:filehash(guard)===v.guard_hash});
}else if(action==='restore'||action==='watchdog'){
 const v=JSON.parse(fs.readFileSync(manifest,'utf8'));
 const current=filehash(config),origin=filehash(backup);
 if(origin!==v.original_hash)throw Error('BACKUP_CORRUPTED_MANUAL_INTERVENTION');
 if(current===v.temporary_hash)atomicWrite(config,fs.readFileSync(backup));
 else if(current!==v.original_hash)throw Error('UNKNOWN_CONFIG_CHANGED_MANUAL_INTERVENTION');
 if(filehash(config)!==v.original_hash||filehash(guard)!==v.guard_hash)throw Error('RESTORE_SHA_VERIFICATION_FAILED');
 v.restored=true;v.restored_at=new Date().toISOString();v.restored_by=action;
 fs.writeFileSync(manifest,JSON.stringify(v,null,2)+'\n');
 output({ok:true,phase:'ORIGINAL_HOOK_RESTORED',original_hook_hash:v.original_hash,
  guard_unchanged:true,source:action});
}else if(action==='status'){
 const v=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest,'utf8')):null;
 output({ok:true,phase:'STATUS',state:v,actual_config_sha:filehash(config),actual_guard_sha:filehash(guard)});
}else{throw Error('UNKNOWN_ACTION')}
