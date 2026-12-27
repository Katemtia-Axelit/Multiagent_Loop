'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const bindings = require('../../src/core/cursor-wake-binding-store.js');
const evidence = require('../../src/core/cursor-terminal-evidence.js');

const conversation = 'a1111111-1111-4111-8111-111111111111';
const otherConversation = 'd4444444-4444-4444-8444-444444444444';
const generation = 'b2222222-2222-4222-8222-222222222222';
const start = '2026-12-22T12:00:00.000Z';
const binding = { state: 'ARMED', no_retry: true, task_id: 'TASK-TERMINAL-TEST',
  task_token: 'DOT_TERMINAL_EVIDENCE_TEST_01', plan_token: 'PLAN_TERMINAL_EVIDENCE_TEST_01',
  phase: 'BuildComplete', expected_workspace: 'C:/workspace/repo',
  expected_model: 'claude-opus-5-5-xhigh-fast', conversation_id: conversation,
  generation_id: null, task_started_utc: start, codex_thread_id: 'c3333333-3333-4333-8333-333333333333',
  codex_thread_title: 'test', plans_directory: 'D:/workspace/repo/Plans' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-terminal-evidence-'));
  const traceRoot = path.join(root, 'traces');
  const projectsRoot = path.join(root, 'projects');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  bindings.writeActiveBinding(root, binding);
  return { root, traceRoot, projectsRoot };
}
function stop(overrides = {}) {
  return { hook_event_name: 'sessionEnd', conversation_id: conversation, generation_id: generation,
    timestamp: '2026-12-22T12:01:00.000Z', status: 'completed', model: binding.expected_model,
    workspace_roots: ['C:/workspace/repo'], ...overrides };
}

