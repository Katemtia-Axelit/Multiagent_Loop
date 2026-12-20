'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {consume,inspectPhaseOutcome}=require('../../src/watchers/cursor-hook-wake-consumer.js');
const token='DOT_INFRA_32_BINDING_DIAGNOSTIC_20261220';
const conversation='e9f00000-0000-4000-8000-000000000001';
const generation='e9f00000-0000-4000-8000-000000000002';
const privateText='PRIVATE_PROMPT_MUST_NOT_BE_PERSISTED';
const roots=[];
function root(binding){const p=fs.mkdtempSync(path.join(os.tmpdir(),'ml32-binding-diagnostic-'));roots.push(p);if(binding){fs.mkdirSync(path.join(p,'state'),{recursive:true});fs.writeFileSync(path.join(p,'state','cursor-wake-binding.json'),JSON.stringify(binding));}return p;}
const bound={schema_version:1,state:'ARMED',no_retry:true,task_id:'TEST-32',task_token:token,plan_token:'PLAN_INFRA_32_BINDING_DIAGNOSTIC_20261220',phase:'PlanReady',expected_workspace:'D:\\workspace\\repo',expected_model:'claude-opus-5-5-xhigh-fast',codex_thread_id:'e9f00000-0000-4000-8000-000000000009',codex_thread_title:'test',plans_directory:'C:\\temp\\plans',conversation_id:null};
function event(overrides={}){return {hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,model:'claude-opus-5-5-xhigh-fast',workspace_roots:['/d:/workspace/repo'],text:privateText,...overrides};}
function readRecords(p){const d=path.join(p,'state','cursor-wake-event-rejections');return fs.existsSync(d)?fs.readdirSync(d).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(fs.readFileSync(path.join(d,n),'utf8'))):[];}
try{
 const unboundRoot=root();
 let result=consume(event(),{dataRoot:unboundRoot,now:()=>new Date('2026-12-20T01:30:00.000Z')});
 assert.equal(result.status,'NO_ACTIVE_WAKE_BINDING');assert.equal(result.ingress_recorded,true);
 result=consume(event(),{dataRoot:unboundRoot,now:()=>new Date('2026-12-20T01:30:01.000Z')});
 assert.equal(result.status,'NO_ACTIVE_WAKE_BINDING');assert.equal(result.duplicate_ingress,true);
 const ingress=readRecords(unboundRoot);assert.equal(ingress.length,1);assert.equal(ingress[0].reason_code,'NO_ACTIVE_WAKE_BINDING');
 assert.equal(JSON.stringify(ingress).includes(privateText),false);assert.equal(JSON.stringify(ingress).includes(conversation),false);
 assert.equal(fs.existsSync(path.join(unboundRoot,'state','cursor-wake-event-claims')),false);
 const mismatchRoot=root({...bound,task_id:'OTHER-TASK',task_token:'OTHER_TASK_BINDING_20261220',plan_token:'PLAN_OTHER_TASK_BINDING_20261220'});
 result=consume(event(),{dataRoot:mismatchRoot});assert.equal(result.status,'CONVERSATION_BINDING_PENDING');
 assert.equal(inspectPhaseOutcome(mismatchRoot,token,'PlanReady').status,'NO_EVENT_OBSERVED');
 assert.equal(inspectPhaseOutcome(mismatchRoot,'OTHER_TASK_BINDING_20261220','PlanReady').status,'NO_EVENT_OBSERVED');
 assert.equal(readRecords(mismatchRoot)[0].task_token,undefined);
 assert.equal(fs.existsSync(path.join(mismatchRoot,'state','cursor-wake-event-claims')),false);
 const capRoot=root();
 let capped=null;
 for(let i=1;i<=66;i++){
  const suffix=String(i).padStart(12,'0');
  capped=consume(event({generation_id:'e9f00000-0000-4000-8000-'+suffix}),{dataRoot:capRoot});
 }
 assert.equal(capped.status,'UNBOUND_EVENT_AUDIT_CAP_REACHED_NO_SEND');
 assert.equal(fs.readdirSync(path.join(capRoot,'state','cursor-wake-event-rejections')).filter(n=>n.startsWith('unbound.')&&n.endsWith('.json')).length,65);
 assert.equal(fs.existsSync(path.join(capRoot,'state','cursor-wake-event-claims')),false); const pendingRoot=root(bound);
 result=consume(event(),{dataRoot:pendingRoot,now:()=>new Date('2026-12-20T01:31:00.000Z')});
 assert.equal(result.status,'CONVERSATION_BINDING_PENDING');assert.equal(result.ingress_recorded,true);
 const pendingRecords=readRecords(pendingRoot);assert.equal(pendingRecords.length,1);assert.equal(pendingRecords[0].reason_code,'CONVERSATION_BINDING_PENDING');assert.equal(pendingRecords[0].task_token,undefined);
 assert.equal(inspectPhaseOutcome(pendingRoot,token,'PlanReady').status,'NO_EVENT_OBSERVED');
 result=consume(event(),{dataRoot:pendingRoot});assert.equal(result.status,'CONVERSATION_BINDING_PENDING');assert.equal(result.duplicate_ingress,true);
 assert.equal(fs.existsSync(path.join(pendingRoot,'state','cursor-wake-event-claims')),false);
 result=consume(event({model:'gemini-4-neon-high'}),{dataRoot:pendingRoot});assert.equal(result.status,'CONVERSATION_BINDING_PENDING');
 assert.ok(readRecords(pendingRoot).some(x=>x.model_match===false));
 assert.equal(inspectPhaseOutcome(pendingRoot,token,'PlanReady').status,'NO_EVENT_OBSERVED');
 console.log(JSON.stringify({ok:true,tests:['unbound Hook ingress is bounded and redacted','conversation-pending event persists UNKNOWN and never claims','duplicates and mismatched models remain unassigned without waking']},null,2));
}finally{for(const p of roots){if(!path.resolve(p).startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('unsafe cleanup');fs.rmSync(p,{recursive:true,force:true});}}
