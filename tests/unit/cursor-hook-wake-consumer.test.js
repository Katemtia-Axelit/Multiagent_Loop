'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cp=require('node:child_process');
const {execPath}=require('node:process');
const {bindingPath,consume,runClaim,reconcileLatePlanClaims,summarizeReceiverStages,summarizeReceiverDiagnostics,
  inspectDispatchState,traceRootForWorkspace}=require('../../src/watchers/cursor-hook-wake-consumer.js');
const consumerPath=require.resolve('../../src/watchers/cursor-hook-wake-consumer.js');
const runtimeQuiescence=require('../../src/core/runtime-quiescence.js');
const runClaimWithoutEscalation=(file,options={})=>runClaim(file,{
  escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,...options});

const uuidA='e9f00000-0000-4000-8000-000000000004';
const uuidB='e9f00000-0000-4000-8000-000000000005';
const uuidC='e9f00000-0000-4000-8000-000000000006';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cursor-hook-wake-consumer-'));
const waker=path.join(root,'waker.ps1');
fs.writeFileSync(waker,'# fixture\n');
const baseBinding={schema_version:1,state:'ARMED',no_retry:true,
  task_id:'DOT-INFRA-HOOK-TEST-20261218',task_token:'DOT_INFRA_HOOK_TEST_20261218',
  plan_token:'PLAN_INFRA_HOOK_TEST_20261218',phase:'BuildComplete',
  expected_workspace:'D:\\Axelit\\.工作\\Multiagent_Loop',expected_model:'claude-opus-5-5-xhigh-fast',
  codex_thread_id:'e9f00000-0000-4000-8000-000000000001',
  codex_thread_title:'Multiagent Loop｜基础设施专用 Codex',
  plans_directory:path.join(root,'plans'),conversation_id:uuidA,
  task_started_utc:'2026-12-18T00:00:00.000Z'};
const event={hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
  model:'claude-opus-5-5-xhigh-fast',workspace_roots:['/d:/Axelit/.工作/Multiagent_Loop'],
  text:'private response content must not be included in the claim'};
