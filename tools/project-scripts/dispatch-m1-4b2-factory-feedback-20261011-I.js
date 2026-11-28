'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4B2_FACTORY_FEEDBACK_REALPAGE_20261011_I",taskId="LT-M1-4B2-FACTORY-FEEDBACK-REALPAGE";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec='tests/e2e/factory-realpage-safe.spec.js',fixture='tests/e2e/factory-sandbox-server.py',source='static/app.js';
const prompt="TASK_TOKEN: LT_M1_4B2_FACTORY_FEEDBACK_REALPAGE_20261011_I\nTASK_ID: LT-M1-4B2-FACTORY-FEEDBACK-REALPAGE\n你是原主 Cursor GUI/Profile/CDP 41383 中 NEW top-level Agent，继续已有 OPEN M1 Batch 的 M1.4B-2。保持用户当前全部脏文件和真实数据。中文可见汇报。历史 G 的 Review 为 NEEDS_FOLLOWUP（112/55超工具预算），上一项 H 已经正式独立 Review ACCEPTED：真实 TEMP Factory 完整页面 Playwright 4/4，Python 112/112、69 subtests，44/70工具，2次获准 E2E spec 写入，0子代理。不要重做 G/H 或重送其 Token。\n\n唯一范围：使用真实 TEMP Flask Factory、真实 src/index.html/static/app.js、TEMP synthetic SQLite/空 Vault，追加最多两个真实全页面 Playwright 场景验证任务完成后反馈及关怀流程：\n1）从真实多抽卡→真实选卡→startTask 的真实 timer/start→confirmComplete→真实 timer/complete→真实 /api/tasks/<id>/complete 后，反馈 modal 应显示；在用户明确点击“取消”前，/api/tasks/<id>/feedback 应为零次；点击取消仍零次，进入 careModal；在 careModal 用户点击“休息”可看到正确的真实页面结果，并且不引发任何额外反馈 POST。\n2）用另一合成未完成任务重复真实 UI 路径，反馈 modal 明确设置 #fbEnergy 为非默认值（例如7），用 .feedback-emoji 中带 data-mood 属性的按钮选另一个合法值（例如4），点击真实“确认”按钮，观察且仅观察一次真实 /api/tasks/<id>/feedback POST，断言 request body 是用户明确输入的 7/4，不是旧默认 5/3；真实 API 返回成功后关闭反馈 modal并弹出 careModal，用户点“休息”可正常退出。可保留已有类型/卡牌路径，但不要复写既有 A-D 测试、不要只拿 page.setContent/函数抽取替代实际页面/HTTP。实际 DOM 选择器请以 src/index.html 静态审查为准；测试严格先注册 response/request listener 再点击，禁止 vacuous 条件分支：必要前置节点不存在则明确 RED，不静默跳过。保留 H 的 4 条旧真实页面测试全部绿。若第2个场景因真实 Factory feedback 后端拒绝而 RED，保留确凿错误证据，不修改后端，不伪造成功；反馈的失败重试/网络注入测试与 abandoned 计时中断可保留后续新任务，不要在此发散。\n\n安全：严格复用 tests/e2e/factory-realpage-safe.spec.js、factory-sandbox-server.py、playwright.factory-safe.config.js；仅允许 WRITE tests/e2e/factory-realpage-safe.spec.js，确证前端 bug 后才允许最小改 static/app.js，其余只读。不得修改生产 config/config.json、data/task_publisher.db*及 -wal/-shm、src/notes/**、真实 Obsidian、.cursor/hooks、工作树其余脏文件；不允许改动 fixture 或依赖包；不得运行真实生产服务或 5000 端口。只允许 loopback 127.0.0.1 随机端口和 %TEMP% 合成复制的数据库，外网全部拒绝；不得 mock/route.fulfill 核心 gacha/timer/tasks/feedback API；不使用 Cursor CLI、独立 Profile、内部子代理、全局键盘、Git reset/clean/stash/checkout/add/commit、npm install 或联网下载。测试输出目录仅在 %TEMP%。\n\n验收：node --check 修改的 JS；本地 Playwright CLI 对真实全部 A-E/F 用例全绿 EXIT0（至少6个）并保留证据；已有 .venv/Python characterize 在 tests/characterize cwd 运行 pytest -q 全套，争取 112+ PASS EXIT0；如出现 RED，最多2个有界 debug/rework cycle，保留失败证据。限制最多 75 次工具调用，约第 55 次停止探索优先跑测试与 Handoff；严禁内部子代理。每次 shell 命令检查真实退出码，最终汇报准确的写入路径、实际 HTTP/浏览器证据，最后一行严格是：\nTASK_TOKEN: LT_M1_4B2_FACTORY_FEEDBACK_REALPAGE_20261011_I";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,
 mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:75,max_debug_cycles:2},
 deliverables:[spec],write_scope:[spec,source],prompt};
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
   verified_mode:'Agent',mutation:'ALLOW',allowed_write_scope:[spec,source],
   transport:'ORIGINAL_CURSOR_GUI_CDP_NO_FOCUS',transport_journal:send.journal,
   submission_proof:'CURSOR_USER_TRANSCRIPT_CONFIRMED',final_handoff_pending:true,no_retry:true},null,2)+'\n',{flag:'wx'});
  controller('mark',token,'DISPATCHED',JSON.stringify({receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF',no_retry:true}));
  console.log(JSON.stringify({ok:true,stage:'RECEIPT',task_token:token,receipt,execution_state:'RUNNING_UNTIL_FINAL_HANDOFF'}));
 }finally{await driver.close()}
}
main().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.stack||e).slice(0,750),token,no_retry:true}));process.exitCode=4});
