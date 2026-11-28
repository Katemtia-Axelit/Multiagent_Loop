'use strict';
const fs=require('fs');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const p=fs.readFileSync(__dirname+'/dispatch-prompts/LT_M02_S02_G01_W03_20261024.md','utf8').trim();
 const norm=s=>String(s||'').replace(/\s+/g,'');
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pages=(await b.pages()).filter(x=>x.url().startsWith('vscode-file://'));
  if(pages.length!==1)throw Error('AMBIGUOUS_CURSOR_PAGE');
  const page=pages[0],before=await page.evaluate(()=>{
   const ed=[...document.querySelectorAll('.aislash-editor-input')];
   const busy=!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]');
   return {count:ed.length,content:ed[0]?.innerText||'',busy};
  });
  if(before.count!==1||before.busy||norm(before.content)!==norm(p))throw Error('DRAFT_NOT_EXACTLY_SUPERSEDED_W03');
  await page.evaluate(()=>document.querySelector('.aislash-editor-input').focus({preventScroll:true}));
  await page.keyboard.down('Control');
  await page.keyboard.press('A');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  const res={method:'CDP_LEXICAL_CTRL_A_BACKSPACE'};
  await sleep(1300);
  const after=await page.evaluate(()=>{const e=document.querySelector('.aislash-editor-input');return {chars:(e.innerText||'').length,empty:!(e.innerText||'').trim(),busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]')}});
  console.log(JSON.stringify({ok:after.empty,reason:after.empty?'SUPERSEDED_DRAFT_CLEARED':'CLEAR_NOT_STABLE',before_length:before.content.length,...res,after,no_send:true},null,2));
  if(!after.empty)process.exitCode=1;
 }finally{b.disconnect()}
})().catch(e=>{console.error(JSON.stringify({ok:false,reason:e.message,no_send:true}));process.exitCode=1});
