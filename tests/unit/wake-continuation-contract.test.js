'use strict';
// Synthetic/tempfile tests for the #32 wake-continuation contract.
// No live DATA_ROOT, transport, service or native handoff is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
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
function observedFixture(overrides={}) {
  const os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'wake-contract-'));
  const projectId='super-automation-learning-tool';
  const ws=path.join(root,projectId);fs.mkdirSync(ws,{recursive:true});
  const planDir=path.join(root,'plans');fs.mkdirSync(planDir,{recursive:true});
  const token='DOT_LEARN_32_TEST_CONT_20261225';
  const taskId='DOT-LEARN-32-TEST-CONT-20261225';
  const planToken='DOT_LEARN_32_TEST_PLAN_20261225';
  const conv='971a311e-f7aa-47d1-a3fb-39a9f1377734';
  const gen='8ad66825-99a4-432f-ba37-ec4761b92085';
  const altGen='11111111-1111-4111-8111-111111111111';
  const planContent='# Plan\nTASK_ID: '+taskId+'\nTASK_TOKEN: '+token+'\nPLAN_TOKEN: '+planToken+'\n';
  const planFile=path.join(planDir,'wake_continuation_evidence_34737b8b.plan.md');
  fs.writeFileSync(planFile,planContent);
  const planSha=crypto.createHash('sha256').update(planContent).digest('hex').toUpperCase();
  const b={schema_version:1,state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
    phase:'PlanReady',codex_thread_id:THREAD,codex_wake_target_source:'REGISTERED_TASK_BINDING',
    plan_token:planToken,expected_workspace:ws,plans_directory:planDir,conversation_id:conv};
  const tx=path.join(root,'transcript.jsonl');fs.writeFileSync(tx,'{}\n');
  const row=(generationId,text,timestamp)=>({hook_event_name:'afterAgentResponse',conversation_id:conv,
    generation_id:generationId,transcript_path:tx,text,timestamp});
  const base={binding:b,lease:{state:'ACTIVE',task_token:token},settlements:[],claimPresent:false,
    poolBindings:[],
    responses:[row(gen,'','2026-12-25T03:11:12.000Z')],
    handoffs:[{generation_id:gen,conversation_id:conv,timestamp:'2026-12-25T03:11:12.000Z',
      final_response_text:''}],
    dispatch:{task_token:token,task_id:taskId,status:'SUBMITTED',conversation_id:conv,
      plan_token:planToken,plan_sha256:planSha},
    task:{task_token:token,task_id:taskId,workspace:ws},
    planArtifact:{content:planContent,path:planFile,sha256:planSha},
    transcript:[{type:'turn_ended',status:'success'}]};
  Object.assign(base,overrides);
  return {...base,root,projectId,planSha,token,taskId,planToken,conv,gen,altGen,
    cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}

