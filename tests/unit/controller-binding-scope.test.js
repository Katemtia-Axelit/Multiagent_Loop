'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths.js');
const { inspectBindingScope, resolveTaskToken } = require('../../src/dispatch/controller-dispatch-task.js');
const { consume } = require('../../src/watchers/cursor-hook-wake-consumer.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-binding-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state');
  fs.mkdirSync(state, { recursive: true });
  const bindingFile = path.join(state, 'cursor-wake-binding.json');
  const binding = {
    schema_version: 1,
    state: 'ARMED',
    no_retry: true,
    task_id: 'DOT-INFRA-38-RUNTIME-FOLLOWUP-TEST',
    task_token: 'DOT_INFRA_38_RUNTIME_FOLLOWUP_TEST',
    plan_token: 'PLAN_INFRA_38_RUNTIME_FOLLOWUP_TEST',
    phase: 'PlanReady',
    expected_workspace: path.join(root, 'multiagent-workspace'),
    expected_model: 'claude-opus-5-5-xhigh-fast',
    codex_thread_id: '11111111-1111-4111-8111-111111111111',
    codex_thread_title: 'Infrastructure Codex',
    plans_directory: path.join(root, 'plans'),
    conversation_id: null,
    generation_id: null
  };
  const contents = JSON.stringify(binding, null, 2) + '\n';
  fs.writeFileSync(bindingFile, contents);
  return { root, bindingFile, binding, contents };
}

test('binding scope inspection preserves an unresolved binding owned by another workspace', (t) => {
  const f = fixture(t);
  const requested = path.join(f.root, 'learning-workspace');
  const result = inspectBindingScope(requested, { root: f.root });
  assert.equal(result.stage, 'ACTIVE_BINDING_OTHER_WORKSPACE_NO_RETRY');
  assert.equal(result.reason_code, 'WAKE_TARGET_WORKSPACE_MISMATCH');
  assert.equal(result.can_replace, false);
  assert.equal(result.no_retry, true);
  assert.equal(result.conversation_bound, false);
  assert.equal(result.generation_bound, false);
  assert.equal(result.no_write, true);
  assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), f.contents);
});

test('BuildComplete inspection reports the armed Plan generation as bound', (t) => {
  const f = fixture(t);
  const binding = { ...f.binding, phase: 'BuildComplete',
    conversation_id: '22222222-2222-4222-8222-222222222222',
    build_armed_from_generation: '33333333-3333-4333-8333-333333333333' };
  fs.writeFileSync(f.bindingFile, JSON.stringify(binding));
  const result = inspectBindingScope(binding.expected_workspace, { root: f.root });
  assert.equal(result.phase, 'BuildComplete');
  assert.equal(result.conversation_bound, true);
  assert.equal(result.generation_bound, true);
  assert.equal(result.active_binding, true);
  assert.equal(result.can_replace, false);
});

test('inspect-binding-scope CLI resolves a registered workspace and does not mutate state', (t) => {
  const f = fixture(t);
  const requested = path.join(f.root, 'learning-workspace');
  fs.mkdirSync(requested, { recursive: true });
  const result = spawnSync(process.execPath,
    [path.join(CODE_ROOT, 'src', 'dispatch', 'controller-dispatch-task.js'), 'inspect-binding-scope', 'main'],
    { encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: f.root, CONTROLLER_LOOP_WS_MAIN: requested } });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.stage, 'ACTIVE_BINDING_OTHER_WORKSPACE_NO_RETRY');
  assert.equal(report.workspace_id, 'main');
  assert.equal(report.reason_code, 'WAKE_TARGET_WORKSPACE_MISMATCH');
  assert.equal(report.can_replace, false);
  assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), f.contents);
});

test('late event from another workspace cannot claim or send through the unresolved binding', (t) => {
  const f = fixture(t);
  const runWorkspace = path.join(f.root, 'learning-workspace');
  let senderCalls = 0;
  const result = consume({
    hook_event_name: 'afterAgentResponse',
    conversation_id: '22222222-2222-4222-8222-222222222222',
    generation_id: '33333333-3333-4333-8333-333333333333',
    model: 'claude-opus-5-5-xhigh-fast',
    workspace_roots: [runWorkspace]
  }, {
    dataRoot: f.root,
    runClaimFn: () => { senderCalls += 1; return { status: 'WAKE_CONFIRMED' }; }
  });

  assert.equal(result.status, 'EVENT_WORKSPACE_MISMATCH');
  assert.equal(senderCalls, 0);
  assert.equal(fs.existsSync(path.join(f.root, 'state', 'cursor-wake-event-claims')), false);
  assert.equal(fs.readFileSync(f.bindingFile, 'utf8'), f.contents);
});

test('task id lookup returns only the exact registered runner token', (t) => {
  const f = fixture(t);
  const taskId = 'DOT-INFRA-TEST-TASK-20261220';
  const taskToken = 'DOT_INFRA_TEST_TASK_20261220';
  fs.mkdirSync(path.join(f.root, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(f.root, 'tasks', taskToken + '.json'), JSON.stringify({
    task_id: taskId,
    task_token: taskToken,
    workspace: 'D:\\fixture\\workspace',
    prompt: 'never returned by the resolver'
  }));

  const result = resolveTaskToken(taskId, { root: f.root });
  assert.deepEqual(result, {
    stage: 'REGISTERED_RUNNER_TOKEN',
    task_id: taskId,
    task_token: taskToken,
    workspace_id: null,
    run_id: null,
    no_write: true
  });
});

test('human task id passed as a runner token gets an actionable error', async () => {
  const { main } = require('../../src/dispatch/controller-dispatch-task.js');
  await assert.rejects(() => main(['preflight', 'DOT-LEARN-96-POOL-TEST']),
    /TASK_ID_IS_NOT_RUNNER_TOKEN_USE_RESOLVE_TASK_TOKEN/);
});

test('task id lookup refuses ambiguous duplicate registrations and unknown ids', (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, 'tasks'), { recursive: true });
  const taskId = 'DOT-INFRA-TEST-TASK-20261220';
  for (const token of ['DOT_INFRA_TEST_TASK_20261220_A', 'DOT_INFRA_TEST_TASK_20261220_B']) {
    fs.writeFileSync(path.join(f.root, 'tasks', token + '.json'), JSON.stringify({
      task_id: taskId, task_token: token
    }));
  }
  assert.equal(resolveTaskToken(taskId, { root: f.root }).stage, 'TASK_ID_AMBIGUOUS');
  assert.equal(resolveTaskToken('DOT-LEARN-96-POOL-NOT-REGISTERED', { root: f.root }).stage,
    'TASK_ID_NOT_REGISTERED');
});
