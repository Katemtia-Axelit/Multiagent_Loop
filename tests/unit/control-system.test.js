'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readControlSystem } = require('../../src/viz/gui/control-system.js');

const NOW = Date.parse('2026-12-25T08:00:00.000Z');

function osProvider() {
  return { totalmem: () => 16 * 1024 ** 3, freemem: () => 6 * 1024 ** 3,
    cpus: () => [{}, {}, {}, {}], uptime: () => 3600, loadavg: () => [1.25, 1.1, 1.0] };
}

function statfsProvider() {
  return { bsize: 4096, blocks: 100000, bavail: 40000 };
}

test('system projection reports network, connectivity and injected local resources with source and timestamp', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-system-'));
  try {
    const status = {
      proxy: {
        configuration: { state: 'CONFIGURED', source: 'HTTPS_PROXY', port: 8123 },
        local_listener: { state: 'LISTENING', observed_at: '2026-12-25T07:59:00.000Z',
          source: 'bounded loopback TCP connect' },
        mihomo: { state: 'UNKNOWN', reason: 'NO_RECORD', observed_at: null, source: 'UNKNOWN' },
        external_connectivity: { state: 'UNKNOWN', reason: 'NO_FRESH_PROXY_SPECIFIC_EGRESS_OBSERVATION' }
      },
      dispatcher: { state: 'ENTRY_AVAILABLE', mode: 'ON_DEMAND', source: 'src/dispatcher/dispatcher-cli.js',
        observed_at: '2026-12-25T08:00:00.000Z' },
      runner: { entry_state: 'ENTRY_AVAILABLE', entry_source: 'src/dispatch/controller-dispatch-task.js',
        entry_observed_at: '2026-12-25T08:00:00.000Z', current_execution: 'UNKNOWN',
        watchdog_health: { state: 'HEALTHY', observed_at: '2026-12-25T07:59:30.000Z',
          source: 'health/watchdog.json' } },
      policy_consumption: { state: 'EXACT_READBACK_CONFIRMED', confirmed_at: '2026-12-25T07:59:10.000Z',
        source: 'dispatcher/policy-consumption' },
      run_summaries: { projects: [{ agents: { dot: 'HANDOFF_RECORDED', codex: 'UNKNOWN' },
        observed_at: '2026-12-25T07:59:20.000Z' }] },
      recent_events: { items: [] }
    };
    const system = readControlSystem({ dataRoot: root, now: NOW, controlStatus: status,
      osProvider: osProvider(), statfsProvider: () => statfsProvider() });
    assert.equal(system.observed_at, '2026-12-25T08:00:00.000Z');
    assert.equal(system.network.proxy_configuration.state, 'CONFIGURED');
    assert.equal(system.network.local_listener.state, 'LISTENING');
    assert.equal(system.network.external_connectivity.state, 'UNKNOWN');
    assert.equal(system.connectivity.runner.state, 'ENTRY_AVAILABLE');
    assert.equal(system.connectivity.runner.reason, 'ENTRY_AVAILABILITY_DOES_NOT_PROVE_PROCESS_LIVENESS');
    assert.equal(system.connectivity.dispatcher.state, 'ENTRY_AVAILABLE');
    assert.equal(system.connectivity.dispatcher.reason, 'ON_DEMAND_ENTRY_NOT_A_RESIDENT_SERVICE');
    assert.equal(system.connectivity.codex.state, 'HANDOFF_RECORDED');
    assert.equal(system.connectivity.codex.reason, 'START_OR_LIVE_CONNECTIVITY_NOT_OBSERVED');
    assert.equal(system.connectivity.dot.state, 'HANDOFF_RECORDED');
    assert.equal(system.resources.memory.state, 'OBSERVED');
    assert.equal(system.resources.memory.total_bytes, 16 * 1024 ** 3);
    assert.equal(system.resources.cpu.logical_count.state, 'OBSERVED');
    assert.equal(system.resources.cpu.logical_count.count, 4);
    assert.equal(system.resources.cpu.load_average_1m.state, 'OBSERVED');
    assert.equal(system.resources.cpu.load_average_1m.value, 1.25);
    assert.equal(system.resources.uptime.state, 'OBSERVED');
    assert.equal(system.resources.uptime.seconds, 3600);
    assert.equal(system.resources.data_volume.state, 'OBSERVED');
    assert.equal(system.resources.data_volume.available_bytes, 4096 * 40000);
    for (const row of [system.resources.memory, system.resources.cpu.logical_count,
      system.resources.cpu.load_average_1m, system.resources.uptime, system.resources.data_volume]) {
      assert.equal(row.observed_at, '2026-12-25T08:00:00.000Z');
      assert.ok(row.source);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('system projection falls back to UNKNOWN without fresh evidence or supported counters', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-system-unknown-'));
  try {
    const status = { policy_consumption: { state: 'EXACT_READBACK_CONFIRMED',
      confirmed_at: '2026-12-24T08:00:00.000Z' }, run_summaries: { projects: [] }, recent_events: { items: [] } };
    const system = readControlSystem({ dataRoot: root, now: NOW, controlStatus: status,
      osProvider: { totalmem: () => { throw Error('unsupported'); }, freemem: () => { throw Error('unsupported'); },
        cpus: () => { throw Error('unsupported'); }, uptime: () => { throw Error('unsupported'); },
        loadavg: () => { throw Error('unsupported'); } },
      statfsProvider: () => { throw Error('statfs unsupported'); } });
    assert.equal(system.connectivity.runner.state, 'UNKNOWN');
    assert.equal(system.connectivity.dispatcher.state, 'UNKNOWN');
    assert.equal(system.connectivity.codex.state, 'UNKNOWN');
    assert.equal(system.connectivity.dot.state, 'UNKNOWN');
    assert.equal(system.resources.memory.state, 'UNKNOWN');
    assert.equal(system.resources.memory.reason, 'MEMORY_COUNTER_UNAVAILABLE');
    assert.equal(system.resources.cpu.logical_count.state, 'UNKNOWN');
    assert.equal(system.resources.cpu.load_average_1m.reason, 'LOADAVG_NOT_AVAILABLE_ON_PLATFORM');
    assert.equal(system.resources.uptime.state, 'UNKNOWN');
    assert.equal(system.resources.data_volume.reason, 'STATFS_UNAVAILABLE_ON_PLATFORM');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
