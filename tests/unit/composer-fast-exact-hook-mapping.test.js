'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const dispatch=require('../../src/dispatch/controller-dispatch-task');
test('Composer Fast maps only the observed exact profile',()=>{
 const p={model:'Composer 2.5',context:'default',reasoning:'default',fast:true};
 assert.equal(dispatch.knownHookModelId(p),'composer-2.5-fast');
 assert.equal(dispatch.hookModelId(p),'composer-2.5-fast');
 assert.equal(dispatch.knownHookModelId({...p,fast:false}),null);
 assert.throws(()=>dispatch.hookModelId({...p,fast:false}),/WAKE_MODEL_ID_UNMAPPED/);
});