function setup(binding=baseBinding){
  const dataRoot=path.join(root,Math.random().toString(16).slice(2));
  fs.mkdirSync(path.dirname(bindingPath(dataRoot)),{recursive:true});
  if(binding)fs.writeFileSync(bindingPath(dataRoot),JSON.stringify(binding));
  return dataRoot;
}
function fakeReceiver(result={status:0,stdout:'{"code":"VALIDATED_NO_SEND","ok":true}\n',stderr:'UIA_WAKE_STAGE:target_thread_and_composer_verified\nUIA_WAKE_STAGE:enter_sent\nUIA_WAKE_STAGE:message_marker_readback_verified\n'}){
  const calls=[];
  const spawnSyncFn=(exe,args,options)=>{calls.push({exe,args,options});return result};
  return {calls,spawnSyncFn};
}
function countClaims(dataRoot){
  const directory=path.join(dataRoot,'state','cursor-wake-event-claims');
  return fs.existsSync(directory)?fs.readdirSync(directory).filter(x=>x.endsWith('.json')).length:0;
}
function run(){
  let passed=0;
  function check(name,fn){fn();passed++;console.log('PASS '+name)}
  check('missing binding is a no-op',()=>{
    const dataRoot=setup(null),fake=fakeReceiver();
    assert.equal(consume(event,{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}}).status,'NO_ACTIVE_WAKE_BINDING');
    assert.equal(fake.calls.length,0);
  });
  for(const [name,change,expected] of [
    ['wrong project',e=>({...e,workspace_roots:['D:\\Other\\Repo']}),'EVENT_WORKSPACE_MISMATCH'],
    ['wrong model',e=>({...e,model:'gemini-4-neon-high'}),'EVENT_MODEL_MISMATCH'],
    ['wrong conversation',e=>({...e,conversation_id:uuidB}),'EVENT_CONVERSATION_MISMATCH'],
    ['wrong hook event',e=>({...e,hook_event_name:'beforeSubmitPrompt'}),'IGNORED_EVENT']
  ])check(name+' fails closed',()=>{
    const dataRoot=setup(),fake=fakeReceiver();
    assert.equal(consume(change(event),{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}}).status,expected);
    assert.equal(fake.calls.length,0);assert.equal(countClaims(dataRoot),0);
  });
  check('matching generation runs the existing receiver synchronously with exact binding',()=>{
    const dataRoot=setup(),fake=fakeReceiver();
    const result=consume(event,{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn},
      now:()=>new Date('2026-12-18T12:00:00.000Z')});
    assert.equal(result.status,'VALIDATED_NO_SEND');assert.equal(fake.calls.length,1);
    const call=fake.calls[0];assert.equal(call.exe,'powershell.exe');
    assert.ok(call.args.includes('-ExpectedGenerationId'));assert.ok(call.args.includes(uuidC));
    assert.ok(call.args.includes('-DiagnosticLog'));
    assert.equal(call.args[call.args.indexOf('-TraceDirectory')+1],
      traceRootForWorkspace(baseBinding.expected_workspace));
    assert.equal(call.args[call.args.indexOf('-IdleWaitSeconds')+1],'600');
    const claim=JSON.parse(fs.readFileSync(result.claim_file,'utf8'));
    assert.equal(claim.status,'VALIDATED_NO_SEND');assert.equal(claim.no_retry,true);
    assert.deepEqual(claim.receiver_stages,['target_thread_and_composer_verified','enter_sent','message_marker_readback_verified']);
    assert.equal(Object.hasOwn(claim,'text'),false);
    assert.equal(Object.hasOwn(claim.event,'text'),false);
    assert.equal(claim.event.generation_id,uuidC);
    assert.equal(call.options.windowsHide,true);
    assert.equal(call.options.timeout,720000);
  });
  check('receipt-only binding passes an explicit no-action mode to the receiver',()=>{
    const dataRoot=setup({...baseBinding,codex_wake_receipt_only:true}),fake=fakeReceiver();
    const result=consume(event,{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}});
    assert.equal(result.status,'VALIDATED_NO_SEND');
    assert.ok(fake.calls[0].args.includes('-ReceiptOnly'));
  });
  check('normal phase wakes describe review/settlement responsibilities and forbid redispatch',()=>{
    const source=fs.readFileSync(path.resolve(__dirname,'../../tools/probes/codex-uia-event-waker-once.ps1'),'utf8');
    assert.match(source,/PlanReady：请审查这份计划；符合原任务范围和验收条件后，按原授权继续 Build/);
    assert.match(source,/BuildComplete：请审查同一任务的实际产物、测试和终态回执并完成结算/);
    assert.match(source,/不要重跑或重新派发/);
    assert.match(source,/This is a receipt-only delivery check/);
  });
  check('duplicate generation is never launched twice',()=>{
    const dataRoot=setup(),fake=fakeReceiver();
    assert.equal(consume(event,{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}}).status,'VALIDATED_NO_SEND');
    assert.equal(consume(event,{dataRoot,wakerPath:waker,runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}}).status,'DUPLICATE_EVENT_NO_RETRY');
    assert.equal(fake.calls.length,1);assert.equal(countClaims(dataRoot),1);
  });
  check('maintenance latch blocks a matching production hook before receiver claim',()=>{
    const dataRoot=setup();
    runtimeQuiescence.begin(dataRoot,{reason:'TEST_MAINTENANCE'});
    const result=consume(JSON.stringify(event),{dataRoot,wakerPath:waker,
      runClaimFn:()=>{throw Error('receiver must not run')}});
    assert.equal(result.status,'RUNTIME_QUIESCING_NO_SEND');
    assert.equal(result.no_retry,true);
    assert.equal(countClaims(dataRoot),0);
    assert.equal(reconcileLatePlanClaims(dataRoot).reason_code,'RUNTIME_QUIESCING_NO_SEND');
  });
  check('workspace-scoped trace root follows the recorder project directory',()=>{
    assert.equal(traceRootForWorkspace('D:\\Axelit\\.工作\\Multiagent_Loop',path.join(root,'traces')),
      path.join(root,'traces','Multiagent_Loop'));
  });
  check('composer failure diagnostics retain only bounded structural metadata',()=>{
    const diagnostic={composer_count:1,composer_unique:true,value_pattern_available:true,
      composer_value_read_state:'READABLE',composer_value_state:'NONEMPTY',composer_value_length:37,
      composer_visible:true,composer_enabled:true,composer_read_only:false,
      composer_control_type:'ControlType.Edit',observed_at_utc:'2026-12-23T22:00:00.000Z',
      user_text:'must never be persisted'};
    const summary=summarizeReceiverDiagnostics(diagnostic);
    assert.equal(summary.composer_count,1);
    assert.equal(summary.composer_value_state,'NONEMPTY');
    assert.equal(summary.composer_value_length,37);
    assert.equal(summary.composer_visible,true);
    assert.equal(summary.composer_read_only,false);
    assert.equal(summary.observed_at_utc,'2026-12-23T22:00:00.000Z');
    assert.equal(Object.hasOwn(summary,'user_text'),false);
    assert.equal(JSON.stringify(summary).includes('must never be persisted'),false);
  });
  check('missing receiver records a permanent no-retry failure',()=>{
    const dataRoot=setup(),fake=fakeReceiver();
    const result=consume(event,{dataRoot,wakerPath:path.join(root,'absent.ps1'),runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}});
    assert.equal(result.status,'RECEIVER_LAUNCH_FAILED_NO_RETRY');assert.equal(fake.calls.length,0);
    const claim=JSON.parse(fs.readFileSync(result.claim_file,'utf8'));
    assert.equal(claim.status,'RECEIVER_LAUNCH_FAILED_NO_RETRY');assert.equal(claim.no_retry,true);
  });
  check('receiver supervisor records confirmed terminal result without raw output',()=>{
    const claimFile=path.join(root,'claim-run.json');
    const claim={schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true,
      task_token:baseBinding.task_token,phase:'PlanReady',binding:baseBinding,
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}};
    fs.writeFileSync(claimFile,JSON.stringify(claim));
    const completed=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:0,stdout:'{"code":"UIA_WAKE_CONFIRMED","ok":true,"send_method":"UIA_INVOKE_NO_FOCUS","focus_was_changed":false}\nprivate output',stderr:'UIA_WAKE_STAGE:uia_send_button_invoke_start\nUIA_WAKE_STAGE:uia_send_button_invoke_returned\nUIA_WAKE_STAGE:message_marker_readback_verified\n'})});
    assert.equal(completed.status,'WAKE_CONFIRMED');
    assert.equal(completed.receiver_status,'UIA_WAKE_CONFIRMED');
    assert.equal(completed.receiver_send_method,'UIA_INVOKE_NO_FOCUS');
    assert.equal(completed.receiver_focus_was_changed,false);
    assert.deepEqual(completed.receiver_stages,['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']);
    assert.equal(Object.hasOwn(completed,'receiver_failure_details'),false);
    assert.equal(fs.existsSync(claimFile.replace(/\.json$/i,'.log')),false);
  });
  check('receiver persists a machine-message fingerprint and exact no-send cleanup audit without raw text',()=>{
    const claimFile=path.join(root,'claim-machine-message-fingerprint.json'),body='private machine message body';
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_token:baseBinding.task_token,phase:'BuildComplete',binding:baseBinding,
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const hash='A'.repeat(64);
    const completed=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:4,
      stdout:JSON.stringify({code:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',ok:false,
        machine_message_length:481,machine_message_sha256:hash,
        current_composer_matches_machine_message:false,
        composer_matched_machine_message_before_cleanup:true,draft_cleanup:'CLEARED'})+'\n',
      stderr:'UIA_WAKE_STAGE:draft_cleanup_cleared\n'})});
    assert.equal(completed.receiver_machine_message_length,481);
    assert.equal(completed.receiver_machine_message_sha256,hash);
    assert.equal(completed.receiver_current_composer_matches_machine_message,false);
    assert.equal(completed.receiver_composer_matched_machine_message_before_cleanup,true);
    assert.equal(completed.receiver_draft_cleanup,'CLEARED');
    assert.equal(JSON.stringify(completed).includes(body),false);
    assert.equal(completed.no_retry,true);
  });
  check('failed receiver keeps bounded redacted error details without prompt or retry changes',()=>{
    const claimFile=path.join(root,'claim-error-details.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'BuildComplete',
      binding:baseBinding,event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,
        generation_id:uuidC,model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const stderr='x'.repeat(9000)+'\nreceiver failed; Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789\napi_key=sk-0123456789abcdefghijklmnop';
    const completed=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:5,signal:null,
      stdout:JSON.stringify({code:'SEND_UNCERTAIN_NO_RETRY',ok:false,
        error:{name:'ReceiverError',code:'TARGET_BUSY',message:'busy; api_key=private123',stack:'ReceiverError: busy\n at receiver.js:1'}})+'\nprivate_prompt_marker',stderr})});
    assert.equal(completed.status,'SEND_UNCERTAIN_NO_RETRY');
    assert.equal(completed.no_retry,true);
    const details=completed.receiver_failure_details;
    assert.equal(details.receiver_code,'SEND_UNCERTAIN_NO_RETRY');
    assert.equal(details.error_code,'TARGET_BUSY');
    assert.equal(details.exception_name,'ReceiverError');
    assert.match(details.message,/api_key=\[REDACTED\]/);
    assert.match(details.stderr_excerpt,/Bearer \[REDACTED\]/);
    assert.equal(details.stderr_excerpt.length,8192);
    assert.equal(details.text_truncated,true);
    assert.equal(JSON.stringify(details).includes('private_prompt_marker'),false);
    assert.equal(JSON.stringify(details).includes('abcdefghijklmnopqrstuvwxyz0123456789'),false);
    const persisted=JSON.parse(fs.readFileSync(claimFile,'utf8'));
    assert.equal(persisted.no_retry,true);
    assert.deepEqual(persisted.receiver_failure_details,details);
  });
  check('receiver diagnostic summary preserves the send result after a long busy wait',()=>{
    const claimFile=path.join(root,'claim-long-busy.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_token:baseBinding.task_token,phase:'BuildComplete',binding:baseBinding,
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const stderr=Array.from({length:100},()=> 'UIA_WAKE_STAGE:target_thread_busy_waiting').concat([
      'UIA_WAKE_STAGE:uia_send_button_invoke_start','UIA_WAKE_STAGE:uia_send_button_invoke_returned'
    ]).join('\n');
    const completed=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:5,
      stdout:'{"code":"SEND_UNCERTAIN_NO_RETRY","ok":false,"send_method":"UIA_INVOKE_NO_FOCUS","focus_was_changed":false,"composer_empty_after_send":true}\n',stderr})});
    assert.equal(completed.status,'SEND_UNCERTAIN_NO_RETRY');
    assert.equal(completed.receiver_composer_empty_after_send,true);
    assert.equal(completed.receiver_stage_counts.target_thread_busy_waiting,100);
    assert.deepEqual(completed.receiver_stages,[
      'target_thread_busy_waiting','uia_send_button_invoke_start','uia_send_button_invoke_returned'
    ]);
    assert.equal(completed.receiver_stages.at(-1),'uia_send_button_invoke_returned');
    assert.equal(JSON.parse(fs.readFileSync(claimFile,'utf8')).receiver_composer_empty_after_send,true);
  });
  check('nonzero receiver exit cannot be marked confirmed',()=>{
    const claimFile=path.join(root,'claim-nonzero.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_token:baseBinding.task_token,phase:'PlanReady',binding:baseBinding,
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const completed=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:5,stdout:'{"code":"UIA_WAKE_CONFIRMED","ok":true}',stderr:''})});
    assert.notEqual(completed.status,'WAKE_CONFIRMED');
  });
  check('terminal wake failure escalates once with exact identity and tri-state send evidence',()=>{
    const claimFile=path.join(root,'a'.repeat(64)+'.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true,
      task_id:'DOT-LEARN-117-AR03-BACKEND-20261224-0140',task_token:'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase:'PlanReady',binding:baseBinding,event:{conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    let captured;
    const completed=runClaim(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:4,
      stdout:'{"code":"COMPOSER_NOT_EMPTY","ok":false}\n',
      stderr:'UIA_WAKE_STAGE:post_idle_composer_pattern_verified\n'}),
      escalateWakeFailure:(claim,file)=>{captured={claim,file};return {ok:true,code:'GITHUB_COMMENT_CREATED_UNREAD',
        event_message_id:uuidB,system_event_message_id:uuidC,comment_id:77};}});
    assert.equal(completed.status,'COMPOSER_NOT_EMPTY');
    assert.equal(captured.claim.task_id,'DOT-LEARN-117-AR03-BACKEND-20261224-0140');
    assert.equal(captured.claim.receiver_send_attempted,false);
    assert.equal(captured.file,claimFile);
    assert.equal(completed.dispatcher_escalation.code,'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(completed.dispatcher_escalation.recipient_received,false);
    assert.equal(completed.receiver_send_attempted,false);
  });
  check('confirmed terminal wake creates one separately identified Dispatcher handoff',()=>{
    const claimFile=path.join(root,'b'.repeat(64)+'.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true,
      task_id:'DOT-LEARN-117-AR03-BACKEND-20261224-0140',task_token:'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase:'PlanReady',binding:baseBinding,event:{conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    let captured;
    const completed=runClaim(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:0,
      stdout:'{"code":"UIA_WAKE_CONFIRMED","ok":true,"send_attempted":true}\n',
      stderr:'UIA_WAKE_STAGE:uia_send_button_invoke_start\nUIA_WAKE_STAGE:uia_send_button_invoke_returned\nUIA_WAKE_STAGE:message_marker_readback_verified\n'}),
      escalateRunnerPhaseTerminal:(claim,file)=>{captured={claim,file};return {ok:true,code:'GITHUB_COMMENT_CREATED_UNREAD',
        event_message_id:uuidB,system_event_message_id:uuidC,comment_id:78};}});
    assert.equal(completed.status,'WAKE_CONFIRMED');
    assert.equal(captured.claim.status,'WAKE_CONFIRMED');
    assert.equal(captured.claim.receiver_send_attempted,true);
    assert.equal(captured.file,claimFile);
    assert.equal(completed.dispatcher_terminal_event.code,'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(completed.dispatcher_terminal_event.recipient_received,false);
  });
  check('production CLI validates a matching hook event without launching UIA',()=>{
    const dataRoot=setup();
    const result=cp.spawnSync(execPath,[consumerPath,'--validate-only'],{
      input:JSON.stringify(event),encoding:'utf8',windowsHide:true,timeout:5000,
      env:{...process.env,CONTROLLER_LOOP_ROOT:dataRoot}
    });
    assert.equal(result.status,0);assert.equal(JSON.parse(result.stdout).status,'VALIDATED_NO_SEND');
    assert.equal(countClaims(dataRoot),0);
  });
  check('production CLI rejects the wrong session without launching UIA',()=>{
    const dataRoot=setup(),wrong={...event,conversation_id:uuidB};
    const result=cp.spawnSync(execPath,[consumerPath,'--validate-only'],{
      input:JSON.stringify(wrong),encoding:'utf8',windowsHide:true,timeout:5000,
      env:{...process.env,CONTROLLER_LOOP_ROOT:dataRoot}
    });
    assert.equal(result.status,0);assert.equal(JSON.parse(result.stdout).status,'EVENT_CONVERSATION_MISMATCH');
    assert.equal(countClaims(dataRoot),0);
  });
  check('hook entry, rejected input and unbound ingress are separate durable records',()=>{
    const dataRoot=setup(),fake=fakeReceiver();
    const wrongModelResult=consume({...event,model:'gemini-4-neon-high'},{dataRoot,wakerPath:waker,
      runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}});
    assert.equal(wrongModelResult.status,'EVENT_MODEL_MISMATCH');
    assert.equal(wrongModelResult.hook_entry_recorded,true);
    assert.equal(wrongModelResult.record_kind,'REJECTED_INPUT');
    assert.equal(wrongModelResult.no_retry,true);
    const rejection=JSON.parse(fs.readFileSync(wrongModelResult.rejection_file,'utf8'));
    assert.equal(rejection.record_kind,'REJECTED_INPUT');
    assert.equal(rejection.outcome,'EXPLICIT_REJECTION');
    assert.equal(rejection.reason_code,'EVENT_MODEL_MISMATCH');
    assert.equal(rejection.task_token,baseBinding.task_token);
    assert.equal(fake.calls.length,0);assert.equal(countClaims(dataRoot),0);
    const ingressDir=path.join(dataRoot,'state','cursor-hook-ingress');
    const ingressFiles=fs.readdirSync(ingressDir).filter(x=>x.endsWith('.json'));
    assert.equal(ingressFiles.length,1);
    const ingress=JSON.parse(fs.readFileSync(path.join(ingressDir,ingressFiles[0]),'utf8'));
    assert.equal(ingress.record_kind,'HOOK_ENTRY');
    assert.equal(ingress.outcome,'UNKNOWN');
    assert.equal(ingress.reason_code,'HOOK_ENTRY_AFTER_AGENT_RESPONSE');
    assert.equal(ingress.event_name,'afterAgentResponse');
    assert.equal(ingress.task_token,null);
    assert.equal(JSON.stringify(ingress).includes(event.text),false);
    assert.notEqual(path.resolve(wrongModelResult.rejection_file),path.resolve(path.join(ingressDir,ingressFiles[0])));

    const unboundRoot=fs.mkdtempSync(path.join(root,'unbound-'));
    try{
      const unbound=consume(event,{dataRoot:unboundRoot,wakerPath:waker,
        runClaimOptions:{spawnSyncFn:fake.spawnSyncFn}});
      assert.equal(unbound.status,'NO_ACTIVE_WAKE_BINDING');
      assert.equal(unbound.hook_entry_recorded,true);
      assert.equal(unbound.ingress_recorded,true);
      assert.equal(unbound.no_retry,true);
      const unboundIngress=path.join(unboundRoot,'state','cursor-hook-ingress');
      const unboundFiles=fs.readdirSync(unboundIngress).filter(x=>x.endsWith('.json'));
      assert.equal(unboundFiles.length,1);
      const unboundEntry=JSON.parse(fs.readFileSync(path.join(unboundIngress,unboundFiles[0]),'utf8'));
      assert.equal(unboundEntry.record_kind,'HOOK_ENTRY');
      assert.equal(unboundEntry.outcome,'UNKNOWN');
      assert.equal(unboundEntry.task_token,null);
    }finally{fs.rmSync(unboundRoot,{recursive:true,force:true})}
  });
  check('real runClaim trigger emits one bounded continuation only for proven pre-send refusal',()=>{
    const key=require('node:crypto').createHash('sha256').update(['DOT_INFRA_HOOK_TEST_20261218','PlanReady',uuidA,uuidC].join('\n')).digest('hex');
    const claimFile=path.join(root,key+'.json');
    const claim={schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true,
      task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
      receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
      receiver_stages:['post_idle_composer_pattern_verified'],receiver_send_attempted:false,
      binding:{...baseBinding,phase:'PlanReady',codex_wake_target_source:'REGISTERED_TASK_BINDING'},
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}};
    fs.writeFileSync(claimFile,JSON.stringify(claim));
    let calls=0,captured;
    const completed=runClaim(claimFile,{wakerPath:waker,dataRoot:root,
      escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,
      spawnSyncFn:()=>({status:4,stdout:'{"code":"COMPOSER_NOT_EMPTY","ok":false,"send_attempted":false}\n',
        stderr:'UIA_WAKE_STAGE:post_idle_composer_pattern_verified\n'}),
      escalateContinuationRequired:(c,f)=>{calls++;captured={c,f};return {ok:true,code:'GITHUB_COMMENT_CREATED_UNREAD',
        event_message_id:uuidB,system_event_message_id:uuidC,comment_id:91};}});
    assert.equal(completed.status,'COMPOSER_NOT_EMPTY');
    assert.equal(calls,1);
    assert.equal(captured.f,claimFile);
    assert.equal(captured.c.receiver_send_attempted,false);
    assert.equal(completed.dispatcher_continuation.code,'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(completed.dispatcher_continuation.recipient_received,false);
  });
  check('real runClaim trigger never emits continuation on UNKNOWN or confirmed wake',()=>{
    const unknownFile=path.join(root,require('node:crypto').createHash('sha256').update(['DOT_INFRA_HOOK_TEST_20261218','PlanReady',uuidA,uuidC].join('\n')).digest('hex')+'.d.json');
    fs.writeFileSync(unknownFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
      binding:{...baseBinding,phase:'PlanReady',codex_wake_target_source:'REGISTERED_TASK_BINDING'},
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    let calls=0;
    runClaim(unknownFile,{wakerPath:waker,dataRoot:root,
      escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,
      spawnSyncFn:()=>({status:4,stdout:'{"code":"SEND_UNCERTAIN_NO_RETRY","ok":false}\n',stderr:''}),
      escalateContinuationRequired:()=>{calls++;}});
    const confirmedFile=path.join(root,require('node:crypto').createHash('sha256').update(['DOT_INFRA_HOOK_TEST_20261218','PlanReady',uuidA,uuidC].join('\n')).digest('hex')+'.e.json');
    fs.writeFileSync(confirmedFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
      binding:{...baseBinding,phase:'PlanReady',codex_wake_target_source:'REGISTERED_TASK_BINDING'},
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    runClaim(confirmedFile,{wakerPath:waker,dataRoot:root,
      escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,
      spawnSyncFn:()=>({status:0,stdout:'{"code":"UIA_WAKE_CONFIRMED","ok":true,"send_attempted":true}\n',
        stderr:'UIA_WAKE_STAGE:uia_send_button_invoke_start\nUIA_WAKE_STAGE:message_marker_readback_verified\n'}),
      escalateContinuationRequired:()=>{calls++;}});
    assert.equal(calls,0);
  });
  check('admission lock is released before synchronous receiver idle waiting while exclusive claim stays durable',()=>{
    const dataRoot=setup();
    let lockDuringReceiver=null;
    let claimDuringReceiver=null;
    let passedRoot=null;
    const result=consume(event,{dataRoot,wakerPath:waker,
      runClaimOptions:{escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,
        escalateContinuationRequired:false,
        spawnSyncFn:(exe,args,opts)=>{
          lockDuringReceiver=fs.existsSync(runtimeQuiescence.lockPath(dataRoot));
          passedRoot=opts.env.CONTROLLER_LOOP_ROOT;
          const claimDir=path.join(dataRoot,'state','cursor-wake-event-claims');
          const names=fs.readdirSync(claimDir).filter(x=>x.endsWith('.json'));
          claimDuringReceiver=JSON.parse(fs.readFileSync(path.join(claimDir,names[0]),'utf8'));
          return {status:0,stdout:'{"code":"VALIDATED_NO_SEND","ok":true}\n',stderr:''};
        }}});
    assert.equal(result.status,'VALIDATED_NO_SEND');
    assert.equal(lockDuringReceiver,false);
    assert.equal(passedRoot,dataRoot);
    assert.equal(claimDuringReceiver.status,'WAKE_RECEIVER_RUNNING_NO_RETRY');
    assert.equal(claimDuringReceiver.no_retry,true);
    assert.equal(fs.existsSync(runtimeQuiescence.lockPath(dataRoot)),false);
  });
  check('maintenance and binding changes are rejected at the runClaim send boundary without spawning receiver',()=>{
    const maintRoot=setup();
    const key=require('node:crypto').createHash('sha256').update([baseBinding.task_token,baseBinding.phase,uuidA,uuidC].join('\n')).digest('hex');
    const claimFile=path.join(maintRoot,'state','cursor-wake-event-claims',key+'.json');
    fs.mkdirSync(path.dirname(claimFile),{recursive:true});
    const claim={schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',no_retry:true,
      task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:baseBinding.phase,
      conversation_id:uuidA,generation_id:uuidC,workspace:baseBinding.expected_workspace,model:baseBinding.expected_model,
      binding:baseBinding,event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}};
    fs.writeFileSync(claimFile,JSON.stringify(claim));
    runtimeQuiescence.begin(maintRoot,{reason:'TEST_MAINTENANCE_BOUNDARY'});
    let spawned=0;
    const maintRes=runClaim(claimFile,{dataRoot:maintRoot,wakerPath:waker,enforceSendBoundary:true,
      escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,escalateContinuationRequired:false,
      spawnSyncFn:()=>{spawned++;return {status:0,stdout:'{}',stderr:''}}});
    assert.equal(maintRes.status,'RUNTIME_QUIESCING_NO_SEND');
    assert.equal(maintRes.receiver_send_attempted,false);
    assert.equal(spawned,0);

    const changedRoot=setup({...baseBinding,expected_model:'other-model'});
    const changedClaimFile=path.join(changedRoot,'state','cursor-wake-event-claims',key+'.json');
    fs.mkdirSync(path.dirname(changedClaimFile),{recursive:true});
    fs.writeFileSync(changedClaimFile,JSON.stringify(claim));
    const changedRes=runClaim(changedClaimFile,{dataRoot:changedRoot,wakerPath:waker,enforceSendBoundary:true,
      escalateWakeFailure:false,escalateRunnerPhaseTerminal:false,escalateContinuationRequired:false,
      spawnSyncFn:()=>{spawned++;return {status:0,stdout:'{}',stderr:''}}});
    assert.equal(changedRes.status,'CLAIM_BINDING_CHANGED_NO_SEND');
    assert.equal(changedRes.receiver_send_attempted,false);
    assert.equal(spawned,0);
  });
  check('DRAFT_READBACK_MISMATCH_NO_SEND records proven no-send cleanup metadata without message text',()=>{
    const claimFile=path.join(root,'claim-draft-mismatch-cleanup.json');
    fs.writeFileSync(claimFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
      binding:{...baseBinding,phase:'PlanReady'},
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const hash='B'.repeat(64);
    const cleared=runClaimWithoutEscalation(claimFile,{wakerPath:waker,spawnSyncFn:()=>({status:4,
      stdout:JSON.stringify({code:'DRAFT_READBACK_MISMATCH_NO_SEND',ok:false,send_attempted:false,
        machine_message_length:210,machine_message_sha256:hash,
        composer_matched_machine_message_before_cleanup:true,
        current_composer_matches_machine_message:false,draft_cleanup:'CLEARED'})+'\n',
      stderr:'UIA_WAKE_STAGE:draft_written\nUIA_WAKE_STAGE:draft_cleanup_cleared\n'})});
    assert.equal(cleared.status,'DRAFT_READBACK_MISMATCH_NO_SEND');
    assert.equal(cleared.receiver_send_attempted,false);
    assert.equal(cleared.receiver_draft_cleanup,'CLEARED');
    assert.equal(cleared.receiver_composer_matched_machine_message_before_cleanup,true);
    assert.equal(cleared.receiver_current_composer_matches_machine_message,false);
    assert.equal(cleared.receiver_machine_message_sha256,hash);

    const preservedFile=path.join(root,'claim-draft-mismatch-preserved.json');
    fs.writeFileSync(preservedFile,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
      no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
      binding:{...baseBinding,phase:'PlanReady'},
      event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
        model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
    const preserved=runClaimWithoutEscalation(preservedFile,{wakerPath:waker,spawnSyncFn:()=>({status:4,
      stdout:JSON.stringify({code:'DRAFT_READBACK_MISMATCH_NO_SEND',ok:false,send_attempted:false,
        machine_message_length:210,machine_message_sha256:hash,
        composer_matched_machine_message_before_cleanup:false,
        current_composer_matches_machine_message:false,draft_cleanup:'NOT_EXACT_DRAFT_PRESERVED'})+'\n',
      stderr:'UIA_WAKE_STAGE:draft_written\nUIA_WAKE_STAGE:draft_cleanup_not_exact_draft_preserved\n'})});
    assert.equal(preserved.receiver_send_attempted,false);
    assert.equal(preserved.receiver_draft_cleanup,'NOT_EXACT_DRAFT_PRESERVED');
    assert.equal(preserved.receiver_composer_matched_machine_message_before_cleanup,false);
  });
  check('waker script guards exact draft cleanup and send-boundary admission without holding lock during idle wait',()=>{
    const source=fs.readFileSync(path.resolve(__dirname,'../../tools/probes/codex-uia-event-waker-once.ps1'),'utf8');
    assert.match(source,/function Clear-ExactMachineDraft/);
    assert.match(source,/function Enter-SendBoundaryAdmission/);
    assert.match(source,/function Exit-SendBoundaryAdmission/);
    const idleIdx=source.indexOf('target_thread_idle_readback_complete');
    const enterIdx=source.indexOf('$sendAdmission = Enter-SendBoundaryAdmission');
    const setIdx=source.indexOf('$valuePattern.SetValue($message)');
    const exitIdx=source.indexOf('Exit-SendBoundaryAdmission $sendAdmission');
    assert.ok(idleIdx>0&&enterIdx>idleIdx&&setIdx>enterIdx&&exitIdx>setIdx);
  });
  check('SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND records false only with explicit no-send and valid hash',()=>{
    const hash='C'.repeat(64);
    const makeClaim=(name)=>{
      const f=path.join(root,name);
      fs.writeFileSync(f,JSON.stringify({schema_version:1,status:'WAKE_RECEIVER_RUNNING_NO_RETRY',
        no_retry:true,task_id:baseBinding.task_id,task_token:baseBinding.task_token,phase:'PlanReady',
        binding:{...baseBinding,phase:'PlanReady'},
        event:{hook_event_name:'afterAgentResponse',conversation_id:uuidA,generation_id:uuidC,
          model:baseBinding.expected_model,workspace_roots:[baseBinding.expected_workspace]}}));
      return f;
    };
    const explicit=runClaimWithoutEscalation(makeClaim('claim-invoke-unavail-false.json'),{wakerPath:waker,
      spawnSyncFn:()=>({status:4,stdout:JSON.stringify({code:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',
        ok:false,send_attempted:false,machine_message_sha256:hash,draft_cleanup:'CLEARED',
        current_composer_matches_machine_message:false})+'\n',stderr:'UIA_WAKE_STAGE:draft_written\n'})});
    assert.equal(explicit.receiver_send_attempted,false);
    const missingFlag=runClaimWithoutEscalation(makeClaim('claim-invoke-unavail-null.json'),{wakerPath:waker,
      spawnSyncFn:()=>({status:4,stdout:JSON.stringify({code:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',
        ok:false,machine_message_sha256:hash})+'\n',stderr:'UIA_WAKE_STAGE:draft_written\n'})});
    assert.equal(missingFlag.receiver_send_attempted,null);
    const sendStarted=runClaimWithoutEscalation(makeClaim('claim-invoke-unavail-started.json'),{wakerPath:waker,
      spawnSyncFn:()=>({status:4,stdout:JSON.stringify({code:'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND',
        ok:false,send_attempted:false,machine_message_sha256:hash})+'\n',
        stderr:'UIA_WAKE_STAGE:draft_written\nUIA_WAKE_STAGE:uia_send_button_invoke_start\n'})});
    assert.equal(sendStarted.receiver_send_attempted,true);
  });
  check('inspectDispatchState is strictly read-only and reconciles historical refusals with newer evidence',()=>{
    const isoRoot=fs.mkdtempSync(path.join(root,'dispatch-state-'));
    const token='DOT_INFRA_311_INSPECT_TEST_20261230';
    const taskId='DOT-INFRA-311-INSPECT-TEST-20261230';
    const now=Date.parse('2026-12-30T09:00:00.000Z');
    const at=(m)=>new Date(now+m*60000).toISOString();
    const put=(rel,obj)=>{
      const f=path.join(isoRoot,rel);fs.mkdirSync(path.dirname(f),{recursive:true});
      fs.writeFileSync(f,JSON.stringify(obj));
    };
    const snapshot=(dir)=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
      const full=path.join(dir,e.name);
      return e.isDirectory()?snapshot(full):[path.relative(isoRoot,full)+':'+fs.statSync(full).size];
    }).sort();
    try{
      put('state/cursor-build-refusals/'+token+'.json',{
        task_id:taskId,task_token:token,record_kind:'PRE_CLICK_REFUSAL',
        attempt:'PRE_CLICK',no_retry:true,status:'PRIMARY_CDP_VERIFY_FAILED',observed_at:at(-10)
      });
      put('state/cursor-wake-event-claims/new.json',{
        schema_version:1,status:'WAKE_CONFIRMED',no_retry:true,task_id:taskId,task_token:token,
        phase:'BuildComplete',conversation_id:uuidA,generation_id:uuidC,
        workspace:baseBinding.expected_workspace,receiver_status:'UIA_WAKE_CONFIRMED',
        receiver_ok:true,receiver_exit_code:0,receiver_send_attempted:true,
        receiver_stages:['uia_send_button_invoke_start','message_marker_readback_verified'],
        completed_at:at(-1)
      });
      const before=snapshot(isoRoot);
      const state=inspectDispatchState(isoRoot,token,{now,expectedWorkspace:baseBinding.expected_workspace});
      const after=snapshot(isoRoot);
      assert.deepEqual(after,before);
      assert.equal(state.state,'SENT_OR_RUNNING');
      assert.equal(state.delivery_outcome,'CONFIRMED');
      assert.equal(state.superseded_history.length,1);
      assert.equal(state.superseded_history[0].kind,'PRE_CLICK_REFUSAL');
      assert.equal(state.recovery_suggestion.allowed,false);

      const stale=inspectDispatchState(isoRoot,token,{now:now+10*60000,expectedWorkspace:baseBinding.expected_workspace});
      assert.equal(stale.freshness,'STALE');
      assert.equal(stale.is_live,false);
      assert.equal(stale.recovery_suggestion.allowed,false);

      const unknown=inspectDispatchState(isoRoot,'DOT_INFRA_311_UNKNOWN_TEST_20261230',{now});
      assert.equal(unknown.state,'UNKNOWN');
      assert.equal(unknown.recovery_suggestion.allowed,false);
    }finally{fs.rmSync(isoRoot,{recursive:true,force:true})}
  });
  console.log('RESULT: '+passed+' passed, 0 failed');
}
try{run()}finally{fs.rmSync(root,{recursive:true,force:true})}
