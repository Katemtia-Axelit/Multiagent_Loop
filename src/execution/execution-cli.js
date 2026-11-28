'use strict';
/**
 * execution-cli.js
 * ---------------------------------------------------------------------------
 * Execution layer: the operator entry point.
 *
 * Subcommands:
 *   adapters   survey the adapters and their availability
 *   worktree   create or plan a task's isolated worktree
 *   diff       run the READ-ONLY scope diff gate over a change list
 *
 * There is deliberately NO `merge` and NO `push` subcommand. The merge
 * path is out of scope for this stage: the remote was not ready, and the
 * plan's decision was to implement only the read-only judgement.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.
 */

const fs = require('node:fs');
const path = require('node:path');

const paths = require('../core/paths.js');
const availability = require('./adapter-availability.js');
const worktree = require('./worktree.js');
const scopeDiffCheck = require('./scope-diff-check.js');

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
      case 'adapters':
        return commandAdapters(args, out);
      case 'worktree':
        return commandWorktree(args, out, err);
      case 'diff':
        return commandDiff(args, out, err);
      default:
        err('usage: execution-cli <adapters|worktree|diff> [args]');
        return 2;
    }
  } catch (error) {
    err('EXECUTION_CLI_ERROR:' + (error && error.message ? error.message : String(error)));
    return 1;
  }
}

/** Survey the adapters. */
async function commandAdapters(args, out) {
  const options = args[0] ? readJsonArg(args[0]) : {};
  const result = await availability.survey(options);
  out(JSON.stringify(result, null, 2));
  return 0;
}

/** Plan or create a worktree. */
function commandWorktree(args, out, err) {
  const taskToken = args[0];
  if (!taskToken) throw new Error('TASK_TOKEN_REQUIRED');
  const create = args[1] === 'create';
  if (!create) {
    const plan = worktree.plan({ taskToken });
    out(JSON.stringify(plan, null, 2));
    return 0;
  }
  const result = worktree.create({ taskToken });
  out(JSON.stringify(result, null, 2));
  if (!result.ok) {
    err(result.reason);
    return 1;
  }
  return 0;
}

/** Run the read-only scope diff gate. */
function commandDiff(args, out, err) {
  const scope = readJsonArg(args[0]);
  const changed = args[1] ? readJsonArg(args[1]) : [];
  const repoRoot = args[2] ? path.resolve(args[2]) : paths.CODE_ROOT;
  const verdict = scopeDiffCheck.check({ scope, changedFiles: changed, repoRoot });
  out(scopeDiffCheck.report(verdict));
  const code = scopeDiffCheck.exitCode(verdict);
  if (code !== 0) err('SCOPE_VIOLATION');
  return code;
}

/** Read a JSON argument: a file path, or `-` for stdin. */
function readJsonArg(value) {
  if (!value) throw new Error('JSON_INPUT_REQUIRED');
  const text = value === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(value), 'utf8');
  return JSON.parse(text);
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

module.exports = { main };
