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
test('publication requires original UUID, event hash and exact target; L3 requires bound readback',t=>{
  const {dir,write}=fixture(t), sid='11111111-1111-4111-8111-111111111111', eid='22222222-2222-4222-8222-222222222222',
    dot='33333333-3333-4333-8333-333333333333', body='synthetic event', bodyHash=sha(body), finalHash=sha('synthetic source');
  const delivery={state:'GITHUB_COMMENT_CREATED_UNREAD',event_message_id:eid,body_sha256:bodyHash,comment_id:123,
    target_repo:'Katemtia-Axelit/Multiagent_Loop',target_issue:125,comment_url:'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-123'};
  const event={schema_version:2,message_id:eid,kind:'system_event',source:{role:'dispatcher',id:'local-system-event-outbox'},
    target:{role:'dot',id:'main-controller'},project_id:'Litorbit',task_id:'TASK-TEST-123456',run_id:null,
    event_source_message_id:sid,original_body:body,final_body:body,original_body_sha256:bodyHash,final_body_sha256:bodyHash,
    system_event_delivery:delivery,receipt_levels:{L0_TOOL_ACCEPTED:true}};
  event.identity_sha256=messageIdentityDigest(event);
  write(['dispatcher','messages',eid+'.json'],event);
  const source={message_id:sid,task_id:event.task_id,project_id:'Litorbit',source:{role:'sub_controller',id:'controller-one'},
    target:{role:'dot',id:'main-controller'},final_body_sha256:finalHash,system_event_delivery:delivery};
  const domain={project_id:'Litorbit',controller_id:'controller-one'}, q={task_id:event.task_id};
  assert.equal(receiptEvidence(dir,{records:[source]},domain,q).state,'L0_COMMENT_CREATED');
  assert.equal(receiptEvidence(dir,{records:[{...source,system_event_delivery:{...delivery,body_sha256:sha('wrong')}}]},domain,q).state,'UNKNOWN');
  assert.equal(receiptEvidence(dir,{records:[source,source]},domain,q).state,'UNKNOWN');
  const receipt={source:'DIRECT_DOT_CONTROLLER_MESSAGE',system_event_message_id:eid,comment_id:123,
    confirmed_by:'dot',dot_event_id:dot,final_body_sha256:finalHash,
    receipt_id:sha([sid,eid,123,dot,finalHash,'dot-task-receipt'].join('|'))};
  write(['dispatcher','messages',eid+'.json'],{...event,recipient_receipts:[{confirmed_by:'dot',comment_id:123,source_event_id:dot}]});
  assert.equal(receiptEvidence(dir,{records:[{...source,delivery_state:'DOT_TASK_RECEIPT_READBACK_CONFIRMED',recipient_receipts:[receipt]}]},domain,q).state,'L3_EXACT_READBACK');
  assert.equal(receiptEvidence(dir,{records:[{...source,delivery_state:'DOT_TASK_RECEIPT_READBACK_CONFIRMED',recipient_receipts:[{...receipt,final_body_sha256:sha('wrong')}]}]},domain,q).state,'L0_COMMENT_CREATED');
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
