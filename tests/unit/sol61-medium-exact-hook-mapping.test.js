'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const dispatch=require('../../src/dispatch/controller-dispatch-task'),first=require('../../src/core/first-hook-profile');

test('Sol 6.1 Medium maps only the verified 272K nonfast tuple',()=>{
 const p={model:'GPT-6.1 Sol',context:'272K',reasoning:'Medium',fast:false};
 assert.equal(first.profileHash(p),'C07659116703E098E53AA71C26D97774F3773321B9F6AA56E5BE4C546C93B154');
 assert.equal(dispatch.knownHookModelId(p),'gpt-6.1-sol-medium');
 assert.equal(dispatch.hookFor({build_model_profile:p},'BuildComplete'),'gpt-6.1-sol-medium');
 for(const changed of [{reasoning:'High'},{context:'1M'},{fast:true}])
  assert.equal(dispatch.knownHookModelId({...p,...changed}),null);
});