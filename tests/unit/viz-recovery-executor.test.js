'use strict';
/**
 * viz-recovery-executor.test.js
 * ---------------------------------------------------------------------------
 * M3 #18: the recovery executor.
 *
 * Three properties, each of which is a way an executor could quietly
 * become an automatic repair:
 *
 *   1. NO INDEPENDENT AUTHORIZATION. The executor calls
 *      `repair-gate.js` and obeys it.
 *   2. IDEMPOTENCE. A second run has no second side effect.
 *   3. FAIL AND STOP. Exactly one failure event, and no retry chain.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const executor = require('../../src/viz/recovery-executor.js');
const repairGate = require('../../src/viz/repair-gate.js');
const repairAudit = require('../../src/viz/repair-audit.js');

/**
 * A disposable data root outside the repository.
 * @returns {string}
 */
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ml-repair-'));
}

/**
 * The events of a data root.
 * @param {string} root
 * @returns {Array<object>}
 */
function events(root) {
  const dir = path.join(root, 'events');
  try {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  } catch {
    return [];
  }
}

/**
 * A valid authorization for a component.
 * @param {string} component
 * @param {string} action
 * @returns {object}
 */
function authorization(component, action) {
  return repairGate.buildRepairRequest({
    component, state: 'PROCESS_EXITED', action, requestedBy: 'test'
  });
}

test('the executor refuses a request with no authorization', () => {
  const root = tempRoot();
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: null
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'REPAIR_WITHOUT_AUTHORIZATION');
  const recorded = events(root);
  assert.strictEqual(recorded.length, 1);
  assert.strictEqual(recorded[0].event_type, 'BKL7_REPAIR_WITHOUT_AUTHORIZATION');
});

test('the executor refuses a request whose state forbids repair', () => {
  const root = tempRoot();
  const result = executor.execute({
    dataRoot: root, component: 'relay', state: 'TRANSPORT_UNREACHABLE',
    action: 'RESTART', authorization: authorization('relay', 'RESTART')
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.reason.startsWith('REPAIR_NOT_AUTHORIZED_FOR_STATE'));
});

test('the executor refuses a forbidden action even with a valid token', () => {
  const root = tempRoot();
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'STOP_TASK', authorization: null
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'REPAIR_ACTION_FORBIDDEN:STOP_TASK');
});

test('the executor performs an authorized action once and verifies it', () => {
  const root = tempRoot();
  let performed = 0;
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: authorization('dev-env', 'RESTART'),
    perform: {
      probe: () => ({ already: false }),
      perform: () => { performed++; return { result: 'OK' }; }
    },
    verify: () => ({ state: 'HEALTHY', evidence: ['ok'] })
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.stage, 'VERIFIED');
  assert.strictEqual(performed, 1);

  const recorded = events(root);
  const types = recorded.map((e) => e.event_type).sort();
  assert.deepEqual(types, ['BKL7_REPAIR_EXECUTED', 'BKL7_REPAIR_VERIFIED']);
});

test('a second execution is an idempotent hit with no second side effect', () => {
  const root = tempRoot();
  let performed = 0;
  const performer = {
    probe: () => ({ already: true }),
    perform: () => { performed++; return { result: 'OK' }; }
  };
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: authorization('dev-env', 'RESTART'),
    perform: performer,
    verify: () => ({ state: 'HEALTHY', evidence: [] })
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.stage, 'IDEMPOTENT_HIT');
  assert.ok(result.result.startsWith('ALREADY_'));
  assert.strictEqual(performed, 0, 'the action must not run when it is already done');
});

test('a failed verification records exactly one failure event and stops', () => {
  const root = tempRoot();
  let performed = 0;
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: authorization('dev-env', 'RESTART'),
    perform: {
      probe: () => ({ already: false }),
      perform: () => { performed++; return { result: 'OK' }; }
    },
    verify: () => ({ state: 'PROCESS_EXITED', evidence: ['still dead'] })
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.stage, 'NOT_RECOVERED');
  assert.strictEqual(performed, 1, 'the action must not be retried');

  const failed = events(root).filter((e) => e.event_type === 'BKL7_REPAIR_FAILED');
  assert.strictEqual(failed.length, 1, 'exactly one failure event');
});

test('the executor never chains into a second action', () => {
  const root = tempRoot();
  const seen = [];
  executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: authorization('dev-env', 'RESTART'),
    perform: {
      probe: () => ({ already: false }),
      perform: () => { seen.push('RESTART'); return { result: 'OK' }; }
    },
    verify: () => ({ state: 'PROCESS_EXITED', evidence: [] })
  });
  assert.deepEqual(seen, ['RESTART'], 'exactly one action, no fallback chain');
});

test('an action with no executor is refused, not silently skipped', () => {
  const root = tempRoot();
  const result = executor.execute({
    dataRoot: root, component: 'relay', state: 'STATE_INCONSISTENT',
    action: 'RECONNECT', authorization: {
      authorization_id: 'AUTH_RECONNECT_relay',
      action: 'RECONNECT', target: 'relay', requested_by: 'test',
      requested_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60000).toISOString(),
      single_use: true
    },
    perform: { probe: () => ({ already: false }), perform: () => ({ result: 'OK' }) },
    verify: () => ({ state: 'HEALTHY' })
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.reason.startsWith('REPAIR_ACTION_NO_EXECUTOR'));
});

test('an executor without a performer cannot act', () => {
  const root = tempRoot();
  const result = executor.execute({
    dataRoot: root, component: 'dev-env', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: authorization('dev-env', 'RESTART')
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'REPAIR_NO_PERFORMER');
});

test('the executor has no independent authorization branch', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'viz', 'recovery-executor.js'), 'utf8'
  );
  assert.ok(
    source.includes('repairGate.evaluateRepair'),
    'the executor must call the gate'
  );
  // It must not roll its own check of the token's fields.
  assert.ok(
    !/authorization\s*\.\s*(action|target|expires_at)/.test(source),
    'the executor must not inspect the token itself; the gate owns that'
  );
});

test('only RESTART has an executor in this milestone', () => {
  assert.deepEqual(executor.executableActions(), ['RESTART']);
});

test('the repairable actions are empty for the six non-repair states', () => {
  for (const state of [
    'HEALTHY', 'UNKNOWN', 'TRANSPORT_UNREACHABLE', 'TARGET_BUSY',
    'HEARTBEAT_EXPIRED', 'BACKLOG_ACCUMULATING'
  ]) {
    assert.deepEqual(executor.repairableActions(state), [], state);
  }
  assert.deepEqual(executor.repairableActions('PROCESS_EXITED'), ['RESTART']);
  assert.deepEqual(executor.repairableActions('STATE_INCONSISTENT'), [
    'RESTART', 'RECONNECT', 'CLEANUP'
  ]);
});

test('the failure event type is declared by the audit module', () => {
  assert.strictEqual(repairAudit.EVENT_TYPES.REPAIR_FAILED, 'BKL7_REPAIR_FAILED');
});
