'use strict';
/**
 * health-probe-runner.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the probe runner.
 *
 * The runner executes the four probes and records their observations
 * under `DATA_ROOT/health/`. It is the ONLY writer of that directory.
 *
 * It starts, restarts and kills NOTHING. The runner's entire output is
 * four JSON observation files. That is what "minimal read-only
 * diagnostics" means: an observer that mutates the system it observes
 * cannot be distinguished from the fault it is meant to report.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V0).
 */

const fs = require('node:fs');
const path = require('node:path');

const watchdogProbe = require('./health-probe-watchdog.js');
const reconcilerProbe = require('./health-probe-reconciler.js');
const relayProbe = require('./health-probe-relay.js');
const devEnvProbe = require('./health-probe-dev-env.js');

/** The probes, in report order. */
const PROBES = [watchdogProbe, reconcilerProbe, relayProbe, devEnvProbe];

/**
 * The observation file of a component.
 * @param {string} dataRoot
 * @param {string} component
 * @returns {string}
 */
function observationFile(dataRoot, component) {
  const safe = String(component || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(dataRoot, 'health', safe + '.json');
}

/**
 * Write an observation atomically.
 * @param {string} file
 * @param {object} payload
 */
function writeObservation(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(temp, file);
}

/**
 * Run every probe and record the observations.
 *
 * @param {object} params {dataRoot, now}
 * @returns {Promise<Array<object>>} the observations
 */
async function run(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  const observations = [];
  for (const probe of PROBES) {
    let observation;
    try {
      observation = await probe.observe({ dataRoot, now });
    } catch (err) {
      // A probe that throws has produced NO evidence. Reporting it as
      // HEALTHY would be a lie; reporting it as a crash would be an
      // overstatement. It is UNKNOWN with the error as evidence.
      observation = {
        component: probe.COMPONENT,
        processAlive: undefined,
        transportReachable: undefined,
        targetBusy: undefined,
        heartbeatAt: null,
        now,
        backlogCount: 0,
        backlogThreshold: 50,
        stateConsistent: undefined,
        observed_at: new Date(now).toISOString(),
        probe_error: String((err && err.message) || err)
      };
    }
    const classified = probe.classify(observation);
    const record = {
      component: probe.COMPONENT,
      state: classified.state,
      dimension: classified.dimension,
      evidence: classified.evidence,
      observation,
      observed_at: observation.observed_at
    };
    writeObservation(observationFile(dataRoot, probe.COMPONENT), record);
    observations.push(record);
  }
  return observations;
}

module.exports = {
  PROBES,
  observationFile,
  writeObservation,
  run
};
