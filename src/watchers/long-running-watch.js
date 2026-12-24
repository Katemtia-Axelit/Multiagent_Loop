#!/usr/bin/env node
'use strict';
/**
 * long-running-watch.js
 * ---------------------------------------------------------------------------
 * Emits BATCH_LONG_RUNNING_REVIEW_REQUIRED when a dispatched task has been
 * running longer than its review threshold.
 *
 * Source of truth is the CANONICAL batch ledger (`batch-ledgers/<ID>.json`,
 * `tasks[]` rows), not the legacy `batches/<ID>.json` (`workers[]` rows).
 * The legacy layout is still readable for old ledgers that have not been
 * migrated, but the canonical ledger is always consulted first. Reading
 * only the legacy layout produced a permanent pending=0 and made this
 * watcher silently useless (see PLAN_MULTIAGENT_LOOP.md §1.1 D11).
 */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const { rowToken } = require('../core/batch-token-ownership.js');
const runtimePathScope = require('../core/runtime-path-scope.js');
const THRESHOLD_MINUTES=45, POLL_MS=20000;
const eventType='BATCH_LONG_RUNNING_REVIEW_REQUIRED';
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const safe=s=>String(s).replace(/[^A-Za-z0-9_.-]+/g,'_');
/** Task states that mean "still in flight". */
const ACTIVE_STATES=['RUNNING','DISPATCHED','HANDOFF_FOUND'];

/**
 * Collect the in-flight task rows of one batch.
 *
 * @param {string} batchId canonical batch id
 * @param {object} ledger  the parsed canonical ledger, or null
 * @returns {Array<{task_token:string, task_id:string, state:string, mode?:string}>}
 */
function rowsFromLedger(batchId,ledger){
 if(!ledger||!Array.isArray(ledger.tasks))return [];
 const rows=[];
 for(const row of ledger.tasks){
  let token=null;
  try{token=rowToken(row)}catch{token=null}
  if(!token)continue;
  // A resolved row is finished; it is never overdue.
  if(row.resolution||row.result)continue;
  const state=row.state||'RUNNING';
  if(!ACTIVE_STATES.includes(state))continue;
  rows.push({task_token:token,task_id:row.task_id||null,state,mode:row.mode||null});
 }
 return rows;
}

/**
 * Collect the in-flight task rows of one legacy batch file.
 * @returns {Array<{task_token:string, task_id:string, state:string, mode?:string}>}
 */
function rowsFromLegacy(batch){
 if(!batch||!Array.isArray(batch.workers))return [];
 return batch.workers
  .filter(w=>w&&w.task_token&&ACTIVE_STATES.includes(w.state))
  .map(w=>({task_token:w.task_token,task_id:w.task_id||null,state:w.state,mode:w.mode||null}));
}

/**
 * Inspect the runtime data root for tasks that exceeded their review
 * threshold.
 *
 * @param {string} root runtime data root
 * @param {number} now epoch millis to evaluate against
 * @returns {Array<object>} one descriptor per overdue task
 */
function inspect(root,now=Date.now()){
 const results=[];
 const seen=new Set();
 const activeScope=runtimePathScope.inspectActiveTasks(root);
 if(activeScope.errors?.length)throw Error('LONG_RUNNING_ACTIVE_TASK_SCOPE_UNVERIFIED');
 const activeTokens=new Set(activeScope.tasks.map(row=>row.task_token));
 const ledgersDir=path.join(root,'batch-ledgers');
 if(fs.existsSync(ledgersDir)){
  for(const filename of fs.readdirSync(ledgersDir).filter(x=>x.endsWith('.json')).sort()){
   const ledger=read(path.join(ledgersDir,filename));
   if(!ledger||ledger.status!=='OPEN'&&ledger.status!=='RUNNING')continue;
   const batchId=ledger.batch_id||filename.replace(/\.json$/,'');
   for(const row of rowsFromLedger(batchId,ledger)){
    if(!activeTokens.has(row.task_token))continue;
    const item=evaluate(root,now,batchId,row);
    if(item){results.push(item);seen.add(item.task_token)}
   }
  }
 }
 // Legacy layout: only consulted for batches that have no canonical ledger
 // and whose token was not already reported from one.
 const legacyDir=path.join(root,'batches');
 if(fs.existsSync(legacyDir)){
  for(const filename of fs.readdirSync(legacyDir).filter(x=>x.endsWith('.json')).sort()){
   const batch=read(path.join(legacyDir,filename));
   if(!batch||!['RUNNING','OPEN'].includes(batch.status))continue;
   for(const row of rowsFromLegacy(batch)){
    if(!activeTokens.has(row.task_token))continue;
    if(seen.has(row.task_token))continue;
    const item=evaluate(root,now,batch.batch_id||filename.replace(/\.json$/,''),row);
    if(item){results.push(item);seen.add(item.task_token)}
   }
  }
 }
 return results;
}

