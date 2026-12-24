'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const store=require('../../src/core/worker-pool-store.js');
const {run}=require('../../src/dispatch/controller-dispatch-task.js');

test('detached dispatch retains its exact slot until task settlement',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-lease-'));
 const old=process.env.CONTROLLER_LOOP_WS_MAIN;
 const workspace=path.join(base,'workspace'),root=path.join(base,'data');
 fs.mkdirSync(workspace);fs.mkdirSync(root);process.env.CONTROLLER_LOOP_WS_MAIN=workspace;
 const resource={worker_id:'infra-worker',project_id:'infra',workspace_id:'main',
  workspace_path:workspace,controller_id:'infra-controller',source_controller_id:'main-controller',
  target_controller_id:'infra-controller',session_scope:'isolated',status:'REGISTERED'};
 const profile={model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false};
 const m={task_token:'DOT_TEST_LEASE_1234567890',task_id:'DOT-TEST-LEASE-1234567890',
  mode:'Plan',model_profile:profile};
 const e={...m,workspace};
 try{
  store.writeConfig(root,{schema_version:1,capacity:1,resources:[resource]});
  const result=run(m,e,{root,preflightFn:()=>({sha256:'test-digest'}),
   prepareBindingFn:()=>assert.equal(store.readLease(root,resource.worker_id).task_token,m.task_token),
   startWorkerFn:()=>{
    assert.equal(store.readLease(root,resource.worker_id).task_token,m.task_token);
    assert.ok(fs.existsSync(path.join(root,'state','dispatch-auto',m.task_token+'.json')));
    return {stage:'TEST_ONLY'};
   }});
  assert.equal(result.stage,'TEST_ONLY');
  assert.equal(store.readLease(root,resource.worker_id).state,'ACTIVE');
 }finally{
  if(old===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=old;
  fs.rmSync(base,{recursive:true,force:true});
 }
});

test('failed binding preparation releases the unused slot',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-lease-fail-'));
 const old=process.env.CONTROLLER_LOOP_WS_MAIN;
 const workspace=path.join(base,'workspace'),root=path.join(base,'data');
 fs.mkdirSync(workspace);fs.mkdirSync(root);process.env.CONTROLLER_LOOP_WS_MAIN=workspace;
 const resource={worker_id:'infra-worker',project_id:'infra',workspace_id:'main',
  workspace_path:workspace,controller_id:'infra-controller',source_controller_id:'main-controller',
  target_controller_id:'infra-controller',session_scope:'isolated',status:'REGISTERED'};
 const m={task_token:'DOT_TEST_LEASE_1234567891',task_id:'DOT-TEST-LEASE-1234567891',
  mode:'Plan',model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}};
 try{
  store.writeConfig(root,{schema_version:1,capacity:1,resources:[resource]});
  assert.throws(()=>run(m,{...m,workspace},{root,preflightFn:()=>({sha256:'test'}),
   prepareBindingFn:()=>{throw Error('TEST_PREPARATION_FAILED')},
   startWorkerFn:()=>{throw Error('MUST_NOT_START')}}),/TEST_PREPARATION_FAILED/);
  assert.equal(store.readLease(root,resource.worker_id),null);
 }finally{
  if(old===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=old;
  fs.rmSync(base,{recursive:true,force:true});
 }
});
