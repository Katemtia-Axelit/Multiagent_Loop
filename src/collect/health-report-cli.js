#!/usr/bin/env node
'use strict';
/**
 * health-report-cli.js
 * ---------------------------------------------------------------------------
 * Collect layer: the health report CLI (V0).
 *
 * Usage:
 *   node src/collect/health-report-cli.js           # JSON
 *   node src/collect/health-report-cli.js --pretty  # pretty-printed
 *
 * The CLI prints the eight-state verdict of each of the four components
 * together with its evidence. It never starts, restarts or stops
 * anything: a diagnosis that heals the system cannot be used to
 * diagnose the system.
 *
 * This module is `collect`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V0).
 */

const { DATA_ROOT } = require('../core/paths.js');
const healthReport = require('./health-report.js');

/**
 * The CLI's main.
 * @param {string[]} argv
 * @returns {number} the exit code
 */
function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const pretty = args.includes('--pretty');
  const report = healthReport.report({ dataRoot: DATA_ROOT });
  process.stdout.write(JSON.stringify(report, null, pretty ? 2 : 0) + '\n');
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(JSON.stringify({ ok: false, error: String((err && err.message) || err) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main };
