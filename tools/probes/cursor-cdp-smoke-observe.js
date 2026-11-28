'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const ps=await b.pages();if(ps.length!==1)throw Error('PAGE_AMBIGUOUS');
  const x=await ps[0].evaluate(()=>{
   const text=document.body?.innerText||'';
   const ed=document.querySelector('.aislash-editor-input');
   const token='CURSOR_FOCUSFREE_CDP_PROBE_20261009_A';
   const noComposer=[...document.querySelectorAll('body *')].filter(n=>n.children.length===0&&!n.closest('.aislash-editor-input,script,style,nav'));
   const matches=noComposer.filter(n=>(n.innerText||n.textContent||'').includes(token));
   const err=/please sign in|sign in to cursor|log in to cursor|model not available|failed to send|error occurred|upgrade to pro|no account/i.test(text);
   const requestSent=text.includes('TASK_ID: ISOLATED_FOCUS_FREE_REAL_CDP_SMOKE');
   return {editorEmpty:!!ed&&!(ed.innerText||'').trim(),requestSent,
     tokenVisibleOutsideComposer:matches.length>0,tokenLeafNodes:matches.length,
     responseOk:text.includes('RESULT: OK'),
     detectedAuthOrSendError:err,
     excerpt:text.slice(-850)};
  });
  console.log(JSON.stringify({ok:true,code:'CURSOR_SMOKE_POSTSUBMIT_READONLY',...x},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message)}));process.exitCode=1});
