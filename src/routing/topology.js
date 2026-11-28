'use strict';
/**
 * topology.js
 * ---------------------------------------------------------------------------
 * Routing layer: the Topology interface and the registry of topologies.
 *
 * A topology is not another scheduler. It is a PLAN-SHAPE: given a capsule
 * and a set of seats, what phases does this task run through, and what
 * evidence proves each phase is done.
 *
 * The three topologies differ in their dependency semantics:
 *   dag           - COMPLETION dependency (a phase waits for another to FINISH)
 *   dual_control  - round-internal parallelism, round-to-round information
 *   roundtable    - rounds are INFORMATION dependencies, not completion ones
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

/** The topology kinds. */
const KINDS = ['script', 'dag', 'dual_control', 'roundtable', 'escalation'];

/**
 * The Topology interface, as documentation the tests assert against.
 *
 * Every topology implements:
 *   kind         the topology kind
 *   plan(capsule, seats)  -> {phases: [{id, kind, seats[], depends_on[]}]}
 *   verify(evidence)      -> {issues: [{code, phase_id}]}
 *   idempotencyKey(parts) -> the key that makes a phase idempotent
 */
const TOPOLOGY_INTERFACE = ['kind', 'plan', 'verify', 'idempotencyKey'];

/**
 * The shared plan helpers.
 *
 * @param {object} topology a topology implementation
 * @param {object} capsule
 * @param {Array<object>} seats
 * @returns {{phases:Array<object>, kind:string}}
 */
function planOf(topology, capsule, seats) {
  if (!topology || typeof topology.plan !== 'function') {
    throw new Error('TOPOLOGY_PLAN_UNAVAILABLE');
  }
  const plan = topology.plan(capsule || {}, Array.isArray(seats) ? seats : []);
  return {
    kind: topology.kind,
    phases: Array.isArray(plan.phases) ? plan.phases : []
  };
}

/**
 * Verify a topology's evidence.
 * @param {object} topology
 * @param {object} evidence
 * @returns {{issues:Array<object>}}
 */
function verifyOf(topology, evidence) {
  if (!topology || typeof topology.verify !== 'function') {
    throw new Error('TOPOLOGY_VERIFY_UNAVAILABLE');
  }
  const result = topology.verify(evidence || {});
  return { issues: Array.isArray(result.issues) ? result.issues : [] };
}

/**
 * The idempotency key of a phase.
 *
 * The key format is per topology, because the dependency semantics differ:
 * a DAG phase is identified by the task token, a dual-control phase by the
 * envelope digest and node and round, a roundtable phase by the meeting,
 * seat and round.
 *
 * @param {object} topology
 * @param {object} parts
 * @returns {string}
 */
function idempotencyKeyOf(topology, parts) {
  if (!topology || typeof topology.idempotencyKey !== 'function') {
    throw new Error('TOPOLOGY_IDEMPOTENCY_UNAVAILABLE');
  }
  return topology.idempotencyKey(parts || {});
}

/**
 * A generic DAG topology.
 *
 * The dependency is COMPLETION: phase B lists phase A in `depends_on` when
 * B may only start after A has finished. This is the existing scheduler
 * semantics, unchanged.
 */
const dag = {
  kind: 'dag',
  plan(capsule, seats) {
    const phases = [];
    const seatList = Array.isArray(seats) ? seats : [];
    if (seatList.length <= 1) {
      phases.push({
        id: 'phase-1',
        kind: 'single',
        seats: seatList.map((s) => s.seat_id).filter(Boolean),
        depends_on: []
      });
      return { phases };
    }
    // Independent phases: no completion dependency between them.
    seatList.forEach((seat, index) => {
      phases.push({
        id: 'phase-' + (index + 1),
        kind: 'single',
        seats: seat.seat_id ? [seat.seat_id] : [],
        depends_on: []
      });
    });
    return { phases };
  },
  verify(evidence) {
    const issues = [];
    const phases = (evidence && evidence.phases) || [];
    for (const phase of phases) {
      if (phase.done !== true) {
        issues.push({ code: 'PHASE_NOT_COMPLETE', phase_id: phase.id });
      }
    }
    return { issues };
  },
  idempotencyKey(parts) {
    return 'dag:' + (parts.task_token || '');
  }
};

/**
 * A generic script topology: one phase, no seats, no dependencies.
 */
const script = {
  kind: 'script',
  plan(capsule, seats) {
    return {
      phases: [{ id: 'phase-1', kind: 'script', seats: [], depends_on: [] }]
    };
  },
  verify(evidence) {
    const issues = [];
    if (!evidence || evidence.result === undefined) {
      issues.push({ code: 'SCRIPT_RESULT_MISSING', phase_id: 'phase-1' });
    }
    return { issues };
  },
  idempotencyKey(parts) {
    return 'script:' + (parts.task_token || '');
  }
};

/**
 * The escalation topology: a human inbox handoff.
 */
const escalation = {
  kind: 'escalation',
  plan(capsule, seats) {
    return {
      phases: [{ id: 'phase-1', kind: 'human', seats: [], depends_on: [] }]
    };
  },
  verify(evidence) {
    const issues = [];
    if (!evidence || !evidence.human_decision) {
      issues.push({ code: 'HUMAN_DECISION_MISSING', phase_id: 'phase-1' });
    }
    return { issues };
  },
  idempotencyKey(parts) {
    return 'escalation:' + (parts.task_token || '');
  }
};

/** The topologies this module owns. The dual and roundtable ones live in their own files. */
const BUILTIN = { script, dag, escalation };

module.exports = {
  KINDS,
  TOPOLOGY_INTERFACE,
  BUILTIN,
  planOf,
  verifyOf,
  idempotencyKeyOf,
  script,
  dag,
  escalation
};
