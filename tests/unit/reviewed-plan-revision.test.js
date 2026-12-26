'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {verifyRevisionSegment}=require('../../src/core/reviewed-plan-revision.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const msg=(role,text)=>({role,message:{content:[{type:'text',text}]}});
function fixture(){
 const originalPrompt='original task',marker='PLAN_REVISION_REQUEST_11111111-1111-4111-8111-111111111111',
  prompt=marker+' revise',body='actual plan',responseText='completed';
 return {args:{originalPrompt,marker,promptSha:sha(prompt),planSha:sha(body),responseText},
  tx:[msg('user',originalPrompt),msg('assistant','old'),{type:'turn_ended',status:'success'},
   msg('user',prompt),{role:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{path:'plan.plan.md',contents:body}}]}},
   msg('assistant',responseText),{type:'turn_ended',status:'success'}]};
}
test('binds revision to its own response and write, preserving earlier turn',()=>{
 const {tx,args}=fixture();assert.equal(verifyRevisionSegment(tx,args),'plan.plan.md');
});
test('rejects wrong prompt, artifact, response and ambiguous revisions',()=>{
 const {tx,args}=fixture();
 for(const change of [{promptSha:sha('other')},{planSha:sha('other')},{responseText:'old'}])
  assert.throws(()=>verifyRevisionSegment(tx,{...args,...change}),/REVISION_/);
 assert.throws(()=>verifyRevisionSegment([...tx,msg('user',args.marker)],args),/REVISION_PROMPT_NOT_UNIQUE/);
 assert.throws(()=>verifyRevisionSegment(tx.map(x=>x.type==='turn_ended'?{...x,status:'error'}:x),args),/REVISION_TERMINAL_NOT_PROVEN/);
});
test('accepts only the exact native CreatePlan artifact for an empty response',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'revision-plan-')),file=path.join(dir,'native.plan.md');
 try{
  const {tx,args}=fixture(),body='actual plan',bytes='---\nname: test\n---\n\n'+body+'\n';
  fs.writeFileSync(file,bytes);tx[4]={role:'assistant',message:{content:[{type:'tool_use',name:'CreatePlan',input:{plan:body}}]}};
  const a={...args,responseText:'',planFile:file,planSha:sha(bytes)};
  assert.equal(verifyRevisionSegment(tx,a),file);
  assert.throws(()=>verifyRevisionSegment(tx,{...a,planSha:sha('other')}),/REVISION_CREATEPLAN_NOT_PROVEN/);
  assert.throws(()=>verifyRevisionSegment(tx.map((x,i)=>i===4?{...x,message:{content:[{type:'tool_use',name:'CreatePlan',input:{plan:'other'}}]}}:x),a),/REVISION_CREATEPLAN_NOT_PROVEN/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('replays only unique ordered StrReplace edits on the exact original Plan',()=>{
 const path=require('node:path'),os=require('node:os');
 const {tx,args}=fixture(),file=path.join(os.tmpdir(),'original.plan.md');
 const edit=(old_string,new_string,extra={})=>({role:'assistant',message:{content:[
  {type:'tool_use',name:'StrReplace',input:{path:file,old_string,new_string,...extra}}]}});
 const segment=[...tx.slice(0,4),edit('alpha','gamma'),edit('gamma beta','final'),...tx.slice(5)];
 const a={...args,originalPlan:Buffer.from('alpha beta'),originalPlanFile:file,planSha:sha('final')};
 assert.equal(verifyRevisionSegment(segment,a),file);
 assert.throws(()=>verifyRevisionSegment(segment,{...a,planSha:sha('other')}),/REVISION_REPLACE_HASH_MISMATCH/);
 assert.throws(()=>verifyRevisionSegment(segment,{...a,originalPlan:Buffer.from('alpha alpha beta')}),/REVISION_REPLACE_NOT_UNIQUE/);
 for(const bad of [edit('alpha','gamma',{replace_all:true}),edit('alpha','gamma',{path:file+'-other'})]){
  const altered=[...segment];altered[4]=bad;
  assert.throws(()=>verifyRevisionSegment(altered,a),/REVISION_REPLACE_INPUT_INVALID/);
 }
 const mixed=[...segment];mixed.splice(4,0,tx[4]);
 assert.throws(()=>verifyRevisionSegment(mixed,a),/REVISION_REPLACE_BASELINE_INVALID/);
});
test('pending dispatch requires explicit pending status and never accepts a different bound conversation',()=>{
 const {dispatchConversationMatches:matches}=require('../../src/core/reviewed-plan-revision');
 const c='11111111-1111-4111-8111-111111111111';
 assert.equal(matches({conversation_id:c},c),true);
 assert.equal(matches({conversation_id:null,conversation_binding_pending:true},c),true);
 assert.equal(matches({conversation_id:null,conversation_binding_pending:false},c),false);
 assert.equal(matches({conversation_id:'different',conversation_binding_pending:true},c),false);
});


test('requires complete successful native writes to tolerate an absent replacement',()=>{
 const path=require('node:path'),os=require('node:os'),file=path.join(os.tmpdir(),'original.plan.md');
 const {tx,args}=fixture();
 const edit=(old_string,new_string)=>({role:'assistant',message:{content:[
  {type:'tool_use',name:'StrReplace',input:{path:file,old_string,new_string}}]}});
 const write=content=>({tool_name:'Write',tool_input:{file_path:file,content},tool_output:{file_path:file,success:true}});
 const segment=[...tx.slice(0,4),edit('alpha','gamma'),edit('absent','ignored'),edit('gamma beta','final'),...tx.slice(5)];
 const a={...args,originalPlan:Buffer.from('alpha beta'),originalPlanFile:file,planSha:sha('final'),
  nativeWrites:[write('gamma beta'),write('final')]};
 assert.equal(verifyRevisionSegment(segment,a),file);
 for(const nativeWrites of [null,[],[write('gamma beta')],[write('gamma beta'),{...write('final'),tool_output:{file_path:file,success:false}}],
  [write('gamma beta'),write('different')],[write('gamma beta'),write('final'),write('extra')]]){
  assert.throws(()=>verifyRevisionSegment(segment,{...a,nativeWrites}),/REVISION_/);
 }
 assert.throws(()=>verifyRevisionSegment(segment,{...a,planSha:sha('other')}),/REVISION_REPLACE_HASH_MISMATCH/);
});
