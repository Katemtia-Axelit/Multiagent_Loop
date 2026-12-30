'use strict';
// Pure unit tests for the #361 external-action evidence contract.
// Reuses tests/fixtures/mal-lifecycle-cases.json; zero live state or I/O writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const ea = require('../../src/core/external-action-evidence.js');
const continuation = require('../../src/core/wake-continuation-contract.js');
const fixture = require('../fixtures/mal-lifecycle-cases.json');

const TASK_ID = 'DOT-INFRA-361-SYNTH-20261230';
const TASK_TOKEN = 'DOT_INFRA_361_SYNTH_20261230';
const CONV = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
const GEN = '8ad66825-99a4-432f-ba37-ec4761b92085';
const ALT_GEN = '11111111-1111-4111-8111-111111111111';
const THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const WORKSPACE = 'D:\\Axelit\\.工作\\Multiagent_Loop';
const TX_PATH = `C:\\Users\\synthetic\\.cursor\\agent-traces\\Multiagent_Loop\\${CONV}\\${CONV}.jsonl`;
const PROMPT = `TASK_ID: ${TASK_ID}\nTASK_TOKEN: ${TASK_TOKEN}\nDo isolated check.`;
const BASE_NOW = Date.parse('2026-12-30T12:00:00.000Z');
const at = (min) => new Date(BASE_NOW + min * 60000).toISOString();

function validManualInput(overrides = {}) {
  return {
    expected_task_id: TASK_ID,
    expected_task_token: TASK_TOKEN,
    expected_workspace: WORKSPACE,
    expected_conversation_id: CONV,
    expected_generation_id: GEN,
    expected_prompt: PROMPT,
    expected_model: 'gemini-helium-medium',
    now: BASE_NOW,
    not_before: at(-30),
    not_after: at(0),
    responses: [{
      hook_event_name: 'afterAgentResponse',
      conversation_id: CONV,
      generation_id: GEN,
      workspace_roots: [WORKSPACE],
      transcript_path: TX_PATH,
      timestamp: at(-2),
      model: 'gemini-helium-medium'
    }],
    transcript: [{
      role: 'user',
      timestamp: at(-3),
      message: { content: [{ type: 'text', text: `<user_query>\n${PROMPT}\n</user_query>` }] }
    }],
    ...overrides
  };
}

test('fixture CASE-10 pre-click and CASE-11 post-click classify conservatively in external_action', () => {
  const preClick = fixture.cases.find(c => c.case_id === 'CASE-10-PRECLICK-DRAFT-UNCLICKED');
  const postClick = fixture.cases.find(c => c.case_id === 'CASE-11-POSTCLICK-UNKNOWN-NO-RETRY');
  assert.ok(preClick && postClick);

  const preResult = continuation.classifyDispatchState({
    task_id: TASK_ID,
    task_token: TASK_TOKEN,
    now: BASE_NOW,
    focusFreeJournals: [{
      ...preClick.synthetic_input,
      task_id: TASK_ID,
      task_token: TASK_TOKEN,
      send_attempted: false,
      started_at: at(-1)
    }]
  });
  assert.equal(preResult.state, continuation.DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL);
  assert.equal(preResult.external_action.action_state, ea.EXTERNAL_ACTION_STATES.NO_DRAFT);
  assert.equal(preResult.external_action.confirmed_delivery, false);
  assert.equal(preResult.external_action.draft_present, false);
  assert.equal(preResult.external_action.send_attempted, false);
  assert.equal(preResult.external_action.no_retry, true);
  assert.equal(preResult.external_action.authorizes_send, false);
  assert.equal(preResult.external_action.authorizes_write, false);

  const postNow = Date.parse('2026-12-30T10:01:00.000Z');
  const postResult = continuation.classifyDispatchState({
    task_id: TASK_ID,
    task_token: TASK_TOKEN,
    now: postNow,
    focusFreeJournals: [{
      ...postClick.synthetic_input,
      task_id: TASK_ID,
      task_token: TASK_TOKEN
    }]
  });
  assert.equal(postResult.state, continuation.DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN);
  assert.equal(postResult.external_action.action_state, ea.EXTERNAL_ACTION_STATES.CLICK_INTENT_OR_UNKNOWN);
  assert.equal(postResult.external_action.confirmed_delivery, false);
  assert.equal(postResult.external_action.no_retry, true);
  assert.equal(postResult.external_action.delivery_outcome, 'UNKNOWN');
  assert.equal(postResult.external_action.authorizes_send, false);
  assert.equal(postResult.external_action.authorizes_write, false);
});

