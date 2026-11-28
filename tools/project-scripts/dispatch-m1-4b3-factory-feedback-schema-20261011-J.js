'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_4B3_FACTORY_FEEDBACK_SCHEMA_REPAIR_20261011_J",taskId="LT-M1-4B3-FACTORY-FEEDBACK-SCHEMA";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec='server/schema/feedback.py',source='tests/characterize/test_feedback_schema_migration.py';
const prompt="TASK_TOKEN: LT_M1_4B3_FACTORY_FEEDBACK_SCHEMA_REPAIR_20261011_J\nTASK_ID: LT-M1-4B3-FACTORY-FEEDBACK-SCHEMA\n\n你是 Cursor 原主 GUI/Profile 的 NEW top-level Agent，继续现有 OPEN Batch LEARNING_TOOL_M1_CORE_LOOP_20261011。不得 CLI、模拟全局键盘、内部子代理或并行 Agent。所有最终 Handoff 和测试报告使用中文。\n\n历史：G 的 Collection 已审查但需 followup（工具超预算），H 已独立 ACCEPTED（TEMP Factory A-D真实浏览器4/4、Python112/112），I 已独立 NEEDS_FOLLOWUP、在 Batch 中为 COMPLETED_WITH_FOLLOWUP。I 在 tests/e2e/factory-realpage-safe.spec.js 新增 E取消反馈（零次POST + care rest）PASS、F明确提交 energy=7/mood=2 的真实浏览器 POST 提交后服务端 HTTP 500，完整测试5 PASS 1 FAIL；独立 Controller 完全复现且 Python characterize 112/112 PASS。H/I 已 Review，不得重派/重写旧 Token、不得掩盖 I 真实 RED。\n\n本次 J 唯一目标：精确修复真实 Factory 初始化缺失 task_completion_feedback 表的 schema gap；将新建合成 SQLite 上 F 由真实 HTTP 500 恢复为 200/正常 care 流程。已独立静态证实：server/repositories/feedback_repo.py 的 insert_completion_feedback 写入 task_completion_feedback，当前 server/schema/feedback.py ensure_schema 只建 task_feedback_events，且 feedback_repo 文档写明 schema owner NONE。历史只读文件 _archive/06_测试脚本/rebuild_tasks.py 原始 table 定义为 id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, energy_after INTEGER, mood_after INTEGER, timestamp TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(task_id) REFERENCES tasks(id)。server/app/app_factory.py 通过 server.schema.ensure_all 初始化 Factory。请先读取这些实际源码核实，不要把历史注释或 Worker 判断直接当当前真相。\n\n实施：只对 server/schema/feedback.py 的 ensure_schema(conn) 增加上述真实原始兼容表定义，使用 CREATE TABLE IF NOT EXISTS，保留原 task_feedback_events 及其索引；不得 drop/rename 重建现有表、不得改写或清理现存行；必要时为非破坏性 schema 幂等性建立 1 个小测试 tests/characterize/test_feedback_schema_migration.py（若已有同名文件则只读并避免覆盖），包括两次 ensure_schema/已有行保持/列定义，使用纯内存 SQLite 或 %TEMP% 合成数据库。不改 REST handler、仓储业务、前端、E2E spec、Factory fixture、依赖包或配置。实际生产数据库（data/task_publisher.db 及 WAL/SHM）、src/notes、Obsidian、凭据、config/config.json、.cursor/hooks 与其它脏文件只读且不得访问其真实内容或修改。禁止 Git clean/reset/stash/checkout/add/commit。\n\n安全验收：\n1. python -B -m py_compile 可能创建 __pycache__ 因此优先 python -B -c import ast; ast.parse(...) 的纯静态检查，或其他不写工作树的方法。\n2. 真实浏览器 tests/e2e/playwright.factory-safe.config.js 的 A-F 六项全部 PASS EXIT0：页面必须经真实 http://127.0.0.1:<random>/、真实 Factory、TEMP synthetic DB、空 Vault、真实 /api/tasks/<id>/feedback 200、用户指定 body 7/2 及反馈/关怀一致性，不得 mock/route.fulfill 核心 API，Playwright --output 指向 %TEMP%。\n3. tests/characterize cwd 下 .venv/Scripts/python.exe -B -m pytest --no-header -q 全部通过（baseline112），新 schema 测试如增加也要通过。\n4. 如果红灯根因比缺表更复杂，最多 2 次有界诊断/修正周期，严禁扩大允许写入范围；保留真实 RED 和错误证据，回报 followup；不能直接改生产 DB 或跑 5000 端口。最多 65 次 Cursor 工具调用（约45次开始收束）。\n\n唯一可写：server/schema/feedback.py 以及仅新建 tests/characterize/test_feedback_schema_migration.py。绝不改其它文件，包括 src/index.html、static/app.js、tests/e2e/**、server/repositories/**、server/app/**、tests/characterize 其它既有文件和生产数据。允许读源码和历史 archive 原始表声明；不得通过编辑其它模块伪造测试。\n\n最后给出实际改动范围、运行命令和真实退出码、Handoff，最后一行必须严格为：\nTASK_TOKEN: LT_M1_4B3_FACTORY_FEEDBACK_SCHEMA_REPAIR_20261011_J";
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
