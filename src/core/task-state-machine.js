'use strict';
/**
 * task-state-machine.js
 * ---------------------------------------------------------------------------
 * The single source of truth for task state transitions and batch
 * resolutions.
 *
 * These definitions were extracted from their previous homes
 * (`src/collect/controller-loop.js` STATE_EDGES and
 * `src/batch/batch-supervisor.js` RESOLUTIONS) so that the control,
 * routing and execution layers all read one declaration instead of
 * scattering copies. The original task and Review values were retained at
 * extraction. Receipt-only terminal outcomes were added later; see
 * PLAN_MULTIAGENT_LOOP.md §3.3.4.
 *
 * This module is `core`: it has no I/O and no dependencies.
 */

/** States from which no further transition is possible. */
const TERMINAL_STATES = new Set([
  'CONTROLLER_READY', 'DISPATCH_FAILED', 'NO_HANDOFF', 'DUPLICATE_HANDOFF',
  'TOKEN_MISMATCH', 'POLICY_VIOLATION_INTERNAL_SUBAGENT', 'TIMEOUT',
  'DISPATCH_EVIDENCE_MISMATCH', 'DISPATCH_RECEIPT_CONFIRMED',
  'RECIPIENT_RECEIPT_CONFIRMED'
]);

/**
 * The task state graph. A transition is allowed only if the target state
 * appears in the source state's set.
 */
const STATE_EDGES = {
  READY: new Set(['DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION', 'DISPATCH_FAILED']),
  RUNNING: new Set([
    'NEEDS_CONTROLLER_DECISION', 'HANDOFF_FOUND', 'NO_HANDOFF',
    'DUPLICATE_HANDOFF', 'TOKEN_MISMATCH', 'DISPATCH_EVIDENCE_MISMATCH',
    'POLICY_VIOLATION_INTERNAL_SUBAGENT', 'DISPATCH_FAILED', 'TIMEOUT',
    'DISPATCH_RECEIPT_CONFIRMED', 'RECIPIENT_RECEIPT_CONFIRMED'
  ]),
  DISPATCHED: new Set(['RUNNING', 'NEEDS_CONTROLLER_DECISION', 'TIMEOUT', 'DISPATCH_FAILED',
    'DISPATCH_RECEIPT_CONFIRMED', 'RECIPIENT_RECEIPT_CONFIRMED']),
  NEEDS_CONTROLLER_DECISION: new Set(['RUNNING']),
  HANDOFF_FOUND: new Set(['CONTROLLER_READY'])
};

/**
 * Every known state: the states that appear in the graph plus the states
 * that exist only as terminal endpoints.
 */
const STATES = Array.from(new Set([
  ...Object.keys(STATE_EDGES),
  ...TERMINAL_STATES
])).sort();

/** The bounded set of legal batch resolutions. */
const RESOLUTIONS = new Set([
  'ACCEPTED', 'ACCEPTED_FINAL', 'COMPLETED_WITH_FOLLOWUP', 'NEEDS_FOLLOWUP',
  'REJECTED', 'REJECTED_FINAL', 'SUPERSEDED', 'SUPERSEDED_INVALID_SCOPE',
  'DISPATCH_FAILED', 'DISPATCH_BLOCKED_INFRASTRUCTURE', 'CONTROLLER_ABORTED',
  'INVALID_TRANSPORT', 'INTERRUPTED_UNVERIFIED', 'DISPATCH_RECEIPT_CONFIRMED',
  'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'
]);

/** No-code-artifact terminal outcomes backed by a durable dispatch receipt. */
const RECEIPT_RESOLUTIONS = new Set([
  'DISPATCH_RECEIPT_CONFIRMED', 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'
]);

/** The bounded set of legal review decisions. */
const REVIEW_DECISIONS = new Set(['ACCEPTED', 'REJECTED', 'NEEDS_FOLLOWUP']);

/** Resolutions that may not coexist with a code Collection. */
const NO_COLLECTION_RESOLUTIONS = new Set([
  'DISPATCH_FAILED', 'DISPATCH_BLOCKED_INFRASTRUCTURE', 'INVALID_TRANSPORT',
  'INTERRUPTED_UNVERIFIED', 'DISPATCH_RECEIPT_CONFIRMED',
  'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN'
]);

/**
 * Is a transition from `from` to `to` allowed?
 *
 * A transition to an unknown state is never allowed. A transition out of a
 * terminal state is never allowed.
 *
 * @param {string} from current state
 * @param {string} to   proposed next state
 * @returns {boolean}
 */
function transitionAllowed(from, to) {
  if (!STATE_EDGES[from]) return false;
  if (TERMINAL_STATES.has(from)) return false;
  return STATE_EDGES[from].has(to);
}

/**
 * Explain why a transition is refused. Useful for diagnostics; the gate
 * itself is `transitionAllowed`.
 *
 * @returns {{allowed:boolean, reason:string}}
 */
function explainTransition(from, to) {
  if (TERMINAL_STATES.has(from)) {
    return { allowed: false, reason: 'TERMINAL_STATE_HAS_NO_SUCCESSOR:' + from };
  }
  if (!STATE_EDGES[from]) return { allowed: false, reason: 'UNKNOWN_SOURCE_STATE:' + from };
  if (!STATES.includes(to)) return { allowed: false, reason: 'UNKNOWN_TARGET_STATE:' + to };
  if (!STATE_EDGES[from].has(to)) {
    return { allowed: false, reason: 'TRANSITION_NOT_DECLARED:' + from + '->' + to };
  }
  return { allowed: true, reason: 'TRANSITION_DECLARED' };
}

/** Is this a legal resolution value? */
function isResolution(value) {
  return RESOLUTIONS.has(value);
}

/** Is this a legal review decision? */
function isReviewDecision(value) {
  return REVIEW_DECISIONS.has(value);
}

/** Is this state terminal? */
function isTerminal(state) {
  return TERMINAL_STATES.has(state);
}

/**
 * The resolution a state implies, when the task ended without producing an
 * artifact. Returns null when the state does not imply a disposition.
 */
function impliedResolution(state) {
  const map = {
    DISPATCH_RECEIPT_CONFIRMED: 'DISPATCH_RECEIPT_CONFIRMED',
    RECIPIENT_RECEIPT_CONFIRMED: 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN',
    DISPATCH_FAILED: 'DISPATCH_FAILED',
    NO_HANDOFF: 'INVALID_TRANSPORT',
    DUPLICATE_HANDOFF: 'INVALID_TRANSPORT',
    TOKEN_MISMATCH: 'INVALID_TRANSPORT',
    TIMEOUT: 'INTERRUPTED_UNVERIFIED',
    DISPATCH_EVIDENCE_MISMATCH: 'INTERRUPTED_UNVERIFIED',
    POLICY_VIOLATION_INTERNAL_SUBAGENT: 'DISPATCH_BLOCKED_INFRASTRUCTURE'
  };
  return map[state] || null;
}

module.exports = {
  TERMINAL_STATES,
  STATE_EDGES,
  STATES,
  RESOLUTIONS,
  RECEIPT_RESOLUTIONS,
  REVIEW_DECISIONS,
  NO_COLLECTION_RESOLUTIONS,
  transitionAllowed,
  explainTransition,
  isResolution,
  isReviewDecision,
  isTerminal,
  impliedResolution
};