test('observed zero-claim cross-project real terminal with trailing empty Plan response authenticates one registered route',()=>{
  const f=observedFixture();
  try{
    const decision=continuation.classifyObservedContinuation(f);
    assert.equal(decision.status,'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
    assert.equal(decision.generation_id,f.gen);
    assert.equal(decision.claim_id,null);
    assert.equal(decision.claim_file,null);
    assert.equal(decision.receipt_claimed,false);
    assert.equal(decision.send_state,'UNKNOWN');
    assert.equal(decision.plan_sha256,f.planSha);
    assert.equal(decision.evidence_sha256.length,64);
    const registeredTarget=continuation.registeredTargetFromBinding(f.binding,f.projectId,
      {lease:f.lease,generation_id:decision.generation_id,plan_sha256:decision.plan_sha256});
    assert.equal(registeredTarget.codex_thread_id,THREAD);
    assert.equal(registeredTarget.project_id,f.projectId);
    assert.equal(registeredTarget.task_id,f.taskId);
    assert.equal(registeredTarget.conversation_id,f.conv);
    const details=continuation.buildObservedContinuationDetails({binding:f.binding,decision,registeredTarget});
    assert.equal(details.claim_id,null);
    assert.equal(details.send_state,'UNKNOWN');
    assert.equal(details.continuation_class,continuation.UNCLAIMED_REAL_TERMINAL);
    assert.equal(details.evidence_sha256,decision.evidence_sha256);
    assert.equal(details.observed_event_message_id,continuation.observedEventMessageId(details));
    assert.equal(details.registered_target.project_id,f.projectId);
    assert.match(details.continuation_instruction,/do not invent a claim/);
    assert.equal(continuationDecision({observed:true,binding:f.binding,lease:f.lease,settlements:f.settlements,
      responses:f.responses,transcript:f.transcript,handoffs:f.handoffs,dispatch:f.dispatch,
      task:f.task,planArtifact:f.planArtifact}).status,'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
  }finally{f.cleanup()}
});

test('observed classification refuses claims, settlements, multi-slot ambiguity and unverified terminals',()=>{
  const f=observedFixture();
  try{
    assert.equal(continuation.classifyObservedContinuation({...f,claimPresent:true}).status,
      'NO_CONTINUATION_ELIGIBLE');
    assert.equal(continuation.classifyObservedContinuation({...f,poolBindings:[{},{}]}).status,
      'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND');
    assert.equal(continuation.classifyObservedContinuation({...f,
      settlements:[{no_retry:true,task_token:f.token,status:'REVIEWED_TERMINAL',
        review:{decision:'ACCEPTED'},evidence:{conversation_id:f.conv}}]}).status,
      'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND');
    assert.equal(continuation.classifyObservedContinuation({...f,
      transcript:[{type:'turn_ended',status:'error'}]}).status,'CONTINUATION_UNCERTAIN_NO_RETRY');
    assert.equal(continuation.classifyObservedContinuation({...f,planArtifact:null,
      dispatch:null,task:null,handoffs:[]}).status,'UNCLAIMED_REAL_TERMINAL_OBSERVED');
    assert.equal(continuation.classifyObservedContinuation({...f,responses:[],handoffs:[],
      dispatch:null,task:null,planArtifact:null}).status,'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND');
  }finally{f.cleanup()}
});

test('observed classification rejects ambiguous identity, multiple genuine work candidates and later writing',()=>{
  const f=observedFixture();
  try{
    const row=(generationId,text,timestamp)=>({hook_event_name:'afterAgentResponse',
      conversation_id:f.conv,generation_id:generationId,transcript_path:'synthetic',text,timestamp});
    assert.equal(continuation.classifyObservedContinuation({...f,responses:[
      row(f.gen,f.token,'2026-12-25T03:11:12.000Z'),
      row(f.altGen,f.token,'2026-12-25T03:20:00.000Z')]}).status,
      'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND');
    assert.equal(continuation.classifyObservedContinuation({...f,responses:[
      row(f.gen,'','2026-12-25T03:11:12.000Z'),
      row(f.altGen,'later note','2026-12-25T03:20:00.000Z')]}).status,
      'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND');
    assert.equal(continuation.classifyObservedContinuation({...f,responses:[
      row(f.gen,'','2026-12-25T03:11:12.000Z'),
      row(f.altGen,'tokenless summary','2026-12-25T03:20:00.000Z')]}).status,
      'CONTINUATION_IDENTITY_AMBIGUOUS_NO_SEND');
    const badPlan={...f.planArtifact,content:'# Plan without terminal token'};
    assert.notEqual(continuation.classifyObservedContinuation({...f,planArtifact:badPlan}).status,
      'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
  }finally{f.cleanup()}
});

test('unknown or zero-claim continuation records remain UNKNOWN and never convert into settled/sent claims',()=>{
  const f=observedFixture();
  try{
    const noClaim=continuationDecision({
      observed:true,binding:f.binding,lease:f.lease,settlements:[],
      responses:f.responses,transcript:f.transcript,handoffs:f.handoffs,
      dispatch:f.dispatch,task:f.task,planArtifact:f.planArtifact
    });
    assert.equal(noClaim.status,'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
    assert.equal(noClaim.send_state,'UNKNOWN');
    assert.equal(noClaim.receipt_claimed,false);
    assert.equal(noClaim.claim_id,null);

    const mismatchedLease=continuationDecision({
      claim:baseClaim(),claimFile,binding,
      lease:{state:'UNKNOWN',task_token:'OTHER_TASK_123456',identity_sha256:'A'.repeat(64)}
    });
    assert.equal(mismatchedLease.status,'CONTINUATION_REGISTERED_BINDING_MISMATCH_NO_SEND');
  }finally{f.cleanup()}
});

test('dispatch-state read model distinguishes machine draft not sent, protects user drafts, and gates single recovery',()=>{
  const NOW = Date.parse('2026-12-30T09:00:00.000Z');
  const at = (min) => new Date(NOW + min * 60000).toISOString();
  const draftSha = 'A'.repeat(64);
  const baseClaimDraft = (overrides = {}) => baseClaim({
    status: 'DRAFT_READBACK_MISMATCH_NO_SEND',
    receiver_status: 'DRAFT_READBACK_MISMATCH_NO_SEND',
    receiver_exit_code: 4,
    receiver_send_attempted: false,
    receiver_ok: false,
    receiver_stages: ['script_started', 'draft_written', 'draft_cleanup_cleared'],
    receiver_machine_message_sha256: draftSha,
    receiver_current_composer_matches_machine_message: false,
    receiver_draft_cleanup: 'CLEARED',
    completed_at: at(-1),
    ...overrides
  });

  assert.equal(continuation.DISPATCH_STATE_CONTRACT_ID, 'DISPATCH_STATE_READ_MODEL_V1');
  assert.equal(continuation.DISPATCH_STATE_FRESH_MS, 120000);

  const cleared = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, expected_draft_sha256: draftSha, now: NOW, unique_target: true,
    wakeClaims: [baseClaimDraft()]
  });
  assert.equal(cleared.state, continuation.DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT);
  assert.equal(cleared.delivery_outcome, 'NOT_SENT');
  assert.equal(cleared.send_attempted, false);
  assert.equal(cleared.freshness, 'FRESH');
  assert.equal(cleared.evidence_kind, 'LIVE_EVIDENCE');
  assert.equal(cleared.is_live, true);
  assert.equal(cleared.draft_protection.composer_ownership, 'CLEARED_BY_EXACT_MATCH');
  assert.equal(cleared.draft_protection.user_draft_protected, true);
  assert.equal(cleared.recovery_suggestion.allowed, true);
  assert.equal(cleared.recovery_suggestion.auto_replay, false);
  assert.equal(cleared.recovery_suggestion.max_attempts, 1);
  const unprovenTarget = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, expected_draft_sha256: draftSha, now: NOW,
    wakeClaims: [baseClaimDraft()]
  });
  assert.equal(unprovenTarget.recovery_suggestion.allowed, false);
  const unprovenHash = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, now: NOW, unique_target: true, wakeClaims: [baseClaimDraft()]
  });
  assert.equal(unprovenHash.recovery_suggestion.allowed, false);

  const matchingDraft = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, expected_draft_sha256: draftSha, now: NOW, unique_target: true,
    wakeClaims: [baseClaimDraft({
      receiver_current_composer_matches_machine_message: true,
      receiver_draft_cleanup: null
    })]
  });
  assert.equal(matchingDraft.draft_protection.composer_ownership, 'PROVEN_MACHINE_DRAFT');
  assert.equal(matchingDraft.recovery_suggestion.allowed, true);

  const preservedUserDraft = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, expected_draft_sha256: draftSha, now: NOW, unique_target: true,
    wakeClaims: [baseClaimDraft({ receiver_draft_cleanup: 'NOT_EXACT_DRAFT_PRESERVED' })]
  });
  assert.equal(preservedUserDraft.state, continuation.DISPATCH_STATES.PROVEN_MACHINE_DRAFT_NOT_SENT);
  assert.equal(preservedUserDraft.draft_protection.composer_ownership, 'UNKNOWN_OR_USER');
  assert.equal(preservedUserDraft.draft_protection.user_draft_protected, true);
  assert.equal(preservedUserDraft.recovery_suggestion.allowed, false);
  assert.equal(preservedUserDraft.recovery_suggestion.reason_code, 'USER_DRAFT_PROTECTED_NO_OVERWRITE');

  const wrongHash = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, expected_draft_sha256: 'B'.repeat(64), now: NOW, unique_target: true,
    wakeClaims: [baseClaimDraft()]
  });
  assert.equal(wrongHash.draft_protection.expected_draft_sha256_match, false);
  assert.equal(wrongHash.recovery_suggestion.allowed, false);
  assert.equal(wrongHash.recovery_suggestion.reason_code, 'DRAFT_HASH_MISMATCH_USER_DRAFT_PROTECTED');

  const missingHash = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, now: NOW, unique_target: true,
    wakeClaims: [baseClaimDraft({ receiver_machine_message_sha256: null })]
  });
  assert.equal(missingHash.state, continuation.DISPATCH_STATES.UNKNOWN);
  assert.ok(missingHash.missing_evidence.includes('ORIGINAL_DRAFT_HASH_MISSING'));
  assert.equal(missingHash.recovery_suggestion.allowed, false);

  const composerBlocked = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, now: NOW, unique_target: true,
    wakeClaims: [baseClaim({
      status: 'COMPOSER_NOT_EMPTY', receiver_status: 'COMPOSER_NOT_EMPTY',
      receiver_stages: ['post_idle_composer_pattern_verified'], completed_at: at(-1)
    })]
  });
  assert.equal(composerBlocked.state, continuation.DISPATCH_STATES.PROVEN_PRE_SEND_REFUSAL);
  assert.equal(composerBlocked.draft_protection.user_draft_protected, true);
  assert.equal(composerBlocked.recovery_suggestion.allowed, false);
  assert.equal(composerBlocked.recovery_suggestion.reason_code, 'USER_DRAFT_PROTECTED_NO_OVERWRITE');
});

