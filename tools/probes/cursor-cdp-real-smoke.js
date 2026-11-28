#!/usr/bin/env node
'use strict';
const path=require('path');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const root=__dirname,workspace=path.join(root,'scratch-cursor-focusfree');
const token='CURSOR_FOCUSFREE_CDP_M1_TEST_20261009_B';
const prompt=[
 'TASK_ID: CURSOR_FOCUSFREE_CDP_M1_REAL_SMOKE',
 'TASK_TOKEN: '+token,
 'MODE: Agent. NEW CHAT. MUTATION: READ_ONLY.',
 'ALLOWED SCOPE: this isolated scratch Cursor workspace only.',
 'FORBIDDEN: file writes, shell commands, subagents, multitask, use of other project data.',
 'Respond with exactly two lines, no additional explanation:',
 'RESULT: OK',
 'TASK_TOKEN: '+token
].join('\n');
const env={schema_version:1,task_id:'CURSOR_FOCUSFREE_M1_REAL_SMOKE',
 task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
(async()=>{
 const driver=new CursorIsolatedCDPDriver({root,workspace});
 try{
  const runner=new OneShotDispatcher({root,driver});
  const result=await runner.dispatch(env);
  console.log(JSON.stringify({...result,real_cursor:true,isolated_profile:true,
    tested_focusfree:true,zero_learning_tool_mutations_expected:true},null,2));
  if(!result.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message),token,no_retry:true}));process.exitCode=1});
