'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { escalateRunnerPhaseTerminal, escalateWakeFailure, escalateContinuationRequired } = require('../../src/dispatcher/wake-failure-escalation.js');
const { readMessage } = require('../../src/dispatcher/message-store.js');

function writeClaim(root, claim) {
  const key = require('node:crypto').createHash('sha256').update([
    claim.task_token, claim.phase, claim.event.conversation_id, claim.event.generation_id
  ].join('\n')).digest('hex');
  const file = path.join(root, 'state', 'cursor-wake-event-claims', key + '.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(claim));
  return file;
}

test('wake failure escalation publishes one metadata-only, identity-bound system event', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-failure-escalation-'));
  try {
    const claim = { schema_version: 1, status: 'COMPOSER_NOT_EMPTY', receiver_status: 'COMPOSER_NOT_EMPTY',
      receiver_exit_code: 4, receiver_send_attempted: false, no_retry: true,
      receiver_stages: ['post_idle_composer_pattern_verified'],
      receiver_diagnostics: { composer_count: 1, composer_value_state: 'NONEMPTY',
        composer_value_length: 37, composer_visible: true, user_text: 'never copy this' },
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008', plan_token: 'DOT_LEARN_117_PLAN_0140' },
      phase: 'PlanReady', run_id: 'run-117', event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(dataRoot, claim);
    let comment;
    const options = { dataRoot, issueNumber: 118, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, body) => {
        assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
        assert.equal(issue, 118); comment = body;
        return { ok: true, comment_id: 8123,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/118#issuecomment-8123' };
      } };
    const first = escalateWakeFailure(claim, claimFile, options);
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.send_state, 'NOT_SENT');
    assert.match(comment, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(comment, /phase: PlanReady/);
    assert.match(comment, /conversation_id: e9f00000-0000-4000-8000-000000000004/);
    assert.match(comment, /generation_id: e9f00000-0000-4000-8000-000000000006/);
    assert.match(comment, new RegExp('claim_id: ' + path.basename(claimFile, '.json')));
    assert.match(comment, /receiver_status: COMPOSER_NOT_EMPTY/);
    assert.match(comment, /receiver_exit_code: 4/);
    assert.match(comment, /send_state: NOT_SENT/);
    assert.match(comment, /receiver_stage: post_idle_composer_pattern_verified/);
    assert.match(comment, /composer_diagnostics: \{"composer_count":1,"composer_value_length":37,"value_state":"NONEMPTY","visible":true\}/);
    assert.match(comment, /recipient_received: UNVERIFIED/);
    assert.doesNotMatch(comment, /never copy this/);
    assert.ok(comment.endsWith('【系统信息】 无'));
    assert.doesNotMatch(comment, /composer contents|stderr|trace path/i);
    const source = readMessage(first.event_message_id, { dataRoot });
    assert.equal(source.ok, true);
    assert.equal(source.record.source.role, 'runner');
    assert.equal(source.record.task_id, claim.task_id);
    assert.equal(source.record.system_event_delivery.state, 'GITHUB_COMMENT_CREATED_UNREAD');
    const details = JSON.parse(source.record.original_body);
    assert.equal(details.composer_diagnostics.composer_value_length, 37);
    assert.equal(Object.hasOwn(details.composer_diagnostics, 'user_text'), false);
    const second = escalateWakeFailure(claim, claimFile, options);
    assert.equal(second.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(second.send_state, 'NOT_SENT');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('unknown send status is preserved as unknown and unsafe claims are rejected', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-failure-unknown-'));
  try {
    const base = { status: 'SEND_UNCERTAIN_NO_RETRY', receiver_status: 'SEND_UNCERTAIN_NO_RETRY',
      receiver_exit_code: 5, receiver_send_attempted: null, no_retry: true,
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008', plan_token: 'DOT_LEARN_117_PLAN_0140' },
      phase: 'PlanReady', event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(root, base);
    const event = escalateWakeFailure(base, claimFile, { dataRoot: root, issueNumber: 118,
      verifyTarget: () => ({ ok: true }), postComment: () => ({ ok: true, comment_id: 9,
        url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/118#issuecomment-9' }) });
    assert.equal(event.send_state, 'UNKNOWN');
    assert.equal(event.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(escalateWakeFailure({ ...base, no_retry: false }, claimFile, { dataRoot: root }).code,
      'WAKE_FAILURE_EVENT_NOT_ELIGIBLE_NO_SEND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmed phase handoff is metadata-only, deduplicated, and leaves review turn unknown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-phase-terminal-'));
  try {
    const claim = { status: 'WAKE_CONFIRMED', receiver_status: 'UIA_WAKE_CONFIRMED', receiver_ok: true,
      receiver_exit_code: 0, receiver_send_attempted: true, no_retry: true,
      receiver_stages: ['uia_send_button_invoke_start', 'uia_send_button_invoke_returned', 'message_marker_readback_verified'],
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase: 'PlanReady', run_id: 'run-117', model: 'gemini-4-neon-high',
      binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008',
        codex_wake_target_source: 'registered-binding', plan_token: 'DOT_LEARN_117_PLAN_0140',
        build_plan_sha256: 'd'.repeat(64) },
      event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(root, claim);
    let comment;
    const options = { dataRoot: root, issueNumber: 125, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, body) => {
        assert.equal(issue, 125); comment = body;
        return { ok: true, comment_id: 8124,
          url: `https://github.com/${repo}/pull/125#issuecomment-8124` };
      } };
    const first = escalateRunnerPhaseTerminal(claim, claimFile, options);
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.send_state, 'CONFIRMED');
    assert.match(comment, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(comment, /task_token: DOT_LEARN_117_AR03_BACKEND_20261224_0140/);
    assert.match(comment, /target_thread_id: e9f00000-0000-4000-8000-000000000008/);
    assert.match(comment, /plan_token: DOT_LEARN_117_PLAN_0140/);
    assert.match(comment, /plan_sha256: [dD]{64}/);
    assert.match(comment, /review_turn_id: UNKNOWN/);
    assert.match(comment, /review_turn_source: NATIVE_TARGET_READ_REQUIRED/);
    assert.match(comment, /recommended_action: REVIEW_PLAN_AND_RECORD_RECEIPT/);
    assert.match(comment, /recipient_received: UNVERIFIED/);
    const source = readMessage(first.event_message_id, { dataRoot: root });
    assert.equal(source.ok, true);
    assert.equal(JSON.parse(source.record.original_body).event_type, 'runner-phase-terminal');
    assert.equal(escalateRunnerPhaseTerminal(claim, claimFile, options).code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(escalateRunnerPhaseTerminal({ ...claim, receiver_stages: [] }, claimFile,
      { dataRoot: root }).code, 'RUNNER_PHASE_EVENT_SUCCESS_NOT_PROVEN_NO_SEND');
    const validatedNoSend = { ...claim, status: 'VALIDATED_NO_SEND', receiver_status: 'VALIDATED_NO_SEND',
      receiver_send_attempted: false, receiver_stages: [],
      event: { ...claim.event, generation_id: 'e9f00000-0000-4000-8000-000000000007' } };
    const noSendFile = writeClaim(root, validatedNoSend);
    const noSend = escalateRunnerPhaseTerminal(validatedNoSend, noSendFile, options);
    assert.equal(noSend.send_state, 'NOT_SENT');
    assert.equal(noSend.code, 'GITHUB_COMMENT_CREATED_UNREAD');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a forged phase identity without its exact persisted claim cannot publish', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-phase-forgery-'));
  try {
    const claim = { status: 'WAKE_CONFIRMED', receiver_status: 'UIA_WAKE_CONFIRMED', receiver_ok: true,
      receiver_exit_code: 0, receiver_send_attempted: true, no_retry: true,
      receiver_stages: ['message_marker_readback_verified'],
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase: 'PlanReady', binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008',
        plan_token: 'DOT_LEARN_117_PLAN_0140' },
      event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(root, claim);
    let publishCalled = false;
    const forged = { ...claim, event: { ...claim.event, generation_id: 'e9f00000-0000-4000-8000-000000000007' } };
    const result = escalateRunnerPhaseTerminal(forged, claimFile, { dataRoot: root,
      publishSystemEvent: () => { publishCalled = true; return { ok: true }; } });
    assert.equal(result.code, 'RUNNER_PHASE_CLAIM_EVIDENCE_MISMATCH_NO_SEND');
    assert.equal(publishCalled, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a fixture claim outside the configured runtime root cannot publish or write a production event', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-fixture-outbound-block-'));
  try {
    const claim = { status: 'COMPOSER_NOT_EMPTY', receiver_status: 'COMPOSER_NOT_EMPTY',
      receiver_exit_code: 4, receiver_send_attempted: false, no_retry: true,
      receiver_stages: ['post_idle_composer_pattern_verified'],
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140',
      task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140', phase: 'PlanReady',
      binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008',
        plan_token: 'DOT_LEARN_117_PLAN_0140' },
      event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(root, claim);
    let postCalled = false;
    const result = escalateWakeFailure(claim, claimFile, {
      verifyTarget: () => ({ ok: true }),
      postComment: () => { postCalled = true; return { ok: true }; }
    });
    assert.equal(result.code, 'WAKE_FAILURE_CLAIM_EVIDENCE_MISMATCH_NO_SEND');
    assert.equal(postCalled, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an isolated runtime root cannot use the default authenticated GitHub transport', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-isolated-no-network-'));
  try {
    const claim = { status: 'COMPOSER_NOT_EMPTY', receiver_status: 'COMPOSER_NOT_EMPTY',
      receiver_exit_code: 4, receiver_send_attempted: false, no_retry: true,
      receiver_stages: ['post_idle_composer_pattern_verified'],
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140',
      task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140', phase: 'PlanReady',
      binding: { codex_thread_id: 'e9f00000-0000-4000-8000-000000000008',
        codex_wake_target_source: 'registered-binding', plan_token: 'DOT_LEARN_117_PLAN_0140',
        expected_workspace: 'D:\\workspace\\repo' },
      event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const claimFile = writeClaim(root, claim);
    const result = escalateWakeFailure(claim, claimFile, { dataRoot: root,
      verifyTarget: () => ({ ok: true }) });
    assert.equal(result.code, 'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND');
    assert.equal(result.comment_id, null);
    const source = readMessage(result.event_message_id, { dataRoot: root });
    assert.equal(source.ok, true);
    assert.equal(source.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(source.record.system_event_delivery, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('runner-continuation-required is emitted once for proven pre-send refusal on the authorized route', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'continuation-escalation-'));
  try {
    const claim = { schema_version: 1, status: 'TARGET_THREAD_OR_MODE_MISMATCH', no_retry: true,
      task_id: 'DOT-INFRA-32-TEST-ESCALATION-20261225', task_token: 'DOT_INFRA_32_TEST_ESCALATION_20261225',
      phase: 'PlanReady', model: 'claude-opus-5-6-high',
      receiver_status: 'TARGET_THREAD_OR_MODE_MISMATCH', receiver_exit_code: 4,
      receiver_send_attempted: false, receiver_ok: false,
      receiver_stages: ['script_started', 'initial_control_tree_read'],
      receiver_diagnostics: { title_matches: false, observed_title: 'dot' },
      binding: { task_id: 'DOT-INFRA-32-TEST-ESCALATION-20261225',
        task_token: 'DOT_INFRA_32_TEST_ESCALATION_20261225', phase: 'PlanReady', no_retry: true,
        codex_thread_id: '01a2785c-625d-79a1-b728-68899efd09e7',
        codex_wake_target_source: 'REGISTERED_TASK_BINDING',
        plan_token: 'DOT_INFRA_32_TEST_ESCALATION_PLAN', expected_workspace: 'D:\\workspace\\repo' },
      event: { conversation_id: '971a311e-f7aa-47d1-a3fb-39a9f1377734',
        generation_id: '8ad66825-99a4-432f-ba37-ec4761b92085' } };
    const claimFile = writeClaim(root, claim);
    let comments = 0, body;
    const options = { dataRoot: root, issueNumber: 125, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, text) => {
        comments++; body = text;
        assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
        assert.equal(issue, 125);
        return { ok: true, comment_id: 9001,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-9001' };
      } };
    const first = escalateContinuationRequired(claim, claimFile, options);
    assert.equal(first.ok, true);
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.continuation_class, 'PRE_SEND_REFUSAL');
    assert.equal(first.send_state, 'NOT_SENT');
    assert.equal(first.recipient_received, false);
    assert.match(body, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(body, /source: dispatcher\.runner-continuation-required/);
    assert.match(body, /continuation_class: PRE_SEND_REFUSAL/);
    assert.match(body, /evidence_sha256: [A-F0-9]{64}/);
    assert.match(body, /receiver_stage: initial_control_tree_read/);
    assert.match(body, /send_state: NOT_SENT/);
    assert.match(body, /review_turn_id: UNKNOWN/);
    assert.match(body, /recipient_received: UNVERIFIED/);
    assert.doesNotMatch(body, /observed_title/);
    const source = readMessage(first.event_message_id, { dataRoot: root });
    assert.equal(source.ok, true);
    assert.equal(source.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(source.record.no_auto_send, true);
    assert.equal(source.record.recipient_received, false);
    assert.equal(source.record.system_event_delivery.state, 'GITHUB_COMMENT_CREATED_UNREAD');
    const second = escalateContinuationRequired(claim, claimFile, options);
    assert.equal(second.ok, false);
    assert.equal(comments, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('unknown send and settled claims never produce a continuation event', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'continuation-no-send-'));
  try {
    const base = { schema_version: 1, status: 'SEND_UNCERTAIN_NO_RETRY', no_retry: true,
      task_id: 'DOT-INFRA-32-TEST-ESCALATION-20261225', task_token: 'DOT_INFRA_32_TEST_ESCALATION_20261225',
      phase: 'PlanReady', receiver_status: 'SEND_UNCERTAIN_NO_RETRY', receiver_send_attempted: null,
      receiver_stages: ['uia_send_button_invoke_start'],
      binding: { task_id: 'DOT-INFRA-32-TEST-ESCALATION-20261225',
        task_token: 'DOT_INFRA_32_TEST_ESCALATION_20261225', phase: 'PlanReady', no_retry: true,
        codex_thread_id: '01a2785c-625d-79a1-b728-68899efd09e7',
        plan_token: 'DOT_INFRA_32_TEST_ESCALATION_PLAN', expected_workspace: 'D:\\workspace\\repo' },
      event: { conversation_id: '971a311e-f7aa-47d1-a3fb-39a9f1377734',
        generation_id: '8ad66825-99a4-432f-ba37-ec4761b92085' } };
    const unknownFile = writeClaim(root, base);
    let sends = 0;
    const options = { dataRoot: root, verifyTarget: () => ({ ok: true }),
      postComment: () => { sends++; return { ok: true }; } };
    const first = escalateContinuationRequired(base, unknownFile, options);
    assert.equal(first.ok, false);
    assert.equal(first.code, 'CONTINUATION_UNCERTAIN_NO_RETRY');
    const settled = { ...base, status: 'TARGET_THREAD_OR_MODE_MISMATCH',
      receiver_status: 'TARGET_THREAD_OR_MODE_MISMATCH', receiver_exit_code: 4,
      receiver_send_attempted: false, receiver_ok: false,
      receiver_stages: ['initial_control_tree_read'], receiver_diagnostics: { title_matches: false } };
    const settledFile = writeClaim(root, settled);
    const second = escalateContinuationRequired(settled, settledFile, { ...options,
      settlements: [{ no_retry: true, task_token: settled.task_token,
        status: 'REVIEWED_TERMINAL_BUILD_MODEL_DEVIATION_NO_REPLAY', review: { decision: 'ACCEPTED' } }] });
    assert.equal(second.ok, false);
    assert.equal(second.code, 'CONTINUATION_SETTLED_NO_SEND');
    assert.equal(sends, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});test('unclaimed cross-project real terminal emits one authenticated UNCLAIMED_REAL_TERMINAL event on the registered route', () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'observed-continuation-esc-'));
  try{
    const continuation=require('../../src/core/wake-continuation-contract.js');
    const crypto=require('node:crypto');
    const projectId='super-automation-learning-tool';
    const workspace=path.join(root,projectId);fs.mkdirSync(workspace,{recursive:true});
    const planDir=path.join(root,'plans');fs.mkdirSync(planDir,{recursive:true});
    const token='DOT_LEARN_32_TEST_CONT_20261225',taskId='DOT-LEARN-32-TEST-CONT-20261225';
    const planToken='DOT_LEARN_32_TEST_PLAN_20261225';
    const conv='971a311e-f7aa-47d1-a3fb-39a9f1377734',gen='8ad66825-99a4-432f-ba37-ec4761b92085';
    const thread='01a2785c-625d-79a1-b728-68899efd09e7';
    const planContent='# Plan\nTASK_ID: '+taskId+'\nTASK_TOKEN: '+token+'\nPLAN_TOKEN: '+planToken+'\n';
    const planFile=path.join(planDir,'plan.plan.md');fs.writeFileSync(planFile,planContent);
    const planSha=crypto.createHash('sha256').update(planContent).digest('hex').toUpperCase();
    const binding={schema_version:1,state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
      phase:'PlanReady',codex_thread_id:thread,codex_wake_target_source:'REGISTERED_TASK_BINDING',
      plan_token:planToken,expected_workspace:workspace,plans_directory:planDir,conversation_id:conv};
    const tx=path.join(root,'transcript.jsonl');fs.writeFileSync(tx,'{}\n');
    const decision=continuation.classifyObservedContinuation({binding,
      lease:{state:'ACTIVE',task_token:token},settlements:[],claimPresent:false,
      responses:[{hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,
        transcript_path:tx,text:'',timestamp:'2026-12-25T03:11:12.000Z'}],
      handoffs:[{generation_id:gen,conversation_id:conv,timestamp:'2026-12-25T03:11:12.000Z',
        final_response_text:''}],
      dispatch:{task_token:token,task_id:taskId,status:'SUBMITTED',conversation_id:conv,
        plan_token:planToken,plan_sha256:planSha},
      task:{task_token:token,task_id:taskId,workspace},
      planArtifact:{content:planContent,path:planFile,sha256:planSha},
      transcript:[{type:'turn_ended',status:'success'}]});
    assert.equal(decision.status,'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
    const registeredTarget=continuation.registeredTargetFromBinding(binding,projectId,
      {generation_id:decision.generation_id,plan_sha256:decision.plan_sha256});
    const details=continuation.buildObservedContinuationDetails({binding,decision,registeredTarget});
    let comments=0,body;
    const options={dataRoot:root,verifyTarget:()=>({ok:true}),postComment:(repo,issue,text)=>{
      comments++;body=text;
      assert.equal(repo,'Katemtia-Axelit/Multiagent_Loop');
      assert.equal(issue,32);
      return {ok:true,comment_id:4321,
        url:'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32#issuecomment-4321'};
    }};
    const first=escalateContinuationRequired(null,null,{...options,observedContinuation:details,
      registeredTarget});
    assert.equal(first.ok,true,String(first.code));
    assert.equal(first.code,'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.claim_id,null);
    assert.equal(first.send_state,'UNKNOWN');
    assert.equal(first.continuation_class,'UNCLAIMED_REAL_TERMINAL');
    assert.equal(first.recipient_received,false);
    assert.equal(comments,1);
    assert.match(body,/^\[DOT-WAKE\] #32 DOT-INFRA-32-CONTINUATION-EVIDENCE-20261225-1148 SYSTEM_EVENT/);
    assert.match(body,/notification_target: Katemtia-Axelit\/Multiagent_Loop#32/);
    assert.match(body,/claim_id: UNKNOWN/);
    assert.match(body,/send_state: UNKNOWN/);
    assert.match(body,/continuation_class: UNCLAIMED_REAL_TERMINAL/);
    assert.match(body,/evidence_sha256: [A-F0-9]{64}/);
    assert.match(body,new RegExp('target_thread_id: '+thread));
    assert.match(body,/continuation_instruction: Real terminal evidence only/);
    assert.match(body,/recipient_received: UNVERIFIED/);
    assert.doesNotMatch(body,/observed_title/);
    const stored=readMessage(first.event_message_id,{dataRoot:root});
    assert.equal(stored.ok,true);
    assert.equal(stored.record.delivery_state,'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(stored.record.no_auto_send,true);
    assert.equal(stored.record.system_event_delivery.state,'GITHUB_COMMENT_CREATED_UNREAD');
    const second=escalateContinuationRequired(null,null,{...options,observedContinuation:details,
      registeredTarget});
    assert.equal(second.ok,false);
    assert.equal(comments,1,'one authenticated event per identity marker; no resend on UNKNOWN');
  }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('TARGET_THREAD_OR_MODE_MISMATCH emits bounded no-send diagnostics with project-correct routing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-target-mismatch-'));
  try {
    const thread = '01a2785c-625d-79a1-b728-68899efd09e7';
    const claim = { schema_version: 1, status: 'TARGET_THREAD_OR_MODE_MISMATCH', no_retry: true,
      task_id: 'DOT-LEARN-110-124-FRONTEND-CONTINUATION-20261227-0615',
      task_token: 'DOT_LEARN_110_124_FRONTEND_CONTINUATION_20261227_0615',
      phase: 'BuildComplete', model: 'claude-opus-5-6-high',
      receiver_status: 'TARGET_THREAD_OR_MODE_MISMATCH', receiver_exit_code: 4,
      receiver_send_attempted: false, receiver_ok: false,
      receiver_stages: ['script_started', 'target_thread_and_composer_verified'],
      receiver_diagnostics: { observed_title: '观察', expected_title: '学习控制器' },
      binding: { task_id: 'DOT-LEARN-110-124-FRONTEND-CONTINUATION-20261227-0615',
        task_token: 'DOT_LEARN_110_124_FRONTEND_CONTINUATION_20261227_0615', phase: 'BuildComplete', no_retry: true,
        codex_thread_id: thread, codex_thread_title: '学习控制器',
        codex_wake_target_source: 'REGISTERED_TASK_BINDING',
        plan_token: 'DOT_LEARN_110_124_FRONTEND_CONTINUATION_PLAN', expected_workspace: 'D:\\workspace\\learning',
        expected_model: 'claude-opus-5-6-high' },
      event: { conversation_id: '971a311e-f7aa-47d1-a3fb-39a9f1377734',
        generation_id: '8ad66825-99a4-432f-ba37-ec4761b92085' } };
    const claimFile = writeClaim(root, claim);
    let comments = 0, body;
    const options = { dataRoot: root, issueNumber: 125, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, text) => {
        comments++; body = text;
        assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
        assert.equal(issue, 125);
        return { ok: true, comment_id: 9101,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-9101' };
      } };
    const out = escalateWakeFailure(claim, claimFile, options);
    assert.equal(out.ok, true, String(out.code));
    assert.equal(out.wake_send_state, 'NOT_SENT');
    assert.equal(out.recipient_received, false);
    assert.equal(out.no_retry, true);
    assert.equal(out.target_repo, 'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(out.target_pr, 125);
    assert.equal(out.wake_target.mismatch, true);
    assert.equal(out.wake_target.select_or_click_wrong_thread, false);
    assert.equal(out.wake_target.expected_thread_id, thread);
    assert.equal(out.wake_target.expected_thread_title, '学习控制器');
    assert.equal(out.wake_target.observed_thread_title, '观察');
    assert.equal(out.wake_target.no_retry, true);
    assert.equal(comments, 1);
    assert.match(body, /wake_target: \{/);
    assert.match(body, /"wake_send_state":"NOT_SENT"/);
    assert.match(body, /"select_or_click_wrong_thread":false/);
    const stored = readMessage(out.event_message_id, { dataRoot: root });
    assert.equal(stored.ok, true);
    const details = JSON.parse(stored.record.original_body);
    assert.equal(details.project_id, 'Multiagent_Loop');
    assert.equal(details.task_id, claim.task_id);
    assert.equal(details.wake_target.expected_thread_id, thread);
    // Learning task identity is preserved in the authorized runner diagnostic
    // route without posting to an infra feature PR or a learning PR.
    assert.match(claim.task_id, /^DOT-LEARN-/);
    const second = escalateWakeFailure(claim, claimFile, options);
    assert.equal(second.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(comments, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// --- AGY terminal wake (no Cursor hook claim; exact AGY evidence binding) ---

const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const agyContract = require('../../src/core/agy-cli-contract.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');

const AGY_THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const AGY_CONV = 'e9f00000-0000-4000-8000-0000000000aa';
const AGY_INV = 'agy_inv_e9f00000-0000-4000-8000-0000000000bb';
const AGY_TASK_ID = 'DOT-INFRA-86-AGY-TERMINAL-WAKE-SYNTH-20261227';
const AGY_TASK_TOKEN = 'DOT_INFRA_86_AGY_TERMINAL_WAKE_SYNTH_20261227';
const AGY_PLAN_TOKEN = 'DOT_INFRA_86_AGY_TERMINAL_WAKE_SYNTH_PLAN';
const AGY_WORKSPACE = path.join(os.tmpdir(), 'agy-wake-synthetic-workspace');

function agyOptions(root, comments) {
  return {
    dataRoot: root, issueNumber: 125,
    verifyTarget: () => ({ ok: true }),
    postComment: (repo, issue, body) => {
      comments.push({ repo, issue, body });
      return { ok: true, comment_id: 9500 + comments.length,
        url: `https://github.com/${repo}/pull/${issue}#issuecomment-${9500 + comments.length}` };
    }
  };
}

function writeAgyBinding(root, phase, extra = {}) {
  const binding = {
    schema_version: 1, executor: 'agy-cli', state: 'ARMED', no_retry: true,
    task_id: AGY_TASK_ID, task_token: AGY_TASK_TOKEN, plan_token: AGY_PLAN_TOKEN,
    phase, expected_workspace: AGY_WORKSPACE, expected_model: 'gemini-4-neon-high',
    codex_thread_id: AGY_THREAD, codex_thread_title: 'Multiagent Loop | infrastructure',
    codex_wake_target_source: 'MANIFEST_OVERRIDE', conversation_id: AGY_CONV,
    ...extra
  };
  bindingStore.writeTaskBinding(root, binding, { skipCompatPointer: true });
  return binding;
}

function writeAgyPlanJournal(root, extra = {}) {
  const planFile = path.join(root, 'state', 'agy-plans', AGY_TASK_TOKEN + '.plan.md');
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.writeFileSync(planFile, 'Plan content synthetic\n', 'utf8');
  const journal = {
    schema_version: 1, executor: 'agy-cli', phase: 'plan',
    task_id: AGY_TASK_ID, task_token: AGY_TASK_TOKEN, plan_token: AGY_PLAN_TOKEN,
    workspace: AGY_WORKSPACE, local_invocation_id: AGY_INV, provider_generation_id: null,
    conversation_id: AGY_CONV, requested_model: 'gemini-4-neon-high',
    observed_model: 'gemini-4-neon-high', model_verified: true, no_retry: true,
    status: 'COMPLETED', submission_state: 'SUBMITTED',
    plan_file: planFile, plan_sha256: require('node:crypto').createHash('sha256')
      .update(fs.readFileSync(planFile)).digest('hex').toUpperCase(),
    ...extra
  };
  fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', AGY_TASK_TOKEN + '.plan.json'),
    JSON.stringify(journal));
  return journal;
}

function writeAgyBuildRecord(root, extra = {}) {
  const planFile = path.join(root, 'state', 'agy-plans', AGY_TASK_TOKEN + '.plan.md');
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.writeFileSync(planFile, 'Plan content synthetic\n', 'utf8');
  const build = {
    schema_version: 1, executor: 'agy-cli', task_id: AGY_TASK_ID, task_token: AGY_TASK_TOKEN,
    plan_token: AGY_PLAN_TOKEN, status: 'BUILD_EXEC_COMPLETED', no_retry: true,
    submission_state: 'SUBMITTED', workspace: AGY_WORKSPACE,
    conversation_id: AGY_CONV, observed_conversation_id: AGY_CONV,
    local_invocation_id: AGY_INV, provider_generation_id: null,
    requested_model: 'claude-sonnet-5-6-low', observed_model: 'claude-sonnet-5-6-low',
    model_verified: true, plan_file: planFile,
    plan_sha256: require('node:crypto').createHash('sha256')
      .update(fs.readFileSync(planFile)).digest('hex').toUpperCase(),
    ...extra
  };
  fs.mkdirSync(path.join(root, 'state', 'agy-build-invocations'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'agy-build-invocations', AGY_TASK_TOKEN + '.json'),
    JSON.stringify(build));
  return build;
}

test('AGY terminal wake publishes one identity-bound event from real AGY evidence and deduplicates', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-terminal-wake-'));
  const comments = [];
  try {
    writeAgyBinding(root, 'PlanReady');
    const journal = writeAgyPlanJournal(root);
    const options = { ...agyOptions(root, comments), phase: 'PlanReady',
      taskToken: AGY_TASK_TOKEN, targetThreadId: AGY_THREAD,
      targetThreadSource: 'MANIFEST_OVERRIDE', targetThreadTitle: 'Multiagent Loop | infrastructure' };
    const first = escalateRunnerPhaseTerminal(null, null, {
      ...options, agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' }
    });
    assert.equal(first.ok, true, String(first.code));
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.claim_id, null);
    assert.equal(first.send_state, 'CONFIRMED');
    assert.equal(first.receiver_status, 'AGY_CLI_PLAN_READY_CONFIRMED');
    assert.equal(first.target_thread_id, AGY_THREAD);
    assert.equal(first.conversation_id, AGY_CONV);
    assert.equal(first.local_invocation_id, AGY_INV);
    assert.equal(first.model, 'gemini-4-neon-high');
    assert.equal(first.no_retry, true);
    assert.equal(comments.length, 1);
    // Project routing is derived from the task identity: DOT-INFRA-86 -> issue 86 / PR 125.
    assert.equal(first.target_repo, 'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(first.target_pr, 125);
    assert.match(comments[0].body, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(comments[0].body, /executor: agy-cli/);
    assert.match(comments[0].body, new RegExp('local_invocation_id: ' + AGY_INV));
    assert.match(comments[0].body, new RegExp('conversation_id: ' + AGY_CONV));
    assert.match(comments[0].body, new RegExp('target_thread_id: ' + AGY_THREAD));
    assert.match(comments[0].body, /send_state: CONFIRMED/);
    assert.match(comments[0].body, /review_turn_id: UNKNOWN/);
    assert.match(comments[0].body, /claim_id: UNKNOWN/);
    assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);
    const stored = readMessage(first.event_message_id, { dataRoot: root });
    assert.equal(stored.ok, true);
    const details = JSON.parse(stored.record.original_body);
    assert.equal(details.executor, 'agy-cli');
    assert.equal(details.claim_id, null);
    assert.equal(details.wake_target.local_invocation_id, AGY_INV);
    assert.equal(details.provider_generation_id, null);
    assert.equal(details.plan_sha256, journal.plan_sha256);
    const verified = publishSystemEvent(first.event_message_id, 'Katemtia-Axelit/Multiagent_Loop', 125,
      agyOptions(root, comments));
    assert.equal(verified.ok, false);
    assert.equal(verified.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    const duplicate = escalateRunnerPhaseTerminal(null, null, {
      ...options, agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' }
    });
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.code, /^AGY_WAKE_DUPLICATE_NO_SEND$/);
    assert.equal(comments.length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY terminal wake rejects mismatched identity, unknown evidence, and unbound controller', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-terminal-negative-'));
  const comments = [];
  try {
    writeAgyBinding(root, 'PlanReady');
    writeAgyPlanJournal(root);
    const options = { ...agyOptions(root, comments), phase: 'PlanReady',
      taskToken: AGY_TASK_TOKEN, targetThreadId: AGY_THREAD,
      targetThreadSource: 'MANIFEST_OVERRIDE', targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' }
    };
    const wrongController = escalateRunnerPhaseTerminal(null, null,
      { ...options, targetThreadId: 'e9f00000-0000-4000-8000-0000000000f1' });
    assert.equal(wrongController.code, 'AGY_WAKE_BINDING_MISMATCH_NO_SEND');
    const unknown = escalateWakeFailure(null, null, {
      ...options, agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-wake-failure' }
    });
    assert.equal(unknown.code, 'AGY_WAKE_UNKNOWN_NOT_PROVEN_NO_SEND');
    const wrongTask = escalateRunnerPhaseTerminal(null, null,
      { ...options, taskToken: 'DOT_INFRA_86_UNRELATED_SYNTH_20261227' });
    assert.equal(wrongTask.code, 'AGY_WAKE_EVIDENCE_UNREADABLE_NO_SEND');
    assert.equal(comments.length, 0);
    writeAgyPlanJournal(root, { status: 'FAILED_UNKNOWN_NO_RETRY', submission_state: 'UNKNOWN' });
    const unknownFailure = escalateWakeFailure(null, null, {
      ...options, agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-wake-failure' }
    });
    assert.equal(unknownFailure.ok, true, String(unknownFailure.code));
    assert.equal(unknownFailure.send_state, 'UNKNOWN');
    assert.equal(unknownFailure.receiver_status, 'AGY_CLI_UNKNOWN_NO_RETRY');
    assert.equal(unknownFailure.no_retry, true);
    const details = JSON.parse(readMessage(unknownFailure.event_message_id, { dataRoot: root })
      .record.original_body);
    assert.equal(details.wake_target.wake_send_state, 'UNKNOWN');
    assert.equal(details.send_state, 'UNKNOWN');
    assert.equal(details.claim_id, null);
    assert.equal(details.continuation_class, undefined);
    const verified = publishSystemEvent(unknownFailure.event_message_id,
      'Katemtia-Axelit/Multiagent_Loop', 125, agyOptions(root, comments));
    assert.equal(verified.ok, false);
    assert.equal(verified.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(comments.length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY learning terminal uses the registered learning route and rejects a different controller', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learning-wake-'));
  const comments = [];
  const thread = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
  const token = 'DOT_LEARN_142_AGY_TERMINAL_WAKE_SYNTH_20261227';
  const task = token.replace(/_/g, '-');
  try {
    writeAgyBinding(root, 'PlanReady', { task_id: task, task_token: token, codex_thread_id: thread });
    const journal = writeAgyPlanJournal(root, { task_id: task, task_token: token });
    const dir = path.join(root, 'state', 'agy-cli');
    fs.renameSync(path.join(dir, AGY_TASK_TOKEN + '.plan.json'), path.join(dir, token + '.plan.json'));
    const poolDir = path.join(root, 'state', 'worker-pool');
    fs.mkdirSync(path.join(poolDir, 'leases'), { recursive: true });
    fs.writeFileSync(path.join(poolDir, 'config.json'), JSON.stringify({ schema_version: 1, capacity: 1, resources: [] }));
    fs.writeFileSync(path.join(poolDir, 'leases', 'learning-worker.json'), JSON.stringify({
      schema_version: 1, worker_id: 'learning-worker', project_id: 'super-automation-learning-tool',
      workspace_id: 'main', workspace_path: AGY_WORKSPACE, controller_id: thread,
      task_id: task, task_token: token, state: 'ACTIVE', lease_epoch: 1, executor: 'agy-cli'
    }));
    const options = { ...agyOptions(root, comments), taskToken: token, workerId: 'learning-worker',
      targetThreadId: thread, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' } };
    const wrong = escalateRunnerPhaseTerminal(null, null, { ...options, targetThreadId: AGY_THREAD });
    assert.equal(wrong.code, 'AGY_WAKE_BINDING_MISMATCH_NO_SEND');
    const result = escalateRunnerPhaseTerminal(null, null, options);
    assert.equal(result.ok, true, String(result.code));
    assert.equal(result.target_repo, 'Katemtia-Axelit/super-automation-learning-tool');
    assert.equal(result.target_pr, 136);
    assert.equal(comments.length, 1);
    assert.equal(comments[0].repo, result.target_repo);
    assert.equal(JSON.parse(readMessage(result.event_message_id, { dataRoot: root }).record.original_body).plan_sha256, journal.plan_sha256);
    assert.equal(publishSystemEvent(result.event_message_id, 'Katemtia-Axelit/Multiagent_Loop', 125,
      agyOptions(root, comments)).code, 'SYSTEM_EVENT_PROJECT_ROUTE_NOT_AUTHORIZED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY Build terminal wake verifies against the build invocation and enforces Plan -> Build sequence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-build-wake-'));
  const comments = [];
  try {
    writeAgyBinding(root, 'BuildComplete');
    writeAgyBuildRecord(root);
    const options = { ...agyOptions(root, comments), phase: 'BuildComplete',
      taskToken: AGY_TASK_TOKEN, targetThreadId: AGY_THREAD,
      targetThreadSource: 'MANIFEST_OVERRIDE', targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'BuildComplete', eventType: 'runner-phase-terminal' }
    };
    const planLedgerFile = path.join(root, 'state', 'agy-terminal-wake-events',
      'e9f00000-0000-4000-8000-0000000000c1.json');
    fs.mkdirSync(path.dirname(planLedgerFile), { recursive: true });
    fs.writeFileSync(planLedgerFile, JSON.stringify({ schema_version: 1,
      task_token: AGY_TASK_TOKEN, phase: 'PlanReady',
      receiver_status: 'AGY_CLI_PLAN_READY_CONFIRMED', local_invocation_id: 'agy_inv_plan_seed' }));
    writeAgyBuildRecord(root);
    const ok = escalateRunnerPhaseTerminal(null, null, options);
    assert.equal(ok.ok, true, String(ok.code));
    assert.equal(ok.receiver_status, 'AGY_CLI_BUILD_COMPLETE_CONFIRMED');
    assert.equal(ok.send_state, 'CONFIRMED');
    assert.equal(ok.local_invocation_id, AGY_INV);
    assert.equal(ok.model, 'claude-sonnet-5-6-low');
    const details = JSON.parse(readMessage(ok.event_message_id, { dataRoot: root })
      .record.original_body);
    assert.equal(details.conversation_id, AGY_CONV);
    assert.equal(details.target_thread_id, AGY_THREAD);
    assert.equal(details.wake_target.local_invocation_id, AGY_INV);
    assert.equal(details.wake_target.expected_model, 'claude-sonnet-5-6-low');
    const duplicate = escalateRunnerPhaseTerminal(null, null, options);
    assert.match(duplicate.code, /^AGY_WAKE_DUPLICATE_NO_SEND$/);
    const ledgerFiles = fs.readdirSync(path.dirname(planLedgerFile));
    assert.equal(ledgerFiles.length, 2);
    assert.equal(agyContract.isValidLocalInvocationId(AGY_INV), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY original-controller continuation routes PlanReady, BuildComplete, DirectAgent and failures without touching Dot or other projects', () => {
  const { continueAgyToOriginalController } = require('../../src/dispatcher/wake-failure-escalation.js');
  const { recordQueueContinuationReadback, recordQueueContinuationProcessed } = require('../../src/dispatcher/message-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orig-ctrl-cont-'));
  const queueCalls = [];
  const runQueue = (file, argv) => {
    queueCalls.push({ file, argv });
    return { status: 0, stdout: 'queued', stderr: '' };
  };
  try {
    // 1. Sample-1252-like PlanReady + BuildComplete sharing same conversation_id, distinct from Dot event
    writeAgyBinding(root, 'PlanReady');
    writeAgyPlanJournal(root);
    const planCont = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'PlanReady', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(planCont.ok, true, String(planCont.code));
    assert.equal(planCont.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(planCont.delivery_state, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(planCont.accepted_local, true);
    assert.equal(planCont.queue_attempted, true);
    assert.equal(planCont.recipient_received, false);
    assert.equal(planCont.recipient_processed, false);
    assert.equal(planCont.evidence_source, 'agy-cli-plan-journal');
    assert.ok(planCont.blockers.includes('RECIPIENT_READBACK_UNVERIFIED'));
    assert.equal(queueCalls.length, 1);
    assert.equal(queueCalls[0].argv[2], AGY_THREAD);

    // Distinct message_id from legacy Dot event
    const dotPlan = escalateRunnerPhaseTerminal(null, null, {
      ...agyOptions(root, []), phase: 'PlanReady', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' }
    });
    assert.equal(dotPlan.ok, true);
    assert.notEqual(planCont.event_message_id, dotPlan.event_message_id);

    // Offline / blocked transport must not consume continuation ledger
    const offlineRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orig-ctrl-offline-'));
    try {
      writeAgyBinding(offlineRoot, 'PlanReady');
      writeAgyPlanJournal(offlineRoot);
      const blocked = continueAgyToOriginalController('runner-phase-terminal', {
        dataRoot: offlineRoot, phase: 'PlanReady', taskToken: AGY_TASK_TOKEN,
        targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
        targetThreadTitle: 'Multiagent Loop | infrastructure', offlineBlock: true
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
      assert.equal(blocked.queue_attempted, false);
      assert.equal(fs.existsSync(path.join(offlineRoot, 'state', 'agy-original-controller-continuations')), false);
    } finally { fs.rmSync(offlineRoot, { recursive: true, force: true }); }

    // Same-conversation BuildComplete (separate local_invocation_id) + native readback & processed
    const buildInv = 'agy_inv_e9f00000-0000-4000-8000-0000000000cc';
    writeAgyBinding(root, 'BuildComplete');
    writeAgyBuildRecord(root, { local_invocation_id: buildInv });
    const buildCont = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'BuildComplete', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(buildCont.ok, true, String(buildCont.code));
    assert.equal(buildCont.phase, 'BuildComplete');
    assert.equal(buildCont.conversation_id, AGY_CONV);
    assert.equal(buildCont.local_invocation_id, buildInv);
    assert.equal(buildCont.evidence_source, 'agy-cli-build-invocation');
    assert.equal(queueCalls.length, 2);

    // Duplicate BuildComplete is rejected without resending
    const dupBuild = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'BuildComplete', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(dupBuild.ok, false);
    assert.equal(dupBuild.code, 'AGY_WAKE_DUPLICATE_NO_SEND');
    assert.equal(queueCalls.length, 2);

    // Readback & processed progression on Build continuation
    const storedBuild = readMessage(buildCont.event_message_id, { dataRoot: root }).record;
    const rbTurn = 'e9f00000-0000-4000-8000-0000000000dd';
    const priorTurn = 'e9f00000-0000-4000-8000-0000000000dc';
    const rb = recordQueueContinuationReadback(buildCont.event_message_id, AGY_THREAD, rbTurn,
      'readback-evt-1', storedBuild.final_body_sha256, priorTurn, { dataRoot: root });
    assert.equal(rb.ok, true);
    assert.equal(rb.recipient_received, true);
    assert.equal(rb.recipient_processed, false);
    const proc = recordQueueContinuationProcessed(buildCont.event_message_id, rbTurn, rbTurn, { dataRoot: root });
    assert.equal(proc.ok, true);
    assert.equal(proc.recipient_received, true);
    assert.equal(proc.recipient_processed, true);

    // 2. DirectAgent terminal & NOT_SUBMITTED failure (no Plan binding created)
    const directRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orig-direct-'));
    try {
      const directToken = 'DOT_INFRA_86_DIRECT_CONT_SYNTH_20261228';
      const directTaskId = 'DOT-INFRA-86-DIRECT-CONT-SYNTH-20261228';
      const directInv = 'agy_inv_e9f00000-0000-4000-8000-0000000000ee';
      fs.mkdirSync(path.join(directRoot, 'state', 'worker-pool', 'leases'), { recursive: true });
      fs.writeFileSync(path.join(directRoot, 'state', 'worker-pool', 'config.json'),
        JSON.stringify({ schema_version: 1, capacity: 1, resources: [] }));
      fs.writeFileSync(path.join(directRoot, 'state', 'worker-pool', 'leases', 'w-direct.json'), JSON.stringify({
        schema_version: 1, worker_id: 'w-direct', project_id: 'Multiagent_Loop',
        workspace_id: 'main', workspace_path: AGY_WORKSPACE, controller_id: AGY_THREAD,
        task_id: directTaskId, task_token: directToken, state: 'ACTIVE', lease_epoch: 1, executor: 'agy-cli'
      }));
      fs.mkdirSync(path.join(directRoot, 'state', 'agy-cli'), { recursive: true });
      fs.writeFileSync(path.join(directRoot, 'state', 'agy-cli', directToken + '.agent.json'), JSON.stringify({
        schema_version: 1, executor: 'agy-cli', phase: 'agent', execution_kind: 'DIRECT_AGENT',
        task_id: directTaskId, task_token: directToken, workspace: AGY_WORKSPACE,
        local_invocation_id: directInv, provider_generation_id: null,
        conversation_id: AGY_CONV, requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
        model_verified: true, no_retry: true, status: 'COMPLETED', submission_state: 'SUBMITTED',
        scope_diff_verdict: { status: 'WITHIN_FROZEN_SCOPE' }
      }));
      // Wrong controller is rejected
      const wrongDirect = continueAgyToOriginalController('runner-phase-terminal', {
        dataRoot: directRoot, phase: 'DirectAgent', taskToken: directToken, workerId: 'w-direct',
        targetThreadId: 'e9f00000-0000-4000-8000-0000000000f9', runQueue
      });
      assert.equal(wrongDirect.ok, false);
      assert.equal(wrongDirect.code, 'AGY_WAKE_CONTROLLER_MISMATCH_NO_SEND');
      const okDirect = continueAgyToOriginalController('runner-phase-terminal', {
        dataRoot: directRoot, phase: 'DirectAgent', taskToken: directToken, workerId: 'w-direct',
        targetThreadId: AGY_THREAD, runQueue, offlineBlock: false
      });
      assert.equal(okDirect.ok, true, String(okDirect.code));
      assert.equal(okDirect.phase, 'DirectAgent');
      assert.equal(okDirect.evidence_source, 'agy-cli-direct-agent-journal');
      assert.equal(fs.existsSync(bindingStore.taskBindingPath(directRoot, directToken)), false);

      // NOT_SUBMITTED failure with null conversation_id and UNKNOWN queue outcome (no retry)
      const failToken = 'DOT_INFRA_86_DIRECT_FAIL_SYNTH_20261228';
      const failTaskId = 'DOT-INFRA-86-DIRECT-FAIL-SYNTH-20261228';
      const failInv = 'agy_inv_e9f00000-0000-4000-8000-0000000000ef';
      fs.writeFileSync(path.join(directRoot, 'state', 'worker-pool', 'leases', 'w-direct.json'), JSON.stringify({
        schema_version: 1, worker_id: 'w-direct', project_id: 'Multiagent_Loop',
        workspace_id: 'main', workspace_path: AGY_WORKSPACE, controller_id: AGY_THREAD,
        task_id: failTaskId, task_token: failToken, state: 'ACTIVE', lease_epoch: 1, executor: 'agy-cli'
      }));
      fs.writeFileSync(path.join(directRoot, 'state', 'agy-cli', failToken + '.agent.json'), JSON.stringify({
        schema_version: 1, executor: 'agy-cli', phase: 'agent', execution_kind: 'DIRECT_AGENT',
        task_id: failTaskId, task_token: failToken, workspace: AGY_WORKSPACE,
        local_invocation_id: failInv, provider_generation_id: null,
        conversation_id: null, requested_model: 'gemini-helium-high', observed_model: null,
        model_verified: false, no_retry: true, status: 'FAILED_NOT_SUBMITTED',
        submission_state: 'NOT_SUBMITTED', error_code: 'AGY_NETWORK_ERROR'
      }));
      let failCalls = 0;
      const failCont = continueAgyToOriginalController('runner-wake-failure', {
        dataRoot: directRoot, phase: 'DirectAgent', taskToken: failToken, workerId: 'w-direct',
        targetThreadId: AGY_THREAD, offlineBlock: false,
        runQueue: () => { failCalls++; return { status: 1, stdout: '', stderr: 'failed resume' }; }
      });
      assert.equal(failCont.ok, false);
      assert.equal(failCont.code, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
      assert.equal(failCont.send_state, 'NOT_SENT');
      assert.equal(failCont.receiver_status, 'AGY_CLI_NOT_SUBMITTED_NO_RETRY');
      assert.equal(failCont.resume_warning, true);
      assert.equal(failCont.queue_attempted, true);
      assert.equal(failCalls, 1);
      // Must not retry on UNKNOWN
      const replayFail = continueAgyToOriginalController('runner-wake-failure', {
        dataRoot: directRoot, phase: 'DirectAgent', taskToken: failToken, workerId: 'w-direct',
        targetThreadId: AGY_THREAD, offlineBlock: false,
        runQueue: () => { failCalls++; return { status: 0, stdout: 'ok', stderr: '' }; }
      });
      assert.equal(replayFail.ok, false);
      assert.equal(replayFail.code, 'AGY_WAKE_DUPLICATE_NO_SEND');
      assert.equal(failCalls, 1);
    } finally { fs.rmSync(directRoot, { recursive: true, force: true }); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY original-controller BuildComplete requires verified PlanReady and never authorizes legacy delivery', () => {
  const { continueAgyToOriginalController } = require('../../src/dispatcher/wake-failure-escalation.js');
  const { verifyAgyOriginalControllerPlanPrerequisite } = require('../../src/dispatcher/system-event-outbox.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-two-phase-zero-legacy-'));
  const comments = [];
  const queueCalls = [];
  const runQueue = (file, argv) => {
    queueCalls.push({ file, argv });
    return { status: 0, stdout: 'queued', stderr: '' };
  };
  const buildInv = 'agy_inv_e9f00000-0000-4000-8000-0000000000d2';
  try {
    // PlanReady queued ONLY on original-controller channel (legacy agy-terminal-wake-events stays empty)
    writeAgyBinding(root, 'PlanReady');
    const planJournal = writeAgyPlanJournal(root);
    const planCont = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'PlanReady', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(planCont.ok, true, String(planCont.code));
    assert.equal(planCont.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(planCont.recipient_received, false);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-terminal-wake-events')), false);

    // Check recorded PlanReady metadata binds exact route, model, workspace hash and plan hash
    const origDir = path.join(root, 'state', 'agy-original-controller-continuations');
    const origPlanFile = path.join(origDir, planCont.event_message_id + '.json');
    const origPlanRecord = JSON.parse(fs.readFileSync(origPlanFile, 'utf8'));
    assert.equal(origPlanRecord.model, 'gemini-4-neon-high');
    assert.equal(origPlanRecord.plan_sha256, planJournal.plan_sha256);
    assert.equal(origPlanRecord.plan_token, AGY_PLAN_TOKEN);
    assert.equal(origPlanRecord.target_thread_source, 'MANIFEST_OVERRIDE');
    assert.ok(/^[A-F0-9]{64}$/.test(origPlanRecord.workspace_sha256));

    // BuildComplete with distinct invocation, same conversation/plan_sha256, different valid phase model
    writeAgyBinding(root, 'BuildComplete');
    writeAgyBuildRecord(root, { local_invocation_id: buildInv });

    // An original-controller queue entry cannot authorize a legacy GitHub wake.
    const legacyBuild = escalateRunnerPhaseTerminal(null, null, {
      ...agyOptions(root, comments), phase: 'BuildComplete',
      taskToken: AGY_TASK_TOKEN, targetThreadId: AGY_THREAD,
      targetThreadSource: 'MANIFEST_OVERRIDE', targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'BuildComplete', eventType: 'runner-phase-terminal' }
    });
    assert.equal(legacyBuild.ok, false);
    assert.equal(legacyBuild.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
    assert.equal(comments.length, 0);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-terminal-wake-events')), false);

    // Original-controller BuildComplete succeeds once and rejects duplicate without resending
    const buildCont = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'BuildComplete', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(buildCont.ok, true, String(buildCont.code));
    assert.equal(buildCont.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(buildCont.local_invocation_id, buildInv);
    assert.equal(buildCont.recipient_received, false);
    assert.equal(buildCont.recipient_processed, false);
    assert.equal(queueCalls.length, 2);

    const dupOrig = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'BuildComplete', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    assert.equal(dupOrig.ok, false);
    assert.equal(dupOrig.code, 'AGY_WAKE_DUPLICATE_NO_SEND');
    assert.equal(queueCalls.length, 2);

    // Backward-compatible prerequisite check for 1935-style PlanReady entry lacking extended fields
    const compatRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-1935-compat-'));
    try {
      const compatJournal = writeAgyPlanJournal(compatRoot);
      const compatDir = path.join(compatRoot, 'state', 'agy-original-controller-continuations');
      fs.mkdirSync(compatDir, { recursive: true });
      fs.writeFileSync(path.join(compatDir, 'plan-1935.json'), JSON.stringify({
        schema_version: 1, task_token: AGY_TASK_TOKEN, task_id: AGY_TASK_ID,
        project_id: 'Multiagent_Loop', phase: 'PlanReady',
        receiver_status: 'AGY_CLI_PLAN_READY_CONFIRMED',
        local_invocation_id: AGY_INV, conversation_id: AGY_CONV,
        target_thread_id: AGY_THREAD, event_message_id: 'e9f00000-0000-4000-8000-0000000000aa',
        delivery_state: 'QUEUE_ACCEPTED_UNVERIFIED',
        send_adapter: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
        evidence_source: 'agy-cli-plan-journal'
      }));
      const prereq = verifyAgyOriginalControllerPlanPrerequisite({
        dataRoot: compatRoot, taskToken: AGY_TASK_TOKEN, taskId: AGY_TASK_ID,
        projectId: 'Multiagent_Loop', workspace: AGY_WORKSPACE,
        conversationId: AGY_CONV, targetThreadId: AGY_THREAD,
        targetThreadSource: 'MANIFEST_OVERRIDE', buildLocalInvocationId: buildInv,
        planToken: AGY_PLAN_TOKEN, planSha256: compatJournal.plan_sha256
      });
      assert.equal(prereq.ok, true, String(prereq.reason || prereq.code));
      assert.equal(prereq.plan_local_invocation_id, AGY_INV);
      assert.equal(prereq.plan_sha256, compatJournal.plan_sha256);
    } finally { fs.rmSync(compatRoot, { recursive: true, force: true }); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AGY two-phase prerequisite rejects missing, duplicate, mismatched, cross-project and corrupt evidence', () => {
  const { continueAgyToOriginalController } = require('../../src/dispatcher/wake-failure-escalation.js');
  const buildInv = 'agy_inv_e9f00000-0000-4000-8000-0000000000f4';

  function makeScenario(setupFn) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-two-phase-neg-'));
    const comments = [];
    const queueCalls = [];
    const runQueue = () => { queueCalls.push(1); return { status: 0, stdout: 'queued', stderr: '' }; };
    writeAgyBinding(root, 'PlanReady');
    const journal = writeAgyPlanJournal(root);
    const origDir = path.join(root, 'state', 'agy-original-controller-continuations');
    fs.mkdirSync(origDir, { recursive: true });
    const planEntry = {
      schema_version: 1, task_token: AGY_TASK_TOKEN, task_id: AGY_TASK_ID,
      project_id: 'Multiagent_Loop', phase: 'PlanReady',
      receiver_status: 'AGY_CLI_PLAN_READY_CONFIRMED',
      local_invocation_id: AGY_INV, conversation_id: AGY_CONV,
      target_thread_id: AGY_THREAD, target_thread_source: 'MANIFEST_OVERRIDE',
      model: 'gemini-4-neon-high',
      workspace_sha256: require('node:crypto').createHash('sha256')
        .update(AGY_WORKSPACE.toLowerCase()).digest('hex').toUpperCase(),
      plan_token: AGY_PLAN_TOKEN, plan_sha256: journal.plan_sha256,
      event_message_id: 'e9f00000-0000-4000-8000-0000000000a1',
      delivery_state: 'QUEUE_ACCEPTED_UNVERIFIED',
      send_adapter: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
      evidence_source: 'agy-cli-plan-journal'
    };
    fs.writeFileSync(path.join(origDir, 'plan.json'), JSON.stringify(planEntry));
    writeAgyBinding(root, 'BuildComplete');
    writeAgyBuildRecord(root, { local_invocation_id: buildInv });
    setupFn({ root, origDir, planEntry, journal });
    const origOut = continueAgyToOriginalController('runner-phase-terminal', {
      dataRoot: root, phase: 'BuildComplete', taskToken: AGY_TASK_TOKEN,
      targetThreadId: AGY_THREAD, targetThreadSource: 'MANIFEST_OVERRIDE',
      targetThreadTitle: 'Multiagent Loop | infrastructure', runQueue, offlineBlock: false
    });
    const legacyOut = escalateRunnerPhaseTerminal(null, null, {
      ...agyOptions(root, comments), phase: 'BuildComplete',
      taskToken: AGY_TASK_TOKEN, targetThreadId: AGY_THREAD,
      targetThreadSource: 'MANIFEST_OVERRIDE', targetThreadTitle: 'Multiagent Loop | infrastructure',
      agyTerminalWake: { phase: 'BuildComplete', eventType: 'runner-phase-terminal' }
    });
    fs.rmSync(root, { recursive: true, force: true });
    return { origOut, legacyOut, sends: queueCalls.length + comments.length };
  }

  // Missing PlanReady entry (even with real Plan journal)
  const missingPlanReady = makeScenario(({ origDir }) => {
    fs.unlinkSync(path.join(origDir, 'plan.json'));
  });
  assert.equal(missingPlanReady.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(missingPlanReady.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(missingPlanReady.legacyOut.observed_count, 0);
  assert.equal(missingPlanReady.sends, 0);

  // Missing Plan journal
  const missingJournal = makeScenario(({ root }) => {
    fs.unlinkSync(path.join(root, 'state', 'agy-cli', AGY_TASK_TOKEN + '.plan.json'));
  });
  assert.equal(missingJournal.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(missingJournal.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(missingJournal.sends, 0);

  // Tampered plan file hash
  const badPlanHash = makeScenario(({ journal }) => {
    fs.writeFileSync(journal.plan_file, 'Tampered content\n', 'utf8');
  });
  assert.equal(badPlanHash.origOut.code, 'AGY_WAKE_TERMINAL_NOT_PROVEN_NO_SEND');
  assert.equal(badPlanHash.legacyOut.code, 'AGY_WAKE_TERMINAL_NOT_PROVEN_NO_SEND');
  assert.equal(badPlanHash.sends, 0);

  // Same local_invocation_id for Plan and Build
  const sameInv = makeScenario(({ root }) => {
    writeAgyBuildRecord(root, { local_invocation_id: AGY_INV });
  });
  assert.equal(sameInv.origOut.code, 'AGY_WAKE_DUPLICATE_NO_SEND');
  assert.equal(sameInv.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(sameInv.sends, 0);

  // Mismatched conversation_id in Plan journal
  const wrongConv = makeScenario(({ root }) => {
    writeAgyPlanJournal(root, { conversation_id: 'e9f00000-0000-4000-8000-0000000000ff' });
  });
  assert.equal(wrongConv.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongConv.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongConv.sends, 0);

  // Mismatched target_thread_id in prior PlanReady record
  const wrongTarget = makeScenario(({ origDir, planEntry }) => {
    fs.writeFileSync(path.join(origDir, 'plan.json'), JSON.stringify({
      ...planEntry, target_thread_id: 'e9f00000-0000-4000-8000-0000000000f8'
    }));
  });
  assert.equal(wrongTarget.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongTarget.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongTarget.sends, 0);

  // Mismatched workspace in Plan journal
  const wrongWorkspace = makeScenario(({ root }) => {
    writeAgyPlanJournal(root, { workspace: path.join(os.tmpdir(), 'unrelated-workspace') });
  });
  assert.equal(wrongWorkspace.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongWorkspace.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongWorkspace.sends, 0);

  // Mismatched model in prior PlanReady record
  const wrongModel = makeScenario(({ origDir, planEntry }) => {
    fs.writeFileSync(path.join(origDir, 'plan.json'), JSON.stringify({
      ...planEntry, model: 'gemini-wrong-model'
    }));
  });
  assert.equal(wrongModel.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongModel.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(wrongModel.sends, 0);

  // Cross-project mismatch in prior PlanReady record
  const crossProject = makeScenario(({ origDir, planEntry }) => {
    fs.writeFileSync(path.join(origDir, 'plan.json'), JSON.stringify({
      ...planEntry, project_id: 'super-automation-learning-tool'
    }));
  });
  assert.equal(crossProject.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(crossProject.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(crossProject.sends, 0);

  // Corrupt original-controller ledger JSON
  const corruptOrig = makeScenario(({ origDir }) => {
    fs.writeFileSync(path.join(origDir, 'corrupt.json'), '{not-valid-json', 'utf8');
  });
  assert.equal(corruptOrig.origOut.code, 'AGY_WAKE_LEDGER_CORRUPT_NO_SEND');
  assert.equal(corruptOrig.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(corruptOrig.sends, 0);

  // Unknown delivery_state on prior PlanReady record must not be treated as confirmed receipt
  const badDelivery = makeScenario(({ origDir, planEntry }) => {
    fs.writeFileSync(path.join(origDir, 'plan.json'), JSON.stringify({
      ...planEntry, delivery_state: 'FAKE_CONFIRMED_RECEIPT'
    }));
  });
  assert.equal(badDelivery.origOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(badDelivery.legacyOut.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
  assert.equal(badDelivery.sends, 0);

  // Corrupt legacy ledger JSON
  const corruptLegacy = makeScenario(({ root }) => {
    const legacyDir = path.join(root, 'state', 'agy-terminal-wake-events');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'corrupt.json'), '{bad', 'utf8');
  });
  assert.equal(corruptLegacy.legacyOut.code, 'AGY_WAKE_LEDGER_CORRUPT_NO_SEND');
  assert.equal(corruptLegacy.origOut.ok, true);
});
