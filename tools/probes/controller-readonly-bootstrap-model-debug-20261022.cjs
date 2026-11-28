'use strict';
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const d=new PrimaryCursorCDPDriver({root:__dirname,workspace:'D:\\Axelit\\.工作\\trae\\超级自动化学习工具'});
(async()=>{
 const p=await d.getPage();
 const ui=await p.evaluate(()=>{
  const txt=document.body?.innerText||'';
  const buttons=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text') && b.getBoundingClientRect().height>0);
  const model=buttons.map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'').trim());
  const stop=[...document.querySelectorAll('button,[role=button]')].filter(x=>/stop generating|stop command|^stop$/i.test((x.getAttribute('aria-label')||x.getAttribute('title')||'').trim()));
  const visibleConversationLabel=[...document.querySelectorAll('.label-name')].filter(x=>(x.textContent||'').includes('Bootstrap')).map(x=>({text:x.textContent,cls:x.parentElement?.className}));
  return {title:document.title,model,visibleConversationLabel,assistantBusy:stop.length>0,stop:stop.map(x=>({aria:x.getAttribute('aria-label'),title:x.getAttribute('title')})),questionCount:document.querySelectorAll('.composer-questionnaire-toolbar').length,bodyTail:txt.slice(-3000),textHasB:txt.includes('LT_BOOTSTRAP_G1_BROWSER_QA_20261022_B')};
 });
 console.log(JSON.stringify({ok:true,ui},null,2));
})().catch(e=>{console.log(JSON.stringify({ok:false,error:e.stack||String(e)}));process.exitCode=1}).finally(()=>d.close());