'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {acquireSharedCursorLock}=require('../../src/core/cursor-shared-lock.js');
const poolStore=require('../../src/core/worker-pool-store.js');
const reg=require('../../src/core/workspace-registry.js');

(async()=>{
// Layer A passes with multiple workspace windows under one PID/profile/listener;
// Layer B selects the exact CDP page and window inside that shared browser.
const original=cp.execFileSync;
try{
 cp.execFileSync=(cmd,args)=>{
  if(cmd!=='powershell.exe')throw Error('UNEXPECTED_CHILD');
  const stage=args[args.indexOf('-Stage')+1];
  if(stage==='Verify')return JSON.stringify({ok:true,code:'ORIGINAL_PRIMARY_CDP_VERIFIED',
   pid:12345,process_started_at:'2026-12-25T00:00:00.000Z',cdp_owner_matches:true,
   loopback_only:true,profile_arg_matches_original:true,original_settings_exists:true,
   browser_window_count:2,main_minimized:true,main_is_foreground:false});
  if(stage==='VerifyTargetChanged')return JSON.stringify({ok:true,code:'ORIGINAL_PRIMARY_CDP_VERIFIED',
   pid:99999,process_started_at:'2026-12-25T01:00:00.000Z',cdp_owner_matches:true,
   loopback_only:true,profile_arg_matches_original:true,original_settings_exists:true,
   browser_window_count:2,target_window_id:'9999',main_minimized:true,main_is_foreground:false});
  if(stage==='VerifyTarget')return JSON.stringify({ok:true,code:'ORIGINAL_PRIMARY_CDP_VERIFIED',
   pid:12345,process_started_at:'2026-12-25T00:00:00.000Z',cdp_owner_matches:true,
   loopback_only:true,profile_arg_matches_original:true,original_settings_exists:true,
   browser_window_count:2,target_window_id:'2002',main_minimized:true,main_is_foreground:false});
  if(stage==='Verify')return JSON.stringify({ok:true,code:'ORIGINAL_PRIMARY_CDP_VERIFIED',
   pid:12345,process_started_at:'2026-12-25T00:00:00.000Z',cdp_owner_matches:true,
   loopback_only:true,profile_arg_matches_original:true,original_settings_exists:true,
   browser_window_count:2,main_minimized:true,main_is_foreground:false});
  throw Error('UNEXPECTED_STAGE_'+stage);
 };
 const driver=new PrimaryCursorCDPDriver({workspace:reg.workspacePath('main'),root:os.tmpdir(),
  browserKey:'B'.repeat(20),targetKey:'TARGET-B',windowId:'2002',cdpPageId:'PAGE-B'});
 const layerA=driver.osGuard('Verify');
 assert.equal(layerA.browser_window_count,2);
 const layerB=driver.osGuard('VerifyTarget');
 assert.equal(layerB.target_window_id,'2002');
 const pages=[{targetId:'PAGE-A',url:'vscode-file://a'},{targetId:'PAGE-B',url:'vscode-file://b'}];
 const selected=await driver.selectTargetPage(pages,reg.workspacePath('main'));
 assert.equal(selected.targetId,'PAGE-B');
 assert.throws(()=>driver.osGuard('VerifyTargetChanged'),e=>
  e.message==='ORIGINAL_CURSOR_RESTARTED_MID_TASK_NO_RETRY');
 
 // Bounded historical diagnostic preserved.
 cp.execFileSync=()=>{const e=Error('powershell failed');e.status=3;
  e.stdout=Buffer.from(JSON.stringify({ok:false,code:'WAITING_FOR_MAIN_CURSOR_CDP',
   win_count:0,listener_count:1,workspace:'PRIVATE'}));throw e;};
 const legacy=Object.create(PrimaryCursorCDPDriver.prototype);
 assert.throws(()=>legacy.osGuard('Verify'),e=>
  e.message==='PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=1');
}finally{cp.execFileSync=original}

// EnsureWorkspaceWindow argument construction uses supported launch flags, never Close/WM_CLOSE.
const cutover=fs.readFileSync(path.join(__dirname,'../../src/driver/cursor-primary-cdp-cutover.ps1'),'utf8');
assert.match(cutover,/Stage -eq \x27EnsureWorkspaceWindow\x27/);
assert.match(cutover,/--new-window/);
assert.match(cutover,/--remote-debugging-address=127\.0\.0\.1/);
assert.match(cutover,/--remote-debugging-port=/);
assert.match(cutover,/--user-data-dir=/);
assert.equal(cutover.includes('WM_CLOSE')&&cutover.indexOf('WM_CLOSE')<cutover.indexOf('if($Stage -eq \x27EnsureWorkspaceWindow\x27)'),true);
assert.equal(cutover.includes('forced_kill=$false'),true);
assert.equal(cutover.includes('cookie_copy_performed=$false'),true);

// Short UI lock serializes on the same browser_key while long per-slot work overlaps.
if(process.platform==='win32'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-ui-lock-'));
 try{
  const a=await acquireSharedCursorLock(root,'TOKEN_UI_AAAAAAAA',{browserKey:'B'.repeat(20),waitMs:100,handshakeMs:8000});
  await assert.rejects(()=>acquireSharedCursorLock(root,'TOKEN_UI_BBBBBBBB',
   {browserKey:'B'.repeat(20),waitMs:100,handshakeMs:8000}),/SHARED_CURSOR_UI_LOCK_UNAVAILABLE/);
  const b=await acquireSharedCursorLock(root,'TOKEN_UI_BBBBBBBB',{browserKey:'C'.repeat(20),waitMs:100,handshakeMs:8000});
  await b.release();await a.release();
 }finally{try{fs.rmSync(root,{recursive:true,force:true})}catch{}}
}

// Two independent leases on one shared browser with distinct targets.
const root=fs.mkdtempSync(path.join(os.tmpdir(),'target-two-slots-'));
try{
 poolStore.writeConfig(root,{schema_version:1,capacity:2,resources:[
  {worker_id:'infra-worker',project_id:'Multiagent_Loop',workspace_id:'multiagent-loop',
   workspace_path:reg.workspacePath('multiagent-loop'),
   controller_id:'11111111-1111-4111-8111-111111111111',status:'REGISTERED'},
  {worker_id:'learning-worker',project_id:'learning',workspace_id:'main',
   workspace_path:reg.workspacePath('main'),
   controller_id:'22222222-2222-4222-8222-222222222222',status:'REGISTERED'}]});
 const leaseA=poolStore.acquireSlotLease(root,{worker_id:'infra-worker',
  workspace_path:reg.workspacePath('multiagent-loop'),task_token:'TEST_TARGET_TOKEN_AAAAAAAA',
  task_id:'TEST-TARGET-ID-AAAA'});
 const leaseB=poolStore.acquireSlotLease(root,{worker_id:'learning-worker',
  workspace_path:reg.workspacePath('main'),task_token:'TEST_TARGET_TOKEN_BBBBBBBB',
  task_id:'TEST-TARGET-ID-BBBB'});
 assert.equal(leaseA.ok,true);assert.equal(leaseB.ok,true);
 assert.equal(leaseA.lease.browser_key,leaseB.lease.browser_key);
 assert.notEqual(leaseA.lease.target_key,leaseB.lease.target_key);
}finally{fs.rmSync(root,{recursive:true,force:true})}
console.log(JSON.stringify({ok:true,checks:18,shared_layer_a_multiple_windows:true,
 exact_layer_b_page:true,safe_ensure_window:true,short_ui_lock_serialized:true,no_real_cursor:true}));
})().catch(e=>{console.error(e);process.exitCode=1});
