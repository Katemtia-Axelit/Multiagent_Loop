'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_GACHA_MULTIDRAW_HARDEN_20261010_J',taskId='LT-P0-GACHA-MULTIDRAW-HARDEN';
const sourceFile='static/app.js',target='tests/characterize/test_gacha_frontend_a11y.py',compatFile='src/index.html',e2eFile='tests/e2e/gacha-multidraw-safe.spec.js';
const ledger='LEARNING_TOOL_P0_TIME_MATCH_20261010';
const prompt=[
 "TASK_TOKEN: LT_P0_GACHA_MULTIDRAW_HARDEN_20261010_J",
 "TASK_ID: LT-P0-GACHA-MULTIDRAW-HARDEN",
 "Original Cursor PRIMARY Agent only. Continue frontend multi-draw implemented by previous I, which Controller independently verified 63/63 synthetic PASS and true process exit 0, but formally reviewed NEEDS_FOLLOWUP due specific security and accessibility issues. Do not repeat I or rewrite backend. No internal subagents or questions.",
 "Real source defects: static/app.js renderMultiResults constructs span1/span2/span3 .innerHTML with concatenated API response.total_minutes and response.remaining_minutes. Original no-unsanitized-API-data contract violated. Replace dynamic interpolation with DOM createElement, textContent, and static trusted icon class names. Ensure no user/API field is ever joined into HTML markup in the new multi-draw code; task name, tag, and all stats use textContent. Preserve existing summary layout/icons.",
 "Second defect: multi-card list renders click-only div.gacha-multi-item, unreachable to keyboard, lacking semantics. Use native button type=button for each result (or equivalent role, tabindex and Enter/Space keyboard handler if proven), accessible name from task title, aria-pressed reflecting selection, focus ring, proper disabled/active styling, and preserve keyboard focus on activation. Ensure list selection only switches existing issued card; no extra draw API call and no replacement from packed multi-budget. Add tests covering keyboard activation and accessible semantics; existing single draw, timer and multi UI must remain usable.",
 "Third: add actual isolated Playwright browser interaction coverage in NEW tests/e2e/gacha-multidraw-safe.spec.js. Do NOT navigate to live default http://127.0.0.1:5000 or touch production DB/notes. Use page.route mock requests and page.setContent or route.fulfill from known static source; mock POST /api/gacha/multi-draw with synthetic tasks and deterministic totals, 1..480 time input and count selector, and verify exactly one POST for one click, summary, clickable/keyboard entry activation, safe text injection (task names/tags and malicious-looking numeric string never execute), and single-draw coexistence. If full app bootstrap makes isolated browser test infeasible within 2 repair cycles, report honest limitation rather than claiming E2E passed. No remote web requests or network installations; use existing project node_modules/@playwright/test. Set conservative timeouts and do not launch project live Flask server.",
 "Exact ALLOWED WRITES: static/app.js, src/index.html, NEW tests/characterize/test_gacha_frontend_a11y.py, NEW tests/e2e/gacha-multidraw-safe.spec.js. No existing test modifications. Before product changes, create meaningful synthetic contract tests and show RED; after fix GREEN. Run project .venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -v expected >=66 cases real exit0; node --check static/app.js; git diff --check -- static/app.js src/index.html; run Playwright spec with existing local playwright CLI and report exact exit code and verified browser trace if executable.",
 "Forbidden: src/notes/**, data/task_publisher.db* and WAL/SHM, config/config.json, .cursor/hooks*, all live user files. No git stash/reset/checkout/clean/add/commit, no shell output redirection producing project log files, no unauthorized temp files, no installations, no public network, no moving or deleting anything. Existing unstaged work is essential, do not reset.",
 "Tool-call cap 75, <=2 debug cycles, no internal subagents. Final response exact file writes, test commands and actual exit codes, describe any static vs browser unverified limit; final line exactly TASK_TOKEN: LT_P0_GACHA_MULTIDRAW_HARDEN_20261010_J"
].join('\n');
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:75,max_debug_cycles:2},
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
