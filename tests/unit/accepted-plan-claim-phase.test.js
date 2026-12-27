'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {acceptedPlanClaimsAllowBuild:check}=require('../../src/dispatch/controller-dispatch-task');
test('accepted PlanReady claim is not a Build claim',()=>{
 const m={task_id:'TASK',task_token:'TOKEN'};
 const c={...m,phase:'PlanReady',no_retry:true,status:'WAKE_CONFIRMED'};
 assert.equal(check([c],m),true);
 assert.equal(check([c,{...c,phase:'BuildComplete'}],m),false);
 assert.equal(check([{...c,task_token:'OTHER'}],m),false);
 assert.equal(check([{...c,no_retry:false}],m),false);
});
