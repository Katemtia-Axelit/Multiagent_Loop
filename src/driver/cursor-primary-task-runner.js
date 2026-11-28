#!/usr/bin/env node
'use strict';
// Fixed, reviewable dispatcher for one task envelope JSON.
// No alternate transport, automatic retry, or edits to prior task records.
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {OneShotDispatcher,validateEnvelope}=require('./cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('./cursor-primary-cdp-driver.js');
const {checkProfile,label}=require('../core/cursor-model-profile.js');
const {acquireSharedCursorLock}=require('../core/cursor-shared-lock.js');
const {findCanonicalMembership,rowToken}=require('../core/batch-token-ownership.js');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const WORKSPACE='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
// 圆桌会议工作区。正式 dispatch 允许在受控白名单工作区执行，
// 每个工作区必须是一个真实目录（非符号链接）。
const APPROVED_WORKSPACES=new Map([
 [normWinPath('D:\\Axelit\\.工作\\人工智能实训'),'D:\\Axelit\\.工作\\人工智能实训']
]);
const APPROVED_WORKTREES=new Map([
 ['d:\\axelit\\.工作\\trae\\超级自动化学习工具-ar03','milestone/ar03-frontend-modularization']
]);
const INPUT_ROOT=path.join(ROOT,'envelopes');
const normWin=p=>path.win32.normalize(String(p||'')).toLowerCase();
function normWinPath(p){return path.win32.normalize(String(p||'')).toLowerCase()}
function validateWorkspaceBinding(value){
 const requested=normWin(value);
 if(requested===normWin(WORKSPACE))return [];
 // 圆桌会议等受控白名单工作区：必须是真实目录且非符号链接。
 const approved=APPROVED_WORKSPACES.get(requested);
 if(approved){
  try{
   const st=fs.lstatSync(approved);
   if(!st.isDirectory()||st.isSymbolicLink())return ['WORKSPACE_NOT_REAL_DIRECTORY'];
   const real=fs.realpathSync.native(approved);
   if(normWin(real)!==requested)return ['WORKSPACE_REALPATH_MISMATCH'];
   return [];
  }catch(err){return ['WORKSPACE_BINDING_UNVERIFIED:'+String(err.message||err).slice(0,140)]}
 }
 const expectedBranch=APPROVED_WORKTREES.get(requested);
 if(!expectedBranch)return ['WORKSPACE_NOT_ALLOWLISTED'];
 try{
  const st=fs.lstatSync(value);
  if(!st.isDirectory()||st.isSymbolicLink())return ['WORKSPACE_NOT_REAL_DIRECTORY'];
  const real=fs.realpathSync.native(value);
  if(normWin(real)!==requested)return ['WORKSPACE_REALPATH_MISMATCH'];
  const git=(args)=>cp.execFileSync('git.exe',['-C',real,...args],{encoding:'utf8',timeout:10000,windowsHide:true}).trim();
  const top=git(['rev-parse','--show-toplevel']);
  const branch=git(['branch','--show-current']);
  if(normWin(top)!==requested)return ['WORKTREE_TOPLEVEL_MISMATCH'];
  if(branch!==expectedBranch)return ['WORKTREE_BRANCH_MISMATCH'];
  const registry=cp.execFileSync('git.exe',['-C',WORKSPACE,'worktree','list','--porcelain'],{encoding:'utf8',timeout:10000,windowsHide:true});
  const registered=registry.split(/\r?\n\r?\n/).some(block=>{
   const lines=block.split(/\r?\n/);
   const p=lines.find(x=>x.startsWith('worktree '))?.slice(9);
   const b=lines.find(x=>x.startsWith('branch '))?.slice(7);
   return !!p&&normWin(p)===requested&&b==='refs/heads/'+expectedBranch;
  });
  if(!registered)return ['WORKTREE_NOT_REGISTERED'];
  return [];
 }catch(err){return ['WORKSPACE_BINDING_UNVERIFIED:'+String(err.message||err).slice(0,140)];}
}
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const exists=(dir,token)=>fs.existsSync(path.join(ROOT,dir,token+'.json'));
function check(ok,code){if(!ok)throw Error(code)}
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
 if(e?.contract_version!==3)fail('CONTRACT_VERSION_3_REQUIRED');
 if(e?.model_profile!==undefined)try{checkProfile(e.model_profile)}catch(err){fail(err.message)}
 if(!TOKEN.test(e?.task_token||''))fail('SAFE_TOKEN_REQUIRED');
 if(!['Agent','Ask','Plan','Debug'].includes(e?.mode)||e?.chat!=='NEW')fail('NEW_CURSOR_CHAT_AND_SUPPORTED_MODE_REQUIRED');
 if(e?.mode!=='Agent'&&e?.mutation!=='READ_ONLY')fail('NATIVE_MODE_REQUIRES_READ_ONLY');
 for(const issue of validateWorkspaceBinding(e?.workspace))fail(issue);
 if(!/^[A-Z0-9_]{10,110}$/.test(e?.batch_id||''))fail('BATCH_REQUIRED');
 if(!['ALLOW','READ_ONLY'].includes(e?.mutation))fail('MUTATION_INVALID');
 const scope=e?.write_scope;
 if(!Array.isArray(scope)||scope.length>8)fail('WRITE_SCOPE_INVALID');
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
 if(typeof e?.prompt!=='string'||e.prompt.length<300||e.prompt.length>9500)fail('PROMPT_INVALID');
 else {
  if(!e.prompt.startsWith('TASK_TOKEN: '+e.task_token+'\nTASK_ID: '+e.task_id+'\n'))fail('PROMPT_HEADER_INVALID');
  if(e.prompt.trimEnd().split(/\r?\n/).at(-1)!=='TASK_TOKEN: '+e.task_token)fail('PROMPT_TERMINAL_TOKEN_INVALID');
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
function noReuse(token,e){
 for(const dir of ['dispatches','collections','reviews','state/cursor-focus-free','state/dispatch-auto'])
  check(!exists(dir,token),'TOKEN_PREVIOUSLY_USED_NO_RETRY:'+dir);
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
function userTranscript(token,taskId,since,expectedPrompt){
 const dir=path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae','agent-transcripts');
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
  // The exact prompt transcript and final Handoff are bound asynchronously by the existing reconciler.
  return this.pendingSubmissionAck;
 }
}
// Shared receipt shape expected by controller-loop.js collect().
// Build only from a confirmed one-shot journal and the matching task contract.
function buildReceipt(e,j,digest,journalPath){
 const transcriptProof=j?.state==='CONFIRMED'&&j.confirmation==='CURSOR_USER_TRANSCRIPT_CONFIRMED'&&
  j.evidence?.kind==='CURSOR_USER_TRANSCRIPT'&&!!j.evidence.conversation_id;
 const uiAckProof=j?.state==='CONFIRMED'&&j.confirmation==='UNIQUE_CHAT_TOKEN_VISIBLE'&&
  j.evidence?.kind==='CURSOR_DOM_SUBMISSION_ACK'&&j.evidence.task_token===e?.task_token&&
  j.evidence.editor_empty===true&&j.evidence.token_visible_outside_composer===true&&
  Number.isInteger(j.evidence.token_nodes)&&j.evidence.token_nodes>=1;
 check(transcriptProof||uiAckProof,'PROOF_MISSING');
 check(j.task_token===e.task_token&&j.task_id===e.task_id&&
  j.requested_mode===e.mode&&j.verified_mode===e.mode,'RECEIPT_IDENTITY_OR_MODE_MISMATCH');
 return {schema_version:1,task_token:e.task_token,task_id:e.task_id,
  status:'SUBMITTED',workspace:e.workspace,chat:e.chat,
  requested_mode:e.mode,verified_mode:j.verified_mode,
  mutation:e.mutation,allowed_write_scope:e.write_scope,envelope_sha256:digest,
  conversation_id:j.evidence.conversation_id||null,transport_journal:journalPath,
  submission_proof:transcriptProof?'CURSOR_USER_TRANSCRIPT_CONFIRMED':'CURSOR_DOM_SUBMISSION_ACK',
  conversation_binding_pending:!j.evidence.conversation_id,
  final_handoff_pending:true,no_retry:true,
  model_profile:e.model_profile||null,model_label:e.model_profile?label(e.model_profile):null,
  updated_at:new Date().toISOString()};
}
async function run(action,token){
 check(['validate','preflight','send'].includes(action),'USAGE: validate|preflight|send TASK_TOKEN');
 const {file,e,digest}=readInput(token);
 gateBatch(e);noReuse(token,e);
 if(action==='validate')return {ok:true,stage:'VALIDATED',task_token:token,sha256:digest};
 const driver=new PrimaryProvenDriver({root:ROOT,workspace:e.workspace,modelProfile:e.model_profile||null});
 driver.expectedToken=token;driver.expectedTaskId=e.task_id;driver.expectedPrompt=e.prompt;
 try {
  // Parameter selection is a verified preflight mutation under the existing shared UI lock.
  if(e.model_profile){
   const lease=await acquireSharedCursorLock(ROOT,e.task_token,{waitMs:800});
   try{await withTimeout(driver.configureModelProfile(),35000,'MODEL_PROFILE_PREFLIGHT_TIMEOUT')}
   finally{await lease.release()}
  }
  const dispatcher=new OneShotDispatcher({root:ROOT,driver});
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
 run(process.argv[2],process.argv[3]).then(o=>{
  process.stdout.write(JSON.stringify(o,null,2)+'\n');if(!o.ok)process.exitCode=2;
 }).catch(err=>{
  process.stdout.write(JSON.stringify({ok:false,error:String(err.message||err).slice(0,450),no_retry:true})+'\n');
  process.exitCode=1;
 });
}
module.exports={run,buildReceipt,validateTask,validateWorkspaceBinding,boundedFile,gateBatch,noReuse,userTranscript,userQueryMatches,submissionUiAck,WORKSPACE};
