'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_GACHA_STATS_COMPAT_20261010_H',taskId='LT-P0-GACHA-LEGACY-STATISTICS-COMPAT';
const sourceFile='server/blueprints/gacha_bp.py',target='tests/characterize/test_gacha_legacy_issue.py',compatFile='tests/characterize/test_http_characterization.py';
const ledger='LEARNING_TOOL_P0_TIME_MATCH_20261010';
const prompt=[
 " TASK_TOKEN: LT_P0_GACHA_STATS_COMPAT_20261010_H",
 " TASK_ID: LT-P0-GACHA-LEGACY-STATISTICS-COMPAT",
 "Implement a minimal product correction in the PRIMARY original Cursor Agent. User desires full automation and truthful statistics. Previous G Cursor Agent COMPLETED and Controller independently ran synthetic 39/39 PASS but formal Review NEEDS_FOLLOWUP due >budget and unauthorized log writes. Do NOT replay G or reimplement G features.",
 "Root product gap: G logs successful Factory /api/gacha/draw issuances ONLY when available_time is present. When no available_time is supplied (legacy caller compatibility mode on Factory), a successfully issued card does not generate a gacha_records issuance row. Required semantics: exactly one record per successful issued card in Factory, regardless of optional available_time, accepted=0 (not implicitly accepted). Preserve legacy server mode untouched.",
 "The existing shared characterization test tests/characterize/test_http_characterization.py::test_gacha_draw_replace_and_statistics loops for mode legacy and factory and currently expects stats total_draws == 1 after successful legacy-style /draw then /replace. Correct FACTORY expected result is 2 (two issued cards; refusal row excluded); LEGACY remains 1 because legacy path implementation is out of scope. Make the existing test mode-conditional with a precise comment explaining distinction; this is a semantic contract update, not hiding a failure. New isolated test should independently prove Factory no-budget /draw adds issuance plus replacement adds one additional issuance, /statistics excludes refusal rows.",
 "Allowed write scope EXACTLY (1) server/blueprints/gacha_bp.py, (2) tests/characterize/test_http_characterization.py, (3) NEW tests/characterize/test_gacha_legacy_issue.py. Do NOT change any others, including other tests, .cursor hooks or production data. Preserve working time-budget, multi-draw, care-draw/replace implementation and all unstaged edits.",
 "Use ONLY D:/Axelit/... project existing .venv/Scripts/python.exe for test execution; previous G used system Python without Flask and falsely claimed environment blocked. No pip install/network. First create new focused synthetic test and run it RED with .venv, then scoped minimal fix and existing assertion update, then run test GREEN and FULL .venv/Scripts/python.exe -B -m unittest discover -s tests/characterize -p test_*.py -v, expecting >=40 tests with real exit code 0. Do NOT pipe test command to tail or redirect output to project scratch log. Use synthetic isolated temp SQLite fixture only, never live port or DB.",
 "NEVER write or delete src/notes/**, data/task_publisher.db* WAL/SHM, config/config.json, .cursor/hooks*, or real user files. No git stash/pop/checkout/reset/clean/add/commit, no shell redirection creating project logs, no temporary project files outside the three allowed source/test paths. Scope check git diff --check targeted. Guard remains enabled.",
 "Max <=65 tool calls and <=2 debug cycles; no subagents, no questions, final response must list exact files, true test statuses and compliance; last line exactly TASK_TOKEN: LT_P0_GACHA_STATS_COMPAT_20261010_H"
].join('\n');
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,
 workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:65,max_debug_cycles:2},
 deliverables:[sourceFile,target,compatFile],write_scope:[sourceFile,target,compatFile],prompt};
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
     allowed_write_scope:[sourceFile,target,compatFile],transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',
     transport_journal:send.journal,submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
     final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
   sh('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',
      timeout_is_not_failure:true,no_retry:true}));
   console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,
      execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,800),token,no_retry:true}));process.exitCode=4});
