'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const bindings = require('../../src/core/cursor-wake-binding-store.js');
const evidence = require('../../src/core/cursor-terminal-evidence.js');
const adapter = require('../../src/watchers/cursor-lifecycle-hook.js');

const conversation = 'a1111111-1111-4111-8111-111111111111';
const generation = 'b2222222-2222-4222-8222-222222222222';
const start = '2026-12-22T12:00:00.000Z';
const binding = { state: 'ARMED', no_retry: true, task_id: 'TASK-TERMINAL-TEST',
  task_token: 'DOT_TERMINAL_EVIDENCE_TEST_01', plan_token: 'PLAN_TERMINAL_EVIDENCE_TEST_01',
  phase: 'BuildComplete', expected_workspace: 'D:\\workspace\\repo',
  expected_model: 'claude-opus-5-5-xhigh-fast', conversation_id: conversation,
  generation_id: null, task_started_utc: start, codex_thread_id: 'c3333333-3333-4333-8333-333333333333',
  codex_thread_title: 'test', plans_directory: 'D:\\workspace\\repo\\Plans' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-terminal-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  bindings.writeActiveBinding(root, binding);
  return root;
}
function stop(overrides = {}) {
  return { hook_event_name: 'sessionEnd', conversation_id: conversation, generation_id: generation,
    timestamp: '2026-12-22T12:01:00.000Z', status: 'completed', model: binding.expected_model,
    workspace_roots: ['D:/workspace/repo'], ...overrides };
}

test('terminal hook records exact scoped identity and fences a late duplicate without waking', t => {
  const root = fixture(t);
  const proof = adapter.route(stop(), { dataRoot: root });
  assert.equal(proof.status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(proof.no_wake, true);
  assert.equal(proof.no_retry, true);
  assert.equal(adapter.route(stop(), { dataRoot: root }).status, 'TERMINAL_EVIDENCE_DUPLICATE');
  let sends = 0;
  const late = adapter.route({ ...stop(), hook_event_name: 'afterAgentResponse', text: 'private' }, {
    dataRoot: root, runConsumer: () => { sends++; return { status: 0 }; }
  });
  assert.equal(late.status, 'LATE_GENERATION_FENCED_NO_SEND');
  assert.equal(sends, 0);
  const claims = path.join(root, 'state', 'cursor-wake-event-claims');
  assert.equal(fs.existsSync(claims) ? fs.readdirSync(claims).length : 0, 0);
});

test('missing or mismatched terminal identity creates no proof and cannot fence another generation', t => {
  const root = fixture(t);
  assert.equal(evidence.recordTerminal(root, stop({ generation_id: '' })).status, 'TERMINAL_IDENTITY_MISSING');
  assert.equal(evidence.recordTerminal(root, stop({ conversation_id: 'd4444444-4444-4444-8444-444444444444' })).status,
    'TERMINAL_CONVERSATION_MISMATCH');
  assert.equal(evidence.recordTerminal(root, stop({ status: 'running' })).status, 'TERMINAL_STATUS_UNVERIFIED');
  assert.equal(evidence.recordTerminal(root, stop({ timestamp: '2026-12-22T11:59:59.000Z' })).status,
    'TERMINAL_TIME_BINDING_UNVERIFIED');
  assert.equal(evidence.isFenced(root, { conversation_id: conversation, generation_id: generation }), false);
});

test('late event fence is scoped to the terminal conversation and generation', t => {
  const root = fixture(t);
  assert.equal(evidence.recordTerminal(root, stop()).status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(evidence.isFenced(root, { conversation_id: conversation, generation_id: generation }), true);
  assert.equal(evidence.isFenced(root, { conversation_id: conversation,
    generation_id: 'e5555555-5555-4555-8555-555555555555' }), false);
});

test('maintenance provider accepts only a task-scoped sessionEnd proof for the complete active set', t => {
  const root = fixture(t);
  evidence.recordTerminal(root, stop());
  const accepted = evidence.inspectActiveTaskProofs(root, { count: 1, errors: [], tasks: [
    { task_id: binding.task_id, task_token: binding.task_token, state: 'RUNNING' }
  ] });
  assert.equal(accepted.complete_inventory, true);
  assert.equal(accepted.all_active_sessions_ended, true);
  assert.equal(accepted.tasks[0].status, 'SESSION_END_PROVEN');
  const wrongTask = evidence.inspectActiveTaskProofs(root, { count: 1, errors: [], tasks: [
    { task_id: 'OTHER-TASK', task_token: binding.task_token, state: 'RUNNING' }
  ] });
  assert.equal(wrongTask.all_active_sessions_ended, false);
  const incomplete = evidence.inspectActiveTaskProofs(root, { count: 2, errors: [], tasks: [
    { task_id: binding.task_id, task_token: binding.task_token, state: 'RUNNING' }
  ] });
  assert.equal(incomplete.all_active_sessions_ended, false);
});
