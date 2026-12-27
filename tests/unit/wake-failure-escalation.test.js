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