test('fixture MANUAL-01 (1940 unbound) never confirms delivery or authorizes send from UI bubble', () => {
  const manual1940 = fixture.manual_takeover_cases.find(
    c => c.case_id === 'MANUAL-01-1940-REAL-FIRST-PLAN-NO-BINDING'
  );
  assert.ok(manual1940);

  const res = ea.evaluateManualFirstSubmit({
    expected_task_id: TASK_ID,
    expected_task_token: TASK_TOKEN,
    expected_workspace: WORKSPACE,
    expected_conversation_id: CONV,
    expected_generation_id: manual1940.synthetic_input.generation_id,
    expected_prompt: PROMPT,
    ui_bubble_present: manual1940.synthetic_input.ui_bubble_present,
    caller_confirmed: true,
    responses: [],
    transcript: []
  });
  assert.equal(res.matched, false);
  assert.equal(res.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE);
  assert.equal(res.advisory_only, true);
  assert.equal(res.no_retry, true);
  assert.equal(res.authorizes_send, false);
  assert.equal(res.authorizes_write, false);
  assert.ok(res.reason_codes.includes('UI_BUBBLE_IGNORED'));
  assert.ok(res.reason_codes.includes('CALLER_BOOLEAN_IGNORED'));
  assert.ok(res.reason_codes.includes('EXPECTED_GENERATION_ID_MISSING_OR_INVALID'));
});

test('summarizeExternalAction distinguishes all states and rejects non-authoritative confirmation signals', () => {
  const draftSha = 'A'.repeat(64);
  const verifiedDraft = ea.summarizeExternalAction({
    state: 'PROVEN_MACHINE_DRAFT_NOT_SENT',
    delivery_outcome: 'NOT_SENT',
    send_attempted: false,
    independent_receipt: false,
    draft_protection: {
      draft_written: true,
      machine_draft_sha256: draftSha,
      expected_draft_sha256_match: true,
      composer_ownership: 'PROVEN_MACHINE_DRAFT'
    }
  });
  assert.equal(verifiedDraft.action_state, ea.EXTERNAL_ACTION_STATES.VERIFIED_MACHINE_DRAFT);
  assert.equal(verifiedDraft.exact_draft_verified, true);
  assert.equal(verifiedDraft.confirmed_delivery, false);
  assert.equal(verifiedDraft.user_draft_protected, true);

  const mismatchedDraft = ea.summarizeExternalAction({
    state: 'PROVEN_MACHINE_DRAFT_NOT_SENT',
    delivery_outcome: 'NOT_SENT',
    send_attempted: false,
    draft_protection: {
      draft_written: true,
      machine_draft_sha256: draftSha,
      expected_draft_sha256_match: false,
      composer_ownership: 'UNKNOWN_OR_USER'
    }
  });
  assert.equal(mismatchedDraft.action_state, ea.EXTERNAL_ACTION_STATES.UNKNOWN);
  assert.equal(mismatchedDraft.exact_draft_verified, false);
  assert.equal(mismatchedDraft.user_draft_protected, true);

  const unverifiedDraft = ea.summarizeExternalAction({
    state: 'PROVEN_MACHINE_DRAFT_NOT_SENT', delivery_outcome: 'NOT_SENT', send_attempted: false,
    draft_protection: { draft_written: true, machine_draft_sha256: draftSha,
      expected_draft_sha256_match: null, composer_ownership: 'PROVEN_MACHINE_DRAFT' }
  });
  assert.equal(unverifiedDraft.action_state, ea.EXTERNAL_ACTION_STATES.UNKNOWN);
  assert.equal(unverifiedDraft.exact_draft_verified, false);

  const bubbleOnly = ea.summarizeExternalAction({
    state: 'SENT_OR_RUNNING',
    delivery_outcome: 'UNKNOWN',
    send_attempted: true,
    independent_receipt: false,
    ui_bubble_present: true,
    caller_confirmed: true
  });
  assert.equal(bubbleOnly.action_state, ea.EXTERNAL_ACTION_STATES.CLICK_INTENT_OR_UNKNOWN);
  assert.equal(bubbleOnly.confirmed_delivery, false);
  assert.ok(bubbleOnly.provenance_gaps.includes('UI_BUBBLE_NOT_AUTHORITATIVE'));
  assert.ok(bubbleOnly.provenance_gaps.includes('CALLER_BOOLEAN_NOT_AUTHORITATIVE'));

  const confirmed = ea.summarizeExternalAction({
    state: 'SENT_OR_RUNNING',
    delivery_outcome: 'CONFIRMED',
    send_attempted: true,
    independent_receipt: true,
    draft_protection: { draft_written: true, composer_ownership: 'NONE' }
  });
  assert.equal(confirmed.action_state, ea.EXTERNAL_ACTION_STATES.CONFIRMED_SEND);
  assert.equal(confirmed.confirmed_delivery, true);
  assert.equal(confirmed.authorizes_send, false);
  assert.equal(confirmed.authorizes_write, false);

  const terminalNoReceipt = ea.summarizeExternalAction({
    state: 'TERMINAL',
    delivery_outcome: 'UNKNOWN',
    independent_receipt: false,
    winner_kind: 'STOPPED_BUILD_TERMINAL'
  });
  assert.equal(terminalNoReceipt.action_state, ea.EXTERNAL_ACTION_STATES.TERMINAL);
  assert.equal(terminalNoReceipt.confirmed_delivery, false);
});

