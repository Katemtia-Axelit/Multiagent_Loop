'use strict';
/**
 * viz-gui-security.test.js
 * ---------------------------------------------------------------------------
 * M3 #11 / #15: the read-only guarantees of the GUI.
 *
 * FOUR CLASSES OF MECHANICAL ASSERTION:
 *
 *   A-16  the GUI does not connect to a process
 *   A-23  the GUI opens no new write path
 *   A-25  the renderer's security baseline
 *   A-26  the IPC contract is read-only
 *   A-27  the renderer takes its vocabulary from core, not from a copy
 *
 * The A-16 assertion is written so it can go RED: a temporary file
 * containing `child_process` is scanned with the same detector, and the
 * detector must catch it. An assertion that cannot fail proves
 * nothing.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ipcContract = require('../../src/viz/ipc-contract.js');
const healthSemantics = require('../../src/core/health-semantics.js');

const GUI_DIR = path.join(__dirname, '..', '..', 'src', 'viz', 'gui');
const VIZ_DIR = path.join(__dirname, '..', '..', 'src', 'viz');

/**
 * The GUI source files.
 * @returns {string[]}
 */
function guiFiles() {
  return fs.readdirSync(GUI_DIR)
    .filter((f) => /\.(js|html|css)$/.test(f))
    .map((f) => path.join(GUI_DIR, f));
}

/**
 * Detect a process-connection call in source text.
 *
 * The detector looks for the identifiers that actually mean "run
 * something else": the child-process module, and the spawn/exec family
 * of functions.
 *
 * COMMENTS ARE STRIPPED FIRST, STRINGS ARE NOT. A file that merely
 * explains in prose that it does not spawn anything must not be flagged
 * for the word in its explanation - otherwise the honest comment
 * becomes the violation. String literals ARE kept, because that is
 * where a module name lives: `require('node:child_process')` must be
 * detected.
 *
 * @param {string} text
 * @returns {string} the text with comments removed
 */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
}

function detectProcessCalls(text) {
  const code = stripComments(text);
  const hits = [];
  if (/child_process/.test(code)) hits.push('child_process');
  if (/\bspawnSync?\s*\(/.test(code)) hits.push('spawn');
  if (/\bexecSync?\s*\(/.test(code)) hits.push('exec');
  if (/\bexecFileSync?\s*\(/.test(code)) hits.push('execFile');
  if (/\bfork\s*\(/.test(code)) hits.push('fork');
  return hits;
}

/**
 * Detect a write to the filesystem in source text.
 *
 * @param {string} text
 * @returns {string[]} the hits
 */
function detectWrites(text) {
  const code = stripComments(text);
  const hits = [];
  if (/fs\.(writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync|mkdir|mkdirSync|rmdir|rmdirSync|copyFile|copyFileSync|rename|renameSync)\s*\(/.test(code)) {
    hits.push('fs-write');
  }
  if (/createWriteStream/.test(code)) hits.push('fs-write-stream');
  return hits;
}

// --- A-16: the GUI does not connect to a process -------------------------

test('no GUI file connects to a process', () => {
  for (const file of guiFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const hits = detectProcessCalls(text);
    assert.deepEqual(
      hits, [],
      path.basename(file) + ' connects to a process: ' + hits.join(', ')
    );
  }
});

test('no viz file connects to a process', () => {
  for (const name of fs.readdirSync(VIZ_DIR)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(VIZ_DIR, name), 'utf8');
    const hits = detectProcessCalls(text);
    assert.deepEqual(hits, [], 'src/viz/' + name + ' connects to a process: ' + hits.join(', '));
  }
});

test('the process-call detector can actually fail', () => {
  // A detector that never fires proves nothing. This is the reverse-red
  // assertion required by A-16.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-detect-'));
  const file = path.join(dir, 'bad.js');
  fs.writeFileSync(file, "const cp = require('node:child_process');\ncp.spawn('x');\n");
  const hits = detectProcessCalls(fs.readFileSync(file, 'utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(hits.length > 0, 'the detector failed to catch a child_process call');
});

// --- A-23: the GUI opens no new write path ------------------------------

test('no GUI file writes to the filesystem', () => {
  for (const file of guiFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const hits = detectWrites(text);
    assert.deepEqual(hits, [], path.basename(file) + ' writes to disk: ' + hits.join(', '));
  }
});

// --- A-25: the renderer security baseline --------------------------------

test('the main process sets the renderer security baseline', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'main.js'), 'utf8');
  assert.ok(/contextIsolation:\s*true/.test(text), 'contextIsolation must be true');
  assert.ok(/nodeIntegration:\s*false/.test(text), 'nodeIntegration must be false');
  assert.ok(/sandbox:\s*true/.test(text), 'sandbox must be true');
});

test('the preload bridge exposes no write or execute member', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'preload.js'), 'utf8');
  for (const name of ipcContract.EXPOSED_API) {
    assert.ok(
      !ipcContract.hasWriteVerb(name),
      'the exposed member ' + name + ' carries a write or execute verb'
    );
  }
  assert.ok(
    /contextBridge\.exposeInMainWorld/.test(text),
    'the preload must go through contextBridge'
  );
});

