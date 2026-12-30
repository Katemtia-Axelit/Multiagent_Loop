'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {matchesRecoveredReviewSha}=require('../../src/dispatch/controller-dispatch-task.js');
const sha='A'.repeat(64), other='B'.repeat(64);
test('review binding requires the exact verified digest',()=>{
 assert.equal(matchesRecoveredReviewSha({plan_review_sha256:sha},sha),true);
 assert.equal(matchesRecoveredReviewSha({plan_review_sha256:other},sha,true),false);
 assert.equal(matchesRecoveredReviewSha({plan_review_sha256:sha},'invalid',true),false);
});
test('only the explicit bind operation may fill an absent digest',()=>{
 assert.equal(matchesRecoveredReviewSha({},sha),false);
 assert.equal(matchesRecoveredReviewSha({},sha,true),true);
 assert.equal(matchesRecoveredReviewSha({plan_review_sha256:null},sha,true),true);
 assert.equal(matchesRecoveredReviewSha(null,sha,true),false);
 assert.equal(matchesRecoveredReviewSha({},sha.toLowerCase(),true),false);
});
