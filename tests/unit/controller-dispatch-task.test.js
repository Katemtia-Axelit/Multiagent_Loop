'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const EventEmitter=require('events');
const {CODE_ROOT}=require('../../src/core/paths.js');
const {
  startSendWorker,siblingScript,parseManifest,contract,preflight,run,assertControllerDispatchAuthorized
}=require('../../src/dispatch/controller-dispatch-task.js');
const {validateTask}=require('../../src/driver/cursor-primary-task-runner.js');
const {commitControllerHandover,readMessage}=require('../../src/dispatcher/message-store.js');
const {main:dispatcherCliMain}=require('../../src/dispatcher/dispatcher-cli.js');
const {buildHandoverRecord,legacyCodexIdentity,validateControllerIdentity}=require('../../src/core/controller-client-identity.js');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-worker-async-'));
 try{
  const make=(token)=>({task_token:token,task_id:'TEST-'+token,mode:'Agent'});
  const ready={sha256:'A'.repeat(64)};
  const child=new EventEmitter();child.pid=31415;child.unref=()=>{child.unrefed=true};
  let captured=null;
  const started=startSendWorker(make('TEST_DISPATCH_ASYNC_SUCCESS'),ready,{
   root,spawnFn:(exe,args,options)=>{captured={exe,args,options};setImmediate(()=>child.emit('spawn'));return child;}
  });
  assert.strictEqual(started.stage,'SUBMISSION_STARTED');
  assert.strictEqual(started.code,'PRIMARY_DISPATCH_STARTED');
  assert.strictEqual(started.receipt_pending,true);
  await wait(30);
  const runtime=JSON.parse(fs.readFileSync(started.runtime_file,'utf8'));
  assert.strictEqual(runtime.status,'STARTING');
  assert.strictEqual(runtime.supervisor_pid,null);
  assert.strictEqual(runtime.no_retry,true);
  assert.strictEqual(captured.options.detached,true);
  assert.strictEqual(captured.options.windowsHide,true);
  assert.strictEqual(captured.options.stdio,'ignore');
  assert.strictEqual(captured.args[0],path.join(CODE_ROOT,'src','dispatch','controller-dispatch-worker.js'));
  assert.strictEqual(captured.options.cwd,CODE_ROOT);
  assert.strictEqual(captured.options.env.CONTROLLER_LOOP_ROOT,root);
  assert.strictEqual(child.unrefed,true);
  assert.strictEqual(fs.existsSync(started.log_file),true);
  assert.strictEqual(runtime.supervisor_pid,null);
  assert.strictEqual(siblingScript('cursor-primary-task-runner.js'),
   path.join(CODE_ROOT,'src','driver','cursor-primary-task-runner.js'));
  assert.strictEqual(siblingScript('batch-supervisor.js',root),
   path.join(root,'batch-supervisor.js'));

  const failedChild=new EventEmitter();
  const failed=startSendWorker(make('TEST_DISPATCH_ASYNC_ERROR'),ready,{
   root,spawnFn:()=>{setImmediate(()=>failedChild.emit('error',new Error('synthetic spawn failure')));return failedChild;}
  });
  assert.strictEqual(failed.stage,'SUBMISSION_STARTED');
  await wait(30);
  const failedRuntime=JSON.parse(fs.readFileSync(failed.runtime_file,'utf8'));
  assert.strictEqual(failedRuntime.status,'SPAWN_FAILED_NO_RETRY');
  assert.match(failedRuntime.error,/synthetic spawn failure/);

  const syncFailed=startSendWorker(make('TEST_DISPATCH_ASYNC_THROW'),ready,{
   root,spawnFn:()=>{throw new Error('synthetic synchronous spawn failure')}
  });
  assert.strictEqual(syncFailed.stage,'SUBMISSION_NOT_STARTED');
  assert.strictEqual(syncFailed.code,'SPAWN_FAILED_NO_RETRY');
  const syncRuntime=JSON.parse(fs.readFileSync(syncFailed.runtime_file,'utf8'));
  assert.strictEqual(syncRuntime.status,'SPAWN_FAILED_NO_RETRY');
  console.log(JSON.stringify({ok:true,tests:[
   'supervisor detached and parent receives SUBMISSION_STARTED immediately',
   'parent leaves runtime ownership to detached supervisor and releases child handle',
   'asynchronous spawn error persisted as no-retry failure',
   'synchronous spawn failure persisted as no-retry failure'
  ]},null,2));
 }finally{fs.rmSync(root,{recursive:true,force:true})}

 // Logical controller identity compatibility + AGY controller -> Cursor Worker safe-boundary gates
 const ctrlRoot=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-ctrl-identity-')));
 const priorMainWorkspace=process.env.CONTROLLER_LOOP_WS_MAIN;
 process.env.CONTROLLER_LOOP_WS_MAIN=ctrlRoot;
 try{
  const codexThread='01a2785c-625d-79a1-b728-68899efd09e7';
  const agySession='78fd4745-df10-4597-9ec6-b49e5490259d';
  const nowIso='2026-12-28T12:00:00.000Z';
  const nowFn=()=>new Date(nowIso);
  const obsAt='2026-12-28T11:58:00.000Z';
  const body='TASK_ID: DOT-INFRA-311-TEST-20261228\n'+'Test prompt body with sufficient length for contract validation. '.repeat(4);

  const baseManifest={
   schema_version:1,
   workspace:ctrlRoot,
   task_token:'DOT_INFRA_311_CTRL_DISPATCH_20261228',
   task_id:'DOT-INFRA-311-CTRL-DISPATCH-20261228',
   batch_id:'BATCH_INFRA_311_TEST_20261228',
   purpose:'Verify logical controller identity propagation and boundary gates.',
   model_profile:{model:'GPT-6.2 Astra',context:'272K',reasoning:'High',fast:false},
   mutation:'READ_ONLY',
   allowed_write_files:[],
   deliverables:['Verify controller identity'],
   max_tool_calls:10,
   max_debug_cycles:1,
   codex_thread_id:codexThread,
   codex_thread_title:'infra-codex'
  };

  // Legacy manifest omits controller_identity and origin_controller cleanly
  const legacyM=parseManifest(JSON.stringify(baseManifest),baseManifest.task_token);
  const legacyE=contract(legacyM,body,{root:ctrlRoot});
  assert.strictEqual(legacyE.controller_identity,undefined);
  assert.strictEqual(legacyE.origin_controller,undefined);
  assert.deepStrictEqual(validateTask(legacyE),[]);

  // AGY Claude execution control rejected at parseManifest
  assert.throws(()=>parseManifest(JSON.stringify({
   ...baseManifest,
   controller_identity:{
    logical_controller_id:'ctrl:Multiagent_Loop:main',
    client_kind:'agy-cli',
    session_id:agySession,
    role_mode:'EXECUTION_CONTROL',
    model:'claude-opus-5-5-medium'
   }
  }),baseManifest.task_token),/AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL/);

  // AGY Gemini controller without original Codex target rejected
  const noCodexManifest={...baseManifest};
  delete noCodexManifest.codex_thread_id;
  delete noCodexManifest.codex_thread_title;
  assert.throws(()=>parseManifest(JSON.stringify({
   ...noCodexManifest,
   controller_identity:{
    logical_controller_id:'ctrl:Multiagent_Loop:main',
    client_kind:'agy-cli',
    session_id:agySession,
    role_mode:'EXECUTION_CONTROL',
    model:'gemini-helium-high'
   }
  }),baseManifest.task_token),/AGY_CONTROLLER_REQUIRES_ORIGINAL_CODEX_TARGET/);

  // Valid AGY Gemini controller requesting Cursor Worker carries identity + origin into contract & dispatch-auto intent
  const agyCtrl=validateControllerIdentity({
   logical_controller_id:'ctrl:Multiagent_Loop:main',
   client_kind:'agy-cli',
   session_id:agySession,
   role_mode:'EXECUTION_CONTROL',
   model:'gemini-helium-high'
  },{requireExecutionControl:true}).normalized;
  const originCtrl=legacyCodexIdentity({
   logicalControllerId:'ctrl:Multiagent_Loop:main',
   codexThreadId:codexThread
  }).normalized;
  const agyManifestObj={
   ...baseManifest,
   controller_identity:agyCtrl,
   controller_switch_evidence:{
    in_flight_checks:{active_send_intent:false,active_build_intent:false,active_turn:false},
    observations:[
     {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'weekly',observed_at:obsAt,remaining_pct:40,exhausted:false},
     {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'5h',observed_at:obsAt,remaining_pct:85,exhausted:false}
    ],
    receiver_proof:{
     verified:true,source:'CURSOR_PRIMARY_VERIFY',
     logical_controller_id:'ctrl:Multiagent_Loop:main',
     client_kind:'codex',session_id:codexThread,observed_at:obsAt,idle:true
    }
   }
  };
  const parsedAgy=parseManifest(JSON.stringify(agyManifestObj),baseManifest.task_token);
  const agyE=contract(parsedAgy,body,{root:ctrlRoot});
  assert.strictEqual(agyE.controller_identity.client_kind,'agy-cli');
  assert.strictEqual(agyE.origin_controller.session_id,codexThread);
  assert.deepStrictEqual(validateTask(agyE),[]);

  // Uncommitted handover: manifest switch evidence alone cannot establish AGY ownership
  assert.throws(()=>assertControllerDispatchAuthorized(ctrlRoot,parsedAgy,agyE,{now:nowFn}),
   /AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND/);
  assert.throws(()=>preflight(parsedAgy,agyE,{
   root:ctrlRoot,now:nowFn,prepareFn:()=>({stage:'VALIDATED',sha256:'D'.repeat(64)}),
   invokeFn:()=>{throw Error('must not invoke runner')}
  }),/AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND/);

  // Legacy Codex manifest remains allowed without a control record
  assert.strictEqual(assertControllerDispatchAuthorized(ctrlRoot,legacyM,legacyE,{now:nowFn}).mode,'LEGACY_CODEX');

  // Forged quotaEvaluation allow flag without quotaInput is rejected
  const handoverRec=buildHandoverRecord({
   projectId:'Multiagent_Loop',
   logicalControllerId:'ctrl:Multiagent_Loop:main',
   handoverEpoch:1,
   boundaryKind:'QUOTA_SAFE_PAUSE',
   originController:originCtrl,
   fromController:originCtrl,
   toController:agyCtrl,
   inFlightChecks:{active_send_intent:false,active_build_intent:false,active_turn:false},
   receiverProof:{
    verified:true,source:'AGY_PROBE',logical_controller_id:'ctrl:Multiagent_Loop:main',
    client_kind:'agy-cli',session_id:agySession,observed_at:obsAt,idle:true
   },
   quotaEvidenceRef:'CODEX_8PCT_AGY_40PCT',
   reasonCode:'CODEX_WEEKLY_THRESHOLD_REACHED',
   recordedAt:nowIso
  });
  const forgedCommit=commitControllerHandover(handoverRec,{
   dataRoot:ctrlRoot,quotaEvaluation:{allow:true},now:()=>nowIso
  });
  assert.strictEqual(forgedCommit.ok,false);
  assert.strictEqual(forgedCommit.code,'CONTROLLER_QUOTA_AUTHORIZATION_REQUIRED_NO_SWITCH');

  // Commit durable handover with genuine policy input so AGY Gemini is sole active acting controller
  assert.strictEqual(commitControllerHandover(handoverRec,{
   dataRoot:ctrlRoot,
   quotaInput:{
    observations:[
     {source:'CODEX_USAGE_REPORT',client_kind:'codex',window:'weekly',observed_at:obsAt,remaining_pct:8,exhausted:false},
     {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'weekly',observed_at:obsAt,remaining_pct:40,exhausted:false},
     {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'5h',observed_at:obsAt,remaining_pct:85,exhausted:false}
    ]
   },
   now:()=>nowIso
  }).ok,true);

  // Wrong AGY owner session is blocked even with a committed handover record
  const wrongAgyManifest=parseManifest(JSON.stringify({
   ...agyManifestObj,
   controller_identity:{...agyCtrl,session_id:'99999999-9999-4999-8999-999999999999'}
  }),baseManifest.task_token);
  assert.throws(()=>assertControllerDispatchAuthorized(ctrlRoot,wrongAgyManifest,contract(wrongAgyManifest,body,{root:ctrlRoot}),{now:nowFn}),
   /AGY_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND/);

  // Non-quiescent switch evidence fails closed at preflight/run without writing intent
  const staleManifest={
   ...parsedAgy,
   controller_switch_evidence:{
    ...parsedAgy.controller_switch_evidence,
    in_flight_checks:{active_send_intent:true,active_build_intent:false,active_turn:false}
   }
  };
  assert.throws(()=>assertControllerDispatchAuthorized(ctrlRoot,staleManifest,agyE,{now:nowFn}),
   /SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER/);
  assert.throws(()=>preflight(staleManifest,agyE,{
   root:ctrlRoot,now:nowFn,prepareFn:()=>({stage:'VALIDATED',sha256:'D'.repeat(64)}),
   invokeFn:()=>{throw Error('must not invoke runner')}
  }),/SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER/);

  // Old Codex controller is blocked from simultaneous dispatch while AGY holds control
  const codexCompeting=parseManifest(JSON.stringify({
   ...baseManifest,
   controller_identity:originCtrl
  }),baseManifest.task_token);
  assert.throws(()=>assertControllerDispatchAuthorized(ctrlRoot,codexCompeting,contract(codexCompeting,body,{root:ctrlRoot}),{now:nowFn}),
   /CODEX_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND/);

  // Mocked preflight & run (zero live send) carry controller_identity + origin_controller into dispatch-auto intent
  let spawned=false;
  const runRes=run(parsedAgy,agyE,{
   root:ctrlRoot,
   now:nowFn,
   preflightFn:()=>({stage:'PREFLIGHT',sha256:'D'.repeat(64),report:{}}),
   startWorkerFn:(m,ready)=>{spawned=true;return {stage:'SUBMISSION_STARTED',task_token:m.task_token,sha256:ready.sha256};}
  });
  assert.strictEqual(spawned,true);
  assert.strictEqual(runRes.stage,'SUBMISSION_STARTED');
  const savedIntent=JSON.parse(fs.readFileSync(path.join(ctrlRoot,'state','dispatch-auto',baseManifest.task_token+'.json'),'utf8'));
  assert.strictEqual(savedIntent.controller_identity.client_kind,'agy-cli');
  assert.strictEqual(savedIntent.controller_identity.session_id,agySession);
  assert.strictEqual(savedIntent.origin_controller.session_id,codexThread);
  assert.strictEqual(savedIntent.status,'SEND_INTENT_NO_AUTO_RETRY');

  // Forged target_receiver inside AGY controller evidence cannot spoof receiver proof
  const spoofedReceiverManifest={
   ...parsedAgy,
   controller_switch_evidence:{
    ...parsedAgy.controller_switch_evidence,
    target_receiver:agyCtrl,
    receiver_proof:{
     verified:true,source:'SELF_PROOF',
     logical_controller_id:'ctrl:Multiagent_Loop:main',
     client_kind:'agy-cli',session_id:agySession,observed_at:obsAt,idle:true
    }
   }
  };
  assert.throws(()=>assertControllerDispatchAuthorized(ctrlRoot,spoofedReceiverManifest,agyE,{now:nowFn}),
   /AGY_CONTROLLER_TARGET_RECEIVER_MISMATCH_NO_SEND/);

  // Dispatcher CLI isolated dataRoot + AGY controller continuation/readback/processed without synthetic identity_bound leakage
  const badCommitPath=path.join(ctrlRoot,'bad-commit.json');
  fs.writeFileSync(badCommitPath,'null\n','utf8');
  const badCommitRes=dispatcherCliMain(['commit-controller-handover',badCommitPath],{dataRoot:ctrlRoot,now:nowFn});
  assert.strictEqual(badCommitRes.ok,false);
  assert.strictEqual(badCommitRes.code,'CONTROLLER_COMMIT_INPUT_INVALID');
  assert.strictEqual(badCommitRes.no_retry,true);

  const msgId='22222222-3333-4444-8555-666666666666';
  const msgPayload={
   schema_version:1,
   message_id:msgId,
   kind:'system_event',
   source:{role:'runner',id:'cursor-hook-wake-consumer'},
   target:{role:'sub_controller',id:agySession},
   project_id:'Multiagent_Loop',
   task_id:baseManifest.task_id,
   controller_identity:agyCtrl,
   origin_controller:originCtrl,
   body:JSON.stringify({
    project_id:'Multiagent_Loop',
    task_id:baseManifest.task_id,
    task_token:baseManifest.task_token,
    controller_identity:agyCtrl,
    origin_controller:originCtrl
   })
  };
  const envFile=path.join(ctrlRoot,'agy-msg-envelope.json');
  fs.writeFileSync(envFile,JSON.stringify(msgPayload,null,2)+'\n','utf8');
  const ingestRes=dispatcherCliMain(['ingest',envFile],{dataRoot:ctrlRoot,now:()=>nowIso});
  assert.strictEqual(ingestRes.ok,true);
  const offlineRes=dispatcherCliMain(['agy-controller-continuation',msgId],{
   dataRoot:ctrlRoot,offlineBlock:true,now:()=>nowIso
  });
  assert.strictEqual(offlineRes.ok,false);
  assert.strictEqual(offlineRes.code,'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
  assert.strictEqual(offlineRes.recipient_received,false);

  const sendRes=dispatcherCliMain(['agy-controller-continuation',msgId],{
   dataRoot:ctrlRoot,
   offlineBlock:false,
   now:()=>nowIso,
   runAgyCli:()=>({
    status:0,
    stdout:[
     JSON.stringify({type:'init',conversation_id:agySession,model:'gemini-helium-high'}),
     JSON.stringify({type:'result',status:'SUCCESS',is_error:false,conversation_id:agySession,model:'gemini-helium-high'})
    ].join('\n'),
    stderr:''
   })
  });
  assert.strictEqual(sendRes.ok,true);
  assert.strictEqual(sendRes.code,'AGY_CONTINUATION_ACCEPTED_UNVERIFIED');
  assert.strictEqual(sendRes.receipt_levels.L0_TOOL_ACCEPTED,true);
  assert.strictEqual(sendRes.recipient_received,false);
  assert.strictEqual(sendRes.recipient_processed,false);

  const cliReadRes=dispatcherCliMain(['read',msgId],{dataRoot:ctrlRoot});
  assert.strictEqual(cliReadRes.ok,true);
  assert.strictEqual(cliReadRes.record.delivery_state,'AGY_CONTINUATION_ACCEPTED_UNVERIFIED');
  const diskAfterSend=JSON.parse(fs.readFileSync(path.join(ctrlRoot,'dispatcher','messages',msgId+'.json'),'utf8'));
  assert.strictEqual(Object.hasOwn(diskAfterSend,'identity_bound'),false);

  const readbackRes=dispatcherCliMain([
   'agy-controller-continuation-readback',msgId,agySession,'resp-001','evt-001',ingestRes.final_body_sha256
  ],{dataRoot:ctrlRoot,now:()=>nowIso});
  assert.strictEqual(readbackRes.ok,true);
  assert.strictEqual(readbackRes.code,'NATIVE_RECIPIENT_READBACK_CONFIRMED');
  assert.strictEqual(readbackRes.receipt_levels.L3_EXACT_READBACK,true);
  assert.strictEqual(readbackRes.recipient_received,true);
  assert.strictEqual(readbackRes.recipient_processed,false);
  const diskAfterReadback=JSON.parse(fs.readFileSync(path.join(ctrlRoot,'dispatcher','messages',msgId+'.json'),'utf8'));
  assert.strictEqual(Object.hasOwn(diskAfterReadback,'identity_bound'),false);

  const processedRes=dispatcherCliMain([
   'agy-controller-continuation-processed',msgId,'resp-001','resp-001'
  ],{dataRoot:ctrlRoot,now:()=>nowIso});
  assert.strictEqual(processedRes.ok,true);
  assert.strictEqual(processedRes.code,'NATIVE_INGRESS_PROCESSED');
  assert.strictEqual(processedRes.recipient_received,true);
  assert.strictEqual(processedRes.recipient_processed,true);
  const diskAfterProc=JSON.parse(fs.readFileSync(path.join(ctrlRoot,'dispatcher','messages',msgId+'.json'),'utf8'));
  assert.strictEqual(Object.hasOwn(diskAfterProc,'identity_bound'),false);
  assert.strictEqual(readMessage(msgId,{dataRoot:ctrlRoot}).ok,true);

  console.log(JSON.stringify({ok:true,controller_identity_tests:'PASSED'},null,2));
 }finally{if(priorMainWorkspace===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=priorMainWorkspace;fs.rmSync(ctrlRoot,{recursive:true,force:true})}

 // Ordinary new AGY Worker dispatch wiring: native probeUsage gate (>50% weekly, >0 5h, Claude consultation-only, UNKNOWN fail-closed)
 const ordRoot=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-ord-agy-')));
 const priorOrdWorkspace=process.env.CONTROLLER_LOOP_WS_MAIN;
 process.env.CONTROLLER_LOOP_WS_MAIN=ordRoot;
 try{
  const nowIso='2026-12-28T12:00:00.000Z';
  const nowFn=()=>new Date(nowIso);
  const obsAt='2026-12-28T11:58:00.000Z';
  const body='TASK_ID: DOT-INFRA-311-ORD-20261228\n'+'Test prompt body with sufficient length for ordinary AGY dispatch validation. '.repeat(4);
  const mkOrdManifest=(overrides={})=>({
   schema_version:1,
   workspace:ordRoot,
   task_token:overrides.task_token||'DOT_INFRA_311_ORD_DISPATCH_20261228',
   task_id:overrides.task_id||'DOT-INFRA-311-ORD-20261228',
   batch_id:'BATCH_INFRA_311_ORD_20261228',
   purpose:'Verify native AGY usage probe wiring on ordinary dispatch.',
   mode:'Plan',
   plan_token:overrides.plan_token||'DOT_INFRA_311_ORD_PLAN_20261228',
   plan_model_profile:{model:'Gemini Helium',context:'default',reasoning:'High',fast:false},
   build_model_profile:{model:'Gemini Hydrogen',context:'default',reasoning:'High',fast:false},
   mutation:'READ_ONLY',
   allowed_write_files:[],
   deliverables:['Verify ordinary AGY quota gate'],
   max_tool_calls:10,
   max_debug_cycles:1,
   ...overrides
  });
  const mkProbe=(weeklyPct,fiveHourPct,probeObsAt=obsAt)=>({
   ok:true,
   status:'OBSERVED',
   code:'AGY_USAGE_OBSERVED',
   source:'AGY_CLI_USAGE_JSON',
   observed_at:probeObsAt,
   evidence_sha256:crypto.createHash('sha256').update(`${weeklyPct}:${fiveHourPct}:${probeObsAt}`).digest('hex').toUpperCase(),
   observations:[
    {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'weekly',observed_at:probeObsAt,remaining_pct:weeklyPct,exhausted:weeklyPct===0},
    {source:'AGY_CLI_USAGE_JSON',client_kind:'agy-cli',group:'gemini',window:'5h',observed_at:probeObsAt,remaining_pct:fiveHourPct,exhausted:fiveHourPct===0}
   ],
   groups:{gemini:{weekly:{remaining_pct:weeklyPct,exhausted:weeklyPct===0,reset_at:null},'5h':{remaining_pct:fiveHourPct,exhausted:fiveHourPct===0,reset_at:null}}}
  });

  // 1) Legacy Cursor task never triggers probeUsageFn
  const curM=parseManifest(JSON.stringify({
   schema_version:1,workspace:ordRoot,task_token:'DOT_INFRA_311_CUR_ONLY_20261228',
   task_id:'DOT-INFRA-311-CUR-20261228',batch_id:'BATCH_INFRA_311_ORD_20261228',
   purpose:'Verify legacy Cursor manifest does not trigger AGY probe.',
   model_profile:{model:'GPT-6.2 Astra',context:'272K',reasoning:'High',fast:false},
   mutation:'READ_ONLY',allowed_write_files:[],deliverables:['No AGY probe'],max_tool_calls:5,max_debug_cycles:0
  }),'DOT_INFRA_311_CUR_ONLY_20261228');
  const curE=contract(curM,body,{root:ordRoot});
  let probeCalls=0;
  assertControllerDispatchAuthorized(ordRoot,curM,curE,{
   now:nowFn,probeUsageFn:()=>{probeCalls++;throw Error('must not probe Cursor');}
  });
  assert.strictEqual(probeCalls,0);

  // 2) Denied ordinary AGY dispatches: <=50% weekly, 5h exhausted, UNKNOWN probe, stale probe, Claude execution
  const ordM=parseManifest(JSON.stringify(mkOrdManifest()),'DOT_INFRA_311_ORD_DISPATCH_20261228');
  const ordE=contract(ordM,body,{root:ordRoot});
  assert.throws(()=>assertControllerDispatchAuthorized(ordRoot,ordM,ordE,{
   now:nowFn,probeUsageFn:()=>mkProbe(50,80)
  }),/AGY_GEMINI_WEEKLY_RESERVE_PROTECTED/);
  assert.throws(()=>assertControllerDispatchAuthorized(ordRoot,ordM,ordE,{
   now:nowFn,probeUsageFn:()=>mkProbe(75,0)
  }),/AGY_GEMINI_5H_QUOTA_EXHAUSTED/);
  assert.throws(()=>assertControllerDispatchAuthorized(ordRoot,ordM,ordE,{
   now:nowFn,probeUsageFn:()=>({ok:false,status:'UNKNOWN',code:'AGY_BINARY_NOT_FOUND',observations:[]})
  }),/AGY_GEMINI_USAGE_PROBE_UNKNOWN_NO_SEND/);
  assert.throws(()=>assertControllerDispatchAuthorized(ordRoot,ordM,ordE,{
   now:nowFn,probeUsageFn:()=>{throw Error('spawn failed');}
  }),/AGY_GEMINI_USAGE_PROBE_UNKNOWN_NO_SEND/);
  assert.throws(()=>assertControllerDispatchAuthorized(ordRoot,ordM,ordE,{
   now:nowFn,probeUsageFn:()=>mkProbe(80,80,'2026-12-28T10:00:00.000Z')
  }),/AGY_GEMINI_WEEKLY_QUOTA_UNKNOWN_OR_STALE/);

  const claudeM=parseManifest(JSON.stringify(mkOrdManifest({
   task_token:'DOT_INFRA_311_ORD_CLAUDE_20261228',
   task_id:'DOT-INFRA-311-ORD-CLAUDE-20261228',
   plan_token:'DOT_INFRA_311_ORD_CLAUDE_PLAN_20261228',
   plan_model_profile:{model:'Claude Opus 5.5',context:'default',reasoning:'Medium',fast:false},
   build_model_profile:{model:'Claude Sonnet 5.5',context:'default',reasoning:'Medium',fast:false}
  })),'DOT_INFRA_311_ORD_CLAUDE_20261228');
  const claudeE=contract(claudeM,body,{root:ordRoot});
  let claudeProbeCalls=0;
  assert.throws(()=>run(claudeM,claudeE,{
   root:ordRoot,now:nowFn,
   probeUsageFn:()=>{claudeProbeCalls++;return mkProbe(90,90);},
   preflightFn:()=>{throw Error('must not preflight Claude execution');},
   startWorkerFn:()=>{throw Error('must not start Claude worker');}
  }),/AGY_CLAUDE_CONSULTATION_ONLY_NO_EXECUTION/);
  assert.strictEqual(claudeProbeCalls,0);
  assert.strictEqual(fs.existsSync(path.join(ordRoot,'state','dispatch-auto',claudeM.task_token+'.json')),false);

  // 3) Allowed ordinary AGY dispatch (>50% weekly & positive 5h): single probe in run(), quota_gate persisted in dispatch-auto
  let ordProbeCalls=0;
  let ordWorkerStarted=false;
  const ordRun=run(ordM,ordE,{
   root:ordRoot,
   now:nowFn,
   probeUsageFn:()=>{ordProbeCalls++;return mkProbe(64.19,75.5);},
   preflightFn:(mm,ee,opts)=>preflight(mm,ee,{
    ...opts,
    prepareFn:()=>({stage:'VALIDATED',sha256:'E'.repeat(64)}),
    invokeFn:()=>({stage:'PREFLIGHT',code:'READY_FOR_AGY_CLI_DISPATCH',sha256:'E'.repeat(64),report:{}})
   }),
   startWorkerFn:(mm,ready)=>{ordWorkerStarted=true;return {stage:'SUBMISSION_STARTED',task_token:mm.task_token,sha256:ready.sha256};}
  });
  assert.strictEqual(ordRun.stage,'SUBMISSION_STARTED');
  assert.strictEqual(ordWorkerStarted,true);
  assert.strictEqual(ordProbeCalls,1);
  const ordIntent=JSON.parse(fs.readFileSync(path.join(ordRoot,'state','dispatch-auto',ordM.task_token+'.json'),'utf8'));
  assert.strictEqual(ordIntent.quota_gate.decision_code,'AGY_GEMINI_WORKER_DISPATCH_ALLOWED');
  assert.strictEqual(ordIntent.quota_gate.weekly_remaining_pct,64.19);
  assert.strictEqual(ordIntent.quota_gate.five_hour_remaining_pct,75.5);
  assert.strictEqual(ordIntent.quota_gate.reserve_pct,50);
  assert.strictEqual(ordIntent.quota_gate.source,'AGY_CLI_USAGE_JSON');
  console.log(JSON.stringify({ok:true,ordinary_agy_quota_wiring_tests:'PASSED'},null,2));
 }finally{if(priorOrdWorkspace===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=priorOrdWorkspace;fs.rmSync(ordRoot,{recursive:true,force:true})}

 // Reviewed revision 0045 shape: original EXPECTED_GENERATION_PLAN_BINDING_MISSING +
 // revision DRAFT_READBACK_MISMATCH_NO_SEND both proven NOT_SENT -> arm selects exact revision and retains both claims.
 const revRoot=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-rev-0045-')));
 try{
  const {reviewedRevisionWithoutWake}=require('../../src/dispatch/controller-dispatch-task.js');
  const token='DOT_INFRA_REV_0045_TEST_20261229',id='DOT-INFRA-REV-0045-TEST-20261229',
   planToken='DOT_INFRA_REV_0045_PLAN_20261229',
   cid='11111111-1111-4111-8111-111111111111',origGen='22222222-2222-4222-8222-222222222222',
   revGen='33333333-3333-4333-8333-333333333333',thread='44444444-4444-4444-8444-444444444444',
   workspace=path.join(revRoot,'ws'),model='gpt-6.2-astra-max';
  const baseClaim=(generation,status)=>({phase:'PlanReady',task_id:id,task_token:token,no_retry:true,
   conversation_id:cid,generation_id:generation,model,workspace,
   event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:generation,model,workspace_roots:[workspace]},
   binding:{task_id:id,task_token:token,plan_token:planToken,codex_thread_id:thread,expected_model:model,expected_workspace:workspace,conversation_id:null},
   status,receiver_status:status,receiver_ok:false,receiver_send_method:null});
  const origClaim={...baseClaim(origGen,'EXPECTED_GENERATION_PLAN_BINDING_MISSING'),receiver_exit_code:3,
   receiver_send_attempted:false,claimed_at:'2026-12-29T00:00:00Z',completed_at:'2026-12-29T00:00:01Z',
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified']};
  const revClaim={...baseClaim(revGen,'DRAFT_READBACK_MISMATCH_NO_SEND'),receiver_exit_code:4,
   receiver_send_attempted:false,claimed_at:'2026-12-29T00:00:02Z',completed_at:'2026-12-29T00:00:03Z',
   receiver_stages:['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','target_thread_and_composer_verified','post_idle_composer_pattern_verified',
    'draft_written','draft_cleanup_cleared']};
  const m={task_id:id,task_token:token,plan_token:planToken},e={workspace},
   binding={codex_thread_id:thread,phase:'PlanReady'},proven={conversation_id:cid,generation_id:revGen};
  const selected=reviewedRevisionWithoutWake(revRoot,m,e,binding,[origClaim,revClaim],model,proven);
  assert.ok(selected);
  assert.strictEqual(selected.generation_id,revGen);
  assert.strictEqual(selected.revision_claim_selection.selected_claim_sha256,
   crypto.createHash('sha256').update(JSON.stringify(revClaim)).digest('hex').toUpperCase());
  assert.deepStrictEqual(selected.revision_claim_selection.excluded_claim_sha256,
   [crypto.createHash('sha256').update(JSON.stringify(origClaim)).digest('hex').toUpperCase()]);
  // Reject unknown/uncertain send, send_attempted=true, draft_readback_verified, or duplicate generation.
  assert.strictEqual(reviewedRevisionWithoutWake(revRoot,m,e,binding,[origClaim,{...revClaim,receiver_send_attempted:true}],model,proven),null);
  assert.strictEqual(reviewedRevisionWithoutWake(revRoot,m,e,binding,[origClaim,{...revClaim,status:'SEND_UNCERTAIN_NO_RETRY',receiver_status:'SEND_UNCERTAIN_NO_RETRY'}],model,proven),null);
  assert.strictEqual(reviewedRevisionWithoutWake(revRoot,m,e,binding,[origClaim,{...revClaim,receiver_stages:[...revClaim.receiver_stages,'draft_readback_verified']}],model,proven),null);
  assert.strictEqual(reviewedRevisionWithoutWake(revRoot,m,e,binding,[origClaim,revClaim,{...revClaim}],model,proven),null);
  console.log(JSON.stringify({ok:true,reviewed_revision_0045_tests:'PASSED'},null,2));
 }finally{fs.rmSync(revRoot,{recursive:true,force:true})}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
