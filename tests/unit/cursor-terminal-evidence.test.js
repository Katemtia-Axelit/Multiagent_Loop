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

function buildCompleteClaim(overrides = {}) {
  const event = { hook_event_name: 'afterAgentResponse', conversation_id: conversation,
    generation_id: generation, timestamp: null, model: binding.expected_model,
    workspace_roots: ['/D:/workspace/repo'] };
  const claimBinding = { ...binding, phase: 'BuildComplete', build_armed_at: start };
  return { schema_version: 1, task_id: binding.task_id, task_token: binding.task_token,
    phase: 'BuildComplete', conversation_id: conversation, generation_id: generation,
    workspace: binding.expected_workspace, model: binding.expected_model,
    status: 'SEND_UNCERTAIN_NO_RETRY', no_retry: true,
    claimed_at: '2026-12-22T12:01:00.000Z', completed_at: '2026-12-22T12:01:05.000Z',
    event, binding: claimBinding,
    receiver_stages: ['session_binding_verified', 'expected_generation_found', 'transcript_success_verified',
      'plan_binding_verified', 'bound_generation_validated'],
    ...overrides };
}

function writeBuildCompleteClaim(root, claim) {
  const dir = path.join(root, 'state', 'cursor-wake-event-claims');
  fs.mkdirSync(dir, { recursive: true });
  const name = require('node:crypto').randomUUID() + '.json';
  fs.writeFileSync(path.join(dir, name), JSON.stringify(claim));
}

test('verified BuildComplete afterAgentResponse fences only its exact completed task generation', t => {
  const root = fixture(t);
  const claim = buildCompleteClaim();
  writeBuildCompleteClaim(root, claim);
  const proof = evidence.inspectActiveTaskProofs(root, { count: 0, errors: [], tasks: [] });
  assert.equal(proof.all_active_sessions_ended, false);
  assert.equal(proof.all_active_generations_quiescent, true);
  assert.equal(proof.tasks[0].status, 'GENERATION_RESPONSE_END_PROVEN');
  assert.equal(proof.tasks[0].generation_id, generation);
  assert.equal(evidence.isFenced(root, claim.event), true);
  assert.equal(evidence.isFenced(root, { ...claim.event, generation_id: 'e5555555-5555-4555-8555-555555555555' }), false);
});

test('BuildComplete generation stop proof fails closed on scope mismatch or duplicate claims', t => {
  const root = fixture(t);
  writeBuildCompleteClaim(root, buildCompleteClaim({ model: 'other-model' }));
  const mismatch = evidence.inspectActiveTaskProofs(root, { count: 0, errors: [], tasks: [] });
  assert.equal(mismatch.all_active_generations_quiescent, false);
  assert.equal(mismatch.tasks[0].status, 'NO_STOP_PROOF');

  writeBuildCompleteClaim(root, buildCompleteClaim({ generation_id: 'e5555555-5555-4555-8555-555555555555',
    event: { ...buildCompleteClaim().event, generation_id: 'e5555555-5555-4555-8555-555555555555' } }));
  writeBuildCompleteClaim(root, buildCompleteClaim({ generation_id: 'f6666666-6666-4666-8666-666666666666',
    event: { ...buildCompleteClaim().event, generation_id: 'f6666666-6666-4666-8666-666666666666' } }));
  const duplicate = evidence.inspectActiveTaskProofs(root, { count: 0, errors: [], tasks: [] });
  assert.equal(duplicate.all_active_generations_quiescent, false);
  assert.equal(duplicate.tasks[0].status, 'MULTIPLE_BUILD_COMPLETE_STOP_PROOFS');
});

test('terminal evidence recorded before durable build intent cannot be accepted as stop proof', t => {
  const root = fixture(t);
  const intentAt = '2026-12-22T12:01:30.000Z';
  const intentFile = path.join(root, 'state', 'cursor-build-invocations', binding.task_token + '.json');
  fs.mkdirSync(path.dirname(intentFile), { recursive: true });
  fs.writeFileSync(intentFile, JSON.stringify({
    schema_version: 1, status: 'BUILD_CLICK_INTENT_NO_RETRY', created_at: intentAt
  }));
  const claim = buildCompleteClaim({
    event: { ...buildCompleteClaim().event, timestamp: '2026-12-22T12:01:00.000Z' },
    binding: { ...buildCompleteClaim().binding, build_intent_at: intentAt,
      build_intent_file: 'state/cursor-build-invocations/' + binding.task_token + '.json' }
  });
  bindings.writeActiveBinding(root, claim.binding);
  writeBuildCompleteClaim(root, claim);
  const proof = evidence.inspectActiveTaskProofs(root, { count: 0, errors: [], tasks: [] });
  assert.equal(proof.all_active_generations_quiescent, false);
  assert.equal(evidence.findBuildCompleteResponseProof(root, claim.binding).status, 'NO_STOP_PROOF');

  const postIntent = { ...claim, generation_id: 'f6666666-6666-4666-8666-666666666666',
    event: { ...claim.event, generation_id: 'f6666666-6666-4666-8666-666666666666',
      timestamp: '2026-12-22T12:02:00.000Z' } };
  writeBuildCompleteClaim(root, postIntent);
  const valid = evidence.inspectActiveTaskProofs(root, { count: 0, errors: [], tasks: [] });
  assert.equal(valid.all_active_generations_quiescent, true);
  assert.equal(evidence.isFenced(root, postIntent.event), true);
});
