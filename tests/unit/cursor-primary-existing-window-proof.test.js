const test=require('node:test');
const assert=require('node:assert/strict');
const {settledWindowIdentity}=require('../../src/driver/cursor-primary-existing-window-proof');
const workspace='D:\\registered\\workspace',token='DOT_TEST_WINDOW_IDENTITY_20261225',task='DOT-TEST-WINDOW-IDENTITY',conversation='11111111-1111-4111-8111-111111111111',sha='A'.repeat(64),thread='22222222-2222-4222-8222-222222222222';
function fixture(){
 const c={task_token:token,envelope:{task_id:task},identity:{conversation_id:conversation},plan_artifact:{sha256:sha}};
 const d={task_token:token,task_id:task,workspace,conversation_id:null};
 const scoped={task_token:token,task_id:task,phase:'BuildComplete',conversation_id:conversation,workspace,
  binding:{task_token:token,task_id:task,conversation_id:conversation,expected_workspace:workspace,build_plan_sha256:sha,codex_thread_id:thread}};
 const s={no_retry:true,status:'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',
  review:{source:'CONTROLLER_VERIFIED_CODEX_REVIEW',codex_thread_id:thread,decision:'NEEDS_FOLLOWUP'},
  evidence:{task_token:token,task_id:task,conversation_id:conversation,workspace,plan_sha256:sha}};
 return {c,d,scoped,s};
}
test('settled identity uses scoped conversation when original dispatch binding was pending',()=>{
 const {c,d,scoped,s}=fixture();assert.equal(settledWindowIdentity(c,d,scoped,s,workspace),true);
});
test('different conversation, workspace, plan, review or task cannot establish identity',()=>{
 for(const mutate of [
  x=>x.scoped.conversation_id='other',x=>x.d.workspace='D:\\other',
  x=>x.s.evidence.plan_sha256='B'.repeat(64),x=>x.s.review.codex_thread_id='other',
  x=>x.d.task_id='OTHER',x=>x.s.no_retry=false,x=>x.d.conversation_id='other'
 ]){const x=fixture();mutate(x);assert.equal(settledWindowIdentity(x.c,x.d,x.scoped,x.s,workspace),false);}
});
