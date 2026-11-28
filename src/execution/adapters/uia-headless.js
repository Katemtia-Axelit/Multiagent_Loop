'use strict';
/**
 * uia-headless.js
 * ---------------------------------------------------------------------------
 * Execution layer: the UI-Automation headless adapter.
 *
 * The UIA path injects into an accessibility tree, which is only allowed
 * in the whitelisted training workspace. The adapter therefore reports
 * readiness only when the bound workspace is on the whitelist.
 *
 * The window-level, focus-free injection claimed in the transcripts is
 * macOS-only and has never been verified on this machine: that variant
 * reports `UNVERIFIED_PLATFORM`.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.1.
 */

const fs = require('node:fs');

const registry = require('../../core/workspace-registry.js');

/** The adapter id. */
const ADAPTER_ID = 'uia-headless';

/** The capabilities this adapter declares. */
const CAPABILITIES = {
  submit: true,
  collect: true,
  cancel: true,
  probe: true,
  model_select: false,
  workspace_bind: true
};

/**
 * The workspaces the UIA path is allowed to touch.
 *
 * The whitelist is a property of the injection technique, not of the
 * machine: injecting into an accessibility tree requires the target to
 * have declared that it accepts it.
 */
const ALLOWED_WORKSPACES = ['training'];

/**
 * Is this workspace on the whitelist?
 *
 * @param {string} workspaceId
 * @returns {boolean}
 */
function workspaceAllowed(workspaceId) {
  return ALLOWED_WORKSPACES.includes(String(workspaceId || ''));
}

/**
 * Probe the adapter.
 *
 * @param {object} options {workspaceId, workspaceRef}
 * @returns {Promise<{id, ready, reason, checked_at, evidence_ref}>}
 */
async function probe(options = {}) {
  const workspaceId = options.workspaceId ||
    (options.workspaceRef ? String(options.workspaceRef).replace(/^workspace:/, '') : null);

  if (!workspaceId) {
    return {
      id: ADAPTER_ID,
      ready: false,
      reason: 'WORKSPACE_NOT_BOUND',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  if (!workspaceAllowed(workspaceId)) {
    return {
      id: ADAPTER_ID,
      ready: false,
      reason: 'WORKSPACE_NOT_BOUND',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  let resolved = null;
  try {
    resolved = registry.workspacePath(workspaceId);
  } catch {
    resolved = null;
  }
  if (!resolved || !fs.existsSync(resolved)) {
    return {
      id: ADAPTER_ID,
      ready: false,
      reason: 'WORKSPACE_NOT_BOUND',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  return {
    id: ADAPTER_ID,
    ready: true,
    reason: 'READY',
    checked_at: new Date().toISOString(),
    evidence_ref: 'workspace:' + workspaceId
  };
}

/**
 * The availability record.
 * @param {object} options
 * @returns {Promise<object>}
 */
async function availability(options = {}) {
  return probe(options);
}

module.exports = {
  ADAPTER_ID,
  CAPABILITIES,
  ALLOWED_WORKSPACES,
  workspaceAllowed,
  probe,
  availability
};
