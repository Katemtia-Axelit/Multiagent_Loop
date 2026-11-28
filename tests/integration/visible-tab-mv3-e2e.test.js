'use strict';
// True MV3 service worker + content script offline E2E in an isolated Edge profile.
// No real ChatGPT network traffic. No modifications to normal Edge profile.
const fs=require('fs'),path=require('path'),os=require('os'),http=require('http'),assert=require('assert');
const t=require('../../src/transport/focus-free-transport.js');
const TEST_URL='https://chatgpt.com/g/local-fixture/c/local-fixture';
const NEXT_URL='https://chatgpt.com/g/local-fixture/c/new-controller-fixture';
// The scratch tree is a browser profile and must never be written into the
// runtime data root: that tree holds canonical records, and a profile
// dropped there is both invisible to the artifact gate and untraceable.
// It also made this test fail on a clean machine, where the data root does
// not exist at all.
const root=fs.mkdtempSync(path.join(os.tmpdir(),'lt-mv3-e2e-'));
const ext=path.join(root,'extension'),profile=path.join(root,'profile');
const installed=path.join(require('../../src/core/paths.js').CODE_ROOT, 'extension', 'edge-visible');
const msg='CONTROLLER_BRIDGE_EVENT_V1\nEVENT_TYPE: BATCH_TERMINAL\nEVENT_ID: OFFLINE_MV3_FIXTURE';
const fakeHtml=`<!doctype html><html><body>
<div class="ProseMirror" role="textbox" contenteditable="true"></div>
<button data-testid="send-button" id="send" disabled>Send</button>
<div id="thread"></div>
<div id="assistant-fixture">Previous model response has finished.</div>
<div id="trailing-user-fixture">A DOM item after the assistant must not permanently block an idle gate.</div>
<button data-testid="stop-button" id="stop-generation">Stop</button>
<script>
let submits=0;
// Simulate assistant still generating when the content script first starts.
setTimeout(()=>document.querySelector('#stop-generation')?.remove(),1650);
const btn=document.querySelector('#send');
const composer=document.querySelector('.ProseMirror');
composer.addEventListener('input',()=>{
 // Model a UI framework that updates the button only after a render delay.
 setTimeout(()=>{if(composer.innerText.trim())btn.disabled=false},450);
});
btn.onclick=()=>{
 const editor=document.querySelector('.ProseMirror');
 const content=editor.innerText.trim();if(!content)return;
 const item=document.createElement('div');item.setAttribute('data-test-message','user');
 item.textContent=content;document.querySelector('#thread').appendChild(item);
 editor.textContent='';document.body.dataset.submits=String(++submits);
};
</script></body></html>`;
(async()=>{
 const {puppeteerReady}=require('../unit/helpers/environment-capability.js');
 const capability=puppeteerReady();
 if(!capability.ready){
   // An unmet precondition is UNKNOWN, never a pass and never a failure.
   console.log(JSON.stringify({ok:false,skipped:true,reason:capability.reason,
     offline:true,no_real_chatgpt_network:true}));
   return;
 }
 fs.mkdirSync(ext,{recursive:true});
 let replies=0,claims=0,submitsAllowed=0,confirmations=0,failures=0;let extensionOriginObserved=false;
 let activeTarget=TEST_URL,rebinds=0;
 const server=http.createServer(async(req,res)=>{
   let body='';for await(const part of req)body+=part;
   if(/^chrome-extension:\/\/[a-p]{32}$/.test(String(req.headers.origin||'')))extensionOriginObserved=true;
   res.setHeader('access-control-allow-origin',String(req.headers.origin||'*'));
   res.setHeader('access-control-allow-headers','content-type,x-controller-key');
   res.setHeader('access-control-allow-methods','POST,OPTIONS');
   res.setHeader('content-type','application/json');
   if(req.method==='OPTIONS'){res.statusCode=204;res.end();return}
   if(req.headers['x-controller-key']!=='unit-test-key'){res.statusCode=403;res.end('{}');return}
   let result;
   const d=JSON.parse(body||'{}');
   if(req.url==='/v1/health'){result={ok:true,code:'HEALTH',mode:'visible-extension',target_chat_url:activeTarget};}
   else if(req.url==='/v1/rebind'){
     if(d.consent!==true||d.url!==NEXT_URL)result={ok:false,code:'REBIND_DENIED'};
     else {rebinds++;activeTarget=d.url;result={ok:true,code:'REBIND_OK',changed:true}}
   }
   else if(req.url==='/v1/next'){
     if(d.url!==activeTarget||!d.editor_empty)result={ok:false,code:'TAB_NOT_READY'};
     else if(claims++)result={ok:true,code:'EMPTY'};
     else result={ok:true,code:'JOB',id:'OFFLINE_MV3_FIXTURE',hash:'fakehash',message:msg};
   }else if(req.url==='/v1/failure'){
     failures++;result={ok:true,code:'FAILURE_RECORDED_NO_RETRY'};
   }else if(req.url==='/v1/intent'){
     submitsAllowed++;result={ok:true,code:'SUBMIT_ALLOWED'};
   }else if(req.url==='/v1/confirm'){
     confirmations++;result={ok:true,code:'EVENT_SENT'};
   }else result={ok:false,code:'UNKNOWN'};
   replies++;res.end(JSON.stringify(result));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port;
 const copied=['manifest.json','background.js','content-script.js'];
 for(const f of copied)fs.copyFileSync(path.join(installed,f),path.join(ext,f));
 // Keep real production quiet window long, use a bounded shorter fixture window.
 const contentPath=path.join(ext,'content-script.js');
 const rawContent=fs.readFileSync(contentPath,'utf8');
 assert.ok(rawContent.includes('const QUIET_MS=14000;'));
 fs.writeFileSync(contentPath,rawContent.replace('const QUIET_MS=14000;','const QUIET_MS=900;'));
 const manifest=JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8'));
 manifest.content_scripts=[]; // exercise explicit background injection without declarative script
 manifest.host_permissions=['http://127.0.0.1:'+port+'/*','https://chatgpt.com/*'];
 fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 fs.writeFileSync(path.join(ext,'settings.js'),'self.CONTROLLER_SETTINGS='+JSON.stringify({targetChatUrl:TEST_URL,secret:'unit-test-key'})+';\n');
 const bgFile=path.join(ext,'background.js');
 fs.writeFileSync(bgFile,fs.readFileSync(bgFile,'utf8').replaceAll('127.0.0.1:37951','127.0.0.1:'+port));
 let browser;
 try{
   const pp=t.findPuppeteer();
   browser=await pp.launch({executablePath:t.EDGE,headless:true,pipe:true,userDataDir:profile,
      args:['--no-first-run','--no-default-browser-check','--disable-extensions-except='+ext,'--load-extension='+ext,'--enable-extensions'],
      defaultViewport:{width:1200,height:800}});
   const wt=browser.targets().find(t=>t.type()==='service_worker'&&t.url().includes('background.js'));
   if(wt){const s=await wt.createCDPSession();await s.send('Runtime.enable');s.on('Runtime.exceptionThrown',e=>console.log('SW_EXCEPTION',JSON.stringify(e.exceptionDetails?.exception?.description||e.exceptionDetails?.text)));const x=await s.send('Runtime.evaluate',{expression:'JSON.stringify({tabs:typeof chrome.tabs,scripting:typeof chrome.scripting,onUpdated:typeof chrome.tabs?.onUpdated})',returnByValue:true});console.log('SW_RUNTIME',x.result?.value);}
   const p=await browser.newPage();
   p.on('console',m=>console.log('PAGE_CONSOLE',m.text().slice(0,240)));
   p.on('pageerror',e=>console.log('PAGE_ERROR',String(e).slice(0,350)));
   await p.setRequestInterception(true);
   p.on('request',r=>{
     if(r.url()===TEST_URL||r.url()===NEXT_URL)r.respond({status:200,contentType:'text/html',body:fakeHtml});
     else r.abort();
   });
   await p.goto(TEST_URL,{waitUntil:'domcontentloaded',timeout:15000});
   // Edge may register the MV3 service worker after DOMContentLoaded.
   // Bound readiness explicitly; do not interpret a startup race as a composer failure.
   let sws=browser.targets().filter(x=>x.type()==='service_worker'&&x.url().endsWith('/background.js'));
   for(let i=0;i<24&&!sws.length;i++){
     await new Promise(r=>setTimeout(r,150));
     sws=browser.targets().filter(x=>x.type()==='service_worker'&&x.url().endsWith('/background.js'));
   }
   console.log('SW_TARGETS',sws.map(x=>x.url()));
   assert.ok(sws.length,'MV3 service worker must become ready before injection probe');
   for(const workerTarget of sws){
     const s=await workerTarget.createCDPSession();
     await s.send('Runtime.enable');
     s.on('Runtime.exceptionThrown',e=>console.log('SW_EXCEPTION',JSON.stringify(e.exceptionDetails?.exception?.description||e.exceptionDetails?.text)));
     const q=await s.send('Runtime.evaluate',{expression:'JSON.stringify({tabs:typeof chrome.tabs,scripting:typeof chrome.scripting,settings:typeof SETTINGS,target:typeof findOrInjectTarget})',returnByValue:true});
     console.log('SW_EVAL',q.result?.value,q.exceptionDetails?.text||'');
     const tprobe=await s.send('Runtime.evaluate',{expression:'findOrInjectTarget().then(x=>JSON.stringify(x)).catch(e=>String(e))',awaitPromise:true,returnByValue:true});
     console.log('SW_TAB_PROBE',tprobe.result?.value,tprobe.exceptionDetails?.text||'');
     const observed=JSON.parse(tprobe.result?.value||'null');
     assert.strictEqual(observed?.code,'CONTENT_SCRIPT_INJECTED');
     assert.strictEqual(observed?.editor_present,true);
     assert.strictEqual(observed?.diagnostics?.prose_mirror,true);
     assert.strictEqual(observed?.diagnostics?.role_textboxes,1);
     assert.strictEqual(observed?.diagnostics?.contenteditables,1);
     assert.ok(observed?.diagnostics?.idle_gate?.display_text_nodes>=2,'role-free DOM text detected');
   }
   // The fake assistant is initially 'Stop generating'; claiming while it is running is forbidden.
   assert.strictEqual(claims,0,'no claim while fake assistant is generating');
   const other=await browser.newPage();
   await other.goto('about:blank');
   await other.bringToFront();
   const initVisibility=await p.evaluate(()=>document.visibilityState);
   const workerLoaded=browser.targets().some(x=>x.type()==='service_worker'&&x.url().endsWith('/background.js'));
   for(let i=0;i<28;i++){
     if(confirmations===1)break;
     await new Promise(r=>setTimeout(r,500));
   }
   const pageResult=await p.evaluate(()=>({submits:document.body.dataset.submits||'0',visibility:document.visibilityState,
     text:document.querySelector('[data-test-message="user"]')?.innerText||''}));
   console.log('DIAGNOSTIC',JSON.stringify({workerLoaded,claims,submitsAllowed,confirmations,replies,extensionOriginObserved,pageResult}));
   assert.strictEqual(initVisibility,'hidden');
   assert.strictEqual(pageResult.visibility,'hidden');
   assert.strictEqual(pageResult.submits,'1','must submit once using real MV3 extension');
   assert.strictEqual(confirmations,1,'must receive one confirmation in local fake server');
   assert.strictEqual(failures,0,'delayed button must not trigger false failure');
   assert.ok(pageResult.text.includes('OFFLINE_MV3_FIXTURE'));
   // Test explicit same-project rebinding through the actual MV3 worker.
   // Normal profile is never used; the only active tab is a new fake Controller conversation.
   const successor=await browser.newPage();
   await successor.setRequestInterception(true);
   successor.on('request',r=>{
     if(r.url()===NEXT_URL)r.respond({status:200,contentType:'text/html',body:fakeHtml});
     else r.abort();
   });
   await successor.goto(NEXT_URL,{waitUntil:'domcontentloaded',timeout:15000});
   await successor.bringToFront();
   const liveWorker=browser.targets().find(x=>x.type()==='service_worker'&&x.url().endsWith('/background.js'));
   assert.ok(liveWorker,'worker still exists at rebind stage');
   const ws=await liveWorker.createCDPSession();
   const bind=await ws.send('Runtime.evaluate',{
     expression:"bindActiveCurrentTab().then(x=>JSON.stringify(x))",
     awaitPromise:true,returnByValue:true});
   const bindResult=JSON.parse(bind.result?.value||'null');
   console.log('MV3_REBIND',JSON.stringify({code:bindResult?.code,ok:bindResult?.ok,
     changed:bindResult?.changed,tab_code:bindResult?.tab?.code,rebinds}));
   assert.strictEqual(bindResult?.code,'REBIND_OK','current project chat binds from extension UI channel');
   assert.strictEqual(bindResult?.changed,true);
   assert.strictEqual(activeTarget,NEXT_URL);
   assert.strictEqual(rebinds,1);
   const probe=await ws.send('Runtime.evaluate',{
     expression:'findOrInjectTarget().then(x=>JSON.stringify(x))',awaitPromise:true,returnByValue:true});
   const targetProbe=JSON.parse(probe.result?.value||'null');
   assert.strictEqual(targetProbe?.matched_tabs,1,'only successor is new exact target');
   assert.strictEqual(targetProbe?.editor_present,true,'new exact target editor detected');
   assert.strictEqual(successor.url(),NEXT_URL);
   console.log(JSON.stringify({ok:true,code:'REAL_MV3_HIDDEN_TAB_E2E',
     real_extension:true,worker_loaded:workerLoaded,tab_visibility:'hidden',
     submits:pageResult.submits,claims,confirms:confirmations,failures,
     delayed_submit_button:true,post_generation_idle_gate:true,role_free_dom_fixture:true,rebinds,successor_target_verified:true,extension_origin_observed:extensionOriginObserved,network_to_real_chatgpt:false,
     isolated_profile:true}));
 }finally{
   if(browser)await browser.close();
   await new Promise(r=>server.close(r));
   fs.rmSync(root,{recursive:true,force:true});
 }
})().catch(e=>{console.error('REAL_MV3_E2E_FAILED',String(e.stack||e));process.exitCode=1});
