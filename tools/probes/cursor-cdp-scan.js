'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const puppeteer=findPuppeteer();
 const browser=await puppeteer.connect({browserURL:'http://127.0.0.1:41381',defaultViewport:null});
 try{
  const pages=await browser.pages();
  if(pages.length!==1)throw Error('AMBIGUOUS_CDP_PAGES');
  const p=pages[0];
  const report=await p.evaluate(()=>{
   const elements=Array.from(document.querySelectorAll('[contenteditable],textarea,[role=textbox],button,[role=button],[data-testid],.aislash-editor-input'));
   const editable=elements.filter(e=>e.matches('textarea,[contenteditable],[role=textbox],.aislash-editor-input'));
   const buttons=elements.filter(e=>e.matches('button,[role=button]'));
   const vals=editable.slice(0,15).map(e=>({
    tag:e.tagName.toLowerCase(),role:e.getAttribute('role')||null,
    className:typeof e.className==='string'?e.className.slice(0,110):null,
    contenteditable:e.getAttribute('contenteditable'),
    textChars:(e.innerText||e.value||'').length,
    placeholder:!!(e.getAttribute('placeholder')||e.getAttribute('data-placeholder')),
    ariaDisabled:e.getAttribute('aria-disabled')
   }));
   const allowed=/new agent|new chat|agent|plan|ask|debug|submit|send|stop|sign in|log in|login|登录|登录账户|发送|提交|停止|模型|model/i;
   const names=buttons.map(e=>({name:(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').trim(),testid:e.getAttribute('data-testid'),disabled:e.disabled===true})).filter(x=>allowed.test(x.name)).slice(0,32).map(x=>({...x,name:x.name.slice(0,85)}));
   return {readyState:document.readyState,frames:document.querySelectorAll('iframe').length,
    elements:elements.length,editable_count:editable.length,editable:vals,button_count:buttons.length,
    relevant_buttons:names,host_shadow_roots:Array.from(document.querySelectorAll('*')).filter(e=>e.shadowRoot).length,
    has_aislash:!!document.querySelector('.aislash-editor-input'),body_present:!!document.body};
  });
  console.log(JSON.stringify({ok:true,code:'CURSOR_ISOLATED_CDP_READONLY_DOM',...report},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
