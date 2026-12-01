'use strict';
/**
 * gui-snapshot.js
 * ---------------------------------------------------------------------------
 * Viz layer: the GUI snapshot (V3).
 *
 * This module builds the ONE document the Electron renderer consumes.
 * Everything the GUI shows comes from here, and everything here comes
 * from existing fact sources. The renderer has no filesystem access and
 * no business logic: it renders this document.
 *
 * FOUR VIEWS, ONE DOCUMENT:
 *
 *   V-COMP  component health      - the eight states, by dimension
 *   V-FLOW  dispatch flow         - batches, tasks, the four status columns
 *   V-ABS   abstraction layer     - the 20 mapped elements
 *   V-DIAG  diagnosis & repair    - entries, recommendations, the history
 *
 * The four status columns of V-FLOW are kept SEPARATE on purpose:
 * transport complete, engineering accepted, batch closed and milestone
 * complete are four different facts and none of them substitutes for
 * another.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §3.1.
 */

const fs = require('node:fs');
const path = require('node:path');

const healthSemantics = require('../core/health-semantics.js');
const taskStateMachine = require('../core/task-state-machine.js');
const workspaceRegistry = require('../core/workspace-registry.js');
const overview = require('./overview.js');
const diagnosis = require('./diagnosis.js');
const statusSourceMap = require('./status-source-map.js');
const forbiddenActions = require('./forbidden-actions.js');
const recoveryExecutor = require('./recovery-executor.js');
const authorizationUi = require('./authorization-ui.js');

/** The four views the GUI offers. */
const VIEWS = ['V-COMP', 'V-FLOW', 'V-ABS', 'V-DIAG'];

/**
 * Read every JSON file in a directory (a missing directory is empty).
 * @param {string} dir
 * @returns {Array<{name:string, payload:object}>}
 */
function readDir(dir) {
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
      if (payload && typeof payload === 'object') out.push({ name, payload });
    } catch {
      // An unparseable file is not data. It is skipped.
    }
  }
  return out;
}

/**
 * Build the V-COMP view: the component health table.
 *
 * The eight states are DIMENSIONS, not levels. There is no aggregate
 * "OK/FAIL" control here; `overall` is a subtitle, never the headline.
 *
 * @param {string} dataRoot
 * @returns {object}
 */
function componentView(dataRoot) {
  const observations = readDir(path.join(dataRoot, 'health'));
  const components = observations.map(({ payload }) => {
    const state = healthSemantics.HEALTH_STATES.includes(payload.state) ? payload.state : 'UNKNOWN';
    return {
      component: typeof payload.component === 'string' ? payload.component : 'UNKNOWN',
      state,
      dimension: healthSemantics.DIMENSIONS.includes(payload.dimension) ? payload.dimension : 'none',
      evidence: Array.isArray(payload.evidence) ? payload.evidence.slice(0, diagnosis.MAX_EVIDENCE) : [],
      observed_at: typeof payload.observed_at === 'string' ? payload.observed_at : null,
      allowed_actions: healthSemantics.allowedActions(state)
    };
  });

  const aggregate = healthSemantics.aggregate(
    components.map((c) => ({ component: c.component, state: c.state, dimension: c.dimension }))
  );

  // The by-dimension columns. Every dimension is present even when it
  // is empty, so the shape of the table does not change with the data.
  const byDimension = {};
  for (const dimension of healthSemantics.DIMENSIONS) {
    byDimension[dimension] = components
      .filter((c) => c.dimension === dimension)
      .map((c) => ({ component: c.component, state: c.state }));
  }

  return {
    components,
    by_dimension: byDimension,
    // The subtitle. NOT a verdict that folds the eight states into one.
    overall: aggregate.overall,
    overall_dimension: aggregate.overall_dimension,
    repair_candidates: aggregate.repair_candidates,
    // The vocabulary the renderer is allowed to render, straight from core.
    vocabulary: healthSemantics.HEALTH_STATES.slice(),
    dimensions: healthSemantics.DIMENSIONS.slice()
  };
}

/**
 * Build the V-FLOW view: the dispatch flow.
 *
 * @param {string} dataRoot
 * @returns {object}
 */
