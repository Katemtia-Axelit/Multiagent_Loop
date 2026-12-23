'use strict';
/**
 * envelope-v4.js
 * ---------------------------------------------------------------------------
 * The unified task envelope, version 4.
 *
 * V3 envelopes (the `cursor-primary-task-runner.js` shape) remain valid.
 * V4 is a SUPERVIEW of V3: the invariant `V4.valid ==> V3.valid` holds
 * and is locked by a test.
 *
 * The envelope is the ONLY contract the execution layer reads. It carries
 * the final topology, not the upstream process: the worker sees the prompt
 * and the scope, and nothing about how the task was decided.
 *
 * Canonical JSON Schema (draft):
 *
 * {
 *   "schema_version": 1,
 *   "contract_version": 4,
 *   "identity": {
 *     "task_id":     "[A-Z0-9-]{10,110}",
 *     "task_token": "[A-Z0-9_]{12,110}",
 *     "batch_id":   "[A-Z0-9_]{10,110}",
 *     "parent_token": null | "[A-Z0-9_]{12,110}"
 *   },
 *   "intent": {
 *     "purpose": "string, 12..350 chars",
 *     "non_goals": "string[], <=8",
 *     "deliverables": "string[], 1..8"
 *   },
 *   "scope": {
 *     "kind": "files" | "module",
 *     "files": "string[], <=32 concrete paths (kind=files)",
 *     "modules": "{root,include[],exclude[]}[] (kind=module)",
 *     "protected_prefixes": "string[]"
 *   },
 *   "execution": {
 *     "mutation": "ALLOW" | "READ_ONLY",
 *     "mode": "Agent" | "Ask" | "Plan" | "Debug",
 *     "chat": "NEW",
 *     "subagent_policy": "DENY_INTERNAL",
 *     "handoff_policy": "HISTORICAL_BY_TASK_TOKEN",
 *     "workspace_ref": "workspace:<id>",
 *     "carrier": "string",
 *     "model_profile": "{model,context,reasoning,fast}",
 *     "external_writes": "string[]"
 *   },
 *   "budget": {
 *     "max_tool_calls": 5..80,
 *     "max_debug_cycles": 0..5,
 *     "expected_minutes": 1..120,
 *     "review_after_minutes": >= expected_minutes, <=240
 *   },
 *   "resource": {
 *     "carrier": "string",
 *     "quota_unit": "UNDEFINED",
 *     "declared": "{max_tool_calls, expected_minutes}"
 *   },
 *   "routing": {
 *     "tier": "L0".."L5",
 *     "tier_source": "AUTO" | "HUMAN_OVERRIDE",
 *     "tier_override_reason": null | string,
 *     "topology": "{kind, rounds, seats}",
 *     "roundtable_approved": boolean
 *   },
 *   "acceptance": {
 *     "acceptance_tests": "string[], <=10",
 *     "stop_conditions": "string[], <=8"
 *   },
 *   "isolation": {
 *     "worktree_path": "string",
 *     "branch": "task/<TASK_TOKEN>",
 *     "base_sha": "<40 hex>"
 *   },
 *   "provenance": {
 *     "prompt_sha256": "<64 hex>",
 *     "contract_sha256": "<64 hex>",
 *     "created_at": "<iso8601>",
 *     "envelope_epoch": "string"
 *   }
 * }
 *
 * This module is `core`: pure functions. See PLAN_MULTIAGENT_LOOP.md §4.1.
 */

const crypto = require('node:crypto');

const scopePolicy = require('./scope-policy.js');

const CONTRACT_VERSION = 4;
const SCHEMA_VERSION = 1;

const MODES = ['Agent', 'Ask', 'Plan', 'Debug'];
const MUTATIONS = ['ALLOW', 'READ_ONLY'];
const TIERS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];
const TOPOLOGY_KINDS = ['script', 'dag', 'dual_control', 'roundtable', 'escalation'];

