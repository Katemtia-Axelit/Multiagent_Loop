'use strict';
/**
 * roundtable-runner.js
 * ---------------------------------------------------------------------------
 * Routing layer: the roundtable orchestrator.
 *
 * The runner does NOT create a second dispatcher. Each seat's turn still
 * goes through the ordinary execution adapter chain and still produces a
 * Collection/Receipt. What the runner adds is the ROUND MECHANICS:
 *
 *   - the seat lifecycle (IDLE → THINKING → POSTED/LATE/TIMED_OUT/STOPPED)
 *   - the idempotency check (a seat that already posted in a round does
 *     NOT post again)
 *   - the FOREIGN check (a post from another meeting is never counted)
 *   - the convergence verdict (an unconverged roundtable says so)
 *
 * The runner is deliberately CONSERVATIVE about the one thing it cannot
 * verify: injecting into an existing conversation. That channel is
 * unverified on this machine (risk R9), so a seat that cannot be
 * injected into is recorded as such rather than silently skipped.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3 and §3.3.
 */

const signature = require('./signature.js');
const seatBinding = require('./seat-binding.js');
const topologyRoundtable = require('../topology-roundtable.js');
const externalWrites = require('./external-writes.js');

/**
 * Create a runner for a meeting.
 *
 * @param {object} params {dataRoot, meetingId, externalWrites: declaration}
 * @returns {object} the runner
 */
function createRunner(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const meetingId = p.meetingId;
  if (!dataRoot) throw new Error('ROUNDTABLE_DATA_ROOT_REQUIRED');
  if (!meetingId) throw new Error('ROUNDTABLE_MEETING_ID_REQUIRED');

  /** The seat states of this meeting. */
  const seats = new Map();

  /** The posts already seen, keyed by the idempotency signature. */
  const posted = new Map();

  /**
   * Bind a seat.
   *
   * @param {object} seat {seat_id, conversation_uuid, model, workspace}
   * @returns {object} the binding table
   */
  function bind(seat) {
    seatBinding.bindSeat({ dataRoot, meetingId, seat });
    seats.set(seat.seat_id, { state: 'IDLE', round: 0 });
    return seatBinding.loadBinding(dataRoot, meetingId);
  }

  /**
   * The current state of a seat.
   *
   * @param {string} seatId
   * @returns {object}
   */
  function seatState(seatId) {
    return seats.get(seatId) || { state: 'IDLE', round: 0 };
  }

  /**
   * The signature a seat's post in a round would carry.
   *
   * @param {object} params {seatId, round}
   * @returns {string}
   */
  function keyFor(params) {
    return signature.buildSignature({
      meeting_id: meetingId,
      seat_id: params.seatId,
      round: params.round
    });
  }

  /**
   * Has this seat already posted in this round?
   *
   * @param {object} params {seatId, round}
   * @returns {{already_posted:boolean, signature:string}}
   */
  function checkDuplicate(params) {
    const key = keyFor(params);
    return { already_posted: posted.has(key), signature: key };
  }

  /**
   * Record a post.
   *
   * @param {object} params {seatId, round, signatureText, externalId}
   * @returns {object} the classification
   */
  function recordPost(params) {
    const text = params.signatureText || keyFor(params);
    const classification = seatBinding.classifyPost({
      signatureText: text,
      meetingId,
      round: params.round,
      windowClosed: params.windowClosed === true
    });

    if (classification.classification === 'FOREIGN') {
      // A post that does not belong to this meeting never becomes state.
      return { classification: 'FOREIGN', reason: classification.reason, state: seatState(params.seatId) };
    }

    const key = keyFor(params);
    if (posted.has(key)) {
      // The idempotency key already exists: the post is NOT resent.
      return {
        classification: 'ALREADY_POSTED',
        reason: 'IDEMPOTENCY_KEY_EXISTS',
        existing_id: posted.get(key),
        state: seatState(params.seatId)
      };
    }
    posted.set(key, params.externalId || null);

    const transition = topologyRoundtable.seatTransition(
      seatState(params.seatId).state,
      classification.classification === 'LATE' ? 'LATE' : 'POSTED'
    );
    if (!transition.allowed) {
      return { classification: 'REJECTED', reason: transition.reason, state: seatState(params.seatId) };
    }
    const next = { state: classification.classification === 'LATE' ? 'LATE' : 'POSTED', round: params.round };
    seats.set(params.seatId, next);
    return { classification: classification.classification, reason: classification.reason, state: next };
  }

  /**
   * Record a seat that did not speak in the window.
   *
   * A TIMED_OUT seat is NOT a failure and is NOT retried on the same seat:
   * the idempotency key for that round already exists.
   *
   * @param {object} params {seatId, round}
   * @returns {object}
   */
  function recordTimeout(params) {
    const transition = topologyRoundtable.seatTransition(seatState(params.seatId).state, 'TIMED_OUT');
    if (!transition.allowed) {
      return { classification: 'REJECTED', reason: transition.reason, state: seatState(params.seatId) };
    }
    const next = { state: 'TIMED_OUT', round: params.round };
    seats.set(params.seatId, next);
    posted.set(keyFor(params), null);
    return { classification: 'TIMED_OUT', reason: 'NO_POST_IN_WINDOW', state: next };
  }

  /**
   * Record a seat whose agent has stopped generating.
   *
   * @param {object} params {seatId, round}
   * @returns {object}
   */
  function recordStopped(params) {
    const transition = topologyRoundtable.seatTransition(seatState(params.seatId).state, 'STOPPED');
    if (!transition.allowed) {
      return { classification: 'REJECTED', reason: transition.reason, state: seatState(params.seatId) };
    }
    const next = { state: 'STOPPED', round: params.round };
    seats.set(params.seatId, next);
    return { classification: 'STOPPED', reason: 'AGENT_STOPPED', state: next };
  }

  /**
   * May this round write to an external surface?
   *
   * @param {object} params {seatId, round}
   * @returns {{allowed:boolean, reason:string}}
   */
  function checkExternalWrite(params) {
    return externalWrites.checkWrite({
      declaration: p.externalWrites || null,
      meetingId,
      seatId: params.seatId,
      round: params.round
    });
  }

  /**
   * The convergence verdict of the meeting so far.
   *
   * @param {object} params {expectedRounds}
   * @returns {object}
   */
  function verdict(params) {
    const expected = params && Number.isInteger(params.expectedRounds) ? params.expectedRounds : 1;
    const states = Array.from(seats.entries()).map(([seatId, state]) => ({ seat_id: seatId, ...state }));
    const postedCount = states.filter((s) => s.state === 'POSTED' || s.state === 'LATE').length;
    const blockers = states.filter((s) => s.state === 'STOPPED' || s.state === 'TIMED_OUT');
    const converged = blockers.length === 0 && postedCount === seats.size && seats.size > 0;
    return {
      converged,
      reason: converged
        ? 'ALL_SEATS_POSTED'
        : (blockers.length ? 'SEAT_BLOCKED' : 'ROUND_LIMIT_REACHED'),
      posted_count: postedCount,
      seat_count: seats.size,
      states,
      // An unconverged roundtable is reported as unconverged. It is never
      // dressed up as consensus.
      conclusion: converged ? 'CONSENSUS' : 'UNCONVERGED',
      expected_rounds: expected
    };
  }

  return {
    meetingId,
    dataRoot,
    bind,
    seatState,
    keyFor,
    checkDuplicate,
    recordPost,
    recordTimeout,
    recordStopped,
    checkExternalWrite,
    verdict
  };
}

module.exports = {
  createRunner
};
