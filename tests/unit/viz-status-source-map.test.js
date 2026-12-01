'use strict';
/**
 * viz-status-source-map.test.js
 * ---------------------------------------------------------------------------
 * M3 #12: the status source mapping table.
 *
 * The table is the answer to "where does every rendered field come from,
 * and what is shown when it has nothing to say?". These assertions lock
 * the three properties that matter:
 *
 *   - every element names an existing fact source or declares itself
 *     unpersisted,
 *   - a missing fact degrades to UNKNOWN, never to HEALTHY or FAIL,
 *   - the only placeholder used for a missing fact is UNKNOWN.
 */

const test = require('node:test');
const assert = require('node:assert');

const map = require('../../src/viz/status-source-map.js');

test('the table covers exactly twenty elements', () => {
  assert.strictEqual(map.ELEMENTS.length, 20);
  const ids = map.ELEMENTS.map((e) => e.id);
  assert.strictEqual(new Set(ids).size, 20, 'the ids must be unique');
});

test('the always-unknown elements are the nine unimplemented ones', () => {
  const unknown = map.alwaysUnknown();
  assert.strictEqual(unknown.length, 9);
  const ids = unknown.map((u) => u.id).sort();
  assert.deepEqual(ids, [
    'adapter_availability',
    'carrier',
    'coordination_budget',
    'health_state',
    'tier',
    'tier_source',
    'topology.kind',
    'topology.rounds',
    'topology.seats'
  ]);
});

test('the abstraction layer elements never degrade to HEALTHY or FAIL', () => {
  for (const element of map.ELEMENTS) {
    if (element.truth) continue;
    assert.notStrictEqual(element.missing, 'HEALTHY', element.id + ' must not degrade to HEALTHY');
    assert.notStrictEqual(element.missing, 'FAIL', element.id + ' must not degrade to FAIL');
    assert.ok(
      map.MISSING_REASONS.includes(element.missing),
      element.id + ' must use one of the three missing reasons'
    );
  }
});

test('the missing reasons are exactly the three documented ones', () => {
  assert.deepEqual(map.MISSING_REASONS, ['NOT_PERSISTED', 'NOT_OBSERVED', 'NOT_PROBED']);
});

test('a truth element with no value renders UNKNOWN with a reason', () => {
  const rendered = map.render({ id: 'mode', value: null });
  assert.strictEqual(rendered.rendered, 'UNKNOWN');
  assert.strictEqual(rendered.reason, 'NOT_PERSISTED');
  assert.strictEqual(rendered.value, null);
});

test('a truth element with a value renders that value', () => {
  const rendered = map.render({ id: 'mode', value: 'Agent' });
  assert.strictEqual(rendered.rendered, 'Agent');
  assert.strictEqual(rendered.reason, null);
  assert.strictEqual(rendered.value, 'Agent');
});

test('an unpersisted element renders UNKNOWN even when a value is offered', () => {
  // The GUI must not be able to show a truth for a capability that does
  // not exist yet, even if some caller hands it a value.
  const rendered = map.render({ id: 'tier', value: 'L3' });
  assert.strictEqual(rendered.rendered, 'UNKNOWN');
  assert.strictEqual(rendered.reason, 'NOT_PERSISTED');
  assert.strictEqual(rendered.value, null);
});

test('the only placeholder used for a missing fact is UNKNOWN', () => {
  const forbidden = ['—', '-', 'N/A', 'null', '?', ''];
  for (const element of map.ELEMENTS) {
    const rendered = map.render({ id: element.id, value: undefined });
    assert.ok(
      !forbidden.includes(rendered.rendered),
      element.id + ' used a forbidden placeholder: ' + JSON.stringify(rendered.rendered)
    );
    assert.strictEqual(rendered.rendered, 'UNKNOWN');
  }
});

test('the rendered value is always the raw value or the string UNKNOWN', () => {
  const rendered = map.renderAll({ mode: 'Agent', mutation: 'READ_ONLY' });
  for (const element of rendered) {
    assert.ok(
      element.rendered === 'UNKNOWN' || element.rendered === String(element.value),
      element.id + ' rendered something that is neither the value nor UNKNOWN'
    );
  }
});

test('every element names the core contract that bounds its vocabulary', () => {
  for (const element of map.ELEMENTS) {
    assert.ok(
      typeof element.vocabulary === 'string' && element.vocabulary.startsWith('src/core/'),
      element.id + ' must name a core contract, got: ' + element.vocabulary
    );
  }
});

test('every unpersisted element names the milestone that will make it real', () => {
  for (const element of map.ELEMENTS) {
    if (element.truth) continue;
    assert.ok(
      typeof element.milestone === 'string' && element.milestone.length > 0,
      element.id + ' must name the milestone it depends on'
    );
  }
});

test('the fact source directories are the six the overview reads', () => {
  assert.deepEqual(map.FACT_SOURCE_DIRS, [
    'events', 'state', 'dispatches', 'reviews', 'batch-ledgers', 'health'
  ]);
});
