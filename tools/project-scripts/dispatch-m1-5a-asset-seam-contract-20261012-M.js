'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {OneShotDispatcher,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token="LT_M1_5A_ASSET_SEAM_CONTRACT_20261012_M",taskId="LT-M1-5A-ASSET-SEAM-CONTRACT";
const ledger='LEARNING_TOOL_M1_CORE_LOOP_20261011';
const spec="docs/M1_5_ASSET_SEAM_CONTRACT_20261012.md";
const prompt="TASK_TOKEN: LT_M1_5A_ASSET_SEAM_CONTRACT_20261012_M\nTASK_ID: LT-M1-5A-ASSET-SEAM-CONTRACT\n\n你是用户原主 Cursor GUI 的 NEW 顶层 Agent，属于 OPEN Batch LEARNING_TOOL_M1_CORE_LOOP_20261011。任务 M1.5A 仅制定可落地的美术资产接入合同，不参与绘画、不实现 CSS/JS 功能、不改现有业务逻辑；禁止内部子代理。\n\n项目上下文：已有真实 Factory 页面 E2E A-G 7/7 通过，Python characterize 115 项加69 subtests 通过，L 于 2026-10-12 正式 ACCEPTED。本轮继续 M1.5 美术接入接口。独立美术对话将负责实际创作卡面、卡背、任务类型装饰、怀表/精确计时组件、进度条及动效。已有用户视觉意图：统一偏手绘/复古/装饰性卡牌风格，卡面可读而不显得过度现代/极简；各任务类型卡背纹样不同但美术体系统一；精确时间数字须融入合理的机械表盘/装置而非悬浮在沙漏旁；剩余进度百分比可视化，与倒计时逻辑保持一致。它们是设计目标而非已经存在的可复用图片。\n\n你只读检查当前实际项目中 src/index.html、static/app.js、static/core、static/modules、相关已有样式和安全的 tests/e2e/factory-realpage-safe.spec.js；精确识别真实卡牌/卡背/任务类别、gacha 动效、计时 Dock、反馈 modal 的当前 DOM hook、渲染入口和数据流；对不存在的 selector 不得捏造。若 HTML 实际生成/样式内联，按原始源码标注。明确区分当前已有实现与未来建议，绝不宣称已有美术图片资源。\n\n唯一可写文件：docs/M1_5_ASSET_SEAM_CONTRACT_20261012.md（当前不存在，新增）。文档中文、简洁但可执行，必须包含：1 只读现状映射表：文件、真实 selector/函数/相关状态、可插入的视觉层及不允许影响的交互层；2 资产清单与稳定命名/文件路径/建议格式和分辨率/透明、浅深兼容、性能预算；3 卡面/卡背及任务类型视觉 variant 与默认回退规则；4 计时器的精确秒数、进度条与后端权威 session/pause/resume/complete/abandon 的界限；5 尺寸及响应式、z-index、可访问性、减少动效、图片加载失败/无资源的 fallback；6 分阶段接入方案和验收：先静态装饰，后独立动效，不改变 API、任务状态或真实数据；7 供独立美术对话与代码实现者传递的简明交付标准。标明所有提议只是合同草案，待真实图片就绪后才可接入。\n\n除 docs/M1_5_ASSET_SEAM_CONTRACT_20261012.md 外严禁任何文件写入或创建临时脚本。严禁触碰或读取生产数据 data/task_publisher.db*、真实 config/config.json、src/notes、Obsidian、凭据、.cursor/hooks 和旧脏文件。不要重构 CSS、改 JS/HTML、联网下载、Git 清理/提交、启动生产服务。可只读源码并运行已有 node --check 或 Playwright --list 确认选择器/测试范围，不需要执行完整 7/7 测试（无代码修改）。若需要超出授权范围，交代 followup，不擅自扩大。\n\n执行预算最多45次 Cursor 工具调用、debug 1次；尽量少用工具。交付文档应可让美术对话输出具体文件，也能让后续工程 Agent 在不猜测 DOM 的情况下接入。最终中文 Handoff 包含唯一写入文件、审计证据及现存不确定项，最后一行严格为：\nTASK_TOKEN: LT_M1_5A_ASSET_SEAM_CONTRACT_20261012_M";
const envelope={schema_version:1,contract_version:3,task_id:taskId,task_token:token,workspace,
 mode:'Agent',chat:'NEW',mutation:'ALLOW',subagent_policy:'DENY_INTERNAL',
 handoff_policy:'HISTORICAL_BY_TASK_TOKEN',execution_budget:{max_tool_calls:45,max_debug_cycles:1},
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
