'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {CODE_ROOT}=require('../../src/core/paths.js');

const token='TEST_PHASE_WRITE_PROFILE_20261219';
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
  fs.writeFileSync(path.join(root,'dispatch-prompts',token+'.md'),
   'Review the existing lifecycle diagnostics, identify the first unverified handoff stage, and propose only a minimal change within the Build write scope. '.repeat(3));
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

const legacy=runPlan({...base,build_mutation:undefined,build_allowed_write_files:undefined});
assert.equal(legacy.status,0,legacy.stderr||legacy.stdout);
assert.deepEqual(JSON.parse(legacy.stdout).phase_write_profiles,{
 plan:{mutation:'READ_ONLY',write_scope:[]},build:{mutation:'READ_ONLY',write_scope:[]}
});

const unsafe=runPlan({...base,build_allowed_write_files:['src/notes/private.md']});
assert.notEqual(unsafe.status,0,'protected paths must be rejected before a send intent');
assert.match(unsafe.stderr+unsafe.stdout,/PROTECTED_SCOPE/);
console.log(JSON.stringify({ok:true,checks:6,source:'production plan CLI',
 cases:['Plan is read-only','Build has exact allowlist','Plan and Build models remain distinct',
  'legacy Plan defaults Build to read-only','protected Build paths fail closed']},null,2));
