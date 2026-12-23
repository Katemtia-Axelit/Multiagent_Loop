'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {validateNativeResumeCandidate}=require('../../src/driver/cursor-primary-task-runner.js');
const conversation='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function driverWith({resumeCount=1,error=true,busy=false}={}){
 const actions={resume:0};
 const tab={getAttribute:name=>name==='data-resource-name'?conversation:name==='aria-selected'?'true':null};
 const message={innerText:error?'Connection failed repeatedly':'' ,getClientRects:()=>[{}]};
 const makeButton=()=>({innerText:'Resume',getClientRects:()=>[{}],getAttribute:()=>null,click(){actions.resume++}});
 const buttons=Array.from({length:resumeCount},makeButton);
 const page={evaluate:async(fn,arg)=>{
  const oldDocument=global.document,oldStyle=global.getComputedStyle;
  global.getComputedStyle=()=>({visibility:'visible',display:'block'});
  global.document={querySelectorAll(selector){
   if(selector==='[role="tab"][data-resource-name]')return [tab];
   if(selector==='.composer-rendered-message')return [message];
   if(selector==='button,[role="button"]')return buttons;
   return [];
  },querySelector:()=>busy?{}:null};
  try{return await fn(arg)}finally{global.document=oldDocument;global.getComputedStyle=oldStyle}
 }};
 const driver=Object.create(PrimaryCursorCDPDriver.prototype);driver.getPage=async()=>page;
 driver.osGuard=()=>({process_id:7,process_started_at:'2026-12-24T00:00:00Z',main_is_foreground:false,main_minimized:true});
 return {driver,actions};
}
test('same-conversation network recovery invokes one uniquely visible Resume without focus',async()=>{
 const {driver,actions}=driverWith();
 const result=await driver.resumeNetworkOnce({conversationId:conversation});
 assert.equal(result.ok,true);assert.equal(result.code,'RESUME_INVOKE_RETURNED');
 assert.equal(result.focus_state_unchanged,true);assert.equal(actions.resume,1);
});
test('network recovery refuses missing, duplicate, errorless or busy Resume without clicking',async()=>{
 for(const setup of [{resumeCount:0},{resumeCount:2},{error:false},{busy:true}]){
  const {driver,actions}=driverWith(setup);
  const result=await driver.resumeNetworkOnce({conversationId:conversation});
  assert.equal(result.ok,false);assert.equal(actions.resume,0);
 }
});
test('formal Resume candidate requires one fresh exact no-retry observation',()=>{
 const now=Date.parse('2026-12-24T01:00:00Z'),token='TEST_NETWORK_RESUME_TASK_0001',taskId='TEST-NETWORK-RESUME';
 const value={event_id:'0123456789abcdef',status:'NETWORK_FAILURE_VISIBLE',no_retry:true,task_outcome:'UNKNOWN',
  conversation_id:conversation,generation_id:null,generation_bound:false,resume_control_count:1,
  source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',observed_at:new Date(now-1000).toISOString()};
 const scope={taskToken:token,taskId,conversationId:conversation,observationId:value.event_id,generationId:null,now};
 assert.equal(validateNativeResumeCandidate(value,scope).ok,true);
 assert.equal(validateNativeResumeCandidate({...value,conversation_id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},scope).code,
  'CURRENT_NETWORK_OBSERVATION_NOT_VERIFIED');
 assert.equal(validateNativeResumeCandidate({...value,resume_control_count:2},scope).ok,false);
 assert.equal(validateNativeResumeCandidate(value,{...scope,observationId:'fedcba9876543210'}).ok,false);
 assert.equal(validateNativeResumeCandidate(value,{...scope,now:now+121000}).ok,false);
 assert.equal(validateNativeResumeCandidate({...value,no_retry:false},scope).ok,false);
});
