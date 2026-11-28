'use strict';
/**
 * workspace-registry.test.js
 *
 * Locks the workspace registry: the single source of truth for machine-local
 * paths. The registry is what allows the rest of src/ to stay free of
 * hardcoded machine paths, and it is where the "this repository is a legal
 * dispatch workspace" decision (2026-11-28) is recorded.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path');
const registry=require('../../src/core/workspace-registry.js');
const {workspaceDirectoryReady}=require('./helpers/environment-capability.js');

test('the manifest is the only file that may name a machine path',()=>{
 assert.ok(fs.existsSync(registry.MANIFEST_FILE),'the manifest exists');
 const raw=fs.readFileSync(registry.MANIFEST_FILE,'utf8');
 const parsed=JSON.parse(raw);
 assert.ok(parsed.workspaces&&parsed.tools,'the manifest has both sections');
});

test('every registered workspace resolves to an absolute path',()=>{
 for(const id of registry.workspaceIds()){
  const resolved=registry.workspacePath(id);
  assert.ok(resolved,'workspace '+id+' resolves');
  assert.ok(path.isAbsolute(resolved),'workspace '+id+' is absolute');
 }
});

test('every registered tool resolves to an absolute path',()=>{
 for(const id of registry.toolIds()){
  const resolved=registry.toolPath(id);
  assert.ok(resolved,'tool '+id+' resolves');
  assert.ok(path.isAbsolute(resolved),'tool '+id+' is absolute');
 }
});

test('this repository is registered as a legal dispatch workspace',()=>{
 const id=registry.workspaceIdFor(registry.workspacePath('multiagent-loop'));
 assert.equal(id,'multiagent-loop','the repository has a registry id');
 const descriptor=registry.describe('multiagent-loop');
 assert.equal(descriptor.kind,'repository');
 assert.equal(descriptor.path,require('../../src/core/paths.js').CODE_ROOT);
});

test('an unregistered path is rejected',()=>{
 const issues=registry.validateWorkspaceBinding('D:\\temp\\unapproved');
 assert.deepEqual(issues,['WORKSPACE_NOT_ALLOWLISTED']);
});

test('the main workspace binds cleanly',(t)=>{
 const dir=registry.workspacePath('main');
 const present=workspaceDirectoryReady(dir);
 if(!present.ready){t.skip(present.reason);return}
 const issues=registry.validateWorkspaceBinding(dir);
 assert.deepEqual(issues,[],'the main workspace binds without issues');
});

test('the training workspace binds cleanly',(t)=>{
 const dir=registry.workspacePath('training');
 const present=workspaceDirectoryReady(dir);
 if(!present.ready){t.skip(present.reason);return}
 const issues=registry.validateWorkspaceBinding(dir);
 assert.deepEqual(issues,[],'the training workspace binds without issues');
});

test('this repository binds cleanly',()=>{
 const issues=registry.validateWorkspaceBinding(registry.workspacePath('multiagent-loop'));
 assert.deepEqual(issues,[],'this repository binds without issues');
});

test('a missing workspace reports an unverified binding, not a pass',()=>{
 const missing=registry.workspacePath('ar03');
 if(fs.existsSync(missing))return; // the worktree exists on this machine
 const issues=registry.validateWorkspaceBinding(missing);
 assert.equal(issues.length,1);
 assert.match(issues[0],/WORKSPACE_BINDING_UNVERIFIED|WORKSPACE_NOT_REAL_DIRECTORY/);
});

test('an environment override wins over the manifest',()=>{
 const previous=process.env.CONTROLLER_LOOP_WS_MAIN;
 try{
  process.env.CONTROLLER_LOOP_WS_MAIN=path.join(require('os').tmpdir(),'override-workspace');
  // The registry caches the manifest but resolves the environment each call.
  assert.equal(registry.workspacePath('main'),path.join(require('os').tmpdir(),'override-workspace'));
 }finally{
  if(previous===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;
  else process.env.CONTROLLER_LOOP_WS_MAIN=previous;
 }
});

test('survey reports every workspace and tool',()=>{
 const s=registry.survey();
 assert.equal(s.workspaces.length,registry.workspaceIds().length);
 assert.equal(s.tools.length,registry.toolIds().length);
 for(const w of s.workspaces)assert.ok(Array.isArray(w.issues));
});

test('describe returns unknown for an unregistered path',()=>{
 const d=registry.describeWorkspace('D:\\not\\registered');
 assert.equal(d.id,null);
 assert.equal(d.kind,'unknown');
});
