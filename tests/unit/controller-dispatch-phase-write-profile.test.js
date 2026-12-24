'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {CODE_ROOT}=require('../../src/core/paths.js');
const dispatch=require('../../src/dispatch/controller-dispatch-task.js');
const runner=require('../../src/driver/cursor-primary-task-runner.js');

const token='TEST_PHASE_WRITE_PROFILE_20261219';
const promptBody='Review the authorized implementation files and validate the cohesive change. '.repeat(4);
const buildFiles=[
 'src/collect/controller-lifecycle-inspect.js',
 'tests/unit/controller-lifecycle-inspect.test.js',
 'tests/integration/controller-dispatch-real-integration.test.js'
];
function runPlan(manifest){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-phase-write-profile-'));
 try{
  fs.mkdirSync(path.join(root,'dispatch-plans'),{recursive:true});
  fs.mkdirSync(path.join(root,'dispatch-prompts'),{recursive:true});
  fs.writeFileSync(path.join(root,'dispatch-plans',token+'.json'),JSON.stringify(manifest));
  fs.writeFileSync(path.join(root,'dispatch-prompts',token+'.md'),promptBody);
  return spawnSync(process.execPath,[path.join(CODE_ROOT,'src','dispatch','controller-dispatch-task.js'),'plan',token],
   {cwd:CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,CONTROLLER_LOOP_ROOT:root}});
 }finally{fs.rmSync(root,{recursive:true,force:true})}
}
const base={schema_version:1,task_token:token,task_id:'TEST-PHASE-WRITE-PROFILE',
 batch_id:'TEST_PHASE_WRITE_PROFILE_BATCH',create_batch_if_missing:true,
 batch_title:'Test Plan and Build write profile separation',
 purpose:'Validate Plan remains read-only while Build receives an explicit file allowlist.',
 mode:'Plan',mutation:'READ_ONLY',allowed_write_files:[],
 plan_model_profile:{model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true},
 build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false},
 build_mutation:'ALLOW',build_allowed_write_files:buildFiles,
 deliverables:buildFiles,max_tool_calls:24,max_debug_cycles:1,
 workspace:CODE_ROOT,plan_token:'TEST_PHASE_WRITE_PLAN_20261219'};

const result=runPlan(base);
assert.equal(result.status,0,result.stderr||result.stdout);
const output=JSON.parse(result.stdout);
assert.deepEqual(output.phase_write_profiles,{
 plan:{mutation:'READ_ONLY',write_scope:[]},
 build:{mutation:'ALLOW',write_scope:buildFiles}
});
assert.deepEqual(output.write_scope,[],'initial Plan submission must stay read-only');
assert.equal(output.plan_model_profile.model,'Claude Opus 5.5');
assert.equal(output.build_model_profile.model,'Gemini 4 Neon');

const expandedBuildScope=Array.from({length:15},(_,i)=>'src/timer/authorized-file-'+i+'.js');
const expandedManifest={...base,build_allowed_write_files:expandedBuildScope};
const expanded=runPlan(expandedManifest);
assert.equal(expanded.status,0,expanded.stderr||expanded.stdout);
assert.deepEqual(JSON.parse(expanded.stdout).phase_write_profiles.build.write_scope,expandedBuildScope);
const generatedContract=dispatch.contract(dispatch.parseManifest(JSON.stringify(expandedManifest),token),promptBody);
assert.equal(generatedContract.build_allowed_write_files,undefined,
 'the generated contract is distinct from the input manifest');
assert.deepEqual(runner.validateTask(generatedContract),[],
 'primary Runner must accept the exact 15-file generated Build scope');

const observedHook=runPlan({...base,plan_model_profile:{
 model:'GPT-6.2 Astra',context:'272K',reasoning:'Max',fast:false}});
assert.equal(observedHook.status,0,observedHook.stderr||observedHook.stdout);
assert.equal(dispatch.hookModelId({model:'GPT-6.2 Astra',context:'272K',reasoning:'Max',fast:false}),
 'gpt-6.2-astra-max');
assert.throws(()=>dispatch.hookModelId({model:'GPT-6.2 Astra',context:'272K',reasoning:'High',fast:false}),
 /WAKE_MODEL_ID_UNMAPPED/);
const missingBuildHook=runPlan({...base,build_model_profile:{
 model:'GPT-6.1 Sol',context:'272K',reasoning:'Medium',fast:false}});