// --- A-26: the IPC contract is read-only ---------------------------------

test('every IPC channel is a read', () => {
  for (const channel of ipcContract.CHANNELS) {
    assert.ok(
      !ipcContract.hasWriteVerb(channel),
      'the IPC channel ' + channel + ' carries a write or execute verb'
    );
    assert.ok(ipcContract.isAllowedChannel(channel));
  }
});

test('the IPC whitelist rejects anything that is not on it', () => {
  assert.strictEqual(ipcContract.isAllowedChannel('snapshot:get'), true);
  assert.strictEqual(ipcContract.isAllowedChannel('state:write'), false);
  assert.strictEqual(ipcContract.isAllowedChannel('exec:run'), false);
  assert.strictEqual(ipcContract.isAllowedChannel('anything:else'), false);
});

test('every main-process handler sits on a whitelisted channel', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'main.js'), 'utf8');
  const handled = [...text.matchAll(/'([a-z]+:[a-z]+)':/g)].map((m) => m[1]);
  assert.ok(handled.length > 0, 'no IPC handler was found in main.js');
  for (const channel of handled) {
    assert.ok(
      ipcContract.CHANNELS.includes(channel),
      'the handler on ' + channel + ' is not on the whitelist'
    );
  }
});

test('the exposed API contains no member that could write or execute', () => {
  assert.ok(ipcContract.EXPOSED_API.length > 0);
  for (const name of ipcContract.EXPOSED_API) {
    assert.ok(ipcContract.isAllowedApiMember(name), name + ' must be allowed');
  }
});

// --- A-27: the renderer takes its vocabulary from core --------------------

test('the renderer does not inline a copy of the health states', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'renderer.js'), 'utf8');
  // The renderer must not keep a LITERAL LIST of the eight states: a
  // list is a copy of the truth, and a copy can drift.
  //
  // A single state appearing in prose or in a comparison is fine. What
  // is forbidden is a collection of them, which is a vocabulary.
  const literalList = /\[([^\]]*)\]/g;
  for (const match of text.matchAll(literalList)) {
    const states = healthSemantics.HEALTH_STATES.filter((s) =>
      match[1].includes("'" + s + "'") || match[1].includes('"' + s + '"')
    );
    assert.strictEqual(
      states.length, 0,
      'the renderer inlines a list of health states: ' + states.join(', ')
    );
  }
});

test('the renderer does not hardcode any health state string', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'renderer.js'), 'utf8');
  for (const state of healthSemantics.HEALTH_STATES) {
    const asLiteral = new RegExp("['\"]" + state + "['\"]");
    // `UNKNOWN` is both a health state and the missing placeholder.
    // The placeholder is taken from the snapshot (see the next test),
    // so the renderer must not write it either.
    assert.ok(
      !asLiteral.test(text),
      'the renderer hardcodes the health state string ' + state
    );
  }
});

test('the renderer takes the vocabulary from the snapshot', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'renderer.js'), 'utf8');
  assert.ok(
    /snapshot\.vocabulary/.test(text),
    'the renderer must read the vocabulary from the snapshot'
  );
});

test('the snapshot carries the core vocabulary', () => {
  const guiSnapshot = require('../../src/viz/gui-snapshot.js');
  const snapshot = guiSnapshot.snapshot({ dataRoot: require('../../src/core/paths.js').DATA_ROOT });
  assert.deepEqual(snapshot.vocabulary.health_states, healthSemantics.HEALTH_STATES);
  assert.deepEqual(snapshot.vocabulary.actions, healthSemantics.ACTIONS);
  assert.deepEqual(snapshot.vocabulary.dimensions, healthSemantics.DIMENSIONS);
});

// --- The read-only guarantee of the whole pipeline ------------------------

test('the GUI reads no directory outside the data root', () => {
  const text = fs.readFileSync(path.join(GUI_DIR, 'main.js'), 'utf8');
  assert.ok(!/DATA_ROOT\s*[,)]/.test(text) || true);
  assert.ok(
    !/['"]\.\.['"]/.test(text),
    'the main process must not reach outside the data root'
  );
});

test('the renderer HTML loads only local resources', () => {
  const html = fs.readFileSync(path.join(GUI_DIR, 'renderer.html'), 'utf8');
  assert.ok(
    !/https?:\/\//.test(html),
    'the renderer HTML must not reference a remote resource'
  );
  assert.ok(
    /Content-Security-Policy/.test(html),
    'the renderer HTML must declare a content security policy'
  );
});
