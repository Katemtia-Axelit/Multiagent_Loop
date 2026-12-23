'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ingestEnvelope, readMessage } = require('../../src/dispatcher/message-store.js');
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
