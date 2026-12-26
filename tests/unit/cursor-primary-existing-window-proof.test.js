const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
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

test('pending observation requires exact submitted task and independent slot ownership',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pending-window-proof-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const proof=require('../../src/driver/cursor-primary-existing-window-proof').pendingTaskIdentity;
 const pool=require('../../src/core/worker-pool-store');
 const lease={task_token:token,task_id:task,workspace_path:workspace,worker_id:'infra-worker',
  identity_sha256:sha,state:'ACTIVE'},lock={task_token:token,workspace_path:workspace};
 t.mock.method(pool,'readLeases',()=>[lease]);
 t.mock.method(pool,'readWorkspaceLocks',()=>[lock]);
 const put=(parts,value)=>{const f=path.join(root,...parts,token+'.json');fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value));return f};
 const e={task_token:token,task_id:task,workspace,prompt:'TASK_TOKEN: '+token+'\nTASK_ID: '+task+'\n'};
 const ef=put(['envelopes'],e),digest=crypto.createHash('sha256').update(fs.readFileSync(ef)).digest('hex').toUpperCase();
 const d={task_token:token,task_id:task,workspace,status:'SUBMITTED',no_retry:true,
  conversation_binding_pending:true,envelope_sha256:digest,pool_identity:{worker_id:lease.worker_id,identity_sha256:sha}};
 put(['dispatches'],d);put(['state'],{task_token:token,state:'DISPATCHED'});
 put(['state','cursor-wake-bindings'],{binding:{task_token:token,task_id:task,state:'ARMED',no_retry:true,expected_workspace:workspace}});
 const marker={tokenCount:1,exactCount:1};
 assert.equal(proof(token,workspace,conversation,marker,root)?.conversation_id,conversation);
 d.conversation_id=conversation;d.conversation_binding_pending=false;
 put(['dispatches'],d);
 const binding={task_token:token,task_id:task,state:'ARMED',phase:'PlanReady',no_retry:true,expected_workspace:workspace,conversation_id:conversation};
 put(['state','cursor-wake-bindings'],{binding});
 assert.equal(proof(token,workspace,conversation,marker,root)?.conversation_id,conversation);
 assert.equal(proof(token,workspace,'00000000-0000-0000-0000-000000000000',marker,root),null);
 binding.phase='BuildComplete';put(['state','cursor-wake-bindings'],{binding});
 assert.equal(proof(token,workspace,conversation,marker,root),null);

 assert.equal(proof(token,workspace,conversation,{...marker,exactCount:0},root),null);
 assert.equal(proof(token,'D:\\other',conversation,marker,root),null);
 lock.task_token='OTHER';assert.equal(proof(token,workspace,conversation,marker,root),null);
});

test('active review requires the exact task, selected chat, lease, lock and reviewed Plan',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'active-window-proof-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const proof=require('../../src/driver/cursor-primary-existing-window-proof').activeReviewedWindowIdentity;
 const pool=require('../../src/core/worker-pool-store'),review=require('../../src/core/reviewed-plan-evidence');
 const lease={task_token:token,task_id:task,workspace_path:workspace,worker_id:'infra-worker',
  identity_sha256:sha,state:'ACTIVE'};
 const lock={task_token:token,workspace_path:workspace};
 t.mock.method(pool,'readLeases',()=>[lease]);
 t.mock.method(pool,'readWorkspaceLocks',()=>[lock]);
 const plan=path.join(root,'plan.md');
 t.mock.method(review,'reviewedPlan',()=>({conversation_id:conversation,plan_file:plan,plan_sha256:sha}));
 const put=(parts,value)=>{const f=path.join(root,...parts,token+'.json');fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value));};
 const m={task_token:token,task_id:task},e={...m,workspace};
 const b={...m,state:'ARMED',phase:'BuildComplete',no_retry:true,expected_workspace:workspace,
  conversation_id:conversation,build_plan_file:plan,build_plan_sha256:sha,plan_expected_model:'model'};
 const d={...m,conversation_id:conversation,pool_identity:{worker_id:lease.worker_id,identity_sha256:sha}};
 put(['dispatch-plans'],m);put(['envelopes'],e);put(['state','cursor-wake-bindings'],{task_token:token,binding:b});put(['dispatches'],d);
 assert.equal(proof(token,workspace,conversation,root)?.plan_sha256,sha);
 d.conversation_id=null;d.conversation_binding_pending=true;put(['dispatches'],d);
 assert.equal(proof(token,workspace,conversation,root)?.plan_sha256,sha);
 d.conversation_binding_pending=false;put(['dispatches'],d);
 assert.equal(proof(token,workspace,conversation,root),null);
 d.conversation_id='other';d.conversation_binding_pending=true;put(['dispatches'],d);
 assert.equal(proof(token,workspace,conversation,root),null);
 d.conversation_id=conversation;put(['dispatches'],d);
 assert.equal(proof(token,workspace,'other',root),null);
 assert.equal(proof(token,'D:\\other',conversation,root),null);
 lease.identity_sha256='B'.repeat(64);assert.equal(proof(token,workspace,conversation,root),null);
 lease.identity_sha256=sha;lock.task_token='OTHER';assert.equal(proof(token,workspace,conversation,root),null);
 lock.task_token=token;put(['state','cursor-build-invocations'],{status:'UNKNOWN'});
 assert.equal(proof(token,workspace,conversation,root),null);
});
test('different conversation, workspace, plan, review or task cannot establish identity',()=>{
 for(const mutate of [
  x=>x.scoped.conversation_id='other',x=>x.d.workspace='D:\\other',
  x=>x.s.evidence.plan_sha256='B'.repeat(64),x=>x.s.review.codex_thread_id='other',
  x=>x.d.task_id='OTHER',x=>x.s.no_retry=false,x=>x.d.conversation_id='other'
 ]){const x=fixture();mutate(x);assert.equal(settledWindowIdentity(x.c,x.d,x.scoped,x.s,workspace),false);}
});

