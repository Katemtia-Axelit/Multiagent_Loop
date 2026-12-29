'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {proveNativePlanArchive}=require('../../src/core/reviewed-plan-evidence');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-archive-proof-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.join(dir,'state-root'),workspace=path.join(dir,'workspace'),projectsRoot=path.join(dir,'projects');
 const traceRoot=path.join(dir,'traces'),cid='11111111-1111-4111-8111-111111111111';
 const gid='22222222-2222-4222-8222-222222222222';
 const m={task_id:'DOT-INFRA-TEST-20261229-1900',task_token:'DOT_INFRA_TEST_20261229_1900',plan_token:'DOT_INFRA_PLAN_20261229_1900'};
 const e={workspace},binding={phase:'PlanReady',codex_thread_id:'33333333-3333-4333-8333-333333333333'};
 const put=(f,s)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,s)};
 const json=(f,o)=>put(f,JSON.stringify(o));
 const rel='.codex/PLAN_'+m.plan_token+'.md',marker=path.join(workspace,...rel.split('/'));
 const markerBody=m.task_id+'\n'+m.task_token+'\nPLAN_TOKEN: '+m.plan_token+'\n';
 const plan=m.task_id+'\n'+m.task_token+'\n[marker]('+rel+')\n';
 const native=path.join(dir,'native.plan.md'),nativeBody='---\nname: test\n---\n\n'+plan;
 put(native,nativeBody);put(marker,markerBody);
 const transcript=path.join(projectsRoot,cid+'.jsonl');
 const tx=[{role:'assistant',message:{content:[
  {type:'tool_use',name:'Write',input:{path:marker,contents:markerBody}},
  {type:'tool_use',name:'CreatePlan',input:{plan}}
 ]}},{type:'turn_ended',status:'success'}];
 const txText=tx.map(x=>JSON.stringify(x)).join('\n')+'\n';put(transcript,txText);
 const response={hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:gid,
  model:'gpt-6.2-sol-high',workspace_root:workspace,transcript_path:transcript,text:'',timestamp:'2026-12-29T12:00:00.000Z'};
 const trace=path.join(traceRoot,path.basename(workspace),cid);
 put(path.join(trace,'responses.jsonl'),JSON.stringify(response)+'\n');
 put(path.join(trace,'tools.jsonl'),JSON.stringify({timestamp:'2026-12-29T11:59:59.000Z'})+'\n');
 const original={conversation_id:cid,generation_id:gid,model:response.model,plan_file:native,
  plan_sha256:sha(nativeBody),collection_sha256:'A'.repeat(64)};
 json(path.join(root,'collections',m.task_token+'.json'),{transcript:{path:transcript,sha256:sha(txText)},
  response_evidence:{timestamp:response.timestamp}});
 const claim={task_id:m.task_id,task_token:m.task_token,phase:'PlanReady',conversation_id:cid,generation_id:gid,
  model:response.model,workspace,status:'EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE',
  receiver_status:'EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE',receiver_exit_code:3,receiver_ok:false,
  no_retry:true,receiver_send_attempted:null,receiver_send_method:null,receiver_stages:['transcript_success_verified'],
  binding:{...m,codex_thread_id:binding.codex_thread_id,expected_model:response.model,expected_workspace:workspace},
  event:{hook_event_name:'afterAgentResponse',conversation_id:cid,generation_id:gid,model:response.model,workspace_roots:[workspace]}};
 const claimFile=path.join(root,'state','cursor-wake-event-claims','claim.json');json(claimFile,claim);
 return {args:{root,m,e,binding,original,traceRoot,projectsRoot},put,json,claim,claimFile,marker,native,trace,transcript};
}
test('archive proves exact native plan and separate authored marker without a wake',t=>{
 const f=fixture(t),p=proveNativePlanArchive(f.args);
 assert.equal(p.wake_outcome,'NOT_SENT');assert.equal(p.plan_generation_id,p.terminal_generation_id);
 assert.equal(p.current_plan_sha256,f.args.original.plan_sha256);
});
test('archive refuses changed marker, plan, build, send and later activity',t=>{
 for(const [change,code] of [
  [f=>f.put(f.marker,'changed'),'ARCHIVE_NATIVE_MARKER_CHANGED'],
  [f=>f.put(f.native,'changed'),'ARCHIVE_NATIVE_PLAN_CHANGED'],
  [f=>f.put(path.join(f.args.root,'state','cursor-build-invocations',f.args.m.task_token+'.json'),'{}'),'ARCHIVE_NATIVE_BUILD_PRESENT'],
  [f=>{f.claim.receiver_send_attempted=true;f.json(f.claimFile,f.claim)},'ARCHIVE_NATIVE_NO_SEND_NOT_PROVEN'],
  [f=>f.put(path.join(f.trace,'tools.jsonl'),JSON.stringify({timestamp:'2026-12-29T12:01:00Z'})),'ARCHIVE_NATIVE_LATER_ACTIVITY'],
  [f=>{f.claim.generation_id='other';f.json(f.claimFile,f.claim)},'ARCHIVE_NATIVE_NO_SEND_NOT_PROVEN']
 ]){
  const f=fixture(t);change(f);assert.throws(()=>proveNativePlanArchive(f.args),new RegExp(code));
 }
});