test('dispatch-state read model lets newer verified generations supersede historical refusals and blocks unknown replay',()=>{
  const NOW = Date.parse('2026-12-30T09:00:00.000Z');
  const at = (min) => new Date(NOW + min * 60000).toISOString();
  const newerGen = '22222222-2222-4222-8222-222222222222';
  const oldRefusal = {
    task_id: TASK_ID, task_token: TOKEN, record_kind: 'PRE_CLICK_REFUSAL',
    attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: at(-10)
  };
  const oldRejection = {
    task_token: TOKEN, task_id: TASK_ID, outcome: 'EXPLICIT_REJECTION',
    reason_code: 'EVENT_MODEL_MISMATCH', model_match: false, no_retry: true, observed_at: at(-8)
  };
  const confirmedClaim = baseClaim({
    status: 'WAKE_CONFIRMED', receiver_status: 'UIA_WAKE_CONFIRMED',
    receiver_exit_code: 0, receiver_ok: true, receiver_send_attempted: true,
    generation_id: newerGen, event: { ...baseClaim().event, generation_id: newerGen },
    receiver_stages: ['uia_send_button_invoke_start', 'uia_send_button_invoke_returned', 'message_marker_readback_verified'],
    completed_at: at(-1)
  });

  const superseded = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, now: NOW,
    preClickRefusals: [oldRefusal], rejections: [oldRejection], wakeClaims: [confirmedClaim]
  });
  assert.equal(superseded.state, continuation.DISPATCH_STATES.SENT_OR_RUNNING);
  assert.equal(superseded.delivery_outcome, 'CONFIRMED');
  assert.equal(superseded.send_attempted, true);
  assert.equal(superseded.independent_receipt, true);
  assert.equal(superseded.ordering.sequence_status, 'ORDERED');
  assert.equal(superseded.ordering.superseded_count, 2);
  assert.equal(superseded.superseded_history[0].kind, 'PRE_CLICK_REFUSAL');
  assert.equal(superseded.superseded_history[0].superseded_by_generation_id, newerGen);
  assert.equal(superseded.recovery_suggestion.allowed, false);

  const uncertainAfterRefusal = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW,
    preClickRefusals: [oldRefusal],
    buildInvocations: [{
      task_id: TASK_ID, task_token: TOKEN, status: 'BUILD_CLICK_UNCERTAIN_NO_RETRY',
      build_intent_at: at(-1), created_at: at(-1), no_retry: true
    }]
  });
  assert.equal(uncertainAfterRefusal.state, continuation.DISPATCH_STATES.SEND_ATTEMPT_UNKNOWN);
  assert.equal(uncertainAfterRefusal.delivery_outcome, 'UNKNOWN');
  assert.equal(uncertainAfterRefusal.send_attempted, true);
  assert.equal(uncertainAfterRefusal.no_retry, true);
  assert.equal(uncertainAfterRefusal.recovery_suggestion.allowed, false);
  assert.equal(uncertainAfterRefusal.recovery_suggestion.auto_replay, false);
  assert.equal(uncertainAfterRefusal.superseded_history.length, 1);

  const refusalAfterUnknown = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW,
    buildInvocations: [{
      task_id: TASK_ID, task_token: TOKEN, status: 'BUILD_CLICK_UNCERTAIN_NO_RETRY',
      build_intent_at: at(-5), created_at: at(-5), no_retry: true
    }],
    preClickRefusals: [{ ...oldRefusal, observed_at: at(-1) }]
  });
  assert.equal(refusalAfterUnknown.recovery_suggestion.allowed, false);
  assert.equal(refusalAfterUnknown.recovery_suggestion.reason_code, 'LATER_ATTEMPT_EXISTS_NO_REPLAY');

  const terminal = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW,
    preClickRefusals: [oldRefusal],
    stoppedBuilds: [{
      task_id: TASK_ID, task_token: TOKEN, source: 'ARCHIVED_NATIVE_BUILD_TERMINAL',
      generation_id: newerGen, response_at: at(-1), terminal_status: 'SUCCESS', no_retry: true
    }]
  });
  assert.equal(terminal.state, continuation.DISPATCH_STATES.TERMINAL);
  assert.equal(terminal.delivery_outcome, 'UNKNOWN');
  assert.equal(terminal.evidence_kind, 'SAVED_HISTORY');
  assert.equal(terminal.is_live, false);
  assert.equal(terminal.superseded_history.length, 1);
});

