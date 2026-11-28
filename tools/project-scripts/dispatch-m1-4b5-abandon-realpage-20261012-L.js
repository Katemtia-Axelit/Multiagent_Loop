'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4B5_ABANDON_REALPAGE_20261012_L",taskId="LT-M1-4B5-ABANDON-REALPAGE";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec='tests/e2e/factory-realpage-safe.spec.js';
const prompt="TASK_TOKEN: LT_M1_4B5_ABANDON_REALPAGE_20261012_L\nTASK_ID: LT-M1-4B5-ABANDON-REALPAGE\n\n你是用户原主 Cursor GUI 中全新的顶层 Agent。继续 OPEN Batch LEARNING_TOOL_M1_CORE_LOOP_20261011 的 M1.4B 真实 Factory 页面测试，禁止内部子代理、替代 Cursor Profile、全局按键和绕过安全控制。\n\n目标仅为 tests/e2e/factory-realpage-safe.spec.js 添加场景 G：在现有 TEMP 合成 SQLite、空 Vault、127.0.0.1 随机端口的真实 Flask Factory 页面中，真实抽卡选择任务并启动计时，观察 timer Dock active。首次点击 #timerDockStopBtn 时取消原生 confirm，断言未提交 /api/timer/complete，活动会话保持；第二次点击并确认，应恰好一次真实 POST /api/timer/complete，提交 result=abandoned、reason=early_finish，HTTP200；随后 active session 为 null、Dock 回到 idle，被中断任务仍未 completed、未被弃牌；没有 /api/tasks/<id>/complete 或 /api/tasks/<id>/feedback POST。不得使用核心 API mock、page.setContent 或跳过这些真实断言。\n\n先只读检查现有 A-F、TEMP Factory fixture、static/app.js stopTimerFromDock、timer_bp.py；保留原有六项。唯一获准写入是 tests/e2e/factory-realpage-safe.spec.js，其他代码、配置、生产数据库和 WAL/SHM、用户笔记、Obsidian、既有脏文件及 K 留下的 .tmp_ast_check.js 均不得读写真实数据或修改。不在项目根写临时辅助脚本，测试输出放在 %TEMP%，不得使用生产5000端口或联网下载。若业务真实 RED，保留证据、报告后续，不扩大修改范围。\n\n验收要求：node --check 实际目标文件 EXIT0；本地 pinned Playwright 按 tests/e2e/playwright.factory-safe.config.js 运行 A-G 完整真实浏览器测试，争取 7/7 PASS；现有 tests/characterize 的 Python pytest 115项和69 subtests 全部通过。务必如实报告真实命令和退出码，不能把无法执行当通过。工具最多55次、调试最多2次，提早收束。中文 Handoff 最后一行必须严格为：\nTASK_TOKEN: LT_M1_4B5_ABANDON_REALPAGE_20261012_L";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,
 mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:55,max_debug_cycles:2},
 deliverables:[spec],write_scope:[spec],prompt};
const controller=(...args)=>{const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],
 {encoding:'utf8',timeout:45000,windowsHide:true,maxBuffer:400000});
 if(p.status!==0)throw Error('CONTROLLER_'+args[0]+'_FAILED_'+(p.stdout||p.stderr||'').slice(0,350));
 const o=JSON.parse(p.stdout);if(o.ok!==true)throw Error('CONTROLLER_'+args[0]+'_REFUSED_'+o.code);return o;};
class QuickConfirm extends PrimaryCursorCDPDriver{
 async confirm(t){
  if(!this.created||t!==token)throw Error('CONFIRM_TARGET_MISMATCH');
  const journal=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
  const since=Date.parse(journal.submit_intent_at);
  const trRoot=path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae','agent-transcripts');
  for(let i=0;i<50;i++){
   this.assertStealthWindow();
   const matches=[];
   if(fs.existsSync(trRoot))for(const ent of fs.readdirSync(trRoot,{withFileTypes:true})){
    if(!ent.isDirectory()||!/^[-0-9a-f]{36}$/i.test(ent.name))continue;
    const f=path.join(trRoot,ent.name,ent.name+'.jsonl');
    if(!fs.existsSync(f)||fs.statSync(f).mtimeMs<since-30000)continue;
    for(const line of fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)){
     let m;try{m=JSON.parse(line)}catch{continue}
     if(m.role!=='user')continue;
     const val=(m.message?.content||[]).filter(x=>x?.type==='text').map(x=>x.text).join('');
     if(val.includes('TASK_TOKEN: '+token)&&val.includes('TASK_ID: '+taskId))
       matches.push({conversation_id:ent.name,transcript_path:f});
    }
   }
   if(matches.length>1)throw Error('AMBIGUOUS_MULTIPLE_SUBMISSION_TRANSCRIPTS');
   if(matches.length===1)return {new_chat:true,verified_submission_transcript:true,
      evidence:{kind:'CURSOR_USER_TRANSCRIPT',...matches[0]}};
   await new Promise(resolve=>setTimeout(resolve,700));
  }
  throw Error('SUBMISSION_TRANSCRIPT_UNCONFIRMED_NO_RETRY');
 }
}
async function main(){
 const action=process.argv[2];if(!['preflight','send'].includes(action))throw Error('USAGE');
 if(validateEnvelope(envelope).length)throw Error('ENVELOPE_INVALID');
 for(const d of ['tasks','dispatches','reviews','collections','state/cursor-focus-free'])
  if(fs.existsSync(path.join(root,d,token+'.json')))throw Error('TOKEN_PREVIOUSLY_USED_NO_RETRY');
 const batch=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers',ledger+'.json'),'utf8'));
 if(batch.status!=='OPEN'||batch.tasks.filter(x=>x.task_token===token).length!==1)throw Error('TOKEN_NOT_REGISTERED_IN_OPEN_BATCH');
 const driver=new QuickConfirm({root,workspace});
 try{
  const dispatcher=new OneShotDispatcher({root,driver});
  const pre=await dispatcher.preflight(envelope);
  console.log(JSON.stringify({stage:'PREFLIGHT',...pre}));
  if(!pre.ok||action==='preflight'){if(!pre.ok)process.exitCode=2;return}
  const file=path.join(root,'tasks',token+'.json');
  fs.writeFileSync(file,JSON.stringify(envelope,null,2)+'\n',{flag:'wx'});
  const reg=controller('register',file);console.log(JSON.stringify({stage:'REGISTER',code:reg.code}));
  const send=await dispatcher.dispatch(envelope);console.log(JSON.stringify({stage:'SUBMISSION',...send}));
  if(!send.ok){controller('mark',token,send.code==='AMBIGUOUS_NO_RETRY'?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
     JSON.stringify({reason:send.reason,not_retried:true}));process.exitCode=3;return}
  const j=JSON.parse(fs.readFileSync(send.journal,'utf8'));
  if(j.state!=='CONFIRMED'||j.confirmation!=='CURSOR_USER_TRANSCRIPT_CONFIRMED')throw Error('CONFIRMED_TRANSCRIPT_MISSING');
  const receipt=path.join(root,'dispatches',token+'.json');
  fs.writeFileSync(receipt,JSON.stringify({schema_version:1,task_id:taskId,task_token:token,
   status:'SUBMITTED',updated_at:new Date().toISOString(),workspace,chat:'NEW',requested_mode:'Agent',
   verified_mode:'Agent',mutation:'ALLOW',allowed_write_scope:[spec],
   transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',transport_journal:send.journal,
   submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
  controller('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',no_retry:true}));
  console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,750),token,no_retry:true}));process.exitCode=4});
