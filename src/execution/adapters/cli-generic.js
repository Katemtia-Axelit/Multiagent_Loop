'use strict';
/**
 * cli-generic.js
 * ---------------------------------------------------------------------------
 * Execution layer: the generic CLI adapter (Codex / Claude Code / agy /
 * OpenCode and friends).
 *
 * This adapter is ARCHITECTURALLY ALLOWED but EXPERIMENTALLY UNVERIFIED on
 * this machine. It has never been run under a controlled experiment here,
 * so it reports `UNVERIFIED_NO_EXPERIMENT` - CONSTANTLY.
 *
 * The point of the constant is that it cannot be forgotten. A generic
 * "shell out to whatever is on PATH" adapter that reports READY would
 * silently dispatch work to an unknown carrier with an unknown write
 * semantics. The gate is: architecture may accept the adapter, but the
 * availability must stay UNVERIFIED until a controlled experiment has left
 * evidence.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.1.
 */

/** The adapter id. */
const ADAPTER_ID = 'cli-generic';

/** The capabilities this adapter declares. */
const CAPABILITIES = {
  submit: true,
  collect: true,
  cancel: false,
  probe: true,
  model_select: false,
  workspace_bind: true
};

/** The reason this adapter always reports. */
const REASON = 'UNVERIFIED_NO_EXPERIMENT';

/**
 * Probe the adapter.
 *
 * The answer does not depend on anything: no observation can turn this
 * adapter READY until an experiment record exists.
 *
 * @returns {Promise<{id, ready, reason, checked_at, evidence_ref}>}
 */
async function probe() {
  return {
    id: ADAPTER_ID,
    ready: false,
    reason: REASON,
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
  REASON,
  probe,
  availability
};
