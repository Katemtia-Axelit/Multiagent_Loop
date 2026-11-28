#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),os=require('os');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const STATES=path.join(ROOT,'state'), REVIEWS=path.join(ROOT,'reviews'), TASKS=path.join(ROOT,'tasks');
const PROJECTS=path.join(os.homedir(),'.cursor','projects');
const terminal=new Set(['CONTROLLER_READY','DISPATCH_FAILED','NO_HANDOFF','DUPLICATE_HANDOFF','TOKEN_MISMATCH','POLICY_VIOLATION_INTERNAL_SUBAGENT','TIMEOUT','DISPATCH_EVIDENCE_MISMATCH']);
function json(p){try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}}
function listJson(d){try{return fs.readdirSync(d).filter(x=>x.endsWith('.json')).map(x=>path.join(d,x))}catch{return[]}}
function walk(d,out=[]){let es;try{es=fs.readdirSync(d,{withFileTypes:true})}catch{return out}for(const e of es){const p=path.join(d,e.name);if(e.isDirectory()){if(e.name!=='subagents')walk(p,out)}else if(e.isFile()&&e.name.endsWith('.jsonl')&&p.includes(path.sep+'agent-transcripts'+path.sep))out.push(p)}return out}
function containsNearStart(p,t){try{const fd=fs.openSync(p,'r'),st=fs.fstatSync(fd),n=Math.min(st.size,262144),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,0);fs.closeSync(fd);return b.toString('utf8').includes(t)}catch{return false}}
function findTranscript(t){const m=walk(PROJECTS).filter(p=>containsNearStart(p,t)).map(p=>({p,m:fs.statSync(p).mtimeMs})).sort((a,b)=>b.m-a.m);return m[0]?.p||null}
function askState(p){if(!p)return null;const rows=[];for(const l of fs.readFileSync(p,'utf8').split(/\r?\n/)){try{if(l.trim())rows.push(JSON.parse(l))}catch{}}let ask=null,idx=-1;for(let i=0;i<rows.length;i++){const r=rows[i];if(r?.role!=='assistant'||!Array.isArray(r?.message?.content))continue;for(const x of r.message.content){if(x?.type==='tool_use'&&x?.name==='AskQuestion'){ask=x.input||{};idx=i}}}if(!ask)return null;let progressed=false;for(let i=idx+1;i<rows.length;i++){const r=rows[i];if(r&&(r.role==='assistant'||r.role==='user')){progressed=true;break}}return {pending:!progressed,input:ask,transcript:p}}
const args=process.argv.slice(2);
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
