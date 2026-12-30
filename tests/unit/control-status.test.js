'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseProxyConfiguration, readControlStatus, readRuntimeServiceAttestations, readDynamicSlots } = require('../../src/viz/gui/control-status.js');
const { readRecentControlEvents } = require('../../src/viz/gui/control-events.js');
const runtimeServices = require('../../src/core/runtime-services.js');
const runtimeAttestation = require('../../src/core/runtime-service-attestation.js');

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
    assert.equal(status.queue.observed_at, '2026-12-23T10:00:00.000Z');
    assert.equal(status.queue.state, 'UNKNOWN');
    assert.deepEqual(status.dynamic_slots, { state: 'UNKNOWN',
      reason: 'NO_REGISTERED_DYNAMIC_SLOTS', observed_at: '2026-12-23T10:00:00.000Z',
      count: 0, slots: [] });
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
    assert.equal(status.queue.state, 'UNKNOWN');
    assert.equal(status.queue.reason, 'NO_READABLE_QUEUE_RECORDS');
    assert.equal(status.recent_events.items.every(e => e.freshness === 'STALE' || e.freshness === 'UNKNOWN'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test('recent control event projection joins existing sources and omits private bodies and free-form detail', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-events-'));
  try {
    writeJson(root, 'events/event.json', { event_id: 'event-1', event_type: 'TASK_CONTROLLER_STALL_WATCHDOG',
      task_token: 'TASK_TOKEN_A', emitted_at: '2026-12-23T10:00:00.000Z',
      detail: { task_id: 'TASK-A', phase: 'BuildComplete', status: 'WAITING', code: 'WAKE_RECEIVER_STALLED',
        reason: 'private composer text must not escape' } });
    writeJson(root, 'dispatches/task.json', { task_id: 'TASK-A', task_token: 'TASK_TOKEN_A',
      status: 'SUBMITTED', updated_at: '2026-12-23T10:01:00.000Z', prompt: 'private prompt text' });
    writeJson(root, 'dispatcher/messages/message.json', { message_id: 'message-1', kind: 'task_receipt',
      task_id: 'TASK-A', created_at: '2026-12-23T10:02:00.000Z', delivery_state: 'RECIPIENT_RECEIVED',
      original_body: 'private receipt text', final_body: 'private final text' });
    writeJson(root, 'health/watchdog.json', { component: 'watchdog', state: 'HEALTHY',
      observed_at: '2026-12-23T10:03:00.000Z', evidence: 'private evidence text' });
    const traceDir = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(path.join(traceDir, 'TASK_TOKEN_A.2026-12-23.jsonl'), [
      JSON.stringify({ event_id: 'trace-1', task_id: 'TASK-A', task_token: 'TASK_TOKEN_A', phase: 'BuildComplete',
        interaction_status: 'NETWORK_ERROR', status: 'OBSERVED', reason_code: 'CONNECTION_FAILED',
        sampled_at: '2026-12-23T10:04:00.000Z', sample_interval_ms: 60000, raw_text: 'private question text' })
    ].join('\n'));

    const result = readRecentControlEvents({ dataRoot: root });
    assert.equal(result.state, 'OBSERVED');
    assert.ok(result.items.some((item) => item.source === 'event-log' && item.phase === 'BuildComplete' &&
      item.error_code === 'WAKE_RECEIVER_STALLED'));
    assert.ok(result.items.some((item) => item.source === 'dispatch-record' && item.status === 'SUBMITTED'));
    assert.ok(result.items.some((item) => item.source === 'dispatcher' && item.status === 'RECIPIENT_RECEIVED'));
    assert.ok(result.items.some((item) => item.source === 'health-record' && item.status === 'HEALTHY'));
    assert.ok(result.items.some((item) => item.source === 'minute-trace' && item.sample_interval_ms === 60000 &&
      item.error_code === 'CONNECTION_FAILED'));
    assert.doesNotMatch(JSON.stringify(result), /private composer|private prompt|private receipt|private final|private evidence|private question/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('dynamic-slot projection binds real records and stays conservative on missing, stale and future evidence', () => {
  const now = Date.parse('2026-12-25T08:00:00.000Z');
  const issue = { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' };
  const queue = { state: 'OBSERVED', items: [
    { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', run_id: 'RUN-A', worker_id: 'W1',
      project: 'Multiagent_Loop', queue_bucket: 'RUNNING', phase: 'BUILD_SUBMITTED', status: 'ACTIVE',
      source: 'state/worker-pool/leases/w1.json', source_at: '2026-12-25T07:59:00.000Z',
      freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE', binding_scope: 'TASK_SCOPED',
      route_source: 'TASK_SCOPED_BINDING', issue_ref: issue },
    { task_token: 'TASK_TOKEN_OLD', task_id: 'DOT-INFRA-OLD', run_id: 'RUN-OLD', worker_id: 'W2',
      project: 'Learning tool', queue_bucket: 'TERMINAL', phase: 'TERMINAL', status: 'COMPLETED',
      source: 'dispatches/old.json', source_at: '2026-12-25T07:00:00.000Z',
      freshness: 'STALE', evidence_kind: 'SAVED_HISTORY', issue_ref: null }
  ] };
  const runSummaries = { projects: [
    { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', run_id: 'RUN-A', phase: 'BUILD_SUBMITTED',
      latest_action: 'TRACE_ACTIVITY_OBSERVED', observed_at: '2026-12-25T07:59:30.000Z',
      expected_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
      actual_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
      source: 'dispatches/a.json' }
  ] };
  const events = { state: 'OBSERVED', items: [
    { task_token: 'ORPHAN_TOKEN', task_id: 'DOT-INFRA-ORPHAN', at: '2026-12-25T07:59:55.000Z',
      source: 'event-log', phase: 'BuildComplete', status: 'ACTIVE',
      issue_ref: { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/9999' } },
    { task_token: 'TASK_TOKEN_A', at: '2026-12-25T07:59:45.000Z', source: 'event-log',
      phase: 'BuildComplete', status: 'ACTIVE' }
  ] };
  const taskLog = { state: 'OBSERVED', tasks: [
    { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', observed_at: '2026-12-25T07:59:40.000Z',
      evidence_kind: 'LIVE_EVIDENCE' }
  ] };
  const system = { active_task_routes: { state: 'OBSERVED', tasks: [
    { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', phase: 'BUILD_SUBMITTED',
      project_id: 'Multiagent_Loop', route_source: 'TASK_SCOPED_BINDING',
      source_at: '2026-12-25T07:59:50.000Z', freshness: 'FRESH' }
  ] } };

  const observed = readDynamicSlots({ now, queue, runSummaries, events, taskLog, system });
  assert.equal(observed.state, 'OBSERVED');
  assert.equal(observed.count, 2);
  assert.equal(observed.slots.some((s) => s.task_token === 'ORPHAN_TOKEN'), false);
  const live = observed.slots.find((s) => s.task_token === 'TASK_TOKEN_A');
  assert.equal(live.task_id, 'DOT-INFRA-A');
  assert.equal(live.run_id, 'RUN-A');
  assert.equal(live.worker_id, 'W1');
  assert.equal(live.project, 'Multiagent_Loop');
  assert.equal(live.phase, 'BUILD_SUBMITTED');
  assert.equal(live.latest_action, 'TRACE_ACTIVITY_OBSERVED');
  assert.equal(live.source, 'state/worker-pool/leases/w1.json');
  assert.equal(live.source_at, '2026-12-25T07:59:00.000Z');
  assert.equal(live.freshness, 'FRESH');
  assert.equal(live.evidence_kind, 'LIVE_EVIDENCE');
  assert.deepEqual(live.expected_models, { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' });
  assert.deepEqual(live.actual_models, { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' });
  assert.deepEqual(live.issue_ref, issue);
  assert.equal(live.binding_scope, 'TASK_SCOPED');
  assert.equal(live.route_source, 'TASK_SCOPED_BINDING');
  const stale = observed.slots.find((s) => s.task_token === 'TASK_TOKEN_OLD');
  assert.equal(stale.freshness, 'STALE');
  assert.equal(stale.evidence_kind, 'SAVED_HISTORY');
  assert.equal(stale.phase, 'TERMINAL');
  assert.equal(stale.issue_ref, null);
  assert.equal(stale.latest_action, 'COMPLETED');

  const future = readDynamicSlots({ now: now - 10 * 60000, queue: { items: [] },
    runSummaries: { projects: [] }, events: { items: [] }, taskLog: { tasks: [] },
    system: { active_task_routes: { tasks: [] } } });
  assert.equal(future.state, 'UNKNOWN');
  const untimed = readDynamicSlots({ now, queue: { items: [
    { task_token: 'TASK_TOKEN_UNTIMED', task_id: 'DOT-INFRA-UNTIMED', source: 'dispatches/u.json' }
  ] }, runSummaries: { projects: [] }, events: { items: [] }, taskLog: { tasks: [] },
  system: { active_task_routes: { tasks: [] } } });
  assert.equal(untimed.slots[0].freshness, 'UNKNOWN');
  assert.equal(untimed.slots[0].evidence_kind, 'UNKNOWN');
  const empty = readDynamicSlots({ now, queue: { items: [] }, runSummaries: { projects: [] },
    events: { items: [] }, taskLog: { tasks: [] }, system: { active_task_routes: { tasks: [] } } });
  assert.equal(empty.state, 'UNKNOWN');
  assert.equal(empty.reason, 'NO_REGISTERED_DYNAMIC_SLOTS');
});

test('runtime service panel shows source-attestation evidence without claiming process liveness', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-runtime-attest-'));
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-runtime-code-'));
  try {
    for (const service of runtimeServices.SERVICES) {
      const source = path.join(codeRoot, service.source);
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, 'test service source');
      runtimeAttestation.recordReady(root, service.id, source);
    }
    const rows = readRuntimeServiceAttestations(root, codeRoot);
    assert.equal(rows.length, runtimeServices.SERVICES.length);
    assert.ok(rows.every((row) => row.loaded_source === 'START_ATTESTATION_SOURCE_MATCH'));
    assert.ok(rows.every((row) => row.process_state === 'UNKNOWN'));
    assert.ok(rows.every((row) => row.reason === 'START_ATTESTATION_DOES_NOT_PROVE_CURRENT_PROCESS_LIVENESS'));
    assert.doesNotMatch(JSON.stringify(rows), /test service source|source_path|command_line/);
    fs.writeFileSync(path.join(codeRoot, runtimeServices.SERVICES[0].source), 'changed service source');
    const changed = readRuntimeServiceAttestations(root, codeRoot);
    assert.equal(changed[0].loaded_source, 'SOURCE_CHANGED_SINCE_ATTESTATION');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test('AGY original-controller continuation metadata projects four-stage delivery, evidence source, and blockers without leaking secrets', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-agy-cont-'));
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-agy-code-'));
  try {
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatcher'), { recursive: true });
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatch'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js'), '');
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js'), '');
    const msgId = 'a360d297-1c47-520b-9d2c-b902681fed58';
    const invId = 'agy_inv_59c9f96c-de54-4e40-a5c7-e40f7954c306';
    const convId = '78fd4745-df10-4597-9ec6-b49e5490259d';
    const threadId = '01a2785c-625d-79a1-b728-68899efd09e7';
    writeJson(root, `dispatcher/messages/${msgId}.json`, {
      schema_version: 2,
      message_id: msgId,
      kind: 'system_event',
      source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      target: { role: 'sub_controller', id: threadId },
      project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-1252-AGY-TEST',
      created_at: '2026-12-28T05:10:00.000Z',
      received_at: '2026-12-28T05:10:00.000Z',
      original_body: JSON.stringify({
        schema_version: 1,
        event_type: 'runner-phase-terminal',
        executor: 'agy-cli',
        task_id: 'DOT-INFRA-1252-AGY-TEST',
        task_token: 'DOT_INFRA_1252_AGY_TEST',
        phase: 'BuildComplete',
        conversation_id: convId,
        local_invocation_id: invId,
        provider_generation_id: null,
        target_thread_id: threadId,
        target_thread_source: 'REGISTERED_TASK_BINDING',
        receiver_status: 'AGY_CLI_BUILD_COMPLETE_CONFIRMED',
        send_state: 'CONFIRMED',
        evidence_source: 'agy-cli-build-invocation',
        secret_prompt_marker: 'never leak secret body'
      }),
      original_body_sha256: 'A'.repeat(64),
      final_body: 'never leak final body',
      final_body_sha256: 'B'.repeat(64),
      delivery_state: 'QUEUE_ACCEPTED_UNVERIFIED',
      send_adapter: 'CODEX_QUEUE_ORIGINAL_CONTROLLER',
      resume_warning: true,
      recipient_received: false,
      recipient_processed: false
    });
    writeJson(root, 'dispatches/DOT_INFRA_1252_AGY_TEST.json', {
      task_id: 'DOT-INFRA-1252-AGY-TEST',
      task_token: 'DOT_INFRA_1252_AGY_TEST',
      status: 'SUBMITTED',
      updated_at: '2026-12-28T05:09:00.000Z'
    });

    const status = await readControlStatus({
      dataRoot: root, codeRoot, now: Date.parse('2026-12-28T05:10:30.000Z'), env: {},
      mihomoStatusReader: async () => ({ state: 'UNKNOWN', reason: 'TEST_NO_MIHOMO' })
    });
    const ev = status.recent_events.items.find((i) => i.source === 'runner-phase-terminal');
    assert.ok(ev);
    assert.equal(ev.executor, 'agy-cli');
    assert.equal(ev.phase, 'BuildComplete');
    assert.equal(ev.local_invocation_id, invId);
    assert.equal(ev.conversation_id, convId);
    assert.equal(ev.target_thread_id, threadId);
    assert.equal(ev.delivery_state, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(ev.send_adapter, 'CODEX_QUEUE_ORIGINAL_CONTROLLER');
    assert.equal(ev.resume_warning, true);
    assert.equal(ev.recipient_received, false);
    assert.equal(ev.recipient_processed, false);
    assert.equal(ev.evidence_source, 'agy-cli-build-invocation');
    assert.ok(ev.blockers.includes('QUEUE_ACCEPTED_UNVERIFIED'));
    assert.ok(ev.blockers.includes('CODEX_RESUME_WARNING'));
    assert.equal(status.dispatcher.recipient_processing, 'UNKNOWN');
    assert.equal(status.dispatcher.latest_continuation.delivery_state, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.equal(status.dispatcher.latest_continuation.resume_warning, true);
    assert.equal(status.dispatcher.latest_continuation.recipient_received, false);
    assert.equal(status.dispatcher.latest_continuation.recipient_processed, false);
    assert.equal(Object.hasOwn(status.dispatcher.latest_continuation, 'task_token'), false);
    const slot = status.dynamic_slots.slots.find((s) => s.task_token === 'DOT_INFRA_1252_AGY_TEST');
    assert.ok(slot?.continuation);
    assert.equal(slot.continuation.phase, 'BuildComplete');
    assert.equal(slot.continuation.evidence_source, 'agy-cli-build-invocation');
    assert.equal(slot.continuation.delivery_state, 'QUEUE_ACCEPTED_UNVERIFIED');
    assert.doesNotMatch(JSON.stringify(status), /never leak secret body|never leak final body/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});

test('pre-click evidence remains task scoped and never proves draft ownership or delivery', () => {
  const { readBuildRefusal } = require('../../src/viz/gui/control-status.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-refusal-'));
  const token = 'DOT_TEST_TASK_20261230', task = 'DOT-TEST-TASK';
  try {
    const record = { task_id: task, task_token: token, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED',
      observed_at: '2026-12-30T07:53:49Z' };
    writeJson(root, 'state/cursor-build-refusals/' + token + '.json', record);
    assert.equal(readBuildRefusal(root, token, 'OTHER'), null);
    const r = readBuildRefusal(root, token, task);
    assert.equal(r.delivery, 'PRE_CLICK_REFUSAL_RECORDED');
    assert.equal(r.draft_ownership, 'UNKNOWN');
    writeJson(root, 'state/cursor-build-invocations/' + token + '.json', {});
    assert.equal(readBuildRefusal(root, token, task).delivery, 'UNKNOWN');
    const staleRefusal = readBuildRefusal(root, token, task, { now: Date.parse('2026-12-30T08:30:00Z') });
    assert.equal(staleRefusal.freshness, 'STALE');
    assert.equal(staleRefusal.evidence_kind, 'SAVED_HISTORY');
    assert.equal(staleRefusal.delivery, 'UNKNOWN');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('control-status exposes read-only dispatch_state_contract and marks historical refusals superseded', async () => {
  const crypto = require('node:crypto');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-311-'));
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'control-status-311-code-'));
  const token = 'DOT_INFRA_311_STATUS_TEST_20261230';
  const taskId = 'DOT-INFRA-311-STATUS-TEST-20261230';
  const gen = '44444444-4444-4444-8444-444444444444';
  const now = Date.parse('2026-12-30T09:00:00.000Z');
  const at = (m) => new Date(now + m * 60000).toISOString();
  try {
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatcher'), { recursive: true });
    fs.mkdirSync(path.join(codeRoot, 'src', 'dispatch'), { recursive: true });
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js'), '');
    fs.writeFileSync(path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js'), '');
    writeJson(root, 'state/cursor-build-refusals/' + token + '.json', {
      task_id: taskId, task_token: token, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: at(-10)
    });
    writeJson(root, 'state/cursor-build-invocations/' + token + '.json', {
      task_id: taskId, task_token: token, status: 'BUILD_CLICK_SUBMITTED',
      click_evidence: { clicked: true }, submitted_at: at(-1), no_retry: true
    });
    const status = await readControlStatus({
      dataRoot: root, codeRoot, now, env: {},
      mihomoStatusReader: async () => ({ state: 'UNKNOWN', reason: 'TEST_NO_MIHOMO' })
    });
    assert.deepEqual(status.dispatch_state_contract, {
      contract_id: 'DISPATCH_STATE_READ_MODEL_V1',
      schema_version: 1,
      read_only: true,
      fresh_ms: 120000,
      observed_at: at(0)
    });
    const slot = status.dynamic_slots.slots.find(s => s.task_token === token);
    assert.ok(slot);
    assert.equal(slot.dispatch_state.state, 'SENT_OR_RUNNING');
    assert.equal(slot.build_refusal.superseded, true);
    assert.equal(slot.build_refusal.superseded_by, 'SENT_OR_RUNNING');

    const proofObj = {
      kind: 'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY', task_id: taskId, task_token: token,
      generation_id: gen, response_at: at(-1), terminal_status: 'SUCCESS',
      delivery_outcome: 'UNKNOWN', no_retry: true
    };
    const proofText = JSON.stringify(proofObj);
    const proofSha = crypto.createHash('sha256').update(proofText).digest('hex').toUpperCase();
    const recDir = path.join(root, 'state', 'worker-pool', 'recovery-evidence');
    fs.mkdirSync(recDir, { recursive: true });
    fs.writeFileSync(path.join(recDir, token + '.stopped-build.json'), proofText);
    writeJson(root, 'state/worker-pool/recovery-evidence/' + token + '.stopped-build-status.json', {
      ...proofObj, evidence_sha256: proofSha
    });
    const termSlots = readDynamicSlots({
      now, dataRoot: root,
      queue: { items: [{ task_token: token, task_id: taskId, source: 'dispatches/x.json', source_at: at(-1) }] },
      runSummaries: { projects: [] }, events: { items: [] }, taskLog: { tasks: [] },
      system: { active_task_routes: { tasks: [] } }
    });
    const termSlot = termSlots.slots.find(s => s.task_token === token);
    assert.equal(termSlot.dispatch_state.state, 'TERMINAL');
    assert.equal(termSlot.evidence_kind, 'SAVED_HISTORY');
    assert.equal(termSlot.dispatch_state.is_live, false);
    assert.equal(termSlot.build_refusal.superseded, true);
    assert.equal(termSlot.build_refusal.superseded_by, 'TERMINAL');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(codeRoot, { recursive: true, force: true });
  }
});
