'use strict';
/**
 * approval-gate.js
 * ---------------------------------------------------------------------------
 * Control layer: the human golden window.
 *
 * The user's stated philosophy is "batch the approvals, then let it run
 * unattended". The gate therefore asks a human ONLY when it must:
 *
 *   - the tier is L2 or above (below L2 the work is mechanical)
 *   - the scope escapes the declared boundary
 *   - the budget asks for more than the standing allowance
 *   - a roundtable is proposed (which is off by default)
 *
 * Everything else is automatic. A gate that asks for everything is a gate
 * that gets rubber-stamped, which is the same as no gate at all.
 *
 * This module is `control`: pure functions. See PLAN_MULTIAGENT_LOOP.md
 * §3.1 and §3.2.2.
 */

/** The tiers that always require a human decision. */
const HUMAN_TIERS = new Set(['L2', 'L3', 'L4', 'L5']);

/** The standing per-task tool-call allowance. */
const DEFAULT_TOOL_ALLOWANCE = 80;

/** The standing per-task duration allowance, in minutes. */
const DEFAULT_MINUTE_ALLOWANCE = 120;

/**
 * Decide whether a task needs a human, and why.
 *
 * @param {object} params {
 *   capsule: object,
 *   routing: object,
 *   scopeViolation: object|null,  a `diffAgainstScope` verdict
 *   approval: object|null,         an existing approval record
 * }
 * @returns {{required:boolean, reasons:string[], window:'GOLDEN_WINDOW_1'|'NONE',
 *            tier:string}}
 */
function evaluateApproval(params) {
  const p = params || {};
  const capsule = p.capsule || {};
  const routing = p.routing || {};
  const tier = routing.tier || 'L2';
  const reasons = [];

  if (HUMAN_TIERS.has(tier)) {
    reasons.push('tier ' + tier + ' is at or above L2');
  }

  if (p.scopeViolation) {
    const violation = p.scopeViolation;
    if (violation.violations && violation.violations.length) {
      reasons.push('scope violation: ' + violation.violations.length + ' file(s) outside the declared scope');
    }
    if (violation.overBudget) {
      reasons.push('change volume exceeds the authorized scope by more than 50%');
    }
  }

  const budget = capsule.budget || {};
  if (Number.isInteger(budget.max_tool_calls) && budget.max_tool_calls > DEFAULT_TOOL_ALLOWANCE) {
    reasons.push('tool budget ' + budget.max_tool_calls + ' exceeds the standing allowance ' + DEFAULT_TOOL_ALLOWANCE);
  }
  if (Number.isInteger(budget.expected_minutes) && budget.expected_minutes > DEFAULT_MINUTE_ALLOWANCE) {
    reasons.push('expected duration ' + budget.expected_minutes + 'min exceeds the standing allowance ' +
      DEFAULT_MINUTE_ALLOWANCE + 'min');
  }

  if (routing.topology && routing.topology.kind === 'roundtable') {
    reasons.push('roundtable is off by default and requires explicit approval');
  }

  const required = reasons.length > 0;
  const approved = p.approval && p.approval.approved === true;

  return {
    required,
    approved,
    reasons,
    window: required ? 'GOLDEN_WINDOW_1' : 'NONE',
    tier
  };
}

/**
 * Build an approval record.
 *
 * The record is the human's answer. It names WHO decided, WHEN, and WHAT
 * was decided - a bare boolean would not be auditable.
 *
 * @param {object} params {decision, approvedBy, reason, tier, scope_digest}
 * @returns {object} the approval record
 */
function buildApproval(params) {
  const p = params || {};
  if (!p.decision || !['APPROVED', 'REJECTED'].includes(p.decision)) {
    throw new Error('APPROVAL_DECISION_INVALID');
  }
  if (p.decision === 'APPROVED' && (!p.approvedBy || !String(p.approvedBy).trim())) {
    throw new Error('APPROVAL_ACTOR_REQUIRED');
  }
  return {
    schema_version: 1,
    approval_id: p.approval_id || null,
    decision: p.decision,
    approved_by: p.approvedBy || null,
    decided_at: p.decided_at || new Date().toISOString(),
    reason: p.reason || '',
    tier: p.tier || null,
    scope_digest: p.scope_digest || null,
    window: 'GOLDEN_WINDOW_1'
  };
}

/**
 * Is an approval record valid for a given envelope?
 *
 * An approval is bound to the scope digest it was granted for. If the
 * scope changed after the approval, the approval no longer applies -
 * this is what stops an approved scope from being widened afterwards.
 *
 * @param {object} approval
 * @param {object} envelope
 * @returns {{valid:boolean, reason:string}}
 */
function checkApproval(approval, envelope) {
  if (!approval || typeof approval !== 'object') {
    return { valid: false, reason: 'APPROVAL_MISSING' };
  }
  if (approval.decision !== 'APPROVED') {
    return { valid: false, reason: 'APPROVAL_NOT_GRANTED' };
  }
  if (approval.scope_digest && envelope) {
    const digest = require('../core/envelope-v4.js').deriveScopeDigest(envelope);
    if (digest !== approval.scope_digest) {
      return { valid: false, reason: 'APPROVAL_SCOPE_DIGEST_MISMATCH' };
    }
  }
  return { valid: true, reason: 'APPROVAL_VALID' };
}

module.exports = {
  HUMAN_TIERS,
  DEFAULT_TOOL_ALLOWANCE,
  DEFAULT_MINUTE_ALLOWANCE,
  evaluateApproval,
  buildApproval,
  checkApproval
};
