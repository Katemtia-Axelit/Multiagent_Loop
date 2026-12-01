'use strict';
/**
 * overview.js
 * ---------------------------------------------------------------------------
 * Collect layer: the read-only overview (V1).
 *
 * The overview is a pure VIEW over the existing facts of the data root.
 * It reads `events/`, `state/`, `dispatches/`, `reviews/` and
 * `batch-ledgers/` and produces a single JSON document.
 *
 * THE RULE: the overview opens NO new write path. Every number it
 * reports comes from a file that already existed before this module
 * did. That is what makes it trustworthy: a read-only view cannot make
 * the system it observes worse.
 *
 * This module is `collect`. See PLAN_MULTIAGENT_LOOP.md §3.4 (V1).
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');
const taskStateMachine = require('../core/task-state-machine.js');

/** The data sources the overview reads. */
const SOURCES = ['events', 'state', 'dispatches', 'reviews', 'batch-ledgers'];

/**
 * Build the read-only overview.
 *
 * @param {object} params {dataRoot}
 * @returns {object}
 */
function overview(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;

  const tasks = readTasks(dataRoot);
  const events = readEvents(dataRoot);
  const dispatches = readDispatches(dataRoot);
  const reviews = readReviews(dataRoot);
  const ledgers = readLedgers(dataRoot);

  const healthEntries = readHealth(dataRoot);
  const health = healthSemantics.aggregate(healthEntries);

  const byState = {};
  for (const task of tasks) {
    byState[task.state] = (byState[task.state] || 0) + 1;
  }

  const byEventType = {};
  for (const event of events) {
    byEventType[event.event_type] = (byEventType[event.event_type] || 0) + 1;
  }

  return {
    generated_at: new Date().toISOString(),
    data_root: dataRoot,
    sources: SOURCES,
    counts: {
      // `tasks` counts TASK STATE RECORDS (DATA_ROOT/state/), not task
      // envelopes. See readTasks() below.
      tasks: tasks.length,
      events: events.length,
      dispatches: dispatches.length,
      reviews: reviews.length,
      batch_ledgers: ledgers.length
    },
    tasks_by_state: byState,
    events_by_type: byEventType,
    health: {
      overall: health.overall,
      dimension: health.overall_dimension,
      components: healthEntries.map((c) => ({
        component: c.component,
        state: c.state,
        dimension: c.dimension
      })),
      repair_candidates: health.repair_candidates
    },
    open_tasks: tasks.filter((t) => !TERMINAL.has(t.state)).map((t) => ({
      task_token: t.task_token,
      state: t.state,
      updated_at: t.updated_at || null
    }))
  };
}

/**
 * The terminal task states.
 *
 * This is NOT a second copy of the truth: it IS the truth, imported from
 * `core/task-state-machine.js`. The previous local literal set
 * ('DONE','FAILED','BLOCKED','CANCELLED','SUPERSEDED') did not intersect
 * the real terminal set at all, so every finished task was counted as
 * open.
 */
const TERMINAL = taskStateMachine.TERMINAL_STATES;

/**
 * Read the recorded health observations.
 *
 * The overview reads the verdicts the probes already recorded; it does
 * not re-probe and it does not require the watchers layer. The only
 * shared dependency is `core/health-semantics.js`.
 *
 * @param {string} dataRoot
 * @returns {Array<{component:string,state:string,dimension:string}>}
 */
function readHealth(dataRoot) {
  const dir = path.join(dataRoot, 'health');
  const entries = [];
  for (const record of readJsonDir(dir)) {
    if (!record || typeof record.component !== 'string') continue;
    const state = healthSemantics.HEALTH_STATES.includes(record.state)
      ? record.state
      : 'UNKNOWN';
    entries.push({
      component: record.component,
      state,
      dimension: typeof record.dimension === 'string' ? record.dimension : 'none'
    });
  }
  return entries;
}

/**
 * Read the task STATE records.
 *
 * The fact source for "what state is this task in" is `DATA_ROOT/state/`,
 * whose records are `{schema_version, task_token, state, updated_at}`.
 * The envelopes in `DATA_ROOT/tasks/` carry no `state` field at all, so
 * reading them yielded a 100% `UNKNOWN` distribution that read like a
 * measurement but was an artefact of reading the wrong directory.
 *
 * @param {string} dataRoot
 * @returns {Array<object>}
 */
function readTasks(dataRoot) {
  const dir = path.join(dataRoot, 'state');
  return readJsonDir(dir).map((payload) => ({
    task_token: payload.task_token || payload.token || null,
    state: payload.state || payload.current_state || 'UNKNOWN',
    updated_at: payload.updated_at || payload.updated || null
  }));
}

/**
 * Read the event records.
 * @param {string} dataRoot
 * @returns {Array<object>}
 */
function readEvents(dataRoot) {
  const dir = path.join(dataRoot, 'events');
  return readJsonDir(dir).map((payload) => ({
    event_type: payload.event_type || 'UNKNOWN',
    task_token: payload.task_token || null,
    created_at: payload.created_at || payload.at || null
  }));
}

/**
 * Read the dispatch records.
 * @param {string} dataRoot
 * @returns {Array<object>}
 */
function readDispatches(dataRoot) {
  const dir = path.join(dataRoot, 'dispatches');
  return readJsonDir(dir);
}

/**
 * Read the review records.
 * @param {string} dataRoot
 * @returns {Array<object>}
 */
function readReviews(dataRoot) {
  const dir = path.join(dataRoot, 'reviews');
  return readJsonDir(dir);
}

/**
 * Read the batch ledger records.
 * @param {string} dataRoot
 * @returns {Array<object>}
 */
function readLedgers(dataRoot) {
  const dir = path.join(dataRoot, 'batch-ledgers');
  return readJsonDir(dir);
}

/**
 * Read every JSON file in a directory.
 *
 * A missing directory is not an error: it means the data root has not
 * been populated for that source yet.
 *
 * @param {string} dir
 * @returns {Array<object>}
 */
function readJsonDir(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      const payload = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (payload && typeof payload === 'object') out.push(payload);
    } catch {
      // An unparseable file is not data. It is skipped, and the count
      // reflects only what was actually readable.
    }
  }
  return out;
}

module.exports = {
  SOURCES,
  overview,
  readJsonDir
};
