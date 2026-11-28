'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const port=Number(process.argv[2]||41381);
if(![41381,41382].includes(port))throw Error('ONLY_ISOLATED_SLOTS');
const limit=60;
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:'+port});
 try{
  const pages=await browser.pages();
  if(pages.length!==1)throw Error('AMBIGUOUS_CDP_PAGE');
  const page=pages[0];
  const result=await page.evaluate(limit=>{
   const re=/model|claude|grok|gpt.?[3456]|gemini|composer|sonnet|opus|haiku|auto|thinking|deepseek|select|切换|模型|选择/i;
   const elements=[...document.querySelectorAll('button,[role=button],[aria-label],[title],[data-testid],[class*=model],[id*=model]')];
   const candidates=elements.filter(el=>{
    const cls=typeof el.className==='string'?el.className:'';
    const attr=[el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('data-testid'),el.id,cls].filter(Boolean).join(' ').slice(0,280);
    const txt=(el.innerText||'').trim().slice(0,100);
    return re.test(attr+' '+txt)&&!(el.closest('.aislash-editor-input'));
   }).slice(0,limit).map(el=>({
    tag:el.tagName.toLowerCase(),role:el.getAttribute('role'),
    aria:(el.getAttribute('aria-label')||'').slice(0,100),
    title:(el.getAttribute('title')||'').slice(0,100),
    cls:(typeof el.className==='string'?el.className:'').slice(0,145),
    testid:(el.getAttribute('data-testid')||'').slice(0,80),
    text:(el.innerText||'').trim().slice(0,90),
    id:(el.id||'').slice(0,75),
    disabled:!!el.disabled,
   }));
   const editor=document.querySelector('.aislash-editor-input');
   let v=editor;const ancestor=[];
   for(let i=0;i<7&&v;i++,v=v.parentElement){
    const btns=[...v.querySelectorAll('button,[role=button]')].slice(0,25)
       .map(x=>({label:(x.getAttribute('aria-label')||x.getAttribute('title')||x.innerText||'').trim().slice(0,70),
         cls:(typeof x.className==='string'?x.className:'').slice(0,80)}));
    ancestor.push({depth:i,tag:v.tagName,cls:(typeof v.className==='string'?v.className:'').slice(0,135),buttons:btns});
   }
   return {page_title:document.title,
      current_mode:document.querySelector('.composer-unified-dropdown')?.getAttribute('data-mode'),
      editor_empty:editor?!(editor.innerText||'').trim():null,
      buttons_count:document.querySelectorAll('button,[role=button]').length,
      picker_candidates:candidates,
      composer_ancestor_controls:ancestor};
  },limit);
  console.log(JSON.stringify({ok:true,port,code:'READONLY_MODEL_PICKER_CANDIDATES',...result},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,port,code:String(e.message||e)}));process.exitCode=1});
