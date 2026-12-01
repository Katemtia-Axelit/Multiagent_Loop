'use strict';
/**
 * recovery-executor.js
 * ---------------------------------------------------------------------------
 * Viz layer: the recovery executor (V3, #18).
 *
 * THE THREE RULES THIS MODULE EXISTS TO ENFORCE:
 *
 *   1. NO INDEPENDENT AUTHORIZATION. The executor has no authorization
 *      logic of its own. Every request goes through
 *      `repair-gate.js`'s `evaluateRepair()`. If that function is not
 *      called, the executor refuses. There is no code path around it.
 *
 *   2. IDEMPOTENCE. Before acting, the executor checks whether the
 *      target is already in the desired state. If it is, it reports
 *      `ALREADY_*` and does NOT act again. A second execution of the
 *      same (action, target) has no second side effect.
 *
 *   3. FAIL AND STOP. After the action, the executor verifies with the
 *      component's probe. If the component did not recover, exactly ONE
 *      failure event is recorded and the executor STOPS. It never
 *      retries, never falls back to another action, never chains.
 *
 * The audit trail is written by `repair-audit.js`, which is the ONLY
 * writer of repair events. The executor never writes an event itself.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §3.6.
 */

const healthSemantics = require('../core/health-semantics.js');
const repairGate = require('./repair-gate.js');
const repairAudit = require('./repair-audit.js');
const runtimeServices = require('../core/runtime-services.js');

/**
 * The recovery matrix: action -> the states that authorize it, the
 * components it may target, and the idempotence precondition.
 *
 * `RESTART` is the only action with a real executor in this milestone:
 * it targets the four resident services, whose pid files live in the
 * data root. `RECONNECT` and `CLEANUP` have no executor in this
 * repository and are therefore reported as
 * `REPAIR_ACTION_NO_EXECUTOR` - they are not silently skipped.
 */
const RECOVERY_MATRIX = {
  RESTART: {
    states: ['PROCESS_EXITED'],
    targets: runtimeServices.SERVICES.map((s) => s.health_component || s.id),
    idempotence: 'pid 文件存在且进程仍在运行',
    already: 'ALREADY_RUNNING',
    executor: 'restart'
  },
  RECONNECT: {
    states: ['PROCESS_EXITED', 'STATE_INCONSISTENT'],
    targets: ['relay'],
    idempotence: '通道端口已可连接',
    already: 'ALREADY_CONNECTED',
    executor: null
  },
  CLEANUP: {
    states: ['STATE_INCONSISTENT'],
    targets: [],
    idempotence: '目标已不存在',
    already: 'ALREADY_CLEAN',
    executor: null
  }
};

/**
 * The actions this executor can actually perform.
 * @returns {string[]}
 */
function executableActions() {
  return Object.keys(RECOVERY_MATRIX).filter((a) => RECOVERY_MATRIX[a].executor);
}

/**
 * The recovery matrix as data, for the UI to render.
 * @returns {Array<object>}
 */
function matrix() {
  return Object.keys(RECOVERY_MATRIX).map((action) => {
    const row = RECOVERY_MATRIX[action];
    return {
      action,
      states: row.states.slice(),
      targets: row.targets.slice(),
      idempotence: row.idempotence,
      already: row.already,
      executable: !!row.executor
    };
  });
}

/**
 * Execute one recovery.
 *
 * @param {object} params {
 *   dataRoot, component, state, action, authorization,
 *   now, verify, perform
 * }
 *
 *   `perform` is an INJECTED side-effect object. It is required, and
 *   its `perform()` method is the ONLY thing that performs the action.
 *   Its optional `probe()` method reports whether the target is
 *   already in the desired state. The default is a refusal, so an
 *   executor invocation without an explicit performer cannot act.
 *
 *   `verify` is an injected probe function returning the observed state.
 *
 * @returns {{ok:boolean, stage:string, reason:string, result:string|null}}
 */
