'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const token='CURSOR_FOCUSFREE_CDP_PROBE_20261009_A';
const file=path.join(__dirname,'state','cursor-focus-free','cdp-'+token+'.json');
const save=x=>{const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(x,null,2));fs.renameSync(tmp,file)};
const sleep=n=>new Promise(r=>setTimeout(r,n));
(async()=>{
 let j=JSON.parse(fs.readFileSync(file,'utf8'));
 if(j.token!==token||j.state!=='PREPARED'||j.submit_performed!==false)throw Error('NO_SAFE_SUBMIT_INTENT');
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});
 try{
  const ps=await b.pages();
  if(ps.length!==1||!ps[0].url().startsWith('vscode-file://'))throw Error('WRONG_CURSOR_INSTANCE');
  const page=ps[0];
  const pre=await page.evaluate(tok=>{
   const ed=document.querySelectorAll('.aislash-editor-input');
   const bt=document.querySelectorAll('.send-with-mode > .anysphere-icon-button[data-mode="agent"]');
   const draft=ed.length===1?(ed[0].innerText||''):'';
   return {editor_unique:ed.length===1,send_unique:bt.length===1,
     draft_has_token:draft.includes(tok),draft_chars:draft.length,
     send_disabled:bt.length===1&&(bt[0].getAttribute('aria-disabled')==='true'||
       bt[0].className.includes('disabled'))};
  },token);
  if(!pre.editor_unique||!pre.send_unique||!pre.draft_has_token||pre.send_disabled)throw Error('PRE_SUBMIT_GUARD_FAILED');
  save({...j,state:'SUBMITTING',submit_intent_at:new Date().toISOString(),
    send_selector:'send-with-mode > anysphere-icon-button [data-mode=agent]',
    submit_performed:'POSSIBLE',no_retry:true});
  await page.evaluate(()=>{
   const candidates=document.querySelectorAll('.send-with-mode > .anysphere-icon-button[data-mode="agent"]');
   if(candidates.length!==1)throw Error('SUBMIT_TARGET_CHANGED');
   candidates[0].click();
  });
  let evidence=null;
  for(let i=0;i<90;i++){
   await sleep(2000);
   const s=await page.evaluate(tok=>{
    const ed=document.querySelector('.aislash-editor-input');
    const editorEmpty=!!ed&&!(ed.innerText||'').trim();
    const all=[...document.querySelectorAll('body *')].filter(e=>e.children.length===0 &&
      !e.closest('.aislash-editor-input,script,style,nav'));
    const tokenNodes=all.filter(e=>(e.innerText||e.textContent||'').includes(tok));
    const bodyText=document.body?.innerText||'';
    return {editorEmpty,tokenOutsideComposer:tokenNodes.length>0,
      responseOk:bodyText.includes('RESULT: OK')&&editorEmpty,
      tokenNodes:tokenNodes.length};
   },token);
   evidence=s;
   if(s.editorEmpty&&s.tokenOutsideComposer&&s.responseOk)break;
  }
  const confirmed=evidence?.editorEmpty&&evidence.tokenOutsideComposer&&evidence.responseOk;
  save({...j,state:confirmed?'CONFIRMED':'AMBIGUOUS_NO_RETRY',
    observed_at:new Date().toISOString(),submit_performed:true,
    proof:confirmed?'EDITOR_EMPTY_TOKEN_VISIBLE_RESPONSE_OK':'NOT_PROVEN',no_retry:true});
  console.log(JSON.stringify({ok:confirmed,code:confirmed?'REAL_CURSOR_CDP_SUBMIT_CONFIRMED':'REAL_CURSOR_SUBMIT_UNCONFIRMED_NO_RETRY',
    token,pre,evidence,journal:file},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),token,no_retry:true}));process.exitCode=1});
