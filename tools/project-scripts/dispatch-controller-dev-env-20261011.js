'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="CTRL_DEV_BAT_DC_RECOVERY_20261011_A",taskId="CTRL-DEV-BAT-DC-RECOVERY";
const sourceFile='controller-dev-environment.ps1',target='controller-dev-dc-headless.js',compatFile='handoff/CURRENT_STATE.md',e2eFile='../../Desktop/Start_Dev_Environment.bat';
const ledger="CONTROLLER_DEV_ENV_STARTUP_20261011";
const prompt="TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_A\nTASK_ID: CTRL-DEV-BAT-DC-RECOVERY\nYou are working in the ORIGINAL Cursor PRIMARY Agent. Important task outside product workspace: fix existing development launcher C:\\Users\\wn\\Desktop\\Start_Dev_Environment.bat and C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-environment.ps1, and if required controller-dev-dc-headless.js. Use absolute paths via terminal. This is NOT a product feature task. No subagents or questions; do not modify product.\nUSER GOAL: After Windows boot double-click BAT once to launch all environment: existing Cursor original profile CDP41383, Edge ChatGPT, Clash, local Controller Relay and both Watchers, DC Remote MCP. Do not mark complete based only on local process or TLS socket.\nVERIFIED FAILURE: Remote Desktop Commander list_devices said Online with old last_seen while ping and start_process hung, even while local node remote and TLS existed. User restored remote by stopping ONLY node.exe processes whose commandline matches desktop-commander AND remote, waiting 2sec, running node.exe C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js start. Verified ChatGPT-side pong 2026-10-11 04:28Z. Current healthy DC. Existing BAT currently invokes PowerShell entry. Inspect BEFORE edit; choose MINIMAL fix to reconcile DC remote reconnect after stale, including when TCP443 is established. On user-initiated launcher, a clean forced restart of only exact DC Remote processes may be the simplest deterministic strategy. Never terminate Cursor, Edge, Clash, unrelated node, or any user data.\nExisting controller-dev-environment.ps1 has RemoteDcState checking node remote processes and established TCP443, lines 138-154, primary launch and three watchers lines 188-278. Controller cannot locally prove authenticated remote; report 'UNVERIFIED_EXTERNAL_PING' clearly. Preserve previous working cold-start fixes, 35s extension heartbeat, scheduler, original Cursor GUI no CLI. Ensure old process trees quit before new headless spawn without duplicate clients or visible windows, and timeout/error reporting meaningful.\nALLOWED WRITE PATHS ONLY: C:\\Users\\wn\\Desktop\\Start_Dev_Environment.bat ; C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-environment.ps1 ; C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js ; C:\\Users\\wn\\.cursor\\controller-loop\\handoff\\CURRENT_STATE.md. Other files READ ONLY. Temp diagnostic logs under %TEMP% only. Before edits make backups under %TEMP%. No package install, git stash/reset, old Cursor task redelivery, mass kills.\nTEST REQUIRED: parse PS1 with 0 parse errors; node --check changed JS; run exact desktop BAT via cmd.exe /c with true process exit, check JSON DEPLOY_COMPLETE and doctor outputs, verify local service PIDs and DC headless. Be careful: BAT may deliberately restart the DC transport used by Controller; run such step last and make sure test result is persisted to TEMP so Controller can retrieve after reconnect. In the final report distinguish local startup from EXTERNAL ChatGPT DC ping (Controller verifies separately), and explicitly state Windows cold-boot double click still needs physical verification if not actually rebooted. If environment active, non-destructively preserve existing Cursor and Edge.\nEngineering: do not overengineer or overdefend. Up to 65 tool calls and 2 debugging cycles. Do not write anything outside scope. Final answer precise changes, tests, exits and remaining limitations. Last line exactly TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_A";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:65,max_debug_cycles:2},deliverables:[sourceFile,target,compatFile,e2eFile],write_scope:[sourceFile,target,compatFile,e2eFile],prompt};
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
