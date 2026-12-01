'use strict';
/**
 * cursor-ide-cdp.js
 * ---------------------------------------------------------------------------
 * Execution layer: the Cursor IDE CDP adapter.
 *
 * This is the ONLY carrier that has ever run a formal worker on this
 * machine, and it is the default. The adapter's job is NOT to reimplement
 * the dispatch chain - the existing `cursor-primary-task-runner.js` chain
 * does that - but to describe what this carrier can do and to answer
 * whether it is ready right now.
 *
 * The adapter is READ-ONLY with respect to the repository: it declares
 * capabilities and reports availability. The actual dispatch happens
 * through the existing runner.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.1.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const healthSemantics = require('../../core/health-semantics.js');

/** The adapter id. */
const ADAPTER_ID = 'cursor-ide-cdp';

/** The capabilities this adapter declares. */
const CAPABILITIES = {
  submit: true,
  collect: true,
  cancel: false,
  probe: true,
  model_select: true,
  workspace_bind: true
};

/** The CDP port the primary Cursor instance listens on (`PrimaryCursorCDPDriver`). */
const DEFAULT_CDP_PORT = 41383;

/**
 * Is something listening on a loopback port?
 *
 * This is a read-only probe: it opens a connection and closes it again.
 *
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function portListening(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}

/**
 * Probe the adapter's readiness.
 *
 * @param {object} options {port, runnerPath, workspaceRef}
 * @returns {Promise<{id, ready, reason, checked_at, evidence_ref}>}
 */
async function probe(options = {}) {
  const port = Number.isInteger(options.port) ? options.port : DEFAULT_CDP_PORT;
  const listening = await portListening(port);
  if (!listening) {
    return {
      id: ADAPTER_ID,
      ready: false,
      reason: 'CDP_PORT_CLOSED',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  return {
    id: ADAPTER_ID,
    ready: true,
    reason: 'READY',
    checked_at: new Date().toISOString(),
    evidence_ref: 'cdp:127.0.0.1:' + port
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

/**
 * The health classification of the carrier.
 *
 * @param {object} observation {processAlive, transportReachable, targetBusy, ...}
 * @returns {object}
 */
function health(observation) {
  return healthSemantics.classifyObservation(observation);
}

/**
 * Submit a task.
 *
 * The dispatch is delegated to the existing runner chain rather than
 * reimplemented here. The adapter records the reference and hands the
 * caller back to the runner's own contract.
 *
 * @param {object} envelope
 * @param {object} options {codeRoot}
 * @returns {object} {ok, external_id, receipt_ref, runner}
 */
function submit(envelope, options = {}) {
  const e = envelope || {};
  if (!e.identity || !e.identity.task_token) {
    return { ok: false, reason: 'SUBMIT_REQUIRES_TASK_TOKEN', external_id: null, receipt_ref: null };
  }
  const codeRoot = options.codeRoot || process.cwd();
  const runner = path.join(codeRoot, 'src', 'driver', 'cursor-primary-task-runner.js');
  return {
    ok: true,
    external_id: e.identity.task_token,
    receipt_ref: 'dispatches/' + e.identity.task_token + '.json',
    runner
  };
}

/**
 * Collect the outcome.
 *
 * @param {string} externalId
 * @param {object} options {dataRoot}
 * @returns {object} {status, artifacts[], transcript_ref}
 */
function collect(externalId, options = {}) {
  const dataRoot = options.dataRoot;
  if (!dataRoot) return { status: 'UNKNOWN', artifacts: [], transcript_ref: null };
  const collectionFile = path.join(dataRoot, 'collections', String(externalId) + '.json');
  try {
    const record = JSON.parse(fs.readFileSync(collectionFile, 'utf8'));
    return {
      status: record.status || 'COLLECTED',
      artifacts: Array.isArray(record.artifacts) ? record.artifacts : [],
      transcript_ref: record.transcript_ref || null
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'NOT_FOUND', artifacts: [], transcript_ref: null };
    throw error;
  }
}

module.exports = {
  ADAPTER_ID,
  CAPABILITIES,
  DEFAULT_CDP_PORT,
  portListening,
  probe,
  availability,
  health,
  submit,
  collect
};
