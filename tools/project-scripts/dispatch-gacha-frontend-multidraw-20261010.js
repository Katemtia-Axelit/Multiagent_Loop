'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_GACHA_FRONTEND_MULTIDRAW_20261010_I',taskId='LT-P0-GACHA-FRONTEND-MULTIDRAW';
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_multidraw_contract.py',compatFile='src/index.html';
const ledger='LEARNING_TOOL_P0_TIME_MATCH_20261010';
const prompt=[
 "TASK_TOKEN: LT_P0_GACHA_FRONTEND_MULTIDRAW_20261010_I",
 "TASK_ID: LT-P0-GACHA-FRONTEND-MULTIDRAW",
 "Implement the next REAL PRODUCT feature using original Cursor PRIMARY Agent: make the already-tested Factory POST /api/gacha/multi-draw available through existing study tool frontend, while preserving polished card-table theme and all existing single-card interaction. User desires full automation; no subagents/questions. Do NOT rewrite backend; it passed Controller independent 41/41 characterization tests after H ACCEPTED.",
 "Read ONLY static/app.js relevant gacha state/drawGacha/renderDrawnCard/refreshGachaStats, src/index.html card/stats markup/styles and the current characterize tests for context. Use existing getGachaAvailableMinutes() for 1..480 budget, gachaState.energy, gachaState.selectedTag. API payload: {available_time:1..480,count:2..5,energy,preferred_tag}. Response: {tasks:[...],total_minutes,remaining_minutes,pool}. No backend edits.",
 "Add accessible visible \"multi-draw\" control to gacha panel, including count selector 2..5 and a clear multi draw action button near the existing draw button (note old .gacha-multi-row currently display:none). Keep single draw accessible. Arrange compact responsive controls visually consistent with existing page (no competing duplicate prominent gacha primary). Add summary (tasks count, allocated minutes and remaining minutes) and a selection list for returned card previews. Protect titles/tags using DOM textContent or existing trusted escaping; NEVER splice API-provided text into unsanitized innerHTML.",
 "IMPORTANT existing renderDrawnCard(task,idx) exposes start/replace behaviors bound to gachaState.currentTaskId and current card DOM. For multi result do not render multiple simultaneous actionable cards: initially show a read-only list of all cards; clicking a list entry activates exactly ONE via existing renderDrawnCard and sets currentTaskId, canReplace=false so replacement cannot inflate the original packed budget. Previously selected entries remain available, but timer interactions must be tied to active card. Never draw additional cards when selecting an already-returned entry. One API request only per multi-click. If active timer is running, avoid silently switching away from it; preserve existing timer semantics.",
 "Use shared isDrawing/busy lock between single/multi; disable appropriate buttons during pending operations, restore after errors in finally; after multi failure show toast and safe state instead of orphaned loading visuals; switching to single draw clears only multi UI, not timer or stored tasks. Correctly respect empty /404/partial results. Call refreshGachaStats after successful multi draw and when necessary. Do not invent statistics or modify production records.",
 "Allowed writes EXACTLY: static/app.js, src/index.html, and NEW tests/characterize/test_gacha_frontend_multidraw_contract.py. Characterization test should verify named controls and contract wiring, safe card text rendering and DOM ID linkage in source, and new API behavior using disposable synthetic fixtures if useful; include at least 3 meaningful methods. Static-only contract does not constitute browser E2E; report this honestly. No other file writes.",
 "Run first focused RED contract test before frontend changes, then focused GREEN and complete project .venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -v (>=44 tests) with actual process exit0; run node --check static/app.js; git diff --check -- static/app.js src/index.html. Do not install anything, do not create project scratch logs or redirect shell output to files. Protect src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, .cursor/hooks*; do not touch live data or real port, no git stash/reset/checkout/clean/add/commit. Preserve every existing unstaged change.",
 "Budget up to 75 tools and <=2 debug cycles, no internal subagents. Final response exact changed files and test outputs, boundary limitations, and last line EXACTLY TASK_TOKEN: LT_P0_GACHA_FRONTEND_MULTIDRAW_20261010_I"
].join('\n');
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:75,max_debug_cycles:2},
 deliverables:[sourceFile,target,compatFile],write_scope:[sourceFile,target,compatFile],prompt};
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
 if(fs.existsSync(path.join(workspace,...target.split('/'))))throw Error('TARGET_ALREADY_EXISTS');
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
     allowed_write_scope:[sourceFile,target,compatFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
