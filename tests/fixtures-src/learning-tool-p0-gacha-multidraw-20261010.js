'use strict';
// One-shot operator acceptance test; never reuses or retries a task token.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const root=path.resolve(__dirname,'..');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_P0_MULTIDRAW_FACTORY_20261010_E';
const taskId='LT-P0-GACHA-MULTIDRAW';
const target='tests/characterize/test_gacha_multi_draw.py';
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
  'Real user-facing development: implement first backend slice of Gacha multi-draw (a bounded set of unique executable study tasks fitting one total time budget). Use actual original PRIMARY Cursor Agent with built-in Write/StrReplace. Do not create or use internal subagents.',
  'Currently Factory draw/care-draw/replace supports available_time 1..480 minutes, auto-pool selection and strict no-over-budget filters. Respect and reuse those helpers, eligibility and DefaultGachaAlgo weighted choice. Do not regress normal single draw.',
  'Implement POST /api/gacha/multi-draw in DEFAULT Factory only: JSON request {available_time:integer minutes 1..480, count:integer 1..5 (default 3), energy?:string, preferred_tag?:string}. Response 200 {tasks:[...],total_minutes:int,remaining_minutes:int,pool:string} with cards all DISTINCT, sum estimated_time <= available_time, each task available and unlocked, and at most count tasks. Recompute suitable time pool from remaining minutes at each draw, fall back to shorter valid tasks; never exceed remaining time. Empty eligible set should return 404 No tasks available. If some cards fit but fewer than count, return partial valid list, no duplicate.',
  'Validate bad count/time early with 400 and ZERO draw counter side-effects. Draw counters should increment exactly once for each actual returned task. Use current _record_draw or localized function; avoid changing history/statistics semantics beyond these counters (P0-C will handle unified ledger separately).',
  'Allowed project writes EXACTLY TWO files: (1) NEW '+target+' and (2) EXISTING '+sourceFile+'. Test FIRST with isolated, synthetic SQLite + no real vault, based on tests/characterize/sandbox_env.py and test_http_characterization.py. No production DB data; never touch src/notes/**, data/task_publisher.db*, config/config.json, .cursor/hooks* or other source.',
  'Write synthetic HTTP regression tests with ≥3 independently meaningful test methods: budget and uniqueness (including shorter fallback), partial/exhausted selections and eligibility, invalid requests do not mutate counters. Keep tests deterministic wherever possible; a weighted choice may pick any valid distinct task, so avoid asserting random exact IDs unless only one candidate fits.',
  'Before changing source, run the new test and record its RED failure. Make minimal addition in gacha_bp.py. Run new test GREEN and full python -B -m unittest discover -s tests/characterize -p test_*.py -v, then git diff --check on allowed paths. Tests must be run in temporary synthetic isolated fixture; never run manual end-to-end on live port5000.',
  'Guard had a verified out-of-band internal buffer-copy bug correction, with 45/45 redline tests passing. Treat Guard as authoritative; if any tool reports deny, stop and report exact error, never bypass via shell or rewrite Guard. For test creation use real Cursor built-in Write with file_path/content (not scripts) and minimum test source >4096 bytes to exercise repaired hook, without padding useless content.',
  'Read only gacha_bp.py, tests/characterize/sandbox_env.py, tests/characterize/test_http_characterization.py, tests/characterize/test_gacha_time_budget.py and optionally services/gacha.py; no repo-wide search. Do not git add/commit/clean/reset, install dependencies or use network. Respect existing unstaged product work.',
  'Limit to 30 tool calls, 2 correction cycles; do not ask questions. Final report exact changed files, direct test outputs, failures/limitations. One-shot task. Final line EXACTLY: TASK_TOKEN: '+token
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
