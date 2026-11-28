'use strict';
/**
 * health-probe-reconciler.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the late-handoff reconciler's health probe.
 *
 * The reconciler is a process that consumes late completions and
 * reconciles them against the dispatch records. Its failure mode of
 * interest is not "the process died" but "the reconciler is alive and
 * the state it maintains disagrees with the records" - a business
 * dimension problem that a process check would report as HEALTHY.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.3.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');

/** The component name. */
const COMPONENT = 'reconciler';

/**
 * Observe the reconciler.
 *
 * @param {object} params {dataRoot, now}
 * @returns {object}
 */
function observe(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  const stateDir = path.join(dataRoot, 'state', 'cursor-focus-free');
  const lateDir = path.join(dataRoot, 'state', 'late-completions');

  const stateFiles = listFiles(stateDir);
  const lateFiles = listFiles(lateDir);

  // The reconciler has produced output if it has ever written a state
  // file. Without one we know nothing about it: that is UNKNOWN, and it
  // is NOT evidence of a dead process (the process may simply never have
  // had anything to reconcile).
  const alive = stateFiles.length > 0 || lateFiles.length > 0;

  // Consistency: the reconciler's own state must agree with the canonical
  // event stream. A mismatch means the records disagree - a business
  // dimension failure that a process check would call HEALTHY.
  const stateConsistent = checkConsistency(dataRoot, stateDir, lateDir);

  return {
    component: COMPONENT,
    processAlive: alive,
    transportReachable: alive,
    targetBusy: false,
    heartbeatAt: latestMtime([stateDir, lateDir]),
    now,
    backlogCount: lateFiles.length,
    backlogThreshold: 50,
    stateConsistent,
    observed_at: new Date(now).toISOString()
  };
}

/**
 * List the JSON files in a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function listFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
}

/**
 * The most recent modification time among the files in two directories,
 * as an ISO string.
 * @param {string[]} dirs
 * @returns {string|null}
 */
function latestMtime(dirs) {
  let latest = 0;
  for (const dir of dirs) {
    for (const name of listFiles(dir)) {
      try {
        const stat = fs.statSync(path.join(dir, name));
        latest = Math.max(latest, stat.mtimeMs);
      } catch {
        // A file that vanished between listing and stat is not evidence.
      }
    }
  }
  return latest ? new Date(latest).toISOString() : null;
}

/**
 * Check whether the reconciler's records agree with the event stream.
 *
 * The canonical truth is the event stream. A late completion that the
 * reconciler holds in its own state but that the event stream has never
 * recorded is a genuine disagreement between the records.
 *
 * @param {string} dataRoot
 * @param {string} stateDir
 * @param {string} lateDir
 * @returns {boolean}
 */
function checkConsistency(dataRoot, stateDir, lateDir) {
  const eventDir = path.join(dataRoot, 'events');
  const recorded = new Set();
  let files = [];
  try {
    files = fs.readdirSync(eventDir).filter((f) => f.endsWith('.json'));
  } catch {
    files = [];
  }
  for (const file of files) {
    try {
      const event = JSON.parse(fs.readFileSync(path.join(eventDir, file), 'utf8'));
      if (event && typeof event.task_token === 'string') recorded.add(event.task_token);
    } catch {
      // Unparseable events are a different problem, not a
      // reconciliation inconsistency.
    }
  }
  for (const name of listFiles(lateDir).concat(listFiles(stateDir))) {
    let payload = null;
    try {
      payload = JSON.parse(fs.readFileSync(path.join(lateDir, name), 'utf8'));
    } catch {
      try {
        payload = JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8'));
      } catch {
        continue;
      }
    }
    const token = payload && (payload.task_token || payload.token);
    if (typeof token === 'string' && token.length > 0 && recorded.size > 0) {
      if (!recorded.has(token)) return false;
    }
  }
  return true;
}

/**
 * Classify the reconciler's observation.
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
  listFiles,
  checkConsistency
};
