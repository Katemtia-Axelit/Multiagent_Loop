#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const cp = require('child_process');
const {validate:validateContractV2} = require('../core/task-contract-v2.js');

const { DATA_ROOT: ROOT } = require('../core/paths.js');
const LOOP = path.join(require('../core/paths.js').CODE_ROOT, 'src', 'collect', 'controller-loop.js');
const DISPATCH = path.join(require('../core/paths.js').CODE_ROOT, 'src', 'dispatch', 'dispatch.ps1');
const BATCHES = path.join(ROOT, 'batches');
const EVENTS = path.join(ROOT, 'events');
fs.mkdirSync(BATCHES, { recursive: true });
fs.mkdirSync(EVENTS, { recursive: true });

function out(obj, code=0){ process.stdout.write(JSON.stringify(obj,null,2)+'\n'); process.exitCode=code; }
function readJson(p){ return JSON.parse(fs.readFileSync(p,'utf8')); }
function safe(s){ return String(s).replace(/[^A-Za-z0-9_.-]+/g,'_'); }
function batchStatePath(id){ return path.join(BATCHES, safe(id)+'.json'); }
function taskStatePath(token){ return path.join(ROOT,'state',String(token).replace(/:/g,'_')+'.json'); }
function taskFilePath(token){ return path.join(ROOT,'tasks',String(token).replace(/:/g,'_')+'.json'); }
const phasePaths=require('../core/phase-result-paths.js');
function collectionPath(token){ return phasePaths.resultPath(ROOT,'collections',token); }
function reviewPath(token){ return phasePaths.resultPath(ROOT,'reviews',token); }
function sha256File(p){ return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase(); }
function loadReview(token){
  try {
    const rp=reviewPath(token), cp=collectionPath(token);
    if(!fs.existsSync(rp)||!fs.existsSync(cp)) return null;
    const rv=readJson(rp);
    if(rv.collection_sha256!==sha256File(cp)) return null;
    return rv;
  } catch (_) { return null; }
}
function acceptedReview(token){
  const rv=loadReview(token);
  return !!(rv && rv.decision==='ACCEPTED');
}
function emitEventOnce(type,batchId,key,detail){
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify({type,batchId,key}),'utf8').digest('hex').slice(0,20);
  const marker=path.join(EVENTS,'.marker_'+safe(batchId)+'_'+type+'_'+fingerprint);
  if(fs.existsSync(marker)) return null;
  fs.writeFileSync(marker,new Date().toISOString()+'\n','utf8');
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const p=path.join(EVENTS,stamp+'_'+process.pid+'_'+fingerprint+'.json');
  fs.writeFileSync(p,JSON.stringify({
    schema_version:1,
    event_type:type,
    batch_id:batchId,
    emitted_at:new Date().toISOString(),
    detail:detail||null
  },null,2)+'\n','utf8');
  return p;
}

