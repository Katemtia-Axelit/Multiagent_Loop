#!/usr/bin/env node
'use strict';
/**
 * gui-cli.js
 * ---------------------------------------------------------------------------
 * Viz layer: the GUI's CLI fallback (V3, #15).
 *
 * The GUI is a convenience. The CLI is the guarantee. This command
 * prints exactly the same snapshot the GUI renders, so an operator can
 * fall back to the terminal when the window is closed, the screen is
 * busy, or the GUI itself is the thing that is broken.
 *
 * Usage:
 *   node src/viz/gui-cli.js                 # the whole snapshot
 *   node src/viz/gui-cli.js comp            # V-COMP
 *   node src/viz/gui-cli.js flow            # V-FLOW
 *   node src/viz/gui-cli.js abs             # V-ABS
 *   node src/viz/gui-cli.js diag            # V-DIAG
 *   node src/viz/gui-cli.js --pretty        # pretty-printed
 *
 * It reads and prints. It never writes, never starts and never stops
 * anything.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §4.1 (#15).
 */

const { DATA_ROOT } = require('../core/paths.js');
const guiSnapshot = require('./gui-snapshot.js');

/** The view commands and the builder each one calls. */
const VIEW_COMMANDS = {
  comp: 'componentView',
  flow: 'flowView',
  abs: 'abstractionView',
  diag: 'diagnosisView'
};

/**
 * The CLI's main.
 *
 * @param {string[]} argv
 * @returns {number} the exit code
 */
function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const pretty = args.includes('--pretty');
  const command = args.find((a) => !a.startsWith('--'));

  let payload;
  if (!command) {
    payload = guiSnapshot.snapshot({ dataRoot: DATA_ROOT });
  } else if (VIEW_COMMANDS[command]) {
    payload = guiSnapshot[VIEW_COMMANDS[command]](DATA_ROOT);
  } else {
    process.stdout.write(JSON.stringify({
      ok: false,
      error: 'USAGE: gui-cli.js [comp|flow|abs|diag] [--pretty]'
    }) + '\n');
    return 2;
  }

  process.stdout.write(JSON.stringify(payload, null, pretty ? 2 : 0) + '\n');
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

module.exports = { main, VIEW_COMMANDS };
