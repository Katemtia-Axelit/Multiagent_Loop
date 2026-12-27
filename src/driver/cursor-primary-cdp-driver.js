'use strict';
const path=require('path'),fs=require('fs'),crypto=require('crypto'),cp=require('child_process');
const {CursorIsolatedCDPDriver,cdpConnectionOptions,selectTargetPage}=require('./cursor-cdp-isolated-driver.js');
const {findPuppeteer}=require('../transport/focus-free-transport.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const EXPECTED_MODEL='Muse Wonder High'; // Cursor 3.27 active picker baseline; formal tasks override via model_profile
const {label,CursorModelProfileController}=require('../core/cursor-model-profile.js');
const firstHook=require('../core/first-hook-profile.js');
const {DATA_ROOT,TRACE_ROOT}=require('../core/paths.js');
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function requireExactPlanIdentity(planFile,planSha256,taskId,conversationId,taskToken,planToken){
 if(typeof conversationId!=='string'||!UUID.test(conversationId)||
    typeof planFile!=='string'||!planFile.endsWith('.plan.md')||
    typeof planSha256!=='string'||!/^[A-Fa-f0-9]{64}$/.test(planSha256)||
    typeof taskId!=='string'||!/^[A-Z0-9][A-Z0-9_-]{7,110}$/.test(taskId)||
    typeof taskToken!=='string'||!/^[A-Z0-9_]{12,110}$/.test(taskToken)||
    typeof planToken!=='string'||!/^[A-Z0-9_]{12,110}$/.test(planToken)||
    taskToken===planToken||taskToken.replace(/_/g,'-')!==taskId)
  throw Error('BUILD_TARGET_IDENTITY_REQUIRED');
 const planName=path.basename(planFile);
 const text=fs.readFileSync(planFile,'utf8');
 const fields=name=>[...text.matchAll(new RegExp('^'+name+': ([A-Z0-9_-]+)\\r?$','gm'))].map(x=>x[1]);
 const ids=fields('TASK_ID'),tasks=fields('TASK_TOKEN'),plans=fields('PLAN_TOKEN');
 const lastLine=text.trimEnd().split(/\r?\n/).at(-1)||'';
 if(ids.length!==1||![taskId,taskToken].includes(ids[0])||
    tasks.length!==1||tasks[0]!==taskToken||plans.length!==1||plans[0]!==planToken||
    lastLine!=='PLAN_TOKEN: '+planToken)
  throw Error('BUILD_PLAN_TASK_IDENTITY_MISMATCH');
 const actualPlanSha256=crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
 if(actualPlanSha256!==planSha256.toUpperCase())throw Error('BUILD_PLAN_CHANGED_BEFORE_CLICK');
 return {planName,planSha256:actualPlanSha256,planToken};
}
function activationSurfaceFor(x,nativeBuild){
 if(x===nativeBuild&&nativeBuild){
  const ancestor=x.closest?.('.plan-breadcrumb-controls, [class*="breadcrumb"]');
  const editorAncestor=x.closest?.('.monaco-workbench, .editor-instance, [class*="editor"]');
  // Only the original editor-top Build control is trusted for activation;
  // breadcrumb-only / picker-adjacent surfaces are classified separately and refused.
  const breadcrumbOnly=!!ancestor&&!editorAncestor;
  if(!breadcrumbOnly)return 'ORIGINAL_EDITOR_TOP_BUILD';
 }
 return 'PLAN_BREADCRUMB_BUILD';
}
function strictPlanBuildPageProbe({conversationId,planName,taskId,taskToken,planSha256,planToken,expectedModel,click,revisionMarker=null}){
 // Puppeteer serializes this callback; inline every helper so the probe body
 // is self-contained in the Browser/CDP evaluation context.
 const activationSurfaceFor=(x,nativeBuild)=>{
  if(x!==nativeBuild||!nativeBuild)return 'PLAN_BREADCRUMB_BUILD';
  const ancestor=x.closest?.('.plan-breadcrumb-controls, [class*="breadcrumb"]');
  const editorAncestor=x.closest?.('.monaco-workbench, .editor-instance, [class*="editor"]');
  return ancestor&&!editorAncestor?'PLAN_BREADCRUMB_BUILD':'ORIGINAL_EDITOR_TOP_BUILD';
 };
 const all=[...document.querySelectorAll('[role="tab"][data-resource-name]')];
 const chatTabs=all.filter(x=>x.getAttribute('data-resource-name')===conversationId);
 const planTabs=all.filter(x=>x.getAttribute('data-resource-name')===planName);
 if(chatTabs.length!==1)throw Error('BUILD_CONVERSATION_TAB_NOT_UNIQUE');
 if(planTabs.length!==1)throw Error('BUILD_PLAN_TAB_NOT_UNIQUE');
 if(chatTabs[0].getAttribute('aria-selected')!=='true')throw Error('BUILD_CONVERSATION_TAB_NOT_SELECTED');
 if(planTabs[0].getAttribute('aria-selected')!=='true')throw Error('BUILD_PLAN_TAB_NOT_SELECTED');
 const visible=(x)=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0};
 const modelControls=[...document.querySelectorAll('.plan-breadcrumb-controls button')]
  .filter(x=>x.querySelector('.vscode-model-picker__trigger-text')&&visible(x));
 const modelNames=modelControls.map(x=>(x.querySelector('.vscode-model-picker__trigger-text')?.innerText||'')
  .replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim());
 if(modelControls.length!==1||modelNames[0]!==expectedModel)throw Error('BUILD_PLAN_MODEL_MISMATCH');
 const modelButton=modelControls[0];
 if(revisionMarker!==null&&!/^PLAN_REVISION_REQUEST_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(revisionMarker))
  throw Error('BUILD_REVISION_MARKER_INVALID');
 const cards=[...document.querySelectorAll('.composer-rendered-message')]
  .filter(x=>((x.textContent||'').includes(taskId)||(x.textContent||'').includes(taskToken))&&(x.textContent||'').includes(planToken)&&
   (revisionMarker===null||(x.getAttribute('data-message-role')==='human'&&(x.textContent||'').includes(revisionMarker))));
 if(cards.length>1)throw Error('BUILD_TASK_PLAN_CARD_NOT_UNIQUE');
 const virtualized=cards.length===0;
 if(virtualized&&click)throw Error('NO_MATCHING_TASK_CARD_VIRTUALIZED');
 // A model-labelled tab or trigger is not a popup. Only visible popup
 // semantics or an explicitly expanded Plan picker establish an open menu.
 const popupSelector='[role="menu"],[role="listbox"],.vscode-model-picker__menu,.model-picker-menu';
 const popups=[...document.querySelectorAll(popupSelector)].filter(x=>{
  const r=x.getBoundingClientRect();
  return visible(x)&&r.x<innerWidth&&r.y<innerHeight&&r.x+r.width>0&&r.y+r.height>0&&
   x.getAttribute('aria-hidden')!=='true'&&!x.closest?.('[aria-hidden="true"]');
 });
 const menuOpen=popups.length>0||modelControls.some(x=>x.getAttribute('aria-expanded')==='true');
 const native=[...document.querySelectorAll('.plan-breadcrumb-controls .plan-build-button')];
 const nativeBuild=native.length===1?native[0]:null;
 const candidates=native.length===1?native:[...document.querySelectorAll('button')].filter(x=>{
  const firstLine=(x.innerText||'').trim().split(/\r?\n/)[0].trim();
  return firstLine==='Build';
 });
 const hits=[];
 for(const x of candidates){
  const r=x.getBoundingClientRect();
  const cx=r.x+r.width/2,cy=r.y+r.height/2;
  const inViewport=r.width>0&&r.height>0&&cx>=0&&cy>=0&&cx<innerWidth&&cy<innerHeight;
  const hit=inViewport?document.elementFromPoint(cx,cy):null;
  const hitOk=!!hit&&(hit===x||x.contains(hit));
  const menuHit=!!hit&&popups.some(p=>p===hit||p.contains(hit));
  const modelMenuHit=!!hit&&(hit===modelButton||modelButton.contains(hit)||menuHit);
  hits.push({text:(x.innerText||'').trim().slice(0,80),first_line:(x.innerText||'').trim().split(/\r?\n/)[0].trim(),
   disabled:x.disabled===true||x.getAttribute('aria-disabled')==='true',in_viewport:inViewport,
   hit_ok:hitOk,model_menu_hit:modelMenuHit,
   hit_tag:hit?.tagName||null,hit_class:typeof hit?.className==='string'?hit.className.slice(0,120):null,
   point:inViewport?{x:cx,y:cy}:null});
 }
 const ready=[];
 for(let i=0;i<candidates.length;i++){
  const h=hits[i],x=candidates[i],firstLine=(x.innerText||'').trim().split(/\r?\n/)[0].trim();
  if(firstLine==='Build'&&!h.disabled&&h.hit_ok&&!h.model_menu_hit)ready.push({index:i,element:x,point:h.point,hit:h});
 }
 const firstLineCount=ready.length;
 const buildText=ready[0]?.hit.text||null;
 if(menuOpen||candidates.some((_,i)=>hits[i].model_menu_hit&&hits[i].first_line==='Build'))
  throw Error('BUILD_MODEL_MENU_NOT_BUILD:'+JSON.stringify({menu_open:menuOpen,candidate_hits:hits}));
 if(ready.length!==1||firstLineCount!==1||!ready[0].point||
    !Number.isFinite(ready[0].point.x)||!Number.isFinite(ready[0].point.y))
  throw Error('BUILD_CONTROL_NOT_UNIQUE:'+JSON.stringify({candidate_hits:hits}));
 if(document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]'))
  throw Error('CURSOR_ALREADY_GENERATING_NO_RETRY');
 const buildControl=ready[0].element;
 const editorReady=ready.filter(h=>activationSurfaceFor(h.element,nativeBuild)==='ORIGINAL_EDITOR_TOP_BUILD');
 if(click&&editorReady.length!==1)
  throw Error('BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN:'+JSON.stringify({candidate_hits:hits}));
 // DOM .click() is untrusted and cannot be relied on to activate Build.
 // Only the native .plan-build-button in the original editor top area is the
 // supported activation surface; all other Build hits are refused before any pointer.
 const activationSurface=editorReady.length===1?'ORIGINAL_EDITOR_TOP_BUILD':'PLAN_BREADCRUMB_BUILD';
 return {ready:true,clicked:click,conversation_id:conversationId,plan_name:planName,task_id:taskId,
  plan_sha256:planSha256,plan_token:planToken,plan_tab_selected:true,requires_plan_selection:false,
  build_control_text:buildText,build_model:modelNames[0],matching_task_card_count:cards.length,
  task_card_virtualized:virtualized,model_menu_open:false,
  activation_surface:activationSurface,
  input_dispatch:'CDP_MOUSE_TRUSTED_POINTER',element_click_count:0,
  build_control_is_native_editor_top:buildControl===nativeBuild,
  hit_evidence:{candidate_count:candidates.length,unique_build_control:ready.length,
   build_point:ready[0].point,candidate_hits:hits}};
}
function classifyPlanBuildTabs(tabs,{conversationId,planName}){
 const all=Array.isArray(tabs)?tabs:[];
 const chats=all.filter(x=>x?.resourceName===conversationId);
 const plans=all.filter(x=>x?.resourceName===planName);
 if(chats.length!==1)return {ok:false,code:'BUILD_CONVERSATION_TAB_NOT_UNIQUE',conversation_count:chats.length};
 if(!chats[0].selected)return {ok:false,code:'BUILD_CONVERSATION_TAB_NOT_SELECTED',conversation_count:1};
 if(plans.length!==1)return {ok:false,code:'BUILD_PLAN_TAB_NOT_UNIQUE',plan_count:plans.length};
 return {ok:true,plan_selected:plans[0].selected===true,conversation_selected:true,
  plan_match_count:1,conversation_match_count:1};
}
function classifyNativeInteractionEvidence(value){
 if(!value||value.conversation_tab_count!==1||value.selected_conversation_count!==1)
  return {status:'UNKNOWN',reason_code:value?.conversation_tab_count!==1?
   'CONVERSATION_TAB_NOT_UNIQUE':'CONVERSATION_NOT_SELECTED',
   conversation_tab_count:value?.conversation_tab_count??null,
   selected_conversation_count:value?.selected_conversation_count??null};
 const question=value.question_label_visible===true&&Number.isSafeInteger(value.question_option_count)&&
  value.question_option_count>0;
 const network=value.network_failure_visible===true,stopped=value.agent_stopped_retrying_visible===true;
 const resumeCount=Number.isSafeInteger(value.resume_control_count)?value.resume_control_count:0;
 const networkCandidate=network&&resumeCount===1&&value.assistant_busy!==true;
 const incompleteQuestion=!question&&((value.question_label_visible===true)||
  (Number.isSafeInteger(value.question_option_count)&&value.question_option_count>0));
 return {status:question?'WAITING_FOR_ANSWER':networkCandidate?'NETWORK_FAILURE_VISIBLE':
   stopped?'AGENT_STOPPED_RETRYING':incompleteQuestion?'UNKNOWN':value.assistant_busy===true?'GENERATING':'NO_NATIVE_INTERACTION_OBSERVED',
  reason_code:incompleteQuestion?'QUESTION_SURFACE_INCOMPLETE':network&&!networkCandidate?
   (value.assistant_busy===true?'NETWORK_SURFACE_BUSY':'NETWORK_RESUME_CONTROL_NOT_UNIQUE'):null,
  conversation_tab_count:1,selected_conversation_count:1,
  question_surface:question?'CURSOR_QUESTIONNAIRE_DOM':'NOT_OBSERVED',
  question_option_count:Number.isSafeInteger(value.question_option_count)?value.question_option_count:0,
  selected_question_option_count:Number.isSafeInteger(value.selected_question_option_count)?value.selected_question_option_count:0,
  network_failure_visible:network,agent_stopped_retrying_visible:stopped,
  resume_control_count:resumeCount,
  assistant_busy:value.assistant_busy===true};
}
function classifyPendingQuestionMetadata(value,{taskToken,processId,now=Date.now()}={}){
 const at=Date.parse(value?.observed_at||'');
 if(value?.ok!==true||value.code!=='PENDING_QUESTION'||value.pending!==true||value.task_token_match!==true||
    value.process_id!==processId||value.toolbar_count!==1||!Number.isSafeInteger(value.option_count)||value.option_count<1||
    value.source!=='CURSOR_UIA_QUESTIONNAIRE_READ_ONLY'||typeof taskToken!=='string'||!/^[A-Z0-9_]{12,110}$/.test(taskToken)||
    !Number.isFinite(at)||at>now||now-at>30000)return null;
 return {status:'WAITING_FOR_ANSWER',reason_code:null,question_surface:'CURSOR_QUESTIONNAIRE_UIA',
  question_option_count:value.option_count,selected_question_option_count:null,
  source:value.source,observed_at:value.observed_at};
}
class PrimaryCursorCDPDriver extends CursorIsolatedCDPDriver{
 constructor({workspace,root,modelProfile=null,target=null,port=null,profilePath=null,
  browserKey=null,targetKey=null,windowId=null,cdpPageId=null,successorToken=null,traceRoot=null,revisionMarker=null}={}){
  super({workspace,root,port:port??target?.cdp_port??41383,
   profilePath:profilePath??target?.profile_path??path.join(process.env.APPDATA||'', 'Cursor')});
  this.primary=true;
  this.traceRoot=traceRoot||process.env.CONTROLLER_LOOP_TRACE_ROOT||TRACE_ROOT;
  this.successorToken=successorToken;
  this.revisionMarker=revisionMarker;
  this.boundPhysical=null;
  this.modelProfile=modelProfile;
  this.target=target||null;
  this.browserKey=browserKey??target?.browser_key??null;
  this.targetKey=targetKey??target?.target_key??null;
  this.windowId=windowId??target?.window_id??null;
  this.cdpPageId=cdpPageId??target?.cdp_page_id??null;
  this.expectedModel=modelProfile?label(modelProfile):EXPECTED_MODEL;
 }
 async configureModelProfile(){
  if(!this.modelProfile)return null;
  const result=await new CursorModelProfileController(this).ensure(this.modelProfile);
  if(firstHook.approvedModel(this.root,this.modelProfile))return firstHook.verifyApprovedPicker(this.root,
   this.modelProfile,firstHook.pickerProof(this.modelProfile,await this.verifyTaskModel()));
  return result;
 }
 async verifyTaskModel(scope='composer'){
  if(!this.modelProfile)throw Error('MODEL_PROFILE_REQUIRED');
  this.osGuard();
  return new CursorModelProfileController(this,{scope}).verify(this.modelProfile);
 }
 async configurePlanBuildModelProfile(){
  if(!this.modelProfile)return null;
  const result=await new CursorModelProfileController(this,{scope:'plan-build'}).ensure(this.modelProfile);
  if(firstHook.approvedModel(this.root,this.modelProfile))return firstHook.verifyApprovedPicker(this.root,
   this.modelProfile,firstHook.pickerProof(this.modelProfile,await this.verifyTaskModel('plan-build')));
  return result;
 }
 osGuard(stage=this.boundPhysical?'Verify':this.successorToken||this.target?.identity_observed?'VerifyTarget':'Verify'){
  const script=path.join(__dirname, './cursor-primary-cdp-cutover.ps1');
  const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
   '-Stage',stage,'-Workspace',this.workspace,'-Port',String(this.port),
   '-ProfilePath',this.profilePath];
  if(/^[A-Z0-9_]{12,110}$/.test(this.successorToken||''))args.push('-SuccessorToken',this.successorToken);
  if(this.windowId)args.push('-ExpectedWindowId',String(this.windowId));
  if(this.cdpPageId)args.push('-ExpectedCdpPageId',String(this.cdpPageId));
  let s;
  try{
   if(stage==='Verify'&&this.boundPhysical){
    const b=this.boundPhysical;
    args.push('-BoundWindowHandle',b.handle,'-BoundPageId',b.page,'-BoundPid',String(b.pid),'-BoundStartedAt',b.started);
   }
   const full=cp.execFileSync('powershell.exe',args,{encoding:'utf8',timeout:18000,windowsHide:true});
   const lines=String(full).trim().split(/\r?\n/);
   s=lines[lines.length-1];
   if(!s.trim().startsWith('{')){
    const code=/^[A-Z0-9_]{1,80}$/.test(lines[0]?.trim()||'')?lines[0].trim():'VERIFY_CHILD_FAILED';
    const failure=new Error('PRIMARY_CDP_VERIFY_FAILED:'+code+':exit=0:win=UNKNOWN:listeners=UNKNOWN');
    failure.code='PRIMARY_CDP_VERIFY_FAILED';
    failure.diagnostic={stage,code,exit_code:0,window_count:'UNKNOWN',listener_count:'UNKNOWN'};
    throw failure;
   }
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
   const win=Number.isInteger(result?.win_count)?result.win_count:
    Number.isInteger(result?.window_count)?result.window_count:'UNKNOWN';
   const listeners=Number.isInteger(result?.listener_count)?result.listener_count:'UNKNOWN';
   const failure=new Error(`PRIMARY_CDP_VERIFY_FAILED:${code}:exit=${exit}:win=${win}:listeners=${listeners}`);
   failure.code='PRIMARY_CDP_VERIFY_FAILED';
   failure.diagnostic={stage,code,exit_code:exit,window_count:win,listener_count:listeners};
   throw failure;
  }
  const d=JSON.parse(s.trim());
  if(d.ok!==true||d.cdp_owner_matches!==true||d.loopback_only!==true||
      d.profile_arg_matches_original!==true||d.original_settings_exists!==true)
   throw Error('ORIGINAL_PRIMARY_PROFILE_AND_CDP_NOT_VERIFIED');
  const base=[this.browserKey||'',d.pid,d.process_started_at].join(':');
  const id=(stage==='Verify'||stage==='VerifyTarget')?base:
   [base,d.target_window_id||d.window_handle||this.windowId||'',this.cdpPageId||''].join(':');
  if(!d.process_started_at)throw Error('PRIMARY_START_TIME_NOT_DETERMINED');
  if(this.boundInstance!==null&&this.boundInstance!==id)
   throw Error('ORIGINAL_CURSOR_RESTARTED_MID_TASK_NO_RETRY');
  if(stage==='VerifyTarget'){
   const observedWindow=String(d.target_window_id||'');
   const observedPage=String(d.cdp_page_id||'');
   if(!observedWindow||!observedPage||!['EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION','NATIVE_ENUM_SETTLED_CDP','NATIVE_ENUM_REVIEWED_ACTIVE_PLAN_CDP','NATIVE_ENUM_FRESH_WORKSPACE_CDP'].includes(d.identity_evidence))
    throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
   if(this.windowId&&this.windowId!==observedWindow)throw Error('TARGET_WINDOW_ID_MISMATCH');
   if(this.cdpPageId&&this.cdpPageId!==observedPage)throw Error('TARGET_PAGE_ID_MISMATCH');
   const physical={handle:observedWindow,page:observedPage,pid:d.pid,started:d.process_started_at};
   if(this.boundPhysical&&JSON.stringify(this.boundPhysical)!==JSON.stringify(physical))
    throw Error('ORIGINAL_CURSOR_PHYSICAL_TARGET_CHANGED_NO_RETRY');
   this.boundPhysical=physical;
  }else if(d.page_id){
   const b={handle:d.window_handle,page:d.page_id,pid:d.pid,started:d.process_started_at};
   if(this.boundPhysical&&JSON.stringify(this.boundPhysical)!==JSON.stringify(b))
    throw Error('ORIGINAL_CURSOR_PHYSICAL_TARGET_CHANGED_NO_RETRY');
   this.boundPhysical=b;
  }else if(this.boundPhysical)throw Error('ORIGINAL_CURSOR_PHYSICAL_TARGET_LOST_NO_RETRY');
  this.boundInstance=id;this.pid=d.pid;
  return d;
 }

 async selectTargetPage(pages,workspace){
  if(this.cdpPageId){
   const exact=[];
   for(const p of pages){
    const session=await p.createCDPSession();
    try{if((await session.send('Target.getTargetInfo')).targetInfo.targetId===this.cdpPageId)exact.push(p)}
    finally{await session.detach()}
   }
   if(exact.length!==1)throw Error('CURSOR_TARGET_PAGE_NOT_UNIQUE_'+exact.length);
   return exact[0];
  }
  return selectTargetPage(pages,workspace);
 }
 async getPage(){
  // Keep the live window geometry for Plan toolbar hit testing.
  if(!this.browser)this.browser=await findPuppeteer().connect({...cdpConnectionOptions(this.port),defaultViewport:null});
  if(!this.page){
   const pages=await this.browser.pages();
   this.page=await this.selectTargetPage(pages,this.workspace);
  }
  return this.page;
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
 async selectedChatIds(){
  const page=await this.getPage();
  return page.evaluate(()=>[...document.querySelectorAll('[role="tab"][data-resource-name]')]
   .filter(x=>x.getAttribute('aria-selected')==='true'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x.getAttribute('data-resource-name')||''))
   .map(x=>x.getAttribute('data-resource-name')));
 }
 async guardModel(){
  if(this.boundChat){
   const selected=await this.selectedChatIds();
   if(selected.length!==1||selected[0]!==this.boundChat)throw Error('PRIMARY_BOUND_CHAT_CHANGED_NO_RETRY');
  }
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
 // Read only the interaction surface for one exact, already-bound chat. This
 // intentionally returns categories/counts only; it never returns UI text or
 // selects an answer, presses Resume, or changes focus.
 async observeInteraction({conversationId,taskToken=null}){
  if(typeof conversationId!=='string'||!/^[a-f0-9-]{36}$/i.test(conversationId))
   throw Error('INTERACTION_CONVERSATION_ID_INVALID');
  const before=this.osGuard(),page=await this.getPage();
  const view=await page.evaluate(expected=>{
   const tabs=[...document.querySelectorAll('[role="tab"][data-resource-name]')];
   const chat=tabs.filter(x=>x.getAttribute('data-resource-name')===expected);
   const selected=chat.filter(x=>x.getAttribute('aria-selected')==='true');
   const visible=el=>{
    if(!el||!el.getClientRects().length)return false;
    const style=getComputedStyle(el);return style.visibility!=='hidden'&&style.display!=='none';
   };
   if(chat.length!==1||selected.length!==1)return {status:'UNKNOWN',reason_code:
    chat.length!==1?'CONVERSATION_TAB_NOT_UNIQUE':'CONVERSATION_NOT_SELECTED',
    conversation_tab_count:chat.length,selected_conversation_count:selected.length};
   const options=[...document.querySelectorAll('[class*="composer-questionnaire-toolbar-option"]')].filter(visible);
   const selectedOptions=options.filter(x=>x.classList.contains('composer-questionnaire-toolbar-option-letter-selected'));
   const questionCards=[...new Set(options.map(el=>el.closest('.composer-rendered-message')).filter(Boolean))];
   const questionLabel=questionCards.some(el=>/\bQuestions\b/i.test(String(el.innerText||el.textContent||'')));
   const question=questionLabel&&options.length>0;
   const rendered=[...document.querySelectorAll('.composer-rendered-message')].filter(visible)
    .map(el=>String(el.innerText||el.textContent||''));
   const network=rendered.some(text=>/connection failed repeatedly|the connection failed\s+\d+\s+times|\b(?:network|connection) (?:error|failed|lost|closed|reset|timed out)\b/i.test(text));
   const stopped=rendered.some(text=>/agent stopped retrying|stopped retrying/i.test(text));
   const resume=[...document.querySelectorAll('button,[role="button"]')].filter(el=>visible(el)&&
    /^(?:Resume|Resume Agent)$/i.test(String(el.innerText||el.getAttribute('aria-label')||el.getAttribute('title')||'').trim()));
   const busy=!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]');
   return {conversation_tab_count:chat.length,selected_conversation_count:selected.length,
    question_label_visible:questionLabel,question_option_count:options.length,
    selected_question_option_count:selectedOptions.length,network_failure_visible:network,
    agent_stopped_retrying_visible:stopped,resume_control_count:resume.length,assistant_busy:busy};
  },conversationId);
  let classified=classifyNativeInteractionEvidence(view),uiaEvidence=null;
  if(typeof taskToken==='string'&&/^[A-Z0-9_]{12,110}$/.test(taskToken)&&
     ['UNKNOWN','NO_NATIVE_INTERACTION_OBSERVED'].includes(classified.status)&&
     view.assistant_busy!==true){
   // Reuse the supported, read-only UIA probe when the DOM label is incomplete.
   // Its metadata mode never returns question text or choices.
   try{
    const probe=path.join(__dirname,'..','..','tools','probes','inspect-pending-question.ps1');
    const raw=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
     '-File',probe,'-ExpectedTaskToken',taskToken,'-ExpectedProcessId',String(before.pid),'-MetadataOnly'],
     {encoding:'utf8',timeout:12000,windowsHide:true,maxBuffer:16384});
    const metadata=JSON.parse(raw.trim());
    const evidence=classifyPendingQuestionMetadata(metadata,{taskToken,processId:before.pid});
    if(evidence){
     const stillSelected=await page.evaluate(expected=>{
      const tabs=[...document.querySelectorAll('[role="tab"][data-resource-name]')]
       .filter(x=>x.getAttribute('data-resource-name')===expected);
      return tabs.length===1&&tabs[0].getAttribute('aria-selected')==='true';
     },conversationId);
     if(stillSelected){classified={...classified,...evidence};uiaEvidence=evidence;}
    }
   }catch{/* An unavailable UIA probe leaves the DOM result unverified. */}
  }
  const after=this.osGuard();
  if(before.pid!==after.pid||before.process_started_at!==after.process_started_at)
   throw Error('PRIMARY_CURSOR_CHANGED_DURING_INTERACTION_OBSERVE');
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('INTERACTION_OBSERVE_FOCUS_STATE_CHANGED');
  return {...classified,conversation_id:conversationId,source:uiaEvidence?.source||'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',
   observed_at:uiaEvidence?.observed_at||new Date().toISOString(),no_focus:true,focus_state_unchanged:true};
 }
 // During the first Plan turn, the formal receipt may still be waiting for a
 // transcript row and therefore have no conversation ID. Discover only the
 // currently selected conversation when its rendered message contains both
 // exact registered task markers outside the composer; return metadata only.
 async observePendingInteraction({taskToken,taskId}){
  if(typeof taskToken!=='string'||!/^[A-Z0-9_]{12,110}$/.test(taskToken)||
     typeof taskId!=='string'||!/^[A-Za-z0-9_.:-]{8,160}$/.test(taskId))
   throw Error('PENDING_INTERACTION_TASK_IDENTITY_INVALID');
  const before=this.osGuard(),page=await this.getPage();
  const identity=await page.evaluate(({token,id})=>{
   const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
   const tabs=[...document.querySelectorAll('[role="tab"][data-resource-name]')];
   // Each editor group can have its own selected tab. Only conversation UUID
   // resources are candidates; selected source/Plan files are not chats.
   const selected=tabs.filter(x=>uuid.test(x.getAttribute('data-resource-name')||'')&&
    x.getAttribute('aria-selected')==='true');
   const visible=el=>!!el?.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&
    getComputedStyle(el).display!=='none';
   if(selected.length!==1)return {status:'UNKNOWN',reason_code:'SELECTED_CONVERSATION_NOT_UNIQUE',
    selected_conversation_count:selected.length};
   const conversationId=selected[0].getAttribute('data-resource-name');
   if(!uuid.test(conversationId||''))return {status:'UNKNOWN',reason_code:'SELECTED_CONVERSATION_ID_INVALID'};
   const messages=[...document.querySelectorAll('.composer-rendered-message')].filter(visible);
   const tokenMatches=messages.filter(el=>String(el.innerText||el.textContent||'').includes(token));
   const exactMatches=tokenMatches.filter(el=>String(el.innerText||el.textContent||'').includes(id));
   if(tokenMatches.length!==1||exactMatches.length!==1)return {status:'UNKNOWN',
    reason_code:tokenMatches.length===0?'TASK_TOKEN_NOT_VISIBLE':tokenMatches.length>1?
     'TASK_TOKEN_VISIBLE_IN_MULTIPLE_MESSAGES':'TASK_ID_TOKEN_PAIR_NOT_UNIQUE',
    selected_conversation_count:1,token_message_count:tokenMatches.length,exact_task_message_count:exactMatches.length};
   return {status:'IDENTITY_VERIFIED',conversation_id:conversationId,selected_conversation_count:1,
    token_message_count:1,exact_task_message_count:1,task_token_visible:true,task_id_visible:true};
  },{token:taskToken,id:taskId});
  const after=this.osGuard();
  if(before.pid!==after.pid||before.process_started_at!==after.process_started_at)
   throw Error('PRIMARY_CURSOR_CHANGED_DURING_PENDING_INTERACTION_OBSERVE');
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('PENDING_INTERACTION_OBSERVE_FOCUS_STATE_CHANGED');
  if(identity.status!=='IDENTITY_VERIFIED')return {...identity,task_token:taskToken,task_id:taskId,
   source:'PRIMARY_CURSOR_CDP_TASK_MARKERS_READ_ONLY',observed_at:new Date().toISOString(),
   no_focus:true,focus_state_unchanged:true};
  const interaction=await this.observeInteraction({conversationId:identity.conversation_id,taskToken});
  return {...interaction,task_token:taskToken,task_id:taskId,
   task_identity_source:'EXACT_TASK_AND_TOKEN_IN_SELECTED_CONVERSATION',
   task_marker_visible:true,task_id_marker_visible:true,task_marker_message_count:1,
   selected_conversation_count:1,no_focus:true,focus_state_unchanged:true};
 }
 async resumeNetworkOnce({conversationId}){
  const before=this.osGuard(),page=await this.getPage();
  const result=await page.evaluate(expected=>{
   const tabs=[...document.querySelectorAll('[role="tab"][data-resource-name]')];
   const chat=tabs.filter(x=>x.getAttribute('data-resource-name')===expected);
   if(chat.length!==1||chat.filter(x=>x.getAttribute('aria-selected')==='true').length!==1)
    return {ok:false,code:chat.length!==1?'CONVERSATION_TAB_NOT_UNIQUE':'CONVERSATION_NOT_SELECTED'};
   const visible=el=>el?.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none';
   const errors=[...document.querySelectorAll('.composer-rendered-message')].filter(visible)
    .some(el=>/connection failed repeatedly|the connection failed\s+\d+\s+times|\b(?:network|connection) (?:error|failed|lost|closed|reset|timed out)\b/i
     .test(String(el.innerText||el.textContent||'')));
   if(!errors)return {ok:false,code:'CURRENT_NETWORK_FAILURE_NOT_VISIBLE'};
   if(document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]'))
    return {ok:false,code:'CURRENT_TURN_BUSY'};
   const buttons=[...document.querySelectorAll('button,[role="button"]')].filter(el=>visible(el)&&
    /^(?:Resume|Resume Agent)$/i.test(String(el.innerText||el.getAttribute('aria-label')||el.getAttribute('title')||'').trim()));
   if(buttons.length!==1)return {ok:false,code:buttons.length?'RESUME_CONTROL_NOT_UNIQUE':'RESUME_CONTROL_NOT_VISIBLE'};
   buttons[0].click();
   return {ok:true,code:'RESUME_INVOKE_RETURNED'};
  },conversationId);
  const after=this.osGuard();
  if(before.process_id!==after.process_id||before.process_started_at!==after.process_started_at)
   throw Error('PRIMARY_CURSOR_CHANGED_DURING_RESUME_NO_RETRY');
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('RESUME_FOCUS_STATE_CHANGED_NO_RETRY');
  return {...result,conversation_id:conversationId,source:'PRIMARY_CURSOR_CDP_DOM_SINGLE_RESUME',
   observed_at:new Date().toISOString(),no_focus:true,focus_state_unchanged:true};
 }
 async newChat(){
  this.assertStealthWindow();await this.guardModel();
  const priorChats=await this.selectedChatIds();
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
  const selected=await this.selectedChatIds();
  if(priorChats.length!==1||selected.length!==1||selected[0]===priorChats[0])
   throw Error('PRIMARY_NEW_CHAT_IDENTITY_NOT_UNIQUE_NO_RETRY');
  this.boundChat=selected[0];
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
 async inspectPlanBuild({conversationId,planFile,planSha256,taskId,taskToken,planToken}){
  return this.checkPlanBuild({conversationId,planFile,planSha256,taskId,taskToken,planToken,click:false});
 }
 async selectPlanBuildTab({conversationId,planFile,planSha256,taskId,taskToken,planToken}){
  const before=this.assertStealthWindow();
  const identity=requireExactPlanIdentity(planFile,planSha256,taskId,conversationId,taskToken,planToken);
  const {planName}=identity,page=await this.getPage();
  // Cursor may retain the reviewed file as a transcript attachment without
  // opening an editor tab. Open only the exact reviewed file, never Build.
  const readTabMetadata=()=>page.evaluate(()=>[...document.querySelectorAll('[role="tab"][data-resource-name]')]
   .map(x=>({resourceName:x.getAttribute('data-resource-name'),selected:x.getAttribute('aria-selected')==='true'})));
  const initialTabs=await readTabMetadata();
  if(!initialTabs.some(x=>x.resourceName===planName)){
   const point=await page.evaluate(({file,conversationId})=>{
    const selected=[...document.querySelectorAll('[role="tab"][data-resource-name][aria-selected="true"]')]
     .filter(x=>x.getAttribute('data-resource-name')===conversationId);
    const files=[...document.querySelectorAll('[title]')].filter(x=>
     x.getAttribute('title')===file&&x.closest('.agent-transcript-row')&&getComputedStyle(x).cursor==='pointer');
    if(selected.length!==1||files.length!==1)return null;
    const x=files[0];x.scrollIntoView({block:'center',inline:'nearest'});
    const r=x.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
    if(r.width<=0||r.height<=0||cx<0||cy<0||cx>=innerWidth||cy>=innerHeight)return null;
    const hit=document.elementFromPoint(cx,cy);
    return hit&&(hit===x||x.contains(hit))?{x:cx,y:cy}:null;
   },{file:path.resolve(planFile),conversationId});
   if(!point)throw Error('BUILD_REVIEWED_PLAN_ATTACHMENT_NOT_UNIQUE_OR_HIT_UNPROVEN');
   this.osGuard();
   await page.mouse.click(point.x,point.y);
   let opened=false;
   for(let attempt=0;attempt<20;attempt++){
    await wait(100);this.osGuard();
    const tabs=await readTabMetadata();
    if(tabs.filter(x=>x.resourceName===planName).length===1){opened=true;break;}
   }
   if(!opened)throw Error('BUILD_REVIEWED_PLAN_ATTACHMENT_OPEN_UNCONFIRMED');
  }
  let state=classifyPlanBuildTabs(await page.evaluate(()=>[...document.querySelectorAll('[role="tab"][data-resource-name]')]
   .map(x=>({resourceName:x.getAttribute('data-resource-name'),selected:x.getAttribute('aria-selected')==='true'}))),
   {conversationId,planName});
  if(!state.ok)throw Error(state.code);
  const selectionChanged=!state.plan_selected;
  if(!state.plan_selected){
   const point=await page.evaluate(({name,conversationId})=>{
    const tabs=[...document.querySelectorAll('[role="tab"][data-resource-name]')];
    const chats=tabs.filter(x=>x.getAttribute('data-resource-name')===conversationId&&x.getAttribute('aria-selected')==='true');
    const matches=tabs.filter(x=>x.getAttribute('data-resource-name')===name);
    if(chats.length!==1||matches.length!==1)return null;
    const tab=matches[0],r=tab.getBoundingClientRect();
    if(tab.getAttribute('aria-selected')==='true')return {selected:true};
    for(const fraction of [0.5,0.65,0.35]){
     const x=r.left+r.width*fraction,y=r.top+r.height/2;
     if(r.width<=0||r.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight)continue;
     const hit=document.elementFromPoint(x,y);
     if(hit&&hit.closest('[role="tab"][data-resource-name]')===tab&&
        !hit.closest('button,[role="button"],.editor-actions'))return {x,y};
    }
    return null;
   },{name:planName,conversationId});
   if(!point)throw Error('BUILD_PLAN_TAB_HIT_UNPROVEN');
   if(!point.selected){
    this.osGuard();
    // Puppeteer's mouse uses the existing page CDP session; DOM click is
    // untrusted and does not reliably activate Monaco tabs.
    await page.mouse.click(point.x,point.y);
   }
   let confirmed=false;
   for(let attempt=0;attempt<20;attempt++){
    await wait(100);this.osGuard();
    state=classifyPlanBuildTabs(await page.evaluate(()=>[...document.querySelectorAll('[role="tab"][data-resource-name]')]
     .map(x=>({resourceName:x.getAttribute('data-resource-name'),selected:x.getAttribute('aria-selected')==='true'}))),
     {conversationId,planName});
    if(!state.ok)throw Error(state.code);
    if(state.plan_selected){confirmed=true;break;}
   }
   if(!confirmed)throw Error('BUILD_PLAN_TAB_SELECTION_UNCONFIRMED');
  }
  const after=this.osGuard();
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('BUILD_SELECTION_FOCUS_STATE_CHANGED');
  return {selected:true,conversation_id:conversationId,plan_name:planName,task_id:taskId,
   plan_sha256:identity.planSha256,plan_token:identity.planToken,
   unique_plan_count:state.plan_match_count,selection_changed:selectionChanged,focus_state_unchanged:true};
 }
  async invokePlanBuild({conversationId,planFile,planSha256,taskId,taskToken,planToken}){
   return this.checkPlanBuild({conversationId,planFile,planSha256,taskId,taskToken,planToken,click:true});
  }
  async readBuildGenerationEvidence({conversationId,planGenerationId,intentAt}={}){
   const options=arguments[1]||{};
   const read=page=>page.evaluate(()=>{
    const visible=x=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0};
    const stop=[...document.querySelectorAll('[aria-label="Stop generating"],[title="Stop generating"]')].filter(visible);
    const chat=[...document.querySelectorAll('[role="tab"][data-resource-name]')]
     .filter(x=>x.getAttribute('aria-selected')==='true'&&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x.getAttribute('data-resource-name')||''))
     .map(x=>x.getAttribute('data-resource-name'));
    return {stop_generating_count:stop.length,selected_conversation_ids:chat,
     observed_at:new Date().toISOString()};
   });
   let observed;
   try{observed=await read(await this.getPage())}catch(error){
    // Only re-read the same explicitly bound target after a detached frame.
    // Never repeat the Build action.
    if(!this.cdpPageId||!/detached frame|frame was detached|execution context was destroyed/i.test(String(error?.message||error)))throw error;
    this.osGuard();
    this.page=await this.selectTargetPage(await this.browser.pages(),this.workspace);
    observed=await read(this.page);
    this.osGuard();
   }
   const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
   if(observed.stop_generating_count!==1||observed.selected_conversation_ids.length!==1||
      (conversationId&&observed.selected_conversation_ids[0]!==conversationId)||
      !Number.isFinite(Date.parse(observed.observed_at))||
      (intentAt&&Date.parse(observed.observed_at)<Date.parse(intentAt)))return null;
   let generationId=null;
   try{
    const traceDir=this.traceRoot||TRACE_ROOT;
    const dir=path.join(traceDir,path.basename(this.workspace),observed.selected_conversation_ids[0]);
    const responseFile=path.join(dir,'responses.jsonl');
    if(fs.existsSync(responseFile)){
     const rows=fs.readFileSync(responseFile,'utf8').split(/\r?\n/).filter(Boolean).map(x=>{
      try{return JSON.parse(x.replace(/^\uFEFF/,''))}catch{return null}}).filter(Boolean);
     const later=rows.filter(r=>r.hook_event_name==='afterAgentResponse'&&
      r.conversation_id===observed.selected_conversation_ids[0]&&
      UUID.test(r.generation_id||'')&&r.generation_id!==planGenerationId&&
      (!intentAt||Date.parse(r.timestamp||'')>=Date.parse(intentAt)));
     // A confirmed generation requires a unique post-intent response with real
     // terminal work evidence; never accept an empty/tokenless summary.
     if(later.length===1){
      const norm=p=>String(p||'').replace(/^\/([a-z]):\//i,'$1:/').replace(/\//g,'\\').replace(/[\\/]+$/,'').toLowerCase();
      const workspaceMatches=!later[0].workspace_root||norm(later[0].workspace_root)===norm(this.workspace);
      if(workspaceMatches)generationId=later[0].generation_id;
     }
     else if(later.length>1)return null;
    }
   }catch{}
   return {generation_started:true,generation_id:generationId,
    conversation_id:observed.selected_conversation_ids[0],
    observed_at:observed.observed_at,source:'CURSOR_DOM_GENERATION_START',
    stop_generating_count:observed.stop_generating_count,
    generation_confirmed:generationId!==null};
  }
  async readBuildGenerationMarker({conversationId,planGenerationId,intentAt}={},options={}){
   const observed=await this.readBuildGenerationEvidence({conversationId,planGenerationId,intentAt},options);
   return observed?.generation_id?observed:null;
  }
 async checkPlanBuild({conversationId,planFile,planSha256,taskId,taskToken,planToken,click}){
  const before=this.assertStealthWindow();await this.guardPlanBuildModel();
  const identity=requireExactPlanIdentity(planFile,planSha256,taskId,conversationId,taskToken,planToken);
  const {planName,planSha256:actualPlanSha256}=identity;
  const page=await this.getPage();
  const readTabs=()=>page.evaluate(()=>[...document.querySelectorAll('[role="tab"][data-resource-name]')]
   .map(x=>({resourceName:x.getAttribute('data-resource-name'),selected:x.getAttribute('aria-selected')==='true'})));
  let tabState=classifyPlanBuildTabs(await readTabs(),{conversationId,planName});
  if(!tabState.ok)throw Error(tabState.code);
  if(!tabState.plan_selected&&!click){
   const after=this.osGuard();
   if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
    throw Error('BUILD_INSPECT_FOCUS_STATE_CHANGED');
   return {ready:true,clicked:false,conversation_id:conversationId,plan_name:planName,task_id:taskId,
    plan_sha256:actualPlanSha256,plan_token:planToken,
    plan_tab_selected:false,requires_plan_selection:true,tab_match_count:tabState.plan_match_count};
  }
  if(!tabState.plan_selected)throw Error('BUILD_PLAN_TAB_NOT_SELECTED');
  const probe=()=>page.evaluate(strictPlanBuildPageProbe,{conversationId,planName,taskId,taskToken,
   planSha256:actualPlanSha256,planToken,expectedModel:this.expectedModel,click:false,revisionMarker:this.revisionMarker});
  let result;
  try{result=await probe()}catch(error){
   // Only dismiss a positively observed model popup during read-only inspection.
   // Recheck the exact target and all hit guards after dismissal.
   if(click||!String(error.message).includes('BUILD_MODEL_MENU_NOT_BUILD:'))throw error;
   const popup=await page.evaluate(()=>[...document.querySelectorAll(
    '[role="menu"],[role="listbox"],.vscode-model-picker__menu,.model-picker-menu')]
    .some(x=>{const r=x.getBoundingClientRect();return r.width>0&&r.height>0&&
      x.getAttribute('aria-hidden')!=='true'&&!x.closest('[aria-hidden="true"]')}));
   if(!popup)throw error;
   this.osGuard();await page.keyboard.press('Escape');
   result=await probe();
  }
  if(result?.ready!==true||result.clicked!==false||result.plan_tab_selected!==true||
    result.conversation_id!==conversationId||result.plan_name!==planName||result.task_id!==taskId||
    result.plan_sha256!==actualPlanSha256||result.plan_token!==planToken||
    (click&&(result.activation_surface!=='ORIGINAL_EDITOR_TOP_BUILD'||
     result.build_control_is_native_editor_top!==true)))
   throw Error(click&&result.activation_surface!=='ORIGINAL_EDITOR_TOP_BUILD'?
    'BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN':'BUILD_TARGET_NOT_READY');
  const point=result.hit_evidence?.build_point;
  if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y))
   throw Error('BUILD_POINTER_HIT_UNPROVEN');
  if(click){
   // Puppeteer's mouse uses the existing page CDP session; DOM .click() is
   // untrusted and must never be used as the Build activation.
   const beforeClick=this.assertStealthWindow();
   if(before.main_is_foreground!==beforeClick.main_is_foreground||
      before.main_minimized!==beforeClick.main_minimized)
    throw Error('BUILD_CLICK_FOCUS_STATE_CHANGED_NO_RETRY');
   await this.guardPlanBuildModel();
   await page.mouse.click(point.x,point.y);
   const afterClick=this.osGuard();
   if(before.main_is_foreground!==afterClick.main_is_foreground||
      before.main_minimized!==afterClick.main_minimized)
    throw Error('BUILD_CLICK_FOCUS_STATE_CHANGED_NO_RETRY');
   const recheck=classifyPlanBuildTabs(await readTabs(),{conversationId,planName});
   if(!recheck.ok)throw Error(recheck.code);
   if(!recheck.plan_selected)throw Error('BUILD_PLAN_TAB_NOT_SELECTED');
   const reprbed=await page.evaluate(strictPlanBuildPageProbe,{conversationId,planName,taskId,taskToken,
    planSha256:actualPlanSha256,planToken,expectedModel:this.expectedModel,click:false,revisionMarker:this.revisionMarker});
   if(reprbed?.ready!==true||reprbed.activation_surface!=='ORIGINAL_EDITOR_TOP_BUILD'||
      reprbed.build_control_is_native_editor_top!==true||
      reprbed.hit_evidence?.build_point?.x!==point.x||
      reprbed.hit_evidence?.build_point?.y!==point.y)
    throw Error('BUILD_CLICK_TARGET_CHANGED_NO_RETRY');
  }
  const after=this.osGuard();
  if(before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('BUILD_CLICK_FOCUS_STATE_CHANGED_NO_RETRY');
  if(result?.ready!==true)throw Error('BUILD_TARGET_NOT_READY');
  return {...result,clicked:click,focus_state_unchanged:true,main_is_foreground:after.main_is_foreground,
   main_minimized:after.main_minimized,activation_surface:result.activation_surface,
   input_dispatch:result.input_dispatch,element_click_count:0};
 }
 async submit(e){
  this.assertStealthWindow();await this.guardModel();
  return super.submit(e);
 }
}
module.exports={PrimaryCursorCDPDriver,EXPECTED_MODEL,classifyPlanBuildTabs,classifyNativeInteractionEvidence,
 classifyPendingQuestionMetadata,strictPlanBuildPageProbe,activationSurfaceFor};