function execute(params) {
  const p = params || {};
  const dataRoot = p.dataRoot;
  const component = p.component;
  const state = p.state;
  const action = p.action;
  const now = Number.isFinite(p.now) ? p.now : Date.now();

  // --- Rule 1: the gate decides. There is no branch around it. --------
  const decision = repairGate.evaluateRepair({
    component,
    state,
    action,
    authorization: p.authorization,
    now
  });

  if (!decision.allowed) {
    repairAudit.recordUnauthorized({
      dataRoot, component, state, action, reason: decision.reason
    });
    return {
      ok: false,
      stage: 'REFUSED',
      reason: decision.reason,
      result: null
    };
  }

  const row = RECOVERY_MATRIX[action];
  if (!row) {
    const reason = 'REPAIR_ACTION_NO_EXECUTOR:' + action;
    repairAudit.recordUnauthorized({ dataRoot, component, state, action, reason });
    return { ok: false, stage: 'REFUSED', reason, result: null };
  }
  if (!row.executor) {
    const reason = 'REPAIR_ACTION_NO_EXECUTOR:' + action;
    repairAudit.recordUnauthorized({ dataRoot, component, state, action, reason });
    return { ok: false, stage: 'REFUSED', reason, result: null };
  }

  // --- Rule 2: idempotence. Check BEFORE acting. ----------------------
  const performer = p.perform && typeof p.perform === 'object' ? p.perform : null;
  if (!performer || typeof performer.perform !== 'function') {
    const reason = 'REPAIR_NO_PERFORMER';
    repairAudit.recordUnauthorized({ dataRoot, component, state, action, reason });
    return { ok: false, stage: 'REFUSED', reason, result: null };
  }

  const pre = typeof performer.probe === 'function'
    ? performer.probe({ component, state, action, dataRoot })
    : null;
  if (pre && pre.already) {
    // The desired state already holds. Record the idempotent hit and
    // skip the action entirely - no second side effect.
    repairAudit.recordExecuted({
      dataRoot, component, state, action,
      authorization: p.authorization,
      result: row.already
    });
    return { ok: true, stage: 'IDEMPOTENT_HIT', reason: row.already, result: row.already };
  }

  // --- Perform the action. Exactly once. ------------------------------
  let outcome;
  try {
    outcome = performer.perform({ component, state, action, dataRoot });
  } catch (err) {
    const reason = 'REPAIR_EXECUTION_ERROR:' + String((err && err.message) || err).slice(0, 120);
    repairAudit.recordExecuted({
      dataRoot, component, state, action,
      authorization: p.authorization,
      result: reason
    });
    repairAudit.recordFailed({
      dataRoot, component, state, action,
      authorization: p.authorization,
      result: 'NOT_RECOVERED'
    });
    return { ok: false, stage: 'FAILED', reason, result: reason };
  }

  const result = (outcome && outcome.result) || 'OK';
  repairAudit.recordExecuted({
    dataRoot, component, state, action,
    authorization: p.authorization,
    result
  });

  // --- Verify with the probe. -----------------------------------------
  const verifier = typeof p.verify === 'function' ? p.verify : null;
  const observed = verifier ? verifier({ component, state, action, dataRoot }) : null;
  const recovered = !!observed && observed.state === 'HEALTHY';

  if (recovered) {
    repairAudit.recordVerified({
      dataRoot, component, state, action,
      authorization: p.authorization,
      verified: true,
      evidence: observed.evidence || []
    });
    return { ok: true, stage: 'VERIFIED', reason: 'REPAIR_VERIFIED', result };
  }

  // --- Rule 3: fail and STOP. Exactly one failure event, no retry. ---
  repairAudit.recordFailed({
    dataRoot, component, state, action,
    authorization: p.authorization,
    result: 'NOT_RECOVERED'
  });
  return {
    ok: false,
    stage: 'NOT_RECOVERED',
    reason: 'REPAIR_NOT_RECOVERED',
    result: 'NOT_RECOVERED'
  };
}

/**
 * The repair actions an operator may request, per component state.
 *
 * Only the states that authorize `REPAIR_REQUEST` produce a concrete
 * action. Everything else produces nothing - no entry, not a disabled
 * entry, not a "PROBE" entry.
 *
 * @param {string} state
 * @returns {string[]}
 */
function repairableActions(state) {
  const allowed = healthSemantics.allowedActions(state);
  if (!allowed.includes('REPAIR_REQUEST')) return [];
  if (state === 'PROCESS_EXITED') return ['RESTART'];
  // STATE_INCONSISTENT has three candidates; the UI lists them but
  // never pre-selects one.
  if (state === 'STATE_INCONSISTENT') return ['RESTART', 'RECONNECT', 'CLEANUP'];
  return [];
}

module.exports = {
  RECOVERY_MATRIX,
  execute,
  matrix,
  executableActions,
  repairableActions
};