test('evaluateManualFirstSubmit succeeds only as read-only advisory on unique exact native evidence', () => {
  const res = ea.evaluateManualFirstSubmit(validManualInput());
  assert.equal(res.matched, true);
  assert.equal(res.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.ADVISORY_MATCH);
  assert.equal(res.advisory_only, true);
  assert.equal(res.read_only, true);
  assert.equal(res.no_retry, true);
  assert.equal(res.authorizes_send, false);
  assert.equal(res.authorizes_write, false);
  assert.equal(res.prompt_match_kind, 'OUTER_WHITESPACE_ONLY');
  assert.equal(res.evidence_sha256.length, 64);
  assert.equal(res.provenance.native_after_agent_response_count, 1);
  assert.equal(res.provenance.native_user_transcript_match_count, 1);
  assert.equal(res.provenance.transcript_path_verified, true);
  assert.equal(res.provenance.workspace_verified, true);
  assert.equal(res.provenance.timing_verified, true);
  assert.equal(res.provenance.model_verified, true);
  assert.equal(res.provenance.prior_action_free, true);

  const exactRes = ea.evaluateManualFirstSubmit(validManualInput({
    transcript: [{ role: 'user', timestamp: at(-3), message: { content: [{ type: 'text', text: PROMPT }] } }]
  }));
  assert.equal(exactRes.matched, true);
  assert.equal(exactRes.prompt_match_kind, 'EXACT');
});

