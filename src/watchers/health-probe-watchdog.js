'use strict';
/**
 * health-probe-watchdog.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the watchdog's health probe.
 *
 * The probe is READ-ONLY with respect to the system it observes. It
 * writes its OWN observation file under `DATA_ROOT/health/`, which is
 * the one place a watcher may write: the observation is the product, not
 * a mutation of the observed.
 *
 * The state it reports distinguishes a watchdog that is not running from
 * a watchdog that is running but has nothing to do. Those are different
 * problems: the first is a process problem, the second is a business
 * dimension fact.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.3.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');

/** The component name. */
const COMPONENT = 'watchdog';

/**
 * Observe the watchdog.
 *
 * @param {object} params {dataRoot, now}
 * @returns {object} the observation
 */
function observe(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  const heartbeatFile = path.join(dataRoot, 'state', 'controller-watchdog', 'heartbeat.json');
  let heartbeat = null;
  try {
    heartbeat = JSON.parse(fs.readFileSync(heartbeatFile, 'utf8'));
  } catch {
    heartbeat = null;
  }

  return {
    component: COMPONENT,
    // The watchdog is a process: if it has not written a heartbeat, it is
    // either not running or not reaching us. The observation records what
    // is KNOWN and lets the classifier decide.
    processAlive: heartbeat !== null,
    transportReachable: heartbeat !== null,
    targetBusy: false,
    heartbeatAt: heartbeat && heartbeat.at ? heartbeat.at : null,
    now,
    backlogCount: countPending(dataRoot),
    backlogThreshold: 50,
    stateConsistent: true,
    observed_at: new Date(now).toISOString()
  };
}

/**
 * Count the pending events the watchdog has not drained.
 * @param {string} dataRoot
 * @returns {number}
 */
function countPending(dataRoot) {
  let count = 0;
  for (const dir of ['events', 'events/inflight']) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(dataRoot, dir)).filter((f) => f.endsWith('.json'));
    } catch {
      continue;
    }
    count += files.length;
  }
  return count;
}

/**
 * Classify the watchdog's observation.
 * @param {object} observation
 * @returns {object}
 */
function classify(observation) {
  return healthSemantics.classifyObservation(observation);
}

module.exports = {
  COMPONENT,
  observe,
  classify,
  countPending
};
