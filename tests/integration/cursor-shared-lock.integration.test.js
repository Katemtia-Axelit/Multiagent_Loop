'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const {acquireSharedCursorLock}=require('../../src/core/cursor-shared-lock.js');
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-legacy-file-lock-'));
 const filename=path.join(root,'dispatch-ui.lock');
 const probe=()=>{
  const p=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',path.join(__dirname, './cursor-shared-lock-legacy-probe.ps1'),'-Path',filename],
    {encoding:'utf8',timeout:5000,windowsHide:true});
  if(p.error||p.status!==0)throw Error('LEGACY_PROBE_ERROR_'+p.stderr);
  return p.stdout.trim();
 };
 const held=await acquireSharedCursorLock(root,'LOCK_BRIDGE_INTEGRATION_001');
 try{
  assert.strictEqual(path.resolve(held.lockPath),path.resolve(filename));
  assert.strictEqual(probe(),'BLOCKED');
 }finally{await held.release()}
 assert.strictEqual(probe(),'ACQUIRED');
 fs.rmSync(root,{recursive:true,force:true});
 console.log(JSON.stringify({ok:true,code:'WINDOWS_SHARED_FILESHARE_NONE_LOCK',old_dispatcher_cannot_enter_while_new_holds:true,
 after_release_old_dispatcher_can_enter:true,no_real_cursor_interaction:true}));
})().catch(e=>{console.error(e);process.exitCode=1});
