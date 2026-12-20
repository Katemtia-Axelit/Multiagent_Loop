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
 const mismatchRoot=root(bound);
 result=consume(event({model:'gemini-4-neon-high'}),{dataRoot:mismatchRoot});assert.equal(result.status,'EVENT_MODEL_MISMATCH');
 assert.equal(inspectPhaseOutcome(mismatchRoot,token,'PlanReady').status,'NO_EVENT_OBSERVED');
 assert.equal(readRecords(mismatchRoot)[0].reason_code,'EVENT_MODEL_MISMATCH');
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
 assert.equal(fs.existsSync(path.join(capRoot,'state','cursor-wake-event-claims')),false); const pendingRoot=root(bound),calls=[];
 const wakerPath=path.join(pendingRoot,'fixture-waker.ps1');fs.writeFileSync(wakerPath,'# fixture');
 const firstHop=consume(event(),{dataRoot:pendingRoot,wakerPath,
  runClaimOptions:{spawnSyncFn:(exe,args)=>{calls.push({exe,args});return {status:0,stdout:'{"code":"VALIDATED_NO_SEND","ok":true}\n',stderr:''}}},
  now:()=>new Date('2026-12-20T01:31:00.000Z')});
 assert.equal(firstHop.status,'VALIDATED_NO_SEND');assert.equal(calls.length,1);
 const forwarded=calls[0].args;
 for(const [flag,value] of [['-TaskId',bound.task_id],['-TaskToken',bound.task_token],['-PlanToken',bound.plan_token],
  ['-ExpectedWorkspace',bound.expected_workspace],['-ExpectedModel',bound.expected_model],['-ConversationId',conversation],['-ExpectedGenerationId',generation]])
  assert.equal(forwarded[forwarded.indexOf(flag)+1],value);
 const firstClaim=JSON.parse(fs.readFileSync(firstHop.claim_file,'utf8'));
 assert.equal(firstClaim.binding.conversation_id,null);assert.equal(firstClaim.event.conversation_id,conversation);
 assert.equal(firstClaim.event.generation_id,generation);assert.equal(Object.hasOwn(firstClaim.event,'text'),false);
 assert.equal(inspectPhaseOutcome(pendingRoot,token,'PlanReady').status,'UNKNOWN');
 assert.equal(consume(event(),{dataRoot:pendingRoot,runClaimOptions:{spawnSyncFn:()=>{throw Error('duplicate must not send')}}}).status,'DUPLICATE_EVENT_NO_RETRY');
 assert.equal(calls.length,1);
 const wrongRoot=root(bound),wrongCalls=[];
 result=consume(event({model:'gemini-4-neon-high'}),{dataRoot:wrongRoot,
  runClaimOptions:{spawnSyncFn:(...args)=>{wrongCalls.push(args);return {status:0,stdout:'{"code":"UIA_WAKE_CONFIRMED","ok":true}\n',stderr:''}}}});
 assert.equal(result.status,'EVENT_MODEL_MISMATCH');assert.equal(wrongCalls.length,0);
 assert.equal(fs.existsSync(path.join(wrongRoot,'state','cursor-wake-event-claims')),false);
 const wrongRecord=readRecords(wrongRoot)[0];assert.equal(wrongRecord.reason_code,'EVENT_MODEL_MISMATCH');
 assert.equal(wrongRecord.model_match,false);assert.equal(wrongRecord.task_token,undefined);
 const invalidRoot=root(bound);
 result=consume(event({generation_id:'missing'}),{dataRoot:invalidRoot,runClaimOptions:{spawnSyncFn:()=>{throw Error('invalid identity must not send')}}});
 assert.equal(result.status,'INVALID_EVENT_IDENTITY');
 assert.equal(fs.existsSync(path.join(invalidRoot,'state','cursor-wake-event-claims')),false);
 console.log(JSON.stringify({ok:true,tests:['unbound Hook ingress is bounded and redacted','Plan-prearmed null-conversation binding reaches the existing receiver with exact task/Plan identity','wrong model and invalid identity remain unassigned and never wake','duplicate first-hop event is not sent twice']},null,2));
}finally{for(const p of roots){if(!path.resolve(p).startsWith(path.resolve(os.tmpdir())+path.sep))throw Error('unsafe cleanup');fs.rmSync(p,{recursive:true,force:true});}}
