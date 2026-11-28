'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_2_CARD_SELECTION_UX_20261011_B",taskId="LT-M1-2-CARD-SELECTION-UX";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',compatFile='src/index.html',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';

const prompt="TASK_TOKEN: LT_M1_2_CARD_SELECTION_UX_20261011_B\nTASK_ID: LT-M1-2-CARD-SELECTION-UX\nYou are original PRIMARY Cursor GUI Agent, starting M1.2 card selection UX of learning-tool project, after M1.1 ACCEPTED by independent Controller (88/88 synthetic and 10/10 Chromium isolated browser). Avoid starting over, avoid subagents. This is a bounded functional+security audit and minimal fix with new tests, NOT art creation, backend refactor, or timer redesign.\nInspect static/app.js around drawGacha, drawGachaMulti, renderMultiResults, activateMultiCard, renderDrawnCard, startTask; src/index.html around gacha deck, time input, multi-card result and card CSS. Current preliminary Controller inspection indicates native BUTTON + aria-pressed on selection is already present, but real renderDrawnCard has interpolated task.id, task.priority, task.estimated_time, task.linked_note_path inside innerHTML and inline onclick while name and tags use escapeHtml. Assess whether malicious task payload can break out or execute script, and whether accepting a multi-issued card can startTask when its task is absent from `allTasks`. Do NOT assume vulnerabilities exist; prove with isolated browser executable tests first. Preserve legacy draw and timer behavior.\nGOALS: (1) multi-card selection keyboard Tab/Enter/Space: focus stays on the selected button, aria-pressed exactly one true, activation updates currentTaskId and single display without new draw POST; clear old result when a new draw begins as appropriate, no stale selection. (2) Task actions: preview/start/skip/refuse/replace buttons are real accessible controls and do not mutate the issued selection unexpectedly; accepted multi-draw card must be startable from its returned payload (if actual allTasks lookup is missing/stale, fix only a verified issue and reserve timer workflow rework for M1.3). (3) Card payload safety: note link, priority, duration, task ID, arbitrary name/tag/description all safely rendered; malicious strings cannot create executed element/event handlers. (4) Active timer blocks switching task without falsifying aria state. (5) Preserve responsive layout and avoid rewriting artistic CSS; allow only narrowly necessary focus/readability CSS.\nTESTS: ADD at least 2 genuinely new isolated Chromium cases within existing tests/e2e/gacha-multidraw-safe.spec.js that exercise ACTUAL extracted production renderDrawnCard or an isolated DOM variant faithfully wired with real functions, not a stub when testing XSS/actions. A) hostile task metadata (id, priority, estimated_time, linked_note_path, description) cannot execute inline handlers or inject DOM; B) selecting among issued cards twice keeps keyboard focus+exactly one aria-pressed true+no draw API call; C) where feasible, separate timer-active selection refusal and multi-issued task start with synthetic stub API, document limitations if no full page bootstrap. The existing 10 browser tests are a gate; new count preferably >=12. Synthetic static/characterize tests in existing tests/characterize/test_gacha_frontend_a11y.py for DOM safety and accessible states, ideally test RED before any source fix. Tests exclusively synthetic, intercepted page network, no live Flask.\nHard constraint: current tests/e2e mini-bundle stubs renderDrawnCard! Do NOT claim its tests prove real card face/action security. For newly-added security tests, import/extract actual renderDrawnCard from static/app.js, with necessary static helper stubs only, or use a separate isolated injected production function; no full app.js startup if costly. If app.js actual bug requires architectural refactor >2 cycles, leave clear failing repro and honest review rather than broad changes. Avoid changing business semantics not requested; do not create a cosmetic UI asset.\nEXACT permitted persistent files ONLY: static/app.js; src/index.html; tests/characterize/test_gacha_frontend_a11y.py; tests/e2e/gacha-multidraw-safe.spec.js. All exist. NO other project files, never tests/e2e/debug.spec.js, check_bundle scripts or unrelated tests. All debug logs/scripts in %TEMP% only, no repo root scratch. Do not touch Obsidian src/notes/**, data/task_publisher.db* WAL SHM, user config/config.json, .cursor/hooks, package files, Controller infra. No git stash/reset/checkout/clean/add/commit, server start, network install, Cursor CLI, additional Agent or source refactors.\nVerification: run synthetic characterization suite existing `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -q` count>=88 actual exit0; actual Chromium isolated browser run only tests/e2e/gacha-multidraw-safe.spec.js via local existing Playwright using --config tests/e2e/playwright.isolated.config.js --output=%TEMP%\\m1_2_pw --reporter=line count>=12 exit0; node --check static/app.js and browser spec; git diff --check static/app.js src/index.html. Distinguish partial/source extraction vs full actual app Factory E2E (M1.4). No ungrounded claims. Hard max 55 tool calls, <=2 debug cycles, no subagents. Final report exact files, objective red/green, actual tests and exit codes. Last line EXACTLY TASK_TOKEN: LT_M1_2_CARD_SELECTION_UX_20261011_B";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[sourceFile,target,compatFile,e2eFile],write_scope:[sourceFile,target,compatFile,e2eFile],prompt};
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
