'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const EventEmitter=require('events');
const {CODE_ROOT}=require('../../src/core/paths.js');
const {
  startSendWorker,siblingScript,parseManifest,contract,preflight,run,assertControllerDispatchAuthorized
}=require('../../src/dispatch/controller-dispatch-task.js');
const {validateTask}=require('../../src/driver/cursor-primary-task-runner.js');
const {commitControllerHandover}=require('../../src/dispatcher/message-store.js');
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
  console.log(JSON.stringify({ok:true,controller_identity_tests:'PASSED'},null,2));
 }finally{if(priorMainWorkspace===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=priorMainWorkspace;fs.rmSync(ctrlRoot,{recursive:true,force:true})}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
