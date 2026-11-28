'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="CTRL_DEV_BAT_DC_RECOVERY_20261011_C",taskId="CTRL-DEV-BAT-DC-FAILCLOSED";
const sourceFile='controller-dev-environment.ps1',target='controller-dev-dc-headless.js',compatFile='handoff/CURRENT_STATE.md',e2eFile='../../Desktop/Start_Dev_Environment.bat';
const ledger="CONTROLLER_DEV_ENV_STARTUP_20261011";
const prompt="TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_C\nTASK_ID: CTRL-DEV-BAT-DC-FAILCLOSED\nOriginal Cursor PRIMARY Agent, focus-free CDP. Followup C to accepted B warm-path evidence, addressing TWO missed logical safety guards only. Do not redo A/B, do not create infrastructure, do not modify the learning-tool app. No internal subagents.\nController independent review of B: exact BAT real repeated warm start successfully replaced old DC PID pairs, doctor 12/12 PASS, and ChatGPT Remote MCP ping succeeded. However in CURRENT source C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js, restart mode does `const t=terminateDcRemote()` then unconditionally spawns a new DC even when t.error exists, t.failed is nonempty or t.resettable is false. This is a real possible duplicate DC on failed enumeration/kill. In C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-environment.ps1, after `$reset=ResetDcRemoteRemote`, the guard only refuses when `$reset.stopped_pids.Count -gt 0 -and !$reset.resettable`; if all kill calls fail, duplicates can spawn. Also the node.exe Get-CimInstance enumeration uses -ErrorAction SilentlyContinue so failures may appear as empty list.\nMake minimal fail-closed fixes: JS listDcRemotePids should reliably surface process-query errors (use PowerShell -ErrorAction Stop, propagate nonzero/invalid results as error), JS restart must REFUSE to spawn new DC and exit nonzero if enumeration error, unresolved failed stops, or residual old DC remains. PS1 ResetDcRemoteRemote should surface enumeration errors and the calling main flow must refuse any non-resettable or incomplete stop (regardless of stopped_pids.Count). Keep already_exited treatment for reaped children, no broad process kills, no retries on partial failure, preserve start and status modes. Don't overengineer.\nALLOWED WRITES EXACTLY controller-dev-dc-headless.js, controller-dev-environment.ps1, handoff/CURRENT_STATE.md under C:\\Users\\wn\\.cursor\\controller-loop. Desktop Start_Dev_Environment.bat is READ ONLY. TEMP diagnostic logs/backups allowed; no other permanent files, no DB/notes/config/hooks, no git reset, no installs, no package or network fetch beyond existing DC startup. Do not close Cursor/Edge/Clash/Relay/Watcher. Do not dispatch model tasks from BAT.\nTests concise and bounded: 1) PowerShell parser zero errors, node --check exit0; 2) demonstrate from source or minimal TEMP-only mocked failure probe that JS restart refuses spawn upon nonzero enumeration/kill failure without killing actual live DC; 3) one actual desktop BAT no-flags run with existing DC (not more than one), verify true exit0 and old-to-new DC PIDs + no duplicate, then BAT --doctor 12/12 exit0 and --status ready; logs all to TEMP. You may skip live restart if safe reachability is at risk, but honestly say unverified. Controller performs true ChatGPT-side remote ping on your final handoff; local TLS alone is not proof. Cold-boot double-click not physically tested, report honestly.\nMax 30 tool calls, <=1 debug cycle; stop after verified minimal changes and a concise factual handoff. No repeated shell probing / visible CMD unless actual test requires it. Last line exactly TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_C";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:30,max_debug_cycles:1},deliverables:[sourceFile,target,compatFile],write_scope:[sourceFile,target,compatFile],prompt};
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
