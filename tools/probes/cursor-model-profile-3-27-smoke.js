'use strict';
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {CursorModelProfileController}=require('../../src/core/cursor-model-profile.js');
const {WORKSPACE}=require('../../src/driver/cursor-primary-task-runner.js');
(async()=>{
 const driver=new PrimaryCursorCDPDriver({root:__dirname,workspace:WORKSPACE});
 const controller=new CursorModelProfileController(driver);
 const probes=[
  {model:'Grok 4.7',context:'256K',reasoning:'High',fast:true},
  {model:'Gemini 4 Argon',context:'200K',reasoning:'High',fast:false},
  {model:'Claude Opus 5.5',context:'300K',reasoning:'Medium',fast:false},
  {model:'Muse Wonder',context:'300K',reasoning:'High',fast:false}
 ];
 const results=[];
 for(const profile of probes){
  try{const verified=await controller.ensure(profile);results.push({model:profile.model,ok:true,verified})}
  catch(e){results.push({model:profile.model,ok:false,error:String(e.message||e)});break}
 }
 console.log(JSON.stringify({ok:results.length===probes.length&&results.every(x=>x.ok),kind:'CURSOR_32712_REAL_UI_PARAMETER_VERIFICATION',results},null,2));
 if(results.length!==probes.length||!results.every(x=>x.ok))process.exitCode=1;
})().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1});
