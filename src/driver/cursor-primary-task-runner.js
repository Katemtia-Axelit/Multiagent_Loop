#!/usr/bin/env node
'use strict';
// Fixed, reviewable dispatcher for one task envelope JSON.
// No alternate transport, automatic retry, or edits to prior task records.
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {OneShotDispatcher,validateEnvelope}=require('./cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver,classifyNativeInteractionEvidence}=require('./cursor-primary-cdp-driver.js');
const {checkProfile,label}=require('../core/cursor-model-profile.js');
const {acquireSharedCursorLock}=require('../core/cursor-shared-lock.js');
const {findCanonicalMembership,rowToken}=require('../core/batch-token-ownership.js');
const { DATA_ROOT: ROOT, CODE_ROOT, TRACE_ROOT } = require('../core/paths.js');
const { MAX_WRITE_SCOPE_FILES } = require('../core/scope-policy.js');
const derivedScope=require('../core/derived-build-scope.js');
const runInheritance=require('../transport/run-artifact-inheritance.js');
const runtimeQuiescence=require('../core/runtime-quiescence.js');
const {readTaskBinding}=require('../core/cursor-wake-binding-store.js');
const poolStore=require('../core/worker-pool-store.js');
const poolContract=require('../core/worker-resource-pool.js');
const targetContract=require('../core/worker-resource-target.js');
const registry=require('../core/workspace-registry.js');
// Workspaces and external tools resolve through src/core/workspace-registry.json
// (the single manifest allowed to name a machine path). Never hardcode them here.
const WORKSPACE=registry.workspacePath('main');
const INPUT_ROOT=path.join(ROOT,'envelopes');
const normWin=registry.normWin;
// Workspace binding validation lives in src/core/workspace-registry.js so that
// the allowlist has exactly one definition. See AGENTS.md §2.4.
function validateWorkspaceBinding(value,options){return registry.validateWorkspaceBinding(value,options)}
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const exists=(dir,token)=>fs.existsSync(path.join(ROOT,dir,token+'.json'));
function check(ok,code){if(!ok)throw Error(code)}
function sameModelProfile(a,b){
 return !!a&&!!b&&['model','context','reasoning','fast','thinking'].every(key=>a[key]===b[key]);
}
function withTimeout(promise,ms,code){
 let timer;
 return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(code)),ms)})])
  .finally(()=>clearTimeout(timer));
}
function boundedFile(p){
 check(typeof p==='string'&&p.length>0&&p.length<=190,'INVALID_WRITE_SCOPE');
 check(!p.includes('\\')&&!p.includes(':')&&!p.includes('*')&&!p.startsWith('/')&&!p.endsWith('/'),'UNSAFE_SCOPE_SYNTAX');
 const parts=p.split('/');
 check(parts.every(x=>x!==''&&x!=='.'&&x!=='..'&&!x.startsWith('.')),'UNSAFE_SCOPE_TRAVERSAL');
 check(!/^(data|config|src\/notes|\.cursor|\.git|static\/vendor)(\/|$)/i.test(p),'PROTECTED_SCOPE');
 return p;
}
function validateTask(e){
 const problems=validateEnvelope(e);
 const fail=code=>problems.push(code);
 if(e?.derived_build_scope!==undefined){
  try{derivedScope.validatePolicy(e.derived_build_scope)}catch(error){fail(error.message)}
  if(e.mode!=='Plan'||e.mutation!=='READ_ONLY'||e.phase_write_profiles!==undefined)
   fail('DERIVED_SCOPE_REQUIRES_READONLY_PLAN');
 }
 if(e?.contract_version!==3)fail('CONTRACT_VERSION_3_REQUIRED');
 const validateProfile=e?.executor==='agy-cli'?require('../core/agy-cli-contract.js').resolveAgyProfile:checkProfile;
 if(e?.model_profile!==undefined)try{validateProfile(e.model_profile)}catch(err){fail(err.message)}
 if(e?.phase_model_profiles!==undefined){
  const profiles=e.phase_model_profiles;
  if(!profiles||typeof profiles!=='object'||Array.isArray(profiles)||
     Object.keys(profiles).sort().join(',')!=='build,plan'||e.mode!=='Plan')fail('PHASE_MODEL_PROFILES_INVALID');
  else try{
   validateProfile(profiles.plan);validateProfile(profiles.build);
   if(!sameModelProfile(profiles.plan,e.model_profile))fail('PLAN_MODEL_PROFILE_MISMATCH');
  }catch(err){fail(err.message)}
 }
 if(e?.phase_write_profiles!==undefined){
  const profiles=e.phase_write_profiles;
  if(!profiles||typeof profiles!=='object'||Array.isArray(profiles)||
     Object.keys(profiles).sort().join(',')!=='build,plan'||e.mode!=='Plan'){
   fail('PHASE_WRITE_PROFILES_INVALID');
  }else{
   const plan=profiles.plan,build=profiles.build;
   if(!plan||Object.keys(plan).sort().join(',')!=='mutation,write_scope'||
      plan.mutation!=='READ_ONLY'||!Array.isArray(plan.write_scope)||plan.write_scope.length)
    fail('PLAN_WRITE_PROFILE_NOT_READ_ONLY');
   if(!build||Object.keys(build).sort().join(',')!=='mutation,write_scope'||
      !['ALLOW','READ_ONLY'].includes(build.mutation)||!Array.isArray(build.write_scope)||
      build.write_scope.length>MAX_WRITE_SCOPE_FILES)fail('BUILD_WRITE_PROFILE_INVALID');
   else{
    if(build.mutation==='ALLOW'&&!build.write_scope.length)fail('BUILD_WRITE_SCOPE_EMPTY');
    if(build.mutation==='READ_ONLY'&&build.write_scope.length)fail('BUILD_READONLY_SCOPE_NOT_EMPTY');
    for(const name of build.write_scope)try{boundedFile(name)}catch(err){fail(err.message)}
    if(new Set(build.write_scope).size!==build.write_scope.length)fail('BUILD_WRITE_SCOPE_DUPLICATE');
   }
  }
 }
 if(!TOKEN.test(e?.task_token||''))fail('SAFE_TOKEN_REQUIRED');
 if(!['Agent','Ask','Plan','Debug'].includes(e?.mode)||e?.chat!=='NEW')fail('NEW_CURSOR_CHAT_AND_SUPPORTED_MODE_REQUIRED');
 if(e?.mode!=='Agent'&&e?.mutation!=='READ_ONLY')fail('NATIVE_MODE_REQUIRES_READ_ONLY');
 for(const issue of validateWorkspaceBinding(e?.workspace))fail(issue);
 if(!/^[A-Z0-9_]{10,110}$/.test(e?.batch_id||''))fail('BATCH_REQUIRED');
 if(!['ALLOW','READ_ONLY'].includes(e?.mutation))fail('MUTATION_INVALID');
 const scope=e?.write_scope;
 if(!Array.isArray(scope)||scope.length>MAX_WRITE_SCOPE_FILES)fail('WRITE_SCOPE_INVALID');
 else {
  if(e.mutation==='ALLOW'&&scope.length===0)fail('MUTATION_SCOPE_EMPTY');
  if(e.mutation==='READ_ONLY'&&scope.length)fail('READONLY_SCOPE_NOT_EMPTY');
  for(const name of scope)try{boundedFile(name)}catch(err){fail(err.message)}
  if(new Set(scope).size!==scope.length)fail('DUPLICATE_WRITE_SCOPE');
 }
 const items=e?.deliverables;
 if(!Array.isArray(items)||!items.length||items.length>8||items.some(x=>typeof x!=='string'))fail('DELIVERABLES_REQUIRED');
 else if(e.mutation==='ALLOW'&&items.some(x=>!scope?.includes(x)))fail('DELIVERABLE_NOT_IN_SCOPE');
 const budget=e?.execution_budget||{};
 if(!Number.isInteger(budget.max_tool_calls)||budget.max_tool_calls<5||budget.max_tool_calls>80)fail('TOOL_BUDGET_INVALID');
 if(!Number.isInteger(budget.max_debug_cycles)||budget.max_debug_cycles<0||budget.max_debug_cycles>5)fail('DEBUG_BUDGET_INVALID');
 if(typeof e?.purpose!=='string'||e.purpose.length<12||e.purpose.length>350)fail('PURPOSE_INVALID');
 if(typeof e?.prompt!=='string'||e.prompt.length<300||e.prompt.length>(e.run_artifact_inheritance?100000:9500))fail('PROMPT_INVALID');
 else {
  if(!e.prompt.startsWith('TASK_TOKEN: '+e.task_token+'\nTASK_ID: '+e.task_id+'\n'))fail('PROMPT_HEADER_INVALID');
  if(e.prompt.trimEnd().split(/\r?\n/).at(-1)!=='TASK_TOKEN: '+e.task_token)fail('PROMPT_TERMINAL_TOKEN_INVALID');
 }
 if(e?.run_artifact_inheritance!==undefined){
  const checkRes=runInheritance.validateInheritanceContract(e.run_artifact_inheritance,{
   currentTaskToken:e.task_token,
   currentWorkspace:e.workspace,
   mutation:e.mutation,
   writeScope:e.write_scope,
   buildAllowedWriteFiles:e.phase_write_profiles?.build?.write_scope
  });
  if(!checkRes.ok)for(const issue of checkRes.issues)fail(issue);
 }
 return [...new Set(problems)];
}
function inputFile(token){
 check(TOKEN.test(token),'BAD_TOKEN');
 return path.join(INPUT_ROOT,token+'.json');
}
function readInput(token){
 const file=inputFile(token);
 const s=fs.lstatSync(file);
 check(s.isFile()&&!s.isSymbolicLink()&&s.size<=35000,'INVALID_INPUT_FILE');
 const e=JSON.parse(fs.readFileSync(file,'utf8'));
 check(e.task_token===token,'TOKEN_FILE_MISMATCH');
 const issues=validateTask(e);
 check(!issues.length,'INVALID_ENVELOPE:'+issues.join(','));
 return {file,e,digest:sha(file)};
}
function gateBatch(e){
 const memberships=findCanonicalMembership(ROOT,e.task_token);
 check(memberships.length===1,'TASK_TOKEN_GLOBAL_MEMBERSHIP_INVALID');
 const membership=memberships[0];
 check(membership.batch_id===e.batch_id,'TASK_TOKEN_GLOBAL_COLLISION');
 const b=membership.ledger;
 check(b.batch_id===e.batch_id&&b.status==='OPEN','BATCH_NOT_OPEN');
 const rows=b.tasks||[],matching=rows.filter(x=>rowToken(x)===e.task_token);
 check(matching.length===1&&matching[0].task_id===e.task_id&&!matching[0].resolution,'TASK_NOT_UNIQUELY_REGISTERED');
 check(rows.every(x=>rowToken(x)===e.task_token||!!x.resolution),'OTHER_BATCH_TASK_UNRESOLVED');
 check(rowToken(rows.at(-1))===e.task_token,'TOKEN_NOT_BATCH_TAIL');
 return {batch_id:b.batch_id,sequence:matching[0].sequence,legacy_token:membership.legacy_token};
}
function noReuse(token,e,{allowMatchingDispatchIntent=false,envelopeSha256=null}={}){
 for(const dir of ['dispatches','collections','reviews','state/cursor-focus-free'])
  check(!exists(dir,token),'TOKEN_PREVIOUSLY_USED_NO_RETRY:'+dir);
 const intentFile=path.join(ROOT,'state','dispatch-auto',token+'.json');
 if(fs.existsSync(intentFile)){
  const intentStat=fs.lstatSync(intentFile);
  check(intentStat.isFile()&&!intentStat.isSymbolicLink(),'DISPATCH_INTENT_NOT_REGULAR');
  const intent=JSON.parse(fs.readFileSync(intentFile,'utf8'));
  check(allowMatchingDispatchIntent&&intent.task_token===token&&intent.task_id===e?.task_id&&
   intent.envelope_sha256===envelopeSha256&&intent.requested_mode===e?.mode&&
   intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&
   JSON.stringify(intent.requested_model_profile||null)===JSON.stringify(e?.model_profile||null),
   'DISPATCH_INTENT_CONTRACT_MISMATCH');
  const runtimeFile=path.join(ROOT,'state','dispatch-auto-runtime',token+'.json');
  let runtime=null;try{runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'))}catch{}
  check(runtime?.task_token===token&&runtime.task_id===e?.task_id&&
   runtime.envelope_sha256===envelopeSha256&&runtime.requested_mode===e?.mode&&
   runtime.status==='RUNNER_RUNNING'&&runtime.runner_pid===process.pid&&runtime.no_retry===true,
   'DISPATCH_WORKER_IDENTITY_NOT_OWNED');
 }
 const taskFile=path.join(ROOT,'tasks',token+'.json');
 if(fs.existsSync(taskFile)){
  const prior=JSON.parse(fs.readFileSync(taskFile,'utf8'));
  check(prior.task_token===token&&prior.task_id===e?.task_id&&prior.batch_id===e?.batch_id,
   'EXISTING_TASK_IDENTITY_MISMATCH');
  const a={...prior},b={...e};delete a.created_at;delete b.created_at;
  check(JSON.stringify(a)===JSON.stringify(b),'EXISTING_TASK_CONTRACT_MISMATCH');
 }
 const stateFile=path.join(ROOT,'state',token+'.json');
 if(fs.existsSync(stateFile)){
  const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  check(state.task_token===token&&state.state==='READY','TOKEN_PREVIOUSLY_USED_NO_RETRY:state');
 }
}
function controller(...args){
 const r=cp.spawnSync('node.exe',[path.join(require('../core/paths.js').CODE_ROOT, 'src', 'collect', 'controller-loop.js'),...args],
  {encoding:'utf8',timeout:50000,windowsHide:true,maxBuffer:1024*1024});
 check(!r.error&&r.status===0,'CONTROLLER_'+args[0]+'_FAILED');
 const o=JSON.parse(r.stdout);
 check(o.ok===true,'CONTROLLER_'+args[0]+'_REFUSED');
 return o;
}
function writeOnce(file,content){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify(content,null,2)+'\n',{flag:'wx'});
}
// Cursor's editor may flatten newline boundaries and wrap the user message in
// <timestamp>/<user_query>. Require the COMPLETE original prompt after
// whitespace normalization, not merely the presence of a token or task ID.
const compact=s=>String(s||'').replace(/\s+/g,'');
function userQueryMatches(body,prompt){
 if(typeof body!=='string'||typeof prompt!=='string'||!prompt)return false;
 const wrapped=body.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
 const actual=wrapped?wrapped[1]:body;
 return compact(actual)===compact(prompt);
}
function userTranscript(token,taskId,since,expectedPrompt,transcriptRoot=null,workspace=WORKSPACE){
 const dir=transcriptRoot||path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae','agent-transcripts');
 check(normWin(workspace)===normWin(WORKSPACE),'TRANSCRIPT_WORKSPACE_NOT_REGISTERED');
 check(typeof expectedPrompt==='string'&&expectedPrompt.startsWith('TASK_TOKEN: '+token+'\nTASK_ID: '+taskId+'\n'),'EXPECTED_PROMPT_IDENTITY_INVALID');
 if(!fs.existsSync(dir))return null;
 const matches=[];
 for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  if(!ent.isDirectory()||!/^[0-9a-f-]{36}$/i.test(ent.name))continue;
  const f=path.join(dir,ent.name,ent.name+'.jsonl');
  if(!fs.existsSync(f)||fs.statSync(f).mtimeMs<since-30000)continue;
  for(const line of fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean)){
   let obj;try{obj=JSON.parse(line)}catch{continue}
   if(obj.role!=='user')continue;
   const body=(obj.message?.content||[]).filter(x=>x?.type==='text').map(x=>x.text).join('');
   if(userQueryMatches(body,expectedPrompt))
    matches.push({conversation_id:ent.name,transcript_path:f,proof_format:'NORMALIZED_EXACT_FULL_USER_QUERY'});
  }
 }
 check(matches.length<=1,'MULTIPLE_USER_TRANSCRIPTS');
 return matches[0]||null;
}
function submissionUiAck(snapshot){
 return !!snapshot&&snapshot.editor_count===1&&snapshot.editor_empty===true&&
  snapshot.token_visible_outside_composer===true&&Number.isInteger(snapshot.token_nodes)&&snapshot.token_nodes>=1;
}
function validateNativeResumeCandidate(observed,{taskToken,taskId,conversationId,observationId,generationId=null,now=Date.now()}={}){
 const observedAt=Date.parse(observed?.observed_at||'');
 if(!/^[A-Z0-9_]{12,110}$/.test(taskToken||'')||typeof taskId!=='string'||
    !/^[a-f0-9-]{36}$/i.test(conversationId||''))return {ok:false,code:'RESUME_TASK_IDENTITY_INVALID'};
 if(!/^[a-f0-9]{16}$/.test(observationId||'')||observed?.event_id!==observationId||
    observed?.status!=='NETWORK_FAILURE_VISIBLE'||observed?.no_retry!==true||
    observed?.task_outcome!=='UNKNOWN'||observed?.conversation_id!==conversationId||
    observed?.source!=='PRIMARY_CURSOR_CDP_DOM_READ_ONLY'||observed?.resume_control_count!==1||
    (observed?.generation_bound===true&&observed.generation_id!==generationId)||
    !Number.isFinite(observedAt)||observedAt>now||now-observedAt>120000)
  return {ok:false,code:'CURRENT_NETWORK_OBSERVATION_NOT_VERIFIED'};
 return {ok:true,code:'CURRENT_NETWORK_RESUME_CANDIDATE_VERIFIED'};
}
class PrimaryProvenDriver extends PrimaryCursorCDPDriver{
 async submit(e){
  this.pendingSubmissionAck=null;
  check(this.created&&e?.task_token===this.expectedToken,'WRONG_SUBMIT_CHAT');
  check(typeof this.expectedPrompt==='string'&&this.expectedPrompt.includes(e.task_token),
   'EXPECTED_PROMPT_TOKEN_MISSING');
  // Capture the UI acknowledgement before submit() returns and the shared UI lock is released.
  // This is a short DOM check, not a wait for transcript, model execution or Handoff.
  await super.submit(e);
  const page=await this.getPage();
  const deadline=Date.now()+8000;
  let snapshot=null;
  do{
   snapshot=await page.evaluate(tok=>{
    const all=[...document.querySelectorAll('.aislash-editor-input')];
    const editor=all.length===1?all[0]:(all.length===2&&
     !!(all[0].innerText||'').trim()&&!(all[1].innerText||'').trim()&&
     all[0].getBoundingClientRect().top<all[1].getBoundingClientRect().top?all[1]:null);
    const tokenNodes=[...document.querySelectorAll('body *')].filter(el=>
     el.children.length===0&&!el.closest('.aislash-editor-input,script,style,nav')&&
     String(el.innerText||el.textContent||'').includes(tok));
    return {editor_count:editor?1:0,editor_empty:!!editor&&!(editor.innerText||'').trim(),
     token_nodes:tokenNodes.length,token_visible_outside_composer:tokenNodes.length>0,
     assistant_busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"],[aria-label="Stop"]')};
   },e.task_token);
   if(submissionUiAck(snapshot))break;
   await new Promise(resolve=>setTimeout(resolve,250));
  }while(Date.now()<deadline);
  if(!submissionUiAck(snapshot))throw Error('SUBMISSION_UI_ACK_UNCONFIRMED_NO_RETRY');
  this.pendingSubmissionAck={new_chat:true,unique_visible_token:true,evidence:{
   kind:'CURSOR_DOM_SUBMISSION_ACK',task_token:e.task_token,editor_empty:true,
   token_visible_outside_composer:true,token_nodes:snapshot.token_nodes,
   assistant_busy:snapshot.assistant_busy,observed_at:new Date().toISOString()
  }};
 }
 async confirm(token){
  check(this.created&&token===this.expectedToken,'WRONG_CONFIRMED_CHAT');
  check(this.pendingSubmissionAck?.evidence?.task_token===token,'SUBMISSION_UI_ACK_MISSING');
  // Bind only from a unique exact transcript match. A DOM acknowledgement alone
  // proves submission, not which conversation received it.
  const submittedAt=Date.parse(this.pendingSubmissionAck.evidence.observed_at)||Date.now();
  let match=null,bindingStatus='NOT_FOUND';
  try{
   match=userTranscript(token,this.expectedTaskId,submittedAt,this.expectedPrompt,null,this.expectedWorkspace||WORKSPACE);
   bindingStatus=match?'MATCHED':'NOT_FOUND';
  }catch(error){
   // A transcript read/ambiguity failure must not erase the already proven DOM
   // submission or turn it into a retryable send. Keep it explicitly unbound.
   bindingStatus=error?.message==='MULTIPLE_USER_TRANSCRIPTS'?'AMBIGUOUS':'UNAVAILABLE';
  }
  if(match){
   return {...this.pendingSubmissionAck,confirmation:'CURSOR_USER_TRANSCRIPT_CONFIRMED',evidence:{
    ...this.pendingSubmissionAck.evidence,kind:'CURSOR_USER_TRANSCRIPT',conversation_id:match.conversation_id,
    proof_format:match.proof_format,observed_at:new Date().toISOString()}};
  }
  return {...this.pendingSubmissionAck,evidence:{...this.pendingSubmissionAck.evidence,
   binding_status:bindingStatus}};
 }
}
// Shared receipt shape expected by controller-loop.js collect().
// Build only from a confirmed one-shot journal and the matching task contract.
function buildReceipt(e,j,digest,journalPath,{root=ROOT,workerId=process.env.CONTROLLER_LOOP_WORKER_ID||null}={}){
 const transcriptProof=j?.state==='CONFIRMED'&&j.confirmation==='CURSOR_USER_TRANSCRIPT_CONFIRMED'&&
  j.evidence?.kind==='CURSOR_USER_TRANSCRIPT'&&!!j.evidence.conversation_id;
 const uiAckProof=j?.state==='CONFIRMED'&&j.confirmation==='UNIQUE_CHAT_TOKEN_VISIBLE'&&
  j.evidence?.kind==='CURSOR_DOM_SUBMISSION_ACK'&&j.evidence.task_token===e?.task_token&&
  j.evidence.editor_empty===true&&j.evidence.token_visible_outside_composer===true&&
  Number.isInteger(j.evidence.token_nodes)&&j.evidence.token_nodes>=1;
 check(transcriptProof||uiAckProof,'PROOF_MISSING');
 check(j.task_token===e.task_token&&j.task_id===e.task_id&&
  j.requested_mode===e.mode&&j.verified_mode===e.mode,'RECEIPT_IDENTITY_OR_MODE_MISMATCH');
 let poolIdentity=null;
 if(workerId){
  const lease=poolStore.readLease(root,workerId);
  check(lease&&lease.task_token===e.task_token&&lease.task_id===e.task_id&&
   poolContract.normalizeWorkspace(lease.workspace_path)===poolContract.normalizeWorkspace(e.workspace),
   'POOL_RECEIPT_IDENTITY_MISMATCH');
  poolIdentity={worker_id:lease.worker_id,project_id:lease.project_id,
   workspace_id:lease.workspace_id,controller_id:lease.controller_id,
   identity_sha256:lease.identity_sha256};
  for(const field of ['browser_key','target_key','window_id','cdp_page_id']){
   if(lease[field]!==undefined&&e[field]!==undefined&&lease[field]!==e[field])
    throw Error('POOL_RECEIPT_IDENTITY_MISMATCH');
  }
  poolIdentity.browser_key=lease.browser_key||null;
  poolIdentity.target_key=lease.target_key||null;
  poolIdentity.window_id=lease.window_id||null;
  poolIdentity.cdp_page_id=lease.cdp_page_id||null;
 }
 return {schema_version:1,task_token:e.task_token,task_id:e.task_id,
  status:'SUBMITTED',workspace:e.workspace,chat:e.chat,
  requested_mode:e.mode,verified_mode:j.verified_mode,
  mutation:e.mutation,allowed_write_scope:e.write_scope,envelope_sha256:digest,
  conversation_id:j.evidence.conversation_id||null,transport_journal:journalPath,
  submission_proof:transcriptProof?'CURSOR_USER_TRANSCRIPT_CONFIRMED':'CURSOR_DOM_SUBMISSION_ACK',
  conversation_binding_pending:!j.evidence.conversation_id,
  final_handoff_pending:true,no_retry:true,
  ...(poolIdentity?{pool_identity:poolIdentity}:{}),
  model_profile:e.model_profile||null,model_label:e.model_profile?label(e.model_profile):null,
  phase_model_profiles:e.phase_model_profiles||{plan:e.model_profile||null,build:e.model_profile||null},
  updated_at:new Date().toISOString()};
}
function resolveObservedTarget(root,e,{ensureWindow=false,pendingObservation=false}={}){
 if(!fs.existsSync(poolStore.configPath(root)))return null;
 const config=poolStore.readConfig(root);
 const candidates=config.resources.filter(r=>poolContract.normalizeWorkspace(r.workspace_path)===poolContract.normalizeWorkspace(e.workspace)&&
  (!e.worker_id||r.worker_id===e.worker_id)&&poolContract.supportsExecutor(r,'cursor'));
 if(candidates.length!==1)throw Error('POOL_WORKSPACE_NOT_REGISTERED');
 const resource=candidates[0];
 // Match the normal dispatcher: a cross-executor slot's default AGY
 // identity cannot be used as the Cursor physical target.
 const cursorResource={...resource,executor:'cursor'};
 if((resource.executor||'cursor')!=='cursor'){
  delete cursorResource.target_key;delete cursorResource.window_id;delete cursorResource.cdp_page_id;
 }
 const script=path.join(CODE_ROOT,'src','driver','cursor-primary-cdp-cutover.ps1');
 const stages=ensureWindow?['EnsureWorkspaceWindow','ObserveTarget','VerifyTarget']:['VerifyTarget'];
 let observation=null;
 for(const stage of stages){
  const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
   '-Stage',stage,'-Workspace',resource.workspace_path,'-SuccessorToken',e.task_token];
  if(pendingObservation&&stage==='VerifyTarget')args.push('-PendingObservation');
  let raw;
  try{raw=cp.execFileSync('powershell.exe',args,{encoding:'utf8',timeout:20000,windowsHide:true});}
  catch(error){
   const stdout=Buffer.isBuffer(error?.stdout)?error.stdout.toString('utf8'):String(error?.stdout||'');
   const line=stdout.trim().split(/\r?\n/).pop()||'';
   let code=stage==='EnsureWorkspaceWindow'?'POOL_TARGET_OBSERVATION_UNPROVEN':'POOL_TARGET_NOT_BOUND_NO_SEND';
   try{const r=JSON.parse(line);if(/^[A-Z0-9_]{1,80}$/.test(r?.code||''))code=r.code;}catch{}
   const err=new Error(code);err.code=code;err.no_retry=true;throw err;
  }
  const line=String(raw).trim().split(/\r?\n/).pop()||'';
  let report=null;try{report=JSON.parse(line)}catch{}
  if(!report)throw Error('POOL_TARGET_NOT_BOUND_NO_SEND');
  if(stage==='EnsureWorkspaceWindow'){
   if(report.ok!==true&&report.code!=='WORKSPACE_WINDOW_ALREADY_PRESENT'&&
      report.code!=='WORKSPACE_WINDOW_OPEN_REQUESTED')
    throw Error(report.code||'POOL_TARGET_OBSERVATION_UNPROVEN');
   continue;
  }
  if(report.ok===true&&['TARGET_IDENTITY_OBSERVED','ORIGINAL_PRIMARY_CDP_VERIFIED'].includes(report.code)){
   if(report.ok!==true)throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
   observation={window_id:String(report.target_window_id||''),cdp_page_id:String(report.cdp_page_id||''),
    owner_pid:report.pid,process_started_at:report.process_started_at,
    browser_key:targetContract.browserIdentity(registry).browser_key,
    evidence:report.identity_evidence,evidence_true:['EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION','NATIVE_ENUM_SETTLED_CDP','NATIVE_ENUM_FRESH_WORKSPACE_CDP'].includes(report.identity_evidence)||
     (pendingObservation&&report.identity_evidence==='NATIVE_ENUM_PENDING_TASK_CDP')};
   continue;
  }
  if(report.code!=='ORIGINAL_PRIMARY_CDP_VERIFIED')throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
 }
 if(!observation||!observation.evidence_true||!observation.window_id||!observation.cdp_page_id)
  throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
 const bound=targetContract.resolveResourceTarget({...cursorResource,window_id:observation.window_id,
  cdp_page_id:observation.cdp_page_id},registry,{window_id:observation.window_id,
  worker_id:resource.worker_id,cdp_page_id:observation.cdp_page_id,workspace_path:resource.workspace_path,evidence:true});
 return Object.freeze({...bound,owner_pid:pendingObservation?observation.owner_pid:null,
  process_started_at:pendingObservation?observation.process_started_at:null,
  browser_key:observation.browser_key,identity_sha256:targetContract.targetKeyHash(bound)});
}