function flowView(dataRoot) {
  const states = readDir(path.join(dataRoot, 'state'));
  const envelopes = readDir(path.join(dataRoot, 'tasks'));
  const dispatches = readDir(path.join(dataRoot, 'dispatches'));
  const reviews = readDir(path.join(dataRoot, 'reviews'));
  const ledgers = readDir(path.join(dataRoot, 'batch-ledgers'));

  const byToken = new Map();
  for (const { name, payload } of envelopes) {
    byToken.set(payload.task_token || name.replace(/\.json$/, ''), payload);
  }
  for (const { name, payload } of states) {
    const token = payload.task_token || name.replace(/\.json$/, '');
    const existing = byToken.get(token) || {};
    byToken.set(token, { ...existing, ...payload, __state_record: true });
  }

  const dispatchByToken = new Map(dispatches.map(({ name, payload }) => [
    payload.task_token || name.replace(/\.json$/, ''), payload
  ]));
  const reviewByToken = new Map(reviews.map(({ name, payload }) => [
    payload.task_token || name.replace(/\.json$/, ''), payload
  ]));

  const tasks = [];
  for (const [token, record] of byToken) {
    const dispatch = dispatchByToken.get(token) || null;
    const review = reviewByToken.get(token) || null;
    tasks.push({
      task_token: token,
      state: record.state || 'UNKNOWN',
      updated_at: record.updated_at || null,
      mode: record.mode || null,
      mutation: record.mutation || null,
      model_profile: record.model_profile || null,
      batch_id: record.batch_id || null,
      // The workspace is normalized to its registry id. An absolute path
      // is never rendered.
      workspace: describeWorkspace(record.workspace),
      // The four status columns, kept apart.
      transport_complete: transportComplete(record, dispatch),
      engineering_accepted: engineeringAccepted(review),
      batch_closed: false,
      milestone_complete: false,
      review_decision: review ? review.decision || null : null,
      has_state_record: !!record.__state_record
    });
  }

  // The queue state is read from `state/`, which is where the state of
  // a task is recorded - not from the envelopes.
  const queue = {};
  for (const task of tasks) {
    queue[task.state] = (queue[task.state] || 0) + 1;
  }

  const batches = ledgers.map(({ name, payload }) => {
    const rows = Array.isArray(payload.tasks) ? payload.tasks : [];
    return {
      batch_id: payload.batch_id || name.replace(/\.json$/, ''),
      status: payload.status || 'UNKNOWN',
      total: rows.length,
      unresolved: rows.filter((r) => !r || !r.resolution).length,
      anomalies: 0
    };
  });

  return {
    batches,
    tasks,
    queue,
    queue_by_state: queue,
    // The four status columns are counted SEPARATELY and never summed
    // into one number.
    four_status: {
      transport_complete: tasks.filter((t) => t.transport_complete).length,
      engineering_accepted: tasks.filter((t) => t.engineering_accepted).length,
      batch_closed: tasks.filter((t) => t.batch_closed).length,
      milestone_complete: tasks.filter((t) => t.milestone_complete).length
    },
    vocabulary: {
      states: taskStateMachine.STATES.slice(),
      resolutions: Array.from(taskStateMachine.RESOLUTIONS).sort(),
      review_decisions: Array.from(taskStateMachine.REVIEW_DECISIONS).sort()
    }
  };
}

/**
 * Normalize a workspace path to its registry id.
 *
 * An unregistered path is shown as `UNKNOWN`, never as the raw path: the
 * GUI must not print a machine-local absolute path.
 *
 * @param {string} value
 * @returns {string}
 */
function describeWorkspace(value) {
  if (typeof value !== 'string' || !value) return 'UNKNOWN';
  try {
    const descriptor = workspaceRegistry.describeWorkspace(value);
    if (descriptor.id) return descriptor.id;
  } catch {
    // A missing or malformed registry is not a crash reason for a view.
  }
  return 'UNKNOWN';
}

/**
 * Has the transport completed? The receipt says so.
 * @param {object} stateRecord
 * @param {object} dispatch
 * @returns {boolean}
 */
function transportComplete(stateRecord, dispatch) {
  if (dispatch && typeof dispatch.status === 'string') {
    return dispatch.status === 'CONFIRMED' || dispatch.status === 'SUBMITTED';
  }
  return false;
}

/**
 * Has engineering accepted it? The review says so.
 * @param {object} review
 * @returns {boolean}
 */
function engineeringAccepted(review) {
  if (!review || typeof review.decision !== 'string') return false;
  return review.decision === 'ACCEPTED';
}

/**
 * Build the V-ABS view: the abstraction layer.
 *
 * @param {string} dataRoot
 * @returns {object}
 */
