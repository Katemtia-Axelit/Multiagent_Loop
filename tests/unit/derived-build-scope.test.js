'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const scope = require('../../src/transport/derived-build-scope-store.js');
const phasePaths = require('../../src/core/phase-result-paths.js');

const policy = { kind: 'DERIVED_PLAN_V1', modules: ['src/timer', 'tests/timer'], forbidden_paths: ['src/timer/private'] };
const proposal = { schema_version: 1, files: [
  { path: 'src/timer/start.js', intent: 'MODIFY', owner: 'timer service', reason: 'Enforce one active timer' },
  { path: 'tests/timer/start.test.js', intent: 'ADD', owner: 'timer tests', reason: 'Check both routes' }
], interfaces: ['Both routes delegate to the timer service'], invariants: ['At most one active timer'] };
const plan = p => '```build-scope-proposal-v1\n' + JSON.stringify(p) + '\n```\nPLAN_TOKEN: PLAN_TEST_20261224';

test('proposal requires a single bounded, authorized list of concrete paths', () => {
  assert.deepEqual(scope.parseProposal(plan(proposal), policy), proposal);
  for (const name of ['../escape', 'src/timer/private/x.js', 'src/other.js', 'config/secrets', 'src/timer/*.js']) {
    assert.throws(() => scope.parseProposal(plan({ ...proposal, files: [{ ...proposal.files[0], path: name }] }), policy));
  }
  assert.throws(() => scope.parseProposal(plan({ ...proposal, files: [proposal.files[0],
    { ...proposal.files[0], path: 'src/timer/START.js' }] }), policy), /DUPLICATE/);
  assert.throws(() => scope.parseProposal(plan(proposal) + '\n' + plan(proposal), policy), /NOT_UNIQUE/);
});

