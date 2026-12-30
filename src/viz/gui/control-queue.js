'use strict';

// Read-only, bounded queue-row projection for the existing local control panel.
// It reads whitelisted metadata from existing DATA_ROOT records only; it never
// writes, starts a probe/service, infers a NextRun from unrelated timestamps,
// or exposes prompts, drafts, responses, commands, paths or credentials.
//
// Conservative bucket mapping (unmapped state => UNKNOWN, never guessed):
//   RUNNING  - fresh non-terminal activity/execution evidence
//   QUEUED   - RESERVED lease or registered not-yet-submitted record
//   WAITING  - waiting-for-answer / waiting-for-receipt state evidence
//   RECOVERY - network failure / retry / recovery evidence
//   MANUAL   - explicit manual-handling evidence
//   TERMINAL - terminal state evidence
//   UNKNOWN  - missing, stale, unreadable or unmapped evidence

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DISPATCH_STATE_CONTRACT_ID, classifyDispatchState } = require('../../core/wake-continuation-contract.js');

const MAX_ROWS = 60;
const MAX_FILES_PER_SOURCE = 120;
const MAX_JSON_BYTES = 256 * 1024;
const FRESH_MS = 120000; // aligned with control-run-summary.js
const NEXT_RUN_KEYS = ['next_run_at', 'next_trigger_at', 'scheduled_at', 'next_run'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROUTE_RECEIVER = /^(?:dot|sub_controller|main_controller|codex)$/;

const CODE = /^[A-Za-z0-9_.:/-]{1,128}$/;
const TOKEN = /^[A-Z0-9][A-Z0-9_-]{2,127}$/;
const TASK_ID = /^[A-Z0-9][A-Z0-9_.-]{2,128}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ISSUE_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)(?:#[A-Za-z0-9-]+)?$/;

const BUCKETS = new Set(['RUNNING', 'QUEUED', 'WAITING', 'RECOVERY', 'MANUAL', 'TERMINAL', 'UNKNOWN']);
const RUNNING_STATES = new Set(['ACTIVE', 'GENERATING', 'EXECUTING', 'RUNNING', 'TRACE_GROWTH_OBSERVED']);
const QUEUED_STATES = new Set(['RESERVED', 'QUEUED', 'PENDING', 'READY', 'REGISTERED']);
const WAITING_STATES = new Set(['WAITING_FOR_ANSWER', 'WAITING', 'AWAITING_RECEIPT', 'BINDING_PENDING',
  'CONTROLLER_READY', 'ARMED', 'DISPATCHED', 'SUBMITTED', 'HANDOFF_FOUND']);
const RECOVERY_STATES = new Set(['NETWORK_FAILURE_VISIBLE', 'AGENT_STOPPED_RETRYING', 'RECOVERY', 'RETRYING']);
const MANUAL_STATES = new Set(['MANUAL', 'MANUAL_REQUIRED', 'HUMAN_REQUIRED']);
const TERMINAL_STATES = new Set(['COMPLETED', 'CLOSED', 'DONE', 'FAILED', 'TERMINAL', 'CANCELLED', 'EXPIRED',
  'ACCEPTED', 'REJECTED', 'RESOLVED']);

function safeCode(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return CODE.test(v) ? v.slice(0, 96) : null;
}

function safeLabel(value) {
  if (typeof value !== 'string') return null;
  const v = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!v || v.length > 120) return null;
  return /^[A-Za-z0-9_.:/ -]+$/.test(v) ? v : null;
}

function safeToken(value) {
  return typeof value === 'string' && TOKEN.test(value) ? value : null;
}

function safeTaskId(value) {
  return typeof value === 'string' && TASK_ID.test(value) ? value : null;
}

