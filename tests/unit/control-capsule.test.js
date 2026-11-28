'use strict';
/**
 * control-capsule.test.js
 *
 * Covers the control layer: capsule construction and its ceilings, contract
 * synthesis, the approval gate, the pure prompt builder and the
 * single-writer fact store.
 *
 * The acceptance criteria the plan names explicitly:
 *   - the capsule is at most 12KB, the reading list at most 3 entries, each
 *     with a line budget
 *   - `buildPrompt` is a pure function: two calls, identical bytes
 *   - `facts-commit` is the ONLY writer of facts/
 *   - two VERIFIED facts for one subject produce a DISPUTED fact and a
 *     CONFLICT event
 *   - an agent claim never overrides code
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const capsuleBuilder = require('../../src/control/capsule.js');
const contractSynthesis = require('../../src/control/contract-synthesis.js');
const approvalGate = require('../../src/control/approval-gate.js');
const promptBuilder = require('../../src/control/prompt-builder.js');
const factsCommit = require('../../src/control/facts-commit.js');
const capsuleSchema = require('../../src/core/capsule-schema.js');
const envelopeV4 = require('../../src/core/envelope-v4.js');

function draft(overrides) {
  return Object.assign({
    intent: {
      purpose: 'Extract the canonical batch ledger into a single reader.',
      non_goals: ['Do not rewrite the scheduler'],
      deliverables: ['src/watchers/long-running-watch.js']
    },
    scope: { kind: 'files', files: ['src/watchers/long-running-watch.js'] },
    constraints: {
      mutation: 'ALLOW',
      mode: 'Agent',
      workspace_ref: 'workspace:main',
      carrier: 'cursor-ide'
    },
    budget: {
      max_tool_calls: 40,
      max_debug_cycles: 2,
      expected_minutes: 30,
      review_after_minutes: 60
    },
    required_reading: [
      { path: 'src/watchers/long-running-watch.js', purpose: 'the current reader', max_lines: 200 }
    ],
    unknowns: [{ question: 'Which ledger layout is canonical?', blocking: true }],
    evidence: [{ ref: 'docs/PLAN_MULTIAGENT_LOOP.md', note: 'D11' }]
  }, overrides || {});
}

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control_test_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// --- capsule ---------------------------------------------------------------

test('a well-formed draft produces a valid capsule', () => {
  const { capsule, issues } = capsuleBuilder.buildCapsule(draft());
  assert.deepEqual(issues, []);
  assert.equal(capsule.schema_version, 1);
});

test('the capsule is at most 12KB', () => {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  assert.ok(capsuleBuilder.capsuleBytes(capsule) <= capsuleSchema.MAX_CAPSULE_BYTES);
});

test('an oversized capsule is refused, not silently trimmed', () => {
  const huge = draft({ evidence: Array.from({ length: 2000 }, (_, i) => ({ ref: 'x'.repeat(200) + i, note: '' })) });
  const { issues } = capsuleBuilder.buildCapsule(huge);
  assert.ok(issues.includes('CAPSULE_TOO_LARGE'));
  assert.ok(issues.includes('CAPSULE_REQUIRES_NARROWING'));
});

test('the required-reading list holds at most three entries', () => {
  const reading = Array.from({ length: 5 }, (_, i) => ({ path: 'a' + i + '.js', purpose: 'p', max_lines: 10 }));
  const { issues } = capsuleBuilder.buildCapsule(draft({ required_reading: reading }));
  assert.ok(issues.includes('CAPSULE_REQUIRED_READING_TOO_MANY'));
  assert.ok(issues.includes('CAPSULE_READING_OVERFLOW'));
});

test('every required-reading entry carries a line budget', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    required_reading: [{ path: 'a.js', purpose: 'p' }]
  }));
  assert.ok(issues.includes('CAPSULE_READING_MAX_LINES_INVALID'));
});

test('a required-reading entry without a purpose is refused', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    required_reading: [{ path: 'a.js', max_lines: 10 }]
  }));
  assert.ok(issues.includes('CAPSULE_READING_PURPOSE_REQUIRED'));
});

test('the unknowns are explicit', () => {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  assert.equal(capsule.unknowns.length, 1);
  assert.equal(capsule.unknowns[0].question, 'Which ledger layout is canonical?');
  assert.equal(capsule.unknowns[0].blocking, true);
});

test('a capsule with no deliverables is refused', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    intent: { purpose: 'A purpose long enough to pass.', non_goals: [], deliverables: [] }
  }));
  assert.ok(issues.includes('CAPSULE_DELIVERABLES_INVALID'));
});

test('a capsule without a workspace reference is refused', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    constraints: { mutation: 'ALLOW', mode: 'Agent', carrier: 'cursor-ide' }
  }));
  assert.ok(issues.includes('CAPSULE_WORKSPACE_REF_INVALID'));
});

test('a native mode with mutation ALLOW is refused', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    constraints: { mutation: 'ALLOW', mode: 'Plan', workspace_ref: 'workspace:main', carrier: 'cursor-ide' }
  }));
  assert.ok(issues.includes('CAPSULE_NATIVE_MODE_REQUIRES_READ_ONLY'));
});

test('a scope with a protected path is refused', () => {
  const { issues } = capsuleBuilder.buildCapsule(draft({
    scope: { kind: 'files', files: ['.cursor/settings.json'] }
  }));
  assert.ok(issues.includes('UNSAFE_SCOPE_TRAVERSAL') || issues.includes('PROTECTED_SCOPE'));
});

test('the routing input carries the capsule signals', () => {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const input = capsuleBuilder.toRoutingInput(capsule);
  assert.equal(input.scopeSize, 1);
  assert.equal(input.uncertainty, 1);
  assert.equal(input.predictedMinutes, 30);
});

// --- contract synthesis ----------------------------------------------------

function synthesized(created_at = '2026-11-28T13:00:00.000Z') {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  return contractSynthesis.synthesizeContract({
    capsule,
    routing: { tier: 'L2', tierSource: 'AUTO', topology: { kind: 'dag', rounds: 0, seats: 0 } },
    identity: {
      task_id: 'ML_AR03_S12_001',
      task_token: 'ML_AR03_S12_TOKEN_0001',
      batch_id: 'ML_AR03_BATCH_01'
    },
    isolation: {
      worktree_path: 'worktrees/token',
      branch: 'task/ML_AR03_S12_TOKEN_0001',
      base_sha: 'a'.repeat(40)
    },
    // The timestamp is pinned by default so the determinism test does not
    // depend on two calls landing in the same millisecond. The digest must
    // not depend on it at all, which the "stable across time" test proves.
    provenance: { created_at, envelope_epoch: 'UNSPECIFIED' }
  });
}

test('a synthesized envelope is valid', () => {
  const { envelope, issues } = synthesized();
  assert.deepEqual(issues, []);
  assert.equal(envelope.contract_version, 4);
});

test('the envelope carries the digest of its own prompt and contract', () => {
  const { envelope } = synthesized();
  assert.match(envelope.provenance.prompt_sha256, /^[0-9a-f]{64}$/);
  assert.match(envelope.provenance.contract_sha256, /^[0-9a-f]{64}$/);
});

test('the synthesis is deterministic', () => {
  const a = synthesized();
  const b = synthesized();
  assert.equal(
    a.envelope.provenance.contract_sha256,
    b.envelope.provenance.contract_sha256
  );
});

test('the contract digest is stable across time, not just within one millisecond', () => {
  // The digest is an idempotency key. It must not depend on when the
  // envelope happened to be produced. The existing determinism test pins
  // the timestamp, so it cannot catch a digest that includes the clock;
  // this one synthesizes with two different timestamps and requires the
  // authorization digest to be equal.
  const a = synthesized();
  const b = synthesized('2099-01-01T00:00:00.000Z');
  assert.notEqual(a.envelope.provenance.created_at, b.envelope.provenance.created_at);
  assert.equal(
    a.envelope.provenance.contract_sha256,
    b.envelope.provenance.contract_sha256,
    'the contract digest must cover the authorization only, not the creation time'
  );
});

test('the envelope never leaks the capsule unknowns to the prompt', () => {
  const { envelope } = synthesized();
  assert.ok(!envelopeV4.buildPrompt(envelope).includes('Which ledger layout is canonical?'));
});

test('a synthetic envelope with a bad identity is reported', () => {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const { issues } = contractSynthesis.synthesizeContract({
    capsule,
    routing: { tier: 'L2', topology: { kind: 'dag', rounds: 0, seats: 0 } },
    identity: { task_id: 'short', task_token: 'x', batch_id: 'y' }
  });
  assert.ok(issues.includes('INVALID_TASK_ID'));
});

test('a roundtable without approval is refused by the envelope contract', () => {
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const { issues } = contractSynthesis.synthesizeContract({
    capsule,
    routing: { tier: 'L4', topology: { kind: 'roundtable', rounds: 2, seats: 3 } },
    identity: {
      task_id: 'ML_AR03_S12_001',
      task_token: 'ML_AR03_S12_TOKEN_0001',
      batch_id: 'ML_AR03_BATCH_01'
    },
    isolation: { worktree_path: 'w', branch: 'task/ML_AR03_S12_TOKEN_0001', base_sha: 'a'.repeat(40) }
  });
  assert.ok(issues.includes('ROUNDTABLE_REQUIRES_APPROVAL'));
});

// --- prompt builder --------------------------------------------------------

test('the prompt builder is a pure function', () => {
  const { envelope } = synthesized();
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const a = promptBuilder.buildExecutionPrompt(envelope, capsule);
  const b = promptBuilder.buildExecutionPrompt(envelope, capsule);
  assert.equal(a, b);
  assert.equal(Buffer.from(a).equals(Buffer.from(b)), true);
});

test('the execution prompt carries the reading list and the open questions', () => {
  const { envelope } = synthesized();
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const prompt = promptBuilder.buildExecutionPrompt(envelope, capsule);
  assert.ok(prompt.includes('REQUIRED READING'));
  assert.ok(prompt.includes('src/watchers/long-running-watch.js'));
  assert.ok(prompt.includes('OPEN QUESTIONS'));
  assert.ok(prompt.includes('BLOCKING'));
});

test('the execution prompt never shows the upstream deliberation', () => {
  const { envelope } = synthesized();
  const { capsule } = capsuleBuilder.buildCapsule(draft());
  const prompt = promptBuilder.buildExecutionPrompt(envelope, capsule);
  assert.ok(!/roundtable|approval gate|downgrade/i.test(prompt));
});

// --- approval gate ---------------------------------------------------------

test('a mechanical L0 task needs no human', () => {
  const verdict = approvalGate.evaluateApproval({
    capsule: { budget: { max_tool_calls: 20, expected_minutes: 5 } },
    routing: { tier: 'L0', topology: { kind: 'script' } }
  });
  assert.equal(verdict.required, false);
  assert.equal(verdict.window, 'NONE');
});

test('an L2 task needs a human', () => {
  const verdict = approvalGate.evaluateApproval({
    capsule: { budget: { max_tool_calls: 20, expected_minutes: 5 } },
    routing: { tier: 'L2', topology: { kind: 'dag' } }
  });
  assert.equal(verdict.required, true);
  assert.equal(verdict.window, 'GOLDEN_WINDOW_1');
});

test('a scope violation needs a human', () => {
  const verdict = approvalGate.evaluateApproval({
    capsule: { budget: { max_tool_calls: 20, expected_minutes: 5 } },
    routing: { tier: 'L1', topology: { kind: 'dag' } },
    scopeViolation: { violations: [{ file: 'a.js', code: 'SCOPE_VIOLATION' }], overBudget: false }
  });
  assert.equal(verdict.required, true);
  assert.ok(verdict.reasons.some((r) => /scope violation/.test(r)));
});

test('a roundtable needs a human', () => {
  const verdict = approvalGate.evaluateApproval({
    capsule: { budget: { max_tool_calls: 20, expected_minutes: 5 } },
    routing: { tier: 'L2', topology: { kind: 'roundtable' } }
  });
  assert.ok(verdict.reasons.some((r) => /roundtable/.test(r)));
});

test('an approval must name who decided', () => {
  assert.throws(() => approvalGate.buildApproval({ decision: 'APPROVED' }), /APPROVAL_ACTOR_REQUIRED/);
});

test('an approval decision must be a known value', () => {
  assert.throws(() => approvalGate.buildApproval({ decision: 'MAYBE' }), /APPROVAL_DECISION_INVALID/);
});

test('an approval is bound to the scope digest', () => {
  const { envelope } = synthesized();
  const approval = approvalGate.buildApproval({
    decision: 'APPROVED',
    approvedBy: 'human',
    tier: 'L2',
    scope_digest: envelopeV4.deriveScopeDigest(envelope)
  });
  assert.equal(approvalGate.checkApproval(approval, envelope).valid, true);
});

test('an approval for a different scope does not apply', () => {
  const { envelope } = synthesized();
  const approval = approvalGate.buildApproval({
    decision: 'APPROVED',
    approvedBy: 'human',
    scope_digest: 'f'.repeat(64)
  });
  const verdict = approvalGate.checkApproval(approval, envelope);
  assert.equal(verdict.valid, false);
  assert.equal(verdict.reason, 'APPROVAL_SCOPE_DIGEST_MISMATCH');
});

test('a missing approval is invalid', () => {
  assert.equal(approvalGate.checkApproval(null, null).reason, 'APPROVAL_MISSING');
});

// --- facts: the single writer ---------------------------------------------

function factProposal(overrides) {
  return Object.assign({
    subject_key: 'module:core/paths',
    statement: 'src/core/paths.js is the only source of truth for paths.',
    authority: 'code',
    source_refs: [{ type: 'file', path: 'src/core/paths.js' }]
  }, overrides || {});
}

test('an admissible fact is committed and stored', (t) => {
  const root = makeRoot(t);
  const result = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal(),
    raisedBy: 'controller'
  });
  assert.equal(result.ok, true);
  assert.equal(result.fact.status, 'VERIFIED');
  assert.ok(fs.existsSync(path.join(root, 'facts')));
});

test('a task-local proposal is refused', (t) => {
  const root = makeRoot(t);
  const result = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({ subject_key: 'task:typo' }),
    raisedBy: 'controller'
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'FACT_SUBJECT_NOT_CROSS_TASK');
});

test('two contradicting VERIFIED facts produce a DISPUTED fact and a CONFLICT event', (t) => {
  const root = makeRoot(t);
  const first = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal(),
    raisedBy: 'controller'
  });
  assert.equal(first.fact.status, 'VERIFIED');

  const second = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({ statement: 'Paths live in src/core/paths.js, and nowhere else at all.' }),
    raisedBy: 'agent'
  });
  assert.equal(second.ok, true);
  assert.equal(second.fact.status, 'DISPUTED');
  assert.ok(second.conflict);
  assert.equal(second.event.event_type, 'FACT_CONFLICT');
});

test('an agent claim never overrides a code fact', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: factProposal(), raisedBy: 'controller' });
  const second = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({
      authority: 'agent_claim',
      statement: 'Paths are actually resolved by a global singleton somewhere else entirely.'
    }),
    raisedBy: 'agent'
  });
  assert.equal(second.fact.status, 'DISPUTED');
  assert.equal(second.reason, 'LOWER_AUTHORITY');
});

test('a higher-authority fact supersedes and the old fact is kept', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({ authority: 'doc' }),
    raisedBy: 'controller'
  });
  const second = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({ authority: 'code', statement: 'A different, higher-authority statement about paths.' }),
    raisedBy: 'controller'
  });
  assert.equal(second.reason, 'HIGHER_AUTHORITY');
  const loaded = factsCommit.loadFacts(root);
  const superseded = loaded.facts.find((r) => r.status === 'SUPERSEDED');
  assert.ok(superseded, 'the old fact is retained, not deleted');
});

test('an adjudication settles a conflict', (t) => {
  const root = makeRoot(t);
  const first = factsCommit.commitFact({ dataRoot: root, proposal: factProposal(), raisedBy: 'controller' });
  const second = factsCommit.commitFact({
    dataRoot: root,
    proposal: factProposal({ statement: 'A contradicting statement that should be adjudicated away.' }),
    raisedBy: 'agent'
  });
  const adjudication = factsCommit.adjudicateConflict({
    dataRoot: root,
    subject_key: 'module:core/paths',
    winnerFactId: first.fact.fact_id,
    loserFactIds: [second.fact.fact_id],
    adjudicatedBy: 'human'
  });
  assert.equal(adjudication.winner.fact_id, first.fact.fact_id);
  const loaded = factsCommit.loadFacts(root);
  const loser = loaded.facts.find((r) => r.fact_id === second.fact.fact_id);
  assert.equal(loser.status, 'REJECTED');
});

test('the fact store status reports its size', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: factProposal(), raisedBy: 'controller' });
  const status = factsCommit.storeStatus(root);
  assert.equal(status.fileCount, 1);
  assert.ok(status.maxBytes > 0);
  assert.equal(status.ok, true);
});
