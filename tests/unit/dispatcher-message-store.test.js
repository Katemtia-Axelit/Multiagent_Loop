'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { ingestEnvelope, readMessage, beginNativeSend, recordNativeSendAccepted,
  recordNativeSendUnknown, recordNativeRecipientReadback } = require('../../src/dispatcher/message-store.js');
const { queueMarker } = require('../../src/dispatcher/message-store.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');
const { recordDotReadback } = require('../../src/dispatcher/recipient-receipt.js');
const { verifyPullRequestTarget, postIssueComment } = require('../../src/transport/github-issue-comment.js');
const { createStore } = require('../../src/transport/cu-screen-policy-store.js');

function fixture(root, overrides = {}) {
  return {
    schema_version: 1,
    message_id: '76e6811e-e8b0-4d33-91a9-cae1b3fd382d',
    kind: 'task_handoff',
    source: { role: 'dot', id: 'main-controller' },
    target: { role: 'sub_controller', id: 'learning-codex-thread' },
    project_id: 'learning-tool',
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
    const ready = beginNativeSend(accepted.message_id, { dataRoot: root });
    assert.equal(ready.code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(ready.target_thread_id, envelope.target.id);
    assert.equal(ready.final_body, readMessage(accepted.message_id, { dataRoot: root }).record.final_body);
    assert.ok(!JSON.stringify(ready).includes('PROCESS_ARGUMENTS'));
    let stored = readMessage(accepted.message_id, { dataRoot: root }).record;
    assert.equal(stored.delivery_state, 'NATIVE_SEND_INTENT');
    assert.equal(stored.no_retry, true);
    assert.equal(stored.recipient_received, false);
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
    assert.equal(stored.recipient_received, false);

    assert.equal(recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e',
      '0'.repeat(64), { dataRoot: root }).code,
    'NATIVE_RECIPIENT_BODY_MISMATCH_NO_WRITE');
    const readback = recordNativeRecipientReadback(accepted.message_id, envelope.target.id,
      '02a2a25e-3161-7a01-8e1e-49986b27bed8', 'msg_03a2a25e',
      stored.final_body_sha256, { dataRoot: root, now: () => '2026-12-23T10:00:00.000Z' });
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
    assert.equal(stored.recipient_receipts[0].source, 'CODEX_APP_READ_THREAD');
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

test('dispatcher CLI exposes the native intent and readback protocol without putting the message body in argv', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-native-cli-'));
  try {
    const envelope = fixture(root, {
      message_id: 'b9331945-b0e9-4da3-aaf9-9ea811e784ea',
      target: { role: 'sub_controller', id: '01a2a25e-3161-7a01-8e1e-49986b27bed8' },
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
    assert.equal(run('ingest', envelopePath).value.code, 'ACCEPTED_LOCAL_NOT_SENT');
    const ready = run('native-send-ready', envelope.message_id);
    assert.equal(ready.status, 0);
    assert.equal(ready.value.code, 'NATIVE_SEND_INTENT_PREPARED');
    assert.equal(ready.value.final_body, readMessage(envelope.message_id, { dataRoot: root }).record.final_body);
    assert.deepEqual(ready.argv, [cliPath, 'native-send-ready', envelope.message_id]);
    const senderTurn = '02a2a25e-3161-7a01-8e1e-49986b27bed8';
    const accepted = run('native-send-accepted', envelope.message_id, envelope.target.id, senderTurn);
    assert.equal(accepted.value.code, 'NATIVE_SEND_ACCEPTED_UNVERIFIED');
    const bodyHash = readMessage(envelope.message_id, { dataRoot: root }).record.final_body_sha256;
    const receipt = run('native-readback', envelope.message_id, envelope.target.id, senderTurn,
      'msg_native_cli_1', bodyHash);
    assert.equal(receipt.value.code, 'NATIVE_RECIPIENT_READBACK_CONFIRMED');
    assert.equal(receipt.value.recipient_received, true);
    assert.equal(receipt.value.recipient_processed, false);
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
    assert.equal(loaded.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(loaded.record.recipient_received, false);
    assert.equal(loaded.record.recipient_processed, false);
    assert.equal(loaded.record.no_auto_send, true);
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
    assert.equal(event.record.source.role, 'dispatcher');
    assert.equal(event.record.target.role, 'dot');
    assert.equal(event.record.delivery_state, 'GITHUB_COMMENT_CREATED_UNREAD');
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
    stdout: JSON.stringify({ state: 'closed', title: 'DOT-INFRA-86', base: { ref: 'master' } }) }) }).code,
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
    assert.equal(loaded.record.system_information, null);
    assert.equal(loaded.record.final_body, loaded.record.original_body);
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