const TASK_ID_RE = /^[A-Z0-9_-]{10,110}$/;
const TASK_TOKEN_RE = /^[A-Z0-9_]{12,110}$/;
const BATCH_ID_RE = /^[A-Z0-9_]{10,110}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SHA1_RE = /^[0-9a-f]{40}$/;

/**
 * The default protected prefixes. The scope policy's own list is the
 * authority; this is the value written into a new envelope.
 */
const DEFAULT_PROTECTED_PREFIXES = scopePolicy.PROTECTED_PREFIXES.slice();

/**
 * Validate an envelope.
 *
 * @param {object} envelope
 * @returns {string[]} issue codes; empty means the envelope is valid
 */
function validate(envelope) {
  const issues = [];
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return ['INVALID_ENVELOPE'];
  }

  if (envelope.schema_version !== SCHEMA_VERSION) issues.push('INVALID_SCHEMA_VERSION');
  if (envelope.contract_version !== CONTRACT_VERSION) issues.push('CONTRACT_VERSION_4_REQUIRED');

  issues.push(...validateIdentity(envelope.identity));
  issues.push(...validateIntent(envelope.intent));
  issues.push(...validateScope(envelope.scope, envelope.execution));
  issues.push(...validateExecution(envelope.execution));
  issues.push(...validateBudget(envelope.budget));
  issues.push(...validateResource(envelope.resource, envelope.execution));
  issues.push(...validateRouting(envelope.routing));
  issues.push(...validateAcceptance(envelope.acceptance));
  issues.push(...validateIsolation(envelope.isolation));
  issues.push(...validateProvenance(envelope.provenance));

  return [...new Set(issues)];
}

/** Validate the identity block. */
function validateIdentity(identity) {
  const issues = [];
  const i = identity || {};
  if (!TASK_ID_RE.test(String(i.task_id || ''))) issues.push('INVALID_TASK_ID');
  if (!TASK_TOKEN_RE.test(String(i.task_token || ''))) issues.push('INVALID_TASK_TOKEN');
  if (!BATCH_ID_RE.test(String(i.batch_id || ''))) issues.push('INVALID_BATCH_ID');
  if (i.parent_token !== null && i.parent_token !== undefined &&
      !TASK_TOKEN_RE.test(String(i.parent_token))) {
    issues.push('INVALID_PARENT_TOKEN');
  }
  if (i.parent_token && i.parent_token === i.task_token) issues.push('PARENT_TOKEN_SELF_REFERENCE');
  return issues;
}

/** Validate the intent block. */
function validateIntent(intent) {
  const issues = [];
  const i = intent || {};
  if (typeof i.purpose !== 'string' || i.purpose.length < 12 || i.purpose.length > 350) {
    issues.push('PURPOSE_INVALID');
  }
  if (!Array.isArray(i.non_goals) || i.non_goals.length > 8 ||
      i.non_goals.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('NON_GOALS_INVALID');
  }
  if (!Array.isArray(i.deliverables) || i.deliverables.length < 1 || i.deliverables.length > 8 ||
      i.deliverables.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('DELIVERABLES_INVALID');
  }
  return issues;
}

/** Validate the scope block against the scope policy. */
function validateScope(scope, execution) {
  const mode = (execution && execution.mutation) || 'READ_ONLY';
  return scopePolicy.validateScope(scope, { mode });
}

/** Validate the execution block. */
function validateExecution(execution) {
  const issues = [];
  const e = execution || {};
  if (!MUTATIONS.includes(e.mutation)) issues.push('MUTATION_INVALID');
  if (!MODES.includes(e.mode)) issues.push('UNSUPPORTED_MODE');
  if (e.mode !== 'Agent' && e.mutation !== 'READ_ONLY') issues.push('NATIVE_MODE_REQUIRES_READ_ONLY');
  if (e.chat !== 'NEW') issues.push('REQUIRES_NEW_TOP_LEVEL_CHAT');
  if (e.subagent_policy !== 'DENY_INTERNAL') issues.push('SUBAGENTS_FORBIDDEN');
  if (e.handoff_policy !== 'HISTORICAL_BY_TASK_TOKEN') issues.push('HANDOFF_POLICY_INVALID');
  if (typeof e.carrier !== 'string' || !e.carrier.trim()) issues.push('CARRIER_REQUIRED');
  if (typeof e.workspace_ref !== 'string' || !/^workspace:[A-Za-z0-9_-]+$/.test(e.workspace_ref)) {
    issues.push('WORKSPACE_REF_INVALID');
  }
  if (e.external_writes !== undefined && e.external_writes !== null) {
    if (!Array.isArray(e.external_writes)) issues.push('EXTERNAL_WRITES_INVALID');
    else if (e.external_writes.some((x) => typeof x !== 'string' || !x.trim())) {
      issues.push('EXTERNAL_WRITES_INVALID');
    }
  }
  return issues;
}

