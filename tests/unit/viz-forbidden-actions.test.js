'use strict';
/**
 * viz-forbidden-actions.test.js
 * ---------------------------------------------------------------------------
 * M3 #14: the forbidden actions.
 *
 * Five actions are not repairs: they forge evidence. The guarantee has
 * two layers and BOTH are asserted here:
 *
 *   - the UI offers no entry for them, and
 *   - the backend refuses them, even with a valid authorization token.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const forbidden = require('../../src/viz/forbidden-actions.js');
const repairGate = require('../../src/viz/repair-gate.js');
const healthSemantics = require('../../src/core/health-semantics.js');

const VIZ_DIR = path.join(__dirname, '..', '..', 'src', 'viz');
const GUI_DIR = path.join(VIZ_DIR, 'gui');

const THE_FIVE = [
  'STOP_TASK',
  'FORCE_RESOLUTION',
  'REWRITE_COLLECTION',
  'FORGE_RECEIPT',
  'MARK_DELIVERED_WITHOUT_RECEIPT'
];

test('the forbidden list is exactly the five forging actions', () => {
  assert.deepEqual(repairGate.FORBIDDEN_ACTIONS, THE_FIVE);
  assert.deepEqual(forbidden.catalogue().map((f) => f.action), THE_FIVE);
});

test('every forbidden action has a Chinese label and an explanation', () => {
  for (const item of forbidden.catalogue()) {
    assert.ok(item.label && item.label.length > 0, item.action + ' has no label');
    assert.ok(item.why && item.why.length > 10, item.action + ' has no explanation');
  }
});

test('the forbidden actions are not in the core ACTIONS vocabulary', () => {
  for (const action of THE_FIVE) {
    assert.ok(
      !healthSemantics.ACTIONS.includes(action),
      action + ' must not be a legal repair action'
    );
  }
});

test('a forbidden action is refused even with a valid token', () => {
  for (const action of THE_FIVE) {
    const token = {
      authorization_id: 'AUTH_TEST',
      action,
      target: 'dev-env',
      requested_by: 'test',
      requested_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 600000).toISOString(),
      single_use: true
    };
    const decision = repairGate.evaluateRepair({
      component: 'dev-env',
      state: 'PROCESS_EXITED',
      action,
      authorization: token
    });
    assert.strictEqual(decision.allowed, false, action + ' was allowed');
    assert.strictEqual(decision.reason, forbidden.reasonFor(action));
  }
});

test('the UI resources contain no forbidden action as an entry point', () => {
  // The catalogue LISTS them, so the check is on the renderer and the
  // IPC contract, not on the catalogue document.
  for (const name of fs.readdirSync(GUI_DIR)) {
    if (!/\.(js|html)$/.test(name)) continue;
    const text = fs.readFileSync(path.join(GUI_DIR, name), 'utf8');
    if (name === 'renderer.js') {
      // The renderer may SHOW the forbidden list. What it may not do is
      // offer them as actions.
      const asAction = /['"](STOP_TASK|FORCE_RESOLUTION|REWRITE_COLLECTION|FORGE_RECEIPT|MARK_DELIVERED_WITHOUT_RECEIPT)['"]/;
      assert.ok(
        !asAction.test(text),
        'the renderer names a forbidden action as a literal'
      );
      continue;
    }
    for (const action of THE_FIVE) {
      assert.ok(
        !text.includes(action),
        'src/viz/gui/' + name + ' offers the forbidden action ' + action
      );
    }
  }
});

test('the IPC contract exposes no forbidden action', () => {
  const contract = require('../../src/viz/ipc-contract.js');
  for (const action of THE_FIVE) {
    for (const channel of contract.CHANNELS) {
      assert.ok(!channel.includes(action), 'the channel ' + channel + ' names ' + action);
    }
    for (const member of contract.EXPOSED_API) {
      assert.ok(!member.includes(action), 'the member ' + member + ' names ' + action);
    }
  }
});

test('the recommendation engine never proposes a forbidden action', () => {
  const diagnosis = require('../../src/viz/diagnosis.js');
  for (const state of healthSemantics.HEALTH_STATES) {
    const recommendation = diagnosis.recommend({ component: 'c', state });
    assert.ok(
      !forbidden.isForbidden(recommendation.action),
      state + ' recommends the forbidden action ' + recommendation.action
    );
  }
});
