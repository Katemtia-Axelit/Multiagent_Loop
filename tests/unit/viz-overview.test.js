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
 *
 * NOTE: the task records are seeded into `state/`, NOT `tasks/`. The
 * `state/` directory is the fact source for the state of a task; the
 * `tasks/` directory holds task envelopes, which carry no `state` field
 * at all. Seeding envelopes would produce a 100% UNKNOWN state
 * distribution and would hide exactly the defect this test guards.
 *
 * @param {string} root
 */
function seed(root) {
  fs.mkdirSync(path.join(root, 'events'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dispatches'), { recursive: true });
  fs.mkdirSync(path.join(root, 'reviews'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'health'), { recursive: true });
  fs.writeFileSync(path.join(root, 'events', 'e1.json'), JSON.stringify({
    event_type: 'TASK_DISPATCHED', task_token: 'T1', created_at: '2026-11-28T00:00:00.000Z'
  }));
  // SEMANTIC CHANGE (2026-11-29, M3 #16): seeded into `state/`, because
  // that is where a task's state is recorded. Previously seeded into
  // `tasks/`, which made `tasks_by_state` 100% UNKNOWN.
  fs.writeFileSync(path.join(root, 'state', 't1.json'), JSON.stringify({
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

// --- M3 #16: the fact-source correction ---------------------------------
//
// The overview used to read `DATA_ROOT/tasks/` (task envelopes, which carry
// NO `state` field) and kept a local copy of the terminal-state set that
// did not intersect the real one. The assertions below lock the corrected
// behaviour so that the old shape cannot come back.

test('the task state records come from state/, not from the envelopes', () => {
  const root = tempRoot();
  seed(root);
  // An envelope with no `state` field must not influence the counts.
  fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks', 'envelope-only.json'), JSON.stringify({
    task_token: 'ENVELOPE_ONLY', task_id: 'E1', mode: 'Agent'
  }));
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.counts.tasks, 1, 'only the state records are counted');
  assert.deepEqual(Object.keys(doc.tasks_by_state), ['RUNNING']);
  assert.strictEqual(doc.tasks_by_state.UNKNOWN, undefined);
});

test('the state distribution uses the core state machine vocabulary', () => {
  const root = tempRoot();
  seed(root);
  const states = ['READY', 'DISPATCHED', 'NEEDS_CONTROLLER_DECISION'];
  states.forEach((state, index) => {
    fs.writeFileSync(path.join(root, 'state', 'extra-' + index + '.json'), JSON.stringify({
      task_token: 'X' + index, state, updated_at: '2026-11-28T00:02:00.000Z'
    }));
  });
  const doc = overview.overview({ dataRoot: root });
  for (const state of states) {
    assert.strictEqual(doc.tasks_by_state[state], 1, 'state ' + state + ' must be reported');
  }
  assert.strictEqual(doc.counts.tasks, 4, 'counts.tasks equals the state/ file count');
});

test('only non-terminal tasks are open', () => {
  const root = tempRoot();
  seed(root);
  // CONTROLLER_READY is terminal per core/task-state-machine.js.
  fs.writeFileSync(path.join(root, 'state', 'done.json'), JSON.stringify({
    task_token: 'DONE1', state: 'CONTROLLER_READY', updated_at: '2026-11-28T00:03:00.000Z'
  }));
  const doc = overview.overview({ dataRoot: root });
  assert.strictEqual(doc.open_tasks.length, 1);
  assert.strictEqual(doc.open_tasks[0].task_token, 'T1');
  assert.ok(
    !doc.open_tasks.some((t) => t.task_token === 'DONE1'),
    'a terminal task must not be listed as open'
  );
});

test('the terminal set is taken from the core state machine, not a local copy', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'viz', 'overview.js'), 'utf8'
  );
  assert.ok(
    source.includes("task-state-machine.js"),
    'overview.js must import the core state machine'
  );
  assert.ok(
    /TERMINAL\s*=\s*taskStateMachine\.TERMINAL_STATES/.test(source),
    'TERMINAL must be the imported TERMINAL_STATES, not a local literal set'
  );
  assert.ok(
    !/TERMINAL\s*=\s*new Set\(/.test(source),
    'overview.js must not keep a second copy of the terminal states'
  );
});
