'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_1_GACHA_BUDGET_REENTRANCY_20261011_A",taskId="LT-M1-1-GACHA-BUDGET-REENTRANCY";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_time_multidraw_regression.py',compatFile='server/blueprints/gacha_bp.py',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const configFile='tests/characterize/test_gacha_multi_draw.py';
const prompt="TASK_TOKEN: LT_M1_1_GACHA_BUDGET_REENTRANCY_20261011_A\nTASK_ID: LT-M1-1-GACHA-BUDGET-REENTRANCY\nOriginal Cursor PRIMARY GUI Agent. Work on existing learning-tool repository under M1.1 gacha gameplay flow, not Controller infrastructure. Previous M1.0 K is independently verified 80/80 characterization PASS and 8/8 real isolated Chromium PASS with syntax/diff green, but its browser spec lacks network-error recovery and rapid reentrancy tests. Preserve all current working code and previous fixes. NO subagents, questions, or simultaneous Cursor chats.\nFIRST audit current Factory default selection and existing scripts/tests, do not assume defects. M1.1 goals: (1) single/care/replace/multi draw time budget eligibility identical where applicable (available_time integer 1..480; fragment <15; tomato 15..44; deep >=45, boundaries 14/15/44/45, minute total and remaining budgets); no task over budget, multi 2..5 cards within total budget with no duplicate task IDs; no rejected task immediately reappearing on replace; (2) one issuance/ledger record per actually issued card, no double charging on preview/selection or invalid request; (3) network-error, empty-result and rapid repeated click must return UI controls/isDrawing to ready, never trigger extra POST while pending. All tests must use existing synthetic sandbox, no production data.\nMost important missing evidence: ADD >=2 actual isolated Chromium tests to existing tests/e2e/gacha-multidraw-safe.spec.js: (A) failed/mocked-network aborted multi-draw request, visible error/empty state, buttons unlocked/isDrawing false, next valid request succeeds; (B) async slow mocked API and two near-simultaneous draw handler invocations -> exactly one POST pending, buttons lock then restore, selection of card triggers zero further POST. The spec currently contains 8 passing tests; expect >=10 isolated browser passes. Use Playwright route.fulfill/route.abort, no external or live Flask network; keep URL page at test.local as in K. Avoid invalid assertion that single click with disabled control should fire twice.\nAdd focused new synthetic tests in existing tests/characterize/test_gacha_time_multidraw_regression.py (and optionally test_gacha_multi_draw.py), verifying budget edge cases, deduplication, and issuance invariants when not already covered. RED evidence before source code change when a real bug exists; do NOT rewrite working gacha backend for style. If code already correct, only tests or minimal UI fixes needed. Optional narrow source edits only static/app.js or server/blueprints/gacha_bp.py if a specific new assertion fails. Do not edit other backend modules.\nEXACT allowed persistent writes: static/app.js; server/blueprints/gacha_bp.py; tests/characterize/test_gacha_time_multidraw_regression.py; tests/characterize/test_gacha_multi_draw.py; tests/e2e/gacha-multidraw-safe.spec.js. ALL already exist; no new project files. Temp diagnostics/logs exclusively under %TEMP%, never project tree (K slipped once and self-cleaned). Do not touch README/docs, src/index.html, scripts, DB, notes, .cursor, package files, config or fonts/images. No git stash/reset/checkout/clean/add/commit. No new npm/pip installs, network fetch or live Flask server. NEVER write src/notes/**, data/task_publisher.db* including WAL/SHM, config/config.json, credentials or Guard hooks. Preserve all uncommitted user work.\nVerification: real `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` with >=80 tests, actual exit0; `node --check static/app.js`; `git diff --check -- static/app.js server/blueprints/gacha_bp.py`; only targeted `npx --no-install playwright test --config=tests/e2e/playwright.isolated.config.js --output=%TEMP%\\m1_1_pw --reporter=line tests/e2e/gacha-multidraw-safe.spec.js`, true exit0 >=10 tests. Do not run other old debug.spec.js; not full integrated Factory E2E. Note exact browser-vs-logic scope honestly. Hard budget <=60 tool calls, at most 2 debug cycles; on blocker, stop and report instead of making broad refactor or unapproved writes. Last line EXACTLY TASK_TOKEN: LT_M1_1_GACHA_BUDGET_REENTRANCY_20261011_A";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:60,max_debug_cycles:2},
 deliverables:[sourceFile,target,compatFile,e2eFile],write_scope:[sourceFile,target,compatFile,e2eFile,configFile],prompt};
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
     allowed_write_scope:[sourceFile,target,compatFile,e2eFile,configFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
