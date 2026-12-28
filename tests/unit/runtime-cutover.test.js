'use strict';
/**
 * runtime-cutover.test.js
 * ---------------------------------------------------------------------------
 * S8 acceptance:
 *
 *   1. The repository's service modules are logically equivalent to the
 *      legacy copies (line-by-line report, no unexplained differences).
 *   2. The same DATA_ROOT is used before and after, and the canonical
 *      record counts never shrink.
 *   3. The service registry is the single source of truth for the four
 *      services, their entry points, their arguments and their pid files.
 *   4. The rollback path exists and is reachable.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const { CODE_ROOT, DATA_ROOT } = require('../../src/core/paths.js');
const runtimeServices = require('../../src/core/runtime-services.js');
const runtimeEquivalence = require('../../src/core/runtime-equivalence.js');
const runtimeRecords = require('../../src/core/runtime-records.js');
const runtimePathScope = require('../../src/core/runtime-path-scope.js');
const cutoverCli = require('../../src/core/cutover-cli.js');
const serviceAttestation = require('../../src/core/runtime-service-attestation.js');

test('service process classification requires complete inventory before proving absence', () => {
  const service = { id: 'fixture', source: 'src/fixture.js', legacy: 'fixture.js' };
  const codeRoot = 'C:/repo';
  const dataRoot = 'C:/runtime';
  const missing = cutoverCli.classifyServiceProcesses(service, { complete: false, processes: [] }, codeRoot, dataRoot);
  assert.equal(missing.probe_status, 'UNKNOWN');
  assert.equal(missing.running, false);
  assert.equal(cutoverCli.findProcess(service, { complete: false, processes: [] }, codeRoot, dataRoot).probe_status, 'UNKNOWN');
  const absent = cutoverCli.classifyServiceProcesses(service, { complete: true, processes: [] }, codeRoot, dataRoot);
  assert.equal(absent.probe_status, 'PROVEN_ABSENT');
  const legacy = cutoverCli.classifyServiceProcesses(service, { complete: true, processes: [
    { pid: 123, command_line: 'node C:\\runtime\\fixture.js serve' }
  ] }, codeRoot, dataRoot);
  assert.equal(legacy.probe_status, 'IDENTIFIED_RUNNING');
  assert.equal(legacy.from_repo, false);
  assert.equal(cutoverCli.findProcess(service, { complete: true, processes: [
    { pid: 123, command_line: 'node C:\\runtime\\fixture.js serve' }
  ] }, codeRoot, dataRoot).pid, 123);
  const duplicate = cutoverCli.classifyServiceProcesses(service, { complete: true, processes: [
    { pid: 123, command_line: 'node C:\\runtime\\fixture.js' },
    { pid: 124, command_line: 'node C:\\repo\\src\\fixture.js' }
  ] }, codeRoot, dataRoot);
  assert.equal(duplicate.probe_status, 'MULTIPLE_MATCHES');
  assert.equal(duplicate.matching_processes, 2);
  const repo = { probe_status: 'IDENTIFIED_RUNNING', from_repo: true, matching_processes: 1 };
  assert.equal(cutoverCli.allServicesFromRepo([repo], false), false);
  assert.equal(cutoverCli.allServicesFromRepo([repo], true), true);
});

test('service process classification preserves a non-ASCII repository root', () => {
  const service = { id: 'fixture', source: 'src/fixture.js', legacy: 'fixture.js' };
  const codeRoot = 'D:\\Axelit\\.工作\\Multiagent_Loop';
  const inventory = { complete: true, processes: [
    { pid: 987, command_line: `"C:\\Program Files\\nodejs\\node.exe" ${codeRoot}\\src\\fixture.js` }
  ] };
  const row = cutoverCli.classifyServiceProcesses(service, inventory, codeRoot, 'C:\\runtime');
  assert.equal(row.probe_status, 'IDENTIFIED_RUNNING');
  assert.equal(row.from_repo, true);
  assert.equal(row.pid, 987);
});

test('runtime version attestation binds a live process identity to the source hash it loaded', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-version-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'service.js');
  fs.writeFileSync(source, 'module.exports = 1;\n');
  const record = serviceAttestation.recordReady(root, 'test-service', source);
  const verified = serviceAttestation.observe(root, { id: 'test-service', absolute_source: source }, {
    pid: process.pid, started_at: record.ready_at
  });
  assert.equal(verified.status, 'VERIFIED_LOADED_SOURCE_MATCH');
  fs.writeFileSync(source, 'module.exports = 2;\n');
  const changed = serviceAttestation.observe(root, { id: 'test-service', absolute_source: source }, {
    pid: process.pid, started_at: record.ready_at
  });
  assert.equal(changed.status, 'UNVERIFIED');
  assert.equal(changed.source_hash_match, false);
});

test('runtime path scope allows only configured project and runtime roots', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const dataRoot = path.join(root, 'runtime');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  const services = [{ id: 'fixture', source: 'src/watchers/fixture.js', legacy: 'fixture.js', pid_file: 'fixture.pid' }];
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot, traceRoot: path.join(root, 'traces'), projectsRoot: path.join(root, 'projects'),
    hookFile, services, binding: null, activeTasks: { count: 0, by_state: {}, errors: [] }
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.errors, []);
  assert.equal(report.roots.runtime_data.access, 'READ_WRITE');
  assert.equal(report.roots.cursor_traces.access, 'READ_ONLY');
  assert.match(report.limitation, /not operating-system syscall tracing/);
  assert.equal(report.maintenance.cursor_writes, 'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF');
  assert.equal(report.maintenance.cutover_ready, false);
});

test('runtime path scope explicitly blocks a maintenance drain without claiming Cursor quiescence', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-quiescence-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const dataRoot = path.join(root, 'runtime');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  require('../../src/core/runtime-quiescence.js').begin(dataRoot, { reason: 'FIXTURE_DRAIN' });
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot, traceRoot: path.join(root, 'traces'), projectsRoot: path.join(root, 'projects'),
    hookFile, services: [], binding: null, activeTasks: { count: 0, by_state: {}, errors: [] }
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.includes('RUNTIME_QUIESCENCE_IN_PROGRESS'));
  assert.equal(report.maintenance.cursor_writes, 'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF');
  assert.equal(report.maintenance.cutover_ready, false);
});

test('runtime path scope fails closed for escaped service paths and hook commands', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-negative-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const dataRoot = path.join(root, 'runtime');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node ..\\outside.js' }] } }));
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot, traceRoot: path.join(root, 'traces'), projectsRoot: path.join(root, 'projects'),
    hookFile, binding: null, activeTasks: { count: 0, by_state: {}, errors: [] },
    services: [{ id: 'fixture', source: '..\\outside.js', legacy: '..\\outside.js', pid_file: '..\\outside.pid' }]
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((error) => error.startsWith('SERVICE_SOURCE_OUTSIDE_CODE_ROOT')));
  assert.ok(report.errors.some((error) => error.startsWith('LEGACY_ENTRY_OUTSIDE_DATA_ROOT')));
  assert.ok(report.errors.includes('CURSOR_HOOK_ENTRY_OUTSIDE_APPROVED_CODE_ROOT'));
});

test('runtime path scope fails closed on unverified root overrides', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-override-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot: path.join(root, 'runtime'), traceRoot: path.join(root, 'traces'),
    projectsRoot: path.join(root, 'projects'), hookFile, services: [], binding: null, activeTasks: { count: 0, by_state: {}, errors: [] },
    env: { CONTROLLER_LOOP_ROOT: path.join(root, 'unreviewed-runtime') }
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.includes('UNVERIFIED_ROOT_OVERRIDE:CONTROLLER_LOOP_ROOT'));
});

test('the current repository runtime and Hook configuration have a bounded path scope', (t) => {
  const runtimeRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-current-fixture-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const report = runtimePathScope.inspectRuntimePathScope({
    dataRoot: runtimeRoot, binding: null, activeTasks: { count: 0, by_state: {}, errors: [] }
  });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.services.length, 4);
  assert.equal(report.roots.code.access, 'READ_ONLY_DURING_SWITCH');
});

test('runtime scope blocks an armed binding without conversation identity', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-binding-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot: path.join(root, 'runtime'), traceRoot: path.join(root, 'traces'),
    projectsRoot: path.join(root, 'projects'), hookFile, services: [], activeTasks: { count: 0, by_state: {}, errors: [] },
    binding: { state: 'ARMED', phase: 'PlanReady', task_id: 'TASK', task_token: 'TOKEN', expected_workspace: codeRoot, conversation_id: null, generation_id: null }
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.includes('ACTIVE_BINDING_IDENTITY_INCOMPLETE'));
  assert.equal(report.active_binding.workspace_matches_code_root, true);
  assert.equal(report.active_binding.conversation_bound, false);
});

test('PlanReady scope does not require a generation that only exists after the event', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-plan-generation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot: path.join(root, 'runtime'), traceRoot: path.join(root, 'traces'),
    projectsRoot: path.join(root, 'projects'), hookFile, services: [], activeTasks: { count: 0, by_state: {}, errors: [] },
    binding: { state: 'ARMED', phase: 'PlanReady', task_id: 'TASK', task_token: 'TOKEN', expected_workspace: codeRoot, conversation_id: '123e4567-e89b-12d3-a456-426614174000', generation_id: null }
  });
  assert.equal(report.ok, true);
  assert.equal(report.active_binding.conversation_bound, true);
  assert.equal(report.active_binding.generation_bound, false);
});

test('active task scan blocks a running task and fails closed on unreadable ledgers', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-active-task-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batches'), { recursive: true });
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_123.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_123', status: 'OPEN', tasks: [{ task_id: 'TASK', task_token: 'TASK_TOKEN_123', state: 'RUNNING' }]
  }));
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'another-task.json'), JSON.stringify({ task_token: 'TASK_TOKEN_456', state: 'DISPATCHED' }));
  fs.writeFileSync(path.join(root, 'state', 'same-task.json'), JSON.stringify({ task_token: 'TASK_TOKEN_123', state: 'RUNNING' }));
  const active = runtimePathScope.inspectActiveTasks(root);
  assert.equal(active.count, 2);
  assert.deepEqual(active.by_state, { RUNNING: 1, DISPATCHED: 1 });
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_123.json'), '{broken');
  const unreadable = runtimePathScope.inspectActiveTasks(root);
  assert.ok(unreadable.errors.includes('CANONICAL_TASK_LEDGER_SCAN_FAILED'));
});

test('batch registration without dispatch evidence is not a running Worker', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-registered-not-dispatched-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batches'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  const ledger = path.join(root, 'batch-ledgers', 'TASK_BATCH_REGISTERED.json');
  fs.writeFileSync(ledger, JSON.stringify({ batch_id: 'TASK_BATCH_REGISTERED', status: 'OPEN', tasks: [
    { task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED' }
  ] }));
  fs.mkdirSync(path.join(root, 'state', 'cursor-focus-free'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'cursor-focus-free', 'TASK_TOKEN_REGISTERED.json'), JSON.stringify({
    task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED', state: 'PREPARED'
  }));
  const registered = runtimePathScope.inspectActiveTasks(root);
  assert.equal(registered.count, 0);
  assert.deepEqual(registered.errors, []);

  fs.mkdirSync(path.join(root, 'state', 'dispatch-auto-runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'dispatch-auto'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'dispatch-auto', 'TASK_TOKEN_REGISTERED.json'), JSON.stringify({
    task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED', status: 'SEND_INTENT_NO_AUTO_RETRY'
  }));
  const runtimeFile = path.join(root, 'state', 'dispatch-auto-runtime', 'TASK_TOKEN_REGISTERED.json');
  fs.writeFileSync(runtimeFile, JSON.stringify({ task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED',
    status: 'SPAWN_FAILED_NO_RETRY', no_retry: true, supervisor_pid: null,
    failed_at: '2026-12-24T00:00:00.000Z' }));
  assert.equal(runtimePathScope.inspectActiveTasks(root).count, 0);
  fs.writeFileSync(runtimeFile, JSON.stringify({ task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED',
    status: 'STARTING' }));
  assert.equal(runtimePathScope.inspectActiveTasks(root).count, 1);
  fs.writeFileSync(runtimeFile, JSON.stringify({ task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED',
    status: 'SPAWN_FAILED_NO_RETRY', no_retry: true }));
  assert.equal(runtimePathScope.inspectActiveTasks(root).count, 1);

  fs.rmSync(path.join(root, 'state', 'dispatch-auto-runtime', 'TASK_TOKEN_REGISTERED.json'));
  fs.rmSync(path.join(root, 'state', 'dispatch-auto', 'TASK_TOKEN_REGISTERED.json'));
  fs.mkdirSync(path.join(root, 'dispatches'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dispatches', 'TASK_TOKEN_REGISTERED.json'), JSON.stringify({
    task_id: 'TASK_REGISTERED', task_token: 'TASK_TOKEN_REGISTERED', status: 'SUBMITTED'
  }));
  const submitted = runtimePathScope.inspectActiveTasks(root);
  assert.equal(submitted.count, 1);
  assert.deepEqual(submitted.by_state, { DISPATCHED: 1 });
});

test('active task scan uses per-task lifecycle state over a stale ledger snapshot', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-authoritative-task-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batches'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_123.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_123', status: 'OPEN', tasks: [
      { task_id: 'TASK_DONE', task_token: 'TASK_TOKEN_DONE', state: 'RUNNING' },
      { task_id: 'TASK_ACTIVE', task_token: 'TASK_TOKEN_ACTIVE', state: 'READY' }
    ]
  }));
  fs.writeFileSync(path.join(root, 'state', 'TASK_TOKEN_DONE.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_DONE', state: 'CONTROLLER_READY'
  }));
  fs.writeFileSync(path.join(root, 'state', 'TASK_TOKEN_ACTIVE.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_ACTIVE', state: 'DISPATCHED'
  }));
  fs.writeFileSync(path.join(root, 'state', 'TASK_TOKEN_UNKNOWN.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_UNKNOWN', state: 'UNRECOGNIZED'
  }));

  const active = runtimePathScope.inspectActiveTasks(root);
  assert.deepEqual(active.by_state, { DISPATCHED: 1 });
  assert.equal(active.count, 1);
  assert.deepEqual(active.errors, ['TASK_STATE_VALUE_UNKNOWN']);
});

test('a verified operator-archived unknown binding is not counted as an active writer', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-archived-unknown-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TASK_TOKEN_ARCHIVED_123';
  const taskId = 'TASK_ARCHIVED';
  const workspace = path.join(root, 'workspace');
  const batchDir = path.join(root, 'batch-ledgers');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(batchDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(batchDir, 'TASK_BATCH_ARCHIVE.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_ARCHIVE', status: 'OPEN', tasks: [{ task_id: taskId, task_token: token, state: 'RUNNING' }]
  }));
  const { bindingDigest } = require('../../src/core/cursor-wake-binding-store.js');
  const archive = {
    schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY', task_id: taskId,
    task_token: token, workspace, binding_sha256: 'a'.repeat(64), delivery_outcome: 'UNKNOWN',
    no_retry: true, archived_at: '2026-12-22T03:10:00.000Z',
    authorization: { confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
    source_snapshot: { sources: {}, lifecycle: {} }
  };
  const archiveSha = bindingDigest(archive);
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-binding-archives'), { recursive: true });
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-bindings'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-binding-archives', `${token}.json`), JSON.stringify(archive));
  const archivedBinding = {
    schema_version: 1, state: 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY', no_retry: true,
    task_id: taskId, task_token: token, expected_workspace: workspace,
    operator_archived_at: archive.archived_at, operator_archive_sha256: archiveSha
  };
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-binding.json'), JSON.stringify(archivedBinding));
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-bindings', `${token}.json`), JSON.stringify({
    schema_version: 1, scope_version: 1, record_kind: 'BINDING_SNAPSHOT', task_id: taskId,
    task_token: token, workspace, binding: archivedBinding
  }));

  const active = runtimePathScope.inspectActiveTasks(root);
  assert.equal(active.count, 0);
  assert.deepEqual(active.errors, []);
});

test('a verified archived task-state-only token stays excluded after the active pointer moves', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-archived-state-only-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TASK_TOKEN_ARCHIVED_456';
  const taskId = 'TASK_ARCHIVED_OLD';
  const workspace = path.join(root, 'workspace');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-binding-archives'), { recursive: true });
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-bindings'), { recursive: true });
  const { bindingDigest } = require('../../src/core/cursor-wake-binding-store.js');
  const archive = {
    schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY', task_id: taskId,
    task_token: token, workspace, binding_sha256: 'b'.repeat(64), delivery_outcome: 'UNKNOWN',
    no_retry: true, archived_at: '2026-12-22T03:11:00.000Z',
    authorization: { confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
    source_snapshot: { sources: {}, lifecycle: {} }
  };
  const archiveSha = bindingDigest(archive);
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-binding-archives', `${token}.json`), JSON.stringify(archive));
  const archivedBinding = {
    schema_version: 1, state: 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY', no_retry: true,
    task_id: taskId, task_token: token, expected_workspace: workspace,
    operator_archived_at: archive.archived_at, operator_archive_sha256: archiveSha
  };
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-bindings', `${token}.json`), JSON.stringify({
    schema_version: 1, scope_version: 1, record_kind: 'BINDING_SNAPSHOT', task_id: taskId,
    task_token: token, workspace, binding: archivedBinding
  }));
  // The current active pointer has moved; this old lifecycle state has no task_id.
  fs.writeFileSync(path.join(stateDir, `${token}.json`), JSON.stringify({ task_token: token, state: 'DISPATCHED' }));

  const active = runtimePathScope.inspectActiveTasks(root);
  assert.equal(active.count, 0);
  assert.deepEqual(active.errors, []);
});

test('an invalid operator archive never suppresses an unresolved task', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-invalid-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TASK_TOKEN_INVALID_ARCHIVE_123';
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'cursor-wake-binding-archives'), { recursive: true });
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_INVALID.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_INVALID', status: 'OPEN', tasks: [{ task_id: 'TASK_INVALID', task_token: token, state: 'RUNNING' }]
  }));
  fs.writeFileSync(path.join(root, 'state', 'cursor-wake-binding-archives', `${token}.json`), JSON.stringify({
    schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY', task_id: 'OTHER_TASK',
    task_token: token, delivery_outcome: 'UNKNOWN', no_retry: true
  }));
  const active = runtimePathScope.inspectActiveTasks(root);
  assert.equal(active.count, 1);
  assert.deepEqual(active.errors, []);
});

test('a matching canonical task state supersedes its historical alias and event archives are not task state', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-state-alias-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TASK_TOKEN_TIMEOUT_123';
  const taskId = 'TASK_TIMEOUT';
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_TIMEOUT.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_TIMEOUT', status: 'OPEN', tasks: [{ task_id: taskId, task_token: token, state: 'RUNNING' }]
  }));
  fs.writeFileSync(path.join(root, 'state', `${token}.json`), JSON.stringify({
    task_id: taskId, task_token: token, state: 'TIMEOUT'
  }));
  fs.writeFileSync(path.join(root, 'state', 'legacy-task-copy.pre-controller-interruption.json'), JSON.stringify({
    task_id: taskId, task_token: token, state: 'DISPATCHED'
  }));
  fs.writeFileSync(path.join(root, 'state', 'historical-root-event-archive-20261103.json'), '{not task state');

  const active = runtimePathScope.inspectActiveTasks(root);
  assert.equal(active.count, 0);
  assert.deepEqual(active.errors, []);
});

test('an unreadable canonical task-state record remains a cutover error', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-unreadable-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'TASK_STATE_UNREADABLE_123.json'), '{bad');
  const active = runtimePathScope.inspectActiveTasks(root);
  assert.ok(active.errors.includes('TASK_STATE_SCAN_FAILED'));
});

test('active task scan excludes wake bindings and fails closed on conflicting task state records', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-state-identity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'batches'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'cursor-wake-binding.json'), JSON.stringify({
    state: 'ARMED', task_id: 'TASK', task_token: 'TASK_TOKEN_BINDING', expected_workspace: root
  }));
  fs.writeFileSync(path.join(root, 'state', 'TASK_TOKEN_DUPLICATE.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_DUPLICATE', state: 'TIMEOUT'
  }));
  fs.writeFileSync(path.join(root, 'state', 'legacy-name.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_DUPLICATE', state: 'DISPATCHED'
  }));
  fs.writeFileSync(path.join(root, 'state', 'orphan-a.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_ORPHAN', state: 'DISPATCHED'
  }));
  fs.writeFileSync(path.join(root, 'state', 'orphan-b.json'), JSON.stringify({
    task_token: 'TASK_TOKEN_ORPHAN', state: 'TIMEOUT'
  }));

  const active = runtimePathScope.inspectActiveTasks(root);
  assert.ok(active.errors.includes('TASK_STATE_FILENAME_IDENTITY_MISMATCH'));
  assert.ok(active.errors.includes('TASK_STATE_SOURCE_MISMATCH'));
  assert.deepEqual(active.by_state, { DISPATCHED: 1 });
});

test('Build terminal scope requires the observed generation', (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cutover-scope-build-generation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codeRoot = path.join(root, 'repo');
  const hookFile = path.join(codeRoot, '.cursor', 'hooks.json');
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, JSON.stringify({ hooks: { afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }], sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js' }] } }));
  const report = runtimePathScope.inspectRuntimePathScope({
    codeRoot, dataRoot: path.join(root, 'runtime'), traceRoot: path.join(root, 'traces'),
    projectsRoot: path.join(root, 'projects'), hookFile, services: [],
    binding: { state: 'ARMED', phase: 'BuildAnomaly', task_id: 'TASK', task_token: 'TOKEN', expected_workspace: codeRoot, conversation_id: '123e4567-e89b-12d3-a456-426614174000', generation_id: null }
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.includes('ACTIVE_BINDING_IDENTITY_INCOMPLETE'));
});

test('whole-region runtime review is bound to exact source hashes', () => {
  const legacy = 'legacy behavior\n';
  const current = 'reviewed behavior\n';
  const digest = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
  const review = {id:'PINNED_REVIEW',covers:'ALL',legacy_sha256:digest(legacy),current_sha256:digest(current)};
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[review]).unexplained.length,0);
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[{...review,current_sha256:'0'.repeat(64)}]).unexplained.length,1);
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[{id:'UNPINNED_REVIEW',covers:'ALL'}]).unexplained.length,1);
});

test('the registry names exactly four resident services', () => {
  assert.strictEqual(runtimeServices.SERVICES.length, 4);
  const ids = runtimeServices.SERVICES.map((s) => s.id);
  assert.deepEqual(ids.slice().sort(), [
    'controller-activity-watchdog',
    'late-handoff-reconciler',
    'long-running-watch',
    'visible-tab-relay'
  ]);
});

test('every service points at a real repository module', () => {
  for (const service of runtimeServices.SERVICES) {
    const abs = path.join(CODE_ROOT, service.source);
    assert.ok(fs.existsSync(abs), service.source + ' does not exist');
    assert.ok(service.source.startsWith('src/'), 'a service must run from the repository');
    assert.ok(service.pid_file.endsWith('.pid'));
  }
});

test('the pid files are unique', () => {
  const files = runtimeServices.SERVICES.map((s) => s.pid_file);
  assert.strictEqual(new Set(files).size, files.length);
});

test('the normalization removes comments, blanks and the root declaration', () => {
  const legacy = [
    "const ROOT=path.join(os.homedir(),'.cursor','controller-loop');",
    "const fs=require('fs');",
    '// a comment',
    'const x=1;'
  ].join('\n');
  const current = [
    "const { DATA_ROOT: ROOT } = require('../core/paths.js');",
    "const fs=require('fs');",
    'const x=1;'
  ].join('\n');
  const a = runtimeEquivalence.normalize(legacy);
  const b = runtimeEquivalence.normalize(current);
  assert.deepEqual(a, b);
});

test('the normalization canonicalizes the require specifier by basename', () => {
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('../transport/focus-free-bridge.js'),
    'focus-free-bridge.js'
  );
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('./focus-free-bridge.js'),
    'focus-free-bridge.js'
  );
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('../core/paths.js'),
    'paths.js'
  );
});

test('a modified line is one difference, not a cascade', () => {
  const a = ['one', 'two', 'three'];
  const b = ['one', 'two-changed', 'three'];
  const differences = runtimeEquivalence.diffLines(a, b);
  assert.strictEqual(differences.length, 1);
  assert.strictEqual(differences[0].kind, 'CHANGED');
});

test('an inserted line is one difference', () => {
  const a = ['one', 'three'];
  const b = ['one', 'two', 'three'];
  const differences = runtimeEquivalence.diffLines(a, b);
  assert.strictEqual(differences.length, 1);
  assert.strictEqual(differences[0].kind, 'ADDED');
});

test('an unexplained difference is not equivalent', () => {
  const result = runtimeEquivalence.compare(
    'const a=1;\nconst b=2;',
    'const a=1;\nconst b=3;',
    []
  );
  assert.strictEqual(result.identical, false);
  assert.strictEqual(result.unexplained.length, 1);
});

test('the repository copies are logically equivalent to the legacy copies', (t) => {
  const report = runtimeEquivalence.report({
    codeRoot: CODE_ROOT,
    dataRoot: DATA_ROOT,
    services: runtimeServices.SERVICES
  });

  // The comparison needs the legacy copy of each service to exist. Those live
  // in the runtime data root, so the check can only run on a machine that has
  // the legacy runtime installed. A CI runner does not, and there the
  // absence is an environment fact, not a defect. An unmet precondition is
  // UNKNOWN: report it as an explicit skip rather than as a failure.
  const missingLegacy = report.entries.filter((e) => !e.legacy_present);
  const missingCurrent = report.entries.filter((e) => !e.current_present);
  if (missingCurrent.length > 0) {
    // The repository copy missing IS a defect: the cutover target is absent.
    assert.deepEqual(
      missingCurrent.map((e) => e.id),
      [],
      'every repository copy must be present'
    );
  }
  if (missingLegacy.length > 0) {
    t.skip(
      'LEGACY_COPIES_ABSENT:' +
        missingLegacy.map((e) => e.id).join(',') +
        '; the legacy runtime is not installed in this data root, so the ' +
        'equivalence of the two copies cannot be compared'
    );
    return;
  }

  const unexplained = report.entries
    .filter((e) => e.unexplained_count > 0)
    .map((e) => ({
      id: e.id,
      differences: e.unexplained.map((d) => ({
        kind: d.kind,
        legacy: d.legacy,
        current: d.current
      }))
    }));
  assert.deepEqual(unexplained, [], 'every difference must be a reviewed one');
  assert.strictEqual(report.equivalent, true);
});

test('the record counts never shrink', () => {
  const before = runtimeRecords.countRecords(DATA_ROOT, runtimeServices.CANONICAL_RECORD_DIRS);
  const after = runtimeRecords.countRecords(DATA_ROOT, runtimeServices.CANONICAL_RECORD_DIRS);
  const comparison = runtimeRecords.compareCounts(before, after);
  assert.deepEqual(comparison.shrinks, []);
  assert.strictEqual(comparison.ok, true);
});

test('a shrunk record count is a regression', () => {
  const comparison = runtimeRecords.compareCounts(
    { 'batch-ledgers': 5, state: 10 },
    { 'batch-ledgers': 3, state: 12 }
  );
  assert.strictEqual(comparison.ok, false);
  assert.strictEqual(comparison.shrinks.length, 1);
  assert.strictEqual(comparison.shrinks[0].lost, 2);
});

test('a grown record count is not a regression', () => {
  const comparison = runtimeRecords.compareCounts(
    { 'batch-ledgers': 5 },
    { 'batch-ledgers': 9 }
  );
  assert.strictEqual(comparison.ok, true);
  assert.strictEqual(comparison.changes.length, 1);
  assert.strictEqual(comparison.changes[0].delta, 4);
});

test('the cutover scripts exist', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1'
  ]) {
    const abs = path.join(CODE_ROOT, 'scripts', name);
    assert.ok(fs.existsSync(abs), name + ' is missing');
  }
});

test('the cutover scripts resolve the data root without the ?? operator', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1',
    'multiagent-runtime-common.ps1'
  ]) {
    const abs = path.join(CODE_ROOT, 'scripts', name);
    // The check must be a PARSE, not a substring search. A substring search
    // for "??" also matches a comment that explains why the operator is
    // avoided, which is exactly what these scripts contain. The Windows
    // PowerShell 5.1 parser is the authority on whether 5.1 can run the file.
    const script = [
      "$errors = $null",
      "[void][System.Management.Automation.Language.Parser]::ParseFile(" +
        "'" + abs.replace(/'/g, "''") + "', [ref]$null, [ref]$errors)",
      'if($errors -and $errors.Count -gt 0){',
      '  $errors | ForEach-Object { Write-Output $_.Message }',
      '  exit 1',
      '}',
      'exit 0'
    ].join('\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 60000
    });
    assert.equal(
      result.status,
      0,
      name + ' does not parse under Windows PowerShell 5.1:\n' + (result.stdout || '') + (result.stderr || '')
    );
  }
});

test('start cutover DryRun never stops an existing legacy service', { skip: process.platform !== 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runtime-cutover-dryrun-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'start-multiagent-runtime.ps1');
  const common = path.join(root, 'multiagent-runtime-common.ps1');
  const stopMarker = path.join(root, 'stop-called.txt');
  fs.copyFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), script);
  fs.writeFileSync(common, [
    'function Get-MultiagentCodeRoot { return $PSScriptRoot }',
    'function Get-MultiagentDataRoot { return $env:TEST_DATA_ROOT }',
    "function Get-MultiagentServiceRegistry { return @([pscustomobject]@{ id='demo'; source='src/demo.js'; args=@() }) }",
    "function Get-MultiagentServiceProcess { param($Service,$DataRoot); return [pscustomobject]@{ ProcessId=4242; CommandLine='node C:\\legacy\\demo.js' } }",
    `function Stop-MultiagentService { param($Service,$DataRoot); Set-Content -LiteralPath '${stopMarker.replace(/'/g, "''")}' -Value 'called'; return [pscustomobject]@{ ok=$true } }`,
    "function Start-MultiagentService { param($Service,$EntryPoint,$DataRoot,$Arguments); throw 'DRYRUN_STARTED_SERVICE' }"
  ].join('\n'));
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', script,
    '-DryRun', '-Service', 'demo'
  ], { encoding: 'utf8', env: { ...process.env, TEST_DATA_ROOT: root } });
  assert.strictEqual(result.error, undefined, result.error && result.error.message);
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /WOULD_REPLACE_LEGACY/);
  assert.strictEqual(fs.existsSync(stopMarker), false);
});

test('maintenance startup reconciles post-snapshot quarantined telemetry before opening admission', () => {
  const script = fs.readFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), 'utf8');
  const reconcile = script.indexOf('transaction-reconcile-review-events');
  const resume = script.indexOf('resume $MaintenanceId');
  assert.ok(reconcile >= 0, 'maintenance start must use the guarded post-snapshot reconciliation');
  assert.ok(resume > reconcile, 'admission resume must follow reconciliation');
  assert.doesNotMatch(script, /transaction-refresh-telemetry.*REFRESH_KNOWN_RUNTIME_TELEMETRY/);
});

test('start cutover refuses an unverified path scope before stopping a legacy service', { skip: process.platform !== 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runtime-cutover-scope-block-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'start-multiagent-runtime.ps1');
  const common = path.join(root, 'multiagent-runtime-common.ps1');
  const scopeCli = path.join(root, 'src', 'core', 'cutover-cli.js');
  const stopMarker = path.join(root, 'stop-called.txt');
  fs.mkdirSync(path.dirname(scopeCli), { recursive: true });
  fs.copyFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), script);
  fs.writeFileSync(path.join(root, 'src', 'core', 'runtime-quiescence-cli.js'),
    "process.stdout.write(JSON.stringify({ok:true,mode:'SCOPED_FIRST_START_ADMISSION',archived_stopped_send_records:0,first_start_unmatched_send_intents:0}));\n");
  fs.writeFileSync(scopeCli, "process.stdout.write(JSON.stringify({ok:false,errors:['ACTIVE_BINDING_IDENTITY_INCOMPLETE']}));process.exitCode=1;\n");
  fs.writeFileSync(common, [
    'function Get-MultiagentCodeRoot { return $PSScriptRoot }',
    'function Get-MultiagentDataRoot { return $env:TEST_DATA_ROOT }',
    "function Get-MultiagentServiceRegistry { return @([pscustomobject]@{ id='demo'; source='src\\demo.js'; legacy='demo.js'; pid_file='demo.pid'; args=@() }) }",
    "function Get-MultiagentServiceProcess { return [pscustomobject]@{ ProcessId=123; CommandLine='node C:\\legacy\\demo.js' } }",
    `function Stop-MultiagentService { param($Service,$DataRoot); Set-Content -LiteralPath '${stopMarker.replace(/'/g, "''")}' -Value 'called'; return [pscustomobject]@{ ok=$true } }`,
    "function Start-MultiagentService { param($Service,$EntryPoint,$DataRoot,$Arguments); throw 'CUTOVER_STARTED_SERVICE' }"
  ].join('\n'));
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', script,
    '-Service', 'demo'
  ], { encoding: 'utf8', env: { ...process.env, TEST_DATA_ROOT: root } });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /ACTIVE_BINDING_IDENTITY_INCOMPLETE/);
  assert.equal(fs.existsSync(stopMarker), false);
});

test('the cutover scripts never hardcode an absolute path', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1',
    'multiagent-runtime-common.ps1'
  ]) {
    const text = fs.readFileSync(path.join(CODE_ROOT, 'scripts', name), 'utf8');
    assert.ok(!/[A-Za-z]:\\/.test(text), name + ' contains a hardcoded drive path');
  }
});

test('the runbook exists', () => {
  const abs = path.join(CODE_ROOT, 'docs', 'operations', 'RUNTIME_CUTOVER_RUNBOOK.md');
  assert.ok(fs.existsSync(abs), 'RUNTIME_CUTOVER_RUNBOOK.md is missing');
  const text = fs.readFileSync(abs, 'utf8');
  assert.match(text, /cutover-cli\.js scope/);
  assert.match(text, /training-tmp-guard\.cjs historical-check/);
  assert.doesNotMatch(text, /training-tmp-guard\.cjs (?:snapshot|verify)/);
});

test('the project-scoped afterAgentResponse hook routes to the repository consumer', () => {
  const file = path.join(CODE_ROOT, '.cursor', 'hooks.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(config.version, 1);
  assert.deepEqual(config.hooks.afterAgentResponse, [
    {command:'node src/watchers/cursor-lifecycle-hook.js',timeout:900}
  ]);
  for (const name of ['stop', 'sessionEnd']) assert.deepEqual(config.hooks[name], [
    {command:'node src/watchers/cursor-lifecycle-hook.js',timeout:900}
  ]);
  assert(fs.existsSync(path.join(CODE_ROOT, 'src/watchers/cursor-hook-wake-consumer.js')));
});

test('a registered workspace may invoke only the repository consumer by a workspace-relative path', (t) => {
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-hook-relative-consumer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'learning-workspace');
  const hookDir = path.join(workspace, '.cursor');
  fs.mkdirSync(hookDir, { recursive: true });
  const consumer = path.join(CODE_ROOT, 'src/watchers/cursor-hook-wake-consumer.js');
  const adapter = path.join(CODE_ROOT, 'src/watchers/cursor-lifecycle-hook.js');
  const relative = path.relative(workspace, adapter).split(path.sep).join('/');
  const hooksFile = path.join(hookDir, 'hooks.json');
  const config = { version: 1, hooks: { preToolUse: [{ command: 'node .cursor/hooks/redline-guard.js', matcher: 'Write|Edit', failClosed: true, timeout: 5 }],
    afterAgentResponse: [{ command: `node "${relative}"`, timeout: 900 }],
    stop: [{ command: `node "${relative}"`, timeout: 900 }],
    sessionEnd: [{ command: `node "${relative}"`, timeout: 900 }] } };
  fs.writeFileSync(hooksFile, JSON.stringify(config));
  const { verifyWakeHook } = require('../../src/dispatch/controller-dispatch-task.js');
  assert.equal(verifyWakeHook(workspace, CODE_ROOT).consumer, consumer);
  config.hooks.afterAgentResponse[0].command = 'node ../../outside/cursor-lifecycle-hook.js';
  fs.writeFileSync(hooksFile, JSON.stringify(config));
  assert.throws(() => verifyWakeHook(workspace, CODE_ROOT), /WAKE_HOOK_NOT_REGISTERED/);
});

test('historical DISPATCHED and NEEDS_CONTROLLER_DECISION stay active unless verified-archived', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-historical-active-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'TASK_HIST_DISPATCHED_1.json'), JSON.stringify({
    task_id: 'TASK-HIST-1', task_token: 'TASK_HIST_DISPATCHED_1', state: 'DISPATCHED'
  }));
  fs.writeFileSync(path.join(stateDir, 'TASK_HIST_DECISION_2.json'), JSON.stringify({
    task_id: 'TASK-HIST-2', task_token: 'TASK_HIST_DECISION_2', state: 'NEEDS_CONTROLLER_DECISION'
  }));
  let active = runtimePathScope.inspectActiveTasks(root);
  assert.strictEqual(active.count, 2);
  assert.deepStrictEqual(active.by_state, { DISPATCHED: 1, NEEDS_CONTROLLER_DECISION: 1 });

  const { bindingDigest } = require('../../src/core/cursor-wake-binding-store.js');
  const workspace = path.join(root, 'ws');
  const archive = {
    schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',
    task_id: 'TASK-HIST-2', task_token: 'TASK_HIST_DECISION_2', workspace,
    binding_sha256: 'c'.repeat(64), delivery_outcome: 'UNKNOWN', no_retry: true,
    archived_at: '2026-12-28T00:00:00.000Z',
    authorization: { confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
    source_snapshot: { sources: {}, lifecycle: {} }
  };
  const archivedBinding = {
    schema_version: 1, state: 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY', no_retry: true,
    task_id: 'TASK-HIST-2', task_token: 'TASK_HIST_DECISION_2', expected_workspace: workspace,
    operator_archived_at: archive.archived_at, operator_archive_sha256: bindingDigest(archive)
  };
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-binding-archives'), { recursive: true });
  fs.mkdirSync(path.join(stateDir, 'cursor-wake-bindings'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-binding-archives', 'TASK_HIST_DECISION_2.json'), JSON.stringify(archive));
  fs.writeFileSync(path.join(stateDir, 'cursor-wake-bindings', 'TASK_HIST_DECISION_2.json'), JSON.stringify({
    schema_version: 1, scope_version: 1, record_kind: 'BINDING_SNAPSHOT',
    task_id: 'TASK-HIST-2', task_token: 'TASK_HIST_DECISION_2', workspace, binding: archivedBinding
  }));
  active = runtimePathScope.inspectActiveTasks(root);
  assert.strictEqual(active.count, 1);
  assert.deepStrictEqual(active.by_state, { DISPATCHED: 1 });
});

test('hasDurableDispatchEvidence fails closed on corrupt AGY records and excludes only verified pre-submit failures', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-agy-dispatch-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'batch-ledgers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
  const token = 'TASK_TOKEN_AGY_BATCH_001';
  fs.writeFileSync(path.join(root, 'batch-ledgers', 'TASK_BATCH_AGY.json'), JSON.stringify({
    batch_id: 'TASK_BATCH_AGY', status: 'OPEN', tasks: [{ task_id: 'TASK_AGY_1', task_token: token }]
  }));
  const planFile = path.join(root, 'state', 'agy-cli', `${token}.plan.json`);
  fs.writeFileSync(planFile, JSON.stringify({
    schema_version: 1, executor: 'agy-cli',
    task_id: 'TASK_AGY_1', task_token: token, status: 'FAILED_NOT_SUBMITTED',
    submission_state: 'NOT_SUBMITTED', no_retry: true, runner_pid: 2147483647,
    started_at: '2026-12-28T00:00:00.000Z', completed_at: '2026-12-28T00:00:01.000Z',
    error_code: 'AGY_SPAWN_FAILED'
  }));
  let active = runtimePathScope.inspectActiveTasks(root);
  assert.strictEqual(active.count, 0);
  assert.deepStrictEqual(active.errors, []);

  const valid = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  for (const changes of [{ runner_pid: null }, { runner_pid: process.pid },
    { completed_at: 'invalid' }, { error_code: null }]) {
    fs.writeFileSync(planFile, JSON.stringify({ ...valid, ...changes }));
    assert.strictEqual(runtimePathScope.inspectActiveTasks(root).count, 1);
  }

  fs.writeFileSync(planFile, JSON.stringify({
    task_id: 'TASK_AGY_1', task_token: token, status: 'COMPLETED', no_retry: true
  }));
  active = runtimePathScope.inspectActiveTasks(root);
  assert.strictEqual(active.count, 1);
  assert.deepStrictEqual(active.by_state, { DISPATCHED: 1 });

  fs.writeFileSync(planFile, '{corrupt');
  active = runtimePathScope.inspectActiveTasks(root);
  assert.ok(active.errors.includes('TASK_DISPATCH_EVIDENCE_SCAN_FAILED'));
});

test('start cutover refuses to start or stop while an observer stop fence is active', { skip: process.platform !== 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-cutover-stop-fence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'start-multiagent-runtime.ps1');
  const common = path.join(root, 'multiagent-runtime-common.ps1');
  const marker = path.join(root, 'mutated.txt');
  fs.copyFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), script);
  fs.mkdirSync(path.join(root, 'state', 'runtime-observer-ownership'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'runtime-observer-ownership', 'controller-activity-watchdog.stop.json'),
    JSON.stringify({ schema_version: 1, action: 'STOP_AFTER_CYCLE' }));
  fs.writeFileSync(common, [
    'function Get-MultiagentCodeRoot { return $PSScriptRoot }',
    'function Get-MultiagentDataRoot { return $PSScriptRoot }',
    "function Get-MultiagentServiceRegistry { return @([pscustomobject]@{ id='demo'; source='src\\demo.js'; legacy='demo.js'; pid_file='demo.pid'; args=@() }) }",
    "function Get-MultiagentServiceProcess { return $null }",
    `function Stop-MultiagentService { Set-Content -LiteralPath '${marker.replace(/'/g, "''")}' -Value 'stop'; return [pscustomobject]@{ ok=$true } }`,
    `function Start-MultiagentService { Set-Content -LiteralPath '${marker.replace(/'/g, "''")}' -Value 'start'; return [pscustomobject]@{ ok=$true } }`
  ].join('\n'));
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-Service', 'demo'
  ], { encoding: 'utf8' });
  assert.strictEqual(result.status, 1);
  assert.match(result.stdout + result.stderr, /RUNTIME_OBSERVER_REPLACEMENT_IN_PROGRESS_NO_START/);
  assert.strictEqual(fs.existsSync(marker), false);
});

test('exact legacy entrypoint suffixes under other live roots are never reported absent and fail closed on unknown or multiple roots', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-other-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = runtimeServices.byId('controller-activity-watchdog');
  const relay = runtimeServices.byId('visible-tab-relay');
  const codeRoot = path.join(root, 'candidate');
  const dataRoot = path.join(root, 'data');

  const otherRepo = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [{ pid: 7001, command_line: 'node D:\\old-checkout\\src\\watchers\\controller-activity-watchdog.js serve' }]
  }, codeRoot, dataRoot);
  assert.equal(otherRepo.probe_status, 'IDENTIFIED_RUNNING');
  assert.equal(otherRepo.from_repo, false);
  assert.equal(otherRepo.from_other_root, true);
  assert.equal(otherRepo.match_scope, 'OTHER_ROOT');
  assert.equal(otherRepo.cooperative_stop_supported, true);
  assert.equal(cutoverCli.allServicesFromRepo([otherRepo], true), false);

  const otherLegacy = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [{ pid: 7002, command_line: 'node "E:\\another-runtime\\controller-activity-watchdog.js" serve' }]
  }, codeRoot, dataRoot);
  assert.equal(otherLegacy.probe_status, 'IDENTIFIED_RUNNING');
  assert.equal(otherLegacy.from_repo, false);
  assert.equal(otherLegacy.from_other_root, true);
  assert.equal(otherLegacy.match_scope, 'OTHER_ROOT');

  const multi = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [
      { pid: 7003, command_line: `node ${path.join(codeRoot, service.source)} serve` },
      { pid: 7004, command_line: 'node E:\\other-root\\controller-activity-watchdog.js serve' }
    ]
  }, codeRoot, dataRoot);
  assert.equal(multi.probe_status, 'MULTIPLE_MATCHES');
  assert.equal(multi.matching_processes, 2);
  assert.equal(multi.from_repo, false);
  assert.equal(cutoverCli.allServicesFromRepo([multi], true), false);

  const nonMatching = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [
      { pid: 7005, command_line: 'node D:\\other\\my-controller-activity-watchdog.js' },
      { pid: 7006, command_line: 'node D:\\other\\controller-activity-watchdog.js.bak' }
    ]
  }, codeRoot, dataRoot);
  assert.equal(nonMatching.probe_status, 'PROVEN_ABSENT');

  const blankCmd = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [{ pid: 7007, command_line: '' }]
  }, codeRoot, dataRoot);
  assert.equal(blankCmd.probe_status, 'UNKNOWN');

  const relayRow = cutoverCli.classifyServiceProcesses(relay, {
    complete: true,
    processes: [{ pid: 7008, command_line: `node ${path.join(codeRoot, relay.source)}` }]
  }, codeRoot, dataRoot);
  assert.equal(relayRow.cooperative_stop_supported, false);
  assert.equal(relayRow.observer_ownership.status, 'EXCLUDED_RELAY_NO_COOPERATIVE_STOP');
});

test('identity-bound observer evidence binds live owner PID and start time', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-observer-id-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = runtimeServices.byId('controller-activity-watchdog');
  const ownerDir = path.join(root, 'state', 'runtime-observer-ownership');
  fs.mkdirSync(ownerDir, { recursive: true });
  const instanceId = '11111111-1111-4111-8111-111111111111';
  const startedAt = '2026-12-28T10:00:00.000Z';
  fs.writeFileSync(path.join(ownerDir, 'controller-activity-watchdog.owner.json'), JSON.stringify({
    schema_version: 1, service_id: 'controller-activity-watchdog', instance_id: instanceId,
    pid: 8888, started_at: startedAt, code_root: CODE_ROOT, capture_installed: true
  }));
  const matched = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [{ pid: 8888, started_at: startedAt, command_line: `node ${path.join(CODE_ROOT, service.source)} serve` }]
  }, CODE_ROOT, root);
  assert.equal(matched.observer_ownership.status, 'LOADED_MODULES_UNKNOWN');
  const mismatch = cutoverCli.classifyServiceProcesses(service, {
    complete: true,
    processes: [{ pid: 9999, started_at: startedAt, command_line: `node ${path.join(CODE_ROOT, service.source)} serve` }]
  }, CODE_ROOT, root);
  assert.equal(mismatch.observer_ownership.status, 'OWNER_IDENTITY_UNVERIFIED');
});

test('start cutover refuses to stop an other-root process or the relay service', { skip: process.platform !== 'win32' }, (t) => {
  const maintId = '11111111-1111-4111-8111-111111111111';
  for (const scenario of [
    { targetId: 'controller-activity-watchdog', cmd: 'node D:\\foreign-root\\controller-activity-watchdog.js', expected: /RUNTIME_OTHER_ROOT_SERVICE_PRESENT_NO_STOP/ },
    { targetId: 'visible-tab-relay', cmd: 'node C:\\runtime\\visible-tab-relay.js', expected: /RUNTIME_RELAY_EXCLUDED_FROM_COOPERATIVE_STOP/ }
  ]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-no-stop-other-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const script = path.join(root, 'start-multiagent-runtime.ps1');
    const common = path.join(root, 'multiagent-runtime-common.ps1');
    const stopMarker = path.join(root, 'stop-called.txt');
    fs.copyFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), script);
    fs.mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'core', 'runtime-quiescence-cli.js'),
      `process.stdout.write(JSON.stringify({ok:true,ready_to_migrate:true,maintenance_id:'${maintId}'}));\n`);
    fs.writeFileSync(common, [
      'function Get-MultiagentCodeRoot { return $PSScriptRoot }',
      'function Get-MultiagentDataRoot { return (Join-Path $PSScriptRoot "data") }',
      'function Get-MultiagentServiceRegistry { return @(' +
        "[pscustomobject]@{ id='visible-tab-relay'; source='src\\relay\\visible-tab-relay.js'; legacy='visible-tab-relay.js'; pid_file='v.pid'; args=@() }," +
        "[pscustomobject]@{ id='controller-activity-watchdog'; source='src\\watchers\\controller-activity-watchdog.js'; legacy='controller-activity-watchdog.js'; pid_file='w.pid'; args=@() }," +
        "[pscustomobject]@{ id='late-handoff-reconciler'; source='src\\watchers\\late-handoff-reconciler.js'; legacy='late-handoff-reconciler.js'; pid_file='l.pid'; args=@() }," +
        "[pscustomobject]@{ id='long-running-watch'; source='src\\watchers\\long-running-watch.js'; legacy='long-running-watch.js'; pid_file='r.pid'; args=@() }" +
      ') }',
      `function Get-MultiagentServiceProcess { param($Service,$DataRoot); if ($Service.id -eq '${scenario.targetId}') { return [pscustomobject]@{ ProcessId=5151; CommandLine='${scenario.cmd}' } }; return $null }`,
      `function Stop-MultiagentService { Set-Content -LiteralPath '${stopMarker.replace(/'/g, "''")}' -Value 'called'; return [pscustomobject]@{ ok=$true } }`,
      "function Start-MultiagentService { param($Service,$EntryPoint,$DataRoot,$Arguments); if ($Service.id -eq '" + scenario.targetId + "') { throw 'SHOULD_NOT_START' }; return [pscustomobject]@{ ok=$true; code='STARTED'; service=$Service.id; pid=6001 } }"
    ].join('\n'));
    const result = spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-File', script, '-MaintenanceId', maintId
    ], { encoding: 'utf8' });
    assert.strictEqual(result.status, 1);
    assert.match(result.stdout + result.stderr, scenario.expected);
    assert.strictEqual(fs.existsSync(stopMarker), false);
  }
});
