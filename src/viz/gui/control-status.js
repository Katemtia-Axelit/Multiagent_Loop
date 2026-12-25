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
const { readMihomoPanelStatus } = require('../../dev-env/mihomo-dev-scope.js');
const { readControlQueue } = require('./control-queue.js');
const { readRecentControlEvents } = require('./control-events.js');
const { readRunSummaries } = require('./control-run-summary.js');
const { readControlTaskLogs } = require('./control-task-log.js');
const { readControlSystem } = require('./control-system.js');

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
      recipient_processing: 'UNKNOWN'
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
    recent_events: recentEvents,
    queue,
    run_summaries: runSummaries,
    task_log: taskLog
  };
  result.system = readControlSystem({ dataRoot, now, controlStatus: result,
    osProvider: options.osProvider, statfsProvider: options.statfsProvider });
  return result;
}

module.exports = { STATUS_MAX_AGE_MS, parseProxyConfiguration, probeLoopback, readRuntimeServiceAttestations,
  readControlStatus };
