#!/usr/bin/env node
'use strict';
/* Background event dispatcher. Defaults to safe inspection. Does not send
 * unless transport-mode.json opts in and old foreground bridge is stopped.
 * No direct network API, cookie transfers, OS input or focus operations.
 */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const runtimePathScope=require('../core/runtime-path-scope.js');
const {readTaskBinding}=require('../core/cursor-wake-binding-store.js');
const sha256File=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
const t=require('./focus-free-transport.js');
const ROOT=t.ROOT;
const loc=n=>path.join(ROOT,n);
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const modeFile=loc('transport-mode.json');
const configFile=loc('bridge-config.json');
const eventRoot=loc('events');
const statuses={
 BATCH_TERMINAL:new Set(['ACCEPTED','FAILED']),
 BATCH_CONTROLLER_REVIEW_REQUIRED:new Set(['WAITING_CONTROLLER']),
 BATCH_REVIEW_NOT_ACCEPTED:new Set(['WAITING_CONTROLLER_FOLLOWUP']),
 BATCH_CONTROLLER_DECISION_REQUIRED:new Set(['WAITING_CONTROLLER']),
 BATCH_TIMEOUT:new Set(['TIMEOUT'])
};
function validateMode(){
  const mode=read(modeFile);
  if(mode?.mode!=='focus-free'||mode?.schema_version!==1)throw new Error('FOCUS_FREE_NOT_ACTIVATED');
  const oldPidFile=loc('chatgpt-bridge.pid');
  if(fs.existsSync(oldPidFile)){
    const pid=Number(fs.readFileSync(oldPidFile,'utf8').trim());
    if(pid>0){try{process.kill(pid,0);throw new Error('FOREGROUND_BRIDGE_STILL_RUNNING')}catch(e){
      if(e.message==='FOREGROUND_BRIDGE_STILL_RUNNING'||e.code==='EPERM')throw e;
      if(e.code!=='ESRCH')throw e;
    }}
  }
  return read(configFile);
}
function actionability(e,root=ROOT){
  if(!e||typeof e.event_type!=='string')return {code:'INVALID'};
  const statesRoot=path.join(root,'state'),batchesRoot=path.join(root,'batches');
  if(statuses[e.event_type]){
    if(!e.batch_id||!/^[\w.-]+$/.test(e.batch_id))return {code:'INVALID_BATCH_ID'};
    const b=read(path.join(batchesRoot,e.batch_id+'.json'));
    if(!b)return {code:'MISSING_BATCH'};
    if(e.event_type==='BATCH_CONTROLLER_REVIEW_REQUIRED'&&
      b.wait_reason!=='CONTROLLER_REVIEW_REQUIRED')return {code:'STALE'};
    if(e.event_type==='BATCH_CONTROLLER_DECISION_REQUIRED'&&
      b.wait_reason!=='TASK_NEEDS_CONTROLLER_DECISION')return {code:'STALE'};
    return statuses[e.event_type].has(b.status)?{code:'ACTIONABLE'}:{code:'STALE'};
  }
  if(e.event_type==='BATCH_LONG_RUNNING_REVIEW_REQUIRED'){
    const token=e.detail?.task_token;
    if(typeof token!=='string'||!/^[A-Za-z0-9_.-]{8,160}$/.test(token))return {code:'UNSUPPORTED_EVENT'};
    const active=runtimePathScope.inspectActiveTasks(root);
    if(active.errors?.length)return {code:'TASK_SCOPE_UNVERIFIED'};
    if(!active.tasks.some(row=>row.task_token===token))return {code:'INACTIVE_TASK_SCOPE'};
    const b=read(path.join(batchesRoot,e.batch_id+'.json'));
    if(!b)return {code:'MISSING_BATCH'};
    if(b.status!=='RUNNING')return {code:'STALE'};
    const matches=(b.workers||[]).filter(w=>w.task_token===e.detail?.task_token);
    if(matches.length!==1)return {code:'STALE'};
    const work=read(path.join(statesRoot,e.detail.task_token+'.json'));
    return work&&['RUNNING','DISPATCHED','HANDOFF_FOUND'].includes(work.state)?
      {code:'ACTIONABLE'}:{code:'STALE'};
  }
  if(e.event_type==='TASK_CONTROLLER_STALL_WATCHDOG'){
    const token=e.task_token;
    if(typeof token!=='string'||!/^[A-Za-z0-9_.-]{8,160}$/.test(token))
      return {code:'UNSUPPORTED_EVENT'};
    const setting=read(path.join(statesRoot,'controller-watchdog','settings.json'));
    if(setting?.paused===true)return {code:'WATCHDOG_PAUSED'};
    const controllerBeat=read(path.join(statesRoot,'controller-watchdog','heartbeat.json'));
    const leaseAge=Date.now()-Date.parse(controllerBeat?.at||'');
    if(controllerBeat?.active===true&&Number.isFinite(leaseAge)&&leaseAge>=0&&leaseAge<120000)
      return {code:'CONTROLLER_ACTIVITY_LEASE_ACTIVE'};
    if(typeof e.batch_id!=='string'||!/^[A-Za-z0-9_.-]{8,160}$/.test(e.batch_id))
      return {code:'INVALID_BATCH_ID'};
    const batch=read(path.join(root,'batch-ledgers',e.batch_id+'.json'));
    const row=batch?.tasks?.find(t=>t.task_token===token);
    if(batch?.status!=='OPEN'||!row||row.resolution)return {code:'STALE'};
    const work=read(path.join(statesRoot,token+'.json'));
    if(!['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(work?.state))
      return {code:'STALE'};
    const tracker=read(path.join(statesRoot,'controller-watchdog','tracker.json'));
    const item=tracker?.items?.[token];
    if(!item||item.signature!==e.detail?.observed_signature)
      return {code:'STALE_PROGRESS_CHANGED'};
    if(Date.parse(item.last_progress_at||'')>Date.parse(e.emitted_at||''))
      return {code:'STALE_PROGRESS_CHANGED'};
    return {code:'ACTIONABLE'};
  }
  if(e.event_type==='TASK_CONTROLLER_INTERACTION_OBSERVED'){
    const token=e.task_token;
    if(typeof token!=='string'||!/^[A-Za-z0-9_.-]{8,160}$/.test(token))return {code:'UNSUPPORTED_EVENT'};
    const work=read(path.join(statesRoot,token+'.json'));
    if(!['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(work?.state))return {code:'STALE'};
    const task=read(path.join(root,'tasks',token+'.json'));
    const receipt=read(path.join(root,'dispatches',token+'.json'));
    let binding=null;try{binding=readTaskBinding(root,token)}catch{return {code:'TASK_BINDING_UNVERIFIED'}}
    const conversation=receipt?.conversation_id||binding?.conversation_id;
    if(!task||!receipt||!binding||task.task_token!==token||receipt.task_token!==token||
       receipt.status!=='SUBMITTED'||receipt.no_retry!==true||binding.state!=='ARMED'||binding.no_retry!==true||
       receipt.task_id!==task.task_id||binding.task_id!==task.task_id||binding.task_token!==token||
       path.resolve(task.workspace||'').toLowerCase()!==path.resolve(receipt.workspace||'').toLowerCase()||
       path.resolve(task.workspace||'').toLowerCase()!==path.resolve(binding.expected_workspace||'').toLowerCase()||
       conversation!==e.detail?.conversation_id||
       (receipt.conversation_id&&binding.conversation_id&&receipt.conversation_id!==binding.conversation_id)||
       (receipt.conversation_id&&binding.conversation_id&&receipt.conversation_id!==binding.conversation_id)||
       (e.detail?.generation_bound===true&&binding.generation_id!==e.detail?.generation_id))return {code:'STALE_TASK_BINDING'};
    if(!['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(e.detail?.reason)||
       e.detail?.no_retry!==true||e.detail?.no_auto_action!==true||e.detail?.task_outcome!=='UNKNOWN')return {code:'INVALID_INTERACTION_EVENT'};
    const ledgerRoot=path.join(root,'batch-ledgers'),matches=[];
    if(fs.existsSync(ledgerRoot))for(const name of fs.readdirSync(ledgerRoot).filter(x=>x.endsWith('.json'))){
      const batch=read(path.join(ledgerRoot,name));
      if(batch?.status==='OPEN')for(const row of batch.tasks||[])if(row?.task_token===token&&!row.resolution)matches.push(batch);
    }
    if(matches.length!==1||matches[0].batch_id!==e.batch_id)return {code:'STALE'};
    const tracker=read(path.join(statesRoot,'controller-watchdog','tracker.json'));
    const interaction=tracker?.items?.[token]?.native_interaction;
    if(!interaction||interaction.event_id===null||interaction.event_id!==e.detail?.observation_id||
       interaction.status!==e.detail?.reason||
       interaction.source!==e.detail?.source||interaction.conversation_id!==e.detail?.conversation_id||
       (interaction.reason_code||null)!==(e.detail?.reason_code||null))
      return {code:'STALE_INTERACTION_CHANGED'};
    return {code:'ACTIONABLE'};
  }
  if(!e.task_token||!/^[\w.-]+$/.test(e.task_token))return {code:'UNSUPPORTED_EVENT'};
  const s=read(path.join(statesRoot,e.task_token+'.json'));
  if(!s)return {code:'MISSING_WORKER_STATE'};
  if(e.event_type==='TASK_DISPATCHED'){
    const token=e.task_token,receiptFile=path.join(root,'dispatches',token+'.json'),receipt=read(receiptFile);
    if(!receipt||receipt.task_token!==token||receipt.status!=='SUBMITTED')return {code:'STALE'};
    const task=read(path.join(root,'tasks',token+'.json'));
    const taskFile=path.join(root,'tasks',token+'.json');
    if(!task||receipt.task_id!==task.task_id||receipt.requested_mode!==task.mode||
       receipt.verified_mode!==task.mode||receipt.envelope_sha256!==sha256File(taskFile))
      return {code:'STALE'};
    let digest;try{digest=sha256File(receiptFile)}catch{return {code:'STALE'}}
    if(e.detail?.dispatch_receipt_sha256!==digest||e.detail?.dedupe_key!==digest||
       e.detail?.dispatch_receipt!==receiptFile)return {code:'STALE'};
    if(!['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY','NEEDS_CONTROLLER_DECISION'].includes(s.state))
      return {code:'STALE'};
    const ledgerRoot=path.join(root,'batch-ledgers'),memberships=[];
    if(fs.existsSync(ledgerRoot)){
      for(const name of fs.readdirSync(ledgerRoot).filter(n=>n.endsWith('.json'))){
        const file=path.join(ledgerRoot,name),ledger=read(file);
        if(!ledger||ledger.batch_id!==name.slice(0,-5))continue;
        for(const row of ledger.tasks||[])if(row?.task_token===token)memberships.push({ledger,row});
      }
    }
    if(memberships.length!==1||memberships[0].ledger.status!=='OPEN'||memberships[0].row.resolution)
      return {code:'STALE'};
    if(e.batch_id!==memberships[0].ledger.batch_id||task.batch_id!==e.batch_id)return {code:'STALE'};
    const collectionFile=path.join(root,'collections',token+'.json');
    const reviewFile=path.join(root,'reviews',token+'.json');
    if(fs.existsSync(collectionFile)&&fs.existsSync(reviewFile)){
      const review=read(reviewFile);
      if(review?.collection_sha256===sha256File(collectionFile))return {code:'STALE'};
    }
    return {code:'ACTIONABLE'};
  }
  if(e.event_type==='TASK_NEEDS_CONTROLLER_DECISION'&&s.state==='DISPATCH_FAILED'&&
     e.detail?.reason==='LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION'){
    const report=read(path.join(statesRoot,'late-completions',e.task_token+'.json'));
    if(report?.status!=='LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION'||
       report.batch_id!==e.batch_id||report.batch_resolution!==e.detail?.batch_resolution||
       report.evidence?.handoff_sha256!==e.detail?.handoff_sha256)return {code:'STALE'};
    const ledgerRoot=path.join(root,'batch-ledgers'),matches=[];
    if(fs.existsSync(ledgerRoot)){
      for(const filename of fs.readdirSync(ledgerRoot).filter(name=>name.endsWith('.json'))){
        const ledger=read(path.join(ledgerRoot,filename));
        if(!ledger||ledger.batch_id!==filename.slice(0,-5))continue;
        for(const row of (ledger.tasks||[]))if(row?.task_token===e.task_token)matches.push({ledger,row});
      }
    }
    if(matches.length>1)return {code:'CANONICAL_LEDGER_TOKEN_DUPLICATE'};
    if(matches.length!==1||matches[0].ledger.status!=='OPEN'||
       matches[0].ledger.batch_id!==e.batch_id||
       matches[0].row.resolution!==e.detail?.batch_resolution)return {code:'STALE'};
    return {code:'ACTIONABLE'};
  }
  const allowed=e.event_type==='TASK_CONTROLLER_READY'?'CONTROLLER_READY':
    e.event_type==='TASK_NEEDS_CONTROLLER_DECISION'?'NEEDS_CONTROLLER_DECISION':
    e.event_type==='TASK_TIMEOUT'?'TIMEOUT':null;
  if(!allowed)return {code:'UNSUPPORTED_EVENT'};
  if(s.state!==allowed)return {code:'STALE'};
  if(e.event_type==='TASK_CONTROLLER_READY'){
    // A worker can remain CONTROLLER_READY after its Controller has already
    // reviewed/resolved the task. Do not replay that notification into a successor chat.
    // Legacy events absent from canonical ledgers retain the existing compatibility path.
    const receiptRef=e.detail?.dispatch_receipt,receiptDigest=e.detail?.dispatch_receipt_sha256;
    if(receiptRef||receiptDigest){
      const receiptFile=path.join(root,'dispatches',e.task_token+'.json');
      const receipt=read(receiptFile),taskFile=path.join(root,'tasks',e.task_token+'.json'),task=read(taskFile);
      if(receiptRef!==receiptFile||!receiptDigest||!receipt||!task||receipt.task_token!==e.task_token||
         receipt.status!=='SUBMITTED'||receipt.task_id!==task.task_id||receipt.requested_mode!==task.mode||
         receipt.verified_mode!==task.mode||receipt.envelope_sha256!==sha256File(taskFile))return {code:'STALE'};
      let actual;try{actual=sha256File(receiptFile)}catch{return {code:'STALE'}}
      if(actual!==receiptDigest||e.detail?.dispatch_receipt_recovered!==(receipt.recovered_after_timeout===true)||
         e.detail?.dispatch_submission_proof!==(receipt.submission_proof||null))return {code:'STALE'};
    }
    const ledgerRoot=path.join(root,'batch-ledgers');
    if(fs.existsSync(ledgerRoot)){
      const matches=[];
      for(const filename of fs.readdirSync(ledgerRoot).filter(name=>name.endsWith('.json'))){
        const ledger=read(path.join(ledgerRoot,filename));
        for(const row of (ledger?.tasks||[])){
          if(row?.task_token===e.task_token)matches.push({ledger,row});
        }
      }
      if(matches.length>1)return {code:'CANONICAL_LEDGER_TOKEN_DUPLICATE'};
      if(matches.length===1&&
        (matches[0].ledger.status==='CLOSED'||!!matches[0].row.resolution))
        return {code:'STALE'};
    }
  }
  if(e.event_type==='TASK_CONTROLLER_READY'&&fs.existsSync(batchesRoot)){
    const now=Date.now();
    for(const filename of fs.readdirSync(batchesRoot).filter(s=>s.endsWith('.json'))){
      const b=read(path.join(batchesRoot,filename));
      if(!b?.workers?.some(w=>w.task_token===e.task_token))continue;
      if(b.status==='WAITING_CONTROLLER'||b.status==='WAITING_CONTROLLER_FOLLOWUP')return {code:'BATCH_OWNED'};
      if(b.status==='RUNNING'&&Date.parse(b.updated_at)>now-60000)return {code:'WAIT_BATCH_AGGREGATION'};
    }
  }
  return {code:'ACTIONABLE'};
}
function nextEvent(root=ROOT){
  const eventRoot=path.join(root,'events');
  fs.mkdirSync(eventRoot,{recursive:true});
  for(const n of fs.readdirSync(eventRoot).filter(n=>n.endsWith('.json')).sort()){
    const full=path.join(eventRoot,n),ev=read(full);
    if(ev&&actionability(ev,root).code==='ACTIONABLE')return {file:full,event:ev};
  }
  return null;
}
function assertNoInflight(root=ROOT){
  const dir=path.join(root,'events','inflight');
  const files=fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>n.endsWith('.json')):[];
  if(files.length)throw new Error('INFLIGHT_REQUIRES_RECONCILIATION_'+files.length);
}
function claim(file,root=ROOT){
  const dst=path.join(root,'events','inflight',path.basename(file));
  fs.mkdirSync(path.dirname(dst),{recursive:true});
  if(fs.existsSync(dst))throw new Error('DUPLICATE_CLAIM');
  fs.renameSync(file,dst);
  return dst;
}
async function withTarget(fn,{headless=true}={}){
  const c=read(configFile);if(!c?.chat_url)throw new Error('NO_CHAT_URL');
  const target=t.validateTarget(c.chat_url);
  const browser=await t.openBrowser({headless});
  try{
    const pages=await browser.pages(),page=pages[0]||await browser.newPage();
    await page.goto(target.href,{waitUntil:'domcontentloaded',timeout:30000});
    return await fn({page,target,config:c});
  }finally{await browser.close()}
}
async function authProbe(){
  return withTarget(async({page,target})=>{
    await new Promise(r=>setTimeout(r,1400));
    const s=await t.viewStatus(page,target);
    return {ok:true,code:s.code,editor_available:s.editor_available,url_match:s.url_match,
      foreground_untouched:true,no_messages_sent:true,
      login_help:s.code!=='READY'?'One-time login needed in the dedicated browser profile':undefined};
  });
}
async function processOnce(){
  const config=validateMode();if(!config?.enabled)throw new Error('BRIDGE_DISABLED');
  assertNoInflight();
  const picked=nextEvent();
  if(!picked)return {ok:true,code:'NO_ACTIONABLE_EVENTS'};
  return withTarget(async({page,target})=>{
    const status=await t.viewStatus(page,target);
    if(status.code!=='READY')return {ok:false,code:status.code};
    const selector=await t.getEditor(page);
    if(!selector)return {ok:false,code:'EDITOR_NOT_FOUND'};
    const editorText=await page.$eval(selector,e=>e.innerText||e.textContent||'');
    if(t.clean(editorText))return {ok:false,code:'EDITOR_HAS_DRAFT'};
    if(await page.$('[data-testid="stop-button"],button[aria-label="Stop generating"]'))
      return {ok:false,code:'CHATGPT_BUSY'};
    // Claim only after target, authentication, idle and empty composer all confirmed.
    const claimed=claim(picked.file);
    const journal=loc(path.join('state','focus-free',path.basename(claimed)+'.json'));
    try{
      const result=await t.sendOnce({page,chatUrl:config.chat_url,event:picked.event,file:claimed,journalFile:journal});
      fs.mkdirSync(path.join(eventRoot,'sent'),{recursive:true});
      fs.renameSync(claimed,path.join(eventRoot,'sent',path.basename(claimed,'.json')+'.sent.json'));
      return {ok:true,code:result.code,event_type:picked.event.event_type};
    }catch(e){
      // Inflight + journal are retained. Never automatically resend unknown submissions.
      return {ok:false,code:e.message,claimed,requires_manual_reconcile:true};
    }
  });
}
async function main(){
  const action=process.argv[2]||'doctor';
  if(action==='doctor'){
    const m=read(modeFile)||{mode:'legacy'};
    const c=read(configFile)||{};
    return {ok:true,code:'DOCTOR',mode:m.mode,profile_exists:fs.existsSync(t.PROFILE),
      edge_exists:fs.existsSync(t.EDGE),puppeteer_available:!!t.findPuppeteer(),
      target_valid:!!t.validateTarget(c.chat_url),event_queue_files:fs.existsSync(eventRoot)?
        fs.readdirSync(eventRoot).filter(x=>x.endsWith('.json')).length:0};
  }
  if(action==='auth-probe')return authProbe();
  if(action==='once')return processOnce();
  if(action==='serve'){
    validateMode(); // fail before entering poll loop if old foreground Bridge is alive
    let previous='';
    while(true){
      let result;
      try{result=await processOnce()}
      catch(e){result={ok:false,code:String(e.message||e)}}
      const current=JSON.stringify(result);
      if(current!==previous&&result.code!=='NO_ACTIONABLE_EVENTS')
        process.stdout.write(new Date().toISOString()+' '+current+'\\n');
      previous=current;
      // Never retry ambiguous inflight, just report until reconciled.
      await new Promise(resolve=>setTimeout(resolve,3500));
    }
  }
  throw new Error('USAGE: doctor | auth-probe | once | serve');
}
if(require.main===module)main().then(x=>console.log(JSON.stringify(x))).catch(e=>{
  console.error(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1;
});
module.exports={actionability,nextEvent,assertNoInflight,validateMode,claim};