/** Validate the budget block. */
function validateBudget(budget) {
  const issues = [];
  const b = budget || {};
  if (!Number.isInteger(b.max_tool_calls) || b.max_tool_calls < 5 || b.max_tool_calls > 80) {
    issues.push('TOOL_BUDGET_INVALID');
  }
  if (!Number.isInteger(b.max_debug_cycles) || b.max_debug_cycles < 0 || b.max_debug_cycles > 5) {
    issues.push('DEBUG_BUDGET_INVALID');
  }
  if (!Number.isInteger(b.expected_minutes) || b.expected_minutes < 1 || b.expected_minutes > 120) {
    issues.push('EXPECTED_MINUTES_INVALID');
  }
  if (!Number.isInteger(b.review_after_minutes) || b.review_after_minutes < 20 || b.review_after_minutes > 240) {
    issues.push('REVIEW_AFTER_MINUTES_INVALID');
  }
  if (Number.isInteger(b.expected_minutes) && Number.isInteger(b.review_after_minutes) &&
      b.review_after_minutes < b.expected_minutes) {
    issues.push('REVIEW_AFTER_MINUTES_BELOW_EXPECTED');
  }
  return issues;
}

/**
 * Validate the resource block.
 *
 * `quota_unit` MUST be "UNDEFINED" while the unit is undefined. Inventing
 * a number here would build an allocation policy on false precision.
 */
function validateResource(resource, execution) {
  const issues = [];
  const r = resource || {};
  if (r.quota_unit !== 'UNDEFINED') issues.push('QUOTA_UNIT_MUST_BE_UNDEFINED');
  if (typeof r.carrier !== 'string' || !r.carrier.trim()) issues.push('RESOURCE_CARRIER_REQUIRED');
  if (execution && execution.carrier && r.carrier && execution.carrier !== r.carrier) {
    issues.push('RESOURCE_CARRIER_MISMATCH');
  }
  return issues;
}

/** Validate the routing block. */
function validateRouting(routing) {
  const issues = [];
  const r = routing || {};
  if (!TIERS.includes(r.tier)) issues.push('ROUTING_TIER_INVALID');
  if (!['AUTO', 'HUMAN_OVERRIDE'].includes(r.tier_source)) issues.push('ROUTING_TIER_SOURCE_INVALID');
  if (r.tier_source === 'HUMAN_OVERRIDE' && !r.tier_override_reason) {
    issues.push('TIER_OVERRIDE_REASON_REQUIRED');
  }
  const t = r.topology || {};
  if (!TOPOLOGY_KINDS.includes(t.kind)) issues.push('TOPOLOGY_KIND_INVALID');
  if (!Number.isInteger(t.rounds) || t.rounds < 0 || t.rounds > 3) issues.push('TOPOLOGY_ROUNDS_INVALID');
  if (!Number.isInteger(t.seats) || t.seats < 0 || t.seats > 5) issues.push('TOPOLOGY_SEATS_INVALID');
  if (r.roundtable_approved !== undefined && typeof r.roundtable_approved !== 'boolean') {
    issues.push('ROUNDTABLE_APPROVED_INVALID');
  }
  if (t.kind === 'roundtable' && r.roundtable_approved !== true) {
    issues.push('ROUNDTABLE_REQUIRES_APPROVAL');
  }
  return issues;
}

