'use strict';
const path=require('path'),fs=require('fs');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver,EXPECTED_MODEL}=require('../../src/driver/cursor-primary-cdp-driver.js');
const root=__dirname,workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L';
const prompt=[
 'TASK_ID: PRIMARY_CURSORFREE_CDP_BACKGROUND_REAL_SMOKE',
 'TASK_TOKEN: '+token,
 'MODE: Ask, NEW top-level chat, strictly READ_ONLY.',
 '这是原 Cursor 主客户端的本地 CDP 传输验收。请不要调用任何工具、执行命令、读写文件、启动子 Agent 或分析现有学习工具代码。',
 '不要改变项目数据。请仅回复以下两行，保持令牌精确：',
 'RESULT: OK',
 'TASK_TOKEN: '+token
].join('\n');
const env={schema_version:1,task_id:'PRIMARY_CURSORFREE_CDP_BACKGROUND_REAL_SMOKE',
 task_token:token,workspace,mode:'Ask',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
(async()=>{
 const driver=new PrimaryCursorCDPDriver({workspace,root});
 try{
  const c=new OneShotDispatcher({root,driver});
  const readiness=await c.preflight(env);
  if(process.argv[2]!=='send'){
   console.log(JSON.stringify({ok:readiness.ok,code:'READ_ONLY_PRIMARY_SMOKE_PREFLIGHT',
     preflight:readiness,expected_model:EXPECTED_MODEL,token,not_sent:true},null,2));
   if(!readiness.ok)process.exitCode=1;
   return;
  }
  if(!readiness.ok)throw Error('PRIMARY_PREFLIGHT_REFUSED_'+readiness.code);
  const res=await c.dispatch(env);
  console.log(JSON.stringify({...res,code:res.code,real_main_cursor:true,
    actual_main_cursor_pid:driver.pid,expected_model:EXPECTED_MODEL,
    not_cli:true,not_isolated_profile:true,strict_read_only:true,
    token,production_learning_tool_files_not_mutated_expected:true},null,2));
  if(!res.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),token,
  no_retry:true},null,2));process.exitCode=1});
