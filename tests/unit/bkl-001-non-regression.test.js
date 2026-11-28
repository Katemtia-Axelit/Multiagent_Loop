'use strict';
/**
 * bkl-001-non-regression.test.js
 *
 * BKL-001 (CL01, canonical multi-worker scheduler) is PARKED. The plan is
 * explicit: S2 must NOT un-park it, must NOT rewrite `scheduler.js`, and
 * must only verify that it does not regress.
 *
 * These assertions keep the parking honest. If someone later wires the
 * routing layer into the old scheduler, or removes the PARKED marker, one
 * of these tests fails and the change has to be an explicit decision.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CODE_ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(CODE_ROOT, 'src');
const BACKLOG = path.join(CODE_ROOT, 'docs', 'governance', 'MAIN_CONTROLLER_BACKLOG.md');

function routingFiles() {
  const dir = path.join(SRC, 'routing');
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) out.push(full);
    }
  };
  walk(dir);
  return out;
}

test('BKL-001 is still PARKED', () => {
  const text = fs.readFileSync(BACKLOG, 'utf8');
  const section = text.slice(text.indexOf('BKL-001'), text.indexOf('BKL-002'));
  assert.ok(section.length > 0, 'the BKL-001 section exists');
  assert.ok(/PARKED/.test(section), 'BKL-001 is still marked PARKED');
});

test('the routing layer does not require the old scheduler', () => {
  const offenders = [];
  for (const file of routingFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    if (/require\([^)]*dispatch\/scheduler/.test(text)) {
      offenders.push(path.relative(SRC, file).split(path.sep).join('/'));
    }
  }
  assert.deepEqual(offenders, [], 'the routing layer stands on its own');
});

test('the control layer does not require the old scheduler', () => {
  const offenders = [];
  const dir = path.join(SRC, 'control');
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const full = path.join(dir, entry.name);
    if (/require\([^)]*dispatch\/scheduler/.test(fs.readFileSync(full, 'utf8'))) {
      offenders.push(entry.name);
    }
  }
  assert.deepEqual(offenders, []);
});

test('the routing layer does not touch the canonical ledger writer', () => {
  // `batch-supervisor.js` is the canonical ledger writer. The routing layer
  // reads ledgers through the budget ledger only, and must not settle
  // resolutions itself.
  const offenders = [];
  for (const file of routingFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    if (/require\([^)]*batch-supervisor/.test(text)) offenders.push(path.relative(SRC, file));
  }
  assert.deepEqual(offenders, []);
});
