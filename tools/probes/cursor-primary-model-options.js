'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pp=(await browser.pages()).filter(p=>p.url().startsWith('vscode-file://'));
  if(pp.length!==1)throw Error('MULTIPLE_MAIN_WORKBENCHES');
  const p=pp[0];
  const pre=await p.evaluate(()=>{
   const buttons=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text')&&b.getBoundingClientRect().height>0);
   const allNames=buttons.map(b=>(b.innerText||'').trim());
   const editor=document.querySelectorAll('.aislash-editor-input');
   return {count:buttons.length,names:allNames,editor_count:editor.length,
     editor_empty:editor.length===1&&!(editor[0].innerText||'').trim()};
  });
  if(pre.count<1||pre.count>3||!pre.editor_empty)throw Error('UNSAFE_PRIMARY_MODEL_PICKER');
  if(new Set(pre.names).size!==1)throw Error('DISAGREEING_MODEL_BUTTONS');
  await p.evaluate(()=>{
   const arr=[...document.querySelectorAll('button')].filter(b=>b.querySelector('.vscode-model-picker__trigger-text')&&b.getBoundingClientRect().height>0);
   arr.sort((a,b)=>b.getBoundingClientRect().y-a.getBoundingClientRect().y);
   arr[0].click();
  });
  await new Promise(r=>setTimeout(r,550));
  const data=await p.evaluate(()=>{
   const menus=[...document.querySelectorAll('[role=menu]')];
   const active=menus.filter(e=>e.getAttribute('aria-label')==='Model selection' || e.querySelector('[role=menuitem]'));
   const simplify=s=>String(s||'').replace(/\s+/g,' ').trim().slice(0,120);
   const rows=active.flatMap(m=>[...m.querySelectorAll('[role=menuitem],[role=menuitemradio],[role=option],button,[data-state]')]).filter(e=>simplify(e.innerText).length>0);
   const names=[...new Set(rows.map(e=>simplify(e.innerText)).filter(s=>s&&s.length<100))];
   const fallback=active.map(m=>simplify(m.innerText).slice(0,1100));
   return {menus_count:active.length,model_options:names.slice(0,70),fallback_summary:fallback.slice(0,2),
    high_end_present:/claude|opus|sonnet|grok|gpt.?[456]|gemini|o[134]|codex/i.test(names.join(' ')+' '+fallback.join(' ')),
    picker_expanded:[...document.querySelectorAll('button.vscode-model-picker__trigger')].filter(x=>x.getAttribute('aria-expanded')==='true').length};
  });
  await p.evaluate(()=>{
   const expanded=[...document.querySelectorAll('button.vscode-model-picker__trigger')].filter(b=>b.getAttribute('aria-expanded')==='true');
   if(expanded.length===1)expanded[0].click();
   else document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  });
  console.log(JSON.stringify({ok:true,code:'MAIN_CURSOR_REAL_MODEL_MENU_READONLY',selected_model:pre.names[0],...data,
    changed_model:false,sent_request:false},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
