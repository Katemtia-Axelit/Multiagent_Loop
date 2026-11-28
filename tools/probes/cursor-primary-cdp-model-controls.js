'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pages=(await browser.pages()).filter(p=>p.url().startsWith('vscode-file://'));
  if(pages.length!==1)throw Error('AMBIGUOUS_PRIMARY');
  const report=await pages[0].evaluate(()=>{
   const normalize=s=>String(s||'').replace(/\s+/g,' ').trim().slice(0,180);
   const modelButtons=[...document.querySelectorAll('button')].filter(e=>e.querySelector('.vscode-model-picker__trigger-text'));
   return {buttons:modelButtons.map((b,i)=>{
    const r=b.getBoundingClientRect();
    const trigger=b.querySelector('.vscode-model-picker__trigger-text');
    return {index:i,text:normalize(b.innerText),trigger_text:normalize(trigger?.innerText),outer_html:b.outerHTML.slice(0,1050),
      visible:!!(r.width&&r.height),rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)},
      ancestry:[b.parentElement,b.parentElement?.parentElement,b.parentElement?.parentElement?.parentElement]
       .map(x=>({tag:x?.tagName,cls:(typeof x?.className==='string'?x.className:'').slice(0,105)}))}
   }),
   editorCount:document.querySelectorAll('.aislash-editor-input').length,
   modeButtons:[...document.querySelectorAll('.composer-unified-dropdown')].map(x=>x.getAttribute('data-mode')),
   title:document.title
   };
  });
  console.log(JSON.stringify({ok:true,...report},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
