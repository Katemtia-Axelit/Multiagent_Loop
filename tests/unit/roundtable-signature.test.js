'use strict';
/**
 * roundtable-signature.test.js
 *
 * The signature consistency acceptance criterion: the SAME
 * `(meeting_id, seat_id, round)` produces the SAME string at the publish
 * end and at the find end.
 *
 * The historical defect was three different formats, two of them missing
 * the meeting id. A comment without a meeting id is FOREIGN and must
 * never be counted as a late reply or a duplicate.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const signature = require('../../src/routing/roundtable/signature.js');
const roundtableRunner = require('../../src/routing/roundtable/roundtable-runner.js');
const externalWrites = require('../../src/routing/roundtable/external-writes.js');

const UUID_A = '11111111-2222-3333-4444-555555555555';
const UUID_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const tempRoots = [];
test.after(() => {
  for (const dir of tempRoots) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runner(overrides) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sig-'));
  tempRoots.push(dataRoot);
  return roundtableRunner.createRunner(Object.assign({
    dataRoot,
    meetingId: 'MTG1'
  }, overrides || {}));
}

test('the publish end and the find end produce the same string', () => {
  const published = signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 });
  const found = signature.parseSignature(published);
  assert.equal(found.ok, true);
  assert.equal(found.meeting_id, 'MTG1');
  assert.equal(found.seat_id, 'A');
  assert.equal(found.round, 1);
});

test('the runner key and the signature function agree', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  assert.equal(
    r.keyFor({ seatId: 'A', round: 1 }),
    signature.buildSignature({ meeting_id: 'MTG1', seat_id: 'A', round: 1 })
  );
});

test('a historical comment without a meeting id is FOREIGN', () => {
  const parsed = signature.parseSignature('rt:v2 seat:A round:1');
  assert.equal(parsed.ok, false);
  assert.equal(parsed.reason, 'FOREIGN');
});

test('a historical comment is never counted as a duplicate', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const result = r.recordPost({
    seatId: 'A',
    round: 1,
    signatureText: 'rt:v2 seat:A round:1'
  });
  assert.equal(result.classification, 'FOREIGN');
  assert.equal(r.seatState('A').state, 'IDLE');
});

test('a post from another meeting is FOREIGN', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const result = r.recordPost({
    seatId: 'A',
    round: 1,
    signatureText: 'rt:v2 meeting:OTHER seat:A round:1'
  });
  assert.equal(result.classification, 'FOREIGN');
});

test('the same seat does not post twice in a round', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const first = r.recordPost({ seatId: 'A', round: 1, externalId: 'comment-1' });
  assert.equal(first.classification, 'POSTED');
  assert.equal(r.checkDuplicate({ seatId: 'A', round: 1 }).already_posted, true);

  const second = r.recordPost({ seatId: 'A', round: 1, externalId: 'comment-2' });
  assert.equal(second.classification, 'ALREADY_POSTED');
  assert.equal(second.existing_id, 'comment-1');
});

test('a post after the window is LATE, not FOREIGN', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const result = r.recordPost({ seatId: 'A', round: 1, windowClosed: true });
  assert.equal(result.classification, 'LATE');
});

test('a seat that never spoke is TIMED_OUT, not a failure', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const result = r.recordTimeout({ seatId: 'A', round: 1 });
  assert.equal(result.classification, 'TIMED_OUT');
  assert.equal(result.reason, 'NO_POST_IN_WINDOW');
});

test('a timed-out seat is not retried on the same seat', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  r.recordTimeout({ seatId: 'A', round: 1 });
  // The idempotency key now exists, so a retry in the same round is a
  // duplicate rather than a new post.
  assert.equal(r.checkDuplicate({ seatId: 'A', round: 1 }).already_posted, true);
});

test('a stopped agent is recorded as STOPPED', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const result = r.recordStopped({ seatId: 'A', round: 1 });
  assert.equal(result.classification, 'STOPPED');
});

test('an unconverged meeting says UNCONVERGED, not CONSENSUS', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  r.bind({ seat_id: 'B', conversation_uuid: UUID_B });
  r.recordPost({ seatId: 'A', round: 1 });
  const verdict = r.verdict({ expectedRounds: 1 });
  assert.equal(verdict.converged, false);
  assert.equal(verdict.conclusion, 'UNCONVERGED');
});

test('a meeting where every seat posted converges', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  r.bind({ seat_id: 'B', conversation_uuid: UUID_B });
  r.recordPost({ seatId: 'A', round: 1 });
  r.recordPost({ seatId: 'B', round: 1 });
  const verdict = r.verdict({ expectedRounds: 1 });
  assert.equal(verdict.converged, true);
  assert.equal(verdict.conclusion, 'CONSENSUS');
});

test('a stopped seat blocks convergence', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  r.bind({ seat_id: 'B', conversation_uuid: UUID_B });
  r.recordPost({ seatId: 'A', round: 1 });
  r.recordStopped({ seatId: 'B', round: 1 });
  const verdict = r.verdict({ expectedRounds: 1 });
  assert.equal(verdict.converged, false);
  assert.equal(verdict.reason, 'SEAT_BLOCKED');
});

// --- external writes -------------------------------------------------------

test('an external write without a declaration is refused', () => {
  const r = runner();
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const verdict = r.checkExternalWrite({ seatId: 'A', round: 1 });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.reason, 'EXTERNAL_WRITE_DECLARATION_MISSING');
});

test('an external write with allow=false is refused', () => {
  const declaration = externalWrites.buildDeclaration({
    surface: 'github_comment',
    target: 'owner/repo#1',
    meetingId: 'MTG1',
    allow: false
  });
  const r = runner({ externalWrites: declaration });
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const verdict = r.checkExternalWrite({ seatId: 'A', round: 1 });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.reason, 'EXTERNAL_WRITE_NOT_ALLOWED');
});

test('an external write for another meeting is refused', () => {
  const declaration = externalWrites.buildDeclaration({
    surface: 'github_comment',
    target: 'owner/repo#1',
    meetingId: 'OTHER',
    allow: true
  });
  const r = runner({ externalWrites: declaration });
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const verdict = r.checkExternalWrite({ seatId: 'A', round: 1 });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.reason, 'EXTERNAL_WRITE_MEETING_MISMATCH');
});

test('a declared external write for this meeting is allowed', () => {
  const declaration = externalWrites.buildDeclaration({
    surface: 'github_comment',
    target: 'owner/repo#1',
    meetingId: 'MTG1',
    allow: true
  });
  const r = runner({ externalWrites: declaration });
  r.bind({ seat_id: 'A', conversation_uuid: UUID_A });
  const verdict = r.checkExternalWrite({ seatId: 'A', round: 1 });
  assert.equal(verdict.allowed, true);
});

test('an unknown external surface is refused', () => {
  const verdict = externalWrites.validateDeclaration({
    surface: 'twitter',
    target: 'x',
    meeting_id: 'MTG1',
    allow: true
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.includes('EXTERNAL_WRITE_SURFACE_UNKNOWN'));
});
