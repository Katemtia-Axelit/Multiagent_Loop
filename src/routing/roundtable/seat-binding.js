'use strict';
/**
 * seat-binding.js
 * ---------------------------------------------------------------------------
 * Routing layer: the meeting → seat binding table.
 *
 * A seat is identified by its CONVERSATION UUID, never by a position
 * index. The audit behind this is `ROUNDTABLE_MULTIVENDOR_HISTORY_20261126.md`:
 * a tab's title gets rewritten by the agent's own reply, and a positional
 * index was an experimental addressing scheme.
 *
 * The binding table is sharded by `meeting_id`. A new meeting therefore
 * does not inherit the old meeting's seat indexes - which was the second
 * half of the `rt_seats.json` `start_index` accumulation defect.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const signature = require('./signature.js');

/** The conversation UUID pattern, as used elsewhere in the codebase. */
const CONVERSATION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fields that must NEVER appear in a seat record.
 *
 * A positional index is exactly the thing this table exists to eliminate,
 * so it is forbidden by name rather than merely unused.
 */
const FORBIDDEN_FIELDS = ['index', 'start_index', 'position', 'ordinal', 'tab_index', 'seq'];

/**
 * Is this a legal conversation UUID?
 * @param {string} value
 * @returns {boolean}
 */
function isConversationUuid(value) {
  return CONVERSATION_UUID_RE.test(String(value || '').trim());
}

/**
 * Normalize a seat record.
 *
 * @param {object} seat {seat_id, conversation_uuid, model, workspace}
 * @returns {object}
 * @throws {Error} when the seat id or the conversation UUID is missing
 */
function normalizeSeat(seat) {
  const s = seat || {};
  if (!s.seat_id || !String(s.seat_id).trim()) throw new Error('SEAT_ID_REQUIRED');
  if (!s.conversation_uuid || !String(s.conversation_uuid).trim()) {
    throw new Error('SEAT_CONVERSATION_UUID_REQUIRED');
  }
  if (!isConversationUuid(s.conversation_uuid)) {
    throw new Error('SEAT_CONVERSATION_UUID_MALFORMED');
  }
  const record = {
    seat_id: String(s.seat_id),
    conversation_uuid: String(s.conversation_uuid).trim(),
    model: s.model || null,
    workspace: s.workspace || null,
    bound_at: s.bound_at || new Date().toISOString()
  };
  // The check runs against the SOURCE record: a positional index must not
  // even be accepted, let alone stored.
  for (const field of FORBIDDEN_FIELDS) {
    if (s[field] !== undefined) throw new Error('SEAT_POSITIONAL_FIELD_FORBIDDEN:' + field);
  }
  return record;
}

/**
 * Validate a whole binding table.
 *
 * @param {object} table {meeting_id, seats: {seat_id: record}}
 * @returns {{ok:boolean, issues:string[]}}
 */
function validateTable(table) {
  const issues = [];
  if (!table || typeof table !== 'object') return { ok: false, issues: ['BINDING_TABLE_INVALID'] };
  if (!table.meeting_id) issues.push('BINDING_MEETING_ID_REQUIRED');
  const seats = table.seats || {};
  for (const [seatId, record] of Object.entries(seats)) {
    if (!record || typeof record !== 'object') { issues.push('SEAT_RECORD_INVALID'); continue; }
    if (record.seat_id !== seatId) issues.push('SEAT_ID_MISMATCH:' + seatId);
    if (!isConversationUuid(record.conversation_uuid)) issues.push('SEAT_CONVERSATION_UUID_INVALID:' + seatId);
    for (const field of FORBIDDEN_FIELDS) {
      if (record[field] !== undefined) issues.push('SEAT_POSITIONAL_FIELD_FORBIDDEN:' + seatId + '.' + field);
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * The binding table file for a meeting.
 * @param {string} dataRoot
 * @param {string} meetingId
 * @returns {string}
 */
function bindingFile(dataRoot, meetingId) {
  return path.join(dataRoot, 'roundtable', 'bindings', String(meetingId).replace(/[^A-Za-z0-9_-]/g, '') + '.json');
}

/**
 * Load a meeting's binding table.
 *
 * @param {string} dataRoot
 * @param {string} meetingId
 * @returns {{meeting_id:string, seats:object}}
 */
function loadBinding(dataRoot, meetingId) {
  const file = bindingFile(dataRoot, meetingId);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      meeting_id: parsed.meeting_id || meetingId,
      seats: parsed.seats || {}
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { meeting_id: meetingId, seats: {} };
    throw error;
  }
}

/**
 * Bind a seat.
 *
 * @param {object} params {dataRoot, meetingId, seat}
 * @returns {object} the stored binding table
 */
function bindSeat(params) {
  const p = params || {};
  if (!p.meetingId) throw new Error('BINDING_MEETING_ID_REQUIRED');
  const record = normalizeSeat(p.seat);
  const table = loadBinding(p.dataRoot, p.meetingId);
  table.meeting_id = p.meetingId;
  table.seats = table.seats || {};
  table.seats[record.seat_id] = record;
  saveBinding(p.dataRoot, p.meetingId, table);
  return table;
}

/**
 * Look a seat up by its conversation UUID.
 *
 * @param {object} params {dataRoot, meetingId, conversationUuid}
 * @returns {object|null} the seat record
 */
function findByConversation(params) {
  const p = params || {};
  const table = loadBinding(p.dataRoot, p.meetingId);
  for (const record of Object.values(table.seats)) {
    if (String(record.conversation_uuid).toLowerCase() === String(p.conversationUuid || '').toLowerCase()) {
      return record;
    }
  }
  return null;
}

/**
 * The idempotency signature for a seat's post in a round.
 *
 * @param {object} params {dataRoot, meetingId, seatId, round}
 * @returns {string}
 */
function signatureFor(params) {
  const p = params || {};
  const table = loadBinding(p.dataRoot, p.meetingId);
  const seat = table.seats ? table.seats[p.seatId] : null;
  if (!seat) throw new Error('SEAT_NOT_BOUND:' + p.seatId);
  return signature.buildSignature({
    meeting_id: p.meetingId,
    seat_id: seat.seat_id,
    round: p.round
  });
}

/**
 * Classify a posted comment against a meeting.
 *
 * @param {object} params {signatureText, meetingId, round, windowClosed}
 * @returns {{classification:string, reason:string}}
 */
function classifyPost(params) {
  const p = params || {};
  const verdict = signature.isForeign(p.signatureText, p.meetingId);
  if (verdict.foreign) {
    return { classification: 'FOREIGN', reason: verdict.reason };
  }
  if (Number.isInteger(p.round) && verdict.parsed.round !== p.round) {
    return { classification: 'FOREIGN', reason: 'ROUND_MISMATCH' };
  }
  if (p.windowClosed) {
    return { classification: 'LATE', reason: 'POSTED_AFTER_WINDOW' };
  }
  return { classification: 'POSTED', reason: 'POSTED_IN_WINDOW' };
}

/** Save a binding table. */
function saveBinding(dataRoot, meetingId, table) {
  const file = bindingFile(dataRoot, meetingId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(table, null, 2) + '\n');
}

module.exports = {
  CONVERSATION_UUID_RE,
  FORBIDDEN_FIELDS,
  isConversationUuid,
  normalizeSeat,
  validateTable,
  bindingFile,
  loadBinding,
  bindSeat,
  findByConversation,
  signatureFor,
  classifyPost
};
