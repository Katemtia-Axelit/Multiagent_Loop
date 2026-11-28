'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const root=__dirname,workspace=path.join(root,'scratch-cursor-focusfree');
const token='CURSOR_FOCUSFREE_ASK_CDP_20261009_D';
const prompt=[
 'TASK_ID: FOCUS_FREE_ASK_MODE_INDEPENDENT_TEST',
 'TASK_TOKEN: '+token,
 'MODE: Ask. NEW CHAT. READ_ONLY.',
 'Do not use tools, run commands, modify files, or create subagents.',
 'Reply exactly with two lines and nothing else:',
 'RESULT: OK',
 'TASK_TOKEN: '+token
].join('\n');
const env={schema_version:1,task_id:'FOCUS_FREE_ASK_MODE_INDEPENDENT_TEST',
 task_token:token,workspace,mode:'Ask',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
(async()=>{
 const driver=new CursorIsolatedCDPDriver({root,workspace});
 try{
  const res=await new OneShotDispatcher({root,driver}).dispatch(env);
  console.log(JSON.stringify({...res,real_cursor:true,mode:'Ask',no_global_input:true},null,2));
  if(!res.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),no_retry:true}));process.exitCode=1});
