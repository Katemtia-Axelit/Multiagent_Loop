'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const p=(await browser.pages()).filter(x=>x.url().startsWith('vscode-file://'));
  if(p.length!==1)throw Error('PAGE_NOT_UNIQUE');
  const data=await p[0].evaluate(()=>{
   const buttons=[...document.querySelectorAll('button,[role=button]')].filter(x=>{
    const v=[x.getAttribute('aria-label'),x.getAttribute('title'),x.innerText].filter(Boolean).join(' ').trim();
    return /new (agent|chat)|new conversation|agent|ask|plan|debug|send|model|composer|claude|opus/i.test(v)||
        /new-chat|new-agent|compose|new-conversation|unifieddropdown|newChat/.test((x.id||'')+' '+(typeof x.className==='string'?x.className:''));
   }).slice(0,60).map(x=>({tag:x.tagName,role:x.getAttribute('role'),cls:(typeof x.className==='string'?x.className:'').slice(0,95),
     title:(x.getAttribute('title')||'').slice(0,90),aria:(x.getAttribute('aria-label')||'').slice(0,90),
     text:(x.innerText||'').trim().slice(0,100),id:(x.id||'').slice(0,75),shown:x.getBoundingClientRect().width>0}));
   const exactButtons=[...document.querySelectorAll('button,[role=button]')].filter(b=>
    (b.getAttribute('aria-label')||b.getAttribute('title')||b.innerText||'').trim()==='New Agent');
   return {title:document.title,buttons,exactNewAgentCount:exactButtons.length,
     editorCount:document.querySelectorAll('.aislash-editor-input').length,
     mode:document.querySelector('.composer-unified-dropdown')?.getAttribute('data-mode'),
     models:[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text')).map(b=>(b.innerText||'').trim())};
  });
  console.log(JSON.stringify({ok:true,code:'PRIMARY_MAIN_CHAT_BUTTON_DISCOVERY_READONLY',...data},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message)}));process.exitCode=1});
