'use strict';
/**
 * capsule.js
 * ---------------------------------------------------------------------------
 * Control layer: closing a piece of dialogue down into a ContextCapsule.
 *
 * The capsule is STRUCTURED, not a prompt blob. It has two hard ceilings
 * that exist to stop the failure mode "the agent reads whatever it
 * wants":
 *
 *   - the serialized capsule is at most 12KB
 *   - the required-reading list holds at most 3 entries, each with a line
 *     budget
 *
 * The unknowns list is mandatory and explicit. "I did not think of any"
 * is a claim, and per AGENTS.md §4 an unknown must never be silently
 * turned into a pass.
 *
 * This module is `control`. It depends only on `core`.
 * See PLAN_MULTIAGENT_LOOP.md §3.1.
 */

const crypto = require('node:crypto');

const capsuleSchema = require('../core/capsule-schema.js');
const scopePolicy = require('../core/scope-policy.js');

/**
 * Build a capsule from a draft.
 *
 * The builder fills the defaults, clamps what it can, and REFUSES to
 * silently drop a required-reading entry beyond the ceiling - that
 * overflow is surfaced as an issue, not trimmed.
 *
 * @param {object} draft
 * @param {object} options {now}
 * @returns {{capsule:object, issues:string[]}}
 */
function buildCapsule(draft, options = {}) {
  const d = draft || {};
  const now = options.now ? new Date(options.now).toISOString() : new Date().toISOString();

  const intent = d.intent || {};
  const scope = d.scope || {};
  const constraints = d.constraints || {};
  const budget = d.budget || {};
  const mutation = constraints.mutation === 'ALLOW' ? 'ALLOW' : 'READ_ONLY';

  const capsule = {
    schema_version: capsuleSchema.CAPSULE_SCHEMA_VERSION,
    capsule_id: d.capsule_id || ('CAP_' + crypto.randomBytes(6).toString('hex').toUpperCase()),
    created_at: d.created_at || now,
    intent: {
      purpose: typeof intent.purpose === 'string' ? intent.purpose.trim() : '',
      non_goals: Array.isArray(intent.non_goals)
        ? intent.non_goals.filter((x) => typeof x === 'string' && x.trim()).slice(0, capsuleSchema.MAX_NON_GOALS)
        : [],
      deliverables: Array.isArray(intent.deliverables)
        ? intent.deliverables.filter((x) => typeof x === 'string' && x.trim()).slice(0, capsuleSchema.MAX_DELIVERABLES)
        : []
    },
    scope: {
      kind: scope.kind === 'module' ? 'module' : 'files',
      files: scope.kind === 'module'
        ? []
        : (Array.isArray(scope.files) ? scope.files.filter((x) => typeof x === 'string' && x.trim()) : []),
      modules: scope.kind === 'module' && Array.isArray(scope.modules)
        ? scope.modules.map((m) => ({
          root: m && m.root,
          include: m && Array.isArray(m.include) ? m.include.slice() : [],
          exclude: m && Array.isArray(m.exclude) ? m.exclude.slice() : []
        }))
        : [],
      protected_prefixes: Array.isArray(scope.protected_prefixes)
        ? scope.protected_prefixes.slice()
        : scopePolicy.PROTECTED_PREFIXES.slice()
    },
    constraints: {
      mutation,
      mode: capsuleSchema.MODES.includes(constraints.mode) ? constraints.mode : 'Agent',
      workspace_ref: constraints.workspace_ref || null,
      carrier: constraints.carrier || 'cursor-ide',
      subagent_policy: 'DENY_INTERNAL',
      handoff_policy: 'HISTORICAL_BY_TASK_TOKEN'
    },
    budget: {
      max_tool_calls: Number.isInteger(budget.max_tool_calls) ? budget.max_tool_calls : 40,
      max_debug_cycles: Number.isInteger(budget.max_debug_cycles) ? budget.max_debug_cycles : 2,
      expected_minutes: Number.isInteger(budget.expected_minutes) ? budget.expected_minutes : 30,
      review_after_minutes: Number.isInteger(budget.review_after_minutes) ? budget.review_after_minutes : 60
    },
    required_reading: Array.isArray(d.required_reading)
      ? d.required_reading.map((entry) => ({
        path: entry && entry.path,
        purpose: entry && entry.purpose,
        max_lines: entry && entry.max_lines
      }))
      : [],
    unknowns: Array.isArray(d.unknowns)
      ? d.unknowns.map((item) => {
        if (typeof item === 'string') return { question: item, blocking: false };
        return {
          question: item && item.question,
          blocking: item && item.blocking === true,
          owner: item && item.owner ? item.owner : null
        };
      })
      : [],
    evidence: Array.isArray(d.evidence)
      ? d.evidence.map((item) => ({
        ref: item && item.ref,
        note: item && item.note ? item.note : ''
      }))
      : [],
    // The routing signals the classifier needs, gathered at capsule time
    // so that the classifier itself stays a pure function.
    signals: {
      deterministic: d.signals && d.signals.deterministic === true,
      known_paths: d.signals ? d.signals.known_paths !== false : true,
      single_file: d.signals && d.signals.single_file === true,
      irreversible: d.signals && d.signals.irreversible === true,
      scope_size: d.signals && Number.isInteger(d.signals.scope_size)
        ? d.signals.scope_size
        : (scope.kind === 'files' ? (scope.files || []).length : (scope.modules || []).length),
      uncertainty: d.signals && Number.isInteger(d.signals.uncertainty)
        ? d.signals.uncertainty
        : (Array.isArray(d.unknowns) ? d.unknowns.length : 0)
    }
  };

  const issues = capsuleSchema.validateCapsule(capsule);

  // A capsule that is too large is refused, and the caller is told which
  // part pushed it over. Silently trimming would change what was agreed.
  if (issues.includes('CAPSULE_TOO_LARGE')) {
    issues.push('CAPSULE_REQUIRES_NARROWING');
  }
  if (capsule.required_reading.length > capsuleSchema.MAX_REQUIRED_READING) {
    issues.push('CAPSULE_READING_OVERFLOW');
  }

  return { capsule, issues: [...new Set(issues)] };
}

/**
 * The routing input derived from a capsule.
 *
 * The capsule carries raw signals; the classifier decides. This function
 * only reshapes.
 *
 * @param {object} capsule
 * @returns {object} the capsule in the shape `routing-decision.classify` reads
 */
function toRoutingInput(capsule) {
  const c = capsule || {};
  const s = c.signals || {};
  return {
    deterministic: s.deterministic === true,
    knownPaths: s.known_paths !== false,
    singleFile: s.single_file === true,
    irreversible: s.irreversible === true,
    scopeSize: Number.isInteger(s.scope_size) ? s.scope_size : 1,
    uncertainty: Number.isInteger(s.uncertainty) ? s.uncertainty : 0,
    predictedMinutes: c.budget && c.budget.expected_minutes
  };
}

/**
 * The serialized size of a capsule.
 * @param {object} capsule
 * @returns {number} bytes
 */
function capsuleBytes(capsule) {
  return Buffer.byteLength(JSON.stringify(capsule || {}), 'utf8');
}

module.exports = {
  buildCapsule,
  toRoutingInput,
  capsuleBytes,
  MAX_CAPSULE_BYTES: capsuleSchema.MAX_CAPSULE_BYTES,
  MAX_REQUIRED_READING: capsuleSchema.MAX_REQUIRED_READING
};
