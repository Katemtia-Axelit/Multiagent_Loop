'use strict';
/**
 * route-degradation-output.test.js
 *
 * Locks the backward-compatible `degradedToReadOnly` field on the REAL
 * routing output (`route.route()`) and the REAL CLI JSON path
 * (`route-cli.main(['decide', ...])`).
 *
 * The field is true ONLY for an actual read-only downgrade. It is false for
 * a normal selection AND for unavailability: false is NOT a write
 * authorization.
 *
 * No executor is involved: this file requires no `src/execution/*` module,
 * runs no probe, and submits nothing. Fixtures are in-memory aggregates
 * built with the registry's own declare/aggregate functions.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const route = require('../../src/routing/route.js');
const routeCli = require('../../src/routing/route-cli.js');
const registry = require('../../src/core/adapter-registry.js');

const CODE_ROOT = path.resolve(__dirname, '..', '..');

function descriptor(id, caps) {
  return registry.declare({ id, capabilities: caps });
}

function aggregate(descriptors, probes) {
  return registry.aggregate(descriptors, probes);
}

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'route_degradation_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// --- real route() path ------------------------------------------------------

test('a ready carrier yields degradedToReadOnly false and keeps the old fields', () => {
  const ready = descriptor('cursor-ide-cdp', { submit: true, collect: true });
  const agg = aggregate([ready], [{ id: 'cursor-ide-cdp', ready: true, reason: 'READY' }]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true } },
    registry: agg,
    requestedCarrier: 'cursor-ide-cdp'
  });
  assert.equal(decision.degradedToReadOnly, false);
  assert.equal(decision.adapter_reason, 'REQUESTED_ADAPTER_READY');
  assert.equal(decision.carrier, 'cursor-ide-cdp');
  assert.ok(Array.isArray(decision.reasons));
});

test('an actual read-only downgrade yields true and does NOT swap the write carrier', () => {
  const down = descriptor('cursor-ide-cdp', { submit: true, collect: true });
  const other = descriptor('cursor-cli', { submit: true, collect: true });
  const agg = aggregate([down, other], [
    { id: 'cursor-ide-cdp', ready: false, reason: 'NOT_AUTHENTICATED' },
    { id: 'cursor-cli', ready: true, reason: 'READY' }
  ]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry: agg,
    requestedCarrier: 'cursor-ide-cdp'
  });
  assert.equal(decision.degradedToReadOnly, true);
  assert.equal(decision.carrier, 'cursor-ide-cdp');
  assert.ok(decision.adapter_reason.startsWith('DEGRADED_TO_READ_ONLY:'));
  assert.ok(decision.reasons.some((r) => r.startsWith('adapter degraded to read-only: ')));
});

test('unavailability yields false, no adapter, and NO_ADAPTER_AVAILABLE', () => {
  const unusable = descriptor('submit-only', { submit: true });
  const other = descriptor('cursor-cli', { submit: true, collect: true });
  const agg = aggregate([unusable, other], [
    { id: 'submit-only', ready: false, reason: 'PROBE_FAILED' },
    { id: 'cursor-cli', ready: true, reason: 'READY' }
  ]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry: agg,
    requestedCarrier: 'submit-only'
  });
  assert.equal(decision.degradedToReadOnly, false);
  assert.equal(decision.adapter, null);
  assert.ok(decision.adapter_reason.startsWith('NO_ADAPTER_AVAILABLE'));
});

// --- real CLI JSON path -----------------------------------------------------

test('the real CLI decide path emits degradedToReadOnly true in its JSON', (t) => {
  const root = makeRoot(t);
  const envelopePath = path.join(root, 'envelope.json');
  const optionsPath = path.join(root, 'options.json');

  const envelope = { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } };
  const down = descriptor('cursor-ide-cdp', { submit: true, collect: true });
  const agg = aggregate([down], [{ id: 'cursor-ide-cdp', ready: false, reason: 'WORKSPACE_NOT_BOUND' }]);
  const options = { registry: agg, requestedCarrier: 'cursor-ide-cdp' };

  fs.writeFileSync(envelopePath, JSON.stringify(envelope));
  fs.writeFileSync(optionsPath, JSON.stringify(options));

  let stdout = '';
  const errs = [];
  const io = {
    out: (text) => { stdout += text + '\n'; },
    err: (text) => { errs.push(text); }
  };
  const code = routeCli.main(['decide', envelopePath, optionsPath], io);
  assert.equal(code, 0);
  assert.deepEqual(errs, []);

  const parsed = JSON.parse(stdout);
  assert.equal(parsed.degradedToReadOnly, true);
  // The legacy fields are still present with their original meaning.
  assert.equal(parsed.carrier, 'cursor-ide-cdp');
  assert.ok(parsed.adapter_reason.startsWith('DEGRADED_TO_READ_ONLY:'));
  assert.ok(Array.isArray(parsed.reasons));
});

// --- supplementary assertions ----------------------------------------------

test('a read-only substitution yields false with the substitution reason', () => {
  const down = descriptor('cursor-ide-cdp', { submit: true, collect: true });
  const other = descriptor('cursor-cli', { submit: true, collect: true });
  const agg = aggregate([down, other], [
    { id: 'cursor-ide-cdp', ready: false, reason: 'CDP_PORT_CLOSED' },
    { id: 'cursor-cli', ready: true, reason: 'READY' }
  ]);
  const decision = route.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'READ_ONLY' } },
    registry: agg,
    requestedCarrier: 'cursor-ide-cdp'
  });
  assert.equal(decision.degradedToReadOnly, false);
  assert.equal(decision.carrier, 'cursor-cli');
  assert.ok(decision.adapter_reason.startsWith('SUBSTITUTED_READ_ONLY_ADAPTER:'));
});

test('no executor module is loaded by this test process', () => {
  const executionDir = path.join(CODE_ROOT, 'src', 'execution') + path.sep;
  const loaded = Object.keys(require.cache).filter((file) => file.startsWith(executionDir));
  assert.deepEqual(loaded, []);
  // And this file has no submit stub to hand an executor later.
  assert.equal(typeof route.route, 'function');
  assert.equal(route.submit, undefined);
});
