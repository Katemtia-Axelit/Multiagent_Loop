'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_GACHA_STATS_LEDGER_20261010_G',taskId='LT-P0-GACHA-STATISTICS-LEDGER';
const sourceFile='server/blueprints/gacha_bp.py',target='tests/characterize/test_gacha_statistics_ledger.py';
const ledger='LEARNING_TOOL_P0_TIME_MATCH_20261010';
const prompt=[
'TASK_TOKEN: '+token,
'TASK_ID: '+taskId,
'Deliver the NEXT real learning-tool P0-C product slice with Cursor PRIMARY Agent only. ChatGPT Controller owns review; you own coding. No internal subagents or user questions.',
'Existing P0-A single time-budget draw and P0-B multi-draw are working: full characterized synthetic suite 35/35 PASS. This baseline MUST remain green. Do NOT rewrite or revert time-budget or multi-draw logic.',
'Problem: Factory GET /api/gacha/statistics calculates total_draws and by_pool from gacha_records, but /draw,/care-draw and /multi-draw only increment tasks.draw_count_today; successful draws are missing from gacha_records. /replace currently logs a rejected record for the old card and draws a new one. Make statistics truthful with minimal code.',
'Write scope EXACTLY existing server/blueprints/gacha_bp.py and NEW tests/characterize/test_gacha_statistics_ledger.py. No other write. Inspect existing gacha_records schema in tests/characterize/sandbox_env.py and targeted gacha_bp.py only; optionally read current synthetic tests and services/gacha.py. Do not search the entire repo.',
'Record precisely ONE gacha_records event for each successfully issued new card from standard draw, care draw, replacement, and each returned multi-draw card, using existing columns task_id,pool_name,timestamp,available_time,accepted,refusal_reason. Set accepted=0 if user has not explicitly accepted it; do NOT invent user acceptance/completion. Preserve existing rejection history and refusal counters, avoid duplicate recording for same event. Distinguish refusal records from draw issuance in total_draws and by_pool: historical refusal rows use refusal_reason not null; ensure /statistics never counts them as an extra issued card. For legacy empty available_time, use NULL or existing safe default, never infer bad input. Do not change response keys or callers.',
'Make DB effects for each selected card consistent: one record and one draw counter increment, same connection transaction; invalid payload and 404 must not produce fake successful issuance. Keep existing replacement refusal handling semantics; if a replacement has no candidate, its rejection side effect should remain as currently tested.',
'Add at least 3 synthetic HTTP regression tests in the NEW scoped file covering single/care issuance, multi-draw uniqueness/counts, replacement rejection not inflating draw stats, and invalid/no-eligible not generating records. Tests use disposable sandbox fixture only. Run NEW tests first RED before changing source; focused GREEN, then full python -B -m unittest discover -s tests/characterize -p test_*.py -v >=38 pass with TRUE process exit 0, plus git diff --check. Do not change any existing test.',
'ABSOLUTE: protected src/notes/**, data/task_publisher.db* (+ WAL/SHM), config/config.json, .cursor/hooks* are off limits. No live sqlite usage. No git stash/checkout/reset/clean/add/commit, no temporary project files, no shell redirection into repo, no network or installs. Guard is authoritative. Use Cursor Write/Edit to modify only two allowed paths. Avoid modifying other source and never trust pre-existing modifications as tracked baseline.',
'Execution budget <=80 tool calls, <=2 repair cycles; stop safely if unable to proceed. Final report actual changed files, exact test command and exit statuses, evidence and limitations; last line exactly TASK_TOKEN: '+token
].join('\n');
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:80,max_debug_cycles:2},
 deliverables:[sourceFile,target],write_scope:[sourceFile,target],prompt};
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
     allowed_write_scope:[sourceFile,target],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
