'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4B1_FACTORY_TIMER_REALPAGE_20261011_H",taskId="LT-M1-4B1-FACTORY-TIMER-REALPAGE";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec='tests/e2e/factory-realpage-safe.spec.js',fixture='tests/e2e/factory-sandbox-server.py',source='static/app.js';
const prompt="TASK_TOKEN: LT_M1_4B1_FACTORY_TIMER_REALPAGE_20261011_H\nTASK_ID: LT-M1-4B1-FACTORY-TIMER-REALPAGE\n你是原主 Cursor GUI（用户原 Profile，主 CDP 41383）的 NEW top-level Agent，不使用 CLI、内部子代理、隔离 Profile 或前台键鼠。所有可见的进度、Plan、测试及总结使用中文。当前任务是已有 OPEN M1 Batch 的 M1.4B-1，上一项 G 已有独立审查 NEEDS_FOLLOWUP（主要因112/55次工具调用超预算），G 新建的测试基础设施真实存在且不得清理。你不能重做 G，也不能宣称 G 已 ACCEPTED。\n\n唯一目标：在已建真实 Flask Factory + TEMP synthetic SQLite + 空 Vault 的完整真实 HTML/JS 页面上，把 M1.4A 的测试扩展为一个有界真机端到端计时场景：用户在真实页面抽多张卡、选中一张、点击真实卡片“开始任务”、观察实际 /api/timer/start 成功及 Dock 激活；真实点击 #timerDockPauseBtn 实现 /api/timer/pause 与 /api/timer/resume，检查 UI 与 /api/timer/active 状态一致；最后通过卡片内原有 confirmComplete 按钮完成真实 /api/timer/complete result=completed，校验 Dock 空闲/后端状态、不重复发送完成请求。若完成后出现既有反馈模态框，可安全取消以防挂起；具体反馈提交、提前中断与关怀分支留给新的 M1.4B-2，不在本任务扩展。测试应能复现真正业务缺陷而不是仅断言调用次数。\n\n严格复用：\n- tests/e2e/factory-sandbox-server.py（复制真实 server 源码、src/index.html 和白名单 static 至 %TEMP%，真实独立 SQLite/空 Vault，127.0.0.1 随机端口，严格回收）\n- tests/e2e/factory-realpage-safe.spec.js（已 3/3 真实页面通过，复用 startFactory 和安全 route、beforeAll）\n- tests/e2e/playwright.factory-safe.config.js（继续限定在 existing spec，不新开配置）\n- static/app.js 中 startTask、toggleTimerDockPause、confirmComplete 逻辑。\n\n只允许修改 tests/e2e/factory-realpage-safe.spec.js；若确实发现已有 TEMP fixture 不能支持计时测试，可最小修改 tests/e2e/factory-sandbox-server.py；若有真实前端业务缺陷经 RED 证明，允许极小修复 static/app.js。其他所有文件只读。禁止新建调试脚本、截图/报告写进仓库（Playwright --output 必须设 %TEMP% 子目录），不修改 src/index.html、后端、生产数据、Obsidian、src/notes/**、data/task_publisher.db*及WAL/SHM、config/config.json、凭据、.cursor/hooks 或用户其他脏文件。不要使用 Git clean/reset/stash/checkout/add/commit、安装包、外网请求、真实生产 Flask 进程和5000端口。\n\n严格测试：使用现有本地 @playwright/test 浏览器，page.goto 真实 127.0.0.1:<random>/，禁止 page.setContent、禁止 mock/rewrite/route.fulfill 核心 gacha/timer/feedback API；只可拦截外部网络以阻断。先对必要端点和 selector 做静态读取，写 1 个集成测试，若当前测试 RED 仅尝试 <=2 次局部修复。跑 node --check 对实际修改的 JS；真实 Factory full-page spec 包括旧3项全部 PASS EXIT0；全 Python characterize 108+ PASS EXIT0（如耗时过长至少解释并保留原证据，优先真页面验收）。记录实际命令和真实退出码，不把函数 mock 测试误称为端到端证据。\n\n合同工具预算 <=70 次，调试迭代 <=2 次。到约50次工具调用时结束新探索，优先保证测试与最终 Handoff；有阻碍就如实报告，不得为绿灯伪造 API。不得内部子代理。最后回复最后一行必须严格为 TASK_TOKEN: LT_M1_4B1_FACTORY_TIMER_REALPAGE_20261011_H，之后不能有任何内容。";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,
 mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:70,max_debug_cycles:2},
 deliverables:[spec],write_scope:[spec,fixture,source],prompt};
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
   verified_mode:'Agent',mutation:'ALLOW',allowed_write_scope:[spec,fixture,source],
   transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',transport_journal:send.journal,
   submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
  controller('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',no_retry:true}));
  console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,750),token,no_retry:true}));process.exitCode=4});
