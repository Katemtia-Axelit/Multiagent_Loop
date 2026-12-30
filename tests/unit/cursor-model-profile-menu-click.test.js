'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {CursorModelProfileController}=require('../../src/core/cursor-model-profile.js');

test('Luna execution accepts the observed High profile without treating Max as High',()=>{
 const {checkProfile,label,MODELS}=require('../../src/core/cursor-model-profile.js');
 const {knownHookModelId}=require('../../src/dispatch/controller-dispatch-task.js');
 const profile={model:'GPT-6 Luna',context:'272K',reasoning:'High',fast:false};
 assert.equal(checkProfile(profile),profile);
 assert.equal(label(profile),'GPT-6 Luna High');
 assert.equal(MODELS[profile.model].menuName,'gpt-6-luna parameters');
 assert.throws(()=>checkProfile({...profile,reasoning:'Max'}),/MODEL_PROFILE_UNSUPPORTED/);
 assert.equal(knownHookModelId(profile),null,'native model ID needs first-hook evidence');
});

test('reviewed DirectAgent settlement recognizes only the evidenced Luna High tuple',()=>{
 const {reviewedDirectAgentHookModelId,knownHookModelId}=require('../../src/dispatch/controller-dispatch-task.js');
 const p={model:'GPT-6 Luna',context:'272K',reasoning:'High',fast:false};
 assert.equal(reviewedDirectAgentHookModelId(p),'gpt-6-luna-high');
 assert.equal(reviewedDirectAgentHookModelId({...p,context:'1M'}),null);
 assert.equal(reviewedDirectAgentHookModelId({...p,fast:true}),null);
 assert.throws(()=>reviewedDirectAgentHookModelId({...p,reasoning:'Max'}),/MODEL_PROFILE_UNSUPPORTED/);
 assert.equal(knownHookModelId(p),null,'Plan/Build first-hook gates remain unchanged');
});

test('model picker menu uses its unique visible DOM control without Puppeteer mouse click',async()=>{
 let menuOpen=false,domClicks=0,mouseClicks=0;
 const trigger={
  querySelector:()=>({}),
  getBoundingClientRect:()=>({width:1,height:1}),
  click(){domClicks++;menuOpen=true;}
 };
 const row={getBoundingClientRect:()=>({width:1,height:1})};
 const previous=global.document;
 global.document={querySelectorAll(selector){
  if(selector.startsWith('.composer-bar-input-buttons button'))return [trigger];
  if(selector==='li[data-testid^="model-item-"]')return menuOpen?[row]:[];
  return [];
 }};
 const page={
  $eval:async()=>{throw Error('not visible')},
  evaluate:async(fn,...args)=>fn(...args),
  click:async()=>{mouseClicks++;throw Error('PUPPETEER_MOUSE_CLICK_USED')}
 };
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page});
  await controller.menu();
  assert.equal(domClicks,1,'the unique visible model picker control was clicked');
  assert.equal(mouseClicks,0,'the hanging Puppeteer mouse-click path was avoided');
 }finally{
  if(previous===undefined)delete global.document;else global.document=previous;
 }
});

test('Plan Build model menu targets the Plan toolbar instead of the composer model picker',async()=>{
 let menuOpen=false,composerClicks=0,planClicks=0;
 const makeTrigger=kind=>({querySelector:()=>({}),getBoundingClientRect:()=>({width:1,height:1}),
  click(){if(kind==='composer')composerClicks++;else planClicks++;menuOpen=true;}});
 const composer=makeTrigger('composer'),plan=makeTrigger('plan'),row={getBoundingClientRect:()=>({width:1,height:1})};
 const previous=global.document;
 global.document={querySelectorAll(selector){
  if(selector==='.composer-bar-input-buttons button')return [composer];
  if(selector==='.plan-breadcrumb-controls button')return [plan];
  if(selector.startsWith('.plan-breadcrumb-controls button:has('))return [plan];
  if(selector==='li[data-testid^="model-item-"]')return menuOpen?[row]:[];
  return [];
 }};
 const page={$eval:async()=>{throw Error('not visible')},evaluate:async(fn,...args)=>fn(...args)};
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page},{scope:'plan-build'});
  await controller.menu();
  assert.equal(planClicks,1);
  assert.equal(composerClicks,0);
 }finally{if(previous===undefined)delete global.document;else global.document=previous;}
});

