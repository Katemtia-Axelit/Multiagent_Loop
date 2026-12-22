'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths.js');
const bindings = require('../../src/core/cursor-wake-binding-store.js');
const adapter = require('../../src/watchers/cursor-lifecycle-hook.js');

const conversation = 'a1111111-1111-4111-8111-111111111111';
const generation = 'b2222222-2222-4222-8222-222222222222';
const token = 'DOT_LIFECYCLE_HOOK_TEST_01';
const binding = { state: 'ARMED', no_retry: true, task_id: 'TASK-LIFECYCLE-TEST', task_token: token,
  plan_token: 'PLAN_LIFECYCLE_HOOK_TEST_01', phase: 'BuildComplete', expected_workspace: 'D:\\workspace\\repo',
  expected_model: 'claude-opus-5-5-xhigh-fast', conversation_id: conversation,
  task_started_utc: '2026-12-22T12:00:00.000Z', codex_thread_id: 'c3333333-3333-4333-8333-333333333333',
  codex_thread_title: 'test', plans_directory: 'D:\\workspace\\repo\\Plans' };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-lifecycle-hook-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  bindings.writeActiveBinding(root, binding);
  return root;
}
function event(hook, overrides = {}) {
  return { hook_event_name: hook, conversation_id: conversation, generation_id: generation,
    timestamp: '2026-12-22T12:01:00.000Z', status: 'completed', model: binding.expected_model,
    workspace_roots: ['D:/workspace/repo'], ...overrides };
}

test('production adapter sends terminal hooks to evidence only and fences late response before consumer', t => {
  const root = fixture(t);
  let consumerCalls = 0;
  const runConsumer = () => { consumerCalls++; return { status: 0, stdout: '{"status":"WAKE_CONFIRMED"}\n' }; };
  assert.equal(adapter.route(event('sessionEnd'), { dataRoot: root, runConsumer }).status,
    'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(adapter.route(event('sessionEnd'), { dataRoot: root, runConsumer }).status,
    'TERMINAL_EVIDENCE_DUPLICATE');
  assert.equal(adapter.route(event('afterAgentResponse'), { dataRoot: root, runConsumer }).status,
    'LATE_GENERATION_FENCED_NO_SEND');
  assert.equal(consumerCalls, 0);
});

test('non-terminal response delegates exactly once to existing consumer', t => {
  const root = fixture(t);
  let consumerCalls = 0;
  const response = adapter.route(event('afterAgentResponse', { generation_id:
    'd4444444-4444-4444-8444-444444444444' }), { dataRoot: root,
    runConsumer: (observed, options) => {
      consumerCalls++;
      assert.equal(observed.hook_event_name, 'afterAgentResponse');
      assert.equal(options.dataRoot, root);
      return { status: 0, stdout: '{"status":"VALIDATED_NO_SEND"}\n' };
    } });
  assert.equal(response.status, 'WAKE_CONSUMER_HANDLED');
  assert.equal(consumerCalls, 1);
});

test('actual hook executable writes only task-scoped terminal evidence in an isolated root', t => {
  const root = fixture(t);
  const file = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const result = cp.spawnSync(process.execPath, [file], { input: JSON.stringify(event('stop')),
    encoding: 'utf8', timeout: 15000, windowsHide: true,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root } });
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(receipt.no_wake, true);
  assert.equal(fs.readdirSync(path.join(root, 'state', 'cursor-terminal-evidence')).length, 1);
  assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);
});
