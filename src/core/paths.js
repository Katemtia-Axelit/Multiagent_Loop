'use strict';

const os = require('node:os');
const path = require('node:path');

/**
 * CODE_ROOT - the root of this repository (code + contracts + tests).
 *             Resolved from this file's location, never hardcoded.
 */
const CODE_ROOT = path.resolve(__dirname, '..', '..');

/**
 * DATA_ROOT - the mutable runtime record tree (tasks / state / dispatches /
 *             collections / reviews / envelopes / events / batch-ledgers).
 *             This is EXTERNAL to the repository: runtime evidence is not
 *             version-controlled. Override with CONTROLLER_LOOP_ROOT.
 */
const DATA_ROOT =
  process.env.CONTROLLER_LOOP_ROOT ||
  path.join(os.homedir(), '.cursor', 'controller-loop');

/**
 * RELOCATABLE_ROOT - the directory the calling module itself lives in.
 *
 * Some modules are COPIED into the data root at runtime (the dispatch worker
 * is spawned from the data root so that it can read and write state next to
 * itself). For those, the "root" is wherever the copy lives, not a global.
 * Resolution order:
 *   1. CONTROLLER_LOOP_ROOT  (explicit relocation)
 *   2. the module's own directory
 *
 * Fixed modules must use DATA_ROOT instead.
 */
const RELOCATABLE_ROOT =
  process.env.CONTROLLER_LOOP_ROOT || __dirname;

/** Cursor agent trace root. Override with CONTROLLER_LOOP_TRACE_ROOT. */
const TRACE_ROOT =
  process.env.CONTROLLER_LOOP_TRACE_ROOT ||
  path.join(os.homedir(), '.cursor', 'agent-traces');

/** Cursor project root. Override with CONTROLLER_LOOP_PROJECTS_ROOT. */
const PROJECTS_ROOT =
  process.env.CONTROLLER_LOOP_PROJECTS_ROOT ||
  path.join(os.homedir(), '.cursor', 'projects');

/** Resolve a path inside the runtime data root. */
const data = (...parts) => path.join(DATA_ROOT, ...parts);

/** Resolve a path inside this repository. */
const code = (...parts) => path.join(CODE_ROOT, ...parts);

module.exports = {
  CODE_ROOT,
  DATA_ROOT,
  RELOCATABLE_ROOT,
  TRACE_ROOT,
  PROJECTS_ROOT,
  data,
  code,
};
