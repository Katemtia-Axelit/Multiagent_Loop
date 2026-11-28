#!/usr/bin/env node
'use strict';
/**
 * repair-cli.js
 * ---------------------------------------------------------------------------
 * Viz layer: the controlled-repair CLI (V2).
 *
 * Usage:
 *   node src/viz/repair-cli.js request <component> <state> <action> [--by <name>]
 *   node src/viz/repair-cli.js evaluate <component> <state> <action> [--auth <file>]
 *
 * `request` BUILDS an authorization for an operator to approve.
 * `evaluate` DECIDES whether a repair may proceed. It never repairs.
 *
 * A refused evaluation is recorded as REPAIR_WITHOUT_AUTHORIZATION in
 * the canonical event stream, so the refusal is visible.
 *
 * This module is `viz`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V2).
 */

const fs = require('node:fs');

const { DATA_ROOT } = require('../core/paths.js');
const repairGate = require('./repair-gate.js');
const repairAudit = require('./repair-audit.js');

/**
 * Read an authorization from a JSON file.
 * @param {string} file
 * @returns {object|null}
 */
function readAuthorization(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The CLI's main.
 * @param {string[]} argv
 * @returns {number} the exit code
 */
function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const [command, component, state, action] = args;

  if (!command || !component || !state || !action) {
    process.stdout.write(JSON.stringify({
      ok: false,
      error: 'USAGE: repair-cli.js request|evaluate <component> <state> <action> [--by <name>] [--auth <file>]'
    }) + '\n');
    return 2;
  }

  if (command === 'request') {
    const byIndex = args.indexOf('--by');
    const requestedBy = byIndex >= 0 ? args[byIndex + 1] : 'operator';
    try {
      const authorization = repairGate.buildRepairRequest({
        component, state, action, requestedBy
      });
      process.stdout.write(JSON.stringify({ ok: true, authorization }, null, 2) + '\n');
      return 0;
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: String((err && err.message) || err) }) + '\n');
      return 1;
    }
  }

  if (command === 'evaluate') {
    const authIndex = args.indexOf('--auth');
    const authorization = authIndex >= 0 ? readAuthorization(args[authIndex + 1]) : null;
    const decision = repairGate.evaluateRepair({
      component, state, action, authorization
    });
    if (!decision.allowed) {
      repairAudit.recordUnauthorized({
        dataRoot: DATA_ROOT, component, state, action, reason: decision.reason
      });
    }
    process.stdout.write(JSON.stringify({ ok: decision.allowed, decision }, null, 2) + '\n');
    return decision.allowed ? 0 : 1;
  }

  process.stdout.write(JSON.stringify({ ok: false, error: 'UNKNOWN_COMMAND:' + command }) + '\n');
  return 2;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(JSON.stringify({ ok: false, error: String((err && err.message) || err) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main, readAuthorization };
