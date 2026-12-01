'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const t=require('../../src/transport/focus-free-transport.js');
const {puppeteerReady}=require('./helpers/environment-capability.js');
// The scratch tree is created lazily, inside the guarded block, so that a
// machine without the pinned Puppeteer build does not fail on a temporary
// directory it is never going to use.
let dir=null;
const url='https://chatgpt.com/g/offline-project/c/offline-chat';
const markup=`<!doctype html><html><body>
<div id="prompt-textarea" contenteditable="true" aria-label="ChatGPT input"></div>
<button id="send" data-testid="send-button">Send</button>
<div id="messages"></div>
<script>
let n=0;
document.querySelector('#send').addEventListener('click',()=>{
 const box=document.querySelector('#prompt-textarea'),value=box.innerText.trim();
 if(!value)return;
 const e=document.createElement('div');e.setAttribute('data-message-author-role','user');e.innerText=value;
 document.querySelector('#messages').append(e);box.innerText='';
 document.body.dataset.count=String(++n);
});
</script></body></html>`;
(async()=>{
 const capability=puppeteerReady();
 if(!capability.ready){
   // An unmet precondition is UNKNOWN, never a pass and never a failure.
   console.log(JSON.stringify({ok:false,skipped:true,reason:capability.reason,
     synthetic_only:true,no_real_chatgpt_network:true}));
   return;
 }
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-visible-dom-'));
 const browser=await t.openBrowser({profile:path.join(dir,'profile'),headless:true});
 try{
 const page=await browser.newPage();
 await page.setRequestInterception(true);
 page.on('request',r=>{if(r.url()===url)r.respond({status:200,contentType:'text/html',body:markup});else r.abort()});
 await page.goto(url,{waitUntil:'domcontentloaded'});
 const other=await browser.newPage();await other.goto('about:blank');await other.bringToFront();
 const before=await page.evaluate(()=>document.visibilityState);
 let claimCount=0,intent=0,confirm=0;
 const message='CONTROLLER_BRIDGE_EVENT_V1\\nEVENT_ID: SYNTHETIC_BACKGROUND_EXTENSION';
 await page.evaluateOnNewDocument(()=>{});
 await page.evaluate((text)=>{
   const mock={onMessage:{addListener(){}},getManifest(){return {version:'0.3.4'}},lastError:null,sendMessage(request,cb){
      if(request.route==='next'){
        if(window._claims){cb({ok:true,code:'EMPTY'});return}
        window._claims=1;cb({ok:true,code:'JOB',id:'SYNTHETIC_BACKGROUND_EXTENSION',hash:'testhash',message:text});return;
      }
      if(request.route==='intent'){window._intent=(window._intent||0)+1;cb({ok:true,code:'SUBMIT_ALLOWED'});return}
      if(request.route==='confirm'){window._confirm=(window._confirm||0)+1;cb({ok:true,code:'EVENT_SENT'});return}
      cb({ok:false,code:'UNKNOWN'});
   }};
   if(!window.chrome)window.chrome={};
   Object.defineProperty(window.chrome,'runtime',{configurable:true,value:mock});
 },message);
 await page.addScriptTag({path:path.join(require('../../src/core/paths.js').CODE_ROOT, 'extension', 'edge-visible', 'content-script.js')});
 await new Promise(r=>setTimeout(r,24500));
 const result=await page.evaluate(()=>({
    visibility:document.visibilityState,
    count:document.body.dataset.count||'0',
    claim:window._claims||0,intent:window._intent||0,confirm:window._confirm||0,
    userText:document.querySelector('[data-message-author-role="user"]')?.innerText||''
 }));
 assert.strictEqual(before,'hidden');
 assert.strictEqual(result.visibility,'hidden','target tab must remain in background');
 assert.strictEqual(result.count,'1','background tab should send exactly once');
 assert.strictEqual(result.confirm,1);
 assert.ok(result.userText.includes('SYNTHETIC_BACKGROUND_EXTENSION'));
 console.log(JSON.stringify({ok:true,code:'BACKGROUND_TAB_SUBMIT_CONFIRMED',before_visibility:before,
  after_visibility:result.visibility,submit_count:result.count,claims:result.claim,
  confirmations:result.confirm,synthetic_only:true,no_real_chatgpt_network:true}));
 }finally{await browser.close()}
})().catch(e=>{console.error('VISIBLE_DOM_TEST_FAILED',String(e.stack||e));process.exitCode=1})
.finally(()=>{if(dir)fs.rmSync(dir,{recursive:true,force:true})});
