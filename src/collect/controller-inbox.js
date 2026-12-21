#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),os=require('os');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const { readTaskBinding } = require('../core/cursor-wake-binding-store.js');
const STATES=path.join(ROOT,'state'), REVIEWS=path.join(ROOT,'reviews'), TASKS=path.join(ROOT,'tasks');
const PROJECTS=path.join(os.homedir(),'.cursor','projects');
const terminal=new Set(['CONTROLLER_READY','DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF','TOKEN_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH']);
function json(p){try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}}
function listJson(d){try{return fs.readdirSync(d).filter(x=>x.endsWith('.json')).map(x=>path.join(d,x))}catch{return[]}}
function walk(d,out=[]){let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return out}for(const e of es){const p=path.join(d,e.name);if(e.isDirectory()){if(e.name!=='subagents')walk(p,out)}else if(e.isFile()&&e.name.endsWith('.jsonl')&&p.includes(path.sep+'agent-transcripts'+path.sep))out.push(p)}return out}
function containsNearStart(p,t){try{const fd=fs.openSync(p,'r'),st=fs.fstatSync(fd),n=Math.min(st.size,262144),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,0);fs.closeSync(fd);return b.toString('utf8').includes(t)}catch{return false}}
function findTranscript(t){const m=walk(PROJECTS).filter(p=>containsNearStart(p,t)).map(p=>({p,m:fs.statSync(p).mtimeMs})).sort((a,b)=>b.m-a.m);return m[0]?.p||null}
function askState(p){if(!p)return null;const rows=[];for(const l of fs.readFileSync(p,'utf8').split(/\r?\n/)){try{if(l.trim())rows.push(JSON.parse(l))}catch{}}let ask=null,idx=-1;for(let i=0;i<rows.length;i++){const r=rows[i];if(r?.role!=='assistant'||!Array.isArray(r?.message?.content))continue;for(const x of r.message.content){if(x?.type==='tool_use'&&x?.name==='AskQuestion'){ask=x.input||{};idx=i}}}if(!ask)return null;let progressed=false;for(let i=idx+1;i<rows.length;i++){const r=rows[i];if(r&&(r.role==='assistant'||r.role==='user')){progressed=true;break}}return {pending:!progressed,input:ask,transcript:p}}

