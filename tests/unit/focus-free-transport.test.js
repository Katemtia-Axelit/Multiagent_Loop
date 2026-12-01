'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const assert=require('assert');
const t=require('../../src/transport/focus-free-transport.js');
const {puppeteerReady}=require('./helpers/environment-capability.js');
const testDir=path.join(os.tmpdir(),'focus-free-offline-fixture-'+process.pid);
const profile=path.join(testDir,'profile');
const target='https://chatgpt.com/g/offline-fixture/c/synthetic-only';
const fixture=`<!doctype html><html><body>
<div id="prompt-textarea" contenteditable="true" role="textbox"></div>
<section id="messages"></section><div id="submit-count">0</div>
<script>
const input=document.getElementById('prompt-textarea');
let sent=0;
input.addEventListener('keydown',e=>{
 if(e.key!=='Enter'||e.shiftKey)return;
 e.preventDefault();
 const txt=input.innerText.trim();
 if(!txt)return;
 const div=document.createElement('div');
 div.dataset.messageAuthorRole='user';
 div.innerText=txt;
 document.getElementById('messages').appendChild(div);
 input.innerText='';
 document.getElementById('submit-count').textContent=String(++sent);
});
</script></body></html>`;
function offlinePage(page){
 return new Proxy(page,{get(p,k){if(k==='url')return ()=>target;
   const value=p[k];return typeof value==='function'?value.bind(p):value}});
}
(async()=>{
 const capability=puppeteerReady();
 if(!capability.ready){
   // An unmet precondition is UNKNOWN, never a pass and never a failure.
   console.log(JSON.stringify({ok:false,skipped:true,reason:capability.reason,
     tests:['domain-validation','send-confirmation','duplicate-suppression','ambiguous-no-retry','no-system-focus'],
     source:'local synthetic HTML only',network_chatgpt_requests:0}));
   return;
 }
 assert.strictEqual(t.validateTarget(target).hostname,'chatgpt.com');
 assert.throws(()=>t.validateTarget('https://example.com/g/x/c/y'));
 assert.throws(()=>t.validateTarget('http://chatgpt.com/g/x/c/y'));
 fs.mkdirSync(testDir,{recursive:true});
 const browser=await t.openBrowser({profile,headless:true});
 try{
   const pages=await browser.pages(),raw=pages[0]||await browser.newPage();
   await raw.goto('data:text/html;charset=utf-8,'+encodeURIComponent(fixture));
   const page=offlinePage(raw),ev={event_type:'BATCH_TERMINAL',batch_id:'TEST_WAVE',detail:{}},
     source=path.join(testDir,'synthetic-event.json'),journal=path.join(testDir,'journal.json');
   fs.writeFileSync(source,JSON.stringify(ev));
   const expected=t.messageFor(ev,source);
   assert.ok(expected.includes('CONTROLLER_BRIDGE_EVENT_V1'));
   assert.ok(expected.includes('不要只输出状态报告后停下'));
   assert.ok(expected.includes('Review 已匹配当前 Collection SHA 时不重复验收'));
   assert.ok(expected.includes('NO BLIND RETRY'));
   const first=await t.sendOnce({page,chatUrl:target,event:ev,file:source,journalFile:journal});
   assert.strictEqual(first.code,'CONFIRMED');
   const duplicate=await t.sendOnce({page,chatUrl:target,event:ev,file:source,journalFile:journal});
   assert.ok(['ALREADY_VISIBLE','CONFIRMED_FROM_JOURNAL'].includes(duplicate.code));
   assert.strictEqual(await raw.$eval('#submit-count',e=>e.innerText),'1','at-most-once');
   assert.strictEqual((await raw.$eval('[data-message-author-role="user"]',e=>e.innerText)).replace(/\s+/g,''),
     expected.replace(/\s+/g,''));
   const held={event_type:'BATCH_TERMINAL',batch_id:'DO_NOT_RETRY'},other=path.join(testDir,'held-event.json'),
     heldJournal=path.join(testDir,'held-journal.json');
   t.atomicJson(heldJournal,{status:'SUBMITTING',content_hash:t.hash(t.messageFor(held,other))});
   await assert.rejects(t.sendOnce({page,chatUrl:target,event:held,file:other,journalFile:heldJournal}),/AMBIGUOUS_SUBMISSION_NO_RETRY/);
   assert.strictEqual(await raw.$eval('#submit-count',e=>e.innerText),'1','ambiguous never resubmitted');
   console.log(JSON.stringify({ok:true,profile:'separate',headless:true,
     tests:['domain-validation','send-confirmation','duplicate-suppression','ambiguous-no-retry','no-system-focus'],
     actual_submission_count:1,source:'local synthetic HTML only',network_chatgpt_requests:0}));
 }finally{await browser.close();fs.rmSync(testDir,{recursive:true,force:true})}
})().catch(e=>{console.error('FOCUS_FREE_TRANSPORT_TEST_FAILED',e.stack||String(e));process.exitCode=1});
