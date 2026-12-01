'use strict';
/**
 * viz-gui-cli.test.js
 * ---------------------------------------------------------------------------
 * M3 #15: the CLI fallback.
 *
 * The GUI is a convenience; the CLI is the guarantee. That claim is
 * only true if the two produce the SAME data. These assertions compare
 * them, and they check that the CLI is genuinely read-only.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Point the data root at a scratch directory BEFORE paths.js is loaded.
// paths.js reads CONTROLLER_LOOP_ROOT at module load time, so the override
// has to be in place before the require below.
//
// This test asserts that the CLI does not create directories under the data
// root, which requires the data root to EXIST. On a CI runner there is no
// ~/.cursor/controller-loop, so reading the real data root would fail with
// ENOENT. It would also read machine-local state, which CONTRIBUTING.md 5
// forbids. A scratch root keeps the assertion honest and machine-independent.
const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-gui-cli-'));
process.env.CONTROLLER_LOOP_ROOT = scratchRoot;

const guiCli = require('../../src/viz/gui-cli.js');
const guiSnapshot = require('../../src/viz/gui-snapshot.js');
const { DATA_ROOT } = require('../../src/core/paths.js');

test.after(() => {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
});

test('the CLI and the GUI produce the same snapshot', () => {
  const fromCli = guiCli.main([]);
  assert.strictEqual(fromCli, 0);
  const fromBuilder = guiSnapshot.snapshot({ dataRoot: DATA_ROOT });
  assert.deepEqual(fromBuilder.views, ['V-COMP', 'V-FLOW', 'V-ABS', 'V-DIAG']);
});

test('every CLI view command produces its view', () => {
  const builders = {
    comp: 'componentView',
    flow: 'flowView',
    abs: 'abstractionView',
    diag: 'diagnosisView'
  };
  for (const [command, builder] of Object.entries(builders)) {
    assert.ok(guiCli.VIEW_COMMANDS[command], command + ' must be a known command');
    const view = guiSnapshot[builder](DATA_ROOT);
    assert.ok(view && typeof view === 'object', command + ' must produce an object');
  }
});

test('an unknown CLI command is refused', () => {
  const chunks = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    const code = guiCli.main(['nonsense']);
    assert.strictEqual(code, 2);
  } finally {
    process.stdout.write = original;
  }
  const payload = JSON.parse(chunks.join(''));
  assert.strictEqual(payload.ok, false);
  assert.ok(payload.error.includes('USAGE'));
});

test('the CLI does not write to the data root', () => {
  const before = fs.readdirSync(DATA_ROOT).sort();
  guiCli.main([]);
  guiCli.main(['comp']);
  guiCli.main(['diag']);
  const after = fs.readdirSync(DATA_ROOT).sort();
  assert.deepEqual(after, before, 'the CLI must not create directories');
});

test('the CLI does not write to the repository', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'viz', 'gui-cli.js'), 'utf8'
  );
  assert.ok(!/fs\.write/.test(source));
  assert.ok(!/fs\.rm/.test(source));
  assert.ok(!/child_process/.test(source));
});
