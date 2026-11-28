'use strict';
/**
 * roundtable-seats.test.js
 *
 * The seat identity acceptance criterion: seats are identified by their
 * CONVERSATION UUID, and the binding table carries NO positional field.
 *
 * The audit behind this: a tab's title gets rewritten by the agent's own
 * reply, and a positional index was an experimental addressing scheme.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const seatBinding = require('../../src/routing/roundtable/seat-binding.js');

const UUID_A = '11111111-2222-3333-4444-555555555555';
const UUID_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seats_test_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a seat is bound by its conversation UUID', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({
    dataRoot: root,
    meetingId: 'MTG1',
    seat: { seat_id: 'A', conversation_uuid: UUID_A, model: 'Claude Opus 5.5' }
  });
  const found = seatBinding.findByConversation({
    dataRoot: root,
    meetingId: 'MTG1',
    conversationUuid: UUID_A
  });
  assert.equal(found.seat_id, 'A');
  assert.equal(found.model, 'Claude Opus 5.5');
});

test('the binding table file carries no positional field', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({
    dataRoot: root,
    meetingId: 'MTG1',
    seat: { seat_id: 'A', conversation_uuid: UUID_A }
  });
  const raw = fs.readFileSync(seatBinding.bindingFile(root, 'MTG1'), 'utf8');
  for (const field of seatBinding.FORBIDDEN_FIELDS) {
    assert.ok(!raw.includes('"' + field + '"'), 'the table must not carry ' + field);
  }
});

test('a seat carrying a positional field is refused', () => {
  for (const field of seatBinding.FORBIDDEN_FIELDS) {
    assert.throws(
      () => seatBinding.normalizeSeat({ seat_id: 'A', conversation_uuid: UUID_A, [field]: 1 }),
      /SEAT_POSITIONAL_FIELD_FORBIDDEN/,
      field + ' is refused'
    );
  }
});

test('a binding table with a positional field fails validation', () => {
  const verdict = seatBinding.validateTable({
    meeting_id: 'MTG1',
    seats: { A: { seat_id: 'A', conversation_uuid: UUID_A, index: 0 } }
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.some((i) => /SEAT_POSITIONAL_FIELD_FORBIDDEN/.test(i)));
});

test('a seat without a conversation UUID is refused', () => {
  assert.throws(() => seatBinding.normalizeSeat({ seat_id: 'A' }), /SEAT_CONVERSATION_UUID_REQUIRED/);
});

test('a malformed conversation UUID is refused', () => {
  assert.throws(
    () => seatBinding.normalizeSeat({ seat_id: 'A', conversation_uuid: 'tab-1' }),
    /SEAT_CONVERSATION_UUID_MALFORMED/
  );
});

test('the table is sharded by meeting id', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({
    dataRoot: root,
    meetingId: 'MTG1',
    seat: { seat_id: 'A', conversation_uuid: UUID_A }
  });
  assert.notEqual(
    seatBinding.bindingFile(root, 'MTG1'),
    seatBinding.bindingFile(root, 'MTG2')
  );
});

test('a new meeting does not inherit the old meeting seats', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({
    dataRoot: root,
    meetingId: 'MTG1',
    seat: { seat_id: 'A', conversation_uuid: UUID_A }
  });
  const fresh = seatBinding.loadBinding(root, 'MTG2');
  assert.deepEqual(Object.keys(fresh.seats), []);
});

test('a seat id that does not match the key fails validation', (t) => {
  const root = makeRoot(t);
  seatBinding.bindSeat({
    dataRoot: root,
    meetingId: 'MTG1',
    seat: { seat_id: 'A', conversation_uuid: UUID_A }
  });
  const table = seatBinding.loadBinding(root, 'MTG1');
  table.seats.B = { seat_id: 'C', conversation_uuid: UUID_B };
  const verdict = seatBinding.validateTable(table);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.some((i) => /SEAT_ID_MISMATCH/.test(i)));
});

test('the conversation UUID pattern is the strong one', () => {
  assert.equal(seatBinding.isConversationUuid(UUID_A), true);
  assert.equal(seatBinding.isConversationUuid('not-a-uuid'), false);
  assert.equal(seatBinding.isConversationUuid(''), false);
});
