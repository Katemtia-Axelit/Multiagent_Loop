'use strict';
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const d=new PrimaryCursorCDPDriver({root:__dirname,workspace:'D:\\Axelit\\.工作\\trae\\超级自动化学习工具'});
(async()=>{
 const s=await d.inspect('D:\\Axelit\\.工作\\trae\\超级自动化学习工具');
 const p=await d.getPage();
 const ui=await p.evaluate(()=>{
  const txt=(document.body?.innerText||'');
  const controls=[...document.querySelectorAll('button,[role=button]')].filter(b=>b.getBoundingClientRect().height>0).map(b=>({aria:b.getAttribute('aria-label'),title:b.getAttribute('title')}));
  return {document_title:document.title, new_token_in_current_dom:txt.includes('LT_BOOTSTRAP_FIRST_CARD_20261021_A'), old_token_in_current_dom:txt.includes('LT_M1_5F_ART_REGISTRY_RELIABILITY_REPAIR_20261012_R'), stop_button_count:controls.filter(b=>(b.aria||b.title||'').includes('Stop')).length, question_toolbar_count:document.querySelectorAll('.composer-questionnaire-toolbar').length, visible_dom_chars:txt.length, ui_tail:txt.slice(-1000), target_chat_nodes:[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&(e.textContent||'').trim()==='Bootstrap first card guidelines').slice(0,5).map(e=>({tag:e.tagName,parent:e.parentElement?.tagName,role:e.parentElement?.getAttribute('role'),cls:String(e.parentElement?.className||'').slice(0,170)}))};
 });
 console.log(JSON.stringify({ok:true,inspect:s,ui},null,2));
})().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1}).finally(()=>d.close());