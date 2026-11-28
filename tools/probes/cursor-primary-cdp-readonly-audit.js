'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pages=await browser.pages();
  const all=pages.map(p=>({title:p.url().startsWith('vscode-file://')?'CURSOR_WORKBENCH':'OTHER',scheme:p.url().split(':')[0]}));
  const candidates=pages.filter(p=>p.url().startsWith('vscode-file://'));
  if(candidates.length!==1)throw Error('MAIN_WORKBENCH_NOT_UNIQUE_'+candidates.length);
  const page=candidates[0];
  const info=await page.evaluate(()=>{
    const ed=document.querySelectorAll('.aislash-editor-input');
    const el=ed[0];
    const modelButtons=[...document.querySelectorAll('button')].filter(e=>e.querySelector('.vscode-model-picker__trigger-text'));
    const modelName=modelButtons.length===1?(modelButtons[0].innerText||'').trim():null;
    const mode=document.querySelector('.composer-unified-dropdown')?.getAttribute('data-mode');
    const activeAgent=!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]');
    const newAgent=[...document.querySelectorAll('button,[role=button]')].filter(e=>
        (e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').trim()==='New Agent');
    return {title:document.title,composer_count:ed.length,composer_empty:ed.length===1&&!(el.innerText||'').trim(),
      current_model:modelName,model_button_count:modelButtons.length,mode:mode||'UNKNOWN',
      active_agent_stop_control:activeAgent,new_agent_button_count:newAgent.length,
      model_selected_is_auto:modelName==='Auto'};
  });
  console.log(JSON.stringify({ok:true,code:'PRIMARY_ORIGINAL_PROFILE_CDP_READONLY_AUDIT',port:41383,
    target_pages:all,workbench_count:candidates.length,model_menu_not_opened:true,
    message_not_sent:true,...info},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
