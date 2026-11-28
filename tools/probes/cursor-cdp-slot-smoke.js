'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const slot=process.argv[2],token=process.argv[3];
if(!['A','B'].includes(slot)||!/^CURSOR_FOCUSFREE_[A-Z0-9_]{12,100}$/.test(token||''))throw Error('ISOLATED_SLOT_AND_TOKEN_REQUIRED');
const root=__dirname;
const config=slot==='A'?{workspace:path.join(root,'scratch-cursor-focusfree'),
profilePath:path.join(root,'cursor-cdp-isolated-profile'),port:41381}:{
workspace:path.join(root,'scratch-cursor-focusfree-2'),
profilePath:path.join(root,'cursor-cdp-isolated-profile-B'),port:41382};
const prompt=[
 'TASK_ID: FOCUS_FREE_MULTI_WORKSPACE_REAL_SMOKE_'+slot,
 'TASK_TOKEN: '+token,
 'MODE: Agent. NEW CHAT. MUTATION: READ_ONLY.',
 'This is a strict isolated GUI transport test in '+path.basename(config.workspace)+'.',
 'Do not use terminals, tools, file writes, or subagents. Do not access the learning tool.',
 'Output exactly these two lines and nothing else:',
 'RESULT: OK',
 'TASK_TOKEN: '+token
].join('\n');
const env={schema_version:1,task_id:'FOCUS_FREE_MULTI_WORKSPACE_REAL_SMOKE_'+slot,
 task_token:token,workspace:config.workspace,mode:'Agent',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
(async()=>{
 const driver=new CursorIsolatedCDPDriver({root,...config});
 try{
 const res=await new OneShotDispatcher({root,driver}).dispatch(env);
 console.log(JSON.stringify({...res,slot,workspace:path.basename(config.workspace),
   actual_cursor_pid:driver.pid,isolated:true,focusfree:true,no_production_write:true},null,2));
 if(!res.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),slot,token,
 no_retry:true}));process.exitCode=1});
