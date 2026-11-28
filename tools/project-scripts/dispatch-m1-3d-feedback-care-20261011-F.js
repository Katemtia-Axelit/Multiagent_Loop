'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_3_FEEDBACK_CARE_INTEGRITY_20261011_F",taskId="LT-M1-3D-FEEDBACK-CARE-INTEGRITY";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';

const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_3_FEEDBACK_CARE_INTEGRITY_20261011_F\nTASK_ID: LT-M1-3D-FEEDBACK-CARE-INTEGRITY\nYou are original PRIMARY Cursor GUI Agent on D:\\Axelit\\.工作\\trae\\超级自动化学习工具. This is bounded M1.3D feedback and care-modal data integrity. M1.3C is independently ACCEPTED: all 105 Python characterization tests and 21 isolated Chromium tests PASS, 43/55 tools, zero subagents. Preserve accepted timer complete/abandoned fixes; do not repeat earlier work, do not create subagents or separate Cursor sessions.\nCritical observed defect to RED-test: `static/app.js` `completeWithFeedback(id)` immediately sends `/api/tasks/<id>/feedback` with hardcoded `{energy_after:5,mood_after:3}` and swallows error before user answered anything, then calls `showCareModal`. This creates fabricated observations / modifies daily energy as if actual user chose values. Existing separate `feedbackModal` in src/index.html has `fbEnergy`, mood buttons, `fbTaskId`, `submitFeedback()`, `cancelFeedback()`, but appears never opened (search `showModal('feedbackModal')`). Ensure ONLY explicitly confirmed user energy/mood is persisted, never hidden hardcoded values. Preserve care choices: same category / change category / rest after feedback selection or cancellation. Existing `showCareModal` must not be lost. No forced multiple feedback posts.\nProve baseline actual-source Chromium defect with mock network: user completes task and selects no feedback; assert ZERO `/api/tasks/<id>/feedback` calls before explicit submit. Add narrowly wired existing feedbackModal (no new DOM markup required if possible) and transition to existing care modal AFTER explicit successful submit OR skip/cancel. `submitFeedback` must POST only user-selected values, not silently invent mood; `cancelFeedback` performs zero POST; no duplicate pending submission from rapid clicks. If POST network error, show toast and leave feedback entry/editing open and retryable; do not silently close/hide. If concern about modal flow or async races, implement smallest correct state machine with clear tests, not broad redesign. Verify complete/discard calls remain once and stats refresh not duplicated. If UI result conflicts with accessibility, keep native buttons and focus; no art/CSS changes.\nBrowser tests: add >=2 real Chromium isolated e2e tests to existing `tests/e2e/gacha-multidraw-safe.spec.js`, extract ACTUAL production `completeWithFeedback`, `showCareModal`, `submitFeedback`, `cancelFeedback` and small required helper, stub ONLY unrelated rendering/animation; mock API `/tasks/id/complete`, `/move-to-discard`, `/feedback`, plus in-memory DOM already in src/index.html. A) no fabricated feedback, explicit selected energy/mood payload and care action available afterward; cancel does not send feedback. B) rejected feedback API does not dismiss entry, allows retry once; simultaneous confirm clicks do not duplicate requests. C) if reasonable, task complete endpoint failure leaves no modal, feedback, discard or stats mutation. Target existing 21 + >=2 = >=23 browser pass. Before fix capture RED failure from actual function, after GREEN. No full live Factory E2E claims.\nOptionally add 1-2 narrow static contract tests within existing `tests/characterize/test_gacha_frontend_a11y.py` verifying no hardcoded auto `{energy_after:5,mood_after:3}` post in completion path, explicit modal invocation, and `submitFeedback` rejection handling. Keep existing Python 105 tests passing, target >=106 if adding. Do NOT rewrite backend, because current Factory `/tasks/<id>/feedback` stores a row and updates daily_user_state; no backend idempotency guarantee. If real backend bug proved in temporary synthetic fixture, report as followup, do not touch server here. Do not invent rewards or gamification rules.\nEXACT PERSISTENT WRITE FILES ONLY (all existing): static/app.js; tests/e2e/gacha-multidraw-safe.spec.js; tests/characterize/test_gacha_frontend_a11y.py. Do NOT write src/index.html, Factory server, note vault, actual SQLite, config or new test helpers. All scratch logs/scripts under %TEMP% only. No Git add/reset/stash/checkout/clean/commit; no package install, no internet, no real Flask app; no Cursor CLI or subagents. Protect src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, .cursor/hooks, creds and Git index.\nActual verification before Handoff: `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` >=105 PASS exit0, local Chromium Playwright via node_modules/@playwright/test/cli.js with --config=tests/e2e/playwright.isolated.config.js --workers=1 --output=%TEMP%\\m1_3d_pw --reporter=line targeting only tests/e2e/gacha-multidraw-safe.spec.js >=23 PASS exit0; node --check static/app.js, browser test spec, git diff --check static/app.js and authorized tests, all exit0. If actual bug cannot be safely fixed within budget, report honest failed test & scope gap. **Strict max55 tool calls, max2 debug cycles, stop exploration by ~42 calls to reserve verification/Handoff.** No questions. Final response must end with a line consisting EXACTLY `TASK_TOKEN: LT_M1_3_FEEDBACK_CARE_INTEGRITY_20261011_F` with NO leading 'End exactly:' and no text after.";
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
