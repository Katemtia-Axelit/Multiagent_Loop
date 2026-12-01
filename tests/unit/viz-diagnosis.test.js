'use strict';
/**
 * viz-diagnosis.test.js
 * ---------------------------------------------------------------------------
 * M3 #17: the diagnosis structure and the minimal-intervention rules.
 *
 * The rules that matter here are the ones that keep a diagnosis from
 * turning into an automatic repair:
 *
 *   - the entry structure is closed at fourteen fields,
 *   - there is exactly ONE recommendation per state,
 *   - a channel-class failure NEVER recommends a restart,
 *   - an inconsistent state lists candidates and picks none.
 */

const test = require('node:test');
const assert = require('node:assert');

const diagnosis = require('../../src/viz/diagnosis.js');
const healthSemantics = require('../../src/core/health-semantics.js');

test('the diagnosis entry has exactly fourteen fields', () => {
  const entry = diagnosis.entry({ component: 'watchdog', state: 'HEALTHY' });
  assert.deepEqual(Object.keys(entry), diagnosis.DIAGNOSIS_FIELDS);
  assert.strictEqual(diagnosis.DIAGNOSIS_FIELDS.length, 14);
});

test('an entry carries no task payload', () => {
  const entry = diagnosis.entry({
    component: 'watchdog',
    state: 'HEALTHY',
    evidence: ['ok'],
    prompt: 'SECRET PROMPT TEXT',
    write_scope: ['C:/secret'],
    model_profile: { model: 'x' }
  });
  const serialized = JSON.stringify(entry);
  assert.ok(!serialized.includes('SECRET PROMPT TEXT'));
  assert.ok(!serialized.includes('write_scope'));
  assert.ok(!serialized.includes('prompt'));
});

test('an unknown state degrades to UNKNOWN, never to HEALTHY', () => {
  const entry = diagnosis.entry({ component: 'x', state: 'WAT' });
  assert.strictEqual(entry.state, 'UNKNOWN');
  assert.deepEqual(entry.allowed_actions, ['PROBE']);
});

test('every one of the eight states gets exactly one recommendation', () => {
  for (const state of healthSemantics.HEALTH_STATES) {
    const recommendation = diagnosis.recommend({
      component: 'c', state, dimension: 'none', evidence: [], allowed_actions: []
    });
    assert.ok(recommendation, 'no recommendation for ' + state);
    assert.strictEqual(typeof recommendation.action, 'string');
    assert.ok(
      healthSemantics.ACTIONS.includes(recommendation.action),
      state + ' recommends an action outside core ACTIONS: ' + recommendation.action
    );
  }
});

test('the five channel and normal states recommend PROBE', () => {
  const probeOnly = [
    'HEALTHY', 'UNKNOWN', 'TRANSPORT_UNREACHABLE', 'HEARTBEAT_EXPIRED',
    'TARGET_BUSY', 'BACKLOG_ACCUMULATING'
  ];
  for (const state of probeOnly) {
    const recommendation = diagnosis.recommend({ component: 'c', state });
    assert.strictEqual(recommendation.action, 'PROBE', state + ' must recommend PROBE');
    assert.strictEqual(recommendation.needs_authorization, false);
  }
});

test('a transport failure never recommends a restart', () => {
  for (const state of ['TRANSPORT_UNREACHABLE', 'HEARTBEAT_EXPIRED', 'TARGET_BUSY', 'UNKNOWN', 'HEALTHY']) {
    const recommendation = diagnosis.recommend({ component: 'c', state });
    assert.ok(
      !['RESTART', 'RECONNECT', 'CLEANUP'].includes(recommendation.action),
      state + ' recommends a destructive action'
    );
  }
});

test('PROCESS_EXITED recommends a restart that needs authorization', () => {
  const recommendation = diagnosis.recommend({ component: 'c', state: 'PROCESS_EXITED' });
  assert.strictEqual(recommendation.action, 'RESTART');
  assert.strictEqual(recommendation.needs_authorization, true);
});

test('STATE_INCONSISTENT lists candidates and pre-selects none', () => {
  const recommendation = diagnosis.recommend({ component: 'c', state: 'STATE_INCONSISTENT' });
  assert.strictEqual(recommendation.action, 'REPAIR_REQUEST');
  assert.ok(recommendation.candidates.length >= 2);
  const candidateActions = recommendation.candidates.map((c) => c.action);
  assert.ok(candidateActions.includes('RESTART'));
  assert.ok(candidateActions.includes('RECONNECT'));
  assert.ok(candidateActions.includes('CLEANUP'));
  for (const candidate of recommendation.candidates) {
    assert.ok(candidate.precondition && candidate.precondition.length > 0);
  }
  // The recommendation itself must not BE one of the candidates: that
  // would be a default.
  assert.ok(!candidateActions.includes(recommendation.action));
});

test('no recommendation ever names a forbidden action', () => {
  const forbidden = require('../../src/viz/repair-gate.js').FORBIDDEN_ACTIONS;
  for (const state of healthSemantics.HEALTH_STATES) {
    const recommendation = diagnosis.recommend({ component: 'c', state });
    const serialized = JSON.stringify(recommendation);
    for (const action of forbidden) {
      assert.ok(!serialized.includes(action), state + ' names the forbidden action ' + action);
    }
  }
});

test('a diagnosis is truncated at sixty-four entries and says so', () => {
  const entries = [];
  for (let i = 0; i < 100; i++) {
    entries.push({ component: 'c' + i, state: 'HEALTHY', dimension: 'none', evidence: [] });
  }
  const report = diagnosis.diagnose({ entries });
  assert.strictEqual(report.entries.length, 64);
  assert.strictEqual(report.truncated, true);
  assert.strictEqual(report.total, 100);
});

test('a short diagnosis is not marked as truncated', () => {
  const report = diagnosis.diagnose({
    entries: [{ component: 'c', state: 'HEALTHY', dimension: 'none', evidence: [] }]
  });
  assert.strictEqual(report.entries.length, 1);
  assert.strictEqual(report.truncated, false);
});

test('there is exactly one recommendation per entry', () => {
  const report = diagnosis.diagnose({
    entries: [
      { component: 'a', state: 'HEALTHY', dimension: 'none', evidence: [] },
      { component: 'b', state: 'PROCESS_EXITED', dimension: 'process', evidence: [] }
    ]
  });
  assert.strictEqual(report.recommendations.length, report.entries.length);
});

test('the evidence and findings are bounded', () => {
  const entry = diagnosis.entry({
    component: 'c',
    state: 'HEALTHY',
    evidence: new Array(50).fill('e'),
    lifecycle_findings: new Array(50).fill('f')
  });
  assert.strictEqual(entry.evidence.length, diagnosis.MAX_EVIDENCE);
  assert.strictEqual(entry.lifecycle_findings.length, diagnosis.MAX_FINDINGS);
});

test('a missing evidence is an empty array, not UNKNOWN', () => {
  // "No evidence" and "unknown" are different facts.
  const entry = diagnosis.entry({ component: 'c', state: 'HEALTHY' });
  assert.deepEqual(entry.evidence, []);
  assert.deepEqual(entry.lifecycle_findings, []);
});

test('the size limits are the documented ones', () => {
  assert.strictEqual(diagnosis.MAX_ENTRIES, 64);
  assert.strictEqual(diagnosis.MAX_ENTRY_BYTES, 2048);
  assert.strictEqual(diagnosis.MAX_RESPONSE_BYTES, 65536);
});
