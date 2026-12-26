'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 os=require('node:os'),path=require('node:path');
const bindings=require('../../src/core/cursor-wake-binding-store');
const {bindingRotationTargetSha}=require('../../src/dispatch/controller-dispatch-task');
test('rotation checks prior identity but CASes the new task scope',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'binding-cas-'));
 try{
  const config=require('../../src/core/worker-pool-store').configPath(root);
  fs.mkdirSync(path.dirname(config),{recursive:true});fs.writeFileSync(config,'{}');
  const prior={task_id:'DOT-TEST-PRIOR',task_token:'DOT_TEST_PRIOR_20261226',phase:'BuildComplete',
   expected_workspace:'D:\\prior',state:'SETTLED',no_retry:true};
  const next={...prior,task_id:'DOT-TEST-NEXT',task_token:'DOT_TEST_NEXT_20261226',
   expected_workspace:'D:\\next',phase:'PlanReady',state:'ARMED'};
  const saved=bindings.writeTaskBinding(root,prior).binding;
  const expected=bindingRotationTargetSha(root,saved,next.task_token);
  assert.equal(expected,bindings.bindingDigest(null));
  bindings.writeTaskBinding(root,next,{expectedTaskSha256:expected});
  assert.throws(()=>bindings.writeTaskBinding(root,next,{expectedTaskSha256:expected}),/TASK_WAKE_BINDING_CHANGED_NO_RETRY/);
  assert.equal(bindingRotationTargetSha(root,saved,saved.task_token),bindings.bindingDigest(saved));
  bindings.writeTaskBinding(root,{...saved,phase:'PlanReady'},{expectedTaskSha256:bindings.bindingDigest(saved)});
  assert.throws(()=>bindingRotationTargetSha(root,saved,next.task_token),/PRIOR_WAKE_BINDING_CHANGED_NO_RETRY/);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
