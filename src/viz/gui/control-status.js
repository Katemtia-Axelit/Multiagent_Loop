'use strict';

// Read-only, bounded status projection for the existing local control panel.
// It reads whitelisted metadata only; it never starts a probe or service.

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { DATA_ROOT, CODE_ROOT } = require('../../core/paths.js');
const runtimeServices = require('../../core/runtime-services.js');
const runtimeAttestation = require('../../core/runtime-service-attestation.js');
const { DISPATCH_STATE_CONTRACT_ID, classifyDispatchState } = require('../../core/wake-continuation-contract.js');
const { readMihomoPanelStatus } = require('../../dev-env/mihomo-dev-scope.js');
const { readControlQueue } = require('./control-queue.js');
const { readRecentControlEvents } = require('./control-events.js');
const { readRunSummaries } = require('./control-run-summary.js');
const { readControlTaskLogs } = require('./control-task-log.js');
const { readControlSystem } = require('./control-system.js');
const { readAuthorizedDomainSlots } = require('./control-authorized-domains.js');

const STATUS_MAX_AGE_MS = 2 * 60 * 1000;
const SOCKET_TIMEOUT_MS = 500;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

function parseProxyConfiguration(env) {
  const source = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']
    .find((key) => typeof env[key] === 'string' && env[key].trim());
  if (!source) return { state: 'UNKNOWN', source: 'process environment', reason: 'PROXY_CONFIGURATION_NOT_EXPOSED' };
  try {
    const raw = env[source].trim();
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://' + raw);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (!url.hostname || !Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('INVALID_ENDPOINT');
    const loopback = LOOPBACK.has(url.hostname.toLowerCase());
    return { state: 'CONFIGURED', source, host: url.hostname, port, loopback,
      endpoint_label: (loopback ? '127.0.0.1' : 'configured host') + ':' + port };
  } catch {
    return { state: 'UNKNOWN', source, reason: 'PROXY_CONFIGURATION_INVALID' };
  }
}

function probeLoopback(host, port, connect = defaultConnect) {
  if (!LOOPBACK.has(String(host || '').toLowerCase()))
    return Promise.resolve({ state: 'UNKNOWN', reason: 'NON_LOOPBACK_NOT_PROBED' });
  return new Promise((resolve) => {
    let settled = false;
    const done = (state) => {
      if (settled) return;
      settled = true;
      resolve({ state, observed_at: new Date().toISOString(), source: 'bounded loopback TCP connect' });
    };
    try { connect(host, port, done); } catch { done('UNKNOWN'); }
  });
}

function defaultConnect(host, port, done) {
  const socket = new net.Socket();
  const finish = (state) => { try { socket.destroy(); } catch {} done(state); };
  socket.setTimeout(SOCKET_TIMEOUT_MS);
  socket.once('connect', () => finish('LISTENING'));
  socket.once('timeout', () => finish('NOT_LISTENING'));
  socket.once('error', () => finish('NOT_LISTENING'));
  socket.connect(port, host);
}

function listFiles(directory) {
  try { return fs.readdirSync(directory).filter((name) => name.endsWith('.json')); }
  catch { return []; }
}

function latestFile(directory) {
  const rows = [];
  for (const name of listFiles(directory)) {
    try {
      const stat = fs.statSync(path.join(directory, name));
      if (stat.isFile()) rows.push({ path: path.join(directory, name), mtime: stat.mtimeMs });
    } catch { /* a disappearing file is not evidence */ }
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  return rows[0] || null;
}

function fileAt(filePath) {
  try { return fs.statSync(filePath).isFile() ? { path: filePath, mtime: fs.statSync(filePath).mtimeMs } : null; }
  catch { return null; }
}

function readFreshJson(file, now, maxAgeMs = STATUS_MAX_AGE_MS) {
  if (!file) return { state: 'UNKNOWN', reason: 'NO_OBSERVATION' };
  try {
    const value = JSON.parse(fs.readFileSync(file.path, 'utf8'));
    const observedAt = value.observed_at || value.updated_at || value.at || null;
    const timestamp = Date.parse(observedAt || '');
    if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp > maxAgeMs)
      return { state: 'UNKNOWN', reason: 'OBSERVATION_STALE_OR_UNTIMED', observed_at: observedAt };
    return { state: 'FRESH', observed_at: new Date(timestamp).toISOString(), value };
  } catch {
    return { state: 'UNKNOWN', reason: 'OBSERVATION_UNREADABLE' };
  }
}

