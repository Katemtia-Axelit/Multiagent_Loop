'use strict';
// Synthetic/tempfile tests for the #32 wake-continuation contract.
// No live DATA_ROOT, transport, service or native handoff is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const continuation = require('../../src/core/wake-continuation-contract.js');
const { continuationDecision } = require('../../src/dispatch/controller-dispatch-task.js');
const { escalateContinuationRequired } = require('../../src/dispatcher/wake-failure-escalation.js');

const TOKEN = 'DOT_INFRA_32_TEST_CONTINUATION_20261225';
const TASK_ID = 'DOT-INFRA-32-TEST-CONTINUATION-20261225';
const THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const CONV = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
const GEN = '8ad66825-99a4-432f-ba37-ec4761b92085';
const PLAN_TOKEN = 'DOT_INFRA_32_TEST_PLAN_20261225';
const WORKSPACE = 'D:\\Axelit\\.工作\\Multiagent_Loop';
const claimId = (token, phase, conv, gen) => crypto.createHash('sha256')
  .update([token, phase, conv, gen].join('\n')).digest('hex');

function baseClaim(overrides = {}) {
  return {
    schema_version: 1, status: 'TARGET_THREAD_OR_MODE_MISMATCH', no_retry: true,
    task_id: TASK_ID, task_token: TOKEN, phase: 'PlanReady',
    conversation_id: CONV, generation_id: GEN, model: 'claude-opus-5-6-high',
    receiver_status: 'TARGET_THREAD_OR_MODE_MISMATCH', receiver_exit_code: 4,
    receiver_send_attempted: false, receiver_ok: false,
    receiver_stages: ['script_started', 'initial_control_tree_read'],
    receiver_diagnostics: { title_matches: false, observed_title: 'dot' },
    binding: { task_id: TASK_ID, task_token: TOKEN, phase: 'PlanReady', no_retry: true,
      codex_thread_id: THREAD, codex_wake_target_source: 'REGISTERED_TASK_BINDING',
      plan_token: PLAN_TOKEN, expected_workspace: WORKSPACE },
    event: { hook_event_name: 'afterAgentResponse', conversation_id: CONV,
      generation_id: GEN, model: 'claude-opus-5-6-high' },
    ...overrides
  };
}
const binding = {
  task_id: TASK_ID, task_token: TOKEN, phase: 'PlanReady', no_retry: true,
  codex_thread_id: THREAD, codex_wake_target_source: 'REGISTERED_TASK_BINDING',
  plan_token: PLAN_TOKEN, expected_workspace: WORKSPACE
};
const lease = { state: 'ACTIVE', task_token: TOKEN, identity_sha256: 'A'.repeat(64) };
const claimFile = 'C:\\synthetic\\' + claimId(TOKEN, 'PlanReady', CONV, GEN) + '.json';

test('R1-shaped initial_control_tree_read exit 4 is proven PRE_SEND_REFUSAL and yields one bounded payload', () => {
  const claim = baseClaim();
  const decision = continuation.classifyContinuation({ claim, claimFile, binding, lease });
  assert.equal(decision.status, 'CONTINUATION_PRE_SEND_REFUSAL');
  assert.equal(decision.send_state, 'NOT_SENT');
  assert.equal(decision.continuation_class, 'PRE_SEND_REFUSAL');
  const details = continuation.buildContinuationDetails({ claim, claimId: decision.claim_id,
    evidence: { continuation_class: decision.continuation_class, send_state: decision.send_state } });
  assert.equal(details.event_type, 'runner-continuation-required');
  assert.equal(details.target_thread_id, THREAD);
  assert.equal(details.target_thread_source, 'REGISTERED_TASK_BINDING');
  assert.equal(details.review_turn_id, null);
  assert.equal(details.review_turn_source, 'NATIVE_TARGET_READ_REQUIRED');
  assert.match(details.continuation_instruction, /at most one formal Dispatcher task_handoff/);
  assert.equal(details.evidence_sha256.length, 64);
  assert.equal(continuationDecision({ claim, claimFile, binding, lease }).details.event_type,
    'runner-continuation-required');
});