assert.equal(missingBuildHook.status,0,'unmapped future Build does not block a mapped Plan');
assert.equal(JSON.parse(missingBuildHook.stdout).stage,'PLAN_ONLY_NO_MUTATIONS');
assert.throws(()=>dispatch.hookModelId({model:'GPT-6.1 Sol',context:'272K',reasoning:'Medium',fast:false}),
 /WAKE_MODEL_ID_UNMAPPED/,'Build still requires a real mapping before arming');

const pendingProfile={model:'GPT-6.1 Sol',context:'272K',reasoning:'Medium',fast:false};
const pendingBinding={phase:'PlanReady',expected_model:'claude-opus-5-5-xhigh-fast',
 build_expected_model:null,build_hook_pending:true,build_model_profile_sha256:dispatch.modelProfileDigest(pendingProfile)};
assert.equal(dispatch.matchesBuildHookBinding(pendingBinding,pendingProfile,'verified-model-id'),true);
assert.equal(dispatch.matchesBuildHookBinding(pendingBinding,{...pendingProfile,reasoning:'High'},'verified-model-id'),false);
assert.equal(dispatch.matchesBuildHookBinding({...pendingBinding,phase:'BuildComplete'},pendingProfile,'verified-model-id'),false);
assert.equal(dispatch.matchesBuildHookBinding(pendingBinding,pendingProfile,null),false);

const overLimit=runPlan({...base,build_allowed_write_files:
 Array.from({length:33},(_,i)=>'src/timer/over-limit-'+i+'.js')});
assert.notEqual(overLimit.status,0,'33 concrete paths exceed the shared hard limit');
assert.match(overLimit.stderr+overLimit.stdout,/BUILD_WRITE_FILE_LIST_INVALID/);

const planScopeOverflow=runPlan({...base,mode:'Agent',mutation:'ALLOW',
 build_mutation:undefined,build_allowed_write_files:undefined,
 allowed_write_files:Array.from({length:33},(_,i)=>'src/timer/plan-over-limit-'+i+'.js')});
assert.notEqual(planScopeOverflow.status,0,'all formal manifest write scopes share the bound');
assert.match(planScopeOverflow.stderr+planScopeOverflow.stdout,/WRITE_FILE_LIST_INVALID/);

const legacy=runPlan({...base,build_mutation:undefined,build_allowed_write_files:undefined});
assert.equal(legacy.status,0,legacy.stderr||legacy.stdout);
assert.deepEqual(JSON.parse(legacy.stdout).phase_write_profiles,{
 plan:{mutation:'READ_ONLY',write_scope:[]},build:{mutation:'READ_ONLY',write_scope:[]}
});

const unsafe=runPlan({...base,build_allowed_write_files:['src/notes/private.md']});
assert.notEqual(unsafe.status,0,'protected paths must be rejected before a send intent');
assert.match(unsafe.stderr+unsafe.stdout,/PROTECTED_SCOPE/);
console.log(JSON.stringify({ok:true,checks:11,source:'production plan CLI, manifest contract builder and primary Runner',
 cases:['Plan is read-only','Build has exact allowlist','Plan and Build models remain distinct',
  '15 concrete Build files pass manifest generation and Runner validation',
  '33 concrete Build files fail closed','33 concrete manifest files fail closed',
  'legacy Plan defaults Build to read-only',
  'protected Build paths fail closed']},null,2));

const firstUse={...base,plan_model_profile:{model:'GPT-6.2 Astra',context:'272K',reasoning:'Max',fast:false},
 build_model_profile:{model:'Claude Sonnet 5.6',context:'picker',reasoning:'Low',fast:false},
 first_hook_observation:['PlanReady','BuildComplete']};
const firstUsePlan=runPlan(firstUse);
assert.equal(firstUsePlan.status,0,firstUsePlan.stderr||firstUsePlan.stdout);
const firstUseEnvelope=dispatch.contract(dispatch.parseManifest(JSON.stringify(firstUse),token),promptBody);
assert.deepEqual(firstUseEnvelope.first_hook_observation,['PlanReady','BuildComplete']);
assert.deepEqual(runner.validateTask(firstUseEnvelope),[]);
const withoutOpt=runPlan({...firstUse,plan_model_profile:{model:'GPT-6.2 Astra',context:'272K',
 reasoning:'High',fast:false},first_hook_observation:undefined});
assert.notEqual(withoutOpt.status,0,'unmapped Plan cannot silently opt in');
assert.match(withoutOpt.stdout+withoutOpt.stderr,/WAKE_MODEL_ID_UNMAPPED/);
