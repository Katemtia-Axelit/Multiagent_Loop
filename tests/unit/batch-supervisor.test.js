'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),cp=require('node:child_process');
const supervisor=require('../../src/batch/batch-supervisor.js');
const {withLedgerMutationLock,findCanonicalMembership}=require('../../src/core/batch-token-ownership.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'batch-supervisor-cig-'));
for(const dir of ['batch-ledgers','state','collections','reviews','tasks'])fs.mkdirSync(path.join(root,dir),{recursive:true});
const shaFile=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n','utf8')};
const stateFile=token=>path.join(root,'state',token+'.json');
const collectionFile=token=>path.join(root,'collections',token+'.json');
const reviewFile=token=>path.join(root,'reviews',token+'.json');
function addTask(batchId,token,taskId=token,purpose='test purpose'){
 supervisor.add(root,batchId,token,taskId,purpose,null);
}
function writeState(token,state,detail={}){
 write(stateFile(token),{schema_version:1,task_token:token,state,detail});
}
function attachCollection(batchId,token,taskId,decision='ACCEPTED',{marker=true}={}){
 const cpPath=collectionFile(token);
 const collection={schema_version:1,task_token:token,collection_commit_transaction_id:'TX_'+token,
  envelope:{task_id:taskId},identity:{conversation_id:'test-conversation',generation_id:'test-generation'}};
 write(cpPath,collection);
 const collectionSha=shaFile(cpPath);
 const state={schema_version:1,task_token:token,state:'CONTROLLER_READY',collection_sha256:collectionSha};
 if(marker)state.collection_commit={status:'COMMITTED',transaction_id:'TX_'+token,
  task_token:token,task_id:taskId,batch_id:batchId,
  collection_path:path.relative(root,cpPath).split(path.sep).join('/'),
  collection_sha256:collectionSha};
 write(stateFile(token),state);
 write(reviewFile(token),{schema_version:1,task_token:token,task_id:taskId,batch_id:batchId,
  decision,collection_path:cpPath,collection_sha256:collectionSha});
 return {collectionPath:cpPath,collectionSha};
}
function expectError(fn,pattern){
 assert.throws(fn,error=>String(error.message||error).includes(pattern),
  'expected error containing '+pattern);
}
const childCode=[
 "const s=require('../../src/batch/batch-supervisor.js');",
 "const [operation,root,batch,token,task,purpose,resolution,note]=process.argv.slice(1);",
 "try{let out;",
 "if(operation==='add')out=s.add(root,batch,token,task,purpose,null);",
 "else if(operation==='resolve')out=s.resolve(root,batch,token,resolution,note);",
 "else if(operation==='close')out=s.close(root,batch);",
 "else throw Error('BAD_CHILD_OPERATION');",
 "console.log(JSON.stringify({ok:true,idempotent:!!out.idempotent_registration}));",
 "}catch(e){console.log(JSON.stringify({ok:false,error:e.message}));process.exitCode=1;}"
].join('\n');
function spawnOperation(operation,args){
 return new Promise((resolve,reject)=>{
  const child=cp.spawn(process.execPath,['-e',childCode,operation,...args.map(x=>String(x??''))],{
   cwd:__dirname,windowsHide:true,stdio:['ignore','pipe','pipe'],
   env:Object.assign({},process.env,{CONTROLLER_LOOP_ROOT:args[0]})
  });
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);
  child.stderr.on('data',chunk=>stderr+=chunk);
  child.on('error',reject);
  child.on('close',code=>{
   try{resolve({code,result:JSON.parse(stdout||'{}'),stderr})}
   catch(error){reject(new Error('CHILD_OUTPUT_INVALID:'+stderr+stdout))}
  });
 });
}
async function main(){
 const expected=[
  'ACCEPTED','ACCEPTED_FINAL','COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP',
  'REJECTED','REJECTED_FINAL','SUPERSEDED','SUPERSEDED_INVALID_SCOPE',
  'DISPATCH_FAILED','DISPATCH_BLOCKED_INFRASTRUCTURE','CONTROLLER_ABORTED',
  'INVALID_TRANSPORT','INTERRUPTED_UNVERIFIED','DISPATCH_RECEIPT_CONFIRMED',
  'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'
 ];
 assert.equal(supervisor.RESOLUTIONS.size,15);
 assert.deepEqual([...supervisor.RESOLUTIONS].sort(),expected.slice().sort());

 // Every historical resolution remains accepted when its required evidence exists.
 for(const resolution of expected){
  // Receipt-only outcomes are bound to durable task claims, not generic fixtures.
  if(['DISPATCH_RECEIPT_CONFIRMED','RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'].includes(resolution))continue;
  const batch='BATCH_RES_'+resolution,token='TOKEN_RES_'+resolution,taskId='TASK_'+resolution;
  supervisor.open(root,batch,batch);addTask(batch,token,taskId);
  if(['ACCEPTED','ACCEPTED_FINAL','COMPLETED_WITH_FOLLOWUP'].includes(resolution)){
   writeState(token,'CONTROLLER_READY');
   attachCollection(batch,token,taskId,resolution==='COMPLETED_WITH_FOLLOWUP'?'NEEDS_FOLLOWUP':'ACCEPTED');
  }else{
   const state=resolution==='DISPATCH_FAILED'||resolution==='DISPATCH_BLOCKED_INFRASTRUCTURE'
    ?'DISPATCH_FAILED':resolution==='INVALID_TRANSPORT'?'TOKEN_MISMATCH':
     resolution==='INTERRUPTED_UNVERIFIED'?'TIMEOUT':'NO_HANDOFF';
   const detail=resolution==='DISPATCH_FAILED'?{reason:'SUBMISSION_FAILURE'}:
    resolution==='DISPATCH_BLOCKED_INFRASTRUCTURE'?{code:'UI_LOCK_BLOCKED'}:{reason:'controller disposition evidence'};
   writeState(token,state,detail);
  }
  const note=resolution==='SUPERSEDED_INVALID_SCOPE'?'invalid scope: task outside authorized scope':'verified Controller disposition';
  const out=supervisor.resolve(root,batch,token,resolution,note);
  assert.equal(out.tasks[0].resolution,resolution);
  assert.equal(supervisor.check(root,batch).batch.tasks[0].resolution,resolution,
   'resolved status must be persisted to the canonical ledger');
 }
 // Acceptance cannot be fabricated without a Collection and current Review.
 {
  const batch='BATCH_NO_COLLECTION_ACCEPT',token='TOKEN_NO_COLLECTION_ACCEPT';
  supervisor.open(root,batch,batch);addTask(batch,token);writeState(token,'NO_HANDOFF');
  expectError(()=>supervisor.resolve(root,batch,token,'ACCEPTED','looks done'),
   'COLLECTION_AND_REVIEW_REQUIRED_FOR_ACCEPTANCE');
 }
 // Invalid/unknown resolutions and insufficient evidence fail closed.
 {
  const batch='BATCH_BAD_RESOLUTION',token='TOKEN_BAD_RESOLUTION';
  supervisor.open(root,batch,batch);addTask(batch,token);writeState(token,'NO_HANDOFF');
  expectError(()=>supervisor.resolve(root,batch,token,'ACCEPT','note'),'INVALID_RESOLUTION');
  expectError(()=>supervisor.resolve(root,batch,token,'DISPATCH_FAILED','no evidence'),
   'DISPATCH_FAILED_REQUIRES_FAILURE_EVIDENCE');
  writeState(token,'CONTROLLER_READY');
  expectError(()=>supervisor.resolve(root,batch,token,'REJECTED','running task'),
   'REJECTED_REQUIRES_NO_HANDOFF_OR_FAILURE_EVIDENCE');
  expectError(()=>supervisor.resolve(root,batch,token,'SUPERSEDED_INVALID_SCOPE','not authorized'),
   'INVALID_SCOPE_DISPOSITION_NOTE_REQUIRED');
 }
 // A Controller-decision task cannot be closed as interrupted without the
 // complete no-retry, pre-submit evidence consumed by the Runner settlement path.
 {
  const batch='BATCH_INTERRUPTED_CONTROLLER_DECISION',token='TOKEN_INTERRUPTED_CONTROLLER_DECISION';
  supervisor.open(root,batch,batch);addTask(batch,token);writeState(token,'NEEDS_CONTROLLER_DECISION',{reason:'PAUSED_NO_RETRY'});
  expectError(()=>supervisor.resolve(root,batch,token,'REJECTED','not a terminal worker result'),
   'TASK_NOT_TERMINAL:NEEDS_CONTROLLER_DECISION');
  expectError(()=>supervisor.resolve(root,batch,token,'INTERRUPTED_UNVERIFIED',
   'No durable process-exit or pre-submit proof.'),'TASK_NOT_TERMINAL:NEEDS_CONTROLLER_DECISION');
  assert.equal(supervisor.check(root,batch).closable,false);
 }
 // Review SHA is revalidated at settlement; stale Review cannot settle a changed Collection.
 {
  const batch='BATCH_STALE_REVIEW',token='TOKEN_STALE_REVIEW',taskId='TASK_STALE_REVIEW';
  supervisor.open(root,batch,batch);addTask(batch,token,taskId);
  const c=attachCollection(batch,token,taskId,'ACCEPTED',{marker:false});
  fs.appendFileSync(c.collectionPath,' ');
  expectError(()=>supervisor.resolve(root,batch,token,'ACCEPTED','accepted'),'REVIEW_COLLECTION_SHA_MISMATCH');
  assert.equal(supervisor.check(root,batch).batch.tasks[0].resolution,null);
 }
 // A PREPARED Collection is not terminal and cannot be resolved or closed.
 {
  const batch='BATCH_PREPARED',token='TOKEN_PREPARED';
  supervisor.open(root,batch,batch);addTask(batch,token);
  writeState(token,'HANDOFF_FOUND',{});
  const st=JSON.parse(fs.readFileSync(stateFile(token),'utf8'));
  st.collection_commit={status:'PREPARED',task_token:token,batch_id:batch,task_id:token};
  write(stateFile(token),st);
  expectError(()=>supervisor.resolve(root,batch,token,'NEEDS_FOLLOWUP','await commit'),'TASK_NOT_TERMINAL');
  const closed=supervisor.close(root,batch);
  assert.equal(closed.batch.status,'OPEN');
  assert.equal(closed.closable,false);
 }
 // COMMITTED marker fingerprint must match the actual Collection transaction.
 {
  const batch='BATCH_MARKER_MISMATCH',token='TOKEN_MARKER_MISMATCH',taskId='TASK_MARKER_MISMATCH';
  supervisor.open(root,batch,batch);addTask(batch,token,taskId);
  attachCollection(batch,token,taskId,'ACCEPTED');
  const state=JSON.parse(fs.readFileSync(stateFile(token),'utf8'));
  state.collection_commit.transaction_id='WRONG_TX';
  write(stateFile(token),state);
  expectError(()=>supervisor.resolve(root,batch,token,'ACCEPTED','accepted'),'COLLECTION_COMMIT_MISMATCH');
 }
 // Resolution is write-once; idempotent same-value requests preserve the original note.
 {
  const batch='BATCH_IDEMPOTENT',token='TOKEN_IDEMPOTENT';
  supervisor.open(root,batch,batch);addTask(batch,token);writeState(token,'NO_HANDOFF');
  supervisor.resolve(root,batch,token,'REJECTED','original evidence note');
  const again=supervisor.resolve(root,batch,token,'REJECTED','different retry note');
  assert.equal(again.idempotent_resolution,true);
  assert.equal(again.tasks[0].resolution_note,'original evidence note');
  expectError(()=>supervisor.resolve(root,batch,token,'NEEDS_FOLLOWUP','conflicting decision'),
   'TASK_RESOLUTION_CONFLICT_NO_OVERWRITE');
 }
 // Closure snapshots every row's current settlement evidence and has a verifiable digest.
 {
  const batch='BATCH_CLOSE_DIGEST';
  supervisor.open(root,batch,batch);
  for(let i=1;i<=2;i++){
   const token='TOKEN_CLOSE_'+i;
   addTask(batch,token);writeState(token,'NO_HANDOFF');
   supervisor.resolve(root,batch,token,'REJECTED','no Handoff after verified search');
  }
  const closed=supervisor.close(root,batch);
  assert.equal(closed.batch.status,'CLOSED');
  assert.equal(closed.batch.closure_snapshot.length,2);
  const digest=crypto.createHash('sha256').update(JSON.stringify(closed.batch.closure_snapshot)).digest('hex').toUpperCase();
  assert.equal(closed.batch.closure_digest,digest);
  const again=supervisor.close(root,batch);
  assert.equal(again.batch.closure_digest,digest);
  expectError(()=>supervisor.add(root,batch,'TOKEN_AFTER_CLOSE','TASK_AFTER_CLOSE','late'),'BATCH_CLOSED');
 }

 // Cross-process same Token / different Batch: exactly one canonical owner wins.
 {
  const a='BATCH_RACE_A',b='BATCH_RACE_B',token='TOKEN_RACE_GLOBAL';
  supervisor.open(root,a,a);supervisor.open(root,b,b);
  const results=await Promise.all([
   spawnOperation('add',[root,a,token,'TASK_RACE_A','race-purpose']),
   spawnOperation('add',[root,b,token,'TASK_RACE_B','race-purpose'])
  ]);
  const winners=results.filter(x=>x.result.ok);
  assert.equal(winners.length,1,JSON.stringify(results));
  const loserIndex=results.findIndex(x=>!x.result.ok);
  const loser=results[loserIndex];
  const losingBatch=loserIndex===0?a:b;
  if(String(loser.result.error).includes('BATCH_LEDGER_LOCK_BUSY')){
   expectError(()=>supervisor.add(root,losingBatch,token,
    losingBatch===a?'TASK_RACE_A':'TASK_RACE_B','race-purpose'),'TASK_TOKEN_GLOBAL_COLLISION');
  }else assert.match(loser.result.error,/TASK_TOKEN_GLOBAL_COLLISION/);
  const owner=findCanonicalMembership(root,token);
  assert.equal(owner.length,1);
  assert.equal(owner[0].batch_id,results[0].result.ok?a:b);
 }
 // Cross-process different Tokens / same Batch: retries after lock contention preserve both rows.
 {
  const batch='BATCH_RACE_SAME';
  supervisor.open(root,batch,batch);
  const tokens=['TOKEN_RACE_SAME_A','TOKEN_RACE_SAME_B'];
  const results=await Promise.all(tokens.map((token,i)=>
   spawnOperation('add',[root,batch,token,'TASK_'+i,'same-batch-race'])));
  for(let i=0;i<results.length;i++){
   if(!results[i].result.ok&&String(results[i].result.error).includes('BATCH_LEDGER_LOCK_BUSY')){
    const retry=await spawnOperation('add',[root,batch,tokens[i],'TASK_'+i,'same-batch-race']);
    assert.equal(retry.result.ok,true,JSON.stringify(retry));
   }else assert.equal(results[i].result.ok,true,JSON.stringify(results[i]));
  }
  const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers',batch+'.json'),'utf8'));
  assert.deepEqual(ledger.tasks.map(x=>x.task_token).sort(),tokens.slice().sort());
  assert.deepEqual(ledger.tasks.map(x=>x.sequence),[1,2]);
 }
 // Add, Resolve and Close in another process cannot pass a lock held by the Controller.
 {
  const batch='BATCH_RACE_SETTLEMENT',token='TOKEN_RACE_SETTLEMENT';
  supervisor.open(root,batch,batch);addTask(batch,token);writeState(token,'NO_HANDOFF');
  withLedgerMutationLock(root,{operation:'TEST_COLLECTOR_HOLD',task_token:token,batch_id:batch},()=>{
   const env=Object.assign({},process.env,{CONTROLLER_LOOP_ROOT:root});
   const addResult=cp.spawnSync(process.execPath,['-e',childCode,'add',root,batch,'TOKEN_RACE_NEW','TASK_RACE_NEW','race'],{cwd:__dirname,encoding:'utf8',env});
   const resolveResult=cp.spawnSync(process.execPath,['-e',childCode,'resolve',root,batch,token,'','','REJECTED','blocked'],{cwd:__dirname,encoding:'utf8',env});
   const closeResult=cp.spawnSync(process.execPath,['-e',childCode,'close',root,batch,'','','',''],{cwd:__dirname,encoding:'utf8',env});
   for(const result of [addResult,resolveResult,closeResult]){
    const parsed=JSON.parse(result.stdout||'{}');
    assert.equal(parsed.ok,false,JSON.stringify(parsed));
    assert.match(parsed.error,/BATCH_LEDGER_LOCK_BUSY/);
   }
  });
  const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers',batch+'.json'),'utf8'));
  assert.equal(ledger.status,'OPEN');
  assert.equal(ledger.tasks.length,1);
  assert.equal(ledger.tasks[0].resolution,null);
 }
 console.log(JSON.stringify({ok:true,tests:[
  'all 13 historical resolution values accepted with matching evidence',
  'acceptance requires Collection plus current Review',
  'unknown and unsupported terminal dispositions fail closed',
  'stale Review SHA blocks settlement',
  'PREPARED Collection blocks resolution and closure',
  'COMMITTED Collection fingerprint is revalidated',
  'resolution is write-once and same-value retry is idempotent',
  'closure snapshot and digest are verifiable',
  'cross-process same-token/different-Batch race has one canonical owner',
  'cross-process different-token/same-Batch race preserves both rows',
  'Add/Resolve/Close serialize against a held lifecycle lock'
 ]},null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1})
.finally(()=>fs.rmSync(root,{recursive:true,force:true}));
