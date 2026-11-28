'use strict';
/**
 * topology-roundtable.js
 * ---------------------------------------------------------------------------
 * Routing layer: the roundtable topology.
 *
 * N seats × R rounds, with N ≤ 5 and R ≤ 3. The round is an INFORMATION
 * dependency, not a completion dependency: seat A's round 2 needs to
 * READ what the other seats said in round 1, but nobody waits for a
 * "complete" round before anyone speaks.
 *
 * The roundtable does NOT create a second dispatcher. Every seat still
 * goes through the ordinary execution adapter chain and still produces a
 * Collection/Receipt.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

const routingDecision = require('../core/routing-decision.js');
const signature = require('./roundtable/signature.js');

/** The maximum seats. */
const MAX_SEATS = routingDecision.MAX_SEATS;

/** The maximum rounds. */
const MAX_ROUNDS = routingDecision.MAX_ROUNDS;

/** The seat lifecycle states. */
const SEAT_STATES = ['IDLE', 'THINKING', 'POSTED', 'LATE', 'TIMED_OUT', 'STOPPED'];

/**
 * The roundtable topology.
 */
const roundtable = {
  kind: 'roundtable',

  /**
   * Plan the rounds.
   *
   * @param {object} capsule
   * @param {Array<object>} seats
   * @returns {{phases:Array<object>}}
   */
  plan(capsule, seats) {
    const seatList = Array.isArray(seats) ? seats.slice(0, MAX_SEATS) : [];
    const rounds = Math.min(MAX_ROUNDS, Number.isInteger(capsule && capsule.rounds) ? capsule.rounds : MAX_ROUNDS);
    const phases = [];
    for (let round = 1; round <= rounds; round++) {
      for (const seat of seatList) {
        phases.push({
          id: 'round-' + round + '/' + seat.seat_id,
          kind: 'seat',
          seat_id: seat.seat_id,
          round,
          seats: [seat.seat_id],
          // The previous round is an INFORMATION dependency: read it, do
          // not wait for it to be "done".
          depends_on: round === 1 ? [] : seatList.map((s) => 'round-' + (round - 1) + '/' + s.seat_id),
          mutation: 'ALLOW'
        });
      }
    }
    return { phases };
  },

  /**
   * Verify a roundtable's evidence.
   *
   * A roundtable that reached the round limit without converging produces
   * an `unconverged` conclusion. It is NEVER dressed up as consensus.
   */
  verify(evidence) {
    const issues = [];
    const e = evidence || {};
    const rounds = Array.isArray(e.rounds) ? e.rounds : [];
    const expected = Number.isInteger(e.expected_rounds) ? e.expected_rounds : rounds.length;
    const posted = rounds.reduce((sum, round) => sum + ((round && round.posts) || 0), 0);

    if (expected > 0 && posted === 0) {
      issues.push({ code: 'ROUNDTABLE_NO_POSTS', phase_id: null });
    }
    if (e.converged !== true) {
      // The round limit was reached (or the run ended) without an explicit
      // convergence claim. That is an unconverged roundtable, never an
      // implicit agreement.
      issues.push({ code: 'ROUNDTABLE_UNCONVERGED', phase_id: null });
    }
    return { issues };
  },

  /**
   * The idempotency key of a seat's post in a round.
   *
   * Format: `(meeting_id, seat_id, round)`, rendered through the single
   * signature function.
   */
  idempotencyKey(parts) {
    const p = parts || {};
    return signature.buildSignature({
      meeting_id: p.meeting_id,
      seat_id: p.seat_id,
      round: p.round
    });
  }
};

/**
 * The seat lifecycle.
 *
 * `TIMED_OUT` means the seat did not speak in the window. It is NOT a
 * failure and it is NOT retried on the same seat: the idempotency key
 * already exists once the round is closed.
 *
 * `STOPPED` means the agent itself has stopped generating. That needs a
 * human or a different carrier - retrying the same seat would waste the
 * whole window.
 *
 * @param {string} current
 * @param {string} next
 * @returns {{allowed:boolean, reason:string}}
 */
function seatTransition(current, next) {
  if (!SEAT_STATES.includes(current)) return { allowed: false, reason: 'UNKNOWN_SEAT_STATE' };
  if (!SEAT_STATES.includes(next)) return { allowed: false, reason: 'UNKNOWN_SEAT_STATE' };
  const edges = {
    // A seat may stop without ever thinking (the agent was already gone),
    // and it may time out without speaking. The runner does not poll for
    // "THINKING", so a post may also arrive straight from IDLE.
    IDLE: ['THINKING', 'POSTED', 'LATE', 'TIMED_OUT', 'STOPPED'],
    THINKING: ['POSTED', 'LATE', 'TIMED_OUT', 'STOPPED'],
    POSTED: [],
    LATE: [],
    TIMED_OUT: [],
    STOPPED: []
  };
  if ((edges[current] || []).includes(next)) return { allowed: true, reason: 'SEAT_TRANSITION_DECLARED' };
  return { allowed: false, reason: 'SEAT_TRANSITION_NOT_DECLARED' };
}

module.exports = {
  MAX_SEATS,
  MAX_ROUNDS,
  SEAT_STATES,
  roundtable,
  seatTransition
};
