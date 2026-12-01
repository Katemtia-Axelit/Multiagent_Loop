'use strict';
/**
 * repair-gate.js
 * ---------------------------------------------------------------------------
 * Control layer: the controlled-repair gate (V2).
 *
 * A repair is a WRITE to a running system. It therefore requires an
 * explicit, unexpired, single-use authorization token that names the
 * action and the target. Without one, the request is refused AND
 * recorded as `REPAIR_WITHOUT_AUTHORIZATION` - a refusal that leaves no
 * trace is indistinguishable from a request that never happened.
 *
 * THE HARD RULE: a repair request is NEVER authorized for a state that
 * only authorizes PROBE. In particular, TRANSPORT_UNREACHABLE never
 * authorizes a restart, because a temporarily unreachable transport is
 * the exact situation in which restarting destroys a working session.
 *
 * The gate never performs the repair itself: it decides whether a
 * repair MAY be performed and hands a decision to the caller. The
 * repair itself is `repair-audit.js`'s job to record.
 *
 * This module is `control`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V2).
 */

const healthSemantics = require('../core/health-semantics.js');
const repairAudit = require('./repair-audit.js');

/**
 * The actions that are never permitted, regardless of authorization.
 *
 * These are the actions that would forge evidence rather than fix a
 * problem: they rewrite the record of what happened.
 */
const FORBIDDEN_ACTIONS = [
  'STOP_TASK',
  'FORCE_RESOLUTION',
  'REWRITE_COLLECTION',
  'FORGE_RECEIPT',
  'MARK_DELIVERED_WITHOUT_RECEIPT'
];

/**
 * Evaluate a repair request.
 *
 * @param {object} params {
 *   component: string,
 *   state: string,
 *   action: string,
 *   authorization: object|null,
 *   now: number
 * }
 * @returns {{allowed:boolean, reason:string, state:string,
 *            dimension:string, allowed_actions:string[], authorization_id:string|null}}
 */
function evaluateRepair(params) {
  const p = params || {};
  const component = p.component;
  const state = p.state;
  const action = p.action;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  const allowedActions = healthSemantics.allowedActions(state);
  const dimension = healthSemantics.dimensionOf(state);

  const deny = (reason) => ({
    allowed: false,
    reason,
    state: state || 'UNKNOWN',
    dimension,
    allowed_actions: allowedActions,
    authorization_id: null
  });

  if (typeof component !== 'string' || component.length === 0) {
    return deny('REPAIR_TARGET_REQUIRED');
  }
  if (FORBIDDEN_ACTIONS.includes(action)) {
    return deny('REPAIR_ACTION_FORBIDDEN:' + action);
  }
  if (!healthSemantics.ACTIONS.includes(action)) {
    return deny('REPAIR_ACTION_NOT_ALLOWED:' + action);
  }

  // The state must authorize at least a repair request. This is where
  // TRANSPORT_UNREACHABLE, TARGET_BUSY, HEARTBEAT_EXPIRED,
  // BACKLOG_ACCUMULATING and UNKNOWN are turned away.
  //
  // A state that authorizes REPAIR_REQUEST permits the CONCRETE action
  // (RESTART / RECONNECT / CLEANUP) to be proposed, but the proposal
  // only becomes executable when the authorization token names exactly
  // that action. The token, not the state, binds the action.
  if (!allowedActions.includes('REPAIR_REQUEST')) {
    return deny('REPAIR_NOT_AUTHORIZED_FOR_STATE:' + state);
  }

  const check = healthSemantics.checkRepairAuthorization(p.authorization, now);
  if (!check.valid) {
    return deny(check.reason);
  }

  // The authorization must name the same target it is being used on.
  if (p.authorization.target !== component) {
    return deny('REPAIR_AUTHORIZATION_TARGET_MISMATCH');
  }
  if (p.authorization.action !== action) {
    return deny('REPAIR_AUTHORIZATION_ACTION_MISMATCH');
  }

  // Enforce single-use replay protection when an audit store or used-id set
  // is supplied.
  if (p.authorization.single_use !== false && p.authorization.authorization_id) {
    const id = p.authorization.authorization_id;
    const usedSet = p.usedAuthorizationIds instanceof Set
      ? p.usedAuthorizationIds
      : Array.isArray(p.usedAuthorizationIds) ? new Set(p.usedAuthorizationIds) : null;
    if ((usedSet && usedSet.has(id)) || (p.dataRoot && repairAudit.isAuthorizationConsumed(p.dataRoot, id))) {
      return deny('REPAIR_AUTHORIZATION_ALREADY_USED');
    }
  }

  return {
    allowed: true,
    reason: 'REPAIR_AUTHORIZED',
    state,
    dimension,
    allowed_actions: allowedActions,
    authorization_id: p.authorization.authorization_id || null
  };
}

/**
 * Build a repair request for a component, for an operator to approve.
 *
 * @param {object} params {component, state, action, requestedBy, ttlMinutes}
 * @returns {object}
 */
function buildRepairRequest(params) {
  const p = params || {};
  const state = p.state;
  const action = p.action;
  // The forbidden check comes FIRST, so that a forbidden action is
  // always reported as forbidden rather than as "not in the
  // vocabulary". The two codes mean different things: one says "this
  // is never a repair", the other says "this is not a repair action".
  if (FORBIDDEN_ACTIONS.includes(action)) {
    throw new Error('REPAIR_ACTION_FORBIDDEN:' + action);
  }
  if (!healthSemantics.ACTIONS.includes(action)) {
    throw new Error('REPAIR_ACTION_NOT_ALLOWED:' + action);
  }
  if (!healthSemantics.allowedActions(state).includes('REPAIR_REQUEST')) {
    throw new Error('REPAIR_NOT_AUTHORIZED_FOR_STATE:' + state);
  }
  return healthSemantics.buildRepairAuthorization({
    action,
    target: p.component,
    requested_by: p.requestedBy || 'unknown',
    ttl_minutes: p.ttlMinutes
  });
}

module.exports = {
  FORBIDDEN_ACTIONS,
  evaluateRepair,
  buildRepairRequest
};
