'use strict';
/**
 * health-report.test.js
 * ---------------------------------------------------------------------------
 * S7 V0 acceptance: the four components each yield one of the eight
 * states with evidence, and the transport-unreachable state never
 * authorizes a restart.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const healthSemantics = require('../../src/core/health-semantics.js');
const healthReport = require('../../src/collect/health-report.js');
const probes = require('../../src/watchers/health-probe-runner.js');

/**
 * A disposable data root outside the repository.
 * @returns {string}
 */
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ml-health-'));
}

test('the eight states are the canonical set', () => {
  assert.strictEqual(healthSemantics.HEALTH_STATES.length, 8);
  for (const state of healthSemantics.HEALTH_STATES) {
    assert.ok(healthSemantics.dimensionOf(state) !== undefined);
  }
});

test('allowedActions(TRANSPORT_UNREACHABLE) does not contain RESTART', () => {
  const actions = healthSemantics.allowedActions('TRANSPORT_UNREACHABLE');
  assert.ok(!actions.includes('RESTART'), 'TRANSPORT_UNREACHABLE must never authorize a restart');
  assert.ok(!actions.includes('RECONNECT'));
  assert.deepEqual(actions, ['PROBE']);
});

test('allowedActions(HEARTBEAT_EXPIRED) does not contain RESTART', () => {
  assert.deepEqual(healthSemantics.allowedActions('HEARTBEAT_EXPIRED'), ['PROBE']);
});

test('the eight states are distinguished by dimension', () => {
  assert.strictEqual(healthSemantics.dimensionOf('PROCESS_EXITED'), 'process');
  assert.strictEqual(healthSemantics.dimensionOf('TRANSPORT_UNREACHABLE'), 'transport');
  assert.strictEqual(healthSemantics.dimensionOf('TARGET_BUSY'), 'target');
  assert.strictEqual(healthSemantics.dimensionOf('STATE_INCONSISTENT'), 'business');
  assert.strictEqual(healthSemantics.dimensionOf('BACKLOG_ACCUMULATING'), 'business');
});

test('a missing observation is UNKNOWN, never HEALTHY', () => {
  const root = tempRoot();
  const report = healthReport.report({ dataRoot: root });
  assert.strictEqual(report.total, 4);
  for (const entry of report.components) {
    assert.strictEqual(entry.state, 'UNKNOWN');
    assert.ok(entry.evidence.length > 0, 'an UNKNOWN verdict must carry evidence');
  }
});

test('the four probes each produce one of the eight states with evidence', async () => {
  const root = tempRoot();
  const observations = await probes.run({ dataRoot: root, now: Date.now() });
  assert.strictEqual(observations.length, 4);
  for (const record of observations) {
    assert.ok(
      healthSemantics.HEALTH_STATES.includes(record.state),
      'probe ' + record.component + ' produced a non-canonical state: ' + record.state
    );
    assert.ok(Array.isArray(record.evidence));
    assert.ok(record.evidence.length > 0, 'probe ' + record.component + ' produced no evidence');
  }
});

test('the probe runner writes only into DATA_ROOT/health', async () => {
  const root = tempRoot();
  await probes.run({ dataRoot: root, now: Date.now() });
  const entries = fs.readdirSync(root);
  assert.deepEqual(entries, ['health']);
  const healthFiles = fs.readdirSync(path.join(root, 'health'));
  assert.strictEqual(healthFiles.length, 4);
  for (const file of healthFiles) {
    const payload = JSON.parse(fs.readFileSync(path.join(root, 'health', file), 'utf8'));
    assert.ok(payload.component);
    assert.ok(healthSemantics.HEALTH_STATES.includes(payload.state));
  }
});

test('the health report consumes the recorded observations', async () => {
  const root = tempRoot();
  await probes.run({ dataRoot: root, now: Date.now() });
  const report = healthReport.report({ dataRoot: root });
  assert.strictEqual(report.total, 4);
  assert.ok(healthSemantics.HEALTH_STATES.includes(report.overall));
});

test('the aggregate prefers the more actionable dimension', () => {
  const aggregate = healthSemantics.aggregate([
    { component: 'a', state: 'HEARTBEAT_EXPIRED', dimension: 'transport' },
    { component: 'b', state: 'PROCESS_EXITED', dimension: 'process' },
    { component: 'c', state: 'HEALTHY', dimension: 'none' }
  ]);
  assert.strictEqual(aggregate.overall, 'PROCESS_EXITED');
  assert.strictEqual(aggregate.overall_dimension, 'process');
  assert.deepEqual(aggregate.repair_candidates, ['b']);
});

test('the aggregate never nominates a transport failure for repair', () => {
  const aggregate = healthSemantics.aggregate([
    { component: 'relay', state: 'TRANSPORT_UNREACHABLE', dimension: 'transport' }
  ]);
  assert.deepEqual(aggregate.repair_candidates, []);
});
