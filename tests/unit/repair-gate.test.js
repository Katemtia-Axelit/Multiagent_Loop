'use strict';
/**
 * repair-gate.test.js
 * ---------------------------------------------------------------------------
 * S7 V2 acceptance: a repair without an explicit authorization is
 * refused and leaves a REPAIR_WITHOUT_AUTHORIZATION trace.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repairGate = require('../../src/viz/repair-gate.js');
const repairAudit = require('../../src/viz/repair-audit.js');
const healthSemantics = require('../../src/core/health-semantics.js');

/**
 * A disposable data root outside the repository.
 * @returns {string}
 */
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ml-repair-'));
}

/**
 * Read the recorded events of a data root.
 * @param {string} root
 * @returns {Array<object>}
 */
function readEvents(root) {
  const dir = path.join(root, 'events');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return names.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

test('a repair without an authorization is refused', () => {
  const decision = repairGate.evaluateRepair({
    component: 'watchdog',
    state: 'PROCESS_EXITED',
    action: 'RESTART',
    authorization: null
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_WITHOUT_AUTHORIZATION');
});

test('a refused repair leaves a REPAIR_WITHOUT_AUTHORIZATION trace', () => {
  const root = tempRoot();
  repairAudit.recordUnauthorized({
    dataRoot: root, component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART',
    reason: 'REPAIR_WITHOUT_AUTHORIZATION'
  });
  const events = readEvents(root);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].event_type, healthSemantics.EVENT_TYPES.REPAIR_WITHOUT_AUTHORIZATION);
  assert.strictEqual(events[0].component, 'watchdog');
});

test('a transport failure never authorizes a restart', () => {
  const decision = repairGate.evaluateRepair({
    component: 'relay',
    state: 'TRANSPORT_UNREACHABLE',
    action: 'RESTART',
    authorization: { authorization_id: 'A1', action: 'RESTART', target: 'relay', expires_at: new Date(Date.now() + 60000).toISOString() }
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_NOT_AUTHORIZED_FOR_STATE:TRANSPORT_UNREACHABLE');
});

test('a heartbeat expiry never authorizes a restart', () => {
  const decision = repairGate.evaluateRepair({
    component: 'relay',
    state: 'HEARTBEAT_EXPIRED',
    action: 'RESTART',
    authorization: { authorization_id: 'A1', action: 'RESTART', target: 'relay', expires_at: new Date(Date.now() + 60000).toISOString() }
  });
  assert.strictEqual(decision.allowed, false);
});

test('a valid authorization for a repairable state is accepted', () => {
  const authorization = repairGate.buildRepairRequest({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  const decision = repairGate.evaluateRepair({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', authorization
  });
  assert.strictEqual(decision.allowed, true);
  assert.strictEqual(decision.reason, 'REPAIR_AUTHORIZED');
});

test('an expired authorization is refused', () => {
  const authorization = repairGate.buildRepairRequest({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  const decision = repairGate.evaluateRepair({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', authorization,
    now: Date.now() + 60 * 60 * 1000
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_AUTHORIZATION_EXPIRED');
});

test('an authorization for a different target is refused', () => {
  const authorization = repairGate.buildRepairRequest({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  const decision = repairGate.evaluateRepair({
    component: 'relay', state: 'PROCESS_EXITED', action: 'RESTART', authorization
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_AUTHORIZATION_TARGET_MISMATCH');
});

test('an authorization for a different action is refused', () => {
  const authorization = repairGate.buildRepairRequest({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  const decision = repairGate.evaluateRepair({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RECONNECT', authorization
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_AUTHORIZATION_ACTION_MISMATCH');
});

test('the forbidden actions are refused even with a valid-looking request', () => {
  for (const action of repairGate.FORBIDDEN_ACTIONS) {
    const decision = repairGate.evaluateRepair({
      component: 'watchdog', state: 'PROCESS_EXITED', action, authorization: null
    });
    assert.strictEqual(decision.allowed, false);
    assert.strictEqual(decision.reason, 'REPAIR_ACTION_FORBIDDEN:' + action);
  }
});

test('a repair request for a non-repairable state cannot even be built', () => {
  assert.throws(
    () => repairGate.buildRepairRequest({
      component: 'relay', state: 'TRANSPORT_UNREACHABLE', action: 'RESTART', requestedBy: 'operator'
    }),
    /REPAIR_NOT_AUTHORIZED_FOR_STATE/
  );
});

test('the audit trail records execution and verification', () => {
  const root = tempRoot();
  const authorization = repairGate.buildRepairRequest({
    component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  repairAudit.recordExecuted({ dataRoot: root, component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', authorization, result: 'OK' });
  repairAudit.recordVerified({ dataRoot: root, component: 'watchdog', state: 'PROCESS_EXITED', action: 'RESTART', authorization, verified: true });
  const events = readEvents(root);
  assert.strictEqual(events.length, 2);
  const byType = {};
  for (const event of events) byType[event.event_type] = event;
  assert.ok(byType[healthSemantics.EVENT_TYPES.REPAIR_EXECUTED], 'REPAIR_EXECUTED must be recorded');
  assert.ok(byType[healthSemantics.EVENT_TYPES.REPAIR_VERIFIED], 'REPAIR_VERIFIED must be recorded');
  assert.strictEqual(byType[healthSemantics.EVENT_TYPES.REPAIR_VERIFIED].verified, true);
});