function readPolicyConsumption(directory) {
  const latest = latestFile(directory);
  if (!latest) return { state: 'UNKNOWN', reason: 'NO_EXACT_POLICY_READBACK_RECORDED' };
  try {
    const row = JSON.parse(fs.readFileSync(latest.path, 'utf8'));
    if (row.schema_version !== 1 || row.confirmation_basis !== 'exact_message_text_readback' ||
        typeof row.confirmed_at !== 'string' || !Number.isSafeInteger(row.policy_revision))
      return { state: 'UNKNOWN', reason: 'POLICY_READBACK_RECORD_INVALID' };
    return { state: 'EXACT_READBACK_CONFIRMED', confirmed_at: row.confirmed_at,
      policy_revision: row.policy_revision, mode: row.mode || null,
      effective_mode: row.effective_mode || 'never', recipient_role: row.target_role,
      source: 'dispatcher/policy-consumption' };
  } catch { return { state: 'UNKNOWN', reason: 'POLICY_READBACK_RECORD_UNREADABLE' }; }
}

function readRuntimeServiceAttestations(dataRoot, codeRoot) {
  return runtimeServices.SERVICES.map((service) => {
    const observation = runtimeAttestation.read(dataRoot, service.id);
    if (observation.status !== 'READABLE') {
      return { service_id: service.id, attestation: observation.status,
        loaded_source: 'UNKNOWN', process_state: 'UNKNOWN', observed_at: null,
        reason: observation.status === 'ABSENT' ? 'NO_START_ATTESTATION' : 'ATTESTATION_INVALID' };
    }
    const record = observation.record;
    const source = path.resolve(codeRoot, service.source);
    let sourceState = 'UNKNOWN';
    try {
      if (path.resolve(record.source_path).toLowerCase() === source.toLowerCase()) {
        const current = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex').toUpperCase();
        sourceState = current === record.source_sha256 ? 'START_ATTESTATION_SOURCE_MATCH' : 'SOURCE_CHANGED_SINCE_ATTESTATION';
      } else sourceState = 'ATTESTATION_SOURCE_PATH_MISMATCH';
    } catch { sourceState = 'CURRENT_SOURCE_UNREADABLE'; }
    return { service_id: service.id, attestation: 'READABLE', loaded_source: sourceState,
      process_state: 'UNKNOWN', observed_at: safeTimestamp(record.ready_at),
      source_hash_prefix: /^[0-9A-F]{64}$/.test(record.source_sha256 || '') ? record.source_sha256.slice(0, 12) : null,
      reason: 'START_ATTESTATION_DOES_NOT_PROVE_CURRENT_PROCESS_LIVENESS' };
  });
}

function safeTimestamp(value) {
  const timestamp = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

const ISSUE_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+$/;
const MAX_DYNAMIC_SLOTS = 60;

function safeSlotCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/.test(value) ? value : null;
}

function safeSlotLabel(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed && trimmed.length <= 120 && /^[A-Za-z0-9_.:/ -]+$/.test(trimmed) ? trimmed : null;
}

function safeSlotTimestamp(value) {
  const timestamp = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function safeSlotSource(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/ -]{1,160}$/.test(value) ? value : null;
}

function slotFreshness(at, now) {
  const timestamp = Date.parse(typeof at === 'string' ? at : '');
  if (!Number.isFinite(timestamp) || timestamp > now) return 'UNKNOWN';
  return now - timestamp <= STATUS_MAX_AGE_MS ? 'FRESH' : 'STALE';
}

function slotEvidenceKind(freshness, terminal) {
  if (freshness === 'FRESH' && !terminal) return 'LIVE_EVIDENCE';
  if (freshness === 'STALE' || terminal) return 'SAVED_HISTORY';
  return 'UNKNOWN';
}

function slotIssueRef(value) {
  const url = typeof value === 'object' && value !== null ? value.url : value;
  return typeof url === 'string' && ISSUE_URL.test(url) ? { url } : null;
}

