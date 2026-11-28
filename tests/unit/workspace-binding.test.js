'use strict';
const assert=require('node:assert/strict');
const {WORKSPACE,validateWorkspaceBinding,validateTask}=require('../../src/driver/cursor-primary-task-runner.js');
const {contract}=require('../../src/dispatch/controller-dispatch-task.js');
const worktree='D:\\Axelit\\.工作\\trae\\超级自动化学习工具-ar03';
assert.deepEqual(validateWorkspaceBinding(WORKSPACE),[],'main workspace remains supported');
assert.deepEqual(validateWorkspaceBinding(worktree),[],'registered AR03 worktree is accepted');
assert.deepEqual(validateWorkspaceBinding('D:\\temp\\unapproved'),['WORKSPACE_NOT_ALLOWLISTED']);
const manifest={schema_version:1,task_token:'CTRL_AR03_WORKTREE_BINDING_TEST_20261112',
 task_id:'CTRL-AR03-WORKTREE-BINDING-TEST',batch_id:'CTRL_AR03_WORKTREE_BINDING_TEST_20261112',
 purpose:'Verify the registered AR03 worktree binding in the official contract builder.',
 model_profile:{model:'Claude Opus 5.5',context:'300K',reasoning:'High',fast:false},
 mutation:'READ_ONLY',allowed_write_files:[],deliverables:['Workspace binding validation'],
 max_tool_calls:24,max_debug_cycles:0,mode:'Ask',workspace:worktree};
const body='This is a synthetic in-memory contract test. It does not create a Batch, Envelope, task state, or Cursor message. '.repeat(12);
const envelope=contract(manifest,body);
assert.equal(envelope.workspace,worktree);
assert.deepEqual(validateTask(envelope),[]);
assert.throws(()=>contract({...manifest,workspace:''},body),/INVALID_WORKSPACE/);
console.log(JSON.stringify({ok:true,checks:6,main:true,registered_worktree:true,unapproved_rejected:true,contract_workspace_preserved:true,empty_workspace_rejected:true,synthetic_only:true}));