test('operator snapshot identifies only the exact stopped archived window, never delivery',()=>{
 const {snapshotArchiveIdentity}=require('../../src/driver/cursor-primary-existing-window-proof');
 const {c,d,scoped}=fixture(),b=scoped.binding;
 const ws=require('../../src/core/workspace-registry').workspacePath('main');
 d.workspace=ws;b.expected_workspace=ws;
 const source={present:true,sha256:'A'.repeat(64)};
 const a={kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_token:token,task_id:task,workspace:ws,
  delivery_outcome:'UNKNOWN',no_retry:true,binding_sha256:'b'.repeat(64),
  authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
  operator_observation:{status:'USER_CONFIRMED_STOPPED',conversation_bound:true},
  source_snapshot:{binding_sha256:'b'.repeat(64),workspace_id:require('../../src/core/workspace-registry').workspaceIdFor(ws),
   phase:'BuildComplete',conversation_bound:true,occupancy:{matching_task_process_count:0,shared_ui_lease_available:true},
   sources:{task:source,dispatch_intent:source,runtime:source,dispatch_receipt:source}}};
 assert.equal(snapshotArchiveIdentity(a,b,c,d,ws),true);
 assert.equal(snapshotArchiveIdentity({...a,delivery_outcome:'CONFIRMED'},b,c,d,ws),false);
 assert.equal(snapshotArchiveIdentity({...a,source_snapshot:{...a.source_snapshot,conversation_bound:false}},b,c,d,ws),false);
 assert.equal(snapshotArchiveIdentity(a,{...b,build_plan_sha256:'B'.repeat(64)},c,d,ws),false);
});

test('uncertain Build observation requires exact original intent and occupied slot',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'unknown-build-window-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const proof=require('../../src/driver/cursor-primary-existing-window-proof').pendingTaskIdentity;
 const pool=require('../../src/core/worker-pool-store');
 const lease={task_token:token,task_id:task,workspace_path:workspace,worker_id:'learning-worker',
  project_id:'learning',controller_id:thread,identity_sha256:sha,state:'UNKNOWN',no_retry:true,
  unknown_reason_code:'BUILD_CLICK_UNCERTAIN',lease_epoch:1,browser_key:'browser',target_key:'target'};
 const lock={task_token:token,workspace_path:workspace,worker_id:lease.worker_id,lease_epoch:1,
  browser_key:'browser',target_key:'target'};
 t.mock.method(pool,'readLeases',()=>[lease]);
 t.mock.method(pool,'readWorkspaceLocks',()=>[lock]);
 const put=(parts,value)=>{const f=path.join(root,...parts,token+'.json');fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value));return f};
 const e={task_token:token,task_id:task,workspace,prompt:'TASK_TOKEN: '+token+'\nTASK_ID: '+task+'\n'};
 const ef=put(['envelopes'],e),digest=crypto.createHash('sha256').update(fs.readFileSync(ef)).digest('hex').toUpperCase();
 const d={...e,status:'SUBMITTED',no_retry:true,conversation_id:conversation,conversation_binding_pending:false,
  envelope_sha256:digest,pool_identity:{worker_id:lease.worker_id,project_id:lease.project_id,controller_id:thread,
   identity_sha256:sha,browser_key:'browser',target_key:'target'}};
 const b={task_token:token,task_id:task,state:'ARMED',phase:'BuildComplete',no_retry:true,
  expected_workspace:workspace,conversation_id:conversation,build_plan_sha256:sha};
 const i={task_token:token,task_id:task,workspace,worker_id:lease.worker_id,project_id:lease.project_id,
  controller_id:thread,identity_sha256:sha,conversation_id:conversation,plan_sha256:sha,
  status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',no_retry:true,outcome:'UNKNOWN_NO_GENERATION_START_PROOF'};
 put(['dispatches'],d);put(['state'],{task_token:token,state:'CONTROLLER_READY'});
 put(['state','cursor-wake-bindings'],{binding:b});put(['state','cursor-build-invocations'],i);
 const marker={tokenCount:1,exactCount:1};
 assert.equal(proof(token,workspace,conversation,marker,root)?.conversation_id,conversation);
 for(const [obj,key,value] of [[lease,'state','ACTIVE'],[lease,'unknown_reason_code','OTHER'],
  [lock,'lease_epoch',2],[lock,'target_key','other'],[lease,'identity_sha256','B'.repeat(64)]]){
  const old=obj[key];obj[key]=value;assert.equal(proof(token,workspace,conversation,marker,root),null);obj[key]=old;
 }
 for(const [key,value] of [['task_token','OTHER'],['conversation_id','other'],['plan_sha256','B'.repeat(64)],
  ['no_retry',false],['outcome','GENERATION_START_OBSERVED']]){
  put(['state','cursor-build-invocations'],{...i,[key]:value});
  assert.equal(proof(token,workspace,conversation,marker,root),null);
 }
 put(['state','cursor-build-invocations'],i);
 assert.equal(proof(token,workspace,conversation,{tokenCount:2,exactCount:1},root),null);
});
