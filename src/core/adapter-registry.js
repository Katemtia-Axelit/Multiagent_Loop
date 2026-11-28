'use strict';
/**
 * adapter-registry.js
 * ---------------------------------------------------------------------------
 * Adapter capability declaration and availability aggregation.
 *
 * Two separate concerns:
 *   - the STATIC declaration: what an adapter CAN do (ships with the code)
 *   - the RUNTIME probe: whether it is ready RIGHT NOW
 *
 * The scheduler only ever reads the aggregate. It never hardcodes an
 * adapter's capabilities into a dispatch decision.
 *
 * `UNVERIFIED_NO_EXPERIMENT` is a hard gate: a third-party adapter may be
 * merged at the interface level, but its availability MUST report
 * UNVERIFIED_NO_EXPERIMENT until a controlled experiment has left evidence.
 *
 * This module is `core`: pure functions over descriptors and probe results.
 * See PLAN_MULTIAGENT_LOOP.md §3.3.1 and §4.4.
 */

/** The availability reasons an adapter may report. */
const AVAILABILITY_REASONS = [
  'READY',
  'NOT_AUTHENTICATED',
  'CDP_PORT_CLOSED',
  'WORKSPACE_NOT_BOUND',
  'UNVERIFIED_NO_EXPERIMENT',
  'UNVERIFIED_PLATFORM',
  'PROBE_FAILED'
];

/**
 * The minimum capability set.
 *
 * An adapter missing `submit` or `collect` CANNOT carry a formal worker:
 * without a submit there is no delivery, and without a collect there is no
 * evidence to accept. Every other capability may be absent, and the
 * routing layer must degrade accordingly.
 */
const REQUIRED_CAPABILITIES = ['submit', 'collect'];

/** All capabilities an adapter may declare. */
const CAPABILITIES = ['submit', 'collect', 'cancel', 'probe', 'model_select', 'workspace_bind'];

/**
 * Normalize an adapter descriptor.
 *
 * @param {object} descriptor {id, capabilities, requires}
 * @returns {object} the normalized descriptor
 * @throws {Error} when the descriptor has no id
 */
function declare(descriptor) {
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
    throw new Error('ADAPTER_DESCRIPTOR_INVALID');
  }
  if (!descriptor.id || typeof descriptor.id !== 'string') {
    throw new Error('ADAPTER_ID_REQUIRED');
  }
  const capabilities = {};
  for (const name of CAPABILITIES) {
    capabilities[name] = descriptor.capabilities && descriptor.capabilities[name] === true;
  }
  const missing = REQUIRED_CAPABILITIES.filter((name) => !capabilities[name]);
  return {
    id: descriptor.id,
    capabilities,
    requires: descriptor.requires ? { ...descriptor.requires } : {},
    usable: missing.length === 0,
    missing_capabilities: missing,
    experimental: descriptor.experimental === true
  };
}

/**
 * Aggregate declared descriptors with runtime probe results.
 *
 * @param {Array<object>} descriptors normalized descriptors
 * @param {Array<object>} probes {id, ready, reason, checked_at, evidence_ref}
 * @returns {{available:Array, degraded:Array, unavailable:Array, byId:object}}
 */
function aggregate(descriptors, probes) {
  const probeById = new Map();
  for (const probe of probes || []) {
    if (probe && typeof probe.id === 'string') probeById.set(probe.id, probe);
  }

  const available = [];
  const degraded = [];
  const unavailable = [];
  const byId = {};

  for (const descriptor of descriptors || []) {
    const probe = probeById.get(descriptor.id) || null;
    const record = {
      id: descriptor.id,
      capabilities: descriptor.capabilities,
      usable: descriptor.usable,
      ready: !!probe && probe.ready === true,
      reason: probe ? probe.reason : 'PROBE_FAILED',
      checked_at: probe ? probe.checked_at : null,
      evidence_ref: probe ? probe.evidence_ref : null,
      experimental: descriptor.experimental === true,
      missing_capabilities: descriptor.missing_capabilities.slice()
    };

    if (!descriptor.usable) {
      // Missing a required capability is a structural failure, whatever the
      // probe says.
      record.reason = 'MISSING_REQUIRED_CAPABILITY:' + record.missing_capabilities.join(',');
      unavailable.push(record);
    } else if (descriptor.experimental && !record.evidence_ref) {
      // An experimental adapter must leave EVIDENCE of a controlled
      // experiment before it may carry work. A probe alone is not evidence.
      record.reason = 'UNVERIFIED_NO_EXPERIMENT';
      record.ready = false;
      unavailable.push(record);
    } else if (record.ready) {
      available.push(record);
    } else if (record.reason === 'UNVERIFIED_NO_EXPERIMENT') {
      unavailable.push(record);
    } else {
      // Ready in principle, not right now: degraded, not unavailable.
      degraded.push(record);
    }
    byId[descriptor.id] = record;
  }

  return { available, degraded, unavailable, byId };
}

