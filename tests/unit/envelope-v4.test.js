'use strict';
/**
 * envelope-v4.test.js
 *
 * Locks the V4 envelope contract, including the invariant that matters
 * most: `V4.valid ==> V3.valid`. The execution layer still runs the V3
 * validator, so a V4 envelope that passes V4 but fails V3 would slip
 * through the gates.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const v4=require('../../src/core/envelope-v4.js');

const TOKEN='ML_AR03_S12_20261128_001_A7F3';
const TASK_ID='ML_AR03_S12_20261128_001';
const BATCH='ML_BATCH_AR03_S12_20261128';
const BASE_SHA='a'.repeat(40);
const PROMPT_SHA='b'.repeat(64);

function draft(overrides={}){
 const d={
  schema_version:1,contract_version:4,
  identity:{task_id:TASK_ID,task_token:TOKEN,batch_id:BATCH,parent_token:null},
  intent:{purpose:'Fix the canonical ledger reader so it sees task rows',
    non_goals:['do not touch the runtime'],deliverables:['src/watchers/long-running-watch.js']},
  scope:{kind:'files',files:['src/watchers/long-running-watch.js'],modules:[],
    protected_prefixes:['data','config']},
  execution:{mutation:'ALLOW',mode:'Agent',chat:'NEW',subagent_policy:'DENY_INTERNAL',
    handoff_policy:'HISTORICAL_BY_TASK_TOKEN',workspace_ref:'workspace:multiagent-loop',
    carrier:'cursor-ide',model_profile:{model:'Claude Opus 5.5',context:'300K',reasoning:'High',fast:false},
    external_writes:[]},
  budget:{max_tool_calls:40,max_debug_cycles:2,expected_minutes:60,review_after_minutes:90},
  resource:{carrier:'cursor-ide',quota_unit:'UNDEFINED',
    declared:{max_tool_calls:40,expected_minutes:60}},
  routing:{tier:'L2',tier_source:'AUTO',tier_override_reason:null,
    topology:{kind:'dag',rounds:0,seats:0},roundtable_approved:false},
  acceptance:{acceptance_tests:['npm test exits 0'],stop_conditions:['stop when green']},
  isolation:{worktree_path:'D:/data/worktrees/'+TOKEN,branch:'task/'+TOKEN,base_sha:BASE_SHA},
  provenance:{prompt_sha256:PROMPT_SHA,contract_sha256:PROMPT_SHA,
    created_at:'2026-11-28T13:00:00.000Z',envelope_epoch:'UNSPECIFIED'}
 };
 return Object.assign(d,overrides);
}

test('a well formed envelope validates',()=>{
 assert.deepEqual(v4.validate(draft()),[]);
});

test('a missing envelope is rejected',()=>{
 assert.deepEqual(v4.validate(null),['INVALID_ENVELOPE']);
 assert.deepEqual(v4.validate([]),['INVALID_ENVELOPE']);
});

test('the contract version is enforced',()=>{
 const issues=v4.validate(draft({contract_version:3}));
 assert.ok(issues.includes('CONTRACT_VERSION_4_REQUIRED'));
});

test('the identity block is enforced',()=>{
 assert.ok(v4.validate(draft({identity:{task_id:'short',task_token:TOKEN,batch_id:BATCH}})).includes('INVALID_TASK_ID'));
 assert.ok(v4.validate(draft({identity:{task_id:TASK_ID,task_token:'BAD',batch_id:BATCH}})).includes('INVALID_TASK_TOKEN'));
 assert.ok(v4.validate(draft({identity:{task_id:TASK_ID,task_token:TOKEN,batch_id:'x'}})).includes('INVALID_BATCH_ID'));
 assert.ok(v4.validate(draft({identity:{task_id:TASK_ID,task_token:TOKEN,batch_id:BATCH,parent_token:TOKEN}})).includes('PARENT_TOKEN_SELF_REFERENCE'));
});

test('a native non-agent mode may not mutate',()=>{
 const issues=v4.validate(draft({execution:{...draft().execution,mode:'Plan',mutation:'ALLOW'}}));
 assert.ok(issues.includes('NATIVE_MODE_REQUIRES_READ_ONLY'));
});

test('the quota unit must stay UNDEFINED',()=>{
 const issues=v4.validate(draft({resource:{carrier:'cursor-ide',quota_unit:'credits',declared:{}}}));
 assert.ok(issues.includes('QUOTA_UNIT_MUST_BE_UNDEFINED'));
});

test('a resource carrier mismatch is rejected',()=>{
 const issues=v4.validate(draft({resource:{carrier:'other',quota_unit:'UNDEFINED',declared:{}}}));
 assert.ok(issues.includes('RESOURCE_CARRIER_MISMATCH'));
});

test('the review threshold may not be below the expected duration',()=>{
 const issues=v4.validate(draft({budget:{max_tool_calls:40,max_debug_cycles:2,expected_minutes:60,review_after_minutes:30}}));
 assert.ok(issues.includes('REVIEW_AFTER_MINUTES_BELOW_EXPECTED'));
});

test('a roundtable requires explicit approval',()=>{
 const issues=v4.validate(draft({routing:{...draft().routing,topology:{kind:'roundtable',rounds:2,seats:3}}}));
 assert.ok(issues.includes('ROUNDTABLE_REQUIRES_APPROVAL'));
 const approved=v4.validate(draft({routing:{...draft().routing,topology:{kind:'roundtable',rounds:2,seats:3},roundtable_approved:true}}));
 assert.ok(!approved.includes('ROUNDTABLE_REQUIRES_APPROVAL'));
});

test('a human tier override must carry a reason',()=>{
 const issues=v4.validate(draft({routing:{...draft().routing,tier_source:'HUMAN_OVERRIDE',tier_override_reason:null}}));
 assert.ok(issues.includes('TIER_OVERRIDE_REASON_REQUIRED'));
});

test('an isolation branch must be task scoped',()=>{
 const issues=v4.validate(draft({isolation:{worktree_path:'x',branch:'main',base_sha:BASE_SHA}}));
 assert.ok(issues.includes('ISOLATION_BRANCH_INVALID'));
});

test('normalize fills the defaults',()=>{
 const {envelope,issues}=v4.normalize({
  identity:{task_id:TASK_ID,task_token:TOKEN,batch_id:BATCH},
  intent:{purpose:'A purpose that is long enough to pass',deliverables:['src/a.js']},
  scope:{kind:'files',files:['src/a.js']},
  execution:{mutation:'ALLOW',mode:'Agent',workspace_ref:'workspace:main'},
  budget:{max_tool_calls:10,max_debug_cycles:0,expected_minutes:10,review_after_minutes:20},
  isolation:{worktree_path:'D:/data/worktrees/'+TOKEN,branch:'task/'+TOKEN,base_sha:BASE_SHA},
  provenance:{prompt_sha256:PROMPT_SHA,contract_sha256:PROMPT_SHA}
 },{now:'2026-11-28T13:00:00.000Z'});
 assert.equal(envelope.contract_version,4);
 assert.equal(envelope.execution.chat,'NEW');
 assert.equal(envelope.execution.subagent_policy,'DENY_INTERNAL');
 assert.equal(envelope.execution.handoff_policy,'HISTORICAL_BY_TASK_TOKEN');
 assert.equal(envelope.resource.quota_unit,'UNDEFINED');
 assert.equal(envelope.provenance.created_at,'2026-11-28T13:00:00.000Z');
 assert.deepEqual(issues,[],issues.join(','));
});

test('normalize drops a file scope for a module scope',()=>{
 const {envelope}=v4.normalize({
  identity:{task_id:TASK_ID,task_token:TOKEN,batch_id:BATCH},
  intent:{purpose:'A purpose that is long enough to pass',deliverables:['src/a.js']},
  scope:{kind:'module',files:['src/a.js'],modules:[{root:'src/core'}]},
  execution:{mutation:'ALLOW',mode:'Agent',workspace_ref:'workspace:main'},
  budget:{max_tool_calls:10,max_debug_cycles:0,expected_minutes:10,review_after_minutes:20},
  isolation:{worktree_path:'D:/data/worktrees/'+TOKEN,branch:'task/'+TOKEN,base_sha:BASE_SHA},
  provenance:{prompt_sha256:PROMPT_SHA,contract_sha256:PROMPT_SHA}
 });
 assert.deepEqual(envelope.scope.files,[]);
 assert.equal(envelope.scope.modules[0].root,'src/core');
});

test('normalize reports the issues of an incomplete draft',()=>{
 const {issues}=v4.normalize({});
 assert.ok(issues.length>0);
});

test('canonicalize is stable regardless of key order',()=>{
 const a=draft();
 const b=JSON.parse(JSON.stringify(a));
 const reordered={};
 for(const key of Object.keys(b).reverse())reordered[key]=b[key];
 assert.equal(v4.canonicalize(a),v4.canonicalize(reordered));
});

test('the scope digest changes when the scope changes',()=>{
 const a=v4.deriveScopeDigest(draft());
 const b=v4.deriveScopeDigest(draft({scope:{...draft().scope,files:['src/other.js']}}));
 assert.notEqual(a,b);
 assert.match(a,/^[0-9a-f]{64}$/);
});

test('buildPrompt is a pure function',()=>{
 const e=draft();
 const first=v4.buildPrompt(e);
 const second=v4.buildPrompt(e);
 assert.equal(first,second);
 assert.ok(first.startsWith('TASK_TOKEN: '+TOKEN));
 assert.ok(first.trimEnd().endsWith('TASK_TOKEN: '+TOKEN));
});

test('buildPrompt hides the upstream decision process',()=>{
 const prompt=v4.buildPrompt(draft());
 assert.ok(!prompt.includes('roundtable'));
 assert.ok(!prompt.includes('tier'));
});

test('V4 valid implies V3 valid',()=>{
 const e=draft();
 assert.deepEqual(v4.validate(e),[],'the V4 envelope is valid');
 const v3=v4.toV3(e);
 assert.equal(v3.contract_version,3);
 assert.equal(v3.task_token,TOKEN);
 assert.equal(v3.batch_id,BATCH);
 assert.deepEqual(v3.write_scope,e.scope.files);
 assert.equal(v3.mutation,'ALLOW');
 assert.equal(v3.mode,'Agent');
 assert.deepEqual(v3.execution_budget,{
  max_tool_calls:40,max_debug_cycles:2,expected_minutes:60,review_after_minutes:90});
});

test('fromV3 round-trips the identity and intent',()=>{
 const v3={schema_version:1,contract_version:3,task_id:TASK_ID,task_token:TOKEN,batch_id:BATCH,
  mode:'Agent',chat:'NEW',mutation:'READ_ONLY',purpose:'A purpose long enough to pass validation',
  deliverables:['report.md'],non_goals:[],acceptance_tests:['it works'],stop_conditions:['stop'],
  write_scope:[],allowed_write_files:[],execution_budget:{max_tool_calls:10,max_debug_cycles:0,
   expected_minutes:10,review_after_minutes:20}};
 const up=v4.fromV3(v3,{workspaceRef:'workspace:main',tier:'L1'});
 assert.equal(up.identity.task_token,TOKEN);
 assert.equal(up.routing.tier,'L1');
 assert.equal(up.execution.workspace_ref,'workspace:main');
 assert.equal(up.resource.quota_unit,'UNDEFINED');
});

test('a module scope maps to an empty V3 file scope unless files are resolved',()=>{
 const e=draft({scope:{kind:'module',files:[],modules:[{root:'src/core',include:[],exclude:[]}],
  protected_prefixes:['data']}});
 assert.deepEqual(v4.validate(e),[]);
 const v3=v4.toV3(e);
 assert.deepEqual(v3.write_scope,[],'a module scope is not silently narrowed');
 const resolved=v4.toV3(e,{resolvedFiles:['src/core/a.js','src/core/b.js']});
 assert.deepEqual(resolved.write_scope,['src/core/a.js','src/core/b.js']);
});

test('V4 to V3 preserves an in-bound concrete scope and rejects overflow without truncating it',()=>{
 const files=Array.from({length:32},(_,i)=>'src/core/file-'+i+'.js');
 const within=draft({scope:{kind:'files',files,modules:[],protected_prefixes:['data']}});
 assert.deepEqual(v4.toV3(within).write_scope,files);
 const over=draft({scope:{kind:'files',files:[...files,'src/core/file-32.js'],modules:[],protected_prefixes:['data']}});
 assert.throws(()=>v4.toV3(over),/WRITE_SCOPE_TOO_MANY_FILES/);
});