/** Validate the acceptance block. */
function validateAcceptance(acceptance) {
  const issues = [];
  const a = acceptance || {};
  if (!Array.isArray(a.acceptance_tests) || a.acceptance_tests.length > 10 ||
      a.acceptance_tests.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('ACCEPTANCE_TESTS_INVALID');
  }
  if (!Array.isArray(a.stop_conditions) || a.stop_conditions.length > 8 ||
      a.stop_conditions.some((x) => typeof x !== 'string' || !x.trim())) {
    issues.push('STOP_CONDITIONS_INVALID');
  }
  return issues;
}

/** Validate the isolation block. */
function validateIsolation(isolation) {
  const issues = [];
  const i = isolation || {};
  if (typeof i.worktree_path !== 'string' || !i.worktree_path.trim()) {
    issues.push('WORKTREE_PATH_REQUIRED');
  }
  if (typeof i.branch !== 'string' || !/^task\/[A-Z0-9_]{12,110}$/.test(i.branch)) {
    issues.push('ISOLATION_BRANCH_INVALID');
  }
  if (!SHA1_RE.test(String(i.base_sha || ''))) issues.push('ISOLATION_BASE_SHA_INVALID');
  return issues;
}

/** Validate the provenance block. */
function validateProvenance(provenance) {
  const issues = [];
  const p = provenance || {};
  if (!SHA256_RE.test(String(p.prompt_sha256 || ''))) issues.push('PROMPT_SHA256_INVALID');
  if (!SHA256_RE.test(String(p.contract_sha256 || ''))) issues.push('CONTRACT_SHA256_INVALID');
  if (!p.created_at || !Number.isFinite(Date.parse(p.created_at))) issues.push('CREATED_AT_INVALID');
  if (typeof p.envelope_epoch !== 'string' || !p.envelope_epoch.trim()) {
    issues.push('ENVELOPE_EPOCH_REQUIRED');
  }
  return issues;
}

/**
 * Normalize a draft envelope: fill defaults, drop unknown keys, and
 * canonicalize ordering.
 *
 * @param {object} draft
 * @param {object} options {now}
 * @returns {{envelope:object, issues:string[]}}
 */
