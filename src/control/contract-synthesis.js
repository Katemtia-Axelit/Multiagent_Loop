'use strict';
/**
 * contract-synthesis.js
 * ---------------------------------------------------------------------------
 * Control layer: turning a Capsule plus a routing decision into an
 * Envelope v4.
 *
 * This is the ONLY place where a capsule becomes a contract. The
 * execution layer never sees the capsule, and never sees the dialogue
 * that produced it - it sees the envelope and the prompt built from it.
 *
 * The synthesis is deterministic: the same capsule and the same routing
 * decision produce byte-identical envelopes, so the contract digest is
 * reproducible.
 *
 * This module is `control`. See PLAN_MULTIAGENT_LOOP.md §3.1 and §4.1.
 */

const envelopeV4 = require('../core/envelope-v4.js');
const routingDecision = require('../core/routing-decision.js');

/**
 * Synthesize an Envelope v4.
 *
 * @param {object} params {
 *   capsule: object,        the ContextCapsule
 *   routing: object,        a routing decision from `routing-decision.route`
 *   identity: object,       {task_id, task_token, batch_id, parent_token}
 *   isolation: object,      {worktree_path, branch, base_sha}
 *   acceptance: object,     {acceptance_tests, stop_conditions}
 *   provenance: object,     {created_at, envelope_epoch}
 * }
 * @returns {{envelope:object, issues:string[]}}
 */
function synthesizeContract(params) {
  const p = params || {};
  const capsule = p.capsule || {};
  const routing = p.routing || null;
  const identity = p.identity || {};

  const tier = routing && routing.tier ? routing.tier : 'L2';
  const tierSource = routing && routing.tierSource ? routing.tierSource : 'AUTO';
  const topology = routing && routing.topology
    ? routing.topology
    : { kind: 'dag', rounds: 0, seats: 0 };

  const draft = {
    schema_version: envelopeV4.SCHEMA_VERSION,
    contract_version: envelopeV4.CONTRACT_VERSION,
    identity: {
      task_id: identity.task_id || null,
      task_token: identity.task_token || null,
      batch_id: identity.batch_id || null,
      parent_token: identity.parent_token === undefined ? null : identity.parent_token
    },
    intent: {
      purpose: (capsule.intent && capsule.intent.purpose) || '',
      non_goals: (capsule.intent && capsule.intent.non_goals) || [],
      deliverables: (capsule.intent && capsule.intent.deliverables) || []
    },
    scope: {
      kind: (capsule.scope && capsule.scope.kind) || 'files',
      files: (capsule.scope && capsule.scope.files) || [],
      modules: (capsule.scope && capsule.scope.modules) || [],
      protected_prefixes: (capsule.scope && capsule.scope.protected_prefixes) ||
        envelopeV4.DEFAULT_PROTECTED_PREFIXES
    },
    execution: {
      mutation: (capsule.constraints && capsule.constraints.mutation) || 'READ_ONLY',
      mode: (capsule.constraints && capsule.constraints.mode) || 'Agent',
      chat: 'NEW',
      subagent_policy: 'DENY_INTERNAL',
      handoff_policy: 'HISTORICAL_BY_TASK_TOKEN',
      workspace_ref: (capsule.constraints && capsule.constraints.workspace_ref) || null,
      carrier: (capsule.constraints && capsule.constraints.carrier) || 'cursor-ide',
      model_profile: p.model_profile || {
        model: null, context: null, reasoning: routingDecision.defaultReasoning(tier), fast: false
      },
      external_writes: p.external_writes || []
    },
    budget: {
      max_tool_calls: (capsule.budget && capsule.budget.max_tool_calls),
      max_debug_cycles: (capsule.budget && capsule.budget.max_debug_cycles),
      expected_minutes: (capsule.budget && capsule.budget.expected_minutes),
      review_after_minutes: (capsule.budget && capsule.budget.review_after_minutes)
    },
    routing: {
      tier,
      tier_source: tierSource,
      tier_override_reason: (routing && routing.tier_override_reason) || null,
      topology: {
        kind: topology.kind,
        rounds: topology.rounds || 0,
        seats: topology.seats || 0
      },
      roundtable_approved: !!(routing && routing.roundtable_approved)
    },
    acceptance: {
      acceptance_tests: (p.acceptance && p.acceptance.acceptance_tests) || [],
      stop_conditions: (p.acceptance && p.acceptance.stop_conditions) || []
    },
    isolation: {
      worktree_path: (p.isolation && p.isolation.worktree_path) || null,
      branch: (p.isolation && p.isolation.branch) || null,
      base_sha: (p.isolation && p.isolation.base_sha) || null
    },
    provenance: {
      prompt_sha256: null,
      contract_sha256: null,
      created_at: (p.provenance && p.provenance.created_at) || new Date().toISOString(),
      envelope_epoch: (p.provenance && p.provenance.envelope_epoch) || 'UNSPECIFIED'
    }
  };

  const { envelope, issues } = envelopeV4.normalize(draft, { now: draft.provenance.created_at });

  // The prompt digest and the contract digest are computed over the
  // envelope, so they cover the whole authorization, not just the prose.
  // The contract digest deliberately excludes `provenance`: it is an
  // authorization fingerprint and must be stable across time for the
  // same contract, so that it can serve as an idempotency key.
  envelope.provenance.prompt_sha256 = sha256(envelopeV4.buildPrompt(envelope));
  envelope.provenance.contract_sha256 = envelopeV4.deriveScopeDigest(envelope);

  // The first pass necessarily reports the digests as invalid, because they
  // were empty when it ran. Those two codes are filled in here.
  const carried = issues.filter((code) => code !== 'PROMPT_SHA256_INVALID' && code !== 'CONTRACT_SHA256_INVALID');

  // Re-validate: the digests were filled in after the first pass.
  const finalIssues = envelopeV4.validate(envelope);
  return { envelope, issues: [...new Set([...carried, ...finalIssues])] };
}

/**
 * The scope digest of an envelope: the authorization fingerprint.
 * @param {object} envelope
 * @returns {string} sha256 hex
 */
function scopeDigest(envelope) {
  return envelopeV4.deriveScopeDigest(envelope);
}

/** sha256 hex of a string. */
function sha256(value) {
  return require('node:crypto').createHash('sha256').update(value).digest('hex');
}

module.exports = {
  synthesizeContract,
  scopeDigest
};
