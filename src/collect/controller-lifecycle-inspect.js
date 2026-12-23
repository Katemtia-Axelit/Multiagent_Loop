#!/usr/bin/env node
'use strict';
// Read-only Controller lifecycle inspector. Never registers, sends,
// collects, reviews, resolves, removes, or retries any task.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const TOKEN=/^[A-Za-z0-9_.:-]{8,110}$/;
const BATCH=/^[A-Za-z0-9_.-]{8,120}$/;
const terminal=new Set(['CONTROLLER_READY','DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF',
  'TOKEN_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH',
  'DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_RECEIPT_CONFIRMED']);
const resolutions=new Set(['ACCEPTED','ACCEPTED_FINAL','COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP',
  'REJECTED','REJECTED_FINAL','SUPERSEDED','SUPERSEDED_INVALID_SCOPE','DISPATCH_FAILED',
  'DISPATCH_BLOCKED_INFRASTRUCTURE','CONTROLLER_ABORTED','INVALID_TRANSPORT','INTERRUPTED_UNVERIFIED',
  'DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_CONFIRMED_SENDER_UNCERTAIN']);
const {verifyStoredDispatchReceiptEvidence}=require('../transport/dispatch-receipt-evidence.js');
const {rowToken,findCanonicalMembership,canonicalBatchFiles}=require('../core/batch-token-ownership.js');
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const file=(root,dir,key)=>path.join(root,dir,key.replace(/:/g,'_')+'.json');
// Read-only indexes over records that already exist. Nothing here writes.
const EVENT_DIRS=['events','events/inflight','events/sent','events/stale','events/failed','events/suppressed'];
const relPath=(root,abs)=>path.relative(root,abs).split(path.sep).join('/');
function eventIndex(root){
 const byToken=new Map();
 for(const rel of EVENT_DIRS){
  const dir=path.join(root,...rel.split('/'));
  if(!fs.existsSync(dir))continue;
  let names;try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()}catch{continue}
  for(const name of names){
   const event=read(path.join(dir,name));
   if(!event||typeof event.task_token!=='string')continue;
   const entry={path:rel+'/'+name,outbox:rel,event_type:event.event_type||null,
    event_id:event.event_id||null,dedupe_key:event.detail?.dedupe_key||null,
    task_id:event.task_id||event.detail?.task_id||null,
    conversation_id:event.conversation_id||event.detail?.conversation_id||null,
    generation_id:event.generation_id||event.detail?.generation_id||null,
    emitted_at:event.emitted_at||null};
   const list=byToken.get(event.task_token)||[];list.push(entry);byToken.set(event.task_token,list);
  }
 }
 return byToken;
}
function claimIndex(root){
 const byToken=new Map(),dir=path.join(root,'state','cursor-wake-event-claims');
 if(!fs.existsSync(dir))return byToken;
 let names;try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()}catch{return byToken}
 for(const name of names){
  const claim=read(path.join(dir,name));
  if(!claim||typeof claim.task_token!=='string')continue;
  const entry={path:relPath(root,path.join(dir,name)),phase:claim.phase||null,
   status:claim.status||null,receiver_status:claim.receiver_status||null,
   receiver_exit_code:typeof claim.receiver_exit_code==='number'?claim.receiver_exit_code:null,
   receiver_send_attempted:typeof claim.receiver_send_attempted==='boolean'?claim.receiver_send_attempted:null,
   receiver_stages:Array.isArray(claim.receiver_stages)?claim.receiver_stages.filter(x=>typeof x==='string').slice(-80):[],
   failure_details:claim.receiver_failure_details&&typeof claim.receiver_failure_details==='object'&&
    !Array.isArray(claim.receiver_failure_details)?{
     error_code:claim.receiver_failure_details.error_code||null,
     exception_name:claim.receiver_failure_details.exception_name||null,
     captured_at:claim.receiver_failure_details.captured_at||null,
     stderr_excerpt_available:typeof claim.receiver_failure_details.stderr_excerpt==='string'&&
      claim.receiver_failure_details.stderr_excerpt.length>0,
     text_truncated:claim.receiver_failure_details.text_truncated===true
    }:null,
   receiver_ok:claim.receiver_ok===true,
   receiver_send_method:claim.receiver_send_method||null,
   receiver_focus_was_changed:claim.receiver_focus_was_changed===true,
   conversation_id:claim.conversation_id||null,generation_id:claim.generation_id||null,
   event_hook_name:claim.event?.hook_event_name||null,
   event_conversation_id:claim.event?.conversation_id||null,
   event_generation_id:claim.event?.generation_id||null,
   codex_thread_id:claim.binding?.codex_thread_id||null,
   codex_thread_title:claim.binding?.codex_thread_title||null,
   model:claim.model||null,no_retry:claim.no_retry===true};
  const list=byToken.get(claim.task_token)||[];list.push(entry);byToken.set(claim.task_token,list);
 }
 return byToken;
}
function recipientReceiptIndex(root){
 const byToken=new Map(),dir=path.join(root,'state','cursor-wake-recipient-receipts');
 if(!fs.existsSync(dir))return byToken;
 let names;try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()}catch{return byToken}
 for(const name of names){
  const receipt=read(path.join(dir,name));
  if(!receipt||typeof receipt.task_token!=='string')continue;
  const entry={path:relPath(root,path.join(dir,name)),phase:receipt.phase||null,
   status:receipt.status||null,sender_attribution:receipt.sender_attribution||null,
   no_retry:receipt.no_retry===true,task_id:receipt.task_id||null,workspace:receipt.workspace||null,
   model:receipt.model||null,turn_id:receipt.turn_id||null,
   user_message_id:receipt.user_message_id||null,conversation_id:receipt.conversation_id||null,
   generation_id:receipt.generation_id||null,codex_thread_id:receipt.codex_thread_id||null};
  const list=byToken.get(receipt.task_token)||[];list.push(entry);byToken.set(receipt.task_token,list);
 }
 return byToken;
}
function handoffIndexes(root){
 return {events:eventIndex(root),claims:claimIndex(root),recipientReceipts:recipientReceiptIndex(root)};
}
const hash=p=>fs.existsSync(p)?crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase():null;
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();

