'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process'),crypto=require('node:crypto');
const {stoppedAgyRegistrationEvidence}=require('../../src/dispatch/controller-dispatch-task');
const {registrationLockBusy}=require('../../src/driver/agy-primary-task-runner');

test('only an explicit registration lock refusal permits a local retry',()=>{
 const result=(code,reason=code)=>({status:1,stdout:JSON.stringify({ok:false,code,reason})});
 assert.equal(registrationLockBusy(result('BATCH_LEDGER_LOCK_BUSY')),true);
 assert.equal(registrationLockBusy(result('OTHER')),false);
 assert.equal(registrationLockBusy({status:1,stdout:'not json'}),false);
 assert.equal(registrationLockBusy({...result('BATCH_LEDGER_LOCK_BUSY'),status:0}),false);
});

test('only exact stopped AGY registration contention is archive evidence',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-register-stop-'));
 try{
  const root=path.join(dir,'data'),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','baseline');
  const head=git('rev-parse','HEAD'),token='DOT_TEST_AGY_REGISTER_20261227',id='DOT-TEST-AGY-REGISTER';
  const put=(parts,value)=>{const f=path.join(root,...parts);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value));return f};
  const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
  const m={task_id:id,task_token:token},e={...m,executor:'agy-cli',mode:'Plan',workspace,batch_id:token};
  const envelope=put(['envelopes',token+'.json'],e);put(['tasks',token+'.json'],e);
  const binding={executor:'agy-cli',state:'ARMED',phase:'PlanReady',no_retry:true,derived_scope_base:{head}};
  const intent={task_token:token,task_id:id,executor:'agy-cli',status:'SEND_INTENT_NO_AUTO_RETRY',envelope_sha256:hash(envelope)};
  const runtime={task_token:token,task_id:id,status:'CHILD_EXITED_WITHOUT_RECEIPT',runner_exit_code:1,no_retry:true,
   receipt_missing:true,runner_exited_at:'2026-12-27T00:00:00Z',runner_received_task_token:token,
   runner_pid:123,supervisor_pid:124,envelope_sha256:hash(envelope)};
  put(['batch-ledgers',token+'.json'],{batch_id:token,status:'OPEN',tasks:[{task_token:token,task_id:id,resolution:null}]});
  const diagnostic={ok:false,no_retry:true,error:'CONTROLLER_register_FAILED:'+JSON.stringify({ok:false,
   code:'BATCH_LEDGER_LOCK_BUSY',reason:'BATCH_LEDGER_LOCK_BUSY',task_token:token})};
  put(['logs','dispatch-workers',token+'.log'],diagnostic);
  const proof=(r=runtime)=>stoppedAgyRegistrationEvidence(root,m,e,binding,null,r,null,intent);
  assert.equal(proof()?.kind,'STOPPED_AGY_REGISTRATION_LOCK_BUSY_UNKNOWN');
  assert.equal(proof({...runtime,runner_exit_code:0}),null);
  assert.equal(proof({...runtime,envelope_sha256:'bad'}),null);
  put(['state','agy-cli',token+'.plan.json'],{});assert.equal(proof(),null);
  fs.unlinkSync(path.join(root,'state','agy-cli',token+'.plan.json'));
  put(['logs','dispatch-workers',token+'.log'],{...diagnostic,error:'unknown failure'});assert.equal(proof(),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
