'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const pp=(await b.pages()).filter(x=>x.url().startsWith('vscode-file://'));
  if(pp.length!==1)throw Error('ISOLATED_PAGE_NOT_UNIQUE');
  const v=await pp[0].evaluate(()=>{
   const ed=document.querySelectorAll('.aislash-editor-input');
   const stop=document.querySelectorAll('[aria-label="Stop generating"],[aria-label="Stop"],[title="Stop generating"]');
   return {title:document.title,editor_count:ed.length,
     draft_empty:ed.length===1&&!(ed[0].innerText||'').trim(),
     stop_controls:stop.length,
     model:[...document.querySelectorAll('button.vscode-model-picker__trigger')].map(x=>(x.innerText||'').trim()).slice(0,3)};
  });
  console.log(JSON.stringify({ok:true,code:'ISOLATED_A_READONLY_RETIRE_PREFLIGHT',
    should_allow_graceful_close:v.draft_empty&&v.stop_controls===0&&v.title.startsWith('scratch-cursor-focusfree'),...v},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
