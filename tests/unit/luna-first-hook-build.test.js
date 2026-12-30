'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {firstHookEnabled,hookFor,knownHookModelId}=require('../../src/dispatch/controller-dispatch-task.js');
const {PENDING}=require('../../src/core/first-hook-profile.js');
const luna={model:'GPT-6 Luna',context:'272K',reasoning:'High',fast:false};
const sol={model:'GPT-6.2 Sol',context:'272K',reasoning:'High',fast:false};
const m={executor:'cursor',mode:'Plan',plan_model_profile:sol,build_model_profile:luna};
test('existing Luna High build uses reviewed first hook without changing the manifest',()=>{
 assert.equal(knownHookModelId(luna),null);
 assert.equal(firstHookEnabled(m,'BuildComplete'),true);
 assert.equal(firstHookEnabled(m,'PlanReady'),false);
 assert.equal(hookFor(m,'BuildComplete',require('node:os').tmpdir(),true),PENDING);
 assert.equal(m.first_hook_observation,undefined);
});
test('no implicit observation for other profiles, contexts, efforts, or executors',()=>{
 for(const p of [{...luna,context:'1M'},sol]){
  assert.equal(firstHookEnabled({...m,build_model_profile:p},'BuildComplete'),false);
 }
 assert.equal(firstHookEnabled({...m,build_model_profile:{...luna,fast:true}},'BuildComplete'),false);
 for(const p of [{...luna,reasoning:'Extra High'}]){
  assert.throws(()=>firstHookEnabled({...m,build_model_profile:p},'BuildComplete'),/MODEL_PROFILE_UNSUPPORTED/);
 }
 assert.equal(firstHookEnabled({...m,executor:'agy-cli'},'BuildComplete'),false);
 assert.equal(firstHookEnabled({...m,mode:'DirectAgent'},'BuildComplete'),false);
});
