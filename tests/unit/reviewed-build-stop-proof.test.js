const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {findReviewedBuildEndProof}=require('../../src/core/cursor-terminal-evidence.js');

function fixture(t,status='REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reviewed-stop-proof-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const binding={phase:'BuildComplete',task_token:'DOT_TEST_REVIEWED_STOP_01'};
 const dir=path.join(root,'state','cursor-wake-failure-settlements');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,binding.task_token+'.BuildComplete.json'),JSON.stringify({
  status,settled_at:'2026-12-24T10:00:00Z',evidence:{generation_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}
 }));
 return {root,binding};
}
test('reviewed terminal proof requires the formal verified settlement',t=>{
 const {root,binding}=fixture(t);
 assert.equal(findReviewedBuildEndProof(root,binding,()=>{throw Error('invalid')}).status,'STOP_PROOF_RECORD_INVALID');
 assert.equal(findReviewedBuildEndProof(root,binding,()=> 'OTHER').status,'STOP_PROOF_RECORD_INVALID');
 const proof=findReviewedBuildEndProof(root,binding,()=> 'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED');
 assert.equal(proof.status,'REVIEWED_BUILD_RESPONSE_END_PROVEN');
 assert.match(proof.proof_sha256,/^[a-f0-9]{64}$/);
});
test('unreviewed or unrelated records cannot prove a stopped generation',t=>{
 const {root,binding}=fixture(t,'TERMINAL_BUILD_FAILED_MODEL_MISMATCH');
 assert.equal(findReviewedBuildEndProof(root,binding,()=>{throw Error('unexpected')}).status,'NO_STOP_PROOF');
 assert.equal(findReviewedBuildEndProof(root,{...binding,phase:'PlanReady'}).status,'NO_STOP_PROOF');
});

test('reviewed settlement fences only its original conversation and generation',t=>{
 const {root}=fixture(t),dir=path.join(root,'state','cursor-wake-failure-settlements');
 const conversation_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const generation_id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 fs.writeFileSync(path.join(dir,'DOT_TEST_REVIEWED_STOP_01.BuildComplete.json'),JSON.stringify({
  status:'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',no_retry:true,evidence:{conversation_id,generation_id}
 }));
 const {isFenced}=require('../../src/core/cursor-terminal-evidence.js');
 assert.equal(isFenced(root,{conversation_id,generation_id}),true);
 assert.equal(isFenced(root,{conversation_id,generation_id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'}),false);
});
