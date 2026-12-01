'use strict';
/**
 * viz-authorization-ui.test.js
 * ---------------------------------------------------------------------------
 * M3 #13: the controlled-repair authorization surface.
 *
 * The properties under test:
 *
 *   - the reason catalogue is closed and every code is REACHABLE by
 *     actually triggering it,
 *   - a token is explicit, time-limited and single-use,
 *   - the six states that only authorize PROBE offer no repair entry,
 *   - a refusal leaves a trace.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const authUi = require('../../src/viz/authorization-ui.js');
const repairGate = require('../../src/viz/repair-gate.js');
const healthSemantics = require('../../src/core/health-semantics.js');

/**
 * A disposable data root outside the repository.
 * @returns {string}
 */
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ml-auth-'));
}

/**
 * The events of a data root.
 * @param {string} root
 * @returns {Array<object>}
 */
function events(root) {
  try {
    return fs.readdirSync(path.join(root, 'events'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(root, 'events', f), 'utf8')));
  } catch {
    return [];
  }
}

test('the reason catalogue has twelve codes', () => {
  assert.strictEqual(authUi.REASON_CODES.length, 12);
  assert.strictEqual(new Set(authUi.REASON_CODE_LIST).size, 12);
});

test('every reason code is reachable by actually triggering it', () => {
  const reached = new Set();
  const record = (reason) => { reached.add(reason.split(':')[0]); };

  // 1. no component
  record(repairGate.evaluateRepair({
    component: '', state: 'PROCESS_EXITED', action: 'RESTART'
  }).reason);
  // 2. a forbidden action
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'STOP_TASK'
  }).reason);
  // 3. an action outside the vocabulary
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'NOT_AN_ACTION'
  }).reason);
  // 4. a state that does not authorize repair
  record(repairGate.evaluateRepair({
    component: 'c', state: 'TRANSPORT_UNREACHABLE', action: 'RESTART'
  }).reason);
  // 5. no authorization at all
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART', authorization: null
  }).reason);
  // 6. an unparseable expiry
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: { action: 'RESTART', target: 'c', expires_at: 'not-a-date' }
  }).reason);
  // 7. an expired token
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: {
      action: 'RESTART', target: 'c',
      expires_at: new Date(Date.now() - 60000).toISOString()
    }
  }).reason);
  // 8. a token for a different target
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: {
      action: 'RESTART', target: 'other',
      expires_at: new Date(Date.now() + 60000).toISOString()
    }
  }).reason);
  // 9. a token for a different action
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: {
      action: 'RECONNECT', target: 'c',
      expires_at: new Date(Date.now() + 60000).toISOString()
    }
  }).reason);
  // 10. the happy path
  record(repairGate.evaluateRepair({
    component: 'c', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: {
      action: 'RESTART', target: 'c',
      expires_at: new Date(Date.now() + 60000).toISOString()
    }
  }).reason);

  // 11 & 12. the executor's own two refusals.
  const executor = require('../../src/viz/recovery-executor.js');
  const root = tempRoot();
  record(executor.execute({
    dataRoot: root, component: 'c', state: 'PROCESS_EXITED',
    action: 'RESTART', authorization: {
      action: 'RESTART', target: 'c',
      expires_at: new Date(Date.now() + 60000).toISOString()
    }
  }).reason);
  record(executor.execute({
    dataRoot: root, component: 'relay', state: 'STATE_INCONSISTENT',
    action: 'RECONNECT', authorization: {
      action: 'RECONNECT', target: 'relay',
      expires_at: new Date(Date.now() + 60000).toISOString()
    },
    perform: { probe: () => ({ already: false }), perform: () => ({ result: 'OK' }) }
  }).reason);

  for (const code of authUi.REASON_CODE_LIST) {
    assert.ok(reached.has(code), 'the reason code ' + code + ' is not reachable');
  }
});

test('every reason code has an explanation', () => {
  for (const entry of authUi.REASON_CODES) {
    assert.ok(entry.meaning && entry.meaning.length > 5, entry.code + ' has no meaning');
  }
});

test('an unexplained reason still yields a code', () => {
  const explanation = authUi.explain('SOMETHING_ELSE');
  assert.strictEqual(explanation.code, 'SOMETHING_ELSE');
  assert.ok(explanation.meaning.length > 0);
});