function normalize(draft, options = {}) {
  const issues = [];
  const d = draft || {};
  const now = options.now ? new Date(options.now).toISOString() : new Date().toISOString();

  const identity = d.identity || {};
  const intent = d.intent || {};
  const scope = d.scope || {};
  const execution = d.execution || {};
  const budget = d.budget || {};
  const resource = d.resource || {};
  const routing = d.routing || {};
  const acceptance = d.acceptance || {};
  const isolation = d.isolation || {};
  const provenance = d.provenance || {};

  const envelope = {
    schema_version: SCHEMA_VERSION,
    contract_version: CONTRACT_VERSION,
    identity: {
      task_id: identity.task_id || null,
      task_token: identity.task_token || null,
      batch_id: identity.batch_id || null,
      parent_token: identity.parent_token === undefined ? null : identity.parent_token
    },
    intent: {
      purpose: intent.purpose || '',
      non_goals: Array.isArray(intent.non_goals) ? intent.non_goals.slice() : [],
      deliverables: Array.isArray(intent.deliverables) ? intent.deliverables.slice() : []
    },
    scope: {
      kind: scope.kind || 'files',
      // A READ_ONLY task may not carry a write scope; drop it rather than
      // report a conflict the caller can trivially avoid.
      files: (scope.kind || 'files') === 'module'
        ? []
        : (Array.isArray(scope.files) ? scope.files.slice() : []),
      modules: Array.isArray(scope.modules) ? scope.modules.map((m) => ({
        root: m && m.root,
        include: m && Array.isArray(m.include) ? m.include.slice() : [],
        exclude: m && Array.isArray(m.exclude) ? m.exclude.slice() : []
      })) : [],
      protected_prefixes: Array.isArray(scope.protected_prefixes)
        ? scope.protected_prefixes.slice()
        : DEFAULT_PROTECTED_PREFIXES.slice()
    },
    execution: {
      mutation: execution.mutation || 'READ_ONLY',
      mode: execution.mode || 'Agent',
      chat: execution.chat || 'NEW',
      subagent_policy: execution.subagent_policy || 'DENY_INTERNAL',
      handoff_policy: execution.handoff_policy || 'HISTORICAL_BY_TASK_TOKEN',
      workspace_ref: execution.workspace_ref || null,
      carrier: execution.carrier || 'cursor-ide',
      model_profile: execution.model_profile
        ? { ...execution.model_profile }
        : { model: null, context: null, reasoning: 'Low', fast: false },
      external_writes: Array.isArray(execution.external_writes) ? execution.external_writes.slice() : []
    },
    budget: {
      max_tool_calls: budget.max_tool_calls,
      max_debug_cycles: budget.max_debug_cycles,
      expected_minutes: budget.expected_minutes,
      review_after_minutes: budget.review_after_minutes
    },
    resource: {
      carrier: resource.carrier || execution.carrier || 'cursor-ide',
      quota_unit: 'UNDEFINED',
      declared: {
        max_tool_calls: budget.max_tool_calls,
        expected_minutes: budget.expected_minutes
      }
    },
    routing: {
      tier: routing.tier || 'L2',
      tier_source: routing.tier_source || 'AUTO',
      tier_override_reason: routing.tier_override_reason === undefined ? null : routing.tier_override_reason,
      topology: {
        kind: (routing.topology && routing.topology.kind) || 'dag',
        rounds: (routing.topology && routing.topology.rounds) || 0,
        seats: (routing.topology && routing.topology.seats) || 0
      },
      roundtable_approved: routing.roundtable_approved === true
    },
    acceptance: {
      acceptance_tests: Array.isArray(acceptance.acceptance_tests) ? acceptance.acceptance_tests.slice() : [],
      stop_conditions: Array.isArray(acceptance.stop_conditions) ? acceptance.stop_conditions.slice() : []
    },
    isolation: {
      worktree_path: isolation.worktree_path || null,
      branch: isolation.branch || null,
      base_sha: isolation.base_sha || null
    },
    provenance: {
      prompt_sha256: provenance.prompt_sha256 || null,
      contract_sha256: provenance.contract_sha256 || null,
      created_at: provenance.created_at || now,
      envelope_epoch: provenance.envelope_epoch || 'UNSPECIFIED'
    }
  };

  return { envelope, issues: validate(envelope) };
}

/**
 * Canonical serialization: stable key order, so the hash of an envelope is
 * reproducible.
 *
 * @param {object} envelope
 * @returns {string}
 */
function canonicalize(envelope) {
  return JSON.stringify(sortKeys(envelope));
}

/** Recursively sort object keys. */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

/**
 * The authorization fingerprint of an envelope.
 *
 * The fingerprint covers the AUTHORIZATION, not the moment the envelope was
 * produced. `provenance` is therefore excluded: it carries `created_at` and
 * the digest fields themselves, so including it would make every synthesis
 * of the same contract produce a different digest. That defeats the purpose
 * of the digest as an idempotency key, and it made the "synthesis is
 * deterministic" assertion pass only when two calls happened to land in the
 * same millisecond.
 *
 * @param {object} envelope
 * @returns {string} sha256 hex of the canonical authorization content
 */
function deriveScopeDigest(envelope) {
  return crypto.createHash('sha256').update(canonicalizeAuthorization(envelope)).digest('hex');
}

/**
 * Canonical serialization of the authorization content only.
 *
 * Identical to `canonicalize` except that `provenance` is removed, so the
 * result is stable across time for the same contract.
 *
 * @param {object} envelope
 * @returns {string}
 */
function canonicalizeAuthorization(envelope) {
  if (!envelope || typeof envelope !== 'object') return JSON.stringify(sortKeys(envelope));
  const { provenance, ...rest } = envelope;
  return JSON.stringify(sortKeys(rest));
}

/**
 * Build the prompt the execution layer reads.
 *
 * This is a PURE FUNCTION: the same envelope always yields the same
 * bytes. The execution layer never sees the upstream decision process.
 *
 * @param {object} envelope
 * @returns {string}
 */
