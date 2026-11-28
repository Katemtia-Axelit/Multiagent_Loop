'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const port=Number(process.argv[2]||41382);
if(![41381,41382].includes(port))throw Error('ONLY_ISOLATED_SLOTS');
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:'+port});
 try{
  const pages=await browser.pages();if(pages.length!==1)throw Error('AMBIGUOUS_CURSOR_PAGE');
  const page=pages[0];
  const initial=await page.evaluate(()=>{
   const buttons=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text'));
   if(buttons.length!==1)return {ok:false,count:buttons.length};
   return {ok:true,selected:(buttons[0].innerText||'').trim().slice(0,70),
      composer_empty:!(document.querySelector('.aislash-editor-input')?.innerText||'').trim()};
  });
  if(!initial.ok||!initial.composer_empty)throw Error('AMBIGUOUS_PICKER_OR_NONEMPTY_DRAFT');
  const clicked=await page.evaluate(()=>{
    const btn=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text'));
    if(btn.length!==1)throw Error('PICKER_NOT_UNIQUE');
    btn[0].click();
    return true;
  });
  await new Promise(r=>setTimeout(r,700));
  const menu=await page.evaluate(()=>{
   const re=/claude|sonnet|opus|haiku|grok|gpt|gemini|composer|auto|deepseek|kimi|o[134]|codex|model|openai|anthropic|thinking|fast/i;
   const blocks=[...document.querySelectorAll('[role=menu],[role=listbox],[role=option],[role=menuitem],[cmdk-item],[class*=model-picker],[class*=model-item],[data-testid*=model]')];
   const clean=s=>String(s||'').replace(/\s+/g,' ').trim().replace(/[\w.+-]+@[\w.-]+/g,'[email]').slice(0,175);
   const items=blocks.filter(el=>{
     const text=clean(el.innerText||'');
     const cl=typeof el.className==='string'?el.className:'';
     return re.test(text+' '+cl+' '+(el.getAttribute('aria-label')||''))&&text.length>0;
   }).slice(0,85).map(el=>({
      tag:el.tagName.toLowerCase(),role:el.getAttribute('role'),
      cls:(typeof el.className==='string'?el.className:'').slice(0,135),
      text:clean(el.innerText||''),
      aria:clean(el.getAttribute('aria-label')||''),
      selected:el.getAttribute('aria-selected'),checked:el.getAttribute('aria-checked'),
      disabled:el.getAttribute('aria-disabled')
   }));
   const rawTextMatches=[...document.querySelectorAll('body *')].filter(el=>el.children.length===0 && re.test(el.innerText||'') && !el.closest('.aislash-editor-input,script,style')).slice(0,100).map(el=>clean(el.innerText||''));
   return {blocks_found:blocks.length,items,leaf_model_related:[...new Set(rawTextMatches)].slice(0,100)};
  });
  await page.evaluate(()=>{
    const btn=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text'));
    if(btn.length===1)btn[0].click();
  });
  console.log(JSON.stringify({ok:true,code:'REAL_CURSOR_MODEL_OPTIONS_NO_SEND',port,current_model:initial.selected,
    clicked,menu,changed_model:false,sent_message:false},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),port}));process.exitCode=1});
