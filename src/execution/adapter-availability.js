'use strict';
/**
 * adapter-availability.js
 * ---------------------------------------------------------------------------
 * Execution layer: aggregating the adapters' declared capabilities and
 * their runtime probes.
 *
 * The scheduler reads the AGGREGATE, never an individual adapter's
 * capabilities. That is what keeps the capability declaration out of the
 * dispatch decision: an adapter that gains a capability gains it by
 * declaring it, and the scheduler notices without being edited.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.1.
 */

const adapterRegistry = require('../core/adapter-registry.js');

const cursorIdeCdp = require('./adapters/cursor-ide-cdp.js');
const cursorCli = require('./adapters/cursor-cli.js');
const cliGeneric = require('./adapters/cli-generic.js');
const uiaHeadless = require('./adapters/uia-headless.js');

/** Every adapter this layer knows. */
const ADAPTERS = [
  cursorIdeCdp,
  cursorCli,
  cliGeneric,
  uiaHeadless
];

/**
 * The declared descriptor of an adapter.
 * @param {object} adapter
 * @returns {object}
 */
function descriptorOf(adapter) {
  return adapterRegistry.declare({
    id: adapter.ADAPTER_ID,
    capabilities: adapter.CAPABILITIES
  });
}

/**
 * Probe every adapter and aggregate the result.
 *
 * @param {object} options passed through to each adapter's probe
 * @returns {Promise<object>} the adapter aggregate
 */
async function survey(options = {}) {
  const descriptors = ADAPTERS.map(descriptorOf);
  const probes = [];
  for (const adapter of ADAPTERS) {
    try {
      probes.push(await adapter.probe(options));
    } catch (error) {
      probes.push({
        id: adapter.ADAPTER_ID,
        ready: false,
        reason: 'PROBE_FAILED',
        checked_at: new Date().toISOString(),
        evidence_ref: null
      });
    }
  }
  return adapterRegistry.aggregate(descriptors, probes);
}

/**
 * The availability of one adapter.
 *
 * @param {string} adapterId
 * @param {object} options
 * @returns {Promise<object>}
 */
async function availabilityOf(adapterId, options = {}) {
  const adapter = ADAPTERS.find((a) => a.ADAPTER_ID === adapterId);
  if (!adapter) {
    return {
      id: adapterId,
      ready: false,
      reason: 'ADAPTER_UNKNOWN',
      checked_at: new Date().toISOString(),
      evidence_ref: null
    };
  }
  return adapter.availability(options);
}

module.exports = {
  ADAPTERS,
  descriptorOf,
  survey,
  availabilityOf
};