test('Plan proposal can describe more than the Build limit and legacy result paths remain unchanged', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-phase-paths-'));
  try {
    const token = 'TEST_DERIVED_SCOPE_20261224';
    const files = Array.from({ length: 33 }, (_, i) => ({ ...proposal.files[0], path: 'src/timer/file' + i + '.js' }));
    assert.equal(scope.parseProposal(plan({ ...proposal, files }), policy).files.length, 33);
    fs.mkdirSync(path.join(tmp, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tasks', token + '.json'), JSON.stringify({ derived_build_scope: policy }));
    assert.equal(phasePaths.resultPath(tmp, 'collections', token), path.join(tmp, 'collections', token + '.json'));
    fs.mkdirSync(path.join(tmp, 'state', 'cursor-build-invocations'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'state', 'cursor-build-invocations', token + '.json'), '{}');
    assert.equal(phasePaths.resultPath(tmp, 'collections', token), path.join(tmp, 'collections', token + '.build.json'));
    fs.writeFileSync(path.join(tmp, 'tasks', token + '.json'), '{}');
    assert.equal(phasePaths.resultPath(tmp, 'reviews', token), path.join(tmp, 'reviews', token + '.json'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('freeze binds reviewed Plan, baseline and immutable paths; detects drift', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-derived-scope-'));
  const workspace = path.join(tmp, 'repo'), root = path.join(tmp, 'data');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr); return result.stdout;
  };
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  try {
    fs.mkdirSync(workspace); git('init');
    write(path.join(workspace, 'src/timer/start.js'), 'old');
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'base');
    const token = 'TEST_DERIVED_SCOPE_20261224';
    const binding = { task_id: 'TEST-DERIVED-SCOPE', task_token: token, plan_token: 'PLAN_TEST_20261224',
      expected_workspace: workspace, derived_scope_base: scope.saveBase(root, token, workspace) };
    const planFile = path.join(tmp, 'test.plan.md'); write(planFile, plan(proposal));
    const expected = { conversation: 'conversation', generation: 'generation', planFile, planSha: scope.hash(fs.readFileSync(planFile)) };
    const collection = { task_token: token, collection_commit_transaction_id: 'transaction', envelope: { task_id: binding.task_id },
      identity: { workspace, conversation_id: expected.conversation, generation_id: expected.generation },
      plan_artifact: { path: planFile, sha256: expected.planSha }, derived_scope_proposal_sha256: scope.hash(JSON.stringify(proposal)) };
    const collectionBytes = JSON.stringify(collection);
    write(path.join(root, 'collections', token + '.json'), collectionBytes);
    write(path.join(root, 'state', token + '.json'), JSON.stringify({ collection_sha256: scope.hash(collectionBytes),
      collection_commit: { status: 'COMMITTED', collection_sha256: scope.hash(collectionBytes),
        transaction_id: 'transaction', task_id: binding.task_id, task_token: token } }));
    const batchId = 'TEST_DERIVED_BATCH_20261224';
    write(path.join(root, 'batch-ledgers', batchId + '.json'), JSON.stringify({ batch_id: batchId,
      status: 'OPEN', tasks: [{ task_id: binding.task_id, task_token: token }] }));
    const review = JSON.stringify({ task_token: token, task_id: binding.task_id, decision: 'ACCEPTED',
      batch_id: batchId, collection_path: path.join(root, 'collections', token + '.json'),
      collection_sha256: scope.hash(collectionBytes) });
    write(path.join(root, 'reviews', token + '.json'), review);
    assert.throws(() => scope.freeze(root, binding, policy, expected, '0'.repeat(64)), /REVIEW_NOT_PROVEN/);
    const frozen = scope.freeze(root, binding, policy, expected, scope.hash(review));
    assert.deepEqual(frozen.proposal, proposal);
    assert.deepEqual(scope.verifyFrozen(root, token, binding, policy, expected).proposal, proposal);
    write(path.join(workspace, 'src/timer/start.js'), 'changed');
    assert.throws(() => scope.verifyBase(workspace, scope.readBase(root, token, binding), proposal.files), /EXISTING_CHANGE/);
    write(path.join(workspace, 'outside.js'), 'unexpected');
    assert.deepEqual(scope.inspectBuildDiff(workspace, scope.readBase(root, token, binding), proposal.files).violations, ['outside.js']);
    write(planFile, plan(proposal) + '\nchanged');
    assert.throws(() => scope.verifyFrozen(root, token, binding, policy, expected), /PLAN_CHANGED/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('unrelated descendant commits may advance the execution baseline but scoped changes cannot', () => {
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'scope-ancestor-'));
 const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:tmp,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
 try{
  git('init');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.writeFileSync(path.join(tmp,'scoped.js'),'original');git('add','.');git('commit','-m','base');
  const base=scope.baseline(tmp),files=[{path:'scoped.js',intent:'MODIFY'}];
  fs.writeFileSync(path.join(tmp,'other.js'),'other');git('add','.');git('commit','-m','unrelated');
  assert.doesNotThrow(()=>scope.verifyBase(tmp,base,files));
  fs.writeFileSync(path.join(tmp,'scoped.js'),'changed');git('add','.');git('commit','-m','scoped');
  assert.throws(()=>scope.verifyBase(tmp,base,files),/BASE_CHANGED/);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});

test('explicit reviewed bootstrap permits only the controller file at the exact head', () => {
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'scope-bootstrap-'));
 const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:tmp,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
 const controller='src/dispatch/controller-dispatch-task.js';
 try {
  git('init');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.mkdirSync(path.dirname(path.join(tmp,controller)),{recursive:true});
  fs.writeFileSync(path.join(tmp,controller),'base');fs.writeFileSync(path.join(tmp,'other.js'),'base');
  git('add','.');git('commit','-m','base');const base=scope.baseline(tmp);
  const files=[{path:controller,intent:'MODIFY'},{path:'other.js',intent:'MODIFY'}];
  fs.writeFileSync(path.join(tmp,controller),'reviewed');git('add','.');git('commit','-m','bootstrap');
  const head=scope.baseline(tmp).head;
  assert.throws(()=>scope.verifyBase(tmp,base,files),/BASE_CHANGED/);
  assert.doesNotThrow(()=>scope.verifyBase(tmp,base,files,head));
  fs.writeFileSync(path.join(tmp,'other.js'),'changed');git('add','.');git('commit','-m','other');
  assert.throws(()=>scope.verifyBase(tmp,base,files,scope.baseline(tmp).head),/BASE_CHANGED/);
 } finally {fs.rmSync(tmp,{recursive:true,force:true})}
});

test('opt-in inheritedArtifacts permits exact hash-verified dirty/ADD files while lockedPaths blocks locked edits', () => {
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'scope-inherited-'));
 const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:tmp,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
 try{
  git('init');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.mkdirSync(path.join(tmp,'src'),{recursive:true});
  fs.writeFileSync(path.join(tmp,'src/mod.js'),'base\n');
  fs.writeFileSync(path.join(tmp,'src/done.js'),'base-done\n');
  fs.writeFileSync(path.join(tmp,'user.txt'),'committed\n');
  git('add','.');git('commit','-m','base');
  fs.writeFileSync(path.join(tmp,'src/mod.js'),'partial-work\n');
  fs.writeFileSync(path.join(tmp,'src/new.js'),'added-partial\n');
  fs.writeFileSync(path.join(tmp,'src/done.js'),'completed-work\n');
  fs.writeFileSync(path.join(tmp,'user.txt'),'user-dirty\n');

  const base=scope.baseline(tmp);
  const partialSha=scope.hash(fs.readFileSync(path.join(tmp,'src/mod.js')));
  const newSha=scope.hash(fs.readFileSync(path.join(tmp,'src/new.js')));
  const files=[{path:'src/mod.js',intent:'MODIFY'},{path:'src/new.js',intent:'ADD'}];

  // Default strict mode still refuses preexisting dirty/ADD targets.
  assert.throws(()=>scope.verifyBase(tmp,base,files),/EXISTING_CHANGE/);
  // Opt-in inheritedArtifacts allows exact matching SHA-256 only.
  assert.doesNotThrow(()=>scope.verifyBase(tmp,base,files,null,{
   inheritedArtifacts:[
    {path:'src/mod.js',intent:'MODIFY',sha256:partialSha},
    {path:'src/new.js',intent:'ADD',sha256:newSha}
   ]
  }));
  // Bad hash fails closed.
  assert.throws(()=>scope.verifyBase(tmp,base,files,null,{
   inheritedArtifacts:[
    {path:'src/mod.js',intent:'MODIFY',sha256:'0'.repeat(64)},
    {path:'src/new.js',intent:'ADD',sha256:newSha}
   ]
  }),/INHERITED_HASH_MISMATCH/);

  // inspectBuildDiff catches edits to lockedPaths even if inside or outside files.
  fs.writeFileSync(path.join(tmp,'src/done.js'),'tampered-done\n');
  const verdict=scope.inspectBuildDiff(tmp,base,files,{lockedPaths:['src/done.js','user.txt']});
  assert.equal(verdict.status,'SCOPE_VIOLATION');
  assert.deepEqual(verdict.locked_violations,['src/done.js']);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
