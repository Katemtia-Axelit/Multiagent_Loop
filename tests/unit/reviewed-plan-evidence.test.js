'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 path=require('node:path'),os=require('node:os');
const {reviewedPlan}=require('../../src/core/reviewed-plan-evidence.js');
const {sha}=require('../../src/core/first-hook-profile.js');
test('accepted collection is independent of wake telemetry and remains bound to exact bytes',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'reviewed-plan-'));
 try{
  const token='TEST_REVIEWED_PLAN_1234',id='DOT-INFRA-TEST-1234',
   cid='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222',
   thread='33333333-3333-4333-8333-333333333333',workspace=path.join(root,'workspace'),
   plans=path.join(root,'plans'),plan=path.join(plans,'test.plan.md'),tx=path.join(root,'transcript.jsonl');
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  put(plan,id+'\n'+token+'\nPLAN_TOKEN: PLAN_REVIEWED_1234\n');put(tx,'terminal');
  const envelope=path.join(root,'envelopes',token+'.json');put(envelope,{task_id:id});
  const envHash=sha(fs.readFileSync(envelope)),model='gpt-6.2-astra-max';
  const c={task_token:token,envelope:{task_id:id,mode:'Plan'},identity:{workspace,conversation_id:cid,generation_id:gen},
   response_evidence:{conversation_id:cid,generation_id:gen,model},plan_artifact:{path:plan,sha256:sha(fs.readFileSync(plan)),token_verified:true,mode:'Plan'},
   transcript:{path:tx,sha256:sha(fs.readFileSync(tx))},dispatch:{envelope_sha256:envHash},collection_commit_transaction_id:'tx'};
  const cf=path.join(root,'collections',token+'.json');put(cf,c);const digest=sha(fs.readFileSync(cf));
  put(path.join(root,'state',token+'.json'),{state:'CONTROLLER_READY',task_token:token,collection_sha256:digest,
   collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:digest,transaction_id:'tx',conversation_id:cid,generation_id:gen}});
  put(path.join(root,'reviews',token+'.json'),{task_id:id,task_token:token,decision:'ACCEPTED',collection_sha256:digest,collection_path:cf});
  put(path.join(root,'dispatches',token+'.json'),{status:'SUBMITTED',task_id:id,task_token:token,conversation_id:cid,verified_mode:'Plan',envelope_sha256:envHash});
  const args={root,m:{task_id:id,task_token:token,plan_token:'PLAN_REVIEWED_1234'},e:{workspace},
   binding:{task_id:id,task_token:token,plan_token:'PLAN_REVIEWED_1234',codex_thread_id:thread,expected_workspace:workspace,plans_directory:plans},expectedModel:model};
  assert.equal(reviewedPlan(args).generation_id,gen);
  assert.throws(()=>reviewedPlan({...args,expectedModel:'other'}),/COLLECTION_NOT_PROVEN/);
  put(plan,'changed');assert.throws(()=>reviewedPlan(args),/ARTIFACT_CHANGED/);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('completed Build tolerates only hash-proven Plan todo status changes',()=>{
 const {verifiedPlanBytes}=require('../../src/core/reviewed-plan-evidence.js');
 const original='---\ntodos:\n  - status: pending\n---\nPlan body\n';
 const digest=sha(original),completed=original.replace('status: pending','status: completed');
 assert.equal(verifiedPlanBytes(completed,digest,false),null);
 assert.equal(verifiedPlanBytes(completed,digest,true).toString(),original);
 assert.equal(verifiedPlanBytes(completed.replace('Plan body','changed'),digest,true),null);
 assert.equal(verifiedPlanBytes(original,digest,false).toString(),original);
});
