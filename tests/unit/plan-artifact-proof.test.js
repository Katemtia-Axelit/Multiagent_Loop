'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {selectPlanArtifact}=require('../../src/core/plan-artifact-proof.js');

test('multiple token-bearing plans require one exact CreatePlan body and name',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'plan-proof-'));
 try{
  const token='TEST_PLAN_TOKEN_20261224',body='# Reviewed plan\n'+token;
  const first=path.join(dir,'written.plan.md'),second=path.join(dir,'created.plan.md');
  const transcript=path.join(dir,'transcript.jsonl');
  fs.writeFileSync(first,'---\nname: Preliminary\n---\n# Draft\n'+token);
  fs.writeFileSync(second,'---\nname: Final\n---\n'+body+'\n');
  const call={type:'tool_use',name:'CreatePlan',input:{name:'Final',plan:body}};
  const writeCalls=calls=>fs.writeFileSync(transcript,JSON.stringify({role:'assistant',message:{content:calls}})+'\n');
  writeCalls([call]);
  assert.equal(selectPlanArtifact([second],transcript,token,{requireCreatePlan:true}),second);
  assert.equal(selectPlanArtifact([first],transcript,token,{requireCreatePlan:true}),null);
  assert.equal(selectPlanArtifact([first,second],transcript,token),second);
  const duplicate=path.join(dir,'duplicate.plan.md');fs.copyFileSync(second,duplicate);
  assert.equal(selectPlanArtifact([first,second,duplicate],transcript,token),null);
  writeCalls([call,call]);
  assert.equal(selectPlanArtifact([first,second],transcript,token),null);
  writeCalls([{...call,input:{name:'Final',plan:body+' changed'}}]);
  assert.equal(selectPlanArtifact([first,second],transcript,token),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
