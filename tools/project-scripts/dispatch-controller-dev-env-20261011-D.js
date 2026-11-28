'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="CTRL_DEV_BAT_DC_RECOVERY_20261011_D",taskId="CTRL-DEV-BAT-POSTENUM-FAILCLOSED";
const sourceFile='controller-dev-environment.ps1',target='controller-dev-dc-headless.js',compatFile='handoff/CURRENT_STATE.md',e2eFile='../../Desktop/Start_Dev_Environment.bat';
const ledger="CONTROLLER_DEV_ENV_STARTUP_20261011";
const prompt="TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_D\nTASK_ID: CTRL-DEV-BAT-POSTENUM-FAILCLOSED\nOriginal Cursor PRIMARY Agent, same no-focus handoff workflow, unique token. This is a VERY SMALL correctness follow-up for controller-dev-dc-headless.js ONLY, not a product development task. NO subagents, NO questions. Previous C real warm BAT+DC replacement passed, Doctor12/12, ChatGPT-side authenticated Remote MCP ping passed. Do NOT rerun full BAT, do not kill live DC, do not restart Windows/Cursor/Edge. No refactor, no architecture, no extra commands.\nController has independently identified an exact fail-open bug in EXISTING production JS. Current terminateDcRemote(): const postList=listDcRemotePids(); const residualMatched=postList.pids.filter(p=>matched.includes(p)); return {...resettable:(residualMatched.length===0),error:found.error}; This loses postList.error. If Get-CimInstance fails AFTER taskkill, postList.pids=[] and postList.error non-null; resettable true, error null -> restart branch wrongly starts new DC despite unknown residual old process. Also inside taskkill catch, a post enumeration error currently results in incorrectly treating the PID as already_exited. Fix both by propagating enumeration errors and not asserting already_exited unless query succeeded and PID is absent.\nOne preferred tiny correction: return error:found.error||postList.error (plus any intermediate per-PID enumeration errors), resettable should require postList.error===null and postList.pids.length===0 (not just initial PID intersection); while per-PID post query fails, track it as failed or propagate error so restart branch refuses new spawn. Honor C existing fail-closed guard. Keep output backward compatible. Never call broad taskkill; only exact filtered node.exe DC Remote. JS start and status paths unchanged. Do not modify PS1 or BAT; no additional recovery loops.\nALLOWED PERSISTENT WRITES EXACTLY C:\\Users\\wn\\.cursor\\controller-loop\\controller-dev-dc-headless.js and C:\\Users\\wn\\.cursor\\controller-loop\\handoff\\CURRENT_STATE.md. Temporary diagnostic backups/tests only under %TEMP%. Preserve all unrelated changes and existing files; no git reset/clean, package install, network fetch, Cursor CLI, user notes/db/config/hooks. Do not change watchers/bridge.\nTEST: node --check production JS exit0; create TEMP-only isolated test that executes or loads ACTUAL current production JS under mocked child_process/PowerShell enumeration to assert restart refuses spawn if: (1) initial enumerate fails, (2) per-PID verification fails, (3) final post-enumeration fails, (4) residual process remains; and check (5) clean tree is allowed. No live DC restart for this failure simulation. Record output/true exit; OPTIONAL read-only desktop BAT --doctor to confirm warm 12/12, and only if it will not produce extra visible windows. No repeated full BAT runs or extra infra. Max 18 tool calls, max 1 debug cycle. Return concise fact-based report and final line exactly TASK_TOKEN: CTRL_DEV_BAT_DC_RECOVERY_20261011_D";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:18,max_debug_cycles:1},deliverables:[target,compatFile],write_scope:[target,compatFile],prompt};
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
