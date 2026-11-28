'use strict';
/**
 * viz-overview.test.js
 * ---------------------------------------------------------------------------
 * S7 V1 acceptance: the overview is a pure read-only view over the
 * existing data-root facts, and it opens no new write path.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const overview = require('../../src/viz/overview.js');

/**
 * A disposable data root outside the repository.
 * @returns {string}
 */
function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ml-viz-'));
}

/**
 * Seed a data root with the canonical fact sources.
 * @param {string} root
 */
function seed(root) {
  fs.mkdirSync(path.join(root, 'events'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dispatches'), { recursive: true });
  fs.mkdirSync(path.join(root, 'reviews'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'health'), { recursive: true });
  fs.writeFileSync(path.join(root, 'events', 'e1.json'), JSON.stringify({
    event_type: 'TASK_DISPATCHED', task_token: 'T1', created_at: '2026-11-28T00:00:00.000Z'
  }));
  fs.writeFileSync(path.join(root, 'tasks', 't1.json'), JSON.stringify({
    task_token: 'T1', state: 'RUNNING', updated_at: '2026-11-28T00:01:00.000Z'
  }));
  fs.writeFileSync(path.join(root, 'dispatches', 'd1.json'), JSON.stringify({ task_token: 'T1' }));
  fs.writeFileSync(path.join(root, 'reviews', 'r1.json'), JSON.stringify({ task_token: 'T1' }));
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'b1.json'), JSON.stringify({ batch_id: 'B1' }));
  fs.writeFileSync(path.join(root, 'health', 'watchdog.json'), JSON.stringify({
    component: 'watchdog', state: 'HEALTHY', dimension: 'none', evidence: []
  }));
}

test('the overview reads only the existing fact sources', () => {
  const root = tempRoot();
  seed(root);
  const before = fs.readdirSync(root).sort();
  const doc = overview.overview({ dataRoot: root });
  const after = fs.readdirSync(root).sort();
  assert.deepEqual(after, before, 'the overview must not create directories');
  assert.deepEqual(doc.sources, ['events', 'state', 'dispatches', 'reviews', 'batch-ledgers']);
});

test('the overview counts come from the fact sources', () => {
  const root = tempRoot();
  seed(root);
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.counts.events, 1);
  assert.strictEqual(doc.counts.tasks, 1);
  assert.strictEqual(doc.counts.dispatches, 1);
  assert.strictEqual(doc.counts.reviews, 1);
  assert.strictEqual(doc.counts.batch_ledgers, 1);
  assert.strictEqual(doc.tasks_by_state.RUNNING, 1);
  assert.strictEqual(doc.events_by_type.TASK_DISPATCHED, 1);
});

test('the overview consumes the recorded health verdicts', () => {
  const root = tempRoot();
  seed(root);
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.health.overall, 'HEALTHY');
  assert.strictEqual(doc.health.components.length, 1);
  assert.strictEqual(doc.health.components[0].component, 'watchdog');
});

test('the overview lists the open tasks', () => {
  const root = tempRoot();
  seed(root);
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.open_tasks.length, 1);
  assert.strictEqual(doc.open_tasks[0].task_token, 'T1');
});

test('the overview tolerates an empty data root', () => {
  const root = tempRoot();
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.counts.tasks, 0);
  assert.strictEqual(doc.health.overall, 'UNKNOWN');
});
