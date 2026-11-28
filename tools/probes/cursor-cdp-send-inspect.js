'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const pp=await b.pages();
  if(pp.length!==1)throw Error('WRONG_PAGE_COUNT');
  const v=await pp[0].evaluate(()=>{
   const send=document.querySelectorAll('.send-with-mode');
   if(send.length!==1)return {count:send.length};
   const e=send[0],p=e.parentElement;
   const summary=n=>n?{tag:n.tagName,cls:(typeof n.className==='string'?n.className:'').slice(0,160),
    role:n.getAttribute('role'),title:n.getAttribute('title'),aria:n.getAttribute('aria-label'),
    tabIndex:n.tabIndex,ariaDisabled:n.getAttribute('aria-disabled'),dataState:n.getAttribute('data-state'),
    html:n.outerHTML.slice(0,2800)}:null;
   return {count:send.length,element:summary(e),
    parent:{tag:p?.tagName,cls:(typeof p?.className==='string'?p.className:'').slice(0,130),
      buttons:p?.querySelectorAll('button,[role=button]').length,child_count:p?.children.length},
    child_elements:[...e.querySelectorAll('*')].slice(0,18).map(x=>({tag:x.tagName,
       cls:(typeof x.className==='string'?x.className:'').slice(0,100),role:x.getAttribute('role'),
       aria:x.getAttribute('aria-label'),title:x.getAttribute('title'),
       disabled:x.getAttribute('aria-disabled'),tabIndex:x.tabIndex}))};
  });
  console.log(JSON.stringify({ok:true,code:'SEND_CONTROL_READONLY_INSPECT',...v},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message)}));process.exitCode=1});
