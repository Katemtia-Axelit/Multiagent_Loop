'use strict';
/**
 * cursor-cdp-multi-workspace.test.js
 *
 * Binds TWO independent isolated Cursor instances (slots A and B, ports
 * 41381 and 41382). Requires both live isolated Cursor instances; without
 * them the test reports an EXPLICIT SKIP with the reason - never a pass.
 */
const path=require('path');
const test=require('node:test');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {isolatedCursorReady}=require('./helpers/environment-capability.js');
test('two independent Cursor workspaces are bound to distinct processes',async(t)=>{
 const root=__dirname;
 // Pin the runtime data root to this test's own directory so that the code
 // under test reads the SAME fixtures this test writes, and so that the real
 // runtime data root is never touched.
 process.env.CONTROLLER_LOOP_ROOT=__dirname;
 const tests=[
  {slot:'A',dir:path.join(root,'scratch-cursor-focusfree'),profile:path.join(root,'cursor-cdp-isolated-profile'),port:41381},
  {slot:'B',dir:path.join(root,'scratch-cursor-focusfree-2'),profile:path.join(root,'cursor-cdp-isolated-profile-B'),port:41382}
 ];
 for(const slot of tests){
  const ready=await isolatedCursorReady(slot.port);
  if(!ready.ready){t.skip('SLOT_'+slot.slot+'_UNAVAILABLE:'+ready.reason);return}
 }
 const records=[];
 for(const slot of tests){
  const d=new CursorIsolatedCDPDriver({workspace:slot.dir,root,port:slot.port,profilePath:slot.profile});
  try{
   const ready=await d.inspect(slot.dir);
   if(ready.workspace_matches!==1||ready.editor_count!==1||ready.new_agent_invokable!==true)throw Error('INSTANCE_NOT_READY_'+slot.slot);
   if(!ready.input_empty)throw Error('NONEMPTY_COMPOSER_'+slot.slot);
   if(await d.readMode()==='UNKNOWN')throw Error('MODE_UNREADABLE_'+slot.slot);
   const pid=d.pid;
   let rejected=false;
   try{await d.inspect(slot.dir+'-wrong')}catch(e){rejected=String(e.message).includes('WORKSPACE_DIFFERENT')}
   if(!rejected)throw Error('WRONG_WORKSPACE_ACCEPTED_'+slot.slot);
   records.push({slot:slot.slot,workspace:path.basename(slot.dir),port:slot.port,pid,
      mode:await d.readMode(),empty:true,other_workspace_rejected:true});
  }finally{await d.close()}
 }
 if(records[0].pid===records[1].pid)throw Error('SLOTS_MUST_NOT_SHARE_MAIN_PID');
 console.log(JSON.stringify({ok:true,code:'TWO_INDEPENDENT_CURSOR_WORKSPACES_BOUND',records,distinct_pid:true},null,2));
});
