'use strict';

// Bounded, read-only projection of existing operational records for the local
// control panel. Only stable status metadata is returned; message and prompt
// bodies, free-form detail text, commands, and paths are never exposed.

const fs = require('node:fs');
const path = require('node:path');

const { MAX_ROWS, readControlQueue, freshness: queueFreshness, evidenceKind, issueRef, issueRefFromStructured } = require('./control-queue.js');

const FRESH_MS = 120000;
const MAX_FILES_PER_SOURCE = 100;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_TRACE_BYTES = 512 * 1024;
const MAX_TRACE_ROWS_PER_FILE = 12;

function safeLabel(value, fallback = null) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? trimmed.slice(0, 120) : fallback;
}

function safeCode(value) {
  return typeof value === 'string' && /^[A-Z0-9_:-]{1,96}$/.test(value) ? value : null;
}

function safeTaskToken(value) {
  return typeof value === 'string' && /^[A-Z0-9][A-Z0-9_-]{2,127}$/.test(value) ? value : null;
}

function safeUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : null;
}

function safeComposerDiagnostics(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const key of ['composer_count', 'composer_value_length'])
    if (Number.isInteger(value[key]) && value[key] >= 0) result[key] = value[key];
  for (const key of ['composer_unique', 'value_pattern_available', 'composer_visible',
    'composer_enabled', 'composer_read_only'])
    if (typeof value[key] === 'boolean') result[key] = value[key];
  for (const key of ['composer_value_read_state', 'composer_value_state'])
    if (['READABLE', 'READ_FAILED', 'EMPTY', 'WHITESPACE_ONLY', 'NONEMPTY'].includes(value[key])) result[key] = value[key];
  if (typeof value.observed_at_utc === 'string') {
    const timestamp = Date.parse(value.observed_at_utc);
    if (Number.isFinite(timestamp)) result.observed_at_utc = new Date(timestamp).toISOString();
  }
  return Object.keys(result).length ? result : null;
}

function safeTransportDiagnostics(value) {
  if (!value || !['GET', 'POST'].includes(value.stage)) return null;
  const categories = new Set(['OK', 'TIMEOUT', 'SERVER_TRANSIENT', 'PROXY_CONNECTION', 'DNS', 'TLS',
    'NETWORK_CONNECTION', 'CLI_NOT_FOUND', 'RATE_LIMITED', 'AUTHENTICATION', 'PERMISSION',
    'NOT_FOUND_OR_INACCESSIBLE', 'SPAWN_FAILED', 'API_NONZERO', 'INVALID_JSON', 'RESPONSE_UNVERIFIED']);
  const attempts = (Array.isArray(value.attempts) ? value.attempts : [value]).slice(0, 2).map(item => ({
    category: categories.has(item?.category) ? item.category : 'UNKNOWN',
    exit_code: Number.isInteger(item?.exit_code) ? item.exit_code : null,
    elapsed_ms: Number.isSafeInteger(item?.elapsed_ms) && item.elapsed_ms >= 0 ? item.elapsed_ms : null
  }));
  return { stage: value.stage, attempts };
}

