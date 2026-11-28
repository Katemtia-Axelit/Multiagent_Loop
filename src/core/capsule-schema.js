'use strict';
/**
 * capsule-schema.js
 * ---------------------------------------------------------------------------
 * The ContextCapsule contract: what the control layer produces when it
 * closes a piece of dialogue down into something structured.
 *
 * A Capsule is NOT a prompt block. It is a JSON structure with a hard
 * size ceiling and a hard ceiling on the required-reading list. Those two
 * ceilings are the whole point: without them "read the files you need"
 * degenerates into "scan the whole repository".
 *
 * The Capsule is `core`: pure validation over a plain object.
 * See PLAN_MULTIAGENT_LOOP.md §3.1.
 */

/** The maximum serialized size of a capsule. */
const MAX_CAPSULE_BYTES = 12 * 1024;

/** The maximum number of entries in the required-reading list. */
const MAX_REQUIRED_READING = 3;

/** The maximum number of lines a single required-reading entry may open. */
const MAX_READING_LINES = 500;

/** The maximum number of explicit unknowns. */
const MAX_UNKNOWNS = 12;

/** The maximum number of non-goals. */
const MAX_NON_GOALS = 8;

/** The maximum number of deliverables. */
const MAX_DELIVERABLES = 8;

/** The modes a capsule may ask for. */
const MODES = ['Agent', 'Ask', 'Plan', 'Debug'];

/** The mutations a capsule may ask for. */
const MUTATIONS = ['ALLOW', 'READ_ONLY'];

const CAPSULE_SCHEMA_VERSION = 1;

/**
 * Validate a capsule.
 *
 * @param {object} capsule
 * @returns {string[]} issue codes; empty means the capsule is valid
 */
function validateCapsule(capsule) {
  const issues = [];
  if (!capsule || typeof capsule !== 'object' || Array.isArray(capsule)) {
    return ['CAPSULE_NOT_AN_OBJECT'];
  }
  if (capsule.schema_version !== CAPSULE_SCHEMA_VERSION) issues.push('CAPSULE_SCHEMA_VERSION_INVALID');

  issues.push(...validateIntent(capsule.intent));
  issues.push(...validateScope(capsule.scope));
  issues.push(...validateConstraints(capsule.constraints));
  issues.push(...validateUnknowns(capsule.unknowns));
  issues.push(...validateRequiredReading(capsule.required_reading));
  issues.push(...validateBudget(capsule.budget));
  issues.push(...validateEvidence(capsule.evidence));

  if (!issues.includes('CAPSULE_TOO_LARGE')) {
    const size = Buffer.byteLength(JSON.stringify(capsule), 'utf8');
    if (size > MAX_CAPSULE_BYTES) issues.push('CAPSULE_TOO_LARGE');
  }
  return [...new Set(issues)];
}

/** Validate the intent block. */
function validateIntent(intent) {
  const issues = [];
  const i = intent || {};
  if (typeof i.purpose !== 'string' || i.purpose.trim().length < 12) issues.push('CAPSULE_PURPOSE_INVALID');
  if (i.purpose && i.purpose.length > 350) issues.push('CAPSULE_PURPOSE_TOO_LONG');
  if (!Array.isArray(i.non_goals) || i.non_goals.length > MAX_NON_GOALS) {
    issues.push('CAPSULE_NON_GOALS_INVALID');
  } else if (i.non_goals.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('CAPSULE_NON_GOALS_INVALID');
  }
  if (!Array.isArray(i.deliverables) || i.deliverables.length < 1 || i.deliverables.length > MAX_DELIVERABLES) {
    issues.push('CAPSULE_DELIVERABLES_INVALID');
  } else if (i.deliverables.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('CAPSULE_DELIVERABLES_INVALID');
  }
  return issues;
}

/**
 * Validate the scope block.
 *
 * The scope of a capsule is the AUTHORIZATION the human grants, so it is
 * validated by the same policy the execution layer enforces. A capsule
 * that cannot pass the scope policy would produce an envelope that fails
 * later - better to fail here.
 */
function validateScope(scope) {
  if (!scope || typeof scope !== 'object') return ['CAPSULE_SCOPE_REQUIRED'];
  const scopePolicy = require('./scope-policy.js');
  // The scope is validated under the mutation the capsule asks for, so a
  // READ_ONLY capsule with an empty file list is legal.
  const mode = scope.mutation === 'READ_ONLY' ? 'READ_ONLY' : 'ALLOW';
  const shaped = scope.kind === 'module'
    ? { kind: 'module', modules: scope.modules }
    : { kind: 'files', files: scope.files };
  return scopePolicy.validateScope(shaped, { mode });
}

