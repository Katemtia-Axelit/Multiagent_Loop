'use strict';
const fs=require('fs'),crypto=require('crypto');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const token='CURSOR_PRIMARY_CURSORFREE_CDP_SMOKE_20261009_L';
const journal=JSON.parse(fs.readFileSync(__dirname+'/state/cursor-focus-free/'+token+'.json','utf8'));
(async()=>{
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const ps=(await b.pages()).filter(p=>p.url().startsWith('vscode-file://'));
  if(ps.length!==1)throw Error('WORKBENCH_NOT_UNIQUE');
  const d=await ps[0].evaluate(token=>{
   const modelNames=[...document.querySelectorAll('button.vscode-model-picker__trigger')].map(x=>(x.innerText||'').trim());
   const body=document.body?.innerText||'';
   const modes=[...document.querySelectorAll('.composer-unified-dropdown')].map(x=>x.getAttribute('data-mode'));
   return {model_names:modelNames,title:document.title,
      chat_token_visible_in_current_gui:body.includes(token),
      result_line_visible_in_current_gui:body.includes('RESULT: OK'),
      mode_names:modes,
      is_chat_input_empty:!(document.querySelector('.aislash-editor-input')?.innerText||'').trim()};
  },token);
  const md=fs.readFileSync(journal.evidence.handoff_path,'utf8');
  const digest=crypto.createHash('sha256').update(md).digest('hex');
  const tests={journal_confirmed:journal.state==='CONFIRMED',
    actual_handoff_sha_matches:digest===journal.evidence.handoff_sha256,
    history_uses_primary_project:journal.evidence.handoff_path.includes('超级自动化学习工具'),
    token_in_handoff:md.includes(token),
    response_line_in_handoff:md.includes('RESULT: OK'),
    model_selected_on_original_gui:d.model_names.length>=1&&
       d.model_names.every(x=>x==='Claude Opus 5.5 Medium')};
  console.log(JSON.stringify({ok:Object.values(tests).every(Boolean),code:'ORIGINAL_PRIMARY_CHAT_AND_HANDOFF_READONLY_PROOF',
   tests,gui:d,no_new_message_sent:true},null,2));
 }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1});
