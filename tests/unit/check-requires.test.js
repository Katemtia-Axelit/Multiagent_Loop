'use strict';
/**
 * check-requires.test.js
 * ---------------------------------------------------------------------------
 * Regression for the import scanner used by tools/ci/check-requires.js.
 *
 * The scanner must find real relative imports and must NOT treat a
 * `require()` that appears inside a string literal, a comment or a regex
 * literal as an import. A false "broken import" report makes the gate lie:
 * it would fail a healthy repository and, worse, hide a real one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const GATE = path.join(ROOT, 'tools', 'ci', 'check-requires.js');

/** Run the gate over a temporary file and return its output. */
function runGate(fileName, contents) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'check-requires-test-'));
  try {
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, contents, 'utf8');
    const result = spawnSync(process.execPath, [GATE], { encoding: 'utf8', timeout: 60000 });
    return { stdout: result.stdout || '', stderr: result.stderr || '' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The scanner is exercised through the gate itself, because the gate is the
 * unit that must not lie. The probe file is placed inside the repository so
 * that the gate actually scans it.
 */
function gateOnRepoFile(contents) {
  const file = path.join(ROOT, 'tests', 'unit', 'zz-check-requires-probe.cjs');
  fs.writeFileSync(file, contents, 'utf8');
  try {
    const result = spawnSync(process.execPath, [GATE], { encoding: 'utf8', timeout: 60000 });
    return (result.stdout || '') + (result.stderr || '');
  } finally {
    fs.rmSync(file, { force: true });
  }
}

test('a real relative import is reported as broken when the target is missing', () => {
  const out = gateOnRepoFile(
    "const x = require('../../src/core/definitely-not-here.js');\n"
  );
  assert.match(out, /zz-check-requires-probe\.cjs/);
  assert.match(out, /BROKEN IMPORTS/);
});

test('a require inside a string literal is not treated as an import', () => {
  const out = gateOnRepoFile(
    [
      "const legacy = [",
      "  \"const ROOT=path.join(os.homedir(),'.cursor','controller-loop');\",",
      "  \"const fs=require('fs');\"",
      "].join('\\n');",
      "module.exports = { legacy };"
    ].join('\n')
  );
  assert.doesNotMatch(out, /zz-check-requires-probe\.cjs/);
});

test('a require inside a block comment is not treated as an import', () => {
  const out = gateOnRepoFile(
    [
      '/**',
      " * Rewrite relative `require('./x')` specifiers.",
      ' */',
      'module.exports = {};'
    ].join('\n')
  );
  assert.doesNotMatch(out, /zz-check-requires-probe\.cjs/);
});

test('a regex literal containing an unbalanced quote does not derail the scanner', () => {
  const out = gateOnRepoFile(
    [
      "const re = /root\\s*=\\s*Path\\(r\"[A-Za-z]:[/\\\\][^\"]*controller-loop[/\\\\]docs[/\\\\]x\"\\)/g;",
      "const fs = require('node:fs');",
      'module.exports = { re, fs };'
    ].join('\n')
  );
  assert.doesNotMatch(out, /zz-check-requires-probe\.cjs/);
  assert.doesNotMatch(out, /BROKEN IMPORTS/);
});

test('a genuine relative import alongside a literal require is still found', () => {
  const out = gateOnRepoFile(
    [
      "const fake = \"require('../../src/core/not-here-either.js')\";",
      "const real = require('../../src/core/paths.js');",
      'module.exports = { fake, real };'
    ].join('\n')
  );
  // The real import resolves, so the gate must not report a broken import.
  assert.doesNotMatch(out, /BROKEN IMPORTS/);
});

test('a double-quoted broken relative import is also caught', () => {
  const out = gateOnRepoFile(
    'const x = require("../../src/core/double-quoted-missing.js");\n'
  );
  assert.match(out, /zz-check-requires-probe\.cjs/);
  assert.match(out, /BROKEN IMPORTS/);
});
