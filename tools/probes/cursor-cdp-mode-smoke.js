'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const root=__dirname;
const mode=process.argv[2],token=process.argv[3];
if(!['Ask','Plan','Debug'].includes(mode)||!/^CURSOR_FOCUSFREE_[A-Z0-9_]{12,100}$/.test(token||''))throw Error('SAFE_MODE_TOKEN_REQUIRED');
const config={workspace:path.join(root,'scratch-cursor-focusfree'),
 profilePath:path.join(root,'cursor-cdp-isolated-profile'),port:41381};
const prompt=[
 'TASK_TOKEN: '+token,
 'This is a read-only isolated focus-free '+mode+' mode acceptance test.',
 'No tool execution, terminals, file modifications, subagents, or project analysis.',
 'Reply with exactly two lines, in this exact order, and do not omit the TASK_TOKEN:',
 'TASK_TOKEN: '+token,
 'RESULT: OK'
].join('\n');
const env={schema_version:1,task_id:'FOCUS_FREE_MODE_'+mode.toUpperCase()+'_SMOKE',
 task_token:token,workspace:config.workspace,mode,chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
(async()=>{
 const driver=new CursorIsolatedCDPDriver({root,...config});
 try{
  const res=await new OneShotDispatcher({root,driver}).dispatch(env);
  console.log(JSON.stringify({...res,mode,isolated:true,no_retry:true},null,2));
  if(!res.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),mode,no_retry:true}));process.exitCode=1});
