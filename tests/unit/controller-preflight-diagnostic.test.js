'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cp=require('node:child_process');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {preflight,preflightFailureFields}=require('../../src/dispatch/controller-dispatch-task.js');

function manifest(){return {task_id:'TEST-PREFLIGHT-DIAGNOSTIC',task_token:'TEST_PREFLIGHT_DIAGNOSTIC',
 mode:'Plan',plan_model_profile:{model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true}}}
function envelope(){return {mode:'Plan'}}

// A failed Verify emits only a bounded JSON code/counts. execFileSync throws
// for the script's expected nonzero status; osGuard must preserve that signal.
const targetContract=require('../../src/core/worker-resource-target.js');
const original=cp.execFileSync;
try{
 cp.execFileSync=()=>{const error=Error('Command failed: powershell.exe PRIVATE_PATH');
  error.status=3;error.stdout=Buffer.from(JSON.stringify({ok:false,code:'WAITING_FOR_MAIN_CURSOR_CDP',
   stage:'Verify',win_count:0,listener_count:1,workspace:'PRIVATE_PATH'}));throw error;};
 const driver=Object.create(PrimaryCursorCDPDriver.prototype);driver.workspace='PRIVATE_PATH';
 driver.port=41383;driver.profilePath='PRIVATE_PROFILE';driver.target=null;
 assert.throws(()=>driver.osGuard(),error=>{
  assert.equal(error.code,'PRIMARY_CDP_VERIFY_FAILED');
  assert.equal(error.message,'PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=1');
  assert.equal(error.message.includes('PRIVATE_PATH'),false);
  assert.equal(error.diagnostic.window_count,0);
  assert.equal(error.diagnostic.listener_count,1);
  return true;
 });
}finally{cp.execFileSync=original}
// Target resolution in preflight does not require explicit ports/profiles.
const resolved=targetContract.validateTargets({resources:[
 {worker_id:'infra-worker',workspace_id:'multiagent-loop',workspace_path:'D:\\ws\\loop',
  controller_id:'ctrl-infra'},
 {worker_id:'learning-worker',workspace_id:'main',workspace_path:'D:\\ws\\learn',
  controller_id:'ctrl-learn'}]},
 {workspacePath:id=>'D:\\ws\\'+(id==='main'?'learn':'loop'),
  toolPath:id=>id==='cursor'?'C:\\Cursor\\Cursor.exe':null});
assert.equal(resolved.browser.cdp_host,'127.0.0.1');
assert.equal(resolved.browser.cdp_port,41383);
assert.equal(new Set(resolved.resources.map(r=>r.browser_key)).size,1);

const root=fs.mkdtempSync(path.join(os.tmpdir(),'runner-preflight-diagnostic-'));
try{
 const m=manifest(),e=envelope(),sha='A'.repeat(64);
 const failure=Error('CHILD_NONZERO:runner:PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=0');
 assert.deepEqual(preflightFailureFields(failure),{code:'WAITING_FOR_MAIN_CURSOR_CDP',exit_code:3,
  window_count:0,listener_count:0});
 assert.throws(()=>preflight(m,e,{root,prepareFn:()=>({sha256:sha}),invokeFn:()=>{throw failure},
  now:()=>new Date('2026-12-21T09:00:00.000Z')}),/PRIMARY_CDP_VERIFY_FAILED/);
 const log=path.join(root,'logs','dispatch-preflight',m.task_token+'.jsonl');
 const rows=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(JSON.parse);
 assert.equal(rows.length,1);
 assert.equal(rows[0].stage,'PREFLIGHT');assert.equal(rows[0].outcome,'BLOCKED');
 assert.equal(rows[0].code,'WAITING_FOR_MAIN_CURSOR_CDP');assert.equal(rows[0].child_exit_code,3);
 assert.equal(rows[0].window_count,0);assert.equal(rows[0].listener_count,0);
 assert.equal(JSON.stringify(rows[0]).includes('PRIVATE_PATH'),false);
 assert.equal(JSON.stringify(rows[0]).includes('PRIMARY_CDP_VERIFY_FAILED'),false);
 assert.equal(fs.existsSync(path.join(root,'state','dispatch-auto',m.task_token+'.json')),false);

 const ready=preflight(m,e,{root,prepareFn:()=>({sha256:sha}),invokeFn:()=>({stage:'PREFLIGHT',
  code:'READY_FOR_FOCUS_FREE_DISPATCH',sha256:sha,report:{ready:true}}),
  now:()=>new Date('2026-12-21T09:00:01.000Z')});
 assert.equal(ready.stage,'PREFLIGHT');
 const after=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(JSON.parse);
 assert.equal(after.length,2);assert.equal(after[1].outcome,'READY');

 const blockedRoot=path.join(root,'not-a-directory');fs.writeFileSync(blockedRoot,'x');
 assert.doesNotThrow(()=>preflight(m,e,{root:blockedRoot,prepareFn:()=>({sha256:sha}),
  invokeFn:()=>({stage:'PREFLIGHT',code:'READY_FOR_FOCUS_FREE_DISPATCH',sha256:sha,report:{ready:true}})}));
 console.log(JSON.stringify({ok:true,checks:16,
  preservesBoundedVerifyReason:true,recordsBlockedAndReadyPreflights:true,
  excludesPathsAndRawErrors:true,logFailureDoesNotChangeReadiness:true,noSendIntentWritten:true}));
}finally{fs.rmSync(root,{recursive:true,force:true})}
