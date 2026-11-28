'use strict';
// Synthetic-only lifecycle status classification. No production mutations.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {evaluate,inspectSingle,inspectBatch,inspectOpen}=require('../../src/collect/controller-lifecycle-inspect.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-lifecycle-unit-'));
let checks=0;
const ok=(truth,msg)=>{assert.ok(truth,msg);checks++};
const put=(dir,id,data)=>{
 const file=path.join(root,dir,id+'.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify(data,null,2));
};
const batchId='UNIT_BATCH_LIFECYCLE_20261012';
const tokens=['UNIT_TEST_ENVELOPE_ONLY_A','UNIT_TEST_BATCH_ONLY_B','UNIT_TEST_RUNNING_C','UNIT_TEST_RESOLVED_D','UNIT_TEST_AMBIGUOUS_E','UNIT_TEST_TERMINAL_F','UNIT_TEST_BAD_REVIEW_G','UNIT_TEST_BAD_RECEIPT_H'];
const rows=tokens.slice(1).map((task_token,i)=>({
 task_token,task_id:'UNIT-TASK-'+i,resolution:i===2?'COMPLETED_WITH_FOLLOWUP':i===5?'ACCEPTED':null
}));
const batch={schema_version:1,batch_id:batchId,status:'OPEN',tasks:rows};
try{
 put('batch-ledgers',batchId,batch);
 put('envelopes',tokens[0],{task_token:tokens[0],task_id:'UNIT-NEW'});
 put('envelopes',tokens[1],{task_token:tokens[1],task_id:rows[0].task_id});
 put('tasks',tokens[2],{task_token:tokens[2],task_id:rows[1].task_id});
 put('state',tokens[2],{task_token:tokens[2],state:'DISPATCHED'});
 put('state/cursor-focus-free',tokens[2],{task_token:tokens[2],state:'CONFIRMED'});
 put('dispatches',tokens[2],{task_token:tokens[2],status:'SUBMITTED'});
 put('tasks',tokens[3],{task_token:tokens[3],task_id:rows[2].task_id});
 put('state',tokens[3],{task_token:tokens[3],state:'CONTROLLER_READY'});
 put('state/cursor-focus-free',tokens[3],{task_token:tokens[3],state:'CONFIRMED'});
 put('dispatches',tokens[3],{task_token:tokens[3],status:'SUBMITTED'});
 put('collections',tokens[3],{task_token:tokens[3]});
 const consistentCollectionFile=path.join(root,'collections',tokens[3]+'.json');
 const consistentCollectionSha=crypto.createHash('sha256').update(fs.readFileSync(consistentCollectionFile)).digest('hex').toUpperCase();
 put('reviews',tokens[3],{task_token:tokens[3],decision:'NEEDS_FOLLOWUP',
  collection_path:consistentCollectionFile,collection_sha256:consistentCollectionSha});
 put('state/cursor-focus-free',tokens[4],{task_token:tokens[4],state:'AMBIGUOUS_NO_RETRY'});
 put('state',tokens[4],{task_token:tokens[4],state:'NEEDS_CONTROLLER_DECISION'});
 put('state',tokens[5],{task_token:tokens[5],state:'NO_HANDOFF'});
 put('state',tokens[6],{task_token:tokens[6],state:'CONTROLLER_READY'});
 put('reviews',tokens[6],{task_token:tokens[6],decision:'NEEDS_FOLLOWUP'});
 put('state',tokens[7],{task_token:tokens[7],state:'DISPATCHED'});
 put('dispatches',tokens[7],{task_token:tokens[7],status:'SUBMITTED'});
 const firstOverview=inspectOpen(root);
 ok(firstOverview.kind==='OPEN_BATCH_OVERVIEW'&&firstOverview.read_only,'overview is read-only');
 ok(firstOverview.open_batches===1&&firstOverview.unresolved===5,'overview lists only canonical OPEN');
 ok(firstOverview.batches[0].tasks.some(x=>x.token===tokens[4]&&x.no_retry),'overview preserves no-retry uncertainty');
 const closedId='UNIT_BATCH_CLOSED_20261026';
 put('batch-ledgers',closedId,{batch_id:closedId,status:'CLOSED',tasks:[]});
 ok(inspectOpen(root).open_batches===1,'closed batch excluded from overview');
 const snapshot=inspectBatch(root,batchId);
 ok(snapshot.ok&&snapshot.total===7,'batch size');
 ok(snapshot.unresolved===5,'unresolved rows');
 const byToken=Object.fromEntries(snapshot.rows.map(x=>[x.task_token,x]));
 ok(byToken[tokens[1]].stage==='BATCH_REGISTERED_NOT_DISPATCHED','registered no send');
 ok(byToken[tokens[2]].stage==='DISPATCHED_AWAITING_HANDOFF','verified send');
 ok(byToken[tokens[3]].stage==='BATCH_RESOLVED','resolved M-equivalent');
 ok(byToken[tokens[3]].findings.length===0,'M-like history consistent');
 ok(byToken[tokens[4]].stage==='CONTROLLER_DECISION_REQUIRED','decision needed');
 ok(byToken[tokens[5]].stage==='TERMINAL_REQUIRES_CONTROLLER_TRIAGE','no handoff');
 ok(byToken[tokens[6]].findings.includes('ACCEPTED_WITHOUT_APPROVING_REVIEW'),'bad accepted review detected');
 ok(byToken[tokens[6]].findings.includes('REVIEW_WITHOUT_COLLECTION'),'review without collection');
 ok(byToken[tokens[7]].findings.includes('RECEIPT_WITHOUT_JOURNAL'),'receipt without journal');
 ok(byToken[tokens[7]].stage==='DISPATCH_EVIDENCE_INCOMPLETE','incomplete dispatch');
 ok(byToken[tokens[7]].no_retry===true,'incomplete evidence prohibits retry');
 const e=inspectSingle(root,batchId,tokens[0]);
 ok(e.stage==='ENVELOPE_NOT_IN_BATCH','envelope-only state');
 ok(e.evidence.envelope&&!e.evidence.task,'envelope no registration');
 ok(e.action==='REQUIRES_SEPARATE_AUTHORIZED_BATCH_REGISTRATION','no hidden registration');
 const n=evaluate({token:'UNIT_TEST_ORPHAN_TOKEN_A',task:{task_token:'UNIT_TEST_ORPHAN_TOKEN_A'}});
 ok(n.findings.includes('ORPHAN_OUTSIDE_BATCH'),'orphan reported');
 ok(n.action==='STOP_AND_INDEPENDENTLY_RECONCILE','orphan halts');
 assert.throws(()=>inspectBatch(root,'INVALID*BATCH'));checks++;
 put('batch-ledgers',batchId,{...batch,tasks:[rows[0],rows[0]]});
 assert.throws(()=>inspectBatch(root,batchId),/DUPLICATE_BATCH_TASK_TOKEN/);checks++;
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,root_is_temp:true,production_writes:false}));
}finally{
 fs.rmSync(root,{recursive:true,force:true});
}
