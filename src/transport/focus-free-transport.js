'use strict';
/**
 * Focus-free ChatGPT transport. A separately profiled, headless Edge process
 * controlled through the Chromium DevTools Protocol pipe.
 * No OS focus/keyboard/mouse calls, no reading browser cookies, no CAPTCHA bypass.
 * The legacy bridge stays active until an explicit verified cutover.
 */
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const registry=require('../core/workspace-registry.js');
const EDGE=registry.toolPath('edge');
const PROFILE=path.join(ROOT,'dedicated-chatgpt-profile');
const READINESS_SELECTORS=['#prompt-textarea','[data-testid="prompt-textarea"]','[contenteditable="true"][data-lexical-editor="true"]'];
const clean=s=>String(s||'').replace(/\s+/g,'');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
function resolvePinnedPuppeteer(explicit,cache){
  // Pin the verified CDP client instead of treating unrelated npx cache copies
  // as competing Cursor targets. Fail closed if this exact package is absent,
  // duplicated, or its package manifest differs from the audited copy.
  const expectedVersion='25.17.0';
  const expectedManifestSha256='9FA9F6FFB64C21AB18C6F79E589E90A3E1C1A6D1C4DD257D94BB804E3DB78A52';
  const candidates=explicit ? [explicit] : (fs.existsSync(cache) ? fs.readdirSync(cache).map(x=>path.join(cache,x,'node_modules','puppeteer-core')) : []);
  const hits=candidates
    .filter(x=>{
      const manifest=path.join(x,'package.json');
      if(!fs.existsSync(manifest))return false;
      try{
        const data=fs.readFileSync(manifest);
        const pkg=JSON.parse(data.toString('utf8'));
        const digest=crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
        return pkg.name==='puppeteer-core'&&pkg.version===expectedVersion&&digest===expectedManifestSha256;
      }catch{return false}
    });
  if(hits.length!==1)throw new Error('PUPPETEER_PINNED_RESOLUTION_FAILED_'+expectedVersion+'_'+hits.length);
  return hits[0];
}
function findPuppeteer(){
  const cache=path.join(os.homedir(),'AppData','Local','npm-cache','_npx');
  const explicit=registry.toolPath('puppeteer-core');
  return require(resolvePinnedPuppeteer(explicit,cache));
}
function validateTarget(url){
  const u=new URL(url);
  if(u.protocol!=='https:'||u.hostname!=='chatgpt.com'||!/^\/g\/.+\/c\/[\w-]+$/.test(u.pathname)||u.search||u.hash)
    throw new Error('INVALID_EXPLICIT_CHAT_URL');
  return u;
}
function inside(root,child){
  const rel=path.relative(path.resolve(root),path.resolve(child));
  return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));
}
function ensurePrivateProfile(root=ROOT,profile=PROFILE){
  const inRoot=inside(root,profile)&&path.resolve(root)!==path.resolve(profile);
  const inTmp=inside(os.tmpdir(),profile)&&path.resolve(os.tmpdir())!==path.resolve(profile);
  if(!inRoot&&!inTmp)throw new Error('PROFILE_PATH_INVALID');
  if(fs.existsSync(profile)&&fs.lstatSync(profile).isSymbolicLink())throw new Error('PROFILE_SYMLINK');
  fs.mkdirSync(profile,{recursive:true});
  return profile;
}
async function openBrowser({profile=PROFILE,headless=true}={}){
  if(!fs.existsSync(EDGE))throw new Error('EDGE_NOT_INSTALLED');
  ensurePrivateProfile(ROOT,profile);
  const puppeteer=findPuppeteer();
  return puppeteer.launch({executablePath:EDGE,headless,pipe:true,userDataDir:profile,
    defaultViewport:{width:1200,height:900},
    args:['--no-first-run','--no-default-browser-check','--disable-background-networking']});
}
function atomicJson(file,obj){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(obj,null,2)+'\n','utf8');
  fs.renameSync(temp,file);
}
async function getEditor(page){
  const hits=[];
  for(const css of READINESS_SELECTORS){
    try{if(await page.$(css)){hits.push(css)}}catch{}
  }
  if(!hits.length)return null;
  return hits[0];
}
async function viewStatus(page,target){
  const url=page.url();
  const same=url===target.href||url===target.href.replace(/\/$/,'');
  const editor=same?await getEditor(page):null;
  return {url_match:same,editor_available:!!editor,code:!same?'LOGIN_OR_NAVIGATION_REQUIRED':editor?'READY':'EDITOR_UNAVAILABLE'};
}
function eventLabel(e,file){
  return String(e.event_id||path.basename(file).replace(/\.json$/,'')).trim();
}
function messageFor(e,file){
  const id=eventLabel(e,file),batch=e.batch_id||'',task=e.task_token||'';
  const lines=['【系统提示｜本地 Controller Loop 自动通知（非 ChatGPT 平台系统消息）】'];
  const desc={
    BATCH_CONTROLLER_REVIEW_REQUIRED:'Cursor 工作批次已完成当前执行阶段，等待 Controller 验收。',
    TASK_DISPATCHED:'Cursor 任务派发已确认，正式派发回执已生成。请读取回执并继续跟踪；这不是完成验收。',
    TASK_CONTROLLER_READY:'Cursor 任务已完成，待 Controller 审查结果。',
    TASK_CONTROLLER_INTERACTION_OBSERVED:'精确绑定的 Cursor 会话出现了只读观察到的交互状态。',
    BATCH_CONTROLLER_DECISION_REQUIRED:'Cursor 批次需要 Controller 作出决定；先读取阻塞问题。',
    TASK_NEEDS_CONTROLLER_DECISION:'Cursor 任务遇到需要 Controller 决策的问题；先读取问题并回复。',
    BATCH_REVIEW_NOT_ACCEPTED:'上一轮验收未通过；检查 review 后继续修正流程。',
    BATCH_TERMINAL:'本地调度批次进入终态；核实 ACCEPTED 或 FAILED，不要自行假定成功。'
  };
  lines.push(desc[e.event_type]||'本地自动化发生状态变化，需 Controller 继续处理。');
  if(e.event_type==='TASK_CONTROLLER_INTERACTION_OBSERVED'){
    lines.push('INTERACTION_STATUS: '+String(e.detail?.reason||'UNKNOWN'));
    lines.push('OBSERVATION_SOURCE: '+String(e.detail?.source||'UNKNOWN'));
    lines.push('CONVERSATION_ID: '+String(e.detail?.conversation_id||'UNKNOWN'));
    lines.push('GENERATION_ID: '+String(e.detail?.generation_id||'UNKNOWN'));
    lines.push('NO_AUTO_ACTION: true; TASK_OUTCOME: UNKNOWN; NO_RETRY: true.');
    if(e.detail?.reason==='WAITING_FOR_ANSWER')lines.push('只报告等待回答；问题正文须通过本机受支持问题入口读取，不自动选择。');
    if(e.detail?.reason==='NETWORK_FAILURE_VISIBLE')lines.push('核对同一会话的网络状态与唯一 Resume 控件；本通知没有点击 Resume，也不重发任务。');
  }
  if(e.event_type==='TASK_DISPATCHED'){
    lines.push('DISPATCH_RECEIPT: '+String(e.detail?.dispatch_receipt||''));
    lines.push('DISPATCH_RECEIPT_SHA256: '+String(e.detail?.dispatch_receipt_sha256||''));
    lines.push('RECOVERED_AFTER_TIMEOUT: '+String(e.detail?.recovered_after_timeout===true));
    lines.push('SUBMISSION_PROOF: '+String(e.detail?.submission_proof||''));
  }
  if(e.event_type==='TASK_NEEDS_CONTROLLER_DECISION'&&e.detail?.reason==='CURSOR_ASK_QUESTION'){
    lines.push('在本机按精确任务令牌读取当前待答问题：node controller-inbox.js question --token '+task);
    lines.push('问题正文不会由此通知携带；默认命令只返回引用。仅需查看题面/选项时才在本机显式添加 --include-question。');
    lines.push('此事件本身不表示原 Codex 已收到，也不授权自动选择或确认选项。');
  }
  if(e.event_type==='TASK_CONTROLLER_READY'){
    if(e.detail?.dispatch_receipt)lines.push('DISPATCH_RECEIPT: '+String(e.detail.dispatch_receipt));
    if(e.detail?.dispatch_receipt_sha256)lines.push('DISPATCH_RECEIPT_SHA256: '+String(e.detail.dispatch_receipt_sha256));
    if(e.detail?.dispatch_receipt_recovered===true)lines.push('DISPATCH_RECEIPT_RECOVERED_AFTER_TIMEOUT: true');
    if(e.detail?.collection)lines.push('COLLECTION: '+String(e.detail.collection));
    if(e.detail?.collection_sha256)lines.push('COLLECTION_SHA256: '+String(e.detail.collection_sha256));
  }
  if(e.event_type==='BATCH_CONTROLLER_REVIEW_REQUIRED'&&Array.isArray(e.detail?.review_tokens))
    lines.push('待验收任务：'+e.detail.review_tokens.join(', '));
  if(e.event_type==='BATCH_LONG_RUNNING_REVIEW_REQUIRED'){
    lines.push('任务仍在运行，本通知不会自动终止 Cursor，也不是超时失败。');
    lines.push('待检查任务：'+String(e.detail?.task_token||''));
    lines.push('已运行约 '+String(e.detail?.elapsed_minutes||'?')+' 分钟；检查阈值 '+String(e.detail?.threshold_minutes||'?')+' 分钟。');
  }
  if(e.event_type==='TASK_CONTROLLER_STALL_WATCHDOG'){
    lines.push('CONTROLLER WATCHDOG: This task has shown no verifiable progress for at least five minutes.');
    lines.push('First check whether the Cursor worker has finished, stalled, or is still performing work.');
    lines.push('Read the task state, historical transcript, Collection, and Batch before any action.');
    lines.push('NEVER retry the existing task token. This alert does NOT mean the task is complete.');
    lines.push('Elapsed idle minutes: '+String(e.detail?.elapsed_minutes||'?')+'; threshold: 5.');
    lines.push('If you are actively handling this, renew the bounded Controller heartbeat using controller-activity-watchdog.js heartbeat.');
    lines.push('If human decision or connectivity is required, use controller-activity-watchdog.js pause with an explicit reason.');
  }
  lines.push('CONTROLLER_BRIDGE_EVENT_V1','EVENT_TYPE: '+e.event_type,'EVENT_ID: '+id);
  if(batch)lines.push('BATCH_ID: '+batch);
  if(task)lines.push('TASK_TOKEN: '+task);
  lines.push('EVENT_FILE: '+file,'',
    '按 CONTROLLER_KERNEL.md 的当前恢复/续行规约处理：先按 EVENT_ID 去重，并对账 state、dispatch intent/journal/receipt、Handoff/Collection、Review 的 collection_sha256 和 canonical Batch ledger；此通知本身不是验收。',
    '不要只输出状态报告后停下：结果待 Collection/Review 时继续处理；Review 已匹配当前 Collection SHA 时不重复验收。若 Review=ACCEPTED、canonical Batch=OPEN、无活动/冲突任务且无待决策或安全阻断，立即按官方 resolve/check/close 流程结算，再推进已授权里程碑的下一目标。',
    'NEEDS_FOLLOWUP 按现有规则建立关联的新 Token；REJECTED 按既定终态/用户决策处理，只有确需补救且已授权时才建立新 Token。派发提交结果不明时执行 NO BLIND RETRY，先对账，不得重发旧 Token。');
  return lines.join('\n');
}
async function messageVisible(page,id){
  if(!id)return false;
  return page.evaluate(id=>{
    const nodes=Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
    return nodes.some(n=>(n.innerText||'').includes('CONTROLLER_BRIDGE_EVENT_V1')&&(n.innerText||'').includes('EVENT_ID: '+id));
  },id);
}
async function sendOnce({page,chatUrl,event,file,journalFile}){
  const target=validateTarget(chatUrl);
  if(page.url()!==target.href)throw new Error('WRONG_CHAT_PAGE');
  const id=eventLabel(event,file),content=messageFor(event,file),contentHash=hash(content);
  let existing=null;try{existing=JSON.parse(fs.readFileSync(journalFile,'utf8'))}catch{}
  if(existing&&existing.content_hash!==contentHash)throw new Error('EVENT_HASH_CONFLICT');
  if(existing?.status==='CONFIRMED')return {code:'CONFIRMED_FROM_JOURNAL',event_id:id};
  if(await messageVisible(page,id)){
    atomicJson(journalFile,{event_id:id,content_hash:contentHash,status:'CONFIRMED',confirmed_at:new Date().toISOString()});
    return {code:'ALREADY_VISIBLE',event_id:id};
  }
  if(existing?.status==='SUBMITTING'||existing?.status==='AMBIGUOUS')throw new Error('AMBIGUOUS_SUBMISSION_NO_RETRY');
  const editor=await getEditor(page);
  if(!editor)throw new Error('AUTH_OR_COMPOSER_NOT_READY');
  const before=await page.$eval(editor,e=>e.innerText||e.textContent||'');
  if(clean(before))throw new Error('EDITOR_NOT_EMPTY');
  await page.locator(editor).fill(content);
  const entered=await page.$eval(editor,e=>e.innerText||e.textContent||'');
  if(clean(entered)!==clean(content))throw new Error('PASTE_VERIFY_FAILED');
  atomicJson(journalFile,{event_id:id,content_hash:contentHash,status:'SUBMITTING',started_at:new Date().toISOString()});
  await page.$eval(editor,e=>e.focus());
  await page.keyboard.press('Enter');
  try{
    await page.waitForFunction(id=>{
      const nodes=Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
      return nodes.some(n=>(n.innerText||'').includes('CONTROLLER_BRIDGE_EVENT_V1')&&(n.innerText||'').includes('EVENT_ID: '+id));
    },{timeout:12000},id);
  }catch{throw new Error('SUBMISSION_UNCONFIRMED_NO_RETRY')}
  atomicJson(journalFile,{event_id:id,content_hash:contentHash,status:'CONFIRMED',confirmed_at:new Date().toISOString()});
  return {code:'CONFIRMED',event_id:id};
}
module.exports={ROOT,PROFILE,EDGE,findPuppeteer,resolvePinnedPuppeteer,validateTarget,inside,ensurePrivateProfile,
 openBrowser,getEditor,viewStatus,messageFor,messageVisible,sendOnce,atomicJson,hash,clean};
