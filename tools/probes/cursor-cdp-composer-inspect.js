'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const pp=await b.pages();if(pp.length!==1)throw Error('PAGE_AMBIGUITY');
  const data=await pp[0].evaluate(()=>{
   const e=document.querySelector('.aislash-editor-input');
   if(!e)return {editor:false};
   const parents=[];let p=e;for(let i=0;i<6&&p;i++,p=p.parentElement){
    parents.push({tag:p.tagName,cl:(typeof p.className==='string'?p.className:'').slice(0,180),
     buttons:[...p.querySelectorAll('button,[role=button]')].slice(0,16).map(b=>({
      tag:b.tagName,aria:b.getAttribute('aria-label'),title:b.getAttribute('title'),
      testid:b.getAttribute('data-testid'),name:(b.innerText||'').trim().slice(0,90),
      disabled:!!b.disabled,classes:(typeof b.className==='string'?b.className:'').slice(0,90)})),
     textChars:(p.innerText||'').length});
   }
   const modeTexts=[...document.querySelectorAll('button,[role=button]')].filter(x=>/^(Agent|Plan|Ask|Debug|Auto|Model)/i.test((x.getAttribute('aria-label')||x.getAttribute('title')||x.innerText||'').trim())).slice(0,15).map(x=>({n:(x.getAttribute('aria-label')||x.getAttribute('title')||x.innerText||'').trim().slice(0,90),role:x.getAttribute('role')}));
   const actionCandidates=[...document.querySelectorAll('*')].filter(x=>{
    const cls=typeof x.className==='string'?x.className:'';
    return /(^|[ -])(send|submit|composer-mode|unifieddropdown)|send-with-mode|chat-submit|input-send/i.test((x.id||'')+' '+cls+' '+(x.getAttribute('aria-label')||''));
   }).slice(0,65).map(x=>({tag:x.tagName.toLowerCase(),id:(x.id||'').slice(0,90),
    cls:(typeof x.className==='string'?x.className:'').slice(0,140),
    role:x.getAttribute('role'),aria:x.getAttribute('aria-label'),
    title:x.getAttribute('title'),enabled:x.getAttribute('aria-disabled')!=='true',
    textChars:(x.innerText||'').length}));
   const body=document.body?.innerText||'';
   return {editor:true,parents,modeTexts,actionCandidates,signInVisible:/\b(Sign in|Log in|Sign up)\b/i.test(body),
       authFailureVisible:/authentication required|please sign in/i.test(body)};
  });
  console.log(JSON.stringify({ok:true,code:'CURSOR_CDP_COMPOSER_STRUCTURE',...data},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
