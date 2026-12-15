'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const capsuleBuilder = require('../../src/control/capsule.js');
const classifier = require('../../src/core/routing-decision.js');
const routeFacade = require('../../src/routing/route.js');
const routeCli = require('../../src/routing/route-cli.js');

function capsule(signals, files) {
  const { capsule: result, issues } = capsuleBuilder.buildCapsule({
    intent: { purpose: 'Synthetic routing case', non_goals: [], deliverables: files },
    scope: { kind: 'files', files },
    constraints: { mutation: 'READ_ONLY', mode: 'Agent', workspace_ref: 'workspace:synthetic' },
    budget: { max_tool_calls: 10, max_debug_cycles: 1, expected_minutes: 120, review_after_minutes: 120 },
    required_reading: [], unknowns: [], evidence: [], signals
  }, { now: '2026-12-13T00:00:00.000Z' });
  assert.deepEqual(issues, []);
  return result;
}

const cases = [
  { name: 'deterministic single file', signals: { deterministic: true, scope_size: 1, uncertainty: 0 }, files: ['src/a.js'], tier: 'L0', reason: 'deterministic rule: no semantic understanding required' },
  { name: 'known single file', signals: { single_file: true, scope_size: 1, uncertainty: 1 }, files: ['src/a.js'], tier: 'L1', reason: 'single file with known paths and at most one open question' },
  { name: 'small known scope', signals: { scope_size: 2, uncertainty: 1 }, files: ['src/a.js', 'src/b.js'], tier: 'L2', reason: 'same module, known paths, at most two open questions' },
  { name: 'uncertain cross-module', signals: { scope_size: 4, uncertainty: 4 }, files: ['a/a.js', 'b/b.js', 'c/c.js', 'd/d.js'], tier: 'L3', reason: 'cross-module, irreversible, or at least three open questions' }
];

for (const item of cases) test(`real capsule signals classify before budget: ${item.name}`, () => {
  const built = capsule(item.signals, item.files);
  const beforeBudget = classifier.classify(capsuleBuilder.toRoutingInput(built));
  assert.equal(beforeBudget.tier, item.tier);
  assert.deepEqual(beforeBudget.reasons, [item.reason]);
  const decision = routeFacade.route({ envelope: { capsule: built } });
  assert.equal(decision.tier, item.tier);
  assert.ok(decision.reasons.includes(item.reason));
});

test('legacy flat routing input remains accepted', () => {
  const decision = routeFacade.route({ envelope: { capsule: { deterministic: true, predictedMinutes: 120 } } });
  assert.equal(decision.tier, 'L0');
  assert.ok(decision.reasons.includes('deterministic rule: no semantic understanding required'));
});

for (const [name, signals] of [['empty object signals', {}], ['array signals', []]]) {
  test(`legacy flat L3 input is preserved with ${name}`, () => {
    const decision = routeFacade.route({
      envelope: { capsule: {
        knownPaths: true, scopeSize: 5, uncertainty: 4, irreversible: true,
        predictedMinutes: 100, signals
      } },
      roundtableApproved: true
    });
    assert.equal(decision.tier, 'L3');
    assert.deepEqual(decision.reasons, ['cross-module, irreversible, or at least three open questions']);
    assert.equal(decision.budget.budgetMinutes, 15);
  });
}

test('schema/id-shaped but malformed capsule signals do not override flat routing fields', () => {
  const decision = routeFacade.route({
    envelope: { capsule: {
      schema_version: 1, capsule_id: 'CAP_SYNTHETIC', signals: [],
      knownPaths: true, scopeSize: 5, uncertainty: 4, irreversible: true, predictedMinutes: 100
    } },
    roundtableApproved: true
  });
  assert.equal(decision.tier, 'L3');
  assert.deepEqual(decision.reasons, ['cross-module, irreversible, or at least three open questions']);
  assert.equal(decision.budget.budgetMinutes, 15);
});

test('route CLI classifies a buildCapsule product before budget effects', () => {
  const built = capsule({ deterministic: true, scope_size: 1, uncertainty: 0 }, ['src/a.js']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue24-routing-'));
  try {
    const fixture = path.join(dir, 'envelope.json');
    fs.writeFileSync(fixture, JSON.stringify({ capsule: built }), 'utf8');
    let stdout = '';
    const exitCode = routeCli.main(['decide', fixture], {
      out: (text) => { stdout += text; }, err: (text) => { throw new Error(text); }
    });
    assert.equal(exitCode, 0);
    const decision = JSON.parse(stdout);
    assert.equal(decision.tier, 'L0');
    assert.ok(decision.reasons.includes('deterministic rule: no semantic understanding required'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