function continuationProjection(event) {
  if (!event || (!event.delivery_state && !event.send_adapter && !event.executor &&
      !event.evidence_source && !Array.isArray(event.blockers))) return null;
  return {
    executor: event.executor || null,
    phase: event.phase || 'UNKNOWN',
    evidence_source: event.evidence_source || event.source || 'UNKNOWN',
    delivery_state: event.delivery_state || event.status || 'UNKNOWN',
    send_adapter: event.send_adapter || null,
    local_invocation_id: event.local_invocation_id || null,
    target_thread_id: event.target_thread_id || null,
    resume_warning: event.resume_warning === true,
    recipient_received: event.recipient_received === true,
    recipient_processed: event.recipient_processed === true,
    blockers: Array.isArray(event.blockers) ? event.blockers.slice(0, 8) : []
  };
}

// Bounded, whitelisted dynamic-slot view derived only from existing projections.
// No new I/O or authority; a receipt or saved history never becomes active evidence.
// A recorded pre-click refusal is not a draft ownership or delivery proof.
function readBuildRefusal(dataRoot, token, taskId, options = {}) {
  if (!dataRoot || !/^[A-Z0-9_]{12,110}$/.test(token || '') || !taskId) return null;
  try {
    const file = path.join(dataRoot, 'state', 'cursor-build-refusals', token + '.json');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 32768) return null;
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (r.task_token !== token || r.task_id !== taskId || r.record_kind !== 'PRE_CLICK_REFUSAL' ||
        r.attempt !== 'PRE_CLICK' || r.no_retry !== true) return null;
    const invocation = fs.existsSync(path.join(dataRoot, 'state', 'cursor-build-invocations', token + '.json'));
    const observedAt = safeSlotTimestamp(r.observed_at);
    const out = { source: 'CURSOR_BUILD_REFUSAL', observed_at: observedAt,
      reason: safeSlotCode(String(r.status || '').split(':').slice(0, 2).join(':')), attempt: 'PRE_CLICK', no_retry: true,
      build_invocation_recorded: invocation, draft_ownership: 'UNKNOWN',
      delivery: invocation ? 'UNKNOWN' : 'PRE_CLICK_REFUSAL_RECORDED' };
    if (Number.isFinite(options.now)) {
      const fresh = slotFreshness(observedAt, options.now);
      out.freshness = fresh;
      out.evidence_kind = slotEvidenceKind(fresh, false);
    }
    return out;
  } catch { return null; }
}

// Historical refusals do not override independently recorded later terminal evidence.
function readStoppedBuildObservation(dataRoot, token, taskId) {
  if (!dataRoot || !/^[A-Z0-9_]{12,110}$/.test(token || '') || !taskId) return null;
  try {
    const dir = path.join(dataRoot, 'state', 'worker-pool', 'recovery-evidence');
    const file = path.join(dir, token + '.stopped-build-status.json');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 8192) return null;
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (r.kind !== 'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY' || r.task_id !== taskId ||
        r.task_token !== token || r.no_retry !== true || r.delivery_outcome !== 'UNKNOWN' ||
        r.terminal_status !== 'SUCCESS' || !/^[A-F0-9]{64}$/.test(r.evidence_sha256 || '') ||
        !/^[0-9a-f-]{36}$/i.test(r.generation_id || '')) return null;
    const proof = path.join(dir, token + '.stopped-build.json');
    const ps = fs.lstatSync(proof);
    if (!ps.isFile() || ps.isSymbolicLink() || ps.size > 24 * 1024 * 1024 ||
        require('node:crypto').createHash('sha256').update(fs.readFileSync(proof)).digest('hex').toUpperCase() !== r.evidence_sha256)
      return null;
    const p = JSON.parse(fs.readFileSync(proof, 'utf8'));
    if (p.kind !== r.kind || p.task_id !== taskId || p.task_token !== token ||
        p.generation_id !== r.generation_id || p.response_at !== r.response_at ||
        p.terminal_status !== r.terminal_status || p.delivery_outcome !== r.delivery_outcome || p.no_retry !== true) return null;
    return { source: 'ARCHIVED_NATIVE_BUILD_TERMINAL', observed_at: safeSlotTimestamp(r.response_at),
      generation_id: r.generation_id, terminal_status: 'SUCCESS', delivery: 'UNKNOWN',
      review_required: true, no_retry: true };
  } catch { return null; }
}