function normalizeScope(s){
  s=String(s).replace(/\\/g,'/').replace(/^\.\//,'').replace(/\/+$/,'');
  return s || '.';
}
function scopesOverlap(a,b){
  a=normalizeScope(a); b=normalizeScope(b);
  if (a==='*' || b==='*') return true;
  if (a===b) return true;
  return a.startsWith(b+'/') || b.startsWith(a+'/');
}
function workersConflict(a,b){
  if (a.env.workspace !== b.env.workspace) return false;
  if (a.env.mutation==='READ_ONLY' || b.env.mutation==='READ_ONLY') return false;
  for (const x of a.write_scope) for (const y of b.write_scope) if (scopesOverlap(x,y)) return true;
  return false;
}
function loadState(token){
  try { return readJson(taskStatePath(token)); } catch (_) { return null; }
}
function terminalFailure(st){
  return [
    'DISPATCH_FAILED',
    'DISPATCH_EVIDENCE_MISMATCH',
    'NO_HANDOFF',
    'DUPLICATE_HANDOFF',
    'TOKEN_MISMATCH',
    'POLICY_VIOLATION_INTERNAL_SUBAGENT',
    'TIMEOUT'
  ].includes(st);
}
function registerEnvelope(p){
  const r=cp.spawnSync(process.execPath,[LOOP,'register',p],{encoding:'utf8'});
  if (r.status!==0) throw new Error('register failed for '+p+': '+(r.stdout||r.stderr));
}
function startWatcher(token,timeoutSec,pollSec){
  const logs=path.join(ROOT,'logs');
  fs.mkdirSync(logs,{recursive:true});
  const stem=safe(token);
  const outPath=path.join(logs,stem+'.watch.log');
  const errPath=path.join(logs,stem+'.watch.err.log');
  const outFd=fs.openSync(outPath,'a');
  const errFd=fs.openSync(errPath,'a');
  try{
    const child=cp.spawn(process.execPath,[LOOP,'watch',token,String(timeoutSec),String(pollSec)],{
      detached:true,
      windowsHide:true,
      stdio:['ignore',outFd,errFd]
    });
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(outFd);
    fs.closeSync(errFd);
  }
}
function dispatchEnvelope(p,timeoutSec,pollSec){
  const env=readJson(p);
  // Important: dispatch.ps1 must not own the watcher when invoked from spawnSync.
  // A descendant watcher holding inherited handles can keep spawnSync blocked until
  // the Cursor task finishes, accidentally serializing a supposedly parallel wave.
  const psArgs=['-NoProfile','-ExecutionPolicy','Bypass','-File',DISPATCH,'-Envelope',p,'-NoWatch'];
  const r=cp.spawnSync('powershell.exe',psArgs,{encoding:'utf8',windowsHide:true});
  if (r.status!==0) throw new Error('dispatch failed for '+p+': '+(r.stdout||r.stderr));
  const watcherPid=startWatcher(env.task_token,timeoutSec,pollSec);
  return {stdout:r.stdout,watcher_pid:watcherPid};
}
function validateBatch(batch,base){
  if (!batch || batch.schema_version!==1 || !batch.batch_id || !Array.isArray(batch.workers) || !batch.workers.length)
    throw new Error('invalid batch structure');
  const workers=[]; const tokens=new Set();
  for (const w of batch.workers){
    if (!w.envelope || !Array.isArray(w.depends_on) || !Array.isArray(w.write_scope)) throw new Error('invalid worker entry');
    const ep=path.resolve(base,w.envelope);
    const env=readJson(ep);
    if (tokens.has(env.task_token)) throw new Error('duplicate task_token in batch: '+env.task_token);
    tokens.add(env.task_token);
    if (env.mutation==='ALLOW' && w.write_scope.length===0) throw new Error('mutating worker requires write_scope: '+env.task_token);
    const contractIssues=validateContractV2(env,w.write_scope);
    if(contractIssues.length)throw new Error('v2 contract invalid '+env.task_token+': '+contractIssues.join('; '));
    workers.push({ envelope:ep, depends_on:w.depends_on.slice(), write_scope:w.write_scope.slice(), env });
  }
  for (const w of workers) for (const d of w.depends_on) if (!tokens.has(d)) throw new Error('unknown dependency '+d+' for '+w.env.task_token);
  // Cycle check.
  const visiting=new Set(), done=new Set(), byToken=new Map(workers.map(w=>[w.env.task_token,w]));
  function dfs(t){
    if (done.has(t)) return;
    if (visiting.has(t)) throw new Error('dependency cycle detected at '+t);
    visiting.add(t); for (const d of byToken.get(t).depends_on) dfs(d); visiting.delete(t); done.add(t);
  }
  for (const t of tokens) dfs(t);
  return workers;
}
function writeBatchState(batchId,workers,status,extra={}){
  const obj={
    schema_version:1,batch_id:batchId,status,updated_at:new Date().toISOString(),
    workers:workers.map(w=>{
      const st=loadState(w.env.task_token);
      return {task_id:w.env.task_id,task_token:w.env.task_token,mode:w.env.mode,mutation:w.env.mutation,depends_on:w.depends_on,write_scope:w.write_scope,state:st?st.state:'UNREGISTERED',collection:fs.existsSync(collectionPath(w.env.task_token))?collectionPath(w.env.task_token):null};
    }),...extra
  };
  const p=batchStatePath(batchId), tmp=p+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n','utf8'); fs.renameSync(tmp,p); return obj;
}

function run(batchFile,timeoutSec=7200,pollSec=3){
  const abs=path.resolve(batchFile), batch=readJson(abs), workers=validateBatch(batch,path.dirname(abs));
  for (const w of workers) registerEnvelope(w.envelope);

  const start=Date.now();
  let activeRemainingMs=timeoutSec*1000;
  let lastTick=Date.now();
  let wasWaitingForController=false;
  const watcherPids = new Map();
  const watcherRestarts = new Map();
  let lastRecoveryProbeAt = 0;
  writeBatchState(batch.batch_id,workers,'RUNNING',{active_timeout_remaining_sec:timeoutSec});

  while(activeRemainingMs>0){
    const now=Date.now();
    const elapsed=now-lastTick;
    lastTick=now;
    if(!wasWaitingForController) activeRemainingMs-=elapsed;

    let progress=false;

    // If any dependency failed or was explicitly not accepted, block the dependent worker.
    for (const w of workers){
      const st=loadState(w.env.task_token);
      if (!st || st.state!=='READY') continue;

      const failedDeps=w.depends_on.filter(d=>{
        const ds=loadState(d);
        return ds && terminalFailure(ds.state);
      });
      const rejectedDeps=w.depends_on.filter(d=>{
        const ds=loadState(d), rv=loadReview(d);
        return ds && ds.state==='CONTROLLER_READY' && rv && rv.decision!=='ACCEPTED';
      });

      if (failedDeps.length || rejectedDeps.length){
        const detail=JSON.stringify({
          reason:failedDeps.length?'DEPENDENCY_FAILED':'DEPENDENCY_NOT_ACCEPTED',
          failed_dependencies:failedDeps,
          nonaccepted_dependencies:rejectedDeps
        });
        cp.spawnSync(process.execPath,[LOOP,'mark',w.env.task_token,'DISPATCH_FAILED',detail],{encoding:'utf8'});
        progress=true;
      }
    }

    const states=workers.map(w=>({w,state:loadState(w.env.task_token),review:loadReview(w.env.task_token)}));
    const failed=states.filter(x=>x.state&&terminalFailure(x.state.state));
    const blocked=states.filter(x=>x.state&&x.state.state==='NEEDS_CONTROLLER_DECISION');
    const completed=states.filter(x=>x.state&&x.state.state==='CONTROLLER_READY');
    const unreviewed=completed.filter(x=>!x.review);
    const nonaccepted=completed.filter(x=>x.review&&x.review.decision!=='ACCEPTED');

    // A reviewed-but-not-accepted result is an engineering decision boundary.
    // The static scheduler must not invent the follow-up task graph.
    if(nonaccepted.length){
      const detail={
        workers:nonaccepted.map(x=>({task_token:x.w.env.task_token,decision:x.review.decision})),
        note:'Controller must decide retry/follow-up/integration; scheduler will not auto-continue.'
      };
      emitEventOnce('BATCH_REVIEW_NOT_ACCEPTED',batch.batch_id,detail.workers,detail);
      return out({
        ok:false,
        code:'REVIEW_NOT_ACCEPTED',
        batch:writeBatchState(batch.batch_id,workers,'WAITING_CONTROLLER_FOLLOWUP',{
          elapsed_ms:Date.now()-start,
          active_timeout_remaining_sec:Math.max(0,Math.ceil(activeRemainingMs/1000)),
          review_not_accepted:detail.workers
        })
      },1);
    }

    const allTransportTerminal=states.every(x=>x.state&&(x.state.state==='CONTROLLER_READY'||terminalFailure(x.state.state)));
    if(allTransportTerminal && unreviewed.length===0){
      const status=failed.length?'FAILED':'ACCEPTED';
      const detail={
        failed_tokens:failed.map(x=>x.w.env.task_token),
        accepted_tokens:completed.filter(x=>x.review&&x.review.decision==='ACCEPTED').map(x=>x.w.env.task_token)
      };
      emitEventOnce('BATCH_TERMINAL',batch.batch_id,detail,detail);
      return out({
        ok:failed.length===0,
        code:status,
        batch:writeBatchState(batch.batch_id,workers,status,{
          elapsed_ms:Date.now()-start,
          active_timeout_remaining_sec:Math.max(0,Math.ceil(activeRemainingMs/1000))
        })
      },failed.length?1:0);
    }

    // Ready workers require ACCEPTED reviews for every dependency.
    const ready=workers.filter(w=>{
      const s=loadState(w.env.task_token);
      if (!s || s.state!=='READY') return false;
      return w.depends_on.every(d=>{
        const ds=loadState(d);
        return ds&&ds.state==='CONTROLLER_READY'&&acceptedReview(d);
      });
    });

    // Already-running or question-blocked workers keep write locks.
    const active=workers.filter(w=>{
      const s=loadState(w.env.task_token);
      return s && ['DISPATCHED','RUNNING','HANDOFF_FOUND','NEEDS_CONTROLLER_DECISION'].includes(s.state);
    });

    const wave=[];
    for (const w of ready){
      if (active.some(x=>workersConflict(w,x))) continue;
      if (wave.some(x=>workersConflict(w,x))) continue;
      wave.push(w);
    }
    for (const w of wave){
      try {
        const result=dispatchEnvelope(w.envelope,timeoutSec,pollSec);
        watcherPids.set(w.env.task_token,result.watcher_pid);
        watcherRestarts.set(w.env.task_token,0);
        progress=true;
      }
      catch(e){
        const detail=JSON.stringify({reason:'SCHEDULER_DISPATCH_ERROR',error:String(e.message||e)});
        cp.spawnSync(process.execPath,[LOOP,'mark',w.env.task_token,'DISPATCH_FAILED',detail],{encoding:'utf8'});
        progress=true;
      }
    }

    // Independent completion fallback: Plan uses CreatePlan + .plan.md and can
    // emit afterAgentResponse with empty text. Never auto-accept; collect only.
    // Also restart detached watchers that unexpectedly died while RUNNING.
    if(Date.now()-lastRecoveryProbeAt>=12000){
      lastRecoveryProbeAt=Date.now();
      for(const w of workers){
        const token=w.env.task_token;
        let state=loadState(token);
        if(!state || state.state!=='RUNNING')continue;
        if(w.env.mode==='Plan'){
          const recovered=cp.spawnSync(process.execPath,[LOOP,'collect-plan',token],{
            encoding:'utf8',windowsHide:true,timeout:10000
          });
          if(recovered.status===0 && recovered.stdout?.includes('"CONTROLLER_READY"')){
            progress=true;
            continue;
          }
        }
        state=loadState(token);
        if(state?.state!=='RUNNING')continue;
        const pid=watcherPids.get(token);
        if(!pid)continue;
        let alive=true;
        try{process.kill(pid,0)}catch{alive=false}
        if(!alive){
          const count=watcherRestarts.get(token)||0;
          if(count<2){
            watcherPids.set(token,startWatcher(token,Math.max(30,Math.ceil(activeRemainingMs/1000)),pollSec));
            watcherRestarts.set(token,count+1);
            progress=true;
          }else{
            cp.spawnSync(process.execPath,[LOOP,'mark',token,'TIMEOUT',
              JSON.stringify({reason:'WATCHER_REPEATED_EXIT',watcher_restarts:count})],{
              encoding:'utf8',windowsHide:true,timeout:5000
            });
            progress=true;
          }
        }
      }
    }

    // Recompute after dispatch. Pending AskQuestion wakes Controller immediately.
    // Review waits wake Controller only when no other submitted work is still running.
    const postStates=workers.map(w=>({w,state:loadState(w.env.task_token),review:loadReview(w.env.task_token)}));
    const postBlocked=postStates.filter(x=>x.state&&x.state.state==='NEEDS_CONTROLLER_DECISION');
    const postActive=postStates.filter(x=>x.state&&['DISPATCHED','RUNNING','HANDOFF_FOUND'].includes(x.state.state));
    const postUnreviewed=postStates.filter(x=>x.state&&x.state.state==='CONTROLLER_READY'&&!x.review);

    let waitingForController=false;
    let waitReason=null;
    if(postBlocked.length){
      waitingForController=true;
      waitReason='TASK_NEEDS_CONTROLLER_DECISION';
      const detail={
        blocked_tokens:postBlocked.map(x=>x.w.env.task_token),
        active_tokens:postActive.map(x=>x.w.env.task_token)
      };
      emitEventOnce('BATCH_CONTROLLER_DECISION_REQUIRED',batch.batch_id,detail.blocked_tokens,detail);
    } else if(postUnreviewed.length && postActive.length===0 && wave.length===0){
      waitingForController=true;
      waitReason='CONTROLLER_REVIEW_REQUIRED';
      const detail={review_tokens:postUnreviewed.map(x=>x.w.env.task_token)};
      emitEventOnce('BATCH_CONTROLLER_REVIEW_REQUIRED',batch.batch_id,detail.review_tokens,detail);
    }

    wasWaitingForController=waitingForController;
    if(waitingForController) lastTick=Date.now();

    writeBatchState(batch.batch_id,workers,waitingForController?'WAITING_CONTROLLER':'RUNNING',{
      active_wave:wave.map(w=>w.env.task_token),
      wait_reason:waitReason,
      active_timeout_remaining_sec:Math.max(0,Math.ceil(activeRemainingMs/1000))
    });

    if (!progress) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,pollSec*1000);
  }

  const unresolved=workers.filter(w=>{
    const s=loadState(w.env.task_token);
    return !s||(!terminalFailure(s.state)&&s.state!=='CONTROLLER_READY'&&s.state!=='NEEDS_CONTROLLER_DECISION');
  });
  for (const w of unresolved){
    cp.spawnSync(process.execPath,[LOOP,'mark',w.env.task_token,'TIMEOUT',JSON.stringify({reason:'BATCH_ACTIVE_TIMEOUT'})],{encoding:'utf8'});
  }
  const detail={unresolved_tokens:unresolved.map(w=>w.env.task_token)};
  emitEventOnce('BATCH_TIMEOUT',batch.batch_id,detail.unresolved_tokens,detail);
  return out({
    ok:false,
    code:'TIMEOUT',
    batch:writeBatchState(batch.batch_id,workers,'TIMEOUT',{
      elapsed_ms:Date.now()-start,
      active_timeout_remaining_sec:0
    })
  },1);
}

function status(batchId){
  const p=batchStatePath(batchId); if(!fs.existsSync(p)) return out({ok:false,code:'UNKNOWN_BATCH',batch_id:batchId},1);
  out({ok:true,code:'STATUS',batch:readJson(p)});
}

const args=process.argv.slice(2);
try{
  if(args[0]==='run'&&args[1]) run(args[1],Number(args[2]||7200),Number(args[3]||3));
  else if(args[0]==='status'&&args[1]) status(args[1]);
  else out({ok:false,code:'USAGE',usage:['node scheduler.js run <batch.json> [timeoutSec] [pollSec]','node scheduler.js status <BATCH_ID>']},1);
}catch(e){out({ok:false,code:'ERROR',message:e.stack||String(e)},1);}
