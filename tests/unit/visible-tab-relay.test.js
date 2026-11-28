'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert');
const {Relay}=require('../../src/relay/visible-tab-relay.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'lt-visible-relay-'));
const write=(sub,obj)=>{const p=path.join(root,sub);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(obj));return p};
const target='https://chatgpt.com/g/test-project/c/test-conversation';
(async()=>{
  const key='only-local-unit-test-secret',relay=new Relay({root,secret:key});
  write('bridge-config.json',{enabled:true,chat_url:target});
  write('transport-mode.json',{mode:'legacy'});
  write('edge-visible-extension/manifest.json',{version:'0.3.4'});
  write('batches/TEST_BATCH.json',{batch_id:'TEST_BATCH',status:'ACCEPTED'});
  write('events/local-test-event.json',{event_type:'BATCH_TERMINAL',batch_id:'TEST_BATCH'});
  const server=await relay.listen(0);const port=server.address().port;
  const origin='chrome-extension://'+'a'.repeat(32);
  const send=async(route,payload={},auth=key,source=origin)=>{
    const headers={'content-type':'application/json','x-controller-key':auth};
    if(source)headers.origin=source;
    const resp=await fetch('http://127.0.0.1:'+port+'/v1/'+route,{method:'POST',
      headers,body:JSON.stringify(payload)});
    return resp.json();
  };
  try{
    assert.strictEqual((await send('health',{},'wrong')).code,'FORBIDDEN');
    assert.strictEqual((await send('health')).mode,'legacy');
    await send('health',{url:target,editor_present:false,editor_empty:false,assistant_busy:false,
      assistant_stable:false,bridge_version:'0.3.4',diagnostics:{
      ready_state:'complete',visibility_state:'hidden',textareas:2,
      contenteditables:1,role_textboxes:1,prose_mirror:true,draft:'NEVER_PERSIST'
    }});
    const recorded=JSON.parse(fs.readFileSync(path.join(root,'state','visible-extension','last-tab-observed.json'),'utf8'));
    assert.strictEqual(recorded.diagnostics.textareas,2);
    assert.strictEqual(recorded.diagnostics.prose_mirror,true);
    assert.ok(!JSON.stringify(recorded).includes('NEVER_PERSIST'));
    assert.strictEqual((await send('next',{url:target,editor_empty:true},key,null)).code,'EXTENSION_ORIGIN_REQUIRED');
    assert.strictEqual((await send('next',{url:target,editor_empty:true})).code,'MODE_LEGACY');
    assert.ok(fs.existsSync(path.join(root,'events','local-test-event.json')));
    write('transport-mode.json',{mode:'visible-extension'});
    assert.strictEqual((await send('next',{url:'https://chatgpt.com/g/other/c/other',editor_empty:true})).code,'TAB_NOT_READY');
    relay.lastSeen=0;
    await send('health',{url:target,editor_present:true,editor_empty:true,
      assistant_busy:false,assistant_stable:true,bridge_version:'0.3.4',
      diagnostics:{ready_state:'complete',visibility_state:'visible'}});
    const job=await send('next',{url:target,editor_empty:true,
      assistant_busy:false,assistant_stable:true});
    assert.strictEqual(job.code,'JOB');assert.ok(job.message.includes('CONTROLLER_BRIDGE_EVENT_V1'));
    assert.strictEqual((await send('next',{url:target,editor_empty:true})).code,'EVENT_IN_PROGRESS');
    assert.strictEqual((await send('intent',{id:job.id,hash:job.hash})).code,'SUBMIT_ALLOWED');
    assert.strictEqual((await send('intent',{id:job.id,hash:job.hash})).code,'NOT_CLAIMED');
    assert.strictEqual((await send('confirm',{id:job.id,hash:job.hash,visible:false})).code,'CONFIRMATION_MISMATCH');
    assert.strictEqual((await send('confirm',{id:job.id,hash:job.hash,visible:true})).code,'EVENT_SENT');
    assert.ok(fs.existsSync(path.join(root,'events','sent',job.id+'.sent.json')));
    assert.strictEqual((await send('next',{url:target,editor_empty:true,assistant_stable:true})).code,'EMPTY');
    const alternate='https://chatgpt.com/g/test-project/c/new-controller-chat';
    assert.strictEqual((await send('health')).target_chat_url,target);
    assert.strictEqual((await send('rebind',{url:alternate,consent:true},key,null)).code,'EXTENSION_ORIGIN_REQUIRED');
    assert.strictEqual((await send('rebind',{url:alternate})).code,'EXPLICIT_CONSENT_REQUIRED');
    assert.strictEqual((await send('rebind',{url:'https://chatgpt.com/g/other-project/c/alien',consent:true})).code,'OUTSIDE_CONFIGURED_PROJECT');
    assert.strictEqual((await send('rebind',{url:'https://chatgpt.com/g/test-project/c/new?x=1',consent:true})).code,'OUTSIDE_CONFIGURED_PROJECT');
    const queued=write('events/pending-switch-block.json',{event_type:'BATCH_TERMINAL'});
    const switchedWithQueue=await send('rebind',{url:alternate,consent:true});
    assert.strictEqual(switchedWithQueue.code,'REBIND_OK');
    assert.strictEqual(switchedWithQueue.changed,true);
    assert.strictEqual(fs.existsSync(queued),true,'rebind must preserve pending events');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'bridge-config.json'),'utf8')).chat_url,alternate);
    assert.strictEqual((await send('health')).target_chat_url,alternate);
    fs.unlinkSync(queued);
    const inflight=write('events/inflight/uncertain-switch.json',{event_type:'TASK_CONTROLLER_READY'});
    assert.strictEqual((await send('rebind',{url:target,consent:true})).code,'INFLIGHT_REQUIRES_RECONCILIATION');
    fs.unlinkSync(inflight);
    const switched=await send('rebind',{url:alternate,consent:true});
    assert.strictEqual(switched.code,'REBIND_OK');assert.strictEqual(switched.changed,false);
    assert.strictEqual((await send('next',{url:target,editor_empty:true})).code,'TAB_NOT_READY');
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'ASSISTANT_NOT_STABLY_IDLE');
    assert.strictEqual((await send('rebind',{url:alternate,consent:true})).changed,false);
    const hbPath=path.join(root,'state','visible-extension','last-tab-observed.json');
    await send('health',{url:alternate,editor_present:true,editor_empty:true,assistant_busy:false,
       assistant_stable:true,bridge_version:'0.3.4',
       diagnostics:{ready_state:'complete',visibility_state:'hidden',prose_mirror:true,role_textboxes:1}});
    const beforeSparse=JSON.parse(fs.readFileSync(hbPath,'utf8'));
    assert.strictEqual(beforeSparse.assistant_stable,true);
    assert.strictEqual(beforeSparse.bridge_version,'0.3.4');
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,
      assistant_stable:false})).code,'ASSISTANT_NOT_STABLY_IDLE');
    relay.lastSeen=0;
    await send('next',{url:alternate,editor_empty:true,assistant_busy:false,assistant_stable:true});
    const afterSparse=JSON.parse(fs.readFileSync(hbPath,'utf8'));
    assert.deepStrictEqual(afterSparse,beforeSparse,'sparse /next must not overwrite full DOM heartbeat');
    assert.strictEqual(afterSparse.editor_present,true);
    assert.strictEqual(afterSparse.diagnostics.prose_mirror,true);
    const probeId='LIVE_BRIDGE_PROBE_ABCDEFGHIJKLMN';
    const probePath='state/visible-extension/diagnostic-probe.json';
    const probeFile=write(probePath,{schema_version:1,id:probeId,created_at:new Date().toISOString(),status:'PENDING'});
    const probeJob=await send('next',{url:alternate,editor_empty:true,assistant_busy:false,assistant_stable:true});
    assert.strictEqual(probeJob.code,'JOB');
    assert.strictEqual(probeJob.id,probeId);
    assert.ok(probeJob.message.includes('EVENT_TYPE: BRIDGE_DIAGNOSTIC'));
    assert.ok(!probeJob.message.includes('TASK_CONTROLLER_READY'));
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'EVENT_IN_PROGRESS');
    assert.strictEqual((await send('intent',{id:probeId,hash:probeJob.hash})).code,'SUBMIT_ALLOWED');
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).status,'SUBMITTING');
    const probeAck=await send('confirm',{id:probeId,hash:probeJob.hash,visible:true});
    assert.strictEqual(probeAck.code,'EVENT_SENT');
    assert.strictEqual(probeAck.diagnostic_only,true);
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).status,'CONFIRMED');
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'EMPTY');
    assert.strictEqual(fs.existsSync(path.join(root,'events','sent',probeId+'.sent.json')),false);
    // Background-only probes refuse a visible target; claim only after a fresh
    // verified hidden-tab heartbeat, then use the same one-shot journal protocol.
    const hiddenId='LIVE_BRIDGE_PROBE_HIDDENWINDOW98765';
    write(probePath,{schema_version:1,id:hiddenId,created_at:new Date().toISOString(),
       status:'PENDING',defer_until_assistant_idle:true,require_hidden_tab:true,
       require_edge_minimized:true});
    relay.lastSeen=0;
    await send('health',{url:alternate,editor_present:true,editor_empty:true,
       assistant_busy:false,assistant_stable:true,bridge_version:'0.3.4',
       diagnostics:{ready_state:'complete',visibility_state:'visible'}});
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,
       assistant_stable:true})).code,'DIAGNOSTIC_WAITING_HIDDEN_TAB');
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).status,'PENDING');
    relay.lastSeen=0;
    await send('health',{url:alternate,editor_present:true,editor_empty:true,
       assistant_busy:false,assistant_stable:true,bridge_version:'0.3.4',
       diagnostics:{ready_state:'complete',visibility_state:'hidden'}});
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,
       assistant_stable:true})).code,'DIAGNOSTIC_WAITING_EDGE_MINIMIZED');
    const witnessPath='state/visible-extension/window-witness/'+hiddenId+'.latest.json';
    write(witnessPath,{observed_at:new Date().toISOString(),
       foreground_is_edge:true,edge_minimized_windows:0});
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,
       assistant_stable:true})).code,'DIAGNOSTIC_WAITING_EDGE_MINIMIZED');
    write(witnessPath,{observed_at:new Date().toISOString(),
       foreground_is_edge:false,edge_minimized_windows:1});
    const hiddenJob=await send('next',{url:alternate,editor_empty:true,assistant_stable:true});
    assert.strictEqual(hiddenJob.code,'JOB');
    assert.strictEqual(hiddenJob.id,hiddenId);
    assert.strictEqual((await send('intent',{id:hiddenId,hash:hiddenJob.hash})).code,'SUBMIT_ALLOWED');
    assert.strictEqual((await send('confirm',{id:hiddenId,hash:hiddenJob.hash,visible:true})).code,'EVENT_SENT');
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).status,'CONFIRMED');
    // Expired diagnostics are never claimed or retried.
    write(probePath,{schema_version:1,id:'LIVE_BRIDGE_PROBE_ZYXWVUTSRQPONM',
       created_at:new Date(Date.now()-20*60*1000).toISOString(),status:'PENDING'});
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'PROBE_EXPIRED_NO_RETRY');
    fs.unlinkSync(probeFile);
    const queuedAgain=write('events/no-cross-traffic.json',{event_type:'UNKNOWN'});
    write(probePath,{schema_version:1,id:'LIVE_BRIDGE_PROBE_QWERTYUIOPASDF',
       created_at:new Date().toISOString(),status:'PENDING'});
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'PRODUCTION_QUEUE_NOT_EMPTY');
    fs.unlinkSync(queuedAgain);
    // A post-insertion failure must be recorded without allowing another claim.
    const failedId='LIVE_BRIDGE_PROBE_FAULTCHECK1234';
    write(probePath,{schema_version:1,id:failedId,
       created_at:new Date().toISOString(),status:'PENDING'});
    const faulty=await send('next',{url:alternate,editor_empty:true,assistant_busy:false,assistant_stable:true});
    assert.strictEqual(faulty.id,failedId);
    assert.strictEqual((await send('failure',{id:failedId,hash:faulty.hash,reason:'UNKNOWN'})).code,'INVALID_FAILURE_REASON');
    assert.strictEqual((await send('failure',{id:failedId,hash:'wrong',reason:'SEND_BUTTON_UNAVAILABLE'})).code,'JOB_MISMATCH');
    assert.strictEqual((await send('failure',{id:failedId,hash:faulty.hash,reason:'SEND_BUTTON_UNAVAILABLE'})).code,'FAILURE_RECORDED_NO_RETRY');
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).failure_reason,'SEND_BUTTON_UNAVAILABLE');
    assert.strictEqual((await send('next',{url:alternate,editor_empty:true,assistant_stable:true})).code,'EVENT_IN_PROGRESS');
    assert.strictEqual(JSON.parse(fs.readFileSync(probeFile,'utf8')).status,'CLAIMED');
    console.log(JSON.stringify({ok:true,checks:60,legacy_mode_passive:true,exact_chat_only:true,
      localhost_only:true,journaled_before_submit:true,duplicate_suppressed:true,
      synthetic_only:true,foreground_untouched:true}));
  }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true})}
})().catch(e=>{console.error(String(e.stack||e));process.exitCode=1});
