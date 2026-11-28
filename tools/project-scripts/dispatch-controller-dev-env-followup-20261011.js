'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="CTRL_DEV_BAT_DC_RECOVERY_20261011_B",taskId="CTRL-DEV-BAT-DC-REPEAT-VERIFY";
const sourceFile='controller-dev-environment.ps1',target='controller-dev-dc-headless.js',compatFile='handoff/CURRENT_STATE.md',e2eFile='../../Desktop/Start_Dev_Environment.bat';
const ledger="CONTROLLER_DEV_ENV_STARTUP_20261011";
const prompt="TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_B\nTASK_ID: CTRL-DEV-BAT-DC-REPEAT-VERIFY\nUse ORIGINAL Cursor PRIMARY Agent. This is focused followup to completed A, not a new architecture. User expects true desktop BAT one-click startup and no extra focus-stealing CMD windows. Do not work on the learning-tool product, no internal subagents.\nController independently verified warm state: desktop BAT --status exit0, --doctor 12/12 exit0; PS parser 0 errors, JS syntax exit0, authenticated ChatGPT remote DC ping pong. However previous A full BAT returned NO_OLD_DC_TREE_TO_RESET and --restart-dc returned reset.matched=[], terminated=[]; no proof existing old DC Remote was actually stopped and replaced. Earlier A 83 tool calls exceeded 65 soft budget.\nONE GOAL: make and prove existing DC Remote replacement reliable when an existing DC process is active. Before modification, capture real existing node.exe remote PIDs and commandlines (both 'desktop-commander' and 'remote' match), preserve original Cursor, Edge, Clash, Relay, Watchers PIDs. If there are no old DC pids, investigate rather than fake this test. Inspect ResetDcRemoteRemote (PS1) and listDcRemotePids/terminateDcRemote (JS) for empty false matches, ignored enumeration errors, residuals and potential duplicate clients. Apply minimal targeted fixes ONLY if necessary, no new frameworks or helper files. On user-invoked BAT, stop ONLY matching old DC node.exe tree, wait for exit, then spawn ONE fresh headless DC. No broad taskkill /IM node.exe. Handle a child killed when parent tree terminated as already exited, not a false failure. Avoid unnecessary CPU busy loops and extra visible terminal windows. Maintain local-vs-authenticated-online distinction.\nALLOWED WRITES ONLY: C:\\Users\\wn\\Desktop\\Start_Dev_Environment.bat, C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-environment.ps1, C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js, C:\\Users\\wn\\.cursor\\controller-loop\\handoff\\CURRENT_STATE.md. %TEMP% for test logs/backups. No protected notes, DB, config, hooks, git reset, package install or product code. Do not restart Windows, Cursor or Edge. No Cursor CLI or unrelated model requests.\nTEST REQUIRED: take before PID evidence with old live DC (not empty), run EXACT desktop BAT no flags from cmd.exe with real exit code, save output+pre/post PID to TEMP; check prior matching PIDs gone and new DC active (will temporarily cut ChatGPT DC connection), check BAT --status and --doctor and preserve Relay/Watcher and Cursor/Edge. If needed test --restart-dc with same before/after proof. Parser 0 errors and node --check exit0. Never call local TLS authenticated; Controller will independently ping after handoff. Physical cold-boot double-click not performed; report this limitation explicitly. If tests fail after <=2 debug cycles, report BLOCKED with precise evidence, not a false PASS.\nMax 50 tool calls, no internal subagents; do not exceed scope, and keep final concise with true test exits and actual pre/post PID evidence. Last line exactly TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_B";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:50,max_debug_cycles:2},deliverables:[sourceFile,target,compatFile,e2eFile],write_scope:[sourceFile,target,compatFile,e2eFile],prompt};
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
