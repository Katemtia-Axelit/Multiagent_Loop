'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {matchesReviewedEvidence}=require('../../src/core/reviewed-build-evidence');
const sha=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').toUpperCase();
test('legacy reviewed proof permits only the newly absent null field',()=>{
 const old={task_id:'task',plan_sha256:'a',response_sha256:'b'};
 const proof={task_id:'task',plan_sha256:'a',reviewed_plan_collection_sha256:null,response_sha256:'b'};
 const record={evidence:old,evidence_sha256:sha(old)};
 const current={proof,evidence_sha256:sha(proof)};
 assert.equal(matchesReviewedEvidence(record,current),true);
 assert.equal(matchesReviewedEvidence({...record,evidence_sha256:'0'.repeat(64)},current),false);
 assert.equal(matchesReviewedEvidence(record,{...current,proof:{...proof,response_sha256:'changed'}}),false);
 assert.equal(matchesReviewedEvidence(record,{...current,proof:{...proof,reviewed_plan_collection_sha256:'new'}}),false);
 assert.equal(matchesReviewedEvidence({evidence:proof,evidence_sha256:sha(proof)},current),true);
});