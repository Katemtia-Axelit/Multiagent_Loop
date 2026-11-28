'use strict';
// Controls the existing primary Cursor GUI over localhost CDP; never activates an OS window.
// All results must be checked against visible, exact UI states. No agent submit here.
// Model rows and parameter menus independently inspected on Cursor 3.27.12.
 // Keep historical Astra parsing for old task manifests, but it is NOT in the live picker.
const MODELS={
 'Auto':{id:'auto-mode-toggle',contexts:['Auto'],efforts:['Auto'],effortHeader:null,fastControl:false,contextMenu:false},
 'GPT-6 Astra':{id:'model-item-gpt-6-astra',contexts:['272K','1M'],efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true,legacy:true},
 'GPT-5.6 Sol':{id:'model-item-gpt-5.6-sol',contexts:['272K','1M'],efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'Grok 4.7':{id:'model-item-grok-4.7',contexts:['256K','500K'],efforts:['Low','Medium','High','Extra High'],effortHeader:'Effort',fastControl:true},
 'Claude Opus 5.5':{id:'model-item-claude-opus-5-5',contexts:['300K','1M'],efforts:['Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:true},
 'Gemini 4 Argon':{id:'model-item-gemini-4-argon',contexts:['200K'],efforts:['Low','Medium','High'],effortHeader:'Effort',fastControl:false,contextMenu:false},
 'Muse Wonder':{id:'model-item-muse-wonder-1.0',contexts:['300K','1M'],efforts:['Minimal','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:false}
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function checkProfile(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).sort().join(',')!=='context,fast,model,reasoning')
  throw Error('MODEL_PROFILE_SHAPE_INVALID');
 const m=MODELS[p.model];
 if(!m||!m.contexts.includes(p.context)||!m.efforts.includes(p.reasoning)||typeof p.fast!=='boolean'||(!m.fastControl&&p.fast))
  throw Error('MODEL_PROFILE_UNSUPPORTED');
 return p;
}
function label(p){
 checkProfile(p);
 const m=MODELS[p.model];
 return p.model==='Auto'?'Auto':p.model+(p.context===m.contexts[0]?'':' '+p.context)+' '+p.reasoning+(p.fast?' Fast':'');
}
class CursorModelProfileController{
 constructor(driver){this.driver=driver;}
 async state(){
  const p=await this.driver.getPage();
  return p.evaluate(()=>({
   model:[...document.querySelectorAll('button')].filter(x=>x.querySelector('.vscode-model-picker__trigger-text')&&x.closest('.composer-bar-input-buttons')).map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim()),
   editors:[...document.querySelectorAll('.aislash-editor-input')].map(x=>(x.innerText||'').trim()),
   busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]')
  }));
 }
 async safe(){
  this.driver.osGuard();
  const s=await this.state();
  if(s.model.length!==1||s.editors.length!==1||s.editors[0]!==''||s.busy)
   throw Error('MODEL_PROFILE_COMPOSER_NOT_SAFE:'+JSON.stringify(s));
  return s;
 }
 async menu(){
  const p=await this.driver.getPage();
  const isVisible=selector=>p.$eval(selector,e=>!!e.getBoundingClientRect().width).catch(()=>false);
  const isRow=()=>p.evaluate(()=>[...document.querySelectorAll('li[data-testid^="model-item-"]')].some(r=>r.getBoundingClientRect().width>0));
  // Cursor 3.27 can leave the model picker inside its MAX MODE upsell
  // confirmation dialog. Escape does not dismiss this nested dialog; use its
  // explicit Go back control to return to the actual model list.
  if(await isVisible('.vscode-model-picker__max-confirm-back')){
   await p.click('.vscode-model-picker__max-confirm-back',{timeout:3000});
   await wait(180);
  }
  if(await isRow())return;
  const triggers=await p.evaluate(()=>[...document.querySelectorAll('.composer-bar-input-buttons button')]
   .filter(x=>x.querySelector('.vscode-model-picker__trigger-text')&&x.getBoundingClientRect().width>0).length);
  if(triggers!==1)throw Error('MODEL_PICKER_TRIGGER_NOT_UNIQUE:'+triggers);
  await p.click('.composer-bar-input-buttons button:has(.vscode-model-picker__trigger-text)',{timeout:3000});
  await wait(280);
  if(await isVisible('.vscode-model-picker__max-confirm-back')){
   await p.click('.vscode-model-picker__max-confirm-back',{timeout:3000});
   await wait(180);
  }
  if(!await isRow())throw Error('MODEL_MENU_UNAVAILABLE');
 }
 async edit(profile){
  checkProfile(profile);
  const p=await this.driver.getPage();
  let last;
  for(let attempt=0;attempt<3;attempt++){
   // Cursor may destroy nested popovers between consecutive clicks.
   await this.close();await wait(160);
   try{
    await this.menu();
    await p.evaluate(id=>{
     const row=document.querySelector('li[data-testid="'+id+'"]');
     if(!row||row.getBoundingClientRect().width===0)throw Error('TARGET_MODEL_ROW_ABSENT');
     const edit=[...row.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Edit');
     if(edit.length!==1)throw Error('MODEL_EDIT_NOT_UNIQUE');
     edit[0].click();
    },MODELS[profile.model].id);
    await wait(300);
    return await this.readMenu(profile);
   }catch(e){last=e;await this.close();}
  }
  throw Error('MODEL_EDIT_RETRIES_EXHAUSTED:'+String(last?.message||last));
 }
 async readMenu(profile){
  const p=await this.driver.getPage();
  return p.evaluate(h=>{
   const ms=[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0&&x.innerText.includes(h));
   const m=ms.at(-1);
   if(!m)throw Error('MODEL_PARAMETER_MENU_NOT_VISIBLE');
   const selected=[...m.querySelectorAll('li[role="menuitem"]')].filter(x=>x.querySelector('.ui-model-picker__param-check')).map(x=>x.innerText.trim());
   const fast=[...m.querySelectorAll('li[role="menuitemcheckbox"]')].filter(x=>x.innerText.trim()==='Fast');
   if(fast.length>1)throw Error('FAST_CHECKBOX_NOT_UNIQUE');
   return {selected,fast:fast[0]?.getAttribute('aria-checked')||'false',hasContext:!!m.innerText.includes('Context')};
  },MODELS[profile.model].effortHeader);
 }
 async close(){
  const p=await this.driver.getPage();
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
 }
 async setParameter(profile,parameter,wanted){
  const p=await this.driver.getPage(),menu=await this.edit(profile);
  if(parameter==='context'&&MODELS[profile.model].contextMenu===false){await this.close();return;}
  if(parameter==='fast'&&!MODELS[profile.model].fastControl){await this.close();return;}
  const actual=parameter==='fast'?menu.fast==='true':menu.selected.includes(wanted);
  if(actual!== (parameter==='fast'?wanted:true)){
   await p.evaluate(({h,parameter,wanted})=>{
    const ms=[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0&&x.innerText.includes(h));
    const m=ms.at(-1);if(!m)throw Error('PARAM_MENU_GONE');
    const rows=[...m.querySelectorAll(parameter==='fast'?'li[role="menuitemcheckbox"]':'li[role="menuitem"]')]
      .filter(x=>x.innerText.trim()===(parameter==='fast'?'Fast':wanted));
    if(rows.length!==1)throw Error('PARAM_TARGET_NOT_UNIQUE');
    rows[0].click();
   },{h:MODELS[profile.model].effortHeader,parameter,wanted});
   await wait(260);
   const maxModeGate=await p.$eval('.vscode-model-picker__max-confirm-back',e=>!!e.getBoundingClientRect().width).catch(()=>false);
   if(maxModeGate){
    await p.click('.vscode-model-picker__max-confirm-back',{timeout:3000});
    await wait(160);
    throw Error('MODEL_PROFILE_MAX_MODE_REQUIRED');
   }
  }
  await this.close();
 }
 async verify(profile){
  await this.edit(profile);
  const m=await this.readMenu(profile);
  await this.close();
  const c=MODELS[profile.model].contextMenu===false?[profile.context]:m.selected.filter(x=>MODELS[profile.model].contexts.includes(x));
  const e=m.selected.filter(x=>MODELS[profile.model].efforts.includes(x));
  if(c.length!==1||c[0]!==profile.context||e.length!==1||e[0]!==profile.reasoning||(m.fast==='true')!==profile.fast)
    throw Error('MODEL_PROFILE_PARAMETER_VERIFY_FAILED:'+JSON.stringify(m));
  const s=await this.state();
  if(s.model.length!==1||s.model[0]!==label(profile))throw Error('MODEL_PROFILE_ACTIVE_LABEL_MISMATCH:'+JSON.stringify(s.model));
  return {label:s.model[0],context:c[0],reasoning:e[0],fast:profile.fast,verified:true};
 }
 async ensure(profile){
  checkProfile(profile);
  const initial=await this.safe();
  // In Cursor 3.27 the picker can fail to expose rows when the desired
  // model is already active. Its complete visible label encodes the model,
  // non-default context, reasoning effort and Fast flag. Avoid touching
  // the picker if the exact requested profile is already selected.
  // This is label verification, not an assertion about a hidden menu.
  if(initial.model[0]===label(profile))
   return {label:initial.model[0],context:profile.context,
    reasoning:profile.reasoning,fast:profile.fast,verified:true,
    evidence:'EXACT_ACTIVE_COMPOSER_LABEL'};
  if(profile.model==='Auto'){
   await this.close();await this.menu();
   const p=await this.driver.getPage();
   const checked=await p.evaluate(()=>document.querySelector('li[data-testid="auto-mode-toggle"]')?.getAttribute('aria-checked'));
   if(checked!=='true'&&checked!=='false')throw Error('AUTO_TOGGLE_NOT_VERIFIABLE');
   if(checked==='false')await p.click('li[data-testid="auto-mode-toggle"]',{timeout:3000});
   await this.close();
   const state=await this.safe();
   if(state.model[0]!=='Auto')throw Error('AUTO_MODE_NOT_CONFIRMED');
   return {label:'Auto',context:'Auto',reasoning:'Auto',fast:false,verified:true,evidence:'NATIVE_AUTO_TOGGLE_CONFIRMED'};
  }
  // Never inherit an open model popover from another CDP inspection.
  await this.close();
  await this.setParameter(profile,'context',profile.context);
  await this.setParameter(profile,'reasoning',profile.reasoning);
  if(MODELS[profile.model].fastControl)await this.setParameter(profile,'fast',profile.fast);
  // Select the desired model *after* editing its settings.
  await this.menu();
  const p=await this.driver.getPage();
  await p.evaluate(id=>{
   const row=document.querySelector('li[data-testid="'+id+'"]');
   if(!row||row.getBoundingClientRect().width===0)throw Error('TARGET_MODEL_NOT_VISIBLE');
   row.click();
  },MODELS[profile.model].id);
  await wait(350);
  await this.safe();
  return this.verify(profile);
 }
}
module.exports={MODELS,checkProfile,label,CursorModelProfileController};
