#!/usr/bin/env node
'use strict';
/**
 * health-probe-cli.js
 * ---------------------------------------------------------------------------
 * Watchers layer: the one-shot health probe CLI (V0).
 *
 * Usage:
 *   node src/watchers/health-probe-cli.js           # run the four probes
 *   node src/watchers/health-probe-cli.js --report  # also print the report
 *
 * This is a ONE-SHOT command, not a daemon. Running it produces four
 * observation files under `DATA_ROOT/health/` and exits. The single
 * resident poller remains `controller-activity-watchdog`; this project
 * deliberately does not create a second one.
 *
 * This module is `watchers`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V0).
 */

const { DATA_ROOT } = require('../core/paths.js');
const runner = require('./health-probe-runner.js');
const healthSemantics = require('../core/health-semantics.js');

/**
 * The CLI's main.
 * @param {string[]} argv
 * @returns {number} the exit code
 */
async function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const observations = await runner.run({ dataRoot: DATA_ROOT });
  const payload = {
    ok: true,
    probes: observations.map((o) => ({
      component: o.component,
      state: o.state,
      dimension: o.dimension,
      evidence: o.evidence
    }))
  };
  if (args.includes('--report')) {
    // The aggregate is a pure core function: the watcher layer does not
    // reach sideways into the collect layer to produce a report.
    const aggregate = healthSemantics.aggregate(observations);
    payload.report = {
      total: observations.length,
      overall: aggregate.overall,
      overall_dimension: aggregate.overall_dimension,
      by_dimension: aggregate.by_dimension,
      repair_candidates: aggregate.repair_candidates,
      components: observations.map((o) => ({
        component: o.component,
        state: o.state,
        dimension: o.dimension,
        evidence: o.evidence,
        observed_at: o.observed_at,
        allowed_actions: healthSemantics.allowedActions(o.state)
      }))
    };
  }
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(JSON.stringify({ ok: false, error: String((err && err.message) || err) }) + '\n');
      process.exitCode = 1;
    }
  );
}

module.exports = { main };