test('dispatch-state read model fails closed on stale, future, missing timestamps, ambiguity and conflicts',()=>{
  const NOW = Date.parse('2026-12-30T09:00:00.000Z');
  const at = (min) => new Date(NOW + min * 60000).toISOString();
  const stale = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW,
    preClickRefusals: [{
      task_id: TASK_ID, task_token: TOKEN, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: at(-10)
    }]
  });
  assert.equal(stale.freshness, 'STALE');
  assert.equal(stale.evidence_kind, 'SAVED_HISTORY');
  assert.equal(stale.is_live, false);
  assert.ok(stale.missing_evidence.includes('EVIDENCE_EXPIRED'));
  assert.equal(stale.recovery_suggestion.allowed, false);

  const future = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW,
    preClickRefusals: [{
      task_id: TASK_ID, task_token: TOKEN, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: at(5)
    }]
  });
  assert.equal(future.freshness, 'UNKNOWN');
  assert.equal(future.is_live, false);
  assert.ok(future.missing_evidence.includes('FUTURE_TIMESTAMP_IGNORED'));
  assert.equal(future.recovery_suggestion.allowed, false);

  const ambiguous = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, now: NOW, pool_ambiguous: true,
    preClickRefusals: [{
      task_id: TASK_ID, task_token: TOKEN, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: at(-1)
    }]
  });
  assert.equal(ambiguous.state, continuation.DISPATCH_STATES.UNKNOWN);
  assert.equal(ambiguous.target_identity.unique_target, false);
  assert.ok(ambiguous.missing_evidence.includes('POOL_TARGET_AMBIGUOUS'));
  assert.equal(ambiguous.recovery_suggestion.allowed, false);

  const conflict = continuation.classifyDispatchState({
    task_id: TASK_ID, task_token: TOKEN, conversation_id: CONV, target_thread_id: THREAD,
    expected_workspace: WORKSPACE, now: NOW,
    wakeClaims: [
      baseClaim({
        status: 'WAKE_CONFIRMED', receiver_status: 'UIA_WAKE_CONFIRMED',
        receiver_exit_code: 0, receiver_ok: true, receiver_send_attempted: true,
        generation_id: GEN, event: { ...baseClaim().event, generation_id: GEN },
        receiver_stages: ['message_marker_readback_verified'], completed_at: at(-1)
      }),
      baseClaim({
        status: 'SEND_UNCERTAIN_NO_RETRY', receiver_status: 'SEND_UNCERTAIN_NO_RETRY',
        receiver_exit_code: 5, receiver_ok: false, receiver_send_attempted: true,
        generation_id: '33333333-3333-4333-8333-333333333333',
        event: { ...baseClaim().event, generation_id: '33333333-3333-4333-8333-333333333333' },
        receiver_stages: ['uia_send_button_invoke_start'], completed_at: at(-1)
      })
    ]
  });
  assert.equal(conflict.state, continuation.DISPATCH_STATES.UNKNOWN);
  assert.equal(conflict.ordering.sequence_status, 'CONFLICT');
  assert.ok(conflict.missing_evidence.includes('SEQUENCE_CONFLICT_DETECTED'));
  assert.equal(conflict.recovery_suggestion.allowed, false);
});

