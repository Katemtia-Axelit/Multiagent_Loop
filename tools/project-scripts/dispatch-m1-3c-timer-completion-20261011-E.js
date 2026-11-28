'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_3_TIMER_COMPLETION_INTEGRITY_20261011_E",taskId="LT-M1-3C-TIMER-COMPLETION-INTEGRITY";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const httpTest='tests/characterize/test_http_characterization.py',timerService='server/services/timer.py',timerBP='server/blueprints/timer_bp.py';
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_3_TIMER_COMPLETION_INTEGRITY_20261011_E\nTASK_ID: LT-M1-3C-TIMER-COMPLETION-INTEGRITY\nPrimary original Cursor GUI Agent. This is bounded M1.3C session-completion integrity work in D:\\Axelit\\.工作\\trae\\超级自动化学习工具. Previous M1.3B functional changes verified independently 102/102 Python and 19/19 isolated Chromium, but Review NEEDS_FOLLOWUP due 87/55 tool-call policy violation. Its work is retained. Do not repeat B, do not touch unrelated gacha UI. No subagents.\nCRITICAL REAL CODE SEAMS: static/app.js async `confirmComplete(taskId)` calculates `actualMin=Math.max(1,Math.round((Date.now()-started_at)/60000))` and calls /api/timer/complete result:'completed' inside try/catch that discards all errors. It then unconditionally sets timerDockSession=null and calls `completeWithFeedback(taskId)`, potentially marking task completed (via /api/tasks/<id>/complete, discard and feedback) when timer API failed or session still active. This may diverge from server records. `stopTimerFromDock(sessionId)` abandoned route computes actualMin from `Date.now()-started_at` on running resumed session, ignoring timerDockSession.paused_seconds cumulative elapsed. MUST add RED evidence using real extracted production functions then minimally fix error handling and elapsed calculation. Consider timerDockPausedElapsed when paused; paused_seconds represents cumulative active elapsed in existing timer server model (not time spent paused). Do not invent behavior. Preserve existing timer-active state on failed API, no completion, no discard, no reset; on successful completed only then clear dock and continue existing task completion/care flow; on successful abandonment NEVER call completeWithFeedback or mark task complete, and task remains eligible.\nTests: Add >=2 isolated real Chromium cases to existing tests/e2e/gacha-multidraw-safe.spec.js using extracted authentic production `confirmComplete`, `stopTimerFromDock`, and narrow mocked `completeWithFeedback`, timer state, api and clock. Test timer complete rejected/aborted => no /api/tasks/id/complete/feedback, session/dock preserved, error surfaced and retry possible. Test resumed accumulated seconds => actual_minutes uses history + after-resume, UI finishes correctly and exactly one completed POST; test stop abandoned sends result:'abandoned' with accurate cumulative duration, and does not mark task completed. Existing 19 browser tests should remain passing, expect >=21. Keep source extraction faithful and note whole Factory page integration deferred M1.4.\nOptional focused Factory HTTP test in already-existing tests/characterize/test_http_characterization.py using its TEMP synthetic SQLite sandbox, confirm timer/start -> timer/complete(result completed or abandoned) updates sessions.result correctly; verify abandoned leaves tasks.completed=0; complete task route separately only on success. The server has a known Legacy synthetic timer/db-path gap unrelated to this scope; do not touch `server/backend_api.py` or real data. Only edit server/services/timer.py, timer_bp.py if RED proves backend business defect and it is essential; otherwise leave backend untouched.\nBounded security: numeric taskId validation at card completion and stop (avoid direct DOM string injection) only as needed to prevent a proven issue; do not overhaul feedback energy. Care modal, energy_after/mood_after handling and gacha stats/ledger reconciliation are a separate M1.3D task; do not rewrite those. UI style/assets remain unified vintage-fantasy and out of scope.\nEXACT authorized persistent files ONLY: static/app.js; tests/e2e/gacha-multidraw-safe.spec.js; tests/characterize/test_gacha_frontend_a11y.py; tests/characterize/test_http_characterization.py; server/services/timer.py; server/blueprints/timer_bp.py (last two only if proven backend defect). All exist; no other project writes. Scratch/logs only %TEMP%; no repo-root diagnostics. Never modify src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, .cursor/hooks, environment secrets, package files, Git index. No destructive Git actions reset/stash/checkout/clean/add/commit, no package installs or external network or real Flask server, only synthetic fixture. No extra Cursor chats, no subagents.\nVerification MUST use real exits: full `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` >=102 pass EXIT0; isolated real Chromium local Playwright targeted tests/e2e/gacha-multidraw-safe.spec.js --config tests/e2e/playwright.isolated.config.js --workers=1 --output=%TEMP%\\m1_3c_pw --reporter=line >=21 pass EXIT0; `node --check static/app.js` and browser spec EXIT0; `git diff --check` scoped EXIT0. Capture RED->GREEN repro if real defect, prefer no more than 3 new high-value tests. This is NOT full-app Factory E2E. If blocked, report partial truth.\nSTRICT work budget at most 55 tool calls, max2 repair cycles, reserve ~10 calls for final verification/Handoff (stop exploration at 40-43). No user questions. Final response give concrete modified files, actual exits/counts, unverified areas. Critical machine parser: final line must be exactly `TASK_TOKEN: LT_M1_3_TIMER_COMPLETION_INTEGRITY_20261011_E` with NO 'End exactly:' prefix and no more text.";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[sourceFile,target,e2eFile],write_scope:[sourceFile,target,e2eFile,httpTest,timerService,timerBP],prompt};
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
 // Successor reuses existing a11y test file: no TARGET_ALREADY_EXISTS guard.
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
     allowed_write_scope:[sourceFile,target,e2eFile,httpTest,timerService,timerBP],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
