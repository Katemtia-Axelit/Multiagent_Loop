'use strict';
/**
 * route.js
 * ---------------------------------------------------------------------------
 * Routing layer: the routing decision.
 *
 * Given an envelope (or a capsule-shaped input), decide:
 *   - which tier the task is
 *   - which topology it runs
 *   - which carrier and model profile it uses
 *   - whether the coordination budget allows that topology
 *
 * The tier classification itself lives in `core/routing-decision.js` and is
 * a pure function. This module is the layer that ORCHESTRATES: it reads
 * the adapter registry, chooses the topology implementation, and applies
 * the fail-closed adapter selection rules.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2 and §3.3.1.
 */

const routingDecision = require('../core/routing-decision.js');
const capsuleRoutingInput = require('../core/capsule-routing-input.js');
const adapterRegistry = require('../core/adapter-registry.js');
const topology = require('./topology.js');
const topologyDual = require('./topology-dual.js');
const topologyRoundtable = require('./topology-roundtable.js');

/** Every topology this layer can run. */
const TOPOLOGIES = {
  script: topology.script,
  dag: topology.dag,
  dual_control: topologyDual.dualControl,
  roundtable: topologyRoundtable.roundtable,
  escalation: topology.escalation
};

/**
 * The topology implementation for a kind.
 * @param {string} kind
 * @returns {object}
 */
function topologyFor(kind) {
  const found = TOPOLOGIES[kind];
  if (!found) throw new Error('TOPOLOGY_KIND_UNKNOWN:' + kind);
  return found;
}

/**
 * Make a routing decision.
 *
 * @param {object} params {
 *   envelope: object,
 *   registry: object,     an adapter aggregate from `core/adapter-registry`
 *   requestedCarrier: string,
 *   perTurnMinutes: number,
 *   tierOverride: string,
 *   tierOverrideReason: string,
 *   roundtableApproved: boolean,
 * }
 * @returns {object} the routing decision
 */
function route(params) {
  const p = params || {};
  const envelope = p.envelope || {};
  const capsule = envelope.capsule || envelope;
  let routingEnvelope = envelope;
  if (capsuleRoutingInput.isBuilderCapsule(capsule)) {
    const normalizedCapsule = { ...capsule, ...capsuleRoutingInput.toRoutingInput(capsule) };
    routingEnvelope = envelope.capsule
      ? { ...envelope, capsule: normalizedCapsule }
      : normalizedCapsule;
  }

  const decision = routingDecision.route(routingEnvelope, {
    perTurnMinutes: p.perTurnMinutes,
    tierOverride: p.tierOverride,
    tierOverrideReason: p.tierOverrideReason,
    roundtableApproved: p.roundtableApproved
  });

  const reasons = decision.reasons.slice();

  // The carrier is chosen fail-closed: only an adapter that is READY and
  // carries submit+collect may carry a formal worker.
  let adapter = null;
  let adapterReason = null;
  // True ONLY when this turn actually degraded to read-only. It is NOT a
  // write authorization: false covers both "normal" and "unavailable".
  let degradedToReadOnly = false;
  if (p.registry) {
    const requested = p.requestedCarrier || decision.carrier;
    const selection = adapterRegistry.selectAdapter({
      requested,
      aggregate: p.registry,
      mutation: (envelope.execution && envelope.execution.mutation) || 'READ_ONLY'
    });
    if (selection.ok) {
      adapter = selection.adapter;
      adapterReason = selection.reason;
      degradedToReadOnly = selection.degradedToReadOnly === true;
      if (selection.degradedToReadOnly) reasons.push('adapter degraded to read-only: ' + selection.reason);
    } else {
      adapterReason = selection.reason;
      reasons.push('no adapter available: ' + selection.reason);
    }
  }

  const kind = decision.topology.kind;
  const selected = topologyFor(kind);

  return {
    tier: decision.tier,
    tier_source: p.tierOverride ? 'HUMAN_OVERRIDE' : 'AUTO',
    tier_override_reason: p.tierOverrideReason || null,
    topology: {
      kind,
      rounds: decision.topology.rounds,
      seats: decision.topology.seats,
      requires_approval: decision.topology.requiresApproval,
      implementation: selected.kind
    },
    carrier: adapter ? adapter.id : decision.carrier,
    model: decision.model,
    budget: decision.budget,
    predicted_minutes: decision.predictedMinutes,
    downgrade: decision.downgrade,
    adapter: adapter,
    adapter_reason: adapterReason,
    degradedToReadOnly,
    reasons
  };
}

/**
 * Build the plan for a routing decision.
 *
 * @param {object} decision a routing decision
 * @param {object} capsule
 * @param {Array<object>} seats
 * @returns {{kind:string, phases:Array<object>}}
 */
function plan(decision, capsule, seats) {
  const kind = decision && decision.topology ? decision.topology.kind : 'dag';
  return topology.planOf(topologyFor(kind), capsule, seats);
}

module.exports = {
  TOPOLOGIES,
  topologyFor,
  route,
  plan
};