/**
 * Decide whether one task row is overdue.
 *
 * @returns {object|null} the descriptor, or null when the task is not
 *   overdue (or its evidence is incomplete).
 */
function evaluate(root,now,batchId,row){
 const token=row.task_token;
 const state=read(path.join(root,'state',safe(token)+'.json'));
 if(!state||!ACTIVE_STATES.includes(state.state))return null;
 const dispatch=read(path.join(root,'dispatches',safe(token)+'.json'));
 if(!dispatch||dispatch.status!=='SUBMITTED'||dispatch.task_token!==token)return null;
 const since=Date.parse(dispatch.updated_at||'');
 if(!Number.isFinite(since)||since>now)return null;
 const task=read(path.join(root,'tasks',safe(token)+'.json'));
 const requested=task?.execution_budget?.review_after_minutes;
 const threshold=Number.isInteger(requested)&&requested>=20&&requested<=240?requested:THRESHOLD_MINUTES;
 const elapsed=Math.floor((now-since)/60000);
 if(elapsed<threshold)return null;
 return {batch_id:batchId,task_token:token,task_id:row.task_id,
  dispatch_at:dispatch.updated_at,worker_state:state.state,
  mode:row.mode,elapsed_minutes:elapsed,threshold_minutes:threshold,
  review_only:true,no_auto_stop:true};
}

/**
 * Emit one review-required event. Idempotent via a marker file, so repeated
 * polls do not duplicate events.
 * @returns {string|null} the event file path, or null when suppressed
 */
function emit(root,item,now=Date.now()){
 const events=path.join(root,'events');fs.mkdirSync(events,{recursive:true});
 const fp=crypto.createHash('sha256').update(eventType+'|'+item.batch_id+'|'+item.task_token+'|'+item.dispatch_at).digest('hex').slice(0,20);
 const marker=path.join(events,'.marker_'+safe(item.batch_id)+'_'+eventType+'_'+fp);
 let fd;try{fd=fs.openSync(marker,'wx')}catch(e){if(e.code==='EEXIST')return null;throw e}
 const id=new Date(now).toISOString().replace(/[:.]/g,'-')+'_'+process.pid+'_'+fp;
 const target=path.join(events,id+'.json');
 try{
  fs.writeFileSync(target,JSON.stringify({schema_version:1,event_id:id,event_type:eventType,
    batch_id:item.batch_id,task_token:item.task_token,emitted_at:new Date(now).toISOString(),
    detail:item},null,2)+'\n');
  fs.writeSync(fd,new Date(now).toISOString()+'\n');fs.closeSync(fd);
  return target;
 }catch(e){try{fs.closeSync(fd)}catch{};try{fs.unlinkSync(marker)}catch{};throw e}
}

/**
 * One polling cycle: inspect, then emit one event per overdue task.
 * @returns {{ok:boolean,code:string,dry_run:boolean,pending:number,emitted:number,workers:Array}}
 */
function cycle(root=ROOT,dryRun=false,now=Date.now()){
 const pending=inspect(root,now),sent=[];
 for(const item of pending){const file=dryRun?null:emit(root,item,now);if(file||dryRun)sent.push({...item,event_file:file});}
 return {ok:true,code:'LONG_RUNNING_WATCH',dry_run:dryRun,checked_at:new Date(now).toISOString(),
  pending:pending.length,emitted:sent.length,workers:sent};
}
if(require.main===module){
 const once=process.argv.includes('--once'),dry=process.argv.includes('--dry-run');
 const run=()=>{try{const result=cycle(ROOT,dry);if(once||result.emitted)process.stdout.write(JSON.stringify(result)+'\n')}
 catch(e){process.stderr.write(String(e.stack||e)+'\n');if(once)process.exitCode=1}};
 if(!once&&!dry)require('../core/runtime-observer-ownership.js').runObserver('long-running-watch',run,POLL_MS);
 else run();
}
module.exports={inspect,emit,cycle,rowsFromLedger,rowsFromLegacy,evaluate,THRESHOLD_MINUTES};
