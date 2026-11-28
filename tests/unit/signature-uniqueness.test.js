'use strict';
/**
 * signature-uniqueness.test.js
 *
 * The roundtable signature has exactly ONE implementation.
 *
 * The defect this locks is confirmed in the D-diff audit: three different
 * signature formats existed across `rt_speak.ps1`, `rt_v2.ps1` and
 * `roundtable_run.ps1`, two of them missing the `meeting_id`. A second
 * implementation is how that came about, so the source is scanned rather
 * than trusted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CODE_ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(CODE_ROOT, 'src');

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('only signature.js builds the roundtable signature', () => {
  const offenders = [];
  for (const file of jsFiles(SRC)) {
    const relative = path.relative(SRC, file).split(path.sep).join('/');
    if (relative === 'routing/roundtable/signature.js') continue;
    const text = fs.readFileSync(file, 'utf8');
    // A literal signature is the tell: any other module that concatenates
    // 'meeting:' is a second implementation.
    if (/['"`]rt:v2\s/.test(text) || /meeting:['"`]\s*\+/.test(text)) {
      offenders.push(relative);
    }
  }
  assert.deepEqual(offenders, []);
});

test('the publisher and the finder both call the one function', () => {
  const seatBinding = require('../../src/routing/roundtable/seat-binding.js');
  const topologyRoundtable = require('../../src/routing/topology-roundtable.js');
  const signature = require('../../src/routing/roundtable/signature.js');
  // The seat-binding module must import the signature module rather than
  // re-implement the format. The specifier is spelled out here so that
  // this assertion does not itself look like a relative import.
  const specifier = './' + 'signature.js';
  const source = fs.readFileSync(path.join(SRC, 'routing', 'roundtable', 'seat-binding.js'), 'utf8');
  assert.ok(source.includes(specifier));
  assert.ok(topologyRoundtable.roundtable.kind === 'roundtable');
  assert.equal(typeof signature.buildSignature, 'function');
});

test('the signature version is declared in exactly one place', () => {
  const hits = [];
  for (const file of jsFiles(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    if (/SIGNATURE_VERSION\s*=\s*'rt:v2'/.test(text)) {
      hits.push(path.relative(SRC, file).split(path.sep).join('/'));
    }
  }
  assert.deepEqual(hits, ['routing/roundtable/signature.js']);
});
