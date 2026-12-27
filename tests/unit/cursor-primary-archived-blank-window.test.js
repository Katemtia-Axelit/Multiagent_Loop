'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const { archivedBlankWindowIdentity: prove } = require('../../src/driver/cursor-primary-existing-window-proof');
const { bindingDigest, forceArchivePath } = require('../../src/core/cursor-wake-binding-store');
test('archived Plan requires exact native prior and empty new agent', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archived-window-proof-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir,'data'), traces = path.join(dir,'traces'), projects = path.join(dir,'projects');
  const old = 'TEST_OLD_TASK_0001', next = 'TEST_NEW_TASK_0002', id = 'TEST-OLD-0001';
  const conv = '11111111-1111-4111-8111-111111111111', fresh = '22222222-2222-4222-8222-222222222222';
  const workspace = path.join(dir,'Workspace');
  const write = (f, obj, raw=false) => {fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,raw?obj:JSON.stringify(obj));};
  const f = (...p) => path.join(root,...p);
  const hash = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const env = {task_id:id,task_token:old,workspace,mode:'Plan'};
  write(f('envelopes',old+'.json'),env);
  write(f('dispatch-plans',next+'.json'),{task_id:'TEST-NEW-0002',task_token:next,workspace,resolves_prior_task_token:old});
  write(f('dispatches',old+'.json'),{task_id:id,task_token:old,workspace,status:'SUBMITTED',verified_mode:'Plan',
    envelope_sha256:hash(fs.readFileSync(f('envelopes',old+'.json')))});
  const archive = {kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_id:id,task_token:old,workspace,
    authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},delivery_outcome:'UNKNOWN',no_retry:true};
  write(forceArchivePath(root,old),archive);
  write(f('state','cursor-wake-bindings',old+'.json'),{binding:{task_id:id,task_token:old,expected_workspace:workspace,
    state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',phase:'PlanReady',no_retry:true,plan_expected_model:'model',
    operator_archive_sha256:bindingDigest(archive)}});
  const transcript=path.join(projects,conv,conv+'.jsonl');
  write(transcript, JSON.stringify({role:'user',message:{content:'TASK_TOKEN: '+old+' TASK_ID: '+id}})+'\n'+
    JSON.stringify({type:'turn_ended',status:'success'})+'\n',true);
  write(path.join(traces,path.basename(workspace),conv,'responses.jsonl'),
    JSON.stringify({conversation_id:conv,generation_id:'generation',model:'model',transcript_path:transcript})+'\n',true);
  const view={empty:true,busy:false,selected:[fresh],selectedLabel:'New Agent',tabs:[conv,fresh]};
  const run = v => prove(workspace,next,v,root,traces,projects);
  const selected = {...view,selected:[conv],selectedLabel:'Original Plan'};
  assert.equal(run(selected)?.conversation_id,conv);
  assert.equal(run({...selected,selected:[fresh]}),null);
  const invocation=f('state','cursor-build-invocations',old+'.json');
  write(invocation,{status:'UNKNOWN'});
  assert.equal(run(selected),null);
  fs.unlinkSync(invocation);
  assert.equal(run(view)?.conversation_id,conv);
  assert.equal(run({...view,busy:true}),null);
  assert.equal(run({...view,selectedLabel:'Old task'}),null);
  assert.equal(run({...view,tabs:[fresh]}),null);
  write(forceArchivePath(root,old),{...archive,no_retry:false});
  assert.equal(run(view),null);
});

