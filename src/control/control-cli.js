'use strict';
/**
 * control-cli.js
 * ---------------------------------------------------------------------------
 * The control layer's operator entry point.
 *
 * Subcommands:
 *   capsule     build a ContextCapsule from a JSON draft
 *   synthesize  turn a capsule plus a routing decision into an envelope
 *   prompt      build the execution prompt for an envelope
 *   approve     evaluate the golden window and record a decision
 *   fact        commit a fact proposal (the only writer of facts/)
 *   facts       show the store status
 *
 * Every path is resolved through `core/paths.js`; no absolute path is
 * written here.
 *
 * This module is `control`. See PLAN_MULTIAGENT_LOOP.md §3.1.
 */

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const capsuleBuilder = require('./capsule.js');
const contractSynthesis = require('./contract-synthesis.js');
const promptBuilder = require('./prompt-builder.js');
const approvalGate = require('./approval-gate.js');
const factsCommit = require('./facts-commit.js');
const envelopeV4 = require('../core/envelope-v4.js');

/**
 * Run the CLI.
 * @param {string[]} argv
 * @param {object} io {out, err}
 * @returns {number} the exit code
 */
function main(argv, io = {}) {
  const out = io.out || ((text) => process.stdout.write(text + '\n'));
  const err = io.err || ((text) => process.stderr.write(text + '\n'));
  const args = argv.slice();
  const command = args.shift();

  try {
    switch (command) {
      case 'capsule':
        return commandCapsule(args, out, err);
      case 'synthesize':
        return commandSynthesize(args, out, err);
      case 'prompt':
        return commandPrompt(args, out, err);
      case 'approve':
        return commandApprove(args, out, err);
      case 'fact':
        return commandFact(args, out, err);
      case 'facts':
        return commandFacts(args, out, err);
      default:
        err('usage: control-cli <capsule|synthesize|prompt|approve|fact|facts> [args]');
        return 2;
    }
  } catch (error) {
    err('CONTROL_CLI_ERROR:' + (error && error.message ? error.message : String(error)));
    return 1;
  }
}

/** Build a capsule from a draft file (or stdin with `-`). */
function commandCapsule(args, out, err) {
  const draft = readJsonArg(args[0]);
  const { capsule, issues } = capsuleBuilder.buildCapsule(draft);
  if (issues.length) {
    for (const issue of issues) err('CAPSULE_ISSUE:' + issue);
  }
  out(JSON.stringify({ capsule, issues, bytes: capsuleBuilder.capsuleBytes(capsule) }, null, 2));
  return issues.length ? 1 : 0;
}

/** Synthesize an envelope from a capsule file plus a routing file. */
function commandSynthesize(args, out, err) {
  const capsule = readJsonArg(args[0]);
  const routing = args[1] ? readJsonArg(args[1]) : null;
  const identity = args[2] ? readJsonArg(args[2]) : {};
  const isolation = args[3] ? readJsonArg(args[3]) : {};
  const { envelope, issues } = contractSynthesis.synthesizeContract({
    capsule, routing, identity, isolation
  });
  if (issues.length) {
    for (const issue of issues) err('ENVELOPE_ISSUE:' + issue);
  }
  out(JSON.stringify({ envelope, issues }, null, 2));
  return issues.length ? 1 : 0;
}

/** Build the execution prompt for an envelope file. */
function commandPrompt(args, out, err) {
  const envelope = readJsonArg(args[0]);
  const capsule = args[1] ? readJsonArg(args[1]) : null;
  const prompt = promptBuilder.buildExecutionPrompt(envelope, capsule);
  out(prompt);
  return 0;
}

/** Evaluate the golden window for a capsule plus routing decision. */
function commandApprove(args, out, err) {
  const capsule = readJsonArg(args[0]);
  const routing = args[1] ? readJsonArg(args[1]) : {};
  const verdict = approvalGate.evaluateApproval({ capsule, routing });
  out(JSON.stringify(verdict, null, 2));
  if (verdict.required && !verdict.approved) {
    err('APPROVAL_REQUIRED');
    return 3;
  }
  return 0;
}

/** Commit a fact proposal. */
function commandFact(args, out, err) {
  const proposal = readJsonArg(args[0]);
  const result = factsCommit.commitFact({
    dataRoot: paths.DATA_ROOT,
    proposal,
    raisedBy: args[1] || 'control-cli',
    round: Number.isInteger(Number(args[2])) ? Number(args[2]) : 0
  });
  out(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

/** Show the fact store status. */
function commandFacts(args, out) {
  const status = factsCommit.storeStatus(paths.DATA_ROOT);
  out(JSON.stringify(status, null, 2));
  return status.ok ? 0 : 1;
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

module.exports = { main, envelopeV4 };