function buildPrompt(envelope) {
  if (!envelope || typeof envelope !== 'object') return '';
  const identity = envelope.identity || {};
  const intent = envelope.intent || {};
  const execution = envelope.execution || {};
  const budget = envelope.budget || {};
  const acceptance = envelope.acceptance || {};

  const lines = [];
  lines.push('TASK_TOKEN: ' + (identity.task_token || ''));
  lines.push('TASK_ID: ' + (identity.task_id || ''));
  lines.push('BATCH_ID: ' + (identity.batch_id || ''));
  lines.push('');
  lines.push('PURPOSE');
  lines.push(intent.purpose || '');
  if ((intent.non_goals || []).length) {
    lines.push('');
    lines.push('NON-GOALS');
    for (const goal of intent.non_goals) lines.push('- ' + goal);
  }
  if ((intent.deliverables || []).length) {
    lines.push('');
    lines.push('DELIVERABLES');
    for (const item of intent.deliverables) lines.push('- ' + item);
  }
  lines.push('');
  lines.push('EXECUTION');
  lines.push('mode: ' + (execution.mode || ''));
  lines.push('mutation: ' + (execution.mutation || ''));
  lines.push('carrier: ' + (execution.carrier || ''));
  if (execution.model_profile && execution.model_profile.model) {
    lines.push('model: ' + execution.model_profile.model);
  }
  if ((execution.external_writes || []).length) {
    lines.push('external writes: ' + execution.external_writes.join(', '));
  }
  lines.push('budget: max_tool_calls=' + budget.max_tool_calls +
    ' max_debug_cycles=' + budget.max_debug_cycles +
    ' expected_minutes=' + budget.expected_minutes +
    ' review_after_minutes=' + budget.review_after_minutes);
  lines.push('');
  lines.push('ACCEPTANCE TESTS');
  for (const test of acceptance.acceptance_tests || []) lines.push('- ' + test);
  lines.push('');
  lines.push('STOP CONDITIONS');
  for (const condition of acceptance.stop_conditions || []) lines.push('- ' + condition);
  lines.push('');
  lines.push('TASK_TOKEN: ' + (identity.task_token || ''));

  return lines.join('\n');
}

/**
 * Map a V4 envelope onto the V3 shape the runner already understands.
 *
 * The V3 shape has no module scope, no topology, no resource block and no
 * external writes. Those fields are DROPPED, never invented.
 *
 * A module scope has no V3 equivalent and is NOT resolved here: the V3
 * `write_scope` is a bounded list of concrete files. Resolving a module
 * scope requires a repository root, which the execution layer supplies
 * through the scope policy, not through this mapper.
 *
 * @param {object} envelope a V4 envelope
 * @param {object} options {resolvedFiles} pre-resolved concrete files for a
 *   module scope
 * @returns {object} a V3-shaped envelope
 */
function toV3(envelope, options = {}) {
  const e = envelope || {};
  const identity = e.identity || {};
  const intent = e.intent || {};
  const scope = e.scope || {};
  const execution = e.execution || {};
  const budget = e.budget || {};
  const acceptance = e.acceptance || {};

  const kind = scope.kind || 'files';
  let files;
  if (kind === 'module') {
    files = Array.isArray(options.resolvedFiles) ? options.resolvedFiles.slice() : [];
  } else {
    files = (scope.files || []).slice();
  }
  if (files.length > scopePolicy.MAX_WRITE_SCOPE_FILES) {
    throw new Error('WRITE_SCOPE_TOO_MANY_FILES');
  }

  return {
    schema_version: 1,
    contract_version: 3,
    task_id: identity.task_id,
    task_token: identity.task_token,
    batch_id: identity.batch_id,
    workspace: execution.workspace_path || execution.workspace_ref || null,
    mode: execution.mode,
    chat: execution.chat,
    mutation: execution.mutation,
    subagent_policy: execution.subagent_policy,
    handoff_policy: execution.handoff_policy,
    purpose: intent.purpose,
    deliverables: (intent.deliverables || []).slice(),
    non_goals: (intent.non_goals || []).slice(),
    acceptance_tests: (acceptance.acceptance_tests || []).slice(),
    stop_conditions: (acceptance.stop_conditions || []).slice(),
    write_scope: files,
    allowed_write_files: files,
    model_profile: execution.model_profile || null,
    execution_budget: {
      max_tool_calls: budget.max_tool_calls,
      max_debug_cycles: budget.max_debug_cycles,
      expected_minutes: budget.expected_minutes,
      review_after_minutes: budget.review_after_minutes
    },
    prompt: buildPrompt(e)
  };
}

