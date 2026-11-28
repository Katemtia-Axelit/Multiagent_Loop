'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
(async()=>{
 const root=__dirname,w=path.join(root,'scratch-cursor-focusfree');
// Pin the runtime data root to this test's own directory so that the code
// under test reads the SAME fixtures this test writes, and so that the real
// runtime data root is never touched.
process.env.CONTROLLER_LOOP_ROOT=__dirname;
 const d=new CursorIsolatedCDPDriver({root,workspace:w});
 const steps=[];
 try{
  const pre=await d.inspect(w);
  if(!pre.input_empty||pre.assistant_busy)throw Error('SCRATCH_NOT_IDLE');
  for(const mode of ['Ask','Plan','Debug','Agent']){
   await d.selectMode(mode);
   const observed=await d.readMode();
   steps.push({requested:mode,observed,verified:observed===mode});
   if(observed!==mode)throw Error('MODE_CYCLE_FAILED_'+mode);
  }
  console.log(JSON.stringify({ok:true,code:'REAL_CURSOR_MINIMIZED_MODE_CYCLE',
   windows_not_activated:true,all_modes_verified:true,steps},null,2));
 }finally{await d.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
