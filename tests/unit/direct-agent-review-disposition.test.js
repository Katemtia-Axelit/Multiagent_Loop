'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {directAgentReviewDisposition}=require('../../src/dispatch/controller-dispatch-task');
test('direct Agent release preserves the reviewed outcome and rejects mismatched closure',()=>{
  assert.equal(directAgentReviewDisposition('ACCEPTED','ACCEPTED'),true);
  assert.equal(directAgentReviewDisposition('ACCEPTED','ACCEPTED_FINAL'),true);
  assert.equal(directAgentReviewDisposition('NEEDS_FOLLOWUP','COMPLETED_WITH_FOLLOWUP'),true);
  assert.equal(directAgentReviewDisposition('NEEDS_FOLLOWUP','NEEDS_FOLLOWUP'),true);
  for(const [decision,resolution] of [['ACCEPTED','NEEDS_FOLLOWUP'],['REJECTED','ACCEPTED_FINAL'],['REJECTED','NEEDS_FOLLOWUP'],['ACCEPTED','COMPLETED_WITH_FOLLOWUP'],['NEEDS_FOLLOWUP','ACCEPTED'],['NEEDS_FOLLOWUP',null],['REJECTED','COMPLETED_WITH_FOLLOWUP']])
    assert.equal(directAgentReviewDisposition(decision,resolution),false);
});

test('accepted-final requires the unchanged single-task closure and approving review',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'direct-final-'));
 const token='TEST_DIRECT_FINAL',id='TEST_DIRECT_TASK',batchId=token;
 const write=(f,x)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(x))};
 const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
 try{
  batch.open(root,batchId);batch.add(root,batchId,token,id,'test',null);
  const cp=path.join(root,'collections',token+'.json'),rp=path.join(root,'reviews',token+'.json');
  write(cp,{task_token:token,envelope:{task_id:id},collection_commit_transaction_id:'tx'});
  write(path.join(root,'state',token+'.json'),{task_token:token,state:'CONTROLLER_READY',
   collection_sha256:digest(cp),collection_commit:{status:'COMMITTED',transaction_id:'tx',
    task_token:token,task_id:id,batch_id:batchId,collection_path:path.relative(root,cp),collection_sha256:digest(cp)}});
  write(rp,{task_token:token,task_id:id,batch_id:batchId,decision:'ACCEPTED',collection_path:cp,collection_sha256:digest(cp)});
  batch.resolve(root,batchId,token,'ACCEPTED_FINAL','approved');
  const ledger=batch.close(root,batchId).batch;
  assert.equal(closedDirectAgentBatchMatches(root,ledger),true);
  assert.equal(closedDirectAgentBatchMatches(root,{...ledger,closure_digest:'bad'}),false);
  fs.appendFileSync(rp,' ');
  assert.equal(closedDirectAgentBatchMatches(root,ledger),false);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {closedDirectAgentBatchMatches}=require('../../src/dispatch/controller-dispatch-task');
const batch=require('../../src/batch/batch-supervisor');
test('legacy follow-up closure requires unchanged reviewed evidence',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'direct-followup-'));
 const token='TEST_DIRECT_FOLLOWUP',id='TEST_DIRECT_TASK',batchId=token;
 const write=(f,x)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(x))};
 const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
 try{
  batch.open(root,batchId);batch.add(root,batchId,token,id,'test',null);
  const cp=path.join(root,'collections',token+'.json');
  write(cp,{task_token:token,envelope:{task_id:id},collection_commit_transaction_id:'tx'});
  write(path.join(root,'state',token+'.json'),{task_token:token,state:'CONTROLLER_READY',
   collection_sha256:digest(cp),collection_commit:{status:'COMMITTED',transaction_id:'tx',
    task_token:token,task_id:id,batch_id:batchId,collection_path:path.relative(root,cp),collection_sha256:digest(cp)}});
  const rp=path.join(root,'reviews',token+'.json');
  write(rp,{task_token:token,task_id:id,batch_id:batchId,decision:'NEEDS_FOLLOWUP',collection_path:cp,collection_sha256:digest(cp)});
  batch.resolve(root,batchId,token,'NEEDS_FOLLOWUP','requires correction');
  const ledger=batch.close(root,batchId).batch;
  assert.equal(closedDirectAgentBatchMatches(root,ledger),true);
  assert.equal(closedDirectAgentBatchMatches(root,{...ledger,closure_digest:'bad'}),false);
  fs.appendFileSync(rp,' ');
  assert.equal(closedDirectAgentBatchMatches(root,ledger),false);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
