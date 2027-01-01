'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const {readDomainsConfig,boundNative,receiptEvidence,readAuthorizedDomainSlots,publicSlot}=require('../../src/viz/gui/control-authorized-domains.js');
const {messageIdentityDigest}=require('../../src/dispatcher/message-store.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
function fixture(t) {
  // Windows CI may expose TEMP via an 8.3 alias. Production requires canonical
  // roots, so construct the fixture from the same native real path.
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mal-status-domains-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(parts,value)=>{const f=path.join(dir,...parts);fs.mkdirSync(path.dirname(f),{recursive:true});
    const b=Buffer.from(JSON.stringify(value));fs.writeFileSync(f,b);return sha(b);};
  return {dir,write};
}
test('operator configuration rejects duplicate or nested roots and unknown fields',t=>{
  const {dir,write}=fixture(t), a=path.join(dir,'a'), b=path.join(a,'nested'), primary=path.join(dir,'primary');
  for(const p of [a,b,primary])fs.mkdirSync(p,{recursive:true});
  const d={id:'domain-a',root:a,project_id:'Litorbit',controller_id:'controller-a'};
  write(['config.json'],{schema_version:1,domains:[d,{...d,id:'domain-b',root:b}]});
  assert.throws(()=>readDomainsConfig(path.join(dir,'config.json'),primary),/DOMAIN_DUPLICATE/);
  write(['config.json'],{schema_version:1,domains:[{...d,code_root:'untrusted'}]});
  assert.equal(readAuthorizedDomainSlots({now:Date.now(),primaryRoot:primary,configFile:path.join(dir,'config.json')}).state,'CONFIG_REJECTED');
  write(['config.json'],{schema_version:1,domains:[{...d,receipt_root:primary}]});
  assert.throws(()=>readDomainsConfig(path.join(dir,'config.json'),primary),/RECEIPT_ROOT_MISMATCH/);
});
test('direct dispatch requires exact envelope, worker, receipt hash and session',t=>{
  const {dir,write}=fixture(t), token='TASK_TEST_123456', task='TASK-TEST-123456', ws=path.join(dir,'workspace');
  const r={worker_id:'worker-one',workspace_path:ws,project_id:'Litorbit',controller_id:'controller-one',workspace_id:'workspace-one'};
  const e={task_id:task,task_token:token,worker_id:r.worker_id,workspace:ws,executor:'agy-cli'};
  const eh=write(['envelopes',token+'.json'],e); write(['tasks',token+'.json'],e);
  const d={task_id:task,task_token:token,workspace:ws,executor:'agy-cli',envelope_sha256:eh,local_invocation_id:'inv',conversation_id:'conv'};
  const dh=write(['dispatches',token+'.json'],d);
  write(['state','dispatch-auto',token+'.json'],{task_id:task,task_token:token,envelope_sha256:eh,executor:'agy-cli',status:'SEND_INTENT_NO_AUTO_RETRY'});
  const runtime={task_id:task,task_token:token,envelope_sha256:eh,status:'RECEIPT_CONFIRMED',
    runner_received_task_token:token,runner_receive_result:'ACCEPTED',no_retry:true,receipt_sha256:dh,dispatch_receipt_sha256:dh,
    receipt_path:path.join(dir,'dispatches',token+'.json'),dispatch_receipt:path.join(dir,'dispatches',token+'.json')};
  write(['state','dispatch-auto-runtime',token+'.json'],runtime);
  write(['state','agy-cli',token+'.agent.json'],{task_id:task,task_token:token,workspace:ws,local_invocation_id:'inv',conversation_id:'conv',status:'COMPLETED'});
  const q={task_id:task,task_token:token};
  assert.equal(boundNative(dir,r,q).identity,'BOUND_DIRECT_ENVELOPE');
  assert.equal(boundNative(dir,{...r,worker_id:'other-worker'},q),null);
  write(['state','dispatch-auto-runtime',token+'.json'],{...runtime,receipt_sha256:'BAD'});
  assert.equal(boundNative(dir,r,q),null);
});
test('pooled dispatch rejects wrong registered identity',t=>{
  const {dir,write}=fixture(t), token='TASK_TEST_123456',task='TASK-TEST-123456',ws=path.join(dir,'workspace');
  write(['dispatches',token+'.json'],{task_id:task,task_token:token,workspace:ws,
    pool_identity:{worker_id:'worker-one',project_id:'Litorbit',controller_id:'controller-one',workspace_id:'workspace-one',identity_sha256:'BAD'}});
  assert.equal(boundNative(dir,{worker_id:'worker-one',project_id:'Litorbit',controller_id:'controller-one',workspace_id:'workspace-one',workspace_path:ws},{task_id:task,task_token:token}),null);
});
test('disabled configuration preserves single-root default',()=>{
  const x=readAuthorizedDomainSlots({now:Date.now(),primaryRoot:os.tmpdir(),configFile:''});
  assert.deepEqual(x,{state:'NOT_CONFIGURED',slots:[],domains:[]});
});
test('independent slots expose only bounded status fields',()=>{
  const slot=publicSlot({task_id:'TASK-ONE',phase:'COMPLETED',source:'C:\\private\\file',
    prompt:'private content',continuation:{body:'private content'},actual_models:{plan:'model-one',build:'private text'}});
  assert.equal(slot.task_id,'TASK-ONE'); assert.equal(slot.source,null);
  assert.deepEqual(slot.actual_models,{plan:'model-one',build:null});
  assert.equal(Object.hasOwn(slot,'prompt'),false); assert.equal(Object.hasOwn(slot,'continuation'),false);
});
test('receipts bind to the registered domain and retain independent readbacks',t=>{
  const {dir}=fixture(t), {bindReceiptTask}=require('../helpers/receipt-task-fixture.cjs');
  const {ingestEnvelope,readMessage}=require('../../src/dispatcher/message-store.js');
  const {publishSystemEvent}=require('../../src/dispatcher/system-event-outbox.js');
  const {recordDotReadback,recordDotTaskReceiptReadback}=require('../../src/dispatcher/recipient-receipt.js');
  const store=require('../../src/core/worker-pool-store.js');
  const domain={project_id:'Litorbit',controller_id:'01a2c256-8147-7d53-84f4-7bd85d819d8f'};
  const task='LITORBIT-TEST-RECEIPT-20270102', {token}=bindReceiptTask(dir,{...domain,task_id:task});
  const resource=store.readConfig(dir).resources[0], q={task_id:task,task_token:token};
  const records=[];
  for (const comment of [123,124]) {
    const id=crypto.randomUUID();
    assert.equal(ingestEnvelope({schema_version:1,message_id:id,kind:'task_receipt',source:{role:'sub_controller',id:domain.controller_id},
      target:{role:'dot',id:'main-controller'},project_id:domain.project_id,task_id:task,body:'Synthetic '+comment},{dataRoot:dir}).ok,true);
    const source=readMessage(id,{dataRoot:dir}).record, repo='Katemtia-Axelit/Multiagent_Loop';
    const sent=publishSystemEvent(id,repo,125,{dataRoot:dir,verifyTarget:()=>({ok:true}),postComment:()=>({ok:true,
      comment_id:comment,url:'https://github.com/'+repo+'/pull/125#issuecomment-'+comment})});
    assert.equal(sent.ok,true);
    const dot=crypto.randomUUID();
    assert.equal(recordDotReadback(sent.system_event_message_id,comment,dot,{dataRoot:dir}).ok,true);
    assert.equal(recordDotTaskReceiptReadback(id,sent.system_event_message_id,comment,dot,source.final_body_sha256,{dataRoot:dir}).ok,true);
    records.push(readMessage(id,{dataRoot:dir}).record);
  }
  const project=rows=>receiptEvidence(dir,{records:rows},domain,q,resource);
  const both=project(records); assert.equal(both.state,'MULTIPLE_VERIFIED_RECEIPTS'); assert.equal(both.verified_count,2);
  assert.ok(both.receipts.every(r=>r.state==='L3_EXACT_READBACK'));
  assert.equal(project([records[0],records[0]]).verified_count,1);
  const sourceFile=path.join(dir,'dispatcher','messages',records[0].message_id+'.json');
  const originalSource=fs.readFileSync(sourceFile);
  const noL3=JSON.parse(originalSource); noL3.receipt_levels.L3_EXACT_READBACK=false;
  fs.writeFileSync(sourceFile,JSON.stringify(noL3));
  assert.equal(project([records[0]]).state,'L0_COMMENT_CREATED');
  fs.writeFileSync(sourceFile,originalSource);
  assert.equal(receiptEvidence(dir,{records},domain,q,{...resource,worker_id:'other-worker'}).state,'UNKNOWN');
  assert.equal(receiptEvidence(dir,{records}, {...domain,controller_id:'other-controller'},q,resource).state,'UNKNOWN');
  const event=records[0].system_event_delivery.event_message_id, file=path.join(dir,'dispatcher','messages',event+'.json');
  const saved=JSON.parse(fs.readFileSync(file)); saved.delivery_state='GITHUB_COMMENT_CREATED_UNREAD';
  fs.writeFileSync(file,JSON.stringify(saved));
  assert.equal(project([records[0]]).state,'L0_COMMENT_CREATED');
});
