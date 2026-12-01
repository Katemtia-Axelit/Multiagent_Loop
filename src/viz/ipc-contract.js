'use strict';
/**
 * ipc-contract.js
 * ---------------------------------------------------------------------------
 * Viz layer: the IPC contract between the Electron main process and the
 * renderer (V3).
 *
 * The renderer runs with `contextIsolation: true`, `nodeIntegration:
 * false` and `sandbox: true`. It has no filesystem access and no Node
 * API. Everything it can do is listed here, and everything here is
 * READ-ONLY.
 *
 * THE RULE: an IPC message type may only ever ASK for data. There is no
 * message type that writes, executes or spawns. That list is the
 * enforcement point for A-26.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §6 A-26.
 */

/**
 * The IPC channel whitelist.
 *
 * Every entry is a read. The names are verbs of READING, not of
 * ACTING.
 */
const CHANNELS = [
  'snapshot:get',
  'component:list',
  'flow:list',
  'abstraction:read',
  'diagnosis:list',
  'repair:evaluate',
  'repair:request',
  'repair:history'
];

/**
 * The verbs that would mean a write. A channel name containing any of
 * them is refused by the contract check.
 */
const WRITE_VERBS = [
  'write', 'set', 'put', 'post', 'patch', 'delete', 'remove', 'rm',
  'unlink', 'mkdir', 'append', 'create', 'update', 'save', 'persist',
  'exec', 'spawn', 'run', 'start', 'stop', 'restart', 'kill', 'launch',
  'reconnect', 'cleanup', 'apply', 'commit', 'mutate', 'sync', 'push'
];

/**
 * The API surface exposed to the renderer through `contextBridge`.
 *
 * Every member is a function that RETURNS data. There is no member that
 * writes, executes or spawns. The names are checked mechanically by the
 * test suite.
 */
const EXPOSED_API = [
  'getSnapshot',
  'getComponents',
  'getFlow',
  'getAbstraction',
  'getDiagnosis',
  'evaluateRepair',
  'buildRepairRequest',
  'getRepairHistory'
];

/**
 * The binding from an API member to its IPC channel.
 *
 * The preload script runs in a SANDBOX, where `require` can only reach
 * `electron` itself - it cannot load a sibling file. So the binding
 * travels from the main process through `additionalArguments`, and the
 * preload builds the bridge from this table. There is still exactly ONE
 * declaration of which member talks to which channel.
 */
const API_BINDINGS = [
  { name: 'getSnapshot', channel: 'snapshot:get' },
  { name: 'getComponents', channel: 'component:list' },
  { name: 'getFlow', channel: 'flow:list' },
  { name: 'getAbstraction', channel: 'abstraction:read' },
  { name: 'getDiagnosis', channel: 'diagnosis:list' },
  { name: 'evaluateRepair', channel: 'repair:evaluate' },
  { name: 'buildRepairRequest', channel: 'repair:request' },
  { name: 'getRepairHistory', channel: 'repair:history' }
];

/**
 * Does this name contain a write/execute verb?
 * @param {string} name
 * @returns {boolean}
 */
function hasWriteVerb(name) {
  const lower = String(name || '').toLowerCase();
  return WRITE_VERBS.some((verb) => lower.includes(verb));
}

/**
 * Is this channel allowed?
 * @param {string} channel
 * @returns {boolean}
 */
function isAllowedChannel(channel) {
  if (!CHANNELS.includes(channel)) return false;
  if (hasWriteVerb(channel)) return false;
  return true;
}

/**
 * Is this an allowed API member?
 * @param {string} name
 * @returns {boolean}
 */
function isAllowedApiMember(name) {
  if (!EXPOSED_API.includes(name)) return false;
  if (hasWriteVerb(name)) return false;
  return true;
}

/**
 * The binding of an API member to its channel.
 * @param {string} name
 * @returns {{name:string, channel:string}|null}
 */
function bindingFor(name) {
  return API_BINDINGS.find((b) => b.name === name) || null;
}

/**
 * The whole contract as data, so the test suite can assert against it
 * without re-deriving it.
 */
module.exports = {
  CHANNELS,
  WRITE_VERBS,
  EXPOSED_API,
  API_BINDINGS,
  hasWriteVerb,
  isAllowedChannel,
  isAllowedApiMember,
  bindingFor
};
