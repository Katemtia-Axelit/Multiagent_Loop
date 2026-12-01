'use strict';
/**
 * repair-audit.js
 * ---------------------------------------------------------------------------
 * Viz layer: the repair audit trail (V2).
 *
 * Every repair attempt leaves a trace. There are three kinds of trace:
 *
 *   REPAIR_EXECUTED              - a repair ran, under an authorization.
 *   REPAIR_VERIFIED              - the repair was verified to have worked.
 *   REPAIR_WITHOUT_AUTHORIZATION - a repair was requested without one.
 *
 * The third is the important one. A refused repair that leaves no trace
 * is indistinguishable from a repair that was never requested, and the
 * next observer will ask the same question again.
 *
 * The audit trail is written to `DATA_ROOT/events/`, alongside every
 * other event. It uses the same envelope shape, so a repair is
 * indistinguishable in the log from any other thing that happened.
 *
 * This module is `viz`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V2).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const healthSemantics = require('../core/health-semantics.js');

/**
 * The viz-layer event types.
 *
 * `core/health-semantics.js` defines five of them. The FAILED type is
 * the one M3 needs but core does not declare (U-14). Adding it to
 * `core` is outside this milestone's authorization, so it is declared
 * HERE, in the viz layer that owns the repair trail. The name is
 * identical to the one core would use, so promoting it later is a
 * one-line move with no data migration.
 */
const EVENT_TYPES = Object.assign({}, healthSemantics.EVENT_TYPES, {
  REPAIR_FAILED: 'BKL7_REPAIR_FAILED'
});

/**
 * Write an event to the canonical event stream.
 *
 * @param {string} dataRoot
 * @param {object} event
 */
function writeEvent(dataRoot, event) {
  const dir = path.join(dataRoot, 'events');
  fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomBytes(8).toString('hex');
  const file = path.join(dir, 'repair-' + id + '.json');
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(event, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(temp, file);
  return file;
}

/**
 * Record a refused repair request.
 *
 * @param {object} params {dataRoot, component, state, action, reason}
 * @returns {object} the recorded event
 */
function recordUnauthorized(params) {
  const p = params || {};
  const event = {
    event_type: EVENT_TYPES.REPAIR_WITHOUT_AUTHORIZATION,
    component: p.component || null,
    state: p.state || 'UNKNOWN',
    action: p.action || null,
    reason: p.reason || 'REPAIR_WITHOUT_AUTHORIZATION',
    created_at: new Date().toISOString(),
    schema_version: 1
  };
  writeEvent(p.dataRoot, event);
  return event;
}

/**
 * Record a repair that ran.
 *
 * @param {object} params {dataRoot, component, state, action, authorization, result}
 * @returns {object} the recorded event
 */
function recordExecuted(params) {
  const p = params || {};
  const event = {
    event_type: EVENT_TYPES.REPAIR_EXECUTED,
    component: p.component || null,
    state: p.state || 'UNKNOWN',
    action: p.action || null,
    authorization_id: p.authorization && p.authorization.authorization_id ? p.authorization.authorization_id : null,
    result: p.result || 'UNKNOWN',
    created_at: new Date().toISOString(),
    schema_version: 1
  };
  writeEvent(p.dataRoot, event);
  return event;
}

/**
 * Record that a repair was verified to have worked.
 *
 * @param {object} params {dataRoot, component, state, action, authorization, verified}
 * @returns {object} the recorded event
 */
function recordVerified(params) {
  const p = params || {};
  const event = {
    event_type: EVENT_TYPES.REPAIR_VERIFIED,
    component: p.component || null,
    state: p.state || 'UNKNOWN',
    action: p.action || null,
    authorization_id: p.authorization && p.authorization.authorization_id ? p.authorization.authorization_id : null,
    verified: p.verified === true,
    evidence: p.evidence || [],
    created_at: new Date().toISOString(),
    schema_version: 1
  };
  writeEvent(p.dataRoot, event);
  return event;
}

/**
 * Has a single-use authorization token already been consumed by an executed
 * repair in `DATA_ROOT/events/`?
 *
 * @param {string} dataRoot
 * @param {string} authorizationId
 * @returns {boolean}
 */
function isAuthorizationConsumed(dataRoot, authorizationId) {
  if (!dataRoot || !authorizationId) return false;
  const dir = path.join(dataRoot, 'events');
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of entries) {
    if (!name.startsWith('repair-') || !name.endsWith('.json')) continue;
    try {
      const ev = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (ev && ev.event_type === healthSemantics.EVENT_TYPES.REPAIR_EXECUTED &&
          ev.authorization_id === authorizationId) {
        return true;
      }
    } catch {
      // Unreadable event file does not match.
    }
  }
  return false;
}

/**
 * Record that a repair ran but did not restore the component.
 *
 * This is the terminal event of a failed recovery. The executor records
 * it ONCE and stops: there is no retry chain, so there is never a
 * second failure event for a single attempt.
 *
 * @param {object} params {dataRoot, component, state, action, authorization, result}
 * @returns {object} the recorded event
 */
function recordFailed(params) {
  const p = params || {};
  const event = {
    event_type: EVENT_TYPES.REPAIR_FAILED,
    component: p.component || null,
    state: p.state || 'UNKNOWN',
    action: p.action || null,
    authorization_id: p.authorization && p.authorization.authorization_id ? p.authorization.authorization_id : null,
    result: p.result || 'NOT_RECOVERED',
    created_at: new Date().toISOString(),
    schema_version: 1
  };
  writeEvent(p.dataRoot, event);
  return event;
}

module.exports = {
  EVENT_TYPES,
  writeEvent,
  recordUnauthorized,
  recordExecuted,
  recordVerified,
  isAuthorizationConsumed,
  recordFailed
};