test('UNKNOWN send, send-attempted, invalid lease and wrong claim file fail closed', () => {
  const unknown = baseClaim({ receiver_send_attempted: null });
  assert.equal(continuation.classifyContinuation({ claim: unknown, claimFile, binding, lease }).status,
    'CONTINUATION_UNCERTAIN_NO_RETRY');
  const uncertain = baseClaim({ receiver_status: 'SEND_UNCERTAIN_NO_RETRY',
    receiver_send_attempted: null, status: 'SEND_UNCERTAIN_NO_RETRY' });
  assert.equal(continuation.classifyContinuation({ claim: uncertain, claimFile, binding, lease }).status,
    'CONTINUATION_UNCERTAIN_NO_RETRY');
  const attempted = baseClaim({ receiver_send_attempted: true });
  assert.equal(continuation.classifyContinuation({ claim: attempted, claimFile, binding, lease }).status,
    'CONTINUATION_UNCERTAIN_NO_RETRY');
  assert.equal(continuation.classifyContinuation({ claim: baseClaim(), claimFile, binding,
    lease: { ...lease, task_token: 'OTHER_TASK_123456' } }).status,
    'CONTINUATION_LEASE_IDENTITY_MISMATCH_NO_SEND');
  assert.equal(continuation.classifyContinuation({ claim: baseClaim(),
    claimFile: 'C:\\synthetic\\' + '0'.repeat(64) + '.json', binding, lease }).status,
    'CONTINUATION_CLAIM_IDENTITY_INVALID_NO_SEND');
  assert.equal(continuation.classifyContinuation({ claim: baseClaim(), claimFile,
    binding: { ...binding, codex_thread_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, lease }).status,
    'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND');
});

test('duplicate distinct-generation claims do not merge into one continuation', () => {
  const otherGen = '11111111-1111-4111-8111-111111111111';
  const first = baseClaim();
  const second = baseClaim({ generation_id: otherGen, event: { ...baseClaim().event, generation_id: otherGen } });
  assert.notEqual(continuation.claimIdFor(first), continuation.claimIdFor(second));
  const decision = continuation.classifyContinuation({
    claim: first, claimFile, binding, lease, settlements: [],
    responses: [], transcript: []
  });
  assert.equal(decision.status, 'CONTINUATION_PRE_SEND_REFUSAL');
  assert.equal(decision.claim_id, claimId(TOKEN, 'PlanReady', CONV, GEN));
});

test('settled reviewed product excludes continuation even with a retained no-send claim', () => {
  const claim = baseClaim();
  const settlements = [{ no_retry: true, task_token: TOKEN, status: 'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY',
    review: { decision: 'ACCEPTED' }, evidence: { conversation_id: CONV, generation_id: GEN } }];
  assert.equal(continuation.classifyContinuation({ claim, claimFile, binding, lease, settlements }).status,
    'CONTINUATION_SETTLED_NO_SEND');
  assert.equal(continuationDecision({ claim, claimFile, binding, lease, settlements }).settlement_excluded, true);
});

test('real terminal evidence without a claim is never converted into an invented claim', () => {
  const response = { hook_event_name: 'afterAgentResponse', conversation_id: CONV,
    generation_id: GEN, transcript_path: 'C:\\synthetic\\transcript.jsonl' };
  const transcript = [{ role: 'user', message: { content: [] } }, { type: 'turn_ended', status: 'success' }];
  const observed = continuation.observedRealTerminal({ binding, conversationId: CONV,
    generationId: GEN, responses: [response], transcript, claimPresent: false });
  assert.equal(observed.status, 'UNCLAIMED_REAL_TERMINAL_OBSERVED');
  assert.equal(observed.claim_id, null);
  assert.equal(observed.claim_file, null);
  assert.equal(observed.receipt_claimed, false);
  assert.equal(observed.send_state, 'UNKNOWN');
  assert.equal(observed.evidence_sha256.length, 64);
  assert.equal(continuation.observedRealTerminal({ binding, conversationId: CONV,
    generationId: GEN, responses: [response], transcript, claimPresent: true }).status,
    'NO_CONTINUATION_ELIGIBLE');
  const escalated = escalateContinuationRequired(baseClaim({ status: 'TARGET_BUSY_IDLE_TIMEOUT',
    receiver_status: 'TARGET_BUSY_IDLE_TIMEOUT', receiver_exit_code: 5,
    receiver_stages: ['target_thread_busy_waiting'], receiver_diagnostics: {} }), claimFile,
    { dataRoot: require('node:os').tmpdir(), binding, lease });
  assert.equal(escalated.ok, false);
  assert.equal(escalated.no_retry, true);
});
