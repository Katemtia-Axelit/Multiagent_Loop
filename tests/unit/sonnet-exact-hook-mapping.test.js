'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const dispatch=require('../../src/dispatch/controller-dispatch-task.js');
const first=require('../../src/core/first-hook-profile.js');

test('reviewed Sonnet 5.6 Low profile resolves the exact native Hook ID',()=>{
 const profile={model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:false};
 assert.equal(first.profileHash(profile),'E4DC88987FE07B7090125BA681AA0B92F74DA2A766B8C06D7BFC53BD9C72AF5F');
 assert.equal(dispatch.hookModelId(profile),'claude-sonnet-5-6-low');
 assert.equal(dispatch.knownHookModelId(profile),'claude-sonnet-5-6-low');
 assert.equal(dispatch.hookFor({build_model_profile:profile},'BuildComplete',undefined,true),'claude-sonnet-5-6-low');
 assert.equal(dispatch.hookFor({build_model_profile:profile,first_hook_observation:['BuildComplete']},
  'BuildComplete',undefined,true),'claude-sonnet-5-6-low');
});

test('unreviewed profiles are not inferred from the Sonnet model name',()=>{
 const profile={model:'Claude Opus 5.6',context:'picker',reasoning:'High',fast:false};
 assert.notEqual(first.profileHash(profile),'E4DC88987FE07B7090125BA681AA0B92F74DA2A766B8C06D7BFC53BD9C72AF5F');
 assert.equal(dispatch.knownHookModelId(profile),null);
 assert.throws(()=>dispatch.hookModelId(profile),/WAKE_MODEL_ID_UNMAPPED/);
 assert.throws(()=>dispatch.hookModelId({model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:true}),
  /MODEL_PROFILE_UNSUPPORTED/);
});
