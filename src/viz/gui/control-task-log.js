'use strict';

// Read-only task-scoped log projection for the MAL desktop console.
// Groups existing bounded projections by task identity and adds per-minute
// last-trace summaries with safe activity labels only. It never reads prompt,
// draft, response or free-form trace bodies, never writes, and never converts
// sampled evidence into continuous execution time.

const fs = require('node:fs');
const path = require('node:path');

const FRESH_MS = 120000;
const MAX_TASK_FILES = 120;
const MAX_TRACE_BYTES = 512 * 1024;
const MAX_TRACE_ROWS_PER_FILE = 12;
const MAX_MINUTES_PER_TASK = 60;

const TOKEN = /^[A-Z0-9][A-Z0-9_-]{2,127}$/;
const TASK_ID = /^[A-Z0-9][A-Z0-9_.-]{2,128}$/;
const RUN_ID = /^[A-Za-z0-9_.:-]{1,96}$/;
const ROUTE_RECEIVER = /^(?:dot|sub_controller|main_controller|codex)$/;
const ROUTE_ACTOR = /^[A-Za-z0-9_.-]{1,96}$/;
const MINUTE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):/;
const ACTIVITY_LABELS = new Set([
  'GENERATING', 'WAITING_FOR_ANSWER', 'NETWORK_FAILURE_VISIBLE',
  'AGENT_STOPPED_RETRYING', 'TRACE_ACTIVITY_OBSERVED', 'UNKNOWN'
]);
const TERMINAL_HINT = /FAIL|ERROR|STALL|TIMEOUT|TERMINAL|DONE|CLOSE|REJECT/i;

function safeToken(value) {
  return typeof value === 'string' && TOKEN.test(value) ? value : null;
}

function safeTaskId(value) {
  return typeof value === 'string' && TASK_ID.test(value) ? value : null;
}

function safeRunId(value) {
  return typeof value === 'string' && RUN_ID.test(value) ? value : null;
}

