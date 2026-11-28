#!/usr/bin/env node
'use strict';
/**
 * overview-cli.js
 * ---------------------------------------------------------------------------
 * Viz layer: the read-only overview CLI (V1).
 *
 * Usage:
 *   node src/viz/overview-cli.js            # print the overview as JSON
 *   node src/viz/overview-cli.js --pretty   # pretty-printed
 *
 * The CLI reads and prints. It never writes, never starts and never
 * stops anything.
 *
 * This module is `viz`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V1).
 */

const { DATA_ROOT } = require('../core/paths.js');
const overview = require('./overview.js');

/**
 * The CLI's main.
 * @param {string[]} argv
 * @returns {number} the exit code
 */
function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const pretty = args.includes('--pretty');

  const doc = overview.overview({ dataRoot: DATA_ROOT });
  process.stdout.write(JSON.stringify(doc, null, pretty ? 2 : 0) + '\n');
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
