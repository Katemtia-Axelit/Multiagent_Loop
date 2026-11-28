#!/usr/bin/env node
'use strict';
// Offscreen browser transport proof. Synthetic DOM only: no ChatGPT calls.
const os=require('os'),path=require('path'),fs=require('fs');
// Puppeteer is already installed in the local npx cache; do not download anything.
const cache=path.join(os.homedir(),'AppData','Local','npm-cache','_npx');
const installed=fs.existsSync(cache)?fs.readdirSync(cache)
  .map(id=>path.join(cache,id,'node_modules','puppeteer-core'))
  .filter(p=>fs.existsSync(path.join(p,'package.json'))):[];
if(!installed.length)throw new Error('PUPPETEER_CORE_NOT_AVAILABLE');
const puppeteer=require(installed[0]);
const EDGE='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const profile=path.join(os.homedir(),'.cursor','controller-loop','isolated-browser-probe-profile');
const html=`<!doctype html><html><body>
<div id="composer" contenteditable="true" role="textbox" aria-label="chat input"></div>
<button id="send" type="button">Send</button><pre id="messages"></pre>
<script>
const e=document.querySelector('#composer');
let calls=0;
function send(){const text=e.innerText.trim();if(!text)return;
  document.querySelector('#messages').textContent=text;
  e.textContent='';calls++;document.body.dataset.sent=String(calls);
}
document.querySelector('#send').onclick=send;
e.addEventListener('keydown',evt=>{if(evt.key==='Enter'&&!evt.shiftKey){evt.preventDefault();send()}});
</script></body></html>`;
(async()=>{
  fs.mkdirSync(profile,{recursive:true});
  const browser=await puppeteer.launch({
    executablePath:EDGE,headless:true,pipe:true,userDataDir:profile,
    args:['--no-first-run','--no-default-browser-check'],
    defaultViewport:{width:1200,height:800}
  });
  try{
    const pages=await browser.pages(),page=pages[0]||await browser.newPage();
    await page.goto('data:text/html;charset=utf-8,'+encodeURIComponent(html),{waitUntil:'load'});
    const sample='CONTROLLER_BRIDGE_EVENT_V1\\nEVENT_ID: LOCAL_BACKGROUND_PROOF';
    await page.locator('#composer').fill(sample);
    const before=await page.$eval('#composer',e=>e.innerText);
    if(before!==sample)throw new Error('fill mismatch '+JSON.stringify(before));
    await page.keyboard.press('Enter');
    const actual=await page.$eval('#messages',e=>e.textContent);
    const count=await page.evaluate(()=>document.body.dataset.sent);
    const remaining=await page.$eval('#composer',e=>e.textContent);
    if(actual!==sample||count!=='1'||remaining!=='')throw new Error('submit confirmation mismatch');
    console.log(JSON.stringify({ok:true,transport:'Puppeteer-CDP-over-pipe',headless:true,
      independentProfile:true,syntheticOnly:true,typedAndSentWithoutOSFocus:true,
      exactOnce:true,validatedByRenderedDOM:true,pages:pages.length}));
  }finally{await browser.close()}
})().catch(e=>{console.error('OFFSCREEN_PROBE_FAILED',String(e.stack||e));process.exitCode=1});
