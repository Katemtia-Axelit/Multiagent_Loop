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
 // --- handoff stages: lost receipt / duplicate event / received confirmed ---
 const treeSnapshot=(dir)=>{
  const out=[];
  const walk=(current,rel)=>{
   for(const name of fs.readdirSync(current).sort()){
    const abs=path.join(current,name),childRel=rel?rel+'/'+name:name;
    if(fs.statSync(abs).isDirectory())walk(abs,childRel);
    else out.push(childRel);
   }
  };
  if(fs.existsSync(dir))walk(dir,'');
  return out.join('\n');
 };
 const handoffId='UNIT_BATCH_HANDOFF_20261219';
 const lost='UNIT_TEST_HANDOFF_LOST_RECEIPT_A',duplicated='UNIT_TEST_HANDOFF_DUP_EVENT_B',
  received='UNIT_TEST_HANDOFF_RECEIVED_C',buildExpected='UNIT_TEST_HANDOFF_BUILD_PHASE_D',
  badCollection='UNIT_TEST_HANDOFF_BAD_COLLECTION_E';
 const handoffRows=[{task_token:lost,task_id:'UNIT-HANDOFF-1',resolution:null},
  {task_token:duplicated,task_id:'UNIT-HANDOFF-2',resolution:null},
  {task_token:received,task_id:'UNIT-HANDOFF-3',resolution:null},
  {task_token:buildExpected,task_id:'UNIT-HANDOFF-4',resolution:null},
  {task_token:badCollection,task_id:'UNIT-HANDOFF-5',resolution:null}];
 put('batch-ledgers',handoffId,{schema_version:1,batch_id:handoffId,status:'OPEN',tasks:handoffRows});
 // Lost completion event: dispatch journal is not terminal-event delivery evidence.
 put('tasks',lost,{task_token:lost,task_id:'UNIT-HANDOFF-1',mode:'Plan'});
 put('state',lost,{task_token:lost,state:'DISPATCHED'});
 put('state/cursor-focus-free',lost,{task_token:lost,state:'CONFIRMED'});
 // duplicate event: one receipt, the same outbox event written twice
 put('tasks',duplicated,{task_token:duplicated,task_id:'UNIT-HANDOFF-2',mode:'Plan'});
 put('dispatches',duplicated,{task_token:duplicated,task_id:'UNIT-HANDOFF-2',status:'SUBMITTED',
  requested_mode:'Plan',verified_mode:'Plan'});
 put('state',duplicated,{task_token:duplicated,state:'DISPATCHED'});
 put('state/cursor-focus-free',duplicated,{task_token:duplicated,state:'CONFIRMED'});
 const dupEvent={schema_version:1,event_id:'00_TASK_DISPATCHED_UNIT',event_type:'TASK_DISPATCHED',
  task_token:duplicated,detail:{dedupe_key:'UNIT_DEDUPE_KEY'}};
 put('events',duplicated,dupEvent);
 put('events/sent',duplicated,{...dupEvent,detail:{dedupe_key:'UNIT_DEDUPE_KEY_OTHER'}});
 put('events/failed',duplicated,{...dupEvent,event_id:'00_TASK_DISPATCHED_OTHER',detail:{dedupe_key:'UNIT_DEDUPE_KEY'}});
 // received confirmed: a phase-bound terminal event and recipient receipt
 put('tasks',received,{task_token:received,task_id:'UNIT-HANDOFF-3',mode:'Plan'});
 put('dispatches',received,{task_token:received,task_id:'UNIT-HANDOFF-3',status:'SUBMITTED',
  requested_mode:'Plan',verified_mode:'Plan'});
 put('state',received,{task_token:received,state:'DISPATCHED'});
 put('state/cursor-focus-free',received,{task_token:received,state:'CONFIRMED'});
 put('state/cursor-wake-event-claims',received+'.PlanReady',{task_token:received,phase:'PlanReady',
  status:'SEND_UNCERTAIN_NO_RETRY',receiver_status:'SEND_UNCERTAIN',receiver_exit_code:5,
  receiver_send_attempted:true,receiver_stages:['uia_send_button_invoke_start'],
  receiver_failure_details:{error_code:'UIA_INVOKE_ERROR',captured_at:'2026-10-12T10:11:12.000Z',
   stderr_excerpt:'fixture-only invoke stderr',text_truncated:false},
  receiver_send_method:'UIA_INVOKE_NO_FOCUS',receiver_focus_was_changed:false,no_retry:true,
  conversation_id:'11111111-1111-4111-8111-111111111111',
  generation_id:'22222222-2222-4222-8222-222222222222',
  event:{hook_event_name:'afterAgentResponse',conversation_id:'11111111-1111-4111-8111-111111111111',
   generation_id:'22222222-2222-4222-8222-222222222222'},
  binding:{codex_thread_id:'33333333-3333-4333-8333-333333333333',codex_thread_title:'UNIT THREAD'}});
 put('state/cursor-wake-recipient-receipts',received+'.PlanReady',{task_token:received,task_id:'UNIT-HANDOFF-3',
  phase:'PlanReady',status:'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',sender_attribution:'UNKNOWN',no_retry:true,
  conversation_id:'11111111-1111-4111-8111-111111111111',generation_id:'22222222-2222-4222-8222-222222222222',
  codex_thread_id:'33333333-3333-4333-8333-333333333333',turn_id:'55555555-5555-4555-8555-555555555555',
  user_message_id:'66666666-6666-4666-8666-666666666666'});
 // A prior PlanReady claim cannot satisfy a submitted BuildComplete phase.
 put('tasks',buildExpected,{task_token:buildExpected,task_id:'UNIT-HANDOFF-4',mode:'Plan'});
 put('dispatches',buildExpected,{task_token:buildExpected,task_id:'UNIT-HANDOFF-4',status:'SUBMITTED',
  requested_mode:'Plan',verified_mode:'Plan'});
 put('state',buildExpected,{task_token:buildExpected,state:'DISPATCHED'});
 put('state/cursor-focus-free',buildExpected,{task_token:buildExpected,state:'CONFIRMED'});
 put('state/cursor-build-invocations',buildExpected,{task_token:buildExpected,task_id:'UNIT-HANDOFF-4',
  status:'BUILD_CLICK_SUBMITTED',no_retry:true,conversation_id:'11111111-1111-4111-8111-111111111111'});
 put('state/cursor-wake-event-claims',buildExpected+'.PlanReady',{task_token:buildExpected,phase:'PlanReady',
  status:'WAKE_CONFIRMED',receiver_status:'UIA_WAKE_CONFIRMED',receiver_exit_code:0,no_retry:true,
  conversation_id:'11111111-1111-4111-8111-111111111111',generation_id:'22222222-2222-4222-8222-222222222222'});
 // A collection with a different task token cannot prove this task was processed.
 put('tasks',badCollection,{task_token:badCollection,task_id:'UNIT-HANDOFF-5',mode:'Plan'});
 put('state',badCollection,{task_token:badCollection,state:'CONTROLLER_READY'});
 put('collections',badCollection,{task_token:'UNIT_TEST_OTHER_COLLECTION_TOKEN'});
 const before=treeSnapshot(root);
 const handoffSnapshot=inspectBatch(root,handoffId);
 ok(treeSnapshot(root)===before,'inspect writes nothing to the data root');
 const handoff=Object.fromEntries(handoffSnapshot.rows.map(x=>[x.task_token,x]));
 const lostRow=handoff[lost],dupRow=handoff[duplicated],receivedRow=handoff[received],
  buildRow=handoff[buildExpected],badCollectionRow=handoff[badCollection];
 ok(lostRow.handoff.stages.produced==='UNKNOWN','lost receipt: produced unknown');
 ok(lostRow.handoff.stages.sent==='UNKNOWN','dispatch journal cannot confirm terminal-event send');
 ok(lostRow.handoff.stages.received==='UNKNOWN','lost receipt: received unknown');
 ok(lostRow.handoff.last_certain_stage===null,'lost receipt: no terminal-event hop confirmed');
 ok(lostRow.handoff.first_missing_stage==='produced','lost receipt: first missing is produced');
 ok(/^NO_RETRY_|^HOLD_/.test(lostRow.handoff.retry_disposition),'lost receipt: no retry disposition');
 ok(!/RESEND|REPLAY_ONLY|SEND_AGAIN/.test(lostRow.handoff.next_safe_action),'lost receipt: no resend action');
 ok(dupRow.handoff.duplicate_evidence===true,'duplicate event: flagged');
 ok(dupRow.findings.includes('DUPLICATE_EVENT_EVIDENCE'),'duplicate event: finding');
 ok(dupRow.handoff.conflict_codes.includes('DUPLICATE_EVENT_ID'),'duplicate event id: flagged independently');
 ok(dupRow.handoff.conflict_codes.includes('DUPLICATE_EVENT_DEDUPE_KEY'),'duplicate dedupe key: flagged independently');
 ok(dupRow.handoff.retry_disposition==='HOLD_NO_RETRY','duplicate event: hold');
 ok(dupRow.handoff.next_safe_action==='STOP_AND_RECONCILE_DUPLICATE_EVIDENCE','duplicate event: stop');
 ok(dupRow.action==='STOP_AND_INDEPENDENTLY_RECONCILE','duplicate event: top-level action stops');
 ok(dupRow.handoff.stages.received==='UNKNOWN','duplicate event: received not promoted');
 ok(receivedRow.handoff.stages.received==='CONFIRMED','received: confirmed claim');
 ok(receivedRow.handoff.wake_attempt.status==='SEND_UNCERTAIN_NO_RETRY'&&
  receivedRow.handoff.wake_attempt.exit_code===5&&receivedRow.handoff.wake_attempt.send_attempted===true,
  'uncertain UIA send remains distinct from confirmed delivery: '+JSON.stringify(receivedRow.handoff.wake_attempt));
 ok(receivedRow.handoff.wake_attempt.last_stage==='uia_send_button_invoke_start'&&
  receivedRow.handoff.wake_attempt.error_code==='UIA_INVOKE_ERROR'&&
  receivedRow.handoff.wake_attempt.stderr_excerpt_available&&
  receivedRow.handoff.wake_attempt.no_retry===true,
  'local lifecycle exposes precise failure pointer and no-retry boundary');
 ok(receivedRow.handoff.first_missing_stage==='processed','received: first missing processed');
 ok(receivedRow.handoff.receiver.codex_thread_id==='33333333-3333-4333-8333-333333333333','received: thread id');
 ok(receivedRow.handoff.retry_disposition!=='NO_ACTION_REQUIRED'||
  receivedRow.handoff.next_safe_action==='INDEPENDENT_REVIEW','received: retry disposition bounded');
 ok(buildRow.handoff.expected_phase==='BuildComplete','Build intent binds expected phase');
 ok(buildRow.handoff.task_dispatch.mode==='Plan'&&buildRow.handoff.build_invocation.model===null,
  'Plan model is not reported as the Build model');
 ok(buildRow.handoff.sender.send_method===null,
  'PlanReady claim is not presented as a BuildComplete send');
 ok(buildRow.handoff.received_phase===null&&buildRow.handoff.stages.received==='UNKNOWN',
  'PlanReady claim cannot satisfy BuildComplete');
 ok(buildRow.handoff.stages.produced==='UNKNOWN'&&buildRow.handoff.first_missing_stage==='produced'&&
  buildRow.handoff.next_safe_action==='VERIFY_EXPECTED_PHASE_NO_REPLAY',
  'missing BuildComplete event is diagnosed without replay');
 put('events',buildExpected,{schema_version:1,event_id:'UNIT_BUILD_READY',event_type:'TASK_CONTROLLER_READY',
  task_token:buildExpected,task_id:'UNIT-HANDOFF-4',detail:{dedupe_key:'UNIT_BUILD_READY_KEY',
   conversation_id:'11111111-1111-4111-8111-111111111111',generation_id:'44444444-4444-4444-8444-444444444444'}});
 put('state/cursor-wake-event-claims',buildExpected+'.BuildComplete',{task_token:buildExpected,
  phase:'BuildComplete',status:'WAKE_CONFIRMED',receiver_status:'UIA_WAKE_CONFIRMED',receiver_ok:true,receiver_exit_code:0,
  no_retry:true,conversation_id:'11111111-1111-4111-8111-111111111111',
  generation_id:'44444444-4444-4444-8444-444444444444',event:{hook_event_name:'afterAgentResponse',
   conversation_id:'11111111-1111-4111-8111-111111111111',generation_id:'44444444-4444-4444-8444-444444444444'}});
 const completedBuild=inspectBatch(root,handoffId).rows.find(x=>x.task_token===buildExpected);
 ok(completedBuild.handoff.stages.produced==='CONFIRMED'&&completedBuild.handoff.stages.sent==='CONFIRMED'&&
  completedBuild.handoff.stages.received==='UNKNOWN'&&completedBuild.handoff.first_missing_stage==='received',
  'matching BuildComplete event and sender claim confirm production and send only');
 put('state/cursor-wake-recipient-receipts',buildExpected+'.BuildComplete',{task_token:buildExpected,
  task_id:'UNIT-HANDOFF-4',phase:'BuildComplete',status:'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',
  sender_attribution:'UNKNOWN',no_retry:true,conversation_id:'11111111-1111-4111-8111-111111111111',
  generation_id:'44444444-4444-4444-8444-444444444444',codex_thread_id:'33333333-3333-4333-8333-333333333333',
  turn_id:'77777777-7777-4777-8777-777777777777',user_message_id:'88888888-8888-4888-8888-888888888888'});
 put('collections',buildExpected,{task_token:buildExpected,task_id:'UNIT-HANDOFF-4'});
 const buildCollectionPath=path.join(root,'collections',buildExpected+'.json');
 const buildCollectionSha=crypto.createHash('sha256').update(fs.readFileSync(buildCollectionPath)).digest('hex').toUpperCase();
 put('state',buildExpected,{task_token:buildExpected,state:'CONTROLLER_READY'});
 put('reviews',buildExpected,{task_token:buildExpected,task_id:'UNIT-HANDOFF-4',decision:'ACCEPTED',
  collection_sha256:buildCollectionSha});
 const fullyCompletedBuild=inspectBatch(root,handoffId).rows.find(x=>x.task_token===buildExpected);
 ok(fullyCompletedBuild.handoff.stages.received==='CONFIRMED'&&
  fullyCompletedBuild.handoff.stages.processed==='CONFIRMED'&&fullyCompletedBuild.handoff.last_certain_stage==='processed',
  'matching recipient receipt and review confirm receipt and processing: '+JSON.stringify(fullyCompletedBuild.handoff));
 const intentToken='UNIT_TEST_HANDOFF_INTENT_ONLY';
 const intentOnly=evaluate({token:intentToken,task:{mode:'Plan'},state:{state:'DISPATCHED'},
  handoffEvidence:{buildInvocation:{task_token:intentToken,task_id:'UNIT-INTENT',status:'BUILD_CLICK_INTENT_NO_RETRY',
   no_retry:true,conversation_id:'11111111-1111-4111-8111-111111111111'}}});
 ok(intentOnly.handoff.expected_phase===null&&
  intentOnly.handoff.next_safe_action==='VERIFY_BUILD_CLICK_STATE_NO_REPLAY',
  'write-ahead intent alone does not imply BuildComplete is expected');
 ok(badCollectionRow.handoff.stages.processed==='CONFLICT'&&
  badCollectionRow.handoff.conflict_codes.includes('COLLECTION_TOKEN_IDENTITY_MISMATCH'),
  'mismatched collection cannot confirm processing');
 ok(badCollectionRow.action==='STOP_AND_INDEPENDENTLY_RECONCILE',
  'mismatched collection stops top-level action');
 const uncertain=evaluate({token:'UNIT_TEST_HANDOFF_UNCERTAIN_D',state:{state:'DISPATCHED'},
  journal:{state:'SUBMITTING'},handoffEvidence:{claims:new Map([['UNIT_TEST_HANDOFF_UNCERTAIN_D',
   [{phase:'PlanReady',status:'SEND_UNCERTAIN_NO_RETRY',receiver_exit_code:5}]]])}});
 ok(uncertain.handoff.stages.received==='UNKNOWN','uncertain claim never becomes received');
 ok(uncertain.handoff.retry_disposition!=='NO_ACTION_REQUIRED','uncertain claim never authorizes retry');
 assert.throws(()=>inspectBatch(root,'INVALID*BATCH'));checks++;
 put('batch-ledgers',batchId,{...batch,tasks:[rows[0],rows[0]]});
 assert.throws(()=>inspectBatch(root,batchId),/DUPLICATE_BATCH_TASK_TOKEN/);checks++;
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,root_is_temp:true,production_writes:false}));
}finally{
 fs.rmSync(root,{recursive:true,force:true});
}
