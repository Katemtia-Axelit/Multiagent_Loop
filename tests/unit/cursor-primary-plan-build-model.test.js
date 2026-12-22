'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');

function trigger(label){return {querySelector:()=>({innerText:label}),getBoundingClientRect:()=>({width:1,height:1}),
 querySelectorAll:()=>[],innerText:label}}

test('Build model guard reads the Plan toolbar, independent of composer model',async()=>{
 const previous=global.document;
 const composer=trigger('Claude Opus 5.5 1M Extra High Fast');
 const plan=trigger('Gemini 4 Neon High');
 global.document={querySelectorAll(selector){
  if(selector==='.plan-breadcrumb-controls button')return [plan];
  if(selector==='.composer-bar-input-buttons button')return [composer];
  return [];
 }};
 try{
  const driver=Object.create(PrimaryCursorCDPDriver.prototype);
  driver.expectedModel='Gemini 4 Neon High';driver.getPage=async()=>({evaluate:async fn=>fn()});
  assert.equal(await driver.guardPlanBuildModel(),'Gemini 4 Neon High');
 }finally{if(previous===undefined)delete global.document;else global.document=previous;}
});

test('Build model guard rejects the wrong Plan toolbar model even when composer matches',async()=>{
 const previous=global.document;
 const composer=trigger('Gemini 4 Neon High');
 const plan=trigger('Claude Opus 5.5 1M Extra High Fast');
 global.document={querySelectorAll(selector){
  if(selector==='.plan-breadcrumb-controls button')return [plan];
  if(selector==='.composer-bar-input-buttons button')return [composer];
  return [];
 }};
 try{
  const driver=Object.create(PrimaryCursorCDPDriver.prototype);
  driver.expectedModel='Gemini 4 Neon High';driver.getPage=async()=>({evaluate:async fn=>fn()});
  await assert.rejects(driver.guardPlanBuildModel(),/CURSOR_PLAN_BUILD_MODEL_NOT_SELECTED/);
 }finally{if(previous===undefined)delete global.document;else global.document=previous;}
});