function readDynamicSlots({ now, queue, runSummaries, events, taskLog, system, dataRoot = null }) {
  const queueItems = Array.isArray(queue?.items) ? queue.items : [];
  const runProjects = Array.isArray(runSummaries?.projects) ? runSummaries.projects : [];
  const eventItems = Array.isArray(events?.items) ? events.items : [];
  const taskRows = Array.isArray(taskLog?.tasks) ? taskLog.tasks : [];
  const activeRoutes = Array.isArray(system?.active_task_routes?.tasks)
    ? system.active_task_routes.tasks : [];

  const queueByToken = new Map();
  const queueByTask = new Map();
  for (const row of queueItems) {
    if (row.task_token && !queueByToken.has(row.task_token)) queueByToken.set(row.task_token, row);
    if (row.task_id && !queueByTask.has(row.task_id)) queueByTask.set(row.task_id, row);
  }
  const runsByToken = new Map();
  const runsByTask = new Map();
  for (const run of runProjects) {
    if (run.task_token && !runsByToken.has(run.task_token)) runsByToken.set(run.task_token, run);
    if (run.task_id && !runsByTask.has(run.task_id)) runsByTask.set(run.task_id, run);
  }
  const tasksByToken = new Map();
  const tasksByTask = new Map();
  for (const task of taskRows) {
    if (task.task_token && !tasksByToken.has(task.task_token)) tasksByToken.set(task.task_token, task);
    if (task.task_id && !tasksByTask.has(task.task_id)) tasksByTask.set(task.task_id, task);
  }
  const routesByToken = new Map();
  for (const route of activeRoutes) {
    if (route.task_token && !routesByToken.has(route.task_token)) routesByToken.set(route.task_token, route);
  }
  const contByToken = new Map();
  const contByTask = new Map();
  for (const ev of eventItems) {
    const proj = continuationProjection(ev);
    if (!proj) continue;
    if (ev.task_token && !contByToken.has(ev.task_token)) contByToken.set(ev.task_token, proj);
    if (ev.task_id && !contByTask.has(ev.task_id)) contByTask.set(ev.task_id, proj);
  }

  const byKey = new Map();
  const anchoredKeys = new Set();
  const keyFor = (row) => row?.task_token ? 'T:' + row.task_token
    : row?.task_id ? 'I:' + row.task_id : null;
  const ensure = (row, anchor = true) => {
    const key = keyFor(row);
    if (!key) return null;
    let slot = byKey.get(key);
    if (!slot) {
      slot = {
        task_id: safeSlotCode(row.task_id),
        task_token: safeSlotCode(row.task_token),
        run_id: safeSlotCode(row.run_id),
        worker_id: safeSlotCode(row.worker_id),
        project: safeSlotLabel(row.project || row.project_id),
        phase: null,
        expected_models: null,
        actual_models: null,
        latest_action: null,
        source: null,
        source_at: null,
        freshness: 'UNKNOWN',
        evidence_kind: 'UNKNOWN',
        issue_ref: null,
        route_source: null,
        binding_scope: null,
        queue_bucket: null
      };
      byKey.set(key, slot);
    }
    for (const field of ['task_id', 'task_token', 'run_id', 'worker_id', 'project'])
      if (!slot[field] && row[field]) slot[field] = row[field];
    const issue = slotIssueRef(row.issue_ref);
    if (!slot.issue_ref && issue) slot.issue_ref = issue;
    if (anchor && !anchoredKeys.has(key)) {
      const at = safeSlotTimestamp(row.source_at || row.observed_at || row.at);
      const rowSource = safeSlotSource(row.source || row.binding_file || row.source_path);
      if (at || rowSource) {
        slot.source_at = at;
        slot.source = rowSource || 'UNKNOWN';
        anchoredKeys.add(key);
      }
    }
    return slot;
  };

  for (const [index, sourceList] of [queueItems, runProjects, activeRoutes].entries()) {
    for (const row of sourceList) {
      const slot = ensure(row, index === 0 || !anchoredKeys.has(keyFor(row)));
      if (!slot) continue;
      if (index === 0) {
        if (row.queue_bucket) slot.queue_bucket = safeSlotCode(row.queue_bucket);
        if (row.binding_scope) slot.binding_scope = safeSlotCode(row.binding_scope);
        if (row.route_source) slot.route_source = safeSlotCode(row.route_source);
        if (row.phase) slot.phase = safeSlotCode(row.phase);
        if (row.status) slot.latest_action = safeSlotCode(row.status);
      } else if (index === 1) {
        if (row.phase) slot.phase = safeSlotCode(row.phase);
        if (row.latest_action) slot.latest_action = safeSlotCode(row.latest_action);
        if (row.expected_models) slot.expected_models = row.expected_models;
        if (row.actual_models) slot.actual_models = row.actual_models;
      } else {
        if (row.route_source) slot.route_source = 'TASK_SCOPED_BINDING';
        if (!slot.binding_scope) slot.binding_scope = 'TASK_SCOPED';
        if (!slot.phase && row.phase) slot.phase = safeSlotCode(row.phase);
      }
    }
  }

  // Only registered resources, leases, task-scoped bindings or run summaries
  // may produce a slot; unanchored event/task rows alone are not enough.
  const slots = [...byKey.values()]
    .filter((slot) => queueItems.some((q) => q.task_token === slot.task_token || q.task_id === slot.task_id) ||
      runProjects.some((r) => r.task_token === slot.task_token || r.task_id === slot.task_id) ||
      activeRoutes.some((r) => r.task_token === slot.task_token || r.task_id === slot.task_id))
    .map((slot) => {
      const run = (slot.task_token && runsByToken.get(slot.task_token)) ||
        (slot.task_id && runsByTask.get(slot.task_id)) || null;
      const task = (slot.task_token && tasksByToken.get(slot.task_token)) ||
        (slot.task_id && tasksByTask.get(slot.task_id)) || null;
      if (run?.issue_ref && !slot.issue_ref) slot.issue_ref = slotIssueRef(run.issue_ref);
      if (task?.issue_ref && !slot.issue_ref) slot.issue_ref = slotIssueRef(task.issue_ref);
      const route = slot.task_token ? routesByToken.get(slot.task_token) : null;
      if (route && !slot.route_source) slot.route_source = 'TASK_SCOPED_BINDING';
      const continuation = (slot.task_token && contByToken.get(slot.task_token)) ||
        (slot.task_id && contByTask.get(slot.task_id)) || null;
      if (continuation) slot.continuation = continuation;
      const refusal = readBuildRefusal(dataRoot, slot.task_token, slot.task_id, { now });
      if (refusal) slot.build_refusal = refusal;
      const observedBuild = readStoppedBuildObservation(dataRoot, slot.task_token, slot.task_id);
      if (observedBuild) slot.build_observation = observedBuild;
      const queueRow = (slot.task_token && queueByToken.get(slot.task_token)) ||
        (slot.task_id && queueByTask.get(slot.task_id)) || null;
      const dispatchState = queueRow?.dispatch_state || ((refusal || observedBuild) ? classifyDispatchState({
        task_id: slot.task_id,
        task_token: slot.task_token,
        now,
        freshMs: STATUS_MAX_AGE_MS,
        preClickRefusals: refusal ? [{
          task_id: slot.task_id, task_token: slot.task_token, record_kind: 'PRE_CLICK_REFUSAL',
          attempt: 'PRE_CLICK', no_retry: true, status: refusal.reason, observed_at: refusal.observed_at
        }] : [],
        stoppedBuilds: observedBuild ? [{
          task_id: slot.task_id, task_token: slot.task_token, source: observedBuild.source,
          generation_id: observedBuild.generation_id, response_at: observedBuild.observed_at,
          terminal_status: observedBuild.terminal_status, no_retry: true
        }] : []
      }) : null);
      if (dispatchState) slot.dispatch_state = dispatchState;
      if (slot.build_refusal && dispatchState && (
          dispatchState.superseded_history?.some(h => h.kind === 'PRE_CLICK_REFUSAL') ||
          ['SENT_OR_RUNNING', 'TERMINAL', 'SEND_ATTEMPT_UNKNOWN'].includes(dispatchState.state) &&
            dispatchState.observed_at && slot.build_refusal.observed_at &&
            Date.parse(dispatchState.observed_at) >= Date.parse(slot.build_refusal.observed_at))) {
        slot.build_refusal.superseded = true;
        slot.build_refusal.superseded_by = dispatchState.state;
        slot.build_refusal.superseded_at = dispatchState.observed_at || null;
      }
      const freshness = slotFreshness(slot.source_at, now);
      const terminal = Boolean(run && /TERMINAL|RECEIPT|ACK/i.test(String(run.phase || ''))) ||
        observedBuild?.terminal_status === 'SUCCESS' ||
        dispatchState?.state === 'TERMINAL' ||
        (task?.evidence_kind === 'SAVED_HISTORY' && freshness === 'STALE');
      slot.freshness = freshness;
      slot.evidence_kind = slotEvidenceKind(freshness, terminal);
      return slot;
    })
    .sort((a, b) => (Date.parse(b.source_at || '') || 0) - (Date.parse(a.source_at || '') || 0))
    .slice(0, MAX_DYNAMIC_SLOTS);

  return { state: slots.length ? 'OBSERVED' : 'UNKNOWN',
    reason: slots.length ? null : 'NO_REGISTERED_DYNAMIC_SLOTS',
    observed_at: new Date(now).toISOString(), count: slots.length, slots };
}

