'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {revisionPrompt,revisionPlanMatchesBinding,submitRevision}=require('../../src/driver/submit-reviewed-plan-revision');
const marker='PLAN_REVISION_REQUEST_11111111-1111-4111-8111-111111111111';
const token='DOT_TEST_TASK_20261226',plan='DOT_TEST_PLAN_20261226',id='DOT-TEST-TASK-20261226';
test('revision prompt preserves task and exact Plan token without requesting a Build',()=>{
 const prompt=revisionPrompt(marker,token,id,plan,'Limit changes to the approved application files.');
 assert.ok(prompt.startsWith(marker+'\nTASK_TOKEN: '+token+'\nTASK_ID: '+id+'\n'));
 assert.ok(prompt.includes('\nPLAN_TOKEN: '+plan+'\n'));
 assert.ok(prompt.includes('Do not Build'));
});
test('rejects ambiguous markers, missing contracts and nested revision requests',()=>{
 assert.throws(()=>revisionPrompt('bad',token,id,plan,'A sufficiently long request'));
 assert.throws(()=>revisionPrompt(marker,token,id,'','A sufficiently long request'));
 assert.throws(()=>revisionPrompt(marker,token,id,plan,'A request with '+marker));
});
test('no controller confirmation fails before any file or UI operation',async()=>{
 await assert.rejects(submitRevision(token,'A'.repeat(64),'11111111-1111-4111-8111-111111111111','missing',false),
  /REVISION_REVIEW_REQUIRED/);
});
test('reviewed revision accepts a pending conversation only with a verified exact Plan identity',()=>{
 const conversation='11111111-1111-4111-8111-111111111111',sha='A'.repeat(64);
 const proof={conversation_id:conversation,plan_sha256:sha};
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:null},sha),true);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:conversation},sha),true);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:'other'},sha),false);
 assert.equal(revisionPlanMatchesBinding(proof,{conversation_id:null},'B'.repeat(64)),false);
 assert.equal(revisionPlanMatchesBinding({...proof,conversation_id:null},{conversation_id:null},sha),false);
});