function iso(value) {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function ms(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function freshness(at, now) {
  const t = ms(at);
  if (!Number.isFinite(t) || t > now) return 'UNKNOWN';
  return now - t <= FRESH_MS ? 'FRESH' : 'STALE';
}

function evidenceKind(fresh, terminal) {
  if (fresh === 'FRESH' && !terminal) return 'LIVE_EVIDENCE';
  if (fresh === 'STALE' || terminal) return 'SAVED_HISTORY';
  return 'UNKNOWN';
}

function activityLabel(row) {
  const status = typeof row.native_interaction_status === 'string' ? row.native_interaction_status : '';
  if (ACTIVITY_LABELS.has(status) && status !== 'UNKNOWN') return status;
  if (row.active_activity_observed === true || Number.isFinite(row.delta_bytes) && row.delta_bytes > 0)
    return 'TRACE_ACTIVITY_OBSERVED';
  return 'UNKNOWN';
}

function traceRows(file) {
  let fd;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_TRACE_BYTES) return [];
    const length = Math.min(stat.size, MAX_TRACE_BYTES);
    const buffer = Buffer.alloc(length);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buffer, 0, length, stat.size - length);
    return buffer.toString('utf8').split(/\r?\n/).slice(length < stat.size ? 1 : 0)
      .flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } })
      .slice(-MAX_TRACE_ROWS_PER_FILE);
  } catch { return []; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

function recentTraceFiles(directory) {
  let names;
  try { names = fs.readdirSync(directory); } catch { return []; }
  return names.map((name) => {
    if (!name.endsWith('.jsonl')) return null;
    try {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      return stat.isFile() && !stat.isSymbolicLink() ? { file, name } : null;
    } catch { return null; }
  }).filter(Boolean).slice(0, MAX_TASK_FILES);
}

function routeFields(row) {
  const registered = row.registered_target && typeof row.registered_target === 'object'
    ? row.registered_target : null;
  const acting = typeof row.acting_controller_id === 'string' && ROUTE_ACTOR.test(row.acting_controller_id)
    ? row.acting_controller_id : null;
  const receiver = typeof row.review_receiver === 'string' && ROUTE_RECEIVER.test(row.review_receiver)
    ? row.review_receiver : null;
  return {
    registered_target: registered && /^[A-Za-z0-9_.:/-]{1,96}$/.test(registered.codex_thread_id || '') &&
      safeToken(registered.task_token) ? {
        codex_thread_id: registered.codex_thread_id,
        task_token: registered.task_token,
        task_id: safeTaskId(registered.task_id),
        project_id: typeof registered.project_id === 'string' && /^[A-Za-z0-9_.-]{1,63}$/.test(registered.project_id)
          ? registered.project_id : null
      } : null,
    registered_controller_id: typeof row.registered_controller_id === 'string' &&
      ROUTE_ACTOR.test(row.registered_controller_id) ? row.registered_controller_id : null,
    acting_controller_id: acting,
    review_receiver: receiver,
    route_source: typeof row.route_source === 'string' && /^[A-Z_]{1,48}$/.test(row.route_source)
      ? row.route_source : null
  };
}

/**
 * Build one task's independent flow, events and per-minute last-trace summaries.
 * `options` is synthetic-friendly: dataRoot, now, queue, runSummaries, events.
 */
function readControlTaskLogs(options = {}) {
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('CONTROL_TASK_LOG_DATA_ROOT_REQUIRED');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const queueItems = Array.isArray(options.queue?.items) ? options.queue.items : [];
  const runProjects = Array.isArray(options.runSummaries?.projects) ? options.runSummaries.projects : [];
  const eventItems = Array.isArray(options.events?.items) ? options.events.items : [];

  const byKey = new Map();
  const keyFor = (row) => {
    const token = safeToken(row?.task_token);
    const taskId = safeTaskId(row?.task_id);
    return token ? 'T:' + token : taskId ? 'I:' + taskId : null;
  };
  const ensure = (row) => {
    const key = keyFor(row);
    if (!key) return null;
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        task_id: safeTaskId(row.task_id),
        task_token: safeToken(row.task_token),
        run_id: safeRunId(row.run_id),
        project: typeof row.project === 'string' && /^[A-Za-z0-9_.:/ -]{1,96}$/.test(row.project)
          ? row.project : null,
        worker_id: typeof row.worker_id === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(row.worker_id)
          ? row.worker_id : null,
        issue_ref: null,
        flow: [],
        events: [],
        minute_summaries: [],
        observed_at: null,
        freshness: 'UNKNOWN',
        evidence_kind: 'UNKNOWN',
        ...routeFields(row)
      };
      byKey.set(key, entry);
    }
    for (const field of ['task_id', 'task_token', 'run_id', 'project', 'worker_id']) {
      if (!entry[field] && row[field]) entry[field] = row[field];
    }
    for (const [field, value] of Object.entries(routeFields(row))) {
      if (!entry[field] && value) entry[field] = value;
    }
    if (!entry.issue_ref && row.issue_ref?.url && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+$/.test(row.issue_ref.url))
      entry.issue_ref = { url: row.issue_ref.url };
    const at = iso(row.source_at || row.observed_at || row.at);
    if (at && (!entry.observed_at || Date.parse(at) > Date.parse(entry.observed_at))) entry.observed_at = at;
    return entry;
  };

  const addFlow = (entry, stage, at, source, status) => {
    if (!stage) return;
    const stamp = iso(at);
    entry.flow.push({ stage, status: status || 'UNKNOWN', at: stamp, source: source || 'UNKNOWN',
      freshness: freshness(stamp, now) });
  };

  for (const item of queueItems) {
    const entry = ensure(item);
    if (!entry) continue;
    addFlow(entry, item.queue_bucket || 'UNKNOWN', item.source_at, item.source || 'queue', item.status);
    if (item.latest_event_ref?.status)
      addFlow(entry, item.latest_event_ref.status, item.latest_event_ref.at, item.latest_event_ref.reference, 'UNKNOWN');
  }
  for (const run of runProjects) {
    const entry = ensure(run);
    if (!entry) continue;
    addFlow(entry, run.phase || 'UNKNOWN', run.observed_at, 'run-summary', run.latest_action);
    if (Array.isArray(run.timing?.handoff_observations)) {
      for (const handoff of run.timing.handoff_observations)
        addFlow(entry, 'HANDOFF_' + (handoff.phase || 'UNKNOWN'), handoff.at, 'WAKE_CLAIM', 'UNKNOWN');
    }
  }
  for (const item of eventItems) {
    const entry = ensure(item);
    if (!entry) continue;
    entry.events.push(item);
    if (item.event_type || item.phase)
      addFlow(entry, item.phase || item.event_type, item.at, item.source || 'event', item.status);
  }

  const minutesByKey = new Map();
  for (const { file } of recentTraceFiles(path.join(dataRoot, 'state', 'controller-watchdog', 'trace-samples'))) {
    for (const row of traceRows(file)) {
      const entry = ensure(row);
      if (!entry) continue;
      const at = iso(row.sampled_at);
      if (!at) continue;
      const match = MINUTE.exec(at);
      const minute = match ? match[1] + ':00.000Z' : at;
      const key = keyFor(row);
      if (!key || !minutesByKey.has(key)) minutesByKey.set(key, new Map());
      const bucket = minutesByKey.get(key);
      const previous = bucket.get(minute);
      const interval = Number.isSafeInteger(row.sample_interval_ms) && row.sample_interval_ms > 0
        ? row.sample_interval_ms : null;
      const candidate = {
        minute,
        activity_label: activityLabel(row),
        last_sample_at: at,
        sample_interval_ms: interval,
        phase: typeof row.phase === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(row.phase) ? row.phase : 'UNKNOWN',
        source: 'minute-trace',
        reason_code: typeof row.reason_code === 'string' && /^[A-Z0-9_.-]{1,64}$/.test(row.reason_code)
          ? row.reason_code : null,
        freshness: freshness(at, now),
        evidence_kind: evidenceKind(freshness(at, now), false)
      };
      if (!previous || Date.parse(at) >= Date.parse(previous.last_sample_at)) bucket.set(minute, candidate);
    }
  }

  const tasks = [];
  for (const [key, entry] of byKey) {
    entry.flow.sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0));
    entry.events.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
    entry.minute_summaries = [...(minutesByKey.get(key)?.values() || [])]
      .sort((a, b) => Date.parse(b.minute) - Date.parse(a.minute))
      .slice(0, MAX_MINUTES_PER_TASK);
    entry.freshness = freshness(entry.observed_at, now);
    entry.evidence_kind = evidenceKind(entry.freshness, entry.flow.some((s) => TERMINAL_HINT.test(
      String(s.stage || '') + ' ' + String(s.status || '')
    )));
    if (entry.task_id || entry.task_token) tasks.push(entry);
  }
  tasks.sort((a, b) => (Date.parse(b.observed_at || '') || 0) - (Date.parse(a.observed_at || '') || 0));
  return { state: tasks.length ? 'OBSERVED' : 'UNKNOWN',
    reason: tasks.length ? null : 'NO_TASK_SCOPED_RECORDS',
    observed_at: new Date(now).toISOString(),
    basis: 'STRUCTURED_METADATA_AND_MINUTE_SAMPLES_NOT_CONTINUOUS_DURATION',
    count: tasks.length, tasks };
}

module.exports = { FRESH_MS, MAX_MINUTES_PER_TASK, activityLabel, readControlTaskLogs };
