#!/usr/bin/env node
'use strict';
// Read-only Handoff discovery. Transport timeout != job failure.
// Never resubmit a token or write lifecycle evidence here. Receipt recovery,
// final identity validation, Collection commit and late-decision events belong
// to the single lock-guarded Controller Collector entry.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const TRACE=process.env.CONTROLLER_LOOP_TRACE_ROOT||path.join(os.homedir(),'.cursor','agent-traces');
const {findCanonicalMembership}=require('../core/batch-token-ownership.js');
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const safe=t=>/^[A-Za-z0-9_.-]{8,}$/.test(t);
const iso=d=>Number.isFinite(d)?new Date(d).toISOString():null;
const formatError=e=>[e?.code?'code='+e.code:'',e?.stderr?String(e.stderr):'',e?.stdout?String(e.stdout):'',e?.message||String(e)].filter(Boolean).join(' | ').replace(/\s+/g,' ').slice(0,500);
// Reconciler is read-only: all lifecycle writes are delegated to Controller.
const labelledToken=(text,token)=>{
  if(typeof text!=='string'||typeof token!=='string')return false;
  const lines=text.split(/\r?\n/);
  for(let i=0;i<lines.length;i++){
    const m=lines[i].match(/^\s*(?:[-*]\s*)?(?:\*\*)?TASK_TOKEN\s*:\s*(?:\*\*)?\x60?([A-Za-z0-9_.:-]+)\x60?(?:\*\*)?(.*)$/i);
    if(m&&m[1]===token){
      const suffix=String(m[2]||'').trim();
      if(!suffix||/^\([^\r\n]*\)$/.test(suffix)||/^（[^）\r\n]*）$/.test(suffix))return true;
    }
    if(/^\s*##\s*TASK_TOKEN\s*$/i.test(lines[i])){
      const next=String(lines[i+1]||'').trim().replace(/^\x60|\x60$/g,'');
      if(next===token)return true;
    }
  }
  return false;
};
// Resolve the response's declared primary task identity before interpreting
// token references in its audit body. A quoted/related token is not ownership.
const primaryTaskToken=text=>{
  if(typeof text!=='string')return null;
  const lines=text.split(/\r?\n/).slice(0,40);
  for(let i=0;i<lines.length;i++){
    let m=lines[i].match(/^\s*(?:[-*]\s*)?(?:\*\*)?TASK_TOKEN\s*:\s*(?:\*\*)?`?([A-Za-z0-9_.-]+)`?(?:\*\*)?/i);
    if(m)return m[1];
    m=lines[i].match(/^\s*(?:[-*]\s*)?(?:本任务|当前任务|this task)\s*[：:]\s*`?([A-Za-z0-9_.-]+)`?/i);
    if(m)return m[1];
    if(/^\s*#{1,6}\s*TASK_TOKEN\s*$/i.test(lines[i])){
      const next=lines[i+1]?.match(/^\s*`?([A-Za-z0-9_.-]+)`?\s*$/);
      if(next)return next[1];
    }
  }
  return null;
};
const bareFinalToken=text=>{
  const last=String(text).trim().split(/\r?\n/).at(-1).trim();
  return /^`([^`]+)`$/.test(last)?last.slice(1,-1):last;
};
// Bounded: reads only the transcript the response itself names, and only its
// final JSONL record. Any read/parse failure is a closed (false) result.
const transcriptSucceeded=p=>{
  if(typeof p!=='string'||!p||!fs.existsSync(p))return false;
  try{
    const rec=JSON.parse(fs.readFileSync(p,'utf8').trim().split(/\r?\n/).at(-1));
    return rec?.type==='turn_ended'&&rec?.status==='success';
  }catch{return false}
};
function findFinal(root,traceRoot,token,journal,env){
  const intent=Date.parse(journal.submit_intent_at||'');
  if(!Number.isFinite(intent)||!env?.workspace)return {code:'INVALID_SUBMIT_INTENT'};
  const project=path.win32.basename(env.workspace.replace(/[\\/]+$/,''));
  const traceDir=path.join(traceRoot,project);
  if(!fs.existsSync(traceDir))return {code:'NOT_YET_COMPLETED'};
  const found=[],misplaced=[];
  for(const ent of fs.readdirSync(traceDir,{withFileTypes:true})){
    if(!ent.isDirectory()||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ent.name))continue;
    // A confirmed CDP submission pins the producer conversation, not just a quoted token.
    if(journal.evidence?.conversation_id&&ent.name!==journal.evidence.conversation_id)continue;
    const dir=path.join(traceDir,ent.name),rp=path.join(dir,'responses.jsonl');
    if(!fs.existsSync(rp)||fs.statSync(rp).mtimeMs<intent-120000)continue;
    let responses;
    try{responses=fs.readFileSync(rp,'utf8').split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x))}
    catch{continue}
    const directory=path.join(dir,'handoffs');
    const handoffs=[path.join(dir,'LATEST_HANDOFF.md')];
    if(fs.existsSync(directory))for(const name of fs.readdirSync(directory)){
      if(name.endsWith('.md'))handoffs.push(path.join(directory,name));
    }
    const handoffBound=(p,generationId)=>{
      try{const md=fs.readFileSync(p,'utf8');
        return labelledToken(md,token)&&
          md.includes('| Generation ID | '+generationId+' |')&&
          md.includes('| Conversation ID | '+ent.name+' |');
      }catch{return false}
    };
    const exact=responses.filter(x=>{
      if(x.conversation_id!==ent.name||typeof x.text!=='string')return false;
      const last=x.text.trim().split(/\r?\n/).at(-1).trim();
      // Strict terminal evidence. A bare final token is accepted only with a
      // successful named transcript and a fully bound Handoff; an in-body
      // TASK_TOKEN label never bypasses that check.
      const normalized=/^`([^`]+)`$/.test(last)?last.slice(1,-1):last;
      const terminalOk=normalized==='TASK_TOKEN: '+token||
        normalized==='End exactly: TASK_TOKEN: '+token||
        // The official Worker contract ends the final response with the raw
        // TASK_TOKEN, with or without an in-body label. That label classifies
        // the format only; it never substitutes for terminal evidence. A
        // transcript this response names must prove a successful turn end, and
        // a Handoff must bind token + Conversation ID + Generation ID. Anything
        // less stays fail-closed.
        (normalized===token&&transcriptSucceeded(x.transcript_path)&&
          handoffs.some(p=>handoffBound(p,x.generation_id)));
      return terminalOk&&Number.isFinite(Date.parse(x.timestamp))&&
        Date.parse(x.timestamp)>=intent;
    });
    if(exact.length===0){
      // Never auto-collect a nonterminal token. Only surface the proven,
      // fully-ended, uniquely bound case for independent Controller decision.
      for(const response of responses){
        if(response.conversation_id!==ent.name||typeof response.text!=='string'||
           primaryTaskToken(response.text)!==token||
           !response.text.includes('TASK_TOKEN: '+token)||
           !Number.isFinite(Date.parse(response.timestamp))||
           Date.parse(response.timestamp)<intent||!response.transcript_path)continue;
        if(!transcriptSucceeded(response.transcript_path))continue;
        if(handoffs.some(p=>handoffBound(p,response.generation_id)))
          misplaced.push({conversation_id:ent.name,generation_id:response.generation_id,
            completed_at:response.timestamp});
      }
      continue;
    }
    for(const response of exact){
      const hits=handoffs.filter(p=>handoffBound(p,response.generation_id));
      if(hits.length)found.push({
        conversation_id:ent.name,generation_id:response.generation_id,
        completed_at:response.timestamp,transcript_path:response.transcript_path,
        handoff_path:hits[0],handoff_sha256:sha(hits[0]),
        terminal_token_format:bareFinalToken(response.text).includes('End exactly: TASK_TOKEN: ')
          ?'PREFIXED_END_EXACTLY':
          bareFinalToken(response.text)===token
            ?(labelledToken(response.text,token)?'BARE_TOKEN_EXPLICIT_ID':'BARE_TOKEN_TRANSCRIPT_CONFIRMED')
            :'CANONICAL'
      });
    }
  }
  const conversations=new Set(found.map(x=>x.conversation_id));
  if(conversations.size>1)return {code:'AMBIGUOUS_COMPLETION_REQUIRES_INVESTIGATION',matches:found.length};
  if(found.length>1){
    // A single Cursor conversation can contain a completed work response and a later
    // after-response follow-up generation. Bind the final lifecycle to the latest
    // successful generation; preserve earlier same-conversation Handoffs as history.
    found.sort((a,b)=>Date.parse(b.completed_at)-Date.parse(a.completed_at));
    if(Date.parse(found[0].completed_at)===Date.parse(found[1].completed_at))
      return {code:'AMBIGUOUS_COMPLETION_REQUIRES_INVESTIGATION',matches:found.length,
        reason:'SAME_CONVERSATION_COMPLETION_TIME_TIE'};
    return {code:'UNIQUE_FINAL_HANDOFF',...found[0],
      same_conversation_intermediate_generations:found.slice(1).map(x=>({
        generation_id:x.generation_id,completed_at:x.completed_at,
        handoff_path:x.handoff_path,handoff_sha256:x.handoff_sha256
      }))};
  }
  if(found[0])return {code:'UNIQUE_FINAL_HANDOFF',...found[0]};
  const badIds=new Set(misplaced.map(x=>x.conversation_id+'|'+x.generation_id));
  return badIds.size===1?{code:'FINAL_RESPONSE_TOKEN_NOT_TERMINAL',...misplaced[0]}:
    {code:'NOT_YET_COMPLETED'};
}
function inspect(root=ROOT,traceRoot=TRACE){
  const dir=path.join(root,'state','cursor-focus-free');
  if(!fs.existsSync(dir))return [];
  const items=[];
  for(const filename of fs.readdirSync(dir).filter(n=>n.endsWith('.json'))){
    const token=filename.slice(0,-5);if(!safe(token))continue;
    const journal=read(path.join(dir,filename));
    if(journal?.task_token!==token||
       !['SUBMITTING','AMBIGUOUS_NO_RETRY','CONFIRMED'].includes(journal.state))continue;
    // SUBMITTING is an unresolved send intent, not proof of success or failure.
    // Inspect it only for a strictly bound terminal Handoff; never retry or
    // synthesize a dispatch receipt. A still-running task remains untouched.
    // Normal tasks are tracked after UI submission confirmation; older final-Handoff
    // confirmations are already terminal and must not be recollected.
    if(journal.state==='CONFIRMED'&&!['UNIQUE_CHAT_TOKEN_VISIBLE','CURSOR_USER_TRANSCRIPT_CONFIRMED'].includes(journal.confirmation))continue;
    const env=read(path.join(root,'tasks',filename));
    if(env?.task_token!==token)continue;
    const state=read(path.join(root,'state',filename));
    const resultPath=path.join(root,'state','late-completions',filename);
    if(fs.existsSync(resultPath))continue;
    const collection=read(path.join(root,'collections',filename));
    let handoff=null;
    if(collection?.task_token===token&&collection.identity?.conversation_id&&
       collection.response_evidence?.token_present===true&&
       collection.identity.generation_id===collection.response_evidence.generation_id){
      const completedAt=collection.response_evidence.timestamp;
      if(Date.parse(completedAt)>=Date.parse(journal.submit_intent_at)){
        handoff={code:'UNIQUE_FINAL_HANDOFF',conversation_id:collection.identity.conversation_id,
          generation_id:collection.identity.generation_id,completed_at:completedAt,
          handoff_path:collection.historical_handoff.path,
          handoff_sha256:collection.historical_handoff.sha256};
      }
    }
    if(!handoff)handoff=findFinal(root,traceRoot,token,journal,env);
    if(state?.task_token===token&&state.state==='CONTROLLER_READY'&&
       collection?.task_token===token)continue;
    if(handoff.code==='UNIQUE_FINAL_HANDOFF'&&
       findExistingLateDecisionEvent(root,token,handoff.handoff_sha256))continue;
    if(handoff.code==='NOT_YET_COMPLETED'&&['CONTROLLER_READY'].includes(state?.state))
      handoff={code:'INVESTIGATE_MISSING_MATCHED_FINAL'};
    items.push({token,journal,state:state?.state||null,collection:!!collection,
      handoff,reported_at:resultPath});
  }
  return items;
}
function canonicalMembership(root,token){
  const matches=findCanonicalMembership(root,token);
  if(matches.length>1)return {duplicate:true,matches};
  if(!matches.length)return null;
  return {ledger:matches[0].ledger,row:matches[0].row,batch_id:matches[0].batch_id,
    row_index:matches[0].row_index,legacy_token:matches[0].legacy_token};
}
function transcriptHasPrompt(filePath,prompt){
  if(typeof filePath!=='string'||!filePath||typeof prompt!=='string')return false;
  let raw='';
  try{raw=fs.readFileSync(filePath,'utf8')}catch{return false}
  const expected=String(prompt).replace(/\s+/g,'');
  for(const line of raw.split(/\r?\n/)){
    if(!line.trim())continue;
    let row;try{row=JSON.parse(line)}catch{continue}
    if(row?.role!=='user')continue;
    const body=(row.message?.content||[]).filter(x=>x?.type==='text')
      .map(x=>x.text||'').join('');
    const wrapped=body.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
    const actual=wrapped?wrapped[1]:body;
    if(String(actual).replace(/\s+/g,'')===expected)return true;
  }
  return false;
}
function findExistingLateDecisionEvent(root,token,handoffSha){
  for(const rel of ['events','events/inflight','events/sent','events/stale','events/failed']){
    const dir=path.join(root,rel);if(!fs.existsSync(dir))continue;
    for(const entry of fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json'))){
      const file=path.join(dir,entry.name),event=read(file);
      if(event?.event_type==='TASK_NEEDS_CONTROLLER_DECISION'&&event.task_token===token&&
         event.detail?.reason==='LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION'&&
         event.detail?.handoff_sha256===handoffSha)
        return {event_id:event.event_id,file,event};
    }
  }
  return null;
}

