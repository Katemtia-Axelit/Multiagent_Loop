'use strict';
/**
 * signature.js
 * ---------------------------------------------------------------------------
 * Routing layer: the SINGLE SOURCE OF TRUTH for roundtable idempotency
 * signatures.
 *
 * The defect this fixes is real and was confirmed in the D-diff audit:
 * three different signature formats existed across `rt_speak.ps1`,
 * `rt_v2.ps1` and `roundtable_run.ps1`, and two of them were missing the
 * `meeting_id`. A comment without a meeting id could therefore be matched
 * against the wrong meeting, and a late reply could be counted as a
 * duplicate - or as a fresh post.
 *
 * The format is fixed:
 *
 *     rt:v2 meeting:<meeting_id> seat:<seat_id> round:<n>
 *
 * The publisher and the finder call the SAME function. There is no second
 * implementation to drift.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

/** The signature version. */
const SIGNATURE_VERSION = 'rt:v2';

/** The signature pattern. A signature MUST carry a meeting id. */
const SIGNATURE_RE = /^rt:v2 meeting:([A-Za-z0-9_-]+) seat:([A-Za-z0-9_-]+) round:(\d+)$/;

/**
 * Build a roundtable signature.
 *
 * @param {object} parts {meeting_id, seat_id, round}
 * @returns {string}
 * @throws {Error} when a part is missing
 */
function buildSignature(parts) {
  const p = parts || {};
  if (!p.meeting_id || !String(p.meeting_id).trim()) {
    throw new Error('SIGNATURE_MEETING_ID_REQUIRED');
  }
  if (!p.seat_id || !String(p.seat_id).trim()) {
    throw new Error('SIGNATURE_SEAT_ID_REQUIRED');
  }
  const round = Number.isInteger(p.round) ? p.round : null;
  if (round === null || round < 1) {
    throw new Error('SIGNATURE_ROUND_INVALID');
  }
  return SIGNATURE_VERSION + ' meeting:' + p.meeting_id + ' seat:' + p.seat_id + ' round:' + round;
}

/**
 * Parse a signature.
 *
 * @param {string} signature
 * @returns {{ok:boolean, meeting_id:string|null, seat_id:string|null,
 *            round:number|null, reason:string}}
 */
function parseSignature(signature) {
  const text = String(signature || '').trim();
  const match = SIGNATURE_RE.exec(text);
  if (!match) {
    // A signature without a meeting id is FOREIGN: it belongs to no
    // meeting we can identify, and must never count as a late reply or a
    // duplicate.
    return {
      ok: false,
      meeting_id: null,
      seat_id: null,
      round: null,
      reason: hasMeetingId(text) ? 'SIGNATURE_MALFORMED' : 'FOREIGN'
    };
  }
  return {
    ok: true,
    meeting_id: match[1],
    seat_id: match[2],
    round: Number(match[3]),
    reason: 'SIGNATURE_PARSED'
  };
}

/**
 * Does the text carry a meeting id at all?
 * @param {string} text
 * @returns {boolean}
 */
function hasMeetingId(text) {
  return /meeting:/.test(String(text || ''));
}

/**
 * Does a signature belong to this meeting?
 *
 * @param {string} signature
 * @param {string} meetingId
 * @returns {{foreign:boolean, reason:string, parsed:object}}
 */
function isForeign(signature, meetingId) {
  const parsed = parseSignature(signature);
  if (!parsed.ok) return { foreign: true, reason: parsed.reason, parsed };
  if (parsed.meeting_id !== meetingId) {
    return { foreign: true, reason: 'MEETING_ID_MISMATCH', parsed };
  }
  return { foreign: false, reason: 'SAME_MEETING', parsed };
}

/**
 * The idempotency key for a roundtable post.
 *
 * The key is the signature itself: the same `(meeting, seat, round)` always
 * produces the same key, so a repost is detectable without any state.
 *
 * @param {object} parts {meeting_id, seat_id, round}
 * @returns {string}
 */
function idempotencyKey(parts) {
  return buildSignature(parts);
}

module.exports = {
  SIGNATURE_VERSION,
  SIGNATURE_RE,
  buildSignature,
  parseSignature,
  isForeign,
  idempotencyKey,
  hasMeetingId
};
