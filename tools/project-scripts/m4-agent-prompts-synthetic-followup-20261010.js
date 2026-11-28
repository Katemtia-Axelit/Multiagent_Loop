'use strict';
/* NEW one-shot M4 synthetic-only Agent task via the ORIGINAL primary Cursor GUI. */
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const root=__dirname,workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具',
 token='LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B';
const singlePath=path.join(workspace,'tests','characterize','test_m4_agent_prompts_contract.py');
const sleep=ms=>new Promise(res=>setTimeout(res,ms));
const env={
 schema_version:1,contract_version:3,
 task_id:'LT-M4-AGENT-PROMPTS-SYNTHETIC-REGRESSION-FOLLOWUP',
 task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
 parent_token:'LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008',
 execution_budget:{max_tool_calls:35,max_debug_cycles:2},
 deliverables:['tests/characterize/test_m4_agent_prompts_contract.py'],
 prompt:[
 'TASK_TOKEN: '+token,
 'TASK_ID: LT-M4-AGENT-PROMPTS-SYNTHETIC-REGRESSION-FOLLOWUP',
 'This is a NEW M4 follow-up, NOT a retry of any earlier task token.',
 'Use only the ORIGINAL main Cursor Agent in this workspace. You may CREATE EXACTLY ONE project file:',
 'tests/characterize/test_m4_agent_prompts_contract.py',
 'The target does not exist as of Controller preflight. Do not modify any other project files. NO subagents, git mutation, pip installation, network requests, or shell-based file creation/patching.',
 'STRICT REDLINES: do not read or write src/notes/**, data/task_publisher.db*, config/config.json. Never change .cursor/hooks.json, .cursor/hooks/**, redline guard, production modules or app source.',
 'You may READ ONLY these existing source/testing files: tests/characterize/sandbox_env.py, tests/characterize/test_http_characterization.py, server/blueprints/agent_bp.py, server/blueprints/prompts_bp.py, server/app/legacy_compat.py, server/app/app_factory.py, adjacent endpoint snippets in server/backend_api.py. No repo-wide grep.',
 'Implement EXACTLY THREE focused unittest tests in the only new file. Reuse sandbox_env.available_port/materialize/seed/server. Use TemporaryDirectory completely OUTSIDE real project, only synthetic SQLite+vault, isolated 127.0.0.1 ports.',
 'A) For legacy and factory synthetic instances GET /api/config (dict) and GET /api/agent/agents (list) status200; ensure no real API key appears: synthetic configured keys are blank.',
 'B) For legacy and factory GET /api/prompts list, /api/discard-pile list and /api/dependencies dict, status200 and stable JSON types. Capture the synthetic SQLite logical contents before and after these GET calls (while server running); assert no synthetic DB rows are mutated; compare predictable response types/keys, ignore time-variant values.',
 'C) For FACTORY only POST /api/agent/save-note with benign filename and path traversal ../malicious.md, require 403 for both and synthetic vault remains empty; never issue POST save-note against Legacy.',
 'Only perform a built-in Write to create the named test file; Shell/Bash MAY RUN ONLY: python -B -m unittest discover -s tests/characterize -p test_m4_agent_prompts_contract.py -v (or direct equivalent invoking that one test file) and may not write/edit other files.',
 'If requirements differ from existing route behavior, report stable reproducible DIFF; do NOT alter production code to make tests pass. Two debugging cycles maximum. Stop after three tests PASS or justified DIFF.',
 'Final response under 1400 characters: summarize A/B/C PASS or FAIL/DIFF, tests executed, unique file created, no other writes, test run output summary.',
 'Last response line MUST be exactly: TASK_TOKEN: '+token
 ].join('\n')
};
const task=path.join(root,'tasks',token+'.json');
const journal=path.join(root,'state','cursor-focus-free',token+'.json');
function controller(...parts){
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...parts],
  {encoding:'utf8',windowsHide:true,timeout:50000,maxBuffer:700000});
 if(p.status!==0||p.error)throw Error('CONTROLLER_FAILED_'+parts[0]+'_'+(p.stdout||p.stderr||'').slice(0,180));
 const x=JSON.parse(p.stdout||'{}');if(!x.ok)throw Error('CONTROLLER_REFUSED_'+parts[0]+'_'+x.code);
 return x;
}
class M4Driver extends PrimaryCursorCDPDriver{
 async confirm(id){
  if(id!==token||!this.created)throw Error('WRONG_TASK_CONFIRM');
  const traceRoot=path.join(os.homedir(),'.cursor','agent-traces',path.basename(workspace));
  for(let i=0;i<145;i++){
   this.osGuard();
   const j=JSON.parse(fs.readFileSync(journal,'utf8'));
   if(j.state!=='SUBMITTING'||!j.submit_intent_at)throw Error('M4_SUBMIT_INTENT_NOT_FOUND');
   const candidates=[];
   for(const entry of fs.readdirSync(traceRoot,{withFileTypes:true}).filter(x=>x.isDirectory())){
    if(!/^[0-9a-f-]{36}$/i.test(entry.name))continue;
    const directory=path.join(traceRoot,entry.name);
    const hp=path.join(directory,'LATEST_HANDOFF.md'), rp=path.join(directory,'responses.jsonl');
    if(!fs.existsSync(hp)||!fs.existsSync(rp))continue;
    const md=fs.readFileSync(hp,'utf8');
    if(!md.includes('TASK_TOKEN: '+token)||!md.includes('| Model | claude-opus-5-5-medium |'))continue;
    if(!md.includes('| Project | '+path.basename(workspace)+' |'))continue;
    const rs=fs.readFileSync(rp,'utf8').split(/\r?\n/).filter(Boolean).flatMap(s=>{try{return[JSON.parse(s)]}catch{return[]}});
    const matching=rs.filter(x=>x.conversation_id===entry.name&&md.includes(x.generation_id)&&
       typeof x.text==='string'&&x.text.includes('TASK_TOKEN: '+token)&&
       Date.parse(x.timestamp)>=Date.parse(j.submit_intent_at));
    if(matching.length!==1)continue;
    candidates.push({conversation_id:entry.name,generation_id:matching[0].generation_id,
     response_timestamp:matching[0].timestamp,handoff_path:hp,
     handoff_sha256:crypto.createHash('sha256').update(md).digest('hex'),
     final_line_exact:matching[0].text.trim().split(/\r?\n/).at(-1).trim()==='TASK_TOKEN: '+token});
   }
   if(candidates.length>1)throw Error('MULTIPLE_HISTORICAL_HANDOFFS_REFUSE_RETRY');
   if(candidates.length===1)return {new_chat:true,verified_handoff:true,evidence:candidates[0]};
   await sleep(1800);
  }
  throw Error('M4_HISTORICAL_HANDOFF_NOT_YET_VERIFIED_NO_RETRY');
 }
}
(async()=>{
 if(validateEnvelope(env).length)throw Error('CONTRACT_INVALID');
 if(fs.existsSync(singlePath)||fs.existsSync(journal)||fs.existsSync(task))
  throw Error('TARGET_OR_TASK_EXISTS_ABORT_NO_RETRY');
 const driver=new M4Driver({workspace,root});
 try{
  const core=new OneShotDispatcher({root,driver});
  const ready=await core.preflight(env);
  console.log(JSON.stringify({stage:'PREFLIGHT',...ready}));
  if(!ready.ok){process.exitCode=2;return}
  if(process.argv[2]==='preflight')return;
  if(process.argv[2]!=='send')throw Error('REQUIRES_EXPLICIT_SEND_ARGUMENT');
  fs.writeFileSync(task,JSON.stringify(env,null,2)+'\n',{flag:'wx'});
  const reg=controller('register',task);
  console.log(JSON.stringify({stage:'REGISTER',code:reg.code,token}));
  const result=await core.dispatch(env);
  console.log(JSON.stringify({stage:'DISPATCH',...result}));
  if(!result.ok){
   const uncertainty=result.code==='AMBIGUOUS_NO_RETRY';
   controller('mark',token,uncertainty?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
     JSON.stringify({reason:result.reason,transport:'MAIN_PRIMARY_CDP_M4_REGRESSION',
       no_auto_retry:true,original_m4_unmodified:true}));
   process.exitCode=3;return;
  }
  const verified=JSON.parse(fs.readFileSync(result.journal,'utf8'));
  if(verified.state!=='CONFIRMED'||!verified.evidence?.conversation_id)throw Error('HANDOFF_MISSING_AFTER_CONFIRM');
  const receipt=path.join(root,'dispatches',token+'.json');
  fs.writeFileSync(receipt,JSON.stringify({schema_version:1,task_id:env.task_id,task_token:token,
   status:'SUBMITTED',updated_at:new Date().toISOString(),workspace,chat:'NEW',
   requested_mode:'Agent',verified_mode:'Agent',mutation:'ALLOW',
   allowed_write_scope:'tests/characterize/test_m4_agent_prompts_contract.py',
   transport:'ORIGINAL_MAIN_CURSOR_CDP_NO_FOCUS',transport_journal:result.journal,
   conversation_id:verified.evidence.conversation_id,
   generation_id:verified.evidence.generation_id,
   handoff_sha256:verified.evidence.handoff_sha256,
   no_model_resubmission:true},null,2)+'\n',{flag:'wx'});
  controller('mark',token,'DISPATCHED',JSON.stringify({dispatch_receipt:receipt,
     transport:'MAIN_PRIMARY_CURSOR_CDP',no_retry:true}));
  console.log(JSON.stringify({ok:true,code:'M4_SYNTHETIC_TEST_WORKER_HANDOFF_CONFIRMED',
    task_token:token,receipt,evidence:verified.evidence,scope:env.deliverables},null,2));
 }finally{await driver.close()}
})().catch(e=>{console.error(JSON.stringify({ok:false,reason:String(e.message||e),token,no_retry:true}));process.exitCode=4});
