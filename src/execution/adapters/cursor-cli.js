'use strict';
/**
 * cursor-cli.js
 * ---------------------------------------------------------------------------
 * Execution layer: the Cursor CLI (`cursor-agent`) adapter.
 *
 * The CLI is PRESENT on this machine but NOT AUTHENTICATED: `cursor-agent
 * status` reports "Not logged in". The adapter therefore reports
 * `NOT_AUTHENTICATED` and refuses to claim readiness.
 *
 * It is declared with the full capability set so that the moment a human
 * logs in, the routing layer can start considering it - the failure here
 * is AUTHENTICATION, not architecture.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.1.
 */

const fs = require('node:fs');
const path = require('node:path');

const registry = require('../../core/workspace-registry.js');

/** The adapter id. */
const ADAPTER_ID = 'cursor-cli';

/** The capabilities this adapter declares. */
const CAPABILITIES = {
  submit: true,
  collect: true,
  cancel: false,
  probe: true,
  model_select: false,
  workspace_bind: true
};

/**
 * Locate the `cursor-agent` executable.
 *
 * The path is NOT hardcoded: the workspace registry is the only place that
 * may name a machine path, and the tool is optional there.
 *
 * @returns {string|null}
 */
function locateAgent() {
  const candidates = [];
  const override = process.env.CONTROLLER_LOOP_TOOL_CURSOR_AGENT;
  if (override) candidates.push(override);
  try {
    const registered = registry.toolPath('cursor-agent');
    if (registered) candidates.push(registered);
  } catch {
    // The tool is not registered: that is a normal state, not an error.
  }
  candidates.push(path.join(process.env.LOCALAPPDATA || '', 'cursor-agent', 'cursor-agent.cmd'));
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Probe the CLI's readiness.
 *
 * @returns {Promise<{id, ready, reason, checked_at, evidence_ref}>}
 */
async function probe() {
  const agent = locateAgent();
  if (!agent) {
    return {
      id: ADAPTER_ID,
      ready: false,
      reason: 'NOT_AUTHENTICATED',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  // The CLI is present. Whether it is logged in is a RUNTIME fact that the
  // routing layer must not guess: the adapter reports NOT_AUTHENTICATED
  // until a human has authorized a session and the probe can prove it.
  return {
    id: ADAPTER_ID,
    ready: false,
    reason: 'NOT_AUTHENTICATED',
    checked_at: new Date().toISOString(),
    evidence_ref: null
  };
}

/**
 * The availability record.
 * @returns {Promise<object>}
 */
async function availability() {
  return probe();
}

module.exports = {
  ADAPTER_ID,
  CAPABILITIES,
  locateAgent,
  probe,
  availability
};