function safeTime(value) {
  const milliseconds = Date.parse(typeof value === 'string' ? value : '');
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function safeJson(file, limit = MAX_JSON_BYTES) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function filesByRecentMtime(directory, limit = MAX_FILES_PER_SOURCE) {
  let names;
  try { names = fs.readdirSync(directory); } catch { return []; }
  return names.map((name) => {
    if (!name.endsWith('.json') && !name.endsWith('.jsonl')) return null;
    try {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      return stat.isFile() && !stat.isSymbolicLink() ? { file, mtime: stat.mtimeMs } : null;
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

function safeLocalInvocationId(value) {
  return typeof value === 'string' && /^agy_inv_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value : null;
}

function safeBlockers(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    const code = safeCode(item);
    if (code && !out.includes(code)) out.push(code);
    if (out.length >= 8) break;
  }
  return out.length ? out : null;
}

function deriveContinuationBlockers(value, details) {
  const blockers = [];
  const state = value.system_event_delivery?.state || value.delivery_state || null;
  if (state === 'QUEUE_ACCEPTED_UNVERIFIED') {
    blockers.push('QUEUE_ACCEPTED_UNVERIFIED', 'RECIPIENT_READBACK_UNVERIFIED', 'RECIPIENT_PROCESSING_UNVERIFIED');
  } else if (state === 'GITHUB_COMMENT_CREATED_UNREAD') {
    blockers.push('GITHUB_COMMENT_CREATED_UNREAD', 'RECIPIENT_READBACK_UNVERIFIED', 'RECIPIENT_PROCESSING_UNVERIFIED');
  } else if (state === 'NATIVE_RECIPIENT_READBACK_CONFIRMED') {
    blockers.push('RECIPIENT_PROCESSING_UNVERIFIED');
  } else if (state && state !== 'NATIVE_INGRESS_PROCESSED' && state !== 'DOT_READBACK_CONFIRMED') {
    blockers.push(state);
  }
  if (value.resume_warning === true) blockers.push('CODEX_RESUME_WARNING');
  if (details?.send_state === 'NOT_SENT') blockers.push('NOT_SUBMITTED');
  const lastObs = Array.isArray(value.transport_observations) ? value.transport_observations.at(-1) : null;
  if (lastObs?.code && state === 'ACCEPTED_LOCAL_NOT_SENT') blockers.push(lastObs.code);
  return safeBlockers(blockers);
}

function row({ at, taskId, taskToken, phase, status, errorCode, source, eventType, reference, intervalMs,
  conversationId, generationId, receiverStage, composerDiagnostics, transportDiagnostics, runId,
  issue, executor, localInvocationId, providerGenerationId, targetThreadId, targetThreadSource,
  sendState, deliveryState, sendAdapter, resumeWarning, recipientReceived, recipientProcessed,
  evidenceSource, blockers, now }) {
  const timestamp = safeTime(at);
  const fresh = queueFreshness(timestamp, now);
  return {
    at: timestamp,
    task_id: safeLabel(taskId),
    task_token: safeTaskToken(taskToken),
    phase: safeLabel(phase, 'UNKNOWN'),
    status: safeLabel(status, 'UNKNOWN'),
    error_code: safeCode(errorCode),
    source,
    event_type: safeLabel(eventType),
    reference: safeLabel(reference),
    sample_interval_ms: Number.isSafeInteger(intervalMs) && intervalMs > 0 ? intervalMs : null,
    conversation_id: safeUuid(conversationId),
    generation_id: safeUuid(generationId),
    receiver_stage: typeof receiverStage === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(receiverStage)
      ? receiverStage : null,
    composer_diagnostics: safeComposerDiagnostics(composerDiagnostics),
    transport_diagnostics: safeTransportDiagnostics(transportDiagnostics),
    run_id: safeRunId(runId),
    issue_ref: issueRef(issue) || issueRefFromStructured(issue),
    ...(executor ? { executor: ['agy-cli', 'cursor'].includes(executor) ? executor : null } : {}),
    ...(localInvocationId ? { local_invocation_id: safeLocalInvocationId(localInvocationId) } : {}),
    ...(providerGenerationId !== undefined ? { provider_generation_id: safeUuid(providerGenerationId) } : {}),
    ...(targetThreadId ? { target_thread_id: safeUuid(targetThreadId) } : {}),
    ...(targetThreadSource ? { target_thread_source: safeCode(targetThreadSource) } : {}),
    ...(sendState ? { send_state: safeCode(sendState) } : {}),
    ...(deliveryState ? { delivery_state: safeCode(deliveryState) } : {}),
    ...(sendAdapter ? { send_adapter: safeCode(sendAdapter) } : {}),
    ...(typeof resumeWarning === 'boolean' ? { resume_warning: resumeWarning } : {}),
    ...(typeof recipientReceived === 'boolean' ? { recipient_received: recipientReceived } : {}),
    ...(typeof recipientProcessed === 'boolean' ? { recipient_processed: recipientProcessed } : {}),
    ...(evidenceSource ? { evidence_source: safeLabel(evidenceSource) } : {}),
    ...(blockers ? { blockers } : {}),
    freshness: fresh,
    evidence_kind: evidenceKind(fresh, /FAIL|ERROR|STALL|TIMEOUT|TERMINAL|DONE|CLOSE/.test(
      String(status || '') + ' ' + String(eventType || '')
    ) ? 'TERMINAL' : 'RUNNING')
  };
}

function safeRunId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(value) ? value : null;
}

function runnerPhaseDetails(value) {
  if (value?.kind !== 'system_event' || value?.source?.role !== 'runner' ||
      value?.source?.id !== 'cursor-hook-wake-consumer' || typeof value.original_body !== 'string') return null;
  try {
    const details = JSON.parse(value.original_body);
    if (!['runner-wake-failure', 'runner-phase-terminal', 'runner-continuation-required'].includes(details?.event_type))
      return null;
    return details;
  } catch { return null; }
}

function readRecentControlEvents(options = {}) {
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('CONTROL_EVENTS_DATA_ROOT_REQUIRED');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const items = [];
  const push = (value) => items.push(row({ ...value, now }));

  for (const { file } of filesByRecentMtime(path.join(dataRoot, 'events'))) {
    const value = safeJson(file);
    if (!value || typeof value !== 'object') continue;
    const detail = value.detail && typeof value.detail === 'object' ? value.detail : {};
    const eventType = safeLabel(value.event_type, 'UNKNOWN');
    push({ at: value.emitted_at, taskId: detail.task_id || value.task_id, taskToken: value.task_token,
      phase: detail.phase || detail.phase_name, status: detail.status || detail.state || detail.worker_state || eventType,
      errorCode: detail.error_code || detail.failure_code || detail.reason_code || detail.code,
      runId: value.run_id || detail.run_id, issue: value.issue_ref || value.issue_url,
      source: 'event-log', eventType, reference: value.event_id || path.basename(file) });
  }

  for (const { file } of filesByRecentMtime(path.join(dataRoot, 'dispatches'))) {
    const value = safeJson(file);
    if (!value || typeof value !== 'object') continue;
    const mode = safeLabel(value.verified_mode || value.requested_mode);
    push({ at: value.updated_at || value.created_at, taskId: value.task_id, taskToken: value.task_token,
      phase: value.phase || mode, status: value.status, errorCode: value.error_code || value.reason_code,
      runId: value.run_id, issue: value.issue_ref || value.issue_url,
      source: 'dispatch-record', eventType: 'DISPATCH_RECORD', reference: path.basename(file, '.json') });
  }

  for (const { file } of filesByRecentMtime(path.join(dataRoot, 'dispatcher', 'messages'))) {
    const value = safeJson(file);
    if (!value || typeof value !== 'object') continue;
    const delivery = value.system_event_delivery && typeof value.system_event_delivery === 'object'
      ? value.system_event_delivery : {};
    const runnerPhase = runnerPhaseDetails(value);
    if (runnerPhase) {
      const terminal = runnerPhase.event_type === 'runner-phase-terminal';
      const deliveryState = delivery.state || value.delivery_state || null;
      const sendAdapter = value.send_adapter || delivery.adapter || null;
      const evidenceSource = runnerPhase.evidence_source ||
        (runnerPhase.executor === 'agy-cli' ? 'agy-cli' : 'cursor-hook-wake-consumer');
      push({ at: value.received_at || value.created_at, taskId: runnerPhase.task_id || value.task_id,
        taskToken: runnerPhase.task_token || value.task_token, phase: runnerPhase.phase,
        status: runnerPhase.receiver_status,
        errorCode: terminal ? delivery.error_code || value.send_error_code : (runnerPhase.error_code || runnerPhase.receiver_status),
        source: terminal ? 'runner-phase-terminal'
          : runnerPhase.event_type === 'runner-continuation-required' ? 'runner-continuation-required' : 'runner-wake-failure',
        eventType: terminal ? 'RUNNER_PHASE_TERMINAL'
          : runnerPhase.event_type === 'runner-continuation-required' ? 'RUNNER_CONTINUATION_REQUIRED' : 'RUNNER_WAKE_FAILURE',
        reference: runnerPhase.claim_id || runnerPhase.local_invocation_id || value.message_id,
        conversationId: runnerPhase.conversation_id, generationId: runnerPhase.generation_id,
        receiverStage: runnerPhase.receiver_stage, composerDiagnostics: runnerPhase.composer_diagnostics,
        executor: runnerPhase.executor,
        localInvocationId: runnerPhase.local_invocation_id,
        providerGenerationId: runnerPhase.provider_generation_id,
        targetThreadId: runnerPhase.target_thread_id,
        targetThreadSource: runnerPhase.target_thread_source,
        sendState: runnerPhase.send_state,
        deliveryState,
        sendAdapter,
        resumeWarning: typeof value.resume_warning === 'boolean' ? value.resume_warning : undefined,
        recipientReceived: value.recipient_received === true,
        recipientProcessed: value.recipient_processed === true,
        evidenceSource,
        blockers: deriveContinuationBlockers(value, runnerPhase) });
      continue;
    }
    push({ at: value.received_at || value.created_at, taskId: value.task_id, taskToken: value.task_token,
      phase: value.kind, status: value.delivery_state || (value.recipient_received === true ? 'RECIPIENT_RECEIVED' : 'UNKNOWN'),
      errorCode: delivery.error_code || delivery.code || value.send_error_code,
      runId: value.run_id, issue: delivery,
      source: 'dispatcher', eventType: value.kind, reference: value.message_id || path.basename(file, '.json'),
      ...(value.send_adapter ? { sendAdapter: value.send_adapter, deliveryState: value.delivery_state,
        recipientReceived: value.recipient_received === true, recipientProcessed: value.recipient_processed === true,
        resumeWarning: typeof value.resume_warning === 'boolean' ? value.resume_warning : undefined,
        evidenceSource: 'dispatcher/messages', blockers: deriveContinuationBlockers(value, null) } : {}),
      transportDiagnostics: delivery.transport_diagnostic || delivery.target_read_diagnostic ||
        value.transport_observations?.at(-1)?.diagnostic });
  }

  for (const { file } of filesByRecentMtime(path.join(dataRoot, 'health'), 32)) {
    const value = safeJson(file);
    if (!value || typeof value !== 'object' || !value.component) continue;
    push({ at: value.observed_at || value.updated_at, phase: value.dimension,
      status: value.state, errorCode: value.error_code || value.reason_code,
      source: 'health-record', eventType: value.component, reference: path.basename(file, '.json') });
  }

  for (const { file } of filesByRecentMtime(path.join(dataRoot, 'state', 'controller-watchdog', 'trace-samples'), 32)) {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_TRACE_BYTES) continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-MAX_TRACE_ROWS_PER_FILE);
      for (const line of lines) {
        let value;
        try { value = JSON.parse(line); } catch { continue; }
        push({ at: value.sampled_at, taskId: value.task_id, taskToken: value.task_token,
          phase: value.phase, status: value.status || value.interaction_status,
          errorCode: value.reason_code, source: 'minute-trace', eventType: value.interaction_status || 'TRACE_SAMPLE',
          reference: value.event_id || path.basename(file), intervalMs: value.sample_interval_ms });
      }
    } catch { /* a growing or inaccessible sample is omitted, never guessed */ }
  }

  items.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
  const bounded = items.slice(0, MAX_ROWS);
  return { state: bounded.length ? 'OBSERVED' : 'UNKNOWN', observed_at: new Date().toISOString(),
    count: bounded.length, source: 'events, dispatches, dispatcher/messages, health, controller-watchdog/trace-samples',
    items: bounded };
}

module.exports = { MAX_ROWS, readRecentControlEvents };
