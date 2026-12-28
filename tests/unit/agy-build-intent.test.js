'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {explicitAgyBuildFiles,explicitAgyBuildFilesAtHead}=require('../../src/dispatch/controller-dispatch-task.js');
const scope=require('../../src/transport/derived-build-scope-store.js');
const cp=require('node:child_process');
test('explicit AGY scope verifies new and existing files with their actual intents',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-build-intent-'));
 try{
  const git=(...args)=>cp.execFileSync('git',args,{cwd:dir,stdio:'pipe'});
  git('init','-q');fs.writeFileSync(path.join(dir,'existing.md'),'original');git('add','existing.md');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  const base=scope.baseline(dir),files=explicitAgyBuildFiles(dir,['new.md','existing.md']);
  assert.deepEqual(files.map(f=>f.intent),['ADD','MODIFY']);
  assert.doesNotThrow(()=>scope.verifyBase(dir,base,files));
  fs.writeFileSync(path.join(dir,'new.md'),'created by build');
  fs.writeFileSync(path.join(dir,'existing.md'),'user edit');
  const postBuildFiles=explicitAgyBuildFilesAtHead(dir,base,['new.md','existing.md']);
  assert.deepEqual(postBuildFiles.map(f=>f.intent),['ADD','MODIFY']);
  assert.equal(scope.inspectBuildDiff(dir,base,postBuildFiles).status,'WITHIN_FROZEN_SCOPE');
  assert.throws(()=>scope.verifyBase(dir,base,files),/DERIVED_SCOPE_EXISTING_CHANGE/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('AGY Build accepts a complete bounded reviewed plan and rejects oversized prompts',()=>{
 const contract=require('../../src/core/agy-cli-contract.js');
 const options={phase:'build',model:'gemini-4-hydrogen-high',effort:'high',
  conversationId:'11111111-2222-4333-8444-555555555555'};
 const prompt='x'.repeat(26000);
 assert.equal(contract.buildAgyArgs({...options,prompt}).prompt_chars,prompt.length);
 assert.throws(()=>contract.buildAgyArgs({...options,prompt:'x'.repeat(28001)}),/AGY_PROMPT_EXCEEDS_BOUND/);
});
