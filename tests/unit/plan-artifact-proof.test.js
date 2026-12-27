'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {selectPlanArtifact}=require('../../src/core/plan-artifact-proof.js');

test('native Write binds one completed Plan turn and rejects altered or repeated writes',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-plan-proof-'));
 try{
  const {nativeWrittenPlan}=require('../../src/core/plan-artifact-proof.js');
  const file=path.join(dir,'actual.plan.md'),token='TEST_PLAN_TOKEN_20261224',body='# Plan\n'+token;
  fs.writeFileSync(file,body);
  const write={role:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{path:file,contents:body+'\n'}}]}};
  const final={role:'assistant',message:{content:[{type:'text',text:'Plan saved'}]}};
  const end={type:'turn_ended',status:'success'},tx=[write,final,end];
  const responses=[{generation_id:'original',text:'Plan saved'},{generation_id:'summary',text:'Checks complete'}];
  assert.equal(nativeWrittenPlan(tx,responses,token,dir)?.file,file);
  assert.equal(nativeWrittenPlan([write,write,final,end],responses,token,dir),null);
  assert.equal(nativeWrittenPlan([write,final,{...end,status:'failed'}],responses,token,dir),null);
  fs.writeFileSync(file,body+' changed');
  assert.equal(nativeWrittenPlan(tx,responses,token,dir),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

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


test('CreatePlan proof accepts exact quoted YAML names without relaxing body or uniqueness',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'quoted-plan-proof-'));
 try{
  const file=path.join(dir,'actual.plan.md'),other=path.join(dir,'other.plan.md');
  const transcript=path.join(dir,'transcript.jsonl');
  const token='TEST_QUOTED_PLAN_TOKEN',name='#142 protection gaps',body='# Plan\n'+token;
  const call={type:'tool_use',name:'CreatePlan',input:{name,plan:body}};
  fs.writeFileSync(transcript,JSON.stringify({role:'assistant',message:{content:[call]}})+'\n');
  const write=(f,front,b=body)=>fs.writeFileSync(f,'---\n'+front+'\n---\n'+b+'\n');
  write(file,'name: "#142 protection gaps"');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),file);
  write(file,"name: '#142 protection gaps'");
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),file);
  write(file,'name: "#142 protection gaps"',body+' changed');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),null);
  write(file,'name: "#142 protection gaps"\nname: other');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),null);
  write(file,'name: "#142 protection gaps"');write(other,'name: "#142 protection gaps"');
  assert.equal(selectPlanArtifact([file,other],transcript,token,{requireCreatePlan:true}),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('Cursor dynamic CreatePlan requires exact namespace, tool and artifact',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dynamic-plan-proof-'));
 try{
  const file=path.join(dir,'actual.plan.md'),tx=path.join(dir,'transcript.jsonl');
  const token='TEST_DYNAMIC_PLAN_TOKEN',name='Native plan',plan='# Plan\n'+token;
  fs.writeFileSync(file,'---\nname: Native plan\n---\n'+plan+'\n');
  const write=(namespace,toolName,body=plan,repeat=false)=>{
   const call={type:'tool_use',name:'CallDynamicTool',input:{namespace,toolName,arguments:{name,plan:body}}};
   fs.writeFileSync(tx,JSON.stringify({role:'assistant',message:{content:repeat?[call,call]:[call]}})+'\n');
  };
  write('cursor','CreatePlan');
  assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),file);
  write('other','CreatePlan');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','Other');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','CreatePlan',plan+' changed');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','CreatePlan',plan,true);assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
