'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_3_TIMER_PAUSE_RESUME_20261011_D",taskId="LT-M1-3B-TIMER-PAUSE-RESUME";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const httpTest='tests/characterize/test_http_characterization.py',timerService='server/services/timer.py';
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_3_TIMER_PAUSE_RESUME_20261011_D\nTASK_ID: LT-M1-3B-TIMER-PAUSE-RESUME\nOriginal PRIMARY Cursor GUI Agent, M1.3B focused timer pause/resume and elapsed continuity. M1.3A independently ACCEPTED after 97/97 full Python synthetic, 16/16 real isolated Chromium, 54/55 calls. Reuse current code, no rewrite gacha/card draw, no internal subagents or extra Cursor chats. Completion/abandonment and energy/mood/feedback is later independent M1.3C, full-page real Factory browser E2E is M1.4.\nFirst audit `static/app.js` loadTimerDockActive, updateTimerDockDisplay, toggleTimerDockPause, startInlineTimer. Concrete suspected bug: paused_seconds represents cumulative active seconds in server/services/timer.py; after /api/timer/pause client updates timerDockPausedElapsed but NOT timerDockSession.paused_seconds; after resume it resets started_at while using the stale paused_seconds, so displayed elapsed/progress and inline time can restart at zero. Prove via RED actual-source Playwright with mocked pause/resume/active responses and stable clock, then narrowly fix if real. Respect server authority for id, paused_seconds and started_at; reject/abort leaves UI accurate, rapid duplicate clicks do not issue conflicting pause/resume requests. Keep visual timer face/dock markup compatible with future art overlay and exact time plus progress.\nAdd >=2 actual isolated Chromium tests in tests/e2e/gacha-multidraw-safe.spec.js using extracts of REAL source timer functions (not fake timer functions). Test running→pause→resume elapsed/progress monotonicity, reload/restore from /api/timer/active paused then resume, and API failure recovery. Use in-memory/intercepted network, synthetic page origin, deterministic Date.now; no requests to live port5000 or internet. Existing 16 Chromium tests must stay green; target >=18. Need real exit codes.\nOptional focused synthetic timer HTTP test in existing tests/characterize/test_http_characterization.py (Factory temp synthetic sandbox) if possible within budget: POST timer/start, pause, GET active.is_paused, resume, GET active running, accumulated seconds. Inspect existing seed; never use actual SQLite. Change server/services/timer.py ONLY after RED proof of actual service defect. Leave current backend alone if correct.\nAdjacent security check: `startTask` writes task.estimated_time into rightPanel.innerHTML and posts it as planned_minutes; if string fields are not normalized, test possible DOM injection then minimally coerce finite positive integer before DOM/API. Preserve accepted M1.3A card cache fallback and no-repeat request behavior. Do not broaden to generic card CSS or other endpoints.\nEXACT ALLOWED PERSISTENT WRITES: static/app.js, tests/e2e/gacha-multidraw-safe.spec.js, tests/characterize/test_gacha_frontend_a11y.py, tests/characterize/test_http_characterization.py, server/services/timer.py (last only if proven backend defect). Existing files only. No repo debug scripts/art assets, src/index.html, services unrelated, docs, schema migration, new files. Scratch/logs %TEMP% only. Do NOT touch src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, .cursor/hooks, user secrets or Git index. No git reset/stash/checkout/clean/add/commit, no package install or external fetch, no running live Flask app, no CLI or subagents.\nReal verification: `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` >=97 EXIT0; Playwright only tests/e2e/gacha-multidraw-safe.spec.js local CLI with tests/e2e/playwright.isolated.config.js --workers=1 --output=%TEMP%\\m1_3b_pw --reporter=line >=18 passes EXIT0; node --check static/app.js and e2e spec EXIT0; git diff --check -- scoped files EXIT0. RED then GREEN evidence if actual defect, limit 2 repair cycles. Hard max 55 tool calls; at 46 calls focus verification and final Handoff, no endless debug. Report exact file writes, counts, exits and remaining limitations. FINAL LINE MUST BE ONLY `TASK_TOKEN: LT_M1_3_TIMER_PAUSE_RESUME_20261011_D` without leading words like 'End exactly:' and without following text.";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[sourceFile,target,e2eFile],write_scope:[sourceFile,target,e2eFile,httpTest,timerService],prompt};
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
     allowed_write_scope:[sourceFile,target,e2eFile,httpTest,timerService],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
