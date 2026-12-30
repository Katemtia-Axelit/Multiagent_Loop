'use strict';
// Controls the existing primary Cursor GUI over localhost CDP; never activates an OS window.
// All results must be checked against visible, exact UI states. No agent submit here.
// Model rows and each available Edit menu were read from the live Cursor picker.
const MODELS={
 'Auto':{id:'auto-mode-toggle',contexts:['Auto'],efforts:['Auto'],effortHeader:null,contextMenu:false,fastControl:false},
 'Composer 2.5':{menuName:'composer-2.5 parameters',contexts:['default'],efforts:['default'],
  contextMenu:false,effortHeader:null,fastControl:true},
 'Claude Sonnet 5.5':{menuName:'claude-sonnet-5-5 parameters',contexts:['300K','1M'],
  efforts:['Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:false},
 'Claude Opus 5.5':{menuName:'claude-opus-5-5 parameters',contexts:['300K','1M'],
  efforts:['Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:true},
 'GPT-6.3 Astra':{menuName:'gpt-6.3-astra parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'GPT-6.2 Sol':{menuName:'gpt-6.2-sol parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'Grok 4.7':{menuName:'grok-4.7 parameters',contexts:['256K','500K'],
  efforts:['Low','Medium','High','Extra High'],effortHeader:'Effort',fastControl:true},
 'Grok 4.6':{menuName:'grok-4.6 parameters',contexts:['default'],
  efforts:['Low','Medium','High','Extra High'],effortHeader:'Effort',contextMenu:false,fastControl:true},
 'Gemini 4 Neon':{menuName:'gemini-4-neon parameters',contexts:['default'],
  efforts:['Low','Medium','High'],effortHeader:'Effort',contextMenu:false,fastControl:false},
 'Gemini 4 Carbon':{menuName:'gemini-4-carbon parameters',contexts:['default'],
  efforts:['Low','Medium','High'],effortHeader:'Effort',contextMenu:false,fastControl:false},
 'Gemini 4 Hydrogen':{menuName:'gemini-4-hydrogen parameters',contexts:['default'],
  efforts:['Low','Medium','High','Extra High'],effortHeader:'Effort',contextMenu:false,fastControl:false},
 'Gemini 4 Argon':{menuName:'gemini-4-argon parameters',contexts:['default'],
  efforts:['Low','Medium','High'],effortHeader:'Effort',contextMenu:false,fastControl:false},
 'Gemini 3.8 Flash':{menuName:'gemini-3.8-flash parameters',contexts:['default'],
  efforts:['Low','Medium','High'],effortHeader:'Effort',contextMenu:false,fastControl:false},
 'Muse Wonder':{menuName:'muse-wonder-1.0 parameters',contexts:['300K','1M'],
  efforts:['Minimal','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:false},
 'Muse Spark 1.3':{menuName:'muse-spark-1.3 parameters',contexts:['300K','1M'],
  efforts:['Minimal','Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:false},
 'Claude Fable 5.2':{menuName:'claude-fable-5-2 parameters',contexts:['300K','1M'],
  efforts:['Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:true},
 'Claude Fable 5.1':{menuName:'claude-fable-5-1 parameters',contexts:['300K','1M'],
  efforts:['Low','Medium','High','Extra High','Max'],effortHeader:'Effort',fastControl:false,thinkingControl:true},
 'Claude Opus 5.6':{contexts:['picker'],efforts:['High'],contextMenu:false,effortHeader:null,
  fastControl:false,observedOnly:true},
 'Claude Sonnet 5.6':{contexts:['picker'],efforts:['Low'],contextMenu:false,effortHeader:null,
  fastControl:false,observedOnly:true},
 'GPT-6.2 Astra':{menuName:'gpt-6.2-astra parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'GPT-6.1 Sol':{menuName:'gpt-6.1-sol parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'GPT-6 Astra':{menuName:'gpt-6-astra parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 'GPT-6 Sol':{menuName:'gpt-6-sol parameters',contexts:['272K','1M'],
  efforts:['None','Low','Medium','High','Extra High','Max'],effortHeader:'Reasoning',fastControl:true},
 // Live picker: model-item-gpt-6-luna, High / 272K / Fast off.
 // Native hook identity still requires the task-scoped first-hook review.
 'GPT-6 Luna':{menuName:'gpt-6-luna parameters',contexts:['272K','1M'],
  efforts:['High'],effortHeader:'Reasoning',fastControl:true},
 'Claude Opus 5':{contexts:['1M'],efforts:['High'],contextMenu:false,effortHeader:null,
  contextInLabel:true,reasoningInLabel:true,fastControl:false,editable:false},
 // These model rows were visible in the live picker but had no Edit control.
 'Claude Fable 5':{contexts:['1M'],efforts:['High'],contextMenu:false,effortHeader:null,
  contextInLabel:true,reasoningInLabel:true,fastControl:false,editable:false},
 'Claude Sonnet 5':{contexts:['1M'],efforts:['High'],contextMenu:false,effortHeader:null,
  contextInLabel:true,reasoningInLabel:true,fastControl:false,editable:false}
};
// User-observed picker labels are discovery evidence only. They do not establish
// context options, Hook IDs, or permission to submit a model request.
const OBSERVED_PICKER_LABELS=Object.freeze({
 'GPT-6.2 Astra':'GPT-6.2 Astra Max','Claude Opus 5.6':'Claude Opus 5.6 High',
 'GPT-6.2 Sol':'GPT-6.2 Sol High','Claude Sonnet 5.6':'Claude Sonnet 5.6 Low',
 'GPT-6.1 Sol':'GPT-6.1 Sol Medium','GPT-6 Luna':'GPT-6 Luna High'
});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function checkProfile(p){
 if(!p||typeof p!=='object'||Array.isArray(p))throw Error('MODEL_PROFILE_SHAPE_INVALID');
 const m=MODELS[p.model];
 const expected=['context','fast','model','reasoning',...(m?.thinkingControl?['thinking']:[])].sort();
 if(!m||Object.keys(p).sort().join(',')!==expected.join(',')||
    !m.contexts.includes(p.context)||!m.efforts.includes(p.reasoning)||typeof p.fast!=='boolean'||
    (!m.fastControl&&p.fast)||(m.thinkingControl&&typeof p.thinking!=='boolean'))
  throw Error('MODEL_PROFILE_UNSUPPORTED');
 return p;
}
function label(p){
 checkProfile(p);
 const m=MODELS[p.model];
 if(p.model==='Auto')return 'Auto';
 if(m.observedOnly)return p.model+' '+p.reasoning;
 return p.model+(m.contextInLabel||m.contexts.length>1&&p.context!==m.contexts[0]?' '+p.context:'')+
  (m.reasoningInLabel||m.effortHeader?' '+p.reasoning:'')+(p.fast?' Fast':'');
}
class CursorModelProfileController{
 constructor(driver,{scope='composer'}={}){
  if(!['composer','plan-build'].includes(scope))throw Error('MODEL_PROFILE_SCOPE_INVALID');
  this.driver=driver;this.scope=scope;
  this.pickerSelector=scope==='plan-build'
   ?'.plan-breadcrumb-controls button:has(.vscode-model-picker__trigger-text)'
   :'.composer-bar-input-buttons button:has(.vscode-model-picker__trigger-text)';
  this.pickerContainer=scope==='plan-build'?'.plan-breadcrumb-controls':'.composer-bar-input-buttons';
 }
 async state(){
  const p=await this.driver.getPage();
  return p.evaluate(({pickerContainer})=>({
   model:[...document.querySelectorAll(`${pickerContainer} button`)].filter(x=>x.querySelector('.vscode-model-picker__trigger-text')&&
    x.getBoundingClientRect().width>0&&x.getBoundingClientRect().height>0)
    .map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim()),
   editors:[...document.querySelectorAll('.aislash-editor-input')].map(x=>(x.innerText||'').trim()),
   busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]')
  }),{pickerContainer:this.pickerContainer});
 }
 async safe(){
  this.driver.osGuard();
  const s=await this.state();
  if(s.model.length!==1||s.editors.length!==1||s.editors[0]!==''||s.busy)
   throw Error('MODEL_PROFILE_TARGET_NOT_SAFE:'+JSON.stringify(s));
  return s;
 }
 async clickUniqueVisible(selector,errorCode){
  const p=await this.driver.getPage();
  await p.evaluate(({selector,errorCode})=>{
   const controls=[...document.querySelectorAll(selector)].filter(x=>
    x.getBoundingClientRect().width>0&&x.getBoundingClientRect().height>0);
   if(controls.length!==1)throw Error(errorCode+':'+controls.length);
   controls[0].click();
  },{selector,errorCode});
 }
 async menu(){
  const p=await this.driver.getPage();
  const isVisible=selector=>p.$eval(selector,e=>!!e.getBoundingClientRect().width).catch(()=>false);
  const isRow=()=>p.evaluate(()=>[...document.querySelectorAll('li[data-testid^="model-item-"]')].some(r=>r.getBoundingClientRect().width>0));
  // Cursor 3.27 can leave the model picker inside its MAX MODE upsell
  // confirmation dialog. Escape does not dismiss this nested dialog; use its
  // explicit Go back control to return to the actual model list.
  if(await isVisible('.vscode-model-picker__max-confirm-back')){
   await this.clickUniqueVisible('.vscode-model-picker__max-confirm-back','MODEL_MAX_CONFIRM_BACK_NOT_UNIQUE');
   await wait(180);
  }
  if(await isRow())return;
  const triggers=await p.evaluate(({pickerContainer})=>[...document.querySelectorAll(`${pickerContainer} button`)]
   .filter(x=>x.querySelector('.vscode-model-picker__trigger-text')&&x.getBoundingClientRect().width>0).length,
   {pickerContainer:this.pickerContainer});
  if(triggers!==1)throw Error('MODEL_PROFILE_PICKER_TRIGGER_NOT_UNIQUE:'+triggers);
  await this.clickUniqueVisible(this.pickerSelector,'MODEL_PROFILE_PICKER_TRIGGER_NOT_UNIQUE');
  await wait(280);
  if(await isVisible('.vscode-model-picker__max-confirm-back')){
   await this.clickUniqueVisible('.vscode-model-picker__max-confirm-back','MODEL_MAX_CONFIRM_BACK_NOT_UNIQUE');
   await wait(180);
  }
  if(!await isRow())throw Error('MODEL_MENU_UNAVAILABLE');
 }
 // Open only the Edit control of an exact, unique model row. Never select the row.
 async openModelParameters(model){
  const p=await this.driver.getPage();
  await this.menu();
  const result=await p.evaluate(model=>{
   const rows=[...document.querySelectorAll('li[data-testid^="model-item-"]')]
    .filter(row=>row.getBoundingClientRect().width>0)
    .filter(row=>{const text=(row.innerText||'').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim();
     return text===model||text.startsWith(model+' ')});
   if(rows.length!==1)throw Error('TARGET_MODEL_ROW_NOT_UNIQUE:'+rows.length);
   const row=rows[0],edit=[...row.querySelectorAll('button')].filter(x=>x.innerText.trim()==='Edit');
   if(edit.length>1)throw Error('MODEL_EDIT_NOT_UNIQUE');
   const id=row.getAttribute?.('data-testid')||null;
   if(edit.length===1)edit[0].click();
   return {row_test_id:id,editable:edit.length===1};
  },model);
  await wait(300);
  return result;
 }
 // Operator-invoked after the execution slot is released. Opening Edit exposes
 // parameter metadata only; no model, effort, context, or Fast control is changed.
 async inspectObservedModel(model){
  if(!Object.hasOwn(OBSERVED_PICKER_LABELS,model))throw Error('MODEL_DISCOVERY_TARGET_UNSUPPORTED');
  await this.safe();
  const p=await this.driver.getPage();
  const open=await p.evaluate(()=>[...document.querySelectorAll('li[data-testid^="model-item-"]')]
   .some(x=>x.getBoundingClientRect().width>0));
  if(open)throw Error('MODEL_DISCOVERY_MENU_ALREADY_OPEN');
  try{
   const row=await this.openModelParameters(model);
   if(!row.editable)return {model,observed_label:OBSERVED_PICKER_LABELS[model],...row,parameters:null};
   const parameters=await p.evaluate(()=>{
    const menus=[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0)
     .filter(x=>/parameters$/i.test(x.getAttribute('aria-label')||''));
    if(menus.length!==1)throw Error('MODEL_PARAMETER_MENU_NOT_UNIQUE:'+menus.length);
    const menu=menus[0],allowed=/^(?:\d+K|\d+M|None|Minimal|Low|Medium|High|Extra High|Max|Fast|Thinking)$/;
    const items=[...menu.querySelectorAll('li[role="menuitem"],li[role="menuitemcheckbox"]')]
     .map(x=>({label:x.innerText.trim(),role:x.getAttribute('role'),
      checked:x.getAttribute('aria-checked'),selected:!!x.querySelector('.ui-model-picker__param-check')}))
     .filter(x=>allowed.test(x.label));
    return {menu_label:menu.getAttribute('aria-label'),items};
   });
   return {model,observed_label:OBSERVED_PICKER_LABELS[model],...row,parameters};
  }finally{await this.close()}
 }
 async edit(profile){
  checkProfile(profile);
  if(MODELS[profile.model].editable===false)throw Error('MODEL_HAS_NO_EDIT_CONTROLS');
  let last;
  for(let attempt=0;attempt<3;attempt++){
   await this.close();await wait(160);
   try{
    const row=await this.openModelParameters(profile.model);
    if(!row.editable)throw Error('MODEL_EDIT_NOT_UNIQUE');
    return await this.readMenu(profile);
   }catch(e){last=e;await this.close();}
  }
  throw Error('MODEL_EDIT_RETRIES_EXHAUSTED:'+String(last?.message||last));
 }
 async readMenu(profile){
  const p=await this.driver.getPage();
  return p.evaluate(menuName=>{
   const ms=[...document.querySelectorAll('[role="menu"]')].filter(x=>
    x.getBoundingClientRect().width>0&&
    (x.getAttribute('aria-label')===menuName||(x.innerText||'').includes(menuName)));
   const m=ms.at(-1);
   if(!m)throw Error('MODEL_PARAMETER_MENU_NOT_VISIBLE');
   const selected=[...m.querySelectorAll('li[role="menuitem"]')].filter(x=>x.querySelector('.ui-model-picker__param-check')).map(x=>x.innerText.trim());
   const checkboxes={};
   for(const row of m.querySelectorAll('li[role="menuitemcheckbox"]')){
    const name=row.innerText.trim();
    if(Object.hasOwn(checkboxes,name))throw Error('MODEL_CHECKBOX_NOT_UNIQUE:'+name);
    checkboxes[name]=row.getAttribute('aria-checked')||'false';
   }
   return {selected,checkboxes,hasContext:!!m.innerText.includes('Context')};
  },MODELS[profile.model].menuName);
 }
 async close(){
  const p=await this.driver.getPage();
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
 }
 async setParameter(profile,parameter,wanted){
  const p=await this.driver.getPage(),menu=await this.edit(profile);
  const model=MODELS[profile.model];
  if(parameter==='context'&&model.contextMenu===false||parameter==='reasoning'&&!model.effortHeader||
     parameter==='fast'&&!model.fastControl||parameter==='thinking'&&!model.thinkingControl){await this.close();return;}
  const checkbox=parameter==='fast'?'Fast':parameter==='thinking'?'Thinking':null;
  const actual=checkbox?menu.checkboxes[checkbox]==='true':menu.selected.includes(wanted);
  const desired=checkbox?profile[parameter]:true;
  if(actual!==desired){
   await p.evaluate(({menuName,parameter,wanted,checkbox})=>{
    const ms=[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0&&
     (x.getAttribute('aria-label')===menuName||(x.innerText||'').includes(menuName)));
    const m=ms.at(-1);if(!m)throw Error('PARAM_MENU_GONE');
    const rows=[...m.querySelectorAll(checkbox?'li[role="menuitemcheckbox"]':'li[role="menuitem"]')]
      .filter(x=>x.innerText.trim()===(checkbox||wanted));
    if(rows.length!==1)throw Error('PARAM_TARGET_NOT_UNIQUE');
    rows[0].click();
   },{menuName:model.menuName,parameter,wanted,checkbox});
   await wait(260);
   const maxModeGate=await p.$eval('.vscode-model-picker__max-confirm-back',e=>!!e.getBoundingClientRect().width).catch(()=>false);
   if(maxModeGate){
    await this.clickUniqueVisible('.vscode-model-picker__max-confirm-back','MODEL_MAX_CONFIRM_BACK_NOT_UNIQUE');
    await wait(160);
    throw Error('MODEL_PROFILE_MAX_MODE_REQUIRED');
   }
  }
  await this.close();
 }
 async verifyObserved(profile){
  const state=await this.state();
  if(state.model.length!==1||state.model[0]!==label(profile))throw Error('MODEL_PROFILE_ACTIVE_LABEL_MISMATCH');
  try{
   const row=await this.openModelParameters(profile.model);
   if(!row.editable)throw Error('MODEL_OBSERVED_PARAMETERS_UNAVAILABLE');
   const page=await this.driver.getPage();
   const data=await page.evaluate(()=>{
    const menus=[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0&&
      /parameters$/i.test(x.getAttribute('aria-label')||''));
    if(menus.length!==1)throw Error('MODEL_PARAMETER_MENU_NOT_UNIQUE');
    const menu=menus[0];
    const selected=[...menu.querySelectorAll('li[role="menuitem"]')]
     .filter(x=>x.querySelector('.ui-model-picker__param-check')).map(x=>x.innerText.trim());
    const fast=[...menu.querySelectorAll('li[role="menuitemcheckbox"]')].filter(x=>x.innerText.trim()==='Fast');
    return {selected,fast_count:fast.length,fast_checked:fast.some(x=>x.getAttribute('aria-checked')==='true')};
   });
   const contexts=data.selected.filter(x=>/^\d+[KM]$/i.test(x));
   if(contexts.length!==1||!data.selected.includes(profile.reasoning)||data.fast_count>1||data.fast_checked||profile.fast)
    throw Error('MODEL_OBSERVED_PARAMETER_MISMATCH');
   return {label:state.model[0],context:'picker',observed_context:contexts[0],reasoning:profile.reasoning,
    fast:false,verified:true,fast_evidence:data.fast_count?'FAST_UNCHECKED':'NO_FAST_CONTROL_IN_MENU'};
  }finally{await this.close()}
 }
 async verify(profile){
  const model=MODELS[profile.model];
  if(model.observedOnly)return this.verifyObserved(profile);
  if(model.editable===false){
   const fixed=await this.state();
   if(fixed.model.length!==1||fixed.model[0]!==label(profile))throw Error('MODEL_PROFILE_ACTIVE_LABEL_MISMATCH:'+JSON.stringify(fixed.model));
   return {label:fixed.model[0],context:profile.context,reasoning:profile.reasoning,fast:false,verified:true,
    evidence:'FIXED_PROFILE_VISIBLE_LABEL'};
  }
  await this.edit(profile);
  const m=await this.readMenu(profile);
  await this.close();
  const c=model.contextMenu===false?[profile.context]:m.selected.filter(x=>model.contexts.includes(x));
  const e=model.effortHeader===null?[profile.reasoning]:m.selected.filter(x=>model.efforts.includes(x));
  if(c.length!==1||c[0]!==profile.context||e.length!==1||e[0]!==profile.reasoning||
     model.fastControl&&!Object.hasOwn(m.checkboxes,'Fast')||
     model.thinkingControl&&!Object.hasOwn(m.checkboxes,'Thinking')||
     (model.fastControl&&(m.checkboxes.Fast==='true')!==profile.fast)||
     (model.thinkingControl&&(m.checkboxes.Thinking==='true')!==profile.thinking))
    throw Error('MODEL_PROFILE_PARAMETER_VERIFY_FAILED:'+JSON.stringify(m));
  const s=await this.state();
  if(s.model.length!==1||s.model[0]!==label(profile))throw Error('MODEL_PROFILE_ACTIVE_LABEL_MISMATCH:'+JSON.stringify(s.model));
  return {label:s.model[0],context:c[0],reasoning:e[0],fast:profile.fast,
   ...(model.thinkingControl?{thinking:profile.thinking}:{}),verified:true};
 }
 async ensure(profile){
  checkProfile(profile);
  const initial=await this.safe();
  // In Cursor 3.27 the picker can fail to expose rows when the desired
  // model is already active. Its complete visible label encodes the model,
  // non-default context, reasoning effort and Fast flag. Avoid touching
  // the picker if the exact requested profile is already selected.
  // This is label verification, not an assertion about a hidden menu.
  if(MODELS[profile.model].observedOnly&&initial.model[0]===label(profile))return this.verify(profile);
  if(initial.model[0]===label(profile)&&!MODELS[profile.model].thinkingControl&&!MODELS[profile.model].observedOnly)
   return {label:initial.model[0],context:profile.context,
    reasoning:profile.reasoning,fast:profile.fast,verified:true,
    evidence:this.scope==='plan-build'?'EXACT_ACTIVE_PLAN_BUILD_LABEL':'EXACT_ACTIVE_COMPOSER_LABEL'};
  if(profile.model==='Auto'){
   await this.close();await this.menu();
   const p=await this.driver.getPage();
   const checked=await p.evaluate(()=>document.querySelector('li[data-testid="auto-mode-toggle"]')?.getAttribute('aria-checked'));
   if(checked!=='true'&&checked!=='false')throw Error('AUTO_TOGGLE_NOT_VERIFIABLE');
   if(checked==='false')await this.clickUniqueVisible('li[data-testid="auto-mode-toggle"]','AUTO_TOGGLE_NOT_UNIQUE');
   await this.close();
   const state=await this.safe();
   if(state.model[0]!=='Auto')throw Error('AUTO_MODE_NOT_CONFIRMED');
   return {label:'Auto',context:'Auto',reasoning:'Auto',fast:false,verified:true,evidence:'NATIVE_AUTO_TOGGLE_CONFIRMED'};
  }
  // Never inherit an open model popover from another CDP inspection.
  await this.close();
  const model=MODELS[profile.model];
  if(model.editable!==false&&!model.observedOnly){
   await this.setParameter(profile,'context',profile.context);
   await this.setParameter(profile,'reasoning',profile.reasoning);
   if(model.fastControl)await this.setParameter(profile,'fast',profile.fast);
   if(model.thinkingControl)await this.setParameter(profile,'thinking',profile.thinking);
  }
  // Select the desired model *after* editing its settings.
  await this.menu();
  const p=await this.driver.getPage();
  await p.evaluate(model=>{
   const rows=[...document.querySelectorAll('li[data-testid^="model-item-"]')]
    .filter(row=>row.getBoundingClientRect().width>0)
    .filter(row=>{const text=(row.innerText||'').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim();
     return text===model||text.startsWith(model+' ')});
   if(rows.length!==1)throw Error('TARGET_MODEL_ROW_NOT_UNIQUE:'+rows.length);
   const row=rows[0];
   row.click();
  },profile.model);
  await wait(350);
  await this.safe();
  return this.verify(profile);
 }
}
module.exports={MODELS,OBSERVED_PICKER_LABELS,checkProfile,label,CursorModelProfileController};
