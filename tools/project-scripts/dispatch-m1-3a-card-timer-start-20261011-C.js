'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_3_CARD_TIMER_START_20261011_C",taskId="LT-M1-3A-CARD-TO-TIMER-START";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_3_CARD_TIMER_START_20261011_C\nTASK_ID: LT-M1-3A-CARD-TO-TIMER-START\nYou are original Cursor PRIMARY GUI Agent. Carry out ONLY M1.3A, the first focused task of card -> learning timer/feedback milestone of D:\\Axelit\\.工作\\trae\\超级自动化学习工具. Previous M1.2 source hardening has independently verified 94/94 synthetic tests and 13/13 real isolated Chromium tests, but formal Review NEEDS_FOLLOWUP because 69/55 budget. Do not replay M1.2, do not rewrite gacha card UI or timer backend, no subagents.\nPRIMARY PRODUCT BUG TO VERIFY: static/app.js startTask(taskId) does `var task = allTasks.find(x=>x.id===taskId)` and immediately toasts 任务不存在 if not found, even when renderMultiResults just returned that task from /api/gacha/multi-draw and user activated it. `allTasks` is asynchronously populated from /api/tasks and may be empty or stale. Isolated M1.2 browser case C documented this failure. Prove genuine bug with RED isolated Chromium using actual production functions `renderMultiResults`, `activateMultiCard`, `renderDrawnCard`, `startTask`. Do not replace startTask with a fake in the test. Resolve selected card from issued results or safe cache if needed; only accept numeric server task ID and preserve legacy single-draw, care draw and existing `allTasks` valid case. Choose minimal code (no database writes other than synthetic API mocked test).\nTEST A: mock synthetic multi-draw response with valid task ID, set window.allTasks=[] deliberately, pick second issued card via native button, click actual rendered '开始任务' button. Mock/intercept api('/api/timer/start') in browser harness and assert EXACTLY one POST payload with matching numeric task_id/planned_minutes and correct gachaState.currentTaskId, timerDockSession populated, card timer controls visible. With allTasks=[matching task], existing behavior also works. Selecting card MUST NOT issue a new draw. Do not declare full Factory E2E; these are actual function extracts with mocked API.\nTEST B: start endpoint rejects/throws -> visible card start action restored and timerDockSession not falsely set, no duplicate starts; while pending, a second immediate activation should not create duplicate timer start requests where possible within source scope. Preserve valid active timer semantics and avoid manipulating real clock. Use a narrow source change only if tests show a bug. If start request reentrancy cannot safely be addressed within 2 debug cycles, report exactly and leave for next task, do not misrepresent outcome.\nNOTE: timer start response and timer state are backend-authoritative; `src/index.html` controls, dock progress and feedback will be audited in M1.3B, full Factory live page isolated-test setup in M1.4. M1.3A is intentionally small. No art assets, card textures, migrations, or dependency changes.\nEXACT authorized persistent files (all already exist): static/app.js, tests/e2e/gacha-multidraw-safe.spec.js, tests/characterize/test_gacha_frontend_a11y.py. No other files, especially no temp debug in repo, no .cursor or docs files, no backends or timer services modifications. All scratch and output %TEMP% only. Never touch src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, secret files, git index, hooks, package files. NO git stash/clean/reset/checkout/add/commit, no package install, no live Flask server, no external requests, no Cursor CLI.\nVERIFY: real `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` >=94 exit0 using existing synthetic harness, local actual Chromium Playwright test only tests/e2e/gacha-multidraw-safe.spec.js via tests/e2e/playwright.isolated.config.js, --output %TEMP% and reporter=line, with >=15 passing (existing 13+ >=2), node --check static/app.js and e2e spec true exits; git diff --check -- static/app.js and test files true exit. No user DB/vault access. Source test RED before fix, GREEN after. Do not invent test results.\nSTRICT max 55 tool calls, at most 2 repair/debug iterations; if budget near 48 use remaining budget for verification + Handoff instead of extra exploratory tools. No subagents, no asking user, no parallel Cursor sessions. Final report exact changed files, authentic exit codes/counts, known limits. End exactly TASK_TOKEN: LT_M1_3_CARD_TIMER_START_20261011_C";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[sourceFile,target,e2eFile],write_scope:[sourceFile,target,e2eFile],prompt};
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
     allowed_write_scope:[sourceFile,target,e2eFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
