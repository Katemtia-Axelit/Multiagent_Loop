'use strict';
/**
 * route-cli.js
 * ---------------------------------------------------------------------------
 * Routing layer: the operator entry point.
 *
 * Subcommands:
 *   decide    make a routing decision for an envelope
 *   plan      print the phase plan for a routing decision
 *   budget    show a batch's declared-versus-observed budget ledger
 *   signature build a roundtable idempotency signature
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.
 */

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const route = require('./route.js');
const budgetLedger = require('./budget-ledger.js');
const signature = require('./roundtable/signature.js');

/**
 * Run the CLI.
 * @param {string[]} argv
 * @param {object} io {out, err}
 * @returns {number} exit code
 */
function main(argv, io = {}) {
  const out = io.out || ((text) => process.stdout.write(text + '\n'));
  const err = io.err || ((text) => process.stderr.write(text + '\n'));
  const args = argv.slice();
  const command = args.shift();

  try {
    switch (command) {
      case 'decide':
        return commandDecide(args, out, err);
      case 'plan':
        return commandPlan(args, out);
      case 'budget':
        return commandBudget(args, out);
      case 'signature':
        return commandSignature(args, out, err);
      default:
        err('usage: route-cli <decide|plan|budget|signature> [args]');
        return 2;
    }
  } catch (error) {
    err('ROUTE_CLI_ERROR:' + (error && error.message ? error.message : String(error)));
    return 1;
  }
}

/** Make a routing decision for an envelope file. */
function commandDecide(args, out, err) {
  const envelope = readJsonArg(args[0]);
  const options = args[1] ? readJsonArg(args[1]) : {};
  const decision = route.route({
    envelope,
    registry: options.registry || null,
    requestedCarrier: options.requestedCarrier || null,
    perTurnMinutes: options.perTurnMinutes,
    tierOverride: options.tierOverride,
    tierOverrideReason: options.tierOverrideReason,
    roundtableApproved: options.roundtableApproved
  });
  out(JSON.stringify(decision, null, 2));
  if (!decision.adapter && options.registry) {
    err('NO_ADAPTER_AVAILABLE');
    return 1;
  }
  return 0;
}

/** Print the phase plan for an envelope plus seats file. */
function commandPlan(args, out) {
  const envelope = readJsonArg(args[0]);
  const seats = args[1] ? readJsonArg(args[1]) : [];
  const decision = route.route({ envelope });
  const plan = route.plan(decision, envelope, seats);
  out(JSON.stringify(plan, null, 2));
  return 0;
}

/** Show a batch's budget ledger. */
function commandBudget(args, out) {
  const batchId = args[0];
  if (!batchId) throw new Error('BATCH_ID_REQUIRED');
  out(JSON.stringify(budgetLedger.summarize(paths.DATA_ROOT, batchId), null, 2));
  return 0;
}

/** Build a roundtable signature. */
function commandSignature(args, out, err) {
  const parts = readJsonArg(args[0]);
  try {
    out(signature.buildSignature(parts));
    return 0;
  } catch (error) {
    err('SIGNATURE_ERROR:' + error.message);
    return 1;
  }
}

/** Read a JSON argument: a file path, or `-` for stdin. */
function readJsonArg(value) {
  if (!value) throw new Error('JSON_INPUT_REQUIRED');
  const text = value === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(value), 'utf8');
  return JSON.parse(text);
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { main };
