'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_0_MULTIDRAW_BROWSER_RECOVERY_20261011_K",taskId="LT-M1-0-MULTIDRAW-BROWSER-RECOVERY";
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',compatFile='src/index.html',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const ledger='LEARNING_TOOL_P0_TIME_MATCH_20261010';
const configFile='tests/e2e/playwright.isolated.config.js';
const prompt="TASK_TOKEN: LT_M1_0_MULTIDRAW_BROWSER_RECOVERY_20261011_K\nTASK_ID: LT-M1-0-MULTIDRAW-BROWSER-RECOVERY\nOriginal Cursor PRIMARY Agent, unique M1.0 successor to historic J. J had authentic submission but interrupted with NO_HANDOFF; Controller independently found 120 tool uses over budget 75 and unapproved debug files. Preserve existing implementation. Do not replay J, rewrite backend, or use subagents.\nCurrent implementation already includes static/app.js secure multi-draw DOM renderer, keyboard selectable buttons, a11y static tests, and browser spec tests/e2e/gacha-multidraw-safe.spec.js. First audit their ACTUAL behavior and test evidence, never assume J passed. J browser test last logged 9 failures waiting for .gacha-multi-item; its mini-bundle uses page.setContent() about:blank, possibly invalid fetch('/api/...') without synthetic base URL or mismatched mock. Repair only verified defects and test harness; do not overengineer or change appearance.\nMust establish real browser Playwright isolated test success against mock network and synthetic tasks ONLY; no navigation to running Flask app, no production DB/note/config or external network. Use existing local playwright module and config tests/e2e/playwright.isolated.config.js. Tests must confirm exactly one POST for multi-draw, count2..5, valid time 1..480, selection of existing card including keyboard Enter/Space triggers no additional draw, selected aria-pressed, API input strings and malicious numeric fields never execute HTML, errors/reentrant clicks restore correct state, existing single-draw path preserved. Fix source only if needed. Keep DOM layering suitable for later separate art asset pipeline.\nRun full project `.venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -v` on SYNTHETIC isolated data (expect >=66 tests and true exit0); node --check static/app.js exit0; git diff --check -- static/app.js src/index.html exit0. Run isolated Playwright only the gacha-multidraw-safe.spec.js spec with existing local @playwright/test; output path strictly %TEMP% rather than test-results under project (e.g. --output path) and line reporter. Document real exits. If browser missing, don't install, report unverified. Two debugging cycles max; no endless Playwright experiments.\nExact ALLOWED PERSISTENT WRITES: static/app.js, src/index.html, tests/characterize/test_gacha_frontend_a11y.py, tests/e2e/gacha-multidraw-safe.spec.js, tests/e2e/playwright.isolated.config.js. They already exist. No edits to other tests or debug.spec.js/check_bundle*.js or any product docs. Temp diagnostics only %TEMP%; don't remove old scratch. NEVER touch src/notes/**, data/task_publisher.db* including WAL/SHM, config/config.json, .cursor/hooks, other user data. No git stash/reset/checkout/clean/add/commit, package install, external web, new servers, Cursor CLI, duplicate agent tasks, runtime infrastructure modifications.\nMax 55 tool uses <=2 debug cycles. Stop honestly if browser tests still fail; return exact modified files, command exits, test count and verified/unknown. Final line exactly TASK_TOKEN: LT_M1_0_MULTIDRAW_BROWSER_RECOVERY_20261011_K";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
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
