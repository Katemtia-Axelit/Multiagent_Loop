'use strict';
/**
 * scope-diff-check.js
 * ---------------------------------------------------------------------------
 * Execution layer: the READ-ONLY contract diff gate.
 *
 * This module JUDGES a diff against a scope. It does not merge, does not
 * push, does not open a pull request and does not touch git state at all.
 * The merge path is explicitly out of scope for this stage (the plan's
 * 2026-11-28 decision): the remote was not ready, and a speculative
 * automatic merge would be a write authority nobody granted.
 *
 * The exit semantics are still real: a scope violation makes the CLI
 * exit non-zero, so a caller can block on it. What it blocks is the
 * NEXT step, not an automatic commit.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.2.
 */

const path = require('node:path');

const scopePolicy = require('../core/scope-policy.js');

/**
 * The issue code a scope violation produces.
 */
const VIOLATION_CODE = 'SCOPE_VIOLATION';

/**
 * Check a diff against a scope.
 *
 * @param {object} params {scope, changedFiles, repoRoot}
 * @returns {object} the verdict
 */
function check(params) {
  const p = params || {};
  const verdict = scopePolicy.diffAgainstScope({
    scope: p.scope,
    changedFiles: p.changedFiles || [],
    repoRoot: p.repoRoot
  });
  const issues = [];
  for (const violation of verdict.violations) {
    issues.push({ code: VIOLATION_CODE, file: violation.file });
  }
  if (verdict.overBudget) {
    issues.push({
      code: 'SCOPE_CHANGE_VOLUME_EXCEEDED',
      ratio: verdict.ratio,
      authorized_count: verdict.authorizedCount,
      changed_count: verdict.changedCount
    });
  }
  return {
    ok: verdict.ok && !verdict.overBudget,
    issues,
    violations: verdict.violations,
    changed_count: verdict.changedCount,
    authorized_count: verdict.authorizedCount,
    ratio: verdict.ratio,
    over_budget: verdict.overBudget
  };
}

/**
 * The exit code of a verdict: non-zero blocks.
 * @param {object} verdict
 * @returns {number}
 */
function exitCode(verdict) {
  return verdict && verdict.ok ? 0 : 1;
}

/**
 * The verdict as a human-readable report.
 * @param {object} verdict
 * @returns {string}
 */
function report(verdict) {
  const v = verdict || {};
  if (v.ok) {
    return 'SCOPE_DIFF_OK: ' + v.changed_count + ' changed file(s), ' + v.authorized_count + ' authorized';
  }
  const lines = ['SCOPE_DIFF_FAILED'];
  for (const issue of v.issues || []) {
    lines.push('- ' + issue.code + (issue.file ? ' ' + issue.file : ''));
  }
  return lines.join('\n');
}

module.exports = {
  VIOLATION_CODE,
  check,
  exitCode,
  report
};