function abstractionView(dataRoot) {
  const envelopes = readDir(path.join(dataRoot, 'tasks'));
  const sample = envelopes.length > 0 ? envelopes[0].payload : {};

  const values = {
    'model_profile.model': sample.model_profile ? sample.model_profile.model : null,
    'model_profile.context': sample.model_profile ? sample.model_profile.context : null,
    'model_profile.reasoning': sample.model_profile ? sample.model_profile.reasoning : null,
    'model_profile.fast': sample.model_profile ? sample.model_profile.fast : null,
    mode: sample.mode || null,
    mutation: sample.mutation || null,
    workspace: describeWorkspace(sample.workspace),
    batch_id: sample.batch_id || null
  };

  const elements = statusSourceMap.renderAll(values);

  return {
    elements,
    // The elements that are always UNKNOWN, each with its reason and
    // the milestone that will make it real.
    always_unknown: statusSourceMap.alwaysUnknown(),
    // The stub contracts: present with every key, all UNKNOWN.
    roundtable: {
      status: 'UNKNOWN',
      status_reason: 'BACKEND_NOT_IMPLEMENTED',
      meeting_id: null,
      rounds: null,
      seats: null,
      seat_families: null,
      convergence: null,
      board: null
    },
    model_invocation: {
      status: 'UNKNOWN',
      status_reason: 'BACKEND_NOT_IMPLEMENTED',
      requested_profile: sample.model_profile || null,
      active_profile: null,
      families: null,
      available_models: null,
      quota_unit: 'UNDEFINED'
    },
    missing_reasons: statusSourceMap.MISSING_REASONS.slice(),
    missing_labels: Object.assign({}, statusSourceMap.MISSING_LABELS)
  };
}

/**
 * Build the V-DIAG view: diagnosis, recommendations, history.
 *
 * @param {string} dataRoot
 * @returns {object}
 */
function diagnosisView(dataRoot) {
  const observations = readDir(path.join(dataRoot, 'health'));
  const events = readDir(path.join(dataRoot, 'events'));

  const repairEvents = events.filter(({ payload }) =>
    typeof payload.event_type === 'string' && payload.event_type.startsWith('BKL7_')
  );

  const entries = observations.map(({ payload }) => {
    const state = healthSemantics.HEALTH_STATES.includes(payload.state) ? payload.state : 'UNKNOWN';
    return {
      component: typeof payload.component === 'string' ? payload.component : 'UNKNOWN',
      state,
      dimension: healthSemantics.DIMENSIONS.includes(payload.dimension) ? payload.dimension : 'none',
      evidence: Array.isArray(payload.evidence) ? payload.evidence : [],
      observed_at: typeof payload.observed_at === 'string' ? payload.observed_at : null,
      repair_candidates: healthSemantics.mayRequestRepair(state) ? [payload.component] : []
    };
  });

  const report = diagnosis.diagnose({ entries });

  return {
    entries: report.entries,
    truncated: report.truncated,
    total: report.total,
    recommendations: report.recommendations,
    history: repairEvents
      .map(({ payload }) => payload)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')))
      .reverse(),
    // The forbidden actions are listed so the operator can see that they
    // do NOT exist as entries.
    forbidden: forbiddenActions.catalogue(),
    recovery_matrix: recoveryExecutor.matrix(),
    // The closed catalogue of refusal reasons, so "why was this
    // refused?" always has an answer in the UI.
    reason_codes: authorizationUi.REASON_CODES.map((r) => ({
      code: r.code,
      meaning: r.meaning
    })),
    // The actions an operator may request, per state.
    repairable_by_state: Object.fromEntries(
      healthSemantics.HEALTH_STATES.map((s) => [s, recoveryExecutor.repairableActions(s)])
    )
  };
}

/**
 * Build the complete GUI snapshot.
 *
 * @param {object} params {dataRoot}
 * @returns {object}
 */
function snapshot(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const v1 = overview.overview({ dataRoot });

  return {
    generated_at: new Date().toISOString(),
    data_root: dataRoot,
    views: VIEWS.slice(),
    // The V1 overview, verbatim. The GUI renders this and nothing else
    // for the counts.
    v1,
    comp: componentView(dataRoot),
    flow: flowView(dataRoot),
    abs: abstractionView(dataRoot),
    diag: diagnosisView(dataRoot),
    // The vocabulary the renderer may use, taken from core. The renderer
    // has no copy of its own.
    vocabulary: {
      health_states: healthSemantics.HEALTH_STATES.slice(),
      dimensions: healthSemantics.DIMENSIONS.slice(),
      actions: healthSemantics.ACTIONS.slice(),
      task_states: taskStateMachine.STATES.slice(),
      resolutions: Array.from(taskStateMachine.RESOLUTIONS).sort(),
      review_decisions: Array.from(taskStateMachine.REVIEW_DECISIONS).sort(),
      // The ONE placeholder a missing fact may use. The renderer takes
      // it from here rather than inlining the string, so the rule "only
      // UNKNOWN may stand in for a missing fact" has exactly one source.
      missing_placeholder: statusSourceMap.UNKNOWN
    }
  };
}

module.exports = {
  VIEWS,
  snapshot,
  componentView,
  flowView,
  abstractionView,
  diagnosisView,
  describeWorkspace
};
