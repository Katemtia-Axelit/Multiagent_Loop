'use strict';
/**
 * topology-dual.js
 * ---------------------------------------------------------------------------
 * Routing layer: the dual-control topology.
 *
 * Two nodes: a proposer (Agent, may write) and a critic (Plan, READ_ONLY).
 * At most two rounds, after which the CONTROL layer synthesizes.
 *
 * The dependency is INFORMATION, not completion: the critic's round N+1
 * needs to READ the proposer's round N, but the two within a round run in
 * parallel.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

const routingDecision = require('../core/routing-decision.js');

/** The maximum rounds a dual-control topology runs. */
const MAX_ROUNDS = routingDecision.MAX_DUAL_ROUNDS;

/** The node roles. */
const ROLES = ['proposer', 'critic'];

/**
 * The dual-control topology.
 */
const dualControl = {
  kind: 'dual_control',

  /**
   * Plan the rounds.
   *
   * @param {object} capsule
   * @param {Array<object>} seats
   * @returns {{phases:Array<object>}}
   */
  plan(capsule, seats) {
    const rounds = Math.min(MAX_ROUNDS, Number.isInteger(capsule && capsule.rounds) ? capsule.rounds : 1);
    const phases = [];
    for (let round = 1; round <= rounds; round++) {
      // Within a round the two nodes run in parallel: no completion
      // dependency between them.
      phases.push({
        id: 'round-' + round + '/proposer',
        kind: 'proposer',
        role: 'proposer',
        round,
        seats: [],
        depends_on: round === 1 ? [] : ['round-' + (round - 1) + '/proposer', 'round-' + (round - 1) + '/critic'],
        mutation: 'ALLOW'
      });
      phases.push({
        id: 'round-' + round + '/critic',
        kind: 'critic',
        role: 'critic',
        round,
        seats: [],
        depends_on: round === 1 ? [] : ['round-' + (round - 1) + '/proposer', 'round-' + (round - 1) + '/critic'],
        mutation: 'READ_ONLY'
      });
    }
    return { phases };
  },

  /**
   * Verify the evidence of a dual-control run.
   *
   * A round is complete only when BOTH the proposer and the critic have
   * posted. A missing critic is not a pass - it is an open issue.
   */
  verify(evidence) {
    const issues = [];
    const rounds = (evidence && evidence.rounds) || [];
    for (const round of rounds) {
      if (!round || !Number.isInteger(round.round)) {
        issues.push({ code: 'ROUND_MALFORMED', phase_id: null });
        continue;
      }
      if (!round.proposer) {
        issues.push({ code: 'PROPOSER_MISSING', phase_id: 'round-' + round.round + '/proposer' });
      }
      if (!round.critic) {
        issues.push({ code: 'CRITIC_MISSING', phase_id: 'round-' + round.round + '/critic' });
      }
    }
    return { issues };
  },

  /**
   * The idempotency key of a node in a round.
   *
   * Format: `(envelope_sha256, node_id, round)`.
   */
  idempotencyKey(parts) {
    const p = parts || {};
    return 'dual:' + (p.envelope_sha256 || '') + ':' + (p.node_id || '') + ':' + (p.round === undefined ? 0 : p.round);
  }
};

module.exports = {
  MAX_ROUNDS,
  ROLES,
  dualControl
};
