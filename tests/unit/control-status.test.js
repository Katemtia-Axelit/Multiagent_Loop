'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseProxyConfiguration, readControlStatus } = require('../../src/viz/gui/control-status.js');

function writeJson(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('status projection uses configured proxy port and keeps local listener separate from egress', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-proxy-'));
  try {
    const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-code-'));
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatcher'), { recursive: true });
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatch'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js'), '');
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js'), '');
    const config = parseProxyConfiguration({ HTTPS_PROXY: 'http://user:secret@127.0.0.1:8123' });
    assert.equal(config.port, 8123);
    assert.equal(config.endpoint_label, '127.0.0.1:8123');
    assert.doesNotMatch(JSON.stringify(config), /secret|user/);
    let probed;
    const status = await readControlStatus({ dataRoot: root, codeRoot, now: Date.parse('2026-12-23T10:00:00Z'),
      env: { HTTPS_PROXY: 'http://user:secret@127.0.0.1:8123' },
      mihomoStatusReader: async () => ({ state: 'UNKNOWN', reason: 'TEST_NO_MIHOMO' }),
      connect: (host, port, done) => { probed = { host, port }; done('LISTENING'); } });
    assert.deepEqual(probed, { host: '127.0.0.1', port: 8123 });
    assert.equal(status.proxy.local_listener.state, 'LISTENING');
    assert.equal(status.proxy.local_listener.process_identity, 'UNKNOWN');
    assert.equal(status.proxy.external_connectivity.state, 'UNKNOWN');
    assert.equal(status.proxy.mihomo.reason, 'TEST_NO_MIHOMO');
    assert.equal(status.dispatcher.mode, 'ON_DEMAND');
    assert.equal(status.dispatcher.state, 'ENTRY_AVAILABLE');
    assert.equal(status.runner.entry_state, 'ENTRY_AVAILABLE');
    assert.equal(status.runner.current_execution, 'UNKNOWN');
    assert.equal(status.runner.watchdog_health.state, 'UNKNOWN');
    fs.rmSync(codeRoot, { recursive: true, force: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('status projection only reports fresh watchdog and exact policy readback metadata', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-evidence-'));
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-code-'));
  try {
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatcher'), { recursive: true });
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatch'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js'), '');
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js'), '');
    writeJson(root, 'health/watchdog.json', { component: 'watchdog', state: 'HEALTHY',
      observed_at: '2026-12-23T09:59:30.000Z' });
    writeJson(root, 'dispatches/latest.json', { status: 'SUBMITTED', updated_at: '2026-12-23T09:59:00.000Z',
      prompt: 'must not be returned', task_token: 'private-task-token' });
    writeJson(root, 'dispatcher/policy-consumption/one.json', { schema_version: 1, message_id: 'opaque-id',
      target_role: 'sub_controller', policy_revision: 7, preference_status: 'READY',
      mode: 'on_error', effective_mode: 'on_error',
      final_body_sha256: 'A'.repeat(64), confirmed_at: '2026-12-23T09:58:00.000Z',
      confirmation_basis: 'exact_message_text_readback' });
    const status = await readControlStatus({ dataRoot: root, codeRoot, now: Date.parse('2026-12-23T10:00:00Z'),
      env: {}, mihomoStatusReader: async () => ({ state: 'OBSERVED', version: 'v1.19.33',
        development_group_state: 'NOT_CONFIGURED', development_listener: { port: 17897, state: 'NOT_LISTENING' },
        external_connectivity: { state: 'UNKNOWN' } }) });
    assert.equal(status.runner.watchdog_health.state, 'HEALTHY');
    assert.equal(status.runner.latest_dispatch.status, 'SUBMITTED');
    assert.equal(status.runner.latest_dispatch.updated_at, '2026-12-23T09:59:00.000Z');
    assert.equal(JSON.stringify(status).includes('must not be returned'), false);
    assert.equal(JSON.stringify(status).includes('private-task-token'), false);
    assert.deepEqual(status.policy_consumption, { state: 'EXACT_READBACK_CONFIRMED',
      confirmed_at: '2026-12-23T09:58:00.000Z', policy_revision: 7, mode: 'on_error',
      effective_mode: 'on_error', recipient_role: 'sub_controller', source: 'dispatcher/policy-consumption' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test('non-loopback proxy is never probed and stale health remains unknown', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-stale-'));
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-code-'));
  try {
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatcher'), { recursive: true });
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatch'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js'), '');
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js'), '');
    writeJson(root, 'health/watchdog.json', { component: 'watchdog', state: 'HEALTHY',
      observed_at: '2026-12-23T09:00:00.000Z' });
    let probed = false;
    const status = await readControlStatus({ dataRoot: root, codeRoot, now: Date.parse('2026-12-23T10:00:00Z'),
      env: { HTTPS_PROXY: 'http://proxy.example:9234' },
      mihomoStatusReader: async () => ({ state: 'UNKNOWN', reason: 'TEST_NO_MIHOMO' }),
      connect: () => { probed = true; } });
    assert.equal(status.proxy.configuration.port, 9234);
    assert.equal(status.proxy.local_listener.state, 'UNKNOWN');
    assert.equal(probed, false);
    assert.equal(status.runner.watchdog_health.state, 'UNKNOWN');
    assert.equal(status.runner.watchdog_health.reason, 'OBSERVATION_STALE_OR_UNTIMED');
    assert.equal(status.policy_consumption.state, 'UNKNOWN');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});
