'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { ingestEnvelope, readMessage, beginNativeSend, recordNativeSendAccepted,
  recordNativeSendUnknown, recordNativeRecipientReadback, nativeTargetObservation,
  recordNativeIngressReceipt, recordNativeIngressProcessed, recordNativeHandoffAck,
  ingestShadowDeputyRequest, recordShadowDeputyReceipt } =
  require('../../src/dispatcher/message-store.js');
const { queueMarker } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { recordDotReadback, recordDotTaskReceiptReadback } = require('../../src/dispatcher/recipient-receipt.js');
const { verifyPullRequestTarget, postIssueComment } = require('../../src/transport/github-issue-comment.js');
const { createStore } = require('../../src/transport/cu-screen-policy-store.js');

function fixture(root, overrides = {}) {
  return {
    schema_version: 1,
    message_id: '76e6811e-e8b0-4d33-91a9-cae1b3fd382d',
    kind: 'task_handoff',
    source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: 'learning-codex-thread' },
    project_id: 'Multiagent_Loop',
    task_id: 'DOT-LEARN-TEST-20261223-01',
    run_id: 'RUN-TEST-20261223-01',
    body: 'Preserve exact body: \nsecond line; do not dispatch a Worker.',
    ...overrides
  };
}

test('native thread delivery persists intent, exact body, sender acceptance, and recipient readback separately', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-thread-'));
  try {
    const envelope = fixture(root, {
      message_id: '89331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' },
      body: 'Continue the already registered corrective task; report its exact Runner preflight result.'
    });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    const now = () => '2026-12-23T10:00:00.000Z';
    const idle = nativeTargetObservation(accepted.message_id, envelope.target.id, 'IDLE', 'snapshot-idle-1',
      '01a2a25e-3161-7a01-8e1e-49986b27bed8', { dataRoot: root, now });
    assert.equal(idle.code, 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    const ready = beginNativeSend(accepted.message_id, { dataRoot: root, now });
    assert.equal(ready.code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(ready.target_thread_id, envelope.target.id);
    assert.equal(ready.final_body, readMessage(accepted.message_id, { dataRoot: root }).record.final_body);
    assert.ok(!JSON.stringify(ready).includes('PROCESS_ARGUMENTS'));
    let stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.delivery_state, 'NATIVE_SEND_INTENT');
    assert.equal(stored.no_retry, true);
    assert.equal(stored.recipient_received, false);
    assert.deepEqual(stored.receipt_levels, { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
      L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false });
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');

    assert.equal(recordNativeSendAccepted(accepted.message_id, '00000000-0000-4000-8000-000000000000',
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', { dataRoot: root }).code,
    'NATIVE_SEND_BINDING_MISMATCH_NO_WRITE');
    const sent = recordNativeSendAccepted(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', { dataRoot: root });
    assert.equal(sent.code, 'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.delivery_state, 'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    assert.equal(stored.recipient_received, true);
    assert.equal(stored.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.equal(stored.receipt_levels.L1_NEW_TURN, true);

    assert.equal(recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e',
      '0'.repeat(64), { dataRoot: root }).code,
    'NATIVE_RECIPIENT_BODY_MISMATCH_NO_WRITE');
    const readback = recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e',
      stored.final_body_sha256, { dataRoot: root, now });
    assert.equal(readback.code, 'NATIVE_RECIPIENT_READBACK_CONFIRMED');
    assert.equal(readback.recipient_received, true);
    assert.equal(readback.recipient_processed, false);
    assert.equal(recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e',
      stored.final_body_sha256, { dataRoot: root }).code,
    'NATIVE_RECIPIENT_READBACK_ALREADY_CONFIRMED');
    stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.recipient_received, true);
    assert.equal(stored.recipient_processed, false);
    assert.equal(stored.receipt_levels.L3_EXACT_READBACK, true);
    assert.equal(stored.recipient_receipts[0].source, 'CODEX_APP_READ_THREAD');
    const consumptionFile = path.join(root, 'dispatcher', 'policy-consumption', accepted.message_id + '.json');
    const consumption = JSON.parse(fs.readFileSync(consumptionFile, 'utf8'));
    assert.equal(consumption.policy_revision, 0);
    assert.equal(consumption.mode, null);
    assert.equal(consumption.effective_mode, 'never');
    assert.equal(consumption.confirmation_basis, 'exact_message_text_readback');
    assert.equal(JSON.stringify(consumption).includes(envelope.body), false);
    assert.equal(recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e', stored.final_body_sha256,
      { dataRoot: root, now }).policy_consumption.status, 'RECORDED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an uncertain native tool call remains no-retry and cannot be marked accepted later', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-unknown-'));
  try {
    const envelope = fixture(root, {
      message_id: 'a9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' }
    });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(nativeTargetObservation(accepted.message_id, envelope.target.id, 'IDLE', 'snapshot-idle-2',
      '01a2a25e-3161-7a01-8e1e-49986b27bed8', { dataRoot: root }).code,
    'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(recordNativeSendUnknown(accepted.message_id, 'APP_TOOL_OUTCOME_UNKNOWN',
      { dataRoot: root }).code, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(recordNativeSendAccepted(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', { dataRoot: root }).code,
    'NATIVE_SEND_OUTCOME_ALREADY_FINAL_NO_WRITE');
    const stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.delivery_state, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(stored.native_transport.error_code, 'APP_TOOL_OUTCOME_UNKNOWN');
    assert.equal(stored.recipient_received, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native handoff refuses a route changed after the immutable ingress identity was recorded', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-route-mismatch-'));
  try {
    const envelope = fixture(root, {
      message_id: 'c9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' }
    });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    const filePath = path.join(root, 'dispatcher', 'messages', accepted.message_id + '.json');
    const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    record.target.id = '04a2a25e-3161-7a01-8e1e-49986b27bed8';
    fs.writeFileSync(filePath, JSON.stringify(record), 'utf8');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'NATIVE_SEND_TARGET_INVALID_NO_WRITE');
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.delivery_state,
      'ACCEPTED_LOCAL_NOT_SENT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('active and unknown target states defer without intent; a later idle observation permits one send', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-target-state-'));
  try {
    const target = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
    const accepted = ingestEnvelope(fixture(root, { message_id: 'd9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: target } }), { dataRoot: root });
    const activeTurn = '02a2a25e-3161-7a01-8e1e-49986b27bed8';
    const active = nativeTargetObservation(accepted.message_id, target, 'ACTIVE', 'snapshot-active-1', activeTurn,
      { dataRoot: root });
    assert.equal(active.code, 'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'NATIVE_TARGET_ACTIVE_DEFERRED_NO_SEND');
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.no_retry, false);

    assert.equal(nativeTargetObservation(accepted.message_id, target, 'UNKNOWN', 'snapshot-unknown-1', undefined,
      { dataRoot: root }).code, 'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code,
      'NATIVE_TARGET_STATUS_UNKNOWN_NO_SEND');

    assert.equal(nativeTargetObservation(accepted.message_id, target, 'IDLE', 'snapshot-idle-3', activeTurn,
      { dataRoot: root }).code, 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    const intent = beginNativeSend(accepted.message_id, { dataRoot: root });
    assert.equal(intent.code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(recordNativeSendAccepted(accepted.message_id, target, activeTurn, { dataRoot: root }).code,
      'NATIVE_SEND_DID_NOT_CREATE_NEW_TURN_NO_WRITE');
    const newTurn = '03a2a25e-3161-7a01-8e1e-49986b27bed8';
    assert.equal(recordNativeSendAccepted(accepted.message_id, target, newTurn, { dataRoot: root }).code,
      'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    const record = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(record.native_target_observations.length, 3);
    assert.equal(record.native_transport.idle_observation.prior_turn_id, activeTurn);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an expired idle observation cannot open a send intent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-stale-idle-'));
  try {
    const target = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
    const accepted = ingestEnvelope(fixture(root, { message_id: 'e9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: target } }), { dataRoot: root });
    const observedNow = () => '2026-12-23T10:00:00.000Z';
    assert.equal(nativeTargetObservation(accepted.message_id, target, 'IDLE', 'snapshot-idle-stale', undefined,
      { dataRoot: root, now: observedNow }).code, 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root,
      now: () => '2026-12-23T10:01:01.000Z' }).code, 'NATIVE_TARGET_IDLE_OBSERVATION_STALE_NO_SEND');
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.delivery_state,
      'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dispatcher CLI exposes the native intent and readback protocol without putting the message body in argv', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-cli-'));
  try {
    const envelope = fixture(root, {
      message_id: 'b9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' },
      task_id: 'DOT-INFRA-86-CLI-TEST-20261224-01',
      body: 'A private full body stays in the persistent record and the official tool payload.'
    });
    const envelopePath = path.join(root, 'envelope.json');
    fs.writeFileSync(envelopePath, JSON.stringify(envelope), 'utf8');
    const cliPath = path.resolve(__dirname, '../../src/dispatcher/dispatcher-cli.js');
    const run = (...args) => {
      const argv = [cliPath, ...args];
      const result = cp.spawnSync(process.execPath, argv, {
        encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: root }
      });
      return { ...result, argv, value: JSON.parse(result.stdout) };
    };
    const { main } = require('../../src/dispatcher/dispatcher-cli.js');
    const routeOptions = { dataRoot: root, taskRouteOptions: { verifyTarget: () => ({ ok: true,
      code: 'GITHUB_TARGET_VERIFIED' }) } };
    assert.equal(main(['ingest', envelopePath], routeOptions).code, 'ACCEPTED_LOCAL_NOT_SENT');
    const targetObservation = run('native-target-observed', envelope.message_id, envelope.target.id, 'IDLE',
      'snapshot-cli-idle', '01a2a25e-3161-7a01-8e1e-49986b27bed8');
    assert.equal(targetObservation.value.code, 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    const ready = run('native-send-ready', envelope.message_id);
    assert.equal(ready.status, 0);
    assert.equal(ready.value.code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(ready.value.final_body, readMessage(envelope.message_id, { dataRoot: root }).record.final_body);
    assert.deepEqual(ready.argv, [cliPath, 'native-send-ready', envelope.message_id]);
    const senderTurn = '02a2a25e-3161-7a01-8e1e-49986b27bed8';
    const accepted = run('native-send-accepted', envelope.message_id, envelope.target.id, senderTurn);
    assert.equal(accepted.value.code, 'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    const ack = `DISPATCHER_ACK message_id=${envelope.message_id} task_id=${envelope.task_id} rule_version=dispatcher-handoff-v1`;
    assert.equal(run('native-handoff-ack', envelope.message_id, envelope.target.id, senderTurn,
      ack, 'native-cli-ack-1').value.code, 'NATIVE_HANDOFF_ACK_RECORDED');
    const bodyHash = readMessage(envelope.message_id, { dataRoot: root }).record.final_body_sha256;
    const receipt = run('native-readback', envelope.message_id, envelope.target.id, senderTurn,
      'msg_native_cli_1', bodyHash);
    assert.equal(receipt.value.code, 'NATIVE_RECIPIENT_READBACK_CONFIRMED');
    assert.equal(receipt.value.recipient_received, true);
    assert.equal(receipt.value.recipient_processed, false);
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.receipt_levels.L2_ANCHORED_ACK, true);
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.receipt_levels.L3_EXACT_READBACK, true);

    const ingressEnvelope = fixture(root, {
      message_id: 'c9331945-b0e9-4da3-aaf9-9ea811e784ea', kind: 'task_handoff',
      source: { role: 'main_controller', id: '6b1c34be-72f8-83ec-bf17-96ca792aa0be' },
      task_id: 'DOT-INFRA-86-CLI-TEST-20261224-02',
      target: envelope.target, body: 'CLI native ingress command coverage.'
    });
    const ingressPath = path.join(root, 'ingress-envelope.json');
    fs.writeFileSync(ingressPath, JSON.stringify(ingressEnvelope), 'utf8');
    const ingressAccepted = main(['ingest', ingressPath], routeOptions);
    const ingressStored = readMessage(ingressAccepted.message_id, { dataRoot: root }).record;
    const recipientTurn = '03a2a25e-3161-7a01-8e1e-49986b27bed8';
    const priorTurn = '02a2a25e-3161-7a01-8e1e-49986b27bed8';
    const ingressReceipt = run('native-ingress-receipt', ingressAccepted.message_id, ingressEnvelope.source.id,
      ingressEnvelope.target.id, recipientTurn, 'source-event-cli-1', ingressStored.final_body_sha256,
      'IDLE_NEW_TURN', priorTurn).value;
    assert.equal(ingressReceipt.code, 'NATIVE_INGRESS_RECEIVED');
    assert.equal(ingressReceipt.receipt_levels.L1_NEW_TURN, true);
    assert.equal(ingressReceipt.receipt_levels.L3_EXACT_READBACK, true);
    assert.equal(ingressReceipt.receipt_levels.L2_ANCHORED_ACK, false);
    assert.equal(run('native-ingress-processed', ingressAccepted.message_id, recipientTurn, recipientTurn)
      .value.code, 'NATIVE_INGRESS_PROCESSED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('ingest stores exact body and deterministic role policy without sending', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-message-'));
  try {
    const policy = createStore({ dataRoot: root });
    assert.equal(policy.set({ expectedRevision: 0, mode: 'on_error' }).status, 'SAVED');
    const result = ingestEnvelope(fixture(root), { dataRoot: root, now: () => '2026-12-23T08:00:00.000Z' });
    assert.equal(result.code, 'ACCEPTED_LOCAL_NOT_SENT');
    const loaded = readMessage(result.message_id, { dataRoot: root });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.record.original_body, fixture(root).body);
    assert.ok(loaded.record.final_body.startsWith(fixture(root).body));
    assert.match(loaded.record.final_body, /Screen-use preference v1:/);
    assert.match(loaded.record.final_body, /actual error or exception/);
    assert.match(loaded.record.final_body,
      /Dispatcher handoff identity: message_id=76e6811e-e8b0-4d33-91a9-cae1b3fd382d task_id=DOT-LEARN-TEST-20261223-01 rule_version=dispatcher-handoff-v1/);
    assert.match(loaded.record.final_body,
      /DISPATCHER_ACK message_id=76e6811e-e8b0-4d33-91a9-cae1b3fd382d task_id=DOT-LEARN-TEST-20261223-01 rule_version=dispatcher-handoff-v1/);
    assert.equal(loaded.record.system_information.handoff.rule_version, 'dispatcher-handoff-v1');
    assert.deepEqual(loaded.record.receipt_levels, { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
      L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false });
    assert.equal(loaded.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(loaded.record.recipient_received, false);
    assert.equal(loaded.record.recipient_processed, false);
    assert.equal(loaded.record.no_auto_send, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fixed handoff ACK records L2 only for the exact message, task, rule and recipient turn', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-handoff-ack-'));
  try {
    const target = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
    const previousTurn = '02a2a25e-3161-7a01-8e1e-49986b27bed8';
    const turn = '03a2a25e-3161-7a01-8e1e-49986b27bed8';
    const envelope = fixture(root, { message_id: 'f9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: target } });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(nativeTargetObservation(accepted.message_id, target, 'IDLE', 'ack-idle-1', previousTurn,
      { dataRoot: root }).code, 'NATIVE_TARGET_IDLE_OBSERVED_NO_SEND');
    assert.equal(beginNativeSend(accepted.message_id, { dataRoot: root }).code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(recordNativeSendAccepted(accepted.message_id, target, turn, { dataRoot: root }).code,
      'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    const expected = `DISPATCHER_ACK message_id=${accepted.message_id} task_id=${envelope.task_id} rule_version=dispatcher-handoff-v1`;
    assert.equal(recordNativeHandoffAck(accepted.message_id, target, turn,
      expected.replace(envelope.task_id, 'DOT-OTHER-TASK'), 'ack-event-wrong-task', { dataRoot: root }).code,
    'NATIVE_HANDOFF_ACK_CONTENT_MISMATCH_NO_WRITE');
    assert.equal(recordNativeHandoffAck(accepted.message_id, target, previousTurn,
      expected, 'ack-event-wrong-turn', { dataRoot: root }).code,
    'NATIVE_HANDOFF_ACK_BINDING_MISMATCH_NO_WRITE');
    const receipt = recordNativeHandoffAck(accepted.message_id, target, turn,
      expected, 'ack-event-1', { dataRoot: root });
    assert.equal(receipt.code, 'NATIVE_HANDOFF_ACK_RECORDED');
    assert.equal(receipt.receipt_level, 'L2_ANCHORED_ACK');
    assert.equal(recordNativeHandoffAck(accepted.message_id, target, turn,
      expected, 'ack-event-1', { dataRoot: root }).code, 'NATIVE_HANDOFF_ACK_ALREADY_RECORDED');
    assert.equal(recordNativeHandoffAck(accepted.message_id, target, turn,
      expected, 'ack-event-2', { dataRoot: root }).code, 'NATIVE_HANDOFF_ACK_CONFLICT_NO_WRITE');
    const stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.equal(stored.receipt_levels.L1_NEW_TURN, true);
    assert.equal(stored.receipt_levels.L2_ANCHORED_ACK, true);
    assert.equal(stored.receipt_levels.L3_EXACT_READBACK, false);
    assert.equal(stored.recipient_received, true);
    assert.equal(stored.recipient_processed, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('same message id and body is idempotent; conflicting body is rejected', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-idempotency-'));
  try {
    const envelope = fixture(root);
    assert.equal(ingestEnvelope(envelope, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(ingestEnvelope(envelope, { dataRoot: root }).code, 'MESSAGE_ALREADY_ACCEPTED_NOT_SENT');
    assert.equal(ingestEnvelope({ ...envelope, body: 'different body' }, { dataRoot: root }).code,
      'MESSAGE_ID_CONFLICT_NO_RETRY');
    assert.equal(ingestEnvelope({ ...envelope, target: { role: 'dot', id: 'another-target' } }, { dataRoot: root }).code,
      'MESSAGE_ID_CONFLICT_NO_RETRY');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('task handoffs without a task id are rejected before a record or send intent exists', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-no-task-anchor-'));
  try {
    const envelope = fixture(root, { message_id: 'a6331945-b0e9-4da3-aaf9-9ea811e784ea', task_id: undefined });
    const result = ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(result.code, 'ENVELOPE_REJECTED');
    assert.ok(result.errors.includes('TASK_ID_REQUIRED_FOR_TASK_MESSAGE'));
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).code, 'MESSAGE_NOT_FOUND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('marker-only queue records send intent and never repeats an uncertain send', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-queue-marker-'));
  try {
    const envelope = fixture(root, {
      message_id: 'd5720d93-7ef4-467e-9170-187f8010a799',
      kind: 'system_event',
      target: { role: 'sub_controller', id: '01a2785c-8942-7a43-a28f-18fad7f03867' },
      body: 'DISPATCHER_PROBE:REAL_MARKER_20261223'
    });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    let calls = 0, args;
    const queued = queueMarker(accepted.message_id, { dataRoot: root, runQueue: (file, argv) => {
      calls++; args = argv; return { status: 0, stdout: 'queued', stderr: '' };
    } });
    assert.equal(queued.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(queued.recipient_received, false);
    assert.equal(queued.recipient_processed, false);
    assert.equal(args[0], 'queue');
    assert.equal(args[2], envelope.target.id);
    assert.ok(args[4].includes(envelope.body));
    assert.equal(queueMarker(accepted.message_id, { dataRoot: root, runQueue: () => {
      calls++; return { status: 0, stdout: 'queued', stderr: '' };
    } }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(calls, 1);
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.delivery_state,
      'QUEUE_ACCEPTED_UNVERIFIED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('uncertain marker queue outcome remains no-retry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-queue-unknown-'));
  try {
    const accepted = ingestEnvelope(fixture(root, {
      message_id: '9c63755f-5ee6-40a9-a793-59a4afe7d1e9',
      kind: 'system_event', target: { role: 'sub_controller', id: '01a2785c-8942-7a43-a28f-18fad7f03867' },
      body: 'DISPATCHER_PROBE:UNKNOWN_RESULT'
    }), { dataRoot: root });
    const sent = queueMarker(accepted.message_id, { dataRoot: root,
      runQueue: () => ({ status: null, error: { code: 'ETIMEDOUT' }, stdout: '', stderr: '' }) });
    assert.equal(sent.code, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(queueMarker(accepted.message_id, { dataRoot: root,
      runQueue: () => { throw new Error('must not run twice'); } }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('queue failure persists a bounded redacted diagnostic and no retry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-queue-failure-'));
  try {
    const accepted = ingestEnvelope(fixture(root, {
      message_id: '7e178e73-7b9e-411c-91d2-44aa6933193f', kind: 'system_event',
      target: { role: 'sub_controller', id: '01a2785c-8942-7a43-a28f-18fad7f03867' },
      body: 'DISPATCHER_PROBE:FAILURE_CASE'
    }), { dataRoot: root });
    const result = queueMarker(accepted.message_id, { dataRoot: root,
      runQueue: () => ({ status: 1, stdout: '', stderr: 'CODEX_QUEUE_REFUSED C:\\private\\secret.log' }) });
    assert.equal(result.code, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    const record = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(record.send_error_code, 'CODEX_QUEUE_REFUSED');
    assert.ok(!record.send_error_summary.includes('C:\\private\\secret.log'));
    assert.equal(record.delivery_state, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a persisted marker outcome produces one minimal GitHub system event and leaves receipt unknown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-system-event-'));
  try {
    const original = fixture(root, {
      message_id: '8e4fbb9d-c472-4e17-8a68-97b988654210', kind: 'system_event',
      target: { role: 'sub_controller', id: '01a2785c-8942-7a43-a28f-18fad7f03867' },
      body: 'DISPATCHER_PROBE:REAL_MARKER_20261223'
    });
    const accepted = ingestEnvelope(original, { dataRoot: root });
    assert.equal(queueMarker(accepted.message_id, { dataRoot: root,
      runQueue: () => ({ status: 1, stdout: '', stderr: 'CODEX_QUEUE_REFUSED' }) }).code,
    'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    let calls = 0, captured;
    const result = publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: (repo, pr, body) => {
        calls++; captured = { repo, pr, body };
        return { ok: true, code: 'GITHUB_COMMENT_CREATED_UNREAD', comment_id: 987,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/92#issuecomment-987' };
      } });
    assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(result.recipient_received, false);
    assert.equal(result.recipient_processed, false);
    assert.ok(result.system_event_message_id);
    assert.equal(captured.repo, 'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(captured.pr, 92);
    assert.match(captured.body, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(captured.body, /event_id: 8e4fbb9d-c472-4e17-8a68-97b988654210:queue-outcome/);
    assert.match(captured.body, /outcome: SEND_OUTCOME_UNKNOWN_NO_RETRY/);
    assert.ok(!captured.body.includes(original.body));
    assert.equal(publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, postComment: () => { calls++; return { ok: true }; } }).code,
    'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(calls, 1);
    const readback = readMessage(accepted.message_id, { dataRoot: root }).record.system_event_delivery;
    assert.equal(readback.state, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(readback.comment_id, 987);
    assert.equal(readback.recipient_received, false);
    assert.equal(readback.event_message_id, result.system_event_message_id);
    const eventMessage = readMessage(result.system_event_message_id, { dataRoot: root });
    assert.equal(eventMessage.ok, true);
    assert.equal(eventMessage.record.source.id, 'local-system-event-outbox');
    assert.equal(eventMessage.record.target.role, 'dot');
    assert.equal(eventMessage.record.original_body, captured.body);
    assert.equal(eventMessage.record.delivery_state, 'GITHUB_COMMENT_CREATED_UNREAD');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an unverified GitHub response is terminal unknown and cannot be posted again', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-system-event-unknown-'));
  try {
    const accepted = ingestEnvelope(fixture(root, {
      message_id: '0bce6302-e3f4-45b1-b644-438015a2eac0', kind: 'system_event',
      target: { role: 'sub_controller', id: '01a2785c-8942-7a43-a28f-18fad7f03867' },
      body: 'DISPATCHER_PROBE:COMMENT_UNKNOWN'
    }), { dataRoot: root });
    queueMarker(accepted.message_id, { dataRoot: root,
      runQueue: () => ({ status: 1, stdout: '', stderr: 'REFUSED' }) });
    let calls = 0;
    const send = () => { calls++; return { ok: true, code: 'GITHUB_COMMENT_CREATED_UNREAD' }; };
    assert.equal(publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: send }).code,
    'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: send }).code,
    'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(calls, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a persisted Dot ingress receipt can emit a distinct Dispatcher event without claiming recipient receipt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-ingress-event-'));
  try {
    const accepted = ingestEnvelope(fixture(root, {
      message_id: 'e75a8c30-75de-4cb5-92c3-58fa2cf6c517', kind: 'system_event',
      source: { role: 'main_controller', id: 'dot-marker-probe' },
      target: { role: 'sub_controller', id: 'local-dispatcher-probe' },
      body: 'DISPATCHER_PROBE:INGRESS_RECEIPT'
    }), { dataRoot: root });
    let outbound;
    const result = publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: (_repo, _pr, body) => {
        outbound = body;
        return { ok: true, comment_id: 999,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/92#issuecomment-999' };
      } });
    assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.match(outbound, /source: dispatcher\.ingress-accepted/);
    assert.match(outbound, /outcome: ACCEPTED_LOCAL_NOT_SENT/);
    assert.ok(!outbound.includes('DISPATCHER_PROBE:INGRESS_RECEIPT'));
    const event = readMessage(result.system_event_message_id, { dataRoot: root });
    assert.equal(event.record.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.equal(event.record.source.role, 'dispatcher');
    assert.equal(event.record.target.role, 'dot');
    assert.equal(event.record.delivery_state, 'GITHUB_COMMENT_CREATED_UNREAD');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a task receipt to Dot gets Dot-only system information and publishes only a hash summary', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-dot-task-receipt-'));
  try {
    const fullReceipt = 'Task receipt: PR #96 merged; local and required CI checks passed; live state is distinguished from source validation.';
    const original = fixture(root, {
      message_id: '5e4fbb9d-c472-4e17-8a68-97b988654210', kind: 'task_receipt',
      source: { role: 'sub_controller', id: '01a2785c-625d-79a1-b728-68899efd09e7' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-86-DISPATCHER-20261222', run_id: 'DOT-INFRA-86-ACTIVE-IDLE-20261223',
      body: fullReceipt
    });
    const accepted = ingestEnvelope(original, { dataRoot: root });
    const stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.original_body, fullReceipt);
    assert.equal(stored.system_information.kind, 'DISPATCHER_ROLE_POLICY');
    assert.equal(stored.system_information.role, 'dot');
    assert.match(stored.final_body, /Recipient role: Dot\/main controller/);
    assert.match(stored.final_body,
      /Dispatcher handoff identity: message_id=5e4fbb9d-c472-4e17-8a68-97b988654210 task_id=DOT-INFRA-86-DISPATCHER-20261222 rule_version=dispatcher-handoff-v1/);
    assert.doesNotMatch(stored.final_body, /Screen-use preference/);

    let captured;
    const published = publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 96,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: (_repo, _pr, body) => {
        captured = body;
        return { ok: true, comment_id: 976, url:
          'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/96#issuecomment-976' };
      } });
    assert.equal(published.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.match(captured, /task-receipt-accepted/);
    assert.ok(!captured.includes(fullReceipt));
    assert.equal(published.recipient_received, false);
    assert.equal(published.recipient_processed, false);
    const event = readMessage(published.system_event_message_id, { dataRoot: root });
    assert.equal(event.record.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.match(captured, new RegExp(event.record.system_event_delivery.record_sha256));
    assert.equal(event.record.event_source_message_id, accepted.message_id);
    assert.equal(event.record.delivery_state, 'GITHUB_COMMENT_CREATED_UNREAD');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Dot task-receipt readback verifies the exact stored body and keeps processing separate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-dot-task-receipt-readback-'));
  try {
    const receipt = ingestEnvelope(fixture(root, {
      message_id: '6e4fbb9d-c472-4e17-8a68-97b988654210', kind: 'task_receipt',
      source: { role: 'sub_controller', id: '01a2785c-625d-79a1-b728-68899efd09e7' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-86-DISPATCHER-20261222',
      body: 'Exact task receipt with source evidence and stable status.'
    }), { dataRoot: root });
    const sent = publishSystemEvent(receipt.message_id, 'Katemtia-Axelit/Multiagent_Loop', 96,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: () => ({ ok: true,
        comment_id: 977, url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/96#issuecomment-977' }) });
    const dotEvent = '74d8110a-feae-11f1-981c-6edd82859319';
    assert.equal(recordDotReadback(sent.system_event_message_id, 977, dotEvent, { dataRoot: root }).code,
      'RECIPIENT_RECEIPT_RECORDED');
    const original = readMessage(receipt.message_id, { dataRoot: root }).record;
    assert.equal(recordDotTaskReceiptReadback(receipt.message_id, sent.system_event_message_id, 977, dotEvent,
      '0'.repeat(64), { dataRoot: root }).code, 'TASK_RECEIPT_READBACK_BODY_MISMATCH_NO_WRITE');
    const result = recordDotTaskReceiptReadback(receipt.message_id, sent.system_event_message_id, 977, dotEvent,
      original.final_body_sha256, { dataRoot: root });
    assert.equal(result.code, 'TASK_RECEIPT_READBACK_CONFIRMED');
    const stored = readMessage(receipt.message_id, { dataRoot: root }).record;
    assert.equal(stored.recipient_received, true);
    assert.equal(stored.recipient_processed, false);
    assert.equal(stored.receipt_levels.L3_EXACT_READBACK, true);
    assert.equal(stored.recipient_receipts[0].final_body_sha256, stored.final_body_sha256);
    assert.equal(stored.recipient_receipts[0].confirmation_basis,
      'explicit_reported_exact_message_text_and_system_information_readback');
    assert.equal(recordDotTaskReceiptReadback(receipt.message_id, sent.system_event_message_id, 977, dotEvent,
      original.final_body_sha256, { dataRoot: root }).code, 'TASK_RECEIPT_READBACK_ALREADY_RECORDED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a matching Dot readback appends one attributable recipient receipt without reposting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-recipient-receipt-'));
  try {
    const accepted = ingestEnvelope(fixture(root, {
      message_id: '1a3f8526-76c8-4c39-8a19-4c22a94a8e01', kind: 'system_event',
      source: { role: 'main_controller', id: 'dot-marker-probe' },
      target: { role: 'sub_controller', id: 'local-dispatcher-probe' },
      body: 'DISPATCHER_PROBE:RECEIPT_TEST'
    }), { dataRoot: root });
    const sent = publishSystemEvent(accepted.message_id, 'Katemtia-Axelit/Multiagent_Loop', 92,
      { dataRoot: root, verifyTarget: () => ({ ok: true }), postComment: () => ({ ok: true,
        comment_id: 312, url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/92#issuecomment-312' }) });
    assert.equal(recordDotReadback(sent.system_event_message_id, 313,
      '34d8110a-feae-11f1-981c-6edd82859319', { dataRoot: root }).code,
    'RECIPIENT_RECEIPT_BINDING_MISMATCH_NO_WRITE');
    const receipt = recordDotReadback(sent.system_event_message_id, 312,
      '34d8110a-feae-11f1-981c-6edd82859319', { dataRoot: root,
        now: () => '2026-12-23T08:53:00.000Z' });
    assert.equal(receipt.code, 'RECIPIENT_RECEIPT_RECORDED');
    assert.equal(receipt.recipient_received, true);
    assert.equal(receipt.recipient_processed, true);
    assert.equal(recordDotReadback(sent.system_event_message_id, 312,
      '34d8110a-feae-11f1-981c-6edd82859319', { dataRoot: root }).code,
    'RECIPIENT_RECEIPT_ALREADY_RECORDED');
    const stored = readMessage(sent.system_event_message_id, { dataRoot: root }).record;
    assert.equal(stored.recipient_receipts[0].confirmed_by, 'dot');
    assert.equal(stored.recipient_receipts[0].confirmation_basis, 'explicit_reported_local_readback');
    assert.equal(stored.system_event_delivery.comment_id, 312);
    assert.equal(stored.system_event_delivery.state, 'DOT_READBACK_CONFIRMED');
    assert.equal(stored.system_event_delivery.transport_state, 'GITHUB_COMMENT_CREATED_UNREAD');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the GitHub adapter sends JSON on stdin and validates the returned PR comment link', () => {
  let captured;
  const result = postIssueComment('Katemtia-Axelit/Multiagent_Loop', 92, 'minimal marker', {
    run: (file, args, options) => {
      captured = { file, args, input: options.input };
      return { status: 0, stdout: JSON.stringify({ id: 9,
        html_url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/92#issuecomment-9' }) };
    }
  });
  assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD');
  assert.ok(!captured.args.includes('minimal marker'));
  assert.equal(JSON.parse(captured.input).body, 'minimal marker');
  assert.equal(postIssueComment('Katemtia-Axelit/Multiagent_Loop', 92, 'x', {
    run: () => ({ status: 0, stdout: JSON.stringify({ id: 9,
      html_url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/92#issuecomment-9' }) })
  }).code, 'GITHUB_COMMENT_RESPONSE_UNVERIFIED');
  const target = verifyPullRequestTarget('Katemtia-Axelit/Multiagent_Loop', 92, { run: () => ({ status: 0,
    stdout: JSON.stringify({ state: 'open', title: 'feat: DOT-INFRA-86 marker system events',
      base: { ref: 'master' } }) }) });
  assert.equal(target.code, 'GITHUB_TARGET_VERIFIED');
  assert.equal(verifyPullRequestTarget('Katemtia-Axelit/Multiagent_Loop', 92, { run: () => ({ status: 0,
    stdout: JSON.stringify({ state: 'closed', merged: true, title: 'feat: DOT-INFRA-86 merged receipt target',
      base: { ref: 'master' } }) }) }).code, 'GITHUB_TARGET_VERIFIED');
  assert.equal(verifyPullRequestTarget('Katemtia-Axelit/Multiagent_Loop', 92, { run: () => ({ status: 0,
    stdout: JSON.stringify({ state: 'closed', merged: false, title: 'DOT-INFRA-86', base: { ref: 'master' } }) }) }).code,
  'GITHUB_TARGET_NOT_SUBSCRIBED_NO_SEND');
});

test('messages addressed to Dot do not receive irrelevant CU policy text', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-role-policy-'));
  try {
    const result = ingestEnvelope(fixture(root, {
      message_id: 'f6f4c8b7-d4e0-4fac-9cb9-95787cc7d810',
      kind: 'task_receipt',
      source: { role: 'sub_controller', id: 'infra-codex' },
      target: { role: 'dot', id: 'main-controller' }
    }), { dataRoot: root });
    const loaded = readMessage(result.message_id, { dataRoot: root });
    assert.equal(loaded.record.system_information.kind, 'DISPATCHER_ROLE_POLICY');
    assert.equal(loaded.record.system_information.role, 'dot');
    assert.match(loaded.record.final_body, /Recipient role: Dot\/main controller/);
    assert.doesNotMatch(loaded.record.final_body, /Screen-use preference/);
    assert.ok(loaded.record.final_body.startsWith(loaded.record.original_body));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a native idle-to-new-turn ingress receipt proves exact body and separates received from processed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-ingress-'));
  try {
    const sourceThread = '6b1c34be-72f8-83ec-bf17-96ca792aa0be';
    const targetThread = '01a2785c-625d-79a1-b728-68899efd09e7';
    const recipientTurn = '01a2a28f-10c7-70c3-9742-9dbe6fa3f47a';
    const priorTurn = '01a2a25b-937a-7d60-b3f2-ef427bf6d891';
    const envelope = fixture(root, {
      message_id: '49331945-b0e9-4da3-aaf9-9ea811e784ea', kind: 'task_handoff',
      source: { role: 'main_controller', id: sourceThread },
      target: { role: 'sub_controller', id: targetThread },
      body: 'ACTIVE_VS_IDLE_DELIVERY: real idle-to-new-turn task handoff body.'
    });
    const accepted = ingestEnvelope(envelope, { dataRoot: root });
    const stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    const received = recordNativeIngressReceipt(accepted.message_id, sourceThread, targetThread, recipientTurn,
      'fco_01a2a28f-10c7-70c3-9742-9dcf9c59228d', stored.final_body_sha256, 'IDLE_NEW_TURN', priorTurn,
      { dataRoot: root, now: () => '2026-12-23T11:00:00.000Z' });
    assert.equal(received.code, 'NATIVE_INGRESS_RECEIVED');
    assert.equal(received.recipient_received, true);
    assert.equal(received.recipient_processed, false);
    assert.equal(recordNativeIngressReceipt(accepted.message_id, sourceThread, targetThread, recipientTurn,
      'fco_01a2a28f-10c7-70c3-9742-9dcf9c59228d', stored.final_body_sha256, 'IDLE_NEW_TURN', priorTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_RECEIPT_ALREADY_RECORDED');
    assert.equal(recordNativeIngressReceipt(accepted.message_id, sourceThread, targetThread, priorTurn,
      'fco_wrong', stored.final_body_sha256, 'IDLE_NEW_TURN', priorTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_RECEIPT_ARGUMENT_INVALID_NO_WRITE');
    assert.equal(recordNativeIngressProcessed(accepted.message_id, priorTurn, recipientTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_PROCESS_ARGUMENT_INVALID_NO_WRITE');
    assert.equal(recordNativeIngressProcessed(accepted.message_id, recipientTurn, priorTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_PROCESS_ARGUMENT_INVALID_NO_WRITE');
    assert.equal(recordNativeIngressProcessed(accepted.message_id, recipientTurn, recipientTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_PROCESSED');
    assert.equal(recordNativeIngressReceipt(accepted.message_id, sourceThread, targetThread, recipientTurn,
      'fco_01a2a28f-10c7-70c3-9742-9dcf9c59228d', stored.final_body_sha256, 'IDLE_NEW_TURN', priorTurn,
      { dataRoot: root }).code, 'NATIVE_INGRESS_RECEIPT_ALREADY_RECORDED');
    const final = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(final.recipient_received, true);
    assert.equal(final.recipient_processed, true);
    assert.equal(final.recipient_receipts[0].mode, 'IDLE_NEW_TURN');
    assert.equal(final.recipient_receipts[0].prior_turn_id, priorTurn);
    assert.equal(final.recipient_receipts[0].final_body_sha256, final.final_body_sha256);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('invalid input and unreadable records fail closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-invalid-'));
  try {
    assert.equal(ingestEnvelope({ schema_version: 1 }, { dataRoot: root }).code, 'ENVELOPE_REJECTED');
    const file = path.join(root, 'dispatcher', 'messages', '76e6811e-e8b0-4d33-91a9-cae1b3fd382d.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{invalid');
    assert.equal(ingestEnvelope(fixture(root), { dataRoot: root }).code, 'MESSAGE_ID_RECORD_UNREADABLE_NO_RETRY');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Dot task receipts reject repository paths and noncanonical target ids before persistence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-receipt-identity-'));
  try {
    const base = { schema_version: 1, kind: 'task_receipt',
      source: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-86-32-NETWORK-KEEPER-20261223-2117',
      reply_to_message_id: '979e2c3b-74fa-4064-8bb5-60973a6cf761', body: 'receipt' };
    const badProject = { ...base, message_id: require('crypto').randomUUID(),
      project_id: 'Katemtia-Axelit/Multiagent_Loop' };
    assert.deepEqual(ingestEnvelope(badProject, { dataRoot: root }).errors,
      ['DOT_RECEIPT_PROJECT_ID_NOT_CANONICAL']);
    const threadAsProject = { ...base, message_id: require('crypto').randomUUID(),
      project_id: '6b1c34be-72f8-83ec-bf17-96ca792aa0be' };
    assert.deepEqual(ingestEnvelope(threadAsProject, { dataRoot: root }).errors,
      ['DOT_RECEIPT_PROJECT_ID_NOT_CANONICAL']);
    const badTarget = { ...base, message_id: require('crypto').randomUUID(),
      target: { role: 'dot', id: '6b1c34be-72f8-83ec-bf17-96ca792aa0be' } };
    assert.deepEqual(ingestEnvelope(badTarget, { dataRoot: root }).errors,
      ['DOT_RECEIPT_TARGET_CANONICAL_REQUIRED']);
    const good = { ...base, message_id: require('crypto').randomUUID() };
    assert.equal(ingestEnvelope(good, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('all new forwarded bodies have a visible system-information section without changing original text', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-visible-suffix-'));
  try {
    for (const target of [{ role: 'main_controller', id: 'control' },
      { role: 'sub_controller', id: 'sub' }, { role: 'dot', id: 'main-controller' }]) {
      const envelope = { schema_version: 1, message_id: require('crypto').randomUUID(), kind: 'user_message',
        source: { role: 'dot', id: 'control' }, target, body: '完整原文 unchanged.' };
      ingestEnvelope(envelope, { dataRoot: root });
      const r = readMessage(envelope.message_id, { dataRoot: root }).record;
      assert.equal(r.original_body, envelope.body);
      assert.ok(r.final_body.startsWith(envelope.body + '\n\n【系统信息】'));
      if (target.role === 'main_controller') assert.ok(r.final_body.endsWith('【系统信息】 无'));
      else assert.ok(!r.final_body.endsWith('【系统信息】 无'));
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('registered learning receipt uses its project carrier and supports exact Dot readback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-learning-route-'));
  const repo = 'Katemtia-Axelit/super-automation-learning-tool';
  try {
    const envelope = { schema_version: 1, message_id: require('crypto').randomUUID(), kind: 'task_receipt',
      source: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' }, target: { role: 'dot', id: 'main-controller' },
      project_id: 'super-automation-learning-tool', task_id: 'DOT-LEARN-97-LEGACY-20261223-1805',
      body: 'Actual review and delivery facts belong to the learning project.' };
    require('../helpers/receipt-task-fixture.cjs').bindReceiptTask(root, {
      project_id: envelope.project_id, controller_id: envelope.source.id, task_id: envelope.task_id });
    ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(publishSystemEvent(envelope.message_id, 'Katemtia-Axelit/Multiagent_Loop', 101,
      { dataRoot: root }).code, 'SYSTEM_EVENT_PROJECT_ROUTE_NOT_AUTHORIZED');
    let comment;
    const sent = publishSystemEvent(envelope.message_id, repo, 136, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: (_repo, _pr, body) => {
        comment = body; return { ok: true, comment_id: 991, url: `https://github.com/${repo}/pull/136#issuecomment-991` };
      } });
    assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.match(comment, /^\[DOT-WAKE\] #136 DOT-LEARN-136 SYSTEM_EVENT/);
    assert.match(comment, /project_id: super-automation-learning-tool/);
    assert.ok(comment.endsWith('【系统信息】 无'));
    assert.doesNotMatch(comment, /#86|DOT-INFRA-86/);
    assert.equal(recordDotReadback(sent.system_event_message_id, 991,
      '74d8110a-feae-11f1-981c-6edd82859319', { dataRoot: root }).ok, true);
    const source = readMessage(envelope.message_id, { dataRoot: root }).record;
    assert.equal(recordDotTaskReceiptReadback(envelope.message_id, sent.system_event_message_id, 991,
      '74d8110a-feae-11f1-981c-6edd82859319', source.final_body_sha256, { dataRoot: root }).ok, true);
    for (const pull of [{ state: 'closed', merged: true, title: 'existing subscribed product PR', base: { ref: 'main' } },
      { state: 'open', title: 'DOT-LEARN-97 actual work', base: { ref: 'main' } }])
      assert.equal(verifyPullRequestTarget(repo, 136, { run: () => ({ status: 0, stdout: JSON.stringify(pull) }) }).ok, true);
    assert.equal(verifyPullRequestTarget(repo, 137, { run: () => ({ status: 0,
      stdout: JSON.stringify({ state: 'open', title: 'unrelated', base: { ref: 'main' } }) }) }).ok, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('registered learning receipt retains its exact task identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-learning-114-route-'));
  const repo = 'Katemtia-Axelit/super-automation-learning-tool';
  const taskId = 'DOT-LEARN-114-AR03-BACKEND-20261223-2112';
  try {
    const envelope = { schema_version: 1, message_id: require('crypto').randomUUID(), kind: 'task_receipt',
      source: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'super-automation-learning-tool',
      task_id: taskId, body: 'Actual #114 status; PlanReady is still pending.' };
    require('../helpers/receipt-task-fixture.cjs').bindReceiptTask(root, {
      project_id: envelope.project_id, controller_id: envelope.source.id, task_id: envelope.task_id });
    ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(publishSystemEvent(envelope.message_id, 'Katemtia-Axelit/Multiagent_Loop', 105,
      { dataRoot: root }).code, 'SYSTEM_EVENT_PROJECT_ROUTE_NOT_AUTHORIZED');
    let comment;
    const sent = publishSystemEvent(envelope.message_id, repo, 136, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: (_repo, _pr, body) => {
        comment = body; return { ok: true, comment_id: 1141,
          url: `https://github.com/${repo}/pull/136#issuecomment-1141` };
      } });
    assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.match(comment, /^\[DOT-WAKE\] #136 DOT-LEARN-136 SYSTEM_EVENT/);
    assert.match(comment, /project_id: super-automation-learning-tool/);
    assert.match(comment, new RegExp(`task_id: ${taskId}`));
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.source.id,
      '01a2a25e-3161-7a01-8e1e-49986b27bed8');
    for (const pull of [
      { state: 'open', title: '[DOT-LEARN-114] actual task', base: { ref: 'main' } },
      { state: 'closed', merged: true, title: '[DOT-LEARN-114] actual task', base: { ref: 'main' } }
    ]) assert.equal(verifyPullRequestTarget(repo, 137, { requiredTitleMarker: 'DOT-LEARN-114',
      run: () => ({ status: 0, stdout: JSON.stringify(pull) }) }).ok, true);
    assert.equal(verifyPullRequestTarget(repo, 137, { requiredTitleMarker: 'DOT-LEARN-114', run: () => ({ status: 0,
      stdout: JSON.stringify({ state: 'open', title: 'unrelated', base: { ref: 'main' } }) }) }).ok, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('registered learning receipt routes #117 and later task ids only from the registered controller', () => {
  const { messageRoute } = require('../../src/core/dispatcher-notification-route.js');
  const repo = 'Katemtia-Axelit/super-automation-learning-tool';
  const sourceId = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
  const record = { project_id: 'super-automation-learning-tool', kind: 'task_receipt',
    source: { role: 'sub_controller', id: sourceId }, target: { role: 'dot', id: 'main-controller' },
    task_id: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140' };
  const route = messageRoute(record, repo, 136);
  assert.equal(route.issue, 117);
  assert.equal(route.title_marker, 'DOT-LEARN-117');
  assert.equal(route.marker, 'DOT-LEARN-117-AR03-BACKEND-20261224-0140');
  assert.deepEqual(route.fallback_prs, [136]);
  assert.equal(messageRoute({ ...record, task_id: 'DOT-LEARN-118-AR03-BACKEND-20261224-2300' }, repo, 118)?.issue, 118);
  assert.equal(messageRoute({ ...record, source: { role: 'sub_controller',
    id: '01a2785c-625d-79a1-b728-68899efd09e7' } }, repo, 136), null);
  assert.equal(messageRoute({ ...record, task_id: 'DOT-LEARN-117' }, repo, 136), null);
  assert.equal(messageRoute({ ...record, project_id: 'Multiagent_Loop' }, repo, 136), null);
  assert.equal(verifyPullRequestTarget(repo, 118, { requiredTitleMarker: 'DOT-LEARN-118',
    run: () => ({ status: 0, stdout: JSON.stringify({ state: 'open',
      title: 'feat: DOT-LEARN-118 timer owner', base: { ref: 'main' } }) }) }).ok, true);
  assert.equal(verifyPullRequestTarget(repo, 118, { requiredTitleMarker: 'DOT-LEARN-118',
    run: () => ({ status: 0, stdout: JSON.stringify({ state: 'open',
      title: 'unrelated learning work', base: { ref: 'main' } }) }) }).ok, false);
});

test('task handoff route is preflighted against the authorized receipt project and PR before ingest', () => {
  const { taskHandoffRoute, preflightTaskHandoffRoute } = require('../../src/core/dispatcher-notification-route.js');
  const envelope = { kind: 'task_handoff', source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: '01a2785c-625d-79a1-b728-68899efd09e7' },
    project_id: 'Multiagent_Loop', task_id: 'DOT-INFRA-86-32-84-LIVE-CONTROL-20261224-0645' };
  assert.deepEqual(taskHandoffRoute(envelope), { repo: 'Katemtia-Axelit/Multiagent_Loop', issue: 86,
    marker: 'DOT-INFRA-86-DISPATCHER-20261222', title_marker: 'DOT-INFRA-86-DISPATCHER-20261222', fallback_prs: [125] });
  let checked;
  const allowed = preflightTaskHandoffRoute(envelope, { verifyTarget: (repo, number, options) => {
    checked = { repo, number, marker: options.requiredTitleMarker };
    return { ok: true, code: 'GITHUB_TARGET_VERIFIED' };
  } });
  assert.equal(allowed.code, 'TASK_HANDOFF_ROUTE_PREFLIGHT_OK');
  assert.deepEqual(checked, { repo: 'Katemtia-Axelit/Multiagent_Loop', number: 125,
    marker: 'DOT-INFRA-86-DISPATCHER-20261222' });
  for (const altered of [
    { ...envelope, project_id: 'super-automation-learning-tool' },
    { ...envelope, source: { role: 'sub_controller', id: envelope.target.id } },
    { ...envelope, task_id: 'DOT-INFRA-32-OBSERVABILITY-20261224-0625' },
    { ...envelope, target: { role: 'sub_controller', id: 'not-a-thread' } }
  ]) assert.equal(taskHandoffRoute(altered), null);
  assert.equal(preflightTaskHandoffRoute(envelope, { verifyTarget: () => ({ ok: false,
    code: 'GITHUB_TARGET_NOT_SUBSCRIBED_NO_SEND' }) }).code, 'GITHUB_TARGET_NOT_SUBSCRIBED_NO_SEND');
});

test('CLI task_handoff ingest rejects an unverified route before persisting a message', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-handoff-route-'));
  try {
    const envelope = fixture(root, { message_id: require('crypto').randomUUID(),
      target: { role: 'sub_controller', id: '01a2785c-625d-79a1-b728-68899efd09e7' },
      task_id: 'DOT-INFRA-86-32-84-LIVE-CONTROL-20261224-0645' });
    const file = path.join(root, 'handoff.json'); fs.writeFileSync(file, JSON.stringify(envelope));
    const { main } = require('../../src/dispatcher/dispatcher-cli.js');
    const result = main(['ingest', file], { taskRouteOptions: { verifyTarget: () => ({ ok: false,
      code: 'GITHUB_TARGET_READ_FAILED' }) } });
    assert.equal(result.code, 'GITHUB_TARGET_READ_FAILED');
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).code, 'MESSAGE_NOT_FOUND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('MAL #84 task receipts use the subscribed infrastructure PR marker, not the generic #86 route', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-mal-84-route-'));
  try {
    const envelope = { schema_version: 1, message_id: require('crypto').randomUUID(), kind: 'task_receipt',
      source: { role: 'sub_controller', id: 'infrastructure-controller' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-84-CU-POLICY-20261222', body: 'MAL local control panel delivery.' };
    ingestEnvelope(envelope, { dataRoot: root });
    let comment;
    const repo = 'Katemtia-Axelit/Multiagent_Loop';
    const sent = publishSystemEvent(envelope.message_id, repo, 103, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: (_repo, _pr, body) => {
        comment = body; return { ok: true, comment_id: 993,
          url: `https://github.com/${repo}/pull/103#issuecomment-993` };
      } });
    assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.match(comment, /^\[DOT-WAKE\] #84 DOT-INFRA-84-CU-POLICY-20261222 SYSTEM_EVENT/);
    assert.match(comment, /project_id: Multiagent_Loop/);
    assert.match(comment, /task_id: DOT-INFRA-84-CU-POLICY-20261222/);
    assert.ok(comment.endsWith('【系统信息】 无'));
    const allowed = verifyPullRequestTarget(repo, 103, { run: () => ({ status: 0,
      stdout: JSON.stringify({ state: 'open', title: 'feat(control-panel): DOT-INFRA-84',
        base: { ref: 'master' } }) }) });
    assert.equal(allowed.code, 'GITHUB_TARGET_VERIFIED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('registered original controller route resolves any bound project while preserving INFRA and LEARNING routes', () => {
  const { messageRoute, taskHandoffRoute, INFRA, LEARNING } = require('../../src/core/dispatcher-notification-route.js');
  const thread='01a2785c-625d-79a1-b728-68899efd09e7';
  const conv='971a311e-f7aa-47d1-a3fb-39a9f1377734';
  const registered={codex_thread_id:thread,task_id:'DOT-LEARN-118-AR03-BACKEND-20261224-2300',
    task_token:'DOT_LEARN_118_AR03_BACKEND_20261224_2300',project_id:'super-automation-learning-tool',
    conversation_id:conv,workspace_sha256:'A'.repeat(64)};
  const record={schema_version:1,kind:'system_event',
    source:{role:'runner',id:'cursor-hook-wake-consumer'},
    target:{role:'sub_controller',id:thread},
    project_id:'super-automation-learning-tool',task_id:registered.task_id,
    registered_target:registered};
  const route=messageRoute(record,INFRA,32,{details:{registered_target:registered}});
  assert.equal(route.repo,INFRA);
  assert.equal(route.issue,32);
  assert.equal(route.marker,'DOT-INFRA-32-CONTINUATION-EVIDENCE-20261225-1148');
  assert.equal(route.target_thread_id,thread);
  assert.equal(route.project_id,'super-automation-learning-tool');
  assert.equal(route.conversation_id,conv);
  assert.equal(route.workspace_sha256,registered.workspace_sha256);
  assert.equal(messageRoute({...record,registered_target:{...registered,codex_thread_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}},INFRA,32),null);
  assert.equal(messageRoute({...record,source:{role:'runner',id:'other-runner'}},INFRA,32),null);
  assert.equal(messageRoute({...record},LEARNING,97),null);
  const handoff=taskHandoffRoute({kind:'task_handoff',source:{role:'dot',id:'main-controller'},
    target:{role:'sub_controller',id:thread},project_id:'super-automation-learning-tool',
    task_id:registered.task_id,registered_target:registered});
  assert.equal(handoff.issue,32);
  assert.equal(handoff.target_thread_id,thread);
  const infra=messageRoute({kind:'task_receipt',project_id:'Multiagent_Loop',
    source:{role:'sub_controller',id:'infrastructure-controller'},
    target:{role:'dot',id:'main-controller'},task_id:'DOT-INFRA-84-CU-POLICY-20261222'},INFRA,103);
  assert.equal(infra.issue,84);
  const learning=messageRoute({kind:'task_receipt',project_id:'super-automation-learning-tool',
    source:{role:'sub_controller',id:'01a2a25e-3161-7a01-8e1e-49986b27bed8'},
    target:{role:'dot',id:'main-controller'},task_id:'DOT_LEARN_117_AR03_BACKEND_20261224_0140'},LEARNING,136);
  assert.equal(learning.issue,117);
});

test('learning and infra system events never cross project PR routes', () => {
  const { messageRoute, INFRA, LEARNING } = require('../../src/core/dispatcher-notification-route.js');
  const learningEvent = { schema_version: 1, kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
    task_id: 'DOT-LEARN-110-124-FRONTEND-CONTINUATION-20261227-0615',
    body: JSON.stringify({ project_id: 'super-automation-learning-tool',
      wake_target: { wake_send_state: 'NOT_SENT', recipient_received: false, no_retry: true } }) };
  const learningRoute = messageRoute(learningEvent, INFRA, 125);
  assert.equal(learningRoute.issue, 86);
  assert.equal(messageRoute(learningEvent, LEARNING, 136), null);
  const infraEvent = { ...learningEvent, task_id: 'DOT-INFRA-32-36-86-LIVE-CONTINUATION-20261227-1115',
    body: JSON.stringify({ project_id: 'Multiagent_Loop',
      wake_target: { wake_send_state: 'NOT_SENT', recipient_received: false, no_retry: true } }) };
  const infraRoute = messageRoute(infraEvent, INFRA, 125);
  assert.equal(infraRoute.issue, 86);
  assert.equal(messageRoute(infraEvent, LEARNING, 136), null);
});

test('first-hook notices use the registered runner route and recheck evidence before publication', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-hook-route-'));
  const first = require('../../src/core/first-hook-profile.js');
  const store = require('../../src/core/cursor-wake-binding-store.js');
  const { notifyFirstHook } = require('../../src/dispatcher/first-hook-notice.js');
  const { INFRA, LEARNING, messageRoute } = require('../../src/core/dispatcher-notification-route.js');
  const originalReview = first.reviewEvidence, originalRead = store.readTaskBinding;
  const token = 'DOT_LEARN_60_CSS_THEME_INTEGRATION_20261227_1208';
  const binding = { task_id: 'DOT-LEARN-60-CSS-THEME-INTEGRATION-20261227-1208',
    task_token: token, plan_token: 'DOT_LEARN_60_CSS_THEME_INTEGRATION_PLAN_20261227_1208' };
  const profile = { model: 'GPT-6.1 Sol', context: '272K', reasoning: 'Medium', fast: false };
  const proof = { profile, model: 'gpt-6.1-sol-medium', candidate: { verified: true },
    evidence_sha256: 'A'.repeat(64), familyMatches: true };
  try {
    fs.mkdirSync(path.join(root, 'envelopes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'envelopes', token + '.json'), '{}');
    first.reviewEvidence = () => proof;
    store.readTaskBinding = () => binding;
    let posts = 0, body;
    const options = { publish: (id, repo, issue, opts) => publishSystemEvent(id, repo, issue, {
      ...opts, verifyTarget: () => ({ ok: true }), postComment: (r, n, text) => {
        posts++; body = text;
        return { ok: true, comment_id: 123, url: `https://github.com/${r}/pull/${n}#issuecomment-123` };
      }
    }) };
    const conv = '11111111-1111-4111-8111-111111111111', gen = '22222222-2222-4222-8222-222222222222';
    const result = notifyFirstHook(root, binding, 'PlanReady', conv, gen, options);
    assert.equal(result.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(result.target_repo, INFRA);
    assert.equal(posts, 1);
    assert.match(body, /runner-first-hook-review/);
    const saved = readMessage(result.message_id, { dataRoot: root }).record;
    assert.ok(messageRoute(saved, INFRA, 125));
    assert.equal(messageRoute(saved, LEARNING, 136), null);
    const forged = { ...JSON.parse(saved.original_body), candidate_sha256: 'B'.repeat(64) };
    const id = '33333333-3333-4333-8333-333333333333';
    assert.equal(ingestEnvelope({ schema_version: 1, message_id: id, kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
      task_id: binding.task_id, body: JSON.stringify(forged) }, { dataRoot: root }).ok, true);
    const denied = publishSystemEvent(id, INFRA, 125, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: () => { throw Error('must not send'); } });
    assert.equal(denied.code, 'FIRST_HOOK_NOTICE_EVIDENCE_MISMATCH_NO_SEND');
  } finally {
    first.reviewEvidence = originalReview; store.readTaskBinding = originalRead;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('queueAgyContinuation persists SEND_INTENT before codex queue, refuses non-prod without stub, and separates receipt from processing', () => {
  const { queueAgyContinuation, recordQueueContinuationReadback, recordQueueContinuationProcessed } =
    require('../../src/dispatcher/message-store.js');
  const { agyOriginalControllerRoute, messageRoute, INFRA } =
    require('../../src/core/dispatcher-notification-route.js');
  const { main } = require('../../src/dispatcher/dispatcher-cli.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-agy-queue-'));
  try {
    const threadId = '01a2785c-625d-79a1-b728-68899efd09e7';
    const convId = '78fd4745-df10-4597-9ec6-b49e5490259d';
    const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
    const details = {
      schema_version: 1,
      event_type: 'runner-phase-terminal',
      executor: 'agy-cli',
      task_id: 'DOT-INFRA-86-SAMPLE-1252-CONT',
      task_token: 'DOT_INFRA_86_SAMPLE_1252_CONT',
      project_id: 'Multiagent_Loop',
      phase: 'BuildComplete',
      conversation_id: convId,
      local_invocation_id: invId,
      target_thread_id: threadId,
      workspace_sha256: 'A'.repeat(64),
      send_state: 'CONFIRMED',
      receiver_status: 'AGY_CLI_BUILD_COMPLETE_CONFIRMED',
      no_retry: true
    };
    const envelope = {
      schema_version: 1,
      message_id: '11111111-2222-4333-8444-555555555551',
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: threadId },
      project_id: 'Multiagent_Loop',
      task_id: details.task_id,
      body: JSON.stringify(details)
    };
    assert.ok(agyOriginalControllerRoute(envelope, details));
    assert.equal(messageRoute(envelope, INFRA, 125, { details }), null);
    const ingested = ingestEnvelope(envelope, { dataRoot: root });
    assert.equal(ingested.code, 'ACCEPTED_LOCAL_NOT_SENT');

    // Non-production root without injected runQueue is refused before SEND_INTENT
    assert.equal(queueAgyContinuation(envelope.message_id, { dataRoot: root, offlineBlock: false }).code,
      'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND');
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.delivery_state,
      'ACCEPTED_LOCAL_NOT_SENT');

    // Offline block refuses without SEND_INTENT
    assert.equal(queueAgyContinuation(envelope.message_id, { dataRoot: root, offlineBlock: true }).code,
      'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
    assert.equal(readMessage(envelope.message_id, { dataRoot: root }).record.delivery_state,
      'ACCEPTED_LOCAL_NOT_SENT');

    // Verify SEND_INTENT is persisted BEFORE spawning codex queue
    let intentSeenBeforeSpawn = false;
    let queueCalls = 0;
    const queued = main(['queue-agy-continuation', envelope.message_id], {
      dataRoot: root,
      offlineBlock: false,
      runQueue: (file, argv) => {
        queueCalls++;
        const inFlight = readMessage(envelope.message_id, { dataRoot: root }).record;
        intentSeenBeforeSpawn = inFlight.delivery_state === 'SEND_INTENT' &&
          inFlight.send_adapter === 'CODEX_QUEUE_ORIGINAL_CONTROLLER';
        assert.equal(argv[0], 'queue');
        assert.equal(argv[1], '--thread');
        assert.equal(argv[2], threadId);
        assert.equal(argv[5], '--resume');
        return { status: 0, stdout: 'queued', stderr: 'warning: failed resume' };
      }
    });
    assert.equal(intentSeenBeforeSpawn, true);
    assert.equal(queued.ok, true);
    assert.equal(queued.code, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(queued.resume_warning, true);
    assert.equal(queued.recipient_received, false);
    assert.equal(queued.recipient_processed, false);
    assert.equal(queueCalls, 1);

    // Must not double-queue
    assert.equal(queueAgyContinuation(envelope.message_id, { dataRoot: root, offlineBlock: false,
      runQueue: () => { queueCalls++; return { status: 0 }; } }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(queueCalls, 1);

    // Cannot mark processed before readback
    const turnId = '22222222-2222-4333-8444-555555555552';
    const priorTurnId = '22222222-2222-4333-8444-555555555550';
    assert.equal(recordQueueContinuationProcessed(envelope.message_id, turnId, turnId, { dataRoot: root }).code,
      'QUEUE_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE');

    // Hash mismatch rejected
    assert.equal(recordQueueContinuationReadback(envelope.message_id, threadId, turnId, 'evt-1',
      '0'.repeat(64), priorTurnId, { dataRoot: root }).code,
    'QUEUE_CONTINUATION_READBACK_BODY_MISMATCH_NO_WRITE');

    // Exact readback via CLI -> received=true, processed=false
    const stored = readMessage(envelope.message_id, { dataRoot: root }).record;
    const rb = main(['queue-continuation-readback', envelope.message_id, threadId, turnId, 'evt-1',
      stored.final_body_sha256, priorTurnId], { dataRoot: root });
    assert.equal(rb.ok, true);
    assert.equal(rb.code, 'NATIVE_RECIPIENT_READBACK_CONFIRMED');
    assert.equal(rb.recipient_received, true);
    assert.equal(rb.recipient_processed, false);
    assert.equal(rb.receipt_levels.L1_NEW_TURN, true);
    assert.equal(rb.receipt_levels.L3_EXACT_READBACK, true);

    // Processed via CLI -> received=true, processed=true
    const proc = main(['queue-continuation-processed', envelope.message_id, turnId, turnId], { dataRoot: root });
    assert.equal(proc.ok, true);
    assert.equal(proc.code, 'NATIVE_INGRESS_PROCESSED');
    assert.equal(proc.recipient_received, true);
    assert.equal(proc.recipient_processed, true);

    // Cross-project learning thread mismatch rejected by agyOriginalControllerRoute
    assert.equal(agyOriginalControllerRoute({
      ...envelope,
      project_id: 'super-automation-learning-tool',
      task_id: 'DOT-LEARN-117-CONT-TEST',
      target: { role: 'sub_controller', id: threadId }
    }, {
      ...details,
      project_id: 'super-automation-learning-tool',
      task_id: 'DOT-LEARN-117-CONT-TEST',
      task_token: 'DOT_LEARN_117_CONT_TEST',
      target_thread_id: threadId
    }), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('1510 learning and 1435 infra AGY terminal/failure events enforce project, controller, and fail-closed isolation', () => {
  const { agyOriginalControllerRoute, messageRoute, INFRA, LEARNING } =
    require('../../src/core/dispatcher-notification-route.js');
  const learningThread = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
  const infraThread = '01a2785c-625d-79a1-b728-68899efd09e7';
  const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
  const wsHash = 'A'.repeat(64);

  // Sanitized 1510 learning runner-wake-failure (AGY_EXIT_0 / UNKNOWN)
  const learnDetails = {
    schema_version: 1,
    event_type: 'runner-wake-failure',
    executor: 'agy-cli',
    task_id: 'DOT-LEARN-1510-M02-AGY-WAKE-20261228-1510',
    task_token: 'DOT_LEARN_1510_M02_AGY_WAKE_20261228_1510',
    project_id: 'super-automation-learning-tool',
    phase: 'PlanReady',
    conversation_id: null,
    local_invocation_id: invId,
    target_thread_id: learningThread,
    workspace_sha256: wsHash,
    send_state: 'UNKNOWN',
    receiver_status: 'AGY_CLI_UNKNOWN_NO_RETRY',
    error_code: 'AGY_EXIT_0',
    no_retry: true
  };
  const learnRecord = {
    schema_version: 1,
    message_id: '15101510-1510-4510-8510-151015101510',
    kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'sub_controller', id: learningThread },
    project_id: 'super-automation-learning-tool',
    task_id: learnDetails.task_id,
    original_body: JSON.stringify(learnDetails)
  };

  // Must NEVER fall through to INFRA PR125 (#86), regardless of target role, missing/mismatched project_id, or body vs original_body
  assert.equal(messageRoute(learnRecord, INFRA, 125, { details: learnDetails }), null);
  assert.equal(messageRoute({
    ...learnRecord,
    project_id: 'Multiagent_Loop',
    target: { role: 'dot', id: 'main-controller' }
  }, INFRA, 125, { details: learnDetails }), null);
  assert.equal(messageRoute({
    ...learnRecord,
    project_id: undefined,
    target: { role: 'dot', id: 'main-controller' }
  }, INFRA, 125), null);
  assert.equal(messageRoute({
    schema_version: 1,
    kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' },
    project_id: 'Multiagent_Loop',
    task_id: 'DOT-LEARN-M02-1510-20261228-1510',
    body: JSON.stringify({
      ...learnDetails,
      task_id: 'DOT-LEARN-M02-1510-20261228-1510',
      task_token: 'DOT_LEARN_M02_1510_20261228_1510'
    })
  }, INFRA, 125), null);

  // Must route to original learning controller via CODEX_QUEUE_ORIGINAL_CONTROLLER
  const learnQueueRoute = agyOriginalControllerRoute(learnRecord, learnDetails);
  assert.equal(learnQueueRoute.route_kind, 'CODEX_QUEUE_ORIGINAL_CONTROLLER');
  assert.equal(learnQueueRoute.target_thread_id, learningThread);
  assert.equal(learnQueueRoute.project_id, 'super-automation-learning-tool');
  assert.equal(learnQueueRoute.conversation_id, null);
  assert.equal(learnQueueRoute.local_invocation_id, invId);
  assert.equal(learnQueueRoute.workspace_sha256, wsHash);

  // Module-prefixed M02 task_id is also accepted ONLY for learning project + learning controller
  const modDetails = {
    ...learnDetails,
    task_id: 'DOT-LEARN-M02-1510-20261228-1510',
    task_token: 'DOT_LEARN_M02_1510_20261228_1510'
  };
  assert.equal(agyOriginalControllerRoute({
    ...learnRecord,
    task_id: modDetails.task_id,
    original_body: JSON.stringify(modDetails)
  }, modDetails)?.target_thread_id, learningThread);

  // Unknown project, mismatched token, wrong controller, and bad status/no_retry fail closed
  assert.equal(agyOriginalControllerRoute({
    ...learnRecord,
    project_id: 'unregistered-project',
    original_body: JSON.stringify({ ...learnDetails, project_id: 'unregistered-project' })
  }), null);
  assert.equal(agyOriginalControllerRoute({
    ...learnRecord,
    original_body: JSON.stringify({ ...learnDetails, task_token: 'DOT_LEARN_9999_OTHER_TOKEN' })
  }), null);
  assert.equal(agyOriginalControllerRoute({
    ...learnRecord,
    target: { role: 'sub_controller', id: infraThread },
    original_body: JSON.stringify({ ...learnDetails, target_thread_id: infraThread })
  }), null);
  assert.equal(agyOriginalControllerRoute({
    ...learnRecord,
    original_body: JSON.stringify({ ...learnDetails, no_retry: false })
  }), null);

  // Sanitized 1435 infra runner-wake-failure
  const infraDetails = {
    schema_version: 1,
    event_type: 'runner-wake-failure',
    executor: 'agy-cli',
    task_id: 'DOT-INFRA-86-1435-BUILD-UNKNOWN-20261228-1435',
    task_token: 'DOT_INFRA_86_1435_BUILD_UNKNOWN_20261228_1435',
    project_id: 'Multiagent_Loop',
    phase: 'BuildComplete',
    conversation_id: '78fd4745-df10-4597-9ec6-b49e5490259d',
    local_invocation_id: invId,
    target_thread_id: infraThread,
    workspace_sha256: 'B'.repeat(64),
    send_state: 'UNKNOWN',
    receiver_status: 'AGY_CLI_UNKNOWN_NO_RETRY',
    no_retry: true
  };
  const infraRecord = {
    schema_version: 1,
    message_id: '14351435-1435-4435-8435-143514351435',
    kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'sub_controller', id: infraThread },
    project_id: 'Multiagent_Loop',
    task_id: infraDetails.task_id,
    original_body: JSON.stringify(infraDetails)
  };
  assert.equal(messageRoute(infraRecord, INFRA, 125, { details: infraDetails }), null);
  assert.equal(messageRoute(infraRecord, LEARNING, 136, { details: infraDetails }), null);
  assert.equal(agyOriginalControllerRoute(infraRecord, infraDetails)?.target_thread_id, infraThread);
  assert.equal(agyOriginalControllerRoute({
    ...infraRecord,
    target: { role: 'sub_controller', id: learningThread },
    original_body: JSON.stringify({ ...infraDetails, target_thread_id: learningThread })
  }), null);
});

test('queueAgyContinuation rejects contradictory wake_target without writing SEND_INTENT', () => {
  const { queueAgyContinuation } = require('../../src/dispatcher/message-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-agy-waketarget-'));
  try {
    const learningThread = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
    const infraThread = '01a2785c-625d-79a1-b728-68899efd09e7';
    const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
    const baseDetails = {
      schema_version: 1,
      event_type: 'runner-wake-failure',
      executor: 'agy-cli',
      task_id: 'DOT-LEARN-1510-M02-AGY-WAKE-20261228-1510',
      task_token: 'DOT_LEARN_1510_M02_AGY_WAKE_20261228_1510',
      project_id: 'super-automation-learning-tool',
      phase: 'PlanReady',
      conversation_id: null,
      local_invocation_id: invId,
      target_thread_id: learningThread,
      workspace_sha256: 'C'.repeat(64),
      send_state: 'UNKNOWN',
      receiver_status: 'AGY_CLI_UNKNOWN_NO_RETRY',
      no_retry: true
    };
    const badThreadEnv = {
      schema_version: 1,
      message_id: '22222222-3333-4444-8555-666666666661',
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: learningThread },
      project_id: 'super-automation-learning-tool',
      task_id: baseDetails.task_id,
      body: JSON.stringify({
        ...baseDetails,
        wake_target: {
          mismatch: false,
          select_or_click_wrong_thread: false,
          expected_thread_id: infraThread,
          conversation_id: null,
          local_invocation_id: invId
        }
      })
    };
    assert.equal(ingestEnvelope(badThreadEnv, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(queueAgyContinuation(badThreadEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      runQueue: () => { throw new Error('must not execute codex queue'); }
    }).code, 'AGY_CONTINUATION_IDENTITY_INVALID_NO_SEND');
    assert.equal(readMessage(badThreadEnv.message_id, { dataRoot: root }).record.delivery_state,
      'ACCEPTED_LOCAL_NOT_SENT');

    const mismatchFlagEnv = {
      ...badThreadEnv,
      message_id: '22222222-3333-4444-8555-666666666662',
      body: JSON.stringify({
        ...baseDetails,
        wake_target: {
          mismatch: true,
          select_or_click_wrong_thread: false,
          expected_thread_id: learningThread,
          conversation_id: null,
          local_invocation_id: invId
        }
      })
    };
    assert.equal(ingestEnvelope(mismatchFlagEnv, { dataRoot: root }).code, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(queueAgyContinuation(mismatchFlagEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      runQueue: () => { throw new Error('must not execute codex queue'); }
    }).code, 'AGY_CONTINUATION_IDENTITY_INVALID_NO_SEND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('legitimate infra AGY terminal and failure events route to authorized INFRA target while unknown or conflicting identities fail closed', () => {
  const { messageRoute, INFRA, LEARNING } = require('../../src/core/dispatcher-notification-route.js');
  const infraThread = '01a2785c-625d-79a1-b728-68899efd09e7';
  const dynamicBoundThread = '33333333-4444-4555-8666-777777778888';
  const learningThread = '01a2a25e-3161-7a01-8e1e-49986b27bed8';
  const convId = '78fd4745-df10-4597-9ec6-b49e5490259d';
  const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
  const wsHash = 'D'.repeat(64);

  const makeInfraDetails = (overrides = {}) => ({
    schema_version: 1,
    event_type: 'runner-phase-terminal',
    executor: 'agy-cli',
    task_id: 'DOT-INFRA-86-1546-HANDOFF-BOUND-20261228',
    task_token: 'DOT_INFRA_86_1546_HANDOFF_BOUND_20261228',
    project_id: 'Multiagent_Loop',
    phase: 'PlanReady',
    conversation_id: convId,
    local_invocation_id: invId,
    target_thread_id: infraThread,
    target_thread_source: 'REGISTERED_TASK_BINDING',
    workspace_sha256: wsHash,
    send_state: 'CONFIRMED',
    receiver_status: 'AGY_CLI_PLAN_READY_CONFIRMED',
    claim_id: null,
    no_retry: true,
    wake_target: {
      mismatch: false,
      select_or_click_wrong_thread: false,
      expected_thread_id: infraThread,
      conversation_id: convId,
      local_invocation_id: invId,
      wake_send_state: 'CONFIRMED'
    },
    ...overrides
  });

  const makeInfraRecord = (details, overrides = {}) => ({
    schema_version: 1,
    message_id: '86868686-1546-4546-8546-154615461546',
    kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' },
    project_id: 'Multiagent_Loop',
    task_id: details.task_id,
    original_body: JSON.stringify(details),
    ...overrides
  });

  // Positive: registered infra #86 PlanReady terminal event with registered infra controller
  const details86 = makeInfraDetails();
  const rec86 = makeInfraRecord(details86);
  const route86 = messageRoute(rec86, INFRA, 125, { details: details86 });
  assert.equal(route86.repo, INFRA);
  assert.equal(route86.issue, 86);
  assert.equal(route86.marker, 'DOT-INFRA-86-DISPATCHER-20261222');
  assert.equal(route86.title_marker, 'DOT-INFRA-86-DISPATCHER-20261222');
  assert.equal(route86.target_thread_id, infraThread);
  assert.equal(route86.project_id, 'Multiagent_Loop');
  assert.equal(route86.task_id, details86.task_id);
  assert.equal(route86.conversation_id, convId);
  assert.equal(route86.workspace_sha256, wsHash);
  assert.equal(messageRoute(rec86, LEARNING, 136, { details: details86 }), null);

  // A claimed source does not register an arbitrary controller.
  const boundDetails = makeInfraDetails({
    target_thread_id: dynamicBoundThread,
    target_thread_source: 'POOL_LEASE_CONTROLLER',
    phase: 'DirectAgent',
    receiver_status: 'AGY_CLI_DIRECT_AGENT_CONFIRMED',
    wake_target: {
      mismatch: false,
      select_or_click_wrong_thread: false,
      expected_thread_id: dynamicBoundThread,
      conversation_id: convId,
      local_invocation_id: invId,
      wake_send_state: 'CONFIRMED'
    }
  });
  assert.equal(messageRoute(makeInfraRecord(boundDetails), INFRA, 125, { details: boundDetails }), null);

  // Positive: registered infra #84 runner-wake-failure with null conversation_id
  const details84 = makeInfraDetails({
    event_type: 'runner-wake-failure',
    task_id: 'DOT-INFRA-84-CU-AGY-FAIL-20261228',
    task_token: 'DOT_INFRA_84_CU_AGY_FAIL_20261228',
    phase: 'BuildComplete',
    conversation_id: null,
    send_state: 'UNKNOWN',
    receiver_status: 'AGY_CLI_UNKNOWN_NO_RETRY',
    wake_target: {
      mismatch: false,
      select_or_click_wrong_thread: false,
      expected_thread_id: infraThread,
      conversation_id: null,
      local_invocation_id: invId,
      wake_send_state: 'UNKNOWN'
    }
  });
  const route84 = messageRoute(makeInfraRecord(details84), INFRA, 103, { details: details84 });
  assert.equal(route84.issue, 84);
  assert.equal(route84.marker, 'DOT-INFRA-84-CU-POLICY-20261222');
  assert.equal(route84.conversation_id, null);

  // Negative: prefix alone / unknown task, unknown controller without registered binding, learning controller,
  // wrong project, missing/contradictory terminal evidence must fail closed
  const negatives = [
    [makeInfraRecord(makeInfraDetails({ task_id: 'DOT-INFRA-999-UNREGISTERED-20261228',
      task_token: 'DOT_INFRA_999_UNREGISTERED_20261228' })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ task_id: 'DOT-INFRA-86', task_token: 'DOT_INFRA_86_SHORT' })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ target_thread_id: dynamicBoundThread, target_thread_source: null,
      wake_target: undefined })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ target_thread_id: dynamicBoundThread, target_thread_source: 'MANIFEST_OVERRIDE',
      wake_target: { mismatch: false, select_or_click_wrong_thread: false,
        expected_thread_id: dynamicBoundThread, conversation_id: convId, local_invocation_id: invId } })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ target_thread_id: learningThread,
      wake_target: { mismatch: false, select_or_click_wrong_thread: false,
        expected_thread_id: learningThread, conversation_id: convId, local_invocation_id: invId } })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ task_id: 'DOT-LEARN-1510-M02-AGY-WAKE-20261228',
      task_token: 'DOT_LEARN_1510_M02_AGY_WAKE_20261228' })), INFRA, 125],
    [makeInfraRecord(details86, { project_id: 'unregistered-project' }), INFRA, 125],
    [makeInfraRecord(details86, { body: JSON.stringify({ ...details86, project_id: 'super-automation-learning-tool' }) }), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ no_retry: false })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ conversation_id: null })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ receiver_status: 'AGY_CLI_BUILD_COMPLETE_CONFIRMED' })), INFRA, 125],
    [makeInfraRecord(makeInfraDetails({ wake_target: { mismatch: true, select_or_click_wrong_thread: false,
      expected_thread_id: infraThread, conversation_id: convId, local_invocation_id: invId } })), INFRA, 125],
    [makeInfraRecord(details86, { source: { role: 'runner', id: 'unregistered-runner' } }), INFRA, 125]
  ];
  for (const [rec, repo, num] of negatives) {
    assert.equal(messageRoute(rec, repo, num), null, JSON.stringify(rec.task_id));
  }
});

test('AGY Gemini controller continuation binds identity, enforces SEND_INTENT before CLI, rejects replay, and separates L0 from L3/processed', () => {
  const {
    ingestEnvelope: ingest,
    readMessage: readMsg,
    queueAgyContinuation: queueCodex,
    commitControllerHandover,
    commitControllerReturn,
    sendAgyControllerContinuation,
    recordAgyControllerContinuationReadback,
    recordAgyControllerContinuationProcessed
  } = require('../../src/dispatcher/message-store.js');
  const { main } = require('../../src/dispatcher/dispatcher-cli.js');
  const { buildHandoverRecord, legacyCodexIdentity, validateControllerIdentity } =
    require('../../src/core/controller-client-identity.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-agy-ctrl-cont-'));
  try {
    const codexThread = '01a2785c-625d-79a1-b728-68899efd09e7';
    const agySession = '78fd4745-df10-4597-9ec6-b49e5490259d';
    const origin = legacyCodexIdentity({
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      codexThreadId: codexThread
    }).normalized;
    const agyCtrl = validateControllerIdentity({
      logical_controller_id: 'ctrl:Multiagent_Loop:main',
      client_kind: 'agy-cli',
      session_id: agySession,
      role_mode: 'EXECUTION_CONTROL',
      model: 'gemini-helium-high'
    }, { requireExecutionControl: true }).normalized;

    // Legacy Codex digest compatibility: omitting controller_identity yields identical digest
    const legacyEnv = fixture(root, {
      message_id: '31100001-0000-4000-8000-000000000001',
      target: { role: 'sub_controller', id: codexThread }
    });
    const legacyIngest = ingest(legacyEnv, { dataRoot: root });
    assert.equal(legacyIngest.code, 'ACCEPTED_LOCAL_NOT_SENT');

    // AGY Claude execution control rejected at ingest
    const claudeRejected = ingest(fixture(root, {
      message_id: '31100001-0000-4000-8000-000000000002',
      target: { role: 'sub_controller', id: agySession },
      controller_identity: { ...agyCtrl, model: 'claude-opus-5-5-medium' },
      origin_controller: origin
    }), { dataRoot: root });
    assert.equal(claudeRejected.code, 'ENVELOPE_REJECTED');

    const nowIso = '2026-12-28T12:00:00.000Z';
    const agyEnv = {
      schema_version: 1,
      message_id: '31100001-0000-4000-8000-000000000003',
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: agySession },
      project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-86-311-AGY-CTRL-20261228',
      controller_identity: agyCtrl,
      origin_controller: origin,
      body: JSON.stringify({
        project_id: 'Multiagent_Loop',
        task_id: 'DOT-INFRA-86-311-AGY-CTRL-20261228',
        task_token: 'DOT_INFRA_86_311_AGY_CTRL_20261228',
        evidence_sha256: 'E'.repeat(64)
      })
    };
    const accepted = ingest(agyEnv, { dataRoot: root });
    assert.equal(accepted.code, 'ACCEPTED_LOCAL_NOT_SENT');

    // Missing committed control record rejects AGY continuation before SEND_INTENT
    assert.equal(sendAgyControllerContinuation(agyEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      now: () => nowIso,
      runAgyCli: () => { throw new Error('must not spawn without control record'); }
    }).code, 'AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND');
    assert.equal(readMsg(agyEnv.message_id, { dataRoot: root }).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');

    // Commit durable handover: reject forged allow flag and mismatched quota identity/evidence
    const handoverRec = buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 1,
      boundaryKind: 'QUOTA_SAFE_PAUSE',
      originController: origin,
      fromController: origin,
      toController: agyCtrl,
      inFlightChecks: { active_send_intent: false, active_build_intent: false, active_turn: false },
      receiverProof: {
        verified: true,
        source: 'AGY_PROBE',
        logical_controller_id: 'ctrl:Multiagent_Loop:main',
        client_kind: 'agy-cli',
        session_id: agySession,
        observed_at: nowIso,
        idle: true
      },
      quotaEvidenceRef: 'CODEX_8PCT_AGY_60PCT',
      reasonCode: 'CODEX_WEEKLY_THRESHOLD_REACHED',
      recordedAt: nowIso
    });
    const validHandoverObservations = [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: nowIso, remaining_pct: 8, exhausted: false },
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: nowIso, remaining_pct: 60, exhausted: false },
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: nowIso, remaining_pct: 90, exhausted: false }
    ];
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaEvaluation: { allow: true },
      now: () => nowIso
    }).code, 'CONTROLLER_QUOTA_AUTHORIZATION_REQUIRED_NO_SWITCH');
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: { action: 'EVALUATE_RETURN_TO_ORIGIN', observations: validHandoverObservations },
      now: () => nowIso
    }).code, 'QUOTA_INPUT_ACTION_MISMATCH_NO_SWITCH');
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: {
        targetController: { ...agyCtrl, session_id: '99999999-9999-4999-8999-999999999999' },
        observations: validHandoverObservations
      },
      now: () => nowIso
    }).code, 'QUOTA_INPUT_TARGET_MISMATCH_NO_SWITCH');
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: {
        receiverProof: { ...handoverRec.receiver_proof, source: 'OTHER_PROBE' },
        observations: validHandoverObservations
      },
      now: () => nowIso
    }).code, 'QUOTA_INPUT_RECEIVER_MISMATCH_NO_SWITCH');
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: {
        observations: [
          { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: '2026-12-28T10:00:00.000Z', remaining_pct: 8, exhausted: false },
          validHandoverObservations[1],
          validHandoverObservations[2]
        ]
      },
      now: () => nowIso
    }).code, 'CODEX_WEEKLY_QUOTA_UNKNOWN_OR_STALE_NO_SWITCH');

    // Caller policy cannot lower the fixed weekly reserve to authorize a switch.
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: {
        policy: { codex_weekly_reserve_pct: 99 },
        observations: [
          { ...validHandoverObservations[0], remaining_pct: 50 },
          ...validHandoverObservations.slice(1)
        ]
      },
      now: () => nowIso
    }).code, 'CODEX_WEEKLY_QUOTA_SUFFICIENT_NO_SWITCH');

    // Valid handover commits cleanly with genuine quotaInput
    assert.equal(commitControllerHandover(handoverRec, {
      dataRoot: root,
      quotaInput: {
        currentController: origin,
        originController: origin,
        targetController: agyCtrl,
        receiverProof: handoverRec.receiver_proof,
        observations: validHandoverObservations
      },
      now: () => nowIso
    }).ok, true);

    // Wrong owner session rejected before SEND_INTENT
    const wrongOwnerEnv = {
      ...agyEnv,
      message_id: '31100001-0000-4000-8000-000000000005',
      target: { role: 'sub_controller', id: '99999999-9999-4999-8999-999999999999' },
      controller_identity: { ...agyCtrl, session_id: '99999999-9999-4999-8999-999999999999' }
    };
    ingest(wrongOwnerEnv, { dataRoot: root });
    assert.equal(sendAgyControllerContinuation(wrongOwnerEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      now: () => nowIso,
      runAgyCli: () => { throw new Error('must not spawn for wrong owner'); }
    }).code, 'AGY_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND');
    assert.equal(readMsg(wrongOwnerEnv.message_id, { dataRoot: root }).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');

    // Replay with swapped session_id fails identity conflict
    assert.equal(ingest({
      ...agyEnv,
      controller_identity: { ...agyCtrl, session_id: '99999999-9999-4999-8999-999999999999' }
    }, { dataRoot: root }).code, 'MESSAGE_ID_CONFLICT_NO_RETRY');

    // Codex queue adapter refuses AGY controller_identity
    assert.equal(queueCodex(agyEnv.message_id, { dataRoot: root, offlineBlock: false }).code,
      'AGY_CONTINUATION_CLIENT_MISMATCH_NO_SEND');

    // Non-production root without stub refuses before SEND_INTENT
    assert.equal(sendAgyControllerContinuation(agyEnv.message_id, { dataRoot: root, offlineBlock: false }).code,
      'EXTERNAL_TRANSPORT_DISABLED_FOR_NONPRODUCTION_ROOT_NO_SEND');
    assert.equal(readMsg(agyEnv.message_id, { dataRoot: root }).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');

    // Verify SEND_INTENT is persisted before invoking CLI, and accepted does NOT mark received/processed
    let intentBeforeSpawn = false;
    let calls = 0;
    const sent = main(['agy-controller-continuation', agyEnv.message_id], {
      dataRoot: root,
      offlineBlock: false,
      now: () => nowIso,
      runAgyCli: (_exe, argv) => {
        calls++;
        const mid = readMsg(agyEnv.message_id, { dataRoot: root }).record;
        intentBeforeSpawn = mid.delivery_state === 'SEND_INTENT' &&
          mid.send_adapter === 'AGY_CLI_CONTROLLER_CONTINUATION';
        assert.ok(argv.includes('--conversation'));
        assert.ok(argv.includes(agySession));
        return {
          status: 0,
          stdout: [
            JSON.stringify({ type: 'init', conversation_id: agySession, model: 'gemini-helium-high' }),
            JSON.stringify({ type: 'result', conversation_id: agySession, status: 'success', is_error: false, response: 'OK' })
          ].join('\n'),
          stderr: ''
        };
      }
    });
    assert.equal(intentBeforeSpawn, true);
    assert.equal(sent.ok, true);
    assert.equal(sent.code, 'AGY_CONTINUATION_ACCEPTED_UNVERIFIED');
    assert.equal(sent.receipt_levels.L0_TOOL_ACCEPTED, true);
    assert.equal(sent.receipt_levels.L3_EXACT_READBACK, false);
    assert.equal(sent.recipient_received, false);
    assert.equal(sent.recipient_processed, false);
    assert.equal(calls, 1);

    // Duplicate send prohibited
    assert.equal(sendAgyControllerContinuation(agyEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      runAgyCli: () => { throw new Error('must not replay'); }
    }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');

    // Separate L3 readback & processed
    const stored = readMsg(agyEnv.message_id, { dataRoot: root }).record;
    assert.equal(recordAgyControllerContinuationProcessed(agyEnv.message_id, 'resp_1', 'resp_1',
      { dataRoot: root }).code, 'AGY_CONTINUATION_PROCESS_BINDING_MISMATCH_NO_WRITE');

    const rb = recordAgyControllerContinuationReadback(agyEnv.message_id, agySession, 'resp_1', 'evt-agy-1',
      stored.final_body_sha256, { dataRoot: root, now: () => nowIso });
    assert.equal(rb.ok, true);
    assert.equal(rb.recipient_received, true);
    assert.equal(rb.recipient_processed, false);
    assert.equal(rb.receipt_levels.L3_EXACT_READBACK, true);

    const proc = recordAgyControllerContinuationProcessed(agyEnv.message_id, 'resp_1', 'resp_1',
      { dataRoot: root, now: () => nowIso });
    assert.equal(proc.ok, true);
    assert.equal(proc.recipient_received, true);
    assert.equal(proc.recipient_processed, true);

    // Unknown AGY CLI outcome remains no-retry
    const unknownEnv = {
      ...agyEnv,
      message_id: '31100001-0000-4000-8000-000000000004'
    };
    ingest(unknownEnv, { dataRoot: root });
    const unk = sendAgyControllerContinuation(unknownEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      runAgyCli: () => ({ status: null, error: { code: 'ETIMEDOUT' }, stdout: '', stderr: '' })
    });
    assert.equal(unk.ok, false);
    assert.equal(unk.code, 'SEND_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(sendAgyControllerContinuation(unknownEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      runAgyCli: () => { throw new Error('must not retry unknown'); }
    }).code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');

    // Verified reset return: reject forged allow and mismatched handoverAt, then commit valid return
    const returnIso = '2026-12-28T12:10:00.000Z';
    const resetObsIso = '2026-12-28T12:08:00.000Z';
    const returnRec = buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 2,
      boundaryKind: 'RESET_VERIFIED_RETURN',
      originController: origin,
      fromController: agyCtrl,
      toController: origin,
      inFlightChecks: { active_send_intent: false, active_build_intent: false, active_turn: false },
      receiverProof: {
        verified: true,
        source: 'CODEX_PROBE',
        logical_controller_id: 'ctrl:Multiagent_Loop:main',
        client_kind: 'codex',
        session_id: codexThread,
        observed_at: returnIso,
        idle: true
      },
      quotaEvidenceRef: 'CODEX_RESET_95PCT',
      reasonCode: 'CODEX_WEEKLY_RESET_VERIFIED',
      resetVerified: true,
      recordedAt: returnIso
    });
    assert.equal(commitControllerReturn(returnRec, {
      dataRoot: root,
      quotaEvaluation: { allow: true },
      now: () => returnIso
    }).code, 'CONTROLLER_QUOTA_AUTHORIZATION_REQUIRED_NO_SWITCH');
    assert.equal(commitControllerReturn(returnRec, {
      dataRoot: root,
      quotaInput: {
        handoverAt: '2026-12-28T11:00:00.000Z',
        observations: [
          { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: resetObsIso, remaining_pct: 95, exhausted: false }
        ]
      },
      now: () => returnIso
    }).code, 'QUOTA_INPUT_HANDOVER_TIMESTAMP_MISMATCH_NO_SWITCH');
    assert.equal(commitControllerReturn(returnRec, {
      dataRoot: root,
      quotaInput: {
        observations: [
          { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: resetObsIso, remaining_pct: 95, exhausted: false }
        ]
      },
      now: () => returnIso
    }).ok, true);

    // After RETURN_COMMITTED, AGY continuation is rejected before SEND_INTENT
    const afterReturnEnv = {
      ...agyEnv,
      message_id: '31100001-0000-4000-8000-000000000006'
    };
    ingest(afterReturnEnv, { dataRoot: root });
    assert.equal(sendAgyControllerContinuation(afterReturnEnv.message_id, {
      dataRoot: root,
      offlineBlock: false,
      now: () => returnIso,
      runAgyCli: () => { throw new Error('must not spawn after return'); }
    }).code, 'AGY_CONTROLLER_NOT_ACTIVE_OWNER_NO_SEND');
    assert.equal(readMsg(afterReturnEnv.message_id, { dataRoot: root }).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const crypto = require('node:crypto');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
const SHADOW_SESSION = 'aaaa1111-2222-4333-8444-555566667777';
const SHADOW_TURN = 'bbbb1111-2222-4333-8444-555566667777';
const SHADOW_NOW = '2026-12-29T12:05:00.000Z';

function shadowRequest(overrides = {}) {
  const body = 'Restricted deputy request body for shadow store-only route.\nNo external send permitted.';
  const base = {
    schema_version: 1,
    task_id: 'DOT-INFRA-311-SHADOW-DISPATCH-20261229-1900',
    task_token: 'DOT_INFRA_311_SHADOW_DISPATCH_20261229_1900',
    plan_token: 'DOT_INFRA_311_SHADOW_PLAN_20261229_1900',
    request_id: 'DOT_SHADOW_REQ_20261229_0001',
    session_id: SHADOW_SESSION,
    body,
    body_sha256: sha256(body),
    observed_controller: {
      logical_controller_id: 'ctrl:Multiagent_Loop:origin',
      client_kind: 'codex',
      session_id: SHADOW_SESSION,
      controller_class: 'PROJECT_CONTROLLER',
      role_mode: 'EXECUTION_CONTROL'
    }
  };
  const merged = { ...base, ...overrides };
  if (overrides.body !== undefined && overrides.body_sha256 === undefined)
    merged.body_sha256 = sha256(overrides.body);
  merged.request_sha256 = sha256(JSON.stringify([
    merged.task_token, merged.task_id, merged.request_id, merged.session_id, merged.body_sha256,
    JSON.stringify(merged.observed_controller)
  ]));
  return merged;
}

function shadowAck(record) {
  const route = record.shadow_route;
  return {
    session_id: route.session_id,
    body_sha256: route.body_sha256,
    anchored_ack: route.anchored_ack,
    decision_sha256: route.decision_sha256,
    structured_decision: route.structured_decision,
    decision_line: route.anchored_ack,
    source_event_id: 'shadow-event-cli-1',
    turn_id: SHADOW_TURN
  };
}

function messageFiles(root) {
  const dir = path.join(root, 'dispatcher', 'messages');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

test('shadow deputy request and receipt bind exact identity/hash/ACK, stay store-only, and deduplicate replays', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-shadow-positive-'));
  try {
    const request = shadowRequest();
    const now = () => SHADOW_NOW;
    const accepted = ingestShadowDeputyRequest(request, { dataRoot: root, now });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.code, 'SHADOW_ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(accepted.no_auto_send, true);
    assert.equal(accepted.no_retry, true);
    assert.equal(accepted.recipient_received, false);
    assert.equal(accepted.recipient_processed, false);
    assert.equal(accepted.production_handover_committed, false);
    assert.match(accepted.message_id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    const stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.delivery_state, 'SHADOW_ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(stored.original_body_sha256, request.body_sha256);
    assert.deepEqual(stored.receipt_levels, { L0_TOOL_ACCEPTED: false, L1_NEW_TURN: false,
      L2_ANCHORED_ACK: false, L3_EXACT_READBACK: false });
    assert.equal(stored.shadow_route.anchored_ack,
      `{"body_sha256":"${request.body_sha256}","decision":"SHADOW_ACCEPTED_LOCAL_NOT_SENT","message_id":"${accepted.message_id}",` +
      `"no_auto_send":true,"no_retry":true,"production_handover_committed":false,"recipient_processed":false,` +
      `"recipient_received":false,"request_id":"${request.request_id}","session_id":"${SHADOW_SESSION}",` +
      `"task_id":"${request.task_id}","task_token":"${request.task_token}"}`);
    assert.equal(stored.final_body, request.body + '\n\nSHADOW_DECISION ' + stored.shadow_route.anchored_ack);
    assert.equal(stored.final_body_sha256, sha256(stored.final_body));
    assert.equal(stored.shadow_route.decision_sha256, sha256(stored.shadow_route.anchored_ack));
    assert.equal(stored.send_adapter, undefined);
    assert.equal(stored.send_intent_at, undefined);
    assert.equal(stored.native_transport, undefined);
    assert.equal(stored.shadow_route.production_handover_committed, false);

    const replay = ingestShadowDeputyRequest(request, { dataRoot: root, now });
    assert.equal(replay.code, 'SHADOW_REQUEST_ALREADY_ACCEPTED_NO_SEND');
    assert.equal(replay.message_id, accepted.message_id);

    const ack = shadowAck(stored);
    const receipt = recordShadowDeputyReceipt(accepted.message_id, ack, { dataRoot: root, now });
    assert.equal(receipt.ok, true);
    assert.equal(receipt.code, 'SHADOW_RECEIPT_CONFIRMED');
    assert.equal(receipt.recipient_received, true);
    assert.equal(receipt.recipient_processed, false);
    assert.equal(receipt.production_handover_committed, false);
    const afterReceipt = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(afterReceipt.delivery_state, 'SHADOW_RECEIPT_CONFIRMED');
    assert.equal(afterReceipt.receipt_levels.L0_TOOL_ACCEPTED, false);
    assert.equal(afterReceipt.receipt_levels.L1_NEW_TURN, false);
    assert.equal(afterReceipt.receipt_levels.L2_ANCHORED_ACK, true);
    assert.equal(afterReceipt.receipt_levels.L3_EXACT_READBACK, true);
    assert.equal(afterReceipt.recipient_received, true);
    assert.equal(afterReceipt.recipient_processed, false);
    assert.equal(afterReceipt.no_auto_send, true);
    assert.equal(afterReceipt.no_retry, true);
    assert.equal(afterReceipt.shadow_route.production_handover_committed, false);
    assert.equal(afterReceipt.recipient_receipts.length, 1);
    assert.equal(afterReceipt.recipient_receipts[0].source, 'SHADOW_DEPUTY_ACK');
    assert.equal(afterReceipt.recipient_receipts[0].confirmed_by, 'restricted_deputy');
    assert.equal(afterReceipt.recipient_receipts[0].confirmation_basis,
      'exact_body_hash_and_anchored_structured_decision_line');

    const receiptReplay = recordShadowDeputyReceipt(accepted.message_id, ack, { dataRoot: root, now });
    assert.equal(receiptReplay.code, 'SHADOW_RECEIPT_ALREADY_CONFIRMED');
    assert.equal(receiptReplay.receipt_id, receipt.receipt_id);
    assert.equal(readMessage(accepted.message_id, { dataRoot: root }).record.recipient_receipts.length, 1);

    assert.equal(fs.existsSync(path.join(root, 'dispatcher', 'controller-control')), false);
    assert.equal(fs.existsSync(path.join(root, 'dispatcher', 'handover-commits')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('shadow deputy request and receipt CLI commands use dataRoot without body, ACK, or hashes in argv', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-shadow-cli-'));
  try {
    const { main } = require('../../src/dispatcher/dispatcher-cli.js');
    const cliPath = path.resolve(__dirname, '../../src/dispatcher/dispatcher-cli.js');
    const run = (...args) => {
      const argv = [cliPath, ...args];
      const result = cp.spawnSync(process.execPath, argv, {
        encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: root }
      });
      return { ...result, argv, value: JSON.parse(result.stdout) };
    };
    const request = shadowRequest();
    const requestPath = path.join(root, 'shadow-request.json');
    fs.writeFileSync(requestPath, JSON.stringify(request), 'utf8');
    const accept = run('shadow-deputy-request', requestPath);
    assert.equal(accept.status, 0);
    assert.equal(accept.value.code, 'SHADOW_ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(accept.argv.includes(request.body), false);
    assert.equal(accept.argv.includes(request.body_sha256), false);
    const stored = readMessage(accept.value.message_id, { dataRoot: root }).record;
    const ack = shadowAck(stored);
    const ackPath = path.join(root, 'shadow-ack.json');
    fs.writeFileSync(ackPath, JSON.stringify(ack), 'utf8');
    const receipt = run('shadow-deputy-receipt', accept.value.message_id, ackPath);
    assert.equal(receipt.status, 0);
    assert.equal(receipt.value.code, 'SHADOW_RECEIPT_CONFIRMED');
    assert.equal(receipt.value.recipient_received, true);
    assert.equal(receipt.value.recipient_processed, false);
    assert.equal(receipt.argv.includes(ack.anchored_ack), false);
    assert.equal(receipt.argv.includes(ack.decision_sha256), false);

    assert.equal(main(['shadow-deputy-request', requestPath], { dataRoot: root }).code,
      'SHADOW_REQUEST_ALREADY_ACCEPTED_NO_SEND');
    assert.equal(main(['shadow-deputy-receipt', accept.value.message_id, ackPath], { dataRoot: root }).code,
      'SHADOW_RECEIPT_ALREADY_CONFIRMED');
    fs.writeFileSync(requestPath, '{not json', 'utf8');
    fs.writeFileSync(ackPath, '{not json', 'utf8');
    assert.equal(main(['shadow-deputy-request', requestPath], { dataRoot: root }).code, 'SHADOW_REQUEST_INPUT_INVALID');
    assert.equal(main(['shadow-deputy-receipt', accept.value.message_id, ackPath], { dataRoot: root }).code,
      'SHADOW_RECEIPT_INPUT_INVALID');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('shadow deputy API fails closed on identity, hash, ACK, state and replay conflicts without writing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-shadow-negative-'));
  try {
    const request = shadowRequest();
    const now = () => SHADOW_NOW;
    const badRequests = [
      ['task_id', { ...request, task_id: 'DOT-INFRA-311-OTHER-20261229-1900' }, 'SHADOW_TASK_ID_MISMATCH_NO_WRITE'],
      ['task_token', { ...request, task_token: 'DOT_INFRA_311_OTHER_20261229_1900' }, 'SHADOW_TASK_TOKEN_MISMATCH_NO_WRITE'],
      ['plan_token', { ...request, plan_token: 'DOT_INFRA_311_OTHER_PLAN' }, 'SHADOW_PLAN_TOKEN_MISMATCH_NO_WRITE'],
      ['request_id', { ...request, request_id: 'SHORT' }, 'SHADOW_REQUEST_ID_INVALID_NO_WRITE'],
      ['session_id', { ...request, session_id: 'not-a-uuid' }, 'SHADOW_SESSION_ID_INVALID_NO_WRITE'],
      ['body_sha256', { ...request, body_sha256: sha256('mutated body') }, 'SHADOW_BODY_SHA256_MISMATCH_NO_WRITE'],
      ['request_sha256', { ...request, request_sha256: sha256('mutated request') },
        'SHADOW_REQUEST_SHA256_MISMATCH_NO_WRITE'],
      ['mutated body', { ...request, body: request.body + ' MUTATED' }, 'SHADOW_BODY_SHA256_MISMATCH_NO_WRITE'],
      ['anonymous controller', { ...request, observed_controller: null },
        'SHADOW_CONTROLLER_IDENTITY_INVALID_NO_WRITE'],
      ['AGY Claude controller', { ...request, observed_controller: {
        logical_controller_id: 'ctrl:Multiagent_Loop:origin',
        client_kind: 'agy-cli', model: 'claude-sonnet-4.5',
        session_id: SHADOW_SESSION, role_mode: 'CONSULTATION_ONLY'
      } }, 'SHADOW_CONTROLLER_IDENTITY_INVALID_NO_WRITE'],
      ['controller session mismatch', { ...request, observed_controller: {
        ...request.observed_controller, session_id: SHADOW_TURN
      } }, 'SHADOW_CONTROLLER_IDENTITY_INVALID_NO_WRITE']
    ];
    for (const [label, bad, expected] of badRequests) {
      const res = ingestShadowDeputyRequest(bad, { dataRoot: root, now });
      assert.equal(res.ok, false, label);
      assert.equal(res.code, expected, label);
      assert.equal(res.no_send, true, label);
    }
    assert.deepEqual(messageFiles(root), []);

    const accepted = ingestShadowDeputyRequest(request, { dataRoot: root, now });
    const messageId = accepted.message_id;
    const stored = readMessage(messageId, { dataRoot: root }).record;
    const ack = shadowAck(stored);
    const receiptBefore = fs.readFileSync(path.join(root, 'dispatcher', 'messages', messageId + '.json'), 'utf8');

    // Duplicate request_id under a different session derives a different identity; no conflict write.
    const otherSession = shadowRequest({ session_id: SHADOW_TURN, observed_controller: {
      ...request.observed_controller, session_id: SHADOW_TURN
    } });
    assert.equal(ingestShadowDeputyRequest(otherSession, { dataRoot: root, now }).ok, true);
    const filesBeforeConflict = messageFiles(root).sort();

    // A different body under the same identity cannot be represented by a valid
    // request (body_sha256 would differ), so simulate an on-disk binding conflict
    // with the exact derived message id and check the existing record stays intact.
    const conflictPath = path.join(root, 'dispatcher', 'messages', messageId + '.json');
    const conflictStored = JSON.parse(fs.readFileSync(conflictPath, 'utf8'));
    conflictStored.shadow_route.plan_token = 'DOT_INFRA_311_TAMPERED_PLAN';
    fs.writeFileSync(conflictPath, JSON.stringify(conflictStored), 'utf8');
    assert.equal(ingestShadowDeputyRequest(request, { dataRoot: root, now }).code,
      'SHADOW_REQUEST_CONFLICT_NO_RETRY');
    assert.deepEqual(messageFiles(root).sort(), filesBeforeConflict);
    fs.writeFileSync(conflictPath, receiptBefore, 'utf8');

    const badAcks = [
      ['wrong session', { ...ack, session_id: SHADOW_TURN }],
      ['wrong body hash', { ...ack, body_sha256: sha256('other') }],
      ['wrong decision hash', { ...ack, decision_sha256: sha256('other') }]
    ];
    for (const [label, badAck] of badAcks) {
      const res = recordShadowDeputyReceipt(messageId, badAck, { dataRoot: root, now });
      assert.equal(res.ok, false, label);
      assert.match(res.code, /_NO_WRITE$/, label);
      assert.equal(res.no_retry, true, label);
    }
    const receiptLevelChecks = [
      ['wrong anchored ACK', { ...ack, anchored_ack: ack.anchored_ack + ' ' },
        'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE'],
      ['tampered structured decision', { ...ack, structured_decision: {
        ...ack.structured_decision, production_handover_committed: true
      } }, 'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE'],
      ['tampered decision_line', { ...ack, decision_line: '{}' },
        'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE'],
      ['wrong source event', { ...ack, source_event_id: 'bad/event id!' },
        'SHADOW_RECEIPT_ARGUMENT_INVALID_NO_WRITE'],
      ['wrong turn', { ...ack, turn_id: SHADOW_SESSION },
        'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE']
    ];
    for (const [label, badAck, expected] of receiptLevelChecks) {
      const res = recordShadowDeputyReceipt(messageId, badAck, { dataRoot: root, now });
      assert.equal(res.ok, false, label);
      assert.equal(res.code, expected, label);
      assert.equal(res.no_retry, true, label);
    }
    assert.equal(recordShadowDeputyReceipt('99999999-9999-4999-8999-999999999999', ack,
      { dataRoot: root, now }).code, 'MESSAGE_NOT_FOUND');
    const prodEnvelope = fixture(root, {
      message_id: '31100001-0000-4000-8000-000000000099',
      controller_identity: request.observed_controller
    });
    assert.equal(ingestEnvelope(prodEnvelope, { dataRoot: root, now }).code, 'ACCEPTED_LOCAL_NOT_SENT');
    const prodReceipt = recordShadowDeputyReceipt(prodEnvelope.message_id, ack, { dataRoot: root, now });
    assert.equal(prodReceipt.ok, false);
    assert.equal(prodReceipt.code, 'SHADOW_RECEIPT_BINDING_MISMATCH_NO_WRITE');
    assert.equal(fs.readFileSync(path.join(root, 'dispatcher', 'messages', messageId + '.json'), 'utf8'),
      receiptBefore);

    const confirmed = recordShadowDeputyReceipt(messageId, ack, { dataRoot: root, now });
    assert.equal(confirmed.code, 'SHADOW_RECEIPT_CONFIRMED');
    assert.equal(recordShadowDeputyReceipt(messageId, { ...ack, turn_id: SHADOW_TURN,
      source_event_id: 'shadow-event-cli-2' }, { dataRoot: root, now }).code,
    'SHADOW_RECEIPT_CONFLICT_NO_WRITE');
    assert.equal(readMessage(messageId, { dataRoot: root }).record.recipient_receipts.length, 1);
    assert.equal(fs.existsSync(path.join(root, 'dispatcher', 'controller-control')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('concurrent shadow requests publish once and preserve an existing receipt', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-shadow-race-'));
  try {
    const request = shadowRequest();
    const modulePath = require.resolve('../../src/dispatcher/message-store.js');
    const run = require('node:util').promisify(cp.execFile);
    const code = `const {ingestShadowDeputyRequest}=require(process.argv[1]);
      console.log(JSON.stringify(ingestShadowDeputyRequest(JSON.parse(process.argv[3]),
        {dataRoot:process.argv[2],now:()=>${JSON.stringify(SHADOW_NOW)}})));`;
    const results = await Promise.all(Array.from({ length: 8 }, async () => {
      const { stdout } = await run(process.execPath, ['-e', code, modulePath, root, JSON.stringify(request)]);
      return JSON.parse(stdout);
    }));
    assert.equal(results.filter(x => x.code === 'SHADOW_ACCEPTED_LOCAL_NOT_SENT').length, 1);
    assert.equal(results.filter(x => x.code === 'SHADOW_REQUEST_ALREADY_ACCEPTED_NO_SEND').length, 7);
    assert.equal(new Set(results.map(x => x.message_id)).size, 1);
    const id = results[0].message_id;
    const ack = shadowAck(readMessage(id, { dataRoot: root }).record);
    assert.equal(recordShadowDeputyReceipt(id, ack, { dataRoot: root }).code, 'SHADOW_RECEIPT_CONFIRMED');
    assert.equal(ingestShadowDeputyRequest(request, { dataRoot: root }).code, 'SHADOW_REQUEST_ALREADY_ACCEPTED_NO_SEND');
    assert.equal(readMessage(id, { dataRoot: root }).record.delivery_state, 'SHADOW_RECEIPT_CONFIRMED');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
