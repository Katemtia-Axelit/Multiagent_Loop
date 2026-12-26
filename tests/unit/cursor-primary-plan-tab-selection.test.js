'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {PrimaryCursorCDPDriver,classifyPlanBuildTabs,classifyNativeInteractionEvidence,
 classifyPendingQuestionMetadata}=require('../../src/driver/cursor-primary-cdp-driver.js');

const conversationId='11111111-1111-4111-8111-111111111111';
const planName='exact-plan.plan.md';
const taskId='DOT-TEST-PLAN-TAB';
function tabs(planSelected=false,duplicatePlan=false){
 const make=(resourceName,selected)=>({resourceName,selected,
  getAttribute(name){return name==='data-resource-name'?this.resourceName:name==='aria-selected'?(this.selected?'true':'false'):null},
  click(){this.selected=true}});
 const result=[make(conversationId,true),make(planName,planSelected)];
 if(duplicatePlan)result.push(make(planName,false));
 return result;
}
function pageFor(tabRows,actions,native=false,hitProven=true){
 const model={innerText:'Gemini 4 Neon High'};
 const build={innerText:'Build',disabled:false,getAttribute:()=>null,getClientRects:()=>[{}],
  getBoundingClientRect:()=>({x:10,y:10,width:20,height:20}),
  click(){actions.build++}};
 const card={textContent:taskId};
 const planTab=tabRows[1];
 planTab.getBoundingClientRect=()=>({left:10,top:10,width:100,height:20});
 const hit={closest:selector=>hitProven&&selector==='[role="tab"][data-resource-name]'?planTab:null};
 return {mouse:{click:async()=>{planTab.selected=true}},evaluate:async(fn,arg)=>{
  const prior=global.document;
  global.innerWidth=800;global.innerHeight=600;
  global.document={elementFromPoint:()=>planTab.selected?build:hit,querySelectorAll(selector){
   if(selector==='[role="tab"][data-resource-name]')return tabRows;
   if(selector==='.composer-rendered-message')return [card];
   if(selector==='.plan-breadcrumb-controls button')return [{
    querySelector:()=>model,getBoundingClientRect:()=>({width:1,height:1})}];
   if(selector==='.plan-breadcrumb-controls .plan-build-button')return native?[build]:[];
   if(selector==='button')return native?[]:[build];
   return [];
  },querySelector:()=>null};
  try{return await fn(arg)}finally{global.document=prior;}
 }};
}
async function run(){
 let checks=0;
 const equal=(a,b)=>{assert.equal(a,b);checks++};
 const nativeWaiting=classifyNativeInteractionEvidence({conversation_tab_count:1,selected_conversation_count:1,
  question_label_visible:true,question_option_count:4,selected_question_option_count:1,
  network_failure_visible:false,agent_stopped_retrying_visible:false,resume_control_count:0,assistant_busy:false});
 equal(nativeWaiting.status,'WAITING_FOR_ANSWER');equal(nativeWaiting.question_surface,'CURSOR_QUESTIONNAIRE_DOM');
 equal(JSON.stringify(nativeWaiting).includes('private-choice-text'),false);
 const nativeNetwork=classifyNativeInteractionEvidence({conversation_tab_count:1,selected_conversation_count:1,
  question_label_visible:false,question_option_count:0,network_failure_visible:true,
  agent_stopped_retrying_visible:false,resume_control_count:1,assistant_busy:false});
 equal(nativeNetwork.status,'NETWORK_FAILURE_VISIBLE');equal(nativeNetwork.resume_control_count,1);
 const nativeMismatch=classifyNativeInteractionEvidence({conversation_tab_count:1,selected_conversation_count:0,
  question_label_visible:true,question_option_count:4,network_failure_visible:true});
 equal(nativeMismatch.status,'UNKNOWN');equal(nativeMismatch.reason_code,'CONVERSATION_NOT_SELECTED');
 const at=Date.parse('2026-12-24T04:30:00Z'),token='TEST_PENDING_QUESTION_0001';
 const ui={ok:true,code:'PENDING_QUESTION',pending:true,task_token_match:true,process_id:123,
  toolbar_count:1,option_count:4,source:'CURSOR_UIA_QUESTIONNAIRE_READ_ONLY',observed_at:new Date(at).toISOString()};
 equal(classifyPendingQuestionMetadata(ui,{taskToken:token,processId:123,now:at}).status,'WAITING_FOR_ANSWER');
 for(const bad of [{...ui,process_id:456},{...ui,task_token_match:false},{...ui,toolbar_count:2},
  {...ui,option_count:0},{...ui,source:'UNTRUSTED'}])
  equal(classifyPendingQuestionMetadata(bad,{taskToken:token,processId:123,now:at}),null);
 equal(classifyPendingQuestionMetadata(ui,{taskToken:token,processId:123,now:at+30001}),null);
 assert.deepEqual(classifyPlanBuildTabs(tabs(false),{conversationId,planName}),
  {ok:true,plan_selected:false,conversation_selected:true,plan_match_count:1,conversation_match_count:1});checks++;
 equal(classifyPlanBuildTabs(tabs(false,true),{conversationId,planName}).code,'BUILD_PLAN_TAB_NOT_UNIQUE');
 equal(classifyPlanBuildTabs([tabs(false)[1]],{conversationId,planName}).code,'BUILD_CONVERSATION_TAB_NOT_UNIQUE');
 equal(classifyPlanBuildTabs([{resourceName:conversationId,selected:false},
  {resourceName:planName,selected:false}],{conversationId,planName}).code,'BUILD_CONVERSATION_TAB_NOT_SELECTED');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'primary-plan-tab-'));
 try{
  const planFile=path.join(root,planName);fs.writeFileSync(planFile,`TASK_ID: ${taskId}\n`);
  const planSha256=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
  const actions={build:0},tabRows=tabs(false),driver=Object.create(PrimaryCursorCDPDriver.prototype);
  driver.workspace=root;driver.expectedModel='Gemini 4 Neon High';driver.boundInstance=null;
  driver.assertStealthWindow=()=>({main_is_foreground:false,main_minimized:true});
  driver.osGuard=()=>({main_is_foreground:false,main_minimized:true});
  driver.guardPlanBuildModel=async()=>driver.expectedModel;
  driver.getPage=async()=>pageFor(tabRows,actions);
  const inspected=await driver.inspectPlanBuild({conversationId,planFile,planSha256,taskId});
  equal(inspected.ready,true);equal(inspected.clicked,false);equal(inspected.requires_plan_selection,true);
  equal(tabRows[1].selected,false);equal(actions.build,0);
  const unhit=Object.create(PrimaryCursorCDPDriver.prototype);
  unhit.assertStealthWindow=driver.assertStealthWindow;unhit.osGuard=driver.osGuard;
  const unhitTabs=tabs(false);unhit.getPage=async()=>pageFor(unhitTabs,actions,false,false);
  await assert.rejects(unhit.selectPlanBuildTab({conversationId,planFile,planSha256}),/BUILD_PLAN_TAB_HIT_UNPROVEN/);
  equal(unhitTabs[1].selected,false);
  const selection=await driver.selectPlanBuildTab({conversationId,planFile,planSha256});
  equal(selection.selected,true);equal(selection.conversation_id,conversationId);
  equal(tabRows[1].selected,true);equal(actions.build,0);
  driver.getPage=async()=>pageFor(tabRows,actions,true);
  const reinspected=await driver.inspectPlanBuild({conversationId,planFile,planSha256,taskId});
  equal(reinspected.ready,true);equal(reinspected.clicked,false);equal(reinspected.plan_tab_selected,true);
  const invoked=await driver.invokePlanBuild({conversationId,planFile,planSha256,taskId});
  equal(invoked.ready,true);equal(invoked.clicked,true);equal(invoked.plan_tab_selected,true);
  equal(tabRows[1].selected,true);equal(actions.build,1);
  const duplicate=Object.create(PrimaryCursorCDPDriver.prototype);
  duplicate.workspace=root;duplicate.expectedModel=driver.expectedModel;
  duplicate.assertStealthWindow=driver.assertStealthWindow;duplicate.osGuard=driver.osGuard;
  duplicate.guardPlanBuildModel=driver.guardPlanBuildModel;
  const duplicateRows=tabs(false,true);duplicate.getPage=async()=>pageFor(duplicateRows,actions);
  await assert.rejects(duplicate.invokePlanBuild({conversationId,planFile,planSha256,taskId}),
   /BUILD_PLAN_TAB_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,
  unique_unselected_plan_is_read_only_until_invoke:true,invoke_selects_and_reads_back_before_single_build:true,
  wrong_or_ambiguous_targets_rejected:true}));
}
run().catch(error=>{console.error(error.stack);process.exitCode=1});