test('terminal hook records exact scoped identity and fences a late duplicate without waking', t => {
  const { root } = fixture(t);
  const proof = evidence.recordTerminal(root, stop());
  assert.equal(proof.status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(proof.no_wake, true);
  assert.equal(proof.no_retry, true);
  assert.equal(evidence.recordTerminal(root, stop()).status, 'TERMINAL_EVIDENCE_DUPLICATE');
  assert.equal(evidence.isFenced(root, { conversation_id: conversation, generation_id: generation }), true);
});

test('missing or mismatched terminal identity creates no proof and cannot fence another generation', t => {
  const { root } = fixture(t);
  assert.equal(evidence.recordTerminal(root, stop({ generation_id: '' })).status, 'TERMINAL_IDENTITY_MISSING');
  assert.equal(evidence.recordTerminal(root, stop({ conversation_id: otherConversation })).status,
    'TERMINAL_CONVERSATION_MISMATCH');
  assert.equal(evidence.recordTerminal(root, stop({ status: 'running' })).status, 'TERMINAL_STATUS_UNVERIFIED');
  assert.equal(evidence.recordTerminal(root, stop({ timestamp: '2026-12-22T11:59:59.000Z' })).status,
    'TERMINAL_TIME_BINDING_UNVERIFIED');
  assert.equal(evidence.isFenced(root, { conversation_id: conversation, generation_id: generation }), false);
});

test('late event fence is scoped to the terminal conversation and generation', t => {
  const { root } = fixture(t);
  assert.equal(evidence.recordTerminal(root, stop()).status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(evidence.isFenced(root, { conversation_id: conversation, generation_id: generation }), true);
  assert.equal(evidence.isFenced(root, { conversation_id: conversation,
    generation_id: 'e5555555-5555-4555-8555-555555555555' }), false);
});

test('maintenance provider accepts only a task-scoped sessionEnd proof for the complete active set', t => {
  const { root } = fixture(t);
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
    workspace_roots: ['/C:/workspace/repo'] };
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
  const name = crypto.randomUUID() + '.json';
  fs.writeFileSync(path.join(dir, name), JSON.stringify(claim));
}

test('verified BuildComplete afterAgentResponse fences only its exact completed task generation', t => {
  const { root } = fixture(t);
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
  const { root } = fixture(t);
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
  const { root } = fixture(t);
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

const secondToken = 'DOT_TERMINAL_EVIDENCE_TEST_02';
const secondConversation = 'e5555555-5555-4555-8555-555555555555';

function writePool(root, leases) {
  const pool = require('../../src/core/worker-pool-store.js');
  fs.mkdirSync(path.dirname(pool.configPath(root)), { recursive: true });
  fs.writeFileSync(pool.configPath(root), JSON.stringify({ schema_version: 1, capacity: 2, learning_active: true }));
  const dir = path.join(root, 'state', 'worker-pool', 'leases');
  fs.mkdirSync(dir, { recursive: true });
  for (const lease of leases) fs.writeFileSync(path.join(dir, lease.worker_id + '.json'), JSON.stringify({
    schema_version: 1, worker_id: lease.worker_id, project_id: 'proj', workspace_id: 'main',
    workspace_path: lease.workspace_path, controller_id: 'main', task_token: lease.task_token,
    task_id: lease.task_id, lease_epoch: 1, state: lease.state, ...(lease.state === 'UNKNOWN' ? { no_retry: true } : {})
  }));
}
function writeTranscript(root, projectsRoot, conversationId, status) {
  const dir = path.join(projectsRoot, 'proj', 'agent-transcripts', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, conversationId + '.jsonl'),
    JSON.stringify({ type: 'turn_ended', status }) + '\n');
}
function writeResponse(root, traceRoot, conversationId, generationId, timestamp) {
  const dir = path.join(traceRoot, 'repo', conversationId);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'responses.jsonl'), JSON.stringify({
    hook_event_name: 'afterAgentResponse', conversation_id: conversationId,
    generation_id: generationId, timestamp
  }) + '\n');
}

test('pool terminal events resolve only lease-scoped bindings and refuse cross-slot collisions', t => {
  const { root } = fixture(t);
  const second = { ...binding, task_token: secondToken, task_id: 'TASK-TERMINAL-SECOND',
    conversation_id: secondConversation, expected_workspace: 'C:/workspace/other' };
  bindings.writeTaskBinding(root, second);
  bindings.writeTaskBinding(root, binding);
  writePool(root, [
    { worker_id: 'worker-1', workspace_path: 'C:/workspace/repo', task_token: binding.task_token,
      task_id: binding.task_id, state: 'ACTIVE' },
    { worker_id: 'worker-2', workspace_path: 'C:/workspace/other', task_token: secondToken,
      task_id: second.task_id, state: 'RESERVED' }
  ]);
  // In pool mode the global pointer is informational only; never overwrite
  // an ARMED pointer owned by another live task, and write a raw pointer here
  // to prove a stale global pointer is not treated as authority.
  fs.mkdirSync(path.join(root,'state'),{recursive:true});
  fs.writeFileSync(path.join(root,'state','cursor-wake-binding.json'),JSON.stringify({...binding,conversation_id:otherConversation,
   task_token:'DOT_UNRELATED_GLOBAL_POINTER'}));
  assert.equal(evidence.recordTerminal(root, stop()).status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(evidence.recordTerminal(root, stop({ conversation_id: secondConversation,
    generation_id: 'f6666666-6666-4666-8666-666666666666',
    workspace_roots: ['C:/workspace/other'],
    timestamp: '2026-12-22T12:02:00.000Z' })).status, 'TERMINAL_EVIDENCE_RECORDED');
  const collision = evidence.classifySlotContinuation(root, binding.task_token);
  assert.equal(collision.status, 'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY');
  assert.equal(collision.reason_code, 'GLOBAL_POINTER_NON_AUTHORITY');
  assert.equal(collision.no_retry, true);
  assert.equal(collision.wake_sent, false);
});

test('classifySlotContinuation requires unique post-intent terminal evidence and fails closed on collision', t => {
  const { root, traceRoot, projectsRoot } = fixture(t);
  const opts = { traceRoot, projectsRoot };
  bindings.writeTaskBinding(root, binding);
  writePool(root, [{ worker_id: 'worker-1', workspace_path: 'C:/workspace/repo',
    task_token: binding.task_token, task_id: binding.task_id, state: 'ACTIVE' }]);
  writePool(root, [{ worker_id: 'worker-1', workspace_path: 'C:/workspace/repo',
    task_token: binding.task_token, task_id: binding.task_id, state: 'ACTIVE' }]);
  assert.equal(evidence.classifySlotContinuation(root, 'SHORT', opts).reason_code, 'SLOT_TASK_TOKEN_INVALID');
  assert.equal(evidence.classifySlotContinuation(root, secondToken, opts).reason_code, 'SLOT_BINDING_UNAVAILABLE');
  assert.equal(evidence.classifySlotContinuation(root, binding.task_token, opts).status,
    'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY');
  writeTranscript(root, projectsRoot, conversation, 'success');
  assert.equal(evidence.classifySlotContinuation(root, binding.task_token, opts).reason_code,
    'SLOT_TERMINAL_PROOF_INCOMPLETE');
  evidence.recordTerminal(root, stop());
  writeResponse(root, traceRoot, conversation, generation, '2026-12-22T12:01:00.000Z');
  const ready = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(ready.status, 'SLOT_CONTINUATION_READY_FOR_REVIEW');
  assert.equal(ready.no_retry, true);
  assert.equal(ready.wake_sent, false);
  assert.equal(ready.claim_created, false);
  assert.equal(ready.slot_released, false);
  writeResponse(root, traceRoot, conversation, 'f6666666-6666-4666-8666-666666666666',
    '2026-12-22T12:02:00.000Z');
  const collision = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(collision.status, 'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY');
  assert.equal(collision.reason_code, 'SLOT_GENERATION_COLLISION');
  // Cross-slot conversation collision fails closed.
  const second = { ...binding, task_token: secondToken, task_id: 'TASK-TERMINAL-SECOND',
    conversation_id: conversation };
  bindings.writeTaskBinding(root, second);
  writePool(root, [
    { worker_id: 'worker-1', workspace_path: 'C:/workspace/repo', task_token: binding.task_token,
      task_id: binding.task_id, state: 'ACTIVE' },
    { worker_id: 'worker-2', workspace_path: 'C:/workspace/other', task_token: secondToken,
      task_id: second.task_id, state: 'RESERVED' }
  ]);
  const convCollision = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(convCollision.reason_code, 'SLOT_CONVERSATION_COLLISION');
});

test('classifySlotContinuation separates confirmed Build generation from UNKNOWN invocation and isolates slots', t => {
  const { root, traceRoot, projectsRoot } = fixture(t);
  const opts = { traceRoot, projectsRoot };
  const isolated = { ...binding, committed_plan_generation_id: generation,
    earlier_failed_generation_ids: ['f6666666-6666-4666-8666-666666666666'],
    generation_isolation: 'REVIEWED_COMMITTED_PLAN_SEPARATED_FROM_EARLIER_FAILURE' };
  bindings.writeTaskBinding(root, isolated);
  writePool(root, [{ worker_id: 'worker-1', workspace_path: 'C:/workspace/repo',
    task_token: binding.task_token, task_id: binding.task_id, state: 'ACTIVE' }]);
  writeTranscript(root, projectsRoot, conversation, 'success');
  assert.equal(evidence.recordTerminal(root, stop()).status, 'TERMINAL_EVIDENCE_RECORDED');
  writeResponse(root, traceRoot, conversation, generation, '2026-12-22T12:01:00.000Z');
  const invocations = path.join(root, 'state', 'cursor-build-invocations');
  fs.mkdirSync(invocations, { recursive: true });
  const invocationFile = path.join(invocations, binding.task_token + '.json');
  const uncertain = { status: 'BUILD_CLICK_UNCERTAIN_NO_RETRY',
    outcome: 'UNKNOWN_NO_GENERATION_START_PROOF',
    activation_surface: 'ORIGINAL_EDITOR_TOP_BUILD', no_retry: true };
  fs.writeFileSync(invocationFile, JSON.stringify(uncertain));
  const unknown = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(unknown.status, 'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY');
  assert.equal(unknown.reason_code, 'SLOT_BUILD_GENERATION_UNPROVEN_UNKNOWN');
  assert.equal(unknown.build_generation_confirmed, false);
  assert.equal(unknown.build_activation_surface, 'ORIGINAL_EDITOR_TOP_BUILD');
  assert.equal(unknown.build_outcome, 'UNKNOWN_NO_GENERATION_START_PROOF');
  assert.equal(unknown.committed_plan_generation_id, generation);
  assert.equal(unknown.no_retry, true);
  assert.equal(unknown.wake_sent, false);
  assert.equal(unknown.slot_released, false);
  assert.equal(unknown.claim_created, false);
  fs.writeFileSync(invocationFile, JSON.stringify({ status: 'BUILD_CLICK_SUBMITTED',
    outcome: 'GENERATION_START_OBSERVED', activation_surface: 'ORIGINAL_EDITOR_TOP_BUILD',
    generation_evidence: { generation_id: generation, generation_confirmed: true }, no_retry: true }));
  const confirmed = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(confirmed.status, 'SLOT_CONTINUATION_READY_FOR_REVIEW');
  assert.equal(confirmed.build_generation_confirmed, true);
  assert.equal(confirmed.build_generation_id, generation);
  assert.equal(confirmed.build_activation_surface, 'ORIGINAL_EDITOR_TOP_BUILD');
  assert.equal(confirmed.committed_plan_generation_id, generation);
  assert.deepEqual(confirmed.earlier_failed_generation_ids, ['f6666666-6666-4666-8666-666666666666']);
  assert.equal(confirmed.generation_isolation, 'REVIEWED_COMMITTED_PLAN_SEPARATED_FROM_EARLIER_FAILURE');
  // A second independent slot has its own terminal proof and UNKNOWN Build generation.
  const second = { ...binding, task_token: secondToken, task_id: 'TASK-TERMINAL-SECOND',
    conversation_id: secondConversation, expected_workspace: 'C:/workspace/other' };
  bindings.writeTaskBinding(root, second);
  bindings.writeActiveBinding(root, second);
  writePool(root, [
    { worker_id: 'worker-1', workspace_path: 'C:/workspace/repo', task_token: binding.task_token,
      task_id: binding.task_id, state: 'ACTIVE' },
    { worker_id: 'worker-2', workspace_path: 'C:/workspace/other', task_token: secondToken,
      task_id: second.task_id, state: 'ACTIVE' }
  ]);
  writeTranscript(root, projectsRoot, secondConversation, 'success');
  assert.equal(evidence.recordTerminal(root, stop({ conversation_id: secondConversation,
    generation_id: 'f6666666-6666-4666-8666-666666666666',
    workspace_roots: ['C:/workspace/other'],
    timestamp: '2026-12-22T12:02:00.000Z' })).status, 'TERMINAL_EVIDENCE_RECORDED');
  writeResponse(root, traceRoot, secondConversation, 'f6666666-6666-4666-8666-666666666666',
    '2026-12-22T12:02:00.000Z');
  fs.writeFileSync(path.join(invocations, secondToken + '.json'),
    JSON.stringify({ status: 'BUILD_CLICK_UNCERTAIN_NO_RETRY',
      outcome: 'UNKNOWN_NO_GENERATION_START_PROOF',
      activation_surface: 'ORIGINAL_EDITOR_TOP_BUILD', no_retry: true }));
  const secondResult = evidence.classifySlotContinuation(root, secondToken, opts);
  assert.equal(secondResult.status, 'SLOT_CONTINUATION_UNCERTAIN_NO_RETRY');
  assert.equal(secondResult.reason_code, 'SLOT_BUILD_GENERATION_UNPROVEN_UNKNOWN');
  assert.equal(secondResult.build_generation_id, null);
  bindings.writeActiveBinding(root, isolated);
  const firstStill = evidence.classifySlotContinuation(root, binding.task_token, opts);
  assert.equal(firstStill.status, 'SLOT_CONTINUATION_READY_FOR_REVIEW');
  assert.equal(firstStill.build_generation_id, generation);
  assert.equal(evidence.classifySlotContinuation(root, secondToken, opts).reason_code,
    'GLOBAL_POINTER_NON_AUTHORITY');
});
