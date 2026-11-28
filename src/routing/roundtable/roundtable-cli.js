'use strict';
/**
 * roundtable-cli.js
 * ---------------------------------------------------------------------------
 * Routing layer: the roundtable operator entry point.
 *
 * Subcommands:
 *   bind       bind a seat to the meeting by its conversation UUID
 *   signature  build the idempotency signature of a seat's post
 *   verdict    show the meeting's convergence verdict
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../../core/paths.js');
const seatBinding = require('./seat-binding.js');
const signature = require('./signature.js');
const roundtableRunner = require('./roundtable-runner.js');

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
      case 'bind':
        return commandBind(args, out, err);
      case 'signature':
        return commandSignature(args, out, err);
      case 'verdict':
        return commandVerdict(args, out);
      default:
        err('usage: roundtable-cli <bind|signature|verdict> [args]');
        return 2;
    }
  } catch (error) {
    err('ROUNDTABLE_CLI_ERROR:' + (error && error.message ? error.message : String(error)));
    return 1;
  }
}

/** Bind a seat. */
function commandBind(args, out, err) {
  const meetingId = args[0];
  const seat = args[1] ? readJsonArg(args[1]) : null;
  if (!meetingId || !seat) {
    err('usage: roundtable-cli bind <meeting_id> <seat.json>');
    return 2;
  }
  try {
    const table = seatBinding.bindSeat({
      dataRoot: paths.DATA_ROOT,
      meetingId,
      seat
    });
    out(JSON.stringify(table, null, 2));
    return 0;
  } catch (error) {
    err('SEAT_BIND_ERROR:' + error.message);
    return 1;
  }
}

/** Build a signature. */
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

/** Show a meeting's verdict. */
function commandVerdict(args, out) {
  const meetingId = args[0];
  if (!meetingId) throw new Error('MEETING_ID_REQUIRED');
  const runner = roundtableRunner.createRunner({ dataRoot: paths.DATA_ROOT, meetingId });
  const table = seatBinding.loadBinding(paths.DATA_ROOT, meetingId);
  for (const seat of Object.values(table.seats)) runner.bind(seat);
  out(JSON.stringify(runner.verdict({ expectedRounds: Number(args[1]) || 1 }), null, 2));
  return 0;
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
