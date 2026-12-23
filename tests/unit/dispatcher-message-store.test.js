'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
const { queueMarker } = require('../../src/dispatcher/message-store.js');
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
