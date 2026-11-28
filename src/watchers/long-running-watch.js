#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const THRESHOLD_MINUTES=45, POLL_MS=20000;
const eventType='BATCH_LONG_RUNNING_REVIEW_REQUIRED';
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const safe=s=>String(s).replace(/[^A-Za-z0-9_.-]+/g,'_');
function inspect(root,now=Date.now()){
  const batches=path.join(root,'batches'),results=[];
  if(!fs.existsSync(batches))return results;
  for(const filename of fs.readdirSync(batches).filter(x=>x.endsWith('.json'))){
    const batch=read(path.join(batches,filename));
    if(!batch||batch.status!=='RUNNING'||!Array.isArray(batch.workers))continue;
    for(const w of batch.workers){
      if(!w.task_token||!['RUNNING','DISPATCHED','HANDOFF_FOUND'].includes(w.state))continue;
      const token=w.task_token;
      const state=read(path.join(root,'state',safe(token)+'.json'));
      const dispatch=read(path.join(root,'dispatches',safe(token)+'.json'));
      if(!state||!['RUNNING','DISPATCHED','HANDOFF_FOUND'].includes(state.state))continue;
      if(!dispatch||dispatch.status!=='SUBMITTED'||dispatch.task_token!==token)continue;
      const since=Date.parse(dispatch.updated_at||'');
      if(!Number.isFinite(since)||since>now)continue;
      const task=read(path.join(root,'tasks',safe(token)+'.json'));
      const requested=task?.execution_budget?.review_after_minutes;
      const threshold=Number.isInteger(requested)&&requested>=20&&requested<=240?requested:THRESHOLD_MINUTES;
      const elapsed=Math.floor((now-since)/60000);
      if(elapsed<threshold)continue;
      results.push({batch_id:batch.batch_id,task_token:token,task_id:w.task_id,
        dispatch_at:dispatch.updated_at,worker_state:state.state,
        mode:w.mode,elapsed_minutes:elapsed,threshold_minutes:threshold,
        review_only:true,no_auto_stop:true});
    }
  }
  return results;
}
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
  run();if(!once)setInterval(run,POLL_MS);
}
module.exports={inspect,emit,cycle};