// This subclass is used only by the read-only pending observation command.
// The normal send/build driver and its frozen contract remain unchanged.
class PendingObservationDriver extends PrimaryCursorCDPDriver {
 constructor(options){
  super(options);
  const t=options.target;
  check(options.pendingObservation===true&&t?.identity_observed===true&&t.window_id&&t.cdp_page_id&&
   Number.isSafeInteger(t.owner_pid)&&t.process_started_at,'PENDING_PHYSICAL_TARGET_UNPROVEN');
  this.boundPhysical={handle:t.window_id,page:t.cdp_page_id,pid:t.owner_pid,started:t.process_started_at};
 }
 async observeInteraction(args){
  const original=await super.observeInteraction(args);
  if(original.status!=='UNKNOWN'||original.reason_code!=='QUESTION_SURFACE_INCOMPLETE')return original;
  const before=this.osGuard(),page=await this.getPage();
  const view=await page.evaluate(cid=>{
   const visible=x=>{if(!x?.getClientRects().length)return false;const r=x.getBoundingClientRect(),s=getComputedStyle(x);
    return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight&&s.visibility!=='hidden'&&s.display!=='none';};
   const selected=[...document.querySelectorAll('[role="tab"][data-resource-name]')]
    .filter(x=>x.getAttribute('data-resource-name')===cid&&x.getAttribute('aria-selected')==='true');
   const bars=[...document.querySelectorAll('.composer-questionnaire-toolbar')].filter(visible);
   const buttons=bars.length===1?[...bars[0].querySelectorAll('button.composer-questionnaire-toolbar-option-letter')].filter(visible):[];
   return {selected:selected.length,bars:bars.length,label:bars.length===1&&/\bQuestions\b/i.test(bars[0].innerText||''),
    options:buttons.length,chosen:buttons.filter(x=>x.classList.contains('composer-questionnaire-toolbar-option-letter-selected')).length};
  },args.conversationId);
  const after=this.osGuard();
  if(before.pid!==after.pid||before.process_started_at!==after.process_started_at||
     before.main_is_foreground!==after.main_is_foreground||before.main_minimized!==after.main_minimized)
   throw Error('PENDING_OBSERVATION_TARGET_CHANGED');
  if(view.selected!==1||view.bars!==1||!view.label||view.options<1)return original;
  const classified=classifyNativeInteractionEvidence({conversation_tab_count:1,selected_conversation_count:1,
   question_label_visible:true,question_option_count:view.options,selected_question_option_count:view.chosen,
   assistant_busy:original.assistant_busy===true});
  return {...original,...classified,source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY'};
 }
}
function driverOptionsFor(root,e,extra={}){
 const target=resolveObservedTarget(root,e,{pendingObservation:extra.pendingObservation===true});
 return {root,workspace:e.workspace,successorToken:e.task_token,modelProfile:null,...(target?{target,
  browserKey:target.browser_key,targetKey:target.target_key,
  windowId:target.window_id,cdpPageId:target.cdp_page_id,
  port:target.cdp_port,profilePath:target.profile_path}:{}),...extra};
}
async function runUnlocked(action,token,observationId=null){
 check(['validate','preflight','send','verify-recovery','observe-interaction','observe-pending-conversation','resume-network-once'].includes(action),
  'USAGE: validate|preflight|send|verify-recovery|observe-interaction|observe-pending-conversation|resume-network-once TASK_TOKEN [OBSERVATION_ID]');
 const {file,e,digest}=readInput(token);
 gateBatch(e);
 if(action==='observe-pending-conversation'){
  const receiptFile=path.join(ROOT,'dispatches',token+'.json'),stateFile=path.join(ROOT,'state',token+'.json');
  let receipt,state,binding;
  try{receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
   binding=readTaskBinding(ROOT,token)}catch{return {ok:true,stage:'PENDING_CONVERSATION_OBSERVATION',status:'UNKNOWN',
    reason_code:'FORMAL_TASK_BINDING_UNAVAILABLE',task_token:token,observed_at:new Date().toISOString()}}
  const unbound=!receipt.conversation_id&&receipt.conversation_binding_pending===true&&!binding?.conversation_id;
  const bound=['PlanReady','BuildComplete'].includes(binding?.phase)&&typeof binding.conversation_id==='string'&&
   receipt.conversation_id===binding.conversation_id&&receipt.conversation_binding_pending===false;
  if((!unbound&&!bound)||receipt?.task_token!==token||receipt.task_id!==e.task_id||receipt.status!=='SUBMITTED'||
     receipt.no_retry!==true||receipt.envelope_sha256!==digest||normWin(receipt.workspace)!==normWin(e.workspace)||
     state?.task_token!==token||!['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(state.state)||
     binding?.task_token!==token||binding.task_id!==e.task_id||binding.state!=='ARMED'||binding.no_retry!==true||
     normWin(binding.expected_workspace)!==normWin(e.workspace)||
     !/^TASK_TOKEN: [A-Z0-9_]{12,110}\nTASK_ID: [A-Za-z0-9_.:-]{8,160}\n/.test(e.prompt)||
     !e.prompt.startsWith('TASK_TOKEN: '+token+'\nTASK_ID: '+e.task_id+'\n'))
   return {ok:true,stage:'PENDING_CONVERSATION_OBSERVATION',status:'UNKNOWN',
    reason_code:'PENDING_TASK_SCOPE_UNVERIFIED',task_token:token,observed_at:new Date().toISOString()};
  const driver=new PendingObservationDriver(driverOptionsFor(ROOT,e,{pendingObservation:true}));
  try{
   const result=await withTimeout(driver.observePendingInteraction({taskToken:token,taskId:e.task_id}),22000,
    'PENDING_INTERACTION_OBSERVE_TIMEOUT');
   return {ok:true,stage:'PENDING_CONVERSATION_OBSERVATION',task_token:token,task_id:e.task_id,
    workspace_binding:'EXACT_REGISTERED_TASK',generation_id:null,generation_bound:false,...result};
  }finally{await driver.close()}
 }
 if(action==='observe-interaction'){
  const receiptFile=path.join(ROOT,'dispatches',token+'.json'),stateFile=path.join(ROOT,'state',token+'.json');
  let receipt,state,binding;
  try{receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
   binding=readTaskBinding(ROOT,token)}catch{return {ok:true,stage:'INTERACTION_OBSERVATION',status:'UNKNOWN',
    reason_code:'FORMAL_TASK_BINDING_UNAVAILABLE',task_token:token,observed_at:new Date().toISOString()}}
  const validStates=new Set(['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY']);
  const conversation=/^[a-f0-9-]{36}$/i;
  if(receipt?.task_token!==token||receipt.task_id!==e.task_id||receipt.status!=='SUBMITTED'||receipt.no_retry!==true||
     receipt.envelope_sha256!==digest||normWin(receipt.workspace)!==normWin(e.workspace)||
     state?.task_token!==token||!validStates.has(state.state)||
     binding?.task_token!==token||binding.task_id!==e.task_id||binding.state!=='ARMED'||binding.no_retry!==true||
     normWin(binding.expected_workspace)!==normWin(e.workspace))
   return {ok:true,stage:'INTERACTION_OBSERVATION',status:'UNKNOWN',reason_code:'FORMAL_TASK_SCOPE_UNVERIFIED',
    task_token:token,observed_at:new Date().toISOString()};
  const receiptConversation=typeof receipt.conversation_id==='string'&&conversation.test(receipt.conversation_id)?receipt.conversation_id:null;
  const bindingConversation=typeof binding.conversation_id==='string'&&conversation.test(binding.conversation_id)?binding.conversation_id:null;
  if(receiptConversation&&bindingConversation&&receiptConversation!==bindingConversation)
   return {ok:true,stage:'INTERACTION_OBSERVATION',status:'UNKNOWN',reason_code:'CONVERSATION_BINDING_CONFLICT',
    task_token:token,observed_at:new Date().toISOString()};
  const conversationId=receiptConversation||bindingConversation;
  if(!conversationId)return {ok:true,stage:'INTERACTION_OBSERVATION',status:'UNKNOWN',
   reason_code:'CONVERSATION_BINDING_UNAVAILABLE',task_token:token,observed_at:new Date().toISOString(),
   generation_bound:!!binding.generation_id};
  const driver=new PrimaryCursorCDPDriver(driverOptionsFor(ROOT,e));
  try{
   const result=await withTimeout(driver.observeInteraction({conversationId,taskToken:token}),22000,'INTERACTION_OBSERVE_TIMEOUT');
   return {ok:true,stage:'INTERACTION_OBSERVATION',task_token:token,task_id:e.task_id,
    workspace_binding:'EXACT_REGISTERED_TASK',generation_id:binding.generation_id||null,
    generation_bound:!!binding.generation_id,...result};
  }finally{await driver.close()}
 }
 if(action==='resume-network-once'){
  const receipt=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'dispatches',token+'.json'),'utf8'))}catch{return null}})();
  const state=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'state',token+'.json'),'utf8'))}catch{return null}})();
  let binding=null;try{binding=readTaskBinding(ROOT,token)}catch{}
  const tracker=(()=>{try{return JSON.parse(fs.readFileSync(path.join(ROOT,'state','controller-watchdog','tracker.json'),'utf8'))}catch{return null}})();
  const observed=tracker?.items?.[token]?.native_interaction;
  const conversation=/^[a-f0-9-]{36}$/i;
  if(receipt?.task_token!==token||receipt.task_id!==e.task_id||receipt.status!=='SUBMITTED'||receipt.no_retry!==true||
     receipt.envelope_sha256!==digest||normWin(receipt.workspace)!==normWin(e.workspace)||
     state?.task_token!==token||!['DISPATCHED','RUNNING','HANDOFF_FOUND','CONTROLLER_READY'].includes(state.state)||
     binding?.task_token!==token||binding.task_id!==e.task_id||binding.state!=='ARMED'||binding.no_retry!==true||
     normWin(binding.expected_workspace)!==normWin(e.workspace))
   return {ok:false,stage:'NETWORK_RESUME',code:'FORMAL_TASK_SCOPE_UNVERIFIED',no_retry:true};
  const conversationId=receipt.conversation_id||binding.conversation_id;
  if(!conversation.test(conversationId||'')||
     (receipt.conversation_id&&binding.conversation_id&&receipt.conversation_id!==binding.conversation_id))
   return {ok:false,stage:'NETWORK_RESUME',code:'CONVERSATION_BINDING_UNVERIFIED',no_retry:true};
  const candidate=validateNativeResumeCandidate(observed,{taskToken:token,taskId:e.task_id,
   conversationId,observationId,generationId:binding.generation_id||null});
  if(!candidate.ok)return {ok:false,stage:'NETWORK_RESUME',code:candidate.code,no_retry:true};
  const intents=path.join(ROOT,'state','native-resume-intents',token+'.json');
  const results=path.join(ROOT,'state','native-resume-results',token+'.json');
  const intent={schema_version:1,event_type:'CURSOR_SAME_TASK_RESUME_INTENT',task_token:token,task_id:e.task_id,
   workspace:e.workspace,conversation_id:conversationId,generation_id:binding.generation_id||null,
   observation_id:observationId,observed_at:observed.observed_at,intended_at:new Date().toISOString(),
   action:'ONE_CURRENT_RESUME_CONTROL',task_outcome:'UNKNOWN',no_retry:true};
  try{writeOnce(intents,intent)}catch(error){return {ok:false,stage:'NETWORK_RESUME',code:
   error.code==='EEXIST'?'RESUME_ALREADY_ATTEMPTED_NO_RETRY':'RESUME_INTENT_WRITE_FAILED',no_retry:true}}
  const traceFile=path.join(TRACE_ROOT,path.basename(e.workspace),conversationId,'tools.jsonl');
  let beforeBytes=null;try{beforeBytes=fs.statSync(traceFile).size}catch{}
  const driver=new PrimaryCursorCDPDriver(driverOptionsFor(ROOT,e));
  let action;
  try{
   const current=await driver.observeInteraction({conversationId});
   if(current.status!=='NETWORK_FAILURE_VISIBLE'||current.resume_control_count!==1||current.assistant_busy===true)
    action={ok:false,code:'CURRENT_RESUME_PRECONDITION_CHANGED_NO_RETRY'};
   else action=await driver.resumeNetworkOnce({conversationId});
  }catch(error){action={ok:false,code:String(error.code||error.message||'RESUME_RESULT_UNKNOWN')
    .replace(/[^A-Z0-9_]/gi,'_').slice(0,64),result_unknown:true}}
  finally{await driver.close()}
  let afterBytes=beforeBytes;const deadline=Date.now()+6000;
  while(action?.ok&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,500));
   try{afterBytes=fs.statSync(traceFile).size;if(afterBytes>beforeBytes)break}catch{afterBytes=null;break}}
  const result={schema_version:1,event_type:'CURSOR_SAME_TASK_RESUME_RESULT',task_token:token,task_id:e.task_id,
   conversation_id:conversationId,generation_id:binding.generation_id||null,observation_id:observationId,
   action_status:action?.ok?'INVOKE_RETURNED':action?.result_unknown?'UNKNOWN':'NOT_INVOKED',
   action_code:action?.code||null,resume_no_retry:true,task_outcome:'UNKNOWN',trace_followup:beforeBytes===null||afterBytes===null?
    'UNAVAILABLE':afterBytes>beforeBytes?'GROWING':'UNCHANGED',trace_bytes_before:beforeBytes,trace_bytes_after:afterBytes,
   completed_at:new Date().toISOString()};
  let resultLog='WRITTEN';try{writeOnce(results,result)}catch(error){resultLog=error.code==='EEXIST'?'ALREADY_RECORDED':'WRITE_FAILED'}
  return {ok:action?.ok===true,stage:'NETWORK_RESUME',...result,result_log_status:resultLog,intent_recorded:true};
 }
 if(action!=='verify-recovery')noReuse(token,e,{allowMatchingDispatchIntent:action==='send',envelopeSha256:digest});
 if(action==='validate')return {ok:true,stage:'VALIDATED',task_token:token,sha256:digest};
 if(action==='verify-recovery'){
  // Read-only, task-scoped channel check after a recorded network failure.
  // It does not clear no-retry, configure a model, or call submit().
  const driver=new PrimaryProvenDriver(driverOptionsFor(ROOT,e));
  driver.expectedToken=token;driver.expectedTaskId=e.task_id;driver.expectedPrompt=e.prompt;driver.expectedWorkspace=e.workspace;
  try{
   const result=await withTimeout(new OneShotDispatcher({root:ROOT,driver,transport:'PRIMARY_CURSOR_CDP'}).verifyNetworkRecovery(e),30000,
    'NETWORK_RECOVERY_PROBE_TIMEOUT');
   return {stage:'NETWORK_RECOVERY_OBSERVATION',...result};
  }finally{await driver.close()}
 }
 const driver=new PrimaryProvenDriver({...driverOptionsFor(ROOT,e),modelProfile:e.model_profile||null});
 driver.expectedToken=token;driver.expectedTaskId=e.task_id;driver.expectedPrompt=e.prompt;driver.expectedWorkspace=e.workspace;
 try {
  // Parameter selection is a verified preflight mutation under the existing shared UI lock.
  if(e.model_profile){
   const lease=await acquireSharedCursorLock(ROOT,e.task_token,{waitMs:800,browserKey:targetContract.browserIdentity(registry).browser_key});
   try{await withTimeout(driver.configureModelProfile(),35000,'MODEL_PROFILE_PREFLIGHT_TIMEOUT')}
   finally{await lease.release()}
  }
  const dispatcher=new OneShotDispatcher({root:ROOT,driver,transport:'PRIMARY_CURSOR_CDP'});
  const ready=await withTimeout(dispatcher.preflight(e),30000,'CDP_PREFLIGHT_TIMEOUT');
  if(!ready.ok)return {ok:false,stage:'PREFLIGHT',...ready};
  if(action==='preflight')return {ok:true,stage:'PREFLIGHT',...ready,sha256:digest};
  const target=path.join(ROOT,'tasks',token+'.json');
  writeOnce(target,e);
  controller('register',target);
  const result=await dispatcher.dispatch(e);
  if(!result.ok){
   controller('mark',token,['AMBIGUOUS_NO_RETRY','PAUSED_NO_RETRY'].includes(result.code)?
    'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
    JSON.stringify({reason:result.code,no_retry:true}));
   return {ok:false,stage:'SUBMISSION',...result,no_retry:true};
  }
  const j=JSON.parse(fs.readFileSync(result.journal,'utf8'));
  const receipt=path.join(ROOT,'dispatches',token+'.json');
  writeOnce(receipt,buildReceipt(e,j,digest,result.journal));
  controller('mark',token,'DISPATCHED',JSON.stringify({receipt,no_retry:true}));
  return {ok:true,code:'PRIMARY_DISPATCH_CONFIRMED',task_token:token,receipt,no_retry:true};
 }finally{await driver.close()}
}
if(require.main===module){
 run(process.argv[2],process.argv[3],process.argv[4]).then(o=>{
  process.stdout.write(JSON.stringify(o,null,2)+'\n');if(!o.ok)process.exitCode=2;
 }).catch(err=>{
  process.stdout.write(JSON.stringify({ok:false,error:String(err.message||err).slice(0,450),no_retry:true})+'\n');
  process.exitCode=1;
 });
}
async function run(action,token,observationId=null){
 if(action==='validate')return runUnlocked(action,token);
 const lease=runtimeQuiescence.acquireAdmission(ROOT,'cursor-primary-task-runner:'+action);
 try{return await runUnlocked(action,token,observationId)}finally{lease.release()}
}
module.exports={run,driverOptionsFor,buildReceipt,validateTask,validateWorkspaceBinding,boundedFile,gateBatch,noReuse,userTranscript,
 userQueryMatches,submissionUiAck,validateNativeResumeCandidate,WORKSPACE};
