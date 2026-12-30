'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os');
const path=require('node:path'),cp=require('node:child_process');
const scope=require('../../src/transport/derived-build-scope-store.js');
const approval=require('../../src/transport/approved-frozen-existing-scope.js');

test('only the exact reviewed frozen dirty scope is usable; unrelated dirty files stay protected',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frozen-existing-scope-'));
 try{
  const ws=path.join(dir,'workspace'),root=path.join(dir,'runtime');fs.mkdirSync(ws);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:ws,stdio:'pipe'});
  git('init','-q');for(const name of ['a.md','guard.json'])fs.writeFileSync(path.join(ws,name),'original');
  git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  fs.writeFileSync(path.join(ws,'a.md'),'approved prior work');fs.writeFileSync(path.join(ws,'guard.json'),'protected');
  const base=scope.baseline(ws),paths=['a.md'],selected=approval.describe(base,paths),sha='A'.repeat(64);
  const facts={task_id:'TASK-TEST',task_token:'TASK_TEST_123456',plan_token:'PLAN_TEST_123456',workspace:ws,
   conversation_id:'conversation',local_invocation_id:'invocation',generation_id:null,
   base_sha256:sha,plan_sha256:sha,review_sha256:sha,collection_sha256:sha};
  assert.throws(()=>scope.verifyBase(ws,base,[{path:'a.md',intent:'MODIFY'}]),/EXISTING_CHANGE/);
  assert.throws(()=>approval.approve(root,facts.task_token,base,paths,facts,'B'.repeat(64)),/HASH_MISMATCH/);
  approval.approve(root,facts.task_token,base,paths,facts,selected.sha256);
  const proof=approval.readApproval(root,facts.task_token,base,paths,facts);
  assert.deepEqual(proof.entries.map(x=>x.path),['a.md']);
  assert.doesNotThrow(()=>scope.verifyBase(ws,base,[{path:'a.md',intent:'MODIFY'}],null,
   {inheritedArtifacts:proof.entries.map(x=>({...x,intent:'MODIFY'}))}));
  assert.throws(()=>approval.readApproval(root,facts.task_token,base,paths,{...facts,review_sha256:'B'.repeat(64)}),/APPROVAL_MISMATCH/);
  assert.throws(()=>approval.readApproval(root,facts.task_token,base,['a.md','guard.json'],facts),/APPROVAL_MISMATCH/);
  fs.writeFileSync(path.join(ws,'guard.json'),'changed');
  assert.throws(()=>approval.readApproval(root,facts.task_token,base,paths,facts),/BASE_CHANGED/);
  fs.writeFileSync(path.join(ws,'guard.json'),'protected');fs.writeFileSync(path.join(ws,'extra.md'),'new');
  assert.throws(()=>approval.readApproval(root,facts.task_token,base,paths,facts),/BASE_CHANGED/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
