'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {directAgentReviewDisposition}=require('../../src/dispatch/controller-dispatch-task');
test('direct Agent release preserves the reviewed outcome and rejects mismatched closure',()=>{
  assert.equal(directAgentReviewDisposition('ACCEPTED','ACCEPTED'),true);
  assert.equal(directAgentReviewDisposition('NEEDS_FOLLOWUP','COMPLETED_WITH_FOLLOWUP'),true);
  for(const [decision,resolution] of [['ACCEPTED','COMPLETED_WITH_FOLLOWUP'],['NEEDS_FOLLOWUP','ACCEPTED'],['NEEDS_FOLLOWUP',null],['REJECTED','COMPLETED_WITH_FOLLOWUP']])
    assert.equal(directAgentReviewDisposition(decision,resolution),false);
});
