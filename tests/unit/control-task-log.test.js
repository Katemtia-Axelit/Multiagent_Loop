'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { activityLabel, readControlTaskLogs } = require('../../src/viz/gui/control-task-log.js');

const NOW = Date.parse('2026-12-25T08:00:00.000Z');

function writeJson(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('task log groups independent task flow, events and safe minute summaries from synthetic records', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-task-log-'));
  try {
    const issue = { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' };
    const queue = { state: 'OBSERVED', items: [
      { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', run_id: 'RUN-A', project: 'Multiagent_Loop',
        worker_id: 'W1', queue_bucket: 'WAITING', status: 'SUBMITTED', source: 'dispatches/a.json',
        source_at: '2026-12-25T07:59:00.000Z', freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE', issue_ref: issue }
    ] };
    const runSummaries = { projects: [
      { project: 'Multiagent_Loop', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A', run_id: 'RUN-A',
        phase: 'BUILD_SUBMITTED', latest_action: 'TRACE_ACTIVITY_OBSERVED', observed_at: '2026-12-25T07:59:30.000Z',
        freshness: 'FRESH', agents: { dot: 'UNKNOWN', codex: 'UNKNOWN', worker: 'GENERATING' },
        timing: { handoff_observations: [{ phase: 'PlanReady', elapsed_ms: 42000,
          source: 'WAKE_CLAIM', at: '2026-12-25T07:58:30.000Z' }] } }
    ] };
    const events = { state: 'OBSERVED', items: [
      { at: '2026-12-25T07:59:40.000Z', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A',
        run_id: 'RUN-A', phase: 'BuildComplete', status: 'ERROR', error_code: 'CONNECTION_FAILED',
        source: 'minute-trace', event_type: 'NETWORK_ERROR', sample_interval_ms: 60000,
        freshness: 'FRESH', evidence_kind: 'SAVED_HISTORY' }
    ] };
    const traceDir = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(path.join(traceDir, 'TASK_TOKEN_A.2026-12-25.jsonl'), [
      JSON.stringify({ sampled_at: '2026-12-25T07:58:10.000Z', task_id: 'DOT-INFRA-A',
        task_token: 'TASK_TOKEN_A', phase: 'PlanReady', sample_interval_ms: 60000,
        active_activity_observed: true, delta_bytes: 128, native_interaction_status: 'GENERATING',
        private_text: 'must never be exposed' }),
      JSON.stringify({ sampled_at: '2026-12-25T07:58:55.000Z', task_id: 'DOT-INFRA-A',
        task_token: 'TASK_TOKEN_A', phase: 'PlanReady', sample_interval_ms: 60000,
        native_interaction_status: 'WAITING_FOR_ANSWER', question_body: 'secret question' }),
      JSON.stringify({ sampled_at: '2026-12-25T07:59:40.000Z', task_id: 'DOT-INFRA-A',
        task_token: 'TASK_TOKEN_A', phase: 'BuildComplete', sample_interval_ms: 60000,
        native_interaction_status: 'NETWORK_FAILURE_VISIBLE', reason_code: 'CONNECTION_FAILED' })
    ].join('\n'));

    const result = readControlTaskLogs({ dataRoot: root, now: NOW, queue, runSummaries, events });
    assert.equal(result.state, 'OBSERVED');
    assert.equal(result.count, 1);
    const task = result.tasks[0];
    assert.equal(task.task_id, 'DOT-INFRA-A');
    assert.equal(task.task_token, 'TASK_TOKEN_A');
    assert.equal(task.run_id, 'RUN-A');
    assert.deepEqual(task.issue_ref, issue);
    assert.deepEqual(task.flow.map((s) => s.stage), ['HANDOFF_PlanReady', 'WAITING',
      'BUILD_SUBMITTED', 'BuildComplete']);
    assert.equal(task.events.length, 1);
    assert.equal(task.minute_summaries.length, 2);
    assert.equal(task.minute_summaries[0].minute, '2026-12-25T07:59:00.000Z');
    assert.equal(task.minute_summaries[0].activity_label, 'NETWORK_FAILURE_VISIBLE');
    assert.equal(task.minute_summaries[1].minute, '2026-12-25T07:58:00.000Z');
    assert.equal(task.minute_summaries[1].activity_label, 'WAITING_FOR_ANSWER');
    assert.equal(activityLabel({ native_interaction_status: 'UNKNOWN', active_activity_observed: true,
      delta_bytes: 5 }), 'TRACE_ACTIVITY_OBSERVED');
    assert.equal(activityLabel({ native_interaction_status: 'UNKNOWN' }), 'UNKNOWN');
    assert.doesNotMatch(JSON.stringify(result), /must never be exposed|secret question|private_text|question_body/);
    assert.equal(result.tasks.every((t) => t.minute_summaries.every((m) =>
      ['GENERATING', 'WAITING_FOR_ANSWER', 'NETWORK_FAILURE_VISIBLE',
        'AGENT_STOPPED_RETRYING', 'TRACE_ACTIVITY_OBSERVED', 'UNKNOWN'].includes(m.activity_label))), true);
    assert.equal(result.tasks.every((t) => t.minute_summaries.every((m) => m.source === 'minute-trace')), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('task log returns UNKNOWN on empty or stale evidence and never claims continuous duration', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-task-log-empty-'));
  try {
    const empty = readControlTaskLogs({ dataRoot: root, now: NOW });
    assert.equal(empty.state, 'UNKNOWN');
    assert.equal(empty.reason, 'NO_TASK_SCOPED_RECORDS');
    assert.match(empty.basis, /NOT_CONTINUOUS_DURATION/);
    const traceDir = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(path.join(traceDir, 'STALE_TOKEN.2026-12-24.jsonl'), JSON.stringify({
      sampled_at: '2026-12-24T07:00:00.000Z', task_token: 'STALE_TOKEN', task_id: 'DOT-STALE',
      native_interaction_status: 'GENERATING', sampled_body: 'private stale text'
    }) + '\n');
    const stale = readControlTaskLogs({ dataRoot: root, now: NOW,
      queue: { items: [{ task_token: 'STALE_TOKEN', task_id: 'DOT-STALE',
        source_at: '2026-12-24T07:00:00.000Z', source: 'dispatches/stale.json' }] } });
    assert.equal(stale.state, 'OBSERVED');
    assert.equal(stale.tasks[0].freshness, 'STALE');
    assert.equal(stale.tasks[0].minute_summaries[0].freshness, 'STALE');
    assert.equal(stale.tasks[0].minute_summaries[0].evidence_kind, 'SAVED_HISTORY');
    assert.doesNotMatch(JSON.stringify(stale), /private stale text/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('task log keeps two tasks strictly isolated by exact task/run identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-task-log-isolate-'));
  try {
    const queue = { state: 'OBSERVED', items: [
      { task_token: 'TASK_TOKEN_A', task_id: 'DOT-INFRA-A', run_id: 'RUN-A', project: 'Multiagent_Loop',
        source: 'dispatches/a.json', source_at: '2026-12-25T07:59:00.000Z',
        freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE' },
      { task_token: 'TASK_TOKEN_B', task_id: 'DOT-INFRA-B', run_id: 'RUN-B', project: 'Learning tool',
        source: 'dispatches/b.json', source_at: '2026-12-25T07:50:00.000Z',
        freshness: 'STALE', evidence_kind: 'SAVED_HISTORY' }
    ] };
    const events = { state: 'OBSERVED', items: [
      { at: '2026-12-25T07:59:40.000Z', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A',
        run_id: 'RUN-A', phase: 'BuildComplete', status: 'ACTIVE', source: 'event-log',
        event_type: 'TASK_CONTROLLER_READY' },
      { at: '2026-12-25T07:50:10.000Z', task_id: 'DOT-INFRA-B', task_token: 'TASK_TOKEN_B',
        run_id: 'RUN-B', phase: 'PlanReady', status: 'COMPLETED', source: 'event-log',
        event_type: 'TASK_RECEIPT' }
    ] };
    const traceDir = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
    fs.mkdirSync(traceDir, { recursive: true });
    fs.writeFileSync(path.join(traceDir, 'TASK_TOKEN_A.2026-12-25.jsonl'), JSON.stringify({
      sampled_at: '2026-12-25T07:59:10.000Z', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A',
      sample_interval_ms: 60000, native_interaction_status: 'GENERATING'
    }) + '\n');
    fs.writeFileSync(path.join(traceDir, 'TASK_TOKEN_B.2026-12-24.jsonl'), JSON.stringify({
      sampled_at: '2026-12-24T07:50:10.000Z', task_id: 'DOT-INFRA-B', task_token: 'TASK_TOKEN_B',
      sample_interval_ms: 60000, native_interaction_status: 'WAITING_FOR_ANSWER'
    }) + '\n');
    const result = readControlTaskLogs({ dataRoot: root, now: NOW, queue, events });
    assert.equal(result.count, 2);
    const a = result.tasks.find((t) => t.task_token === 'TASK_TOKEN_A');
    const b = result.tasks.find((t) => t.task_token === 'TASK_TOKEN_B');
    assert.equal(a.events.length, 1);
    assert.equal(a.events[0].run_id, 'RUN-A');
    assert.equal(a.minute_summaries.length, 1);
    assert.equal(a.minute_summaries[0].activity_label, 'GENERATING');
    assert.equal(a.minute_summaries[0].freshness, 'FRESH');
    assert.equal(b.events.length, 1);
    assert.equal(b.events[0].run_id, 'RUN-B');
    assert.equal(b.minute_summaries.length, 1);
    assert.equal(b.minute_summaries[0].freshness, 'STALE');
    assert.equal(b.minute_summaries[0].evidence_kind, 'SAVED_HISTORY');
    assert.equal(a.events.every((e) => e.task_token !== 'TASK_TOKEN_B'), true);
    assert.equal(b.events.every((e) => e.task_token !== 'TASK_TOKEN_A'), true);
    assert.equal(result.basis, 'STRUCTURED_METADATA_AND_MINUTE_SAMPLES_NOT_CONTINUOUS_DURATION');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