function runControllerJson(root, traceRoot, command, token, ...extraArgs) {
  const args = [path.join(root, 'controller-loop.js'), command, token,
    ...extraArgs.map(value => typeof value === 'string' ? value : JSON.stringify(value))];
  const child = cp.spawnSync(process.execPath, args, {
    encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 3 * 1024 * 1024,
    cwd: root,
    env: Object.assign({}, process.env, {
      CONTROLLER_LOOP_ROOT: root,
      CONTROLLER_LOOP_TRACE_ROOT: traceRoot
    })
  });
  if (child.error) throw child.error;
  try { return JSON.parse(child.stdout || ''); }
  catch (_) { throw new Error('CONTROLLER_RESULT_UNREADABLE:' + String(child.stderr || child.stdout || child.status)); }
}
function cycle({root=ROOT,traceRoot=TRACE,dryRun=false,collectFn=null,decisionFn=null,alertFn=null}={}) {
  const candidates = inspect(root, traceRoot), processed = [];
  for (const item of candidates) {
    const {token,journal,handoff} = item;
    if (handoff.code === 'FINAL_RESPONSE_TOKEN_NOT_TERMINAL') {
      if (item.state === 'NEEDS_CONTROLLER_DECISION') {
        processed.push({task_token:token,status:'CONTROLLER_DECISION_ALREADY_PENDING',changed:false});
        continue;
      }
      if (dryRun) {
        processed.push({task_token:token,status:'WOULD_ALERT_NONTERMINAL_FINAL',changed:false});
        continue;
      }
      const detail = {
        reason:'CURSOR_FINAL_RESPONSE_TOKEN_NOT_TERMINAL',
        conversation_id:handoff.conversation_id,generation_id:handoff.generation_id,
        completed_at:handoff.completed_at,no_retry:true,manual_review_required:true,
        collection_not_accepted:true
      };
      try {
        const result = alertFn ? alertFn(token,detail) :
          runControllerJson(root,traceRoot,'mark',token,'NEEDS_CONTROLLER_DECISION',detail);
        if (!result?.ok) throw new Error(result?.code || 'CONTROLLER_ALERT_FAILED');
        processed.push({task_token:token,status:'CONTROLLER_DECISION_EVENT_EMITTED',changed:false});
      } catch (error) {
        processed.push({task_token:token,status:'CONTROLLER_ALERT_FAILED',
          reason:String(error.message || error).slice(0,180),changed:false});
      }
      continue;
    }
    if (handoff.code !== 'UNIQUE_FINAL_HANDOFF') {
      processed.push({task_token:token,status:handoff.code,changed:false});
      continue;
    }
    const membership = canonicalMembership(root,token);
    const settled = !membership || membership.duplicate ||
      membership.ledger.status !== 'OPEN' || !!membership.row.resolution;
    if (dryRun) {
      processed.push({
        task_token:token,
        status:!membership ? 'CANONICAL_LEDGER_MEMBERSHIP_MISSING' :
          membership.duplicate ? 'CANONICAL_LEDGER_TOKEN_DUPLICATE' :
          settled ? 'WOULD_ALERT_LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION' :
          'WOULD_COLLECT_LATE_HANDOFF',
        changed:false
      });
      continue;
    }
    try {
      // The Reconciler never writes lifecycle records. Both open and settled
      // candidates are handed to the same Controller Collector, which acquires
      // the shared lock and makes the authoritative decision from fresh state.
      const result = settled && decisionFn ? decisionFn(token) :
        collectFn ? collectFn(token) : runControllerJson(root,traceRoot,'collect',token);
      if (result?.code === 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION') {
        processed.push({
          task_token:token,status:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
          delivery:'CONTROLLER_DECISION_EVENT_EMITTED',event:result.event || null,changed:false
        });
        continue;
      }
      if (!result?.ok || !['CONTROLLER_READY','CONTROLLER_READY_ALREADY_COLLECTED'].includes(result.code)) {
        throw new Error(result?.code || 'COLLECTION_FAILED');
      }
      const timedOut = journal.state === 'AMBIGUOUS_NO_RETRY' || item.state === 'TIMEOUT';
      processed.push({
        task_token:token,
        status:timedOut ? 'TIMED_OUT_THEN_COMPLETED_INVESTIGATE' : 'COMPLETED_AFTER_SUBMISSION',
        execution_outcome:'CURSOR_FINAL_RESPONSE_CONFIRMED',
        delivery:'COLLECTED',
        collection_sha256:result.collection_sha256 || null,
        terminal_token_format:handoff.terminal_token_format || 'CANONICAL',
        handoff_sha256:handoff.handoff_sha256,
        review:'PENDING_INDEPENDENT_REVIEW',
        changed:false
      });
    } catch (error) {
      processed.push({task_token:token,status:'LATE_COLLECTION_FAILED',
        reason:formatError(error),changed:false});
    }
  }
  return {
    ok:true,code:'LATE_HANDOFF_RECONCILIATION',dry_run:dryRun,
    checked_at:new Date().toISOString(),investigated:processed.length,
    completed:processed.filter(x=>['TIMED_OUT_THEN_COMPLETED_INVESTIGATE','COMPLETED_AFTER_SUBMISSION'].includes(x.status)).length,
    items:processed
  };
}
if(require.main===module){
 const run=()=>{try{
   const result=cycle({dryRun:process.argv.includes('--dry-run')});
   const serving=process.argv.includes('--serve');
   const noteworthy=result.items.some(item=>
     !['NOT_YET_COMPLETED','CONTROLLER_DECISION_ALREADY_PENDING'].includes(item.status));
   if(!serving||noteworthy)console.log(JSON.stringify(result));
 }catch(e){console.error(String(e.stack||e));process.exitCode=1}};
 if(process.argv.includes('--serve'))
  require('../core/runtime-observer-ownership.js').runObserver('late-handoff-reconciler',run,30000);
 else run();
}
module.exports={findFinal,inspect,cycle,labelledToken,transcriptHasPrompt};
