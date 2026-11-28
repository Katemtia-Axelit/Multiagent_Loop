'use strict';
/**
 * health-probe-relay.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the visible-tab relay's health probe.
 *
 * The relay is a TRANSPORT. Its characteristic failure is that the
 * transport does not answer while the process is perfectly alive - the
 * extension is not focused, the tab is not visible, the channel is
 * silent. That failure is TRANSPORT_UNREACHABLE, and it NEVER
 * authorizes a restart: restarting a live-but-silent relay destroys a
 * working session.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.3.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');

/** The component name. */
const COMPONENT = 'relay';

/**
 * Observe the relay.
 *
 * @param {object} params {dataRoot, now}
 * @returns {object}
 */
function observe(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  const observedFile = path.join(dataRoot, 'state', 'visible-extension', 'last-tab-observed.json');
  let observed = null;
  try {
    observed = JSON.parse(fs.readFileSync(observedFile, 'utf8'));
  } catch {
    observed = null;
  }

  const journalDir = path.join(dataRoot, 'state', 'visible-extension');
  const journalFiles = listFiles(journalDir);

  // The relay has proven it is alive if it has ever written its journal.
  const alive = journalFiles.length > 0;

  // The transport is reachable if it has observed a tab recently. The
  // relay's own heartbeat is the extension's observation record.
  const heartbeatAt = observed && observed.at ? observed.at : null;
  const transportReachable = heartbeatAt ? ageOf(heartbeatAt, now) < healthSemantics.HEARTBEAT_TIMEOUT_MS : false;

  return {
    component: COMPONENT,
    processAlive: alive,
    transportReachable,
    targetBusy: false,
    heartbeatAt,
    now,
    backlogCount: 0,
    backlogThreshold: 50,
    stateConsistent: true,
    observed_at: new Date(now).toISOString()
  };
}

/**
 * List JSON files in a directory.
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
 * The age of a timestamp in milliseconds.
 * @param {string} iso
 * @param {number} now
 * @returns {number}
 */
function ageOf(iso, now) {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return Infinity;
  return Math.max(0, now - parsed);
}

/**
 * Classify the relay's observation.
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
  listFiles
};
