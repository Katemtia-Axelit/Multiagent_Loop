'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
(async()=>{
 const root=__dirname;
// Pin the runtime data root to this test's own directory so that the code
// under test reads the SAME fixtures this test writes, and so that the real
// runtime data root is never touched.
process.env.CONTROLLER_LOOP_ROOT=__dirname;
 const tests=[
 {slot:'A',dir:path.join(root,'scratch-cursor-focusfree'),profile:path.join(root,'cursor-cdp-isolated-profile'),port:41381},
 {slot:'B',dir:path.join(root,'scratch-cursor-focusfree-2'),profile:path.join(root,'cursor-cdp-isolated-profile-B'),port:41382}
 ];
 const records=[];
 for(const t of tests){
  const d=new CursorIsolatedCDPDriver({workspace:t.dir,root,port:t.port,profilePath:t.profile});
  try{
   const ready=await d.inspect(t.dir);
   if(ready.workspace_matches!==1||ready.editor_count!==1||ready.new_agent_invokable!==true)throw Error('INSTANCE_NOT_READY_'+t.slot);
   if(!ready.input_empty)throw Error('NONEMPTY_COMPOSER_'+t.slot);
   if(await d.readMode()==='UNKNOWN')throw Error('MODE_UNREADABLE_'+t.slot);
   const pid=d.pid;
   let rejected=false;
   try{await d.inspect(t.dir+'-wrong')}catch(e){rejected=String(e.message).includes('WORKSPACE_DIFFERENT')}
   if(!rejected)throw Error('WRONG_WORKSPACE_ACCEPTED_'+t.slot);
   records.push({slot:t.slot,workspace:path.basename(t.dir),port:t.port,pid,
      mode:await d.readMode(),empty:true,other_workspace_rejected:true});
  }finally{await d.close()}
 }
 if(records[0].pid===records[1].pid)throw Error('SLOTS_MUST_NOT_SHARE_MAIN_PID');
 console.log(JSON.stringify({ok:true,code:'TWO_INDEPENDENT_CURSOR_WORKSPACES_BOUND',records,distinct_pid:true},null,2));
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
