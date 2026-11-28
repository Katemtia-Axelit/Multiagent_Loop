'use strict';
/**
 * health-probe-dev-env.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the development environment's health probe.
 *
 * The dev environment is the layer beneath everything: the browser
 * instance, the CDP port, the proxy. If it is down, EVERY component
 * will look broken - but the correct diagnosis is "the environment is
 * down", not "the watchers are broken". Reporting the dimension is the
 * whole point of the eight-state model.
 *
 * The probe is strictly read-only: it opens a TCP connection to the
 * loopback CDP port and reports whether something answered. It never
 * starts, restarts or kills anything.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.3.3.
 */

const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');

/** The component name. */
const COMPONENT = 'dev-env';

/** The default CDP port of the primary Cursor instance. */
const DEFAULT_CDP_PORT = 41381;

/**
 * Is something listening on a loopback port?
 *
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function portListening(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* already gone */ }
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}

/**
 * Observe the development environment.
 *
 * @param {object} params {dataRoot, now, port}
 * @returns {Promise<object>}
 */
async function observe(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const now = Number.isFinite(p.now) ? p.now : Date.now();
  const port = Number.isInteger(p.port) ? p.port : DEFAULT_CDP_PORT;

  const listening = await portListening(port);

  // The dev environment is also evidenced by the proxy trust state file
  // the dev-env scripts maintain, when present.
  const trustFile = path.join(dataRoot, 'state', 'dev-env', 'clash-trust.json');
  let trustRecorded = false;
  try {
    fs.accessSync(trustFile);
    trustRecorded = true;
  } catch {
    trustRecorded = false;
  }

  return {
    component: COMPONENT,
    processAlive: listening,
    transportReachable: listening,
    targetBusy: false,
    heartbeatAt: null,
    now,
    backlogCount: 0,
    backlogThreshold: 50,
    stateConsistent: true,
    evidence_ref: 'cdp:127.0.0.1:' + port,
    trust_recorded: trustRecorded,
    observed_at: new Date(now).toISOString()
  };
}

/**
 * Classify the dev-env observation.
 * @param {object} observation
 * @returns {object}
 */
function classify(observation) {
  return healthSemantics.classifyObservation(observation);
}

module.exports = {
  COMPONENT,
  DEFAULT_CDP_PORT,
  portListening,
  observe,
  classify
};