function evaluate({root=null,row=null,envelope=null,task=null,state=null,journal=null,receipt=null,
  collection=null,review=null,batchStatus=null,token,collectionSha=null,collectionFile=null,
  reviewFile=null,canonicalMembershipCount=null,membershipBatchId=null,batchId=null,rowTokenError=null,
  handoffEvidence=null}){
 const findings=[];
 const add=code=>{if(!findings.includes(code))findings.push(code)};
 if(rowTokenError)add('BATCH_ROW_TOKEN_IDENTITY_INVALID');
 if(envelope?.task_token!==undefined&&envelope.task_token!==token)add('ENVELOPE_TOKEN_MISMATCH');
 if(task?.task_token!==undefined&&task.task_token!==token)add('REGISTERED_TASK_TOKEN_MISMATCH');
 if(state?.task_token!==undefined&&state.task_token!==token)add('STATE_TOKEN_MISMATCH');
 if(receipt?.task_token!==undefined&&receipt.task_token!==token)add('RECEIPT_TOKEN_MISMATCH');
 if(collection?.task_token!==undefined&&collection.task_token!==token)add('COLLECTION_TOKEN_MISMATCH');
 if(review?.task_token!==undefined&&review.task_token!==token)add('REVIEW_TOKEN_MISMATCH');
 if(row?.task_id&&task?.task_id&&row.task_id!==task.task_id)add('BATCH_TASK_ID_MISMATCH');
 if(envelope?.task_id&&task?.task_id&&envelope.task_id!==task.task_id)add('ENVELOPE_TASK_ID_MISMATCH');
 if(receipt&&!journal)add('RECEIPT_WITHOUT_JOURNAL');
 if(collection&&!receipt)add('COLLECTION_WITHOUT_RECEIPT');
 if(review&&!collection)add('REVIEW_WITHOUT_COLLECTION');
 if(canonicalMembershipCount>1)add('DUPLICATE_CANONICAL_BATCH_MEMBERSHIP');
 if(canonicalMembershipCount===1&&batchId&&membershipBatchId&&membershipBatchId!==batchId)
  add('CANONICAL_BATCH_IDENTITY_MISMATCH');
 if(row?.resolution&&!resolutions.has(row.resolution))add('INVALID_BATCH_RESOLUTION');
 if(row?.resolution==='ACCEPTED'&&review?.decision!=='ACCEPTED')add('ACCEPTED_WITHOUT_APPROVING_REVIEW');
 if(row?.resolution==='ACCEPTED_FINAL'&&review?.decision!=='ACCEPTED')add('ACCEPTED_FINAL_WITHOUT_APPROVING_REVIEW');
 if(row?.resolution==='COMPLETED_WITH_FOLLOWUP'&&review?.decision!=='NEEDS_FOLLOWUP')
  add('COMPLETED_WITH_FOLLOWUP_WITHOUT_FOLLOWUP_REVIEW');
 if(['ACCEPTED','ACCEPTED_FINAL','COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP',
     'REJECTED','REJECTED_FINAL','SUPERSEDED','SUPERSEDED_INVALID_SCOPE'].includes(row?.resolution)&&!review)
  add('RESOLUTION_REVIEW_NOT_FOUND');
 if(collection&&state?.state!=='CONTROLLER_READY')add('COLLECTION_WITH_NONREADY_STATE');
 if(state?.collection_commit?.status==='PREPARED')add('COLLECTION_COMMIT_PENDING');
 if(state?.collection_commit&&!['PREPARED','COMMITTED'].includes(state.collection_commit.status))
  add('COLLECTION_COMMIT_MARKER_INVALID');
 if(state?.collection_commit?.status==='COMMITTED'){
  const marker=state.collection_commit;
  const markerPath=marker.collection_path&&root?path.resolve(root,marker.collection_path):null;
  if(state.state!=='CONTROLLER_READY'||marker.task_token!==token||
     (batchId&&marker.batch_id!==batchId)||!collection||
     marker.collection_sha256!==collectionSha||state.collection_sha256!==collectionSha||
     collection.collection_commit_transaction_id!==marker.transaction_id||
     !markerPath||!collectionFile||!samePath(markerPath,collectionFile)) {
    add('COLLECTION_COMMIT_FINGERPRINT_MISMATCH');
  }
 }
 if(review&&collection){
  if(!samePath(review.collection_path,collectionFile))add('REVIEW_COLLECTION_PATH_MISMATCH');
  if(!review.collection_sha256||review.collection_sha256!==collectionSha)add('REVIEW_COLLECTION_SHA_MISMATCH');
  if(!['ACCEPTED','REJECTED','NEEDS_FOLLOWUP'].includes(review.decision))add('REVIEW_DECISION_INVALID');
 }
 if(state?.state==='DISPATCH_RECEIPT_CONFIRMED'||state?.state==='RECIPIENT_RECEIPT_CONFIRMED'){
  const expectedResolution=state.state==='DISPATCH_RECEIPT_CONFIRMED'
   ?'DISPATCH_RECEIPT_CONFIRMED':'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN';
  try{verifyStoredDispatchReceiptEvidence(root,token,state,expectedResolution)}
  catch{add('DISPATCH_RECEIPT_EVIDENCE_INVALID')}
  if(row?.resolution&&row.resolution!==expectedResolution)add('DISPATCH_RECEIPT_RESOLUTION_MISMATCH');
 }
 if(['DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'].includes(row?.resolution)&&
  !['DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_RECEIPT_CONFIRMED'].includes(state?.state))
  add('DISPATCH_RECEIPT_RESOLUTION_WITHOUT_TERMINAL_STATE');
 // INTERRUPTED_UNVERIFIED remains a Controller-only disposition; legacy result
 // values are reported separately and are never promoted to current resolution.
 if(receipt?.status==='SUBMITTED'&&journal&&journal.state!=='CONFIRMED')add('SUBMITTED_RECEIPT_WITHOUT_CONFIRMED_JOURNAL');
 if(row?.resolution&&state&&!terminal.has(state.state))add('RESOLUTION_ON_NONTERMINAL_TASK_STATE');
 if(row===null&&(task||state||receipt||collection||review))add('ORPHAN_OUTSIDE_BATCH');
 if(row&&batchStatus!=='OPEN'&&batchStatus!=='CLOSED')add('BATCH_STATUS_INVALID');
 let stage='UNKNOWN_TOKEN',action='VERIFY_SOURCE_STATE',no_retry=true;
 if(row?.resolution){stage='BATCH_RESOLVED';action='NO_ACTION_ALLOTTED'}
 else if(state?.state==='NEEDS_CONTROLLER_DECISION'){stage='CONTROLLER_DECISION_REQUIRED';action='INDEPENDENT_INVESTIGATION_ONLY'}
 else if(journal&&['SUBMITTING','AMBIGUOUS_NO_RETRY','PAUSED_NO_RETRY','PREPARE_INTENT','NEW_CHAT_INTENT',
  'NEW_CHAT_VERIFIED','MODE_CHANGE_INTENT','MODE_VERIFIED','COMPOSER_WRITE_INTENT','PREPARED'].includes(journal.state)){
  stage='DISPATCH_INTENT_UNCERTAIN';action='RECONCILE_JOURNAL_AND_CURSOR_NO_REPLAY';
 }else if(state?.state==='CONTROLLER_READY'){
  stage=review?'REVIEWED_AWAITING_BATCH_RESOLUTION':'CONTROLLER_REVIEW_REQUIRED';
  action=review?'VERIFY_REVIEW_BEFORE_RESOLUTION':'INDEPENDENT_COLLECTION_REVIEW';
 }else if(state?.state==='DISPATCH_RECEIPT_CONFIRMED'||state?.state==='RECIPIENT_RECEIPT_CONFIRMED'){
  stage='DISPATCH_RECEIPT_REQUIRES_BATCH_SETTLEMENT';action='VERIFY_RECEIPT_THEN_RESOLVE_BATCH';
 }else if(state&&terminal.has(state.state)){stage='TERMINAL_REQUIRES_CONTROLLER_TRIAGE';action='INSPECT_TERMINAL_EVIDENCE'}
 else if(state?.state==='DISPATCHED'||receipt||journal?.state==='CONFIRMED'){
  stage=receipt&&journal?.state==='CONFIRMED'?'DISPATCHED_AWAITING_HANDOFF':'DISPATCH_EVIDENCE_INCOMPLETE';
  action='MONITOR_AND_RECONCILE_NO_REPLAY';
 }else if(state||task){stage='REGISTERED_NOT_DISPATCHED';action='MANUAL_PREFLIGHT_AND_RECONCILIATION'}
 else if(row){stage='BATCH_REGISTERED_NOT_DISPATCHED';action='VERIFY_ENVELOPE_THEN_PREFLIGHT'}
 else if(envelope){stage='ENVELOPE_NOT_IN_BATCH';action='REQUIRES_SEPARATE_AUTHORIZED_BATCH_REGISTRATION'}
 if(findings.some(x=>x.endsWith('_MISMATCH')||x.startsWith('ORPHAN_')||
   x.includes('WITHOUT')||x.includes('NONTERMINAL')||x.includes('INVALID')||
   x.includes('DUPLICATE')||x.includes('PENDING'))){
  action='STOP_AND_INDEPENDENTLY_RECONCILE';no_retry=true;
 }
 const handoff=handoffDiagnosis({token,receipt,journal,state,collection,envelope,task,
  row,review,collectionSha,evidence:handoffEvidence});
 for(const code of handoff.conflict_codes)add(code);
 if(handoff.conflict_codes.length){
  if(handoff.duplicate_evidence)add('DUPLICATE_EVENT_EVIDENCE');
  action='STOP_AND_INDEPENDENTLY_RECONCILE';no_retry=true;
 }
 return {stage,action,no_retry,findings,handoff};
}
// Handoff stages are three-valued on purpose: CONFIRMED only from durable
// records, UNKNOWN when nothing proves it, CONFLICT on duplicated evidence.
// No value ever authorizes another send.
const HANDOFF_STAGES=['produced','sent','received','processed'];
function handoffDiagnosis({token,receipt=null,journal=null,state=null,collection=null,envelope=null,
 task=null,row=null,review=null,collectionSha=null,evidence=null}){
 const events=evidence?.events?.get(token)||[];
 const claims=evidence?.claims?.get(token)||[];
 const recipientReceipts=evidence?.recipientReceipts?.get(token)||[];
 const stages={produced:'UNKNOWN',sent:'UNKNOWN',received:'UNKNOWN',processed:'UNKNOWN'};
 const conflictCodes=[];
 const expectedTaskId=row?.task_id||envelope?.task_id||task?.task_id||null;
 const buildInvocation=evidence?.buildInvocation||null;
 const buildClickStatuses=new Set(['BUILD_CLICK_SUBMITTED','BUILD_CLICK_UNCERTAIN_NO_RETRY']);
 const buildInvocationIdentityOk=buildInvocation?.task_token===token&&
  (!expectedTaskId||buildInvocation.task_id===expectedTaskId)&&buildInvocation.no_retry===true&&
  typeof buildInvocation.conversation_id==='string';
 const expectedPhase=buildInvocation
  ?(buildInvocationIdentityOk&&buildClickStatuses.has(buildInvocation.status)?'BuildComplete':null)
  :(task?.mode==='Plan'?'PlanReady':null);
 if(buildInvocation&&buildInvocation.task_token===token&&!buildInvocationIdentityOk)
  conflictCodes.push('BUILD_INVOCATION_IDENTITY_MISMATCH');
 const eventIds=new Map(),dedupeKeys=new Map();
 for(const event of events){
  if(typeof event.event_id==='string'&&event.event_id){
   const key=event.event_type+'|'+event.event_id;
   eventIds.set(key,(eventIds.get(key)||0)+1);
  }
  if(typeof event.dedupe_key==='string'&&event.dedupe_key){
   const key=event.event_type+'|'+event.dedupe_key;
   dedupeKeys.set(key,(dedupeKeys.get(key)||0)+1);
  }
 }
 const duplicateEventIds=[...eventIds].filter(([,count])=>count>1).map(([key])=>key);
 const duplicateDedupeKeys=[...dedupeKeys].filter(([,count])=>count>1).map(([key])=>key);
 const phaseClaims=new Map();
 for(const claim of claims){
  const phase=claim.phase||'UNKNOWN';
  phaseClaims.set(phase,(phaseClaims.get(phase)||0)+1);
 }
 const duplicateClaims=[...phaseClaims].filter(([,count])=>count>1).map(([phase])=>phase);
 if(duplicateEventIds.length){conflictCodes.push('DUPLICATE_EVENT_ID');stages.produced='CONFLICT'}
 if(duplicateDedupeKeys.length){conflictCodes.push('DUPLICATE_EVENT_DEDUPE_KEY');stages.produced='CONFLICT'}
 const duplicateEvents=duplicateEventIds.length>0||duplicateDedupeKeys.length>0;
 if(duplicateEvents)conflictCodes.push('DUPLICATE_EVENT_EVIDENCE');
 if(duplicateClaims.length){conflictCodes.push('DUPLICATE_WAKE_CLAIM');stages.received='CONFLICT'}
 const phaseMatches=record=>!!expectedPhase&&record.phase===expectedPhase;
 const terminalEvent=expectedPhase==='BuildComplete'?events.find(e=>e.event_type==='TASK_CONTROLLER_READY'&&
  (!expectedTaskId||!e.task_id||e.task_id===expectedTaskId)&&
  e.conversation_id===buildInvocation.conversation_id):null;
 const claimEvent=expectedPhase?claims.find(c=>phaseMatches(c)&&c.event_hook_name==='afterAgentResponse'&&
  c.event_conversation_id===c.conversation_id&&c.event_generation_id===c.generation_id):null;
 const producedEvent=terminalEvent||claimEvent||null;
 if(producedEvent&&stages.produced!=='CONFLICT')stages.produced='CONFIRMED';
 const senderClaim=claims.find(c=>phaseMatches(c)&&c.status==='WAKE_CONFIRMED'&&
  c.receiver_status==='UIA_WAKE_CONFIRMED'&&c.receiver_ok===true&&c.receiver_exit_code===0&&
  producedEvent&&c.conversation_id===producedEvent.conversation_id&&
  c.generation_id===producedEvent.generation_id);
 const matchingRecipient=recipientReceipts.find(r=>phaseMatches(r)&&
  r.status==='RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN'&&r.no_retry===true&&
  (!expectedTaskId||r.task_id===expectedTaskId)&&producedEvent&&
  r.conversation_id===producedEvent.conversation_id&&r.generation_id===producedEvent.generation_id&&
  r.codex_thread_id&&(!task?.workspace||samePath(r.workspace,task.workspace)));
 const sentEvent=terminalEvent?.outbox==='events/sent';
 if(sentEvent||senderClaim||matchingRecipient)stages.sent='CONFIRMED';
 const confirmedClaim=claims.find(c=>phaseMatches(c)&&c.status==='WAKE_CONFIRMED'&&
  c.receiver_status==='UIA_WAKE_CONFIRMED'&&c.receiver_ok===true&&c.receiver_exit_code===0&&
  producedEvent&&c.conversation_id===producedEvent.conversation_id&&
  c.generation_id===producedEvent.generation_id);
 const uncertainClaim=claims.find(c=>phaseMatches(c)&&c.status==='SEND_UNCERTAIN_NO_RETRY');
 const confirmedRecipient=matchingRecipient;
 const observedConfirmedClaim=claims.find(c=>c.status==='WAKE_CONFIRMED'&&
  c.receiver_status==='UIA_WAKE_CONFIRMED');
 const observedUncertainClaim=claims.find(c=>c.status==='SEND_UNCERTAIN_NO_RETRY');
 const observedRecipient=recipientReceipts.find(r=>
  r.status==='RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN');
 if(stages.received!=='CONFLICT'&&confirmedRecipient)stages.received='CONFIRMED';
 if(collection?.task_token!==undefined&&collection.task_token!==token){
  conflictCodes.push('COLLECTION_TOKEN_IDENTITY_MISMATCH');stages.processed='CONFLICT';
 }else if(collection?.task_id&&expectedTaskId&&collection.task_id!==expectedTaskId){
  conflictCodes.push('COLLECTION_TASK_IDENTITY_MISMATCH');stages.processed='CONFLICT';
 }
 const reviewIdentityOk=review?.task_token===token&&(!expectedTaskId||review.task_id===expectedTaskId)&&
  typeof collectionSha==='string'&&review.collection_sha256===collectionSha&&
  typeof review.decision==='string'&&review.decision.length>0;
 if(reviewIdentityOk&&stages.processed!=='CONFLICT')stages.processed='CONFIRMED';
 const firstMissingStage=HANDOFF_STAGES.find(s=>stages[s]!=='CONFIRMED')||null;
 let lastCertainStage=null;
 for(const stageName of HANDOFF_STAGES){if(stages[stageName]!=='CONFIRMED')break;lastCertainStage=stageName;}
 const senderClaimForDisplay=senderClaim||uncertainClaim;
 const sender={known:!!producedEvent,task_id:expectedTaskId,
  event_type:producedEvent?.event_type||producedEvent?.event_hook_name||null,
  event_id:producedEvent?.event_id||null,outbox:producedEvent?.outbox||null,
  conversation_id:producedEvent?.conversation_id||producedEvent?.event_conversation_id||null,
  generation_id:producedEvent?.generation_id||producedEvent?.event_generation_id||null,
  send_method:senderClaimForDisplay?.receiver_send_method||null,
  focus_changed:senderClaimForDisplay?senderClaimForDisplay.receiver_focus_was_changed:null};
 const taskDispatch={known:!!(receipt||journal),mode:receipt?.verified_mode||receipt?.requested_mode||null,
  model:receipt?.model_label||null,transport:receipt?.transport_journal?'CURSOR_FOCUS_FREE_EXPERIMENT':null,
  submission_proof:receipt?.submission_proof||null,focus_changed:journal?.focus_changed??null};
 const build={known:!!buildInvocation,status:buildInvocation?.status||null,
  model:buildInvocation?.model||null,conversation_id:buildInvocation?.conversation_id||null};
 const receiverSource=confirmedClaim||uncertainClaim||observedConfirmedClaim||observedUncertainClaim||null,
  recipient=confirmedRecipient||observedRecipient||null;
 const failureDetails=receiverSource?.failure_details||null;
 const receiverStages=Array.isArray(receiverSource?.receiver_stages)?receiverSource.receiver_stages:[];
 const wakeAttempt={known:!!receiverSource,status:receiverSource?.status||null,
  receiver_status:receiverSource?.receiver_status||null,
  exit_code:Number.isInteger(receiverSource?.receiver_exit_code)?receiverSource.receiver_exit_code:null,
  send_attempted:typeof receiverSource?.receiver_send_attempted==='boolean'?receiverSource.receiver_send_attempted:null,
  last_stage:receiverStages.at(-1)||null,
  no_retry:receiverSource?.no_retry===true,
  failure_details_available:!!failureDetails,
  error_code:failureDetails?.error_code||null,
  captured_at:failureDetails?.captured_at||null,
  stderr_excerpt_available:failureDetails?.stderr_excerpt_available===true,
  stderr_truncated:failureDetails?.text_truncated===true,
  claim_path:receiverSource?.path||null};
 const receiver={
  known:!!(receiverSource||recipient),
  codex_thread_id:receiverSource?.codex_thread_id||recipient?.codex_thread_id||null,
  codex_thread_title:receiverSource?.codex_thread_title||null,
  conversation_id:receiverSource?.conversation_id||recipient?.conversation_id||null,
  generation_id:receiverSource?.generation_id||recipient?.generation_id||null,
  phase:receiverSource?.phase||recipient?.phase||null,
  turn_id:recipient?.turn_id||null,
  user_message_id:recipient?.user_message_id||null,
  sender_attribution:recipient?.sender_attribution||null
 };
 let retryDisposition='NO_ACTION_REQUIRED';
 if(conflictCodes.length)retryDisposition='HOLD_NO_RETRY';
 else if(HANDOFF_STAGES.some(s=>stages[s]!=='CONFIRMED')||state?.state!=='CONTROLLER_READY')
  retryDisposition='NO_RETRY_RECONCILE_ONLY';
 let nextSafeAction;
 if(conflictCodes.length)nextSafeAction=duplicateEvents||duplicateClaims.length>0
  ?'STOP_AND_RECONCILE_DUPLICATE_EVIDENCE':'STOP_AND_RECONCILE_CONFLICTING_EVIDENCE';
 else if(stages.processed==='CONFIRMED')nextSafeAction='INDEPENDENT_REVIEW';
 else if(firstMissingStage==='processed')nextSafeAction='INDEPENDENT_REVIEW';
 else if(firstMissingStage==='received')nextSafeAction='VERIFY_TARGET_THREAD_READONLY_NO_REPLAY';
 else if(firstMissingStage==='sent')nextSafeAction='VERIFY_EVENT_OUTBOX_DELIVERY_NO_REPLAY';
 else if(firstMissingStage==='produced'&&expectedPhase)nextSafeAction='VERIFY_EXPECTED_PHASE_NO_REPLAY';
 else if(buildInvocation&&!expectedPhase)nextSafeAction='VERIFY_BUILD_CLICK_STATE_NO_REPLAY';
 else if(stages.received==='CONFIRMED')nextSafeAction='WAIT_FOR_HANDOFF_THEN_COLLECT_NO_REPLAY';
 else if(stages.produced!=='CONFIRMED')nextSafeAction='VERIFY_ENVELOPE_AND_RECEIPT_BEFORE_ANY_SEND';
 else if(stages.sent!=='CONFIRMED')nextSafeAction='INSPECT_JOURNAL_AND_RECEIPT_NO_REPLAY';
 else if(state&&terminal.has(state.state)&&state.state!=='CONTROLLER_READY')
  nextSafeAction='INSPECT_TERMINAL_EVIDENCE_NO_REPLAY';
 else nextSafeAction='VERIFY_TARGET_THREAD_READONLY_NO_REPLAY';
 return {stages,last_certain_stage:lastCertainStage,first_missing_stage:firstMissingStage,
  sender,task_dispatch:taskDispatch,build_invocation:build,receiver,wake_attempt:wakeAttempt,
  retry_disposition:retryDisposition,next_safe_action:nextSafeAction,
  expected_phase:expectedPhase,received_phase:confirmedClaim?.phase||confirmedRecipient?.phase||null,
  duplicate_evidence:duplicateEvents||duplicateClaims.length>0,conflict_codes:conflictCodes,
  sources:{receipt:receipt?'dispatches':null,journal:journal?'state/cursor-focus-free':null,
   claims:claims.map(c=>c.path),events:events.map(e=>e.path),
   recipient_receipts:recipientReceipts.map(r=>r.path)}};
}
function inspectToken(root,batch,token,indexes=null){
 if(!TOKEN.test(token))throw Error('INVALID_TOKEN');
 let row=null,rowTokenError=null;
 try{row=batch?.tasks?.find(t=>rowToken(t)===token)||null}
 catch(error){rowTokenError=String(error.message||error)}
 const batchStatus=batch?.status||null,batchId=batch?.batch_id||null;
 const paths={
  envelope:file(root,'envelopes',token),task:file(root,'tasks',token),
  state:file(root,'state',token),journal:file(root,'state/cursor-focus-free',token),
  receipt:file(root,'dispatches',token),collection:file(root,'collections',token),
  review:file(root,'reviews',token)
 };
 const objects=Object.fromEntries(Object.entries(paths).map(([k,v])=>[k,read(v)]));
 const evidence=Object.fromEntries(Object.entries(paths).map(([k,v])=>[k,fs.existsSync(v)]));
 const memberships=findCanonicalMembership(root,token);
 const collectionSha=hash(paths.collection);
 const handoffEvidence={...(indexes||handoffIndexes(root)),envelopeSha256:hash(paths.envelope),
  buildInvocation:read(file(root,'state/cursor-build-invocations',token))};
 const diagnosis=evaluate({...objects,root,row,batchStatus,token,collectionSha,
  collectionFile:paths.collection,reviewFile:paths.review,
  canonicalMembershipCount:memberships.length,
  membershipBatchId:memberships.length===1?memberships[0].batch_id:null,
  batchId,rowTokenError,handoffEvidence});
 return {task_token:token,task_id:row?.task_id||objects.envelope?.task_id||objects.task?.task_id||null,
  batch_resolution:row?.resolution||null,legacy_result:row?.result||null,
  legacy_token:!!(row&&!Object.prototype.hasOwnProperty.call(row,'task_token')&&
    Object.prototype.hasOwnProperty.call(row,'token')),
  batch_status:batchStatus,state:objects.state?.state||null,
  journal_state:objects.journal?.state||null,receipt_status:objects.receipt?.status||null,
  review_decision:objects.review?.decision||null,envelope_sha256:hash(paths.envelope),
  collection_sha256:collectionSha,evidence,...diagnosis};
}
function inspectBatch(root,id){
 if(!BATCH.test(id))throw Error('INVALID_BATCH_ID');
 const batch=read(file(root,'batch-ledgers',id));
 if(!batch)throw Error('BATCH_NOT_FOUND');
 if(batch.batch_id!==id||!Array.isArray(batch.tasks))throw Error('BATCH_TASKS_INVALID');
 const seen=new Set(),rows=[],indexes=handoffIndexes(root);
 for(const item of batch.tasks){
  let token;
  try{token=rowToken(item)}catch(error){throw Error('INVALID_BATCH_TASK_TOKEN_IDENTITY:'+String(error.message||error))}
  if(!TOKEN.test(token||''))throw Error('INVALID_BATCH_TASK_TOKEN');
  if(seen.has(token))throw Error('DUPLICATE_BATCH_TASK_TOKEN');
  seen.add(token);rows.push(inspectToken(root,batch,token,indexes));
 }
 let closureDigestValid=null;
 if(batch.status==='CLOSED'&&Array.isArray(batch.closure_snapshot)&&batch.closure_digest){
  const actual=crypto.createHash('sha256').update(JSON.stringify(batch.closure_snapshot)).digest('hex').toUpperCase();
  closureDigestValid=actual===String(batch.closure_digest).toUpperCase();
 }
 return {ok:true,kind:'BATCH_LIFECYCLE_SNAPSHOT',read_only:true,batch_id:id,
  batch_status:batch.status,total:rows.length,unresolved:rows.filter(x=>!x.batch_resolution).length,
  anomalies:rows.reduce((n,x)=>n+x.findings.length,0),closure_digest_valid:closureDigestValid,rows};
}
function inspectOpen(root=ROOT){
 const batches=[];
 for(const item of canonicalBatchFiles(root)){
  if(item.ledger.status!=='OPEN')continue;
  try{
   const b=inspectBatch(root,item.batch_id);
   const relevant=b.rows.filter(r=>!r.batch_resolution||r.findings.length);
   batches.push({batch_id:item.batch_id,status:'OPEN',total:b.total,unresolved:b.unresolved,
    anomalies:b.anomalies,tasks:relevant.map(r=>({token:r.task_token,resolution:r.batch_resolution,
     state:r.state,stage:r.stage,action:r.action,no_retry:r.no_retry,findings:r.findings}))});
  }catch(error){batches.push({batch_id:item.batch_id,status:'OPEN',error:String(error.message||error),
   manual_reconciliation_required:true})}
 }
 return {ok:true,kind:'OPEN_BATCH_OVERVIEW',read_only:true,
  note:'Preliminary status only. Before dispatch, review, resolution or closure, independently verify canonical sources and source evidence for the chosen token.',
  open_batches:batches.length,unresolved:batches.reduce((n,b)=>n+(b.unresolved||0),0),
  anomalies:batches.reduce((n,b)=>n+(b.anomalies||0),0),batches};
}
function inspectSingle(root,id,token){
 if(!BATCH.test(id)||!TOKEN.test(token))throw Error('INVALID_BATCH_OR_TOKEN');
 const batch=read(file(root,'batch-ledgers',id));
 if(!batch)throw Error('BATCH_NOT_FOUND');
 return {ok:true,kind:'TASK_LIFECYCLE_SNAPSHOT',read_only:true,batch_id:id,...inspectToken(root,batch,token)};
}if(require.main===module){
 try{
  const args=process.argv.slice(2);
  if(args[0]==='overview'&&args.length===1)console.log(JSON.stringify(inspectOpen(ROOT),null,2));
  else if(args[0]==='batch'&&args.length===2)console.log(JSON.stringify(inspectBatch(ROOT,args[1]),null,2));
  else if(args[0]==='task'&&args.length===3)console.log(JSON.stringify(inspectSingle(ROOT,args[1],args[2]),null,2));
  else throw Error('USAGE: node controller-lifecycle-inspect.js overview | batch BATCH_ID | task BATCH_ID TASK_TOKEN');
 }catch(error){console.log(JSON.stringify({ok:false,read_only:true,error:String(error.message||error)}));process.exitCode=1}
}
module.exports={evaluate,inspectToken,inspectBatch,inspectSingle,inspectOpen};
