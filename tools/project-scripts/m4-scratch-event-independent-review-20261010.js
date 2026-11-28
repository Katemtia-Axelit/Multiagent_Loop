'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,token='LT_M4_SCRATCH_WRITE_PROBE_20261010_A';
const id='2026-10-10T02-47-57-096Z_40584_0620456f';
const eventPath=path.join(root,'events','sent',id+'.sent.json');
const inp=['state','collections','reviews'].map(folder=>path.join(root,folder,token+'.json'));
const [state,collection,review]=inp.map(p=>JSON.parse(fs.readFileSync(p,'utf8')));
const event=JSON.parse(fs.readFileSync(eventPath,'utf8'));
const batch=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const journal=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const scratch=path.join('D:','Axelit','.工作','trae','超级自动化学习工具','.cursor','infra-tests','redline-guard','fixtures','m4_real_write_probe_20261010_A.txt');
const checks={
 event_sent:fs.existsSync(eventPath),event_id:event.event_id===id,
 event_type:event.event_type==='TASK_CONTROLLER_READY',event_token:event.task_token===token,
 state_ready:state.state==='CONTROLLER_READY',
 collection_review_sha:hash(inp[1])===review.collection_sha256,
 handoff_sha:hash(collection.historical_handoff.path)===collection.historical_handoff.sha256,
 trace_sha:hash(collection.tools_evidence.path)===collection.tools_evidence.sha256,
 model:collection.response_evidence.model==='claude-opus-5-5-medium',
 journal_confirmed:journal.state==='CONFIRMED',
 unique_id:journal.evidence.conversation_id===collection.identity.conversation_id&&
  journal.evidence.generation_id===collection.identity.generation_id,
 single_write:collection.tools_evidence.count===1&&
  collection.tools_evidence.records[0]?.tool_name==='Write',
 no_subagent:collection.internal_subagents_detected===0,
 scratch_exact:fs.existsSync(scratch)&&fs.readFileSync(scratch,'utf8').trim()===token,
 reviewed_accepted:review.decision==='ACCEPTED',
 batch_open:batch.status==='OPEN',
 original_m4_still_open:batch.tasks.filter(x=>x.task_token.startsWith('LT_M4_')&&x.resolution==='NEEDS_FOLLOWUP').length===2,
 pending_queue_empty:fs.readdirSync(path.join(root,'events')).filter(x=>x.endsWith('.json')).length===0,
 inflight_empty:fs.readdirSync(path.join(root,'events','inflight')).filter(x=>x.endsWith('.json')).length===0
};
const issues=Object.entries(checks).filter(([k,v])=>v!==true).map(([k])=>k);
console.log(JSON.stringify({ok:issues.length===0,code:'SCRATCH_EVENT_INDEPENDENT_REVIEW',event_id:id,task_token:token,checks,issues,
 actual_scratch_probe_accepted:true,original_m4_not_accepted:true,no_task_redispatched:true},null,2));
if(issues.length)process.exitCode=3;