test('a parameterized reason keeps its parameter', () => {
  const explanation = authUi.explain('REPAIR_ACTION_FORBIDDEN:STOP_TASK');
  assert.strictEqual(explanation.code, 'REPAIR_ACTION_FORBIDDEN');
  assert.strictEqual(explanation.parameter, 'STOP_TASK');
});

test('a token is explicit, time-limited and single-use', () => {
  const result = authUi.request({
    component: 'dev-env', state: 'PROCESS_EXITED', action: 'RESTART', requestedBy: 'operator'
  });
  assert.strictEqual(result.ok, true);
  const token = result.authorization;
  assert.strictEqual(token.action, 'RESTART');
  assert.strictEqual(token.target, 'dev-env');
  assert.strictEqual(token.requested_by, 'operator');
  assert.strictEqual(token.single_use, true);
  assert.ok(Date.parse(token.expires_at) > Date.parse(token.requested_at));
});

test('an expired token is refused', () => {
  const decision = authUi.evaluate({
    component: 'dev-env', state: 'PROCESS_EXITED', action: 'RESTART',
    authorization: {
      action: 'RESTART', target: 'dev-env',
      expires_at: new Date(Date.now() - 1000).toISOString()
    }
  });
  assert.strictEqual(decision.allowed, false);
  assert.strictEqual(decision.reason, 'REPAIR_AUTHORIZATION_EXPIRED');
});

test('the six PROBE-only states offer no repair entry', () => {
  for (const state of [
    'HEALTHY', 'UNKNOWN', 'TRANSPORT_UNREACHABLE', 'TARGET_BUSY',
    'HEARTBEAT_EXPIRED', 'BACKLOG_ACCUMULATING'
  ]) {
    const panel = authUi.panel({ component: 'c', state });
    assert.deepEqual(panel.requestable_actions, [], state);
    assert.deepEqual(panel.allowed_actions, ['PROBE'], state);
    assert.strictEqual(panel.needs_authorization, false, state);
  }
});

test('the two repair-authorizing states do offer entries', () => {
  assert.deepEqual(
    authUi.panel({ component: 'c', state: 'PROCESS_EXITED' }).requestable_actions,
    ['RESTART']
  );
  assert.deepEqual(
    authUi.panel({ component: 'c', state: 'STATE_INCONSISTENT' }).requestable_actions,
    ['RESTART', 'RECONNECT', 'CLEANUP']
  );
});

test('the requestable actions are always a subset of the core vocabulary', () => {
  for (const state of healthSemantics.HEALTH_STATES) {
    for (const action of authUi.requestableActions(state)) {
      assert.ok(healthSemantics.ACTIONS.includes(action), action);
    }
  }
});

test('a request for a forbidden action fails', () => {
  const result = authUi.request({
    component: 'dev-env', state: 'PROCESS_EXITED', action: 'STOP_TASK'
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.error.includes('REPAIR_ACTION_FORBIDDEN'));
});

test('a request for a non-repair state fails', () => {
  const result = authUi.request({
    component: 'relay', state: 'TRANSPORT_UNREACHABLE', action: 'RESTART'
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.error.includes('REPAIR_NOT_AUTHORIZED_FOR_STATE'));
});

test('the evaluated decision carries an explanation', () => {
  const decision = authUi.evaluate({
    component: 'relay', state: 'TRANSPORT_UNREACHABLE', action: 'RESTART'
  });
  assert.strictEqual(decision.allowed, false);
  assert.ok(decision.reason_explanation.length > 0);
  assert.strictEqual(decision.reason_parameter, 'TRANSPORT_UNREACHABLE');
});

test('a refusal leaves a trace in the event stream', () => {
  const root = tempRoot();
  const repairAudit = require('../../src/viz/repair-audit.js');
  repairAudit.recordUnauthorized({
    dataRoot: root, component: 'c', state: 'TRANSPORT_UNREACHABLE',
    action: 'RESTART', reason: 'REPAIR_NOT_AUTHORIZED_FOR_STATE:TRANSPORT_UNREACHABLE'
  });
  const recorded = events(root);
  assert.strictEqual(recorded.length, 1);
  assert.strictEqual(recorded[0].event_type, 'BKL7_REPAIR_WITHOUT_AUTHORIZATION');
  assert.ok(recorded[0].reason.includes('REPAIR_NOT_AUTHORIZED_FOR_STATE'));
});
