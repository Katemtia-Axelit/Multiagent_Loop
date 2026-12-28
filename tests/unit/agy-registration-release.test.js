'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const {archivedAgyRegistrationLeaseEvidence:verify}=require('../../src/core/worker-pool-store');
const baseline=require('../../src/transport/derived-build-scope-store').baseline;

test('archived AGY registration release requires unchanged stopped evidence',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-release-'));
 try{
  const root=path.join(dir,'root'),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);
  const git=(...a)=>cp.execFileSync('git',a,{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  const token='DOT_TEST_AGY_RELEASE_20261227',head=git('rev-parse','HEAD');
  const hash=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const sources={};
  for(const [key,parts] of Object.entries({task:['tasks',token+'.json'],
   dispatch_intent:['state','dispatch-auto',token+'.json'],runtime:['state','dispatch-auto-runtime',token+'.json'],
   worker_log:['logs','dispatch-workers',token+'.log']})){
   const file=path.join(root,...parts),bytes=Buffer.from(key);fs.mkdirSync(path.dirname(file),{recursive:true});
   fs.writeFileSync(file,bytes);sources[key]={present:true,size_bytes:bytes.length,sha256:hash(bytes)};
  }
  const lease={state:'ACTIVE',no_retry:true,task_token:token,workspace_path:workspace};
  const binding={executor:'agy-cli',phase:'PlanReady'};
  const record={stopped_agy_registration_evidence:{kind:'STOPPED_AGY_REGISTRATION_LOCK_BUSY_UNKNOWN',
   no_retry:true,delivery_outcome:'UNKNOWN',baseline_head:head,task_sha256:sources.task.sha256,
   worker_log_sha256:sources.worker_log.sha256},source_snapshot:{phase:'PlanReady',sources,lifecycle:{
    task_state:null,receipt_status:null,claim_count:0,runtime_status:'CHILD_EXITED_WITHOUT_RECEIPT',
    runner_exit_code:1,dispatch_intent_status:'SEND_INTENT_NO_AUTO_RETRY'}}};
  assert.equal(verify(root,lease,binding,record,baseline),true);
  assert.equal(verify(root,lease,binding,record),false);
  assert.equal(verify(root,{...lease,no_retry:false},binding,record,baseline),false);
  fs.writeFileSync(path.join(root,'tasks',token+'.json'),'changed');
  assert.equal(verify(root,lease,binding,record,baseline),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
