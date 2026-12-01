'use strict';
/**
 * authorization-ui.js
 * ---------------------------------------------------------------------------
 * Viz layer: the controlled-repair authorization surface (V3, #13).
 *
 * A repair is a WRITE to a running system, so it requires an explicit,
 * time-limited, single-use token that names the action and the target.
 * This module is the UI-facing half of that: it says which reasons a
 * refusal can have, it says which actions an operator may request for a
 * given state, and it wraps the gate so the renderer never has to
 * re-implement a decision.
 *
 * THE REASON CATALOGUE IS CLOSED. Twelve codes, and the gate can only
 * produce these. The catalogue exists so that "why was this refused?"
 * is a question the UI can always answer - a refusal that cannot be
 * explained is indistinguishable from a request that never happened.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §0.2.3.
 */

const healthSemantics = require('../core/health-semantics.js');
const repairGate = require('./repair-gate.js');

/**
 * The twelve reason codes, with the Chinese explanation the UI shows.
 *
 * The `code` field is the exact string the gate returns. The
 * `parameterized` field marks the codes that carry a suffix such as
 * `:RESTART`.
 */
const REASON_CODES = [
  {
    code: 'REPAIR_TARGET_REQUIRED',
    parameterized: false,
    meaning: '缺少目标组件，无法确定修复的对象。'
  },
  {
    code: 'REPAIR_ACTION_FORBIDDEN',
    parameterized: true,
    meaning: '该动作永远禁止：它伪造证据，而不是修复问题。'
  },
  {
    code: 'REPAIR_ACTION_NOT_ALLOWED',
    parameterized: true,
    meaning: '该动作不在允许的动作集合内。'
  },
  {
    code: 'REPAIR_NOT_AUTHORIZED_FOR_STATE',
    parameterized: true,
    meaning: '该健康状态不授权修复请求；只有确认「确实已退出」或「记录彼此矛盾」才可提出。'
  },
  {
    code: 'REPAIR_WITHOUT_AUTHORIZATION',
    parameterized: false,
    meaning: '请求没有携带授权令牌。'
  },
  {
    code: 'REPAIR_EXPIRY_INVALID',
    parameterized: false,
    meaning: '令牌的过期时间无法解析，令牌无效。'
  },
  {
    code: 'REPAIR_AUTHORIZATION_EXPIRED',
    parameterized: false,
    meaning: '令牌已过期；授权是有时限的。'
  },
  {
    code: 'REPAIR_AUTHORIZATION_TARGET_MISMATCH',
    parameterized: false,
    meaning: '令牌绑定的目标与本次请求的目标不一致。'
  },
  {
    code: 'REPAIR_AUTHORIZATION_ACTION_MISMATCH',
    parameterized: false,
    meaning: '令牌绑定的动作与本次请求的动作不一致。'
  },
  {
    code: 'REPAIR_AUTHORIZED',
    parameterized: false,
    meaning: '全部检查通过，授权有效。'
  },
  {
    code: 'REPAIR_NO_PERFORMER',
    parameterized: false,
    meaning: '没有可执行该动作的执行器；该动作在本仓库中尚未实现。'
  },
  {
    code: 'REPAIR_ACTION_NO_EXECUTOR',
    parameterized: true,
    meaning: '该动作在本里程碑没有执行器，已被拒绝而非静默跳过。'
  }
];

/** The bare reason codes, without any parameter suffix. */
const REASON_CODE_LIST = REASON_CODES.map((r) => r.code);

/**
 * The explanation of a reason string.
 *
 * @param {string} reason
 * @returns {{code:string, meaning:string, parameter:string|null}}
 */
function explain(reason) {
  const text = String(reason || '');
  const base = text.includes(':') ? text.slice(0, text.indexOf(':')) : text;
  const parameter = text.includes(':') ? text.slice(text.indexOf(':') + 1) : null;
  const entry = REASON_CODES.find((r) => r.code === base);
  return {
    code: base,
    meaning: entry ? entry.meaning : '未知原因码。',
    parameter
  };
}

/**
 * The actions an operator may request for a component in a given state.
 *
 * A state that does not authorize a repair yields an EMPTY list. Not a
 * disabled entry, not a greyed-out button: no entry at all. The UI
 * shows nothing to click.
 *
 * @param {string} state
 * @returns {string[]}
 */
function requestableActions(state) {
  const allowed = healthSemantics.allowedActions(state);
  if (!allowed.includes('REPAIR_REQUEST')) return [];
  if (state === 'PROCESS_EXITED') return ['RESTART'];
  if (state === 'STATE_INCONSISTENT') return ['RESTART', 'RECONNECT', 'CLEANUP'];
  return [];
}

/**
 * The authorization panel model for one component.
 *
 * @param {object} params {component, state}
 * @returns {object}
 */
function panel(params) {
  const p = params || {};
  const state = p.state || 'UNKNOWN';
  return {
    component: p.component || 'UNKNOWN',
    state,
    dimension: healthSemantics.dimensionOf(state),
    allowed_actions: healthSemantics.allowedActions(state),
    // The actions the operator may request. Empty for the six states
    // that only authorize PROBE.
    requestable_actions: requestableActions(state),
    needs_authorization: healthSemantics.allowedActions(state).includes('REPAIR_REQUEST'),
    reason_codes: REASON_CODES.slice()
  };
}

/**
 * Build an authorization for the operator to approve.
 *
 * @param {object} params {component, state, action, requestedBy}
 * @returns {object} {ok, authorization|error}
 */
function request(params) {
  const p = params || {};
  try {
    const authorization = repairGate.buildRepairRequest({
      component: p.component,
      state: p.state,
      action: p.action,
      requestedBy: p.requestedBy || 'gui-operator'
    });
    return { ok: true, authorization };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/**
 * Evaluate an authorization request.
 *
 * @param {object} params {component, state, action, authorization}
 * @returns {object} the gate decision, with the reason explained
 */
function evaluate(params) {
  const p = params || {};
  const decision = repairGate.evaluateRepair({
    component: p.component,
    state: p.state,
    action: p.action,
    authorization: p.authorization || null
  });
  const explanation = explain(decision.reason);
  return {
    ...decision,
    reason_explanation: explanation.meaning,
    reason_parameter: explanation.parameter
  };
}

module.exports = {
  REASON_CODES,
  REASON_CODE_LIST,
  explain,
  requestableActions,
  panel,
  request,
  evaluate
};
