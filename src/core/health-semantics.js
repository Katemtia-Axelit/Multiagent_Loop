'use strict';
/**
 * health-semantics.js
 * ---------------------------------------------------------------------------
 * The unified health model: eight states, classified BY DIMENSION.
 *
 * The dimension matters. "The process is gone" and "the channel is
 * temporarily unreachable" are different failures with different safe
 * responses, and collapsing them into one FAIL state is what leads an
 * observer to restart a healthy-but-silent process.
 *
 * THE HARD RULE: a temporarily unreachable transport NEVER authorizes a
 * restart. Only PROBE is allowed. See PLAN_MULTIAGENT_LOOP.md §3.3.3.
 *
 * This module is `core`: pure functions, no I/O.
 */

/** The eight health states. */
const HEALTH_STATES = [
  'HEALTHY',
  'UNKNOWN',
  'PROCESS_EXITED',
  'TRANSPORT_UNREACHABLE',
  'TARGET_BUSY',
  'HEARTBEAT_EXPIRED',
  'BACKLOG_ACCUMULATING',
  'STATE_INCONSISTENT'
];

/** The dimension each state belongs to. */
const DIMENSIONS = ['process', 'transport', 'target', 'business', 'none'];

/** Actions an observer or repair gate may take. */
const ACTIONS = ['PROBE', 'REPAIR_REQUEST', 'RESTART', 'RECONNECT', 'CLEANUP'];

/**
 * Which actions each state authorizes.
 *
 * `RESTART` and `RECONNECT` appear ONLY for states where the target is
 * provably gone or provably inconsistent, and even then they require an
 * explicit repair authorization. TRANSPORT_UNREACHABLE and
 * HEARTBEAT_EXPIRED authorize PROBE only.
 */
const ALLOWED_ACTIONS = {
  HEALTHY: ['PROBE'],
  UNKNOWN: ['PROBE'],
  PROCESS_EXITED: ['PROBE', 'REPAIR_REQUEST'],
  TRANSPORT_UNREACHABLE: ['PROBE'],
  TARGET_BUSY: ['PROBE'],
  HEARTBEAT_EXPIRED: ['PROBE'],
  BACKLOG_ACCUMULATING: ['PROBE'],
  STATE_INCONSISTENT: ['PROBE', 'REPAIR_REQUEST']
};

/** States that must never trigger an automatic restart. */
const NEVER_RESTART = new Set([
  'HEALTHY', 'UNKNOWN', 'TRANSPORT_UNREACHABLE', 'TARGET_BUSY',
  'HEARTBEAT_EXPIRED', 'BACKLOG_ACCUMULATING'
]);

/**
 * The actions authorized for a state.
 * @param {string} state
 * @returns {string[]}
 */
function allowedActions(state) {
  return (ALLOWED_ACTIONS[state] || ['PROBE']).slice();
}

/**
 * Classify one observation into a health state.
 *
 * The observation object carries the raw evidence; this function only maps
 * evidence to a state. It never guesses: an observation without enough
 * evidence is UNKNOWN, not HEALTHY.
 *
 * @param {object} obs {
 *   processAlive: boolean,       - the process exists
 *   transportReachable: boolean, - the channel answered
 *   targetBusy: boolean,         - the UI is busy generating
 *   heartbeatAt: iso string,     - last heartbeat timestamp
 *   now: epoch millis,
 *   backlogCount: number,        - pending events
 *   backlogThreshold: number,
 *   stateConsistent: boolean,    - the state machine agrees with the records
 * }
 * @returns {{state:string, dimension:string, evidence:string[], since:number|null}}
 */
function classifyObservation(obs) {
  const o = obs || {};
  const evidence = [];

  // Business dimension first: an inconsistency is a stronger signal than a
  // missing heartbeat, and both are weaker than a provably dead process.
  if (o.stateConsistent === false) {
    evidence.push('state machine or record hash disagreement');
    return result('STATE_INCONSISTENT', 'business', evidence, o.since);
  }

  if (o.processAlive === false) {
    evidence.push('process is not present');
    return result('PROCESS_EXITED', 'process', evidence, o.since);
  }

  if (o.backlogCount !== undefined && o.backlogThreshold !== undefined &&
      Number.isFinite(o.backlogCount) && Number.isFinite(o.backlogThreshold) &&
      o.backlogCount > o.backlogThreshold) {
    evidence.push('event backlog ' + o.backlogCount + ' exceeds threshold ' + o.backlogThreshold);
    return result('BACKLOG_ACCUMULATING', 'business', evidence, o.since);
  }

  if (o.targetBusy === true) {
    evidence.push('target reports it is busy');
    return result('TARGET_BUSY', 'target', evidence, o.since);
  }

  if (o.transportReachable === false) {
    evidence.push('transport did not answer');
    return result('TRANSPORT_UNREACHABLE', 'transport', evidence, o.since);
  }

  if (o.heartbeatAt) {
    const beat = Date.parse(o.heartbeatAt);
    const now = Number.isFinite(o.now) ? o.now : Date.now();
    if (Number.isFinite(beat) && now - beat > HEARTBEAT_TIMEOUT_MS) {
      evidence.push('heartbeat expired');
      return result('HEARTBEAT_EXPIRED', 'transport', evidence, o.since);
    }
  }

  if (o.processAlive === true && o.transportReachable === true && o.targetBusy === false) {
    evidence.push('process present, transport answered, target idle');
    return result('HEALTHY', 'none', evidence, o.since);
  }

  evidence.push('insufficient evidence to distinguish the failure mode');
  return result('UNKNOWN', 'none', evidence, o.since);
}

