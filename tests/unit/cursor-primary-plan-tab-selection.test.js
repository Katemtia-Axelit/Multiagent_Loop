'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {PrimaryCursorCDPDriver,classifyPlanBuildTabs,classifyNativeInteractionEvidence,
 classifyPendingQuestionMetadata,strictPlanBuildPageProbe}=require('../../src/driver/cursor-primary-cdp-driver.js');

const conversationId='11111111-1111-4111-8111-111111111111';
const planName='exact-plan.plan.md';
const taskId='DOT-TEST-PLAN-TAB';
const taskToken='DOT_TEST_PLAN_TAB';
const planToken='DOT_TEST_PLAN_TAB_PLAN';
const expectedModel='Claude Sonnet 5.6 Low';
function tabs(planSelected=false,duplicatePlan=false){
 const make=(resourceName,selected)=>({resourceName,selected,
  getAttribute(name){return name==='data-resource-name'?this.resourceName:name==='aria-selected'?(this.selected?'true':'false'):null},
  click(){this.selected=true}});
 const result=[make(conversationId,true),make(planName,planSelected)];
 if(duplicatePlan)result.push(make(planName,false));
 return result;
}
function element({tag='BUTTON',className='plan-build-button',text='Build',containsSelf=true,menu=false,surface='original'}={}){
 return {tagName:tag,className,innerText:text,textContent:text,disabled:false,getAttribute:()=>null,
  getBoundingClientRect:()=>({x:10,y:10,width:20,height:20}),
  closest:(sel)=>{
   if(menu&&/\[role="menu"\]/.test(sel))return {};
   if(/breadcrumb/.test(sel))return surface==='breadcrumb'?{}:null;
   if(/editor|monaco|workbench/.test(sel))return surface==='original'?{}:null;
   return null;
  },
  contains:(x)=>containsSelf&&x===element,click(){},querySelector(){return null}};
}
function pageFor(tabRows,actions,options={}){
 const modelText={innerText:expectedModel};
 const build=element({text:options.buildText||'Build\nCtrl+⏎',surface:options.surface||'original'});
 build.click=()=>{actions.build++};
 const modelButton={getAttribute:n=>n==='aria-expanded'&&options.expanded?'true':'false',querySelector:()=>modelText,getBoundingClientRect:()=>({x:100,y:10,width:80,height:20}),
  contains:(x)=>x===modelButton,click:()=>{actions.modelMenu++}};
 const menu=options.menuOpen?{getAttribute:()=>null,getBoundingClientRect:()=>({x:90,y:30,width:160,height:120}),
  contains:(x)=>x===menu||x===options.menuHit}:null;
 const cards=options.cards===undefined?[{textContent:taskId+' '+planToken}]:options.cards;
 const hit=options.hit===undefined?build:options.hit;
 const tab=tabRows[1];tab.getBoundingClientRect=()=>({left:10,top:10,width:100,height:20});
 const tabHit={closest:selector=>options.tabHit===false?null:selector==='[role="tab"][data-resource-name]'?tab:null};
 return {mouse:{click:async(x,y)=>{
  if(typeof x==='number'&&typeof y==='number'&&x===20&&y===20)actions.build++;
  tab.selected=true;
 }},evaluate:async(fn,arg)=>{
  const prior=global.document;
  global.innerWidth=800;global.innerHeight=600;
  global.document={
   elementFromPoint:()=>arg&&arg.name?tabHit:hit,
   querySelector(selector){
    if(selector==='[aria-label="Stop generating"],[title="Stop generating"]')return options.busy?{}:null;
    if(options.menuOpen&&/\[role="menu"\]/.test(selector))return menu;
    return null;
   },
   querySelectorAll(selector){
    if(selector==='[role="tab"][data-resource-name]')return tabRows;
    if(selector==='.composer-rendered-message')return cards;
    if(selector==='.plan-breadcrumb-controls button')return [modelButton];
    if(selector.startsWith('[role="menu"],[role="listbox"]'))return options.menuOpen?[menu]:[];
    if(selector==='.plan-breadcrumb-controls .plan-build-button')return options.native?[build]:[];
    if(selector==='button')return options.native?[]:[build];
    return [];
   }
  };
  try{if(options.serialized){const vm=require('node:vm');return await vm.runInNewContext('('+fn.toString()+')(arg)',{document:global.document,innerWidth:800,innerHeight:600,arg});}return await fn(arg)}finally{global.document=prior;}
 }};
}
function makeDriver(tabRows,actions,options={}){
 const driver=Object.create(PrimaryCursorCDPDriver.prototype);
 driver.workspace=options.workspace||process.cwd();driver.expectedModel=expectedModel;driver.boundInstance=null;
 driver.assertStealthWindow=()=>({main_is_foreground:false,main_minimized:true});
 driver.osGuard=()=>({main_is_foreground:false,main_minimized:true});
 driver.guardPlanBuildModel=async()=>driver.expectedModel;
 driver.getPage=async()=>pageFor(tabRows,actions,options);
 return driver;
}
async function run(){
 let checks=0;
 const equal=(a,b)=>{assert.equal(a,b);checks++};
 const nativeWaiting=classifyNativeInteractionEvidence({conversation_tab_count:1,selected_conversation_count:1,
  question_label_visible:true,question_option_count:4,selected_question_option_count:1,
  network_failure_visible:false,agent_stopped_retrying_visible:false,resume_control_count:0,assistant_busy:false});
 equal(nativeWaiting.status,'WAITING_FOR_ANSWER');equal(nativeWaiting.question_surface,'CURSOR_QUESTIONNAIRE_DOM');
 equal(JSON.stringify(nativeWaiting).includes('private-choice-text'),false);
 // The probe body is serialized into the Browser/CDP evaluation context: no
 // module-scope helpers may be referenced (production failure: activationSurfaceFor is not defined).
 const cleanActions={build:0,modelMenu:0};
 const cleanPage=pageFor(tabs(true),cleanActions,{native:true,serialized:true});
 const cleanArgs={conversationId,planName,taskId,taskToken,planToken,planSha256:'A'.repeat(64),
  expectedModel,click:false};
 const cleanProbe=await cleanPage.evaluate(strictPlanBuildPageProbe,cleanArgs);
 equal(cleanProbe.ready,true);
 equal(cleanProbe.activation_surface,'ORIGINAL_EDITOR_TOP_BUILD');
 equal(cleanProbe.build_control_is_native_editor_top,true);
 equal(cleanProbe.input_dispatch,'CDP_MOUSE_TRUSTED_POINTER');
 equal(cleanProbe.element_click_count,0);
 equal(cleanActions.build,0);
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
 equal(strictPlanBuildPageProbe.name,'strictPlanBuildPageProbe');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'primary-plan-tab-'));
 try{
  const planFile=path.join(root,planName),planText='TASK_ID: '+taskToken+'\nTASK_TOKEN: '+taskToken+'\nPLAN_TOKEN: '+planToken+'\n';
  fs.writeFileSync(planFile,planText);
  const planSha256=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
  const args={conversationId,planFile,planSha256,taskId,taskToken,planToken};
  const actions={build:0,modelMenu:0},tabRows=tabs(false);
  const driver=makeDriver(tabRows,actions);
  // Native Cursor format uses the canonical token for TASK_ID and a distinct PLAN_TOKEN.
  const nativeTask='DOT_LEARN_110_124_125_MODULAR_CI_FOLLOWUP_20261224_2315';
  const nativePlan='DOT_LEARN_110_124_125_MODULAR_CI_FOLLOWUP_PLAN_20261224_2315';
  const nativeText='TASK_ID: '+nativeTask+'\nTASK_TOKEN: '+nativeTask+'\nPLAN_TOKEN: '+nativePlan+'\n';
  fs.writeFileSync(planFile,nativeText);
  const nativeArgs={...args,taskId:nativeTask.replace(/_/g,'-'),taskToken:nativeTask,planToken:nativePlan,
   planSha256:crypto.createHash('sha256').update(nativeText).digest('hex').toUpperCase()};
  equal((await driver.inspectPlanBuild(nativeArgs)).requires_plan_selection,true);
  await assert.rejects(driver.inspectPlanBuild({...nativeArgs,planToken:'DOT_OTHER_PLAN_TOKEN'}),
   /BUILD_PLAN_TASK_IDENTITY_MISMATCH/);checks++;
  await assert.rejects(driver.inspectPlanBuild({...nativeArgs,taskId:'DOT-OTHER-TASK'}),
   /BUILD_TARGET_IDENTITY_REQUIRED/);checks++;
  fs.writeFileSync(planFile,planText);

  const inspected=await driver.inspectPlanBuild(args);
  equal(inspected.ready,true);equal(inspected.clicked,false);equal(inspected.requires_plan_selection,true);
  equal(tabRows[1].selected,false);equal(actions.build,0);
  const unhit=makeDriver(tabs(false),actions,{tabHit:false});
  await assert.rejects(unhit.selectPlanBuildTab(args),/BUILD_PLAN_TAB_HIT_UNPROVEN/);checks++;
  const selection=await driver.selectPlanBuildTab({...args,taskId});
  equal(selection.selected,true);equal(selection.conversation_id,conversationId);
  equal(selection.plan_sha256,planSha256);equal(selection.plan_token,planToken);
  equal(tabRows[1].selected,true);equal(actions.build,0);
  driver.getPage=async()=>pageFor(tabRows,actions,{native:true});
  driver.getPage=async()=>pageFor(tabRows,actions,{native:true,serialized:true});
  const reinspected=await driver.inspectPlanBuild(args);
  equal(reinspected.ready,true);equal(reinspected.clicked,false);equal(reinspected.plan_tab_selected,true);
  equal(reinspected.plan_token,planToken);equal(reinspected.hit_evidence.unique_build_control,1);
  const invoked=await driver.invokePlanBuild(args);
  equal(invoked.ready,true);equal(invoked.clicked,true);equal(invoked.plan_tab_selected,true);
  equal(invoked.build_model,expectedModel);equal(invoked.plan_sha256,planSha256);
  equal(invoked.hit_evidence.candidate_hits[0].hit_ok,true);
  equal(invoked.activation_surface,'ORIGINAL_EDITOR_TOP_BUILD');
  equal(invoked.input_dispatch,'CDP_MOUSE_TRUSTED_POINTER');
  equal(invoked.element_click_count,0);
  equal(tabRows[1].selected,true);equal(actions.build,1);equal(actions.modelMenu,0);
  const breadcrumb=makeDriver(tabs(true),actions,{native:true,surface:'breadcrumb'});
  await assert.rejects(breadcrumb.invokePlanBuild(args),/BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN/);checks++;
  equal(actions.build,1);
  const breadcrumbInspect=await breadcrumb.inspectPlanBuild(args);
  equal(breadcrumbInspect.activation_surface,'PLAN_BREADCRUMB_BUILD');
  equal(breadcrumbInspect.input_dispatch,'CDP_MOUSE_TRUSTED_POINTER');
  equal(breadcrumbInspect.element_click_count,0);
  const duplicate=makeDriver(tabs(false,true),actions);
  await assert.rejects(duplicate.invokePlanBuild(args),/BUILD_PLAN_TAB_NOT_UNIQUE/);checks++;
  equal(actions.build,1);

  const menuHit=element({tag:'DIV',className:'model-menu-item',text:'Claude Sonnet 5.6 Low',menu:true});
  const modelMenu=makeDriver(tabs(true),actions,{native:true,menuOpen:true,menuHit,hit:menuHit});
  await assert.rejects(modelMenu.invokePlanBuild(args),/BUILD_MODEL_MENU_NOT_BUILD/);checks++;
  equal(actions.build,1);equal(actions.modelMenu,0);
  const expanded=makeDriver(tabs(true),actions,{native:true,expanded:true});
  await assert.rejects(expanded.invokePlanBuild(args),/BUILD_MODEL_MENU_NOT_BUILD/);checks++;
  equal(actions.build,1);
  // Model-labelled editor tabs are ordinary controls, not open popups.
  const ordinary=makeDriver(tabs(true),actions,{native:true});
  equal((await ordinary.inspectPlanBuild(args)).ready,true);

  const menuButton=makeDriver(tabs(true),actions,{native:true,hit:element({tag:'BUTTON',className:'model-picker-trigger',text:'Model'})});
  await assert.rejects(menuButton.invokePlanBuild(args),/BUILD_CONTROL_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  const ineffective=makeDriver(tabs(true),actions,{native:true,hit:element({tag:'DIV',className:'overlay',text:'',containsSelf:false})});
  await assert.rejects(ineffective.invokePlanBuild(args),/BUILD_CONTROL_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  // Virtualized / missing task-plan card is refused before any trusted pointer.
  const virtualized=makeDriver(tabs(true),actions,{native:true,cards:[]});
  const inspectVirtualized=await virtualized.inspectPlanBuild(args);
  equal(inspectVirtualized.ready,true);equal(inspectVirtualized.task_card_virtualized,true);
  let virtualizedInvoked=false;
  virtualized.getPage=async()=>{
   const p=pageFor(tabRows,actions,{native:true,cards:[]});
   const evaluate=p.evaluate;
   p.evaluate=async(fn,arg)=>{
    const result=await evaluate(fn,arg);
    if(arg&&arg.click===false&&result?.ready===true&&result.task_card_virtualized===true){
     virtualizedInvoked=true;
     throw Error('NO_MATCHING_TASK_CARD_VIRTUALIZED');
    }
    return result;
   };
   return p;
  };
  await assert.rejects(virtualized.invokePlanBuild(args),/NO_MATCHING_TASK_CARD_VIRTUALIZED/);checks++;
  equal(virtualizedInvoked,true);equal(actions.build,1);
  const wrongCard=makeDriver(tabs(true),actions,{native:true,cards:[{textContent:'another unrelated card'}],
   hit:element({tag:'DIV',className:'overlay',text:'',containsSelf:false})});
  await assert.rejects(wrongCard.invokePlanBuild(args),/BUILD_CONTROL_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  const duplicateCard=makeDriver(tabs(true),actions,{native:true,cards:[{textContent:taskId+' '+planToken},{textContent:taskId+' '+planToken}]});
  await assert.rejects(duplicateCard.invokePlanBuild(args),/BUILD_TASK_PLAN_CARD_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  const marker='PLAN_REVISION_REQUEST_11111111-1111-4111-8111-111111111111';
  const human=textContent=>({textContent,getAttribute:name=>name==='data-message-role'?'human':null});
  const revision=makeDriver(tabs(true),actions,{native:true,cards:[human(taskId+' '+planToken),human(taskId+' '+planToken+' '+marker)]});
  revision.revisionMarker=marker;
  equal((await revision.inspectPlanBuild(args)).matching_task_card_count,1);
  revision.revisionMarker='PLAN_REVISION_REQUEST_22222222-2222-4222-8222-222222222222';
  // With click:false the probe is read-only; the click guard belongs to
  // checkPlanBuild before any trusted pointer action.
  equal((await revision.inspectPlanBuild(args)).task_card_virtualized,true);
  revision.revisionMarker=marker;
  const ambiguous=makeDriver(tabs(true),actions,{native:true,cards:[human(taskId+' '+planToken+' '+marker),human(taskId+' '+planToken+' '+marker)]});
  ambiguous.revisionMarker=marker;
  await assert.rejects(ambiguous.invokePlanBuild(args),/BUILD_TASK_PLAN_CARD_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  const wrongConversation=makeDriver(tabs(true),actions,{native:true});
  await assert.rejects(wrongConversation.invokePlanBuild({...args,conversationId:'not-a-uuid'}),
   /BUILD_TARGET_IDENTITY_REQUIRED/);checks++;
  await assert.rejects(wrongConversation.invokePlanBuild({...args,
   conversationId:'22222222-2222-4222-8222-222222222222'}),/BUILD_CONVERSATION_TAB_NOT_UNIQUE/);checks++;
  equal(actions.build,1);
  fs.writeFileSync(planFile,planText.replace(taskToken,'DOT_OTHER_PLAN_TASK'));
  await assert.rejects(driver.invokePlanBuild(args),/BUILD_PLAN_TASK_IDENTITY_MISMATCH|BUILD_PLAN_TASK_TOKEN_MISMATCH/);checks++;
  equal(actions.build,1);
  fs.writeFileSync(planFile,planText);
  await assert.rejects(driver.invokePlanBuild({...args,planSha256:'0'.repeat(64)}),/BUILD_PLAN_CHANGED_BEFORE_CLICK/);checks++;
  equal(actions.build,1);
  const wrongModel=makeDriver(tabs(true),actions,{native:true});
  wrongModel.expectedModel='Claude Opus 5.6 High';
  wrongModel.guardPlanBuildModel=async()=>wrongModel.expectedModel;
  await assert.rejects(wrongModel.invokePlanBuild(args),/BUILD_PLAN_MODEL_MISMATCH/);checks++;
  equal(actions.build,1);
  const busy=makeDriver(tabs(true),actions,{native:true,busy:true});
  await assert.rejects(busy.invokePlanBuild(args),/CURSOR_ALREADY_GENERATING_NO_RETRY/);checks++;
  equal(actions.build,1);
  equal(fs.readFileSync(planFile,'utf8'),planText);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,
  unique_unselected_plan_is_read_only_until_invoke:true,invoke_selects_and_reads_back_before_single_build:true,
  exact_plan_identity_and_model_verified:true,model_menu_and_ineffective_hits_refused:true,
  pre_click_refusal_performs_zero_build_clicks:true}));
}
run().catch(error=>{console.error(error.stack);process.exitCode=1});
