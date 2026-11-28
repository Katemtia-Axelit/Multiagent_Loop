'use strict';
/**
 * health-report.js
 * ---------------------------------------------------------------------------
 * Collect layer: the read-only health report.
 *
 * The report aggregates the observations of the four health probes into
 * the unified eight-state model. It is a VIEW: it reads the existing
 * `DATA_ROOT` sources and writes nothing.
 *
 * The whole point of the eight-state model is that the dimension is
 * visible. "The process is gone" and "the channel is quiet" are different
 * problems with different safe responses, and a report that flattens
 * them into FAIL is what leads an observer to restart a healthy process.
 *
 * This module is `collect`. See PLAN_MULTIAGENT_LOOP.md §3.3.3 and §4.5.
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');

/**
 * The health observation file of a component.
 * @param {string} dataRoot
 * @param {string} component
 * @returns {string}
 */
function observationFile(dataRoot, component) {
  const safe = String(component || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(dataRoot, 'health', safe + '.json');
}

/**
 * Read one component's observation.
 * @param {string} dataRoot
 * @param {string} component
 * @returns {object|null}
 */
function readObservation(dataRoot, component) {
  try {
    return JSON.parse(fs.readFileSync(observationFile(dataRoot, component), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The components the report knows about.
 *
 * These are the four probes of V0: the watchdog, the reconciler, the
 * relay and the dev environment.
 */
const COMPONENTS = ['watchdog', 'reconciler', 'relay', 'dev-env'];

/**
 * Build the health report.
 *
 * @param {object} params {dataRoot, components}
 * @returns {object}
 */
function report(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const components = Array.isArray(p.components) ? p.components : COMPONENTS;

  const entries = [];
  for (const component of components) {
    const observation = readObservation(dataRoot, component);
    if (!observation) {
      // No observation is UNKNOWN, not HEALTHY. An observer that has never
      // looked must not claim the system is fine.
      entries.push({
        component,
        state: 'UNKNOWN',
        dimension: 'none',
        evidence: ['no observation recorded'],
        observed_at: null,
        allowed_actions: healthSemantics.allowedActions('UNKNOWN')
      });
      continue;
    }
    const classified = classifyStored(observation);
    entries.push({
      component,
      state: classified.state,
      dimension: classified.dimension,
      evidence: classified.evidence,
      observed_at: observation.observed_at || observation.checked_at || null,
      allowed_actions: healthSemantics.allowedActions(classified.state)
    });
  }

  const worst = worstOf(entries);

  return {
    total: entries.length,
    overall: worst.state,
    overall_dimension: worst.dimension,
    by_dimension: healthSemantics.aggregate(entries).by_dimension,
    components: entries,
    // A component that authorizes a restart is called out separately: it
    // is the one an operator may act on.
    repair_candidates: healthSemantics.aggregate(entries).repair_candidates
  };
}

/**
 * Classify a stored observation.
 *
 * The stored record already carries a classification; it is recomputed
 * here from the raw observation so that the report never depends on a
 * stale verdict written by an older probe.
 *
 * @param {object} observation
 * @returns {object}
 */
function classifyStored(observation) {
  if (observation && typeof observation.state === 'string' &&
      healthSemantics.HEALTH_STATES.includes(observation.state)) {
    return {
      state: observation.state,
      dimension: observation.dimension || 'none',
      evidence: Array.isArray(observation.evidence) ? observation.evidence : []
    };
  }
  return healthSemantics.classifyObservation(observation);
}

/**
 * The worst state of a set.
 *
 * The ordering is by DIMENSION first, because a business-dimension
 * problem (an inconsistent state) is more actionable than a missing
 * heartbeat, and a missing process is more actionable than both.
 *
 * @param {Array<object>} entries
 * @returns {object}
 */
function worstOf(entries) {
  const order = [
    'HEALTHY', 'UNKNOWN', 'BACKLOG_ACCUMULATING', 'TARGET_BUSY',
    'HEARTBEAT_EXPIRED', 'TRANSPORT_UNREACHABLE', 'STATE_INCONSISTENT', 'PROCESS_EXITED'
  ];
  let worst = { state: 'UNKNOWN', dimension: 'none' };
  let worstIndex = -1;
  for (const entry of entries) {
    const index = order.indexOf(entry.state);
    if (index > worstIndex) {
      worstIndex = index;
      worst = { state: entry.state, dimension: entry.dimension };
    }
  }
  return worst;
}

module.exports = {
  COMPONENTS,
  observationFile,
  readObservation,
  classifyStored,
  report,
  worstOf
};
