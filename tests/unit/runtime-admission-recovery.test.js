'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
  os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const recovery=require('../../src/core/runtime-admission-recovery.js');
const q=require('../../src/core/runtime-quiescence.js');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
function fixture(owner='cursor-primary-task-runner:observe-interaction') {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'admission-recovery-test-'));
  const file=q.lockPath(root);fs.mkdirSync(path.dirname(file),{recursive:true});
  const bytes=Buffer.from(JSON.stringify({owner,
    pid:123456789,acquired_at:'2026-12-24T05:57:21.110Z'})+'\n');
  fs.writeFileSync(file,bytes);return {root,file,bytes,hash:sha(bytes)};
}
const dead={processProbe:()=>({complete:true,count:3,matches:0,created:null}),signalProbe:()=>true};
test('pending-conversation observation uses the same exact dead-owner proof',()=>{
  const f=fixture('cursor-primary-task-runner:observe-pending-conversation');try {
    assert.equal(recovery.inspect(f.root,dead).owner,'cursor-primary-task-runner:observe-pending-conversation');
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,{...dead,signalProbe:()=>false}),/IDENTITY_NOT_PROVEN/);
    const out=recovery.quarantine(f.root,f.hash,recovery.CONFIRM,dead);
    assert.deepEqual(fs.readFileSync(out.archive),f.bytes);assert.equal(out.task_settled,false);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});
test('other admission owners remain ineligible',()=>{
  const f=fixture('cursor-primary-task-runner:other');try {
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,dead),/OWNER_NOT_SUPPORTED/);
    assert.deepEqual(fs.readFileSync(f.file),f.bytes);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});
test('quarantines only the exact proven-dead observation lease, retaining original bytes',()=>{
  const f=fixture();try {
    const out=recovery.quarantine(f.root,f.hash,recovery.CONFIRM,dead);
    assert.equal(out.code,'DEAD_OBSERVE_LEASE_QUARANTINED');assert.equal(out.task_settled,false);
    assert.equal(fs.existsSync(f.file),false);assert.deepEqual(fs.readFileSync(out.archive),f.bytes);
    assert.equal(JSON.parse(fs.readFileSync(out.receipt)).sha256,f.hash);
    assert.equal(fs.existsSync(q.controlLockPath(f.root)),false);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});
test('wrong identity, live or unknown owner, or absent confirmation never moves the lease',()=>{
  const f=fixture();try {
    assert.throws(()=>recovery.quarantine(f.root,'0'.repeat(64),recovery.CONFIRM,dead),/IDENTITY_NOT_PROVEN/);
    assert.throws(()=>recovery.quarantine(f.root,f.hash,'',dead),/CONFIRMATION_REQUIRED/);
    for(const probe of [{complete:true,matches:1},{complete:false,matches:0}]) {
      assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,
        {...dead,processProbe:()=>probe}),/IDENTITY_NOT_PROVEN/);
    }
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,{...dead,signalProbe:()=>false}),/IDENTITY_NOT_PROVEN/);
    assert.deepEqual(fs.readFileSync(f.file),f.bytes);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});
test('a lease that changes during the second check is preserved',()=>{
  const f=fixture();let calls=0;try {
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,{...dead,processProbe:()=>{
      if(++calls===2)fs.appendFileSync(f.file,' ');return {complete:true,count:3,matches:0};
    }}),/SOURCE_CHANGED_NO_WRITE/);
    assert.equal(fs.existsSync(f.file),true);assert.notEqual(sha(fs.readFileSync(f.file)),f.hash);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('dead send admission requires separate confirmation and preserves unknown task',()=>{
  const f=fixture('cursor-primary-task-runner:send');try {
    assert.equal(recovery.inspect(f.root,dead).code,'DEAD_SEND_LEASE_PROVEN');
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.CONFIRM,dead),/EXACT_CONFIRMATION_REQUIRED/);
    assert.throws(()=>recovery.quarantine(f.root,f.hash,recovery.SEND_CONFIRM,{...dead,signalProbe:()=>false}),/IDENTITY_NOT_PROVEN/);
    const out=recovery.quarantine(f.root,f.hash,recovery.SEND_CONFIRM,dead);
    assert.equal(out.code,'DEAD_SEND_LEASE_QUARANTINED');assert.equal(out.task_settled,false);
    assert.deepEqual(fs.readFileSync(out.archive),f.bytes);
  } finally {fs.rmSync(f.root,{recursive:true,force:true});}
});

test('unbound stopped-send archive rejects incomplete or live lifecycle evidence',()=>{
 const {stoppedUnboundSendEvidence:check}=require('../../src/dispatch/controller-dispatch-task.js');
 const binding={task_id:'task',conversation_id:null,generation_id:null};
 assert.equal(check('unused','token',binding,{state:'READY',task_token:'token'},
  {status:'RUNNER_RUNNING',task_id:'task',task_token:'token',runner_pid:1,supervisor_pid:2},
  {status:'SUBMITTED'},{status:'SEND_INTENT_NO_AUTO_RETRY',task_id:'task',task_token:'token'}),null);
 assert.equal(check('unused','token',{...binding,conversation_id:'bound'},null,null,null,null),null);
});
