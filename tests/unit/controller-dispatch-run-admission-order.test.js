'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const runtimeQuiescence=require('../../src/core/runtime-quiescence.js');
const {run}=require('../../src/dispatch/controller-dispatch-task.js');

const profile={model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true};
const task={task_token:'TEST_RUN_ADMISSION_ORDER_20261222',task_id:'TEST-RUN-ADMISSION-ORDER',
 batch_id:'TEST_RUN_ADMISSION_ORDER_BATCH',mode:'Agent',model_profile:profile};
const envelope={mode:'Agent'};

test('run performs primary preflight before acquiring the intent admission lease',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-run-admission-order-'));
 try{
  let preflightCount=0,startCount=0;
  const ready={sha256:'A'.repeat(64)};
  const result=run(task,envelope,{
   root,
   preflightFn:(_task,_envelope,{root:actualRoot})=>{
    preflightCount++;
    return runtimeQuiescence.withAdmission(actualRoot,'simulated-primary-preflight',()=>ready);
   },
   startWorkerFn:(_task,_ready,{root:actualRoot})=>{
    startCount++;
    assert.equal(fs.existsSync(runtimeQuiescence.lockPath(actualRoot)),false,
     'detached worker starts only after parent releases admission');
    return {stage:'SUBMISSION_STARTED'};
   }
  });
  assert.equal(result.stage,'SUBMISSION_STARTED');
  assert.equal(preflightCount,1);
  assert.equal(startCount,1);
  const intent=JSON.parse(fs.readFileSync(path.join(root,'state','dispatch-auto',task.task_token+'.json'),'utf8'));
  assert.equal(intent.status,'SEND_INTENT_NO_AUTO_RETRY');
  assert.equal(intent.task_id,task.task_id);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('maintenance closing after preflight prevents intent and worker start',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-run-maintenance-race-'));
 try{
  let startCount=0;
  assert.throws(()=>run(task,envelope,{
   root,
   preflightFn:()=>{
    runtimeQuiescence.begin(root,{reason:'TEST_CUTOVER',operator:'test'});
    return {sha256:'B'.repeat(64)};
   },
   startWorkerFn:()=>{startCount++;return {stage:'SUBMISSION_STARTED'}}
  }),/RUNTIME_QUIESCING_NO_SEND/);
  assert.equal(startCount,0);
  assert.equal(fs.existsSync(path.join(root,'state','dispatch-auto',task.task_token+'.json')),false,
   'maintenance gate is rechecked before a durable send intent');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
