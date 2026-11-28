'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4B4_FACTORY_SCHEMA_WIRING_20261012_K",taskId="LT-M1-4B4-FACTORY-SCHEMA-WIRING";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec='server/schema/__init__.py',source='tests/characterize/test_feedback_schema_migration.py';
const prompt="TASK_TOKEN: LT_M1_4B4_FACTORY_SCHEMA_WIRING_20261012_K\nTASK_ID: LT-M1-4B4-FACTORY-SCHEMA-WIRING\n\n你是原版 Cursor GUI 用户 Profile 上的 NEW top-level Agent，继续既有 OPEN Batch LEARNING_TOOL_M1_CORE_LOOP_20261011。此任务的唯一目的：修复 Factory schema 编排未调用反馈建表的接线缺失，并完成真实全页面回归验证。请保留工作树所有已有脏文件、已完成测试与真实用户数据，不要新建隔离 Cursor Profile，不用 CLI，不用内部子代理，不使用全局键盘。所有可见说明用中文。\n\n历史链路（来自独立 Controller 而非你需重复的工作）：G 真实 Factory TEMP 合成独立服务基础，H 真实 timer A-D 验收 ACCEPTED，I 真实反馈 E 取消 PASS、F 提交 energy=7 mood=2 实际 POST 后 HTTP500（独立复现5/6、Python112/112，已正式 Review NEEDS_FOLLOWUP），J 因原 Cursor 执行中断没有最终 Response/Handoff，状态 TIMEOUT、Batch resolution INTERRUPTED_UNVERIFIED；J 已在 server/schema/feedback.py 幂等新增 task_completion_feedback CREATE TABLE IF NOT EXISTS，绝不可重复派发 J，也不要抹掉其补丁。2026-10-12 Controller 独立复测补丁后仍然 E2E 5/6，F 500，进一步定位真正调用漏洞：server/app/app_factory.py: create_app 走 server.schema.ensure_all(conn)；server/schema/__init__.py 的 ensure_all 只调用其旧本地 ensure_task_feedback_events_schema(conn)，根本没调用 server.schema.feedback.ensure_schema(conn)，导致 J 的新建表未执行。请先读这三个源码及现有六项测试核验此因果关系。\n\n工作范围：ONLY 小范围修复 server/schema/__init__.py 的 ensure_all 编排。让旧 7 ensure 全部保持兼容与原顺序，同时调用从 server.schema.feedback 导入的 ensure_schema(conn)，保证 task_completion_feedback 表初始化真正发生在新 TEMP Factory 中，保留老 task_feedback_events 行、索引及其它域的迁移行为。推荐原七项原封不动，独立幂等调用 feedback.ensure_schema(conn)；禁止大幅重构或删除旧函数。可选择新增一个纯内存 SQLite/隔离测试 tests/characterize/test_feedback_schema_migration.py，检验 ensure_all 两次执行和既有数据不被破坏；若该文件已经存在，不覆盖，向 Controller 报告。已有 server/schema/feedback.py 是上一个 J 留下的仅只读现有补丁；确认它存在但不得改写。唯一可写路径：server/schema/__init__.py，以及仅当不存在才可新增 tests/characterize/test_feedback_schema_migration.py。所有其它文件一律只读，包括 server/schema/feedback.py、tests/e2e/factory-realpage-safe.spec.js、factory-sandbox-server.py、src/index.html、static/app.js、真实 DB config/config.json、data/task_publisher.db 及 -wal/-shm、src/notes、Obsidian、.cursor/hooks、其它脏文件和凭据。\n\n必须运行真实测试并说明准确退出码：从项目根目录使用现有本地 Playwright CLI，在真正的 localhost 随机端口 TEMP synthetic SQLite/空 Vault 上跑 tests/e2e/playwright.factory-safe.config.js 既有 A-F 六个真实页面集成测试，预期 6/6 PASS EXIT0，F 必须观察到真实反馈 API 返回 HTTP200，用户明确输入7/2、关闭反馈并进入关怀。不得 page.setContent/mock/fulfill 核心业务 API，输出只写 %TEMP% 并回收子进程。对 server/schema/__init__.py 做不写工作树的 Python ast.parse 语法检查；在 tests/characterize 工作目录执行 .venv/Scripts/python.exe -B -m pytest --no-header -q，现有 112 + 可新增 schema 测试应全绿 EXIT0。明确交代有无生产数据访问（禁止读写真实数据），有无历史测试覆盖缺口。\n\n最大 Cursor 工具调用 65 次、最多 2 次 debug 修正循环；到约 45 次立即收束到测试和 Handoff。若真实 F 仍是 500，不可伪造绿灯、不改写权限外文件，提供真实错误和新的最窄 followup 建议。不要使用 git reset/clean/stash/checkout/add/commit、联网下载、生产进程或 5000 端口。只允许本地只读代码审查与获准路径修改。\n最终中文 Handoff 包含文件、真实测试、退出码、工具次数，最后一行严格为：\nTASK_TOKEN: LT_M1_4B4_FACTORY_SCHEMA_WIRING_20261012_K";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,
 mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:65,max_debug_cycles:2},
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