/**
 * Map a V3 envelope up into the V4 shape.
 *
 * Missing fields take their defaults; `routing.tier` is computed by the
 * caller, not here. The result is a NORMALIZED envelope, so it always has
 * every block.
 *
 * @param {object} v3
 * @param {object} options {workspaceRef, carrier, tier}
 * @returns {object} a normalized V4 envelope
 */
function fromV3(v3, options = {}) {
  const v = v3 || {};
  const draft = {
    schema_version: SCHEMA_VERSION,
    contract_version: CONTRACT_VERSION,
    identity: {
      task_id: v.task_id,
      task_token: v.task_token,
      batch_id: v.batch_id,
      parent_token: v.parent_token === undefined ? null : v.parent_token
    },
    intent: {
      purpose: v.purpose,
      non_goals: v.non_goals || [],
      deliverables: v.deliverables || []
    },
    scope: {
      kind: 'files',
      files: v.write_scope || v.allowed_write_files || [],
      modules: [],
      protected_prefixes: DEFAULT_PROTECTED_PREFIXES.slice()
    },
    execution: {
      mutation: v.mutation || 'READ_ONLY',
      mode: v.mode || 'Agent',
      chat: v.chat || 'NEW',
      subagent_policy: v.subagent_policy || 'DENY_INTERNAL',
      handoff_policy: v.handoff_policy || 'HISTORICAL_BY_TASK_TOKEN',
      workspace_ref: options.workspaceRef || 'workspace:unknown',
      carrier: options.carrier || v.carrier || 'cursor-ide',
      model_profile: v.model_profile || null,
      external_writes: []
    },
    budget: {
      max_tool_calls: v.execution_budget && v.execution_budget.max_tool_calls,
      max_debug_cycles: v.execution_budget && v.execution_budget.max_debug_cycles,
      expected_minutes: v.execution_budget && v.execution_budget.expected_minutes,
      review_after_minutes: v.execution_budget && v.execution_budget.review_after_minutes
    },
    routing: {
      tier: options.tier || 'L2',
      tier_source: 'AUTO',
      tier_override_reason: null,
      topology: { kind: 'dag', rounds: 0, seats: 0 },
      roundtable_approved: false
    },
    acceptance: {
      acceptance_tests: v.acceptance_tests || [],
      stop_conditions: v.stop_conditions || []
    },
    isolation: {
      worktree_path: null,
      branch: null,
      base_sha: null
    },
    provenance: {
      prompt_sha256: null,
      contract_sha256: null,
      created_at: v.created_at || new Date().toISOString(),
      envelope_epoch: v.envelope_epoch || 'UNSPECIFIED'
    }
  };
  const { envelope } = normalize(draft, { now: draft.provenance.created_at });
  return envelope;
}

module.exports = {
  CONTRACT_VERSION,
  SCHEMA_VERSION,
  MODES,
  MUTATIONS,
  TIERS,
  TOPOLOGY_KINDS,
  DEFAULT_PROTECTED_PREFIXES,
  validate,
  normalize,
  canonicalize,
  canonicalizeAuthorization,
  deriveScopeDigest,
  buildPrompt,
  toV3,
  fromV3,
  validateIdentity,
  validateIntent,
  validateScope,
  validateExecution,
  validateBudget,
  validateResource,
  validateRouting,
  validateAcceptance,
  validateIsolation,
  validateProvenance
};