test('dispatch-state preserves top-level UNKNOWN on incomplete BUILD_CLICK_INTENT/RETURNED while exposing read-only external_action', () => {
  const NOW = Date.parse('2026-12-30T09:00:00.000Z');
  const at = (min) => new Date(NOW + min * 60000).toISOString();

  for (const status of ['BUILD_CLICK_INTENT_NO_RETRY', 'BUILD_CLICK_RETURNED_NO_RETRY']) {
    const out = continuation.classifyDispatchState({
      task_id: TASK_ID,
      task_token: TOKEN,
      conversation_id: CONV,
      target_thread_id: THREAD,
      expected_workspace: WORKSPACE,
      now: NOW,
      ui_bubble_present: true,
      caller_confirmed: true,
      buildInvocations: [{
        task_id: TASK_ID,
        task_token: TOKEN,
        conversation_id: CONV,
        status,
        build_intent_at: at(-1),
        created_at: at(-1),
        no_retry: true
      }]
    });
    assert.equal(out.state, continuation.DISPATCH_STATES.UNKNOWN);
    assert.ok(out.missing_evidence.includes('INVOCATION_EVIDENCE_INCOMPLETE'));
    assert.equal(out.no_retry, true);
    assert.equal(out.external_action.contract_id, 'EXTERNAL_ACTION_EVIDENCE_V1');
    assert.equal(out.external_action.read_only, true);
    assert.equal(out.external_action.action_state, 'CLICK_INTENT_OR_UNKNOWN');
    assert.equal(out.external_action.confirmed_delivery, false);
    assert.equal(out.external_action.authorizes_send, false);
    assert.equal(out.external_action.authorizes_write, false);
    assert.equal(out.external_action.reason_code, 'BUILD_CLICK_INCOMPLETE_NO_RETRY');
    assert.ok(out.external_action.provenance_gaps.includes('UI_BUBBLE_NOT_AUTHORITATIVE'));
    assert.ok(out.external_action.provenance_gaps.includes('CALLER_BOOLEAN_NOT_AUTHORITATIVE'));
  }
});
