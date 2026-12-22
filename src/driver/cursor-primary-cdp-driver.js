'use strict';
const path=require('path'),fs=require('fs'),crypto=require('crypto'),cp=require('child_process');
const {CursorIsolatedCDPDriver}=require('./cursor-cdp-isolated-driver.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const EXPECTED_MODEL='Muse Wonder High'; // Cursor 3.27 active picker baseline; formal tasks override via model_profile
const {label,CursorModelProfileController}=require('../core/cursor-model-profile.js');
class PrimaryCursorCDPDriver extends CursorIsolatedCDPDriver{
 constructor({workspace,root,modelProfile=null}){
  super({workspace,root,port:41383,profilePath:path.join(process.env.APPDATA||'', 'Cursor')});
  this.primary=true;
  this.modelProfile=modelProfile;
  this.expectedModel=modelProfile?label(modelProfile):EXPECTED_MODEL;
 }
 async configureModelProfile(){
  if(!this.modelProfile)return null;
  return new CursorModelProfileController(this).ensure(this.modelProfile);
 }
 async configurePlanBuildModelProfile(){
  if(!this.modelProfile)return null;
  return new CursorModelProfileController(this,{scope:'plan-build'}).ensure(this.modelProfile);
 }
 osGuard(){
  const script=path.join(__dirname, './cursor-primary-cdp-cutover.ps1');
  let s;
  try{
   s=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive',
    '-ExecutionPolicy','Bypass','-File',script,'-Stage','Verify','-Workspace',this.workspace],{
      encoding:'utf8',timeout:18000,windowsHide:true});
  }catch(error){
   // execFileSync throws on the script's expected fail-closed exit codes and
   // its default error message drops the script's bounded JSON diagnostics.
   // Retain only the script's allowlisted code/counts; never forward command
   // lines, workspace paths, arbitrary stderr, or process command lines.
   const raw=Buffer.isBuffer(error?.stdout)?error.stdout.toString('utf8'):String(error?.stdout||'');
   let result=null;
   try{result=JSON.parse(raw.trim())}catch{}
   const code=/^[A-Z0-9_]{1,80}$/.test(result?.code||'')?result.code:'VERIFY_CHILD_FAILED';
   const exit=Number.isInteger(error?.status)?error.status:'UNKNOWN';
   const win=Number.isInteger(result?.win_count)?result.win_count:'UNKNOWN';
   const listeners=Number.isInteger(result?.listener_count)?result.listener_count:'UNKNOWN';
   const failure=new Error(`PRIMARY_CDP_VERIFY_FAILED:${code}:exit=${exit}:win=${win}:listeners=${listeners}`);
   failure.code='PRIMARY_CDP_VERIFY_FAILED';
   failure.diagnostic={stage:'VERIFY',code,exit_code:exit,window_count:win,listener_count:listeners};
   throw failure;
  }
  const d=JSON.parse(s.trim());
  if(d.ok!==true||d.cdp_owner_matches!==true||d.loopback_only!==true||
      d.profile_arg_matches_original!==true||d.original_settings_exists!==true)
   throw Error('ORIGINAL_PRIMARY_PROFILE_AND_CDP_NOT_VERIFIED');
  const id=d.pid+':'+d.process_started_at;
  if(!d.process_started_at)throw Error('PRIMARY_START_TIME_NOT_DETERMINED');
  if(this.boundInstance!==null&&this.boundInstance!==id)
    throw Error('ORIGINAL_CURSOR_RESTARTED_MID_TASK_NO_RETRY');
  this.boundInstance=id;this.pid=d.pid;
  return d;
 }
 // CDP dispatch never activates the OS window. Visibility is informational only:
 // do not require a minimized or background Cursor window to submit safely.
 // Always keep the process/profile/loopback CDP identity checks in osGuard().
 assertStealthWindow(){
  return this.osGuard();
 }
 async selectMode(mode){
  this.assertStealthWindow();
  return super.selectMode(mode);
 }
 async auditModel(){
  const page=await this.getPage();
  return page.evaluate(()=>{
   const buttons=[...document.querySelectorAll('button')].filter(b=>
      b.querySelector('.vscode-model-picker__trigger-text') &&
       b.closest('.composer-bar-input-buttons') &&
      b.getBoundingClientRect().height>0);
   const names=buttons.map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim());
   return {count:buttons.length,names,unique:new Set(names).size===1,
     mode:document.querySelector('.composer-unified-dropdown')?.getAttribute('data-mode')};
  });
 }
 async guardModel(){
  const m=await this.auditModel();
  if(m.count<1||m.count>3||m.unique!==true||m.names[0]!==this.expectedModel)
    throw Error('CURSORFREE_HIGH_END_MODEL_NOT_SELECTED');
  return m.names[0];
 }
 async auditPlanBuildModel(){
  const page=await this.getPage();
  return page.evaluate(()=>{
   const buttons=[...document.querySelectorAll('.plan-breadcrumb-controls button')].filter(b=>
    b.querySelector('.vscode-model-picker__trigger-text')&&b.getBoundingClientRect().width>0&&
    b.getBoundingClientRect().height>0);
   const names=buttons.map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim());
   return {count:buttons.length,names,unique:buttons.length===1};
  });
 }
 async guardPlanBuildModel(){
  const m=await this.auditPlanBuildModel();
  if(m.count!==1||m.unique!==true||m.names[0]!==this.expectedModel)
   throw Error('CURSOR_PLAN_BUILD_MODEL_NOT_SELECTED:'+JSON.stringify(m));
  return m.names[0];
 }
 async inspect(workspace){
  if(path.resolve(workspace)!==path.resolve(this.workspace))throw Error('PRIMARY_WORKSPACE_MISMATCH');
  const windowState=this.osGuard(); // window visibility is not a dispatch condition
  await this.guardModel();
  const page=await this.getPage();
  const view=await page.evaluate(()=>{
   // Monaco may keep a previous prompt's editable node in the conversation
   // above the live empty composer. The minimized window has stale off-viewport
   // geometry: do NOT rely on innerWidth/innerHeight or arbitrary first node.
   const allEditors=[...document.querySelectorAll('.aislash-editor-input')];
   const editor=allEditors.length===1?allEditors:(allEditors.length===2&&
     !!(allEditors[0].innerText||'').trim()&&!(allEditors[1].innerText||'').trim()&&
     allEditors[0].getBoundingClientRect().top<allEditors[1].getBoundingClientRect().top
       ?[allEditors[1]]:[]);
   const newAgent=[...document.querySelectorAll('a[role="button"],button,[role="button"]')].filter(e=>
      (
        (e.getAttribute('aria-label')||'').startsWith('New Agent (Ctrl+N)') ||
        ((e.getAttribute('aria-label')||'')==='Replace Agent' &&
         !!e.closest('[data-command-id="composer.createNewComposerTab"]'))
      ) &&
      e.getBoundingClientRect().width>0);
   const allDropdowns=[...document.querySelectorAll('.composer-unified-dropdown[data-mode]')];
   const dropdown=allDropdowns.length===1?allDropdowns:(allDropdowns.length===2&&editor.length===1&&
     allDropdowns[0].getBoundingClientRect().top<allDropdowns[1].getBoundingClientRect().top
       ?[allDropdowns[1]]:[]);
   const busy=!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]');
   return {
    editor_count:editor.length,
    input_empty:editor.length===1&&!(editor[0].innerText||'').trim(),
    new_agent_invokable:newAgent.length===1,
    mode_dropdown_invokable:dropdown.length===1,
    assistant_busy:busy,selected_mode:dropdown[0]?.getAttribute('data-mode')||'UNKNOWN'};
  });
  return {...view,no_focus_capability:true,workspace_matches:1,original_profile:true,
    high_end_model_verified:true,window_visibility_independent:true,
    main_minimized:windowState.main_minimized,main_is_foreground:windowState.main_is_foreground};
 }
 async newChat(){
  this.assertStealthWindow();await this.guardModel();
  const page=await this.getPage();
  const res=await page.evaluate(()=>{
   const els=[...document.querySelectorAll('a[role="button"],button,[role="button"]')].filter(e=>
      (
        (e.getAttribute('aria-label')||'').startsWith('New Agent (Ctrl+N)') ||
        ((e.getAttribute('aria-label')||'')==='Replace Agent' &&
         !!e.closest('[data-command-id="composer.createNewComposerTab"]'))
      ) &&
      e.getBoundingClientRect().width>0);
   if(els.length!==1)throw Error('PRIMARY_NEW_AGENT_BUTTON_NOT_UNIQUE');
   const all=[...document.querySelectorAll('.aislash-editor-input')];
   const editor=all.length===1?all:(all.length===2&&
     !!(all[0].innerText||'').trim()&&!(all[1].innerText||'').trim()&&
     all[0].getBoundingClientRect().top<all[1].getBoundingClientRect().top?[all[1]]:[]);
   if(editor.length!==1||(editor[0].innerText||'').trim())throw Error('EXISTING_COMPOSER_DRAFT');
   els[0].click();return true;
  });
  await wait(700);
  this.osGuard();
  // Cursor may reset Context/Reasoning/Fast when a new Agent chat opens.
  // Re-apply the exact profile and verify it before inserting any prompt.
  // Fail closed if the UI still does not match; never silently downgrade.
  if(this.modelProfile)await this.configureModelProfile();
  await this.guardModel();
  const post=await page.evaluate(()=>{
   const input=document.querySelectorAll('.aislash-editor-input');
   return input.length===1&&!(input[0].innerText||'').trim();
  });
  this.created=!!res&&!!post;
  return {created:this.created,unique:this.created};
 }
 async writePrompt(value){
  this.assertStealthWindow();await this.guardModel();
  if(typeof value!=='string'||!value.trim())throw Error('EMPTY_PROMPT');
  const page=await this.getPage();
  const ready=await page.evaluate(()=>{
   const ed=document.querySelectorAll('.aislash-editor-input');
   return {count:ed.length,empty:ed.length===1&&!(ed[0].innerText||'').trim(),
     busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]')};
  });
  if(ready.count!==1||!ready.empty||ready.busy)throw Error('COMPOSER_NOT_UNIQUELY_EMPTY');
  await page.evaluate(()=>document.querySelector('.aislash-editor-input').focus({preventScroll:true}));
  // Cursor 3.17+ uses an asynchronous Lexical editor. DOM execCommand can report
  // success before Lexical commits, flatten newlines and trigger a false mismatch.
  // CDP Input.insertText preserves multiline content without clipboard, OS focus
  // or a send action; still fail closed unless the settled editor matches exactly.
  const session=await page.target().createCDPSession();
  try{await session.send('Input.insertText',{text:value})}
  finally{await session.detach()}
  let matched=false;
  for(let attempt=0;attempt<24;attempt++){
   await wait(250);
   this.osGuard();
   const actual=await this.readPrompt();
   if(actual===value){matched=true;break}
  }
  if(!matched)throw Error('PROMPT_STABLE_EXACT_MATCH_FAILED');
  await wait(300);
  this.osGuard();
  if(await this.readPrompt()!==value)throw Error('PROMPT_CHANGED_AFTER_STABILITY');
 }
 async inspectPlanBuild({conversationId,planFile,planSha256,taskId}){
  return this.checkPlanBuild({conversationId,planFile,planSha256,taskId,click:false});
 }
 async invokePlanBuild({conversationId,planFile,planSha256,taskId}){
  return this.checkPlanBuild({conversationId,planFile,planSha256,taskId,click:true});
 }
 async checkPlanBuild({conversationId,planFile,planSha256,taskId,click}){
  const before=this.assertStealthWindow();await this.guardPlanBuildModel();
  if(typeof conversationId!=='string'||typeof planFile!=='string'||typeof planSha256!=='string'||typeof taskId!=='string')
   throw Error('BUILD_TARGET_IDENTITY_REQUIRED');
  const actualPlanSha256=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
  if(actualPlanSha256!==planSha256)throw Error('BUILD_PLAN_CHANGED_BEFORE_CLICK');
  const page=await this.getPage();
  const target={conversationId,planName:path.basename(planFile),taskId,click,expectedModel:this.expectedModel};
  const result=await page.evaluate(({conversationId,planName,taskId,click,expectedModel})=>{
   const selected=[...document.querySelectorAll('[role="tab"][aria-selected="true"][data-resource-name]')];
   const chatTabs=selected.filter(x=>x.getAttribute('data-resource-name')===conversationId);
   const planTabs=selected.filter(x=>x.getAttribute('data-resource-name')===planName);
   if(chatTabs.length!==1)throw Error('BUILD_CONVERSATION_TAB_NOT_UNIQUE');
   if(planTabs.length!==1)throw Error('BUILD_PLAN_TAB_NOT_UNIQUE');
   const cards=[...document.querySelectorAll('.composer-rendered-message')]
    .filter(x=>(x.textContent||'').includes(taskId));
   if(cards.length!==1)throw Error('BUILD_TASK_PLAN_CARD_NOT_UNIQUE');
   const modelControls=[...document.querySelectorAll('.plan-breadcrumb-controls button')].filter(x=>
    x.querySelector('.vscode-model-picker__trigger-text')&&x.getBoundingClientRect().width>0&&
    x.getBoundingClientRect().height>0);
   const modelNames=modelControls.map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim());
   if(modelControls.length!==1||modelNames[0]!==expectedModel)throw Error('BUILD_PLAN_MODEL_MISMATCH');
   const controls=[...document.querySelectorAll('button')].filter(x=>{
    const firstLine=(x.innerText||'').trim().split(/\r?\n/)[0].trim();
    return firstLine==='Build'&&x.getClientRects().length>0&&
     x.disabled!==true&&x.getAttribute('aria-disabled')!=='true';
   });
   if(controls.length!==1)throw Error('BUILD_CONTROL_NOT_UNIQUE');
   if(document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]'))
    throw Error('CURSOR_ALREADY_GENERATING_NO_RETRY');
   if(click)controls[0].click();
   return {ready:true,clicked:click,conversation_id:conversationId,plan_name:planName,task_id:taskId,
    build_control_text:(controls[0].innerText||'').trim(),build_model:modelNames[0]};
  },target);
  const after=this.osGuard();
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('BUILD_CLICK_FOCUS_STATE_CHANGED_NO_RETRY');
  if(result?.ready!==true||result.clicked!==click)throw Error(click?
   'BUILD_CLICK_NOT_CONFIRMED_NO_RETRY':'BUILD_TARGET_NOT_READY');
  return {...result,focus_state_unchanged:true,main_is_foreground:after.main_is_foreground,
   main_minimized:after.main_minimized};
 }
 async submit(e){
  this.assertStealthWindow();await this.guardModel();
  return super.submit(e);
 }
}
module.exports={PrimaryCursorCDPDriver,EXPECTED_MODEL};