function readJsonStrict(file){try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>1024*1024)return null;return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function normalizeWorkspace(value){try{return path.resolve(String(value||'')).replace(/[\\/]+$/,'').toLowerCase()}catch{return ''}}
function questionHandoff(token,{root=ROOT,includeQuestion=false,projectsRoot=PROJECTS}={}){
 if(typeof token!=='string'||!/^[A-Z0-9_]{12,110}$/.test(token))return {ok:false,code:'TASK_TOKEN_INVALID'};
 const state=readJsonStrict(path.join(root,'state',token+'.json'));
 const task=readJsonStrict(path.join(root,'tasks',token+'.json'));
 const receipt=readJsonStrict(path.join(root,'dispatches',token+'.json'));
 if(!state||state.task_token!==token||!task||task.task_token!==token||!receipt||receipt.task_token!==token)
  return {ok:false,code:'TASK_RECORDS_MISSING_OR_MISMATCHED'};
 if(state.state!=='NEEDS_CONTROLLER_DECISION'||state.detail?.reason!=='CURSOR_ASK_QUESTION'||
    !state.detail?.question||typeof state.detail.question!=='object')
  return {ok:false,code:'QUESTION_NOT_CURRENTLY_PENDING'};
 if(receipt.status!=='SUBMITTED'||receipt.no_retry!==true||receipt.task_id!==task.task_id||
    normalizeWorkspace(receipt.workspace)!==normalizeWorkspace(task.workspace))
  return {ok:false,code:'DISPATCH_RECEIPT_BINDING_INVALID'};
 let binding;
 try{binding=readTaskBinding(root,token)}catch{return {ok:false,code:'TASK_BINDING_INVALID'}}
 if(!binding||binding.task_id!==task.task_id||binding.task_token!==token||
    normalizeWorkspace(binding.expected_workspace)!==normalizeWorkspace(task.workspace)||
    !binding.conversation_id||!binding.generation_id||
    (receipt.conversation_id&&receipt.conversation_id!==binding.conversation_id)||
    (receipt.generation_id&&receipt.generation_id!==binding.generation_id))
  return {ok:false,code:'TASK_SESSION_BINDING_UNVERIFIED'};
 const transcript=state.detail.transcript_path;
 let transcriptRoot,absolute;
 try{transcriptRoot=fs.realpathSync(projectsRoot);absolute=fs.realpathSync(String(transcript||''))}catch{return {ok:false,code:'QUESTION_TRANSCRIPT_UNAVAILABLE'}}
 const relative=path.relative(transcriptRoot,absolute);
 const parts=relative.split(path.sep);
 if(!transcript||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative)||
    !parts.includes('agent-transcripts')||!parts.includes(binding.conversation_id))
  return {ok:false,code:'QUESTION_TRANSCRIPT_BINDING_MISMATCH'};
 const live=askState(transcript);
 if(!live?.pending||JSON.stringify(live.input)!==JSON.stringify(state.detail.question))
  return {ok:false,code:'QUESTION_NO_LONGER_CURRENT'};
 const locations=['events','events/inflight','events/sent'];
 const matches=[];
 for(const rel of locations){const dir=path.join(root,rel);let names=[];try{names=fs.readdirSync(dir).filter(n=>n.endsWith('.json'))}catch{}
  for(const name of names){const file=path.join(dir,name),event=readJsonStrict(file);
   if(event?.event_type==='TASK_NEEDS_CONTROLLER_DECISION'&&event.task_token===token&&
      event.detail?.reason==='CURSOR_ASK_QUESTION'&&
      event.detail?.transcript_path===transcript&&
      Number.isFinite(Date.parse(event.emitted_at||''))&&
      Date.parse(event.emitted_at)>=Date.parse(state.updated_at||'')&&
      JSON.stringify(event.detail?.question)===JSON.stringify(state.detail.question))
    matches.push({event,file,delivery_state:rel==='events'?'PENDING':rel==='events/inflight'?'IN_FLIGHT':'SENT'});
  }
 }
 if(matches.length!==1)return {ok:false,code:matches.length?'QUESTION_EVENT_AMBIGUOUS':'QUESTION_EVENT_NOT_FOUND',matches:matches.length};
 const match=matches[0];
 const result={ok:true,code:'QUESTION_HANDOFF_AVAILABLE',task_id:task.task_id,task_token:token,
  run_id:binding.run_id||receipt.run_id||null,workspace:task.workspace,conversation_id:binding.conversation_id,
  generation_id:binding.generation_id,original_codex_thread_id:binding.codex_thread_id||null,
  event_id:match.event.event_id||path.basename(match.file,'.json'),event_state:match.delivery_state,
  question_available:true,question_included:includeQuestion};
 if(includeQuestion)result.question=state.detail.question;
 return result;
}
if(require.main===module){
const args=process.argv.slice(2);
if(args[0]==='question'){
 const tokenIndex=args.indexOf('--token'),token=tokenIndex>=0?args[tokenIndex+1]:null;
 const result=questionHandoff(token,{includeQuestion:args.includes('--include-question')});
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
 if(!result.ok)process.exitCode=1;
 process.exit();
}
let allowedTokens=null;
const tokenIdx=args.indexOf('--token');
if(tokenIdx>=0&&args[tokenIdx+1]) allowedTokens=new Set([args[tokenIdx+1]]);
const batchIdx=args.indexOf('--batch');
if(batchIdx>=0&&args[batchIdx+1]){
  const bp=path.join(ROOT,'batch-ledgers',String(args[batchIdx+1]).replace(/[^A-Za-z0-9_.-]+/g,'_')+'.json');
  const b=json(bp);
  if(!b){console.error(JSON.stringify({ok:false,code:'UNKNOWN_BATCH',path:bp},null,2));process.exit(1)}
  allowedTokens=new Set((b.tasks||[]).map(t=>t.token||t.task_token).filter(Boolean));
}
const rows=[];
for(const sp of listJson(STATES)){const s=json(sp);if(!s?.task_token)continue;const token=s.task_token;if(allowedTokens&&!allowedTokens.has(token))continue;const review=json(path.join(REVIEWS,path.basename(sp)));let action=null,liveQuestion=null;
 if(s.state==='NEEDS_CONTROLLER_DECISION'){action='ANSWER_CURSOR_QUESTION'}
 else if(s.state==='CONTROLLER_READY'&&!review){action='REVIEW_RESULT'}
 else if(['DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF','TOKEN_MISMATCH','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT'].includes(s.state)){action='RESOLVE_FAILURE'}
 else if(['DISPATCHED','RUNNING'].includes(s.state)){const tp=findTranscript(token);liveQuestion=askState(tp);if(liveQuestion?.pending)action='ANSWER_CURSOR_QUESTION'}
 if(action)rows.push({task_token:token,state:s.state,action,review:review?.decision||null,question:liveQuestion?.input||s.detail?.question||null,updated_at:s.updated_at||null})
}
rows.sort((a,b)=>String(a.updated_at).localeCompare(String(b.updated_at)));
console.log(JSON.stringify({ok:true,code:'CONTROLLER_INBOX',count:rows.length,items:rows},null,2));
}
module.exports={questionHandoff};
