'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const dispatch=require('../../src/dispatch/controller-dispatch-task'),first=require('../../src/core/first-hook-profile');
test('verified Sol High 272K maps only the exact native hook tuple',()=>{
 const p={model:'GPT-6.2 Sol',context:'272K',reasoning:'High',fast:false};
 assert.equal(first.profileHash(p),'26EFBAB76B9DA9C9B1D30CDA6BBAA756562B19D5DF0C25E6E63047A8EDD534E9');
 assert.equal(dispatch.knownHookModelId(p),'gpt-6.2-sol-high');
 assert.equal(dispatch.hookFor({plan_model_profile:p},'PlanReady'),'gpt-6.2-sol-high');
 assert.equal(dispatch.knownHookModelId({...p,reasoning:'Max'}),null);
 assert.equal(dispatch.knownHookModelId({...p,context:'1M'}),null);
 assert.equal(dispatch.knownHookModelId({...p,fast:true}),null);
});