test('archived BuildComplete can identify only the exact idle new-agent predecessor', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'archived-build-window-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'data'),old='TEST_OLD_BUILD_0001',next='TEST_NEW_BUILD_0002',id='TEST-OLD-0001';
  const conv='11111111-1111-4111-8111-111111111111',fresh='22222222-2222-4222-8222-222222222222';
  const registry=require('../../src/core/workspace-registry');
  const previous=process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN=path.join(dir,'workspace');
  const workspace=registry.workspacePath('main');
  t.after(()=>{if(previous===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=previous;});
  const write=(f,o,raw=false)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,raw?o:JSON.stringify(o))};
  const f=(...p)=>path.join(root,...p),sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const plan=path.join(dir,'old.plan.md');write(plan,'original Plan',true);const digest=sha(fs.readFileSync(plan));
  const source={present:true,sha256:'A'.repeat(64)};
  const archive={kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_id:id,task_token:old,workspace,
    delivery_outcome:'UNKNOWN',no_retry:true,authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
    operator_observation:{status:'USER_CONFIRMED_STOPPED',conversation_bound:true},binding_sha256:'B'.repeat(64),
    source_snapshot:{binding_sha256:'B'.repeat(64),workspace_id:registry.workspaceIdFor(workspace),
      phase:'BuildComplete',conversation_bound:true,occupancy:{matching_task_process_count:0,shared_ui_lease_available:true},
      sources:{task:source,dispatch_intent:source,runtime:source,dispatch_receipt:source}}};
  write(forceArchivePath(root,old),archive);
  write(f('state','cursor-wake-bindings',old+'.json'),{binding:{task_id:id,task_token:old,expected_workspace:workspace,
    state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',phase:'BuildComplete',no_retry:true,conversation_id:conv,
    build_plan_sha256:digest,operator_archive_sha256:bindingDigest(archive)}});
  write(f('collections',old+'.json'),{task_token:old,identity:{conversation_id:conv},envelope:{task_id:id},
    plan_artifact:{path:plan,sha256:digest}});
  write(f('dispatches',old+'.json'),{task_id:id,task_token:old,workspace});
  write(f('dispatch-plans',next+'.json'),{task_id:'TEST-NEW-0002',task_token:next,workspace,resolves_prior_task_token:old});
  const view={empty:true,busy:false,selected:[fresh],selectedLabel:'New Agent',tabs:[conv,fresh]};
  const run=v=>prove(workspace,next,v,root);
  assert.equal(run(view)?.conversation_id,conv);
  assert.equal(run({...view,tabs:[fresh]}),null);
  assert.equal(run({...view,busy:true}),null);
  // An independent NEW task may identify the same archived window, but must
  // still create a new chat before sending. It cannot reuse the old binding.
  const {freshRegisteredWindowIdentity: freshProof} = require('../../src/driver/cursor-primary-existing-window-proof');
  const pool = require('../../src/core/worker-pool-store');
  pool.writeConfig(root,{schema_version:1,capacity:1,resources:[{worker_id:'worker-1',project_id:'project-1',
    workspace_id:registry.workspaceIdFor(workspace),workspace_path:workspace,controller_id:'controller-1',status:'REGISTERED'}]});
  const collectionPath=f('collections',old+'.json');
  const collection=JSON.parse(fs.readFileSync(collectionPath,'utf8'));
  collection.identity.workspace=workspace;write(collectionPath,collection);
  write(f('dispatch-plans',next+'.json'),{task_id:'TEST-NEW-0002',task_token:next,workspace});
  write(f('envelopes',next+'.json'),{task_id:'TEST-NEW-0002',task_token:next,workspace,chat:'NEW',mode:'Agent',
    prompt:'TASK_TOKEN: '+next+'\nTASK_ID: TEST-NEW-0002\n'});
  fs.mkdirSync(path.join(workspace,'src'),{recursive:true});
  const selected={...view,selected:[conv],selectedLabel:'Archived task',workspaceChildren:['src']};
  const identify=v=>freshProof(workspace,next,v,root,true);
  assert.equal(freshProof(workspace,next,selected,root),null);
  assert.deepEqual(identify(selected),{token:next,worker_id:'worker-1'});
  assert.equal(identify({...selected,selected:[fresh]}),null);
  assert.equal(identify({...selected,busy:true}),null);
  write(f('dispatches',next+'.json'),{task_token:next});
  assert.equal(identify(selected),null);
});
