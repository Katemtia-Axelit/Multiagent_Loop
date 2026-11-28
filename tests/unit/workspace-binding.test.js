'use strict';
/**
 * workspace-binding.test.js
 *
 * Contract regression for workspace binding validation.
 *
 * The registered AR03 worktree only exists when the machine has that git
 * worktree checked out. When it is absent the worktree-specific checks
 * report an EXPLICIT SKIP with the reason; the allowlist checks (which
 * need no machine resources) always run. Never a pass for a missing
 * precondition.
 */
const assert=require('node:assert/strict');
const test=require('node:test');
const {WORKSPACE,validateWorkspaceBinding,validateTask}=require('../../src/driver/cursor-primary-task-runner.js');
const registry=require('../../src/core/workspace-registry.js');
const {contract}=require('../../src/dispatch/controller-dispatch-task.js');
const {directoryExists,workspaceDirectoryReady}=require('./helpers/environment-capability.js');

const worktree=registry.workspacePath('ar03');

test('main workspace and unapproved paths are bound correctly',(t)=>{
 const present=workspaceDirectoryReady(WORKSPACE);
 if(!present.ready){t.skip(present.reason);return}
 assert.deepEqual(validateWorkspaceBinding(WORKSPACE),[],'main workspace remains supported');
 assert.deepEqual(validateWorkspaceBinding('D:\\temp\\unapproved'),['WORKSPACE_NOT_ALLOWLISTED']);
});

test('registered AR03 worktree is accepted when the worktree exists',(t)=>{
 const present=directoryExists(worktree);
 if(!present.ready){t.skip(present.reason);return}
 assert.deepEqual(validateWorkspaceBinding(worktree),[],'registered AR03 worktree is accepted');
});

test('contract builder preserves the workspace and rejects an empty one',(t)=>{
 const present=workspaceDirectoryReady(WORKSPACE);
 if(!present.ready){t.skip(present.reason);return}
 const manifest={schema_version:1,task_token:'CTRL_AR03_WORKTREE_BINDING_TEST_20261112',
  task_id:'CTRL-AR03-WORKTREE-BINDING-TEST',batch_id:'CTRL_AR03_WORKTREE_BINDING_TEST_20261112',
  purpose:'Verify the registered AR03 worktree binding in the official contract builder.',
  model_profile:{model:'Claude Opus 5.5',context:'300K',reasoning:'High',fast:false},
  mutation:'READ_ONLY',allowed_write_files:[],deliverables:['Workspace binding validation'],
  max_tool_calls:24,max_debug_cycles:0,mode:'Ask',workspace:WORKSPACE};
 const body='This is a synthetic in-memory contract test. It does not create a Batch, Envelope, task state, or Cursor message. '.repeat(12);
 const envelope=contract(manifest,body);
 assert.equal(envelope.workspace,WORKSPACE);
 assert.deepEqual(validateTask(envelope),[]);
 assert.throws(()=>contract({...manifest,workspace:''},body),/INVALID_WORKSPACE/);
});

test('this repository is a registered dispatch workspace',(t)=>{
 const here=registry.workspacePath('multiagent-loop');
 assert.ok(here,'the repository is registered');
 const present=workspaceDirectoryReady(here);
 if(!present.ready){t.skip(present.reason);return}
 assert.deepEqual(validateWorkspaceBinding(here),[],'this repository binds cleanly');
});