async function readControlStatus(options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const codeRoot = options.codeRoot || CODE_ROOT;
  const env = options.env || process.env;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const observedAt = new Date(now).toISOString();
  const config = parseProxyConfiguration(env);
  const listener = config.state === 'CONFIGURED' && config.loopback
    ? await probeLoopback(config.host, config.port, options.connect || defaultConnect)
    : { state: 'UNKNOWN', reason: config.state === 'CONFIGURED' ? 'NON_LOOPBACK_NOT_PROBED' : config.reason };
  const mihomoReader = options.mihomoStatusReader || readMihomoPanelStatus;
  const mihomo = await mihomoReader({ dataRoot, now: () => observedAt, discoverPipe: options.discoverMihomoPipe,
    getJson: options.mihomoGetJson, connect: options.mihomoConnect });
  const cli = path.join(codeRoot, 'src', 'dispatcher', 'dispatcher-cli.js');
  const runner = path.join(codeRoot, 'src', 'dispatch', 'controller-dispatch-task.js');
  const messageDirectory = path.join(dataRoot, 'dispatcher', 'messages');
  const dispatchDirectory = path.join(dataRoot, 'dispatches');
  const latestMessage = latestFile(messageDirectory);
  const latestDispatchFile = latestFile(dispatchDirectory);
  let latestDispatch = null;
  if (latestDispatchFile) {
    try {
      const record = JSON.parse(fs.readFileSync(latestDispatchFile.path, 'utf8'));
      latestDispatch = {
        status: typeof record.status === 'string' ? record.status : 'UNKNOWN',
        updated_at: typeof record.updated_at === 'string' ? record.updated_at : null,
        conversation_binding_pending: record.conversation_binding_pending === true,
        final_handoff_pending: record.final_handoff_pending === true
      };
    } catch { latestDispatch = { status: 'UNKNOWN', updated_at: null }; }
  }
  const health = readFreshJson(fileAt(path.join(dataRoot, 'health', 'watchdog.json')), now);
  const healthComponent = health.state === 'FRESH' && health.value.component === 'watchdog'
    ? { state: health.value.state || 'UNKNOWN', observed_at: health.observed_at, source: 'health/watchdog.json' }
    : { state: 'UNKNOWN', observed_at: health.observed_at || null,
      source: 'health/watchdog.json', reason: health.reason || 'LATEST_HEALTH_RECORD_IS_NOT_WATCHDOG' };
  const runSummaries = readRunSummaries({ dataRoot, now });
  const recentEvents = readRecentControlEvents({ dataRoot, now });
  const queue = readControlQueue({ dataRoot, now });
  const issueByToken = new Map();
  const issueByTask = new Map();
  for (const row of queue.items || []) {
    if (!row.issue_ref?.url) continue;
    if (row.task_token && !issueByToken.has(row.task_token)) issueByToken.set(row.task_token, row.issue_ref);
    if (row.task_id && !issueByTask.has(row.task_id)) issueByTask.set(row.task_id, row.issue_ref);
  }
  for (const run of runSummaries.projects || []) {
    if (run.issue_ref) continue;
    run.issue_ref = (run.task_token && issueByToken.get(run.task_token)) ||
      (run.task_id && issueByTask.get(run.task_id)) || null;
  }
  const taskLog = readControlTaskLogs({ dataRoot, now, queue, runSummaries, events: recentEvents });
  const latestContEvent = (recentEvents.items || []).find((item) =>
    item.send_adapter === 'CODEX_QUEUE_ORIGINAL_CONTROLLER' || item.executor === 'agy-cli' ||
    ['runner-phase-terminal', 'runner-wake-failure', 'runner-continuation-required'].includes(item.source));
  const latestContinuation = latestContEvent ? {
    at: latestContEvent.at,
    ...continuationProjection(latestContEvent)
  } : null;
  const result = {
    observed_at: observedAt,
    proxy: {
      configuration: { state: config.state, source: config.source, endpoint: config.endpoint_label || null,
        port: config.port || null },
      local_listener: { ...listener, process_identity: 'UNKNOWN' },
      mihomo,
      external_connectivity: { state: 'UNKNOWN', reason: 'NO_FRESH_PROXY_SPECIFIC_EGRESS_OBSERVATION',
        source: 'no proxy-specific egress record', observed_at: null }
    },
    dispatcher: {
      mode: 'ON_DEMAND', state: fs.existsSync(cli) ? 'ENTRY_AVAILABLE' : 'UNKNOWN',
      source: 'src/dispatcher/dispatcher-cli.js', observed_at: observedAt,
      latest_local_record_mtime: latestMessage ? new Date(latestMessage.mtime).toISOString() : null,
      recipient_processing: latestContinuation?.recipient_processed === true ? 'PROCESSED' : 'UNKNOWN',
      ...(latestContinuation ? { latest_continuation: latestContinuation } : {})
    },
    runner: {
      entry_state: fs.existsSync(runner) ? 'ENTRY_AVAILABLE' : 'UNKNOWN',
      entry_source: 'src/dispatch/controller-dispatch-task.js', entry_observed_at: observedAt,
      latest_dispatch: latestDispatch || { status: 'UNKNOWN', updated_at: null },
      current_execution: 'UNKNOWN',
      watchdog_health: healthComponent,
      runtime_services: readRuntimeServiceAttestations(dataRoot, codeRoot)
    },
    policy_consumption: readPolicyConsumption(path.join(dataRoot, 'dispatcher', 'policy-consumption')),
    dispatch_state_contract: {
      contract_id: DISPATCH_STATE_CONTRACT_ID,
      schema_version: 1,
      read_only: true,
      fresh_ms: STATUS_MAX_AGE_MS,
      observed_at: observedAt
    },
    recent_events: recentEvents,
    queue,
    run_summaries: runSummaries,
    task_log: taskLog
  };
  result.system = readControlSystem({ dataRoot, now, controlStatus: result,
    osProvider: options.osProvider, statfsProvider: options.statfsProvider });
  result.dynamic_slots = readDynamicSlots({ now, dataRoot, queue, runSummaries, events: recentEvents,
    taskLog, system: result.system });
  const extra = readAuthorizedDomainSlots({ now, primaryRoot: dataRoot, projectSlots: readDynamicSlots });
  result.authorized_domain_projection = { state: extra.state, domains: extra.domains };
  if (extra.slots.length) {
    const slots = [...result.dynamic_slots.slots, ...extra.slots];
    result.dynamic_slots = { ...result.dynamic_slots, state: 'OBSERVED', reason: null,
      count: slots.length, slots };
  }
  return result;
}

module.exports = { STATUS_MAX_AGE_MS, parseProxyConfiguration, probeLoopback, readRuntimeServiceAttestations,
  readBuildRefusal, readStoppedBuildObservation, readDynamicSlots, readControlStatus };