test('evaluateManualFirstSubmit fails closed on conflicts, prior actions, ambiguity, bad timing/model, and mutations', () => {
  const interiorMutated = ea.evaluateManualFirstSubmit(validManualInput({
    transcript: [{
      role: 'user',
      timestamp: at(-3),
      message: { content: [{ type: 'text', text: PROMPT.replace('isolated check', 'isolated  check') }] }
    }]
  }));
  assert.equal(interiorMutated.matched, false);
  assert.equal(interiorMutated.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE);

  const multiGen = ea.evaluateManualFirstSubmit(validManualInput({
    responses: [
      ...validManualInput().responses,
      { ...validManualInput().responses[0], generation_id: ALT_GEN }
    ]
  }));
  assert.equal(multiGen.matched, false);
  assert.equal(multiGen.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  assert.ok(multiGen.reason_codes.includes('MULTIPLE_GENERATIONS_IN_CONVERSATION'));

  const priorClaim = ea.evaluateManualFirstSubmit(validManualInput({
    wakeClaims: [{ task_token: TASK_TOKEN, task_id: TASK_ID, conversation_id: CONV }]
  }));
  assert.equal(priorClaim.matched, false);
  assert.equal(priorClaim.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  assert.ok(priorClaim.reason_codes.includes('PRIOR_WAKE_CLAIM_EXISTS'));

  const priorSettlement = ea.evaluateManualFirstSubmit(validManualInput({
    settlements: [{ task_token: TASK_TOKEN, no_retry: true, status: 'ACCEPTED' }]
  }));
  assert.equal(priorSettlement.matched, false);
  assert.equal(priorSettlement.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  assert.ok(priorSettlement.reason_codes.includes('PRIOR_SETTLEMENT_EXISTS'));

  const priorSend = ea.evaluateManualFirstSubmit(validManualInput({
    buildInvocations: [{ task_token: TASK_TOKEN, status: 'BUILD_CLICK_INTENT_NO_RETRY' }]
  }));
  assert.equal(priorSend.matched, false);
  assert.equal(priorSend.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  assert.ok(priorSend.reason_codes.includes('PRIOR_SEND_EVIDENCE_EXISTS'));

  const wrongModel = ea.evaluateManualFirstSubmit(validManualInput({
    expected_model: 'gpt-6-luna-high'
  }));
  assert.equal(wrongModel.matched, false);
  assert.equal(wrongModel.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  assert.ok(wrongModel.reason_codes.includes('MODEL_MISMATCH_OR_MISSING'));

  const futureTime = ea.evaluateManualFirstSubmit(validManualInput({
    responses: [{ ...validManualInput().responses[0], timestamp: at(5) }]
  }));
  assert.equal(futureTime.matched, false);
  assert.equal(futureTime.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  assert.ok(futureTime.reason_codes.includes('RESPONSE_TIMESTAMP_IN_FUTURE'));

  const wrongWs = ea.evaluateManualFirstSubmit(validManualInput({
    responses: [{ ...validManualInput().responses[0], workspace_roots: ['D:\\Other\\Repo'] }]
  }));
  assert.equal(wrongWs.matched, false);
  assert.equal(wrongWs.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  assert.ok(wrongWs.reason_codes.includes('RESPONSE_WORKSPACE_MISMATCH'));

  const dupUser = ea.evaluateManualFirstSubmit(validManualInput({
    transcript: [
      { role: 'user', timestamp: at(-4), message: { content: [{ type: 'text', text: PROMPT }] } },
      { role: 'user', timestamp: at(-3), message: { content: [{ type: 'text', text: PROMPT }] } }
    ]
  }));
  assert.equal(dupUser.matched, false);
  assert.equal(dupUser.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  assert.ok(dupUser.reason_codes.includes('NATIVE_USER_TRANSCRIPT_PROMPT_NOT_UNIQUE'));
});

test('manual advisory rejects conflicting registration and unbound prompt or time', () => {
  for (const key of ['binding', 'lease', 'dispatch']) {
    const result = ea.evaluateManualFirstSubmit(validManualInput({
      [key]: { task_token: 'OTHER_TASK_TOKEN', workspace_path: WORKSPACE }
    }));
    assert.equal(result.matched, false);
    assert.equal(result.status, ea.MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
    assert.ok(result.reason_codes.includes(key.toUpperCase() + '_IDENTITY_MISMATCH'));
  }
  assert.equal(ea.evaluateManualFirstSubmit(validManualInput({ expected_prompt: 'Unbound text' })).matched, false);
  assert.equal(ea.evaluateManualFirstSubmit(validManualInput({ now: null })).matched, false);
  assert.equal(ea.evaluateManualFirstSubmit(validManualInput({ not_before: null })).matched, false);
  assert.equal(ea.evaluateManualFirstSubmit(validManualInput({ expected_workspace: 'relative/path' })).matched, false);
});
