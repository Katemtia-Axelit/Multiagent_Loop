#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const token='CURSOR_FOCUSFREE_CDP_PROBE_20261009_A';
const journal=path.join(root,'state','cursor-focus-free','cdp-'+token+'.json');
const prompt=[
 'TASK_ID: ISOLATED_FOCUS_FREE_REAL_CDP_SMOKE',
 'TASK_TOKEN: '+token,
 'Mode: Agent. This is an isolated Cursor focus-free I/O test.',
 'Workspace is scratch-cursor-focusfree. READ_ONLY. Do not run commands, use tools, edit files or start subagents.',
 'Reply with exactly two lines:',
 'RESULT: OK',
 'TASK_TOKEN: '+token
].join('\n');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const write=obj=>{
 const tmp=journal+'.'+process.pid+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n','utf8');fs.renameSync(tmp,journal)
};
(async()=>{
 fs.mkdirSync(path.dirname(journal),{recursive:true});
 if(fs.existsSync(journal))throw Error('EXISTING_TOKEN_NO_RETRY');
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const ps=await b.pages();
  if(ps.length!==1||!ps[0].url().startsWith('vscode-file://'))throw Error('NOT_ISOLATED_CURSOR_WORKBENCH');
  const page=ps[0];
  const before=await page.evaluate(()=>{
   const e=document.querySelectorAll('.aislash-editor-input');
   if(e.length!==1)return {ok:false,reason:'AMBIGUOUS_EDITOR',count:e.length};
   const text=e[0].innerText||'';
   return {ok:!text.trim(),reason:text.trim()?'DRAFT_NOT_EMPTY':'READY',
    editorCount:e.length,editorEmpty:!text.trim()};
  });
  if(!before.ok)throw Error(before.reason);
  write({schema_version:1,token,kind:'ISOLATED_CDP_REAL_CURSOR_TEST',
     source_workspace:'scratch-cursor-focusfree',prompt_sha256:sha(prompt),
     state:'NEW_CHAT_INTENT',started_at:new Date().toISOString(),
     submit_performed:false});
  const selection=await page.evaluate(()=>{
   const els=[...document.querySelectorAll('button,[role="button"]')].filter(e=>{
     const name=(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').trim();
     return name==='New Agent';
   });
   if(els.length!==1)return {ok:false,code:'NEW_AGENT_NOT_UNIQUE',count:els.length};
   els[0].click();return {ok:true,code:'NEW_AGENT_CLICKED'};
  });
  if(!selection.ok)throw Error(selection.code);
  await new Promise(r=>setTimeout(r,850));
  const post=await page.evaluate(()=>{
   const e=document.querySelectorAll('.aislash-editor-input');
   return {editorCount:e.length,empty:e.length===1&&!(e[0].innerText||'').trim()};
  });
  if(post.editorCount!==1||!post.empty)throw Error('NEW_CHAT_NOT_EMPTY_OR_NOT_UNIQUE');
  write({schema_version:1,token,kind:'ISOLATED_CDP_REAL_CURSOR_TEST',
   source_workspace:'scratch-cursor-focusfree',prompt_sha256:sha(prompt),
   state:'COMPOSER_WRITE_INTENT',started_at:new Date().toISOString(),
   new_agent_clicked:true,submit_performed:false});
  await page.locator('.aislash-editor-input').fill(prompt);
  await new Promise(r=>setTimeout(r,600));
  const final=await page.evaluate(expected=>{
   const e=document.querySelector('.aislash-editor-input');
   if(!e)return {ok:false,code:'EDITOR_LOST'};
   const actual=e.innerText||e.textContent||'';
   const normalize=x=>String(x).replace(/\s+/g,'');
   const button=document.querySelector('.send-with-mode');
   return {ok:normalize(actual)===normalize(expected),
    code:normalize(actual)===normalize(expected)?'CDP_COMPOSER_VERIFIED':'CDP_EDITOR_MISMATCH',
    content_length:actual.length,expected_length:expected.length,
    send_with_mode_exists:!!button,
    send_with_mode_child_buttons:button?button.querySelectorAll('button,[role=button]').length:0,
    send_with_mode_classes:button?button.className:'none'};
  },prompt);
  const data={schema_version:1,token,kind:'ISOLATED_CDP_REAL_CURSOR_TEST',
   source_workspace:'scratch-cursor-focusfree',prompt_sha256:sha(prompt),
   state:final.ok?'PREPARED':'PAUSED_NO_RETRY',started_at:new Date().toISOString(),
   prepared_at:final.ok?new Date().toISOString():null,
   new_agent_clicked:true,submit_performed:false,
   observed_prompt_length:final.content_length,expected_prompt_length:final.expected_length};
  write(data);
  console.log(JSON.stringify({ok:final.ok,code:final.code,token,isolated_profile:true,
   no_submit:true,preflight:before,new_agent:selection,post,composer:final},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),token,no_retry:true}));process.exitCode=1});