function ms(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function iso(value) {
  const t = ms(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function freshness(at, now) {
  const t = ms(at);
  if (!Number.isFinite(t) || t > now) return 'UNKNOWN';
  return now - t <= FRESH_MS ? 'FRESH' : 'STALE';
}

function evidenceKind(fresh, bucket) {
  if (fresh === 'FRESH' && bucket !== 'TERMINAL' && bucket !== 'UNKNOWN') return 'LIVE_EVIDENCE';
  if (fresh === 'STALE' || bucket === 'TERMINAL') return 'SAVED_HISTORY';
  return 'UNKNOWN';
}

function issueRef(value) {
  if (typeof value !== 'string') return null;
  const match = ISSUE_URL.exec(value.trim());
  if (match && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(match[1])) {
    return { url: `https://github.com/${match[1]}/issues/${match[2]}` };
  }
  return null;
}

function issueRefFromStructured(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.url === 'string') {
    const url = issueRef(value.url);
    if (url) return url;
  }
  const repo = typeof value.target_repo === 'string' ? value.target_repo
    : typeof value.repo === 'string' ? value.repo : null;
  const num = value.target_issue ?? value.issue_number ?? value.issue;
  if (repo && REPO.test(repo) && Number.isInteger(num) && num > 0) {
    return { url: `https://github.com/${repo}/issues/${num}` };
  }
  return null;
}

function bucketFor(status, state, leaseState) {
  // Lifecycle state takes precedence over transport status and lease state.
  // A submitted or controller-ready task is not evidence of a running Worker.
  const candidates = [state, status, leaseState].filter(Boolean).map(String);
  for (const c of candidates) {
    for (const [set, bucket] of [[MANUAL_STATES, 'MANUAL'], [RECOVERY_STATES, 'RECOVERY'],
      [WAITING_STATES, 'WAITING'], [TERMINAL_STATES, 'TERMINAL'],
      [RUNNING_STATES, 'RUNNING'], [QUEUED_STATES, 'QUEUED']]) {
      if (set.has(c)) return bucket;
    }
    if (/FAIL|ERROR|STALL|TIMEOUT|RETRY|RECOVER/.test(c)) return 'RECOVERY';
    if (/WAIT|ANSWER|BINDING/.test(c)) return 'WAITING';
    if (/MANUAL|HUMAN/.test(c)) return 'MANUAL';
    if (/TERMINAL|DONE|CLOSE|COMPLETE|ACCEPT|REJECT/.test(c)) return 'TERMINAL';
    if (/DISPATCH|SUBMIT|READY|ARMED/.test(c)) return 'WAITING';
    if (/RUN|ACTIVE|GENERATING|EXECUTING/.test(c)) return 'RUNNING';
    if (/QUEUE|PENDING|RESERVE/.test(c)) return 'QUEUED';
  }
  return 'UNKNOWN';
}

function readNextRun(record, now, source) {
  if (!record || typeof record !== 'object') {
    return { state: 'UNKNOWN', at: null, source: null, reason: 'NO_RECORD' };
  }
  let candidate = null;
  for (const key of NEXT_RUN_KEYS) {
    if (Object.hasOwn(record, key) && record[key] !== null && record[key] !== undefined) {
      candidate = { key, value: record[key] };
      break;
    }
  }
  if (!candidate) return { state: 'UNKNOWN', at: null, source: null, reason: 'NO_EVIDENCED_NEXT_TRIGGER' };
  const raw = typeof candidate.value === 'string' ? candidate.value
    : typeof candidate.value === 'object' ? candidate.value.at || candidate.value.next_run_at : null;
  const at = iso(raw);
  if (!at || ms(at) < now) {
    return { state: 'UNKNOWN', at: null, source: null, reason: 'NEXT_TRIGGER_STALE_OR_INVALID' };
  }
  const origin = source + '.' + candidate.key;
  return { state: 'EVIDENCED', at, source: origin, reason: null, freshness: 'SCHEDULED' };
}

function json(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_JSON_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function recentFiles(directory, limit = MAX_FILES_PER_SOURCE) {
  let names;
  try { names = fs.readdirSync(directory); } catch { return []; }
  return names.map((name) => {
    if (!name.endsWith('.json') && !name.endsWith('.jsonl')) return null;
    try {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      return stat.isFile() && !stat.isSymbolicLink() ? { file, name, mtime: stat.mtimeMs } : null;
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

function verifiedStoppedBuild(dataRoot, token) {
  const dir = path.join(dataRoot, 'state', 'worker-pool', 'recovery-evidence');
  const statusFile = path.join(dir, token + '.stopped-build-status.json');
  const proofFile = path.join(dir, token + '.stopped-build.json');
  const r = json(statusFile);
  if (!r) return null;
  try {
    const st = fs.lstatSync(statusFile);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 8192) return null;
    if (r.kind !== 'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY' ||
        r.task_token !== token || r.no_retry !== true || r.terminal_status !== 'SUCCESS' ||
        !/^[A-F0-9]{64}$/.test(r.evidence_sha256 || '') ||
        !/^[0-9a-f-]{36}$/i.test(r.generation_id || '')) return null;
    const ps = fs.lstatSync(proofFile);
    if (!ps.isFile() || ps.isSymbolicLink() || ps.size > 24 * 1024 * 1024) return null;
    const digest = crypto.createHash('sha256').update(fs.readFileSync(proofFile)).digest('hex').toUpperCase();
    if (digest !== r.evidence_sha256) return null;
    const p = JSON.parse(fs.readFileSync(proofFile, 'utf8'));
    if (p.kind !== r.kind || p.task_token !== token || p.task_id !== r.task_id ||
        p.generation_id !== r.generation_id || p.response_at !== r.response_at ||
        p.terminal_status !== r.terminal_status || p.no_retry !== true) return null;
    return r;
  } catch { return null; }
}

function collectRecords(dataRoot) {
  const at = (...parts) => path.join(dataRoot, ...parts);
  const dispatches = recentFiles(at('dispatches')).map(x => ({ value: json(x.file), source: 'dispatches/' + x.name }));
  const states = recentFiles(at('state')).map(x => ({ value: json(x.file), source: 'state/' + x.name }));
  const scopedBindings = recentFiles(at('state', 'cursor-wake-bindings'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-wake-bindings/' + x.name }));
  const leases = recentFiles(at('state', 'worker-pool', 'leases')).map(x => ({ value: json(x.file),
    source: 'state/worker-pool/leases/' + x.name }));
  const events = recentFiles(at('events')).map(x => ({ value: json(x.file), source: 'events/' + x.name }));
  const messages = recentFiles(at('dispatcher', 'messages')).map(x => ({ value: json(x.file),
    source: 'dispatcher/messages/' + x.name }));
  const buildRefusals = recentFiles(at('state', 'cursor-build-refusals'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-build-refusals/' + x.name }));
  const buildInvocations = recentFiles(at('state', 'cursor-build-invocations'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-build-invocations/' + x.name }));
  const focusFreeJournals = recentFiles(at('state', 'cursor-focus-free'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-focus-free/' + x.name }));
  const wakeClaims = recentFiles(at('state', 'cursor-wake-event-claims'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-wake-event-claims/' + x.name }));
  const rejections = recentFiles(at('state', 'cursor-wake-event-rejections'))
    .map(x => ({ value: json(x.file), source: 'state/cursor-wake-event-rejections/' + x.name }))
    .filter(x => x.value && x.value.outcome === 'EXPLICIT_REJECTION');
  const config = json(at('state', 'worker-pool', 'config.json'));
  const resources = Array.isArray(config?.resources) ? config.resources : [];
  return { dispatches, states, scopedBindings, leases, events, messages,
    buildRefusals, buildInvocations, focusFreeJournals, wakeClaims, rejections, resources };
}

function taskRoute(value, lease) {
  if (!value || typeof value !== 'object') return { registered_target: null,
    acting_controller_id: null, review_receiver: null, route_source: null };
  const registered = value.registered_target && typeof value.registered_target === 'object'
    ? value.registered_target : null;
  const validRegistered = registered && UUID.test(registered.codex_thread_id || '') &&
    safeToken(registered.task_token) && safeTaskId(registered.task_id) &&
    safeLabel(registered.project_id) && UUID.test(registered.conversation_id || '') &&
    /^[A-F0-9]{64}$/.test(registered.workspace_sha256 || '') ? {
      codex_thread_id: registered.codex_thread_id,
      task_token: registered.task_token,
      task_id: registered.task_id,
      project_id: registered.project_id,
      conversation_id: registered.conversation_id,
      workspace_sha256: registered.workspace_sha256,
      target_thread_source: safeCode(registered.target_thread_source)
    } : null;
  const leaseThread = lease?.value?.controller_id && UUID.test(lease.value.controller_id)
    ? lease.value.controller_id : null;
  const acting = typeof value.acting_controller_id === 'string' && value.acting_controller_id.length <= 96 &&
    /^[A-Za-z0-9_.-]+$/.test(value.acting_controller_id) ? value.acting_controller_id : null;
  const receiver = typeof value.review_receiver === 'string' && ROUTE_RECEIVER.test(value.review_receiver)
    ? value.review_receiver : null;
  return { registered_target: validRegistered, acting_controller_id: acting, review_receiver: receiver,
    route_source: validRegistered || acting || receiver ? 'TASK_SCOPED_BINDING_OR_LEASE' : null,
    registered_controller_id: validRegistered?.codex_thread_id || leaseThread || null };
}

function byToken(entries, token) {
  return entries.find(e => e.value && typeof e.value === 'object' && e.value.task_token === token) || null;
}

function readControlQueue(options = {}) {
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('CONTROL_QUEUE_DATA_ROOT_REQUIRED');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const records = collectRecords(dataRoot);
  const poolMode = Boolean(json(path.join(dataRoot, 'state', 'worker-pool', 'config.json')));
  const seen = new Set();
  const items = [];

  const add = (entry) => {
    const v = entry.value;
    if (!v || typeof v !== 'object') return;
    const token = safeToken(v.task_token);
    const taskId = safeTaskId(v.task_id);
    const key = token || taskId;
    if (!key || seen.has(key)) return;
    seen.add(key);

    const stateEntry = byToken(records.states, token);
    const scopedEntry = token ? byToken(records.scopedBindings, token) : null;
    const scoped = scopedEntry?.value?.binding || null;
    const dispatch = records.dispatches.find(e => e.value?.task_token === token ||
      (taskId && e.value?.task_id === taskId)) || null;
    const lease = records.leases.find(e => e.value?.task_token === token || e.value?.task_id === taskId) || null;
    const route = taskRoute(scoped || dispatch?.value || v, lease);
    const resource = records.resources.find(r => r.worker_id === (lease?.value?.worker_id ||
      dispatch?.value?.pool_identity?.worker_id)) || null;
    const relatedEvents = records.events.filter(e => e.value?.task_token === token || e.value?.task_id === taskId ||
      e.value?.batch_id === token);
    const relatedMessages = records.messages.filter(e => e.value?.task_token === token || e.value?.task_id === taskId);

    const status = safeCode(v.status || v.state || dispatch?.value?.status || lease?.value?.state);
    const state = safeCode(stateEntry?.value?.state);
    const leaseState = safeCode(lease?.value?.state);
    const bucket = bucketFor(status, state, leaseState);
    const matchingLeases = token ? records.leases.filter(e => e.value?.task_token === token) : [];
    const matchingRefusals = token ? records.buildRefusals.filter(e => e.value?.task_token === token).map(e => e.value) : [];
    const matchingInvocations = token ? records.buildInvocations.filter(e => e.value?.task_token === token).map(e => e.value) : [];
    const matchingJournals = token ? records.focusFreeJournals.filter(e => e.value?.task_token === token).map(e => e.value) : [];
    const matchingClaims = token ? records.wakeClaims.filter(e => e.value?.task_token === token).map(e => e.value) : [];
    const matchingRejections = token ? records.rejections.filter(e => e.value?.task_token === token).map(e => e.value) : [];
    const stoppedBuild = token ? verifiedStoppedBuild(dataRoot, token) : null;
    const dispatchState = classifyDispatchState({
      task_id: taskId || safeTaskId(dispatch?.value?.task_id || lease?.value?.task_id),
      task_token: token,
      conversation_id: scoped?.conversation_id || lease?.value?.conversation_id || dispatch?.value?.conversation_id || null,
      target_thread_id: scoped?.codex_thread_id || lease?.value?.controller_id || null,
      expected_workspace: scoped?.expected_workspace || lease?.value?.workspace_path || dispatch?.value?.workspace || null,
      now,
      freshMs: FRESH_MS,
      pool_ambiguous: matchingLeases.length > 1,
      binding: scoped,
      lease: lease?.value || null,
      preClickRefusals: matchingRefusals,
      rejections: matchingRejections,
      focusFreeJournals: matchingJournals,
      buildInvocations: matchingInvocations,
      wakeClaims: matchingClaims,
      stoppedBuilds: stoppedBuild ? [stoppedBuild] : []
    });
    const candidates = [stateEntry?.value?.updated_at, dispatch?.value?.updated_at, lease?.value?.updated_at,
      v.updated_at, relatedEvents[0]?.value?.emitted_at, relatedMessages[0]?.value?.received_at,
      dispatchState.observed_at]
      .map(iso).filter(t => t && ms(t) <= now).sort().reverse();
    const sourceAt = candidates[0] || (
      [stateEntry?.value?.updated_at, dispatch?.value?.updated_at, lease?.value?.updated_at, v.updated_at]
        .map(iso).filter(Boolean).sort().reverse()[0] || null
    );
    const fresh = freshness(sourceAt, now);
    const nextRunSource = [entry, stateEntry, dispatch, lease, relatedEvents[0], relatedMessages[0]]
      .filter(Boolean).map(e => ({ ...e, value: { ...(e.value || {}),
        ...(e.value?.next_run && typeof e.value.next_run === 'string' ? { next_run: { at: e.value.next_run } } : {}) } }))
      .find(e => NEXT_RUN_KEYS.some(k => Object.hasOwn(e.value || {}, k))) || null;
    const issue = [entry, dispatch, stateEntry].map(e => issueRefFromStructured(e?.value))
      .find(Boolean) || relatedMessages.map(e => issueRefFromStructured(e.value?.system_event_delivery)).find(Boolean) || null;
    const newestEvent = relatedEvents[0]?.value;

    items.push({
      project: safeLabel(resource?.project_id || lease?.value?.project_id || dispatch?.value?.pool_identity?.project_id),
      task_id: taskId || safeTaskId(dispatch?.value?.task_id || lease?.value?.task_id),
      task_token: token,
      run_id: safeCode(lease?.value?.run_id || v.run_id || dispatch?.value?.run_id),
      worker_id: safeCode(resource?.worker_id || lease?.value?.worker_id || dispatch?.value?.pool_identity?.worker_id),
      queue_bucket: BUCKETS.has(bucket) ? bucket : 'UNKNOWN',
      phase: safeCode(v.phase || stateEntry?.value?.state || dispatch?.value?.verified_mode),
      status: status || 'UNKNOWN',
      source: entry.source,
      source_at: sourceAt,
      freshness: fresh,
      evidence_kind: evidenceKind(fresh, bucket),
      next_run: readNextRun(nextRunSource?.value, now, nextRunSource?.source || entry.source),
      issue_ref: issue,
      latest_event_ref: newestEvent ? { at: iso(newestEvent.emitted_at),
        status: safeCode(newestEvent.detail?.status || newestEvent.event_type) || 'UNKNOWN',
        source: 'events', reference: safeCode(newestEvent.event_id) } : null,
      binding_scope: scopedEntry ? 'TASK_SCOPED' : poolMode ? 'UNAVAILABLE' : 'LEGACY_SINGLE_SLOT',
      registered_target: route.registered_target,
      registered_controller_id: route.registered_controller_id,
      acting_controller_id: route.acting_controller_id,
      review_receiver: route.review_receiver,
      route_source: route.route_source,
      dispatch_state: dispatchState,
      reason: fresh === 'UNKNOWN' ? (sourceAt ? 'SOURCE_TIMESTAMP_INVALID_OR_FUTURE' : 'NO_TIMED_RECORD') : null
    });
  };

  // One row per registered resource, even with no active task, so queue
  // visibility does not depend on a single dispatch record.
  for (const resource of records.resources) {
    const lease = records.leases.find(e => e.value?.worker_id === resource.worker_id);
    const dispatch = records.dispatches.find(e => e.value?.pool_identity?.worker_id === resource.worker_id);
    const token = safeToken(lease?.value?.task_token || dispatch?.value?.task_token);
    const taskId = safeTaskId(lease?.value?.task_id || dispatch?.value?.task_id);
    const stateEntry = byToken(records.states, token);
    const status = stateEntry?.value?.state || lease?.value?.state || dispatch?.value?.status || resource.status;
    const updatedAt = stateEntry?.value?.updated_at || lease?.value?.updated_at || dispatch?.value?.updated_at;
    const evidenceSource = stateEntry?.source || lease?.source || dispatch?.source || 'state/worker-pool/config.json';
    add({ value: { worker_id: resource.worker_id, project_id: resource.project_id,
      task_token: token, task_id: taskId, status, updated_at: updatedAt },
    source: evidenceSource });
  }
  for (const entry of [...records.scopedBindings, ...records.states, ...records.dispatches, ...records.leases,
    ...records.buildRefusals, ...records.buildInvocations, ...records.focusFreeJournals, ...records.wakeClaims,
    ...records.events])
    add(entry);

  items.sort((a, b) => (Date.parse(b.source_at || '') || 0) - (Date.parse(a.source_at || '') || 0));
  const bounded = items.slice(0, MAX_ROWS);
  return { state: bounded.length ? 'OBSERVED' : 'UNKNOWN',
    reason: bounded.length ? null : 'NO_READABLE_QUEUE_RECORDS',
    read_only_contract: DISPATCH_STATE_CONTRACT_ID,
    observed_at: new Date(now).toISOString(), count: bounded.length, items: bounded };
}

module.exports = { FRESH_MS, MAX_ROWS, readControlQueue, bucketFor, evidenceKind, freshness, issueRef, issueRefFromStructured };