test('Plan Build model selection fails closed when its scoped control is ambiguous',async()=>{
 let clicks=0;
 const control={querySelector:()=>({}),getBoundingClientRect:()=>({width:1,height:1}),click(){clicks++}};
 const previous=global.document;
 global.document={querySelectorAll(selector){
  if(selector==='.plan-breadcrumb-controls button')return [control,control];
  if(selector.startsWith('.plan-breadcrumb-controls button:has('))return [control,control];
  return [];
 }};
 const page={$eval:async()=>{throw Error('not visible')},evaluate:async(fn,...args)=>fn(...args)};
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page},{scope:'plan-build'});
  await assert.rejects(controller.menu(),/MODEL_PROFILE_PICKER_TRIGGER_NOT_UNIQUE:2/);
  assert.equal(clicks,0);
 }finally{if(previous===undefined)delete global.document;else global.document=previous;}
});

test('model control click fails closed when the target is ambiguous',async()=>{
 let clicks=0;
 const control={getBoundingClientRect:()=>({width:1,height:1}),click(){clicks++}};
 const previous=global.document;
 global.document={querySelectorAll:()=>[control,control]};
 const page={evaluate:async(fn,...args)=>fn(...args)};
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page});
  await assert.rejects(()=>controller.clickUniqueVisible('.model-control','MODEL_CONTROL_NOT_UNIQUE'),
   /MODEL_CONTROL_NOT_UNIQUE:2/);
  assert.equal(clicks,0,'ambiguous controls are never clicked');
 }finally{
  if(previous===undefined)delete global.document;else global.document=previous;
 }
});

test('model parameter submenu is found by its accessible label',async()=>{
 const parameterMenu={
  innerText:'Context\n300K\n1M\nEffort\nLow\nMedium\nHigh\nExtra High\nMax\nOptions\nFast',
  getAttribute:name=>name==='aria-label'?'claude-opus-5-5 parameters':null,
  getBoundingClientRect:()=>({width:1}),
  querySelectorAll:selector=>selector==='li[role="menuitem"]'?[]:[]
 };
 const previous=global.document;
 global.document={querySelectorAll:selector=>selector==='[role="menu"]'?[parameterMenu]:[]};
 const page={evaluate:async(fn,...args)=>fn(...args)};
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page});
  const menu=await controller.readMenu({model:'Claude Opus 5.5'});
  assert.deepEqual(menu,{selected:[],checkboxes:{},hasContext:true});
 }finally{
  if(previous===undefined)delete global.document;else global.document=previous;
 }
});

test('model parameter changes can find the submenu by its accessible label',async()=>{
 let menuOpen=false,editOpen=false,fastChecked=false,parameterClicks=0;
 const trigger={querySelector:()=>({}),getBoundingClientRect:()=>({width:1,height:1}),click(){menuOpen=true}};
 const editButton={innerText:'Edit',click(){editOpen=true}};
 const modelRow={innerText:'Claude Opus 5.5',getBoundingClientRect:()=>({width:1,height:1}),
  querySelectorAll:selector=>selector==='button'?[editButton]:[]};
 const fastRow={innerText:'Fast',getAttribute:name=>name==='aria-checked'?(fastChecked?'true':'false'):null,
  click(){parameterClicks++;fastChecked=!fastChecked}};
 const parameterMenu={innerText:'Claude Opus 5.5 parameters Context 1M Effort Extra High Fast',
  getAttribute:name=>name==='aria-label'?'claude-opus-5-5 parameters':null,
  getBoundingClientRect:()=>({width:1,height:1}),
  querySelectorAll:selector=>selector==='li[role="menuitemcheckbox"]'?[fastRow]:[]};
 const previous=global.document;
 global.document={querySelectorAll(selector){
  if(selector.startsWith('.composer-bar-input-buttons button'))return [trigger];
  if(selector==='li[data-testid^="model-item-"]')return menuOpen?[modelRow]:[];
  if(selector==='[role="menu"]')return editOpen?[parameterMenu]:[];
  return [];
 }};
 const page={
  $eval:async()=>{throw Error('not visible')},
  evaluate:async(fn,...args)=>fn(...args),
  keyboard:{press:async()=>{}}
 };
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page});
  await controller.setParameter({model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true},'fast',true);
  assert.equal(parameterClicks,1,'the accessible-label-only parameter menu received exactly one click');
  assert.equal(fastChecked,true);
 }finally{
  if(previous===undefined)delete global.document;else global.document=previous;
 }
});

