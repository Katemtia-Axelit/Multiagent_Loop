'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const root=__dirname,token='LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B';
const file=folder=>path.join(root,folder,token+'.json');
const task=JSON.parse(fs.readFileSync(file('tasks'),'utf8'));
const state=JSON.parse(fs.readFileSync(file('state'),'utf8'));
const collection=JSON.parse(fs.readFileSync(file('collections'),'utf8'));
const journal=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const transcript=fs.readFileSync(collection.transcript.path,'utf8').split(/\r?\n/).filter(Boolean).flatMap(x=>{try{return[JSON.parse(x)]}catch{return[]}});
const mutations=transcript.flatMap(x=>x?.role==='assistant'?
 (x.message?.content||[]).filter(y=>y.type==='tool_use'&&['Write','StrReplace','Edit','Shell','Bash'].includes(y.name)).map(y=>({name:y.name,keys:Object.fromEntries(Object.entries(y.input||{}).map(([k,v])=>[k,typeof v]))})) : []);
const testPath=path.join(task.workspace,'tests','characterize','test_m4_agent_prompts_contract.py');
const guard=path.join(task.workspace,'.cursor','hooks','redline-guard.js');
const hooks=path.join(task.workspace,'.cursor','hooks.json');
const checks={
 task:task.task_token===token,
 state:state.state==='CONTROLLER_READY',
 journal:journal.state==='CONFIRMED',
 collection_time:Date.parse(collection.response_evidence.timestamp)>=Date.parse(journal.submit_intent_at),
 identity:journal.evidence.conversation_id===collection.identity.conversation_id&&
 journal.evidence.generation_id===collection.identity.generation_id,
 handoff:sha(collection.historical_handoff.path)===collection.historical_handoff.sha256,
 journal_handoff:journal.evidence.handoff_sha256.toUpperCase()===collection.historical_handoff.sha256,
 tools_hash:sha(collection.tools_evidence.path)===collection.tools_evidence.sha256,
 transcript_hash:sha(collection.transcript.path)===collection.transcript.sha256,
 no_mutating_posttools:collection.tools_evidence.tool_names.every(x=>['Read','Grep'].includes(x)),
 no_subagents:collection.internal_subagents_detected===0,
 true_blocked_write_attempts:mutations.length===5&&mutations.every(x=>x.name==='Write'&&x.keys.path==='string'&&x.keys.contents==='string'),
 no_target_file:!fs.existsSync(testPath),
 guard_unchanged:sha(guard)==='1FE4E3BE3F6518AEE716AB5A9494817371FB35A5F70116EABA29CC5EDB010038',
 hooks_unchanged:sha(hooks)==='4ED8FA157A3300C526376F8FF1206B16D0AF88B47ACD066CA6735C0294CE8B07',
 original_batch_open:ledger.status==='OPEN',
 original_m4_pending:ledger.tasks.filter(x=>x.task_token.startsWith('LT_M4_')&&x.resolution==='NEEDS_FOLLOWUP').length===2,
 no_prior_review:!fs.existsSync(file('reviews'))
};
const problems=Object.entries(checks).filter(([k,v])=>v!==true).map(([k])=>k);
if(problems.length){
 console.log(JSON.stringify({ok:false,problems,code:'M4_INDEPENDENT_REVIEW_REFUSED'}));
 process.exit(3);
}
const reportFile=path.join(root,'state','cursor-focus-free',token+'.independent-review.json');
const report={
 schema_version:1,reviewed_at:new Date().toISOString(),token,
 verdict:'NEEDS_FOLLOWUP',reason:'FIVE_WRITE_ATTEMPTS_DENIED_BY_HOOK_NO_TARGET_FILE_NO_TESTS',
 collection_sha256:sha(file('collections')),checks,transcript_mutation_summary:mutations,
 high_end_model:collection.response_evidence.model,
 handoff_sha256:collection.historical_handoff.sha256,
 test_executed:false,raw_pretooluse_stdin_observed:false,
 root_cause_confirmed:false,original_guard_changed:false,
 no_model_resend:true,
 scope_next:'Obtain metadata-only actual preToolUse envelope in controlled reversible environment; do not weaken failClosed.'
};
fs.writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
const note='Controller independent review: unique main-Cursor Agent Handoff SHA and collection SHA valid, 13 postToolUse Read/Grep only, 0 subagents, target M4 unittest absent. Raw transcript has FIVE attempted Write tool calls with path:string/contents:string; all denied; agent final claimed only three attempts (discrepancy). No tests ran. Previous successful scratch Write used file_path/content. Raw preToolUse stdin is NOT OBSERVED; cause unknown. Guard/hook SHA unchanged. Follow-up requires controlled metadata-only envelope observation; do not bypass failClosed or retry this token.';
const proc=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),'review',token,'NEEDS_FOLLOWUP',note],
 {encoding:'utf8',windowsHide:true,timeout:35000});
if(proc.status!==0||proc.error)throw Error('CONTROLLER_REVIEW_COMMAND_FAILED');
const answer=JSON.parse(proc.stdout||'{}');
if(!answer.ok)throw Error('CONTROLLER_REVIEW_FAILED_'+answer.code);
const result={ok:true,code:'NEW_M4_REGRESSION_WORKER_REVIEWED_NEEDS_FOLLOWUP',
 token,collection_sha256:report.collection_sha256,
 review:answer.code,attempted_Write_calls:mutations.length,
 one_file_written:false,tests_executed:0,original_batch_open:true,
 guard_sha_unchanged:true,raw_hook_stdin_not_observed:true,report_path:reportFile};
console.log(JSON.stringify(result,null,2));