/**
 * Can this adapter carry a formal worker right now?
 * A formal worker needs submit + collect and a ready probe.
 *
 * @param {object} record an aggregate record
 * @returns {{ok:boolean, reason:string}}
 */
function canCarryFormalWorker(record) {
  if (!record) return { ok: false, reason: 'ADAPTER_UNKNOWN' };
  if (!record.usable) return { ok: false, reason: 'MISSING_REQUIRED_CAPABILITY' };
  if (!record.ready) return { ok: false, reason: record.reason || 'NOT_READY' };
  return { ok: true, reason: 'READY' };
}

/**
 * Choose an adapter for a dispatch.
 *
 * FAIL CLOSED. When the requested adapter is unavailable:
 *   1. an equally capable adapter may substitute ONLY for a READ_ONLY task
 *      (different carriers have different write semantics and evidence
 *      chains);
 *   2. otherwise the task degrades to READ_ONLY;
 *   3. otherwise it goes to a human inbox.
 *
 * The function NEVER silently selects a carrier that can write files.
 *
 * @param {object} params {requested, aggregate, mutation, fallbackReadOnly}
 * @returns {{ok:boolean, adapter:object|null, reason:string, degradedToReadOnly:boolean}}
 */
function selectAdapter(params) {
  const p = params || {};
  const agg = p.aggregate || { available: [], degraded: [], unavailable: [], byId: {} };
  const mutation = p.mutation === 'ALLOW' ? 'ALLOW' : 'READ_ONLY';

  const requested = p.requested ? agg.byId[p.requested] : null;
  if (requested) {
    const verdict = canCarryFormalWorker(requested);
    if (verdict.ok) {
      return { ok: true, adapter: requested, reason: 'REQUESTED_ADAPTER_READY', degradedToReadOnly: false };
    }
  }

  const requestedReason = requested ? requested.reason : 'ADAPTER_UNKNOWN';

  // Substitution is allowed only for read-only work.
  if (mutation === 'READ_ONLY' && p.fallbackReadOnly !== false) {
    const substitute = agg.available.find((a) => a.id !== p.requested && a.usable);
    if (substitute) {
      return {
        ok: true,
        adapter: substitute,
        reason: 'SUBSTITUTED_READ_ONLY_ADAPTER:' + requestedReason,
        degradedToReadOnly: false
      };
    }
  }

  // Degrade to a read-only task on the requested carrier.
  if (requested && requested.usable && p.allowDegradeToReadOnly !== false) {
    return {
      ok: true,
      adapter: requested,
      reason: 'DEGRADED_TO_READ_ONLY:' + requestedReason,
      degradedToReadOnly: true
    };
  }

  return {
    ok: false,
    adapter: null,
    reason: 'NO_ADAPTER_AVAILABLE:' + requestedReason,
    degradedToReadOnly: false
  };
}

/**
 * Build an availability record.
 * @param {object} params {id, ready, reason, evidence_ref, checked_at}
 * @returns {object}
 */
function availability(params) {
  const p = params || {};
  const reason = AVAILABILITY_REASONS.includes(p.reason) ? p.reason : 'PROBE_FAILED';
  return {
    id: p.id,
    ready: p.ready === true && reason === 'READY',
    reason,
    checked_at: p.checked_at || new Date().toISOString(),
    evidence_ref: p.evidence_ref || null
  };
}

module.exports = {
  AVAILABILITY_REASONS,
  REQUIRED_CAPABILITIES,
  CAPABILITIES,
  declare,
  aggregate,
  canCarryFormalWorker,
  selectAdapter,
  availability
};
