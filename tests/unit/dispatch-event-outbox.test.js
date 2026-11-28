'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {actionability}=require('../../src/transport/focus-free-bridge.js');
const {messageFor}=require('../../src/transport/focus-free-transport.js');
const shaFile=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-event-outbox-'));
try{
 const token='TEST_DISPATCH_EVENT_20261115',batchId='TEST_BATCH_DISPATCH_EVENT_20261115';
 for(const d of ['state','tasks','dispatches','batch-ledgers','events','events/inflight','events/sent','events/stale','events/failed'])
  fs.mkdirSync(path.join(root,d),{recursive:true});
 const task={task_token:token,task_id:'TEST-DISPATCH-EVENT',mode:'Agent',batch_id:batchId};
 fs.writeFileSync(path.join(root,'tasks',token+'.json'),JSON.stringify(task,null,2));
 fs.writeFileSync(path.join(root,'state',token+'.json'),JSON.stringify({task_token:token,state:'CONTROLLER_READY'}));
 const taskFile=path.join(root,'tasks',token+'.json');
 const receipt={schema_version:1,task_token:token,task_id:task.task_id,status:'SUBMITTED',
  envelope_sha256:shaFile(taskFile),requested_mode:'Agent',verified_mode:'Agent',recovered_after_timeout:true,
  submission_proof:'CURSOR_FINAL_RESPONSE_AND_HANDOFF_RECOVERED'};
 const receiptFile=path.join(root,'dispatches',token+'.json');
 fs.writeFileSync(receiptFile,JSON.stringify(receipt,null,2));
 const digest=shaFile(receiptFile);
 const ledger={batch_id:batchId,status:'OPEN',tasks:[{task_token:token,task_id:task.task_id,resolution:null}]};
 fs.writeFileSync(path.join(root,'batch-ledgers',batchId+'.json'),JSON.stringify(ledger,null,2));
 const event={event_type:'TASK_DISPATCHED',event_id:'00_TEST_DISPATCHED',task_token:token,batch_id:batchId,
  detail:{dispatch_receipt:receiptFile,dispatch_receipt_sha256:digest,dedupe_key:digest,
   recovered_after_timeout:true,submission_proof:receipt.submission_proof}};
 assert.strictEqual(actionability(event,root).code,'ACTIONABLE');
 const message=messageFor(event,path.join(root,'events','00_TEST_DISPATCHED.json'));
 assert(message.includes('DISPATCH_RECEIPT: '+receiptFile));
 assert(message.includes('RECOVERED_AFTER_TIMEOUT: true'));
 assert(message.includes(receipt.submission_proof));
 const ready={...event,event_type:'TASK_CONTROLLER_READY',event_id:'01_TEST_READY',
  detail:{dispatch_receipt:receiptFile,dispatch_receipt_sha256:digest,
   dispatch_receipt_recovered:true,dispatch_submission_proof:receipt.submission_proof,
   collection:path.join(root,'collections',token+'.json'),
   collection_sha256:'B'.repeat(64)}};
 const readyMessage=messageFor(ready,path.join(root,'events','01_TEST_READY.json'));
 assert(readyMessage.includes('COLLECTION: '+ready.detail.collection));
 assert(readyMessage.includes('DISPATCH_RECEIPT_RECOVERED_AFTER_TIMEOUT: true'));
 assert.strictEqual(actionability(ready,root).code,'ACTIONABLE');
 const badReady={...ready,detail:{...ready.detail,dispatch_receipt_sha256:'0'.repeat(64)}};
 assert.strictEqual(actionability(badReady,root).code,'STALE','ready event must validate its receipt reference/hash');
 const badEnvelope={...receipt,envelope_sha256:'0'.repeat(64)};
 fs.writeFileSync(receiptFile,JSON.stringify(badEnvelope,null,2));
 const badEnvelopeHash=shaFile(receiptFile);
 const badEnvelopeEvent={...event,detail:{...event.detail,dispatch_receipt_sha256:badEnvelopeHash,dedupe_key:badEnvelopeHash}};
 assert.strictEqual(actionability(badEnvelopeEvent,root).code,'STALE','receipt must bind to the exact task envelope hash');
 fs.writeFileSync(receiptFile,JSON.stringify(receipt,null,2));
 const tampered={...event,detail:{...event.detail,dispatch_receipt_sha256:'0'.repeat(64)}};
 assert.strictEqual(actionability(tampered,root).code,'STALE');
 const collectionFile=path.join(root,'collections',token+'.json');fs.mkdirSync(path.dirname(collectionFile),{recursive:true});
 fs.writeFileSync(collectionFile,JSON.stringify({fixture:true}));
 const collectionSha=shaFile(collectionFile);
 fs.mkdirSync(path.join(root,'reviews'),{recursive:true});
 fs.writeFileSync(path.join(root,'reviews',token+'.json'),JSON.stringify({collection_sha256:collectionSha,decision:'NEEDS_FOLLOWUP'}));
 assert.strictEqual(actionability(event,root).code,'STALE','a current Review suppresses redundant dispatch receipt events');
 fs.unlinkSync(path.join(root,'reviews',token+'.json'));
 ledger.tasks[0].resolution={decision:'ACCEPTED'};
 fs.writeFileSync(path.join(root,'batch-ledgers',batchId+'.json'),JSON.stringify(ledger,null,2));
 assert.strictEqual(actionability(event,root).code,'STALE');
 console.log(JSON.stringify({ok:true,tests:[
  'dispatch event accepted while task is still in-flight or controller-ready',
  'receipt path/hash/recovery marker delivered in event message',
  'ready message carries both dispatch receipt and Collection references',
  'ready event receipt path/hash/proof validated by consumer',
  'receipt hash mismatch rejected',
  'settled Batch suppresses stale dispatch notification'
 ]},null,2));
}finally{fs.rmSync(root,{recursive:true,force:true})}
