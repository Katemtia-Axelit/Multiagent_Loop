'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {CursorModelProfileController}=require('../../src/core/cursor-model-profile.js');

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
