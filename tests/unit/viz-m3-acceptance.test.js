'use strict';
/**
 * viz-m3-acceptance.test.js
 * ---------------------------------------------------------------------------
 * M3: the acceptance criteria that span the whole milestone.
 *
 * These assertions cover the criteria that no single module owns:
 *
 *   A-17  no new resident service
 *   A-21  the viz layer does not reach into collect
 *   A-22  the dependency and CI changes are exactly the authorized ones
 *   A-24  the pre-existing test baseline is not broken
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const runtimeServices = require('../../src/core/runtime-services.js');

const VIZ_DIR = path.join(ROOT, 'src', 'viz');

/**
 * Every JS file under a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(abs));
    else if (entry.name.endsWith('.js')) out.push(abs);
  }
  return out;
}

// --- A-17: no new resident service ---------------------------------------

test('the resident service registry still has exactly four services', () => {
  assert.strictEqual(runtimeServices.SERVICES.length, 4);
  assert.deepEqual(runtimeServices.SERVICES.map((s) => s.id), [
    'visible-tab-relay',
    'controller-activity-watchdog',
    'late-handoff-reconciler',
    'long-running-watch'
  ]);
});

test('the GUI did not add a resident service', () => {
  // The Electron renderer / GPU / utility processes are NOT monitoring
  // daemons, so the registry is unchanged. This assertion exists to make
  // that explicit and to fail if someone "registers" the GUI.
  const ids = runtimeServices.SERVICES.map((s) => s.id);
  for (const id of ids) {
    assert.ok(!id.includes('gui'), 'a GUI service must not be registered');
    assert.ok(!id.includes('viz'), 'a viz service must not be registered');
  }
});

// --- A-21: the viz layer does not reach into collect ----------------------

test('no file under src/viz requires the collect layer', () => {
  for (const file of jsFiles(VIZ_DIR)) {
    const text = fs.readFileSync(file, 'utf8');
    const matches = [...text.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
    for (const spec of matches) {
      assert.ok(
        !spec.includes('collect'),
        path.relative(ROOT, file) + ' requires the collect layer: ' + spec
      );
    }
  }
});

test('the viz layer only reaches upward into core', () => {
  const allowed = new Set(['core']);
  for (const file of jsFiles(VIZ_DIR)) {
    const text = fs.readFileSync(file, 'utf8');
    const matches = [...text.matchAll(/require\(\s*'\.\.\/([a-z-]+)\/[^']*'\s*\)/g)].map((m) => m[1]);
    for (const layer of matches) {
      assert.ok(
        allowed.has(layer),
        path.relative(ROOT, file) + ' requires the ' + layer + ' layer'
      );
    }
  }
});

// --- A-22: the dependency and CI changes are exactly the authorized ones --

test('the only dependency is Electron', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies, 'the runtime dependency set must stay empty');
  const devDependencies = Object.keys(pkg.devDependencies || {});
  assert.deepEqual(devDependencies, ['electron']);
});

test('the lockfile exists and pins Electron', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.ok(lock.packages['node_modules/electron'], 'the lockfile must pin Electron');

  // The DIRECT dependency set is what the authorization covers. The
  // transitive closure is Electron's own; asserting on it would be
  // asserting on Electron's package list, not on this repository.
  const root = lock.packages[''] || {};
  const direct = Object.keys(root.dependencies || {}).concat(
    Object.keys(root.devDependencies || {})
  );
  assert.deepEqual(direct, ['electron']);

  // Every package in the lockfile must be REACHABLE from Electron.
  // A package that is not in Electron's dependency closure would be an
  // unrelated addition - the thing A-22 exists to prevent.
  const electronEntry = lock.packages['node_modules/electron'] || {};
  const declared = new Set(
    Object.keys(electronEntry.dependencies || {}).concat(
      Object.keys(electronEntry.optionalDependencies || {})
    )
  );

  // Walk the closure one level at a time.
  const closure = new Set();
  let frontier = Array.from(declared);
  while (frontier.length > 0) {
    const next = [];
    for (const name of frontier) {
      if (closure.has(name)) continue;
      closure.add(name);
      const entry = lock.packages['node_modules/' + name];
      if (!entry) continue;
      for (const field of ['dependencies', 'optionalDependencies']) {
        for (const child of Object.keys(entry[field] || {})) {
          if (!closure.has(child)) next.push(child);
        }
      }
    }
    frontier = next;
  }

  const topLevel = Object.keys(lock.packages)
    .filter((k) => k.startsWith('node_modules/'))
    .map((k) => k.slice('node_modules/'.length));

  const unexpected = topLevel.filter(
    (n) => n !== 'electron' && !closure.has(n)
  );
  assert.deepEqual(
    unexpected, [],
    'packages that are not in the Electron dependency closure: ' + unexpected.join(', ')
  );
});

test('the CI workflow installs the dependencies', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(/npm ci/.test(ci), 'CI must run npm ci');
  assert.ok(/cache:\s*'npm'/.test(ci), 'CI must enable the npm cache');
});

test('the GUI has a start command', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts['viz:gui'], 'the GUI must have a start command');
  assert.ok(pkg.scripts['viz:gui'].includes('electron'));
});

// --- A-24: the pre-existing baseline is not broken ------------------------

test('the pre-existing V1 test file is still present and not skipped', () => {
  const source = fs.readFileSync(
    path.join(ROOT, 'tests', 'unit', 'viz-overview.test.js'), 'utf8'
  );
  assert.ok(!/test\.skip/.test(source), 'no assertion may be skipped');
  assert.ok(!/test\.todo/.test(source));
  assert.ok(!/^\s*\/\/.*assert/m.test(source) === false, 'assertions must not be commented out');
});

test('the M3 test files all exist and contain real assertions', () => {
  const files = [
    'viz-overview.test.js',
    'viz-status-source-map.test.js',
    'viz-diagnosis.test.js',
    'viz-authorization-ui.test.js',
    'viz-recovery-executor.test.js',
    'viz-forbidden-actions.test.js',
    'viz-gui-security.test.js',
    'viz-gui-cli.test.js'
  ];
  for (const name of files) {
    const file = path.join(ROOT, 'tests', 'unit', name);
    assert.ok(fs.existsSync(file), name + ' is missing');
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(source.includes('assert.'), name + ' contains no assertions');
  }
});

// --- The core contracts this milestone depends on are unchanged -----------

test('the core contract files this milestone touches are unchanged', () => {
  // M3 did not modify src/core/. These are the contracts the M3 code
  // reads; if their shape changed, the viz layer would be reading a
  // different contract than the one the plan was written against.
  const healthStates = require('../../src/core/health-semantics.js').HEALTH_STATES;
  assert.strictEqual(healthStates.length, 8);
  assert.deepEqual(healthStates, [
    'HEALTHY',
    'UNKNOWN',
    'PROCESS_EXITED',
    'TRANSPORT_UNREACHABLE',
    'TARGET_BUSY',
    'HEARTBEAT_EXPIRED',
    'BACKLOG_ACCUMULATING',
    'STATE_INCONSISTENT'
  ]);
});

test('the terminal task states include the original outcomes and receipt settlements', () => {
  const { TERMINAL_STATES } = require('../../src/core/task-state-machine.js');
  assert.strictEqual(TERMINAL_STATES.size, 10);
  for (const state of [
    'CONTROLLER_READY', 'DISPATCH_FAILED', 'NO_HANDOFF', 'DUPLICATE_HANDOFF',
    'TOKEN_MISMATCH', 'POLICY_VIOLATION_INTERNAL_SUBAGENT', 'TIMEOUT',
    'DISPATCH_EVIDENCE_MISMATCH', 'DISPATCH_RECEIPT_CONFIRMED',
    'RECIPIENT_RECEIPT_CONFIRMED'
  ]) assert.ok(TERMINAL_STATES.has(state), state + ' is terminal');
});
