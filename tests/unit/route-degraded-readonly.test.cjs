'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const repo = path.resolve(__dirname, '../..');
const routePath = process.env.ROUTE_CANDIDATE || path.join(repo, 'src/routing/route.js');
const routing = require(routePath);
const registryModule = require(path.join(repo, 'src/core/adapter-registry.js'));

function fixtureRegistry(ready) {
  const requested = registryModule.declare({
    id: 'fictional-channel',
    capabilities: { submit: true, collect: true }
  });
  return registryModule.aggregate([requested], [{
    id: 'fictional-channel',
    ready,
    reason: ready ? 'READY' : 'NOT_AUTHENTICATED',
    evidence_ref: 'fixture:only'
  }]);
}

test('normal ready route adds false without changing the existing selection fields', () => {
  const decision = routing.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry: fixtureRegistry(true),
    requestedCarrier: 'fictional-channel'
  });
  assert.equal(decision.degradedToReadOnly, false);
  assert.equal(decision.carrier, 'fictional-channel');
  assert.equal(decision.adapter_reason, 'REQUESTED_ADAPTER_READY');
});

test('actual read-only downgrade alone adds true and preserves existing reasons', () => {
  const decision = routing.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry: fixtureRegistry(false),
    requestedCarrier: 'fictional-channel'
  });
  assert.equal(decision.degradedToReadOnly, true);
  assert.equal(decision.carrier, 'fictional-channel');
  assert.equal(decision.adapter_reason, 'DEGRADED_TO_READ_ONLY:NOT_AUTHENTICATED');
  assert.ok(decision.reasons.some((reason) => reason === 'adapter degraded to read-only: DEGRADED_TO_READ_ONLY:NOT_AUTHENTICATED'));
});

test('unavailable route adds false and preserves the failure decision', () => {
  const decision = routing.route({
    envelope: { capsule: { deterministic: true }, execution: { mutation: 'ALLOW' } },
    registry: registryModule.aggregate([], []),
    requestedCarrier: 'fictional-missing'
  });
  assert.equal(decision.degradedToReadOnly, false);
  assert.equal(decision.adapter, null);
  assert.equal(decision.adapter_reason, 'NO_ADAPTER_AVAILABLE:ADAPTER_UNKNOWN');
});

test('real CLI decide JSON path includes the route flag for a synthetic read-only downgrade', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-degraded-readonly-'));
  const envelopePath = path.join(dir, 'envelope.json');
  const optionsPath = path.join(dir, 'options.json');
  fs.writeFileSync(envelopePath, JSON.stringify({
    capsule: { deterministic: true },
    execution: { mutation: 'ALLOW' }
  }));
  fs.writeFileSync(optionsPath, JSON.stringify({
    requestedCarrier: 'fictional-channel',
    registry: fixtureRegistry(false)
  }));

  const routeCliPath = path.join(repo, 'src/routing/route-cli.js');
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === './route.js' && parent && parent.filename === routeCliPath) return routing;
    return originalLoad.call(this, request, parent, isMain);
  };
  let cli;
  try {
    cli = require(routeCliPath);
  } finally {
    Module._load = originalLoad;
  }
  let stdout = '';
  let stderr = '';
  const exitCode = cli.main(['decide', envelopePath, optionsPath], {
    out: (text) => { stdout += text; },
    err: (text) => { stderr += text; }
  });
  assert.equal(exitCode, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.degradedToReadOnly, true);
  assert.equal(result.adapter_reason, 'DEGRADED_TO_READ_ONLY:NOT_AUTHENTICATED');
  assert.equal(result.carrier, 'fictional-channel');
});
