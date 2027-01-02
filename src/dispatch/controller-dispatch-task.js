#!/usr/bin/env node
'use strict';
/*
 * Cursor Controller: parameterized, single-command task submission.
 *
 * Inputs: dispatch-plans/<TOKEN>.json + dispatch-prompts/<TOKEN>.md.
 * Never replaces the official primary task runner; it only invokes
 * its existing validate / preflight / send commands.
 *
 * CLI:
 *   node controller-dispatch-task.js guide           # read-only task-mode guidance
 *   node controller-dispatch-task.js plan TOKEN
 *   node controller-dispatch-task.js prepare TOKEN
 *   node controller-dispatch-task.js preflight TOKEN
 *   node controller-dispatch-task.js run TOKEN
 *   node controller-dispatch-task.js arm-build TOKEN
 *   node controller-dispatch-task.js inspect-failed-build TOKEN
 *   node controller-dispatch-task.js settle-failed-build TOKEN
 *
 * run = prepare -> validate -> preflight -> durable SEND_INTENT -> send.
 * arm-build binds the confirmed PlanReady event before a separate Build UI action.
 * Optional manifest mode=Ask|Plan|Debug|Agent (default Agent).
 * Native non-Agent modes are READ_ONLY and still require Batch/Token if using run.
 * A failed or uncertain SEND must NEVER be automatically replayed.
 */
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto'),os=require('os');
const { DATA_ROOT: ROOT, CODE_ROOT, TRACE_ROOT, PROJECTS_ROOT } = require('../core/paths.js');
const { MAX_WRITE_SCOPE_FILES } = require('../core/scope-policy.js');
const derivedScope=require('../transport/derived-build-scope-store.js');
const existingScope=require('../transport/approved-frozen-existing-scope.js');
const {
 readEffectiveAgyPlan,
 verifyAgyRecoveryWorkspace,
 readEffectiveAgyDispatch,
 recoverAgyPublicPlan,
 classifyAgyPublicOutput,
 retainAgyPartialHandoff,
 PARTIAL_HANDOFF_CLASSIFICATIONS
}=require('../core/agy-public-plan-recovery.js');
const runInheritance=require('../transport/run-artifact-inheritance.js');
const firstHook=require('../core/first-hook-profile.js');
const {reviewedPlan,reviewedRevisionForBinding,reviewedPlanForStoppedArchive}=require('../core/reviewed-plan-evidence.js');
const continuationContract=require('../core/wake-continuation-contract.js');
const {classifySlotContinuation}=require('../core/cursor-terminal-evidence.js');
const phasePaths=require('../core/phase-result-paths.js');
const {selectBoundPlan}=require('../core/plan-artifact-proof.js');
const {validateTask,WORKSPACE}=require('../driver/cursor-primary-task-runner.js');
const agyContract=require('../core/agy-cli-contract.js');
const agySupplement=require('../core/reviewed-agy-plan-supplement.js');
const agyDriver=require('../driver/agy-cli-driver.js');
const agyRunner=require('../driver/agy-primary-task-runner.js');
const {PrimaryCursorCDPDriver,strictPlanBuildPageProbe}=require('../driver/cursor-primary-cdp-driver.js');
const {findCanonicalMembership,rowToken}=require('../core/batch-token-ownership.js');
const {checkProfile}=require('../core/cursor-model-profile.js');
const {validateControllerIdentity,canonicalControllerIdentity,controllerIdentityEqual,validateSafeBoundary}=require('../core/controller-client-identity.js');
const {evaluateControllerAction}=require('../core/controller-quota-policy.js');
const {readControllerControlState,checkIsolatedDataRoot,readIsolatedDeputyDispatch,computeRunnerManifestSha256}=require('../dispatcher/message-store.js');
const {verifyStoredDispatchReceiptEvidence}=require('../transport/dispatch-receipt-evidence.js');
const {workspacePath,workspaceIdFor,workspaceIds}=require('../core/workspace-registry.js');
const runtimeQuiescence=require('../core/runtime-quiescence.js');
const poolStore=require('../core/worker-pool-store.js');
const poolContract=require('../core/worker-resource-pool.js');
const targetContract=require('../core/worker-resource-target.js');
const registry=require('../core/workspace-registry.js');
const isolatedHookBinding=require('../core/isolated-hook-binding.js');
const {observedBuildDeviationEvidence,verifyReviewedBuildSettlement}=require('../core/reviewed-build-evidence.js');
const {activeBindingPath,taskBindingPath,forceArchivePath,readActiveBinding,readTaskBinding,
 readActiveBindingForTask,writeTaskBinding,writeActiveBinding,
 archiveActiveBinding,bindingDigest,scopedBinding,legacyActiveBinding,readCompatibilityPointer}=require('../core/cursor-wake-binding-store.js');
const TOKEN=/^[A-Z0-9_]{12,110}$/;
const BATCH=/^[A-Z0-9_]{10,110}$/;
const TASK_ID=/^[A-Z0-9-]{10,110}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function canonicalWorkspacePath(value){
 if(typeof value!=='string'||!value.trim())return null;
 const cursorDrivePath=value.match(/^\/([a-z]):[\\/](.*)$/i);
 const normalized=cursorDrivePath
  ?cursorDrivePath[1]+':\\'+cursorDrivePath[2].replace(/[\\/]+/g,'\\')
  :value;
 return path.resolve(normalized).toLowerCase();
}
const ACTIONS=new Set(['guide','plan','prepare','preflight','run','arm-build','invoke-build','recover-pre-click-build',
 'review-agy-plan-supplement','inspect-agy-partial-handoff','retain-agy-partial-handoff',
 'inspect-accepted-recovered-agy-lease','resume-accepted-recovered-agy-lease',
 'ack-manual-plan-ready','record-recipient-wake','inspect-failed-build','settle-failed-build',
 'inspect-pre-submit-failure','settle-pre-submit-failure','inspect-binding-scope','resolve-task-token',
 'inspect-confirmed-plan','recover-confirmed-plan','review-frozen-driver-bootstrap','review-recorded-plan','inspect-observed-build','settle-observed-build','force-archive-stopped-binding','release-archived-task-slot','inspect-stopped-direct-agent','release-stopped-direct-agent','settle-task-slot','freeze-build-scope','review-first-hook','inspect-first-hook','notify-first-hook','continue-first-hook']);
ACTIONS.add('inspect-frozen-existing-scope');
ACTIONS.add('review-frozen-existing-scope');
ACTIONS.add('restore-codex-isolated-hook');
// guide and plan are read-only. Native modes share the verified one-shot UI path;
// they do not waive the existing Batch/Token lifecycle when sent via run.
const GUIDE={
 Ask:'Use native Ask for code discovery, implementation tracing, or factual read-only research. Usually use the Cursor UI without a formal Batch unless auditable collection is needed.',
 Plan:'Use native Plan for architecture and migration options. Prefer Extra High for consequential cross-domain design; Max for exceptionally difficult decisions with clear expected value.',
 Debug:'Use native Debug when the root cause is uncertain. Reproduce and narrow the fault before authorizing implementation.',
 Agent:'Use Agent for scoped implementation or formal audited deliverables. Prefer None/Low when the contract is precise; upgrade effort for uncertain/high-impact changes.'
};
const MANIFEST_FIELDS=new Set(['schema_version','task_token','task_id','batch_id','batch_title',
  'create_batch_if_missing','purpose','model_profile','plan_model_profile','build_model_profile',
  'allowed_write_files','deliverables',
  'mutation','max_tool_calls','max_debug_cycles','mode','workspace','plan_token',
  'build_mutation','build_allowed_write_files','build_scope_policy','first_hook_observation',
  'run_artifact_inheritance',
 'resolves_prior_task_token','codex_thread_id','codex_thread_title','codex_wake_receipt_only',
 'codex_wake_disposition','executor','executor_fallback','worker_id',
 'controller_identity','controller_switch_evidence','isolated_deputy_dispatch','isolated_codex_callback']);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const shaFile=f=>sha(fs.readFileSync(f));
function codexWakeDisposition(m,hasExplicitTarget){
 assert(m.codex_wake_receipt_only===undefined||typeof m.codex_wake_receipt_only==='boolean',
  'INVALID_CODEX_WAKE_RECEIPT_ONLY');
 assert(m.codex_wake_receipt_only!==true||hasExplicitTarget,'RECEIPT_ONLY_REQUIRES_EXPLICIT_CODEX_TARGET');
 const value=m.codex_wake_disposition;
 assert(value===undefined||['CONTINUE_EXISTING_TASK','RECEIPT_ONLY_PROBE'].includes(value),
  'INVALID_CODEX_WAKE_DISPOSITION');
 if(value==='RECEIPT_ONLY_PROBE'){
  assert(m.codex_wake_receipt_only===true,'RECEIPT_ONLY_PROBE_MUST_BE_EXPLICIT');
  assert(hasExplicitTarget,'RECEIPT_ONLY_REQUIRES_EXPLICIT_CODEX_TARGET');
  return {value,source:'MANIFEST'};
 }
 assert(m.codex_wake_receipt_only!==true,'RECEIPT_ONLY_DISPOSITION_REQUIRED');
 return {value:'CONTINUE_EXISTING_TASK',source:value===undefined?'DEFAULT':'MANIFEST'};
}
function fail(code){throw Error(code)}
function assert(b,code){if(!b)fail(code)}
// Legacy manifests keep using model_profile for both phases. Plan tasks may
// override either phase explicitly; the Plan profile remains the task envelope
// profile because it is the model used by the initial, one-shot submission.
function phaseProfiles(m){
 const plan=m.plan_model_profile||m.model_profile||m.build_model_profile;
 const build=m.build_model_profile||m.model_profile||m.plan_model_profile;
 assert(plan&&build,'MODEL_PROFILE_REQUIRED');
 if(m.executor==='agy-cli'){
  agyContract.resolveAgyProfile(plan);agyContract.resolveAgyProfile(build);
 }else{checkProfile(plan);checkProfile(build)}
 // Plan needs its own Hook identity. Build is checked before it is armed.
 if(m.first_hook_observation!==undefined)assert(m.mode==='Plan'&&Array.isArray(m.first_hook_observation)&&
  m.first_hook_observation.length>0&&m.first_hook_observation.length<=2&&
  new Set(m.first_hook_observation).size===m.first_hook_observation.length&&
  m.first_hook_observation.every(x=>['PlanReady','BuildComplete'].includes(x)),'FIRST_HOOK_OPT_IN_INVALID');
 if(m.mode==='Plan'&&m.executor!=='agy-cli')hookFor(m,'PlanReady',ROOT,true)
 if(m.mode!=='Plan')assert(!m.plan_model_profile&&!m.build_model_profile,
  'PHASE_MODEL_PROFILES_REQUIRE_PLAN_MODE');
 return {plan,build};
}
function planProfile(m){return phaseProfiles(m).plan}
function buildProfile(m){return phaseProfiles(m).build}
function filename(dir,token,ext){
 assert(TOKEN.test(token),'INVALID_TOKEN');
 return path.join(ROOT,dir,token+ext);
}
function readLocal(dir,token,ext,maxBytes){
 const f=filename(dir,token,ext);
 const stat=fs.lstatSync(f);
 assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=maxBytes,
  'INPUT_NOT_REGULAR_BOUNDED_FILE');
 return fs.readFileSync(f,'utf8');
}
function parseManifest(raw,token){
 const m=JSON.parse(raw);
 assert(m&&typeof m==='object'&&!Array.isArray(m),'INVALID_MANIFEST');
 for(const k of Object.keys(m))assert(MANIFEST_FIELDS.has(k),'UNKNOWN_MANIFEST_KEY:'+k);
 // These profiles are AGY-only. Existing Cursor and explicitly selected tasks
 // retain their original executor; never switch a submitted task.
 const requested=m.plan_model_profile||m.model_profile||m.build_model_profile;
 if(m.executor===undefined&&requested?.context==='default'&&
    ['Gemini Helium','Gemini Hydrogen','Claude Opus 5.5','Claude Sonnet 5.5'].includes(requested.model))
  m.executor='agy-cli';
 assert(m.schema_version===1&&m.task_token===token,'MANIFEST_IDENTITY_MISMATCH');
 assert(typeof m.task_id==='string'&&TASK_ID.test(m.task_id),'INVALID_TASK_ID');
 assert(typeof m.batch_id==='string'&&BATCH.test(m.batch_id),'INVALID_BATCH_ID');
 assert(typeof m.purpose==='string'&&m.purpose.trim().length>=12,'PURPOSE_REQUIRED');
 assert(m.create_batch_if_missing===undefined||typeof m.create_batch_if_missing==='boolean',
  'INVALID_CREATE_BATCH_FLAG');
 assert(m.workspace===undefined||(typeof m.workspace==='string'&&m.workspace.trim().length>0),
  'INVALID_WORKSPACE');
 assert(m.executor===undefined||['cursor','agy-cli'].includes(m.executor),'INVALID_EXECUTOR');
 assert(m.executor_fallback===undefined||['NONE','CURSOR_NEXT_TASK_ONLY'].includes(m.executor_fallback),'INVALID_EXECUTOR_FALLBACK');
 assert(m.worker_id===undefined||(typeof m.worker_id==='string'&&poolContract.ID.test(m.worker_id)),'INVALID_WORKER_ID');
 if(m.controller_identity!==undefined){
  const ctrlCheck=validateControllerIdentity(m.controller_identity,{requireExecutionControl:true,requireSessionId:true});
  assert(ctrlCheck.ok,ctrlCheck.code);
  m.controller_identity=ctrlCheck.normalized;
  if(ctrlCheck.normalized.client_kind==='agy-cli'){
   assert(m.codex_thread_id!==undefined,'AGY_CONTROLLER_REQUIRES_ORIGINAL_CODEX_TARGET');
  }
 }
 if(m.controller_switch_evidence!==undefined){
  assert(m.controller_switch_evidence&&typeof m.controller_switch_evidence==='object'&&
   !Array.isArray(m.controller_switch_evidence),'INVALID_CONTROLLER_SWITCH_EVIDENCE');
 }
 if(m.isolated_codex_callback!==undefined){
  const iso=m.isolated_codex_callback;
  assert(iso&&typeof iso==='object'&&!Array.isArray(iso)&&
   Object.keys(iso).sort().join(',')==='previous_hooks_sha256,schema_version'&&
   iso.schema_version===1&&/^[A-F0-9]{64}$/.test(iso.previous_hooks_sha256||'')&&
   m.isolated_deputy_dispatch===undefined&&m.executor==='cursor'&&m.mode==='Plan'&&
   m.controller_identity?.client_kind==='codex'&&m.controller_identity?.role_mode==='EXECUTION_CONTROL'&&
   m.controller_identity?.session_id===m.codex_thread_id&&typeof m.worker_id==='string',
   'CODEX_NATIVE_CALLBACK_CONTRACT_INVALID_NO_SEND');
 }
 if(m.isolated_deputy_dispatch!==undefined){
  const iso=m.isolated_deputy_dispatch;
  assert(iso&&typeof iso==='object'&&!Array.isArray(iso),'ISOLATED_DEPUTY_DISPATCH_INVALID');
  assert(iso.schema_version===1&&iso.mode==='ISOLATED_DEPUTY_DISPATCH','ISOLATED_DEPUTY_SCHEMA_INVALID');
  assert(UUID.test(iso.message_id||''),'ISOLATED_DEPUTY_MESSAGE_ID_INVALID');
  assert(typeof iso.request_id==='string'&&TOKEN.test(iso.request_id),'ISOLATED_DEPUTY_REQUEST_ID_INVALID');
  assert(iso.task_id===m.task_id&&iso.task_token===m.task_token,'ISOLATED_DEPUTY_TASK_IDENTITY_MISMATCH');
  assert(safePlanToken(iso.plan_token)&&iso.plan_token!==m.task_token,'ISOLATED_DEPUTY_PLAN_TOKEN_INVALID');
  if(m.plan_token!==undefined)assert(iso.plan_token===m.plan_token,'ISOLATED_DEPUTY_PLAN_TOKEN_MISMATCH');
  assert(/^[A-F0-9]{64}$/.test(iso.decision_sha256||''),'ISOLATED_DEPUTY_DECISION_SHA256_INVALID');
  assert(m.controller_identity?.client_kind==='agy-cli'&&m.controller_identity?.role_mode==='EXECUTION_CONTROL',
   'ISOLATED_DEPUTY_CONTROLLER_IDENTITY_REQUIRED');
  assert((m.executor||'cursor')==='cursor','ISOLATED_DEPUTY_REQUIRES_CURSOR_RUNNER');
 }
 assert(m.resolves_prior_task_token===undefined||safePlanToken(m.resolves_prior_task_token),
  'INVALID_PRIOR_TASK_RESOLUTION_TOKEN');
 const hasCodexThreadId=m.codex_thread_id!==undefined;
 const hasCodexThreadTitle=m.codex_thread_title!==undefined;
 assert(hasCodexThreadId===hasCodexThreadTitle&&(!hasCodexThreadId||
  (UUID.test(m.codex_thread_id)&&typeof m.codex_thread_title==='string'&&
   m.codex_thread_title.trim().length>0&&m.codex_thread_title.length<=180)),
  'INVALID_CODEX_WAKE_TARGET_OVERRIDE');
 codexWakeDisposition(m,hasCodexThreadId);
 if(m.create_batch_if_missing){
  assert(typeof m.batch_title==='string'&&m.batch_title.length>=12&&m.batch_title.length<=200,
    'BATCH_TITLE_REQUIRED');
 }
 assert(m.mutation==='ALLOW'||m.mutation==='READ_ONLY','INVALID_MUTATION');
 assert(m.mode===undefined||['Agent','Ask','Plan','Debug'].includes(m.mode),'UNSUPPORTED_CURSOR_MODE');
 assert((m.mode===undefined||m.mode==='Agent')||m.mutation==='READ_ONLY','NATIVE_MODE_REQUIRES_READ_ONLY');
 const isAgyDirect=agyContract.isAgyDirectAgent({executor:m.executor,mode:m.mode||'Agent'});
 if(isAgyDirect){
  assert(m.plan_token===undefined,'AGY_DIRECT_AGENT_PLAN_TOKEN_FORBIDDEN');
  assert(m.mutation==='ALLOW','AGY_DIRECT_AGENT_REQUIRES_ALLOW_MUTATION');
 }
 assert(Array.isArray(m.allowed_write_files)&&m.allowed_write_files.length<=MAX_WRITE_SCOPE_FILES,
  'WRITE_FILE_LIST_INVALID');
 if(isAgyDirect)
  assert(m.allowed_write_files.length>0,'AGY_DIRECT_AGENT_WRITE_SCOPE_INVALID');
 const hasBuildMutation=m.build_mutation!==undefined;
 const hasBuildScope=m.build_allowed_write_files!==undefined;
 assert(hasBuildMutation===hasBuildScope,'BUILD_WRITE_PROFILE_INCOMPLETE');
 if(hasBuildMutation){
  assert(m.mode==='Plan'&&m.mutation==='READ_ONLY'&&m.allowed_write_files.length===0,
   'BUILD_WRITE_PROFILE_REQUIRES_READONLY_PLAN');
  assert(m.build_mutation==='ALLOW'||m.build_mutation==='READ_ONLY','BUILD_MUTATION_INVALID');
  assert(Array.isArray(m.build_allowed_write_files)&&m.build_allowed_write_files.length<=MAX_WRITE_SCOPE_FILES,
   'BUILD_WRITE_FILE_LIST_INVALID');
 }
 if(m.build_scope_policy!==undefined){
  assert(m.mode==='Plan'&&m.mutation==='READ_ONLY'&&!m.allowed_write_files.length&&!hasBuildMutation,
   'DERIVED_SCOPE_REQUIRES_READONLY_PLAN');
  derivedScope.validatePolicy(m.build_scope_policy);
 }
 assert(Array.isArray(m.deliverables),'DELIVERABLES_REQUIRED');
 assert(Number.isInteger(m.max_tool_calls)&&Number.isInteger(m.max_debug_cycles),
  'BUDGETS_MUST_BE_INTEGERS');
 if(m.run_artifact_inheritance!==undefined){
  const checkRes=runInheritance.validateInheritanceContract(m.run_artifact_inheritance,{
   currentTaskToken:m.task_token,
   currentWorkspace:m.workspace===undefined?WORKSPACE:m.workspace,
   mutation:m.mutation,
   writeScope:m.allowed_write_files,
   buildAllowedWriteFiles:m.build_allowed_write_files,
   hasDerivedScopePolicy:Boolean(m.build_scope_policy)
  });
  assert(checkRes.ok,checkRes.issues[0]||'INHERITANCE_CONTRACT_INVALID');
 }
 phaseProfiles(m);
 return m;
}
function contract(m,body,{root=ROOT}={}){
 assert(typeof body==='string'&&body.trim().length>=160,'PROMPT_BODY_TOO_SHORT');
 assert(!body.includes('TASK_TOKEN: '+m.task_token),'BODY_MUST_NOT_CONTAIN_TASK_TOKEN_MARKER');
 if((m.mode||'Agent')==='Plan')
  assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 const scope=m.allowed_write_files;
 const hasBuildMutation=m.build_mutation!==undefined;
 const buildWriteProfile={mutation:m.build_mutation||'READ_ONLY',
  write_scope:m.build_allowed_write_files||[]};
 const footer='TASK_TOKEN: '+m.task_token;
 const profiles=phaseProfiles(m);
 const isAgyPlan=m.executor==='agy-cli'&&m.mode==='Plan';
 const isAgyDirectAgent=m.executor==='agy-cli'&&(m.mode||'Agent')==='Agent';
 const planDirective=isAgyPlan?[
  'AGY Plan 响应为只读，不得修改工作区文件。',
  'HEADLESS EXECUTION CONSTRAINT: Do NOT call run_command or any shell tool in this headless context. Use read_file only; defer any necessary commands or tests to the Controller after review. Tool permissions still apply; do NOT self-approve or bypass permissions. If any tool call is denied or unavailable, stop immediately and emit a visible final response reporting limitations without claiming success.',
  '最终可见响应必须包含本任务 TASK_ID: '+m.task_id+' 与 TASK_TOKEN: '+m.task_token+'。',
  '最终可见响应的最后一行必须严格为：PLAN_TOKEN: '+m.plan_token+'（不得把 TASK_TOKEN 放在最后一行，不得改写、拆分或重复该 PLAN_TOKEN）。',
  '本次 Plan 使用 '+JSON.stringify(profiles.plan)+'；后续 Build 由 Runner 在同一会话经显式评审后以 '+
   JSON.stringify(profiles.build)+' 执行，不要自行替换模型。'
 ].join('\n')+'\n':(m.mode==='Plan')?[
  '原生 Plan 文件必须包含本任务 TASK_ID 与 TASK_TOKEN。',
  'Plan 文件最后一行必须严格为：PLAN_TOKEN: '+m.plan_token,
  '最后一行之外不得改写、拆分或重复该 PLAN_TOKEN。',
  '本次 Plan 使用 '+JSON.stringify(profiles.plan)+'；后续 Build 由 Runner 切换并核验 '+
   JSON.stringify(profiles.build)+'，不要自行替换模型。'
 ].join('\n')+'\n':'';
 const agentDirective=isAgyDirectAgent?[
  'AGY 直接 Agent（accept-edits 新会话）硬约束：仅允许修改已授权写范围内的文件：'+JSON.stringify(scope)+'，须保留工作区已有其他修改。',
  'HEADLESS EXECUTION CONSTRAINT: Do NOT call run_command or any shell tool in this headless context. Use only file reading/editing tools and defer all command/test execution to the Controller. If any tool call is denied or unavailable, stop immediately and emit a visible final response reporting actual changes and limitations.',
  'CRITICAL OUTPUT REQUIREMENT: The final line of your response MUST be plain unformatted text (no markdown, no backticks, no quotes, no bullets, no trailing punctuation, and no lines after it) matching this exact line:',
  'TASK_TOKEN: '+m.task_token
 ].join('\n')+'\n':'';
 const phasePermissionNotice=m.build_scope_policy
  ?'Plan 只读。仅在以下已授权模块内探索，禁止路径为 '+JSON.stringify(m.build_scope_policy.forbidden_paths)+
   '。模块 '+JSON.stringify(m.build_scope_policy.modules)+'。Build 最多 32 个精确文件，须由控制器审查并冻结。'
  :hasBuildMutation
  ?'Plan 阶段为只读。仅当 Codex 审阅并调用 Build 后，Build 阶段才可按独立授权修改以下文件：'+
   JSON.stringify(buildWriteProfile.write_scope)+'；Build mutation='+buildWriteProfile.mutation+'。'
  :'任务执行硬约束：仅允许写入以下文件：'+JSON.stringify(scope)+'。';
 const protectedNotice=[
  phasePermissionNotice,
  '除此以外全部只读，尤其不得修改 src/notes/**、data/**、config/config.json、凭据、',
  '历史任务/Batch证据或 Controller 工具链。不得使用 git reset/clean。',
  '不得调用内部子代理。测试尽量使用 synthetic/tempfile，严格报告 PASS/FAIL/SKIP。',
  ...(isAgyPlan
   ?['最终可见响应必须列出计划范围、接口、不变量与风险；最后一行严格写 PLAN_TOKEN: '+m.plan_token+'（不要把 TASK_TOKEN 写在最后一行）。']
   :['最终 Historical Handoff 必须列出实际修改文件、测试证据、工具调用数、',
     '未完成事项与风险；最后一行严格写原始 TASK_TOKEN。'])
 ].join('\n');
 const inheritanceSpec=m.run_artifact_inheritance
  ?runInheritance.validateInheritanceContract(m.run_artifact_inheritance,{
   currentTaskToken:m.task_token,
   currentWorkspace:m.workspace===undefined?WORKSPACE:m.workspace,
   mutation:m.mutation,
   writeScope:scope,
   buildAllowedWriteFiles:m.build_allowed_write_files,
   hasDerivedScopePolicy:Boolean(m.build_scope_policy)
  }):null;
 if(inheritanceSpec)assert(inheritanceSpec.ok,inheritanceSpec.issues[0]||'INHERITANCE_CONTRACT_INVALID');
 const inheritanceSection=inheritanceSpec
  ?runInheritance.renderInheritancePromptSection(inheritanceSpec.normalized,null,{root,taskToken:m.task_token}):null;
 const prompt='TASK_TOKEN: '+m.task_token+'\nTASK_ID: '+m.task_id+'\n'+
  (m.mode==='Plan'?'PLAN_TOKEN: '+m.plan_token+'\n':'')+'\n'+planDirective+agentDirective+
  (m.build_scope_policy?'在 Plan 内输出唯一 build-scope-proposal-v1 围栏 JSON，字段 schema_version:1、files（每项 path、intent:ADD|MODIFY|DELETE、owner、reason）、interfaces（行为与依赖说明数组）、invariants（验收不变量数组）。逐项列出精确路径。仅为提议，不授予写权。\n':'')+
  protectedNotice+'\n\n'+(inheritanceSection?inheritanceSection+'\n\n':'')+body.trim()+'\n\n'+footer;
 const e={
  schema_version:1,contract_version:3,task_id:m.task_id,task_token:m.task_token,
  workspace:m.workspace===undefined?WORKSPACE:m.workspace,mode:m.mode||'Agent',chat:'NEW',mutation:m.mutation,
  subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
  batch_id:m.batch_id,purpose:m.purpose,model_profile:profiles.plan,
  deliverables:m.deliverables,write_scope:scope,
  execution_budget:{max_tool_calls:m.max_tool_calls,max_debug_cycles:m.max_debug_cycles},
  ...(inheritanceSpec?{run_artifact_inheritance:inheritanceSpec.normalized}:{}),
  prompt
 };
 if(e.mode==='Plan'){
  e.phase_model_profiles={plan:profiles.plan,build:profiles.build};
  if(hasBuildMutation)e.phase_write_profiles={plan:{mutation:'READ_ONLY',write_scope:[]},build:buildWriteProfile};
 }
 if(m.build_scope_policy)e.derived_build_scope=m.build_scope_policy;
 if(m.first_hook_observation)e.first_hook_observation=m.first_hook_observation;
 if(m.executor==='agy-cli'){
  e.executor='agy-cli';
  if(m.executor_fallback)e.executor_fallback=m.executor_fallback;
  if(m.worker_id)e.worker_id=m.worker_id;
 }
 if(m.controller_identity!==undefined){
  e.controller_identity=canonicalControllerIdentity(m.controller_identity);
  if(m.isolated_codex_callback!==undefined) e.origin_controller=e.controller_identity;
  if(e.controller_identity.client_kind==='agy-cli'){
   e.origin_controller={
    logical_controller_id:e.controller_identity.logical_controller_id,
    client_kind:'codex',
    session_id:m.codex_thread_id,
    controller_class:e.controller_identity.controller_class,
    role_mode:'EXECUTION_CONTROL'
   };
  }
 }
 const issues=[...validateTask(e),...agyContract.validateAgyTaskContract(m,e)];
 assert(!issues.length,'INVALID_CONTRACT:'+issues.join(','));
 return e;
}
function load(token){
 const m=parseManifest(readLocal('dispatch-plans',token,'.json',18000),token);
 const p=readLocal('dispatch-prompts',token,'.md',18000);
 return {m,e:contract(m,p)};
}
function jsonFile(dir,token){
 return filename(dir,token,'.json');
}
function readMaybe(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}
 catch(err){if(err.code==='ENOENT')return null;throw err}}
function readBatch(id,root=ROOT){
 const f=path.join(root,'batch-ledgers',id+'.json');
 return readMaybe(f);
}
function guardUnused(token,e){
 for(const d of ['dispatches','collections','reviews','state/cursor-focus-free']){
  assert(!fs.existsSync(jsonFile(d,token)),'TOKEN_ALREADY_USED_NO_RETRY:'+d);
 }
 const intent=jsonFile('state/dispatch-auto',token);
 assert(!fs.existsSync(intent),'AUTOMATOR_SEND_INTENT_EXISTS_NO_RETRY');
 const state=readMaybe(jsonFile('state',token));
 assert(!state||state.state==='READY','TOKEN_ALREADY_USED_NO_RETRY:state');
 if(state)assert(state.task_token===token,'EXISTING_STATE_IDENTITY_MISMATCH');
 const task=readMaybe(jsonFile('tasks',token));
 if(task){
  assert(task.task_token===token&&task.task_id===e?.task_id&&task.batch_id===e?.batch_id,
   'EXISTING_TASK_IDENTITY_MISMATCH');
  const a={...task},b={...e};delete a.created_at;delete b.created_at;
  assert(JSON.stringify(a)===JSON.stringify(b),'EXISTING_TASK_CONTRACT_MISMATCH');
 }
}
function checkBatch(m,allowAbsent){
 const memberships=findCanonicalMembership(ROOT,m.task_token);
 assert(memberships.length<=1,'TASK_TOKEN_CANONICAL_MEMBERSHIP_DUPLICATE');
 if(memberships.length===1){
  assert(memberships[0].batch_id===m.batch_id,'TASK_TOKEN_GLOBAL_COLLISION:'+memberships[0].batch_id);
  assert(!memberships[0].legacy_token,'TASK_TOKEN_LEGACY_ROW_NOT_REUSABLE');
 }
 const batch=readBatch(m.batch_id);
 if(!batch){
  assert(allowAbsent&&m.create_batch_if_missing===true,'BATCH_NOT_FOUND');
  assert(memberships.length===0,'TASK_TOKEN_GLOBAL_COLLISION');
  return {needsCreate:true,taskRegistered:false};
 }
 assert(batch.batch_id===m.batch_id&&batch.status==='OPEN','BATCH_NOT_OPEN');
 const tasks=batch.tasks||[];
 const own=tasks.filter(x=>rowToken(x)===m.task_token);
 assert(own.length<=1,'TASK_BATCH_DUPLICATE');
 assert(tasks.every(x=>rowToken(x)===m.task_token||!!x.resolution),
  'OTHER_BATCH_TASK_UNRESOLVED');
 if(own.length)assert(own[0].task_id===m.task_id&&!own[0].resolution&&
  (own[0].purpose||'')===m.purpose&&(own[0].parent_token||null)===null&&
  tasks.at(-1)===own[0],'TASK_BATCH_CONFLICT');
 assert((memberships.length===1)===(own.length===1),'TASK_TOKEN_GLOBAL_MEMBERSHIP_MISMATCH');
 return {needsCreate:false,taskRegistered:own.length===1};
}
function invoke(script,args){
 const child=cp.spawnSync(process.execPath,[siblingScript(script),...args],{
  encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:2*1024*1024,
  cwd:CODE_ROOT,env:{...process.env,CONTROLLER_LOOP_ROOT:ROOT}
 });
 assert(!child.error,'CHILD_FAILED:'+String(child.error?.message));
 assert(child.status===0,'CHILD_NONZERO:'+script+':'+String(child.stdout||child.stderr).slice(0,850));
 let result;
 try{result=JSON.parse(child.stdout)}catch{fail('CHILD_JSON_INVALID:'+script)}
 assert(result.ok===true,'CHILD_NOT_OK:'+script+':'+JSON.stringify(result).slice(0,650));
 return result;
}
function siblingScript(script,dataRoot=ROOT){
 // Runtime records live outside the repository, but dispatch behavior must
 // come from this checkout's reviewed source. The installed legacy runner in
 // DATA_ROOT can have a stale workspace allowlist and diverge from this repo.
 if(script==='cursor-primary-task-runner.js'||script==='agy-primary-task-runner.js')
  return path.join(CODE_ROOT,'src','driver',script);
 return path.join(dataRoot,script);
}
function ensureEnvelope(e){
 const f=jsonFile('envelopes',e.task_token);
 const canonical=JSON.stringify(e,null,2)+'\n';
 if(fs.existsSync(f)){
  const s=fs.lstatSync(f);
  assert(s.isFile()&&!s.isSymbolicLink(),'ENVELOPE_NOT_REGULAR');
  assert(fs.readFileSync(f,'utf8')===canonical,'ENVELOPE_EXISTS_DIFFERENT_NO_OVERWRITE');
  return {file:f,created:false};
 }
 fs.mkdirSync(path.dirname(f),{recursive:true});
 fs.writeFileSync(f,canonical,{encoding:'utf8',flag:'wx'});
 return {file:f,created:true};
}
function verifyTaskInheritance(root,e,{requireSnapshot=true,requireSuccessorOwnership=false}={}){
 if(!e?.run_artifact_inheritance)return null;
 const verification=runInheritance.verifyInheritanceOnDisk({
  root,
  spec:e.run_artifact_inheritance,
  workspace:e.workspace,
  currentTaskToken:e.task_token,
  requireSuccessorOwnership:requireSuccessorOwnership&&poolEnabled(root),
  baselineFn:derivedScope.baseline,
  safeFileFn:derivedScope.safeFile,
  taskContractContext:{
   mutation:e.mutation,
   writeScope:e.write_scope,
   buildAllowedWriteFiles:e.phase_write_profiles?.build?.write_scope,
   hasDerivedScopePolicy:Boolean(e.derived_build_scope)
  }
 });
 assert(verification.ok,verification.code||'INHERITANCE_VERIFICATION_FAILED');
 if(requireSnapshot){
  const snapshot=runInheritance.verifyInheritanceSnapshot({root,spec:e.run_artifact_inheritance,taskToken:e.task_token});
  verification.snapshot_sha256=snapshot.sha256;
 }
 return verification;
}
function inspectAgyPartialHandoff(m,e,{root=ROOT}={}){
 const classified=classifyAgyPublicOutput(root,m.task_token,{...m,workspace:e.workspace});
 return {stage:'AGY_PARTIAL_HANDOFF_INSPECTED_READ_ONLY',no_retry:true,...classified};
}
function retainAgyPartialHandoffRecord(m,e,eventsSha256,{root=ROOT,
 occupancyProbe=probeOperatorArchiveOccupancy,pidAliveProbe=null,now=()=>new Date()}={}){
 assert(TOKEN.test(m?.task_token||'')&&/^[A-F0-9]{64}$/.test(eventsSha256||''),
  'AGY_PARTIAL_HANDOFF_ARGS_INVALID');
 const occupancy=occupancyProbe(root,m.task_token);
 assert(occupancy?.matching_task_process_count===0&&occupancy?.shared_ui_lease_available===true,
  'AGY_PARTIAL_HANDOFF_ACTIVE_WRITER');
 const journal=readMaybe(path.join(root,'state','agy-cli',m.task_token+'.plan.json'));
 if(Number.isInteger(journal?.runner_pid)&&journal.runner_pid>0){
  const aliveFn=pidAliveProbe||require('../core/runtime-maintenance-transaction.js').createAgyPidAliveProbe();
  const endMs=Date.parse(journal.finished_at||journal.failed_at||journal.started_at||'');
  assert(Number.isFinite(endMs)&&aliveFn(journal.runner_pid,journal,endMs)===false,
   'AGY_PARTIAL_HANDOFF_WRITER_ALIVE_OR_UNVERIFIED');
 }
 const writerCheck=runInheritance.detectSourceActiveWriter({
  root,sourceTaskToken:m.task_token,workspace:e.workspace,pidAliveProbe
 });
 assert(writerCheck.ok,writerCheck.code||'AGY_PARTIAL_HANDOFF_ACTIVE_WRITER');
 const record=retainAgyPartialHandoff(root,m.task_token,{...m,workspace:e.workspace},eventsSha256,{now});
 const stage=record.classification===PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE
  ?'AGY_PARTIAL_HANDOFF_RETAINED_NO_RETRY'
  :'AGY_PARTIAL_HANDOFF_NO_USABLE_OUTPUT_RECORDED';
 return {stage,record,manifest_rel:record.manifest_rel,excerpt_file:record.excerpt_file,
  classification:record.classification,original_status:record.original_status,
  original_submission_state:record.original_submission_state,no_retry:true};
}
function inheritedBaseOptions(e){
 if(!e?.run_artifact_inheritance)return {};
 return {
  inheritedArtifacts:[
   ...(e.run_artifact_inheritance.completed_artifacts||[]),
   ...(e.run_artifact_inheritance.partial_artifacts||[])
  ].map(a=>({path:a.path,sha256:a.sha256,intent:a.intent}))
 };
}
// Reuse an original frozen baseline only after explicit, hash-bound controller review.
// This never changes the original task, Plan, review, baseline, or lease.
function frozenExistingContext(root,m,e,binding){
 const token=m.task_token;
 assert(e.executor==='agy-cli'&&m.mode==='Plan'&&m.build_mutation==='ALLOW'&&
  !m.build_scope_policy&&!e.run_artifact_inheritance&&binding?.executor==='agy-cli'&&
  binding.task_token===token&&binding.task_id===m.task_id&&binding.no_retry===true&&
  binding.derived_scope_base&&['PlanReady','BuildComplete'].includes(binding.phase)&&
  canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(e.workspace),
  'EXISTING_SCOPE_BINDING_INVALID');
 const journal=readEffectiveAgyPlan(root,token,m);
 const collectionFile=path.join(root,'collections',token+'.json');
 const reviewFile=path.join(root,'reviews',token+'.json');
 const state=readMaybe(path.join(root,'state',token+'.json')),review=readMaybe(reviewFile);
 const collection=readMaybe(collectionFile);
 assert(journal?.status==='COMPLETED'&&journal.submission_state==='SUBMITTED'&&
  fs.existsSync(journal.plan_file)&&shaFile(journal.plan_file)===journal.plan_sha256&&
  state?.state==='CONTROLLER_READY'&&state.collection_commit?.status==='COMMITTED'&&
  state.collection_sha256===shaFile(collectionFile)&&review?.decision==='ACCEPTED'&&
  review.task_token===token&&review.task_id===m.task_id&&review.collection_sha256===state.collection_sha256&&
  collection?.task_token===token&&collection.envelope?.task_id===m.task_id&&
  collection.identity?.conversation_id===journal.conversation_id&&
  collection.identity?.generation_id===(journal.provider_generation_id??null)&&
  collection.plan_artifact?.sha256===journal.plan_sha256&&
  !fs.existsSync(path.join(root,'state','agy-build-invocations',token+'.json')),
  'EXISTING_SCOPE_PLAN_NOT_PROVEN');
 const base=derivedScope.readBase(root,token,binding),paths=m.build_allowed_write_files||[];
 const facts={task_id:m.task_id,task_token:token,workspace:e.workspace,base_sha256:binding.derived_scope_base.sha256,
  plan_token:m.plan_token,conversation_id:journal.conversation_id,local_invocation_id:journal.local_invocation_id,
  generation_id:journal.provider_generation_id??null,
  plan_sha256:journal.plan_sha256,review_sha256:shaFile(reviewFile),collection_sha256:state.collection_sha256};
 return {base,paths,facts};
}
function frozenExistingOptions(root,m,e,binding){
 if(!fs.existsSync(existingScope.proofPath(root,m.task_token)))return inheritedBaseOptions(e);
 const {base,paths,facts}=frozenExistingContext(root,m,e,binding);
 const proof=existingScope.readApproval(root,m.task_token,base,paths,facts);
 return {inheritedArtifacts:proof.entries.map(x=>({...x,intent:'MODIFY'}))};
}
function reviewFrozenExistingScope(root,m,e,reviewSha,scopeSha,write){
 const binding=readTaskBinding(root,m.task_token);
 const {base,paths,facts}=frozenExistingContext(root,m,e,binding);
 assert(binding.phase==='PlanReady'&&binding.state==='ARMED'&&poolEnabled(root), 'EXISTING_SCOPE_NOT_EXCLUSIVE');
 const lease=assertPoolLease(root,e,{requireActive:true});
 assert(lease?.lease?.task_token===m.task_token,'EXISTING_SCOPE_LEASE_MISMATCH');
 existingScope.verifyUnchanged(base,e.workspace);
 const selected=existingScope.describe(base,paths);
 if(!write)return {stage:'EXISTING_SCOPE_REVIEW_REQUIRED',task_token:m.task_token,
  base_head:base.head,base_sha256:facts.base_sha256,plan_sha256:facts.plan_sha256,
  review_sha256:facts.review_sha256,collection_sha256:facts.collection_sha256,
  scope_sha256:selected.sha256,allowed_write_scope:paths,entries:selected.entries};
 assert(reviewSha===facts.review_sha256,'EXISTING_SCOPE_REVIEW_HASH_MISMATCH');
 return existingScope.approve(root,m.task_token,base,paths,facts,scopeSha);
}
function prepare(m,e,{root=ROOT}={}){
 guardUnused(m.task_token,e);
 const inheritanceCheck=verifyTaskInheritance(root,e,{requireSnapshot:false});
 if(inheritanceCheck){
  const snapshot=runInheritance.persistInheritanceSnapshot({root,spec:e.run_artifact_inheritance,
   workspace:e.workspace,taskToken:e.task_token});
  inheritanceCheck.snapshot_sha256=snapshot.sha256;
 }
 let gate=checkBatch(m,true);
 if(gate.needsCreate){
  invoke('batch-supervisor.js',['open',m.batch_id,m.batch_title]);
  gate=checkBatch(m,false);
 }
 if(!gate.taskRegistered){
  invoke('batch-supervisor.js',['add',m.batch_id,m.task_token,m.task_id,m.purpose]);
  gate=checkBatch(m,false);
 }
 const file=ensureEnvelope(e);
 const runnerScript=e.executor==='agy-cli'?'agy-primary-task-runner.js':'cursor-primary-task-runner.js';
 const ok=invoke(runnerScript,['validate',m.task_token]);
 assert(ok.stage==='VALIDATED','VALIDATION_STAGE_MISMATCH');
 assert(ok.sha256===shaFile(file.file),'ENVELOPE_HASH_MISMATCH');
 return {stage:'VALIDATED',envelope:file.file,envelope_created:file.created,sha256:ok.sha256,
  ...(inheritanceCheck?{inheritance_verification:{status:inheritanceCheck.status,
   code:inheritanceCheck.code,degradation_reason:inheritanceCheck.degradation_reason,
   contract_sha256:inheritanceCheck.contract_sha256,snapshot_sha256:inheritanceCheck.snapshot_sha256}}:{})};
}
function preflightFailureFields(error){
 const message=String(error?.message||error||'');
 const m=message.match(/PRIMARY_CDP_VERIFY_FAILED:([A-Z0-9_]{1,80}):exit=(-?\d+|UNKNOWN):win=(\d+|UNKNOWN):listeners=(\d+|UNKNOWN)/);
 if(!m)return {code:'PREFLIGHT_CHILD_FAILED'};
 return {code:m[1],exit_code:m[2]==='UNKNOWN'?null:Number(m[2]),
  window_count:m[3]==='UNKNOWN'?null:Number(m[3]),
  listener_count:m[4]==='UNKNOWN'?null:Number(m[4])};
}
function recordPreflightAttempt(m,{result,code,diagnostic},{root=ROOT,now=()=>new Date(),eventId=()=>crypto.randomUUID()}={}){
 try{
  const outcome=result==='READY'?'READY':'BLOCKED';
  const safeCode=/^[A-Z0-9_]{1,80}$/.test(code||'')?code:
   outcome==='READY'?'READY_FOR_FOCUS_FREE_DISPATCH':'PREFLIGHT_CHILD_FAILED';
  const file=path.join(root,'logs','dispatch-preflight',m.task_token+'.jsonl');
  const record={schema_version:1,event_id:eventId(),task_id:m.task_id,task_token:m.task_token,
   stage:'PREFLIGHT',outcome,code:safeCode,occurred_at:now().toISOString(),
   component:'controller-dispatch-task',source_sha256:shaFile(__filename),
   model_profile:planProfile(m),retry_policy:'MANUAL_RECHECK_BEFORE_SEND'};
  if(diagnostic&&Number.isInteger(diagnostic.exit_code))record.child_exit_code=diagnostic.exit_code;
  if(diagnostic&&Number.isInteger(diagnostic.window_count))record.window_count=diagnostic.window_count;
  if(diagnostic&&Number.isInteger(diagnostic.listener_count))record.listener_count=diagnostic.listener_count;
  if(diagnostic?.quota_gate?.decision_code)record.quota_decision_code=diagnostic.quota_gate.decision_code;
  const line=JSON.stringify(record)+'\n';
  if(Buffer.byteLength(line,'utf8')>2048)return false;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  if(fs.existsSync(file)){
   const stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size+Buffer.byteLength(line,'utf8')>64*1024)return false;
   const existing=fs.readFileSync(file,'utf8');
   if(existing.split(/\r?\n/).filter(Boolean).length>=64)return false;
  }
  const fd=fs.openSync(file,'a');
  try{fs.writeFileSync(fd,line,'utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  return true;
 }catch{return false}
}
function evaluateOrdinaryAgyDispatchGate(root,m,e,{now=()=>new Date(),probeUsageFn=agyDriver.probeUsage,agyExe=null,preverifiedQuotaAuth=null}={}){
 const profiles=phaseProfiles(m);
 const planSpec=agyContract.resolveAgyProfile(profiles.plan);
 const buildSpec=agyContract.resolveAgyProfile(profiles.build);
 for(const spec of [planSpec,buildSpec]){
  const group=agyContract.providerGroupOf(spec.model);
  if(group==='claude-third-party')fail('AGY_CLAUDE_CONSULTATION_ONLY_NO_EXECUTION');
  assert(group==='gemini','AGY_MODEL_GROUP_UNSUPPORTED');
 }
 if(preverifiedQuotaAuth?.quota_gate&&preverifiedQuotaAuth?.quota_evaluation?.allow===true&&
    preverifiedQuotaAuth.quota_gate.task_token===m.task_token&&
    preverifiedQuotaAuth.quota_gate.requested_model===planSpec.model&&
    preverifiedQuotaAuth.quota_gate.build_model===buildSpec.model){
  return {quota_evaluation:preverifiedQuotaAuth.quota_evaluation,quota_gate:preverifiedQuotaAuth.quota_gate};
 }
 let probe=null;
 try{probe=probeUsageFn({agyExe,now});}
 catch{fail('AGY_GEMINI_USAGE_PROBE_UNKNOWN_NO_SEND');}
 assert(probe&&typeof probe==='object'&&probe.ok===true&&probe.status==='OBSERVED'&&
  Array.isArray(probe.observations)&&probe.observations.length>0,
  'AGY_GEMINI_USAGE_PROBE_UNKNOWN_NO_SEND');
 const agyQuotaStatus=agyRunner.readQuotaStatus(root);
 const evalPlan=evaluateControllerAction({
  action:'EVALUATE_ORDINARY_WORKER_DISPATCH',
  requestedModel:planSpec.model,
  observations:probe.observations,
  agyQuotaStatus,
  now
 });
 assert(evalPlan?.allow===true,evalPlan?.code||'AGY_GEMINI_QUOTA_DENIED_NO_SEND');
 if(buildSpec.model!==planSpec.model){
  const evalBuild=evaluateControllerAction({
   action:'EVALUATE_ORDINARY_WORKER_DISPATCH',
   requestedModel:buildSpec.model,
   observations:probe.observations,
   agyQuotaStatus,
   now
  });
  assert(evalBuild?.allow===true,evalBuild?.code||'AGY_GEMINI_QUOTA_DENIED_NO_SEND');
 }
 const quotaGate={
  action:'EVALUATE_ORDINARY_WORKER_DISPATCH',
  task_token:m.task_token,
  requested_model:planSpec.model,
  build_model:buildSpec.model,
  decision_code:evalPlan.code,
  source:evalPlan.weekly_observation?.source||probe.source||'AGY_CLI_USAGE_JSON',
  observed_at:evalPlan.weekly_observation?.observed_at||probe.observed_at||null,
  evidence_sha256:evalPlan.weekly_observation?.evidence_sha256||probe.evidence_sha256||null,
  weekly_remaining_pct:evalPlan.weekly_remaining_pct,
  five_hour_remaining_pct:evalPlan.five_hour_observation?.remaining_pct??null,
  reserve_pct:evalPlan.reserve_pct
 };
 return {quota_evaluation:evalPlan,quota_gate:quotaGate};
}
function assertControllerDispatchAuthorized(root,m,e,{now=()=>new Date(),probeUsageFn=agyDriver.probeUsage,agyExe=null,preverifiedQuotaAuth=null}={}){
 const isOrdinaryAgy=(e?.executor||m?.executor)==='agy-cli';
 if(!m?.controller_identity){
  assert(m?.isolated_deputy_dispatch===undefined,'ISOLATED_DEPUTY_CONTROLLER_IDENTITY_REQUIRED');
  if(!isOrdinaryAgy)return {authorized:true,mode:'LEGACY_CODEX',control_state:null};
  const ordinary=evaluateOrdinaryAgyDispatchGate(root,m,e,{now,probeUsageFn,agyExe,preverifiedQuotaAuth});
  return {authorized:true,mode:'ORDINARY_AGY_WORKER',control_state:null,...ordinary};
 }
 const ctrlCheck=validateControllerIdentity(m.controller_identity,{requireExecutionControl:true,requireSessionId:true});
 assert(ctrlCheck.ok,ctrlCheck.code);
 const identity=ctrlCheck.normalized;
 const controlRes=readControllerControlState(identity.logical_controller_id,{dataRoot:root,now});
 assert(controlRes.ok,controlRes.code||'CONTROLLER_CONTROL_UNREADABLE');
 const controlRecord=controlRes.record;
 if(m.isolated_deputy_dispatch!==undefined){
  const rootCheck=checkIsolatedDataRoot(root);
  assert(rootCheck.ok,rootCheck.code||'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
  assert(identity.client_kind==='agy-cli'&&identity.role_mode==='EXECUTION_CONTROL',
   'ISOLATED_DEPUTY_CONTROLLER_IDENTITY_REQUIRED');
  assert((e?.executor||m?.executor||'cursor')==='cursor','ISOLATED_DEPUTY_REQUIRES_CURSOR_RUNNER');
  assert(UUID.test(m.codex_thread_id||''),'AGY_CONTROLLER_REQUIRES_ORIGINAL_CODEX_TARGET');
  const origin=e?.origin_controller||{
   logical_controller_id:identity.logical_controller_id,
   client_kind:'codex',
   session_id:m.codex_thread_id,
   controller_class:identity.controller_class,
   role_mode:'EXECUTION_CONTROL'
  };
  const originCheck=validateControllerIdentity(origin,{requireExecutionControl:true,requireSessionId:true});
  assert(originCheck.ok&&originCheck.normalized.client_kind==='codex'&&
   originCheck.normalized.logical_controller_id===identity.logical_controller_id&&
   originCheck.normalized.session_id===m.codex_thread_id&&
   originCheck.normalized.session_id!==identity.session_id,
   'ISOLATED_DEPUTY_ORIGIN_IDENTITY_INVALID_NO_SEND');
  const iso=m.isolated_deputy_dispatch;
  assert(iso&&typeof iso==='object'&&!Array.isArray(iso)&&iso.schema_version===1&&
   iso.mode==='ISOLATED_DEPUTY_DISPATCH'&&UUID.test(iso.message_id||'')&&
   typeof iso.request_id==='string'&&TOKEN.test(iso.request_id)&&
   iso.task_id===m.task_id&&iso.task_token===m.task_token&&
   safePlanToken(iso.plan_token)&&iso.plan_token!==m.task_token&&
   (m.plan_token===undefined||iso.plan_token===m.plan_token)&&
   /^[A-F0-9]{64}$/.test(iso.decision_sha256||''),
   'ISOLATED_DEPUTY_DISPATCH_CONTRACT_INVALID_NO_SEND');
  const isoRes=readIsolatedDeputyDispatch(iso.message_id,{dataRoot:root});
  assert(isoRes.ok,isoRes.code||'ISOLATED_DEPUTY_RECORD_REQUIRED_NO_SEND');
  const isoRecord=isoRes.record,route=isoRecord.isolated_deputy_route;
  assert(['ISOLATED_DEPUTY_ACCEPTED_NOT_SENT','ISOLATED_DEPUTY_DISPATCH_INTENT'].includes(isoRecord.delivery_state),
   'ISOLATED_DEPUTY_ALREADY_TERMINAL_NO_SEND');
  const targetWorkspace=e?.workspace||(m.workspace===undefined?WORKSPACE:m.workspace);
  assert(route.task_id===m.task_id&&route.task_token===m.task_token&&
   route.plan_token===iso.plan_token&&route.request_id===iso.request_id&&
   route.decision_sha256===iso.decision_sha256&&route.target_batch_id===m.batch_id&&
   canonicalWorkspacePath(route.target_workspace)===canonicalWorkspacePath(targetWorkspace)&&
   controllerIdentityEqual(route.deputy_controller,identity)&&
   controllerIdentityEqual(route.origin_controller,originCheck.normalized)&&
   route.production_handover_committed===false,
   'ISOLATED_DEPUTY_RECORD_BINDING_MISMATCH_NO_SEND');
  assert(computeRunnerManifestSha256(m)===route.runner_manifest_sha256,
   'ISOLATED_DEPUTY_MANIFEST_HASH_MISMATCH_NO_SEND');
  if(e?.prompt!==undefined){
   assert(e.prompt===contract(m,isoRecord.original_body,{root}).prompt,
    'ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND');
  }
  const promptDiskFile=path.join(root,'dispatch-prompts',m.task_token+'.md');
  if(fs.existsSync(promptDiskFile)){
   assert(shaFile(promptDiskFile)===route.body_sha256,'ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND');
  }
  if(isoRecord.delivery_state==='ISOLATED_DEPUTY_DISPATCH_INTENT'){
   assert(isoRecord.isolated_dispatch_intent?.decision_sha256===route.decision_sha256&&
    isoRecord.isolated_dispatch_intent?.runner_manifest_sha256===route.runner_manifest_sha256&&
    isoRecord.isolated_dispatch_intent?.auth_snapshot?.production_handover_committed===false,
    'ISOLATED_DEPUTY_INTENT_BINDING_MISMATCH_NO_SEND');
  }
  const {verifyIsolatedDeputyAdmission}=require('./shadow-controller-worker-adapter.js');
  const admission=verifyIsolatedDeputyAdmission({
   request:{
    mode:'ISOLATED_DEPUTY_DISPATCH',
    task_id:route.task_id,
    task_token:route.task_token,
    plan_token:route.plan_token,
    request_id:route.request_id,
    target_workspace:route.target_workspace,
    target_batch_id:route.target_batch_id,
    body:isoRecord.original_body,
    body_sha256:route.body_sha256,
    decision_issued_at:route.decision_issued_at,
    decision_sha256:route.decision_sha256,
    runner_manifest_sha256:route.runner_manifest_sha256,
    structured_decision:route.structured_decision,
    origin_controller:route.origin_controller,
    deputy_controller:route.deputy_controller
   },
   controlState:controlRecord,
   switchEvidence:m.controller_switch_evidence,
   dataRoot:root,
   targetWorkspace,
   workerId:m.worker_id||null,
   now
  });
  assert(admission.ok===true,admission.code||'ISOLATED_DEPUTY_ADMISSION_REJECTED_NO_SEND');
  return {authorized:true,mode:'ISOLATED_AGY_DEPUTY_CURSOR_DISPATCH',
   controller_identity:identity,origin_controller:originCheck.normalized,
   quota_evaluation:admission.quota_evaluation,isolated_quiescence:admission.isolated_quiescence,
   control_state:controlRecord,production_handover_committed:false};
 }
 if(identity.client_kind==='codex'){
  if(controlRecord){
   assert(controlRecord.logical_controller_id===identity.logical_controller_id&&
    controlRecord.control_plane?.active_controllers_count===1&&
    controllerIdentityEqual(controlRecord.control_plane?.acting_controller,identity)&&
    controlRecord.origin_controller?.client_kind==='codex'&&
    controlRecord.origin_controller?.session_id===identity.session_id&&
    (m.codex_thread_id===undefined||controlRecord.origin_controller?.session_id===m.codex_thread_id),
    'CODEX_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND');
  }
  if(isOrdinaryAgy){
   const ordinary=evaluateOrdinaryAgyDispatchGate(root,m,e,{now,probeUsageFn,agyExe,preverifiedQuotaAuth});
   return {authorized:true,mode:'LOGICAL_CODEX_ORDINARY_AGY_DISPATCH',controller_identity:identity,control_state:controlRecord,...ordinary};
  }
  return {authorized:true,mode:'LOGICAL_CODEX',controller_identity:identity,control_state:controlRecord};
 }
 assert(UUID.test(m.codex_thread_id||''),'AGY_CONTROLLER_REQUIRES_ORIGINAL_CODEX_TARGET');
 const origin=e?.origin_controller||{
  logical_controller_id:identity.logical_controller_id,
  client_kind:'codex',
  session_id:m.codex_thread_id,
  controller_class:identity.controller_class,
  role_mode:'EXECUTION_CONTROL'
 };
 assert(controlRecord,'AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND');
 assert(controlRecord.logical_controller_id===identity.logical_controller_id&&
  controlRecord.boundary_kind!=='RESET_VERIFIED_RETURN'&&
  controlRecord.reset_verified!==true&&
  controlRecord.control_plane?.state==='HANDOVER_COMMITTED'&&
  controlRecord.control_plane?.active_controllers_count===1&&
  controllerIdentityEqual(controlRecord.control_plane?.acting_controller,identity)&&
  controlRecord.origin_controller?.client_kind==='codex'&&
  controlRecord.origin_controller?.session_id===m.codex_thread_id&&
  controllerIdentityEqual(controlRecord.origin_controller,origin),
  'AGY_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND');
 const evidence=m.controller_switch_evidence;
 assert(evidence&&typeof evidence==='object'&&!Array.isArray(evidence),'AGY_CONTROLLER_SWITCH_EVIDENCE_REQUIRED_NO_SEND');
 const boundary=validateSafeBoundary(evidence.in_flight_checks);
 assert(boundary.ok,boundary.code);
 if(evidence.target_receiver!==undefined&&evidence.target_receiver!==null){
  assert(controllerIdentityEqual(evidence.target_receiver,origin),'AGY_CONTROLLER_TARGET_RECEIVER_MISMATCH_NO_SEND');
 }
 const targetReceiver=origin;
 const evalRes=evaluateControllerAction({
  action:'EVALUATE_AGY_CONTROLLER_WORKER_REQUEST',
  currentController:identity,
  originController:origin,
  targetController:targetReceiver,
  observations:evidence.observations||[],
  agyQuotaStatus:evidence.agy_quota_status??null,
  receiverProof:evidence.receiver_proof||null,
  policy:undefined,
  now
 });
 assert(evalRes.allow===true,evalRes.code||'AGY_CONTROLLER_QUOTA_OR_RECEIVER_UNVERIFIED_NO_SEND');
 if(poolEnabled(root)){
  const resource=selectPoolResource(root,poolQuery(e,m));
  if(resource)assert(resource.controller_id===m.codex_thread_id,'AGY_CONTROLLER_POOL_ORIGIN_MISMATCH_NO_SEND');
 }
 return {authorized:true,mode:'AGY_GEMINI_CONTROLLER_BOUNDARY_VERIFIED',
  controller_identity:identity,origin_controller:origin,quota_evaluation:evalRes,control_state:controlRecord};
}
function preflight(m,e,{root=ROOT,prepareFn=prepare,invokeFn=invoke,now=()=>new Date(),
  ensureWindowFn=ensurePoolWorkspaceWindow,observeTargetFn=observePoolTargetIdentity,
  probeUsageFn=agyDriver.probeUsage,agyExe=null,preverifiedQuotaAuth=null,
  codeRoot=CODE_ROOT,trustedRepo=undefined,verifyPinnedRuntimeFn=undefined,productionRoot=undefined}={}){
 let auth=null;
 assertDynamicPoolInitialized(root);
 try{auth=assertControllerDispatchAuthorized(root,m,e,{now,probeUsageFn,agyExe,preverifiedQuotaAuth});}
 catch(error){
  const code=/^[A-Z0-9_]{1,80}$/.test(error?.code||error?.message||'')?String(error.code||error.message):'CONTROLLER_IDENTITY_PREFLIGHT_REJECTED';
  recordPreflightAttempt(m,{result:'BLOCKED',code,diagnostic:{code}},{root,now});
  throw error;
 }
 if(m?.isolated_deputy_dispatch!==undefined){
  try{
   verifyWakeHook(path.resolve(e.workspace),codeRoot,{
    isolatedCallback:{dataRoot:root,workspace:path.resolve(e.workspace),taskToken:m.task_token},
    trustedRepo,verifyPinnedRuntimeFn,productionRoot
   });
  }catch(error){
   const code=/^[A-Z0-9_]{1,80}$/.test(error?.code||error?.message||'')?String(error.code||error.message):'ISOLATED_HOOK_NOT_REGISTERED_NO_SEND';
   recordPreflightAttempt(m,{result:'BLOCKED',code,diagnostic:{code}},{root,now});
   throw error;
  }
 }
 const stage=prepareFn(m,e,{root});
 let inheritanceCheck=stage.inheritance_verification||null;
 if(e?.run_artifact_inheritance&&!inheritanceCheck){
  try{
   const v=verifyTaskInheritance(root,e);
   inheritanceCheck={status:v.status,code:v.code,degradation_reason:v.degradation_reason,
    contract_sha256:v.contract_sha256};
  }catch(error){
   const code=/^[A-Z0-9_]{1,80}$/.test(error?.code||error?.message||'')?String(error.code||error.message):'INHERITANCE_PREFLIGHT_REJECTED';
   recordPreflightAttempt(m,{result:'BLOCKED',code,diagnostic:{code}},{root,now});
   throw error;
  }
 }
 const isAgy=e.executor==='agy-cli';
 const query=poolQuery(e,m);
 const poolResource=selectPoolResource(root,query);
 assert(!poolEnabled(root)||poolResource,'POOL_EXECUTOR_RESOURCE_NOT_REGISTERED_NO_SEND');
 let observedTarget=null;
 try{
  if(poolResource&&!isAgy){
   const isCrossExecutor=(poolResource.executor||'cursor')!=='cursor';
   const targetResource=cursorCandidateResource(poolResource,isCrossExecutor);
   const ensured=ensureWindowFn(root,query,targetResource);
   if(ensured&&ensured.code==='WORKSPACE_WINDOW_OPEN_REQUESTED'&&!ensured.window_id){
    // A newly requested window must be independently observed in a second pass.
    ensureWindowFn(root,query,targetResource);
   }
   observedTarget=observeTargetFn(root,query,targetResource);
   if(!observedTarget||!observedTarget.window_id||!observedTarget.cdp_page_id||
      !observedTarget.browser_key||!observedTarget.target_key||
      (observedTarget.executor||'cursor')!=='cursor'||
      canonicalWorkspacePath(observedTarget.workspace_path)!==canonicalWorkspacePath(e.workspace))
    throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
   if(isCrossExecutor){
    if(observedTarget.identity_observed!==true)throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
    const defaultTarget=targetContract.resolveResourceTarget(poolResource,registry.forRoot(root),null);
    if(observedTarget.browser_key===defaultTarget.browser_key||
       observedTarget.target_key===defaultTarget.target_key)
     throw Error('POOL_TARGET_IDENTITY_MISMATCH');
   }
  }else if(poolResource&&isAgy){
   validateAgyPoolTarget(root,e,poolResource);
  }
 }catch(error){
  const code=/^[A-Z0-9_]{1,80}$/.test(error?.code||error?.message||'')?String(error.code||error.message):'POOL_TARGET_NOT_BOUND_NO_SEND';
  const diagnostic={code};
  recordPreflightAttempt(m,{result:'BLOCKED',code,diagnostic},{root,now});
  throw error;
 }
 const runnerScript=isAgy?'agy-primary-task-runner.js':'cursor-primary-task-runner.js';
 const expectedReadyCode=isAgy?'READY_FOR_AGY_CLI_DISPATCH':'READY_FOR_FOCUS_FREE_DISPATCH';
 let r;
 try{r=invokeFn(runnerScript,['preflight',m.task_token])}
 catch(error){
  const diagnostic=preflightFailureFields(error);
  recordPreflightAttempt(m,{result:'BLOCKED',code:diagnostic.code,diagnostic},{root,now});
  throw error;
 }
 if(r.stage!=='PREFLIGHT'||r.code!==expectedReadyCode){
  const error=Error(r?.code||'PREFLIGHT_NOT_READY');
  const diagnostic={code:/^[A-Z0-9_]{1,80}$/.test(r?.code||'')?r.code:'PREFLIGHT_NOT_READY'};
  recordPreflightAttempt(m,{result:'BLOCKED',code:diagnostic.code,diagnostic},{root,now});
  throw error;
 }
 if(r.sha256!==stage.sha256){
  const error=Error('PREFLIGHT_CONTRACT_CHANGED');
  recordPreflightAttempt(m,{result:'BLOCKED',code:'PREFLIGHT_CONTRACT_CHANGED'},{root,now});
  throw error;
 }
 recordPreflightAttempt(m,{result:'READY',code:r.code,diagnostic:{...r,...(auth?.quota_gate?{quota_gate:auth.quota_gate}:{})}},{root,now});
 return {...stage,stage:'PREFLIGHT',report:r.report,
  ...(auth?.quota_gate?{quota_gate:auth.quota_gate}:{}),
  ...(observedTarget?{observed_target:{browser_key:observedTarget.browser_key,
   target_key:observedTarget.target_key,slot_id:observedTarget.slot_id,
   window_id:observedTarget.window_id,cdp_page_id:observedTarget.cdp_page_id,
   identity_sha256:observedTarget.identity_sha256}}:{})};
}
function writeRuntime(file,obj){
 const tmp=file+'.'+process.pid+'.'+crypto.randomBytes(5).toString('hex')+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(obj,null,2)+'\n','utf8');
 fs.renameSync(tmp,file);
}
function bindingForTask(root,token,expectedWorkspace=null){
 const scoped=scopedBinding(root,token),compat=readCompatibilityPointer(root);
 if(poolEnabled(root))return scoped;
 const preferred=scoped?.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&compat?.task_token!==token
  ?scoped:compat&&compat.task_token===token?compat:scoped;
 if(!preferred)return null;
 if(preferred===compat&&scoped){
  const strip=v=>{const c={...v};delete c.binding_scope_version;return JSON.stringify(c)};
  if(strip(compat)!==strip(scoped))throw Error('ACTIVE_WAKE_BINDING_SCOPE_MISMATCH');
 }
 if(expectedWorkspace&&path.resolve(preferred.expected_workspace||'').toLowerCase()!==path.resolve(expectedWorkspace).toLowerCase())
  throw Error('ACTIVE_WAKE_BINDING_SCOPE_MISMATCH');
 return preferred;
}
function activeBindingFileForTask(root,token){
 return poolEnabled(root)||fs.existsSync(taskBindingPath(root,token))
  ?taskBindingPath(root,token):activeBindingPath(root);
}
function taskShaForCAS(root,token){
 const scoped=readTaskBinding(root,token);
 if(scoped||poolEnabled(root))return bindingDigest(scoped);
 const compat=readCompatibilityPointer(root);
 return bindingDigest(compat?.task_token===token?compat:legacyActiveBinding(root,token));
}
function writeBindingForTask(root,binding,{expectedSha}={}){
 if(!poolEnabled(root))return writeActiveBinding(root,binding,{expectedActiveSha256:expectedSha});
 return writeTaskBinding(root,binding,{expectedTaskSha256:expectedSha});
}
function atomicallySettleTaskSlot(root,m,e,{disposition='TASK_SETTLED_SLOT_RELEASED',state='SETTLED'}={}){
 if(!poolEnabled(root))return {ok:true,code:'SINGLE_SLOT_NO_POOL_RELEASE'};
 const query=poolQuery(e,m);
 const resource=selectPoolResource(root,query);
 if(!resource)return {ok:true,code:'POOL_RESOURCE_NOT_REGISTERED'};
 const executor=m?.executor||e?.executor;
 return poolStore.settleTaskSlot(root,poolIdentityFromManifest(root,query,resource,{...(executor?{executor}:{})}),{archive:{disposition,state}});
}
function directAgentReviewDisposition(decision,resolution){
 return (decision==='ACCEPTED'&&['ACCEPTED','ACCEPTED_FINAL'].includes(resolution))||
  (decision==='NEEDS_FOLLOWUP'&&['COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP'].includes(resolution));
}
function directAgentTokenTail(text,token){
 const tail=String(text||'').trimEnd().split(/\r?\n/).at(-1);
 return tail===token||tail==='TASK_TOKEN: '+token;
}
function closedDirectAgentBatchMatches(root,ledger){
 try{
  // Alternate closed dispositions require the exact immutable review snapshot.
  if(ledger?.status!=='CLOSED'||!Array.isArray(ledger.tasks)||ledger.tasks.length!==1||
   !Array.isArray(ledger.closure_snapshot)||ledger.closure_snapshot.length!==1||!ledger.closure_digest||
   sha(JSON.stringify(ledger.closure_snapshot))!==ledger.closure_digest)return false;
  const row=ledger.tasks[0],snapshot=ledger.closure_snapshot[0],token=row.task_token;
  const cp=phasePaths.resultPath(root,'collections',token),rp=phasePaths.resultPath(root,'reviews',token);
  const review=readMaybe(rp),state=readMaybe(path.join(root,'state',token+'.json'));
  const collectionSha=shaFile(cp),reviewSha=shaFile(rp);
  const decision=row.resolution==='NEEDS_FOLLOWUP'?'NEEDS_FOLLOWUP':row.resolution==='ACCEPTED_FINAL'?'ACCEPTED':null;
  return !!decision&&snapshot.task_token===token&&snapshot.task_id===row.task_id&&
   snapshot.resolution===row.resolution&&snapshot.resolution_note===row.resolution_note&&
   snapshot.task_state==='CONTROLLER_READY'&&state?.task_token===token&&state.state==='CONTROLLER_READY'&&
   state.collection_sha256===collectionSha&&snapshot.current_collection_sha256===collectionSha&&
   snapshot.review_decision===decision&&snapshot.review_file_sha256===reviewSha&&
   snapshot.review_collection_sha256===collectionSha&&review?.task_token===token&&
   review.task_id===row.task_id&&review.batch_id===ledger.batch_id&&review.decision===decision&&
   review.collection_sha256===collectionSha&&path.resolve(review.collection_path||'')===path.resolve(cp)&&
   path.resolve(snapshot.collection_path||'')===path.resolve(cp)&&path.resolve(snapshot.review_path||'')===path.resolve(rp);
 }catch{return false}
}
function reviewedDirectAgentEvidence(root,m,e,lease){
 try{
  if(e.mode!=='Agent'||(e.executor||'cursor')!=='cursor'||e.mutation!=='ALLOW'||
   readTaskBinding(root,m.task_token)||lease.task_token!==m.task_token||lease.task_id!==m.task_id||
   canonicalWorkspacePath(lease.workspace_path)!==canonicalWorkspacePath(e.workspace))return null;
  const token=m.task_token,file=(dir)=>path.join(root,dir,token+'.json');
  const state=readMaybe(file('state')),runtime=readMaybe(file('state/dispatch-auto-runtime')),
   dispatch=readMaybe(file('dispatches')),collection=readMaybe(file('collections')),review=readMaybe(file('reviews'));
  if(state?.task_token!==token||state.state!=='CONTROLLER_READY'||state.collection_commit?.status!=='COMMITTED'||
   state.collection_commit.task_id!==m.task_id||state.collection_sha256!==shaFile(file('collections'))||
   state.collection_commit.collection_sha256!==state.collection_sha256||!['ACCEPTED','NEEDS_FOLLOWUP'].includes(review?.decision)||
   review.task_token!==token||review.task_id!==m.task_id||review.collection_sha256!==state.collection_sha256||
   runtime?.task_token!==token||runtime.task_id!==m.task_id||runtime.status!=='RECEIPT_CONFIRMED'||
   runtime.runner_exit_code!==0||!runtime.runner_exited_at||dispatch?.status!=='SUBMITTED'||
   dispatch.task_token!==token||dispatch.task_id!==m.task_id||dispatch.no_retry!==true||
   dispatch.pool_identity?.identity_sha256!==lease.identity_sha256||
   dispatch.pool_identity?.worker_id!==lease.worker_id||
   canonicalWorkspacePath(dispatch.workspace)!==canonicalWorkspacePath(e.workspace))return null;
  const response=collection?.response_evidence,transcript=collection?.transcript;
  if(collection.task_token!==token||collection.envelope?.task_id!==m.task_id||collection.envelope.mode!=='Agent'||
   collection.identity?.conversation_id!==response?.conversation_id||
   collection.identity?.generation_id!==response?.generation_id||!UUID.test(response?.conversation_id||'')||
   !UUID.test(response?.generation_id||'')||!reviewedDirectAgentHookModelId(e.model_profile)||
   response.model!==reviewedDirectAgentHookModelId(e.model_profile)||
   canonicalWorkspacePath(response.workspace_root)!==canonicalWorkspacePath(e.workspace)||
   response.token_present!==true||typeof response.final_response_text!=='string'||
   !directAgentTokenTail(response.final_response_text,token)||
   sha(response.final_response_text)!==response.final_response_sha256||!transcript?.exists||
   shaFile(transcript.path)!==transcript.sha256)return null;
  const memberships=findCanonicalMembership(root,token);
  if(memberships.length!==1||memberships[0].ledger.status!=='CLOSED'||
   memberships[0].row.task_id!==m.task_id||
   !directAgentReviewDisposition(review.decision,memberships[0].row.resolution))return null;
  // A legacy closed batch can use NEEDS_FOLLOWUP as its disposition. Accept
  // that spelling only when its immutable closure still matches all live evidence.
  const ledger=memberships[0].ledger;
  if(['NEEDS_FOLLOWUP','ACCEPTED_FINAL'].includes(memberships[0].row.resolution)){
   if(!closedDirectAgentBatchMatches(root,ledger))return null;
  }
  const occupancy=probeOperatorArchiveOccupancy(root,token);
  if(occupancy.matching_task_process_count!==0||occupancy.shared_ui_lease_available!==true)return null;
  return {kind:'REVIEWED_TERMINAL_DIRECT_AGENT',collection_sha256:state.collection_sha256,
   review_sha256:shaFile(file('reviews')),review_decision:review.decision,
   batch_resolution:memberships[0].row.resolution,transcript_sha256:transcript.sha256,
   conversation_id:response.conversation_id,generation_id:response.generation_id,occupancy};
 }catch{return null}
}
// An ambiguous visible terminal is not a successful Direct Agent result. It
// may only release its stopped slot while recording the actual scoped artifacts.
function stoppedAgyDirectAgentEvidence(root,m,e,lease){
 try{
  const token=m.task_token,file=(dir)=>path.join(root,dir,token+'.json');
  const task=file('tasks'),envelope=file('envelopes'),intentFile=file('state/dispatch-auto');
  const runtimeFile=file('state/dispatch-auto-runtime'),stateFile=file('state');
  const journalFile=path.join(root,'state','agy-cli',token+'.agent.json');
  const eventsFile=path.join(root,'state','agy-cli',token+'.agent.events.jsonl');
  const j=readMaybe(journalFile),state=readMaybe(stateFile),runtime=readMaybe(runtimeFile),intent=readMaybe(intentFile);
  const envSha=shaFile(envelope),scopeSha=sha(JSON.stringify(e.write_scope));
  if(e.executor!=='agy-cli'||e.mode!=='Agent'||e.mutation!=='ALLOW'||!['ACTIVE','UNKNOWN'].includes(lease.state)||lease.no_retry!==true||
   lease.task_token!==token||lease.task_id!==m.task_id||canonicalWorkspacePath(lease.workspace_path)!==canonicalWorkspacePath(e.workspace)||
   readTaskBinding(root,token)||state?.task_token!==token||(state.task_id&&state.task_id!==m.task_id)||state.state!=='NEEDS_CONTROLLER_DECISION'||
   runtime?.task_token!==token||runtime.task_id!==m.task_id||runtime.status!=='DECISION_REQUIRED'||
   runtime.runner_exit_code!==2||!runtime.runner_exited_at||runtime.no_retry!==true||runtime.envelope_sha256!==envSha||
   intent?.task_token!==token||intent.task_id!==m.task_id||intent.executor!=='agy-cli'||intent.requested_mode!=='Agent'||
   intent.status!=='SEND_INTENT_NO_AUTO_RETRY'||intent.envelope_sha256!==envSha||intent.worker_id!==lease.worker_id||
   intent.workspace_id!==lease.workspace_id||intent.project_id!==lease.project_id||intent.controller_id!==lease.controller_id||
   shaFile(task)!==envSha||fs.existsSync(file('dispatches'))||fs.existsSync(file('collections'))||
   fs.existsSync(file('reviews'))||claimRows(root,token).length!==0||
   fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')))return null;
  const model=agyContract.resolveAgyProfile(e.model_profile).model;
  // A CLI eligibility failure before init has no observed model or conversation.
  // It is never a submission success. Only the exact local evidence can qualify
  // for UNKNOWN archival; the caller must independently prove all writers stopped.
  if(j?.schema_version===1&&j.executor==='agy-cli'&&j.phase==='agent'&&j.mode==='Agent'&&
   j.execution_kind==='DIRECT_AGENT'&&j.mutation==='ALLOW'&&
   typeof j.completed_at==='string'&&Number.isFinite(Date.parse(j.completed_at))&&
   j.task_id===m.task_id&&j.task_token===token&&j.status==='FAILED_UNKNOWN_NO_RETRY'&&
   j.no_retry===true&&j.submission_state==='UNKNOWN'&&j.failure_category==='UNKNOWN_OUTCOME'&&
   j.error_code==='AGY_EXIT_1'&&j.exit_code===1&&j.step_count===0&&
   j.model_verified===false&&j.requested_model===model&&j.observed_model==null&&j.conversation_id==null&&
   j.worker_id===lease.worker_id&&j.pool_identity_sha256===lease.identity_sha256&&
   canonicalWorkspacePath(j.workspace)===canonicalWorkspacePath(e.workspace)&&
   j.runner_pid===runtime.runner_pid&&agyContract.isValidLocalInvocationId(j.local_invocation_id)&&
   j.approved_write_scope_sha256===scopeSha&&sha(JSON.stringify(j.approved_write_scope))===scopeSha&&
   intent.allowed_write_scope_sha256===scopeSha&&
   j.events_file===eventsFile&&j.events_truncated===false&&j.visible_response_truncated===false&&
   j.events_dropped_count===0&&shaFile(eventsFile)===j.events_sha256&&
   j.baseline_sha256===sha(JSON.stringify(j.baseline))&&Array.isArray(j.baseline?.dirty)&&
   j.baseline.dirty.length===0&&j.scope_diff_verdict?.status==='WITHIN_FROZEN_SCOPE'&&
   Array.isArray(j.scope_diff_verdict.changed_paths)&&j.scope_diff_verdict.changed_paths.length===0&&
   Array.isArray(j.scope_diff_verdict.violations)&&j.scope_diff_verdict.violations.length===0&&
   Array.isArray(j.scope_diff_verdict.intent_violations)&&j.scope_diff_verdict.intent_violations.length===0&&
   j.stream_anomaly?.outcome_flags?.terminal_incomplete===true&&
   j.stream_anomaly.outcome_flags.conversation_mismatch===false&&
   j.stream_anomaly.outcome_flags.events_truncated===false&&
   j.stream_anomaly.outcome_flags.tool_error===false){
   const events=fs.readFileSync(eventsFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
   const result=events[0],diagnostic=events[1];
   const eligibility=/^Eligibility check failed: Post "https:\/\/daily-cloudcode-pa\.googleapis\.com\/v1internal:loadCodeAssist": EOF$/;
   if(events.length!==2||result.type!=='result'||result.status!=='ERROR'||result.is_error!==true||
    result.response_chars!==0||result.conversation_id!=null||typeof result.error_message!=='string'||
    !eligibility.test(result.error_message)||typeof j.sanitized_error!=='string'||!j.sanitized_error.includes(result.error_message)||
    diagnostic.type!=='visible_diagnostic_summary'||diagnostic.conversation_id!=null||
    JSON.stringify(diagnostic.stream_anomaly)!==JSON.stringify(j.stream_anomaly))return null;
   const base=derivedScope.baseline(e.workspace);
   if(JSON.stringify(base)!==JSON.stringify(j.baseline)||base.head!==j.scope_diff_verdict.base_head||
    base.head!==j.scope_diff_verdict.current_head||j.baseline_head!==base.head)return null;
   return {kind:'STOPPED_AGY_DIRECT_AGENT_PREINIT_ELIGIBILITY_UNKNOWN_NO_RETRY',
    task_id:m.task_id,task_token:token,no_retry:true,delivery_outcome:'UNKNOWN',
    conversation_id:null,local_invocation_id:j.local_invocation_id,observed_model:null,
    journal_sha256:shaFile(journalFile),events_sha256:j.events_sha256,envelope_sha256:envSha,
    baseline_head:base.head,artifact_snapshot:base.dirty,
    preexisting_snapshot:{head:base.head,dirty:base.dirty,artifacts:base.dirty}};
  }
  if(j?.executor!=='agy-cli'||j.mode!=='Agent'||j.phase!=='agent'||j.task_id!==m.task_id||j.task_token!==token||
   j.status!=='FAILED_UNKNOWN_NO_RETRY'||j.no_retry!==true||j.submission_state!=='UNKNOWN'||
   j.error_code!=='AGY_EXIT_0'||j.exit_code!==0||j.failure_category!=='UNKNOWN_OUTCOME'||
   typeof j.sanitized_error!=='string'||!(j.sanitized_error==='AGY_VISIBLE_STREAM_AMBIGUOUS Visible response stream could not be bound uniquely to the terminal result'||
    j.sanitized_error.includes(' | AGY_VISIBLE_STREAM_AMBIGUOUS '))||
   j.worker_id!==lease.worker_id||j.pool_identity_sha256!==lease.identity_sha256||
   canonicalWorkspacePath(j.workspace)!==canonicalWorkspacePath(e.workspace)||!j.completed_at||
   j.baseline_sha256!==sha(JSON.stringify(j.baseline))||
   j.model_verified!==true||j.requested_model!==model||j.observed_model!==model||!UUID.test(j.conversation_id||'')||
   !agyContract.isValidLocalInvocationId(j.local_invocation_id)||j.events_file!==eventsFile||
   j.events_truncated===true||j.visible_response_truncated===true||shaFile(eventsFile)!==j.events_sha256||
   j.approved_write_scope_sha256!==scopeSha||intent.allowed_write_scope_sha256!==scopeSha||
   j.scope_diff_verdict?.status!=='WITHIN_FROZEN_SCOPE'||!Array.isArray(j.baseline?.dirty))return null;
  const events=fs.readFileSync(eventsFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const init=events.filter(x=>x.type==='init'),result=events.filter(x=>x.type==='result');
  if(init.length!==1||result.length!==1||init[0].model!==model||result[0].status!=='SUCCESS'||result[0].is_error!==false||
   events.some(x=>x.conversation_id&&x.conversation_id!==j.conversation_id)||init[0].conversation_id!==j.conversation_id)return null;
  const base=derivedScope.baseline(e.workspace),priorDirty=j.baseline.dirty;
  // Pre-existing user work is never attributed to this attempt. Only the
  // zero-change failure case may use an exactly unchanged, bounded baseline.
  const unchangedPrior=priorDirty.length>0&&priorDirty.length<=256&&
   JSON.stringify(base.dirty)===JSON.stringify(priorDirty)&&
   priorDirty.every(x=>typeof x.path==='string'&&(/^[A-F0-9]{64}$/.test(x.sha256)||x.sha256==='ABSENT'))&&
   new Set(priorDirty.map(x=>x.path)).size===priorDirty.length&&
   Array.isArray(j.scope_diff_verdict.changed_paths)&&j.scope_diff_verdict.changed_paths.length===0;
  if(priorDirty.length&&!unchangedPrior)return null;
  const paths=unchangedPrior?[]:base.dirty.map(x=>x.path).sort();
  const recorded=[...(j.scope_diff_verdict.changed_paths||[])].sort(),allowed=new Set(e.write_scope);
  if(base.head!==j.baseline.head||base.head!==j.scope_diff_verdict.base_head||
   JSON.stringify(paths)!==JSON.stringify(recorded)||paths.some(p=>!allowed.has(p)))return null;
  // Zero changes are evidence of a stopped failed attempt only when the raw
  // stream independently confirms the tool failure and empty terminal.
  if(paths.length===0){
   const errors=events.filter(x=>x.type==='step_update'&&x.step_type==='tool'&&x.state==='ERROR');
   if((!unchangedPrior&&(base.dirty.length!==0||priorDirty.length!==0))||!errors.length||
    result[0].response_chars!==0||j.stream_anomaly?.outcome_flags?.tool_error!==true||
    !j.stream_anomaly?.reason_codes?.includes('AGY_VISIBLE_STREAM_AMBIGUOUS'))return null;
  }
  return {kind:unchangedPrior?'STOPPED_AGY_DIRECT_AGENT_UNCHANGED_BASELINE_UNKNOWN_NO_RETRY':paths.length?'STOPPED_AGY_DIRECT_AGENT_PARTIAL_UNKNOWN_NO_RETRY':'STOPPED_AGY_DIRECT_AGENT_CLEAN_UNKNOWN_NO_RETRY',task_id:m.task_id,task_token:token,
   no_retry:true,delivery_outcome:'UNKNOWN',conversation_id:j.conversation_id,local_invocation_id:j.local_invocation_id,
   observed_model:model,journal_sha256:shaFile(journalFile),events_sha256:j.events_sha256,
   envelope_sha256:envSha,baseline_head:base.head,artifact_snapshot:base.dirty,
   ...(unchangedPrior?{preexisting_snapshot:{head:base.head,dirty:base.dirty,artifacts:base.dirty}}:{})};
 }catch{return null}
}
function reviewedAgyDirectAgentEvidence(root,m,e,lease){
 try{
  if(e.mode!=='Agent'||e.executor!=='agy-cli'||e.mutation!=='ALLOW'||
   readTaskBinding(root,m.task_token)||lease.task_token!==m.task_token||lease.task_id!==m.task_id||
   (lease.executor||'cursor')!=='agy-cli'||
   canonicalWorkspacePath(lease.workspace_path)!==canonicalWorkspacePath(e.workspace))return null;
  const token=m.task_token,file=(dir)=>path.join(root,dir,token+'.json');
  const state=readMaybe(file('state')),runtime=readMaybe(file('state/dispatch-auto-runtime')),
   dispatch=readMaybe(file('dispatches')),collection=readMaybe(file('collections')),review=readMaybe(file('reviews'));
  const journalFile=path.join(root,'state','agy-cli',token+'.agent.json'),journal=readMaybe(journalFile);
  if(state?.task_token!==token||state.state!=='CONTROLLER_READY'||state.collection_commit?.status!=='COMMITTED'||
   state.collection_commit.task_id!==m.task_id||state.collection_sha256!==shaFile(file('collections'))||
   state.collection_commit.collection_sha256!==state.collection_sha256||!['ACCEPTED','NEEDS_FOLLOWUP'].includes(review?.decision)||
   review.task_token!==token||review.task_id!==m.task_id||review.collection_sha256!==state.collection_sha256||
   (runtime&&!(runtime.task_token===token&&runtime.task_id===m.task_id&&runtime.status==='RECEIPT_CONFIRMED'&&
    runtime.runner_exit_code===0&&Boolean(runtime.runner_exited_at)))||
   dispatch?.status!=='SUBMITTED'||dispatch.executor!=='agy-cli'||dispatch.task_token!==token||
   dispatch.task_id!==m.task_id||dispatch.requested_mode!=='Agent'||dispatch.verified_mode!=='Agent'||
   dispatch.no_retry!==true||dispatch.envelope_sha256!==shaFile(file('envelopes'))||
   dispatch.pool_identity?.identity_sha256!==lease.identity_sha256||
   dispatch.pool_identity?.worker_id!==lease.worker_id||
   canonicalWorkspacePath(dispatch.workspace)!==canonicalWorkspacePath(e.workspace))return null;
  const expectedModel=agyContract.resolveAgyProfile(e.model_profile).model;
  const scopeSha=sha(JSON.stringify(e.write_scope));
  if(journal?.executor!=='agy-cli'||journal.phase!=='agent'||journal.mode!=='Agent'||
   journal.status!=='COMPLETED'||journal.submission_state!=='SUBMITTED'||journal.no_retry!==true||
   journal.task_token!==token||journal.task_id!==m.task_id||
   journal.model_verified!==true||journal.observed_model!==expectedModel||journal.requested_model!==expectedModel||
   !UUID.test(journal.conversation_id||'')||!agyContract.isValidLocalInvocationId(journal.local_invocation_id)||
   journal.events_truncated===true||journal.visible_response_truncated===true||
   !journal.events_file||!fs.existsSync(journal.events_file)||shaFile(journal.events_file)!==journal.events_sha256||
   journal.approved_write_scope_sha256!==scopeSha||
   journal.scope_diff_verdict?.status!=='WITHIN_FROZEN_SCOPE')return null;
  const response=collection?.response_evidence;
  if(collection?.executor!=='agy-cli'||collection.task_token!==token||collection.envelope?.task_id!==m.task_id||
   collection.envelope.mode!=='Agent'||
   collection.identity?.conversation_id!==journal.conversation_id||
   collection.identity?.local_invocation_id!==journal.local_invocation_id||
   response?.conversation_id!==journal.conversation_id||
   (response?.generation_id??null)!==(journal.provider_generation_id??null)||
   response?.observed_model!==expectedModel||response?.model_verified!==true||
   collection.approved_build_scope_sha256!==scopeSha||
   collection.scope_diff_verdict?.status!=='WITHIN_FROZEN_SCOPE'||
   collection.tools_evidence?.events_sha256!==journal.events_sha256||
   response.token_present!==true||typeof response.final_response_text!=='string'||
   !directAgentTokenTail(response.final_response_text,token)||
   response.final_response_text.trimEnd().split(/\r?\n/).at(-1)!=='TASK_TOKEN: '+token||
   sha(response.final_response_text)!==response.final_response_sha256)return null;
  const memberships=findCanonicalMembership(root,token);
  if(memberships.length!==1||memberships[0].ledger.status!=='CLOSED'||
   memberships[0].row.task_id!==m.task_id||
   !directAgentReviewDisposition(review.decision,memberships[0].row.resolution))return null;
  const ledger=memberships[0].ledger;
  if(['NEEDS_FOLLOWUP','ACCEPTED_FINAL'].includes(memberships[0].row.resolution)){
   if(!closedDirectAgentBatchMatches(root,ledger))return null;
  }
  const occupancy=probeOperatorArchiveOccupancy(root,token);
  if(occupancy.matching_task_process_count!==0||occupancy.shared_ui_lease_available!==true)return null;
  return {kind:'REVIEWED_TERMINAL_AGY_DIRECT_AGENT',collection_sha256:state.collection_sha256,
   review_sha256:shaFile(file('reviews')),review_decision:review.decision,
   batch_resolution:memberships[0].row.resolution,events_sha256:journal.events_sha256,
   journal_sha256:shaFile(journalFile),conversation_id:journal.conversation_id,
   local_invocation_id:journal.local_invocation_id,
   provider_generation_id:journal.provider_generation_id??null,occupancy};
 }catch{return null}
}
function bindingRotationTargetSha(root,prior,targetToken){
 if(!poolEnabled(root))return previousBindingSettledSha(root,prior);
 const scoped=readTaskBinding(root,prior.task_token);
 const pointer=readCompatibilityPointer(root);
 const current=scoped||(pointer?.task_token===prior.task_token?pointer:null);
 assert(current&&bindingDigest(current)===bindingDigest(prior),'PRIOR_WAKE_BINDING_CHANGED_NO_RETRY');
 // The new task has its own CAS domain. A different task's digest cannot
 // authorize creation, and a concurrent creation must fail inside the lock.
 return bindingDigest(prior.task_token===targetToken?prior:null);
}
function previousBindingSettledSha(root,binding){
 const target=poolEnabled(root)?(readCompatibilityPointer(root)?.task_token===binding.task_token?readCompatibilityPointer(root):null):null;
 return bindingDigest(target||binding);
}
function poolQuery(e,m=null){
 const executor=m?.executor!==undefined?m.executor:e?.executor;
 const workerId=m?.worker_id!==undefined?m.worker_id:e?.worker_id;
 return {...e,...(executor!==undefined?{executor}:{}),...(workerId!==undefined?{worker_id:workerId}:{})};
}
function cursorCandidateResource(resource,stripDefault=false){
 if(!stripDefault&&(resource.executor||'cursor')==='cursor')return resource;
 const candidate={...resource,executor:'cursor'};
 delete candidate.target_key;
 delete candidate.window_id;
 delete candidate.cdp_page_id;
 return candidate;
}
function agyCandidateResource(resource,stripDefault=false){
 if(!stripDefault&&resource.executor==='agy-cli')return resource;
 const candidate={...resource,executor:'agy-cli'};
 delete candidate.target_key;
 delete candidate.window_id;
 delete candidate.cdp_page_id;
 return candidate;
}
function validateAgyPoolTarget(root,e,resource){
 const view=registry.forRoot(root);
 const isCrossExecutor=(resource.executor||'cursor')!=='agy-cli';
 const target=targetContract.resolveResourceTarget(agyCandidateResource(resource,isCrossExecutor),view,null);
 if(!target||target.executor!=='agy-cli'||!target.browser_key||!target.target_key||
    target.window_id!==null||target.cdp_page_id!==null||
    canonicalWorkspacePath(target.workspace_path)!==canonicalWorkspacePath(e.workspace))
  throw Error('POOL_TARGET_IDENTITY_MISMATCH');
 if(isCrossExecutor){
  const defaultTarget=targetContract.resolveResourceTarget(resource,view,null);
  if(target.browser_key===defaultTarget.browser_key||target.target_key===defaultTarget.target_key)
   throw Error('POOL_TARGET_IDENTITY_MISMATCH');
 }
 return target;
}
function poolEnabled(root){return fs.existsSync(poolStore.configPath(root))}
// A dynamic registry is not an enabled pool. Never fall back to the legacy
// single-slot path after registration, including when the registry is unreadable.
function assertDynamicPoolInitialized(root){
 if(poolEnabled(root))return;
 const dynamic=registry.readDynamicRegistry(root);
 assert(!dynamic.present&&!dynamic.issues.length,'DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND');
}
function selectPoolResource(root,e){
 assertDynamicPoolInitialized(root);
 if(!poolEnabled(root))return null;
 const config=poolStore.readConfig(root);
 const workspace=path.resolve(e.workspace);
 const wantedExecutor=e.executor||'cursor';
 return config.resources.find(r=>
  poolContract.normalizeWorkspace(r.workspace_path)===poolContract.normalizeWorkspace(workspace)&&
  poolContract.supportsExecutor(r,wantedExecutor)&&
  (!e.worker_id||r.worker_id===e.worker_id))||null;
}
function ensurePoolWorkspaceWindow(root,e,resource){
 if(!resource)return null;
 const script=path.join(CODE_ROOT,'src','driver','cursor-primary-cdp-cutover.ps1');
 let raw;
 try{raw=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
  '-File',script,'-Stage','EnsureWorkspaceWindow','-Workspace',resource.workspace_path,'-SuccessorToken',e.task_token],
  {encoding:'utf8',timeout:20000,windowsHide:true});}
 catch(error){
  const stdout=Buffer.isBuffer(error?.stdout)?error.stdout.toString('utf8'):String(error?.stdout||'');
  let code='POOL_TARGET_NOT_BOUND_NO_SEND';
  try{const r=JSON.parse(stdout.trim().split(/\r?\n/).pop()||'');if(/^[A-Z0-9_]{1,80}$/.test(r?.code||''))code=r.code;}catch{}
  const err=new Error(code);err.code=code;err.no_retry=true;throw err;
 }
 const line=String(raw).trim().split(/\r?\n/).pop()||'';
 let report=null;try{report=JSON.parse(line)}catch{}
 if(!report||report.ok!==true||!['WORKSPACE_WINDOW_ALREADY_PRESENT','WORKSPACE_WINDOW_OPEN_REQUESTED'].includes(report.code))
  throw Error(report?.code||'POOL_TARGET_OBSERVATION_UNPROVEN');
 return {code:report.code,window_id:report.window_id||null,cdp_page_id:report.cdp_page_id||null};
}
function observePoolTargetIdentity(root,e,resource,extra={}){
 if(!resource)return null;
 const script=path.join(CODE_ROOT,'src','driver','cursor-primary-cdp-cutover.ps1');
 let raw;
 try{raw=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
  '-File',script,'-Stage','VerifyTarget','-Workspace',resource.workspace_path,'-SuccessorToken',e.task_token],
  {encoding:'utf8',timeout:20000,windowsHide:true});}
 catch(error){
  const stdout=Buffer.isBuffer(error?.stdout)?error.stdout.toString('utf8'):String(error?.stdout||'');
  let code='POOL_TARGET_NOT_BOUND_NO_SEND';
  try{const r=JSON.parse(stdout.trim().split(/\r?\n/).pop()||'');if(/^[A-Z0-9_]{1,80}$/.test(r?.code||''))code=r.code;}catch{}
  const err=new Error(code);err.code=code;err.no_retry=true;throw err;
 }
 const line=String(raw).trim().split(/\r?\n/).pop()||'';
 let report=null;try{report=JSON.parse(line)}catch{}
 if(!report||report.ok!==true||report.code!=='ORIGINAL_PRIMARY_CDP_VERIFIED'||
    !['EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION','NATIVE_ENUM_SETTLED_CDP','NATIVE_ENUM_FRESH_WORKSPACE_CDP'].includes(report.identity_evidence))
  throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
 if(extra.requireFresh)assert(report.identity_evidence==='NATIVE_ENUM_FRESH_WORKSPACE_CDP',
  'FRESH_REGISTERED_WINDOW_REQUIRED');
 const observed={worker_id:resource.worker_id,window_id:String(report.target_window_id||''),cdp_page_id:String(report.cdp_page_id||''),
  workspace_path:resource.workspace_path,evidence:true};
 if(!observed.window_id||!observed.cdp_page_id)throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
 if((resource.executor||'cursor')==='cursor'&&
    ((resource.window_id&&resource.window_id!==observed.window_id)||
     (resource.cdp_page_id&&resource.cdp_page_id!==observed.cdp_page_id)))
  throw Error('POOL_TARGET_IDENTITY_MISMATCH');
 const candidate=cursorCandidateResource(resource,(resource.executor||'cursor')!=='cursor');
 return targetContract.resolveResourceTarget({...candidate,
  window_id:observed.window_id,cdp_page_id:observed.cdp_page_id},registry.forRoot(root), observed);
}
function poolIdentityFromManifest(root,e,resource,extra={}){
 const observed=extra.observedTarget||null;
 const requestedExecutor=extra.executor!==undefined?extra.executor:e?.executor;
 const out={worker_id:resource.worker_id,project_id:resource.project_id,workspace_id:resource.workspace_id,
  workspace_path:resource.workspace_path,controller_id:resource.controller_id,
  ...(requestedExecutor!==undefined?{executor:requestedExecutor}:{}),
  ...(observed?{browser_key:observed.browser_key,target_key:observed.target_key,
   slot_id:observed.slot_id,cdp_host:observed.cdp_host,cdp_port:observed.cdp_port,
   profile_path:observed.profile_path,window_id:observed.window_id,cdp_page_id:observed.cdp_page_id}:{}),
  task_id:e.task_id,task_token:e.task_token,run_id:extra.run_id||null,
  ...extra};
 delete out.observedTarget;
 return out;
}
function assertPoolLease(root,e,{requireActive=false,executor}={}){
 assertDynamicPoolInitialized(root);
 if(!poolEnabled(root))return null;
 const resource=selectPoolResource(root,e);
 if(!resource)throw Error('POOL_WORKSPACE_NOT_REGISTERED');
 const lease=poolStore.readLease(root,resource.worker_id);
 if(!lease)throw Error('POOL_LEASE_MISSING');
 if(lease.task_token!==e.task_token||lease.task_id!==e.task_id||
    poolContract.normalizeWorkspace(lease.workspace_path)!==poolContract.normalizeWorkspace(e.workspace))
  throw Error('POOL_LEASE_IDENTITY_MISMATCH');
 const expectedExecutor=executor!==undefined?executor:(e.executor||'cursor');
 if((lease.executor||'cursor')!==expectedExecutor)throw Error('POOL_LEASE_EXECUTOR_MISMATCH');
 if(requireActive&&!['RESERVED','ACTIVE'].includes(lease.state))throw Error('POOL_LEASE_NOT_ACTIVE');
 return {resource,lease};
}
function startSendWorker(m,ready,{root=ROOT,spawnFn=cp.spawn,
 workerScript=path.join(CODE_ROOT,'src','dispatch','controller-dispatch-worker.js'),
 observeTargetFn=observePoolTargetIdentity,unstartedRuntimeSha=null,expectedObservedTarget=null}={}){
 const runtimeDir=path.join(root,'state','dispatch-auto-runtime');
 const runtimeFile=path.join(runtimeDir,m.task_token+'.json');
 const logDir=path.join(root,'logs','dispatch-workers');
 const logFile=path.join(logDir,m.task_token+'.log');
 if(unstartedRuntimeSha){
  assert(/^[A-F0-9]{64}$/.test(unstartedRuntimeSha)&&shaFile(runtimeFile)===unstartedRuntimeSha,
   'UNSTARTED_RUNTIME_CHANGED_NO_RETRY');
 }else assert(!fs.existsSync(runtimeFile),'AUTOMATOR_SEND_RUNTIME_EXISTS_NO_RETRY');
 fs.mkdirSync(runtimeDir,{recursive:true});fs.mkdirSync(logDir,{recursive:true});
 const initial={schema_version:1,task_token:m.task_token,task_id:m.task_id,
  status:'STARTING',envelope_sha256:ready.sha256,requested_mode:m.mode||'Agent',
  started_at:new Date().toISOString(),supervisor_pid:null,log_file:logFile,no_retry:true};
 if(unstartedRuntimeSha)writeRuntime(runtimeFile,{...initial,prior_unstarted_runtime_sha256:unstartedRuntimeSha});
 else fs.writeFileSync(runtimeFile,JSON.stringify(initial,null,2)+'\n',{encoding:'utf8',flag:'wx'});
 const logFd=fs.openSync(logFile,'a');fs.closeSync(logFd);
 try{
  const isAgy=m.executor==='agy-cli';
  const sendWorkspace=m.workspace===undefined?WORKSPACE:m.workspace;
  const resource=selectPoolResource(root,{workspace:sendWorkspace,executor:m.executor,worker_id:m.worker_id});
  const observedTarget=resource&&!isAgy?observeTargetFn(root,{workspace:sendWorkspace,task_token:m.task_token},cursorCandidateResource(resource,(resource.executor||'cursor')!=='cursor')):null;
  if(expectedObservedTarget)assert(observedTarget&&observedTarget.window_id===expectedObservedTarget.window_id&&
   observedTarget.cdp_page_id===expectedObservedTarget.cdp_page_id&&
   observedTarget.identity_sha256===expectedObservedTarget.identity_sha256,'UNSTARTED_PLAN_TARGET_CHANGED_NO_RETRY');
  const child=spawnFn(process.execPath,[workerScript,m.task_token],
   {cwd:CODE_ROOT,windowsHide:true,detached:true,stdio:'ignore',
    env:{...process.env,CONTROLLER_LOOP_ROOT:root,CONTROLLER_LOOP_CODE_ROOT:CODE_ROOT,
     ...(isAgy?{CONTROLLER_LOOP_EXECUTOR:'agy-cli'}:{}),
     ...(resource?{CONTROLLER_LOOP_WORKER_ID:resource.worker_id,
    ...(observedTarget?{CONTROLLER_LOOP_WINDOW_ID:observedTarget.window_id,
     CONTROLLER_LOOP_CDP_PAGE_ID:observedTarget.cdp_page_id,
     CONTROLLER_LOOP_TARGET_KEY:observedTarget.target_key,
     CONTROLLER_LOOP_BROWSER_KEY:observedTarget.browser_key}:{})}:{})}});
  child.once('spawn',()=>{child.unref?.()});
  child.once('error',err=>writeRuntime(runtimeFile,{...initial,status:'SPAWN_FAILED_NO_RETRY',
   error:String(err?.message||err).slice(0,500),failed_at:new Date().toISOString()}));
  return {stage:'SUBMISSION_STARTED',code:'PRIMARY_DISPATCH_STARTED',task_token:m.task_token,
   supervisor_pid:child.pid||null,runtime_file:runtimeFile,log_file:logFile,receipt_pending:true,no_retry:true,
   ...(observedTarget?{observed_target:{browser_key:observedTarget.browser_key,
    target_key:observedTarget.target_key,window_id:observedTarget.window_id,
    cdp_page_id:observedTarget.cdp_page_id,identity_sha256:observedTarget.identity_sha256}}:{})};
 }catch(err){
  writeRuntime(runtimeFile,{...initial,status:'SPAWN_FAILED_NO_RETRY',
   error:String(err?.message||err).slice(0,500),failed_at:new Date().toISOString()});
  return {stage:'SUBMISSION_NOT_STARTED',code:'SPAWN_FAILED_NO_RETRY',task_token:m.task_token,
   runtime_file:runtimeFile,log_file:logFile,no_retry:true,error:String(err?.message||err).slice(0,500)};
 }
}
// Explicit recovery of a synchronous target-observation refusal before spawn.
// Preserve the failed runtime; never use this for an uncertain or started send.
function resumeUnstartedPlan(m,e,expectedSha,{root=ROOT}={}){
 return runtimeQuiescence.withAdmission(root,'resume-unstarted-plan',()=>{
 const token=m.task_token,b=bindingForTask(root,m.task_token,e.workspace),resource=selectPoolResource(root,e);
  const file=(dir)=>path.join(root,'state',dir,token+'.json');
  const runtimeFile=file('dispatch-auto-runtime'),runtime=readMaybe(runtimeFile),intent=readMaybe(file('dispatch-auto'));
  const envelopeFile=path.join(root,'envelopes',token+'.json'),lease=resource&&poolStore.readLease(root,resource.worker_id);
  const lock=lease&&poolStore.readWorkspaceLock(root,lease.workspace_path);
  assert(e.mode==='Plan'&&b?.task_token===token&&b.task_id===m.task_id&&b.phase==='PlanReady'&&
   b.state==='ARMED'&&b.no_retry===true&&b.conversation_id==null&&
   path.resolve(b.expected_workspace).toLowerCase()===path.resolve(e.workspace).toLowerCase()&&
   /^[A-F0-9]{64}$/.test(expectedSha||'')&&shaFile(runtimeFile)===expectedSha&&
   runtime?.task_token===token&&runtime.task_id===m.task_id&&runtime.no_retry===true&&
   ((runtime.status==='SPAWN_FAILED_NO_RETRY'&&runtime.supervisor_pid===null&&
     runtime.error==='POOL_TARGET_OBSERVATION_UNPROVEN')||
    (runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.runner_exit_code===1&&
     runtime.runner_signal===null&&runtime.runner_receive_result==='ACCEPTED'&&
     runtime.runner_received_task_token===token&&typeof runtime.runner_exited_at==='string'&&
     (fs.readFileSync(path.join(root,'logs','dispatch-workers',token+'.log'),'utf8').trim()===
      '{"ok":false,"error":"POOL_TARGET_OBSERVATION_UNPROVEN","no_retry":true}'||
      /^\{"ok":false,"error":"PRIMARY_CDP_VERIFY_FAILED:POOL_TARGET_OBSERVATION_UNPROVEN:exit=6:win=\d+:listeners=1","no_retry":true\}$/.test(
       fs.readFileSync(path.join(root,'logs','dispatch-workers',token+'.log'),'utf8').trim().split(/\r?\n/).at(-1)||''))))&&
   intent?.task_token===token&&intent.task_id===m.task_id&&intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&
   intent.envelope_sha256===shaFile(envelopeFile)&&runtime.envelope_sha256===intent.envelope_sha256&&
   lease?.task_token===token&&lease.task_id===m.task_id&&lease.state==='ACTIVE'&&
   lock?.task_token===token&&lock.worker_id===lease.worker_id&&lock.lease_epoch===lease.lease_epoch&&
   lock.owner==='dispatch-task-run'&&claimRows(root,token).length===0&&
   ![path.join(root,'tasks',token+'.json'),path.join(root,'dispatches',token+'.json'),
    file('cursor-focus-free')].some(f=>fs.existsSync(f))&&
   (runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'||
    fs.statSync(path.join(root,'logs','dispatch-workers',token+'.log')).size===0),
   'UNSTARTED_PLAN_RECOVERY_NOT_PROVEN_NO_RETRY');
  const observed=observePoolTargetIdentity(root,e,resource);
  // An initial observation refusal leaves no target in the original intent.
  // Bind a fresh verified observation and recheck it immediately before spawn.
  const hasTarget=[intent.window_id,intent.cdp_page_id,intent.identity_sha256].some(v=>v!=null);
  assert(observed.window_id&&observed.cdp_page_id&&observed.identity_sha256&&
   (!hasTarget||(observed.window_id===intent.window_id&&observed.cdp_page_id===intent.cdp_page_id&&
    observed.identity_sha256===intent.identity_sha256)),'UNSTARTED_PLAN_TARGET_CHANGED_NO_RETRY');
  const history=path.join(root,'state','dispatch-unstarted-recoveries',token+'.'+expectedSha+'.json');
  fs.mkdirSync(path.dirname(history),{recursive:true});
  const record={schema_version:1,task_token:token,task_id:m.task_id,prior_runtime_sha256:expectedSha,
   prior_runtime:runtime,intent_sha256:shaFile(file('dispatch-auto')),
   observed_target:{window_id:observed.window_id,cdp_page_id:observed.cdp_page_id,identity_sha256:observed.identity_sha256},
   confirmed_at:new Date().toISOString(),
   source:'CONTROLLER_CONFIRMED_SYNCHRONOUS_PRE_SPAWN_REFUSAL',no_auto_retry:true};
  fs.writeFileSync(history,JSON.stringify(record,null,2)+'\n',{encoding:'utf8',flag:'wx'});
  return startSendWorker(m,{sha256:intent.envelope_sha256},{root,unstartedRuntimeSha:expectedSha,expectedObservedTarget:observed});
 });
}
// Recover only an already-confirmed UI submission whose detached receipt writer
// lost its lease. This never sends or replays the task.
function recoverConfirmedPlan(m,e,{root=ROOT,inspectOnly=false}={}){
 return runtimeQuiescence.withAdmission(root,'controller-dispatch-task:recover-confirmed-plan',()=>{
  const token=m.task_token,read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
  const file=(...parts)=>path.join(root,...parts,token+'.json');
  const journalFile=file('state','cursor-focus-free'),intentFile=file('state','dispatch-auto');
  const receiptFile=file('dispatches'),runtime=read(file('state','dispatch-auto-runtime'));
  const j=read(journalFile),intent=read(intentFile),task=read(file('tasks'));
  const envelopeFile=file('envelopes'),digest=shaFile(envelopeFile);
  const binding=bindingForTask(root,m.task_token,e.workspace),resource=selectPoolResource(root,e);
  const picker=j.first_hook_picker_proof,profile=planProfile(m);
  assert(!fs.existsSync(receiptFile)&&!fs.existsSync(file('collections'))&&
   runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.no_retry===true&&
   runtime.task_token===token&&runtime.task_id===m.task_id&&runtime.runner_exit_code===1&&
   intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&intent.task_token===token&&intent.task_id===m.task_id&&
   intent.envelope_sha256===digest&&intent.requested_mode==='Plan'&&resource&&
   intent.worker_id===resource.worker_id&&intent.project_id===resource.project_id&&
   intent.workspace_id===resource.workspace_id&&intent.controller_id===resource.controller_id&&
   task.task_token===token&&task.task_id===m.task_id&&task.prompt===e.prompt&&e.mode==='Plan'&&
   binding?.task_token===token&&binding.task_id===m.task_id&&binding.plan_token===m.plan_token&&
   binding.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
   canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(e.workspace),
   'CONFIRMED_PLAN_RECOVERY_BINDING_MISMATCH');
  const expectedPicker=firstHook.pickerProof(profile,{...picker,verified:true},picker?.observed_at);
  assert(j.state==='CONFIRMED'&&j.confirmation==='UNIQUE_CHAT_TOKEN_VISIBLE'&&
   j.task_token===token&&j.task_id===m.task_id&&j.requested_mode==='Plan'&&j.verified_mode==='Plan'&&
   j.prompt_hash===crypto.createHash('sha256').update(e.prompt).digest('hex')&&
   j.workspace_sha256===crypto.createHash('sha256').update(path.resolve(e.workspace).toLowerCase()).digest('hex')&&
   j.evidence?.kind==='CURSOR_DOM_SUBMISSION_ACK'&&j.evidence.task_token===token&&
   j.evidence.editor_empty===true&&j.evidence.token_visible_outside_composer===true&&
   j.evidence.token_nodes===1&&j.evidence.assistant_busy===false&&
   picker?.source===expectedPicker.source&&picker.profile_sha256===expectedPicker.profile_sha256&&
   Number.isFinite(Date.parse(picker.observed_at))&&Date.parse(picker.observed_at)<=Date.parse(j.submit_intent_at)&&
   binding.first_hook_profile_sha256===firstHook.profileHash(profile)&&
   Date.parse(intent.created_at)<=Date.parse(j.submit_intent_at)&&Date.parse(j.submit_intent_at)<=Date.parse(j.confirmed_at),
   'CONFIRMED_PLAN_RECOVERY_JOURNAL_MISMATCH');
  const traceDir=path.join(TRACE_ROOT,path.win32.basename(e.workspace)),proofs=[];
  const exactPrompt=tx=>{
   try{
    const rows=fs.readFileSync(tx,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const users=rows.filter(r=>r.role==='user');
    if(users.length!==1)return false;
    const body=(users[0].message?.content||[]).filter(x=>x.type==='text').map(x=>x.text||'').join('');
    const wrapped=body.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
    return (wrapped?wrapped[1]:body).replace(/\s+/g,'')===e.prompt.replace(/\s+/g,'');
   }catch{return false}
  };
  for(const entry of fs.readdirSync(traceDir,{withFileTypes:true})){
   if(!entry.isDirectory()||!UUID.test(entry.name))continue;
   let responses;try{
    const file=path.join(traceDir,entry.name,'responses.jsonl'),st=fs.lstatSync(file);
    if(!st.isFile()||st.isSymbolicLink()||st.size>32*1024*1024)continue;
    responses=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
   }catch{continue}
   for(const response of responses){
    const tx=response.transcript_path;
    if(response.conversation_id!==entry.name||typeof tx!=='string'||
       path.win32.basename(tx).toLowerCase()!==entry.name.toLowerCase()+'.jsonl'||
       Date.parse(response.timestamp||'')<Date.parse(j.confirmed_at)||!exactPrompt(tx))continue;
    const proof=require('../core/plan-artifact-proof.js').probe(token,tx,{confirmedDispatch:{
     status:'SUBMITTED',task_token:token,verified_mode:'Plan',requested_mode:'Plan',updated_at:j.confirmed_at}});
    if(proof)proofs.push(proof);
   }
  }
  assert(proofs.length===1,'CONFIRMED_PLAN_RECOVERY_ARTIFACT_NOT_UNIQUE');
  const proof=proofs[0],responses=fs.readFileSync(proof.response_path,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
   .filter(x=>x.conversation_id===proof.conversation_id&&x.generation_id===proof.generation_id);
  assert(responses.length===1&&responses[0].hook_event_name==='afterAgentResponse'&&
   canonicalWorkspacePath(responses[0].workspace_root)===canonicalWorkspacePath(e.workspace)&&
   firstHook.matchesProfileFamily(profile,responses[0].model)&&
   fs.readFileSync(proof.plan_path,'utf8').includes(m.task_id)&&
   fs.readFileSync(proof.plan_path,'utf8').trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token,
   'CONFIRMED_PLAN_RECOVERY_MODEL_OR_PLAN_MISMATCH');
  if(inspectOnly)return {stage:'CONFIRMED_PLAN_RECOVERY_VERIFIED_NO_SEND',conversation_id:proof.conversation_id,
   generation_id:proof.generation_id,plan_sha256:proof.plan_sha256,no_retry:true};
  const acquired=poolStore.acquireSlotLease(root,poolIdentityFromManifest(root,e,resource,{owner:'confirmed-plan-recovery'}));
  assert(acquired.ok,acquired.code);
  try{
   const receipt=require('../driver/cursor-primary-task-runner.js').buildReceipt(e,j,digest,journalFile,{root,workerId:resource.worker_id});
   if(e.controller_identity)receipt.controller_identity=e.controller_identity;
   if(e.origin_controller)receipt.origin_controller=e.origin_controller;
   receipt.conversation_id=proof.conversation_id;receipt.conversation_binding_pending=false;
   receipt.recovery={kind:'CONFIRMED_UI_JOURNAL_AND_TERMINAL_PLAN',journal_sha256:shaFile(journalFile),
    intent_sha256:shaFile(intentFile),plan_sha256:proof.plan_sha256,conversation_id:proof.conversation_id,
    generation_id:proof.generation_id,lease_acquired_after_submission:true};
   const fd=fs.openSync(receiptFile,'wx',0o600);
   try{fs.writeFileSync(fd,JSON.stringify(receipt,null,2)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   const result=cp.spawnSync(process.execPath,[path.join(CODE_ROOT,'src','collect','controller-loop.js'),'mark',token,'DISPATCHED',
    JSON.stringify({reason:'CONFIRMED_PLAN_RECEIPT_RECOVERED',no_retry:true})],{encoding:'utf8',windowsHide:true});
   assert(result.status===0,'RECOVERED_RECEIPT_STATE_RECONCILIATION_REQUIRED');
   if(binding.first_hook_pending===true){
    const native=responses[0];
    firstHook.capture(root,binding,{hook_event_name:native.hook_event_name,conversation_id:native.conversation_id,
     generation_id:native.generation_id,model:native.model,timestamp:native.timestamp,
     workspace_roots:[binding.expected_workspace]},()=>new Date(),
     {source:'RECORDED_CURSOR_RESPONSE_PROJECTION',response_sha256:firstHook.sha(JSON.stringify(native))});
   }
   return {stage:'CONFIRMED_PLAN_RECEIPT_RECOVERED_NO_SEND',conversation_id:proof.conversation_id,
    generation_id:proof.generation_id,plan_sha256:proof.plan_sha256,no_retry:true};
  }catch(error){
   if(!fs.existsSync(receiptFile))poolStore.releaseSlotLease(root,poolIdentityFromManifest(root,e,resource));
   throw error;
  }
 });
}

function prepareAgyPlanBinding(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date()}={}){
 assert(e.mode==='Plan'&&e.executor==='agy-cli','AGY_PLAN_BINDING_MODE_REQUIRED');
 assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 const normalizedWorkspace=path.resolve(workspace);
 const planSpec=agyContract.resolveAgyProfile(planProfile(m));
 const buildSpec=agyContract.resolveAgyProfile(buildProfile(m));
 const derivedBase=(m.build_scope_policy||m.build_mutation==='ALLOW')
  ?derivedScope.saveBase(root,m.task_token,normalizedWorkspace):null;
 const plansDirectory=path.join(root,'state','agy-plans');
 let wakeTarget=null;
 if(poolEnabled(root)){
  // The active pool lease carries the originating controller; bind it once here
  // so the terminal wake can prove the exact controller without inventing a
  // Cursor hook claim or controller thread.
  const {lease}=assertPoolLease(root,e,{requireActive:true});
  wakeTarget={codex_thread_id:lease.controller_id,
   codex_thread_title:lease.controller_id,
   codex_wake_target_source:'POOL_LEASE_CONTROLLER'};
 }
 const next={schema_version:1,executor:'agy-cli',state:'ARMED',no_retry:true,
  task_id:m.task_id,task_token:m.task_token,plan_token:m.plan_token,phase:'PlanReady',
  expected_workspace:normalizedWorkspace,expected_model:planSpec.model,
  plan_expected_model:planSpec.model,build_expected_model:buildSpec.model,
  ...(e.controller_identity?{controller_identity:e.controller_identity}:{}),
  ...(e.origin_controller?{origin_controller:e.origin_controller}:{}),
  ...(derivedBase?{derived_scope_base:derivedBase}:{}),
  ...(e.run_artifact_inheritance?{inheritance_contract_sha256:runInheritance.hashCanonical(e.run_artifact_inheritance),
   source_task_token:e.run_artifact_inheritance.source_task_token}:{}),
  plans_directory:plansDirectory,conversation_id:null,
  ...(wakeTarget||{}),
  task_started_utc:now().toISOString()};
 writeTaskBinding(root,next,{expectedTaskSha256:bindingDigest(readTaskBinding(root,m.task_token)),skipCompatPointer:true});
 return {binding_file:taskBindingPath(root,m.task_token),executor:'agy-cli',expected_model:planSpec.model};
}
function selectExecutorForNewTask(root,m,e){
 if(m.executor!=='agy-cli')return {selected_executor:'cursor',fallback_applied:false,reason:'DEFAULT_CURSOR'};
 const quotaStatus=agyRunner.readQuotaStatus(root);
 const taskUnused=!['dispatches','collections','reviews','state/cursor-focus-free','state/dispatch-auto']
  .some(d=>fs.existsSync(path.join(root,d,m.task_token+'.json')))&&
  !fs.existsSync(path.join(root,'state','agy-cli',m.task_token+'.plan.json'))&&
  !fs.existsSync(path.join(root,'state','agy-cli',m.task_token+'.agent.json'))&&
  !fs.existsSync(path.join(root,'state','agy-cli',m.task_token+'.plan.events.jsonl'))&&
  !fs.existsSync(path.join(root,'state','agy-cli',m.task_token+'.agent.events.jsonl'))&&
  !fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json'))&&
  !fs.existsSync(path.join(root,'tasks',m.task_token+'.json'));
 const leases=poolEnabled(root)?poolStore.readLeases(root):[];
 const targetNorm=poolContract.normalizeWorkspace(e.workspace);
 const activeOrUnknownLeaseOnWorkspace=leases.some(l=>
  poolContract.normalizeWorkspace(l.workspace_path)===targetNorm&&
  ['RESERVED','ACTIVE','UNKNOWN','DRAINING'].includes(l.state));
 const decision=agyContract.canFallbackNextTaskToCursor({
  manifest:m,quotaStatus,taskUnused,activeOrUnknownLeaseOnWorkspace
 });
 if(decision.allow){
  return {selected_executor:'cursor',fallback_applied:true,reason:decision.reason,
   prior_quota_event_sha256:decision.prior_quota_event_sha256};
 }
 return {selected_executor:'agy-cli',fallback_applied:false,reason:decision.reason,prior_quota_event_sha256:null};
}
function run(m,e,{root=ROOT,preflightFn=preflight,prepareBindingFn=preparePlanWakeBinding,
 startWorkerFn=startSendWorker,observeTargetFn=observePoolTargetIdentity,
 ensureWindowFn=ensurePoolWorkspaceWindow,now=()=>new Date(),
 probeUsageFn=agyDriver.probeUsage,agyExe=null,
 codeRoot=CODE_ROOT,trustedRepo=undefined,verifyPinnedRuntimeFn=undefined,productionRoot=undefined}={}){
 assertDynamicPoolInitialized(root);
 // The official primary runner takes the same admission lease for preflight.
 // Do that first, then reacquire admission only for the durable intent. Holding
 // the lease around preflight deadlocks by contract: the child sees EEXIST.
 const isAgy=e.executor==='agy-cli';
 const auth=assertControllerDispatchAuthorized(root,m,e,{now,probeUsageFn,agyExe});
 const ready=preflightFn(m,e,{root,now,codeRoot,trustedRepo,verifyPinnedRuntimeFn,productionRoot,
  ...(auth?.quota_gate?{preverifiedQuotaAuth:auth,probeUsageFn,agyExe}:{})});
 const query=poolQuery(e,m);
 const resource=selectPoolResource(root,query);
 assert(!poolEnabled(root)||resource,'POOL_EXECUTOR_RESOURCE_NOT_REGISTERED_NO_SEND');
 const selectedExecutor=isAgy?'agy-cli':(m.executor==='cursor'||(resource&&(resource.executor||'cursor')!=='cursor')?'cursor':undefined);
 const isCrossExecutor=Boolean(resource&&selectedExecutor&&selectedExecutor!==(resource.executor||'cursor'));
 let observedTarget=null;
 let observationsByWorker=null;
 if(!isAgy&&resource){
  const mustObserve=isCrossExecutor||Boolean(resource.window_id&&resource.cdp_page_id)||process.env.CONTROLLER_LOOP_TARGET_OBSERVED==='1'||
   fs.existsSync(path.join(root,'state','observed-target',resource.worker_id+'.json'));
  if(mustObserve){
   observedTarget=observeTargetFn(root,query,cursorCandidateResource(resource,isCrossExecutor));
   if(!observedTarget||!observedTarget.window_id||!observedTarget.cdp_page_id||
      !observedTarget.browser_key||!observedTarget.target_key||
      (observedTarget.executor||'cursor')!=='cursor'||
      canonicalWorkspacePath(observedTarget.workspace_path)!==canonicalWorkspacePath(e.workspace))
    throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
   if(ready?.observed_target){
    for(const field of ['browser_key','target_key','window_id','cdp_page_id']){
     if(ready.observed_target[field]!==observedTarget[field])throw Error('POOL_TARGET_IDENTITY_MISMATCH');
    }
   }
   if(isCrossExecutor||Boolean(resource.window_id&&resource.cdp_page_id)){
    if(observedTarget.identity_observed!==true)throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
    if(!isCrossExecutor){
     observationsByWorker=[{worker_id:resource.worker_id,window_id:observedTarget.window_id,
      cdp_page_id:observedTarget.cdp_page_id,workspace_path:resource.workspace_path,evidence:true}];
    }else{
    const defaultTarget=targetContract.resolveResourceTarget(resource,registry.forRoot(root),null);
    if(observedTarget.browser_key===defaultTarget.browser_key||
       observedTarget.target_key===defaultTarget.target_key)
     throw Error('POOL_TARGET_IDENTITY_MISMATCH');
    observationsByWorker=[{worker_id:resource.worker_id,window_id:observedTarget.window_id,
     cdp_page_id:observedTarget.cdp_page_id,workspace_path:resource.workspace_path,evidence:true}];
    }
   }
  }
 }else if(isAgy&&resource){
  validateAgyPoolTarget(root,e,resource);
 }
 const identityExtra={...(selectedExecutor!==undefined?{executor:selectedExecutor}:{}),...(observedTarget?{observedTarget}:{})};
  function guardPoolTarget(lease){
   if(isAgy||!resource||!lease||!observedTarget)return;
   const observed=observeTargetFn(root,query,cursorCandidateResource(resource,isCrossExecutor));
   if(isCrossExecutor&&(!observed||!observed.window_id||!observed.cdp_page_id||
      !observed.browser_key||!observed.target_key||
      canonicalWorkspacePath(observed.workspace_path)!==canonicalWorkspacePath(e.workspace)))
    throw Error('POOL_TARGET_OBSERVATION_UNPROVEN');
   for(const field of ['browser_key','target_key','window_id','cdp_page_id']){
    if(lease[field]&&observed[field]&&lease[field]!==observed[field])
     throw Error('POOL_TARGET_IDENTITY_MISMATCH');
   }
  }
  const executeIntent=()=>{
   if(resource){
    const leaseOpts=observationsByWorker?{observationsByWorker}:{};
    const acquired=poolStore.acquireSlotLease(root,poolIdentityFromManifest(root,query,resource,{owner:'dispatch-task-run',...identityExtra}),leaseOpts);
    if(!acquired.ok)throw Error(acquired.code);
    guardPoolTarget(acquired.lease);
   }
  try{
   if(e.mode==='Plan'){
    if(isAgy)prepareAgyPlanBinding(m,e,{root});
    else prepareBindingFn(m,e,{root,codeRoot,trustedRepo,verifyPinnedRuntimeFn,productionRoot,observeTargetFn});
   }else if(isAgy&&e.mode==='Agent'){
    // Direct Agent does not create a Plan binding; verify the workspace git
    // baseline before recording the durable send intent.
    const base=derivedScope.baseline(path.resolve(e.workspace));
    assert(base&&/^[0-9a-f]{40}$/i.test(base.head||''),'AGY_DIRECT_AGENT_BASELINE_REQUIRED');
   }
   const inheritanceCheck=verifyTaskInheritance(root,e,{requireSuccessorOwnership:true});
   // Persist intent BEFORE the official primary runner can alter the GUI.
   const intent=path.join(root,'state','dispatch-auto',m.task_token+'.json');
   fs.mkdirSync(path.dirname(intent),{recursive:true});
   fs.writeFileSync(intent,JSON.stringify({
    schema_version:1,task_token:m.task_token,task_id:m.task_id,
    ...(isAgy?{executor:'agy-cli'}:selectedExecutor==='cursor'&&isCrossExecutor?{executor:'cursor'}:{}),
    ...(isAgy&&e.mode==='Agent'?{execution_kind:'DIRECT_AGENT',allowed_write_scope_sha256:sha(JSON.stringify(e.write_scope))}:{}),
    ...(inheritanceCheck?{inheritance_contract_sha256:inheritanceCheck.contract_sha256,
     inheritance_snapshot_sha256:inheritanceCheck.snapshot_sha256,
     source_task_token:e.run_artifact_inheritance.source_task_token,
     inheritance_status:inheritanceCheck.status,
     inheritance_degradation_reason:inheritanceCheck.degradation_reason||null}:{}),
    envelope_sha256:ready.sha256,requested_mode:e.mode,
    requested_model_profile:planProfile(m),requested_plan_model_profile:planProfile(m),
    requested_build_model_profile:buildProfile(m),
    ...(resource?{worker_id:resource.worker_id,project_id:resource.project_id,
     controller_id:resource.controller_id,workspace_id:resource.workspace_id,
     ...(observedTarget?{browser_key:observedTarget.browser_key,target_key:observedTarget.target_key,
      slot_id:observedTarget.slot_id,window_id:observedTarget.window_id,
      cdp_page_id:observedTarget.cdp_page_id,identity_sha256:observedTarget.identity_sha256}:{})}:{}),
    ...(e.controller_identity?{controller_identity:e.controller_identity}:{}),
    ...(e.origin_controller?{origin_controller:e.origin_controller}:{}),
    ...(auth?.quota_gate?{quota_gate:auth.quota_gate}:{}),
    status:'SEND_INTENT_NO_AUTO_RETRY',created_at:new Date().toISOString()
    },null,2)+'\n',{encoding:'utf8',flag:'wx'});
  }catch(error){
   if(resource)poolStore.releaseSlotLease(root,poolIdentityFromManifest(root,query,resource,identityExtra));
   throw error;
  }
 };
 runtimeQuiescence.withAdmission(root,'dispatch-task-run',executeIntent);
 // Keep the task lease through detached submission, receipt and subsequent Build.
 // The child verifies the existing lease; it must not acquire a second one.
 return startWorkerFn(m,ready,{root});
}
const HOOK_MODEL_PREFIX={
 'Claude Opus 5.5':'claude-opus-5-5','Gemini 4 Argon':'gemini-4-argon',
 'Gemini 4 Neon':'gemini-4-neon',
 'GPT-5.6 Sol':'gpt-5-6-sol','Grok 4.7':'grok-4-7','Muse Wonder':'muse-wonder-1-0',
 'GPT-6 Astra':'gpt-6-astra','Auto':'auto'
};
// #1216: verified picker label, 300K/nonfast, and native afterAgentResponse
// agreed on this exact profile. Other efforts/contexts need their own evidence.
const SONNET_56_LOW_PROFILE_SHA256='E4DC88987FE07B7090125BA681AA0B92F74DA2A766B8C06D7BFC53BD9C72AF5F';
// #0105: the verified Sol High 272K nonfast picker and native response
// agreed on this exact ID. Other tuples require independent evidence.
const SOL_62_HIGH_PROFILE_SHA256='26EFBAB76B9DA9C9B1D30CDA6BBAA756562B19D5DF0C25E6E63047A8EDD534E9';
// #1208: exact Sol Medium 272K nonfast profile; native response 7bd52328
// reported gpt-6.1-sol-medium. Other tuples remain unapproved.
const SOL_61_MEDIUM_PROFILE_SHA256='C07659116703E098E53AA71C26D97774F3773321B9F6AA56E5BE4C546C93B154';
// Composer 2.5 Fast: exact picker tuple and native sessionStart both identify
// composer-2.5-fast. Response hooks still have to match the registered task.
const COMPOSER_25_FAST_PROFILE_SHA256='0ACA34F7BEA5AB09298BAD6B433E60EFD3CE0DAE5EEDC3CAB670F92C55FB64C4';
// #1820: the reviewed DirectAgent collection and native response agree on
// gpt-6-luna-high for this exact picker tuple. This mapping is for reviewed
// settlement only; new Plan/Build hooks still use their first-hook gates.
const LUNA_HIGH_DIRECT_AGENT_PROFILE_SHA256='1BA2E09BE9E9CD9F78455DD7D03E0027F75D69C12CCF951064E68C063B1E1649';
function reviewedDirectAgentHookModelId(profile){
 const known=knownHookModelId(profile);
 return known||(firstHook.profileHash(profile)===LUNA_HIGH_DIRECT_AGENT_PROFILE_SHA256?'gpt-6-luna-high':null);
}
function exactReviewedHookModelId(profile){
 const hash=firstHook.profileHash(profile);
 if(hash===COMPOSER_25_FAST_PROFILE_SHA256)return 'composer-2.5-fast';
 if(hash===SONNET_56_LOW_PROFILE_SHA256)return 'claude-sonnet-5-6-low';
 if(hash===SOL_62_HIGH_PROFILE_SHA256)return 'gpt-6.2-sol-high';
 if(hash===SOL_61_MEDIUM_PROFILE_SHA256)return 'gpt-6.1-sol-medium';
 return null;
}
function hookModelId(profile){
 checkProfile(profile);
 const reviewed=exactReviewedHookModelId(profile);
 if(reviewed)return reviewed;
 // Exact native ID observed in the accepted #1441 Plan response. Do not
 // extrapolate other efforts or Fast configurations from this observation.
 if(profile.model==='GPT-6.2 Astra'&&profile.reasoning==='Max'&&profile.fast===false&&profile.context==='272K')
  return 'gpt-6.2-astra-max';
 const prefix=HOOK_MODEL_PREFIX[profile.model];
 assert(prefix,'WAKE_MODEL_ID_UNMAPPED');
 const effort={'Extra High':'xhigh'}[profile.reasoning]||profile.reasoning.toLowerCase().replace(/[^a-z0-9]+/g,'-');
 return prefix+(profile.model==='Auto'?'':'-'+effort)+(profile.fast?'-fast':'');
}
function continuationDecision({claim,claimFile,binding,lease,settlements,responses,transcript,
 handoffs=[],dispatch=null,task=null,planArtifact=null,observed=false}){
 if(observed&&!claim&&!claimFile){
  const decision=continuationContract.classifyObservedContinuation({binding,lease,settlements,responses,
   transcript,handoffs,dispatch,task,planArtifact,claimPresent:false});
  if(decision.status!=='CONTINUATION_UNCLAIMED_REAL_TERMINAL')
   return {...decision,settlement_excluded:false};
  const details=continuationContract.buildObservedContinuationDetails({binding,decision});
  if(!details||!continuationContract.observedEventMessageId(details))
   return {status:'CONTINUATION_IDENTITY_INCOMPLETE_NO_SEND',no_retry:true,settlement_excluded:false};
  return {...decision,details,settlement_excluded:false};
 }
 const decision=continuationContract.classifyContinuation({claim,claimFile,binding,lease,settlements,responses,transcript});
 const registered=binding&&TOKEN.test(binding.task_token||'')&&UUID.test(binding.codex_thread_id||'')&&
  binding.no_retry===true&&(!lease||lease.task_token===binding.task_token);
 if(!registered)return {status:'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND',no_retry:true};
 if(['CONTINUATION_PRE_SEND_REFUSAL','CONTINUATION_UNCLAIMED_REAL_TERMINAL'].includes(decision.status)){
  const details=continuationContract.buildContinuationDetails({claim,claimId:decision.claim_id,
   evidence:{continuation_class:decision.continuation_class,send_state:decision.send_state}});
  return {...decision,details,settlement_excluded:false};
 }
 return {...decision,settlement_excluded:decision.status==='CONTINUATION_SETTLED_NO_SEND'};
}
// Existing Luna High contracts predate the first-hook opt-in. Observe the
// native Build response rather than inventing a Hook ID or editing the
// reviewed manifest. The normal picker proof and independent review still
// gate capture/replay; other profiles retain their explicit opt-in.
function firstHookEnabled(m,phase){
 if(m.first_hook_observation?.includes(phase))return true;
 if(m.executor!=='cursor'||m.mode!=='Plan'||phase!=='BuildComplete')return false;
 const p=buildProfile(m);
 return p.model==='GPT-6 Luna'&&p.reasoning==='High'&&p.context==='272K'&&p.fast===false&&p.thinking===undefined;
}
function hookFor(m,phase,root=ROOT,allowPending=false){
 const profile=phase==='PlanReady'?(m.plan_model_profile||m.model_profile||m.build_model_profile):
  (m.build_model_profile||m.model_profile||m.plan_model_profile);
 const known=knownHookModelId(profile);
 if(known)return known;
 const approved=firstHook.approvedModel(root,profile);
 if(approved)return approved;
 if(allowPending&&firstHookEnabled(m,phase))return firstHook.PENDING;
 return hookModelId(profile);
}
function modelProfileDigest(profile){
 checkProfile(profile);
 return sha(JSON.stringify([profile.model,profile.context,profile.reasoning,profile.fast,profile.thinking??null]));
}
function matchesBuildHookBinding(binding,profile,expected){
 if(typeof expected!=='string'||!expected)return false;
 if(binding.build_expected_model===expected)return true;
 if(binding.build_expected_model===undefined)return binding.expected_model===expected;
 return binding.phase==='PlanReady'&&binding.build_hook_pending===true&&binding.build_expected_model===null&&
  binding.build_model_profile_sha256===modelProfileDigest(profile);
}
function knownHookModelId(profile){
 checkProfile(profile);
 const reviewed=exactReviewedHookModelId(profile);
 return reviewed||(Object.hasOwn(HOOK_MODEL_PREFIX,profile.model)?hookModelId(profile):null);
}
function claimRows(root,taskToken){
 const dir=path.join(root,'state','cursor-wake-event-claims');
 if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir).filter(name=>name.endsWith('.json')).flatMap(name=>{
  try{
   const file=path.join(dir,name),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size>64*1024)return [];
   const value=JSON.parse(fs.readFileSync(file,'utf8'));
   return value?.task_token===taskToken?[value]:[];
  }catch{return []}
 });
}
// Only this receiver branch proves the send InvokePattern was unavailable before invocation.
// Keep raw claims immutable; the armed binding pins the exact selection and reviewed Plan.
function selectPlanReadyClaims(claims,binding){
 const plans=claims.filter(x=>x.phase==='PlanReady');
 if(plans.length<=1&&!binding.plan_ready_claim_selection)return {claims,proof:null};
 const model=binding.plan_expected_model||binding.expected_model;
 const identity=c=>c.task_id===binding.task_id&&c.task_token===binding.task_token&&c.no_retry===true&&
  c.conversation_id===binding.conversation_id&&UUID.test(c.generation_id||'')&&c.model===model&&
  canonicalWorkspacePath(c.workspace)===canonicalWorkspacePath(binding.expected_workspace)&&
  c.event?.hook_event_name==='afterAgentResponse'&&c.event.conversation_id===c.conversation_id&&
  c.event.generation_id===c.generation_id&&c.event.model===model&&
  Array.isArray(c.event.workspace_roots)&&c.event.workspace_roots.length===1&&
  canonicalWorkspacePath(c.event.workspace_roots[0])===canonicalWorkspacePath(binding.expected_workspace)&&
  c.binding?.task_id===binding.task_id&&c.binding.task_token===binding.task_token&&
  c.binding.plan_token===binding.plan_token&&c.binding.codex_thread_id===binding.codex_thread_id&&
  c.binding.conversation_id===binding.conversation_id&&
  canonicalWorkspacePath(c.binding.expected_workspace)===canonicalWorkspacePath(binding.expected_workspace)&&
  c.binding.expected_model===model;
 const successes=plans.filter(c=>identity(c)&&c.status==='WAKE_CONFIRMED'&&c.receiver_status==='UIA_WAKE_CONFIRMED'&&
  c.receiver_exit_code===0&&c.receiver_ok===true&&c.receiver_send_attempted===true&&
  c.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&
  ['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']
   .every(stage=>c.receiver_stages?.includes(stage)));
 assert(successes.length===1,'PLAN_READY_CLAIM_SELECTION_NOT_UNIQUE');
 const success=successes[0],excluded=plans.filter(c=>c!==success);
 for(const c of excluded){
  const stages=c.receiver_stages;
  // A later duplicate may select the target sidebar, but must never enter
  // composer/draft/send processing. Preserve the original confirmed claim.
  const duplicateNoSend=identity(c)&&c.generation_id!==success.generation_id&&
   c.status==='DUPLICATE_NO_SEND'&&c.receiver_status===c.status&&
   c.receiver_exit_code===0&&c.receiver_ok===true&&c.receiver_send_attempted===null&&
   c.receiver_send_method===null&&Array.isArray(stages)&&
   ['session_binding_verified','expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','target_selection_readback_complete'].every(s=>stages.includes(s))&&
   stages.every(s=>['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
    'response_journal_read','expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','before_chatgpt_window_lookup','chatgpt_window_found',
    'initial_control_tree_read','target_sidebar_invoke_start','target_sidebar_invoke_returned',
    'target_selection_readback_complete'].includes(s))&&
   Number.isFinite(Date.parse(success.completed_at))&&Number.isFinite(Date.parse(c.claimed_at))&&
   Number.isFinite(Date.parse(c.completed_at))&&Date.parse(success.completed_at)<Date.parse(c.claimed_at)&&
   Date.parse(c.claimed_at)<=Date.parse(c.completed_at);
  if(duplicateNoSend)continue;
  assert(identity(c)&&c.generation_id!==success.generation_id&&
   c.status==='SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND'&&c.receiver_status===c.status&&
   c.receiver_exit_code===4&&c.receiver_ok===false&&c.receiver_send_attempted!==true&&
   c.receiver_send_method==null&&Array.isArray(stages)&&
   ['session_binding_verified','expected_generation_found','transcript_success_verified','plan_binding_verified',
    'bound_generation_validated','target_thread_and_composer_verified','draft_written','draft_readback_verified']
    .every(stage=>stages.includes(stage))&&
   !stages.some(stage=>/invoke_start|invoke_returned|enter_sent|message_marker_readback_verified/.test(stage)&&
    !stage.startsWith('target_sidebar_'))&&
   Number.isFinite(Date.parse(c.completed_at))&&Number.isFinite(Date.parse(success.claimed_at))&&
   Date.parse(c.completed_at)<Date.parse(success.claimed_at),'PLAN_READY_CLAIM_SELECTION_NO_SEND_NOT_PROVEN');
 }
 const proof={schema_version:1,selected_claim_sha256:sha(JSON.stringify(success)),
  excluded_claim_sha256:excluded.map(c=>sha(JSON.stringify(c))).sort()};
 if(binding.plan_ready_claim_selection){
  assert(JSON.stringify(proof)===JSON.stringify(binding.plan_ready_claim_selection)&&
   typeof binding.build_plan_file==='string'&&fs.existsSync(binding.build_plan_file)&&
   shaFile(binding.build_plan_file)===binding.build_plan_sha256,'PLAN_READY_CLAIM_SELECTION_CHANGED');
 }
 return {claims:claims.filter(c=>!excluded.includes(c)),proof};
}
function bindingClaimRows(root,binding){
 const claims=claimRows(root,binding.task_token);
 return binding.plan_ready_claim_selection?selectPlanReadyClaims(claims,binding).claims:claims;
}
// A reviewed same-session revision can have only pre-send hook refusals.
// Do not turn those refusals into a confirmed wake or accept an uncertain send.
function reviewedRevisionWithoutWake(root,m,e,binding,claims,model,proven){
 const plans=claims.filter(c=>c.phase==='PlanReady');
 if(plans.length!==claims.length||!plans.length)return null;
 const same=c=>c.task_id===m.task_id&&c.task_token===m.task_token&&c.no_retry===true&&
  c.conversation_id===proven.conversation_id&&UUID.test(c.generation_id||'')&&c.model===model&&
  canonicalWorkspacePath(c.workspace)===canonicalWorkspacePath(e.workspace)&&
  c.event?.hook_event_name==='afterAgentResponse'&&c.event.conversation_id===c.conversation_id&&
  c.event.generation_id===c.generation_id&&c.event.model===model&&
  Array.isArray(c.event.workspace_roots)&&c.event.workspace_roots.length===1&&
  canonicalWorkspacePath(c.event.workspace_roots[0])===canonicalWorkspacePath(e.workspace)&&
  c.binding?.task_id===m.task_id&&c.binding.task_token===m.task_token&&
  c.binding.plan_token===m.plan_token&&c.binding.codex_thread_id===binding.codex_thread_id&&
  c.binding.expected_model===model&&
  canonicalWorkspacePath(c.binding.expected_workspace)===canonicalWorkspacePath(e.workspace)&&
  (c.binding.conversation_id==null||c.binding.conversation_id===proven.conversation_id);
 const missingBeforeBinding=c=>c.status==='EXPECTED_GENERATION_PLAN_BINDING_MISSING'&&
  c.receiver_status===c.status&&c.receiver_exit_code===3&&c.receiver_ok===false&&
  c.receiver_send_attempted===false&&c.receiver_send_method==null&&
  Array.isArray(c.receiver_stages)&&c.receiver_stages.at(-1)==='transcript_success_verified'&&
  ['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'response_journal_read','expected_generation_found','transcript_success_verified']
   .every(s=>c.receiver_stages.includes(s))&&
  !c.receiver_stages.some(s=>/invoke|draft|submit|enter_sent|message_marker/.test(s));
 const selected=plans.filter(c=>c.generation_id===proven.generation_id);
 if(new Set(plans.map(c=>c.generation_id)).size!==plans.length||selected.length!==1||
  !plans.every(c=>same(c)&&(preSendPlanReadyFailure(c)||missingBeforeBinding(c))))return null;
 const proof={schema_version:1,selected_claim_sha256:sha(JSON.stringify(selected[0])),
  excluded_claim_sha256:plans.filter(c=>c!==selected[0]).map(c=>sha(JSON.stringify(c))).sort()};
 if(binding.phase==='BuildComplete'&&
  JSON.stringify(binding.reviewed_revision_claim_selection)!==JSON.stringify(proof))return null;
 return {...proven,revision_claim_selection:proof};
}
function acceptedPlanWithoutWake(root,m,e,binding,claims,model){
 // A quota-failed or pre-send-refused earlier Plan generation never displaces a
 // later reviewed, committed Plan generation. Resolve the committed generation
 // from the reviewed collection first; any non-matching claim is diagnostic only.
 const revisionCollection=readMaybe(path.join(root,'collections',m.task_token+'.json'));
 if(revisionCollection?.plan_artifact||revisionCollection?.revision_evidence){
  try{
   const proven=reviewedPlan({root,m,e,binding,expectedModel:model});
   const earlierFailures=claims.filter(c=>c.phase==='PlanReady'&&c.generation_id&&
    c.generation_id!==proven.generation_id&&c.no_retry===true);
   const committedClaim=claims.find(c=>c.phase==='PlanReady'&&c.generation_id===proven.generation_id);
   if(revisionCollection.revision_evidence){
    const noWake=reviewedRevisionWithoutWake(root,m,e,binding,claims,model,proven);
    if(noWake)return {...noWake,source:'COMMITTED_ACCEPTED_REVIEWED_REVISION_NO_WAKE',
     committed_plan_generation_id:proven.generation_id,
     earlier_failed_generation_ids:earlierFailures.map(c=>c.generation_id),
     generation_isolation:'REVIEWED_COMMITTED_PLAN_PRE_SEND_REFUSALS'};
    const revision=reviewedRevisionForBinding({root,m,e,expectedModel:model,claims,
     binding:{...binding,conversation_id:proven.conversation_id,build_armed_from_generation:proven.generation_id}});
    return {...revision,source:'COMMITTED_ACCEPTED_REVIEWED_REVISION',
     committed_plan_generation_id:proven.generation_id,
     earlier_failed_generation_ids:earlierFailures.map(c=>c.generation_id),
     generation_isolation:'REVIEWED_COMMITTED_PLAN_SEPARATED_FROM_EARLIER_FAILURE'};
   }
   return {...proven,source:'COMMITTED_ACCEPTED_PLAN_DOT_SYSTEM_EVENT',
    committed_plan_generation_id:proven.generation_id,
    earlier_failed_generation_ids:earlierFailures.map(c=>c.generation_id),
    generation_isolation:committedClaim
     ? 'REVIEWED_COMMITTED_PLAN_SEPARATED_FROM_EARLIER_FAILURE'
     : 'REVIEWED_COMMITTED_PLAN_NO_WAKE'};
  }catch{}
 }
 // A native written Plan may have two failed pre-send wake attempts, the
 // second for a tokenless background summary. Neither is a recipient receipt.
 // Only the committed, independently accepted artifact authorizes continuation.
 if(claims.length===2){
  const collection=readMaybe(path.join(root,'collections',m.task_token+'.json'));
  if(collection?.plan_artifact?.native_write_verified===true){
   const proven=reviewedPlan({root,m,e,binding,expectedModel:model});
   const original=claims.find(c=>c.generation_id===proven.generation_id),other=claims.find(c=>c!==original);
   const valid=c=>c&&c.phase==='PlanReady'&&c.task_id===m.task_id&&c.task_token===m.task_token&&
    c.conversation_id===proven.conversation_id&&c.model===model&&c.binding?.codex_thread_id===binding.codex_thread_id&&
    c.binding?.task_token===m.task_token&&c.binding?.plan_token===m.plan_token&&
    canonicalWorkspacePath(c.workspace)===canonicalWorkspacePath(e.workspace)&&
    c.event?.model===model&&c.event.conversation_id===c.conversation_id&&c.event.generation_id===c.generation_id&&
    Array.isArray(c.event.workspace_roots)&&c.event.workspace_roots.length===1&&
    canonicalWorkspacePath(c.event.workspace_roots[0])===canonicalWorkspacePath(e.workspace)&&
    c.status==='TARGET_THREAD_OR_MODE_MISMATCH'&&preSendPlanReadyFailure(c);
   if(valid(original)&&valid(other)&&other.generation_id!==original.generation_id&&
      Date.parse(original.completed_at)<Date.parse(other.claimed_at)){
    const dir=path.join(TRACE_ROOT,path.win32.basename(e.workspace),proven.conversation_id);
    const rows=fs.readFileSync(path.join(dir,'responses.jsonl'),'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const later=rows.filter(r=>r.generation_id===other.generation_id&&r.conversation_id===proven.conversation_id&&
     r.model===model&&r.hook_event_name==='afterAgentResponse'&&typeof r.text==='string'&&r.text.length>0);
    if(later.length===1&&!later[0].text.includes(m.task_token)){
     const tx=fs.readFileSync(later[0].transcript_path,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
     const text=x=>(x.message?.content||[]).filter?.(i=>i.type==='text').map(i=>i.text||'').join('')||'';
     const hits=tx.map((x,i)=>x.role==='assistant'&&text(x)===later[0].text?i:-1).filter(i=>i>=0);
     if(hits.length===1){
      let start=hits[0]-1;while(start>=0&&tx[start].type!=='turn_ended')start--;
      const end=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
      const readOnly=tx.slice(start+1,hits[0]).every(x=>!(x.message?.content||[]).some?.(i=>i.type==='tool_use'&&
       !(i.name==='Read'&&typeof i.input?.path==='string'&&/[\\/]terminals[\\/][^\\/]+\.txt$/i.test(i.input.path))));
      if(start>=0&&readOnly&&end?.type==='turn_ended'&&end.status==='success')
       return {...proven,source:'COMMITTED_ACCEPTED_NATIVE_WRITE_PLAN_PRE_SEND_FAILURES'};
     }
    }
   }
  }
 }
 // The acting Dot may actually receive the authenticated Dispatcher failure
 // event and review the exact collected Plan. Preserve the original failed
 // Codex claim and the no-retry semantics; this is not a Codex receipt.
 if(claims.length===1){
  const c=claims[0],d=c.dispatcher_escalation;
  if(c.phase==='PlanReady'&&c.status==='TARGET_THREAD_OR_MODE_MISMATCH'&&
   c.receiver_exit_code===4&&c.receiver_send_attempted!==true&&c.no_retry===true&&
   c.receiver_diagnostics?.observed_title==='dot'&&c.receiver_diagnostics?.observed_mode==='ChatGPT'&&
   c.task_id===m.task_id&&c.task_token===m.task_token&&c.model===model&&
   canonicalWorkspacePath(c.workspace)===canonicalWorkspacePath(e.workspace)&&
   c.binding?.codex_thread_id===binding.codex_thread_id&&UUID.test(d?.system_event_message_id||'')){
   const {readMessage}=require('../dispatcher/message-store.js');
   const event=readMessage(d.system_event_message_id,{dataRoot:root}).record;
   const source=readMessage(d.event_message_id,{dataRoot:root}).record;
   const review=readMaybe(path.join(root,'reviews',m.task_token+'.json'));
   const receipt=event?.recipient_receipts?.find(x=>x.confirmed_by==='dot'&&x.comment_id===d.comment_id);
   const body=source&&JSON.parse(source.original_body);
   if(event?.delivery_state==='DOT_READBACK_CONFIRMED'&&event.source?.role==='dispatcher'&&
    event.target?.role==='dot'&&event.task_id===m.task_id&&
    event.event_source_message_id===source?.message_id&&receipt&&
    event.system_event_delivery?.comment_id===d.comment_id&&
    event.system_event_delivery?.record_sha256===source?.system_event_delivery?.record_sha256&&
    source?.source?.role==='runner'&&source.target?.role==='dot'&&
    body?.event_type==='runner-wake-failure'&&body.task_token===m.task_token&&
    body.phase==='PlanReady'&&body.conversation_id===c.conversation_id&&body.generation_id===c.generation_id&&
    body.target_thread_id===binding.codex_thread_id&&body.claim_status===c.status&&
    review?.note?.startsWith('Dot acting controller:')&&review.note.endsWith('Source Dispatcher event '+d.comment_id+'.')){
    const proven=reviewedPlan({root,m,e,binding,expectedModel:model});
    assert(proven.conversation_id===c.conversation_id&&proven.generation_id===c.generation_id,'DOT_PLAN_REVIEW_IDENTITY_MISMATCH');
    return {...proven,source:'COMMITTED_ACCEPTED_PLAN_DOT_SYSTEM_EVENT',dot_receipt_id:receipt.receipt_id};
   }
  }
  return null;
 }
 // Other existing, uncertain, or conflicting wake claims remain unchanged.
 if(claims.length||!m.first_hook_observation?.includes('PlanReady')||
    (binding.expected_model!==firstHook.PENDING&&binding.plan_ready_confirmation!=='REVIEWED_COMMITTED_PLAN_NO_WAKE'))
  return null;
 return reviewedPlan({root,m,e,binding,expectedModel:model});
}
// Legacy Plan collections remain immutable. A completed Build on a different
// model can be reviewed as product evidence without asserting a successful wake.
function settleObservedBuild(m,options={}){
 const root=options.root||ROOT;
 return runtimeQuiescence.withAdmission(root,'controller-dispatch-task:settle-observed-build',()=>settleObservedBuildUnlocked(m,options));
}
function settleObservedBuildUnlocked(m,{root=ROOT,traceRoot,projectsRoot,threadId,turnId,decision,controllerConfirmed=false}={}){
const b=bindingForTask(root,m.task_token);
 assert(controllerConfirmed&&UUID.test(turnId||'')&&threadId===b?.codex_thread_id&&
  ['ACCEPTED','NEEDS_FOLLOWUP'].includes(decision)&&b.task_token===m.task_token&&b.task_id===m.task_id,
  'OBSERVED_BUILD_REVIEW_REQUIRED');
 const {proof,evidence_sha256}=observedBuildDeviationEvidence(root,b,{traceRoot,projectsRoot,allowSettled:true});
 const review={codex_thread_id:threadId,turn_id:turnId,decision,
   source:'CONTROLLER_VERIFIED_CODEX_REVIEW'};
 const file=path.join(root,'state','cursor-wake-failure-settlements',m.task_token+'.BuildComplete.json');
 const record={schema_version:1,status:proof.kind==='OBSERVED_TERMINAL_BUILD_UNKNOWN_DELIVERY'
  ?'REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY':'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',no_retry:true,
  settled_at:new Date().toISOString(),review,evidence:proof,evidence_sha256};
 try{firstHook.once(file,record)}catch(error){
  if(error.code!=='EEXIST')throw error;
  const old=readMaybe(file);
  assert(old?.status===record.status&&old.evidence_sha256===evidence_sha256&&
   JSON.stringify(old.review)===JSON.stringify(record.review),'OBSERVED_BUILD_SETTLEMENT_CONFLICT');
 }
 const reviewAttachment={proof,evidence_sha256,review};
 const archiveFile=forceArchivePath(root,m.task_token);
 const archive=readMaybe(archiveFile,128*1024); const {observed_build:priorObservedBuild,...originalArchive}=archive||{};
 if(archive?.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'&&
   archive.task_token===m.task_token&&archive.task_id===m.task_id&&
   bindingDigest(originalArchive)===b.operator_archive_sha256){
  if(archive.observed_build){
   assert(archive.observed_build.evidence_sha256===evidence_sha256&&
     JSON.stringify(archive.observed_build)===JSON.stringify(reviewAttachment),
     'OBSERVED_BUILD_ARCHIVE_ATTACHMENT_CONFLICT');
   return {stage:record.status,evidence_sha256,decision,no_retry:true,
    observed_build_attached:true,archive_sha256:bindingDigest(originalArchive)};
  }
  const before=fs.readFileSync(archiveFile,'utf8');
  const next={...originalArchive,observed_build:reviewAttachment};
  const updated=JSON.stringify(next,null,2)+'\n';
  // Digest-checked, single-field attachment: the original archive bytes are
  // verified immediately before and after, and no task/state/collection/
  // invocation/history file is touched.
  assert(bindingDigest(JSON.parse(before))===b.operator_archive_sha256,
    'OBSERVED_BUILD_ARCHIVE_BYTES_CHANGED');
  const tmp=archiveFile+'.observed-'+process.pid+'.tmp';
  try{
   const fd=fs.openSync(tmp,'wx');
   try{fs.writeFileSync(fd,updated,'utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   assert(fs.readFileSync(archiveFile,'utf8')===before,'OBSERVED_BUILD_ARCHIVE_BYTES_CHANGED');
   fs.renameSync(tmp,archiveFile);
  }finally{try{fs.unlinkSync(tmp)}catch{}}
  return {stage:record.status,evidence_sha256,decision,no_retry:true,
   observed_build_attached:true,archive_sha256:bindingDigest(next)};
 }
 return {stage:record.status,evidence_sha256,decision,no_retry:true,
  observed_build_attached:false};
}

function terminalBuildModelMismatchEvidence(root,prior){
 assert(prior?.phase==='BuildComplete'&&prior.state==='ARMED'&&prior.no_retry===true&&
  safePlanToken(prior.task_token)&&typeof prior.task_id==='string'&&
  UUID.test(prior.conversation_id||'')&&UUID.test(prior.codex_thread_id||''),
  'BUILD_FAILURE_BINDING_INVALID');
 const expectedModel=prior.build_expected_model||prior.expected_model;
 assert(typeof expectedModel==='string'&&expectedModel,'BUILD_FAILURE_EXPECTED_MODEL_MISSING');
 const taskFile=path.join(root,'tasks',prior.task_token+'.json');
 const stateFile=path.join(root,'state',prior.task_token+'.json');
 const collectionFile=buildResultPath(root,prior.task_token,'collections');
 const invocationFile=path.join(root,'state','cursor-build-invocations',prior.task_token+'.json');
 const task=readMaybe(taskFile),state=readMaybe(stateFile),collection=readMaybe(collectionFile),invocation=readMaybe(invocationFile);
 assert(task?.task_id===prior.task_id&&task.task_token===prior.task_token&&task.mode==='Plan'&&
  path.resolve(task.workspace||'').toLowerCase()===path.resolve(prior.expected_workspace||'').toLowerCase(),
  'BUILD_FAILURE_TASK_BINDING_MISMATCH');
 assert(state?.task_token===prior.task_token&&state.state==='CONTROLLER_READY'&&
  state.collection_commit?.status==='COMMITTED'&&state.collection_commit.task_id===prior.task_id&&
  state.collection_commit.task_token===prior.task_token&&state.collection_commit.batch_id===task.batch_id,
  'BUILD_FAILURE_COLLECTION_NOT_COMMITTED');
 const canonicalCollection=path.resolve(collectionFile);
 assert(path.resolve(root,state.collection_commit.collection_path||'')===canonicalCollection&&
  state.collection_commit.collection_sha256===shaFile(collectionFile)&&
  state.collection_sha256===state.collection_commit.collection_sha256&&
  collection?.collection_commit_transaction_id===state.collection_commit.transaction_id&&
  collection.task_token===prior.task_token,
  'BUILD_FAILURE_COLLECTION_COMMIT_MISMATCH');
 const identity=collection.identity||{},response=collection.response_evidence||{};
 const observedModel=response.model;
 const canonicalWorkspace=value=>{
  if(typeof value!=='string'||!value.trim())return null;
  const cursorDrivePath=value.match(/^\/([a-z]):[\\/](.*)$/i);
  const normalized=cursorDrivePath
   ?cursorDrivePath[1]+':\\'+cursorDrivePath[2].replace(/[\\/]+/g,'\\')
   :value;
  return path.resolve(normalized).toLowerCase();
 };
 const workspaceMatches=value=>canonicalWorkspace(value)===canonicalWorkspace(prior.expected_workspace);
 assert(identity.conversation_id===prior.conversation_id&&UUID.test(identity.generation_id||'')&&
  response.conversation_id===identity.conversation_id&&response.generation_id===identity.generation_id&&
  workspaceMatches(identity.workspace)&&workspaceMatches(response.workspace_root)&&
  typeof observedModel==='string'&&observedModel&&observedModel!==expectedModel&&
  typeof response.final_response_text==='string'&&
  response.final_response_text.trimEnd().split(/\r?\n/).at(-1)==='TASK_TOKEN: '+prior.task_token,
  'BUILD_FAILURE_TERMINAL_RESPONSE_NOT_PROVEN');
 const planFile=prior.build_plan_file;
 assert(typeof planFile==='string'&&fs.existsSync(planFile),'BUILD_FAILURE_PLAN_ARTIFACT_MISSING');
 const planStat=fs.lstatSync(planFile);
 assert(planStat.isFile()&&!planStat.isSymbolicLink()&&planStat.size>0&&planStat.size<=200000&&
  shaFile(planFile)===prior.build_plan_sha256,'BUILD_FAILURE_PLAN_ARTIFACT_CHANGED');
 const planText=fs.readFileSync(planFile,'utf8');
 assert(planText.includes(prior.task_id)&&planText.includes(prior.task_token)&&
  planText.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+prior.plan_token,
  'BUILD_FAILURE_PLAN_ARTIFACT_IDENTITY_MISMATCH');
 const claims=bindingClaimRows(root,prior),planClaims=claims.filter(x=>x.phase==='PlanReady'),
  buildClaims=claims.filter(x=>x.phase==='BuildComplete');
 assert(claims.length===1&&planClaims.length===1&&buildClaims.length===0,
  'BUILD_FAILURE_EVENT_CLAIMS_CONFLICT');
 const plan=planClaims[0],planModel=prior.plan_expected_model||prior.expected_model;
 const planIdentityMatches=plan.task_id===prior.task_id&&plan.task_token===prior.task_token&&
  plan.conversation_id===prior.conversation_id&&plan.generation_id===prior.build_armed_from_generation&&
  plan.model===planModel&&workspaceMatches(plan.workspace)&&
  plan.event?.hook_event_name==='afterAgentResponse'&&plan.event.conversation_id===plan.conversation_id&&
  plan.event.generation_id===plan.generation_id;
 const autoPlanReady=plan.status==='WAKE_CONFIRMED'&&plan.no_retry===true&&plan.receiver_exit_code===0;
 const manualReceiptFile=path.join(root,'state','cursor-wake-manual-receipts',prior.task_token+'.json');
 const manualReceipt=readMaybe(manualReceiptFile);
 const noSendStages=Array.isArray(plan.receiver_stages)&&plan.receiver_stages.includes('target_thread_busy_waiting')&&
  !plan.receiver_stages.some(stage=>['uia_send_button_invoke_start','uia_send_button_invoke_returned',
   'message_marker_readback_verified'].includes(stage));
 const manualPlanReady=plan.status==='TARGET_BUSY_IDLE_TIMEOUT'&&
  plan.receiver_status==='TARGET_BUSY_IDLE_TIMEOUT'&&plan.receiver_exit_code===5&&plan.no_retry===true&&
  plan.receiver_ok===false&&noSendStages&&manualReceipt?.schema_version===1&&
  manualReceipt.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&manualReceipt.no_retry===true&&
  manualReceipt.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
  manualReceipt.task_id===prior.task_id&&manualReceipt.task_token===prior.task_token&&
  manualReceipt.plan_token===prior.plan_token&&manualReceipt.codex_thread_id===prior.codex_thread_id&&
  UUID.test(manualReceipt.codex_review_turn_id||'')&&manualReceipt.conversation_id===prior.conversation_id&&
  manualReceipt.generation_id===prior.build_armed_from_generation&&
  canonicalWorkspace(manualReceipt.workspace)===canonicalWorkspace(prior.expected_workspace)&&
  manualReceipt.model===planModel&&manualReceipt.auto_receiver_status===plan.status&&
  manualReceipt.auto_receiver_exit_code===plan.receiver_exit_code&&
  manualReceipt.plan_file===prior.build_plan_file&&manualReceipt.plan_sha256===prior.build_plan_sha256;
 assert(planIdentityMatches&&(autoPlanReady||manualPlanReady),'BUILD_FAILURE_PLAN_BINDING_MISMATCH');
 assert(invocation?.schema_version===1&&invocation.no_retry===true&&
  invocation.status==='BUILD_CLICK_SUBMITTED'&&invocation.task_id===prior.task_id&&
  invocation.task_token===prior.task_token&&invocation.plan_token===prior.plan_token&&
  firstHook.matchesInvocationModel(invocation,expectedModel,root)&&invocation.conversation_id===prior.conversation_id&&
  workspaceMatches(invocation.workspace)&&invocation.plan_sha256===prior.build_plan_sha256&&
  path.resolve(invocation.plan_file||'')===path.resolve(prior.build_plan_file||'')&&
  (manualPlanReady?invocation.plan_ready_confirmation==='MANUAL_USER_MESSAGE':
   invocation.plan_ready_confirmation==null||invocation.plan_ready_confirmation==='AUTOMATIC_WAKE_CONFIRMED')&&
  (invocation.plan_generation_id||prior.build_armed_from_generation)===prior.build_armed_from_generation,
  'BUILD_FAILURE_INVOCATION_NOT_CONFIRMED');
 assert(!readMaybe(path.join(root,'state','cursor-wake-recipient-receipts',prior.task_token+'.BuildComplete.json')),
  'BUILD_FAILURE_RECIPIENT_RECEIPT_CONFLICT');
 const memberships=findCanonicalMembership(root,prior.task_token);
 assert(memberships.length===1&&memberships[0].batch_id===task.batch_id&&
  memberships[0].row.task_id===prior.task_id,'BUILD_FAILURE_BATCH_MEMBERSHIP_MISMATCH');
 const membership=memberships[0],ledger=membership.ledger;
 if(ledger.status==='CLOSED'){
  assert(['COMPLETED_WITH_FOLLOWUP','NEEDS_FOLLOWUP'].includes(membership.row.resolution)&&
   Array.isArray(ledger.closure_snapshot)&&
   ledger.closure_digest===sha(JSON.stringify(ledger.closure_snapshot)),
   'BUILD_FAILURE_TASK_NOT_TERMINALLY_CLOSED');
  const snapshot=ledger.closure_snapshot.filter(x=>x.task_token===prior.task_token);
  assert(snapshot.length===1&&snapshot[0].task_id===prior.task_id&&
   snapshot[0].current_collection_sha256===state.collection_sha256&&
   snapshot[0].task_state==='CONTROLLER_READY',
   'BUILD_FAILURE_CLOSURE_EVIDENCE_MISMATCH');
 }else assert(ledger.status==='OPEN'&&!membership.row.resolution,
  'BUILD_FAILURE_BATCH_MEMBERSHIP_NOT_SETTLEABLE');
 const sourceSha256={binding:shaFile(path.join(root,'state','cursor-wake-binding.json')),
  task:shaFile(taskFile),state:shaFile(stateFile),collection:shaFile(collectionFile),
  build_invocation:shaFile(invocationFile),plan_claim:sha(JSON.stringify(plan))};
 if(manualPlanReady)sourceSha256.manual_plan_receipt=shaFile(manualReceiptFile);
 const priorSettlement=readMaybe(path.join(root,'state','cursor-wake-failure-settlements',
  prior.task_token+'.BuildComplete.json'));
 const stableBatchMembership=priorSettlement?.evidence?.source_sha256?.batch_membership!==undefined||
  (!priorSettlement&&ledger.status==='OPEN');
 if(stableBatchMembership)sourceSha256.batch_membership=sha(JSON.stringify({batch_id:membership.batch_id,
  task_id:membership.row.task_id,task_token:prior.task_token}));
 else sourceSha256.batch=sha(JSON.stringify(ledger));
 const proof={schema_version:1,kind:'TERMINAL_BUILD_MODEL_MISMATCH',no_retry:true,
  task_id:prior.task_id,task_token:prior.task_token,plan_token:prior.plan_token,
  workspace:path.resolve(prior.expected_workspace),conversation_id:prior.conversation_id,
  plan_generation_id:plan.generation_id,build_generation_id:identity.generation_id,
  expected_model:expectedModel,observed_model:observedModel,batch_id:task.batch_id,
  collection_sha256:state.collection_sha256,build_plan_sha256:prior.build_plan_sha256,
  source_sha256:sourceSha256};
 return {proof,evidence_sha256:sha(JSON.stringify(proof))};
}
function inspectFailedBuild(m,e,{root=ROOT,workspace=e.workspace}={}){
 assert(e.mode==='Plan','BUILD_FAILURE_MODE_INVALID');
 const binding=bindingForTask(root,m.task_token,workspace);
 assert(binding?.task_token===m.task_token&&binding.task_id===m.task_id&&
  binding.plan_token===m.plan_token&&
  path.resolve(binding.expected_workspace||'').toLowerCase()===path.resolve(workspace).toLowerCase()&&
  hookFor(m,'PlanReady',root)===(binding.plan_expected_model||binding.expected_model)&&
  hookFor(m,'BuildComplete',root)===(binding.build_expected_model||binding.expected_model),
  'BUILD_FAILURE_BINDING_MISMATCH');
 const evidence=terminalBuildModelMismatchEvidence(root,binding);
 const settlementFile=path.join(root,'state','cursor-wake-failure-settlements',m.task_token+'.BuildComplete.json');
 const existing=readMaybe(settlementFile);
 if(existing)assert(existing.evidence_sha256===evidence.evidence_sha256&&
  JSON.stringify(existing.evidence)===JSON.stringify(evidence.proof),
  'BUILD_FAILURE_SETTLEMENT_EVIDENCE_CHANGED');
 return {stage:existing?'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED':'TERMINAL_BUILD_MODEL_MISMATCH_READY',
  task_token:m.task_token,task_id:m.task_id,expected_model:evidence.proof.expected_model,
  observed_model:evidence.proof.observed_model,conversation_id:evidence.proof.conversation_id,
  build_generation_id:evidence.proof.build_generation_id,evidence_sha256:evidence.evidence_sha256,
  no_retry:true};
}
function settleFailedBuild(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date()}={}){
 const inspected=inspectFailedBuild(m,e,{root,workspace});
 const file=path.join(root,'state','cursor-wake-failure-settlements',m.task_token+'.BuildComplete.json');
 const existing=readMaybe(file);
 if(existing)return {...inspected,stage:'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED'};
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const binding=bindingForTask(root,m.task_token,workspace);
 const evidence=terminalBuildModelMismatchEvidence(root,binding);
 const record={schema_version:1,status:'TERMINAL_BUILD_FAILED_MODEL_MISMATCH',no_retry:true,
  settled_at:now().toISOString(),evidence:evidence.proof,evidence_sha256:evidence.evidence_sha256};
 let fd;
 try{fd=fs.openSync(file,'wx');fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')return {...inspectFailedBuild(m,e,{root,workspace}),stage:'TERMINAL_BUILD_FAILURE_ALREADY_SETTLED'};throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {...inspected,stage:'TERMINAL_BUILD_FAILURE_SETTLED',settled_at:record.settled_at};
}
function verifyFailedBuildSettlement(root,prior,resolvesPriorTaskToken){
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_BUILD_FAILURE_REVIEW_REQUIRED');
 const file=path.join(root,'state','cursor-wake-failure-settlements',prior.task_token+'.BuildComplete.json');
 const record=readMaybe(file);
 if(['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'].includes(record?.status)){
  return verifyReviewedBuildSettlement(root,prior,record);
 }
 assert(record?.schema_version===1&&record.status==='TERMINAL_BUILD_FAILED_MODEL_MISMATCH'&&
  record.no_retry===true&&typeof record.settled_at==='string','PRIOR_BUILD_FAILURE_SETTLEMENT_MISSING');
 const current=terminalBuildModelMismatchEvidence(root,prior);
 assert(record.evidence_sha256===current.evidence_sha256&&
  JSON.stringify(record.evidence)===JSON.stringify(current.proof),
  'PRIOR_BUILD_FAILURE_EVIDENCE_CHANGED');
 return 'TERMINAL_BUILD_FAILURE_MODEL_MISMATCH_SETTLED';
}
// A detached runner can reject its locked preflight before registering a task
// or creating a UI journal. Require the exact exit and bounded diagnostic;
// absence of a receipt alone never proves that a send did not occur.
function preRegistrationFailureEvidence(root,binding){
 const token=binding.task_token, file=(...parts)=>path.join(root,...parts,token+'.json');
 const envelopeFile=file('envelopes'), intentFile=file('state','dispatch-auto');
 const runtimeFile=file('state','dispatch-auto-runtime'), logFile=path.join(root,'logs','dispatch-workers',token+'.log');
 const envelope=readMaybe(envelopeFile),intent=readMaybe(intentFile),runtime=readMaybe(runtimeFile);
 assert(envelope?.task_token===token&&envelope.task_id===binding.task_id&&envelope.mode==='Plan'&&
  canonicalWorkspacePath(envelope.workspace)===canonicalWorkspacePath(binding.expected_workspace)&&
  intent?.task_token===token&&intent.task_id===binding.task_id&&intent.requested_mode==='Plan'&&
  intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&intent.envelope_sha256===shaFile(envelopeFile)&&
  runtime?.task_token===token&&runtime.task_id===binding.task_id&&runtime.no_retry===true&&
  runtime.status==='CHILD_EXITED_WITHOUT_RECEIPT'&&runtime.runner_exit_code===1&&
  runtime.receipt_missing===true&&runtime.state==null&&typeof runtime.runner_exited_at==='string'&&
  runtime.envelope_sha256===intent.envelope_sha256&&runtime.runner_received_task_token===token,
  'PRE_REGISTRATION_FAILURE_IDENTITY_MISMATCH');
 assert(![file('tasks'),file('state'),file('state','cursor-focus-free'),file('dispatches')].some(f=>fs.existsSync(f))&&
  claimRows(root,token).length===0,'PRE_REGISTRATION_FAILURE_HAS_TASK_OR_SEND_EVIDENCE');
 const memberships=findCanonicalMembership(root,token);
 assert(memberships.length===1&&memberships[0].row.task_id===binding.task_id&&
  (memberships[0].ledger.status==='OPEN'&&(!memberships[0].row.resolution||
    memberships[0].row.resolution==='INTERRUPTED_UNVERIFIED')||
   memberships[0].ledger.status==='CLOSED'&&memberships[0].row.resolution==='INTERRUPTED_UNVERIFIED'&&
   memberships[0].ledger.closure_digest===sha(JSON.stringify(memberships[0].ledger.closure_snapshot))),
  'PRE_REGISTRATION_FAILURE_BATCH_MISMATCH');
 const {ledger,row}=memberships[0];
 const lines=fs.readFileSync(logFile,'utf8').trim().split(/\r?\n/);
 let diagnostic;try{diagnostic=JSON.parse(lines.join('\n'))}catch{throw Error('PRE_REGISTRATION_FAILURE_LOG_INVALID')}
 assert(diagnostic.ok===false&&diagnostic.no_retry===true&&
  diagnostic.error==='PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=1',
  'PRE_REGISTRATION_FAILURE_NOT_PROVEN');
 const proof={schema_version:1,kind:'PRE_REGISTRATION_DISPATCH_FAILURE',no_retry:true,
  task_id:binding.task_id,task_token:token,plan_token:binding.plan_token,
  workspace:path.resolve(binding.expected_workspace),failure_stage:'LOCKED_OR_INITIAL_PREFLIGHT',
  failure_code:'PRIMARY_CDP_VERIFY_FAILED',batch_id:ledger.batch_id,batch_resolution:row.resolution||null,
  batch_closure_digest:ledger.closure_digest||null,
  source_sha256:{binding:sha(JSON.stringify(binding)),envelope:shaFile(envelopeFile),intent:shaFile(intentFile),
   runtime:shaFile(runtimeFile),diagnostic:shaFile(logFile),batch:sha(JSON.stringify(ledger))}};
 return {proof,evidence_sha256:sha(JSON.stringify(proof)),batch_status:ledger.status};
}
function preSubmitDispatchFailureEvidence(root,binding){
 const token=binding?.task_token;
 assert(TOKEN.test(token||'')&&binding?.phase==='PlanReady'&&binding?.state==='ARMED'&&
  binding.no_retry===true&&binding.conversation_id==null,'PRE_SUBMIT_FAILURE_BINDING_INVALID');
 const taskFile=path.join(root,'tasks',token+'.json');
 const intentFile=path.join(root,'state','dispatch-auto',token+'.json');
 const runtimeFile=path.join(root,'state','dispatch-auto-runtime',token+'.json');
 const stateFile=path.join(root,'state',token+'.json');
 const journalFile=path.join(root,'state','cursor-focus-free',token+'.json');
 const receiptFile=path.join(root,'dispatches',token+'.json');
 if(!fs.existsSync(taskFile))return preRegistrationFailureEvidence(root,binding);
 const task=readMaybe(taskFile),intent=readMaybe(intentFile),runtime=readMaybe(runtimeFile);
 const state=readMaybe(stateFile),journal=readMaybe(journalFile);
 assert(task?.task_token===token&&task.task_id===binding.task_id&&task.mode==='Plan'&&
  path.resolve(task.workspace||'').toLowerCase()===path.resolve(binding.expected_workspace||'').toLowerCase(),
  'PRE_SUBMIT_FAILURE_TASK_IDENTITY_MISMATCH');
 const envelopeSha=shaFile(taskFile);
 assert(intent?.task_token===token&&intent.task_id===task.task_id&&intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&
  intent.requested_mode==='Plan'&&intent.envelope_sha256===envelopeSha,
  'PRE_SUBMIT_FAILURE_INTENT_MISMATCH');
 assert(runtime?.task_token===token&&runtime.task_id===task.task_id&&runtime.status==='DECISION_REQUIRED'&&
  runtime.no_retry===true&&runtime.envelope_sha256===envelopeSha&&runtime.runner_exit_code===2&&
  typeof runtime.runner_exited_at==='string'&&runtime.runner_exited_at,
  'PRE_SUBMIT_FAILURE_RUNNER_EXIT_UNCONFIRMED');
 assert(state?.task_token===token&&state.state==='NEEDS_CONTROLLER_DECISION'&&
  state.detail?.reason==='PAUSED_NO_RETRY','PRE_SUBMIT_FAILURE_CONTROLLER_STATE_MISMATCH');
 assert(journal?.task_token===token&&journal.task_id===task.task_id&&journal.state==='PAUSED_NO_RETRY'&&
  journal.failed_from==='NEW_CHAT_INTENT'&&journal.requested_mode==='Plan'&&journal.verified_mode==null&&
  !journal.submit_intent_at&&require('../core/pre-submit-dispatch-stop.js').preSubmitStopCode(journal)!==null,
  'PRE_SUBMIT_FAILURE_STAGE_NOT_PROVEN');
 assert(!fs.existsSync(receiptFile),'PRE_SUBMIT_FAILURE_DISPATCH_RECEIPT_EXISTS');
 assert(claimRows(root,token).length===0,'PRE_SUBMIT_FAILURE_EVENT_CLAIM_EXISTS');
 const memberships=findCanonicalMembership(root,token);
 assert(memberships.length===1&&memberships[0].batch_id===task.batch_id&&
  memberships[0].row.task_id===task.task_id,'PRE_SUBMIT_FAILURE_BATCH_MEMBERSHIP_MISMATCH');
 const batch=memberships[0].ledger,row=memberships[0].row;
 if(batch.status==='CLOSED'){
  assert(row.resolution==='INTERRUPTED_UNVERIFIED'&&Array.isArray(batch.closure_snapshot)&&
   batch.closure_digest===sha(JSON.stringify(batch.closure_snapshot)),
   'PRE_SUBMIT_FAILURE_BATCH_CLOSURE_MISMATCH');
  const snap=batch.closure_snapshot.filter(x=>x.task_token===token);
  assert(snap.length===1&&snap[0].task_id===task.task_id&&
   snap[0].resolution==='INTERRUPTED_UNVERIFIED'&&snap[0].task_state==='NEEDS_CONTROLLER_DECISION',
   'PRE_SUBMIT_FAILURE_BATCH_CLOSURE_EVIDENCE_MISMATCH');
 }else assert(batch.status==='OPEN'&&!row.resolution,'PRE_SUBMIT_FAILURE_BATCH_NOT_SETTLEABLE');
 const proof={schema_version:1,kind:'PRE_SUBMIT_DISPATCH_FAILURE',no_retry:true,
  task_id:task.task_id,task_token:token,plan_token:binding.plan_token,
  workspace:path.resolve(binding.expected_workspace),failure_stage:journal.failed_from,
  failure_code:require('../core/pre-submit-dispatch-stop.js').preSubmitStopCode(journal),batch_id:task.batch_id,
  batch_resolution:row.resolution||null,batch_closure_digest:batch.closure_digest||null,
  source_sha256:{binding:sha(JSON.stringify(binding)),task:shaFile(taskFile),intent:shaFile(intentFile),
   runtime:shaFile(runtimeFile),state:shaFile(stateFile),journal:shaFile(journalFile),
   batch:sha(JSON.stringify(batch))}};
 return {proof,evidence_sha256:sha(JSON.stringify(proof)),batch_status:batch.status};
}
function inspectPreSubmitFailure(m,e,{root=ROOT,workspace=e.workspace}={}){
 assert(e.mode==='Plan','PRE_SUBMIT_FAILURE_MODE_INVALID');
 const binding=bindingForTask(root,m.task_token,workspace);
 assert(binding?.task_token===m.task_token&&binding.task_id===m.task_id&&
  binding.plan_token===m.plan_token&&path.resolve(binding.expected_workspace||'').toLowerCase()===
  path.resolve(workspace).toLowerCase()&&hookFor(m,'PlanReady',root,true)===
  (binding.plan_expected_model||binding.expected_model),'PRE_SUBMIT_FAILURE_BINDING_MISMATCH');
 const evidence=preSubmitDispatchFailureEvidence(root,binding);
 const file=path.join(root,'state','dispatch-failure-settlements',m.task_token+'.PreSubmit.json');
 const existing=readMaybe(file);
 if(existing)assert(existing.status==='PRE_SUBMIT_DISPATCH_FAILURE_SETTLED'&&existing.no_retry===true&&
  existing.evidence_sha256===evidence.evidence_sha256&&
  JSON.stringify(existing.evidence)===JSON.stringify(evidence.proof),
  'PRE_SUBMIT_FAILURE_SETTLEMENT_EVIDENCE_CHANGED');
 return {stage:existing?'PRE_SUBMIT_FAILURE_ALREADY_SETTLED':
  evidence.batch_status==='OPEN'?'PRE_SUBMIT_FAILURE_BATCH_OPEN':'PRE_SUBMIT_FAILURE_READY',
  task_token:m.task_token,task_id:m.task_id,failure_stage:evidence.proof.failure_stage,
  failure_code:evidence.proof.failure_code,batch_id:evidence.proof.batch_id,
  batch_resolution:evidence.proof.batch_resolution,evidence_sha256:evidence.evidence_sha256,no_retry:true};
}
function settlePreSubmitFailure(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date()}={}){
 const inspected=inspectPreSubmitFailure(m,e,{root,workspace});
 assert(inspected.stage!=='PRE_SUBMIT_FAILURE_BATCH_OPEN','PRE_SUBMIT_FAILURE_BATCH_MUST_BE_CLOSED');
 const file=path.join(root,'state','dispatch-failure-settlements',m.task_token+'.PreSubmit.json');
 if(inspected.stage==='PRE_SUBMIT_FAILURE_ALREADY_SETTLED')return inspected;
 const binding=bindingForTask(root,m.task_token,workspace);
 const evidence=preSubmitDispatchFailureEvidence(root,binding);
 const record={schema_version:1,status:'PRE_SUBMIT_DISPATCH_FAILURE_SETTLED',no_retry:true,
  settled_at:now().toISOString(),evidence:evidence.proof,evidence_sha256:evidence.evidence_sha256};
 fs.mkdirSync(path.dirname(file),{recursive:true});
 let fd;
 try{fd=fs.openSync(file,'wx');fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')return inspectPreSubmitFailure(m,e,{root,workspace});throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {...inspected,stage:'PRE_SUBMIT_FAILURE_SETTLED',settled_at:record.settled_at};
}
function verifyPreSubmitFailureSettlement(root,prior,resolvesPriorTaskToken){
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_PRE_SUBMIT_FAILURE_REVIEW_REQUIRED');
 const file=path.join(root,'state','dispatch-failure-settlements',prior.task_token+'.PreSubmit.json');
 const record=readMaybe(file);
 assert(record?.schema_version===1&&record.status==='PRE_SUBMIT_DISPATCH_FAILURE_SETTLED'&&
  record.no_retry===true&&typeof record.settled_at==='string','PRIOR_PRE_SUBMIT_FAILURE_SETTLEMENT_MISSING');
 const current=preSubmitDispatchFailureEvidence(root,prior);
 assert(record.evidence_sha256===current.evidence_sha256&&
  JSON.stringify(record.evidence)===JSON.stringify(current.proof),
  'PRIOR_PRE_SUBMIT_FAILURE_EVIDENCE_CHANGED');
 return 'PRE_SUBMIT_DISPATCH_FAILURE_SETTLED_NO_REPLAY';
}
function archiveSettledBinding(root,prior){
 const file=path.join(root,'state','cursor-wake-binding-history',prior.task_token+'.json');
 const scoped=readTaskBinding(root,prior.task_token);
 // Legacy single-slot records may predate scoped snapshots. Only use the
 // compatibility file when its complete binding is the exact prior itself.
 const legacy=scoped?null:readCompatibilityPointer(root);
 const authoritative=scoped||legacy;
 assert(authoritative&&JSON.stringify(authoritative)===JSON.stringify(prior),'PRIOR_BINDING_ARCHIVE_CONFLICT');
 const digest=scoped?sha(JSON.stringify(scoped,null,2)+'\n'):shaFile(activeBindingPath(root));
 const record={schema_version:1,task_token:prior.task_token,binding_sha256:digest,
  archived_at:new Date().toISOString(),binding:prior};
 fs.mkdirSync(path.dirname(file),{recursive:true});
 try{const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
 catch(error){if(error.code!=='EEXIST')throw error;
  const old=readMaybe(file);assert(old?.task_token===prior.task_token&&old.binding_sha256===record.binding_sha256&&
   JSON.stringify(old.binding)===JSON.stringify(prior),'PRIOR_BINDING_ARCHIVE_CONFLICT');}
}
function probeOperatorArchiveOccupancy(root,taskToken){
 const lockFile=path.join(root,'dispatch-ui.lock');
 const quote=value=>String(value).replace(/'/g,"''");
 const script=`$ErrorActionPreference='Stop';$t='${quote(taskToken)}';$l='${quote(lockFile)}';$selfPid=${process.pid};`+
  `$all=@(Get-CimInstance Win32_Process);$excluded=@([int]$selfPid,[int]$PID);$cursor=[int]$selfPid;`+
  `for($i=0;$i -lt 16;$i++){$proc=$all|Where-Object {[int]$_.ProcessId -eq $cursor}|Select-Object -First 1;`+
  `if(-not $proc){break};$parent=[int]$proc.ParentProcessId;if($parent -le 0 -or $excluded -contains $parent){break};`+
  `$excluded+= $parent;$cursor=$parent};`+
  `$hits=@($all|Where-Object {$excluded -notcontains [int]$_.ProcessId -and $_.CommandLine -and $_.CommandLine.Contains($t)});`+
  `$held=$false;if(Test-Path -LiteralPath $l){try{$s=[IO.File]::Open($l,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$s.Dispose()}catch{$held=$true}};`+
  `[pscustomobject]@{matching_task_process_count=$hits.Count;shared_ui_lease_available=(-not $held)}|ConvertTo-Json -Compress`;
 const result=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
  {encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:8192});
 assert(!result.error&&result.status===0,'OPERATOR_ARCHIVE_OCCUPANCY_PROBE_FAILED');
 let value;try{value=JSON.parse(result.stdout)}catch{fail('OPERATOR_ARCHIVE_OCCUPANCY_PROBE_INVALID')}
 assert(Number.isInteger(value?.matching_task_process_count)&&typeof value?.shared_ui_lease_available==='boolean',
  'OPERATOR_ARCHIVE_OCCUPANCY_PROBE_INVALID');
 return {...value,sampled_at:new Date().toISOString()};
}
function operatorArchiveSourceSnapshot(root,token,binding,occupancy,now){
 const files={task:path.join(root,'tasks',token+'.json'),
  dispatch_intent:path.join(root,'state','dispatch-auto',token+'.json'),
  runtime:path.join(root,'state','dispatch-auto-runtime',token+'.json'),
  dispatch_receipt:path.join(root,'dispatches',token+'.json'),
  worker_log:path.join(root,'logs','dispatch-workers',token+'.log')};
 const sources={};
 for(const [name,file] of Object.entries(files)){
  try{
   const st=fs.lstatSync(file);
   assert(st.isFile()&&!st.isSymbolicLink()&&st.size<=8*1024*1024,'OPERATOR_ARCHIVE_SOURCE_UNSAFE');
   sources[name]={present:true,size_bytes:st.size,sha256:shaFile(file)};
  }catch(error){
   if(error.code==='ENOENT'){sources[name]={present:false};continue}
   throw error;
  }
 }
 const state=readMaybe(path.join(root,'state',token+'.json'));
 const runtime=readMaybe(files.runtime),receipt=readMaybe(files.dispatch_receipt),intent=readMaybe(files.dispatch_intent);
 const claimList=claimRows(root,token).map(x=>({phase:x.phase||null,status:x.status||null,
  no_retry:x.no_retry===true}));
 return {captured_at:now().toISOString(),binding_sha256:bindingDigest(binding),
  workspace_id:workspaceIdFor(binding.expected_workspace),phase:binding.phase,
  conversation_bound:UUID.test(binding.conversation_id||''),generation_bound:UUID.test(binding.generation_id||''),
  sources,
  lifecycle:{task_state:state?.state||null,dispatch_intent_status:intent?.status||null,
   runtime_status:runtime?.status||null,runner_exit_code:Number.isInteger(runtime?.runner_exit_code)?runtime.runner_exit_code:null,
   receipt_status:receipt?.status||null,claim_count:claimList.length,claims:claimList},
  occupancy};
}
function archiveWithoutObserved(record){
 if(!Object.hasOwn(record||{},'observed_build'))return record;
 const {observed_build,...original}=record;return original;
}
function verifyOperatorArchive(root,prior,resolvesPriorTaskToken){
 const file=forceArchivePath(root,prior.task_token),record=readMaybe(file,128*1024);
 if(!record)return null;
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_OPERATOR_ARCHIVE_REQUIRES_EXPLICIT_TOKEN');
 assert(record.schema_version===1&&record.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'&&
  record.task_id===prior.task_id&&record.task_token===prior.task_token&&record.workspace===prior.expected_workspace&&
  record.delivery_outcome==='UNKNOWN'&&record.no_retry===true&&
  typeof record.archived_at==='string'&&typeof record.binding_sha256==='string'&&
  prior.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&prior.no_retry===true&&
  prior.operator_archive_sha256===bindingDigest(archiveWithoutObserved(record))&&
  prior.operator_archived_at===record.archived_at,
  'PRIOR_OPERATOR_ARCHIVE_RECORD_MISMATCH');
 return 'PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY';
}
// Preserve an unbound send as UNKNOWN only after its exact dead lease was quarantined.
function stoppedUnboundSendEvidence(root,token,binding,state,runtime,receipt,intent){
 if(state?.state!=='READY'||state.task_token!==token||binding.conversation_id||binding.generation_id||
    runtime?.status!=='RUNNER_RUNNING'||runtime.task_token!==token||runtime.task_id!==binding.task_id||
    receipt||intent?.status!=='SEND_INTENT_NO_AUTO_RETRY'||intent.task_token!==token||
    intent.task_id!==binding.task_id||!Number.isSafeInteger(runtime.runner_pid)||
    !Number.isSafeInteger(runtime.supervisor_pid))return null;
 const focusFile=path.join(root,'state','cursor-focus-free',token+'.json'),focus=readMaybe(focusFile);
 if(focus?.task_token!==token||focus.state!=='MODE_CHANGE_INTENT')return null;
 const dir=path.join(root,'state','runtime-admission-lock-evidence');
 if(!fs.existsSync(dir))return null;
 const recovery=require('../core/runtime-admission-recovery.js');
 for(const name of fs.readdirSync(dir).filter(n=>/^[A-F0-9]{64}\.[0-9a-f-]+\.receipt\.json$/.test(n))){
  const file=path.join(dir,name),r=readMaybe(file);
  if(r?.code!=='DEAD_SEND_LEASE_QUARANTINED'||r.task_settled!==false||r.no_retry!==true||
     r.evidence?.owner!=='cursor-primary-task-runner:send'||r.evidence.pid!==runtime.runner_pid)continue;
  const lock=path.join(dir,name.replace(/\.receipt\.json$/,'.lock'));
  if(!fs.existsSync(lock)||shaFile(lock)!==r.sha256)continue;
  const original=readMaybe(lock);
  if(original?.owner!==r.evidence.owner||original.pid!==runtime.runner_pid||
     original.acquired_at!==r.evidence.acquired_at)continue;
  if(![runtime.runner_pid,runtime.supervisor_pid].every(pid=>{
   const i=recovery.inventory(pid);return i.complete&&i.matches===0&&recovery.signalAbsent(pid);
  }))continue;
  return {kind:'STOPPED_UNBOUND_SEND_UNKNOWN',quarantine_receipt_sha256:shaFile(file),
   quarantined_lock_sha256:r.sha256,runner_pid:runtime.runner_pid,supervisor_pid:runtime.supervisor_pid,
   focus_sha256:shaFile(focusFile)};
 }
 return null;
}
// Registration failed before the AGY journal or CLI can be created. A missing
// journal alone is insufficient: bind the exact stopped runner, diagnostic,
// envelope, task, batch and unchanged workspace to an archive-only proof.
function stoppedAgyRegistrationEvidence(root,m,e,binding,state,runtime,receipt,intent){
 try{
  const file=(...parts)=>path.join(root,...parts,m.task_token+'.json');
  const envelope=file('envelopes'),task=file('tasks');
  const log=path.join(root,'logs','dispatch-workers',m.task_token+'.log');
  if(e.executor!=='agy-cli'||e.mode!=='Plan'||binding.executor!=='agy-cli'||
   binding.state!=='ARMED'||binding.phase!=='PlanReady'||binding.no_retry!==true||
   binding.conversation_id||binding.generation_id||state||receipt||
   intent?.task_token!==m.task_token||intent.task_id!==m.task_id||intent.executor!=='agy-cli'||
   intent.status!=='SEND_INTENT_NO_AUTO_RETRY'||runtime?.task_token!==m.task_token||
   runtime.task_id!==m.task_id||runtime.status!=='CHILD_EXITED_WITHOUT_RECEIPT'||
   runtime.runner_exit_code!==1||runtime.no_retry!==true||runtime.receipt_missing!==true||
   runtime.state!=null||!runtime.runner_exited_at||runtime.runner_received_task_token!==m.task_token||
   ![runtime.runner_pid,runtime.supervisor_pid].every(p=>Number.isSafeInteger(p)&&p>0)||
   !runtime.envelope_sha256||runtime.envelope_sha256!==intent.envelope_sha256||
   shaFile(envelope)!==intent.envelope_sha256||shaFile(task)!==intent.envelope_sha256||
   fs.existsSync(file('state','agy-cli').replace(/\.json$/,'.plan.json'))||
   fs.existsSync(file('state','agy-cli').replace(/\.json$/,'.agent.json'))||
   fs.existsSync(file('state','agy-cli').replace(/\.json$/,'.build.json'))||
   fs.existsSync(file('state','agy-build-invocations'))||
   fs.existsSync(file('state','agy-plans').replace(/\.json$/,'.plan.md'))||
   fs.existsSync(file('collections'))||claimRows(root,m.task_token).length!==0)return null;
  const diagnostic=readMaybe(log);
  if(diagnostic?.ok!==false||diagnostic.no_retry!==true||typeof diagnostic.error!=='string'||
   !diagnostic.error.startsWith('CONTROLLER_register_FAILED:'))return null;
  const detail=JSON.parse(diagnostic.error.slice('CONTROLLER_register_FAILED:'.length));
  if(detail.ok!==false||detail.code!=='BATCH_LEDGER_LOCK_BUSY'||detail.reason!=='BATCH_LEDGER_LOCK_BUSY'||
   detail.task_token!==m.task_token)return null;
  const memberships=findCanonicalMembership(root,m.task_token);
  if(memberships.length!==1||memberships[0].batch_id!==e.batch_id||
   memberships[0].row.task_id!==m.task_id||memberships[0].ledger.status!=='OPEN'||
   memberships[0].row.resolution)return null;
  const base=derivedScope.baseline(e.workspace);
  if(base.head!==binding.derived_scope_base?.head||base.dirty.length!==0)return null;
  return {kind:'STOPPED_AGY_REGISTRATION_LOCK_BUSY_UNKNOWN',delivery_outcome:'UNKNOWN',no_retry:true,
   envelope_sha256:shaFile(envelope),task_sha256:shaFile(task),worker_log_sha256:shaFile(log),
   baseline_head:base.head,runner_pid:runtime.runner_pid,supervisor_pid:runtime.supervisor_pid};
 }catch{return null}
}
function stoppedAgyPlanEvidence(root,m,e,binding,state,runtime,receipt,intent){
 // A failed headless Plan can have a real CLI terminal result but no dispatch
 // receipt. This proof permits archival only, never a retry or a successful Plan.
 try{
  if(e.executor!=='agy-cli'||e.mode!=='Plan'||binding.executor!=='agy-cli'||
   binding.phase!=='PlanReady'||binding.state!=='ARMED'||binding.no_retry!==true||
   binding.conversation_id||binding.build_armed_from_generation||receipt||
   state?.task_token!==m.task_token||state.state!=='NEEDS_CONTROLLER_DECISION'||
   runtime?.task_token!==m.task_token||runtime.task_id!==m.task_id||
   runtime.state!=='NEEDS_CONTROLLER_DECISION'||runtime.runner_exit_code!==2||
   !runtime.runner_exited_at||runtime.no_retry!==true||
   intent?.task_token!==m.task_token||intent.task_id!==m.task_id||
   intent.status!=='SEND_INTENT_NO_AUTO_RETRY'||!runtime.envelope_sha256||
   intent.envelope_sha256!==runtime.envelope_sha256||
   shaFile(path.join(root,'envelopes',m.task_token+'.json'))!==runtime.envelope_sha256)return null;
  const dir=path.join(root,'state','agy-cli'),journalFile=path.join(dir,m.task_token+'.plan.json');
  const j=readMaybe(journalFile),eventsFile=path.join(dir,m.task_token+'.plan.events.jsonl');
  if(j?.executor!=='agy-cli'||j.task_id!==m.task_id||j.task_token!==m.task_token||
   j.workspace!==e.workspace||j.status!=='FAILED_UNKNOWN_NO_RETRY'||j.no_retry!==true||
   j.submission_state!=='UNKNOWN'||
   j.requested_model!==agyContract.resolveAgyProfile(e.phase_model_profiles?.plan||e.model_profile).model||
   j.events_file!==eventsFile||shaFile(eventsFile)!==j.events_sha256||
   fs.existsSync(path.join(dir,m.task_token+'.build.json'))||
   fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json'))||

   fs.existsSync(path.join(root,'collections',m.task_token+'.json'))||
   fs.existsSync(path.join(root,'collections',m.task_token+'.plan.json')))return null;
  const events=fs.readFileSync(eventsFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const init=events.filter(x=>x.type==='init'),results=events.filter(x=>x.type==='result');
  // Eligibility can fail before the CLI emits init. This proves only a stopped
  // local process, never that the remote request was not delivered.
  const preInitEligibilityFailure=j.model_verified===false&&j.observed_model==null&&j.conversation_id==null&&
   j.exit_code===1&&j.error_code==='AGY_EXIT_1'&&j.failure_category==='UNKNOWN_OUTCOME'&&j.step_count===0&&
   events.length===1&&results.length===1&&results[0].status==='ERROR'&&results[0].is_error===true&&
   results[0].response_chars===0&&results[0].conversation_id==null&&
   typeof results[0].error_message==='string'&&
   /^Eligibility check failed: Get "https:\/\/www\.googleapis\.com\/oauth2\/v2\/userinfo": EOF$/.test(results[0].error_message)&&
   typeof j.sanitized_error==='string'&&j.sanitized_error.includes(results[0].error_message);
  if(preInitEligibilityFailure){
   const base=derivedScope.baseline(e.workspace);
   if(base.head!==j.baseline_head||base.dirty.length!==0)return null;
   return {kind:'STOPPED_AGY_PREINIT_ELIGIBILITY_FAILURE_UNKNOWN',conversation_id:null,
    journal_sha256:shaFile(journalFile),events_sha256:j.events_sha256,baseline_head:base.head,
    delivery_outcome:'UNKNOWN',no_retry:true};
  }
  if(j.model_verified!==true||j.observed_model!==j.requested_model||!UUID.test(j.conversation_id||''))return null;
    if(init.length!==1||results.length!==1||init[0].conversation_id!==j.conversation_id||
   init[0].model!==j.observed_model||results[0].conversation_id!==j.conversation_id||
   events.some(x=>x.conversation_id&&x.conversation_id!==j.conversation_id))return null;
    const result=results[0];
    const tokenMismatch=j.error_code==='AGY_RESPONSE_TOKEN_MISMATCH'&&j.exit_code===0&&
     result.status==='SUCCESS'&&result.is_error===false;
    // A bounded visible projection is evidence of partial work, not a valid
    // Plan. Archive only the stopped invocation, retaining its original hash.
    const ambiguousVisible=j.error_code==='AGY_EXIT_0'&&j.failure_category==='UNKNOWN_OUTCOME'&&
     j.exit_code===0&&j.visible_response_truncated===true&&result.status==='SUCCESS'&&
     result.is_error===false&&result.visible_response_truncated===true&&
     Number.isSafeInteger(result.response_chars)&&typeof result.visible_response_sanitized==='string'&&
     result.visible_response_sanitized.length>0&&result.response_chars>result.visible_response_sanitized.length&&
     /^[A-F0-9]{64}$/.test(result.response_sha256||'')&&safePlanToken(j.plan_token)&&j.plan_token===m.plan_token;
    // Headless CLI can exit zero after explicitly auto-denying a command.
    // This is stopped, unsuccessful work, eligible only for UNKNOWN archival.
    // Require the CLI diagnostic and matching tool failure, with no result or
    // derived visible projection. Never promote it to a Plan or a retry.
    // Only a matching, explicit headless denial and a single corresponding tool
    // error can establish this stopped, empty invocation for archival.
    const deniedTools=[['command','run_command'],['read_file','read_file']].filter(([permission])=>
     typeof j.sanitized_error==='string'&&j.sanitized_error.includes(
      'tool required the "'+permission+'" permission that headless mode cannot prompt for, so it was auto-denied'));
    const toolErrors=events.filter(x=>x.type==='step_update'&&x.is_error===true);
    const headlessPermissionDenied=j.error_code==='AGY_EXIT_0'&&j.exit_code===0&&
     j.failure_category==='UNKNOWN_OUTCOME'&&result.status==='SUCCESS'&&result.is_error===false&&
     result.response_chars===0&&deniedTools.length===1&&toolErrors.length===1&&
     toolErrors[0].tool_name===deniedTools[0][1]&&
     !events.some(x=>x.type==='visible_stream_projection')&&safePlanToken(j.plan_token)&&j.plan_token===m.plan_token;
    const terminalFailure=Number.isInteger(j.exit_code)&&j.exit_code>0&&
     result.status==='ERROR'&&result.is_error===true&&typeof result.error_message==='string'&&
     Number.isSafeInteger(j.step_count)&&j.step_count>=0;
    // A complete public response can contain the correct footer while the driver
    // still reports an ambiguous stream. Archive only the stopped invocation;
    // this evidence cannot promote the response to a formal Plan.
    const ambiguousComplete=j.error_code==='AGY_EXIT_0'&&j.failure_category==='UNKNOWN_OUTCOME'&&
     j.exit_code===0&&result.status==='SUCCESS'&&result.is_error===false&&
     typeof j.sanitized_error==='string'&&j.sanitized_error.startsWith('AGY_VISIBLE_STREAM_AMBIGUOUS ')&&
     j.visible_response_truncated===false&&result.visible_response_truncated===false&&
     typeof result.visible_response_sanitized==='string'&&result.visible_response_sanitized.length===result.response_chars&&
     sha(result.visible_response_sanitized)===result.response_sha256&&safePlanToken(j.plan_token)&&j.plan_token===m.plan_token;
    if(!tokenMismatch&&!headlessPermissionDenied&&!ambiguousVisible&&!ambiguousComplete){
     if(!terminalFailure)return null;
     const classified=agyContract.classifyAgyFailure({exitCode:j.exit_code,
      errors:[{error_code:result.status,sanitized_message:result.error_message}],
      stepCount:j.step_count,hasVisibleOutput:result.response_chars>0,workspaceChanged:false});
     if(!['QUOTA_EXHAUSTED','AUTH_ERROR','NETWORK_ERROR','MODEL_ERROR'].includes(classified.failure_category)||
      classified.failure_category!==j.failure_category||classified.error_code!==j.error_code||
      classified.submission_state!=='UNKNOWN')return null;
    }
    if(result.response_chars!==0){
     // A complete, hash-verified response without the required footer is still
     // a failed Plan, never a reviewed artifact or permission to retry it.
     const visible=result.visible_response_sanitized;
     const full=typeof visible==='string'&&result.visible_response_truncated===false&&
      visible.length===result.response_chars&&sha(visible)===result.response_sha256;
     // The driver already classified the full response as a token mismatch.
     // Its bounded event retains the full response hash and length, not its tail.
     const bounded=typeof visible==='string'&&visible.length>0&&result.visible_response_truncated===true&&
      result.response_chars>visible.length&&/^[A-F0-9]{64}$/.test(result.response_sha256||'');
     if(!Number.isSafeInteger(result.response_chars)||result.response_chars<1||
      (!full&&!((tokenMismatch||ambiguousVisible)&&bounded))||
      !safePlanToken(j.plan_token)||(!ambiguousComplete&&visible.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+j.plan_token)||
      fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json')))return null;
    }
  // A recovered public Plan is evidence only. The original failed journal and
  // absent dispatch receipt remain authoritative for the UNKNOWN disposition.
  const planFile=path.join(root,'state','agy-plans',m.task_token+'.plan.md');
  const recoveryFile=path.join(root,'state','agy-plan-recoveries',m.task_token+'.json');
  let recoveryProof=null;
  if(fs.existsSync(planFile)||fs.existsSync(recoveryFile)){
   if(!fs.existsSync(planFile)||!fs.existsSync(recoveryFile)||
    binding.task_id!==m.task_id||binding.task_token!==m.task_token||binding.plan_token!==m.plan_token||
    canonicalWorkspacePath(binding.expected_workspace)!==canonicalWorkspacePath(e.workspace)||
    fs.existsSync(path.join(root,'dispatches',m.task_token+'.json'))||
    fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json')))return null;
   const task={...m,workspace:e.workspace};
   const effective=readEffectiveAgyPlan(root,m.task_token,task);
   const dispatch=readEffectiveAgyDispatch(root,m.task_token,task);
   const record=readMaybe(recoveryFile);
   const fields=new Set(['kind','task_id','task_token','journal_sha256','events_sha256',
    'plan_sha256','plan_file','workspace_baseline_sha256','no_retry','reviewed_at']);
   if(!record||Object.keys(record).some(key=>!fields.has(key))||
    typeof record.reviewed_at!=='string'||!Number.isFinite(Date.parse(record.reviewed_at))||
    fs.readFileSync(recoveryFile,'utf8')!==JSON.stringify(record,null,2)+'\n')return null;
   if(effective?.recovery_evidence_file!==recoveryFile||effective.plan_file!==planFile||
    dispatch?.evidence_file!==recoveryFile||dispatch.task_id!==m.task_id||
    (record.workspace_baseline_sha256??null)!==(binding.derived_scope_base?.sha256??null))return null;
   recoveryProof={file_sha256:shaFile(recoveryFile),plan_sha256:effective.plan_sha256};
  }
  const baseline=derivedScope.baseline(e.workspace);
  if(baseline.head!==j.baseline_head)return null;
  // A stopped read-only Plan may start with existing workspace changes. Only
  // accept them when the original binding pins the exact unchanged snapshot.
  if(binding.derived_scope_base||baseline.dirty.length){
   const frozen=derivedScope.readBase(root,m.task_token,binding);
   if(frozen.head!==baseline.head||JSON.stringify(frozen.dirty)!==JSON.stringify(baseline.dirty))return null;
  }
    return {kind:(ambiguousVisible||ambiguousComplete)?'STOPPED_AGY_PLAN_AMBIGUOUS_VISIBLE_UNKNOWN':
     headlessPermissionDenied?'STOPPED_AGY_PLAN_PERMISSION_DENIED_UNKNOWN':
     result.response_chars===0?'STOPPED_AGY_PLAN_EMPTY_TERMINAL_UNKNOWN':'STOPPED_AGY_PLAN_INVALID_TERMINAL_UNKNOWN',conversation_id:j.conversation_id,
   journal_sha256:shaFile(journalFile),events_sha256:j.events_sha256,baseline_head:baseline.head,
   ...(recoveryProof?{recovered_public_plan:recoveryProof}:{}),
   delivery_outcome:'UNKNOWN',no_retry:true};
 }catch{return null}
}
// Archive a stopped, bound AGY Build with an intact successful result whose
// visible disk projection was truncated. This does not mark the Build complete.
function stoppedAgyTruncatedBuildEvidence(root,m,e,binding,state,runtime,receipt,intent){
 try{
  if(e.executor!=='agy-cli'||binding?.executor!=='agy-cli'||binding.state!=='ARMED'||
   binding.phase!=='BuildComplete'||binding.no_retry!==true||binding.task_id!==m.task_id||
   binding.task_token!==m.task_token||binding.plan_token!==m.plan_token||
   canonicalWorkspacePath(binding.expected_workspace)!==canonicalWorkspacePath(e.workspace)||
   state?.task_token!==m.task_token||state.state!=='CONTROLLER_READY'||
   runtime?.task_token!==m.task_token||runtime.task_id!==m.task_id||
   runtime.state!=='NEEDS_CONTROLLER_DECISION'||runtime.runner_exit_code!==2||!runtime.runner_exited_at||
   intent?.task_token!==m.task_token||intent.task_id!==m.task_id||
   intent.status!=='SEND_INTENT_NO_AUTO_RETRY'||receipt)return null;
  const file=path.join(root,'state','agy-build-invocations',m.task_token+'.json');
  const j=readMaybe(file),eventFile=path.join(root,'state','agy-cli',m.task_token+'.build.events.jsonl');
  const model=agyContract.resolveAgyProfile(buildProfile(m)).model;
  if(j?.executor!=='agy-cli'||j.task_id!==m.task_id||j.task_token!==m.task_token||
   j.plan_token!==m.plan_token||j.status!=='BUILD_EXEC_UNCERTAIN_NO_RETRY'||
   j.outcome!=='AGY_BUILD_STREAM_TRUNCATED'||j.submission_state!=='UNKNOWN'||j.no_retry!==true||
   j.model_verified!==true||j.requested_model!==model||j.observed_model!==model||
   !agyContract.isValidUuid(j.conversation_id)||j.conversation_id!==binding.conversation_id||
   j.observed_conversation_id!==j.conversation_id||j.plan_local_invocation_id!==binding.plan_local_invocation_id||
   j.plan_sha256!==binding.build_plan_sha256||j.plan_review_sha256!==binding.plan_review_sha256||
   j.plan_supplement_sha256!==binding.plan_supplement_sha256||j.events_file!==eventFile||
   j.events_truncated!==false||j.events_dropped_count!==0||j.visible_response_truncated!==true||
   j.stream_anomaly?.tool_error_count!==0||
   JSON.stringify(j.stream_anomaly?.reason_codes)!==JSON.stringify(['TRUNCATED_DISK_PROJECTION'])||
   j.scope_diff_verdict?.status!=='WITHIN_FROZEN_SCOPE'||
   !Array.isArray(j.scope_diff_verdict.violations)||j.scope_diff_verdict.violations.length||
   !Array.isArray(j.scope_diff_verdict.intent_violations)||j.scope_diff_verdict.intent_violations.length||
   j.approved_write_scope_sha256!==binding.approved_write_scope_sha256||
   shaFile(eventFile)!==j.events_sha256)return null;
  const st=fs.lstatSync(eventFile);
  if(!st.isFile()||st.isSymbolicLink()||st.size>8*1024*1024)return null;
  const events=fs.readFileSync(eventFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const init=events.filter(x=>x.type==='init'),results=events.filter(x=>x.type==='result');
  if(init.length!==1||results.length!==1||init[0].model!==model||
   init[0].conversation_id!==j.conversation_id||results[0].conversation_id!==j.conversation_id||
   results[0].status!=='SUCCESS'||results[0].is_error!==false||
   events.some(x=>x.conversation_id&&x.conversation_id!==j.conversation_id))return null;
  const end=Date.parse(j.failed_at||'');
  const alive=require('../core/runtime-maintenance-transaction.js').createAgyPidAliveProbe();
  if(!Number.isFinite(end)||alive(j.runner_pid,j,end)!==false)return null;
  return {kind:'STOPPED_AGY_BUILD_TRUNCATED_UNKNOWN',conversation_id:j.conversation_id,
   local_invocation_id:j.local_invocation_id,invocation_sha256:shaFile(file),
   events_sha256:j.events_sha256,plan_sha256:j.plan_sha256,delivery_outcome:'UNKNOWN',no_retry:true};
 }catch{return null}
}
function explicitAgyBuildFilesAtHead(workspace,base,paths){
 const head=base?.head;
 const dirtySet=new Set((base?.dirty||[]).map(d=>d?.path).filter(Boolean));
 return (paths||[]).map(p=>{
  if(dirtySet.has(p))return {path:p,intent:'MODIFY'};
  if(typeof head==='string'&&/^[0-9a-f]{40}$/i.test(head)){
   const r=cp.spawnSync('git',['-C',workspace,'cat-file','-e',`${head}:${p}`],{stdio:'ignore',windowsHide:true,timeout:10000});
   return {path:p,intent:r.status===0?'MODIFY':'ADD'};
  }
  return {path:p,intent:fs.existsSync(path.join(workspace,p))?'MODIFY':'ADD'};
 });
}
// Write-once recovery evidence for an AGY Build whose only stream anomaly was
// a recovered intermediate read_file error, leaving BUILD_EXEC_UNCERTAIN_NO_RETRY
// and any archived UNKNOWN record or pool lease untouched. Never replays Build.
function recoverAgyBuildToolError(m,e,eventsSha256,{root=ROOT,now=()=>new Date()}={}){
 assert(e.mode==='Plan'&&e.executor==='agy-cli'&&safePlanToken(m.plan_token)&&
  m.plan_token!==m.task_token,'AGY_BUILD_RECOVERY_MODE_INVALID');
 assert(/^[A-F0-9]{64}$/.test(eventsSha256||''),'AGY_BUILD_RECOVERY_EVENTS_SHA_INVALID');
 const token=m.task_token,normalizedWorkspace=path.resolve(e.workspace);
 const bindingFile=taskBindingPath(root,token),binding=readTaskBinding(root,token);
 assert(binding&&binding.executor==='agy-cli'&&binding.no_retry===true&&
  ['ARMED','OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'].includes(binding.state)&&
  binding.phase==='BuildComplete'&&binding.task_id===m.task_id&&binding.task_token===token&&
  binding.plan_token===m.plan_token&&agyContract.isValidUuid(binding.conversation_id)&&
  agyContract.isValidLocalInvocationId(binding.plan_local_invocation_id)&&
  canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(normalizedWorkspace),
  'AGY_BUILD_RECOVERY_BINDING_MISMATCH_NO_RETRY');
 if(binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'){
  assert(verifyOperatorArchive(root,binding,token)==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
   'AGY_BUILD_RECOVERY_ARCHIVE_MISMATCH_NO_RETRY');
 }
 const invFile=path.join(root,'state','agy-build-invocations',token+'.json');
 const inv=readMaybe(invFile),buildSpec=agyContract.resolveAgyProfile(buildProfile(m));
 assert(inv&&inv.schema_version===1&&inv.executor==='agy-cli'&&inv.no_retry===true&&
  inv.status==='BUILD_EXEC_UNCERTAIN_NO_RETRY'&&inv.submission_state==='UNKNOWN'&&
  ['AGY_EXIT_0','AGY_VISIBLE_STREAM_AMBIGUOUS'].includes(inv.outcome)&&
  (!inv.failure_category||inv.failure_category==='UNKNOWN_OUTCOME')&&
  inv.task_id===m.task_id&&inv.task_token===token&&inv.plan_token===m.plan_token&&
  canonicalWorkspacePath(inv.workspace)===canonicalWorkspacePath(normalizedWorkspace)&&
  inv.conversation_id===binding.conversation_id&&inv.observed_conversation_id===binding.conversation_id&&
  inv.plan_local_invocation_id===binding.plan_local_invocation_id&&
  agyContract.isValidLocalInvocationId(inv.local_invocation_id)&&
  inv.model_verified===true&&inv.requested_model===buildSpec.model&&inv.observed_model===buildSpec.model&&
  inv.events_truncated===false&&(inv.events_dropped_count||0)===0&&inv.visible_response_truncated===false&&
  inv.plan_sha256===binding.build_plan_sha256&&inv.plan_review_sha256===binding.plan_review_sha256&&
  (inv.plan_supplement_sha256??null)===(binding.plan_supplement_sha256??null)&&
  (inv.frozen_build_scope_sha256??null)===(binding.frozen_build_scope_sha256??null)&&
  inv.approved_write_scope_sha256===binding.approved_write_scope_sha256,
  'AGY_BUILD_RECOVERY_INVOCATION_MISMATCH_NO_RETRY');
 assert(typeof binding.build_plan_file==='string'&&fs.existsSync(binding.build_plan_file)&&
  shaFile(binding.build_plan_file)===binding.build_plan_sha256,'BUILD_PLAN_ARTIFACT_CHANGED_NO_RETRY');
 const bindingForScope=binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'?{...binding,state:'ARMED'}:binding;
 const reviewFile=path.join(root,'reviews',token+'.json'),review=readMaybe(reviewFile);
 const supplement=review?.decision==='NEEDS_FOLLOWUP'?agySupplement.readSupplement({root,m,e,binding:bindingForScope}):null;
 assert(fs.existsSync(reviewFile)&&shaFile(reviewFile)===binding.plan_review_sha256&&
  ((review?.decision==='ACCEPTED'&&!binding.plan_supplement_sha256)||
   (!!supplement&&supplement.sha256===binding.plan_supplement_sha256)),
  'AGY_BUILD_PLAN_REVIEW_CHANGED_NO_RETRY');
 const eventsFile=path.join(root,'state','agy-cli',token+'.build.events.jsonl');
 assert(inv.events_file&&path.resolve(inv.events_file)===path.resolve(eventsFile),'AGY_BUILD_RECOVERY_EVENTS_PATH_MISMATCH');
 const st=fs.lstatSync(eventsFile);
 assert(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=8*1024*1024,'AGY_BUILD_RECOVERY_EVENTS_UNSAFE');
 assert(shaFile(eventsFile)===inv.events_sha256&&inv.events_sha256===eventsSha256,'AGY_BUILD_RECOVERY_EVENTS_SHA_MISMATCH');
 if(inv.stream_anomaly){
  assert(inv.stream_anomaly.disk_projection_truncated!==true&&inv.stream_anomaly.events_truncated!==true&&
   (inv.stream_anomaly.events_dropped_count||0)===0&&
   (!Array.isArray(inv.stream_anomaly.reason_codes)||inv.stream_anomaly.reason_codes.every(r=>
    agyContract.RECOVERABLE_INTERMEDIATE_STREAM_REASONS.has(r))),
   'AGY_BUILD_RECOVERY_ANOMALY_NOT_ELIGIBLE');
 }
 const rawLines=fs.readFileSync(eventsFile,'utf8').split(/\r?\n/).filter(l=>l.trim());
 let parsedEvents;
 try{parsedEvents=rawLines.map(l=>JSON.parse(l.replace(/^\uFEFF/,'')))}
 catch{throw Error('AGY_BUILD_RECOVERY_EVENTS_PARSE_FAILED')}
 const classified=agyContract.classifyRecoveredIntermediateToolError(parsedEvents,null,{
  expectedConversationId:binding.conversation_id,expectedModel:buildSpec.model,
  phase:'build',taskToken:token,eventsTruncated:inv.events_truncated===true,
  eventsDroppedCount:inv.events_dropped_count||0
 });
 assert(classified.eligible===true,'AGY_BUILD_RECOVERY_STREAM_NOT_ELIGIBLE:'+classified.code);
 assert((!inv.response_sha256||inv.response_sha256===classified.response_sha256)&&
  (!inv.response_chars||inv.response_chars===classified.response_chars),'AGY_BUILD_RECOVERY_RESPONSE_SHA_MISMATCH');
 assert(inv.scope_diff_verdict?.status==='WITHIN_FROZEN_SCOPE'&&
  !(inv.scope_diff_verdict.violations||[]).length&&!(inv.scope_diff_verdict.intent_violations||[]).length&&
  Array.isArray(inv.scope_diff_verdict.changed_paths)&&inv.scope_diff_verdict.changed_paths.length>0,
  'AGY_BUILD_RECOVERY_SCOPE_INVALID');
 let approvedFiles=[],base=null;
 if(m.build_scope_policy){
  const frozen=derivedScope.verifyFrozen(root,token,bindingForScope,m.build_scope_policy,{
   conversation:binding.conversation_id,generation:binding.plan_provider_generation_id??null,
   planFile:binding.build_plan_file,planSha:binding.build_plan_sha256});
  assert(shaFile(derivedScope.frozenPath(root,token))===binding.frozen_build_scope_sha256,'DERIVED_SCOPE_ARMED_HASH_MISMATCH');
  approvedFiles=frozen.proposal.files;
  base=derivedScope.readBase(root,token,bindingForScope);
  if(frozen.execution_base_head)base={...base,head:frozen.execution_base_head};
 }else if(m.build_mutation==='ALLOW'){
  base=binding.derived_scope_base?derivedScope.readBase(root,token,bindingForScope):null;
  approvedFiles=explicitAgyBuildFilesAtHead(normalizedWorkspace,base,m.build_allowed_write_files||[]);
 }else{
  throw Error('AGY_BUILD_RECOVERY_MUTATION_SCOPE_REQUIRED');
 }
 assert(approvedFiles.length>0&&sha(JSON.stringify(approvedFiles.map(f=>f.path)))===inv.approved_write_scope_sha256,
  'AGY_BUILD_RECOVERY_SCOPE_HASH_MISMATCH');
 assert(base&&(!inv.base_head||base.head===inv.base_head),'AGY_BUILD_RECOVERY_BASE_MISMATCH');
 const lockedPaths=e.run_artifact_inheritance?[
  ...(e.run_artifact_inheritance.completed_artifacts||[]).map(a=>a.path),
  ...(e.run_artifact_inheritance.preexisting_user_dirty||[]).map(d=>d.path)
 ]:undefined;
 const liveDiff=derivedScope.inspectBuildDiff(normalizedWorkspace,base,approvedFiles,lockedPaths?{lockedPaths}:{});
 assert(liveDiff.status==='WITHIN_FROZEN_SCOPE'&&!(liveDiff.violations||[]).length&&
  !(liveDiff.intent_violations||[]).length&&Array.isArray(liveDiff.changed_paths)&&liveDiff.changed_paths.length>0,
  'AGY_BUILD_RECOVERY_LIVE_SCOPE_VIOLATION');
 assert(JSON.stringify([...liveDiff.changed_paths].sort())===JSON.stringify([...inv.scope_diff_verdict.changed_paths].sort()),
  'AGY_BUILD_RECOVERY_ARTIFACTS_CHANGED');
 const artifactPaths=new Set(liveDiff.changed_paths);
 for(const rel of artifactPaths)derivedScope.safeFile(normalizedWorkspace,rel);
 const artifactFingerprints=derivedScope.dirtySnapshot(normalizedWorkspace).filter(item=>artifactPaths.has(item.path));
 assert(artifactFingerprints.length===artifactPaths.size&&artifactFingerprints.every(item=>/^[A-F0-9]{64}$|^ABSENT$/.test(item.sha256)),
  'AGY_BUILD_RECOVERY_ARTIFACT_FINGERPRINT_UNPROVEN');
 const fileByPath=new Map(approvedFiles.map(f=>[f.path,f]));
 for(const rel of liveDiff.changed_paths){
  const full=path.resolve(normalizedWorkspace,rel);
  assert(canonicalWorkspacePath(full).startsWith(canonicalWorkspacePath(normalizedWorkspace)+path.sep)||
   canonicalWorkspacePath(full)===canonicalWorkspacePath(normalizedWorkspace),'AGY_BUILD_RECOVERY_ARTIFACT_PATH_ESCAPE');
  if(fileByPath.get(rel)?.intent==='DELETE')assert(!fs.existsSync(full),'AGY_BUILD_RECOVERY_DELETED_ARTIFACT_PRESENT');
  else{
   const ast=fs.lstatSync(full);
   assert(ast.isFile()&&!ast.isSymbolicLink(),'AGY_BUILD_RECOVERY_ARTIFACT_NOT_REGULAR');
  }
 }
 if(e.run_artifact_inheritance){
  const inh=runInheritance.verifyInheritedPostRun({root,spec:e.run_artifact_inheritance,workspace:e.workspace,safeFileFn:derivedScope.safeFile});
  assert(inh?.ok===true,'AGY_BUILD_RECOVERY_INHERITANCE_VIOLATED');
 }
 const recoveryFile=path.join(root,'state','agy-build-recoveries',token+'.json');
 fs.mkdirSync(path.dirname(recoveryFile),{recursive:true});
 const record={
  schema_version:1,status:'RECOVERED_INTERMEDIATE_TOOL_ERROR_NO_RETRY',no_retry:true,review_required:true,
  executor:'agy-cli',phase:'BuildComplete',task_id:m.task_id,task_token:token,plan_token:m.plan_token,
  workspace:normalizedWorkspace,conversation_id:binding.conversation_id,
  local_invocation_id:inv.local_invocation_id,plan_local_invocation_id:binding.plan_local_invocation_id,
  requested_model:buildSpec.model,observed_model:inv.observed_model,
  original_build_status:'BUILD_EXEC_UNCERTAIN_NO_RETRY',original_submission_state:'UNKNOWN',
  binding_state:binding.state,binding_sha256:bindingDigest(binding),
  binding_file_sha256:shaFile(bindingFile),
  previously_archived_unknown:binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  ...(binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'?{
   operator_archive_sha256:binding.operator_archive_sha256,
   operator_archived_at:binding.operator_archived_at,
   lease_not_released_again:true
  }:{}),
  invocation_file:invFile,invocation_sha256:shaFile(invFile),
  events_file:eventsFile,events_sha256:eventsSha256,
  response_sha256:classified.response_sha256,response_chars:classified.response_chars,
  approved_write_scope_sha256:inv.approved_write_scope_sha256,
  ...(binding.frozen_build_scope_sha256?{frozen_build_scope_sha256:binding.frozen_build_scope_sha256}:{}),
  recovered_tool_errors:classified.recovered_tool_errors,
  scope_diff_verdict:liveDiff,
  artifact_fingerprints:artifactFingerprints,
  recorded_at:now().toISOString()
 };
 let fd;
 try{fd=fs.openSync(recoveryFile,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')throw Error('AGY_BUILD_RECOVERY_ALREADY_RECORDED_NO_OVERWRITE');throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {stage:'AGY_BUILD_TOOL_ERROR_RECOVERY_RECORDED_NO_RETRY',recovery_file:recoveryFile,
  recovery_sha256:shaFile(recoveryFile),original_build_status:'BUILD_EXEC_UNCERTAIN_NO_RETRY',
  original_submission_state:'UNKNOWN',previously_archived_unknown:record.previously_archived_unknown,
  recovered_tool_errors:record.recovered_tool_errors,changed_paths:liveDiff.changed_paths,
  review_required:true,no_retry:true};
}
// Write-once recovery evidence for an AGY Build whose only stream anomaly was
// an intermediate edit_file error followed by a later successful edit_file.
// Requires controller-supplied approved artifact fingerprints SHA-256, exit 0,
// no active writer, and live frozen-scope diff verification. Never infers
// unknown edit targets, never mutates original evidence, and never replays.
function recoverAgyBuildEditToolError(m,e,eventsSha256,approvedArtifactsSha256,{root=ROOT,
 occupancyProbe=probeOperatorArchiveOccupancy,pidAliveProbe=null,now=()=>new Date()}={}){
 assert(e.mode==='Plan'&&e.executor==='agy-cli'&&safePlanToken(m.plan_token)&&
  m.plan_token!==m.task_token,'AGY_BUILD_EDIT_RECOVERY_MODE_INVALID');
 assert(/^[A-F0-9]{64}$/.test(eventsSha256||''),'AGY_BUILD_EDIT_RECOVERY_EVENTS_SHA_INVALID');
 assert(/^[A-F0-9]{64}$/.test(approvedArtifactsSha256||''),'AGY_BUILD_EDIT_RECOVERY_ARTIFACTS_SHA_REQUIRED');
 const token=m.task_token,normalizedWorkspace=path.resolve(e.workspace);
 assert(!fs.existsSync(path.join(root,'state','agy-build-recoveries',token+'.json')),
  'AGY_BUILD_EDIT_RECOVERY_CONFLICTING_READONLY_SIDECAR');
 const bindingFile=taskBindingPath(root,token),binding=readTaskBinding(root,token);
 assert(binding&&binding.executor==='agy-cli'&&binding.no_retry===true&&
  ['ARMED','OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'].includes(binding.state)&&
  binding.phase==='BuildComplete'&&binding.task_id===m.task_id&&binding.task_token===token&&
  binding.plan_token===m.plan_token&&agyContract.isValidUuid(binding.conversation_id)&&
  agyContract.isValidLocalInvocationId(binding.plan_local_invocation_id)&&
  canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(normalizedWorkspace),
  'AGY_BUILD_EDIT_RECOVERY_BINDING_MISMATCH_NO_RETRY');
 if(binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'){
  assert(verifyOperatorArchive(root,binding,token)==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
   'AGY_BUILD_EDIT_RECOVERY_ARCHIVE_MISMATCH_NO_RETRY');
 }
 const invFile=path.join(root,'state','agy-build-invocations',token+'.json');
 const inv=readMaybe(invFile),buildSpec=agyContract.resolveAgyProfile(buildProfile(m));
 const exitZeroProven=inv&&(inv.exit_code===undefined||inv.exit_code===0)&&
  (inv.exit_code===0||inv.outcome==='AGY_EXIT_0');
 assert(inv&&inv.schema_version===1&&inv.executor==='agy-cli'&&inv.no_retry===true&&
  inv.status==='BUILD_EXEC_UNCERTAIN_NO_RETRY'&&inv.submission_state==='UNKNOWN'&&exitZeroProven&&
  ['AGY_EXIT_0','AGY_VISIBLE_STREAM_AMBIGUOUS'].includes(inv.outcome)&&
  (!inv.failure_category||inv.failure_category==='UNKNOWN_OUTCOME')&&
  inv.task_id===m.task_id&&inv.task_token===token&&inv.plan_token===m.plan_token&&
  canonicalWorkspacePath(inv.workspace)===canonicalWorkspacePath(normalizedWorkspace)&&
  inv.conversation_id===binding.conversation_id&&inv.observed_conversation_id===binding.conversation_id&&
  inv.plan_local_invocation_id===binding.plan_local_invocation_id&&
  agyContract.isValidLocalInvocationId(inv.local_invocation_id)&&
  inv.model_verified===true&&inv.requested_model===buildSpec.model&&inv.observed_model===buildSpec.model&&
  inv.events_truncated===false&&(inv.events_dropped_count||0)===0&&inv.visible_response_truncated===false&&
  inv.plan_sha256===binding.build_plan_sha256&&inv.plan_review_sha256===binding.plan_review_sha256&&
  (inv.plan_supplement_sha256??null)===(binding.plan_supplement_sha256??null)&&
  (inv.frozen_build_scope_sha256??null)===(binding.frozen_build_scope_sha256??null)&&
  inv.approved_write_scope_sha256===binding.approved_write_scope_sha256,
  'AGY_BUILD_EDIT_RECOVERY_INVOCATION_MISMATCH_NO_RETRY');
 const occupancy=occupancyProbe(root,token);
 assert(occupancy?.matching_task_process_count===0&&occupancy?.shared_ui_lease_available===true,
  'AGY_BUILD_EDIT_RECOVERY_ACTIVE_WRITER');
 const aliveFn=pidAliveProbe||require('../core/runtime-maintenance-transaction.js').createAgyPidAliveProbe();
 const failedAtMs=Date.parse(inv.failed_at||'');
 assert(Number.isInteger(inv.runner_pid)&&inv.runner_pid>0&&Number.isFinite(failedAtMs)&&
  aliveFn(inv.runner_pid,inv,failedAtMs)===false,'AGY_BUILD_EDIT_RECOVERY_WRITER_ALIVE_OR_UNVERIFIED');
 assert(typeof binding.build_plan_file==='string'&&fs.existsSync(binding.build_plan_file)&&
  shaFile(binding.build_plan_file)===binding.build_plan_sha256,'BUILD_PLAN_ARTIFACT_CHANGED_NO_RETRY');
 const bindingForScope=binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'?{...binding,state:'ARMED'}:binding;
 const reviewFile=path.join(root,'reviews',token+'.json'),review=readMaybe(reviewFile);
 const supplement=review?.decision==='NEEDS_FOLLOWUP'?agySupplement.readSupplement({root,m,e,binding:bindingForScope}):null;
 assert(fs.existsSync(reviewFile)&&shaFile(reviewFile)===binding.plan_review_sha256&&
  ((review?.decision==='ACCEPTED'&&!binding.plan_supplement_sha256)||
   (!!supplement&&supplement.sha256===binding.plan_supplement_sha256)),
  'AGY_BUILD_PLAN_REVIEW_CHANGED_NO_RETRY');
 const eventsFile=path.join(root,'state','agy-cli',token+'.build.events.jsonl');
 assert(inv.events_file&&path.resolve(inv.events_file)===path.resolve(eventsFile),'AGY_BUILD_EDIT_RECOVERY_EVENTS_PATH_MISMATCH');
 const st=fs.lstatSync(eventsFile);
 assert(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=8*1024*1024,'AGY_BUILD_EDIT_RECOVERY_EVENTS_UNSAFE');
 assert(shaFile(eventsFile)===inv.events_sha256&&inv.events_sha256===eventsSha256,'AGY_BUILD_EDIT_RECOVERY_EVENTS_SHA_MISMATCH');
 if(inv.stream_anomaly){
  assert(inv.stream_anomaly.disk_projection_truncated!==true&&inv.stream_anomaly.events_truncated!==true&&
   (inv.stream_anomaly.events_dropped_count||0)===0&&
   (!Array.isArray(inv.stream_anomaly.reason_codes)||inv.stream_anomaly.reason_codes.every(r=>
    agyContract.RECOVERABLE_INTERMEDIATE_STREAM_REASONS.has(r))),
   'AGY_BUILD_EDIT_RECOVERY_ANOMALY_NOT_ELIGIBLE');
 }
 const rawLines=fs.readFileSync(eventsFile,'utf8').split(/\r?\n/).filter(l=>l.trim());
 let parsedEvents;
 try{parsedEvents=rawLines.map(l=>JSON.parse(l.replace(/^\uFEFF/,'')))}
 catch{throw Error('AGY_BUILD_EDIT_RECOVERY_EVENTS_PARSE_FAILED')}
 const classified=agyContract.classifyRecoveredIntermediateEditToolError(parsedEvents,null,{
  expectedConversationId:binding.conversation_id,expectedModel:buildSpec.model,
  phase:'build',taskToken:token,eventsTruncated:inv.events_truncated===true,
  eventsDroppedCount:inv.events_dropped_count||0
 });
 assert(classified.eligible===true,'AGY_BUILD_EDIT_RECOVERY_STREAM_NOT_ELIGIBLE:'+classified.code);
 assert((!inv.response_sha256||inv.response_sha256===classified.response_sha256)&&
  (!inv.response_chars||inv.response_chars===classified.response_chars),'AGY_BUILD_EDIT_RECOVERY_RESPONSE_SHA_MISMATCH');
 assert(inv.scope_diff_verdict?.status==='WITHIN_FROZEN_SCOPE'&&
  !(inv.scope_diff_verdict.violations||[]).length&&!(inv.scope_diff_verdict.intent_violations||[]).length&&
  Array.isArray(inv.scope_diff_verdict.changed_paths)&&inv.scope_diff_verdict.changed_paths.length>0,
  'AGY_BUILD_EDIT_RECOVERY_SCOPE_INVALID');
 let approvedFiles=[],base=null;
 if(m.build_scope_policy){
  const frozen=derivedScope.verifyFrozen(root,token,bindingForScope,m.build_scope_policy,{
   conversation:binding.conversation_id,generation:binding.plan_provider_generation_id??null,
   planFile:binding.build_plan_file,planSha:binding.build_plan_sha256});
  assert(shaFile(derivedScope.frozenPath(root,token))===binding.frozen_build_scope_sha256,'DERIVED_SCOPE_ARMED_HASH_MISMATCH');
  approvedFiles=frozen.proposal.files;
  base=derivedScope.readBase(root,token,bindingForScope);
  if(frozen.execution_base_head)base={...base,head:frozen.execution_base_head};
 }else if(m.build_mutation==='ALLOW'){
  base=binding.derived_scope_base?derivedScope.readBase(root,token,bindingForScope):null;
  approvedFiles=explicitAgyBuildFilesAtHead(normalizedWorkspace,base,m.build_allowed_write_files||[]);
 }else{
  throw Error('AGY_BUILD_EDIT_RECOVERY_MUTATION_SCOPE_REQUIRED');
 }
 const approvedPathSet=new Set(approvedFiles.map(f=>f.path));
 assert(approvedFiles.length>0&&sha(JSON.stringify(approvedFiles.map(f=>f.path)))===inv.approved_write_scope_sha256,
  'AGY_BUILD_EDIT_RECOVERY_SCOPE_HASH_MISMATCH');
 assert(base&&(!inv.base_head||base.head===inv.base_head),'AGY_BUILD_EDIT_RECOVERY_BASE_MISMATCH');
 for(const err of classified.recovered_tool_errors){
  if(err.target_path_rel!==null){
   assert(approvedPathSet.has(err.target_path_rel),'AGY_BUILD_EDIT_RECOVERY_TARGET_OUTSIDE_SCOPE');
  }
 }
 const lockedPaths=e.run_artifact_inheritance?[
  ...(e.run_artifact_inheritance.completed_artifacts||[]).map(a=>a.path),
  ...(e.run_artifact_inheritance.preexisting_user_dirty||[]).map(d=>d.path)
 ]:undefined;
 const liveDiff=derivedScope.inspectBuildDiff(normalizedWorkspace,base,approvedFiles,lockedPaths?{lockedPaths}:{});
 assert(liveDiff.status==='WITHIN_FROZEN_SCOPE'&&!(liveDiff.violations||[]).length&&
  !(liveDiff.intent_violations||[]).length&&Array.isArray(liveDiff.changed_paths)&&liveDiff.changed_paths.length>0,
  'AGY_BUILD_EDIT_RECOVERY_LIVE_SCOPE_VIOLATION');
 assert(JSON.stringify([...liveDiff.changed_paths].sort())===JSON.stringify([...inv.scope_diff_verdict.changed_paths].sort()),
  'AGY_BUILD_EDIT_RECOVERY_ARTIFACTS_CHANGED');
 const artifactPaths=new Set(liveDiff.changed_paths);
 for(const rel of artifactPaths)derivedScope.safeFile(normalizedWorkspace,rel);
 const fileByPath=new Map(approvedFiles.map(f=>[f.path,f]));
 for(const rel of liveDiff.changed_paths){
  const full=path.resolve(normalizedWorkspace,rel);
  assert(canonicalWorkspacePath(full).startsWith(canonicalWorkspacePath(normalizedWorkspace)+path.sep)||
   canonicalWorkspacePath(full)===canonicalWorkspacePath(normalizedWorkspace),'AGY_BUILD_EDIT_RECOVERY_ARTIFACT_PATH_ESCAPE');
  if(fileByPath.get(rel)?.intent==='DELETE')assert(!fs.existsSync(full),'AGY_BUILD_EDIT_RECOVERY_DELETED_ARTIFACT_PRESENT');
  else{
   const ast=fs.lstatSync(full);
   assert(ast.isFile()&&!ast.isSymbolicLink(),'AGY_BUILD_EDIT_RECOVERY_ARTIFACT_NOT_REGULAR');
  }
 }
 const rawFingerprints=derivedScope.dirtySnapshot(normalizedWorkspace).filter(item=>artifactPaths.has(item.path));
 const artifactFingerprints=agyContract.canonicalizeArtifactFingerprints(rawFingerprints);
 const liveArtifactsSha=agyContract.artifactFingerprintsSha256(artifactFingerprints);
 assert(artifactFingerprints&&artifactFingerprints.length===artifactPaths.size&&liveArtifactsSha,
  'AGY_BUILD_EDIT_RECOVERY_ARTIFACT_FINGERPRINT_UNPROVEN');
 assert(liveArtifactsSha===approvedArtifactsSha256,'AGY_BUILD_EDIT_RECOVERY_ARTIFACTS_SHA_MISMATCH');
 if(e.run_artifact_inheritance){
  const inh=runInheritance.verifyInheritedPostRun({root,spec:e.run_artifact_inheritance,workspace:e.workspace,safeFileFn:derivedScope.safeFile});
  assert(inh?.ok===true,'AGY_BUILD_EDIT_RECOVERY_INHERITANCE_VIOLATED');
 }
 const recoveryFile=path.join(root,'state','agy-build-edit-recoveries',token+'.json');
 fs.mkdirSync(path.dirname(recoveryFile),{recursive:true});
 const record={
  schema_version:1,recovery_kind:agyContract.EDIT_RECOVERY_KIND,status:agyContract.EDIT_RECOVERY_STATUS,
  no_retry:true,review_required:true,active_writer_detected:false,
  executor:'agy-cli',phase:'BuildComplete',task_id:m.task_id,task_token:token,plan_token:m.plan_token,
  workspace:normalizedWorkspace,conversation_id:binding.conversation_id,
  local_invocation_id:inv.local_invocation_id,plan_local_invocation_id:binding.plan_local_invocation_id,
  requested_model:buildSpec.model,observed_model:inv.observed_model,
  original_build_status:'BUILD_EXEC_UNCERTAIN_NO_RETRY',original_submission_state:'UNKNOWN',exit_code:0,
  binding_state:binding.state,binding_sha256:bindingDigest(binding),
  binding_file_sha256:shaFile(bindingFile),
  previously_archived_unknown:binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  ...(binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'?{
   operator_archive_sha256:binding.operator_archive_sha256,
   operator_archived_at:binding.operator_archived_at,
   lease_not_released_again:true
  }:{}),
  invocation_file:invFile,invocation_sha256:shaFile(invFile),
  plan_file:binding.build_plan_file,plan_sha256:binding.build_plan_sha256,
  plan_review_sha256:binding.plan_review_sha256,
  events_file:eventsFile,events_sha256:eventsSha256,
  response_sha256:classified.response_sha256,response_chars:classified.response_chars,
  approved_write_scope_sha256:inv.approved_write_scope_sha256,
  ...(binding.frozen_build_scope_sha256?{frozen_build_scope_sha256:binding.frozen_build_scope_sha256}:{}),
  recovered_tool_errors:classified.recovered_tool_errors,
  scope_diff_verdict:liveDiff,
  artifact_fingerprints:artifactFingerprints,
  approved_artifact_fingerprints_sha256:liveArtifactsSha,
  recorded_at:now().toISOString()
 };
 let fd;
 try{fd=fs.openSync(recoveryFile,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')throw Error('AGY_BUILD_EDIT_RECOVERY_ALREADY_RECORDED_NO_OVERWRITE');throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {stage:'AGY_BUILD_EDIT_TOOL_ERROR_RECOVERY_RECORDED_NO_RETRY',
  recovery_kind:agyContract.EDIT_RECOVERY_KIND,recovery_status:agyContract.EDIT_RECOVERY_STATUS,
  recovery_file:recoveryFile,recovery_sha256:shaFile(recoveryFile),
  original_build_status:'BUILD_EXEC_UNCERTAIN_NO_RETRY',original_submission_state:'UNKNOWN',
  previously_archived_unknown:record.previously_archived_unknown,
  recovered_tool_errors:record.recovered_tool_errors,changed_paths:liveDiff.changed_paths,
  artifact_fingerprints:artifactFingerprints,approved_artifact_fingerprints_sha256:liveArtifactsSha,
  review_required:true,no_retry:true};
}
function forceArchiveStoppedUnknownBinding(m,e,{root=ROOT,workspaceId,confirmation,
 occupancyProbe=probeOperatorArchiveOccupancy,now=()=>new Date()}={}){
 assert(confirmation==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY','OPERATOR_ARCHIVE_CONFIRMATION_REQUIRED');
 assert(m?.task_id&&m?.task_token&&e?.task_id===m.task_id&&e?.task_token===m.task_token,
  'OPERATOR_ARCHIVE_TASK_IDENTITY_MISMATCH');
 const requestedWorkspace=workspacePath(workspaceId);
 assert(requestedWorkspace&&workspaceIdFor(requestedWorkspace)===workspaceId&&
  path.resolve(e.workspace).toLowerCase()===path.resolve(requestedWorkspace).toLowerCase(),
  'OPERATOR_ARCHIVE_WORKSPACE_MISMATCH');
  const binding=bindingForTask(root,m.task_token,requestedWorkspace);
 assert(binding?.task_id===m.task_id&&binding.task_token===m.task_token&&binding.no_retry===true&&
  path.resolve(binding.expected_workspace||'').toLowerCase()===
  path.resolve(requestedWorkspace).toLowerCase(),'OPERATOR_ARCHIVE_ACTIVE_BINDING_MISMATCH');
 const archiveFile=forceArchivePath(root,m.task_token),savedArchive=readMaybe(archiveFile,128*1024);
 if(binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'){
  const existing=verifyOperatorArchive(root,binding,m.task_token);
  assert(existing,'OPERATOR_BINDING_ARCHIVE_RECORD_MISMATCH');
  return {stage:'OPERATOR_BINDING_ALREADY_ARCHIVED',disposition:existing,
   task_id:m.task_id,task_token:m.task_token,delivery_outcome:'UNKNOWN',no_retry:true};
 }
 if(savedArchive){
  assert(binding.state==='ARMED'&&savedArchive.task_id===m.task_id&&savedArchive.task_token===m.task_token&&
   savedArchive.workspace===requestedWorkspace&&savedArchive.binding_sha256===bindingDigest(binding)&&
   savedArchive.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'&&savedArchive.delivery_outcome==='UNKNOWN'&&
   savedArchive.no_retry===true,'OPERATOR_BINDING_ARCHIVE_SOURCE_CHANGED_NO_RETRY');
  const occupancy=occupancyProbe(root,m.task_token);
  assert(occupancy?.matching_task_process_count===0,'OPERATOR_ARCHIVE_TASK_PROCESS_ACTIVE');
  assert(occupancy?.shared_ui_lease_available===true,'OPERATOR_ARCHIVE_SHARED_UI_LEASE_BUSY');
  assert(!claimRows(root,m.task_token).some(x=>x.status==='WAKE_RECEIVER_RUNNING_NO_RETRY'),
   'OPERATOR_ARCHIVE_RECEIVER_ACTIVE');
  const currentSnapshot=operatorArchiveSourceSnapshot(root,m.task_token,binding,occupancy,now);
  assert(JSON.stringify(currentSnapshot.sources)===JSON.stringify(savedArchive.source_snapshot?.sources)&&
   JSON.stringify(currentSnapshot.lifecycle)===JSON.stringify(savedArchive.source_snapshot?.lifecycle),
   'OPERATOR_ARCHIVE_SOURCE_CHANGED_NO_RETRY');
  const recovered=archiveActiveBinding(root,{taskId:m.task_id,taskToken:m.task_token,
   expectedWorkspace:requestedWorkspace,expectedActiveSha256:bindingDigest(binding),archiveRecord:savedArchive});
  return {...recovered,task_id:m.task_id,task_token:m.task_token,delivery_outcome:'UNKNOWN',no_retry:true,
   late_event_policy:'NO_ACTIVE_TASK_BINDING'};
 }
 assert(binding.state==='ARMED','OPERATOR_BINDING_NOT_ARMED_NO_RETRY');
 const state=readMaybe(path.join(root,'state',m.task_token+'.json'));
 const runtime=readMaybe(path.join(root,'state','dispatch-auto-runtime',m.task_token+'.json'));
 const receipt=readMaybe(path.join(root,'dispatches',m.task_token+'.json'));
 const intent=readMaybe(path.join(root,'state','dispatch-auto',m.task_token+'.json'));
 // A reviewed Plan can stop before any Build was armed. Preserve its actual
 // collection and review; operator authorization and occupancy checks still apply.
 let stoppedReviewedPlan=false,stoppedTerminalEvidence=null;
 if(state?.state==='CONTROLLER_READY'&&binding.phase==='PlanReady'){
  assert(!binding.build_armed_from_generation&&
   !fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json')),
   'OPERATOR_ARCHIVE_BUILD_ALREADY_ARMED');
  try{
   reviewedPlan({root,m,e,binding,expectedModel:binding.plan_expected_model});
   stoppedReviewedPlan=true;
  }catch(error){
   if(!['REVIEWED_PLAN_ARTIFACT_CHANGED','REVIEWED_PLAN_TOKEN_MISMATCH'].includes(error.message))fail('OPERATOR_ARCHIVE_REVIEWED_PLAN_NOT_PROVEN: '+String(error.message||error));
   try{stoppedTerminalEvidence=reviewedPlanForStoppedArchive({root,m,e,binding});stoppedReviewedPlan=true}
   catch(proofError){fail('OPERATOR_ARCHIVE_REVIEWED_PLAN_NOT_PROVEN: '+String(proofError.message||proofError))}
  }
 }
 const stoppedAgy=stoppedAgyPlanEvidence(root,m,e,binding,state,runtime,receipt,intent);
 const stoppedAgyRegistration=stoppedAgyRegistrationEvidence(root,m,e,binding,state,runtime,receipt,intent);
 const stoppedAgyBuild=stoppedAgyTruncatedBuildEvidence(root,m,e,binding,state,runtime,receipt,intent);
 const stoppedUnbound=stoppedUnboundSendEvidence(root,m.task_token,binding,state,runtime,receipt,intent);
 const stoppedControllerReady=state?.state==='CONTROLLER_READY'&&
  (binding.phase==='BuildComplete'||stoppedReviewedPlan);
 assert(!!stoppedAgyRegistration||(state?.task_token===m.task_token&&
  (state.task_id===undefined||state.task_id===m.task_id)&&
  (state.state==='DISPATCHED'||stoppedControllerReady||!!stoppedUnbound||!!stoppedAgy)),
  'OPERATOR_ARCHIVE_LIFECYCLE_IDENTITY_MISMATCH');
 assert(intent?.task_token===m.task_token&&intent.task_id===m.task_id&&
  intent.status==='SEND_INTENT_NO_AUTO_RETRY','OPERATOR_ARCHIVE_INTENT_MISMATCH');
 assert(!!stoppedUnbound||!!stoppedAgy||!!stoppedAgyRegistration||!!stoppedAgyBuild||(runtime?.task_token===m.task_token&&runtime.task_id===m.task_id&&
  runtime.status==='RECEIPT_CONFIRMED'&&runtime.runner_exit_code===0&&typeof runtime.runner_exited_at==='string'),
  'OPERATOR_ARCHIVE_RUNNER_NOT_EXITED');
 assert(!!stoppedUnbound||!!stoppedAgy||!!stoppedAgyRegistration||!!stoppedAgyBuild||(receipt?.task_token===m.task_token&&receipt.task_id===m.task_id&&receipt.status==='SUBMITTED'&&
  path.resolve(receipt.workspace||'').toLowerCase()===path.resolve(requestedWorkspace).toLowerCase()),
  'OPERATOR_ARCHIVE_RECEIPT_MISMATCH');
 const occupancy=occupancyProbe(root,m.task_token);
 assert(occupancy?.matching_task_process_count===0,'OPERATOR_ARCHIVE_TASK_PROCESS_ACTIVE');
 assert(occupancy?.shared_ui_lease_available===true,'OPERATOR_ARCHIVE_SHARED_UI_LEASE_BUSY');
 const claims=claimRows(root,m.task_token);
 assert(!claims.some(x=>x.status==='WAKE_RECEIVER_RUNNING_NO_RETRY'),
  'OPERATOR_ARCHIVE_RECEIVER_ACTIVE');
 const archivedAt=now().toISOString();
 const record={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
  task_id:m.task_id,task_token:m.task_token,run_id:runtime.run_id||receipt?.run_id||null,
  workspace:binding.expected_workspace,phase:binding.phase,delivery_outcome:'UNKNOWN',no_retry:true,
  authorization:{source:'USER_DIRECT',scope:'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING',
   confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',recorded_at:archivedAt},
  operator_observation:{status:'USER_CONFIRMED_STOPPED',conversation_bound:UUID.test(binding.conversation_id||''),
   generation_bound:UUID.test(binding.generation_id||'')},
  binding_sha256:bindingDigest(binding),archived_at:archivedAt,
  ...(stoppedTerminalEvidence?{reviewed_plan_terminal_evidence:stoppedTerminalEvidence}:{}),
  ...(stoppedUnbound?{stopped_unbound_send_evidence:stoppedUnbound}:{}),
  ...(stoppedAgy?{stopped_agy_plan_evidence:stoppedAgy}:{}),
  ...(stoppedAgyBuild?{stopped_agy_build_evidence:stoppedAgyBuild}:{}),
  ...(stoppedAgyRegistration?{stopped_agy_registration_evidence:stoppedAgyRegistration}:{}),
  source_snapshot:operatorArchiveSourceSnapshot(root,m.task_token,binding,occupancy,now),
  };
 const result=archiveActiveBinding(root,{taskId:m.task_id,taskToken:m.task_token,
  expectedWorkspace:requestedWorkspace,expectedActiveSha256:bindingDigest(binding),archiveRecord:record});
 return {...result,task_id:m.task_id,task_token:m.task_token,delivery_outcome:'UNKNOWN',no_retry:true,
  previous_runner_state:state?.state||null,late_event_policy:'NO_ACTIVE_TASK_BINDING'};
}
function settledPlanWakeMismatch(root,prior,claim,resolvesPriorTaskToken){
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_PLAN_FAILURE_REVIEW_REQUIRED');
 assert(claim.task_id===prior.task_id&&claim.task_token===prior.task_token&&claim.phase==='PlanReady'&&
  claim.status==='TARGET_THREAD_OR_MODE_MISMATCH'&&claim.no_retry===true&&
  claim.receiver_exit_code===4&&claim.receiver_ok===false&&
  claim.receiver_send_method==null&&claim.receiver_focus_was_changed==null&&
  UUID.test(claim.conversation_id||'')&&UUID.test(claim.generation_id||'')&&
  path.resolve(claim.workspace||'').toLowerCase()===path.resolve(prior.expected_workspace||'').toLowerCase()&&
  claim.model===(prior.plan_expected_model||prior.expected_model)&&claim.event?.hook_event_name==='afterAgentResponse'&&
  claim.event.conversation_id===claim.conversation_id&&claim.event.generation_id===claim.generation_id,
  'PRIOR_PLAN_FAILURE_NOT_CONFIRMED_NO_SEND');
 const stages=Array.isArray(claim.receiver_stages)?claim.receiver_stages:[];
 const prohibitedStages=new Set(['draft_written','draft_readback_verified','enter_sent',
  'uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']);
 const readbackStage=stages.at(-1);
 const preSendReadbackStages=new Set(['initial_control_tree_read','target_selection_readback_complete',
  'target_thread_idle_readback_complete','post_idle_target_reselect_returned']);
 assert(preSendReadbackStages.has(readbackStage)&&claim.receiver_diagnostics?.title_matches===true&&
  !stages.some(stage=>prohibitedStages.has(stage)),'PRIOR_PLAN_FAILURE_SEND_STAGE_PRESENT');
 const stateFile=path.join(root,'state',prior.task_token+'.json');
 const taskState=readMaybe(stateFile);
 assert(taskState?.task_token===prior.task_token&&taskState.state==='DISPATCH_FAILED'&&
  taskState.detail?.failure_code==='PLANREADY_TARGET_THREAD_OR_MODE_MISMATCH',
  'PRIOR_PLAN_FAILURE_STATE_NOT_CLOSED');
 const memberships=findCanonicalMembership(root,prior.task_token);
 assert(memberships.length===1&&memberships[0].row.task_id===prior.task_id,
  'PRIOR_PLAN_FAILURE_BATCH_MEMBERSHIP_INVALID');
 const {ledger,row}=memberships[0];
 assert(ledger.status==='CLOSED'&&typeof ledger.closed_at==='string'&&
  row.resolution==='DISPATCH_BLOCKED_INFRASTRUCTURE'&&
  Array.isArray(ledger.closure_snapshot)&&
  ledger.closure_digest===sha(JSON.stringify(ledger.closure_snapshot)),
  'PRIOR_PLAN_FAILURE_BATCH_NOT_CLOSED');
 const evidence=ledger.closure_snapshot.filter(item=>item.task_token===prior.task_token);
 assert(evidence.length===1&&evidence[0].task_id===prior.task_id&&
  evidence[0].resolution==='DISPATCH_BLOCKED_INFRASTRUCTURE'&&
  evidence[0].task_state==='DISPATCH_FAILED'&&evidence[0].resolution_note===row.resolution_note,
  'PRIOR_PLAN_FAILURE_CLOSURE_EVIDENCE_MISMATCH');
 const matchingPlans=[];
 for(const name of fs.readdirSync(prior.plans_directory).filter(x=>x.endsWith('.plan.md'))){
  const file=path.join(prior.plans_directory,name),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>200000)continue;
  const text=fs.readFileSync(file,'utf8');
  if(text.includes(prior.task_id)&&text.includes(prior.task_token)&&
   text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+prior.plan_token)matchingPlans.push(file);
 }
 assert(matchingPlans.length===1,'PRIOR_PLAN_FAILURE_ARTIFACT_NOT_UNIQUE');
 assert(!readMaybe(path.join(root,'collections',prior.task_token+'.json'))&&
  !readMaybe(path.join(root,'reviews',prior.task_token+'.json')),
  'PRIOR_PLAN_FAILURE_HAS_DOWNSTREAM_WORK');
 return 'PLAN_WAKE_FAILURE_INFRASTRUCTURE_SETTLED';
}
function preSendPlanReadyFailure(claim){
 const stages=claim?.receiver_stages;
 if(typeof claim?.status!=='string'||!claim.status||claim.receiver_status!==claim.status||
  !Number.isInteger(claim.receiver_exit_code)||claim.receiver_exit_code<=0||claim.receiver_ok!==false||
  claim.no_retry!==true||claim.receiver_send_attempted===true||claim.receiver_send_method!=null||
  !Array.isArray(stages))return false;
 const sendStages=/(?:uia_)?send_button_invoke_(?:start|returned)|enter_sent|message_marker_readback_verified|send_attempted/i;
 if(stages.some(stage=>sendStages.test(stage)))return false;
 // Any one complete checkpoint branch proves the receiver failed before its send boundary.
 // New pre-send error names can use this contract without adding a status-specific allow-list.
 const checkpointBranches=[
  ['script_started','trace_root_verified','plans_root_verified'],
  ['expected_generation_found','transcript_success_verified','plan_binding_verified','bound_generation_validated'],
  ['target_selection_readback_complete','target_thread_busy_waiting'],
  ['target_thread_idle_readback_complete','target_thread_and_composer_verified'],
  ['target_thread_and_composer_verified','post_idle_composer_pattern_verified'],
  ['draft_readback_verified']
 ];
 const terminalPreSendStages=new Set(['plans_root_verified','bound_generation_validated',
  'target_thread_busy_waiting','post_idle_composer_pattern_verified','draft_readback_verified',
  ...(claim.status==='DRAFT_READBACK_MISMATCH_NO_SEND'?[
   'draft_written','draft_cleanup_cleared','draft_cleanup_not_exact_draft_preserved',
   'draft_cleanup_clear_readback_failed','draft_cleanup_clear_failed']:[]),
  ...(claim.status==='TARGET_THREAD_OR_MODE_MISMATCH'?['initial_control_tree_read']:[])]);
 if(!terminalPreSendStages.has(stages.at(-1))||
  !checkpointBranches.some(branch=>branch.every(stage=>stages.includes(stage))))return false;
 if(claim.status==='DRAFT_READBACK_MISMATCH_NO_SEND'){
  return claim.receiver_exit_code===4&&
   ['target_thread_and_composer_verified','post_idle_composer_pattern_verified','draft_written']
    .every(stage=>stages.includes(stage))&&
   !stages.includes('draft_readback_verified');
 }
 if(claim.status==='TARGET_THREAD_OR_MODE_MISMATCH'&&stages.at(-1)==='initial_control_tree_read'){
  return ['script_started','trace_root_verified','plans_root_verified','session_binding_verified',
   'expected_generation_found','transcript_success_verified','plan_binding_verified','bound_generation_validated',
   'before_chatgpt_window_lookup','chatgpt_window_found','initial_control_tree_read'].every(stage=>stages.includes(stage))&&
   !stages.some(stage=>/draft_(?:written|readback)|composer_write|submit/i.test(stage));
 } if(claim.status==='COMPOSER_NOT_EMPTY'){
  return ['target_thread_idle_readback_complete','target_thread_and_composer_verified',
   'post_idle_composer_pattern_verified'].every(stage=>stages.includes(stage));
 }
 return true;
}
function controllerReviewedPlanReadyFailure(claim,codexThreadId,reviewTurnId){
 return UUID.test(codexThreadId||'')&&UUID.test(reviewTurnId||'')&&preSendPlanReadyFailure(claim);
}
function controllerReviewedComposerDispositionMatches(claim,receipt){
 return claim?.status!=='COMPOSER_NOT_EMPTY'||
  (receipt?.composer_status==='COMPOSER_NOT_EMPTY'&&receipt.composer_disposition==='PRESERVE_UNINSPECTED');
}
function recordManualPlanReadyAck(m,e,{root=ROOT,workspace=e.workspace,conversationId,generationId,
 codexReviewTurnId=null,controllerConfirmed=false,
 composerDisposition=null,
 now=()=>new Date()}={}){
 assert(e.mode==='Plan','MANUAL_PLAN_ACK_MODE_REQUIRED');
 assert(UUID.test(conversationId||'')&&UUID.test(generationId||''),'MANUAL_PLAN_ACK_EVENT_ID_REQUIRED');
 const normalizedWorkspace=path.resolve(workspace),expectedModel=hookFor(m,'PlanReady',root);
 const binding=bindingForTask(root,m.task_token,normalizedWorkspace);
 assert(binding&&binding.state==='ARMED'&&binding.no_retry===true&&binding.phase==='PlanReady'&&
  binding.task_id===m.task_id&&binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
  binding.expected_model===expectedModel&&path.resolve(binding.expected_workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&
  UUID.test(binding.codex_thread_id||''),'MANUAL_PLAN_ACK_BINDING_MISMATCH');
 const claims=claimRows(root,m.task_token);
 assert(claims.length===1,'MANUAL_PLAN_ACK_CLAIM_NOT_UNIQUE');
 const claim=claims[0];
 const controllerReview=controllerConfirmed===true&&controllerReviewedPlanReadyFailure(claim,
  binding.codex_thread_id,codexReviewTurnId);
 const composerFailure=claim?.status==='COMPOSER_NOT_EMPTY';
 assert(!composerFailure||composerDisposition==='PRESERVE_UNINSPECTED',
  'MANUAL_PLAN_ACK_COMPOSER_DISPOSITION_REQUIRED');
 const eventWorkspaceRoots=claim.event?.workspace_roots;
 const eventWorkspaceMatches=Array.isArray(eventWorkspaceRoots)&&eventWorkspaceRoots.length===1&&
  canonicalWorkspacePath(eventWorkspaceRoots[0])===canonicalWorkspacePath(normalizedWorkspace);
 assert(claim.phase==='PlanReady'&&((claim.status==='SEND_UNCERTAIN_NO_RETRY'&&claim.receiver_exit_code===5)||controllerReview)&&
  claim.receiver_ok===false&&claim.no_retry===true&&claim.task_id===m.task_id&&
  claim.conversation_id===conversationId&&claim.generation_id===generationId&&
  path.resolve(claim.workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&claim.model===expectedModel&&
  claim.event?.hook_event_name==='afterAgentResponse'&&claim.event.model===expectedModel&&eventWorkspaceMatches&&
  claim.event.conversation_id===conversationId&&
  claim.event.generation_id===generationId,'MANUAL_PLAN_ACK_EVENT_MISMATCH');
 const plans=[];
 for(const name of fs.readdirSync(binding.plans_directory).filter(x=>x.endsWith('.plan.md'))){
  const file=path.join(binding.plans_directory,name),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
  const text=fs.readFileSync(file,'utf8');
  if(text.includes(m.task_id)&&text.includes(m.task_token)&&
   text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token)plans.push(file);
 }
 const selectedPlan=selectBoundPlan(plans,{workspace:normalizedWorkspace,conversationId,generationId,token:m.task_token});
 assert(selectedPlan,'MANUAL_PLAN_ACK_ARTIFACT_NOT_UNIQUE');
 plans.splice(0,plans.length,selectedPlan);
 const file=path.join(root,'state','cursor-wake-manual-receipts',m.task_token+'.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const receipt={schema_version:1,task_id:m.task_id,task_token:m.task_token,plan_token:m.plan_token,
  status:'MANUAL_PLAN_READY_ACKNOWLEDGED',no_retry:true,
  source:controllerReview?'CONTROLLER_VERIFIED_CODEX_REVIEW':'CURRENT_CODEX_USER_MESSAGE',
  codex_thread_id:controllerReview?binding.codex_thread_id:null,
  codex_review_turn_id:controllerReview?codexReviewTurnId:null,
  conversation_id:conversationId,generation_id:generationId,workspace:normalizedWorkspace,
  model:expectedModel,plan_file:plans[0],plan_sha256:shaFile(plans[0]),
  ...(composerFailure?{composer_status:'COMPOSER_NOT_EMPTY',composer_disposition:composerDisposition}:{}),
  auto_receiver_status:claim.status,auto_receiver_exit_code:claim.receiver_exit_code,
  acknowledged_at:now().toISOString()};
 let fd;
 try{fd=fs.openSync(file,'wx');fs.writeFileSync(fd,JSON.stringify(receipt,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')throw Error('MANUAL_PLAN_ACK_ALREADY_RECORDED_NO_OVERWRITE');throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {stage:controllerReview?'CONTROLLER_REVIEW_RECEIPT_RECORDED':'MANUAL_PLAN_READY_ACKNOWLEDGED_NO_RETRY',task_token:m.task_token,
  conversation_id:conversationId,generation_id:generationId,receipt_file:file};
}
function recordRecipientWakeReceipt(m,e,{root=ROOT,workspace=e.workspace,phase,conversationId,generationId,
 codexThreadId,turnId,userMessageId,turnStartedAt,payloadVariant,now=()=>new Date()}={}){
 assert(['PlanReady','BuildComplete'].includes(phase),'RECIPIENT_WAKE_PHASE_INVALID');
 for(const [value,code] of [[conversationId,'RECIPIENT_WAKE_CONVERSATION_INVALID'],
   [generationId,'RECIPIENT_WAKE_GENERATION_INVALID'],[codexThreadId,'RECIPIENT_WAKE_THREAD_INVALID'],
   [turnId,'RECIPIENT_WAKE_TURN_INVALID'],[userMessageId,'RECIPIENT_WAKE_MESSAGE_INVALID']])
  assert(UUID.test(value||''),code);
 assert(['GENERATED_NEWLINES','LITERAL_BACKSLASH_LINES'].includes(payloadVariant),
  'RECIPIENT_WAKE_PAYLOAD_VARIANT_INVALID');
 const started=Date.parse(turnStartedAt||'');
 assert(Number.isFinite(started)&&new Date(started).toISOString()===turnStartedAt,
  'RECIPIENT_WAKE_TIMESTAMP_INVALID');
 const normalizedWorkspace=path.resolve(workspace),expectedModel=hookFor(m,phase,root);
 const binding=bindingForTask(root,m.task_token,normalizedWorkspace);
 assert(binding&&binding.state==='ARMED'&&binding.no_retry===true&&binding.phase===phase&&
  binding.task_id===m.task_id&&binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
  binding.expected_model===expectedModel&&path.resolve(binding.expected_workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&
  binding.codex_thread_id===codexThreadId&&UUID.test(binding.codex_thread_id||''),
  'RECIPIENT_WAKE_BINDING_MISMATCH');
 const claims=claimRows(root,m.task_token),matches=claims.filter(x=>x.phase===phase);
 assert(matches.length===1,'RECIPIENT_WAKE_CLAIM_NOT_UNIQUE');
 const claim=matches[0];
 assert(claim.status==='SEND_UNCERTAIN_NO_RETRY'&&claim.receiver_exit_code===5&&claim.receiver_ok===false&&
  claim.no_retry===true&&claim.task_id===m.task_id&&claim.conversation_id===conversationId&&
  claim.generation_id===generationId&&path.resolve(claim.workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&
  claim.model===expectedModel&&claim.event?.hook_event_name==='afterAgentResponse'&&
  claim.event.conversation_id===conversationId&&claim.event.generation_id===generationId&&
  claim.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&claim.receiver_focus_was_changed===false,
  'RECIPIENT_WAKE_EVENT_MISMATCH');
 const claimed=Date.parse(claim.claimed_at||''),completed=Date.parse(claim.completed_at||'');
 assert(Number.isFinite(claimed)&&Number.isFinite(completed)&&started>=claimed&&started<=completed,
  'RECIPIENT_WAKE_TURN_OUTSIDE_SEND_WINDOW');
 const file=path.join(root,'state','cursor-wake-recipient-receipts',m.task_token+'.'+phase+'.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const receipt={schema_version:1,task_id:m.task_id,task_token:m.task_token,plan_token:m.plan_token,
  phase,status:'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',no_retry:true,
  source:'CODEX_APP_READ_THREAD',sender_attribution:'UNKNOWN',payload_variant:payloadVariant,
  conversation_id:conversationId,generation_id:generationId,codex_thread_id:codexThreadId,
  turn_id:turnId,user_message_id:userMessageId,turn_started_at:turnStartedAt,
  workspace:normalizedWorkspace,model:expectedModel,receiver_status:claim.status,
  receiver_exit_code:claim.receiver_exit_code,receiver_send_method:claim.receiver_send_method,
  receiver_focus_was_changed:claim.receiver_focus_was_changed,recorded_at:now().toISOString()};
 let fd;
 try{fd=fs.openSync(file,'wx');fs.writeFileSync(fd,JSON.stringify(receipt,null,2)+'\n','utf8');fs.fsyncSync(fd)}
 catch(error){if(error.code==='EEXIST')throw Error('RECIPIENT_WAKE_RECEIPT_ALREADY_EXISTS_NO_OVERWRITE');throw error}
 finally{if(fd!==undefined)fs.closeSync(fd)}
 return {stage:'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN_NO_RETRY',task_token:m.task_token,
  phase,conversation_id:conversationId,generation_id:generationId,turn_id:turnId,
  user_message_id:userMessageId,receipt_file:file};
}
function recipientReceiptMatches(root,taskToken,phase,claim,binding,workspace,model){
 const receipt=readMaybe(path.join(root,'state','cursor-wake-recipient-receipts',taskToken+'.'+phase+'.json'));
 if(!receipt||claim.status!=='SEND_UNCERTAIN_NO_RETRY'||claim.receiver_exit_code!==5||
  claim.no_retry!==true||claim.receiver_send_method!=='UIA_INVOKE_NO_FOCUS'||
  claim.receiver_focus_was_changed!==false)return null;
 const started=Date.parse(receipt.turn_started_at||''),claimed=Date.parse(claim.claimed_at||''),completed=Date.parse(claim.completed_at||'');
 const valid=receipt.schema_version===1&&receipt.status==='RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN'&&
  receipt.no_retry===true&&receipt.source==='CODEX_APP_READ_THREAD'&&receipt.sender_attribution==='UNKNOWN'&&
  receipt.task_id===claim.task_id&&receipt.task_token===taskToken&&receipt.phase===phase&&
  receipt.conversation_id===claim.conversation_id&&receipt.generation_id===claim.generation_id&&
  receipt.codex_thread_id===binding.codex_thread_id&&UUID.test(receipt.turn_id||'')&&
  UUID.test(receipt.user_message_id||'')&&Number.isFinite(started)&&new Date(started).toISOString()===receipt.turn_started_at&&
  Number.isFinite(claimed)&&Number.isFinite(completed)&&started>=claimed&&started<=completed&&
  receipt.workspace===workspace&&receipt.model===model&&receipt.receiver_exit_code===claim.receiver_exit_code&&
  receipt.receiver_send_method===claim.receiver_send_method&&receipt.receiver_focus_was_changed===false;
 return valid?receipt:null;
}
function verifyWakeHook(workspace,codeRoot=CODE_ROOT,options={}){
 const hooksFile=path.join(workspace,'.cursor','hooks.json');
 let config;
 try{config=JSON.parse(fs.readFileSync(hooksFile,'utf8'))}catch{fail('WAKE_HOOK_CONFIG_UNAVAILABLE')}
 const entries=config?.hooks?.afterAgentResponse;
 const consumer=path.join(codeRoot,'src','watchers','cursor-hook-wake-consumer.js');
 const registeredRoot=registry.workspacePath('multiagent-loop');
 const adapterAt=root=>path.join(root,'src','watchers','cursor-lifecycle-hook.js');
 if(options.isolatedCallback){
  const iso=options.isolatedCallback;
  isolatedHookBinding.assertIsolatedHookDataRoot(iso.dataRoot,{productionRoot:options.productionRoot});
  const isoCommandTarget=x=>{
   if(!Number.isInteger(x?.timeout)||x.timeout<720||typeof x.command!=='string')return null;
   return isolatedHookBinding.parseHookCommand(x.command,workspace)?.targetPath||null;
  };
  const direct=Array.isArray(entries)&&entries.some(x=>isoCommandTarget(x)?.toLowerCase()===adapterAt(codeRoot).toLowerCase());
  const hookRoot=direct?codeRoot:(registeredRoot||codeRoot);
  const hookAdapter=adapterAt(hookRoot);
  isolatedHookBinding.verifyWorkspaceIsolatedHookConfig(workspace,hookAdapter,{
   dataRoot:iso.dataRoot,
   workspace:iso.workspace||workspace,
   taskToken:iso.taskToken,
   registrationSha256:iso.registrationSha256||null
  },{productionRoot:options.productionRoot});
  const receiver=path.join(codeRoot,'tools','probes','codex-uia-event-waker-once.ps1');
  for(const file of [consumer,hookAdapter,receiver]){
   const st=fs.lstatSync(file);
   assert(st.isFile()&&!st.isSymbolicLink(),'WAKE_RECEIVER_UNAVAILABLE');
  }
  const lifecycle=require('../core/registered-hook-runtime.js');
  const commit=cp.execFileSync('git',['-C',codeRoot,'rev-parse','HEAD'],
   {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  const verifyFn=options.verifyPinnedRuntimeFn||lifecycle.verifyPinnedRuntime;
  const verified=options.trustedRepo!==undefined
   ?verifyFn(codeRoot,commit,hookAdapter,options.trustedRepo)
   :verifyFn(codeRoot,commit,hookAdapter);
  assert(verified.consumer===consumer,'HOOK_RUNTIME_CONSUMER_MISMATCH');
  const adapterSha=shaFile(hookAdapter);
  const consumerSha=shaFile(consumer);
  assert(verified.consumer_sha256===consumerSha,'HOOK_RUNTIME_CONSUMER_MISMATCH');
  return {hooks_file:hooksFile,consumer,hook_adapter:hookAdapter,receiver,
   adapter_sha256:adapterSha,consumer_sha256:consumerSha,
   runtime_root:path.resolve(codeRoot),runtime_commit:commit,
   runtime_consumer_sha256:verified.consumer_sha256};
 }
 const commandTarget=x=>{
  if(!Number.isInteger(x?.timeout)||x.timeout<720||typeof x.command!=='string')return null;
  const match=x.command.match(/^(?:node|node\.exe)\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/i);
  return match?path.resolve(workspace,match[1]||match[2]||match[3]):null;
 };
 const direct=Array.isArray(entries)&&entries.some(x=>commandTarget(x)?.toLowerCase()===adapterAt(codeRoot).toLowerCase());
 const hookRoot=direct?codeRoot:(registeredRoot||codeRoot);
 const sameRoot=path.resolve(hookRoot).toLowerCase()===path.resolve(codeRoot).toLowerCase();
 const hookAdapter=adapterAt(hookRoot);
 const registered=Array.isArray(entries)&&entries.some(x=>{
  if(!Number.isInteger(x?.timeout)||x.timeout<720||typeof x.command!=='string')return false;
  const match=x.command.match(/^(?:node|node\.exe)\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/i);
  if(!match)return false;
  const target=path.resolve(workspace,match[1]||match[2]||match[3]);
  return target.toLowerCase()===hookAdapter.toLowerCase();
 });
 assert(registered,'WAKE_HOOK_NOT_REGISTERED');
 for(const name of ['stop','sessionEnd']){
  const terminalEntries=config?.hooks?.[name];
  const terminalRegistered=Array.isArray(terminalEntries)&&terminalEntries.some(x=>{
   if(!Number.isInteger(x?.timeout)||x.timeout<720||typeof x.command!=='string')return false;
   const match=x.command.match(/^(?:node|node\.exe)\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/i);
   if(!match)return false;
   const target=path.resolve(workspace,match[1]||match[2]||match[3]);
   return target.toLowerCase()===hookAdapter.toLowerCase();
  });
  assert(terminalRegistered,'CURSOR_TERMINAL_HOOK_NOT_REGISTERED');
 }
 const receiver=path.join(codeRoot,'tools','probes','codex-uia-event-waker-once.ps1');
 for(const file of [consumer,hookAdapter,receiver]){
  const st=fs.lstatSync(file);
  assert(st.isFile()&&!st.isSymbolicLink(),'WAKE_RECEIVER_UNAVAILABLE');
 }
 let pin={};
 if(!sameRoot){
  const lifecycle=require('../core/registered-hook-runtime.js');
  const commit=cp.execFileSync('git',['-C',codeRoot,'rev-parse','HEAD'],
   {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  const verified=lifecycle.verifyPinnedRuntime(codeRoot,commit,hookAdapter);
  assert(verified.consumer===consumer,'HOOK_RUNTIME_CONSUMER_MISMATCH');
  pin={runtime_root:path.resolve(codeRoot),runtime_commit:commit,
   runtime_consumer_sha256:verified.consumer_sha256};
 }
 return {hooks_file:hooksFile,consumer,hook_adapter:hookAdapter,receiver,...pin};
}
function provenNoSendPhaseClaim(prior,claim,phase){
 if(!['SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND','COMPOSER_NOT_EMPTY'].includes(claim.status))return false;
 const model=phase==='PlanReady'?(prior.plan_expected_model||prior.expected_model):
  (prior.build_expected_model||prior.expected_model);
 const stages=claim.receiver_stages;
 return claim.phase===phase&&claim.task_id===prior.task_id&&claim.task_token===prior.task_token&&
  claim.receiver_status===claim.status&&claim.receiver_exit_code===4&&claim.receiver_ok===false&&
  claim.receiver_send_attempted===false&&claim.receiver_send_method==null&&claim.no_retry===true&&
  UUID.test(claim.generation_id||'')&&claim.event?.hook_event_name==='afterAgentResponse'&&
  claim.event.conversation_id===prior.conversation_id&&claim.event.generation_id===claim.generation_id&&
  claim.event.model===claim.model&&claim.model===model&&
  canonicalWorkspacePath(claim.workspace||'')===canonicalWorkspacePath(prior.expected_workspace||'')&&
  Array.isArray(stages)&&['session_binding_verified','transcript_success_verified','plan_binding_verified',
   'bound_generation_validated','target_thread_and_composer_verified'].every(x=>stages.includes(x))&&
  (claim.status==='COMPOSER_NOT_EMPTY'?
   ['target_thread_idle_readback_complete','post_idle_composer_pattern_verified'].every(x=>stages.includes(x)):
   stages.includes('draft_readback_verified'))&&
  !stages.some(x=>/(?:uia_)?send_button_invoke_(?:start|returned)|enter_sent|message_marker_readback_verified|send_attempted/i.test(x));
}
function provenBuildNoSend(prior,build){
 if(!['SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND','COMPOSER_NOT_EMPTY'].includes(build.status))return false;
 return provenNoSendPhaseClaim(prior,build,'BuildComplete');
}
function reviewedBuildNoSend(root,prior,build,resolvesPriorTaskToken){
 if(!['SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND','COMPOSER_NOT_EMPTY'].includes(build.status))return false;
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_REVIEWED_BUILD_EXACT_TOKEN_REQUIRED');
 assert(provenBuildNoSend(prior,build),'PRIOR_BUILD_NO_SEND_NOT_PROVEN');
 return reviewedBuildCollection(root,prior,build);
}
function buildResultPath(root,token,directory){
 return phasePaths.resultPath(root,directory,token);
}
function reviewedBuildCollection(root,prior,build){
 const token=prior.task_token,collectionFile=buildResultPath(root,token,'collections');
 const collection=readMaybe(collectionFile),state=readMaybe(path.join(root,'state',token+'.json')),
  reviewFile=buildResultPath(root,token,'reviews'),review=readMaybe(reviewFile),
  invocation=readMaybe(path.join(root,'state','cursor-build-invocations',token+'.json'));
 const digest=fs.existsSync(collectionFile)?shaFile(collectionFile):null;
 assert(collection?.task_token===token&&collection.envelope?.task_id===prior.task_id&&
  collection.identity?.conversation_id===prior.conversation_id&&collection.identity.generation_id===build.generation_id&&
  canonicalWorkspacePath(collection.identity.workspace)===canonicalWorkspacePath(prior.expected_workspace)&&
  state?.state==='CONTROLLER_READY'&&state.task_token===token&&state.collection_sha256===digest&&
  state.collection_commit?.status==='COMMITTED'&&state.collection_commit.collection_sha256===digest&&
  state.collection_commit.conversation_id===prior.conversation_id&&
  state.collection_commit.generation_id===build.generation_id&&
  state.collection_commit.transaction_id===collection.collection_commit_transaction_id&&
  review?.task_id===prior.task_id&&review.task_token===token&&review.collection_sha256===digest&&
  path.resolve(review.collection_path||'')===path.resolve(collectionFile)&&
  ['ACCEPTED','NEEDS_FOLLOWUP'].includes(review.decision)&&
  invocation?.status==='BUILD_CLICK_SUBMITTED'&&invocation.no_retry===true&&invocation.task_token===token&&
  invocation.task_id===prior.task_id&&invocation.conversation_id===prior.conversation_id&&
  firstHook.matchesInvocationModel(invocation,build.model,root)&&invocation.plan_sha256===prior.build_plan_sha256,
  'PRIOR_BUILD_REVIEWED_COLLECTION_NOT_PROVEN');
 const memberships=findCanonicalMembership(root,token);
 assert(memberships.length===1,'PRIOR_BUILD_REVIEWED_BATCH_NOT_UNIQUE');
 const {ledger,row}=memberships[0];
 const snapshot=ledger.closure_snapshot?.filter(x=>rowToken(x)===token)||[];
 assert(ledger.status==='CLOSED'&&review.batch_id===ledger.batch_id&&
  ledger.closure_digest===sha(JSON.stringify(ledger.closure_snapshot))&&snapshot.length===1&&
  snapshot[0].task_id===prior.task_id&&snapshot[0].current_collection_sha256===digest&&
  snapshot[0].review_file_sha256===shaFile(reviewFile)&&snapshot[0].review_decision===review.decision&&
  snapshot[0].review_collection_sha256===digest&&snapshot[0].resolution===row.resolution&&
  ((review.decision==='ACCEPTED'&&['ACCEPTED','ACCEPTED_FINAL'].includes(row.resolution))||
   (review.decision==='NEEDS_FOLLOWUP'&&row.resolution==='COMPLETED_WITH_FOLLOWUP')),
  'PRIOR_BUILD_REVIEWED_BATCH_NOT_CLOSED');
 return true;
}
function reviewedBuildL2Evidence(root,prior,collection,review){
 const collectionAt=Date.parse(collection?.response_evidence?.timestamp||collection?.collected_at||''),
  reviewedAt=Date.parse(review?.reviewed_at||'');
 assert(Number.isFinite(collectionAt)&&Number.isFinite(reviewedAt)&&reviewedAt>=collectionAt,
  'PRIOR_BUILD_REVIEW_TIME_INVALID');
 const dir=path.join(root,'dispatcher','messages'),matches=[];
 let names=[];
 try{names=fs.readdirSync(dir).filter(x=>x.endsWith('.json'))}
 catch(error){if(error.code!=='ENOENT')throw error}
 for(const name of names){
  let message;
  try{message=readMaybe(path.join(dir,name))}catch{fail('PRIOR_BUILD_REVIEW_HANDOFF_SCAN_FAILED')}
  if(message?.kind!=='task_handoff'||message.task_id!==prior.task_id||
    message.source?.role!=='dot'||message.source?.id!=='main-controller'||
    message.target?.role!=='sub_controller'||message.target?.id!==prior.codex_thread_id)continue;
  {
   const identity={message_id:message.message_id,kind:message.kind,
    source:{role:message.source?.role,id:message.source?.id},
    target:{role:message.target?.role,id:message.target?.id},project_id:message.project_id||null,
    task_id:message.task_id||null,run_id:message.run_id||null,
    ...(message.reply_to_message_id?{reply_to_message_id:message.reply_to_message_id}:{})};
   assert(message.schema_version===2&&message.identity_bound===true&&
    message.identity_sha256===sha(JSON.stringify(identity))&&typeof message.final_body==='string'&&
    message.final_body_sha256===sha(message.final_body),'PRIOR_BUILD_REVIEW_HANDOFF_IDENTITY_INVALID');
  }
  const ack=message?.handoff_ack,recordedAt=Date.parse(ack?.recorded_at||'');
  if(typeof message.project_id!=='string'||!message.project_id||message.recipient_received!==true||
    message.receipt_levels?.L2_ANCHORED_ACK!==true||!ack||ack.source!=='CODEX_APP_READ_THREAD'||
    ack.source_event_id==null||ack.thread_id!==prior.codex_thread_id||!UUID.test(ack.turn_id||'')||
    ack.message_id!==message.message_id||ack.task_id!==prior.task_id||
    ack.rule_version!=='dispatcher-handoff-v1'||
    ack.ack_text!==`DISPATCHER_ACK message_id=${message.message_id} task_id=${prior.task_id} rule_version=dispatcher-handoff-v1`||
    ack.ack_sha256!==sha(ack.ack_text)||ack.confirmation_basis!=='exact_fixed_ack_observed_in_recipient_turn'||
    !Number.isFinite(recordedAt)||recordedAt<collectionAt||recordedAt>reviewedAt)continue;
  matches.push(message);
 }
 assert(matches.length===1,'PRIOR_BUILD_REVIEW_HANDOFF_L2_NOT_UNIQUE');
 return matches[0];
}
function reviewedBuildSenderUncertain(root,prior,build,resolvesPriorTaskToken){
 if(build.status!=='SEND_UNCERTAIN_NO_RETRY')return false;
 if(resolvesPriorTaskToken!==prior.task_token)return false;
 const recipientReceipt=readMaybe(path.join(root,'state','cursor-wake-recipient-receipts',
  prior.task_token+'.BuildComplete.json'));
 if(recipientReceipt?.status==='RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN')return false;
 assert(build.receiver_status===build.status&&build.receiver_exit_code===5&&build.receiver_ok===false&&
  build.receiver_send_attempted===true&&build.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&
  build.receiver_focus_was_changed!==true&&build.no_retry===true&&build.task_id===prior.task_id&&
  build.task_token===prior.task_token&&UUID.test(build.generation_id||'')&&
  build.event?.hook_event_name==='afterAgentResponse'&&build.event.conversation_id===prior.conversation_id&&
  build.event.generation_id===build.generation_id&&build.event.model===build.model&&
  build.workspace&&canonicalWorkspacePath(build.workspace)===canonicalWorkspacePath(prior.expected_workspace),
  'PRIOR_BUILD_SENDER_UNCERTAIN_IDENTITY_INVALID');
 assert(reviewedBuildCollection(root,prior,build),'PRIOR_BUILD_REVIEWED_COLLECTION_NOT_PROVEN');
 const collection=readMaybe(buildResultPath(root,prior.task_token,'collections')),
  review=readMaybe(buildResultPath(root,prior.task_token,'reviews'));
 assert(review?.decision==='ACCEPTED','PRIOR_BUILD_REVIEW_NOT_ACCEPTED');
 const message=reviewedBuildL2Evidence(root,prior,collection,review);
 return message.message_id;
}
// A Plan-only task can finish with a reviewed correction request without ever
// arming a Build. Its transport failure remains a failure; the committed Plan,
// independent review and closed batch authorize only the explicitly linked
// successor, not a replay or an invented receiver acknowledgement.
function reviewedPlanOnlyFollowup(root,prior,claim,resolvesPriorTaskToken){
 assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_PLAN_REVIEW_EXACT_TOKEN_REQUIRED');
 assert(provenNoSendPhaseClaim(prior,claim,'PlanReady'),'PRIOR_PLAN_NO_SEND_NOT_PROVEN');
 const token=prior.task_token,taskFile=path.join(root,'tasks',token+'.json'),
  collectionFile=path.join(root,'collections',token+'.json'),reviewFile=path.join(root,'reviews',token+'.json');
 const task=readMaybe(taskFile),collection=readMaybe(collectionFile),state=readMaybe(path.join(root,'state',token+'.json')),
  review=readMaybe(reviewFile),digest=fs.existsSync(collectionFile)?shaFile(collectionFile):null;
 const commit=state?.collection_commit,artifact=collection?.plan_artifact,identity=collection?.identity;
 assert(task?.task_token===token&&task.task_id===prior.task_id&&task.mode==='Plan'&&task.mutation==='READ_ONLY'&&
  canonicalWorkspacePath(task.workspace)===canonicalWorkspacePath(prior.expected_workspace)&&
  collection?.task_token===token&&collection.envelope?.task_id===prior.task_id&&collection.envelope.mode==='Plan'&&
  collection.envelope.mutation==='READ_ONLY'&&canonicalWorkspacePath(collection.envelope.workspace)===canonicalWorkspacePath(prior.expected_workspace)&&
  collection.dispatch?.task_token===token&&collection.dispatch.status==='SUBMITTED'&&collection.dispatch.no_retry===true&&
  collection.dispatch.verified_mode==='Plan'&&collection.dispatch.envelope_sha256===shaFile(taskFile)&&
  identity?.conversation_id===prior.conversation_id&&identity.conversation_id===claim.conversation_id&&
  identity.generation_id===claim.generation_id&&canonicalWorkspacePath(identity.workspace)===canonicalWorkspacePath(prior.expected_workspace)&&
  collection.response_evidence?.conversation_id===identity.conversation_id&&
  collection.response_evidence?.generation_id===identity.generation_id&&collection.response_evidence?.model===claim.model&&
  artifact?.mode==='Plan'&&artifact.token_verified===true&&artifact.final_response_empty===true&&
  state?.task_token===token&&state.state==='CONTROLLER_READY'&&state.collection_sha256===digest&&
  commit?.status==='COMMITTED'&&commit.collection_sha256===digest&&commit.transaction_id===collection.collection_commit_transaction_id&&
  commit.task_id===prior.task_id&&commit.task_token===token&&commit.conversation_id===identity.conversation_id&&
  commit.generation_id===identity.generation_id&&commit.batch_id===task.batch_id&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),
  'PRIOR_PLAN_ONLY_COLLECTION_NOT_PROVEN');
 assert(typeof artifact.path==='string'&&path.resolve(path.dirname(artifact.path))===path.resolve(prior.plans_directory)&&
  fs.existsSync(artifact.path)&&fs.lstatSync(artifact.path).isFile()&&!fs.lstatSync(artifact.path).isSymbolicLink()&&
  fs.statSync(artifact.path).size<=200000&&shaFile(artifact.path)===artifact.sha256,'PRIOR_PLAN_ARTIFACT_NOT_PROVEN');
 const plan=fs.readFileSync(artifact.path,'utf8');
 assert(plan.includes(prior.task_id)&&plan.includes(token)&&
  plan.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+prior.plan_token,'PRIOR_PLAN_ARTIFACT_IDENTITY_MISMATCH');
 assert(review?.task_id===prior.task_id&&review.task_token===token&&review.collection_sha256===digest&&
  path.resolve(review.collection_path||'')===path.resolve(collectionFile)&&review.decision==='NEEDS_FOLLOWUP',
  'PRIOR_PLAN_REVIEW_NOT_PROVEN');
 const memberships=findCanonicalMembership(root,token);
 assert(memberships.length===1,'PRIOR_PLAN_BATCH_NOT_UNIQUE');
 const {ledger,row}=memberships[0],snap=ledger.closure_snapshot?.filter(x=>rowToken(x)===token)||[];
 assert(ledger.status==='CLOSED'&&review.batch_id===ledger.batch_id&&task.batch_id===ledger.batch_id&&
  row.task_id===prior.task_id&&row.resolution==='COMPLETED_WITH_FOLLOWUP'&&snap.length===1&&
  ledger.closure_digest===sha(JSON.stringify(ledger.closure_snapshot))&&snap[0].task_id===prior.task_id&&
  snap[0].resolution===row.resolution&&snap[0].current_collection_sha256===digest&&
  snap[0].review_decision===review.decision&&snap[0].review_collection_sha256===digest&&
  snap[0].review_file_sha256===shaFile(reviewFile),'PRIOR_PLAN_BATCH_NOT_CLOSED');
 return 'PLAN_ONLY_REVIEWED_NEEDS_FOLLOWUP_NO_SEND';
}
function previousBindingSettled(root,prior,resolvesPriorTaskToken,successorToken=null){
 const operatorArchive=verifyOperatorArchive(root,prior,resolvesPriorTaskToken);
 if(operatorArchive)return operatorArchive;
 const claims=bindingClaimRows(root,prior);
 if(prior.phase==='PlanReady'&&claims.length===0&&resolvesPriorTaskToken===prior.task_token){
  const closed=require('../core/reviewed-plan-evidence.js').closedPlanFollowup({
   root,token:prior.task_token,expectedWorkspace:prior.expected_workspace,binding:prior,successorToken});
  if(closed)return 'PLAN_ONLY_REVIEWED_NEEDS_FOLLOWUP_NO_CLAIM';
 }
 const preSubmitSettlement=path.join(root,'state','dispatch-failure-settlements',prior.task_token+'.PreSubmit.json');
 if(fs.existsSync(preSubmitSettlement)){
  assert(claims.length===0,'PRIOR_PRE_SUBMIT_FAILURE_EVENT_CLAIM_CONFLICT');
  return verifyPreSubmitFailureSettlement(root,prior,resolvesPriorTaskToken);
 }
 if(prior.phase==='BuildComplete'){
  const settlement=readMaybe(path.join(root,'state','cursor-wake-failure-settlements',prior.task_token+'.BuildComplete.json'));
  if(['REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY','REVIEWED_TERMINAL_BUILD_UNKNOWN_DELIVERY_NO_REPLAY'].includes(settlement?.status) ||
     (claims.length===0&&settlement?.status==='TERMINAL_BUILD_FAILED_MODEL_MISMATCH'))
   return verifyFailedBuildSettlement(root,prior,resolvesPriorTaskToken);
 }
 if(claims.length){
  assert(claims.every(x=>x.no_retry===true&&x.status!=='WAKE_RECEIVER_RUNNING_NO_RETRY'),
   'PRIOR_WAKE_CLAIM_UNSETTLED_NO_RETRY');
  if(prior.phase==='PlanReady'&&claims.length===1&&
     ['COMPOSER_NOT_EMPTY','SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND'].includes(claims[0].status))
   return reviewedPlanOnlyFollowup(root,prior,claims[0],resolvesPriorTaskToken);
  if(prior.phase==='PlanReady'&&prior.codex_wake_receipt_only===true&&claims.length===1&&
     claims[0].phase==='PlanReady'&&claims[0].status==='WAKE_CONFIRMED'){
   assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_PLAN_RECEIPT_REVIEW_REQUIRED');
   const task=readMaybe(path.join(root,'tasks',prior.task_token+'.json'));
   const state=readMaybe(path.join(root,'state',prior.task_token+'.json'));
   assert(task?.task_id===prior.task_id&&task.task_token===prior.task_token&&
    path.resolve(task.workspace||'').toLowerCase()===path.resolve(prior.expected_workspace).toLowerCase(),
    'PRIOR_PLAN_RECEIPT_TASK_MISMATCH');
   assert(state?.state==='DISPATCH_RECEIPT_CONFIRMED'&&state.task_token===prior.task_token,
    'PRIOR_PLAN_RECEIPT_NOT_SETTLED');
   const batch=readBatch(task.batch_id,root);
   const membership=findCanonicalMembership(root,prior.task_token);
   assert(batch?.status==='CLOSED'&&membership.length===1&&membership[0].batch_id===task.batch_id,
    'PRIOR_PLAN_RECEIPT_BATCH_NOT_CLOSED');
   const row=batch.tasks?.find(x=>rowToken(x)===prior.task_token);
   assert(row?.task_id===prior.task_id&&row.resolution==='DISPATCH_RECEIPT_CONFIRMED',
    'PRIOR_PLAN_RECEIPT_BATCH_RESOLUTION_MISMATCH');
   assert(Array.isArray(batch.closure_snapshot)&&batch.closure_digest===sha(JSON.stringify(batch.closure_snapshot)),
    'PRIOR_PLAN_RECEIPT_CLOSURE_DIGEST_INVALID');
   const proof=verifyStoredDispatchReceiptEvidence(root,prior.task_token,state,'DISPATCH_RECEIPT_CONFIRMED');
   const snapshotRow=batch.closure_snapshot.find(x=>rowToken(x)===prior.task_token);
   assert(proof.phase==='PlanReady','PRIOR_PLAN_RECEIPT_PHASE_MISMATCH');
   assert(proof.conversation_id===claims[0].conversation_id&&proof.generation_id===claims[0].generation_id&&
    proof.codex_thread_id===prior.codex_thread_id,'PRIOR_PLAN_RECEIPT_BINDING_MISMATCH');
   assert(snapshotRow?.receipt_evidence?.phase===proof.phase&&
    snapshotRow?.receipt_evidence?.claim_sha256===proof.claim_sha256&&
    snapshotRow?.receipt_evidence?.codex_thread_id===proof.codex_thread_id,
    'PRIOR_PLAN_RECEIPT_CLOSURE_EVIDENCE_MISMATCH');
   return 'PLAN_READY_RECEIPT_SETTLED';
  }
  if(prior.phase==='BuildComplete'){
   const failureSettlement=path.join(root,'state','cursor-wake-failure-settlements',prior.task_token+'.BuildComplete.json');
   if(fs.existsSync(failureSettlement)){
    assert(claims.length===1&&claims[0].phase==='PlanReady','BUILD_FAILURE_EVENT_CLAIMS_CONFLICT');
    return verifyFailedBuildSettlement(root,prior,resolvesPriorTaskToken);
   }
   const planClaims=claims.filter(x=>x.phase==='PlanReady'),buildClaims=claims.filter(x=>x.phase==='BuildComplete');
   assert(planClaims.length===1&&buildClaims.length>=1&&planClaims.length+buildClaims.length===claims.length,
    'PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE');
   const plan=planClaims[0];
   assert(plan.task_id===prior.task_id&&
    canonicalWorkspacePath(plan.workspace||'')===canonicalWorkspacePath(prior.expected_workspace||'')&&
    plan.model===(prior.plan_expected_model||prior.expected_model)&&
    plan.conversation_id===prior.conversation_id&&buildClaims.every(build=>build.task_id===prior.task_id&&
     canonicalWorkspacePath(build.workspace||'')===canonicalWorkspacePath(prior.expected_workspace||'')&&
     build.model===(prior.build_expected_model||prior.expected_model)&&build.conversation_id===plan.conversation_id),
    'PRIOR_WAKE_PHASE_MODEL_OR_SESSION_MISMATCH');
   let build=buildClaims[0];
   if(buildClaims.length>1){
    const collection=readMaybe(buildResultPath(root,prior.task_token,'collections'));
    const generation=collection?.identity?.generation_id;
    assert(UUID.test(generation||''),'PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE');
    const collectedBuilds=buildClaims.filter(claim=>claim.generation_id===generation&&
     claim.event?.generation_id===generation);
    assert(collectedBuilds.length===1,'PRIOR_WAKE_PHASE_CLAIMS_NOT_UNIQUE');
    build=collectedBuilds[0];
    assert(buildClaims.filter(claim=>claim!==build).every(claim=>provenBuildNoSend(prior,claim)),
     'PRIOR_BUILD_EXTRA_CLAIM_NOT_PROVEN_NO_SEND');
   }
   const manualPlan=readMaybe(path.join(root,'state','cursor-wake-manual-receipts',prior.task_token+'.json'));
   const planFile=manualPlan?.plan_file;
   const controllerReviewedRecovery=manualPlan?.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
    manualPlan.codex_thread_id===prior.codex_thread_id&&
    controllerReviewedPlanReadyFailure(plan,manualPlan.codex_thread_id,manualPlan.codex_review_turn_id)&&
    controllerReviewedComposerDispositionMatches(plan,manualPlan)&&
    manualPlan.auto_receiver_status===plan.status&&manualPlan.auto_receiver_exit_code===plan.receiver_exit_code;
   const reviewedPlanIdentityMatches=plan.phase==='PlanReady'&&plan.task_id===prior.task_id&&
    plan.task_token===prior.task_token&&plan.no_retry===true&&UUID.test(plan.conversation_id||'')&&
    UUID.test(plan.generation_id||'')&&path.resolve(plan.workspace||'').toLowerCase()===
     path.resolve(prior.expected_workspace||'').toLowerCase()&&
    plan.model===(prior.plan_expected_model||prior.expected_model)&&
    plan.event?.hook_event_name==='afterAgentResponse'&&plan.event.conversation_id===plan.conversation_id&&
    plan.event.generation_id===plan.generation_id&&plan.event.model===plan.model;
   const manualPlanStatusValid=(plan.status==='SEND_UNCERTAIN_NO_RETRY'&&plan.receiver_exit_code===5)||
    controllerReviewedRecovery;
   const manualPlanValid=manualPlanStatusValid&&manualPlan?.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&
    manualPlan.no_retry===true&&manualPlan.source==='CURRENT_CODEX_USER_MESSAGE'&&
    !controllerReviewedRecovery&&manualPlan.task_id===prior.task_id&&manualPlan.task_token===prior.task_token&&
    manualPlan.conversation_id===plan.conversation_id&&manualPlan.generation_id===plan.generation_id&&
    manualPlan.workspace===prior.expected_workspace&&manualPlan.model===(prior.plan_expected_model||prior.expected_model)&&
    typeof planFile==='string'&&fs.existsSync(planFile)&&shaFile(planFile)===manualPlan.plan_sha256;
   const controllerReviewedPlanValid=controllerReviewedRecovery&&reviewedPlanIdentityMatches&&
    manualPlan?.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&
    manualPlan.no_retry===true&&manualPlan.task_id===prior.task_id&&manualPlan.task_token===prior.task_token&&
    manualPlan.plan_token===prior.plan_token&&manualPlan.conversation_id===plan.conversation_id&&
    manualPlan.generation_id===plan.generation_id&&manualPlan.workspace===prior.expected_workspace&&
    manualPlan.model===(prior.plan_expected_model||prior.expected_model)&&
    typeof planFile==='string'&&planFile===prior.build_plan_file&&manualPlan.plan_sha256===prior.build_plan_sha256&&
    fs.existsSync(planFile)&&shaFile(planFile)===manualPlan.plan_sha256;
   const planRecipientReceipt=recipientReceiptMatches(root,prior.task_token,'PlanReady',plan,prior,
    prior.expected_workspace,prior.plan_expected_model||prior.expected_model);
   let recipientPlanValid=false;
   if(planRecipientReceipt&&planRecipientReceipt.plan_token===prior.plan_token){
    const matchingPlans=[];
    for(const name of fs.readdirSync(prior.plans_directory).filter(x=>x.endsWith('.plan.md'))){
     const file=path.join(prior.plans_directory,name),st=fs.lstatSync(file);
     if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
     const text=fs.readFileSync(file,'utf8');
     if(text.includes(prior.task_id)&&text.includes(prior.task_token)&&
      text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+prior.plan_token)matchingPlans.push(file);
    }
    recipientPlanValid=matchingPlans.length===1;
   }
   const planResolved=(plan.status==='WAKE_CONFIRMED'&&plan.receiver_exit_code===0)||manualPlanValid||
    controllerReviewedPlanValid||recipientPlanValid;
   const receipt=readMaybe(path.join(root,'state','cursor-wake-recipient-receipts',prior.task_token+'.BuildComplete.json'));
   const reviewedNoSend=reviewedBuildNoSend(root,prior,build,resolvesPriorTaskToken);
   const reviewedSenderUncertain=reviewedBuildSenderUncertain(root,prior,build,resolvesPriorTaskToken);
   const buildResolved=reviewedNoSend||(build.status==='WAKE_CONFIRMED'&&build.receiver_exit_code===0)||
    Boolean(reviewedSenderUncertain)||
    (build.status==='SEND_UNCERTAIN_NO_RETRY'&&receipt?.status==='RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN'&&
     receipt.no_retry===true&&receipt.source==='CODEX_APP_READ_THREAD'&&receipt.sender_attribution==='UNKNOWN'&&
     receipt.task_id===prior.task_id&&receipt.task_token===prior.task_token&&receipt.phase==='BuildComplete'&&
     receipt.conversation_id===build.conversation_id&&receipt.generation_id===build.generation_id&&
     receipt.codex_thread_id===prior.codex_thread_id&&receipt.workspace===prior.expected_workspace&&
     receipt.model===(prior.build_expected_model||prior.expected_model)&&receipt.receiver_exit_code===build.receiver_exit_code&&
     receipt.receiver_focus_was_changed===false);
   const reviewedProductSettledWithoutTransportReceipt=reviewedNoSend&&
    provenNoSendPhaseClaim(prior,plan,'PlanReady');
   assert((planResolved&&buildResolved)||reviewedProductSettledWithoutTransportReceipt,
    'PRIOR_BUILD_WAKE_NOT_CONFIRMED');
   if(reviewedProductSettledWithoutTransportReceipt)
    return 'REVIEWED_COLLECTION_SETTLED_TRANSPORT_NO_SEND';
   if(manualPlanValid||controllerReviewedPlanValid||recipientPlanValid||build.status!=='WAKE_CONFIRMED')
    assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_RECIPIENT_RECEIPT_REVIEW_REQUIRED');
   if(reviewedNoSend)return 'BUILD_COLLECTION_REVIEWED_WAKE_NO_SEND';
   if(reviewedSenderUncertain)return 'BUILD_COLLECTION_REVIEWED_SENDER_UNCERTAIN';
   if(controllerReviewedPlanValid)return 'CONTROLLER_REVIEWED_PLAN_READY_BUILD_WAKE_CONFIRMED';
   return manualPlanValid||recipientPlanValid||build.status!=='WAKE_CONFIRMED'?
    'RECIPIENT_TURN_RECONCILED_SENDER_UNCERTAIN':'BUILD_WAKE_CONFIRMED';
  }
  if(prior.phase==='PlanReady'&&claims.length===1&&
     claims[0].status==='TARGET_THREAD_OR_MODE_MISMATCH'){
   return settledPlanWakeMismatch(root,prior,claims[0],resolvesPriorTaskToken);
  }
  const terminalPlanFailure=claims.length===1&&claims[0].phase==='PlanReady'&&
   claims[0].status==='EXPECTED_GENERATION_PLAN_BINDING_MISSING';
  assert(terminalPlanFailure&&prior.phase==='PlanReady',
   'PRIOR_BUILD_WAKE_NOT_CONFIRMED');
  assert(resolvesPriorTaskToken===prior.task_token,'PRIOR_PLAN_FAILURE_REVIEW_REQUIRED');
  const plans=fs.readdirSync(prior.plans_directory).filter(name=>name.endsWith('.plan.md'));
  let validBoundPlan=false;
  for(const name of plans){
   const file=path.join(prior.plans_directory,name),stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>200000)continue;
   const text=fs.readFileSync(file,'utf8');
   if(text.includes(prior.task_token)&&
      text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+prior.plan_token)
    validBoundPlan=true;
  }
  assert(!validBoundPlan,'PRIOR_VALID_PLAN_REQUIRES_REVIEW');
  return 'PLAN_WAKE_FAILURE_REVIEWED_BY_NEXT_TASK';
 }
 for(const relative of [
  path.join('state','dispatch-auto',prior.task_token+'.json'),
  path.join('state','dispatch-auto-runtime',prior.task_token+'.json'),
  path.join('dispatches',prior.task_token+'.json')
 ])assert(!fs.existsSync(path.join(root,relative)),'PRIOR_TASK_OUTCOME_UNKNOWN_NO_RETRY');
 return 'PREVIOUS_BINDING_UNSTARTED';
}
function activeScopeBindings(root,{taskToken=null,workspace=null}={}){
 if(!poolEnabled(root))return [];
 const leases=poolStore.readLeases(root).filter(l=>['RESERVED','ACTIVE'].includes(l.state));
 const matches=leases.filter(l=>(!taskToken||l.task_token===taskToken)&&
  (!workspace||poolContract.normalizeWorkspace(l.workspace_path)===poolContract.normalizeWorkspace(workspace)));
 if(!matches.length)return [];
 const bindings=[];
 for(const lease of matches){
  const b=scopedBinding(root,lease.task_token);
  if(b&&(!workspace||canonicalWorkspacePath(b.expected_workspace)===canonicalWorkspacePath(workspace)))
   bindings.push(b);
 }
 return bindings;
}
function bindingTaskFromScope(requested){
 const leases=poolStore.readLeases(ROOT).filter(l=>['RESERVED','ACTIVE'].includes(l.state)&&
  poolContract.normalizeWorkspace(l.workspace_path)===poolContract.normalizeWorkspace(requested));
 if(leases.length===1)return leases[0].task_token;
 const scoped=fs.readdirSync(path.join(ROOT,'state','cursor-wake-bindings')).filter(x=>x.endsWith('.json'))
  .map(name=>readTaskBinding(ROOT,name.replace(/\.json$/,'')))
  .filter(b=>b&&canonicalWorkspacePath(b.expected_workspace)===canonicalWorkspacePath(requested)&&
   ['ARMED','OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'].includes(b.state));
 if(scoped.length===1)return scoped[0].task_token;
 const active=readActiveBinding(ROOT);
 return active&&canonicalWorkspacePath(active.expected_workspace)===canonicalWorkspacePath(requested)
  ?active.task_token:null;
}
function inspectBindingScope(workspace,{root=ROOT}={}){
 const requested=path.resolve(workspace||'');
 const leases=poolEnabled(root)?poolStore.readLeases(root).filter(l=>['RESERVED','ACTIVE'].includes(l.state)&&
  poolContract.normalizeWorkspace(l.workspace_path)===poolContract.normalizeWorkspace(requested)):[];
 const scoped=leases.length?leases.map(l=>scopedBinding(root,l.task_token)).filter(Boolean):
  activeScopeBindings(root,{workspace:requested});
 const legacy=!poolEnabled(root)?legacyActiveBinding(root,null):null;
 const binding=scoped.length===1?scoped[0]:(scoped.length===0&&legacy?legacy:null);
 const bindingFile=binding?activeBindingFileForTask(root,binding.task_token):activeBindingPath(root);
 if(!binding&&!fs.existsSync(bindingFile))return {stage:'NO_ACTIVE_BINDING',requested_workspace_id:workspaceIdFor(requested),
  binding_present:false,can_replace:false,no_write:true};
 if(!binding||binding.schema_version!==1||binding.no_retry!==true||typeof binding.task_token!=='string')
  return {stage:'BINDING_RECORD_UNREADABLE_NO_RETRY',requested_workspace_id:workspaceIdFor(requested),
   binding_present:true,can_replace:false,no_retry:true,no_write:true};
 const bound=path.resolve(binding.expected_workspace||'');
 const sameWorkspace=bound.toLowerCase()===requested.toLowerCase();
 let priorDisposition='UNKNOWN';
 try{priorDisposition=verifyOperatorArchive(root,binding,binding.task_token)||
  previousBindingSettled(root,binding,undefined)}
 catch(error){priorDisposition=String(error?.message||error).replace(/[^A-Z0-9_]/gi,'_').slice(0,96)||'UNKNOWN';}
 const archived= binding.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&
  priorDisposition==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY';
 return {stage:archived?'ARCHIVED_PRIOR_BINDING_AWAITING_TASK_CONTEXT':sameWorkspace?
   'ACTIVE_BINDING_SAME_WORKSPACE':'ACTIVE_BINDING_OTHER_WORKSPACE_NO_RETRY',
  requested_workspace_id:workspaceIdFor(requested),bound_workspace_id:workspaceIdFor(bound),
  task_id:binding.task_id||null,task_token:binding.task_token,phase:binding.phase||null,
  conversation_bound:UUID.test(binding.conversation_id||''),
  generation_bound:UUID.test(binding.generation_id||binding.build_armed_from_generation||''),no_retry:true,
  active_binding:!archived,prior_disposition:priorDisposition,can_replace:false,
  reason_code:archived?'EXPLICIT_RESOLVES_PRIOR_TASK_TOKEN_REQUIRED':
   sameWorkspace?'INSPECT_ONLY_NO_TASK_CONTEXT':'WAKE_TARGET_WORKSPACE_MISMATCH',no_write:true};
}
function resolveTaskToken(taskId,{root=ROOT}={}){
 assert(typeof taskId==='string'&&TASK_ID.test(taskId),'INVALID_TASK_ID');
 const dir=path.join(root,'tasks');
 let names;
 try{names=fs.readdirSync(dir).filter(name=>name.endsWith('.json')).sort()}
 catch(error){return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:
  String(error.code||'TASK_LEDGER_READ_FAILED').replace(/[^A-Z0-9_]/gi,'_').slice(0,80),no_write:true};}
 if(names.length>5000)return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:'TASK_LEDGER_SCAN_LIMIT',no_write:true};
 const matches=[];
 for(const name of names){
  const file=path.join(dir,name);
  let stat,record;
  try{
   stat=fs.lstatSync(file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)
    return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:'TASK_LEDGER_RECORD_UNSAFE',no_write:true};
   record=readMaybe(file);
  }catch(error){return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:
    String(error.code||'TASK_LEDGER_RECORD_READ_FAILED').replace(/[^A-Z0-9_]/gi,'_').slice(0,80),no_write:true};}
  if(!record||typeof record!=='object'||Array.isArray(record))
   return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:'TASK_LEDGER_RECORD_INVALID',no_write:true};
  if(record.task_id!==taskId)continue;
  if(!TOKEN.test(record.task_token||'')||name!==record.task_token+'.json')
   return {stage:'TASK_LEDGER_UNAVAILABLE',reason_code:'TASK_LEDGER_IDENTITY_INVALID',no_write:true};
  matches.push(record);
 }
 if(matches.length===0)return {stage:'TASK_ID_NOT_REGISTERED',task_id:taskId,no_write:true};
 if(matches.length!==1)return {stage:'TASK_ID_AMBIGUOUS',task_id:taskId,match_count:matches.length,no_write:true};
 return {stage:'REGISTERED_RUNNER_TOKEN',task_id:taskId,task_token:matches[0].task_token,
  workspace_id:workspaceIdFor(matches[0].workspace),run_id:matches[0].run_id||null,no_write:true};
}
function activePredecessorBinding(root,m,e){
 const own=bindingForTask(root,m.task_token,e.workspace);
 if(own)return own;
 if(!poolEnabled(root))return legacyActiveBinding(root,m.resolves_prior_task_token);
 // A settled predecessor has no live lease. Resolve an explicit token only
 // from its own snapshot; settlement and workspace authorization are checked
 // by preparePlanWakeBinding before any new binding is written.
 if(m.resolves_prior_task_token)return readTaskBinding(root,m.resolves_prior_task_token);
 const leases=poolStore.readLeases(root).filter(l=>['RESERVED','ACTIVE'].includes(l.state));
 const candidate=leases.length===1?leases[0]:null;
 if(!candidate||poolContract.normalizeWorkspace(candidate.workspace_path)!==poolContract.normalizeWorkspace(e.workspace))return null;
 if(candidate.task_token===m.task_token)return null;
 return scopedBinding(root,candidate.task_token);
}
function activePoolScopeBinding(root,m,e){
 if(!poolEnabled(root)||m.resolves_prior_task_token)return null;
 const leases=poolStore.readLeases(root).filter(l=>['RESERVED','ACTIVE'].includes(l.state));
 const caller=leases.find(l=>l.task_token===m.task_token&&l.task_id===m.task_id);
 if(!caller)return null;
 const others=leases.filter(l=>l!==caller&&poolContract.normalizeWorkspace(l.workspace_path)!==poolContract.normalizeWorkspace(e.workspace));
 if(others.length)return null;
  const pointer=readCompatibilityPointer(root);
  const priorToken=pointer?.task_token!==m.task_token?pointer?.task_token:null;
  if(!priorToken||poolContract.normalizeWorkspace(pointer.expected_workspace)!==poolContract.normalizeWorkspace(e.workspace))return null;
  return scopedBinding(root,priorToken)||(pointer?.task_token===priorToken?pointer:null);
}
// A pool settlement changes only the binding state and settlement metadata.
// Validate that exact scoped record and resource before presenting its
// pre-settlement identity to the existing terminal-evidence verifier.
function settledPredecessorForVerification(root,prior,m,e){
 assert(poolEnabled(root)&&prior?.state==='SETTLED'&&prior.no_retry===true&&
  prior.phase==='BuildComplete'&&m.resolves_prior_task_token===prior.task_token&&
  canonicalWorkspacePath(prior.expected_workspace)===canonicalWorkspacePath(e.workspace)&&
  prior.codex_thread_id===m.codex_thread_id,'SETTLED_PREDECESSOR_SCOPE_MISMATCH');
 const {resource,lease}=assertPoolLease(root,e,{requireActive:true});
 assert(resource.controller_id===prior.codex_thread_id,'SETTLED_PREDECESSOR_RESOURCE_MISMATCH');
 const snapshot=readMaybe(taskBindingPath(root,prior.task_token));
 const settlement=snapshot?.settlement;
 assert(snapshot?.record_kind==='BINDING_SNAPSHOT'&&JSON.stringify(snapshot.binding)===JSON.stringify(prior)&&
  settlement?.no_retry===true&&settlement.disposition==='REVIEWED_BUILD_ACCEPTED_NO_REPLAY'&&
  prior.settlement_disposition===settlement.disposition&&prior.settled_at===settlement.settled_at&&
  settlement.worker_id===resource.worker_id&&Number.isSafeInteger(settlement.lease_epoch)&&
  /^[A-F0-9]{64}$/.test(settlement.snapshot_sha256||''),'SETTLED_PREDECESSOR_RECORD_INVALID');
 const review=readMaybe(path.join(root,'state','cursor-wake-failure-settlements',prior.task_token+'.BuildComplete.json'));
 assert(review?.review?.decision==='ACCEPTED'&&review.review.codex_thread_id===prior.codex_thread_id,
  'SETTLED_PREDECESSOR_REVIEW_INVALID');
 const lock=poolStore.readWorkspaceLock(root,e.workspace);
 assert(!poolStore.readLeases(root).some(l=>l.task_token===prior.task_token||
  (poolContract.normalizeWorkspace(l.workspace_path)===poolContract.normalizeWorkspace(e.workspace)&&
   l.task_token!==m.task_token))&&(!lock||(lock.task_token===m.task_token&&
    lock.worker_id===resource.worker_id&&lock.lease_epoch===lease.lease_epoch)),
  'SETTLED_PREDECESSOR_RESOURCE_BUSY');
 // This is a verifier input only. No stored binding is changed. The caller
 // must still verify the original terminal evidence through previousBindingSettled.
 return {...prior,state:'ARMED'};
}
function preparePlanWakeBinding(m,e,{root=ROOT,workspace=e.workspace,codeRoot=CODE_ROOT,now=()=>new Date(),
 workspaceIdForFn=workspaceIdFor,cursorPlansDirectory=path.join(os.homedir(),'.cursor','plans'),
 trustedRepo=undefined,verifyPinnedRuntimeFn=undefined,productionRoot=undefined,
 observeTargetFn=observePoolTargetIdentity}={}){
 assert(e.mode==='Plan','WAKE_BINDING_PLAN_MODE_REQUIRED');
 assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 const isIsolatedDeputy=m.isolated_deputy_dispatch!==undefined;
 const isNativeCodex=m.isolated_codex_callback!==undefined;
 const isIsolatedCallback=isIsolatedDeputy||isNativeCodex;
 const hasCodexThreadId=m.codex_thread_id!==undefined;
 const hasCodexThreadTitle=m.codex_thread_title!==undefined;
 assert(hasCodexThreadId===hasCodexThreadTitle&&(!hasCodexThreadId||
  (UUID.test(m.codex_thread_id)&&typeof m.codex_thread_title==='string'&&
   m.codex_thread_title.trim().length>0&&m.codex_thread_title.length<=180)),
  'INVALID_CODEX_WAKE_TARGET_OVERRIDE');
 if(isIsolatedDeputy){
  assert(poolEnabled(root),'ISOLATED_HOOK_POOL_REQUIRED_NO_SEND');
  assert(hasCodexThreadId,'AGY_CONTROLLER_REQUIRES_ORIGINAL_CODEX_TARGET');
  isolatedHookBinding.assertIsolatedHookDataRoot(root,{productionRoot});
 }
 const wakeDisposition=codexWakeDisposition(m,hasCodexThreadId);
 const normalizedWorkspace=path.resolve(workspace);
 const existingHook=isNativeCodex?null:verifyWakeHook(normalizedWorkspace,codeRoot,isIsolatedDeputy?{
  isolatedCallback:{dataRoot:root,workspace:normalizedWorkspace,taskToken:m.task_token},
  trustedRepo,verifyPinnedRuntimeFn,productionRoot
 }:{});
 const bindingFile=activeBindingFileForTask(root,m.task_token);
  const prior=activePredecessorBinding(root,m,e)||activePoolScopeBinding(root,m,e);
 const fresh=!prior&&poolEnabled(root)&&hasCodexThreadId&&!m.resolves_prior_task_token;
 if(!prior&&poolEnabled(root))assertPoolLease(root,e,{requireActive:true});
 if(fresh){
  const resource=selectPoolResource(root,e);
  assert(resource,'FRESH_REGISTERED_RESOURCE_REQUIRED');
  observeTargetFn(root,e,resource,{requireFresh:true});
  assert(!readTaskBinding(root,m.task_token)&&
   !fs.existsSync(path.join(root,'state','dispatch-auto',m.task_token+'.json'))&&
   !fs.existsSync(path.join(root,'dispatches',m.task_token+'.json')),'FRESH_TASK_ALREADY_USED_NO_RETRY');
 }
 assert(fresh||(prior&&prior.schema_version===1&&
  ['ARMED','OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY','SETTLED'].includes(prior.state)&&prior.no_retry===true&&
  ['BuildComplete','PlanReady'].includes(prior.phase)&&
  (prior.conversation_id==null||UUID.test(prior.conversation_id))&&
  UUID.test(prior.codex_thread_id||'')&&typeof prior.codex_thread_title==='string'&&
  prior.codex_thread_title.trim()&&typeof prior.plans_directory==='string'&&prior.plans_directory.trim()),
  'WAKE_TARGET_BINDING_UNAVAILABLE');
 if(!fresh)assert(typeof prior.expected_workspace==='string'&&prior.expected_workspace.trim(),
  'WAKE_TARGET_WORKSPACE_MISMATCH');
 const previousWorkspace=fresh?normalizedWorkspace:path.resolve(prior.expected_workspace);
 const crossWorkspace=previousWorkspace.toLowerCase()!==normalizedWorkspace.toLowerCase();
 let plansDirectory=fresh?path.resolve(cursorPlansDirectory):prior.plans_directory;
 if(fresh){
  const planStat=fs.lstatSync(plansDirectory);
  assert(planStat.isDirectory()&&!planStat.isSymbolicLink(),'FRESH_PLAN_DIRECTORY_UNVERIFIED');
 }
 if(crossWorkspace){
  assert(typeof workspaceIdForFn(normalizedWorkspace)==='string','WAKE_TARGET_WORKSPACE_NOT_REGISTERED');
  assert(hasCodexThreadId,'CROSS_WORKSPACE_CODEX_TARGET_REQUIRED');
  const expectedPlans=path.resolve(cursorPlansDirectory),priorPlans=path.resolve(prior.plans_directory);
  assert(priorPlans.toLowerCase()===expectedPlans.toLowerCase(),'CROSS_WORKSPACE_PLAN_DIRECTORY_UNVERIFIED');
  const planStat=fs.lstatSync(expectedPlans);
  assert(planStat.isDirectory()&&!planStat.isSymbolicLink(),'CROSS_WORKSPACE_PLAN_DIRECTORY_UNVERIFIED');
  plansDirectory=expectedPlans;
 }
 const verificationPrior=prior?.state==='SETTLED'?settledPredecessorForVerification(root,prior,m,e):prior;
 const priorDisposition=fresh?'FRESH_REGISTERED_WINDOW_NO_PREDECESSOR':
  previousBindingSettled(root,verificationPrior,m.resolves_prior_task_token,m.task_token);
 if(prior?.state==='SETTLED')assert(priorDisposition==='REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED',
  'SETTLED_PREDECESSOR_PROOF_INVALID');
 assert(claimRows(root,m.task_token).length===0,'WAKE_TASK_ALREADY_CLAIMED_NO_RETRY');
 const expectedModel=hookFor(m,'PlanReady',root,true);
 if(isNativeCodex){
  assert(fresh&&poolEnabled(root)&&hasCodexThreadId&&(e.executor||'cursor')==='cursor'&&
   e.controller_identity?.client_kind==='codex'&&e.controller_identity.session_id===m.codex_thread_id&&
   controllerIdentityEqual(e.controller_identity,e.origin_controller),'CODEX_NATIVE_CALLBACK_IDENTITY_INVALID_NO_SEND');
  isolatedHookBinding.assertIsolatedHookDataRoot(root,{productionRoot});
  const query=poolQuery(e,m);
  const lease=assertPoolLease(root,query,{requireActive:true}).lease;
  const resource=selectPoolResource(root,query);
  assert(resource&&resource.worker_id===m.worker_id&&lease.controller_id===m.codex_thread_id,
   'CODEX_NATIVE_CALLBACK_LEASE_INVALID_NO_SEND');
  observeTargetFn(root,query,resource,{requireFresh:true});
  const lifecycle=require('../core/registered-hook-runtime.js');
  const commit=cp.execFileSync('git',['-C',codeRoot,'rev-parse','HEAD'],
   {encoding:'utf8',windowsHide:true,timeout:10000}).trim();
  const adapter=path.join(codeRoot,'src','watchers','cursor-lifecycle-hook.js');
  const verify=verifyPinnedRuntimeFn||lifecycle.verifyPinnedRuntime;
  const verified=trustedRepo!==undefined?verify(codeRoot,commit,adapter,trustedRepo):verify(codeRoot,commit,adapter);
  const manifest=path.join(root,'dispatch-plans',m.task_token+'.json');
  const registration={schema_version:1,mode:'ISOLATED_CALLBACK',state:'REGISTERED',no_retry:true,
   data_root:path.resolve(root),workspace:normalizedWorkspace,task_id:m.task_id,task_token:m.task_token,
   plan_token:m.plan_token,codex_thread_id:m.codex_thread_id,controller_identity:e.controller_identity,
   origin_controller:e.origin_controller,codex_native_callback:{schema_version:1,mode:'CODEX_NATIVE_CURSOR',
    manifest_sha256:shaFile(manifest),previous_hooks_sha256:m.isolated_codex_callback.previous_hooks_sha256},
   worker_id:lease.worker_id,controller_id:lease.controller_id,identity_sha256:lease.identity_sha256,
   lease_epoch:lease.lease_epoch,...Object.fromEntries(['browser_key','target_key','window_id','cdp_page_id']
    .filter(k=>lease[k]).map(k=>[k,lease[k]])),
   hook_adapter:adapter,adapter_sha256:verified.adapter_sha256,
   hooks_file:path.join(normalizedWorkspace,'.cursor','hooks.json'),consumer:verified.consumer,
   consumer_sha256:verified.consumer_sha256,runtime_root:path.resolve(codeRoot),runtime_commit:commit,
   runtime_consumer_sha256:verified.consumer_sha256,registered_at:now().toISOString()};
  isolatedHookBinding.provisionIsolatedHookBinding({confirm:'PROVISION_ISOLATED_HOOK_BINDING',
   dataRoot:root,workspace:normalizedWorkspace,registration,productionRoot,trustedRepo,
   verifyPinnedRuntimeFn:verify,now});
 }
 const hook=existingHook||verifyWakeHook(normalizedWorkspace,codeRoot,isIsolatedCallback?{
  isolatedCallback:{dataRoot:root,workspace:normalizedWorkspace,taskToken:m.task_token},
  trustedRepo,verifyPinnedRuntimeFn,productionRoot
 }:{});
 const derivedBase=m.build_scope_policy?derivedScope.saveBase(root,m.task_token,normalizedWorkspace):null;
 const codexThreadId=hasCodexThreadId?m.codex_thread_id:prior.codex_thread_id;
 const codexThreadTitle=hasCodexThreadTitle?m.codex_thread_title:prior.codex_thread_title;
 const next={schema_version:1,state:'ARMED',no_retry:true,task_id:m.task_id,
  task_token:m.task_token,plan_token:m.plan_token,phase:'PlanReady',
  expected_workspace:normalizedWorkspace,expected_model:expectedModel,
  ...(derivedBase?{derived_scope_base:derivedBase}:{}),
  plan_expected_model:expectedModel,build_expected_model:knownHookModelId(buildProfile(m)),
  ...(expectedModel===firstHook.PENDING?{first_hook_pending:true,
   first_hook_profile_sha256:firstHook.profileHash(planProfile(m))}:{}),
  ...(!knownHookModelId(buildProfile(m))?{build_hook_pending:true,
   build_model_profile_sha256:modelProfileDigest(buildProfile(m))}:{}),
  codex_thread_id:codexThreadId,codex_thread_title:codexThreadTitle,
  ...(e.controller_identity?{controller_identity:e.controller_identity}:{}),
  ...(e.origin_controller?{origin_controller:e.origin_controller}:{}),
  codex_wake_disposition:wakeDisposition.value,
  codex_wake_disposition_source:wakeDisposition.source,
  codex_wake_receipt_only:wakeDisposition.value==='RECEIPT_ONLY_PROBE',
  plans_directory:plansDirectory,conversation_id:null,
  task_started_utc:now().toISOString(),preflight:{
   hook_config:hook.hooks_file,consumer:hook.consumer,receiver:hook.receiver,
   ...(hook.runtime_root?{runtime_root:hook.runtime_root,runtime_commit:hook.runtime_commit,
    runtime_consumer_sha256:hook.runtime_consumer_sha256}:{}),
   prior_task_id:prior?.task_id||null,prior_disposition:priorDisposition,
   codex_wake_target_source:hasCodexThreadId?'MANIFEST_OVERRIDE':'INHERITED_BINDING',
   prior_task_resolution_token:m.resolves_prior_task_token||null
  }};
 // The caller owns the slot during binding preparation. Never acquire it twice.
 const leaseInfo=poolEnabled(root)?assertPoolLease(root,e,{requireActive:true}):null;
 if(isNativeCodex){
  const existing=isolatedHookBinding.readIsolatedHookRegistration(root,m.task_token,{productionRoot});
  next.isolated_callback_registration_sha256=existing.registration.registration_sha256;
  next.preflight.consumer_sha256=hook.consumer_sha256;
  next.preflight.isolated_callback_registration_file=existing.file;
  next.preflight.isolated_callback_registration_sha256=existing.registration.registration_sha256;
 }
 if(isIsolatedDeputy){
  const isoReg=isolatedHookBinding.writeIsolatedHookRegistration(root,{
   schema_version:1,
   mode:'ISOLATED_CALLBACK',
   state:'REGISTERED',
   no_retry:true,
   data_root:path.resolve(root),
   workspace:normalizedWorkspace,
   task_id:m.task_id,
   task_token:m.task_token,
   plan_token:m.plan_token,
   codex_thread_id:codexThreadId,
   controller_identity:e.controller_identity,
   origin_controller:e.origin_controller,
   isolated_deputy_dispatch:{
    ...m.isolated_deputy_dispatch,
    production_handover_committed:false
   },
   worker_id:leaseInfo.lease.worker_id,
   controller_id:leaseInfo.lease.controller_id,
   identity_sha256:leaseInfo.lease.identity_sha256,
   lease_epoch:leaseInfo.lease.lease_epoch,
   ...(leaseInfo.lease.browser_key?{browser_key:leaseInfo.lease.browser_key}:{}),
   ...(leaseInfo.lease.target_key?{target_key:leaseInfo.lease.target_key}:{}),
   ...(leaseInfo.lease.window_id?{window_id:leaseInfo.lease.window_id}:{}),
   ...(leaseInfo.lease.cdp_page_id?{cdp_page_id:leaseInfo.lease.cdp_page_id}:{}),
   hook_adapter:hook.hook_adapter,
   adapter_sha256:hook.adapter_sha256,
   hooks_file:hook.hooks_file,
   consumer:hook.consumer,
   consumer_sha256:hook.consumer_sha256,
   runtime_root:hook.runtime_root,
   runtime_commit:hook.runtime_commit,
   runtime_consumer_sha256:hook.runtime_consumer_sha256,
   registered_at:now().toISOString()
  },{productionRoot});
  next.isolated_callback_registration_sha256=isoReg.registration_sha256;
  next.preflight.consumer_sha256=hook.consumer_sha256;
  next.preflight.isolated_callback_registration_file=isoReg.file;
  next.preflight.isolated_callback_registration_sha256=isoReg.registration_sha256;
 }
 fs.mkdirSync(path.dirname(bindingFile),{recursive:true});
 if(prior&&prior.state!=='SETTLED'&&['TERMINAL_BUILD_FAILURE_MODEL_MISMATCH_SETTLED','REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_SETTLED','PRE_SUBMIT_DISPATCH_FAILURE_SETTLED_NO_REPLAY']
    .includes(priorDisposition))archiveSettledBinding(root,prior);
 writeBindingForTask(root,next,{expectedSha:fresh?bindingDigest(null):bindingRotationTargetSha(root,prior,m.task_token)});
 return {binding_file:bindingFile,conversation_binding:'TASK_MARKED_EVENT_REQUIRED',
  expected_model:expectedModel,listener_verified:true,previous_task_disposition:priorDisposition,
  ...(isIsolatedCallback?{
   isolated_callback_registration_file:next.preflight.isolated_callback_registration_file,
   isolated_callback_registration_sha256:next.isolated_callback_registration_sha256
  }:{})};
}
function derivedPlanEvidence(root,m,e,binding){
 const manual=readMaybe(path.join(root,'state','cursor-wake-manual-receipts',m.task_token+'.json'));
 const dotClaims=claimRows(root,m.task_token); const dotAccepted=acceptedPlanWithoutWake(root,m,e,binding,dotClaims,hookFor(m,'PlanReady',root)); const conversation=binding?.conversation_id||manual?.conversation_id||dotAccepted?.conversation_id;
 assert(m.build_scope_policy&&e.derived_build_scope&&binding?.state==='ARMED'&&binding.no_retry===true&&
  ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.task_id===m.task_id&&
  binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
  UUID.test(conversation||'')&&UUID.test(binding.codex_thread_id||'')&&
  canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(e.workspace),
  'DERIVED_SCOPE_BINDING_INVALID');
 const allClaims=claimRows(root,m.task_token);
 const model=hookFor(m,'PlanReady',root);
 const accepted=acceptedPlanWithoutWake(root,m,e,binding,allClaims,model);
 const claims=(accepted?[]:selectPlanReadyClaims(allClaims,binding).claims).filter(c=>c.phase==='PlanReady');
 assert(claims.length===1||accepted,'DERIVED_SCOPE_PLAN_CLAIM_NOT_UNIQUE');
 const claim=accepted||claims[0];
 if(!accepted){
 assert(claim.task_id===m.task_id&&claim.task_token===m.task_token&&claim.no_retry===true&&
  claim.conversation_id===conversation&&UUID.test(claim.generation_id||'')&&claim.model===model&&
  canonicalWorkspacePath(claim.workspace)===canonicalWorkspacePath(e.workspace)&&
  claim.event?.hook_event_name==='afterAgentResponse'&&claim.event.conversation_id===claim.conversation_id&&
  claim.event.generation_id===claim.generation_id&&claim.event.model===model&&
  Array.isArray(claim.event.workspace_roots)&&claim.event.workspace_roots.length===1&&
  canonicalWorkspacePath(claim.event.workspace_roots[0])===canonicalWorkspacePath(e.workspace),
  'DERIVED_SCOPE_PLAN_CLAIM_MISMATCH');
 }
 const automatic=claim.status==='WAKE_CONFIRMED'&&claim.receiver_exit_code===0&&
  claim.receiver_status==='UIA_WAKE_CONFIRMED'&&claim.receiver_ok===true&&claim.receiver_send_attempted===true&&
  claim.receiver_send_method==='UIA_INVOKE_NO_FOCUS'&&Array.isArray(claim.receiver_stages)&&
  ['uia_send_button_invoke_start','uia_send_button_invoke_returned','message_marker_readback_verified']
   .every(stage=>claim.receiver_stages.includes(stage));
 const reviewed=manual?.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&manual.no_retry===true&&
  manual.task_id===m.task_id&&manual.task_token===m.task_token&&manual.conversation_id===claim.conversation_id&&
  manual.generation_id===claim.generation_id&&manual.codex_thread_id===binding.codex_thread_id&&
  manual.workspace===path.resolve(e.workspace)&&manual.model===model&&
  (((claim.status==='SEND_UNCERTAIN_NO_RETRY'&&claim.receiver_exit_code===5)&&manual.source==='CURRENT_CODEX_USER_MESSAGE')||
   (manual.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
    controllerReviewedPlanReadyFailure(claim,manual.codex_thread_id,manual.codex_review_turn_id)&&
    controllerReviewedComposerDispositionMatches(claim,manual)&&manual.auto_receiver_status===claim.status&&
    manual.auto_receiver_exit_code===claim.receiver_exit_code));
 const recipient=recipientReceiptMatches(root,m.task_token,'PlanReady',claim,binding,path.resolve(e.workspace),model);
 assert((binding.conversation_id||reviewed||accepted)&&(accepted||automatic||reviewed||recipient),'DERIVED_SCOPE_PLAN_HANDOFF_UNCONFIRMED');
 const candidates=fs.readdirSync(binding.plans_directory).filter(n=>n.endsWith('.plan.md')).flatMap(n=>{
  const file=path.join(binding.plans_directory,n),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>200000)return [];
  const body=fs.readFileSync(file,'utf8');
  return body.includes(m.task_id)&&body.includes(m.task_token)&&
   body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token?[file]:[];
 });
 const planFile=accepted?candidates.find(f=>path.resolve(f)===path.resolve(accepted.plan_file)):candidates.length===1?candidates[0]:null;
 assert(planFile,'TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE');
 const planSha=shaFile(planFile);
 if(accepted)assert(planSha===accepted.plan_sha256,'REVIEWED_PLAN_ARTIFACT_CHANGED');
 if(reviewed)assert(manual.plan_file===planFile&&manual.plan_sha256===planSha,'MANUAL_PLAN_ACK_ARTIFACT_CHANGED_NO_RETRY');
 return {conversation:claim.conversation_id,generation:claim.generation_id,planFile,planSha};
}
function freezeBuildScope(m,e,reviewSha,{root=ROOT,bootstrapHead=null}={}){
 return runtimeQuiescence.withAdmission(root,'controller-dispatch-task:freeze-build-scope',()=>{
  const binding=bindingForTask(root,m.task_token,e.workspace);
  assert(binding?.phase==='PlanReady','DERIVED_SCOPE_FREEZE_PHASE_INVALID');
  if(e.executor==='agy-cli'){
   assert(!fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json')),
    'DERIVED_SCOPE_BUILD_ALREADY_CLAIMED');
   const journal=readEffectiveAgyPlan(root,m.task_token,m);
   assert(journal?.status==='COMPLETED'&&journal.submission_state==='SUBMITTED'&&
    agyContract.isValidUuid(journal.conversation_id)&&agyContract.isValidLocalInvocationId(journal.local_invocation_id)&&
    journal.plan_file&&fs.existsSync(journal.plan_file)&&shaFile(journal.plan_file)===journal.plan_sha256,
    'AGY_PLAN_EVIDENCE_NOT_PROVEN');
   const expected={conversation:journal.conversation_id,generation:journal.provider_generation_id??null,
    planFile:journal.plan_file,planSha:journal.plan_sha256};
   const envelope=path.join(root,'envelopes',m.task_token+'.json');
   const dispatch=readMaybe(path.join(root,'dispatches',m.task_token+'.json'));
   assert(fs.existsSync(envelope)&&dispatch?.status==='SUBMITTED'&&dispatch.task_id===m.task_id&&
    dispatch.envelope_sha256===shaFile(envelope)&&sha(JSON.stringify(e,null,2)+'\n')===shaFile(envelope),
    'DERIVED_SCOPE_DISPATCH_MISMATCH');
   return derivedScope.freeze(root,binding,m.build_scope_policy,expected,reviewSha,bootstrapHead);
  }
  assert(!fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json')),
   'DERIVED_SCOPE_BUILD_ALREADY_CLAIMED');
  const expected=derivedPlanEvidence(root,m,e,binding);
  const envelope=path.join(root,'envelopes',m.task_token+'.json');
  const dispatch=readMaybe(path.join(root,'dispatches',m.task_token+'.json'));
  assert(fs.existsSync(envelope)&&dispatch?.status==='SUBMITTED'&&dispatch.task_id===m.task_id&&
   dispatch.envelope_sha256===shaFile(envelope)&&sha(JSON.stringify(e,null,2)+'\n')===shaFile(envelope),
   'DERIVED_SCOPE_DISPATCH_MISMATCH');
  return derivedScope.freeze(root,binding,m.build_scope_policy,expected,reviewSha,bootstrapHead);
 });
}
function frozenBuildProfile(root,m,e,binding,expected,{checkBase=true}={}){
 if(!m.build_scope_policy)return null;
 const frozen=derivedScope.verifyFrozen(root,m.task_token,binding,m.build_scope_policy,expected);
 if(checkBase){
  const base=derivedScope.readBase(root,m.task_token,binding);
  const driverHead=derivedScope.readDriverBootstrap(root,m.task_token,
   derivedScope.readFrozen(root,m.task_token),e.workspace);
  const baseOpts=inheritedBaseOptions(e);
  if(driverHead){
   derivedScope.verifyBase(e.workspace,{...base,head:frozen.execution_base_head},frozen.proposal.files,driverHead,baseOpts);
  }else derivedScope.verifyBase(e.workspace,base,frozen.proposal.files,frozen.reviewed_bootstrap_head||null,baseOpts);
 }
 return {mutation:'ALLOW',write_scope:frozen.proposal.files.map(x=>x.path),
  frozen_sha256:shaFile(derivedScope.frozenPath(root,m.task_token))};
}
function resolveBuildToolbarModel(root,m,e,binding,{driverFactory=opts=>new PrimaryCursorCDPDriver(opts)}={}){
 const profile=buildProfile(m),expectedToolbar=require('../core/cursor-model-profile.js').label(profile);
 const known=knownHookModelId(profile),approved=firstHook.approvedModel(root,profile);
 const expectedModel=approved||known||(firstHookEnabled(m,'BuildComplete')?firstHook.PENDING:null);
 if(expectedModel)return {expectedModel,expectedToolbar,modelProfileSha256:firstHook.profileHash(profile)};
 if(!driverFactory)return {expectedModel:null,expectedToolbar,modelProfileSha256:firstHook.profileHash(profile)};
 // The reviewed driver reads the actual Plan Build toolbar label before any click.
 // A first-use model may be genuinely new: verify its profile and fingerprint
 // instead of guessing an unsupported hook ID or bypassing the model check.
 return null;
}
function buildExpectedModel(m,root,binding,targetCheck){
 const profile=buildProfile(m),approved=firstHook.approvedModel(root,profile);
 if(approved)return approved;
 if(binding.expected_model&&binding.expected_model!==firstHook.PENDING)return binding.expected_model;
 // A visible label is not a native Hook ID. Keep first-use pending until the
 // existing Hook capture and independent review verify the actual response.
 const label=require('../core/cursor-model-profile.js').label(profile);
 return targetCheck?.build_model===label&&binding.first_hook_pending===true?firstHook.PENDING:null;
}
function readBuildGenerationEvidence(driver,result,{conversationId,planGenerationId,intentAt,traceRoot}={}){
 const fromResult=result?.generation_started===true?result:null;
 if(fromResult)return fromResult;
 if(typeof driver?.readBuildGenerationMarker==='function')
  return driver.readBuildGenerationMarker({conversationId,planGenerationId,intentAt},{traceRoot:!!traceRoot});
 if(typeof driver?.readBuildGenerationEvidence==='function')
  return driver.readBuildGenerationEvidence({conversationId,planGenerationId,intentAt},{traceRoot:!!traceRoot});
 if(typeof driver?.getPage!=='function')return null;
 return driver.getPage().then(page=>page.evaluate(()=>{
  const stop=document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]');
  const busy=!!stop||!!document.querySelector('[aria-label="Generating"],[data-generating="true"]');
  const now=new Date().toISOString();
  return busy?{generation_started:true,generation_id:null,conversation_id:null,
   observed_at:now,source:'CURSOR_DOM_GENERATION_CONTROL',signal:'STOP_GENERATING_CONTROL'}:null;
 }).catch(()=>null));
}
function recordBuildRefusal({root,m,e,binding,claim,planFile,planSha256,targetCheck=null,
 reasonCode,attempt='PRE_CLICK',now=()=>new Date()}={}){
 const dir=path.join(root,'state','cursor-build-refusals');
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,m.task_token+'.json');
 if(fs.existsSync(file))return {recorded:false,duplicate:true,file};
 const record={schema_version:1,record_kind:'PRE_CLICK_REFUSAL',task_id:m.task_id,
  task_token:m.task_token,plan_token:m.plan_token,status:String(reasonCode).slice(0,160),
  no_retry:true,attempt,conversation_id:claim?.conversation_id||binding?.conversation_id||null,
  plan_generation_id:claim?.generation_id||binding?.build_armed_from_generation||null,
  workspace:path.resolve(e.workspace),plan_file:planFile,plan_sha256:planSha256,
  build_control_hit_evidence:targetCheck?.hit_evidence||null,
  build_model:targetCheck?.build_model||null,
  observed_at:now().toISOString()};
 try{const fd=fs.openSync(file,'wx');
  try{fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)};
  return {recorded:true,duplicate:false,file};
 }catch(error){if(error.code==='EEXIST')return {recorded:false,duplicate:true,file};throw error}
}
function preClickMenuRecoveryEvidence(root,m,e){
 const refusalFile=path.join(root,'state','cursor-build-refusals',m.task_token+'.json');
 const refusal=readMaybe(refusalFile),binding=bindingForTask(root,m.task_token);
 assert(refusal?.record_kind==='PRE_CLICK_REFUSAL'&&refusal.attempt==='PRE_CLICK'&&refusal.no_retry===true&&
  typeof refusal.status==='string'&&refusal.status.startsWith('BUILD_MODEL_MENU_NOT_BUILD:')&&
  refusal.status.includes('"menu_open":true')&&
  refusal.task_id===m.task_id&&refusal.task_token===m.task_token&&refusal.plan_token===m.plan_token&&
  canonicalWorkspacePath(refusal.workspace)===canonicalWorkspacePath(e.workspace)&&
  binding?.state==='ARMED'&&binding.phase==='BuildComplete'&&binding.no_retry===true&&
  binding.task_id===m.task_id&&binding.conversation_id===refusal.conversation_id&&
  binding.build_armed_from_generation===refusal.plan_generation_id&&
  binding.build_plan_sha256===refusal.plan_sha256&&binding.build_plan_file===refusal.plan_file&&
  shaFile(refusal.plan_file)===refusal.plan_sha256&&
  claimRows(root,m.task_token).every(c=>c.phase==='PlanReady'&&c.task_id===m.task_id)&&
  !fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json')),
  'PRE_CLICK_MENU_RECOVERY_NOT_PROVEN_NO_RETRY');
 return {refusal_sha256:shaFile(refusalFile),plan_sha256:refusal.plan_sha256,
  conversation_id:refusal.conversation_id,plan_generation_id:refusal.plan_generation_id};
}
async function recoverPreClickBuild(m,e,confirmation,root=ROOT){
 assert(confirmation==='CONTROLLER_CONFIRMED_PRE_CLICK_MENU','PRE_CLICK_MENU_RECOVERY_CONFIRMATION_REQUIRED');
 const evidence=preClickMenuRecoveryEvidence(root,m,e);
 const file=path.join(root,'state','cursor-build-menu-recoveries',m.task_token+'.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({schema_version:1,task_id:m.task_id,task_token:m.task_token,
  status:'EXPLICIT_RECOVERY_NO_RETRY',evidence,created_at:new Date().toISOString()},null,2)+'\n',{flag:'wx'});
 return invokeBuildOnce(m,e,{root});
}
function acceptedPlanClaimsAllowBuild(rawClaims,m){
 return rawClaims.every(c=>c.phase==='PlanReady'&&c.task_id===m.task_id&&
  c.task_token===m.task_token&&c.no_retry===true);
}
// A committed, independently reviewed collection can postdate the PlanReady
// binding. The binding may lack the generation, but must never disagree with
// the exact reviewed conversation/generation. The next binding records it.
function assertCommittedPlanGeneration(binding,accepted,claim){
 if(!accepted?.committed_plan_generation_id)return;
 assert((binding.conversation_id==null||binding.conversation_id===accepted.conversation_id)&&
  claim.conversation_id===accepted.conversation_id&&
  claim.generation_id===accepted.committed_plan_generation_id&&
  (binding.committed_plan_generation_id==null||
   binding.committed_plan_generation_id===accepted.committed_plan_generation_id),
  'COMMITTED_PLAN_GENERATION_MISMATCH_NO_RETRY');
}
function explicitAgyBuildFiles(workspace,paths){
 return paths.map(p=>({path:p,intent:fs.existsSync(path.join(workspace,p))?'MODIFY':'ADD'}));
}
function armBuildWakeBindingUnlocked(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date()}={}){
 assert(e.mode==='Plan','BUILD_WAKE_PLAN_MODE_REQUIRED');
 assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 if(e.executor==='agy-cli'){
  const normalizedWorkspace=path.resolve(workspace);
  const binding=readTaskBinding(root,m.task_token);
  assert(binding&&binding.executor==='agy-cli'&&binding.state==='ARMED'&&binding.no_retry===true&&
   ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.task_id===m.task_id&&
   binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
   canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(normalizedWorkspace),
   'AGY_BUILD_BINDING_MISMATCH_NO_RETRY');
  const journal=readEffectiveAgyPlan(root,m.task_token,m);
  const collectionFile=path.join(root,'collections',m.task_token+'.json');
  const reviewFile=path.join(root,'reviews',m.task_token+'.json');
  const stateRecord=readMaybe(path.join(root,'state',m.task_token+'.json'));
  const review=readMaybe(reviewFile);
  const supplement=review?.decision==='NEEDS_FOLLOWUP'?
   agySupplement.readSupplement({root,m,e,binding}):null;
  assert(journal?.status==='COMPLETED'&&journal.submission_state==='SUBMITTED'&&
   agyContract.isValidUuid(journal.conversation_id)&&agyContract.isValidLocalInvocationId(journal.local_invocation_id)&&
   fs.existsSync(journal.plan_file)&&shaFile(journal.plan_file)===journal.plan_sha256&&
   fs.existsSync(collectionFile)&&stateRecord?.state==='CONTROLLER_READY'&&
   stateRecord.collection_commit?.status==='COMMITTED'&&
   stateRecord.collection_sha256===shaFile(collectionFile)&&
   review?.task_token===m.task_token&&review.task_id===m.task_id&&(review.decision==='ACCEPTED'||!!supplement)&&
   review.collection_sha256===stateRecord.collection_sha256,'AGY_PLAN_REVIEW_REQUIRED_BEFORE_BUILD');
  assert(!fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json')),
   'BUILD_WAKE_CLAIM_ALREADY_EXISTS_NO_RETRY');
  const expected={conversation:journal.conversation_id,generation:journal.provider_generation_id??null,
   planFile:journal.plan_file,planSha:journal.plan_sha256};
  const derived=m.build_scope_policy?frozenBuildProfile(root,m,e,binding,expected):null;
  const approvedScope=derived?derived.write_scope:(m.build_mutation==='ALLOW'?(m.build_allowed_write_files||[]):[]);
  if(!derived&&m.build_mutation==='ALLOW'&&binding.derived_scope_base){
   const base=derivedScope.readBase(root,m.task_token,binding);
   derivedScope.verifyBase(normalizedWorkspace,base,explicitAgyBuildFiles(normalizedWorkspace,approvedScope),null,frozenExistingOptions(root,m,e,binding));
  }
  const buildSpec=agyContract.resolveAgyProfile(buildProfile(m));
  const armedAt=now().toISOString();
  const next={...binding,phase:'BuildComplete',conversation_id:journal.conversation_id,
   plan_local_invocation_id:journal.local_invocation_id,
   plan_provider_generation_id:journal.provider_generation_id??null,
   expected_model:buildSpec.model,build_expected_model:buildSpec.model,
   build_plan_file:journal.plan_file,build_plan_sha256:journal.plan_sha256,
   plan_review_sha256:shaFile(reviewFile),
   ...(supplement?{plan_supplement_sha256:supplement.sha256}:{}),
   ...(derived?{frozen_build_scope_sha256:derived.frozen_sha256}:{}),
   approved_write_scope:approvedScope,
   approved_write_scope_sha256:sha(JSON.stringify(approvedScope)),
   plan_ready_confirmation:'REVIEWED_COMMITTED_PLAN_AGY_CLI',
   build_armed_at:armedAt};
  if(poolEnabled(root))assertPoolLease(root,e,{requireActive:true});
  writeTaskBinding(root,next,{expectedTaskSha256:bindingDigest(binding),skipCompatPointer:true});
  return {stage:'BUILD_WAKE_ARMED',executor:'agy-cli',task_token:m.task_token,
   conversation_id:journal.conversation_id,plan_local_invocation_id:journal.local_invocation_id,
   plan_provider_generation_id:journal.provider_generation_id??null,
   plan_sha256:journal.plan_sha256,plan_review_sha256:next.plan_review_sha256,
   ...(supplement?{plan_supplement_sha256:supplement.sha256}:{}),
   approved_write_scope:approvedScope,binding_file:taskBindingPath(root,m.task_token)};
 }
 const normalizedWorkspace=path.resolve(workspace);
 const planExpectedModel=hookFor(m,'PlanReady',root),buildExpectedModel=hookFor(m,'BuildComplete',root,true);
const bindingFile=activeBindingFileForTask(root,m.task_token);
const binding=bindingForTask(root,m.task_token,normalizedWorkspace);
 assert(binding&&binding.schema_version===1&&binding.state==='ARMED'&&binding.no_retry===true&&
  ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.task_id===m.task_id&&binding.task_token===m.task_token&&
  binding.plan_token===m.plan_token&&typeof binding.expected_workspace==='string'&&
  path.resolve(binding.expected_workspace).toLowerCase()===normalizedWorkspace.toLowerCase()&&
  typeof binding.plans_directory==='string'&&binding.plans_directory.trim()&&
  (binding.expected_model===planExpectedModel||
   (binding.expected_model===firstHook.PENDING&&binding.first_hook_pending===true&&binding.phase==='PlanReady')||
   (binding.phase==='BuildComplete'&&binding.expected_model===buildExpectedModel))&&
  ((binding.plan_expected_model||binding.expected_model)===planExpectedModel||
   (binding.phase==='PlanReady'&&binding.first_hook_pending===true&&binding.expected_model===firstHook.PENDING))&&
  matchesBuildHookBinding(binding,buildProfile(m),buildExpectedModel)&&
  UUID.test(binding.codex_thread_id||''),
  'PLAN_READY_BINDING_MISMATCH_NO_RETRY');
 const rawClaims=claimRows(root,m.task_token);
 const accepted=acceptedPlanWithoutWake(root,m,e,binding,rawClaims,planExpectedModel);
 const selection=accepted?{claims:[],proof:null}:selectPlanReadyClaims(rawClaims,binding);
 const claims=selection.claims;
 const planClaims=claims.filter(x=>x.phase==='PlanReady');
 assert(planClaims.length===1||accepted,'PLAN_READY_CLAIM_NOT_UNIQUE_NO_RETRY');
 const claim=accepted||planClaims[0];
 const manualReceiptFile=path.join(root,'state','cursor-wake-manual-receipts',m.task_token+'.json');
 const manualReceipt=readMaybe(manualReceiptFile);
 const claimIdentity=!!accepted||(claim.task_id===m.task_id&&claim.task_token===m.task_token&&claim.no_retry===true&&
  UUID.test(claim.conversation_id||'')&&UUID.test(claim.generation_id||'')&&
  path.resolve(claim.workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&claim.model===planExpectedModel&&
  claim.event?.hook_event_name==='afterAgentResponse'&&claim.event.conversation_id===claim.conversation_id&&
  claim.event.generation_id===claim.generation_id);
 assert(claimIdentity,'PLAN_READY_EVENT_IDENTITY_MISMATCH');
 const autoConfirmed=claimIdentity&&claim.status==='WAKE_CONFIRMED'&&claim.receiver_exit_code===0&&
  claim.receiver_status==='UIA_WAKE_CONFIRMED';
 const controllerReviewedRecovery=manualReceipt?.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
  manualReceipt.codex_thread_id===binding.codex_thread_id&&
  controllerReviewedPlanReadyFailure(claim,manualReceipt.codex_thread_id,manualReceipt.codex_review_turn_id)&&
  controllerReviewedComposerDispositionMatches(claim,manualReceipt)&&
  manualReceipt.auto_receiver_status===claim.status&&manualReceipt.auto_receiver_exit_code===claim.receiver_exit_code;
 const manualConfirmed=claimIdentity&&((claim.status==='SEND_UNCERTAIN_NO_RETRY'&&claim.receiver_exit_code===5)||
  controllerReviewedRecovery)&&
  manualReceipt?.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&manualReceipt.no_retry===true&&
  ['CURRENT_CODEX_USER_MESSAGE','CONTROLLER_VERIFIED_CODEX_REVIEW'].includes(manualReceipt.source)&&manualReceipt.task_id===m.task_id&&
  manualReceipt.task_token===m.task_token&&manualReceipt.conversation_id===claim.conversation_id&&
  manualReceipt.generation_id===claim.generation_id&&manualReceipt.workspace===normalizedWorkspace&&
  manualReceipt.model===planExpectedModel&&controllerReviewedComposerDispositionMatches(claim,manualReceipt);
 const recipientReceipt=recipientReceiptMatches(root,m.task_token,'PlanReady',claim,binding,
  normalizedWorkspace,planExpectedModel);
 const recipientConfirmed=!!recipientReceipt;
 assert(accepted||autoConfirmed||manualConfirmed||recipientConfirmed,'PLAN_READY_WAKE_NOT_CONFIRMED');
 assert(binding.conversation_id==null||binding.conversation_id===claim.conversation_id,
  'PLAN_READY_CONVERSATION_MISMATCH_NO_RETRY');
 const plans=[];
 for(const name of fs.readdirSync(binding.plans_directory).filter(x=>x.endsWith('.plan.md'))){
  const file=path.join(binding.plans_directory,name),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
  const text=fs.readFileSync(file,'utf8');
  if(text.includes(m.task_id)&&text.includes(m.task_token)&&
   text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token)plans.push(file);
 }
 const selectedPlan=accepted?plans.find(f=>path.resolve(f)===path.resolve(accepted.plan_file)):
  selectBoundPlan(plans,{workspace:normalizedWorkspace,conversationId:claim.conversation_id,
  generationId:claim.generation_id,token:m.task_token});
  if(accepted)assert(selectedPlan&&shaFile(selectedPlan)===accepted.plan_sha256,'REVIEWED_PLAN_ARTIFACT_CHANGED');
  assertCommittedPlanGeneration(binding,accepted,claim);
  assert(selectedPlan,'TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE');
  plans.splice(0,plans.length,selectedPlan);
 const planSha256=shaFile(plans[0]);
 const derived= m.build_scope_policy?frozenBuildProfile(root,m,e,binding,{
  conversation:claim.conversation_id,generation:claim.generation_id,planFile:plans[0],planSha:planSha256}):null;
 if(derived&&binding.phase==='BuildComplete')assert(binding.frozen_build_scope_sha256===derived.frozen_sha256,
  'DERIVED_SCOPE_ARMED_HASH_MISMATCH');
 if(manualConfirmed)assert(manualReceipt.plan_file===plans[0]&&manualReceipt.plan_sha256===planSha256,
  'MANUAL_PLAN_ACK_ARTIFACT_CHANGED_NO_RETRY');
 if(recipientConfirmed)assert(recipientReceipt.phase==='PlanReady'&&recipientReceipt.plan_token===m.plan_token,
  'RECIPIENT_PLAN_READY_ARTIFACT_BINDING_MISMATCH');
 if(binding.phase==='BuildComplete'){
  const armedFromGeneration=binding.build_armed_from_generation||
   binding.preflight?.build_armed_from_generation;
  assert(binding.conversation_id===claim.conversation_id&&
   armedFromGeneration===claim.generation_id,'BUILD_WAKE_BINDING_CONFLICT_NO_RETRY');
  assert(claims.length<=2&&claims.every(x=>x.phase==='PlanReady'||
   (x.phase==='BuildComplete'&&x.conversation_id===binding.conversation_id)),
   'BUILD_WAKE_CLAIM_CONFLICT_NO_RETRY');
  return {stage:'BUILD_WAKE_ALREADY_ARMED',task_token:m.task_token,
   conversation_id:claim.conversation_id,plan_generation_id:claim.generation_id,binding_file:bindingFile,
   plan_sha256:binding.build_plan_sha256||null,plan_sha256_verified:binding.build_plan_sha256===planSha256,
   committed_plan_generation_id:accepted?.committed_plan_generation_id||binding.committed_plan_generation_id||null,
   earlier_failed_generation_ids:accepted?.earlier_failed_generation_ids||binding.earlier_failed_generation_ids||[],
   generation_isolation:accepted?.generation_isolation||binding.generation_isolation||null};
 }
 // An accepted Plan may already have its genuine PlanReady claim. It is
 // not a BuildComplete claim. Never ignore a Build claim or prior invocation.
 const priorBuildInvocation=fs.existsSync(path.join(root,'state','cursor-build-invocations',m.task_token+'.json'));
 assert(!priorBuildInvocation&&(!accepted?claims.length===1:
  acceptedPlanClaimsAllowBuild(rawClaims,m)),
  'BUILD_WAKE_CLAIM_ALREADY_EXISTS_NO_RETRY');
 const armedAt=now().toISOString();
 const next={...binding,phase:'BuildComplete',conversation_id:claim.conversation_id,
  ...(derived?{frozen_build_scope_sha256:derived.frozen_sha256}:{}),
  ...(selection.proof?{plan_ready_claim_selection:selection.proof}:{}),
  ...(accepted?.revision_claim_selection?{reviewed_revision_claim_selection:accepted.revision_claim_selection}:{}),
  expected_model:buildExpectedModel,plan_expected_model:planExpectedModel,
  build_expected_model:buildExpectedModel,build_hook_pending:false,
  first_hook_pending:buildExpectedModel===firstHook.PENDING,
  first_hook_profile_sha256:buildExpectedModel===firstHook.PENDING?firstHook.profileHash(buildProfile(m)):null,
  task_started_utc:armedAt,build_armed_from_generation:claim.generation_id,build_armed_at:armedAt,
  build_plan_file:plans[0],build_plan_sha256:planSha256,
  ...(accepted?.committed_plan_generation_id?{
   committed_plan_generation_id:accepted.committed_plan_generation_id,
   earlier_failed_generation_ids:accepted.earlier_failed_generation_ids||[],
   generation_isolation:accepted.generation_isolation||null}:{}),
  plan_ready_confirmation:accepted?(accepted.source==='COMMITTED_ACCEPTED_PLAN_DOT_SYSTEM_EVENT'?'DOT_SYSTEM_EVENT_REVIEWED':accepted.source==='COMMITTED_ACCEPTED_REVIEWED_REVISION'?'AUTOMATIC_WAKE_CONFIRMED':'REVIEWED_COMMITTED_PLAN_NO_WAKE'):autoConfirmed?'AUTOMATIC_WAKE_CONFIRMED':manualConfirmed?'MANUAL_USER_MESSAGE':
   'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',
  preflight:{...(binding.preflight||{}),plan_ready_generation:claim.generation_id,build_armed_at:armedAt,
   plan_ready_confirmation:accepted?(accepted.source==='COMMITTED_ACCEPTED_PLAN_DOT_SYSTEM_EVENT'?'DOT_SYSTEM_EVENT_REVIEWED':accepted.source==='COMMITTED_ACCEPTED_REVIEWED_REVISION'?'AUTOMATIC_WAKE_CONFIRMED':'REVIEWED_COMMITTED_PLAN_NO_WAKE'):autoConfirmed?'AUTOMATIC_WAKE_CONFIRMED':manualConfirmed?'MANUAL_USER_MESSAGE':
    'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',
   manual_receipt_file:manualConfirmed?manualReceiptFile:null,
   recipient_receipt_file:recipientConfirmed?path.join(root,'state','cursor-wake-recipient-receipts',
    m.task_token+'.PlanReady.json'):null},
   build_model_resolved:false};
  if(buildExpectedModel!==firstHook.PENDING){
   const modelInfo=resolveBuildToolbarModel(root,m,e,binding);
   if(modelInfo?.expectedModel){next.expected_model=modelInfo.expectedModel;
    next.build_expected_model=modelInfo.expectedModel;next.build_model_resolved=true;}
  }
  writeBindingForTask(root,next,{expectedSha:taskShaForCAS(root,m.task_token)});
 assertPoolLease(root,e,{requireActive:true});
 return {stage:'BUILD_WAKE_ARMED',task_token:m.task_token,conversation_id:claim.conversation_id,
  plan_generation_id:claim.generation_id,binding_file:bindingFile,build_started_utc:armedAt,
  plan_sha256:planSha256,plan_ready_confirmation:next.plan_ready_confirmation,
  next_action:'Invoke the matching Cursor Build control once; do not replay on uncertain delivery.'};
}
function armBuildWakeBinding(m,e,options={}){
 assertDynamicPoolInitialized(options.root||ROOT);
 return runtimeQuiescence.withAdmission(options.root||ROOT,'controller-dispatch-task:arm-build',
  ()=>armBuildWakeBindingUnlocked(m,e,options));
}
function verifySameConversationPlanInheritanceDelivery(root,m,e,binding,inheritanceCheck){
 if(!inheritanceCheck)return null;
 const planEvidences=(e.run_artifact_inheritance?.source_evidence||[]).filter(ev=>ev.kind==='plan');
 if(!planEvidences.length)return null;
 const planJournal=readEffectiveAgyPlan(root,m.task_token,m);
 assert(planJournal&&planJournal.executor==='agy-cli'&&planJournal.phase==='plan'&&
  planJournal.status==='COMPLETED'&&planJournal.submission_state==='SUBMITTED'&&
  planJournal.task_token===m.task_token&&planJournal.task_id===m.task_id&&
  planJournal.conversation_id===binding.conversation_id&&
  planJournal.local_invocation_id===binding.plan_local_invocation_id&&
  planJournal.canonical_prompt_sha256===sha(e.prompt)&&
  planJournal.inheritance_contract_sha256===inheritanceCheck.contract_sha256&&
  planJournal.inheritance_snapshot_sha256===inheritanceCheck.snapshot_sha256&&
  planJournal.source_task_token===e.run_artifact_inheritance.source_task_token,
  'AGY_BUILD_INHERITED_PLAN_DELIVERY_UNVERIFIED_NO_RETRY');
 assert(typeof e.prompt==='string'&&
  e.prompt.includes('--- RUN ARTIFACT INHERITANCE (OPT-IN NEW SESSION) ---')&&
  e.prompt.includes('Contract SHA-256: '+inheritanceCheck.contract_sha256)&&
  planEvidences.every(ev=>e.prompt.includes(`Public Plan ${ev.rel_path} (SHA-256 ${ev.sha256}):`)),
  'AGY_BUILD_INHERITED_PLAN_DELIVERY_UNVERIFIED_NO_RETRY');
 return {
  conversationId:binding.conversation_id,
  planLocalInvocationId:binding.plan_local_invocation_id,
  canonicalPromptSha256:planJournal.canonical_prompt_sha256,
  contractSha256:inheritanceCheck.contract_sha256,
  suppliedPlanSha256s:planEvidences.map(ev=>ev.sha256)
 };
}
async function invokeAgyBuildOnce(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date(),
 agyExe=null,promptDelivery=agyContract.DEFAULT_PROMPT_DELIVERY,probeUsageFn=agyDriver.probeUsage}={}){
 assert(e.mode==='Plan','BUILD_MODE_REQUIRED');
 assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 const prepared=await runtimeQuiescence.withAdmissionAsync(root,'controller-dispatch-task:invoke-build-agy',()=>{
  const auth=assertControllerDispatchAuthorized(root,m,e,{now,probeUsageFn,agyExe});
  const normalizedWorkspace=path.resolve(workspace);
  const binding=readTaskBinding(root,m.task_token);
  assert(binding&&binding.executor==='agy-cli'&&binding.state==='ARMED'&&binding.no_retry===true&&
   binding.phase==='BuildComplete'&&binding.task_id===m.task_id&&binding.task_token===m.task_token&&
   binding.plan_token===m.plan_token&&agyContract.isValidUuid(binding.conversation_id)&&
   agyContract.isValidLocalInvocationId(binding.plan_local_invocation_id)&&
   canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(normalizedWorkspace),
   'AGY_BUILD_BINDING_MISMATCH_NO_RETRY');
  const reviewFile=path.join(root,'reviews',m.task_token+'.json');
  const review=readMaybe(reviewFile);
  const supplement=review?.decision==='NEEDS_FOLLOWUP'?
   agySupplement.readSupplement({root,m,e,binding}):null;
  assert((review?.decision==='ACCEPTED'&&!binding.plan_supplement_sha256||
   !!supplement&&supplement.sha256===binding.plan_supplement_sha256)&&shaFile(reviewFile)===binding.plan_review_sha256,
   'AGY_BUILD_PLAN_REVIEW_CHANGED_NO_RETRY');
  assert(fs.existsSync(binding.build_plan_file)&&shaFile(binding.build_plan_file)===binding.build_plan_sha256,
   'BUILD_PLAN_ARTIFACT_CHANGED_NO_RETRY');
  const poolLease=poolEnabled(root)?assertPoolLease(root,e,{requireActive:true}):null;
  let approvedFiles=[];
  let base=null;
  if(m.build_scope_policy){
   const frozen=derivedScope.verifyFrozen(root,m.task_token,binding,m.build_scope_policy,{
    conversation:binding.conversation_id,generation:binding.plan_provider_generation_id??null,
    planFile:binding.build_plan_file,planSha:binding.build_plan_sha256});
   assert(shaFile(derivedScope.frozenPath(root,m.task_token))===binding.frozen_build_scope_sha256,
    'DERIVED_SCOPE_ARMED_HASH_MISMATCH');
   base=derivedScope.readBase(root,m.task_token,binding);
   derivedScope.verifyBase(normalizedWorkspace,base,frozen.proposal.files,frozen.reviewed_bootstrap_head||null);
   approvedFiles=frozen.proposal.files;
  }else if(m.build_mutation==='ALLOW'){
   approvedFiles=explicitAgyBuildFiles(normalizedWorkspace,m.build_allowed_write_files||[]);
   if(binding.derived_scope_base){
    base=derivedScope.readBase(root,m.task_token,binding);
    derivedScope.verifyBase(normalizedWorkspace,base,approvedFiles,null,frozenExistingOptions(root,m,e,binding));
   }
  }
  const inheritanceCheck=verifyTaskInheritance(root,e,{requireSuccessorOwnership:true});
  const buildSpec=agyContract.resolveAgyProfile(buildProfile(m));
  const localInvocationId=agyContract.newLocalInvocationId();
  const intentFile=path.join(root,'state','agy-build-invocations',m.task_token+'.json');
  fs.mkdirSync(path.dirname(intentFile),{recursive:true});
  const intentCreatedAt=now().toISOString();
  const approvedPaths=approvedFiles.map(f=>f.path);
  const intent={schema_version:1,executor:'agy-cli',task_id:m.task_id,task_token:m.task_token,
   plan_token:m.plan_token,status:'BUILD_EXEC_INTENT_NO_RETRY',no_retry:true,
   workspace:normalizedWorkspace,conversation_id:binding.conversation_id,
   local_invocation_id:localInvocationId,plan_local_invocation_id:binding.plan_local_invocation_id,
   plan_provider_generation_id:binding.plan_provider_generation_id??null,
   requested_model:buildSpec.model,requested_effort:buildSpec.effort,
   plan_file:binding.build_plan_file,plan_sha256:binding.build_plan_sha256,
   plan_review_sha256:binding.plan_review_sha256,
   ...(supplement?{plan_supplement_sha256:supplement.sha256}:{}),
   approved_write_scope:approvedPaths,
   approved_write_scope_sha256:sha(JSON.stringify(approvedPaths)),
   ...(binding.frozen_build_scope_sha256?{frozen_build_scope_sha256:binding.frozen_build_scope_sha256}:{}),
   ...(inheritanceCheck?{inheritance_contract_sha256:inheritanceCheck.contract_sha256,
    inheritance_snapshot_sha256:inheritanceCheck.snapshot_sha256,
    source_task_token:e.run_artifact_inheritance.source_task_token,
    inheritance_status:inheritanceCheck.status,
    inheritance_degradation_reason:inheritanceCheck.degradation_reason||null}:{}),
   ...(poolLease?{worker_id:poolLease.resource.worker_id,project_id:poolLease.resource.project_id,
    controller_id:poolLease.resource.controller_id,identity_sha256:poolLease.lease.identity_sha256}:{}),
   ...(e.controller_identity?{controller_identity:e.controller_identity}:{}),
   ...(e.origin_controller?{origin_controller:e.origin_controller}:{}),
   ...(auth?.quota_gate?{quota_gate:auth.quota_gate}:{}),
   base_head:base?.head||null,runner_pid:process.pid,created_at:intentCreatedAt};
  const rawPlanText=fs.readFileSync(binding.build_plan_file,'utf8').trim();
  // The reviewed artifact is the complete contract. Never silently omit its
  // later requirements; buildAgyArgs rejects an oversized command before intent.
  const boundedPlanText=rawPlanText;
  const sameConversationDelivery=verifySameConversationPlanInheritanceDelivery(root,m,e,binding,inheritanceCheck);
  const inheritanceSection=inheritanceCheck
   ?runInheritance.renderInheritancePromptSection(e.run_artifact_inheritance,inheritanceCheck,{
    root,taskToken:m.task_token,sameConversationDelivery
   }):null;
  const buildPrompt=[
   'TASK_TOKEN: '+m.task_token,
   'TASK_ID: '+m.task_id,
   'PLAN_TOKEN: '+m.plan_token,
   'Execute the '+(supplement?'original Plan with the controller review supplement':'reviewed and accepted Plan')+
    ' (SHA-256 '+binding.build_plan_sha256+') in this same conversation.',
   'Exact approved write scope: '+JSON.stringify(approvedPaths)+'.',
   'Follow the exact file contents and deliverables specified in the approved Plan below.',
   'Preserve all preexisting workspace edits outside the approved write scope. Do not use git reset/clean.',
   ...(inheritanceSection?[inheritanceSection]:[]),
   'HEADLESS EXECUTION CONSTRAINT: Do NOT call run_command or any shell tool in this headless context. Use only file reading/editing tools and defer all command/test execution to the Controller. If any tool call is denied or unavailable, stop immediately and emit a visible final response reporting actual changes and limitations.',
   '--- APPROVED PLAN ---',
   boundedPlanText,
   '--- END APPROVED PLAN ---',
   ...(supplement?[
    'CONTROLLER REVIEW SUPPLEMENT (SHA-256 '+supplement.sha256+'). The following corrections take precedence over conflicting original Plan instructions. All other original requirements remain in force. No scope or permission changes are authorized.',
    JSON.stringify(supplement.spec,null,2)
   ]:[]),
   'CRITICAL OUTPUT REQUIREMENT: The final line of your response MUST be plain unformatted text (no markdown, no backticks, no quotes, no bullets, no trailing punctuation, and no lines after it) matching this exact line:',
   'TASK_TOKEN: '+m.task_token
  ].join('\n');
  // Validate the complete prompt before persisting the irreversible send intent.
  try {
   agyContract.buildAgyArgs({phase:'build',model:buildSpec.model,effort:buildSpec.effort,
    conversationId:binding.conversation_id,prompt:buildPrompt,promptDelivery});
  } catch (error) {
   // This is a local validation failure before the irreversible intent. Keep
   // the original outcome unknown and record only what this boundary proves.
   if(error.message==='AGY_PROMPT_EXCEEDS_BOUND'&&poolLease?.lease&&
      !fs.existsSync(intentFile)&&!fs.existsSync(path.join(root,'state','agy-cli',m.task_token+'.build.events.jsonl'))){
    const file=path.join(root,'state','agy-build-preflight',m.task_token+'.json');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const record={schema_version:1,kind:'LOCAL_BUILD_PREFLIGHT_REJECTED',no_retry:true,
     task_id:m.task_id,task_token:m.task_token,worker_id:poolLease.lease.worker_id,
     lease_epoch:poolLease.lease.lease_epoch,identity_sha256:poolLease.lease.identity_sha256,
     binding_sha256:bindingDigest(binding),plan_sha256:binding.build_plan_sha256,
     review_sha256:binding.plan_review_sha256,prompt_sha256:sha(buildPrompt),
     prompt_chars:buildPrompt.length,limit:agyContract.MAX_BUILD_PROMPT_CHARS,
     error_code:error.message,recorded_at:now().toISOString()};
    const fd=fs.openSync(file,'wx',0o600);
    try{fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   }
   throw error;
  }
  let fd;
  try{fd=fs.openSync(intentFile,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(intent,null,2)+'\n','utf8');fs.fsyncSync(fd)}
  catch(error){if(error.code==='EEXIST')throw Error('BUILD_EXEC_ALREADY_CLAIMED_NO_RETRY');throw error}
  finally{if(fd!==undefined)fs.closeSync(fd)}
  return {binding,intentFile,intent,approvedFiles,base,buildPrompt};
 });
 const completed=await agyRunner.executeBuild({
  root,e,binding:prepared.binding,intentFile:prepared.intentFile,intent:prepared.intent,
  approvedFiles:prepared.approvedFiles,base:prepared.base,buildPrompt:prepared.buildPrompt,
  agyExe,promptDelivery,now
 });
  return {
    stage: 'AGY_BUILD_COMPLETED_NO_RETRY', executor: 'agy-cli', task_token: m.task_token,
    conversation_id: completed.observed_conversation_id,
    local_invocation_id: completed.local_invocation_id,
    provider_generation_id: completed.provider_generation_id,
    requested_model: completed.requested_model, observed_model: completed.observed_model,
    usage_observed: completed.usage_observed, usage: completed.usage,
    scope_diff_verdict: completed.scope_diff_verdict, intent_file: prepared.intentFile,
    terminal_wake: completed.terminal_wake,
    controller_continuation: completed.controller_continuation,
    no_retry: true
  };
}
async function invokeBuildOnceUnlocked(m,e,{root=ROOT,workspace=e.workspace,now=()=>new Date(),
 driverFactory=opts=>new PrimaryCursorCDPDriver(opts),buildGenerationEvidence=null,traceRoot=TRACE_ROOT,
 agyExe=null,promptDelivery=agyContract.DEFAULT_PROMPT_DELIVERY,probeUsageFn=agyDriver.probeUsage}={}){
 assert(e.mode==='Plan','BUILD_MODE_REQUIRED');
 assert(safePlanToken(m.plan_token)&&m.plan_token!==m.task_token,'PLAN_TOKEN_REQUIRED');
 if(e.executor==='agy-cli'){
  return invokeAgyBuildOnce(m,e,{root,workspace,now,agyExe,promptDelivery,probeUsageFn});
 }
 const envelopeFile=path.join(root,'envelopes',m.task_token+'.json');
 const dispatchReceipt=readMaybe(path.join(root,'dispatches',m.task_token+'.json'));
 const envelopeDigest=fs.existsSync(envelopeFile)?shaFile(envelopeFile):null;
 assert(envelopeDigest&&dispatchReceipt?.task_id===m.task_id&&dispatchReceipt.task_token===m.task_token&&
  dispatchReceipt.status==='SUBMITTED'&&dispatchReceipt.envelope_sha256===envelopeDigest&&
  sha(JSON.stringify(e,null,2)+'\n')===envelopeDigest,'BUILD_ENVELOPE_BINDING_MISMATCH_NO_RETRY');
 let writeProfiles=e.phase_write_profiles||{
  plan:{mutation:'READ_ONLY',write_scope:[]},build:{mutation:'READ_ONLY',write_scope:[]}};
 assert(writeProfiles.plan?.mutation==='READ_ONLY'&&Array.isArray(writeProfiles.plan.write_scope)&&
  !writeProfiles.plan.write_scope.length&&['ALLOW','READ_ONLY'].includes(writeProfiles.build?.mutation)&&
  Array.isArray(writeProfiles.build.write_scope),'BUILD_WRITE_PROFILE_MISSING_NO_RETRY');
  const normalizedWorkspace=path.resolve(workspace),planExpectedModel=hookFor(m,'PlanReady',root),
   hookExpectedModel=hookFor(m,'BuildComplete',root,true);
   const bindingFile=activeBindingFileForTask(root,m.task_token),binding=bindingForTask(root,m.task_token,normalizedWorkspace);
  let expectedModel=binding?.expected_model||hookExpectedModel;
  assert(expectedModel&&(expectedModel===hookExpectedModel||binding?.build_model_resolved===true||
    firstHook.approvedModel(root,buildProfile(m))===expectedModel),'BUILD_BINDING_MISMATCH_NO_RETRY');
 const armedGeneration=binding?.build_armed_from_generation||binding?.preflight?.build_armed_from_generation;
 assert(binding&&binding.schema_version===1&&binding.state==='ARMED'&&binding.no_retry===true&&
  binding.phase==='BuildComplete'&&binding.task_id===m.task_id&&binding.task_token===m.task_token&&
  binding.plan_token===m.plan_token&&binding.expected_model===expectedModel&&
  (binding.plan_expected_model||binding.expected_model)===planExpectedModel&&
  (binding.build_expected_model||binding.expected_model)===expectedModel&&
  path.resolve(binding.expected_workspace||'').toLowerCase()===normalizedWorkspace.toLowerCase()&&
  armedGeneration&&UUID.test(binding.conversation_id||'')&&
  UUID.test(binding.codex_thread_id||''),'BUILD_BINDING_MISMATCH_NO_RETRY');
 const claims=bindingClaimRows(root,binding),planClaims=claims.filter(x=>x.phase==='PlanReady');
 const accepted=acceptedPlanWithoutWake(root,m,e,binding,claims,planExpectedModel);
 assert((planClaims.length===1&&claims.length===1)||accepted,'BUILD_EVENT_ALREADY_EXISTS_NO_RETRY');
 const claim=accepted||planClaims[0];
 const revisionCollection=readMaybe(path.join(root,'collections',m.task_token+'.json'));
 const revision=revisionCollection?.revision_evidence?(accepted?.revision_claim_selection?accepted:reviewedRevisionForBinding({root,m,e,binding,
  expectedModel:planExpectedModel,claims:claimRows(root,m.task_token)})):null;
 const manualReceipt=readMaybe(path.join(root,'state','cursor-wake-manual-receipts',m.task_token+'.json'));
 const autoConfirmed=claim.status==='WAKE_CONFIRMED'&&claim.receiver_exit_code===0&&
  claim.receiver_status==='UIA_WAKE_CONFIRMED';
 const controllerReviewedRecovery=manualReceipt?.source==='CONTROLLER_VERIFIED_CODEX_REVIEW'&&
  manualReceipt.codex_thread_id===binding.codex_thread_id&&
  controllerReviewedPlanReadyFailure(claim,manualReceipt.codex_thread_id,manualReceipt.codex_review_turn_id)&&
  controllerReviewedComposerDispositionMatches(claim,manualReceipt)&&
  manualReceipt.auto_receiver_status===claim.status&&manualReceipt.auto_receiver_exit_code===claim.receiver_exit_code;
 const manualConfirmed=((claim.status==='SEND_UNCERTAIN_NO_RETRY'&&claim.receiver_exit_code===5)||
  controllerReviewedRecovery)&&
  manualReceipt?.status==='MANUAL_PLAN_READY_ACKNOWLEDGED'&&manualReceipt.no_retry===true&&
  ['CURRENT_CODEX_USER_MESSAGE','CONTROLLER_VERIFIED_CODEX_REVIEW'].includes(manualReceipt.source)&&manualReceipt.task_id===m.task_id&&
  manualReceipt.task_token===m.task_token&&manualReceipt.conversation_id===claim.conversation_id&&
  manualReceipt.generation_id===claim.generation_id&&manualReceipt.workspace===normalizedWorkspace&&
  manualReceipt.model===planExpectedModel&&controllerReviewedComposerDispositionMatches(claim,manualReceipt);
 const recipientReceipt=recipientReceiptMatches(root,m.task_token,'PlanReady',claim,binding,
  normalizedWorkspace,planExpectedModel);
 const recipientConfirmed=!!recipientReceipt;
 assert((accepted||(claim.no_retry===true&&claim.task_id===m.task_id&&claim.workspace&&
  path.resolve(claim.workspace).toLowerCase()===normalizedWorkspace.toLowerCase()&&
  claim.model===planExpectedModel&&claim.conversation_id===binding.conversation_id&&
  claim.generation_id===armedGeneration&&claim.event?.hook_event_name==='afterAgentResponse'&&
  claim.event.conversation_id===claim.conversation_id&&claim.event.generation_id===claim.generation_id))&&
  claim.conversation_id===binding.conversation_id&&claim.generation_id===armedGeneration&&
  (accepted||autoConfirmed||manualConfirmed||recipientConfirmed)&&binding.plan_ready_confirmation===
   (accepted?(accepted.source==='COMMITTED_ACCEPTED_PLAN_DOT_SYSTEM_EVENT'?'DOT_SYSTEM_EVENT_REVIEWED':accepted.source==='COMMITTED_ACCEPTED_REVIEWED_REVISION'?'AUTOMATIC_WAKE_CONFIRMED':'REVIEWED_COMMITTED_PLAN_NO_WAKE'):autoConfirmed?'AUTOMATIC_WAKE_CONFIRMED':manualConfirmed?'MANUAL_USER_MESSAGE':
    'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN'),
  'BUILD_PLAN_READY_EVENT_MISMATCH_NO_RETRY');
 const planFiles=[];
 for(const name of fs.readdirSync(binding.plans_directory).filter(x=>x.endsWith('.plan.md'))){
  const file=path.join(binding.plans_directory,name),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
  const text=fs.readFileSync(file,'utf8');
  if(text.includes(m.task_id)&&text.includes(m.task_token)&&
   text.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token)planFiles.push(file);
 }
 const selectedPlan=(accepted||revision)?planFiles.find(f=>path.resolve(f)===path.resolve((accepted||revision).plan_file)):
  selectBoundPlan(planFiles,{workspace:normalizedWorkspace,conversationId:claim.conversation_id,
  generationId:claim.generation_id,token:m.task_token});
  if(accepted)assert(selectedPlan&&shaFile(selectedPlan)===accepted.plan_sha256,'REVIEWED_PLAN_ARTIFACT_CHANGED');
 assertCommittedPlanGeneration(binding,accepted,claim);
  assert(selectedPlan,'TASK_BOUND_PLAN_ARTIFACT_NOT_UNIQUE');
  planFiles.splice(0,planFiles.length,selectedPlan);
 const planSha256=shaFile(planFiles[0]);
 if(m.build_scope_policy){
  const derived=frozenBuildProfile(root,m,e,binding,{conversation:claim.conversation_id,
   generation:claim.generation_id,planFile:planFiles[0],planSha:planSha256});
  assert(binding.frozen_build_scope_sha256===derived.frozen_sha256,'DERIVED_SCOPE_ARMED_HASH_MISMATCH');
  writeProfiles={plan:{mutation:'READ_ONLY',write_scope:[]},build:derived};
 }
 assert(binding.build_plan_sha256===planSha256&&path.resolve(binding.build_plan_file||'')===path.resolve(planFiles[0]),
  'BUILD_PLAN_ARTIFACT_CHANGED_NO_RETRY');
 const poolLease=poolEnabled(root)?assertPoolLease(root,e,{requireActive:true}):null;
 if(manualConfirmed)assert(manualReceipt.plan_file===planFiles[0]&&manualReceipt.plan_sha256===planSha256,
  'BUILD_MANUAL_RECEIPT_ARTIFACT_MISMATCH_NO_RETRY');
 if(recipientConfirmed)assert(recipientReceipt.phase==='PlanReady'&&recipientReceipt.plan_token===m.plan_token,
  'BUILD_RECIPIENT_RECEIPT_ARTIFACT_MISMATCH_NO_RETRY');
 let revisionMarker=null;
 if(revision){
  assert(revision.conversation_id===claim.conversation_id&&claim.generation_id===armedGeneration&&
   revision.plan_sha256===planSha256&&path.resolve(revision.plan_file)===path.resolve(planFiles[0])&&
   revision.revision_marker,'BUILD_REVIEWED_REVISION_IDENTITY_MISMATCH');
  revisionMarker=revision.revision_marker;
 }
 const driver=driverFactory({workspace:normalizedWorkspace,root,modelProfile:buildProfile(m),revisionMarker,
  traceRoot:TRACE_ROOT,
  ...(poolLease?{successorToken:m.task_token}:{})});
  let targetCheck,firstPickerProof=null,earlySelection=null;
  try{
  // Select only the exact reviewed Plan before inspecting or configuring its toolbar.
  if(typeof driver.selectPlanBuildTab==='function'){
   const selection=await driver.selectPlanBuildTab({conversationId:claim.conversation_id,planFile:planFiles[0],planSha256,taskId:m.task_id,taskToken:m.task_token,planToken:m.plan_token});
   earlySelection=selection;
   assert(selection?.selected===true&&selection.conversation_id===claim.conversation_id&&selection.plan_name===path.basename(planFiles[0]),'BUILD_PLAN_TAB_SELECTION_UNCONFIRMED');
  }
  if(typeof driver.configurePlanBuildModelProfile==='function')await driver.configurePlanBuildModelProfile();
  else if(typeof driver.configureModelProfile==='function'){
   assert(JSON.stringify(buildProfile(m))===JSON.stringify(planProfile(m)),
    'BUILD_MODEL_SWITCH_UNSUPPORTED');
   await driver.configureModelProfile();
  }else assert(JSON.stringify(buildProfile(m))===JSON.stringify(planProfile(m)),
   'BUILD_MODEL_SWITCH_UNSUPPORTED');
  if(firstHookEnabled(m,'BuildComplete')){
   assert(typeof driver.verifyTaskModel==='function','FIRST_HOOK_PICKER_UNSUPPORTED');
   firstPickerProof=firstHook.verifyApprovedPicker(root,buildProfile(m),
    firstHook.pickerProof(buildProfile(m),await driver.verifyTaskModel('plan-build')));
  }
  targetCheck=await driver.inspectPlanBuild({conversationId:claim.conversation_id,planFile:planFiles[0],
   planSha256,taskId:m.task_id,taskToken:m.task_token,planToken:m.plan_token});
  assert(targetCheck?.ready===true&&targetCheck.clicked===false,'BUILD_TARGET_NOT_READY');
  if(earlySelection?.selection_changed)targetCheck={...targetCheck,initial_plan_tab_selected:false,plan_tab_selection:earlySelection};
  if(targetCheck.requires_plan_selection===true){
   assert(typeof driver.selectPlanBuildTab==='function','BUILD_PLAN_TAB_SELECTION_UNSUPPORTED');
    const selection=await driver.selectPlanBuildTab({conversationId:claim.conversation_id,
     planFile:planFiles[0],planSha256,taskId:m.task_id,taskToken:m.task_token,planToken:m.plan_token});
   assert(selection?.selected===true&&selection.conversation_id===claim.conversation_id&&
    selection.plan_name===path.basename(planFiles[0]),'BUILD_PLAN_TAB_SELECTION_UNCONFIRMED');
   targetCheck=await driver.inspectPlanBuild({conversationId:claim.conversation_id,planFile:planFiles[0],
    planSha256,taskId:m.task_id,taskToken:m.task_token,planToken:m.plan_token});
   assert(targetCheck?.ready===true&&targetCheck.clicked===false&&targetCheck.plan_tab_selected===true,
    'BUILD_PLAN_TAB_NOT_SELECTED');
   targetCheck={...targetCheck,initial_plan_tab_selected:false,plan_tab_selection:selection};
  }
  }catch(error){
   const reason=String(error?.message||error).slice(0,240);
   const refusal=recordBuildRefusal({root,m,e,binding,claim,planFile:planFiles[0],planSha256,
    reasonCode:reason,attempt:'PRE_CLICK',now});
   try{await driver?.close?.()}catch{}
   throw Error(refusal.recorded||refusal.duplicate?reason:'BUILD_REFUSAL_AUDIT_WRITE_FAILED_NO_RETRY');
  }
  const expectedToolbar=require('../core/cursor-model-profile.js').label(buildProfile(m));
  const resolvedModel=buildExpectedModel(m,root,binding,targetCheck);
  if(!resolvedModel){
   const refusal=recordBuildRefusal({root,m,e,binding,claim,planFile:planFiles[0],planSha256,
    reasonCode:'BUILD_MODEL_IDENTITY_UNVERIFIED_NO_RETRY',attempt:'PRE_CLICK',targetCheck,now});
   try{await driver?.close?.()}catch{}
   throw Error('BUILD_MODEL_IDENTITY_UNVERIFIED_NO_RETRY');
  }
  if(resolvedModel!==firstHook.PENDING&&binding.expected_model!==resolvedModel){
   if(expectedModel!==resolvedModel&&!firstHook.approvedModel(root,buildProfile(m)))
    throw Error('BUILD_MODEL_IDENTITY_MISMATCH_NO_RETRY');
   const updated={...binding,expected_model:resolvedModel,build_expected_model:resolvedModel,
    build_model_resolved:true,first_hook_pending:false,first_hook_profile_sha256:null};
   if(expectedModel===firstHook.PENDING)updated.build_hook_pending=false;
   writeBindingForTask(root,updated,{expectedSha:taskShaForCAS(root,m.task_token)});
   Object.assign(binding,updated);
   expectedModel=resolvedModel;
  }
  assert(targetCheck?.build_model===expectedToolbar,
   'BUILD_MODEL_LABEL_MISMATCH:'+JSON.stringify({expected:expectedToolbar,observed:targetCheck?.build_model}));
  assert(expectedModel===resolvedModel,
   'BUILD_MODEL_IDENTITY_MISMATCH:'+JSON.stringify({expected:expectedModel,
    approved:firstHook.approvedModel(root,buildProfile(m)),observed:resolvedModel,
    toolbar:targetCheck?.build_model}));
  const intentFile=path.join(root,'state','cursor-build-invocations',m.task_token+'.json');
  fs.mkdirSync(path.dirname(intentFile),{recursive:true});
  const intentCreatedAt=now().toISOString();
  const activationSurface=targetCheck.activation_surface||'PLAN_BREADCRUMB_BUILD';
  const inputDispatch=targetCheck.input_dispatch||'UNPROVEN';
  assert(activationSurface==='ORIGINAL_EDITOR_TOP_BUILD'&&inputDispatch==='CDP_MOUSE_TRUSTED_POINTER'&&
   targetCheck.element_click_count===0,'BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN');
  const intent={schema_version:1,task_id:m.task_id,task_token:m.task_token,plan_token:m.plan_token,
   status:'BUILD_CLICK_INTENT_NO_RETRY',no_retry:true,workspace:normalizedWorkspace,
   activation_surface:activationSurface,input_dispatch:inputDispatch,element_click_count:0,
   ...(poolLease?{worker_id:poolLease.resource.worker_id,project_id:poolLease.resource.project_id,
    controller_id:poolLease.resource.controller_id,identity_sha256:poolLease.lease.identity_sha256}:{}),
   ...(firstPickerProof?{first_hook_picker_proof:firstPickerProof,
    first_hook_profile_sha256:firstHook.profileHash(buildProfile(m))}:{}),
   conversation_id:claim.conversation_id,plan_generation_id:claim.generation_id,
   ...(revision?{reviewed_plan_generation_id:revision.generation_id}:{}),
   plan_expected_model:planExpectedModel,expected_model:expectedModel,expected_build_model_label:expectedToolbar,
   observed_build_model_label:targetCheck.build_model,
   build_mutation:writeProfiles.build.mutation,build_write_scope:writeProfiles.build.write_scope,
   ...(writeProfiles.build.frozen_sha256?{frozen_build_scope_sha256:writeProfiles.build.frozen_sha256}:{}),
   plan_file:planFiles[0],plan_sha256:planSha256,
   plan_ready_confirmation:accepted?binding.plan_ready_confirmation:autoConfirmed?'AUTOMATIC_WAKE_CONFIRMED':manualConfirmed?'MANUAL_USER_MESSAGE':
    'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN',
   created_at:intentCreatedAt,build_intent_record:'state/cursor-build-invocations/'+m.task_token+'.json',
   intent_data_root:root,build_intent_at:intentCreatedAt};
  assert(!Object.hasOwn(targetCheck.hit_evidence||{},'dom_click_used'),
   'BUILD_UNTRUSTED_DOM_CLICK_REFUSED_NO_RETRY');
  let fd;
  try{fd=fs.openSync(intentFile,'wx');fs.writeFileSync(fd,JSON.stringify(intent,null,2)+'\n','utf8');fs.fsyncSync(fd)}
  catch(error){if(error.code==='EEXIST')throw Error('BUILD_CLICK_ALREADY_CLAIMED_NO_RETRY');throw error}
  finally{if(fd!==undefined)fs.closeSync(fd)}
  if(binding.build_intent_at!==intentCreatedAt||binding.build_intent_file!==intent.build_intent_record){
   const updatedIntentBinding={...binding,build_intent_at:intentCreatedAt,
    build_intent_file:intent.build_intent_record,intent_data_root:root};
   try{writeBindingForTask(root,updatedIntentBinding,{expectedSha:taskShaForCAS(root,m.task_token)});
    Object.assign(binding,updatedIntentBinding)}catch{}
  }
  try{
  const result=await driver.invokePlanBuild({conversationId:claim.conversation_id,planFile:planFiles[0],
    planSha256,taskId:m.task_id,taskToken:m.task_token,planToken:m.plan_token});
  assert(result?.clicked===true,'BUILD_POINTER_ACTION_NOT_CONFIRMED_NO_RETRY');
  assert(result.activation_surface==='ORIGINAL_EDITOR_TOP_BUILD'&&
   result.input_dispatch==='CDP_MOUSE_TRUSTED_POINTER'&&result.element_click_count===0,
   'BUILD_ORIGINAL_EDITOR_TOP_CONTROL_UNPROVEN');
   // The adapter returned from the single click attempt; this is not submission proof.
   writeRuntime(intentFile,{...intent,status:'BUILD_CLICK_RETURNED_NO_RETRY',
    outcome:'GENERATION_START_UNVERIFIED',click_returned_at:now().toISOString(),
    target_check:targetCheck,click_evidence:result});
   const generationEvidence=buildGenerationEvidence||
    await readBuildGenerationEvidence(driver,result,{conversationId:claim.conversation_id,
     planGenerationId:revision?.generation_id||claim.generation_id,intentAt:intentCreatedAt,traceRoot});
   const generationStarted=generationEvidence?.generation_started===true&&
    generationEvidence.conversation_id===claim.conversation_id&&
    UUID.test(generationEvidence.generation_id||'')&&
    generationEvidence.generation_id!==claim.generation_id&&
    generationEvidence.generation_id!==revision?.generation_id&&
    Number.isFinite(Date.parse(generationEvidence.observed_at||''))&&
    Date.parse(generationEvidence.observed_at)>=Date.parse(intentCreatedAt);
   if(!generationStarted){
    writeRuntime(intentFile,{...intent,status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',
     outcome:'UNKNOWN_NO_GENERATION_START_PROOF',failed_at:now().toISOString(),
     target_check:targetCheck,click_evidence:result,
     generation_evidence:generationEvidence||{generation_started:false}});
    throw Error('BUILD_CLICK_UNCERTAIN_NO_RETRY');
   }
   writeRuntime(intentFile,{...intent,status:'BUILD_CLICK_SUBMITTED',outcome:'GENERATION_START_OBSERVED',
    submitted_at:now().toISOString(),target_check:targetCheck,click_evidence:result,
    generation_evidence:generationEvidence});
   try{
    const updatedConfirmed={...binding,build_generation_confirmed:true,
     build_generation_id:generationEvidence.generation_id,
     build_generation_observed_at:generationEvidence.observed_at,
     build_activation_surface:activationSurface};
    writeBindingForTask(root,updatedConfirmed,{expectedSha:taskShaForCAS(root,m.task_token)});
    Object.assign(binding,updatedConfirmed);
   }catch{}
   return {stage:'BUILD_CLICK_SUBMITTED_NO_RETRY',task_token:m.task_token,
    conversation_id:claim.conversation_id,plan_generation_id:claim.generation_id,
    generation_id:generationEvidence.generation_id,
    activation_surface:activationSurface,generation_confirmed:true,
    build_event_pending:true,no_retry:true,intent_file:intentFile};
 }catch(error){
  if(poolLease){
   if(poolLease.lease.browser_key||poolLease.lease.target_key||poolLease.lease.window_id||poolLease.lease.cdp_page_id){
    for(const field of ['browser_key','target_key','window_id','cdp_page_id']){
     if(poolLease.lease[field]&&e[field]&&poolLease.lease[field]!==e[field])
      throw Error('POOL_TARGET_IDENTITY_MISMATCH');
    }
   }
   poolStore.markSlotUnknown(root,poolIdentityFromManifest(root,e,poolLease.resource),
    {reason_code:'BUILD_CLICK_UNCERTAIN'});
  }
   const current=readMaybe(intentFile);
   writeRuntime(intentFile,{...intent,...(current?.click_evidence?{click_evidence:current.click_evidence,
    target_check:current.target_check,click_returned_at:current.click_returned_at}:{}),
    ...(current?.outcome?{outcome:current.outcome,generation_evidence:current.generation_evidence}:{}),
    status:'BUILD_CLICK_UNCERTAIN_NO_RETRY',outcome:current?.outcome||'UNKNOWN_NO_RETRY',
    failed_at:now().toISOString(),error:String(error?.message||error).slice(0,240)});
  throw Error('BUILD_CLICK_UNCERTAIN_NO_RETRY');
 }finally{try{await driver?.close?.()}catch{}}
}
async function invokeBuildOnce(m,e,options={}){
 assertDynamicPoolInitialized(options.root||ROOT);
 if(e?.executor==='agy-cli')return invokeAgyBuildOnce(m,e,options);
 const lease=runtimeQuiescence.acquireAdmission(options.root||ROOT,'controller-dispatch-task:invoke-build');
 try{return await invokeBuildOnceUnlocked(m,e,options)}finally{lease.release()}
}
// Invoke the existing receiver through its supported stdin interface. Never retry
// an uncertain child result or expose the event in process arguments.
function consumeReviewedHook(event,{dataRoot,traceRoot}){
 const env={...process.env,CONTROLLER_LOOP_ROOT:dataRoot};
 if(traceRoot)env.CONTROLLER_LOOP_TRACE_ROOT=traceRoot;
 const result=cp.spawnSync(process.execPath,[path.join(CODE_ROOT,'src','watchers','cursor-hook-wake-consumer.js')],{
  input:JSON.stringify(event),encoding:'utf8',windowsHide:true,timeout:800000,maxBuffer:1024*1024,env,cwd:CODE_ROOT});
 if(result.error||result.status!==0)return {status:'FIRST_HOOK_RECEIVER_OUTCOME_UNKNOWN_NO_RETRY'};
 try{return JSON.parse(result.stdout)}catch{return {status:'FIRST_HOOK_RECEIVER_OUTCOME_UNKNOWN_NO_RETRY'}}
}
function reviewFirstHook(m,e,{root=ROOT,traceRoot,phase,conversationId,generationId,threadId,turnId,candidateSha,controllerConfirmed,
 consumeFn=consumeReviewedHook,reviewOnly=false}){
 const prepared=runtimeQuiescence.withAdmission(root,'controller-dispatch-task:review-first-hook',()=>{
 const b=bindingForTask(root,m.task_token);
  assert(b?.codex_thread_id===threadId&&firstHookEnabled(m,phase),'FIRST_HOOK_REVIEW_TARGET_MISMATCH');
  assert(claimRows(root,m.task_token).filter(c=>c.phase===phase).length===0,'FIRST_HOOK_CLAIM_EXISTS_NO_RETRY');
  const proof=firstHook.reviewEvidence({root,traceRoot,m,e,b,phase,conversationId,generationId,
   reviewTurnId:turnId,controllerConfirmed});
  assert(firstHook.sha(JSON.stringify(proof.candidate))===candidateSha,'FIRST_HOOK_CANDIDATE_REVIEW_MISMATCH');
  if(reviewOnly){
   assert(phase==='PlanReady'&&proof.candidate.provenance?.source==='RECORDED_CURSOR_RESPONSE_PROJECTION',
    'FIRST_HOOK_REVIEW_ONLY_SOURCE_INVALID');
   const committed=reviewedPlan({root,m,e,binding:b,expectedModel:proof.model});
   assert(committed.conversation_id===conversationId&&committed.generation_id===generationId,
    'FIRST_HOOK_REVIEW_ONLY_COLLECTION_MISMATCH');
  }
  const mapping={schema_version:1,status:'CONTROLLER_REVIEWED_FIRST_HOOK',profile_sha256:firstHook.profileHash(proof.profile),
   model:proof.model,task_id:m.task_id,task_token:m.task_token,plan_token:m.plan_token,phase,
   conversation_id:conversationId,generation_id:generationId,codex_thread_id:threadId,
   review_turn_id:turnId,evidence_sha256:proof.evidence_sha256,
   observed_context:proof.candidate&&proof.picker?.observed_context||null,reviewed_at:new Date().toISOString()};
  const mf=firstHook.mappingFile(root,proof.profile);
  try{firstHook.once(mf,mapping)}catch(error){
   if(error.code!=='EEXIST')throw error;
   const existing=readMaybe(mf);
   assert(firstHook.approvedModel(root,proof.profile)===proof.model&&existing.task_id===m.task_id&&
    existing.task_token===m.task_token&&existing.phase===phase&&existing.conversation_id===conversationId&&
    existing.generation_id===generationId&&existing.codex_thread_id===threadId&&
    existing.review_turn_id===turnId&&existing.evidence_sha256===proof.evidence_sha256,'FIRST_HOOK_MAPPING_CONFLICT');
  }
  const expected={...b,expected_model:proof.model,first_hook_pending:false,first_hook_profile_sha256:null,
   ...(reviewOnly?{conversation_id:conversationId,plan_ready_confirmation:'REVIEWED_COMMITTED_PLAN_NO_WAKE'}:{}),
   ...(phase==='PlanReady'?{plan_expected_model:proof.model}:{build_expected_model:proof.model})};
   writeBindingForTask(root,expected,{expectedSha:taskShaForCAS(root,m.task_token)});
  if(reviewOnly)return {reviewOnly:true,model:proof.model,evidence_sha256:proof.evidence_sha256};
  const intentFile=firstHook.file(root,'replay-intents',m.task_token,phase);
  try{firstHook.once(intentFile,{status:'SAME_EVENT_REVIEW_REPLAY_INTENT_NO_RETRY',
   evidence_sha256:proof.evidence_sha256,conversation_id:conversationId,generation_id:generationId});}
  catch(error){if(error.code==='EEXIST')throw Error('FIRST_HOOK_REPLAY_ALREADY_CLAIMED_NO_RETRY');throw error}
  return {event:proof.candidate.event,model:proof.model,evidence_sha256:proof.evidence_sha256};
 });
 if(prepared.reviewOnly)return {stage:'FIRST_HOOK_REVIEW_RECORDED_NO_SEND',...prepared,no_retry:true};
 const result=consumeFn(prepared.event,{dataRoot:root,traceRoot});
 return {stage:'FIRST_HOOK_REVIEW_RECORDED',model:prepared.model,evidence_sha256:prepared.evidence_sha256,
  replay_status:result.status,no_retry:true};
}
function continueFirstHook(m,e,{root=ROOT,traceRoot,phase,conversationId,generationId,threadId,turnId,
 controllerConfirmed,consumeFn=consumeReviewedHook}){
 const prepared=runtimeQuiescence.withAdmission(root,'controller-dispatch-task:continue-first-hook',()=>{
 const b=bindingForTask(root,m.task_token),profile=phase==='PlanReady'?planProfile(m):buildProfile(m);
  assert(controllerConfirmed===true&&UUID.test(turnId||'')&&b?.codex_thread_id===threadId&&
   firstHookEnabled(m,phase)&&b.phase===phase&&b.task_token===m.task_token,
   'FIRST_HOOK_REVIEW_TARGET_MISMATCH');
  const model=firstHook.approvedModel(root,profile),mapping=readMaybe(firstHook.mappingFile(root,profile));
  assert(model&&mapping.task_id===m.task_id&&mapping.task_token===m.task_token&&mapping.plan_token===m.plan_token&&
   mapping.phase===phase&&mapping.conversation_id===conversationId&&mapping.generation_id===generationId&&
   mapping.codex_thread_id===threadId&&mapping.review_turn_id===turnId,'FIRST_HOOK_APPROVAL_MISMATCH');
  assert(claimRows(root,m.task_token).filter(c=>c.phase===phase).length===0,'FIRST_HOOK_CLAIM_EXISTS_NO_RETRY');
  assert(b.expected_model===model||(b.expected_model===firstHook.PENDING&&b.first_hook_pending===true),
   'FIRST_HOOK_BINDING_CHANGED_NO_RETRY');
  const pending={...b,expected_model:firstHook.PENDING,first_hook_pending:true,
   first_hook_profile_sha256:firstHook.profileHash(profile)};
  const proof=firstHook.reviewEvidence({root,traceRoot,m,e,b:pending,phase,conversationId,generationId,
   reviewTurnId:turnId,controllerConfirmed:true});
  assert(proof.evidence_sha256===mapping.evidence_sha256&&proof.model===model,'FIRST_HOOK_REVIEW_EVIDENCE_CHANGED');
  try{firstHook.once(firstHook.file(root,'recovery-intents',m.task_token,phase),{
   status:'NO_CLAIM_VERIFIED_CONTINUATION_INTENT_NO_RETRY',evidence_sha256:proof.evidence_sha256,
   conversation_id:conversationId,generation_id:generationId,review_turn_id:turnId});}
  catch(error){if(error.code==='EEXIST')throw Error('FIRST_HOOK_RECOVERY_ALREADY_CLAIMED_NO_RETRY');throw error}
  if(b.expected_model===firstHook.PENDING){
  writeBindingForTask(root,{...b,expected_model:model,first_hook_pending:false,first_hook_profile_sha256:null,
   ...(phase==='PlanReady'?{plan_expected_model:model}:{build_expected_model:model})},{expectedSha:taskShaForCAS(root,m.task_token)});
  }
  return proof.candidate.event;
 });
 const result=consumeFn(prepared,{dataRoot:root,traceRoot});
 return {stage:'FIRST_HOOK_CONTINUATION_ATTEMPTED',replay_status:result.status,no_retry:true};
}
function matchesRecoveredReviewSha(binding,reviewSha,allowBind=false){
 return !!binding&&typeof binding==='object'&&!Array.isArray(binding)&&
  typeof reviewSha==='string'&&/^[A-F0-9]{64}$/.test(reviewSha)&&
  (binding?.plan_review_sha256===reviewSha||(allowBind===true&&binding?.plan_review_sha256==null));
}
function safePlanToken(value){return typeof value==='string'&&TOKEN.test(value)}
function routingAdvice(m,e){
 const profiles=phaseProfiles(m);
 const cautions=[];
 if(e.mode==='Agent'&&e.mutation==='READ_ONLY')
  cautions.push('READ_ONLY Agent is NOT native Ask. Prefer Ask for evidence-gathering or Plan for architecture; use audited Agent only if formal lifecycle is justified.');
 if(e.mode==='Plan'&&!['Extra High','Max'].includes(profiles.plan.reasoning))
  cautions.push('For consequential architecture planning, consider Extra High or Max; High remains valid for bounded evidence gathering.');
 if(e.mode!=='Agent')
  cautions.push('Native '+e.mode+' dispatched through run still creates a formal Token/Batch and needs Handoff/Collection/Review. For informal exploration use the verified Cursor native mode without a formal task.');
 return {selected_mode:e.mode,model_profile:profiles.plan,plan_model_profile:profiles.plan,
  build_model_profile:profiles.build,effort:profiles.plan.reasoning,model:profiles.plan.model,
  context:profiles.plan.context,fast:profiles.plan.fast,why:GUIDE[e.mode],cautions};
}
async function main(argv,options={}){
 const [action,token]=argv;
 if(!/^(inspect|validate|check|list|read)(-|$)/.test(action||'')&&action!=='settle-stopped-writer-slot')
  require('../core/stopped-writer-recovery.js').assertTaskNotFenced(ROOT,token);
 if(action==='isolated-deputy-dispatch'){
  if((argv.length!==2&&!(argv.length===3&&argv[2]==='--execute'))||
     typeof token!=='string'||!token.trim()){
   return {ok:false,code:'ISOLATED_DEPUTY_CLI_USAGE',
    usage:'node src/dispatch/controller-dispatch-task.js isolated-deputy-dispatch INPUT_JSON_PATH [--execute]',
    no_retry:true};
  }
  let input;
  try{
   const st=fs.lstatSync(token);
   if(!st.isFile()||st.isSymbolicLink()||st.size===0||st.size>512*1024){
    return {ok:false,code:'ISOLATED_DEPUTY_INPUT_FILE_UNSAFE_NO_SEND',no_retry:true};
   }
   input=JSON.parse(fs.readFileSync(token,'utf8'));
  }catch(error){
   return {ok:false,
    code:error?.code==='ENOENT'?'ISOLATED_DEPUTY_INPUT_FILE_NOT_FOUND_NO_SEND':'ISOLATED_DEPUTY_INPUT_INVALID_NO_SEND',
    no_retry:true};
  }
  if(!input||typeof input!=='object'||Array.isArray(input)||
     (input.schema_version!==undefined&&input.schema_version!==1)){
   return {ok:false,code:'ISOLATED_DEPUTY_INPUT_INVALID_NO_SEND',no_retry:true};
  }
  const allowedInputKeys=new Set([
   'schema_version','messageId','message_id','dataRoot','data_root','manifest',
   'promptBody','prompt_body','switchEvidence','switch_evidence','execute',
   'receiptWaitTimeoutMs','receipt_wait_timeout_ms','receiptPollIntervalMs','receipt_poll_interval_ms'
  ]);
  for(const key of Object.keys(input)){
   if(!allowedInputKeys.has(key)){
    return {ok:false,code:'ISOLATED_DEPUTY_INPUT_KEY_INVALID_NO_SEND',no_retry:true};
   }
  }
  const pickAlias=(camel,snake)=>{
   if(input[camel]!==undefined&&input[snake]!==undefined&&
      JSON.stringify(input[camel])!==JSON.stringify(input[snake])){
    return {conflict:true};
   }
   return {conflict:false,value:input[camel]!==undefined?input[camel]:input[snake]};
  };
  const msgPick=pickAlias('messageId','message_id');
  const rootPick=pickAlias('dataRoot','data_root');
  const bodyPick=pickAlias('promptBody','prompt_body');
  const swPick=pickAlias('switchEvidence','switch_evidence');
  const waitPick=pickAlias('receiptWaitTimeoutMs','receipt_wait_timeout_ms');
  const pollPick=pickAlias('receiptPollIntervalMs','receipt_poll_interval_ms');
  if([msgPick,rootPick,bodyPick,swPick,waitPick,pollPick].some(x=>x.conflict)){
   return {ok:false,code:'ISOLATED_DEPUTY_INPUT_CONFLICT_NO_SEND',no_retry:true};
  }
  if(rootPick.value!==undefined&&(typeof rootPick.value!=='string'||!rootPick.value.trim())){
   return {ok:false,code:'ISOLATED_DATA_ROOT_REQUIRED_NO_SEND',no_retry:true};
  }
  if(!options.dataRoot&&process.env.CONTROLLER_LOOP_ROOT&&rootPick.value!==undefined&&
     canonicalWorkspacePath(rootPick.value)!==canonicalWorkspacePath(process.env.CONTROLLER_LOOP_ROOT)){
   return {ok:false,code:'ISOLATED_DEPUTY_DATA_ROOT_CONFLICT_NO_SEND',no_retry:true};
  }
  if((waitPick.value!==undefined&&(!Number.isSafeInteger(waitPick.value)||waitPick.value<0))||
     (pollPick.value!==undefined&&(!Number.isSafeInteger(pollPick.value)||pollPick.value<=0))){
   return {ok:false,code:'ISOLATED_DEPUTY_INPUT_INVALID_NO_SEND',no_retry:true};
  }
  if(input.execute!==undefined&&typeof input.execute!=='boolean'){
   return {ok:false,code:'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND',no_retry:true};
  }
  const optInExecute=input.execute===true||(input.execute===undefined&&argv[2]==='--execute');
  const dataRoot=options.dataRoot??rootPick.value??ROOT;
  const {dispatchIsolatedDeputyTask}=require('./shadow-controller-worker-adapter.js');
  return dispatchIsolatedDeputyTask({
   messageId:msgPick.value,
   dataRoot,
   manifest:input.manifest,
   promptBody:bodyPick.value,
   switchEvidence:swPick.value,
   execute:optInExecute,
   ...(options.now?{now:options.now}:{}),
   ...(options.runRunnerFn?{runRunnerFn:options.runRunnerFn}:{}),
   ...(options.codeRoot?{codeRoot:options.codeRoot}:{}),
   ...(options.hookAdapter?{hookAdapter:options.hookAdapter}:{}),
   ...(options.trustedRepo!==undefined?{trustedRepo:options.trustedRepo}:{}),
   ...(options.verifyPinnedRuntimeFn?{verifyPinnedRuntimeFn:options.verifyPinnedRuntimeFn}:{}),
   ...(options.requirePinnedRuntime!==undefined?{requirePinnedRuntime:options.requirePinnedRuntime}:{}),
   ...(options.productionRoot!==undefined?{productionRoot:options.productionRoot}:{}),
   ...(waitPick.value!==undefined?{receiptWaitTimeoutMs:waitPick.value}:{}),
   ...(pollPick.value!==undefined?{receiptPollIntervalMs:pollPick.value}:{})
  });
 }
 if(action==='inspect-accepted-recovered-agy-lease'||action==='resume-accepted-recovered-agy-lease'||
    action==='bind-reviewed-recovered-agy-plan'){
  const bindReview=action==='bind-reviewed-recovered-agy-plan';
  const resume=action==='resume-accepted-recovered-agy-lease';
  assert(TOKEN.test(token||'')&&argv.length===((resume||bindReview)?4:3)&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   (!(resume||bindReview)||argv[3]==='CONTROLLER_CONFIRMED'),
   'USAGE: inspect-accepted-recovered-agy-lease TOKEN REVIEW_SHA | resume-accepted-recovered-agy-lease TOKEN REVIEW_SHA CONTROLLER_CONFIRMED | bind-reviewed-recovered-agy-plan TOKEN REVIEW_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:'+action,()=>{
   const {resource,lease}=assertPoolLease(ROOT,e);
   const identity=poolStore.verifyIdentity(ROOT,poolIdentityFromManifest(ROOT,e,resource));
   const lock=poolStore.readWorkspaceLock(ROOT,e.workspace);
   assert(identity.ok&&lock&&lock.worker_id===lease.worker_id&&lock.task_token===token&&
    lock.lease_epoch===lease.lease_epoch,'ACCEPTED_RECOVERED_AGY_LEASE_IDENTITY_MISMATCH_NO_RETRY');
   const verify=()=>{
    const file=dir=>path.join(ROOT,dir,token+'.json');
    const binding=readTaskBinding(ROOT,token),journal=readEffectiveAgyPlan(ROOT,token,m);
    const state=readMaybe(file('state')),runtime=readMaybe(file('state/dispatch-auto-runtime'));
    const intent=readMaybe(file('state/dispatch-auto')),collection=readMaybe(file('collections'));
    const review=readMaybe(file('reviews')),dispatch=readEffectiveAgyDispatch(ROOT,token,m);
    const envSha=shaFile(file('envelopes')),reviewSha=shaFile(file('reviews'));
    assert(e.executor==='agy-cli'&&e.mode==='Plan'&&lease.state==='UNKNOWN'&&
     lease.unknown_reason_code==='AGY_RESPONSE_TOKEN_MISMATCH'&&lease.no_retry===true&&
     binding?.executor==='agy-cli'&&binding.state==='ARMED'&&binding.no_retry===true&&
     ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.task_id===m.task_id&&
     binding.task_token===token&&binding.plan_token===m.plan_token&&
     canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(e.workspace)&&
     journal?.recovery_evidence_file&&journal.status==='COMPLETED'&&journal.submission_state==='SUBMITTED'&&
     binding.conversation_id===journal.conversation_id&&binding.plan_local_invocation_id===journal.local_invocation_id&&
     binding.plan_sha256===journal.plan_sha256&&state?.state==='CONTROLLER_READY'&&
     state.collection_commit?.status==='COMMITTED'&&state.collection_sha256===shaFile(file('collections'))&&
     state.collection_commit.collection_sha256===state.collection_sha256&&
     collection?.task_token===token&&collection.identity?.conversation_id===journal.conversation_id&&
     collection.identity?.local_invocation_id===journal.local_invocation_id&&
     collection.plan_artifact?.sha256===journal.plan_sha256&&review?.decision==='ACCEPTED'&&
     review.task_id===m.task_id&&review.task_token===token&&review.collection_sha256===state.collection_sha256&&
     reviewSha===argv[2]&&matchesRecoveredReviewSha(binding,reviewSha,bindReview)&&
     dispatch?.status==='AGY_PUBLIC_RESULT_VERIFIED'&&dispatch.conversation_id===journal.conversation_id&&
     dispatch.envelope_sha256===envSha&&intent?.status==='SEND_INTENT_NO_AUTO_RETRY'&&
     intent.task_id===m.task_id&&intent.envelope_sha256===envSha&&intent.worker_id===lease.worker_id&&
     runtime?.status==='DECISION_REQUIRED'&&runtime.runner_exit_code===2&&runtime.runner_exited_at&&
     runtime.envelope_sha256===envSha&&!fs.existsSync(path.join(ROOT,'state','agy-build-invocations',token+'.json'))&&
     !fs.existsSync(path.join(ROOT,'state','agy-cli',token+'.build.json'))&&
     !fs.existsSync(path.join(ROOT,'collections',token+'.build.json'))&&claimRows(ROOT,token).length===0,
     'ACCEPTED_RECOVERED_AGY_LEASE_PROOF_MISMATCH');
    const base=derivedScope.baseline(e.workspace),occupancy=probeOperatorArchiveOccupancy(ROOT,token);
    verifyAgyRecoveryWorkspace(ROOT,token,binding,base,journal.baseline_head);
    assert(occupancy.matching_task_process_count===0&&occupancy.shared_ui_lease_available===true,
     'ACCEPTED_RECOVERED_AGY_LEASE_NOT_STOPPED');
    return {task_id:m.task_id,task_token:token,plan_sha256:journal.plan_sha256,
     conversation_id:journal.conversation_id,local_invocation_id:journal.local_invocation_id,
     review_sha256:reviewSha,collection_sha256:state.collection_sha256,occupancy,no_retry:true};
   };
   if(bindReview){
    const binding=readTaskBinding(ROOT,token),proof=verify();
    assert(binding.phase==='PlanReady','REVIEWED_RECOVERED_AGY_PLAN_PHASE_MISMATCH_NO_RETRY');
    if(binding.plan_review_sha256!==proof.review_sha256){
     const next={...binding,plan_review_sha256:proof.review_sha256,
      recovered_plan_review_proof:{schema_version:1,task_token:token,task_id:m.task_id,
       conversation_id:proof.conversation_id,local_invocation_id:proof.local_invocation_id,
       plan_sha256:proof.plan_sha256,collection_sha256:proof.collection_sha256,
       review_sha256:proof.review_sha256,prior_binding_sha256:bindingDigest(binding),
       lease_epoch:lease.lease_epoch,no_retry:true}};
     writeTaskBinding(ROOT,next,{expectedTaskSha256:bindingDigest(binding),skipCompatPointer:true});
    }
    return {ok:true,stage:'REVIEWED_RECOVERED_AGY_PLAN_BOUND_NO_SEND',proof,no_retry:true};
   }
   if(!resume)return {ok:true,stage:'ACCEPTED_RECOVERED_AGY_LEASE_INSPECTED_NO_SEND',proof:verify(),no_retry:true};
   return poolStore.resumeReviewedAgyLease(ROOT,poolIdentityFromManifest(ROOT,e,resource),{
    confirmation:'CONTROLLER_CONFIRMED',verify
   });
  });
 }
 if(action==='resume-reviewed-agy-lease'){
  assert(TOKEN.test(token||'')&&argv.length===4&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   argv[3]==='CONTROLLER_CONFIRMED','USAGE: resume-reviewed-agy-lease TOKEN SUPPLEMENT_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:resume-reviewed-agy-lease',()=>{
   const {resource}=assertPoolLease(ROOT,e);
   return poolStore.resumeReviewedAgyLease(ROOT,poolIdentityFromManifest(ROOT,e,resource),{
    confirmation:'CONTROLLER_CONFIRMED',verify:(lease)=>{
     const binding=readTaskBinding(ROOT,token),journal=readEffectiveAgyPlan(ROOT,token,m);
     const supplement=agySupplement.readSupplement({root:ROOT,m,e,binding});
     assert(binding?.executor==='agy-cli'&&binding.state==='ARMED'&&binding.no_retry===true&&
      ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.conversation_id===journal.conversation_id&&
      binding.plan_local_invocation_id===journal.local_invocation_id&&journal.recovery_evidence_file&&
      supplement?.sha256===argv[2]&&!fs.existsSync(path.join(ROOT,'state','agy-build-invocations',token+'.json')),
      'REVIEWED_AGY_LEASE_PROOF_MISMATCH');
     const status=cp.spawnSync('git',['-C',e.workspace,'status','--porcelain=v1','--untracked-files=all'],
      {encoding:'utf8',windowsHide:true,timeout:15000});
     assert(status.status===0&&!status.stdout.trim(),'REVIEWED_AGY_WORKSPACE_CHANGED');
     return {task_id:m.task_id,task_token:token,plan_sha256:journal.plan_sha256,
      conversation_id:journal.conversation_id,local_invocation_id:journal.local_invocation_id,
      supplement_sha256:supplement.sha256,occupancy:probeOperatorArchiveOccupancy(ROOT,token)};
    }});
  });
 }
 if(action==='bind-recovered-agy-plan'){
  assert(TOKEN.test(token||'')&&argv.length===5&&[argv[2],argv[3]].every(x=>/^[A-F0-9]{64}$/.test(x||''))&&
   argv[4]==='CONTROLLER_CONFIRMED','USAGE: bind-recovered-agy-plan TOKEN PLAN_SHA COLLECTION_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:bind-recovered-agy-plan',()=>{
   const binding=readTaskBinding(ROOT,token),journal=readEffectiveAgyPlan(ROOT,token,m);
   const dispatch=readEffectiveAgyDispatch(ROOT,token,m);
   const cpFile=path.join(ROOT,'collections',token+'.json'),state=readMaybe(path.join(ROOT,'state',token+'.json'));
   const collection=readMaybe(cpFile);
   assert(binding?.executor==='agy-cli'&&binding.state==='ARMED'&&binding.phase==='PlanReady'&&binding.no_retry===true&&
    binding.task_id===m.task_id&&binding.plan_token===m.plan_token&&
    canonicalWorkspacePath(binding.expected_workspace)===canonicalWorkspacePath(e.workspace)&&
    journal?.recovery_evidence_file&&journal.plan_sha256===argv[2]&&dispatch?.status==='AGY_PUBLIC_RESULT_VERIFIED'&&
    state?.state==='CONTROLLER_READY'&&state.collection_commit?.status==='COMMITTED'&&
    state.collection_sha256===argv[3]&&shaFile(cpFile)===argv[3]&&
    collection?.task_token===token&&collection.identity?.conversation_id===journal.conversation_id&&
    collection.identity?.local_invocation_id===journal.local_invocation_id&&collection.plan_artifact?.sha256===argv[2]&&
    (!binding.conversation_id||binding.conversation_id===journal.conversation_id)&&
    (!binding.plan_local_invocation_id||binding.plan_local_invocation_id===journal.local_invocation_id)&&
    !fs.existsSync(path.join(ROOT,'state','agy-build-invocations',token+'.json')),
    'AGY_RECOVERED_PLAN_BINDING_MISMATCH_NO_RETRY');
   const next={...binding,conversation_id:journal.conversation_id,plan_local_invocation_id:journal.local_invocation_id,
    plan_provider_generation_id:journal.provider_generation_id??null,plan_file:journal.plan_file,plan_sha256:journal.plan_sha256};
   writeTaskBinding(ROOT,next,{expectedTaskSha256:bindingDigest(binding),skipCompatPointer:true});
   return {ok:true,token,stage:'RECOVERED_AGY_PLAN_BOUND',conversation_id:journal.conversation_id,
    local_invocation_id:journal.local_invocation_id,plan_sha256:journal.plan_sha256,no_retry:true};
  });
 }
 if(action==='inspect-agy-partial-handoff'){
  assert(TOKEN.test(token||'')&&argv.length===2,'USAGE: inspect-agy-partial-handoff TOKEN');
  const {m,e}=load(token);
  return {ok:true,token,...inspectAgyPartialHandoff(m,e)};
 }
 if(action==='retain-agy-partial-handoff'){
  assert(TOKEN.test(token||'')&&argv.length===4&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   argv[3]==='CONTROLLER_CONFIRMED','USAGE: retain-agy-partial-handoff TOKEN EVENTS_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:retain-agy-partial-handoff',()=>
   ({ok:true,token,...retainAgyPartialHandoffRecord(m,e,argv[2])}));
 }
 if(action==='recover-agy-visible-plan'){
  assert(TOKEN.test(token||'')&&argv.length===4&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   argv[3]==='CONTROLLER_CONFIRMED','USAGE: recover-agy-visible-plan TOKEN RESPONSE_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:recover-agy-visible-plan',()=>{
   const binding=readTaskBinding(ROOT,token);
   if(binding?.derived_scope_base){
    const frozen=derivedScope.readBase(ROOT,token,binding);
    if(frozen.dirty.length){
     const {lease}=assertPoolLease(ROOT,e);
     const locks=poolStore.readWorkspaceLocks(ROOT).filter(l=>
      l.worker_id===lease.worker_id||canonicalWorkspacePath(l.workspace_path)===canonicalWorkspacePath(e.workspace));
     const runtime=readMaybe(path.join(ROOT,'state','dispatch-auto-runtime',token+'.json'));
     const intent=readMaybe(path.join(ROOT,'state','dispatch-auto',token+'.json'));
     const occupancy=probeOperatorArchiveOccupancy(ROOT,token);
     assert(lease.state==='UNKNOWN'&&lease.no_retry===true&&lease.unknown_reason_code==='AGY_RESPONSE_TOKEN_MISMATCH'&&
      locks.length===1&&locks[0].worker_id===lease.worker_id&&locks[0].task_token===token&&
      locks[0].lease_epoch===lease.lease_epoch&&runtime?.task_token===token&&runtime.task_id===m.task_id&&
      runtime.status==='DECISION_REQUIRED'&&runtime.runner_exit_code===2&&runtime.runner_exited_at&&
      runtime.no_retry===true&&runtime.receipt_missing===true&&intent?.task_id===m.task_id&&
      intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&intent.worker_id===lease.worker_id&&
      runtime.envelope_sha256===shaFile(path.join(ROOT,'envelopes',token+'.json'))&&
      intent.envelope_sha256===runtime.envelope_sha256&&
      occupancy.matching_task_process_count===0,
      'AGY_DIRTY_RECOVERY_STOPPED_LEASE_NOT_PROVEN');
    }
   }
   return {ok:true,token,...recoverAgyPublicPlan(ROOT,token,{...m,workspace:e.workspace},
    binding,derivedScope.baseline,argv[2])};
  });
 }
 if(action==='recover-agy-build-tool-error'){
  assert(TOKEN.test(token||'')&&argv.length===4&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   argv[3]==='CONTROLLER_CONFIRMED','USAGE: recover-agy-build-tool-error TOKEN EVENTS_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:recover-agy-build-tool-error',()=>
   ({ok:true,token,...recoverAgyBuildToolError(m,e,argv[2])}));
 }
 if(action==='recover-agy-build-edit-tool-error'){
  assert(TOKEN.test(token||'')&&argv.length===5&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   /^[A-F0-9]{64}$/.test(argv[3]||'')&&argv[4]==='CONTROLLER_CONFIRMED',
   'USAGE: recover-agy-build-edit-tool-error TOKEN EVENTS_SHA ARTIFACTS_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:recover-agy-build-edit-tool-error',()=>
   ({ok:true,token,...recoverAgyBuildEditToolError(m,e,argv[2],argv[3])}));
 }
 if(action==='review-agy-plan-supplement'){
  assert(TOKEN.test(token||'')&&argv.length===8&&argv[7]==='CONTROLLER_CONFIRMED'&&
   [argv[2],argv[3],argv[4],argv[6]].every(x=>/^[A-F0-9]{64}$/.test(x||'')),
   'USAGE: review-agy-plan-supplement TOKEN PLAN_SHA COLLECTION_SHA REVIEW_SHA SPEC_FILE SPEC_SHA CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return runtimeQuiescence.withAdmission(ROOT,'controller-dispatch-task:review-agy-plan-supplement',()=>
   ({ok:true,token,...agySupplement.createSupplement({root:ROOT,m,e,binding:readTaskBinding(ROOT,token)},
    {planSha:argv[2],collectionSha:argv[3],reviewSha:argv[4],specFile:argv[5],specSha:argv[6],confirmed:true})}));
 }
 if(action==='resume-unstarted-plan'){
  assert(argv.length===4&&TOKEN.test(token||'')&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   argv[3]==='CONTROLLER_CONFIRMED','USAGE: resume-unstarted-plan TOKEN RUNTIME_SHA256 CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  const result=resumeUnstartedPlan(m,e,argv[2]);
  return {ok:result.stage==='SUBMISSION_STARTED',token,...result};
 }
 if(action==='guide'&&argv.length===1)return {ok:true,stage:'READ_ONLY_MODE_GUIDE',modes:GUIDE,
  effort:'None/Low for small specified edits; Medium for genuine mid-level uncertainty; High for deep bounded research; Extra High/Max for consequential high-uncertainty decisions.',
  dimensions:'Cursor mode, model, reasoning effort, context (e.g. 300K vs 1M), and Fast are independent.',
  formal_task:{runner_repository_workspace_id:'multiagent-loop',
   task_workspace_registry_ids:workspaceIds(),
   input_manifest:path.join(ROOT,'dispatch-plans','<TOKEN>.json'),
   input_prompt:path.join(ROOT,'dispatch-prompts','<TOKEN>.md'),
   generated_contract:'plan <TOKEN> returns a derived contract on stdout; it does not replace or write either input file.',
   actions:['plan <TOKEN>','prepare <TOKEN>','preflight <TOKEN>','run <TOKEN>'],
   distinction:'task_id is the human-readable hyphenated ID; Runner commands use the exact registered task_token.'},
  dispatch:'Use mode in manifest only for a task needing formal Batch/Token; omit mode for legacy Agent. Do not submit example tokens.'};
 if(action==='inspect-frozen-existing-scope'){
  assert(TOKEN.test(token||'')&&argv.length===2,'USAGE: inspect-frozen-existing-scope TOKEN');
  const {m,e}=load(token);
  return {ok:true,...reviewFrozenExistingScope(ROOT,m,e,null,null,false)};
 }
 if(action==='review-frozen-existing-scope'){
  assert(TOKEN.test(token||'')&&argv.length===5&&/^[A-F0-9]{64}$/.test(argv[2]||'')&&
   /^[A-F0-9]{64}$/.test(argv[3]||'')&&argv[4]==='CONTROLLER_REVIEWED_FROZEN_EXISTING_SCOPE',
   'USAGE: review-frozen-existing-scope TOKEN REVIEW_SHA SCOPE_SHA CONTROLLER_REVIEWED_FROZEN_EXISTING_SCOPE');
  const {m,e}=load(token);
  return {ok:true,stage:'FROZEN_EXISTING_SCOPE_APPROVED',proof:reviewFrozenExistingScope(ROOT,m,e,argv[2],argv[3],true)};
 }
 if(action==='review-frozen-driver-bootstrap'){
  assert(TOKEN.test(token||'')&&argv.length===5&&/^[0-9a-f]{40}$/.test(argv[2]||'')&&
   /^[0-9a-f]{64}$/i.test(argv[3]||'')&&argv[4]==='CONTROLLER_REVIEWED_DRIVER_BOOTSTRAP',
   'USAGE: review-frozen-driver-bootstrap TOKEN HEAD FROZEN_SHA CONTROLLER_REVIEWED_DRIVER_BOOTSTRAP');
   const {m}=load(token),binding=bindingForTask(ROOT,token);
  assert(binding?.task_token===token&&binding.task_id===m.task_id&&binding.phase==='BuildComplete','BOOTSTRAP_BINDING_MISMATCH');
  return {ok:true,proof:derivedScope.approveDriverBootstrap(ROOT,token,binding,argv[2],argv[3])};
 }
 if(action==='freeze-build-scope'){
  assert(TOKEN.test(token||'')&&(argv.length===3||(argv.length===5&&/^[0-9a-f]{40}$/.test(argv[3]||'')&&argv[4]==='CONTROLLER_REVIEWED_BOOTSTRAP'))&&/^[0-9a-f]{64}$/i.test(argv[2]||''),
   'USAGE: freeze-build-scope TOKEN ACCEPTED_REVIEW_SHA256');
  const {m,e}=load(token);
  const frozen=freezeBuildScope(m,e,argv[2],{bootstrapHead:argv[3]||null});
  return {ok:true,stage:'BUILD_SCOPE_FROZEN',token,plan_sha256:frozen.plan_sha256,
   file_count:frozen.proposal.files.length,record_sha256:shaFile(derivedScope.frozenPath(ROOT,token))};
 }
 if(action==='continue-first-hook'){
  assert(argv.length===8&&TOKEN.test(token||'')&&['PlanReady','BuildComplete'].includes(argv[2])&&
   argv[7]==='CONTROLLER_CONFIRMED','USAGE: continue-first-hook TOKEN PHASE CONVERSATION GENERATION THREAD REVIEW_TURN CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return {ok:true,token,...continueFirstHook(m,e,{phase:argv[2],conversationId:argv[3],generationId:argv[4],
   threadId:argv[5],turnId:argv[6],controllerConfirmed:true})};
 }
 if(action==='notify-first-hook'){
  assert(argv.length===5&&TOKEN.test(token||'')&&['PlanReady','BuildComplete'].includes(argv[2]),
   'USAGE: notify-first-hook TOKEN PHASE CONVERSATION GENERATION');
   const {m}=load(token),b=bindingForTask(ROOT,token);
  assert(b?.task_token===token&&b.task_id===m.task_id&&b.phase===argv[2]&&
   firstHookEnabled(m,argv[2]),'FIRST_HOOK_REVIEW_TARGET_MISMATCH');
  return {ok:true,...require('../dispatcher/first-hook-notice.js').notifyFirstHook(ROOT,b,argv[2],argv[3],argv[4])};
 }
 if(action==='inspect-first-hook'){
  assert(argv.length===5&&TOKEN.test(token||'')&&['PlanReady','BuildComplete'].includes(argv[2]),
   'USAGE: inspect-first-hook TOKEN PHASE CONVERSATION GENERATION');
   const {m,e}=load(token),b=bindingForTask(ROOT,token);
  assert(firstHookEnabled(m,argv[2]),'FIRST_HOOK_OPT_IN_REQUIRED');
  const p=firstHook.reviewEvidence({root:ROOT,m,e,b,phase:argv[2],conversationId:argv[3],generationId:argv[4],inspectOnly:true});
  return {ok:true,stage:'FIRST_HOOK_REVIEW_REQUIRED_NO_SEND',model:p.model,profile:p.profile,
   picker:p.picker,model_family_matches:p.familyMatches,candidate_sha256:firstHook.sha(JSON.stringify(p.candidate)),evidence_sha256:p.evidence_sha256,no_retry:true};
 }
 if(action==='review-first-hook'){
  assert(argv.length===9&&TOKEN.test(token||'')&&['PlanReady','BuildComplete'].includes(argv[2])&&
   argv[8]==='CONTROLLER_CONFIRMED','USAGE: review-first-hook TOKEN PHASE CONVERSATION GENERATION THREAD TURN CANDIDATE_SHA256 CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return {ok:true,token,...reviewFirstHook(m,e,{phase:argv[2],conversationId:argv[3],generationId:argv[4],
   threadId:argv[5],turnId:argv[6],candidateSha:argv[7],controllerConfirmed:true})};
 }
 if(action==='ack-manual-plan-ready'){
  assert(TOKEN.test(token||'')&&(argv.length===4||argv.length===6||argv.length===7),
   'USAGE: ack-manual-plan-ready TOKEN CONVERSATION_UUID GENERATION_UUID [CODEX_REVIEW_TURN_UUID CONTROLLER_CONFIRMED [PRESERVE_UNINSPECTED]]');
  const {m,e}=load(token);
  return {ok:true,token,...recordManualPlanReadyAck(m,e,{conversationId:argv[2],generationId:argv[3],
   codexReviewTurnId:argv[4]||null,controllerConfirmed:argv[5]==='CONTROLLER_CONFIRMED',
   composerDisposition:argv[6]||null})};
 }
 if(action==='record-recipient-wake'){
  assert(TOKEN.test(token||'')&&argv.length===10,
   'USAGE: record-recipient-wake TOKEN PHASE CONVERSATION_UUID GENERATION_UUID CODEX_THREAD_UUID TURN_UUID MESSAGE_UUID TURN_STARTED_UTC PAYLOAD_VARIANT');
  const {m,e}=load(token);
  return {ok:true,token,...recordRecipientWakeReceipt(m,e,{phase:argv[2],conversationId:argv[3],
   generationId:argv[4],codexThreadId:argv[5],turnId:argv[6],userMessageId:argv[7],
   turnStartedAt:argv[8],payloadVariant:argv[9]})};
 }
 if(action==='inspect-binding-scope'){
  assert(argv.length===2&&typeof token==='string'&&/^[a-z0-9-]{1,80}$/.test(token),
   'USAGE: inspect-binding-scope WORKSPACE_ID');
  const workspace=workspacePath(token);
  assert(workspace,'WAKE_SCOPE_WORKSPACE_NOT_REGISTERED');
  return {ok:true,workspace_id:token,...inspectBindingScope(workspace)};
 }
 if(action==='resolve-task-token'){
  assert(argv.length===2,'USAGE: resolve-task-token TASK_ID');
  return {ok:true,...resolveTaskToken(token)};
 }
 if(action==='inspect-slot-continuation'){
  assert(argv.length===2&&TOKEN.test(token||''),'USAGE: inspect-slot-continuation TOKEN');
  const packet=classifySlotContinuation(ROOT,token,{traceRoot:TRACE_ROOT,projectsRoot:PROJECTS_ROOT});
  return {ok:true,token,stage:'SLOT_CONTINUATION_READ_ONLY_REVIEW',no_retry:true,
   actions:[],wake_sent:false,claim_created:false,slot_released:false,...packet};
 }
 if(action==='inspect-stopped-direct-agent'||action==='release-stopped-direct-agent'){
  const releasing=action==='release-stopped-direct-agent';
  assert(TOKEN.test(token||'')&&(releasing
   ?argv.length===3&&argv[2]==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY':argv.length===2),
   'USAGE: inspect-stopped-direct-agent TOKEN | release-stopped-direct-agent TOKEN USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY');
  const {m,e}=load(token),query=poolQuery(e,m),resource=selectPoolResource(ROOT,query);
  assert(resource&&!readTaskBinding(ROOT,token),'STOPPED_DIRECT_AGENT_RESOURCE_OR_BINDING_INVALID');
  const verify=lease=>{
   const occupancy=probeOperatorArchiveOccupancy(ROOT,token);
   assert(occupancy.matching_task_process_count===0&&occupancy.shared_ui_lease_available===true,
    'STOPPED_DIRECT_AGENT_PROCESS_ACTIVE');
   const prove=()=>e.executor==='agy-cli'?stoppedAgyDirectAgentEvidence(ROOT,m,e,lease):
    require('../core/stopped-direct-agent-evidence.js').proveStoppedDirectAgent({
    root:ROOT,m,e,lease,expectedModel:knownHookModelId(e.model_profile),
    findTaskTranscript:require('../core/cursor-task-transcript.js').findTaskTranscript});
   const proof=prove();
   if(proof?.preexisting_snapshot){
    const stopped=require('../core/stopped-writer-evidence.js');
    const runtime=readMaybe(path.join(ROOT,'state','dispatch-auto-runtime',token+'.json'));
    const inventory=()=>stopped.inventory(ROOT,token,e.workspace,[runtime?.runner_pid,runtime?.supervisor_pid],'agy-cli');
    const assertStopped=()=>{const inv=inventory();assert(inv.complete===true&&inv.matching_writers===0&&
     inv.ui_send_active===false,'STOPPED_DIRECT_AGENT_WRITER_INVENTORY_UNPROVEN');return inv};
    const inv=assertStopped();
    if(releasing){
     // Preserve the pre-existing work before releasing its lock. A second
     // pass verifies the durable blobs; changed source bytes fail closed.
     stopped.preserveArtifacts(ROOT,token,e.workspace,proof.preexisting_snapshot,derivedScope);
     stopped.preserveArtifacts(ROOT,token,e.workspace,proof.preexisting_snapshot,derivedScope);
     assert(JSON.stringify(prove())===JSON.stringify(proof),'STOPPED_DIRECT_AGENT_SOURCE_CHANGED');
     assertStopped();
    }
    proof.writer_inventory=inv;
   }
   return proof?{...proof,occupancy}:null;
  };
  if(!releasing){
   const lease=poolStore.readLease(ROOT,resource.worker_id);
   assert(lease,'STOPPED_DIRECT_AGENT_LEASE_MISSING');
   const proof=verify(lease); assert(proof,'STOPPED_DIRECT_AGENT_EVIDENCE_UNPROVEN');
   delete proof.preserved_patch_base64;
   return {ok:true,stage:'STOPPED_DIRECT_AGENT_REVIEW_REQUIRED_NO_SEND',proof,no_retry:true};
  }
  const result=poolStore.releaseSlotLease(ROOT,poolIdentityFromManifest(ROOT,query,resource),{
   stoppedDirectAgent:true,verifyDirectAgent:verify});
  assert(result.ok,result.code);
  return {ok:true,token,...result,no_retry:true};
 }
 if(action==='inspect-stopped-writer-slot'||action==='settle-stopped-writer-slot'){
  const inspectOnly=action==='inspect-stopped-writer-slot';
  assert(TOKEN.test(token||'')&&TASK_ID.test(argv[2]||'')&&/^[a-z0-9-]{1,80}$/.test(argv[3]||'')&&
   (inspectOnly?argv.length===4:argv.length===8&&/^[1-9][0-9]*$/.test(argv[4]||'')&&
    /^[A-F0-9]{64}$/.test(argv[5]||'')&&/^[A-F0-9]{64}$/.test(argv[6]||'')&&
    argv[7]==='USER_CONFIRMED_STOPPED_WRITER_NO_RETRY'),
   'USAGE: inspect-stopped-writer-slot TOKEN TASK_ID WORKSPACE_ID | settle-stopped-writer-slot TOKEN TASK_ID WORKSPACE_ID EPOCH LEASE_SHA LOCK_SHA USER_CONFIRMED_STOPPED_WRITER_NO_RETRY');
  const {m,e}=load(token),workspace=workspacePath(argv[3]);
  assert(m.task_id===argv[2]&&workspace&&canonicalWorkspacePath(workspace)===canonicalWorkspacePath(e.workspace),
   'STOPPED_WRITER_TASK_IDENTITY_MISMATCH');
  const query=poolQuery(e,m),resource=selectPoolResource(ROOT,query);
  assert(resource,'POOL_WORKSPACE_NOT_REGISTERED');
  return poolStore.stoppedWriterSlot(ROOT,poolIdentityFromManifest(ROOT,query,resource),{
   inspectOnly,workspaceScope:derivedScope,confirmation:argv[7],expected:inspectOnly?undefined:{
    lease_epoch:Number(argv[4]),lease_sha256:argv[5],lock_sha256:argv[6]}});
 }
 if(action==='release-archived-task-slot'){
  assert(TOKEN.test(token||'')&&argv.length===5&&TASK_ID.test(argv[2]||'')&&
   /^[a-z0-9-]{1,80}$/.test(argv[3]||'')&&argv[4]==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
   'USAGE: release-archived-task-slot TOKEN TASK_ID WORKSPACE_ID USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY');
  const {m,e}=load(token),workspace=workspacePath(argv[3]);
  assert(m.task_id===argv[2]&&workspace&&canonicalWorkspacePath(workspace)===canonicalWorkspacePath(e.workspace),
   'OPERATOR_ARCHIVE_TASK_IDENTITY_MISMATCH');
  const b=bindingForTask(ROOT,token);
  assert(b&&verifyOperatorArchive(ROOT,b,token),'OPERATOR_ARCHIVE_NOT_PROVEN');
  const query=poolQuery(e,m),resource=selectPoolResource(ROOT,query);
  assert(resource,'POOL_WORKSPACE_NOT_REGISTERED');
  const result=poolStore.releaseArchivedTaskSlot(ROOT,poolIdentityFromManifest(ROOT,query,resource),
   {confirmation:argv[4],probe:probeOperatorArchiveOccupancy,workspaceBaseline:derivedScope.baseline});
  assert(result.ok,result.code);
  return result;
 }
 if(action==='force-archive-stopped-binding'){
  assert(TOKEN.test(token||'')&&argv.length===5&&TASK_ID.test(argv[2]||'')&&
   /^[a-z0-9-]{1,80}$/.test(argv[3]||''),'USAGE: force-archive-stopped-binding TOKEN TASK_ID WORKSPACE_ID USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY');
  assert(argv[4]==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY','OPERATOR_ARCHIVE_CONFIRMATION_REQUIRED');
  const {m,e}=load(token);
  assert(m.task_id===argv[2],'OPERATOR_ARCHIVE_TASK_IDENTITY_MISMATCH');
  return {ok:true,token,...forceArchiveStoppedUnknownBinding(m,e,{workspaceId:argv[3],confirmation:argv[4]})};
 }
 if(action==='settle-observed-build'){
  assert(TOKEN.test(token||'')&&argv.length===6&&argv[5]==='CONTROLLER_CONFIRMED','USAGE: settle-observed-build TOKEN THREAD TURN DECISION CONTROLLER_CONFIRMED');
  const {m}=load(token);
  return {ok:true,token,...settleObservedBuild(m,{threadId:argv[2],turnId:argv[3],decision:argv[4],controllerConfirmed:true})};
 }
 if(action==='review-recorded-plan'){
  assert(argv.length===8&&TOKEN.test(token||'')&&argv[7]==='CONTROLLER_CONFIRMED',
   'USAGE: review-recorded-plan TOKEN CONVERSATION GENERATION THREAD TURN CANDIDATE_SHA256 CONTROLLER_CONFIRMED');
  const {m,e}=load(token);
  return {ok:true,token,...reviewFirstHook(m,e,{phase:'PlanReady',conversationId:argv[2],generationId:argv[3],
   threadId:argv[4],turnId:argv[5],candidateSha:argv[6],controllerConfirmed:true,reviewOnly:true})};
 }
 if(action==='restore-codex-isolated-hook'){
  assert(argv.length===3&&TOKEN.test(token||'')&&argv[2]==='RESTORE_CODEX_NATIVE_HOOK',
   'USAGE: restore-codex-isolated-hook TOKEN RESTORE_CODEX_NATIVE_HOOK');
  const {m}=load(token);
  assert(m.isolated_codex_callback&&m.task_token===token,'CODEX_HOOK_RESTORE_AUTHORITY_INVALID_NO_SEND');
  return {token,...isolatedHookBinding.restoreCodexNativeHook({dataRoot:ROOT,taskToken:token,
   confirm:argv[2]})};
 }
 if(action==='recover-pre-click-build'){
  assert(TOKEN.test(token||'')&&argv.length===3,'USAGE: recover-pre-click-build TOKEN CONTROLLER_CONFIRMED_PRE_CLICK_MENU');
  const {m,e}=load(token);return {ok:true,token,...await recoverPreClickBuild(m,e,argv[2])};
 }
 if(!TOKEN.test(token||'')&&TASK_ID.test(token||''))
  fail('TASK_ID_IS_NOT_RUNNER_TOKEN_USE_RESOLVE_TASK_TOKEN');
  assert(ACTIONS.has(action)&&action!=='guide'&&TOKEN.test(token)&&argv.length===2,
   'USAGE: node controller-dispatch-task.js guide | plan|prepare|preflight|run|arm-build|invoke-build|inspect-failed-build|settle-failed-build|inspect-pre-submit-failure|settle-pre-submit-failure TOKEN | inspect-binding-scope WORKSPACE_ID | resolve-task-token TASK_ID | force-archive-stopped-binding TOKEN TASK_ID WORKSPACE_ID USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY');
 const {m,e}=load(token);
 if(action==='inspect-confirmed-plan')return {ok:true,token,...recoverConfirmedPlan(m,e,{inspectOnly:true})};
 if(action==='recover-confirmed-plan')return {ok:true,token,...recoverConfirmedPlan(m,e)};
 if(action==='inspect-observed-build'){
  assert(argv.length===2,'USAGE: inspect-observed-build TOKEN');
  const b=bindingForTask(ROOT,m.task_token);
  assert(b?.task_token===m.task_token&&b.task_id===m.task_id,'OBSERVED_BUILD_BINDING_MISMATCH');
  const p=observedBuildDeviationEvidence(ROOT,b);
  return {ok:true,stage:'OBSERVED_BUILD_REVIEW_REQUIRED_NO_SEND',...p,no_retry:true};
 }
 if(action==='inspect-failed-build')return {ok:true,token,...inspectFailedBuild(m,e)};
 if(action==='settle-failed-build')return {ok:true,token,...settleFailedBuild(m,e)};
 if(action==='inspect-pre-submit-failure')return {ok:true,token,...inspectPreSubmitFailure(m,e)};
 if(action==='settle-pre-submit-failure')return {ok:true,token,...settlePreSubmitFailure(m,e)};
 if(action==='settle-task-slot'){
  assert(TOKEN.test(token||'')&&argv.length===2,'USAGE: settle-task-slot TOKEN');
  const {m,e}=load(token);
  const memberships=findCanonicalMembership(ROOT,token);
  assert(memberships.length===1,'SETTLE_SLOT_BATCH_MEMBERSHIP_INVALID');
  const {ledger,row}=memberships[0];
  assert(ledger.status==='CLOSED'&&!!row.resolution,'SETTLE_SLOT_BATCH_NOT_CLOSED');
  if(e.mode==='Agent'&&!readTaskBinding(ROOT,token)){
   const query=poolQuery(e,m);
   const resource=selectPoolResource(ROOT,query);
   assert(resource,'POOL_RESOURCE_NOT_REGISTERED');
   const verifyDirectAgent=e.executor==='agy-cli'
    ?lease=>reviewedAgyDirectAgentEvidence(ROOT,m,e,lease)
    :lease=>reviewedDirectAgentEvidence(ROOT,m,e,lease);
   const result=poolStore.releaseSlotLease(ROOT,poolIdentityFromManifest(ROOT,query,resource),{verifyDirectAgent});
   assert(result.ok,result.code);
   return {ok:true,token,...result};
  }
  const result=atomicallySettleTaskSlot(ROOT,m,e,{disposition:'TASK_SETTLED_SLOT_RELEASED',state:'SETTLED'});
  assert(result.ok,result.code);
  return {ok:true,token,...result};
 }
 if(action==='plan'){
  const state=checkBatch(m,true);
  const profiles=phaseProfiles(m);
  const fallback=m.executor==='agy-cli'?selectExecutorForNewTask(ROOT,m,e):null;
  return {ok:true,stage:'PLAN_ONLY_NO_MUTATIONS',token,
   ...(m.executor==='agy-cli'?{executor:'agy-cli',executor_selection:fallback}:{}),
   ...(e.controller_identity?{controller_identity:e.controller_identity,
    origin_controller:e.origin_controller||null}:{}),
   model_profile:profiles.plan,
   plan_model_profile:profiles.plan,build_model_profile:profiles.build,
   phase_write_profiles:e.phase_write_profiles||{
    plan:{mutation:'READ_ONLY',write_scope:[]},build:{mutation:'READ_ONLY',write_scope:[]}},
   routing:routingAdvice(m,e),contract_sha256:sha(JSON.stringify(e,null,2)+'\n'),batch:m.batch_id,
   batch_state:state,write_scope:e.write_scope,deliverables:e.deliverables,
   tool_budget:e.execution_budget,prompt_chars:e.prompt.length};
 }
  const outcome=action==='prepare'?prepare(m,e):
   action==='preflight'?preflight(m,e):
   action==='arm-build'?armBuildWakeBinding(m,e):
   action==='invoke-build'?await invokeBuildOnce(m,e):run(m,e);
 if(outcome.stage==='SUBMISSION_NOT_STARTED')return {ok:false,token,...outcome};
  return {ok:true,token,...outcome};
}
if(require.main===module){
 Promise.resolve().then(()=>main(process.argv.slice(2))).then(result=>{
  console.log(JSON.stringify(result,null,2));if(result?.ok===false)process.exitCode=1;
 }).catch(err=>{console.error(JSON.stringify({ok:false,error:String(err.message||err).slice(0,1250),
  no_retry:['run','invoke-build','recover-pre-click-build','isolated-deputy-dispatch'].includes(process.argv[2])}));process.exitCode=1});
}
module.exports={matchesRecoveredReviewSha,inspectAgyPartialHandoff,retainAgyPartialHandoffRecord,stoppedAgyTruncatedBuildEvidence,recoverAgyBuildToolError,recoverAgyBuildEditToolError,explicitAgyBuildFilesAtHead,closedDirectAgentBatchMatches,directAgentTokenTail,directAgentReviewDisposition,reviewedDirectAgentEvidence,reviewedAgyDirectAgentEvidence,selectPlanReadyClaims,reviewedRevisionWithoutWake,parseManifest,contract,load,checkBatch,main,routingAdvice,startSendWorker,siblingScript,
 preflight,preflightFailureFields,recordPreflightAttempt,
 run,prepareAgyPlanBinding,selectExecutorForNewTask,selectPoolResource,assertPoolLease,poolIdentityFromManifest,atomicallySettleTaskSlot,
 preparePlanWakeBinding,recordManualPlanReadyAck,recordRecipientWakeReceipt,armBuildWakeBinding,freezeBuildScope,
 invokeBuildOnce,reviewFirstHook,continueFirstHook,observedBuildDeviationEvidence,settleObservedBuild,hookModelId,matchesBuildHookBinding,modelProfileDigest,verifyWakeHook,inspectFailedBuild,settleFailedBuild,
 inspectPreSubmitFailure,settlePreSubmitFailure,preSubmitDispatchFailureEvidence,
 inspectBindingScope,hookFor,knownHookModelId,reviewedDirectAgentHookModelId,firstHookEnabled,
 resolveTaskToken,
 terminalBuildModelMismatchEvidence,previousBindingSettled,forceArchiveStoppedUnknownBinding,stoppedAgyPlanEvidence,stoppedAgyRegistrationEvidence,stoppedAgyDirectAgentEvidence,explicitAgyBuildFiles,
 preClickMenuRecoveryEvidence,acceptedPlanClaimsAllowBuild,stoppedUnboundSendEvidence,probeOperatorArchiveOccupancy,verifyOperatorArchive,archiveSettledBinding,bindingRotationTargetSha,activePredecessorBinding,activePoolScopeBinding,continuationDecision,settledPredecessorForVerification,assertControllerDispatchAuthorized};