/** Default heartbeat expiry threshold: 5 minutes, matching the watchdog. */
const HEARTBEAT_TIMEOUT_MS = 5 * 60 * 1000;

/** Build the classification result. */
function result(state, dimension, evidence, since) {
  return {
    state,
    dimension,
    evidence: evidence.slice(),
    since: typeof since === 'number' ? since : null
  };
}

/**
 * May this state ever be repaired without a human decision?
 * Only PROCESS_EXITED and STATE_INCONSISTENT may request a repair, and
 * even then the repair itself needs an explicit authorization.
 *
 * @param {string} state
 * @returns {boolean}
 */
function mayRequestRepair(state) {
  return allowedActions(state).includes('REPAIR_REQUEST');
}

/**
 * Is a restart ever safe for this state?
 * @param {string} state
 * @returns {boolean}
 */
function mayRestart(state) {
  return !NEVER_RESTART.has(state);
}

/**
 * The event contract for health observations and repairs.
 * See PLAN_MULTIAGENT_LOOP.md §4.5.
 */
const EVENT_TYPES = {
  HEALTH_OBSERVED: 'BKL7_HEALTH_OBSERVED',
  REPAIR_REQUESTED: 'BKL7_REPAIR_REQUESTED',
  REPAIR_EXECUTED: 'BKL7_REPAIR_EXECUTED',
  REPAIR_VERIFIED: 'BKL7_REPAIR_VERIFIED',
  REPAIR_WITHOUT_AUTHORIZATION: 'BKL7_REPAIR_WITHOUT_AUTHORIZATION'
};

/**
 * Build a repair authorization request.
 *
 * The authorization is a triple: (action, target, expiry). It may be
 * single-use. It never authorizes STOP_TASK, FORCE_RESOLUTION,
 * REWRITE_COLLECTION or FORGE_RECEIPT.
 *
 * @param {object} params {action, target, requestedBy, ttlMinutes}
 * @returns {{authorization_id:string, action:string, target:string,
 *            requested_by:string, requested_at:string, expires_at:string}}
 */
function buildRepairAuthorization(params) {
  const p = params || {};
  if (!ACTIONS.includes(p.action)) throw new Error('REPAIR_ACTION_NOT_ALLOWED:' + p.action);
  if (p.action === 'RESTART' || p.action === 'RECONNECT' || p.action === 'CLEANUP') {
    // These are the actions that need a repair request in the first place.
  }
  if (!p.target || typeof p.target !== 'string') throw new Error('REPAIR_TARGET_REQUIRED');
  const requestedAt = new Date().toISOString();
  const ttl = Number.isInteger(p.ttlMinutes) && p.ttlMinutes > 0 ? p.ttlMinutes : 15;
  const expiresAt = new Date(Date.parse(requestedAt) + ttl * 60000).toISOString();
  return {
    authorization_id: 'AUTH_' + p.action + '_' + Buffer.from(p.target).toString('base64url').slice(0, 24),
    action: p.action,
    target: p.target,
    requested_by: p.requested_by || p.requestedBy || 'unknown',
    requested_at: requestedAt,
    expires_at: expiresAt,
    single_use: true
  };
}

/**
 * Is a repair authorization still valid?
 * @param {object} authorization
 * @param {number} now epoch millis
 * @returns {{valid:boolean, reason:string}}
 */
function checkRepairAuthorization(authorization, now = Date.now()) {
  if (!authorization || typeof authorization !== 'object') {
    return { valid: false, reason: 'REPAIR_WITHOUT_AUTHORIZATION' };
  }
  if (!ACTIONS.includes(authorization.action)) {
    return { valid: false, reason: 'REPAIR_ACTION_NOT_ALLOWED:' + authorization.action };
  }
  if (!authorization.target) {
    return { valid: false, reason: 'REPAIR_TARGET_REQUIRED' };
  }
  if (authorization.expires_at) {
    const expiry = Date.parse(authorization.expires_at);
    if (!Number.isFinite(expiry)) return { valid: false, reason: 'REPAIR_EXPIRY_INVALID' };
    if (now > expiry) return { valid: false, reason: 'REPAIR_AUTHORIZATION_EXPIRED' };
  }
  return { valid: true, reason: 'REPAIR_AUTHORIZED' };
}

module.exports = {
  HEALTH_STATES,
  DIMENSIONS,
  ACTIONS,
  ALLOWED_ACTIONS,
  NEVER_RESTART,
  HEARTBEAT_TIMEOUT_MS,
  EVENT_TYPES,
  allowedActions,
  classifyObservation,
  mayRequestRepair,
  mayRestart,
  buildRepairAuthorization,
  checkRepairAuthorization
};
