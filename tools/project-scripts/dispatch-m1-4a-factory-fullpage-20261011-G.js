'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4A_FACTORY_FULLPAGE_BOOT_20261011_G",taskId="LT-M1-4A-FACTORY-FULLPAGE-BOOT";
const specFile='tests/e2e/factory-realpage-safe.spec.js',sandboxFile='tests/e2e/factory-sandbox-server.py',configFile='tests/e2e/playwright.factory-safe.config.js';
const sourceFile='static/app.js',htmlFile='src/index.html';

const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_4A_FACTORY_FULLPAGE_BOOT_20261011_G\nTASK_ID: LT-M1-4A-FACTORY-FULLPAGE-BOOT\nYou are PRIMARY original Cursor GUI Agent. M1.4A transitions the SUPER AUTOMATED LEARNING TOOL from function-extraction/mocked tests to **actual complete HTML loaded over HTTP from genuine Flask Factory**, but with a 100% TEMP synthetic root. Previous M1.3D was functionally independent 108/108 Python and 23/23 isolated Chromium green, formal NEEDS_FOLLOWUP ONLY because 59/55 tool budget; retain its accepted functionality, do not redo earlier work. This task deliberately handles only boot + first real-page task/gacha smoke; a new M1.4B handles full timer/feedback lifecycle once this is reviewed. No subagents.\nCRITICAL SANDBOX RULE: never run the original product server against D:\\Axelit\\.工作\\trae\\超级自动化学习工具 actual config/database/note vault, even read/write via endpoints. Instead reuse `tests/characterize/sandbox_env.py` materialize(root, random_port), seed(root) and create TEMP independent project root; this existing helper copies SERVER .py sources ONLY, produces temp `data/synthetic.sqlite3` and a TEMP config pointing notes to empty temp vault. Copy actual src/index.html as an HTML CONTENT-ONLY fixture into TEMP root/index.html and a STRICT allowlist of static frontend assets into TEMP root/static (e.g. static/app.js, app.entry.js, static/core/**, shared/**, vendor fonts/css/marked where needed; NEVER src/notes/**, real config, real data, .cursor). Reject symlinks/reparse points and don't overwrite user files. Copy `run_app.py` into temporary root only as existing `sandbox_env.server` does. Do not host or expose to external networks; bind 127.0.0.1 to random free port (NOT 5000). Explicit proof DB path is beneath %TEMP% and no actual DB/vault/config path. Terminate temp server robustly in afterAll/finally, remove temp files even on failure; no orphan python processes.\nThe real Flask application Factory `server/app/app_factory.py` has legacy_compat mounting '/' from temp-root/index.html, real /static via temp static folder, real /api/health, /api/tasks and /api/gacha/... routes. Full src/index.html references static/core scripts, static/app.js and app.entry.js, plus font/vendor resources. New tests must use `page.goto('http://127.0.0.1:<random>/')`, NOT `page.setContent`, NOT only extracted JS source. Test real page boots without uncaught JS errors, authentic `/static/app.js` loaded, relevant DOM #gachaBtn #gachaResult #gachaMultiBtn #timerDock..., mocked-in-tests is disallowed for core gacha/timer endpoints. Use real Factory and temp SQLite. Allow route interception ONLY to block external network/fonts/optional unrelated AI APIs for safety.\nAdd 1-3 compact new real-page Chromium cases: A) exact real `/` HTML nav and app.js boot, load synthetic seeded /api/tasks /api/gacha/statistics with no uncaught errors, route base checks; B) in-page real user multi-draw/selection for 2 cards under time budget via legitimate API, asserts actual `/api/gacha/multi-draw` request/response, UI native buttons with aria-pressed and exactly one selected, real card face and correct rendered task; C) if seed data pool unsuitable, safely augment ONLY temp synthetic SQLite seed with a few unlocked tasks, never rewrite production DB or backend selection logic. Focus on transparent reproducible results. If actual full page can load but real multi-draw requires some unforeseen boot state, test RED then minimal safe repair or report exactly; don't replace app.js with surrogate nor fake endpoint behavior.\nExpected files to create in project ONLY: tests/e2e/factory-realpage-safe.spec.js (NEW actual Playwright), tests/e2e/factory-sandbox-server.py (NEW safe synthetic Factory fixture), tests/e2e/playwright.factory-safe.config.js (NEW isolated config). MAY modify existing static/app.js or src/index.html ONLY for demonstrated integration-breaking frontend bug, bounded fix (no art changes). No other project writes, no temporary debug scripts in repo. Read existing tests/characterize/sandbox_env.py but DO NOT modify it. If you need to adapt test design, prefer keeping helpers in new fixture files. Any result from temp copied src/index.html still counts as real original HTML/JS served by temp Factory, clearly distinguish copied fixture from running production. No `data/task_publisher.db*`, src/notes/**, config/config.json, .cursor/hooks, actual user's app files other than allowed source fix, secrets. NO package install, internet fetch, Git stash/reset/clean/add/commit, new Cursor agents, CLI.\nTest gates: run local existing Playwright CLI `node node_modules/@playwright/test/cli.js test --config=tests/e2e/playwright.factory-safe.config.js --workers=1 --reporter=line --output=%TEMP%\\m1_4a_pw tests/e2e/factory-realpage-safe.spec.js` 1+ real full-page PASS exit0; existing function-extraction suite `tests/e2e/gacha-multidraw-safe.spec.js` using its existing isolated config must remain 23/23 PASS exit0; full `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` >=108 OK exit0; node --check new browser spec/config + static/app.js, python -B -m py_compile new fixture may generate pycache in repo, use python -B import/ast.parse instead; git diff --check scoped files. Capture genuine exit codes. Do not claim full timer/feedback browser E2E until next milestone.\nSTRICT MAX 55 tool calls, <=2 repair/debug cycles. By ~40 calls stop exploration and preserve time/tools for test verification and final Handoff. No subagents. If blocked by fixtures, provide smallest working actual page smoke + concrete failing proof, no broad refactor or invention. LAST LINE of final response must be exactly `TASK_TOKEN: LT_M1_4A_FACTORY_FULLPAGE_BOOT_20261011_G`, no 'End exactly:' prefix and no following text.";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[specFile,sandboxFile,configFile],write_scope:[specFile,sandboxFile,configFile,sourceFile,htmlFile],prompt};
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
     allowed_write_scope:[specFile,sandboxFile,configFile,sourceFile,htmlFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