test('observed labels do not authorize a profile or select a model during inspection',async()=>{
 const {OBSERVED_PICKER_LABELS,checkProfile}=require('../../src/core/cursor-model-profile.js');
 assert.equal(OBSERVED_PICKER_LABELS['Claude Sonnet 5.6'],'Claude Sonnet 5.6 Low');
 assert.throws(()=>checkProfile({model:'Claude Sonnet 5.6',context:'300K',reasoning:'Low',fast:false}),
  /MODEL_PROFILE_UNSUPPORTED/,'a visible label cannot establish context');
 let opened=false,edited=0,selected=0,closed=0;
 const edit={innerText:'Edit',click(){edited++}};
 const row={innerText:'Claude Sonnet 5.6 Low',getBoundingClientRect:()=>({width:1}),
  getAttribute:()=> 'observed-row-id',querySelectorAll:()=>[edit],click(){selected++}};
 const item={innerText:'Low',getAttribute:k=>k==='role'?'menuitem':null,querySelector:()=>({})};
 const menu={getBoundingClientRect:()=>({width:1}),getAttribute:()=> 'observed parameters',
  querySelectorAll:()=>[item]};
 const previous=global.document;
 global.document={querySelectorAll(s){
  if(s==='li[data-testid^="model-item-"]')return opened?[row]:[];
  if(s==='[role="menu"]')return opened?[menu]:[];
  return [];
 }};
 const page={evaluate:async(fn,...args)=>fn(...args)};
 try{
  const controller=new CursorModelProfileController({getPage:async()=>page});
  controller.safe=async()=>({});
  controller.menu=async()=>{opened=true};
  controller.close=async()=>{closed++;opened=false};
  await assert.rejects(()=>controller.inspectObservedModel('unlisted'),/MODEL_DISCOVERY_TARGET_UNSUPPORTED/);
  const result=await controller.inspectObservedModel('Claude Sonnet 5.6');
  assert.equal(result.parameters.items[0].label,'Low');
  assert.equal(result.row_test_id,'observed-row-id');
  assert.equal(edited,1);assert.equal(selected,0);assert.equal(closed,1);
 }finally{if(previous===undefined)delete global.document;else global.document=previous}
});

test('D2 Opus 5.6 uses observed picker parameters without assuming a hook ID',()=>{
 const {checkProfile,label,MODELS}=require('../../src/core/cursor-model-profile.js');
 const p={model:'Claude Opus 5.6',context:'picker',reasoning:'High',fast:false};
 assert.equal(checkProfile(p),p);
 assert.equal(label(p),'Claude Opus 5.6 High');
 assert.equal(MODELS[p.model].observedOnly,true);
 assert.throws(()=>checkProfile({...p,context:'300K'}),/MODEL_PROFILE_UNSUPPORTED/);
 assert.throws(()=>checkProfile({...p,reasoning:'Low'}),/MODEL_PROFILE_UNSUPPORTED/);
 assert.throws(()=>checkProfile({...p,fast:true}),/MODEL_PROFILE_UNSUPPORTED/);
});
