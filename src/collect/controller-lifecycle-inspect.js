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
const hash=p=>fs.existsSync(p)?crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase():null;
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();

function evaluate({root=null,row=null,envelope=null,task=null,state=null,journal=null,receipt=null,
  collection=null,review=null,batchStatus=null,token,collectionSha=null,collectionFile=null,
  reviewFile=null,canonicalMembershipCount=null,membershipBatchId=null,batchId=null,rowTokenError=null}){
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
 return {stage,action,no_retry,findings};
}
function inspectToken(root,batch,token){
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
 const diagnosis=evaluate({...objects,root,row,batchStatus,token,collectionSha,
  collectionFile:paths.collection,reviewFile:paths.review,
  canonicalMembershipCount:memberships.length,
  membershipBatchId:memberships.length===1?memberships[0].batch_id:null,
  batchId,rowTokenError});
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
 const seen=new Set(),rows=[];
 for(const item of batch.tasks){
  let token;
  try{token=rowToken(item)}catch(error){throw Error('INVALID_BATCH_TASK_TOKEN_IDENTITY:'+String(error.message||error))}
  if(!TOKEN.test(token||''))throw Error('INVALID_BATCH_TASK_TOKEN');
  if(seen.has(token))throw Error('DUPLICATE_BATCH_TASK_TOKEN');
  seen.add(token);rows.push(inspectToken(root,batch,token));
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
}
if(require.main===module){
 try{
  const args=process.argv.slice(2);
  if(args[0]==='overview'&&args.length===1)console.log(JSON.stringify(inspectOpen(ROOT),null,2));
  else if(args[0]==='batch'&&args.length===2)console.log(JSON.stringify(inspectBatch(ROOT,args[1]),null,2));
  else if(args[0]==='task'&&args.length===3)console.log(JSON.stringify(inspectSingle(ROOT,args[1],args[2]),null,2));
  else throw Error('USAGE: node controller-lifecycle-inspect.js overview | batch BATCH_ID | task BATCH_ID TASK_TOKEN');
 }catch(error){console.log(JSON.stringify({ok:false,read_only:true,error:String(error.message||error)}));process.exitCode=1}
}
module.exports={evaluate,inspectToken,inspectBatch,inspectSingle,inspectOpen};
