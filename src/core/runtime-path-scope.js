'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readActiveBindingForTask, bindingDigest, readTaskBinding }=require('./cursor-wake-binding-store.js');
const poolStore=require('./worker-pool-store.js');
const paths = require('./paths.js');
const runtimeServices = require('./runtime-services.js');
const runtimeQuiescence = require('./runtime-quiescence.js');
const legacyTaskIsolation = require('./runtime-legacy-task-isolation.js');
const { canonicalBatchFiles, rowToken } = require('./batch-token-ownership.js');

const ACTIVE_TASK_STATES = new Set(['DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION', 'HANDOFF_FOUND',
  'NEW_CHAT_INTENT', 'SUBMITTED', 'PLAN_PENDING', 'BUILD_PENDING']);
const TERMINAL_TASK_STATES = new Set(['CONTROLLER_READY', 'DISPATCH_FAILED', 'NO_HANDOFF',
  'DUPLICATE_HANDOFF', 'TOKEN_MISMATCH', 'POLICY_VIOLATION_INTERNAL_SUBAGENT', 'TIMEOUT',
  'DISPATCH_EVIDENCE_MISMATCH', 'DISPATCH_RECEIPT_CONFIRMED', 'RECIPIENT_RECEIPT_CONFIRMED']);
const REGISTERED_TASK_STATES = new Set(['REGISTERED_NOT_DISPATCHED', 'BATCH_REGISTERED_NOT_DISPATCHED']);

