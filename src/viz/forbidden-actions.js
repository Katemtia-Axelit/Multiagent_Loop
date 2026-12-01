'use strict';
/**
 * forbidden-actions.js
 * ---------------------------------------------------------------------------
 * Viz layer: the forbidden action list (V3, #14).
 *
 * These five actions are not repairs. They are ways of forging evidence.
 * A forbidden action is refused whether or not it carries a valid
 * authorization token: "I had permission" is not an argument for
 * rewriting the record of what happened.
 *
 * The list here is the SAME list as `repair-gate.js`'s
 * `FORBIDDEN_ACTIONS`, plus the operator-facing explanation of why each
 * one is forbidden. The gate remains the enforcement point; this module
 * is the catalogue that the UI uses to show what does NOT exist.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §4.2.
 */

const repairGate = require('./repair-gate.js');

/**
 * The explanations. The key must be the action name; the gate's list is
 * the authority on WHICH actions are forbidden.
 */
const EXPLANATIONS = {
  STOP_TASK: {
    label: '停止任务',
    why: '停止一个正在运行的任务会丢弃它已经产生的证据链。停止不是修复，是销毁现场。'
  },
  FORCE_RESOLUTION: {
    label: '强制结论',
    why: '强制给一个批次下结论，等于在没有收集物的情况下宣布工程验收通过。'
  },
  REWRITE_COLLECTION: {
    label: '改写收集物',
    why: '收集物是 Worker 交付的原始产物。改写它就是把结论换成了答案。'
  },
  FORGE_RECEIPT: {
    label: '伪造回执',
    why: '回执证明传输真的发生过。没有真实回执的「完成」是凭空声明。'
  },
  MARK_DELIVERED_WITHOUT_RECEIPT: {
    label: '无回执标记送达',
    why: '把「已送达」写在没有回执的记录上，等于把传输完成这个事实捏造出来。'
  }
};

/**
 * The full catalogue, in the gate's order.
 * @returns {Array<{action:string, label:string, why:string}>}
 */
function catalogue() {
  return repairGate.FORBIDDEN_ACTIONS.map((action) => ({
    action,
    label: EXPLANATIONS[action] ? EXPLANATIONS[action].label : action,
    why: EXPLANATIONS[action] ? EXPLANATIONS[action].why : '此动作伪造证据，永远禁止。'
  }));
}

/**
 * Is this action forbidden?
 * @param {string} action
 * @returns {boolean}
 */
function isForbidden(action) {
  return repairGate.FORBIDDEN_ACTIONS.includes(action);
}

/**
 * The reason code the gate returns for a forbidden action.
 * @param {string} action
 * @returns {string}
 */
function reasonFor(action) {
  return 'REPAIR_ACTION_FORBIDDEN:' + action;
}

module.exports = {
  catalogue,
  isForbidden,
  reasonFor
};