/** Validate the constraints block. */
function validateConstraints(constraints) {
  const issues = [];
  const c = constraints || {};
  if (!MUTATIONS.includes(c.mutation)) issues.push('CAPSULE_MUTATION_INVALID');
  if (!MODES.includes(c.mode)) issues.push('CAPSULE_MODE_INVALID');
  if (c.mode !== 'Agent' && c.mutation !== 'READ_ONLY') issues.push('CAPSULE_NATIVE_MODE_REQUIRES_READ_ONLY');
  if (typeof c.workspace_ref !== 'string' || !/^workspace:[A-Za-z0-9_-]+$/.test(c.workspace_ref)) {
    issues.push('CAPSULE_WORKSPACE_REF_INVALID');
  }
  if (typeof c.carrier !== 'string' || !c.carrier.trim()) issues.push('CAPSULE_CARRIER_REQUIRED');
  return issues;
}

/**
 * Validate the unknowns list.
 *
 * An empty unknowns list is allowed but NOT encouraged: the plan requires
 * the unknowns to be explicit, and "I did not think of any" is itself a
 * claim that should have to be earned.
 */
function validateUnknowns(unknowns) {
  const issues = [];
  if (!Array.isArray(unknowns)) return ['CAPSULE_UNKNOWNS_INVALID'];
  if (unknowns.length > MAX_UNKNOWNS) issues.push('CAPSULE_UNKNOWNS_TOO_MANY');
  for (const item of unknowns) {
    if (typeof item === 'string') {
      if (!item.trim()) issues.push('CAPSULE_UNKNOWN_INVALID');
      continue;
    }
    if (!item || typeof item !== 'object') { issues.push('CAPSULE_UNKNOWN_INVALID'); continue; }
    if (typeof item.question !== 'string' || !item.question.trim()) issues.push('CAPSULE_UNKNOWN_INVALID');
  }
  return issues;
}

/**
 * Validate the required-reading list.
 *
 * At most three entries, each with a path, a purpose and a line budget.
 * The line budget is what keeps the list from turning into "read these
 * three enormous files".
 */
function validateRequiredReading(reading) {
  const issues = [];
  if (!Array.isArray(reading)) return ['CAPSULE_REQUIRED_READING_INVALID'];
  if (reading.length > MAX_REQUIRED_READING) issues.push('CAPSULE_REQUIRED_READING_TOO_MANY');
  for (const entry of reading) {
    if (!entry || typeof entry !== 'object') { issues.push('CAPSULE_READING_ENTRY_INVALID'); continue; }
    if (typeof entry.path !== 'string' || !entry.path.trim()) issues.push('CAPSULE_READING_PATH_REQUIRED');
    if (typeof entry.purpose !== 'string' || !entry.purpose.trim()) issues.push('CAPSULE_READING_PURPOSE_REQUIRED');
    if (!Number.isInteger(entry.max_lines) || entry.max_lines < 1 || entry.max_lines > MAX_READING_LINES) {
      issues.push('CAPSULE_READING_MAX_LINES_INVALID');
    }
  }
  return issues;
}

/** Validate the budget block. */
function validateBudget(budget) {
  const issues = [];
  const b = budget || {};
  if (!Number.isInteger(b.max_tool_calls) || b.max_tool_calls < 5 || b.max_tool_calls > 80) {
    issues.push('CAPSULE_TOOL_BUDGET_INVALID');
  }
  if (!Number.isInteger(b.max_debug_cycles) || b.max_debug_cycles < 0 || b.max_debug_cycles > 5) {
    issues.push('CAPSULE_DEBUG_BUDGET_INVALID');
  }
  if (!Number.isInteger(b.expected_minutes) || b.expected_minutes < 1 || b.expected_minutes > 120) {
    issues.push('CAPSULE_EXPECTED_MINUTES_INVALID');
  }
  if (!Number.isInteger(b.review_after_minutes) || b.review_after_minutes < 20 || b.review_after_minutes > 240) {
    issues.push('CAPSULE_REVIEW_AFTER_MINUTES_INVALID');
  }
  if (Number.isInteger(b.expected_minutes) && Number.isInteger(b.review_after_minutes) &&
      b.review_after_minutes < b.expected_minutes) {
    issues.push('CAPSULE_REVIEW_BELOW_EXPECTED');
  }
  return issues;
}

/** Validate the evidence list. */
function validateEvidence(evidence) {
  if (!Array.isArray(evidence)) return ['CAPSULE_EVIDENCE_INVALID'];
  for (const item of evidence) {
    if (!item || typeof item !== 'object') return ['CAPSULE_EVIDENCE_INVALID'];
    if (typeof item.ref !== 'string' || !item.ref.trim()) return ['CAPSULE_EVIDENCE_REF_REQUIRED'];
  }
  return [];
}

module.exports = {
  CAPSULE_SCHEMA_VERSION,
  MAX_CAPSULE_BYTES,
  MAX_REQUIRED_READING,
  MAX_READING_LINES,
  MAX_UNKNOWNS,
  MAX_NON_GOALS,
  MAX_DELIVERABLES,
  MODES,
  MUTATIONS,
  validateCapsule,
  validateIntent,
  validateScope,
  validateConstraints,
  validateUnknowns,
  validateRequiredReading,
  validateBudget,
  validateEvidence
};