function readSafeJsonRecord(filePath, maxBytes = 8 * 1024 * 1024) {
  let stat;
  try { stat = fs.lstatSync(filePath); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    throw new Error('TASK_DISPATCH_EVIDENCE_UNSAFE_FILE');
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function hasDurableDispatchEvidence(dataRoot, row) {
  const token = rowToken(row);
  if (!token) return false;
  if (fs.existsSync(path.join(dataRoot, 'dispatches', `${token}.json`)) ||
      fs.existsSync(path.join(dataRoot, 'state', 'cursor-build-invocations', `${token}.json`))) return true;
  for (const agyFile of [
    path.join(dataRoot, 'state', 'agy-cli', `${token}.plan.json`),
    path.join(dataRoot, 'state', 'agy-cli', `${token}.agent.json`),
    path.join(dataRoot, 'state', 'agy-build-invocations', `${token}.json`)
  ]) {
    const agyRecord = readSafeJsonRecord(agyFile);
    if (agyRecord) {
      if (agyRecord.task_token !== token || (row.task_id && agyRecord.task_id !== row.task_id)) {
        throw new Error('TASK_DISPATCH_RUNTIME_IDENTITY_MISMATCH');
      }
      let runnerStopped = false;
      if (Number.isSafeInteger(agyRecord.runner_pid) && agyRecord.runner_pid > 0) {
        try { process.kill(agyRecord.runner_pid, 0); }
        catch (error) { runnerStopped = error.code === 'ESRCH'; }
      }
      const completed = Date.parse(agyRecord.completed_at || '');
      const started = Date.parse(agyRecord.started_at || '');
      const agyNotSubmitted = agyRecord.schema_version === 1 && agyRecord.executor === 'agy-cli' &&
        agyRecord.status === 'FAILED_NOT_SUBMITTED' && agyRecord.submission_state === 'NOT_SUBMITTED' &&
        agyRecord.no_retry === true && runnerStopped && Number.isFinite(started) &&
        Number.isFinite(completed) && completed >= started &&
        typeof agyRecord.error_code === 'string' && agyRecord.error_code.length > 0;
      if (!agyNotSubmitted) return true;
    }
  }
  const runtimeFile = path.join(dataRoot, 'state', 'dispatch-auto-runtime', `${token}.json`);
  const runtime = readSafeJsonRecord(runtimeFile);
  if (runtime && (runtime.task_token !== token || (row.task_id && runtime.task_id !== row.task_id)))
    throw new Error('TASK_DISPATCH_RUNTIME_IDENTITY_MISMATCH');
  // A recorded spawn failure is explicit evidence that the detached Worker
  // did not start. Preserve the no-retry task disposition without calling it
  // an active writer.
  const workerSpawnFailed = runtime?.status === 'SPAWN_FAILED_NO_RETRY' && runtime.no_retry === true &&
    runtime.supervisor_pid == null && typeof runtime.failed_at === 'string' && runtime.failed_at.length > 0;
  if (runtime && !workerSpawnFailed) return true;
  const intentFile = path.join(dataRoot, 'state', 'dispatch-auto', `${token}.json`);
  if (!workerSpawnFailed && fs.existsSync(intentFile)) return true;
  const journalFile = path.join(dataRoot, 'state', 'cursor-focus-free', `${token}.json`);
  const journal = readSafeJsonRecord(journalFile);
  if (journal?.task_token === token && (!row.task_id || journal.task_id === row.task_id) &&
    (journal.state === 'CONFIRMED' || Boolean(journal.submit_intent_at))) return true;
  const claimsDir = path.join(dataRoot, 'state', 'cursor-wake-event-claims');
  try {
    for (const name of fs.readdirSync(claimsDir).filter(entry => entry.endsWith('.json'))) {
      const claim = readSafeJsonRecord(path.join(claimsDir, name));
      if (claim?.task_token === token && (!row.task_id || claim.task_id === row.task_id)) return true;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return false;
}

function hasVerifiedUnknownArchive(dataRoot, taskId, token, options = {}) {
  if (!token) return false;
  try {
    const archiveFile = path.join(dataRoot, 'state', 'cursor-wake-binding-archives', `${token}.json`);
    const snapshotFile = path.join(dataRoot, 'state', 'cursor-wake-bindings', `${token}.json`);
    const archiveStat = fs.lstatSync(archiveFile);
    const snapshotStat = fs.lstatSync(snapshotFile);
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.size > 128 * 1024 ||
        !snapshotStat.isFile() || snapshotStat.isSymbolicLink() || snapshotStat.size > 64 * 1024) return false;
    const archive = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
    const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    const binding = snapshot?.binding;
    if (archive?.authorization?.source !== undefined && archive.authorization.source !== 'USER_DIRECT') return false;
    if (archive?.operator_observation !== undefined && archive.operator_observation?.status !== 'USER_CONFIRMED_STOPPED') return false;
    if (options.requireStrictArchive && (archive?.authorization?.source !== 'USER_DIRECT' ||
        archive?.operator_observation?.status !== 'USER_CONFIRMED_STOPPED')) return false;
    const metaOk = archive?.schema_version === 1 && archive.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
      typeof archive.task_id === 'string' && archive.task_id.length > 0 &&
      (!taskId || archive.task_id === taskId) && archive.task_id === snapshot?.task_id &&
      archive.task_token === token && archive.delivery_outcome === 'UNKNOWN' &&
      archive.no_retry === true && archive.authorization?.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' &&
      typeof archive.archived_at === 'string' && typeof archive.binding_sha256 === 'string' &&
      /^[a-f0-9]{64}$/i.test(archive.binding_sha256) && archive.source_snapshot &&
      snapshot?.schema_version === 1 && snapshot.scope_version === 1 && snapshot.record_kind === 'BINDING_SNAPSHOT' &&
      (!taskId || snapshot.task_id === taskId) && snapshot.task_id === archive.task_id &&
      snapshot.task_token === token && snapshot.workspace === archive.workspace &&
      binding?.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' && binding.no_retry === true &&
      binding.task_id === archive.task_id && binding.task_token === token && binding.expected_workspace === archive.workspace &&
      binding.operator_archived_at === archive.archived_at &&
      binding.operator_archive_sha256 === bindingDigest(archive);
    if (!metaOk) return false;
    const sourceMap = {
      task: path.join(dataRoot, 'tasks', `${token}.json`),
      dispatch_intent: path.join(dataRoot, 'state', 'dispatch-auto', `${token}.json`),
      runtime: path.join(dataRoot, 'state', 'dispatch-auto-runtime', `${token}.json`),
      worker_log: path.join(dataRoot, 'logs', 'dispatch-workers', `${token}.log`),
      dispatch_receipt: path.join(dataRoot, 'dispatches', `${token}.json`)
    };
    const crypto = require('node:crypto');
    for (const [key, expected] of Object.entries(archive.source_snapshot?.sources || {})) {
      if (!expected || typeof expected !== 'object' || !sourceMap[key]) continue;
      if (expected.present === false) {
        if (fs.existsSync(sourceMap[key])) return false;
        continue;
      }
      if (expected.present === true) {
        const st = fs.lstatSync(sourceMap[key]);
        if (!st.isFile() || st.isSymbolicLink() || st.size > 8 * 1024 * 1024) return false;
        const bytes = fs.readFileSync(sourceMap[key]);
        const sha = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
        if (expected.size_bytes !== bytes.length || String(expected.sha256 || '').toUpperCase() !== sha) return false;
      }
    }
    if (archive.stopped_unbound_send_evidence) {
      const recovery = require('./runtime-admission-recovery.js');
      const checks = { inventory: recovery.inventory, signalAbsent: recovery.signalAbsent, ...(options.archivedSendChecks || {}) };
      const pids = [archive.stopped_unbound_send_evidence.runner_pid, archive.stopped_unbound_send_evidence.supervisor_pid]
        .filter((p) => p !== undefined && p !== null);
      if (!pids.length || pids.some((p) => !Number.isSafeInteger(p) || p < 1)) return false;
      for (const pid of [...new Set(pids)]) {
        const inv = checks.inventory(pid);
        if (!inv || inv.complete !== true || inv.matches !== 0 || checks.signalAbsent(pid) !== true) return false;
      }
      if (typeof checks.taskProcessAbsent === 'function' && checks.taskProcessAbsent(token) !== true) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isWithin(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function inspectActiveTasks(dataRoot, options = {}) {
  const byState = {};
  const errors = [];
  const tasks = [];
  const seen = new Map();
  const stateByToken = new Map();
  const archivedTokens = new Set();
  const stateDir = path.join(dataRoot, 'state');
  if (options.transaction) {
    try {
      const handover = require('./runtime-disaster-recovery.js').bound(dataRoot, options.transaction);
      if (handover) for (const task of handover.tasks) archivedTokens.add(task.task_token);
    } catch { errors.push('DISASTER_HANDOVER_BINDING_INVALID'); }
  }
  const isolation = legacyTaskIsolation.read(dataRoot);
  if (isolation.status === 'INVALID') errors.push('LEGACY_TASK_ISOLATION_RECORD_INVALID');
  if (isolation.status === 'VALID' && legacyTaskIsolation.isBound(dataRoot, isolation.record)) {
    for (const token of isolation.tokens) archivedTokens.add(token);
  } else if (isolation.status === 'VALID') errors.push('LEGACY_TASK_ISOLATION_TRANSACTION_UNBOUND');
  if (options.transaction) {
    for (const token of legacyTaskIsolation.verifiedSupplementalTokensForTransaction(dataRoot, options.transaction, options)) {
      archivedTokens.add(token);
    }
  }

  // Per-task state records are the current lifecycle source. Batch ledgers
  // retain the state captured when a batch was written and can lag later
  // collector transitions. A disagreement is therefore not itself a
  // conflict; an unreadable or identity-conflicting state record still is.
  try {
    for (const name of fs.readdirSync(stateDir).filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      // This dated file family is an event archive, not a task lifecycle
      // record. It can be malformed without making the active-task set
      // ambiguous because task-state files are keyed by exact task token.
      if (/^historical-root-event-archive-\d{8}\.json$/i.test(name)) continue;
      let record;
      try { record = JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8')); }
      catch { errors.push('TASK_STATE_SCAN_FAILED'); continue; }
      // The armed Cursor wake binding also carries a task_token, but is not a
      // lifecycle state record and intentionally has its own fixed filename.
      if (record?.state === 'ARMED' && record?.task_id && record?.expected_workspace) continue;
      if (name === 'cursor-wake-binding.json' && record?.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY') {
        if (hasVerifiedUnknownArchive(dataRoot, record.task_id, record.task_token, options)) archivedTokens.add(record.task_token);
        else errors.push('OPERATOR_BINDING_ARCHIVE_RECORD_INVALID');
        continue;
      }
      let token;
      try { token = rowToken(record); } catch { errors.push('TASK_STATE_IDENTITY_INVALID'); continue; }
      if (!token) continue; // e.g. non-task runtime bindings in state/.
      if (archivedTokens.has(token)) continue;
      if (name.slice(0, -5) !== token) {
        // A prior task-state copy may carry the same token under a historical
        // filename. The exact token-named file is authoritative; ignore the
        // alias only when that canonical record is readable and identity
        // compatible. Otherwise preserve the mismatch as a fail-closed error.
        let canonical = null;
        try {
          const canonicalFile = path.join(stateDir, `${token}.json`);
          const stat = fs.lstatSync(canonicalFile);
          if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 1024 * 1024) {
            canonical = JSON.parse(fs.readFileSync(canonicalFile, 'utf8'));
          }
        } catch {}
        let canonicalToken = null;
        try { canonicalToken = rowToken(canonical); } catch {}
        if (canonicalToken === token &&
            (!record.task_id || !canonical.task_id || record.task_id === canonical.task_id)) continue;
        errors.push('TASK_STATE_FILENAME_IDENTITY_MISMATCH');
      }
      const state = String(record.state || '').toUpperCase();
      if (!state) { errors.push('TASK_STATE_VALUE_MISSING'); continue; }
      if (!ACTIVE_TASK_STATES.has(state) && !TERMINAL_TASK_STATES.has(state) && state !== 'READY') {
        errors.push('TASK_STATE_VALUE_UNKNOWN');
      }
      if (stateByToken.has(token) && stateByToken.get(token) !== state) {
        errors.push('TASK_STATE_SOURCE_MISMATCH');
        continue;
      }
      stateByToken.set(token, state);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push('TASK_STATE_SCAN_FAILED');
  }

  const add = (row) => {
    let token;
    try { token = rowToken(row); } catch { errors.push('TASK_TOKEN_IDENTITY_INVALID'); return; }
    if (!token) { errors.push('OPEN_TASK_TOKEN_MISSING'); return; }
    if (archivedTokens.has(token)) return;
    if (hasVerifiedUnknownArchive(dataRoot, row.task_id, token, options)) {
      archivedTokens.add(token);
      return;
    }
    let state = stateByToken.get(token) || String(row.state || '').toUpperCase();
    if (!state) {
      // An open batch row is only registration. Do not synthesize RUNNING from
      // batch membership: prepare/preflight can legitimately stop before any
      // durable send intent or Worker receipt exists.
      try {
        state = hasDurableDispatchEvidence(dataRoot, row)
          ? 'DISPATCHED' : 'BATCH_REGISTERED_NOT_DISPATCHED';
      } catch {
        errors.push('TASK_DISPATCH_EVIDENCE_SCAN_FAILED');
        state = 'DISPATCH_EVIDENCE_UNKNOWN';
      }
    }
    if (seen.has(token)) {
      return;
    }
    seen.set(token, state);
    if (ACTIVE_TASK_STATES.has(state)) {
      byState[state] = (byState[state] || 0) + 1;
      tasks.push({ task_id: typeof row.task_id === 'string' ? row.task_id : null,
        task_token: token, state });
    }
    else if (!TERMINAL_TASK_STATES.has(state) && state !== 'READY' &&
      !REGISTERED_TASK_STATES.has(state)) errors.push('OPEN_TASK_STATE_UNKNOWN');
  };

  try {
    for (const item of canonicalBatchFiles(dataRoot)) {
      if (!['OPEN', 'RUNNING'].includes(item.ledger.status)) continue;
      for (const row of item.ledger.tasks) {
        if (row?.resolution || row?.result) continue;
        add(row);
      }
    }
  } catch {
    errors.push('CANONICAL_TASK_LEDGER_SCAN_FAILED');
  }

  const legacyDir = path.join(dataRoot, 'batches');
  try {
    for (const name of fs.readdirSync(legacyDir).filter((entry) => entry.toLowerCase().endsWith('.json'))) {
      const file = path.join(legacyDir, name);
      let batch;
      try { batch = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch { errors.push('LEGACY_TASK_LEDGER_SCAN_FAILED'); continue; }
      if (!batch || !['OPEN', 'RUNNING'].includes(batch.status) || !Array.isArray(batch.workers)) continue;
      for (const row of batch.workers) {
        if (row?.resolution || row?.result) continue;
        add(row);
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push('LEGACY_TASK_LEDGER_SCAN_FAILED');
  }

  for (const [token, state] of stateByToken) {
    if (archivedTokens.has(token) || hasVerifiedUnknownArchive(dataRoot, null, token, options)) continue;
    if (ACTIVE_TASK_STATES.has(state) && !seen.has(token)) add({ task_token: token, state });
  }
  return { count: Object.values(byState).reduce((sum, count) => sum + count, 0), by_state: byState,
    tasks: tasks.sort((a,b)=>a.task_token.localeCompare(b.task_token)), errors };
}

function inspectRuntimePathScope(options = {}) {
  const codeRoot = path.resolve(options.codeRoot || paths.CODE_ROOT);
  const dataRoot = path.resolve(options.dataRoot || paths.DATA_ROOT);
  const traceRoot = path.resolve(options.traceRoot || paths.TRACE_ROOT);
  const projectsRoot = path.resolve(options.projectsRoot || paths.PROJECTS_ROOT);
  const services = options.services || runtimeServices.SERVICES;
  const hookFile = options.hookFile || path.join(codeRoot, '.cursor', 'hooks.json');
  const errors = [];
  const serviceScopes = [];
  const activeTasks = options.activeTasks || inspectActiveTasks(dataRoot);
  let maintenance;
  try { maintenance = runtimeQuiescence.inspect(dataRoot, options); }
  catch { maintenance = { state: 'UNKNOWN', admission: 'UNKNOWN', cutover_ready: false }; }
  if (maintenance.state === 'DRAINING') errors.push('RUNTIME_QUIESCENCE_IN_PROGRESS');
  if (maintenance.state === 'UNKNOWN' || maintenance.admission === 'UNKNOWN') errors.push('RUNTIME_QUIESCENCE_STATE_UNKNOWN');
  if (maintenance.active_send_records > 0 || maintenance.running_receiver_claims > 0 ||
      maintenance.unmatched_send_intents > 0 || (maintenance.active_agy_executions || 0) > 0) errors.push('RUNTIME_WORK_IN_FLIGHT');
  if (maintenance.unreadable_send_records > 0 || maintenance.unreadable_send_intents > 0 ||
      maintenance.unreadable_receiver_claims > 0 || (maintenance.unreadable_agy_executions || 0) > 0) errors.push('RUNTIME_WORK_STATE_UNKNOWN');
  if (activeTasks.count > 0) errors.push('ACTIVE_TASKS_PRESENT');
  if (activeTasks.errors?.length) errors.push('ACTIVE_TASK_SCAN_NOT_CLEAR');

  if (!options.allowConfiguredRootOverrides) {
    const defaults = {
      CONTROLLER_LOOP_ROOT: path.join(os.homedir(), '.cursor', 'controller-loop'),
      CONTROLLER_LOOP_TRACE_ROOT: path.join(os.homedir(), '.cursor', 'agent-traces'),
      CONTROLLER_LOOP_PROJECTS_ROOT: path.join(os.homedir(), '.cursor', 'projects')
    };
    for (const [name, expected] of Object.entries(defaults)) {
      const value = (options.env || process.env)[name];
      if (value && path.resolve(value) !== path.resolve(expected)) errors.push(`UNVERIFIED_ROOT_OVERRIDE:${name}`);
    }
  }

  if (codeRoot === dataRoot || isWithin(codeRoot, dataRoot) || isWithin(dataRoot, codeRoot)) {
    errors.push('CODE_AND_DATA_ROOT_MUST_BE_SEPARATE');
  }
  const externalRoots = [traceRoot, projectsRoot];
  if (externalRoots.some((root) => isWithin(codeRoot, root) || isWithin(root, codeRoot) ||
      isWithin(dataRoot, root) || isWithin(root, dataRoot))) {
    errors.push('CURSOR_ROOT_OVERLAPS_PROJECT_OR_RUNTIME_ROOT');
  }

  for (const service of services) {
    const source = path.resolve(codeRoot, service.source);
    const legacy = path.resolve(dataRoot, service.legacy);
    const pidFile = path.resolve(dataRoot, service.pid_file);
    if (!isWithin(codeRoot, source)) errors.push(`SERVICE_SOURCE_OUTSIDE_CODE_ROOT:${service.id}`);
    if (!isWithin(dataRoot, legacy)) errors.push(`LEGACY_ENTRY_OUTSIDE_DATA_ROOT:${service.id}`);
    if (!isWithin(dataRoot, pidFile)) errors.push(`PID_FILE_OUTSIDE_DATA_ROOT:${service.id}`);
    serviceScopes.push({
      id: service.id,
      repository_entry: source,
      legacy_entry: legacy,
      pid_file: pidFile,
      log_root: path.join(dataRoot, 'logs')
    });
  }

  let hook;
  try {
    hook = JSON.parse(fs.readFileSync(hookFile, 'utf8'));
  } catch {
    errors.push('CURSOR_HOOK_CONFIG_UNREADABLE');
  }
  for (const hookName of ['afterAgentResponse', 'stop', 'sessionEnd']) {
    const hookRows = hook?.hooks?.[hookName];
    if (!Array.isArray(hookRows) || hookRows.length !== 1) {
      errors.push('CURSOR_HOOK_ENTRY_NOT_EXACTLY_ONE');
      continue;
    }
    const command = String(hookRows[0]?.command || '').trim().replace(/\s+/g, ' ');
    const match = command.match(/^(?:node|node\.exe)\s+(.+)$/i);
    if (!match) {
      errors.push('CURSOR_HOOK_COMMAND_UNSUPPORTED');
      continue;
    }
    const hookEntry = path.resolve(codeRoot, match[1].replace(/^"|"$/g, ''));
    if (!isWithin(codeRoot, hookEntry) || hookEntry !== path.join(codeRoot, 'src', 'watchers', 'cursor-lifecycle-hook.js')) {
      errors.push('CURSOR_HOOK_ENTRY_OUTSIDE_APPROVED_CODE_ROOT');
    }
  }

  let binding = options.binding;
  if (!Object.prototype.hasOwnProperty.call(options, 'binding')) {
    const leases = poolStore.configPath(dataRoot) && fs.existsSync(poolStore.configPath(dataRoot))
      ? poolStore.readLeases(dataRoot).filter(l => ['ACTIVE', 'RESERVED'].includes(l.state)) : [];
    const activeTaskBindings = leases.map(l => {
      try { return readActiveBindingForTask(dataRoot, l.task_token); } catch { return null; }
    }).filter(Boolean);
    binding = activeTaskBindings.length === 1 ? activeTaskBindings[0] :
      (activeTaskBindings.length > 1 ? { state: 'ARMED', multi_task: true, task_count: activeTaskBindings.length } : null);
    if (!binding) {
      try { binding = readActiveBindingForTask(dataRoot, options.task_token); }
      catch (error) { if (error.code !== 'ENOENT') errors.push('ACTIVE_BINDING_UNREADABLE'); binding = null; }
    }
  }
  const activeBinding = binding?.state === 'ARMED' && !binding.multi_task;
  if (activeBinding && path.resolve(String(binding.expected_workspace || '')) !== codeRoot) {
    errors.push('ACTIVE_BINDING_WORKSPACE_OUTSIDE_PROJECT_ROOT');
  }
  if (binding?.multi_task) {
    // Each active lease is validated by its own task-scoped binding; the
    // global pointer cannot outlaw a different live workspace.
    for (const item of (options.activeBindings || [])) {
      if (item?.state === 'ARMED' && path.resolve(String(item.expected_workspace || '')) &&
          path.resolve(String(item.expected_workspace)) !== codeRoot &&
          !activeTasks.tasks.some(t => t.task_token === item.task_token))
        errors.push('ACTIVE_BINDING_WORKSPACE_OUTSIDE_PROJECT_ROOT');
    }
  }
  if (activeBinding && (!binding.task_id || !binding.task_token || !binding.conversation_id ||
      (['BuildComplete', 'BuildAnomaly'].includes(binding.phase) && !binding.generation_id))) {
    errors.push('ACTIVE_BINDING_IDENTITY_INCOMPLETE');
  }

  return {
    ok: errors.length === 0,
    method: 'REGISTERED_RUNTIME_PATHS_AND_PROJECT_HOOK_CONFIGURATION',
    limitation: 'This checks configured entry points and declared roots; it is not operating-system syscall tracing.',
    roots: {
      code: { path: codeRoot, access: 'READ_ONLY_DURING_SWITCH' },
      runtime_data: { path: dataRoot, access: 'READ_WRITE' },
      cursor_traces: { path: traceRoot, access: 'READ_ONLY' },
      cursor_projects: { path: projectsRoot, access: 'READ_ONLY_DIRECTORY_DISCOVERY_AND_BOUND_TRANSCRIPT' }
    },
    hook_file: hookFile,
    active_binding: activeBinding ? {
      state: 'ARMED',
      workspace_matches_code_root: path.resolve(String(binding.expected_workspace || '')) === codeRoot,
      task_bound: !!binding.task_id && !!binding.task_token,
      conversation_bound: !!binding.conversation_id,
      generation_bound: !!binding.generation_id
    } : { state: binding ? 'NON_ARMED' : 'ABSENT' },
    active_tasks: activeTasks,
    maintenance,
    operations: [
      { component: 'start/rollback scripts', reads: ['CODE_ROOT configuration', 'DATA_ROOT PID and legacy entries'], writes: ['DATA_ROOT PID and logs'], process_control: true },
      { component: 'watchdogs and hook consumer', reads: ['DATA_ROOT task/binding records', 'TRACE_ROOT trace/handoff candidates (read-only; task filters apply where identity is available)', 'PROJECTS_ROOT directory discovery and exact transcript lookup'], writes: ['DATA_ROOT records only'], process_control: false }
    ],
    services: serviceScopes,
    errors
  };
}

module.exports = { isWithin, inspectActiveTasks, inspectRuntimePathScope, hasVerifiedUnknownArchive };
