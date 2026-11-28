'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="CTRL_DEV_BAT_DC_RECOVERY_20261011_E",taskId="CTRL-DEV-BAT-DC-TEST-ISOLATION";
const sourceFile='controller-dev-environment.ps1',target='controller-dev-dc-headless.js',compatFile='handoff/CURRENT_STATE.md',e2eFile='../../Desktop/Start_Dev_Environment.bat';
const ledger="CONTROLLER_DEV_ENV_STARTUP_20261011";
const prompt="TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_E\nTASK_ID: CTRL-DEV-BAT-DC-TEST-ISOLATION\nYou are original Cursor PRIMARY Agent via no-focus CDP, followup to D with a VERIFIED REAL BUG in D test safety. Please avoid unnecessary exploration and no internal subagents. User wants genuine one-click BAT. Do not edit product app.\nPRIMARY URGENT ISSUE: D test C:\\Users\\wn\\AppData\\Local\\Temp\\test-dc-failclosed.js monkey-patches child_process.execFileSync ONLY but does NOT mock child_process.spawn. Its case 5 clean path actually executes production node child_process.spawn(npx desktop-commander remote), creating live duplicated DC Remote clients while claiming test was isolated. Controller independently verified 8 matching node.exe processes after D vs baseline 2. Baseline original known good pair from C: npx PID42188 + remote child8448; extra created during D test approx 05:48Z: npx 1604,43348,44220; children 42864,22300,4744. DO NOT assume PID identity blindly. First use Get-CimInstance Win32_Process commandline+CreationDate to recheck exact match node.exe with BOTH desktop-commander AND remote, and verify baseline pair still alive. Do NOT kill ANY unrelated node.exe or Cursor/Edge/Clash/relay/watchers, no broad taskkill /IM. Then terminate only extra test-created exact PID verified by both commandline and current create time; keep baseline PIDs 42188,8448, preferably handle children then parents, stop only PID-exact matching. If PIDs changed, recompute safest keeper based on earliest original pair and document. Save before/after process evidence under TEMP. Controller independently pings DC after Handoff; temporary loss of link may be tolerated but minimize.\nSECOND ISSUE: production C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js `terminateDcRemote()` now returns resettable=false if final post scan saw ANY remote process even if not in original matched PIDs; but `restart` still guards only enumError, failed and `residualMatched`; if new DC remote appears concurrently outside old matched set, `resettable` false yet guard passes and creates another duplicate. Add minimal `|| !t.resettable` guard and choose accurate reason e.g. reset_unverified. Make no other production JS changes.\nTEST SAFETY: Correct TEMP-only test-dc-failclosed.js or create one small replacement TEMP-only test. Mock child_process.spawn AS WELL as execFileSync, with sentinel/counter and EventEmitter fake process that emits 'spawn', has pid and unref. Assert mock called on success case; failure cases MUST NOT call spawn; all tests must exit expected and never launch real Desktop Commander. Evidence must prove no extra matching PIDs appear before vs after test, and no kill of baseline pair. Current JS has 5 tests: initial enumerate fail, per PID verify fail, final enum fail, residual remains, clean. ADD sixth case 'new unmatched DC after initial scan' => resettable false must refuse, no spawn. Avoid an accidental real child_process.spawn in test runner itself: spawning isolated node child with cp.spawnSync is okay, but the PRELOADED module must intercept production cp.spawn. Do not replay D dangerous original harness unmodified. Retain existing C/D fixes and already-exited classification.\nALLOWED PERSISTENT WRITES exactly C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js and C:\\Users\\wn\\.cursor\\controller-loop\\handoff\\CURRENT_STATE.md. TEMP test scripts, logs and backup allowed. No edit PS1, BAT, other infra, DB, notes/config/hooks. No package installs, git reset, Cursor CLI, model-task dispatch. Do not restart Windows or existing Cursor/Edge. No live BAT run/restart for this test. Node --check actual production JS exit0; actual controlled mock test exit0; after test DC exactly 2 commandline-matched PIDs one npx+one remote child, original preserved; Controller does external real ping post-handoff. Limit <=22 tool calls and max2 debugging cycles, avoid overengineering; stop and truthfully report on trouble. Last line EXACTLY TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_E";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:22,max_debug_cycles:2},deliverables:[target,compatFile],write_scope:[target,compatFile],prompt};
const sh=(...args)=>{
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],
 {encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:400000});
 if(p.status!==0)throw Error('CONTROLLER_'+args[0]+'_FAILED_'+(p.stdout||p.stderr||'').slice(0,450));
 const o=JSON.parse(p.stdout);if(o.ok!==true)throw Error('CONTROLLER_'+args[0]+'_REFUSED_'+o.code);
 return o;
};
class QuickConfirm extends PrimaryCursorCDPDriver{
 async confirm(t){
  if(!this.created||t!==token)throw Error('CONFIRM_TARGET_MISMATCH');
  const journal=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
  const since=Date.parse(journal.submit_intent_at);
  const transcriptRoot=path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae','agent-transcripts');
  for(let i=0;i<50;i++){
   this.assertStealthWindow();
   const matches=[];
   if(fs.existsSync(transcriptRoot))for(const entry of fs.readdirSync(transcriptRoot,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^[-0-9a-f]{36}$/i.test(entry.name))continue;
    const transcript=path.join(transcriptRoot,entry.name,entry.name+'.jsonl');
    if(!fs.existsSync(transcript)||fs.statSync(transcript).mtimeMs<since-30000)continue;
    const lines=fs.readFileSync(transcript,'utf8').split(/\r?\n/).filter(Boolean);
    for(const line of lines){
     let m;try{m=JSON.parse(line)}catch{continue}
     if(m.role!=='user')continue;
     const value=(m.message?.content||[]).filter(x=>x?.type==='text').map(x=>x.text).join('');
     if(value.includes('TASK_TOKEN: '+token)&&value.includes('TASK_ID: '+taskId))
       matches.push({conversation_id:entry.name,transcript_path:transcript});
    }
   }
   if(matches.length>1)throw Error('AMBIGUOUS_MULTIPLE_SUBMISSION_TRANSCRIPTS');
   if(matches.length===1)return {new_chat:true,verified_submission_transcript:true,
      evidence:{kind:'CURSOR_USER_TRANSCRIPT',...matches[0]}};
   await new Promise(resolve=>setTimeout(resolve,700));
  }
  throw Error('SUBMISSION_TRANSCRIPT_UNCONFIRMED_NO_RETRY');
 }
}
async function main(){
 const action=process.argv[2];
 if(!['preflight','send'].includes(action))throw Error('USAGE');
 if(validateEnvelope(envelope).length)throw Error('ENVELOPE_INVALID');
 const folders=['tasks','dispatches','reviews','collections','state/cursor-focus-free'];
 if(folders.some(dir=>fs.existsSync(path.join(root,dir,token+'.json'))))
   throw Error('TOKEN_PREVIOUSLY_USED_NO_RETRY');
 // Allowed existing startup files are repair targets.
 const batch=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers',ledger+'.json'),'utf8'));
 if(batch.status!=='OPEN'||batch.tasks.filter(t=>t.task_token===token).length!==1)
   throw Error('TASK_NOT_REGISTERED_IN_OPEN_BATCH');
 const driver=new QuickConfirm({root,workspace});
 try{
   const dispatcher=new OneShotDispatcher({root,driver});
   const pre=await dispatcher.preflight(envelope);
   console.log(JSON.stringify({stage:'PREFLIGHT',...pre}));
   if(!pre.ok||action==='preflight'){if(!pre.ok)process.exitCode=2;return}
   const file=path.join(root,'tasks',token+'.json');
   fs.writeFileSync(file,JSON.stringify(envelope,null,2)+'\n',{flag:'wx'});
   const reg=sh('register',file);console.log(JSON.stringify({stage:'REGISTER',code:reg.code}));
   const send=await dispatcher.dispatch(envelope);
   console.log(JSON.stringify({stage:'SUBMISSION',...send}));
   if(!send.ok){
     sh('mark',token,send.code==='AMBIGUOUS_NO_RETRY'?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
       JSON.stringify({reason:send.reason,not_retried:true}));
     process.exitCode=3;return;
   }
   const j=JSON.parse(fs.readFileSync(send.journal,'utf8'));
   if(j.state!=='CONFIRMED'||j.confirmation!=='CURSOR_USER_TRANSCRIPT_CONFIRMED')
     throw Error('QUICK_SUBMIT_CONFIRM_MISSING');
   const receipt=path.join(root,'dispatches',token+'.json');
   fs.writeFileSync(receipt,JSON.stringify({schema_version:1,task_id:taskId,task_token:token,
     status:'SUBMITTED',updated_at:new Date().toISOString(),workspace,chat:'NEW',
     requested_mode:'Agent',verified_mode:'Agent',mutation:'ALLOW',
     allowed_write_scope:[sourceFile,target,compatFile,e2eFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
