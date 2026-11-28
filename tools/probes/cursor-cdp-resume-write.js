'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const token='CURSOR_FOCUSFREE_CDP_PROBE_20261009_A';
const file=path.join(__dirname,'state','cursor-focus-free','cdp-'+token+'.json');
const prompt=['TASK_ID: ISOLATED_FOCUS_FREE_REAL_CDP_SMOKE','TASK_TOKEN: '+token,
'Mode: Agent. This is an isolated Cursor focus-free I/O test.',
'Workspace is scratch-cursor-focusfree. READ_ONLY. Do not run commands, use tools, edit files or start subagents.',
'Reply with exactly two lines:','RESULT: OK','TASK_TOKEN: '+token].join('\n');
const hash=crypto.createHash('sha256').update(prompt).digest('hex');
const save=x=>{fs.writeFileSync(file+'.tmp',JSON.stringify(x,null,2));fs.renameSync(file+'.tmp',file)};
(async()=>{
 const j=JSON.parse(fs.readFileSync(file));
 if(j.state!=='COMPOSER_WRITE_INTENT'||j.prompt_sha256!==hash||j.submit_performed!==false)throw Error('UNSAFE_JOURNAL');
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const pages=await b.pages();
  if(pages.length!==1||!pages[0].url().startsWith('vscode-file://'))throw Error('WRONG_PAGE');
  const p=pages[0];
  const clear=await p.evaluate(()=>{const x=document.querySelectorAll('.aislash-editor-input');return x.length===1&&!(x[0].innerText||'').trim()});
  if(!clear)throw Error('DRAFT_NOT_EMPTY');
  save({...j,state:'DOM_INSERT_INTENT',at:new Date().toISOString()});
  const first=await p.evaluate(s=>{const e=document.querySelector('.aislash-editor-input');e.focus({preventScroll:true});return document.execCommand('insertText',false,s)},prompt);
  await new Promise(r=>setTimeout(r,500));
  const v=await p.evaluate(s=>{const e=document.querySelector('.aislash-editor-input');const a=e?.innerText||'';return {match:a.replace(/\s+/g,'')===s.replace(/\s+/g,''),chars:a.length,send:!!document.querySelector('.send-with-mode')}},prompt);
  save({...j,state:v.match?'PREPARED':'PAUSED_NO_RETRY',prepared_at:new Date().toISOString(),insert_returned:first,observed_chars:v.chars,submit_performed:false});
  console.log(JSON.stringify({ok:v.match,code:'CDP_DOM_INSERT_RESULT',token,insert_returned:first,...v,no_submit:true}));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message),no_retry:true}));process.exitCode=1});
