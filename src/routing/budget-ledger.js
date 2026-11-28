'use strict';
/**
 * budget-ledger.js
 * ---------------------------------------------------------------------------
 * Routing layer: the declared-versus-observed budget ledger.
 *
 * The ledger records what was DECLARED and what was actually OBSERVED. It
 * deliberately does NOT convert either side into a quota unit: the unit
 * is undefined, and inventing one would build an allocation policy on
 * false precision.
 *
 * The value of the ledger today is REPLAYABILITY: when a unit is finally
 * defined externally, this data is what a policy would be built from.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.5.
 */

const fs = require('node:fs');
const path = require('node:path');

/** The event type the worker emits. */
const RESOURCE_EVENT_TYPE = 'TASK_RESOURCE_USED';

/**
 * The ledger file for a batch.
 * @param {string} dataRoot
 * @param {string} batchId
 * @returns {string}
 */
function ledgerPath(dataRoot, batchId) {
  const safe = String(batchId || '').replace(/[^A-Za-z0-9_.-]/g, '_');
  return path.join(dataRoot, 'budget-ledgers', safe + '.json');
}

/**
 * Load a ledger.
 * @param {string} dataRoot
 * @param {string} batchId
 * @returns {{batch_id:string, entries:Array<object>}}
 */
function loadLedger(dataRoot, batchId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath(dataRoot, batchId), 'utf8'));
    return { batch_id: parsed.batch_id || batchId, entries: parsed.entries || [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { batch_id: batchId, entries: [] };
    throw error;
  }
}

/**
 * Append an observation to a ledger.
 *
 * @param {object} params {
 *   dataRoot, batchId,
 *   task_token, carrier, model,
 *   declared: {max_tool_calls, expected_minutes},
 *   observed: {tool_calls_observed, wall_minutes_observed},
 *   quota_unit
 * }
 * @returns {object} the appended entry
 */
function append(params) {
  const p = params || {};
  if (!p.batchId) throw new Error('BUDGET_LEDGER_BATCH_REQUIRED');
  if (!p.task_token) throw new Error('BUDGET_LEDGER_TASK_TOKEN_REQUIRED');

  const entry = {
    task_token: p.task_token,
    carrier: p.carrier || 'cursor-ide',
    model: p.model || null,
    budget_declared: {
      max_tool_calls: p.declared ? p.declared.max_tool_calls : null,
      expected_minutes: p.declared ? p.declared.expected_minutes : null
    },
    tool_calls_observed: p.observed ? p.observed.tool_calls_observed : null,
    wall_minutes_observed: p.observed ? p.observed.wall_minutes_observed : null,
    // The unit is UNDEFINED. It is recorded so that a future reader can
    // see that the absence was deliberate.
    quota_unit: 'UNDEFINED',
    recorded_at: p.recorded_at || new Date().toISOString()
  };

  const ledger = loadLedger(p.dataRoot, p.batchId);
  ledger.batch_id = p.batchId;
  ledger.entries = ledger.entries || [];
  ledger.entries.push(entry);

  const file = ledgerPath(p.dataRoot, p.batchId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(ledger, null, 2) + '\n');
  return entry;
}

/**
 * The `TASK_RESOURCE_USED` event for an observation.
 *
 * @param {object} params {task_token, batch_id, carrier, model, declared, observed}
 * @returns {object}
 */
function resourceEvent(params) {
  const p = params || {};
  return {
    event_type: RESOURCE_EVENT_TYPE,
    task_token: p.task_token,
    batch_id: p.batch_id,
    carrier: p.carrier || 'cursor-ide',
    model: p.model || null,
    tool_calls_observed: p.observed ? p.observed.tool_calls_observed : null,
    wall_minutes_observed: p.observed ? p.observed.wall_minutes_observed : null,
    budget_declared: {
      max_tool_calls: p.declared ? p.declared.max_tool_calls : null,
      expected_minutes: p.declared ? p.declared.expected_minutes : null
    },
    quota_unit: 'UNDEFINED'
  };
}

/**
 * Summarize a ledger: declared versus observed, per task.
 *
 * @param {string} dataRoot
 * @param {string} batchId
 * @returns {{batch_id:string, tasks:Array<object>, totals:object}}
 */
function summarize(dataRoot, batchId) {
  const ledger = loadLedger(dataRoot, batchId);
  const tasks = ledger.entries.map((entry) => {
    const declaredCalls = entry.budget_declared.max_tool_calls;
    const declaredMinutes = entry.budget_declared.expected_minutes;
    return {
      task_token: entry.task_token,
      carrier: entry.carrier,
      model: entry.model,
      declared_calls: declaredCalls,
      observed_calls: entry.tool_calls_observed,
      declared_minutes: declaredMinutes,
      observed_minutes: entry.wall_minutes_observed,
      over_tool_budget: Number.isInteger(declaredCalls) && Number.isInteger(entry.tool_calls_observed)
        ? entry.tool_calls_observed > declaredCalls
        : null,
      over_time_budget: Number.isInteger(declaredMinutes) && Number.isInteger(entry.wall_minutes_observed)
        ? entry.wall_minutes_observed > declaredMinutes
        : null
    };
  });
  const totals = {
    tasks: tasks.length,
    quota_unit: 'UNDEFINED'
  };
  return { batch_id: ledger.batch_id, tasks, totals };
}

module.exports = {
  RESOURCE_EVENT_TYPE,
  ledgerPath,
  loadLedger,
  append,
  resourceEvent,
  summarize
};
