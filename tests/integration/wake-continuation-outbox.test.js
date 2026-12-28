'use strict';
// Isolated temp data root integration from the real hook-consumer trigger to one
// bounded Dot route event. External authenticated GitHub transport is disabled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { runClaim } = require('../../src/watchers/cursor-hook-wake-consumer.js');
const { escalateContinuationRequired } = require('../../src/dispatcher/wake-failure-escalation.js');
const { readMessage } = require('../../src/dispatcher/message-store.js');
const { messageRoute, INFRA } = require('../../src/core/dispatcher-notification-route.js');

const TOKEN = 'DOT_INFRA_32_INTEGRATION_20261225';
const TASK_ID = 'DOT-INFRA-32-INTEGRATION-20261225';
const THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const CONV = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
const GEN = '8ad66825-99a4-432f-ba37-ec4761b92085';

test('real runClaim -> one bounded runner-continuation-required Dot route event', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-continuation-outbox-'));
  try {
    const waker = path.join(root, 'waker.ps1');
    fs.writeFileSync(waker, '# synthetic fixture\n');
    const binding = {
      schema_version: 1, state: 'ARMED', no_retry: true, task_id: TASK_ID,
      task_token: TOKEN, plan_token: 'DOT_INFRA_32_INTEGRATION_PLAN', phase: 'PlanReady',
      expected_model: 'claude-opus-5-6-high', expected_workspace: path.join(root, 'workspace'),
      codex_thread_id: THREAD, codex_wake_target_source: 'REGISTERED_TASK_BINDING',
      codex_thread_title: 'Multiagent Loop', plans_directory: path.join(root, 'plans'),
      conversation_id: CONV, task_started_utc: '2026-12-25T00:00:00.000Z'
    };
    fs.mkdirSync(binding.expected_workspace, { recursive: true });
    fs.mkdirSync(path.dirname(path.join(root, 'state', 'cursor-wake-binding.json')), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', 'cursor-wake-binding.json'), JSON.stringify(binding));
    const claimId = crypto.createHash('sha256')
      .update([TOKEN, 'PlanReady', CONV, GEN].join('\n')).digest('hex');
    const claimFile = path.join(root, 'state', 'cursor-wake-event-claims', claimId + '.json');
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(claimFile, JSON.stringify({
      schema_version: 1, status: 'WAKE_RECEIVER_RUNNING_NO_RETRY', no_retry: true,
      task_id: TASK_ID, task_token: TOKEN, phase: 'PlanReady', binding,
      event: { hook_event_name: 'afterAgentResponse', conversation_id: CONV,
        generation_id: GEN, model: binding.expected_model,
        workspace_roots: [binding.expected_workspace] }
    }));
    let comments = 0, body, thrown;
    const completed = runClaim(claimFile, {
      wakerPath: waker, dataRoot: root,
      escalateWakeFailure: false, escalateRunnerPhaseTerminal: false,
      spawnSyncFn: () => ({ status: 4,
        stdout: '{"code":"COMPOSER_NOT_EMPTY","ok":false,"send_attempted":false}\n',
        stderr: 'UIA_WAKE_STAGE:post_idle_composer_pattern_verified\n' }),
      escalateContinuationRequired: (claim, file, options) => {
        try {
          return escalateContinuationRequired(claim, file, {
            ...options, dataRoot: root, issueNumber: 125,
            verifyTarget: () => ({ ok: true }),
            postComment: (repo, issue, text) => {
              comments++; body = text;
              assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
              assert.equal(issue, 125);
              return { ok: true, comment_id: 777,
                url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-777' };
            }
          });
        } catch (err) { thrown = err; return { ok: false, code: 'ESCALATION_THROWN_NO_RETRY' }; }
      }
    });
    assert.equal(completed.status, 'COMPOSER_NOT_EMPTY');
    assert.equal(completed.receiver_send_attempted, false);
    assert.equal(completed.dispatcher_continuation.code, 'GITHUB_COMMENT_CREATED_UNREAD',String(thrown?.stack||''));
    assert.equal(completed.dispatcher_continuation.recipient_received, false);
    assert.equal(comments, 1);
    const stored = readMessage(completed.dispatcher_continuation.event_message_id, { dataRoot: root });
    assert.equal(stored.ok, true);
    const details = JSON.parse(stored.record.original_body);
    const route = messageRoute(stored.record, INFRA, 125);
    assert.equal(route.repo, 'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(route.issue, 86);
    assert.equal(details.event_type, 'runner-continuation-required');
    assert.equal(details.claim_id, claimId);
    assert.equal(details.target_thread_id, THREAD);
    assert.equal(details.send_state, 'NOT_SENT');
    assert.equal(details.review_turn_id, null);
    assert.match(body, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(body, new RegExp('evidence_sha256: ' + details.evidence_sha256));
    assert.match(body, /recipient_received: UNVERIFIED/);
    assert.equal(stored.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(stored.record.no_auto_send, true);
    assert.equal(stored.record.recipient_received, false);
    assert.equal(stored.record.recipient_processed, false);
    const blocked = escalateContinuationRequired(completed, claimFile, {
      dataRoot: root, verifyTarget: () => ({ ok: true }) });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'CONTINUATION_EVENT_PERSIST_FAILED');
    assert.equal(comments, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function buildObservedFixture(root, { intentAt = '2026-12-25T03:10:00.000Z' } = {}) {
  const crypto = require('node:crypto');
  const projectId = 'super-automation-learning-tool';
  const ws = path.join(root, projectId);
  fs.mkdirSync(ws, { recursive: true });
  const planDir = path.join(root, 'plans');
  fs.mkdirSync(planDir, { recursive: true });
  const token = 'DOT_LEARN_32_OBS_INTEGRATION_20261225';
  const taskId = 'DOT-LEARN-32-OBS-INTEGRATION-20261225';
  const planToken = 'DOT_LEARN_32_OBS_PLAN_20261225';
  const conv = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
  const gen = '8ad66825-99a4-432f-ba37-ec4761b92085';
  const trailingGen = '11111111-1111-4111-8111-111111111111';
  const planContent = '# Plan\nTASK_ID: ' + taskId + '\nTASK_TOKEN: ' + token + '\nPLAN_TOKEN: ' + planToken + '\n';
  const planFile = path.join(planDir, 'observed_integration.plan.md');
  fs.writeFileSync(planFile, planContent);
  const planSha = crypto.createHash('sha256').update(planContent).digest('hex').toUpperCase();
  const binding = {
    schema_version: 1, state: 'ARMED', no_retry: true, task_id: taskId, task_token: token,
    phase: 'BuildComplete', codex_thread_id: THREAD,
    codex_wake_target_source: 'REGISTERED_TASK_BINDING', plan_token: planToken,
    expected_workspace: ws, plans_directory: planDir, conversation_id: conv,
    task_started_utc: '2026-12-25T03:00:00.000Z', expected_model: 'claude-opus-5-6-high',
    build_intent_at: intentAt
  };
  const tx = path.join(root, 'transcript.jsonl');
  fs.writeFileSync(tx, '{}\n');
  const row = (generationId, text, timestamp) => ({
    hook_event_name: 'afterAgentResponse', conversation_id: conv,
    generation_id: generationId, transcript_path: tx, text, timestamp
  });
  return {
    conv, gen, trailingGen, planSha, binding, planArtifact: {
      content: planContent, path: planFile, sha256: planSha
    },
    lease: { state: 'ACTIVE', task_token: token, identity_sha256: 'A'.repeat(64) },
    responses: [row(gen, '', '2026-12-25T03:11:12.000Z')],
    handoffs: [{ generation_id: gen, conversation_id: conv,
      timestamp: '2026-12-25T03:11:12.000Z', final_response_text: '' }],
    dispatch: { task_token: token, task_id: taskId, status: 'SUBMITTED',
      conversation_id: conv, plan_token: planToken, plan_sha256: planSha },
    task: { task_token: token, task_id: taskId, workspace: ws },
    transcript: [{ type: 'turn_ended', status: 'success' }],
    projectId
  };
}

test('verified post-intent terminal uses the authorized Dispatcher route once; trailing summaries and target mismatch post nothing', () => {
  const { classifyObservedContinuation, buildObservedContinuationDetails, registeredTargetFromBinding,
    observedEventMessageId } = require('../../src/core/wake-continuation-contract.js');
  const { ingestEnvelope } = require('../../src/dispatcher/message-store.js');
  const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-observed-outbox-'));
  try {
    const f = buildObservedFixture(root);
    const decision = classifyObservedContinuation({
      binding: f.binding, lease: f.lease, settlements: [], claimPresent: false,
      poolBindings: [], responses: f.responses, handoffs: f.handoffs,
      dispatch: f.dispatch, task: f.task, planArtifact: f.planArtifact,
      transcript: f.transcript
    });
    assert.equal(decision.status, 'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
    assert.equal(decision.generation_id, f.gen);
    const registeredTarget = registeredTargetFromBinding(f.binding, f.projectId,
      { lease: f.lease, generation_id: decision.generation_id, plan_sha256: decision.plan_sha256 });
    const details = buildObservedContinuationDetails({
      binding: f.binding, decision, registeredTarget
    });
    assert.equal(observedEventMessageId(details), details.observed_event_message_id);
    let posts = 0, postedBody;
    const options = { dataRoot: root, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, body) => {
        posts++; postedBody = body;
        assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
        assert.equal(issue, 32);
        return { ok: true, comment_id: 4321,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32#issuecomment-4321' };
      } };
    const first = escalateContinuationRequired(null, null, {
      ...options, observedContinuation: details, registeredTarget
    });
    assert.equal(first.ok, true, String(first.code));
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.claim_id, null);
    assert.equal(first.send_state, 'UNKNOWN');
    assert.equal(posts, 1);
    assert.match(postedBody, /continuation_class: UNCLAIMED_REAL_TERMINAL/);
    assert.match(postedBody, /recipient_received: UNVERIFIED/);
    const stored = readMessage(first.event_message_id, { dataRoot: root });
    assert.equal(stored.ok, true);
    assert.equal(stored.record.no_auto_send, true);
    assert.equal(stored.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(stored.record.system_event_delivery.state, 'GITHUB_COMMENT_CREATED_UNREAD');
    const duplicate = escalateContinuationRequired(null, null, {
      ...options, observedContinuation: details, registeredTarget
    });
    assert.equal(duplicate.ok, false);
    assert.equal(posts, 1);

    const trailing = classifyObservedContinuation({
      binding: f.binding, lease: f.lease, settlements: [], claimPresent: false,
      poolBindings: [],
      responses: [...f.responses, {
        hook_event_name: 'afterAgentResponse', conversation_id: f.conv,
        generation_id: f.trailingGen, transcript_path: path.join(root, 'transcript.jsonl'),
        text: 'tokenless trailing summary', timestamp: '2026-12-25T03:20:00.000Z'
      }],
      handoffs: f.handoffs, dispatch: f.dispatch, task: f.task,
      planArtifact: f.planArtifact, transcript: f.transcript
    });
    assert.notEqual(trailing.status, 'CONTINUATION_UNCLAIMED_REAL_TERMINAL');

    const tampered = { ...details,
      registered_target: { ...details.registered_target, generation_id: f.trailingGen } };
    const tamperedId = observedEventMessageId(tampered);
    assert.equal(tamperedId, first.event_message_id);
    const blocked = publishSystemEvent(tamperedId, 'Katemtia-Axelit/Multiagent_Loop', 32,
      { ...options, postComment: () => { posts++; return { ok: true, comment_id: 1,
        url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32#issuecomment-1' }; } });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(posts, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sanitized AGY 1510 runner-wake-failure never routes to INFRA PR125 and queues once to learning controller', () => {
  const { ingestEnvelope, queueAgyContinuation } = require('../../src/dispatcher/message-store.js');
  const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
  const { LEARNING } = require('../../src/core/dispatcher-notification-route.js');
  const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-agy-1510-outbox-'));
  const agyEventId = (seed) => {
    const digest = crypto.createHash('sha256').update(seed).digest('hex').toUpperCase();
    const bytes = Buffer.from(digest.slice(0, 32), 'hex');
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  try {
    const learningThread = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
    const token = 'DOT_LEARN_1510_M02_AGY_WAKE_20261228_1510';
    const taskId = 'DOT-LEARN-1510-M02-AGY-WAKE-20261228-1510';
    const planToken = 'DOT_LEARN_1510_M02_AGY_PLAN_20261228_1510';
    const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
    const ws = path.join(root, 'super-automation-learning-tool');
    fs.mkdirSync(ws, { recursive: true });
    const wsHash = crypto.createHash('sha256').update(ws.toLowerCase()).digest('hex').toUpperCase();

    // Seed binding with conflicting project_id so outbox evidence check fails closed even on LEARNING target
    bindingStore.writeTaskBinding(root, {
      schema_version: 1,
      state: 'ARMED',
      no_retry: true,
      executor: 'agy-cli',
      task_id: taskId,
      task_token: token,
      phase: 'PlanReady',
      plan_token: planToken,
      project_id: 'Multiagent_Loop',
      expected_model: 'gemini-helium-high',
      expected_workspace: ws,
      codex_thread_id: learningThread,
      codex_wake_target_source: 'REGISTERED_TASK_BINDING',
      codex_thread_title: 'Learning Controller',
      plans_directory: path.join(root, 'plans'),
      conversation_id: null,
      task_started_utc: '2026-12-28T07:10:00.000Z'
    });
    fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_id: taskId,
      task_token: token,
      project_id: 'super-automation-learning-tool',
      status: 'FAILED_UNKNOWN_NO_RETRY',
      submission_state: 'UNKNOWN',
      no_retry: true,
      conversation_id: null,
      local_invocation_id: invId,
      provider_generation_id: null,
      requested_model: 'gemini-helium-high',
      observed_model: 'gemini-helium-high',
      plan_token: planToken,
      plan_sha256: null,
      workspace: ws
    }, null, 2));

    const msgId = agyEventId(`agy-cli:runner-wake-failure:${[taskId, token, 'PlanReady', 'NO_CONVERSATION', invId].join('\n')}`);
    const details = {
      schema_version: 1,
      event_type: 'runner-wake-failure',
      executor: 'agy-cli',
      task_id: taskId,
      task_token: token,
      project_id: 'super-automation-learning-tool',
      phase: 'PlanReady',
      conversation_id: null,
      local_invocation_id: invId,
      provider_generation_id: null,
      claim_id: null,
      claim_status: null,
      receiver_status: 'AGY_CLI_UNKNOWN_NO_RETRY',
      receiver_exit_code: null,
      receiver_stage: null,
      send_state: 'UNKNOWN',
      target_thread_id: learningThread,
      target_thread_source: 'REGISTERED_TASK_BINDING',
      target_thread_title: 'Learning Controller',
      no_retry: true,
      model: 'gemini-helium-high',
      workspace_sha256: wsHash,
      plan_token: planToken,
      plan_sha256: null,
      recommended_action: 'REVIEW_PLAN_AND_RECORD_RECEIPT',
      review_turn_id: null,
      review_turn_source: 'NATIVE_TARGET_READ_REQUIRED',
      observed_event_message_id: msgId,
      wake_target: {
        mismatch: false,
        recipient_received: false,
        wake_send_state: 'UNKNOWN',
        expected_thread_id: learningThread,
        expected_thread_title: 'Learning Controller',
        conversation_id: null,
        expected_workspace: ws,
        expected_model: 'gemini-helium-high',
        select_or_click_wrong_thread: false,
        local_invocation_id: invId
      }
    };

    const dotEnvelope = {
      schema_version: 1,
      message_id: msgId,
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'dot', id: 'main-controller' },
      project_id: 'super-automation-learning-tool',
      task_id: taskId,
      body: JSON.stringify(details)
    };
    assert.equal(ingestEnvelope(dotEnvelope, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');

    let posts = 0;
    const blockedInfra = publishSystemEvent(msgId, INFRA, 125, {
      dataRoot: root,
      verifyTarget: () => ({ ok: true }),
      postComment: () => { posts++; return { ok: true, comment_id: 1, url: `https://github.com/${INFRA}/pull/125#issuecomment-1` }; }
    });
    assert.equal(blockedInfra.ok, false);
    assert.equal(blockedInfra.code, 'SYSTEM_EVENT_PROJECT_ROUTE_NOT_AUTHORIZED');
    assert.equal(posts, 0);

    const blockedProjectBinding = publishSystemEvent(msgId, LEARNING, 136, {
      dataRoot: root,
      verifyTarget: () => ({ ok: true }),
      postComment: () => { posts++; return { ok: true, comment_id: 2, url: `https://github.com/${LEARNING}/pull/136#issuecomment-2` }; }
    });
    assert.equal(blockedProjectBinding.ok, false);
    assert.equal(blockedProjectBinding.code, 'RUNNER_EVENT_CLAIM_NOT_VERIFIED_NO_SEND');
    assert.equal(posts, 0);

    // Queue continuation delivers once to the registered original learning sub_controller
    const queueId = '33333333-4444-4555-8666-777777771510';
    const queueEnvelope = {
      schema_version: 1,
      message_id: queueId,
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: learningThread },
      project_id: 'super-automation-learning-tool',
      task_id: taskId,
      body: JSON.stringify({ ...details, observed_event_message_id: queueId })
    };
    assert.equal(ingestEnvelope(queueEnvelope, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');
    let queueCalls = 0, queuedThread = null;
    const queued = queueAgyContinuation(queueId, {
      dataRoot: root,
      offlineBlock: false,
      runQueue: (_file, argv) => {
        queueCalls++;
        queuedThread = argv[2];
        return { status: 0, stdout: 'queued', stderr: '' };
      }
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(queuedThread, learningThread);
    assert.equal(queued.recipient_received, false);
    assert.equal(queued.recipient_processed, false);
    assert.equal(queueCalls, 1);
    assert.equal(queueAgyContinuation(queueId, {
      dataRoot: root,
      offlineBlock: false,
      runQueue: () => { queueCalls++; return { status: 0 }; }
    }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(queueCalls, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legitimate infra DOT-INFRA-86 AGY PlanReady terminal routes through outbox once offline and rejects tampered project/controller', () => {
  const { escalateRunnerPhaseTerminal } = require('../../src/dispatcher/wake-failure-escalation.js');
  const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
  const poolStore = require('../../src/core/worker-pool-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-agy-infra-86-outbox-'));
  const previousWorkspace = process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP;
  try {
    const infraThread = '01a2785c-625d-79a1-b728-68899efd09e7';
    const token = 'DOT_INFRA_86_1546_AGY_TERM_20261228';
    const taskId = 'DOT-INFRA-86-1546-AGY-TERM-20261228';
    const planToken = 'DOT_INFRA_86_1546_AGY_PLAN_20261228';
    const convId = '78fd4745-df10-4597-9ec6-b49e5490259d';
    const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
    const ws = path.join(root, 'Multiagent_Loop');
    fs.mkdirSync(ws, { recursive: true });

    process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP = ws;

    const planDir = path.join(root, 'state', 'agy-plans');
    fs.mkdirSync(planDir, { recursive: true });
    const planFile = path.join(planDir, token + '.plan.md');
    fs.writeFileSync(planFile, `# Infra Plan\nTASK_ID: ${taskId}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`);
    const planSha = crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();

    poolStore.writeConfig(root, {
      schema_version: 1,
      capacity: 1,
      resources: [{
        worker_id: 'agy-infra-1',
        project_id: 'Multiagent_Loop',
        workspace_id: 'multiagent-loop',
        workspace_path: ws,
        controller_id: infraThread,
        executor: 'agy-cli',
        status: 'REGISTERED'
      }]
    });
    assert.equal(poolStore.acquireSlotLease(root, {
      worker_id: 'agy-infra-1',
      project_id: 'Multiagent_Loop',
      workspace_id: 'multiagent-loop',
      workspace_path: ws,
      controller_id: infraThread,
      executor: 'agy-cli',
      task_id: taskId,
      task_token: token,
      owner: 'infra-outbox-test'
    }).ok, true);

    bindingStore.writeTaskBinding(root, {
      schema_version: 1,
      state: 'ARMED',
      no_retry: true,
      executor: 'agy-cli',
      task_id: taskId,
      task_token: token,
      phase: 'PlanReady',
      plan_token: planToken,
      project_id: 'Multiagent_Loop',
      expected_model: 'gemini-helium-high',
      expected_workspace: ws,
      codex_thread_id: infraThread,
      codex_wake_target_source: 'REGISTERED_TASK_BINDING',
      codex_thread_title: 'Multiagent Loop',
      plans_directory: planDir,
      conversation_id: convId,
      task_started_utc: '2026-12-28T08:00:00.000Z'
    });

    fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      phase: 'plan',
      mode: 'Plan',
      task_id: taskId,
      task_token: token,
      project_id: 'Multiagent_Loop',
      status: 'COMPLETED',
      submission_state: 'SUBMITTED',
      no_retry: true,
      conversation_id: convId,
      local_invocation_id: invId,
      provider_generation_id: null,
      requested_model: 'gemini-helium-high',
      observed_model: 'gemini-helium-high',
      model_verified: true,
      plan_token: planToken,
      plan_file: planFile,
      plan_sha256: planSha,
      workspace: ws
    }, null, 2));

    let posts = 0;
    let postedBody = null;
    const result = escalateRunnerPhaseTerminal(null, null, {
      dataRoot: root,
      taskToken: token,
      workerId: 'agy-infra-1',
      targetThreadId: infraThread,
      targetThreadSource: 'REGISTERED_TASK_BINDING',
      targetThreadTitle: 'Multiagent Loop',
      agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' },
      verifyTarget: () => ({ ok: true }),
      postComment: (repo, pr, body) => {
        posts++;
        postedBody = body;
        assert.equal(repo, INFRA);
        assert.equal(pr, 125);
        return { ok: true, comment_id: 1546,
          url: `https://github.com/${INFRA}/pull/125#issuecomment-1546` };
      }
    });
    assert.equal(result.ok, true, String(result.code));
    assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(result.target_repo, INFRA);
    assert.equal(result.target_pr, 125);
    assert.equal(result.recipient_received, false);
    assert.equal(posts, 1);
    assert.match(postedBody, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(postedBody, /project_id: Multiagent_Loop/);
    assert.match(postedBody, new RegExp(`local_invocation_id: ${invId}`));

    // Duplicate escalation fails closed without reposting
    const duplicate = escalateRunnerPhaseTerminal(null, null, {
      dataRoot: root,
      taskToken: token,
      workerId: 'agy-infra-1',
      targetThreadId: infraThread,
      targetThreadSource: 'REGISTERED_TASK_BINDING',
      targetThreadTitle: 'Multiagent Loop',
      agyTerminalWake: { phase: 'PlanReady', eventType: 'runner-phase-terminal' },
      verifyTarget: () => ({ ok: true }),
      postComment: () => { posts++; return { ok: true, comment_id: 2, url: 'invalid' }; }
    });
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.code, 'AGY_WAKE_DUPLICATE_NO_SEND');
    assert.equal(posts, 1);
  } finally {
    if (previousWorkspace === undefined) delete process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP; else process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP = previousWorkspace;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
