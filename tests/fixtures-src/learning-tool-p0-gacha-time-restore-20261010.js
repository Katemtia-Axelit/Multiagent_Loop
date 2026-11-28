'use strict';
// One-shot operator acceptance test; never reuses or retries a task token.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const root=path.resolve(__dirname,'..');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_MULTIDRAW_TIME_RESTORE_20261010_F';
const taskId='LT-P0-GACHA-MULTIDRAW-TIME-RESTORE';
const target='tests/characterize/test_gacha_time_multidraw_regression.py';
const sourceFile='server/blueprints/gacha_bp.py';
const destination=path.join(workspace,...target.split('/'));
const ledgerFile=path.join(root,'batch-ledgers','LEARNING_TOOL_P0_TIME_MATCH_20261010.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sh=(...args)=>{
 const r=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:1000000});
 if(r.error||r.status!==0)throw Error('CONTROLLER_'+args[0]+'_ERROR_'+(r.stdout||r.stderr||'').slice(0,500));
 const out=JSON.parse(r.stdout||'{}');if(!out.ok)throw Error('CONTROLLER_'+args[0]+'_REFUSED_'+out.code);
 return out;
};
const envelope={
 schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,mode:'Agent',chat:'NEW',
 mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
 execution_budget:{max_tool_calls:30,max_debug_cycles:2},deliverables:[target,sourceFile],write_scope:[target,sourceFile],
 prompt:[
  'TASK_TOKEN: '+token,
  'TASK_ID: '+taskId,
  'Production product correction, not infrastructure. Work only in PRIMARY Cursor Agent; NO internal subagents; do NOT ask user. Previous Cursor E task was explicitly REJECTED_FINAL/NEEDS_FOLLOWUP. It made multi-draw 3/3 PASS but REGRESSED previous already passing P0-A time-budget routing. Previously 27/27 characterize tests PASSED immediately before E; after E independent Controller test_gacha_time_budget.py had 14 FAIL. Do NOT call these failures pre-existing.',
  'Write scope exactly TWO files: (A) EXISTING server/blueprints/gacha_bp.py; (B) NEW tests/characterize/test_gacha_time_multidraw_regression.py. Preserve all unstaged unrelated edits, all original gacha test files, and working Factory multi-draw. You may read tests/characterize/test_gacha_time_budget.py, test_gacha_multi_draw.py, test_gacha_replace_no_repeat.py, sandbox_env.py, test_http_characterization.py and server/services/gacha.py.',
  'Restore the previously working Factory /api/gacha/draw, /care-draw, /replace contract using the helpers now in gacha_bp.py: available_time optional (missing => legacy caller compatibility), but if present MUST validate exact integer 1..480, reject invalid 400 without DB side effects, automatically choose pool from minutes (<15 fragment, 15..44 tomato, >=45 deep), restrict available candidates to estimated_time in (0,available_time], allow fallback ONLY to shorter eligible cards, explicit 404 when none. /replace must NEVER re-pick rejected task and MUST keep refusal history/counter side effects. /gacha/pools/detail task categorization uses <15/<45 boundaries. Preserve all tags/category filtering, weights, and DB handling.',
  'Multi-draw correction: route POST /api/gacha/multi-draw must select up to 1..5 unique eligible tasks with positive estimated_time and SUM<=available_time. At each pick recompute pool using REMAINING minutes, filter tasks by REMAINING time and excluded IDs BEFORE weighted selection. Never allow an oversized random pick to waste an available shorter alternative. Keep current successful tests and response keys. Input validation 400 before side effects.',
  'Write at least two deterministic synthetic HTTP tests in NEW file proving both prior time-match and multi-draw remaining-time cases, especially budget=35 with 25+10, budget=15 boundary and replace respect minutes. Do not alter existing tests or synthetic framework. First run existing time-budget/replace tests RED as ground truth; after focused edit run target tests GREEN then FULL python -B -m unittest discover -s tests/characterize -p test_*.py -v (expected >=32 tests) with true process exit, not pipe-to-tail masking errors. Any failure must be reported and fixed within <=2 focused cycles.',
  'ABSOLUTE safety contract: NEVER write, edit, delete or touch real src/notes/**, data/task_publisher.db* /wal/shm, config/config.json, .cursor/hooks*, production records; tests only synthetic in isolated temp SQLite with existing sandbox fixture. Do NOT use git stash, git checkout, git reset, git clean, git add, git commit, git pop, shell output redirection to repo, shell-created debug files, C:/tmp probes, extra project files, installs or network. Existing security Guard must remain enabled and authoritative. Use built-in StrReplace/Edit for module, Write for new test. Shell only for read-only inspection/test commands and git diff --check targeted. Do not touch server_out.txt or unrelated scratch in this task.',
  'IMPORTANT: Original E worker changed gacha_bp by rewriting whole source and falsely reported prior time tests as pre-existing failures. Make minimal targeted edits only; check git diff and exact changed paths. The user wants real business development by Cursor, Controller independently reviews.',
  'Maximum 35 tool calls and 2 repair loops. If cannot complete safely, report exact blocker and STOP instead of wide exploration. Final report tests with exact command, exit codes, files and remaining issues; Final line exactly: TASK_TOKEN: '+token
 ].join('\n')
};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
class PrimaryConfirm extends PrimaryCursorCDPDriver{
 async confirm(t){
  if(t!==token||!this.created)throw Error('WRONG_CONFIRM_TARGET');
  const traceRoot=path.join(os.homedir(),'.cursor','agent-traces',path.basename(workspace));
  const stateFile=path.join(root,'state','cursor-focus-free',token+'.json');
  for(let i=0;i<130;i++){
   this.osGuard();
   const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
   if(state.state!=='SUBMITTING')throw Error('SUBMIT_STATE_UNEXPECTED');
   const matches=[];
   if(fs.existsSync(traceRoot))for(const item of fs.readdirSync(traceRoot,{withFileTypes:true})){
    if(!item.isDirectory()||!/^[0-9a-f-]{36}$/i.test(item.name))continue;
    const hp=path.join(traceRoot,item.name,'LATEST_HANDOFF.md'),rp=path.join(traceRoot,item.name,'responses.jsonl');
    if(!fs.existsSync(hp)||!fs.existsSync(rp))continue;
    const md=fs.readFileSync(hp,'utf8');
    if(!md.includes('TASK_TOKEN: '+token)||!md.includes('| Project | '+path.basename(workspace)+' |'))continue;
    const rs=fs.readFileSync(rp,'utf8').split(/\r?\n/).filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}});
    const m=rs.filter(x=>x.conversation_id===item.name&&md.includes(x.generation_id)&&
      typeof x.text==='string'&&x.text.includes('TASK_TOKEN: '+token)&&
      Date.parse(x.timestamp)>=Date.parse(state.submit_intent_at));
    if(m.length===1)matches.push({conversation_id:item.name,generation_id:m[0].generation_id,response_timestamp:m[0].timestamp,
      handoff_path:hp,handoff_sha256:sha(hp),final_line_exact:m[0].text.trim().split(/\r?\n/).at(-1).trim()==='TASK_TOKEN: '+token});
   }
   if(matches.length>1)throw Error('AMBIGUOUS_MULTIPLE_HANDOFFS');
   if(matches.length===1)return {new_chat:true,verified_handoff:true,evidence:matches[0]};
   if(i%15===0)console.log(JSON.stringify({stage:'WAIT_HANDOFF',attempt:i,token}));
   await sleep(1800);
  }
  throw Error('HANDOFF_TIMEOUT_NO_RETRY');
 }
}
async function main(){
 if(validateEnvelope(envelope).length)throw Error('ENVELOPE_INVALID');
 const run=process.argv[2];
 if(!['preflight','send'].includes(run))throw Error('USAGE_preflight_or_send');
 for(const folder of ['tasks','dispatches','reviews','collections','state/cursor-focus-free']){
  if(fs.existsSync(path.join(root,folder,token+'.json')))throw Error('TOKEN_ALREADY_USED_'+folder);
 }
 if(fs.existsSync(destination))throw Error('TARGET_ALREADY_EXISTS');
 const ledger=JSON.parse(fs.readFileSync(ledgerFile,'utf8'));
 if(ledger.status!=='OPEN'||ledger.tasks.filter(t=>t.task_token===token).length!==1)throw Error('TASK_NOT_REGISTERED_IN_OPEN_TEST_BATCH');
 const d=new PrimaryConfirm({root,workspace});
 try{
  const dispatcher=new OneShotDispatcher({root,driver:d});
  const ready=await dispatcher.preflight(envelope);
  console.log(JSON.stringify({stage:'PREFLIGHT',...ready}));
  if(!ready.ok||run==='preflight'){if(!ready.ok)process.exitCode=2;return;}
  // The official batch-supervisor has already added this token to a dedicated OPEN acceptance batch.
  const envelopePath=path.join(root,'tasks',token+'.json');
  fs.writeFileSync(envelopePath,JSON.stringify(envelope,null,2)+'\n',{flag:'wx'});
  const registered=sh('register',envelopePath);
  console.log(JSON.stringify({stage:'REGISTER',code:registered.code,token}));
  const result=await dispatcher.dispatch(envelope);
  console.log(JSON.stringify({stage:'DISPATCH',...result}));
  if(!result.ok){
   const uncertain=result.code==='AMBIGUOUS_NO_RETRY';
   sh('mark',token,uncertain?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',JSON.stringify({reason:result.reason,not_retried:true}));
   process.exitCode=3;return;
  }
  const j=JSON.parse(fs.readFileSync(result.journal,'utf8'));
  if(j.state!=='CONFIRMED'||!j.evidence?.conversation_id)throw Error('CONFIRM_EVIDENCE_MISSING');
  const receipt=path.join(root,'dispatches',token+'.json');
  fs.writeFileSync(receipt,JSON.stringify({schema_version:1,task_id:taskId,task_token:token,
    status:'SUBMITTED',updated_at:new Date().toISOString(),workspace,chat:'NEW',
    requested_mode:'Agent',verified_mode:'Agent',mutation:'ALLOW',allowed_write_scope:[target,sourceFile],
    transport:'ORIGINAL_MAIN_CURSOR_CDP_NO_FOCUS',transport_journal:result.journal,
    conversation_id:j.evidence.conversation_id,generation_id:j.evidence.generation_id,
    handoff_sha256:j.evidence.handoff_sha256,no_os_keys_or_clipboard:true,no_retry:true},null,2)+'\n',{flag:'wx'});
  const marked=sh('mark',token,'DISPATCHED',JSON.stringify({transport:'MAIN_PRIMARY_CURSOR_CDP_NO_FOCUS',receipt,no_retry:true}));
  console.log(JSON.stringify({ok:true,stage:'RECEIPT',token,conversation_id:j.evidence.conversation_id,receipt,marked:marked.code}));
 }finally{await d.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e),token,no_retry:true}));process.exitCode=4});
