'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const quiescence = require('./runtime-quiescence.js');
const runtimeServices = require('./runtime-services.js');
const runtimePathScope = require('./runtime-path-scope.js');
const terminalEvidence = require('./cursor-terminal-evidence.js');
const legacyTaskIsolation = require('./runtime-legacy-task-isolation.js');
const cursorProcessInventory = require('./cursor-process-inventory.js');
const archivedStoppedSend = require('./archived-stopped-send.js');
const observerOwnership = require('./runtime-observer-ownership.js');
const { CODE_ROOT } = require('./paths.js');

const SCOPE = 'REGISTERED_RUNTIME_SERVICES_AND_EXISTING_DATA_ROOT';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 5000;
// The live runtime record set is about 77 MB across canonical directories.
// Keep a bounded snapshot while accommodating that already-existing dataset.
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const REFRESHABLE_TELEMETRY = new Set([
  'state/controller-watchdog/tracker.json',
  'state/controller-watchdog/last-inspection.json',
  'state/controller-runtime-health-last.json'
]);
const EXCLUDED = new Set(['state/runtime-maintenance.json',
  'state/runtime-maintenance-control.lock','state/runtime-maintenance-admission.lock',
  'state/legacy-task-isolation.json']);

function validMaintenanceId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function transactionPath(root, maintenanceId) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  return path.join(root, 'state', 'runtime-maintenance-transactions', maintenanceId + '.json');
}

function readTransaction(root, maintenanceId) {
  const file = transactionPath(root, maintenanceId);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) {
      throw Error('MAINTENANCE_TRANSACTION_INVALID');
    }
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.schema_version !== 1 || typeof value.maintenance_id !== 'string' ||
        value.scope !== SCOPE || !Array.isArray(value.record_manifest)) {
      throw Error('MAINTENANCE_TRANSACTION_INVALID');
    }
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.message === 'MAINTENANCE_TRANSACTION_INVALID') throw error;
    throw Error('MAINTENANCE_TRANSACTION_INVALID');
  }
}

function hashRegularFileBounded(filePath, expectedSize) {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(65536);
  const fd = fs.openSync(filePath, 'r');
  let readTotal = 0;
  try {
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      readTotal += n;
      if (readTotal > expectedSize) throw Error('LIMIT');
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  if (readTotal !== expectedSize) throw Error('LIMIT');
  return hash.digest('hex');
}

function listActiveObserverStopFences(root) {
  const dir = path.join(root, 'state', 'runtime-observer-ownership');
  let names;
  try {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return ['OBSERVER_OWNERSHIP_DIR_INVALID'];
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.stop.json')).sort();
  } catch (error) {
    return error.code === 'ENOENT' ? [] : ['OBSERVER_OWNERSHIP_SCAN_FAILED'];
  }
  return names;
}

function createAgyPidAliveProbe() {
  const cache = new Map();
  return (pid, _record, terminalMs) => {
    if (!Number.isSafeInteger(pid) || pid < 1) return null;
    try { process.kill(pid, 0); }
    catch (error) { return error.code === 'ESRCH' ? false : null; }
    if (process.platform !== 'win32' || !Number.isFinite(terminalMs)) return true;
    try {
      let inv = cache.get(pid);
      if (!inv) {
        inv = require('./runtime-admission-recovery.js').inventory(pid);
        cache.set(pid, inv);
      }
      if (inv?.complete !== true) return null;
      if (inv.matches === 0) return false;
      const createdMs = Date.parse(inv.created || '');
      if (inv.matches === 1 && Number.isFinite(createdMs) && createdMs > terminalMs) return false;
      return true;
    } catch {
      return null;
    }
  };
}

function quiescenceInspectOptions(options = {}) {
  return {
    isPidAlive: typeof options.isPidAlive === 'function' ? options.isPidAlive : createAgyPidAliveProbe()
  };
}

function recordManifest(root) {
  const records = [];
  let unreadable = 0;
  let totalBytes = 0;
  for (const directory of runtimeServices.CANONICAL_RECORD_DIRS) {
    const base = path.join(root, directory);
    let names;
    try {
      const baseStat = fs.lstatSync(base);
      if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) { unreadable++; continue; }
      names = fs.readdirSync(base).sort();
    }
    catch (error) { if (error.code === 'ENOENT') continue; unreadable++; continue; }
    const stack = names.map((name) => ({ absolute: path.join(base, name), relative: path.join(directory, name) }));
    while (stack.length) {
      const item = stack.pop();
      try {
        const relative = item.relative.replace(/\\/g, '/');
        const stat = fs.lstatSync(item.absolute);
        if (stat.isSymbolicLink()) throw Error('INVALID');
        if (EXCLUDED.has(relative) || relative.startsWith('state/runtime-maintenance-transactions/') ||
            relative.startsWith('state/runtime-service-attestations/') ||
            /^state\/runtime-observer-ownership\/(controller-activity-watchdog|late-handoff-reconciler|long-running-watch)\.(owner|stop|[0-9a-f-]{36}\.(version|stopped))\.json$/i.test(relative) ||
            relative.startsWith('state/cursor-terminal-evidence/')) continue;
        if (stat.isDirectory()) {
          for (const name of fs.readdirSync(item.absolute).sort()) stack.push({
            absolute: path.join(item.absolute, name), relative: path.join(item.relative, name)
          });
          continue;
        }
        if (!stat.isFile() || stat.size > 8 * 1024 * 1024 || totalBytes + stat.size > MAX_TOTAL_BYTES ||
            records.length >= MAX_RECORDS) throw Error('LIMIT');
        totalBytes += stat.size;
        records.push({ key_sha256: digest(relative), content_sha256: hashRegularFileBounded(item.absolute, stat.size) });
      } catch { unreadable++; }
    }
  }
  records.sort((a, b) => a.key_sha256.localeCompare(b.key_sha256));
  return { records, unreadable, digest: unreadable ? null : digest(JSON.stringify(records)) };
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hookFenceConfigured() {
  try {
    const file = path.join(CODE_ROOT, '.cursor', 'hooks.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) return false;
    const hooks = JSON.parse(fs.readFileSync(file, 'utf8')).hooks || {};
    return ['afterAgentResponse', 'stop', 'sessionEnd'].every(name =>
      Array.isArray(hooks[name]) && hooks[name].some(entry =>
        entry.command === 'node src/watchers/cursor-lifecycle-hook.js'));
  } catch { return false; }
}

function serviceRegistryDigest() {
  return digest(JSON.stringify(runtimeServices.SERVICES.map((service) => ({
    id: service.id, source: service.source, legacy: service.legacy, pid_file: service.pid_file
  }))));
}

function observeProcesses(processProbe) {
  try {
    const value = processProbe();
    if (!value || typeof value !== 'object') return { status: 'UNKNOWN', services: [] };
    return {
      status: value.process_inventory_status === 'COMPLETE' ? 'COMPLETE' : 'INCOMPLETE',
      services: Array.isArray(value.services) ? value.services.map((entry) => ({
        id: String(entry.id || '').slice(0, 80),
        status: ['IDENTIFIED_RUNNING','PROVEN_ABSENT','UNKNOWN','MULTIPLE_MATCHES'].includes(entry.probe_status)
          ? entry.probe_status : 'UNKNOWN',
        pid: Number.isInteger(entry.pid) ? entry.pid : null,
        started_at: typeof entry.started_at === 'string' ? entry.started_at : null,
        from_repo: entry.from_repo === true,
        from_other_root: entry.from_other_root === true,
        match_scope: typeof entry.match_scope === 'string' ? entry.match_scope : null,
        cooperative_stop_supported: observerOwnership.IDS.has(String(entry.id || '')),
        observer_ownership: entry.observer_ownership || null,
        runtime_version: entry.runtime_version || { status: 'UNKNOWN' }
      })) : []
    };
  } catch (error) {
    return { status: 'INCOMPLETE', services: [], error_code: String(error.code || 'PROCESS_PROBE_FAILED')
      .replace(/[^A-Z0-9_]/g, '').slice(0, 48) };
  }
}

function prepare(root, { maintenanceId, authorizationReference, operator = 'operator',
  processProbe = require('./cutover-cli.js').processes, isPidAlive, now = () => new Date() } = {}) {
  if (typeof maintenanceId !== 'string' || !maintenanceId) throw Error('RUNTIME_QUIESCENCE_ID_REQUIRED');
  if (typeof authorizationReference !== 'string' || !/^[A-Z0-9][A-Z0-9._:-]{2,95}$/.test(authorizationReference)) {
    throw Error('MAINTENANCE_AUTHORIZATION_REFERENCE_REQUIRED');
  }
  const lock = quiescence.acquireMaintenanceControl(root, 'maintenance-transaction-prepare');
  try {
    const state = quiescence.readState(root);
    if (!state || state.state !== 'DRAINING') throw Error('RUNTIME_NOT_QUIESCING');
    if (state.maintenance_id !== maintenanceId) throw Error('RUNTIME_QUIESCENCE_ID_MISMATCH');
    const previous = readTransaction(root, maintenanceId);
    if (previous) {
      if (previous.maintenance_id !== maintenanceId ||
          previous.authorization_reference !== authorizationReference || previous.scope !== SCOPE) {
        throw Error('MAINTENANCE_TRANSACTION_CONFLICT');
      }
      return { ...previous, idempotent: true };
    }
    const manifest = recordManifest(root);
    if (manifest.unreadable > 0 || !manifest.digest) throw Error('MAINTENANCE_RECORD_SNAPSHOT_UNREADABLE');
    const confirmation = recordManifest(root);
    if (confirmation.unreadable > 0 || confirmation.digest !== manifest.digest) {
      throw Error('MAINTENANCE_RECORD_SNAPSHOT_UNSTABLE');
    }
    const timestamp = now().toISOString();
    const transaction = {
      schema_version: 1,
      transaction_id: crypto.randomUUID(),
      maintenance_id: maintenanceId,
      supersedes_maintenance_id: state.supersedes_maintenance_id || null,
      scope: SCOPE,
      service_ids: runtimeServices.SERVICES.map((service) => service.id),
      service_registry_sha256: serviceRegistryDigest(),
      operator: String(operator || 'operator').slice(0, 80),
      authorization_reference: authorizationReference,
      authorization_reference_status: 'RECORDED_NOT_INDEPENDENTLY_VERIFIED',
      phase: 'PREPARED_NOT_QUIESCENT',
      prepared_at: timestamp,
      record_manifest: manifest.records,
      record_manifest_digest: manifest.digest,
      record_count: manifest.records.length,
      intent_count: quiescence.inspect(root, quiescenceInspectOptions({ isPidAlive })).send_intent_records,
      process_observation: observeProcesses(processProbe),
      cursor_stop_proof: 'UNAVAILABLE_NO_SUPPORTED_PROVIDER',
      shared_ui_lease: 'UNPROBED',
      late_event_fence: 'UNPROVEN',
      rollback_policy: 'BEFORE_FIRST_NEW_WRITE_RESTORE_PRIOR_RUNTIME; AFTER_FIRST_NEW_WRITE_PRESERVE_AND_RECONCILE_NEW_RUN_EVIDENCE_FIRST'
    };
    quiescence.writeAtomic(transactionPath(root, maintenanceId), transaction);
    return transaction;
  } finally { lock.release(); }
}

function refreshTelemetrySnapshot(root, { maintenanceId, confirmation,
  processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = cursorProcessInventory.inspect, isPidAlive, now = () => new Date() } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  if (confirmation !== 'REFRESH_KNOWN_RUNTIME_TELEMETRY') throw Error('MAINTENANCE_TELEMETRY_REFRESH_CONFIRMATION_REQUIRED');
  const lock = quiescence.acquireMaintenanceControl(root, 'maintenance-telemetry-snapshot-refresh');
  try {
    const transaction = readTransaction(root, maintenanceId);
    if (!transaction || transaction.phase !== 'PREPARED_NOT_QUIESCENT' || transaction.new_runtime_admission_opened_at) {
      throw Error('MAINTENANCE_TRANSACTION_NOT_REFRESHABLE');
    }
    const latch = quiescence.inspect(root, quiescenceInspectOptions({ isPidAlive }));
    if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId ||
        latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
        latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents ||
        latch.active_agy_executions || latch.unreadable_agy_executions ||
        latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
    let services;
    try { services = processProbe(); } catch { throw Error('MAINTENANCE_SERVICE_INVENTORY_INCOMPLETE'); }
    const expected = runtimeServices.SERVICES.map((service) => service.id).sort();
    const rows = Array.isArray(services?.services) ? services.services : [];
    if (services?.process_inventory_status !== 'COMPLETE' ||
        JSON.stringify(rows.map((row) => row.id).sort()) !== JSON.stringify(expected) ||
        rows.some((row) => !['IDENTIFIED_RUNNING', 'PROVEN_ABSENT'].includes(row.probe_status))) {
      throw Error('MAINTENANCE_SERVICE_IDENTITY_UNVERIFIED');
    }
    let cursor;
    try { cursor = cursorProcessProbe(); } catch { throw Error('MAINTENANCE_CURSOR_PROCESS_INVENTORY_INCOMPLETE'); }
    if (!cursorProcessInventory.isQuiescent(cursor)) throw Error('MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT');
    const current = recordManifest(root);
    if (current.unreadable || !current.digest) throw Error('MAINTENANCE_RECORD_SNAPSHOT_UNREADABLE');
    const previous = new Map(transaction.record_manifest.map((record) => [record.key_sha256, record.content_sha256]));
    const next = new Map(current.records.map((record) => [record.key_sha256, record.content_sha256]));
    const allowedKeys = new Set(Array.from(REFRESHABLE_TELEMETRY, (relative) => digest(relative)));
    const changed = new Set();
    for (const [key, value] of previous) if (!next.has(key) || next.get(key) !== value) changed.add(key);
    for (const key of next.keys()) if (!previous.has(key)) changed.add(key);
    if (Array.from(changed).some((key) => !allowedKeys.has(key))) throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
    if (changed.size === 0) return { ...transaction, idempotent: true, refreshed_record_count: 0 };
    const refresh = { observed_at: now().toISOString(), previous_manifest_digest: transaction.record_manifest_digest,
      refreshed_manifest_digest: current.digest, refreshed_key_sha256: Array.from(changed).sort(),
      reason: 'KNOWN_VOLATILE_RUNTIME_TELEMETRY_ONLY' };
    const updated = { ...transaction, record_manifest: current.records,
      record_manifest_digest: current.digest, record_count: current.records.length,
      manifest_refreshes: [...(Array.isArray(transaction.manifest_refreshes) ? transaction.manifest_refreshes : []), refresh] };
    quiescence.writeAtomic(transactionPath(root, maintenanceId), updated);
    return { maintenance_id: maintenanceId, refreshed_key_count: changed.size,
      manifest_digest: current.digest, reason: refresh.reason, observed_at: refresh.observed_at };
  } finally { lock.release(); }
}

function maintenanceGate(root, maintenanceId, { processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = cursorProcessInventory.inspect, isPidAlive, archivedSendChecks } = {}) {
  const transaction = readTransaction(root, maintenanceId);
  if (!transaction) throw Error('MAINTENANCE_TRANSACTION_NOT_PREPARED');
  require('./runtime-disaster-recovery.js').assertHandoverReady(root, transaction);
  const probeOpts = quiescenceInspectOptions({ isPidAlive });
  const latch = quiescence.inspect(root, probeOpts);
  if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId) throw Error('MAINTENANCE_LATCH_NOT_BOUND');
  if (latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents) {
    throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
  }
  if ((latch.active_agy_executions || 0) > 0 || (latch.unreadable_agy_executions || 0) > 0) {
    throw Error('MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN');
  }
  const childExits = archivedStoppedSend.inspectArchivedChildExits(root, archivedSendChecks || {});
  if (childExits.unproven > 0) {
    throw Error('MAINTENANCE_ARCHIVED_CHILD_EXITS_NOT_PROVEN');
  }
  if (latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
  let processes;
  try { processes = processProbe(); } catch { throw Error('MAINTENANCE_SERVICE_INVENTORY_INCOMPLETE'); }
  const expected = runtimeServices.SERVICES.map((service) => service.id).sort();
  const rows = Array.isArray(processes?.services) ? processes.services : [];
  if (processes?.process_inventory_status !== 'COMPLETE' ||
      JSON.stringify(rows.map((row) => row.id).sort()) !== JSON.stringify(expected) ||
      rows.some((row) => !['IDENTIFIED_RUNNING', 'PROVEN_ABSENT'].includes(row.probe_status) ||
        row.probe_status === 'MULTIPLE_MATCHES' || row.from_other_root === true ||
        row.match_scope === 'OTHER_ROOT')) throw Error('MAINTENANCE_SERVICE_IDENTITY_UNVERIFIED');
  let cursor;
  try { cursor = cursorProcessProbe(); } catch { throw Error('MAINTENANCE_CURSOR_PROCESS_INVENTORY_INCOMPLETE'); }
  const activeTasks = runtimePathScope.inspectActiveTasks(root, {
    transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks
  });
  if (activeTasks.errors?.length) throw Error('MAINTENANCE_ACTIVE_TASK_SCAN_NOT_CLEAR');
  const activeTaskSessionEnds = terminalEvidence.inspectActiveTaskProofs(root, activeTasks);
  const taskScopedStopProven = activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent;
  if (!cursorProcessInventory.isQuiescent(cursor) && !taskScopedStopProven) {
    throw Error('MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT');
  }
  const manifest = recordManifest(root);
  if (manifest.unreadable || manifest.digest !== transaction.record_manifest_digest) {
    throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
  }
  return { transaction, latch, processes, cursor, manifest, activeTasks, activeTaskSessionEnds,
    taskScopedStopProven, childExits };
}

function recordSupplementalProof(root, { maintenanceId, authorizationReference, confirmation, taskToken,
  isPidAlive, archivedSendChecks, now = () => new Date() } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  if (typeof authorizationReference !== 'string' || !/^[A-Z0-9][A-Z0-9._:-]{2,95}$/i.test(authorizationReference)) {
    throw Error('MAINTENANCE_AUTHORIZATION_REFERENCE_REQUIRED');
  }
  if (confirmation !== 'RECORD_VERIFIED_SUPPLEMENTAL_TASK_PROOF_NO_RECORD_CHANGES') {
    throw Error('SUPPLEMENTAL_TASK_PROOF_CONFIRMATION_REQUIRED');
  }
  if (typeof taskToken !== 'string' || !/^[A-Za-z0-9_.-]{6,160}$/.test(taskToken)) {
    throw Error('TASK_TOKEN_INVALID');
  }
  const lock = quiescence.acquireMaintenanceControl(root, 'maintenance-supplemental-proof');
  try {
    const transaction = readTransaction(root, maintenanceId);
    if (!transaction || transaction.phase !== 'PREPARED_NOT_QUIESCENT' || transaction.new_runtime_admission_opened_at) {
      throw Error('MAINTENANCE_TRANSACTION_NOT_PREPARED');
    }
    if (transaction.authorization_reference !== authorizationReference) {
      throw Error('MAINTENANCE_AUTHORIZATION_REFERENCE_MISMATCH');
    }
    const probeOpts = quiescenceInspectOptions({ isPidAlive });
    const latch = quiescence.inspect(root, probeOpts);
    if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId) {
      throw Error('MAINTENANCE_LATCH_NOT_BOUND');
    }
    const evidence = legacyTaskIsolation.inspectSupplementalTaskEvidence(root, { task_token: taskToken }, {
      isPidAlive: probeOpts.isPidAlive, archivedSendChecks
    });
    if (!evidence.provable) {
      throw Error('SUPPLEMENTAL_TASK_PROOF_NOT_VERIFIED:' + (evidence.reason_code || 'UNPROVABLE'));
    }
    const proofRecord = legacyTaskIsolation.buildSupplementalProofRecord(transaction, evidence);
    const existingList = Array.isArray(transaction.supplemental_task_proofs) ? transaction.supplemental_task_proofs : [];
    const existingDigests = { ...(transaction.supplemental_proof_digests || {}) };
    const prior = existingList.find((item) => item.task_token === taskToken);
    if (prior) {
      if (prior.record_sha256 === proofRecord.record_sha256 &&
          existingDigests[taskToken] === proofRecord.record_sha256) {
        return { ...proofRecord, idempotent: true, records_modified: false };
      }
      throw Error('SUPPLEMENTAL_TASK_PROOF_CONFLICT');
    }
    const nextList = [...existingList, proofRecord];
    existingDigests[taskToken] = proofRecord.record_sha256;
    const updated = {
      ...transaction,
      supplemental_task_proofs: nextList,
      supplemental_proof_digests: existingDigests,
      last_supplemental_proof_bound_at: now().toISOString()
    };
    quiescence.writeAtomic(transactionPath(root, maintenanceId), updated);
    return { ...proofRecord, bound: true, records_modified: false };
  } finally { lock.release(); }
}

function preStop(root, options = {}) {
  const evidence = maintenanceGate(root, options.maintenanceId, options);
  return { ok: true, stage: 'PRE_STOP_PROVEN', maintenance_id: evidence.transaction.maintenance_id,
    registered_services: evidence.processes.services.map((row) => ({ id: row.id, status: row.probe_status,
      pid: Number.isInteger(row.pid) ? row.pid : null,
      started_at: typeof row.started_at === 'string' ? row.started_at : null })),
    cursor_process_tree: { status: evidence.cursor.status, process_count: evidence.cursor.process_count,
      root_count: evidence.cursor.root_count },
    cursor_task_generation_proof: evidence.taskScopedStopProven
      ? evidence.activeTaskSessionEnds.tasks.map((task) => ({ task_token: task.task_token,
        status: task.status, generation_id: task.generation_id, proof_sha256: task.proof_sha256 })) : [],
    send_records: 0, receiver_claims: 0,
    agy_executions: { active: evidence.latch.active_agy_executions || 0,
      unreadable: evidence.latch.unreadable_agy_executions || 0 },
    observer_stop_fence_active: listActiveObserverStopFences(root).length > 0,
    shared_ui_lease: 'ABSENT',
    record_manifest_matches: true, side_effects: [] };
}

function verifyStarted(root, options = {}) {
  const evidence = maintenanceGate(root, options.maintenanceId, options);
  if (listActiveObserverStopFences(root).length > 0) {
    throw Error('OBSERVER_STOP_FENCE_ACTIVE');
  }
  const rows = evidence.processes.services;
  if (rows.some((row) => row.probe_status !== 'IDENTIFIED_RUNNING' || row.from_repo !== true ||
      row.from_other_root === true || row.match_scope === 'OTHER_ROOT' ||
      row.matching_processes !== 1 || !Number.isInteger(row.pid) ||
      row.runtime_version?.status !== 'VERIFIED_LOADED_SOURCE_MATCH' ||
      (observerOwnership.IDS.has(row.id) && row.observer_ownership?.status === 'LOADED_MODULES_DIFFER'))) {
    throw Error('NEW_RUNTIME_REPOSITORY_SERVICES_NOT_VERIFIED');
  }
  const probeOpts = quiescenceInspectOptions({ isPidAlive: options.isPidAlive });
  const active = runtimePathScope.inspectActiveTasks(root, {
    transaction: evidence.transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks: options.archivedSendChecks
  });
  const isolation = legacyTaskIsolation.read(root);
  const handover = require('./runtime-disaster-recovery.js').bound(root, evidence.transaction);
  const isolated = !!handover || legacyTaskIsolation.isBoundForTransaction(root, evidence.transaction);
  if (active.errors?.length || active.count !== 0 || !isolated) throw Error('NEW_RUNTIME_TASK_ISOLATION_NOT_VERIFIED');
  const at = (options.now || (() => new Date()))().toISOString();
  const transactionFile = transactionPath(root, options.maintenanceId);
  const updated = { ...evidence.transaction, phase: 'NEW_RUNTIME_VERIFIED_ADMISSION_STILL_CLOSED',
    cutover_verified_at: at, cutover_services: rows.map((row) => ({ id: row.id, pid: row.pid,
      started_at: row.started_at || null, source: runtimeServices.byId(row.id).source,
      loaded_source_sha256: row.runtime_version.source_sha256,
      runtime_instance_id: row.runtime_version.instance_id })), cursor_process_count: 0,
    legacy_task_isolation_sha256: handover ? null : isolation.record.record_sha256 };
  quiescence.writeAtomic(transactionFile, updated);
  return { ok: true, stage: updated.phase, maintenance_id: options.maintenanceId,
    verified_at: at, services: updated.cutover_services, admission: 'CLOSED',
    rollback_boundary: 'RESUME WILL OPEN NEW RUNTIME ADMISSION; AFTER THAT PRESERVE AND RECONCILE NEW RUN EVIDENCE BEFORE ROLLBACK',
    side_effects: ['MAINTENANCE_TRANSACTION_VERIFICATION_RECORDED'] };
}

function startPreflight(root, { maintenanceId, processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = cursorProcessInventory.inspect, isPidAlive, archivedSendChecks } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  const evidence = maintenanceGate(root, maintenanceId, { processProbe, cursorProcessProbe, isPidAlive, archivedSendChecks });
  if (evidence.activeTasks.errors?.length || evidence.activeTasks.count !== 0) {
    throw Error('MAINTENANCE_ACTIVE_TASK_SCAN_NOT_CLEAR');
  }
  const isolation = legacyTaskIsolation.read(root);
  const handover = require('./runtime-disaster-recovery.js').bound(root, evidence.transaction);
  if (!handover && (isolation.status !== 'VALID' || !legacyTaskIsolation.isBoundForTransaction(root, evidence.transaction))) {
    throw Error('MAINTENANCE_EXACT_LEGACY_ISOLATION_NOT_PROVEN');
  }
  const expected = runtimeServices.SERVICES.map((service) => service.id).sort();
  const rows = evidence.processes.services;
  if (rows.length !== expected.length ||
      JSON.stringify(rows.map((row) => row.id).sort()) !== JSON.stringify(expected) ||
      rows.some((row) => !['PROVEN_ABSENT','IDENTIFIED_RUNNING'].includes(row.probe_status) ||
        row.from_other_root === true || row.match_scope === 'OTHER_ROOT' ||
        (row.probe_status === 'IDENTIFIED_RUNNING' && (row.from_repo !== true ||
          row.matching_processes !== 1 || !Number.isInteger(row.pid))))) {
    throw Error('MAINTENANCE_START_RECOVERY_PROCESS_STATE_UNSAFE');
  }
  return { ok: true, maintenance_id: maintenanceId, stage: 'START_OR_RESUME_REPOSITORY_SERVICES',
    relay_cooperative_stop_excluded: true,
    services: rows.map((row) => ({ id: row.id, status: row.probe_status, pid: row.pid,
      loaded_version: row.runtime_version?.status || 'UNKNOWN' })), side_effects: [] };
}

function reconcileObservedReviewEvents(root, { maintenanceId, confirmation,
  processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = cursorProcessInventory.inspect, isPidAlive, archivedSendChecks, now = () => new Date() } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  if (confirmation !== 'RECONCILE_STALE_REVIEW_EVENTS_NO_REDISPATCH') {
    throw Error('MAINTENANCE_REVIEW_EVENT_RECONCILIATION_CONFIRMATION_REQUIRED');
  }
  const lock = quiescence.acquireMaintenanceControl(root, 'maintenance-review-event-reconciliation');
  try {
    const transaction = readTransaction(root, maintenanceId);
    if (!transaction || transaction.phase !== 'PREPARED_NOT_QUIESCENT' || transaction.new_runtime_admission_opened_at) {
      throw Error('MAINTENANCE_TRANSACTION_NOT_RECONCILABLE');
    }
    const probeOpts = quiescenceInspectOptions({ isPidAlive });
    const latch = quiescence.inspect(root, probeOpts);
    if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId ||
        latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
        latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents ||
        latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
    if ((latch.active_agy_executions || 0) > 0 || (latch.unreadable_agy_executions || 0) > 0) {
      throw Error('MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN');
    }
    let processes;
    try { processes = processProbe(); } catch { throw Error('MAINTENANCE_SERVICE_INVENTORY_INCOMPLETE'); }
    const expectedServices = runtimeServices.SERVICES.map((row) => row.id).sort();
    const serviceRows = Array.isArray(processes?.services) ? processes.services : [];
    if (processes.process_inventory_status !== 'COMPLETE' ||
        JSON.stringify(serviceRows.map((row) => row.id).sort()) !== JSON.stringify(expectedServices) ||
        serviceRows.some((row) => !['PROVEN_ABSENT', 'IDENTIFIED_RUNNING'].includes(row.probe_status) ||
          row.from_other_root === true || row.match_scope === 'OTHER_ROOT' ||
          (row.probe_status === 'IDENTIFIED_RUNNING' && (row.from_repo !== true || row.matching_processes !== 1)))) {
      throw Error('MAINTENANCE_SERVICE_IDENTITY_UNVERIFIED');
    }
    let cursor;
    try { cursor = cursorProcessProbe(); } catch { throw Error('MAINTENANCE_CURSOR_PROCESS_INVENTORY_INCOMPLETE'); }
    const isolation = legacyTaskIsolation.read(root);
    if (isolation.status !== 'VALID' || !legacyTaskIsolation.isBoundForTransaction(root, transaction)) {
      throw Error('MAINTENANCE_LEGACY_ISOLATION_NOT_BOUND');
    }
    const isolatedTokens = new Set(isolation.record.records.map((row) => row.task_token));
    const supplementalTokens = legacyTaskIsolation.verifiedSupplementalTokensForTransaction(root, transaction, {
      isPidAlive: probeOpts.isPidAlive, archivedSendChecks
    });
    const taskIsQuarantined = (token, taskId) => isolatedTokens.has(token) || supplementalTokens.has(token) ||
      runtimePathScope.hasVerifiedUnknownArchive(root, taskId || null, token, { archivedSendChecks });
    const active = runtimePathScope.inspectActiveTasks(root, {
      transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks
    });
    if (active.errors?.length || active.count !== 0) throw Error('MAINTENANCE_TASK_SCOPE_NOT_QUIESCENT');
    const activeTaskSessionEnds = terminalEvidence.inspectActiveTaskProofs(root, active);
    const terminalTaskTokens = new Set((activeTaskSessionEnds.tasks || [])
      .filter((row) => ['SESSION_END_PROVEN', 'GENERATION_RESPONSE_END_PROVEN', 'REVIEWED_BUILD_RESPONSE_END_PROVEN'].includes(row.status))
      .map((row) => row.task_token));
    const taskScopedStopProven = activeTaskSessionEnds.complete_inventory === true &&
      activeTaskSessionEnds.active_task_count === 0 && activeTaskSessionEnds.all_active_generations_quiescent === true;
    if (!cursorProcessInventory.isQuiescent(cursor) && !taskScopedStopProven)
      throw Error('MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT');
    const before = new Map(transaction.record_manifest.map((row) => [row.key_sha256, row.content_sha256]));
    const current = recordManifest(root);
    if (current.unreadable || !current.digest) throw Error('MAINTENANCE_RECORD_SNAPSHOT_UNREADABLE');
    const after = new Map(current.records.map((row) => [row.key_sha256, row.content_sha256]));
    const removed = [...before.keys()].filter((key) => !after.has(key));
    const changed = [...before].filter(([key, value]) => after.has(key) && after.get(key) !== value).map(([key]) => key);
    const added = [...after.keys()].filter((key) => !before.has(key));
    const refreshable = new Set(Array.from(REFRESHABLE_TELEMETRY, (relative) => digest(relative)));
    const traceSampleKey = (key) => {
      const file = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
      let names;
      try { names = fs.readdirSync(file); } catch { return false; }
      return names.some((name) => digest(path.join('state', 'controller-watchdog', 'trace-samples', name)
        .replace(/\\/g, '/')) === key && /^[A-Za-z0-9_.-]{8,160}\.\d{4}-\d{2}-\d{2}\.jsonl$/.test(name));
    };
    if (removed.length || changed.some((key) => !refreshable.has(key) && !traceSampleKey(key))) {
      throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
    }
    const deltaSet = new Set([...added, ...changed]);
    const priorReconciliation = Array.isArray(transaction.post_snapshot_reconciliations) &&
      transaction.post_snapshot_reconciliations.length > 0;
    if (deltaSet.size === 0 && priorReconciliation) {
      return { ok: true, maintenance_id: maintenanceId, reconciled_event_count: 0,
        reconciled_trace_sample_count: 0, actionability: 'NOT_APPLICABLE',
        delivery: 'NO_SENT_NO_INFLIGHT_NO_JOURNAL', no_task_or_intent_mutation: true,
        manifest_digest: current.digest, observed_at: now().toISOString(), idempotent: true };
    }
    const eventRoot = path.join(root, 'events');
    const candidates = [];
    try {
      for (const name of fs.readdirSync(eventRoot)) {
        if (!name.endsWith('.json') || name.startsWith('.marker_')) continue;
        const relative = path.join('events', name).replace(/\\/g, '/');
        const key = digest(relative);
        if (!deltaSet.has(key)) continue;
        const file = path.join(eventRoot, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) {
          throw Error('MAINTENANCE_REVIEW_EVENT_INVALID');
        }
        const event = JSON.parse(fs.readFileSync(file, 'utf8'));
        const token = event?.detail?.task_token;
        if (event?.event_type !== 'BATCH_LONG_RUNNING_REVIEW_REQUIRED' ||
            event.event_id !== path.basename(name, '.json') || event.detail?.review_only !== true ||
            event.detail?.no_auto_stop !== true || typeof token !== 'string' ||
            !/^[A-Za-z0-9_.-]{8,160}$/.test(token) || !taskIsQuarantined(token, event.detail?.task_id) ||
            !Number.isFinite(Date.parse(event.emitted_at)) ||
            Date.parse(event.emitted_at) < Date.parse(isolation.record.isolated_at)) {
          throw Error('MAINTENANCE_REVIEW_EVENT_INVALID');
        }
        const scopedTasks = runtimePathScope.inspectActiveTasks(root, {
          transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks
        });
        if (scopedTasks.errors?.length || scopedTasks.tasks.some((row) => row.task_token === token)) {
          throw Error('MAINTENANCE_REVIEW_EVENT_NOT_FENCED');
        }
        const sent = path.join(eventRoot, 'sent', event.event_id + '.sent.json');
        const inflight = path.join(eventRoot, 'inflight', name);
        const journal = path.join(root, 'state', 'visible-extension', name + '.json');
        if (fs.existsSync(sent) || fs.existsSync(inflight) || fs.existsSync(journal)) {
          throw Error('MAINTENANCE_REVIEW_EVENT_DELIVERY_NOT_PROVEN_ABSENT');
        }
        const markerHash = crypto.createHash('sha256')
          .update(event.event_type + '|' + event.detail.batch_id + '|' + token + '|' + event.detail.dispatch_at)
          .digest('hex').slice(0, 20);
        const safeBatch = String(event.detail.batch_id || '').replace(/[^A-Za-z0-9_.-]+/g, '_');
        const markerName = `.marker_${safeBatch}_${event.event_type}_${markerHash}`;
        const markerRelative = path.join('events', markerName).replace(/\\/g, '/');
        const markerKey = digest(markerRelative);
        const markerFile = path.join(eventRoot, markerName);
        if (!safeBatch || !fs.existsSync(markerFile) || (!before.has(markerKey) && !deltaSet.has(markerKey))) {
          throw Error('MAINTENANCE_REVIEW_EVENT_MARKER_MISMATCH');
        }
        const markerStat = fs.lstatSync(markerFile);
        if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size > 128) {
          throw Error('MAINTENANCE_REVIEW_EVENT_MARKER_INVALID');
        }
        const markerContent = fs.readFileSync(markerFile, 'utf8').trim();
        if (!Number.isFinite(Date.parse(markerContent))) throw Error('MAINTENANCE_REVIEW_EVENT_MARKER_INVALID');
        candidates.push({ event_id_sha256: digest(event.event_id), event_sha256: digest(fs.readFileSync(file)),
          task_token_sha256: digest(token), marker_key_sha256: markerKey,
          actionability: 'INACTIVE_TASK_SCOPE', delivery: 'NO_SENT_NO_INFLIGHT_NO_JOURNAL' });
        deltaSet.delete(key);
        if (!before.has(markerKey)) deltaSet.delete(markerKey);
      }
    } catch (error) {
      if (error.message?.startsWith('MAINTENANCE_')) throw error;
      throw Error('MAINTENANCE_REVIEW_EVENT_SCAN_FAILED');
    }
    const sampleRoot = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
    try {
      for (const name of fs.readdirSync(sampleRoot)) {
        if (!name.endsWith('.jsonl')) continue;
        const relative = path.join('state', 'controller-watchdog', 'trace-samples', name).replace(/\\/g, '/');
        const key = digest(relative);
        if (!deltaSet.has(key)) continue;
        const match = name.match(/^([A-Za-z0-9_.-]{8,160})\.\d{4}-\d{2}-\d{2}\.jsonl$/);
        if (!match) throw Error('MAINTENANCE_TRACE_SAMPLE_SCOPE_MISMATCH');
        const taskScopeStatus = taskIsQuarantined(match[1]) ? 'EXACT_LEGACY_ISOLATION' :
          terminalTaskTokens.has(match[1]) ? 'MATCHED_TERMINAL_GENERATION' : 'UNMATCHED_AUDIT_ONLY';
        const file = path.join(sampleRoot, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
          throw Error('MAINTENANCE_TRACE_SAMPLE_INVALID');
        }
        const bytes = fs.readFileSync(file);
        const lines = bytes.toString('utf8').split(/\r?\n/).filter(Boolean);
        if (!lines.length || lines.length > 2048) throw Error('MAINTENANCE_TRACE_SAMPLE_INVALID');
        const statuses = new Set();
        for (const line of lines) {
          let sample;
          try { sample = JSON.parse(line); } catch { throw Error('MAINTENANCE_TRACE_SAMPLE_INVALID'); }
          if (sample.task_token !== match[1] || sample.trace_content_read !== false ||
              !['GROWING', 'UNCHANGED', 'UNAVAILABLE', 'ROTATED'].includes(sample.status) ||
              !Number.isFinite(Date.parse(sample.sampled_at)) ||
              Date.parse(sample.sampled_at) < Date.parse(isolation.record.isolated_at)) {
            throw Error('MAINTENANCE_TRACE_SAMPLE_SCOPE_MISMATCH');
          }
          statuses.add(sample.status);
        }
        candidates.push({ sample_path_sha256: key, sample_sha256: digest(bytes), task_token_sha256: digest(match[1]),
          row_count: lines.length, statuses: [...statuses].sort(), trace_content_read: false,
          task_scope_status: taskScopeStatus, actionability: 'AUDIT_ONLY_NO_TASK_MUTATION' });
        deltaSet.delete(key);
      }
    } catch (error) {
      if (error.message?.startsWith('MAINTENANCE_')) throw error;
      if (error.code !== 'ENOENT') throw Error('MAINTENANCE_TRACE_SAMPLE_SCAN_FAILED');
    }
    const eventCandidates = candidates.filter((row) => row.event_id_sha256);
    const traceCandidates = candidates.filter((row) => row.sample_path_sha256);
    if ([...deltaSet].some((key) => !refreshable.has(key)) ||
        new Set(eventCandidates.map((row) => row.task_token_sha256)).size !== eventCandidates.length) {
      throw Error('MAINTENANCE_REVIEW_EVENT_SET_MISMATCH');
    }
    const confirmationManifest = recordManifest(root);
    if (confirmationManifest.unreadable || confirmationManifest.digest !== current.digest) {
      throw Error('MAINTENANCE_RECORD_SNAPSHOT_UNSTABLE');
    }
    const reconciliation = {
      observed_at: now().toISOString(), previous_manifest_digest: transaction.record_manifest_digest,
      reconciled_manifest_digest: current.digest, reason: 'POST_SNAPSHOT_TELEMETRY_AND_QUARANTINED_EVENTS_NO_REDISPATCH',
      event_count: candidates.filter((row) => row.event_id_sha256).length,
      trace_sample_count: candidates.filter((row) => row.sample_path_sha256).length, events: candidates
    };
    quiescence.writeAtomic(transactionPath(root, maintenanceId), { ...transaction,
      record_manifest: current.records, record_manifest_digest: current.digest, record_count: current.records.length,
      post_snapshot_reconciliations: [...(Array.isArray(transaction.post_snapshot_reconciliations)
        ? transaction.post_snapshot_reconciliations : []), reconciliation] });
    return { ok: true, maintenance_id: maintenanceId,
      reconciled_event_count: candidates.filter((row) => row.event_id_sha256).length,
      reconciled_trace_sample_count: candidates.filter((row) => row.sample_path_sha256).length,
      actionability: eventCandidates.length ? 'INACTIVE_TASK_SCOPE' : 'NOT_APPLICABLE',
      delivery: 'NO_SENT_NO_INFLIGHT_NO_JOURNAL',
      no_task_or_intent_mutation: true, manifest_digest: current.digest, observed_at: reconciliation.observed_at };
  } finally { lock.release(); }
}

function ensureRuntimePreflight(root, { maintenanceId, processProbe = require('./cutover-cli.js').processes, isPidAlive, archivedSendChecks } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  if (listActiveObserverStopFences(root).length > 0) throw Error('OBSERVER_STOP_FENCE_ACTIVE');
  const probeOpts = quiescenceInspectOptions({ isPidAlive });
  const latch = quiescence.inspect(root, probeOpts);
  if (latch.state !== 'OPEN' || latch.maintenance_id !== maintenanceId) throw Error('RUNTIME_ENSURE_MAINTENANCE_NOT_OPEN');
  const transaction = readTransaction(root, maintenanceId);
  if (!transaction || !transaction.cutover_verified_at || !transaction.new_runtime_admission_opened_at) {
    throw Error('RUNTIME_ENSURE_CUTOVER_NOT_VERIFIED');
  }
  const isolation = legacyTaskIsolation.read(root);
  const handover = require('./runtime-disaster-recovery.js').bound(root, transaction);
  if (!handover && (isolation.status !== 'VALID' || !legacyTaskIsolation.isBoundForTransaction(root, transaction)))
    throw Error('RUNTIME_ENSURE_LEGACY_ISOLATION_NOT_BOUND');
  if (latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents) {
    throw Error('RUNTIME_ENSURE_SEND_RECEIVER_STATE_NOT_CLEAR');
  }
  if ((latch.active_agy_executions || 0) > 0 || (latch.unreadable_agy_executions || 0) > 0) {
    throw Error('RUNTIME_ENSURE_AGY_EXECUTIONS_NOT_CLEAR');
  }
  const childExits = archivedStoppedSend.inspectArchivedChildExits(root, archivedSendChecks || {});
  if (childExits.unproven > 0) throw Error('RUNTIME_ENSURE_ARCHIVED_CHILD_EXITS_NOT_PROVEN');
  const active = runtimePathScope.inspectActiveTasks(root, {
    transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks
  });
  if (active.errors?.length) throw Error('RUNTIME_ENSURE_TASK_SCAN_NOT_CLEAR');
  let processes;
  try { processes = processProbe(); } catch { throw Error('RUNTIME_ENSURE_SERVICE_INVENTORY_INCOMPLETE'); }
  const expected = runtimeServices.SERVICES.map((service) => service.id).sort();
  const rows = Array.isArray(processes?.services) ? processes.services : [];
  if (processes?.process_inventory_status !== 'COMPLETE' ||
      JSON.stringify(rows.map((row) => row.id).sort()) !== JSON.stringify(expected)) {
    throw Error('RUNTIME_ENSURE_SERVICE_REGISTRY_UNVERIFIED');
  }
  if (rows.some((row) => row.probe_status === 'MULTIPLE_MATCHES' || row.probe_status === 'UNKNOWN' ||
      !['IDENTIFIED_RUNNING', 'PROVEN_ABSENT'].includes(row.probe_status) ||
      row.from_other_root === true || row.match_scope === 'OTHER_ROOT' ||
      (row.probe_status === 'IDENTIFIED_RUNNING' && (row.from_repo !== true ||
        row.matching_processes !== 1 || !Number.isInteger(row.pid))))) {
    throw Error('RUNTIME_ENSURE_LEGACY_OR_AMBIGUOUS_SERVICE_PRESENT');
  }
  return { ready_to_ensure: true, maintenance_id: maintenanceId,
    preserved_unmatched_intents: latch.unmatched_send_intents,
    active_tasks: active.count,
    services: rows.map((row) => ({ id: row.id, status: row.probe_status,
      pid: Number.isInteger(row.pid) ? row.pid : null, from_repo: row.from_repo === true })) };
}

function inspect(root, { maintenanceId, processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = cursorProcessInventory.inspect, isPidAlive, archivedSendChecks, now = () => new Date() } = {}) {
  if (!validMaintenanceId(maintenanceId)) throw Error('RUNTIME_QUIESCENCE_ID_INVALID');
  const transaction = readTransaction(root, maintenanceId);
  if (!transaction) return { ok: false, code: 'MAINTENANCE_TRANSACTION_NOT_PREPARED' };
  const probeOpts = quiescenceInspectOptions({ isPidAlive });
  const maintenance = quiescence.inspect(root, probeOpts);
  const transactionIsCurrent = maintenance.maintenance_id === maintenanceId;
  const transactionDisposition = maintenance.state === 'DRAINING' && transactionIsCurrent ? 'CURRENT_DRAINING' :
    !transactionIsCurrent ? 'SUPERSEDED_PRESERVED_NOT_REUSABLE' :
      transaction.new_runtime_admission_opened_at && transaction.cutover_verified_at
        ? 'CUTOVER_COMPLETED_ADMISSION_OPEN' :
        transaction.new_runtime_admission_opened_at ? 'ADMISSION_REOPENED_CUTOVER_UNVERIFIED' :
          'OPEN_LATCH_WITHOUT_CUTOVER_TRANSACTION';
  const currentManifest = recordManifest(root);
  const oldByKey = new Map(transaction.record_manifest.map((entry) => [entry.key_sha256, entry.content_sha256]));
  const currentByKey = new Map(currentManifest.records.map((entry) => [entry.key_sha256, entry.content_sha256]));
  const changed = [...oldByKey].filter(([key, content]) => currentByKey.has(key) && currentByKey.get(key) !== content).length;
  const removed = [...oldByKey.keys()].filter((key) => !currentByKey.has(key)).length;
  const added = [...currentByKey.keys()].filter((key) => !oldByKey.has(key)).length;
  const processObservation = observeProcesses(processProbe);
  const expectedServiceIds = runtimeServices.SERVICES.map((service) => service.id).sort();
  const observedServiceIds = processObservation.services.map((entry) => entry.id).sort();
  const serviceRegistryMatches = expectedServiceIds.length === observedServiceIds.length &&
    expectedServiceIds.every((id, index) => id === observedServiceIds[index]);
  const registryDigestMatches = transaction.service_registry_sha256 === serviceRegistryDigest();
  const servicesAbsent = processObservation.status === 'COMPLETE' && serviceRegistryMatches &&
    processObservation.services.every((entry) => entry.status === 'PROVEN_ABSENT');
  const newWrite = added > 0 || !!transaction.new_runtime_admission_opened_at;
  const preservationDrift = changed > 0 || removed > 0;
  const snapshotDisposition = currentManifest.unreadable > 0 ? 'UNREADABLE' :
    changed + removed + added > 0 ? 'STALE_RECORD_SNAPSHOT' : 'MATCHES_CURRENT_RECORDS';
  let activeTasks;
  try {
    activeTasks = runtimePathScope.inspectActiveTasks(root, {
      transaction, isPidAlive: probeOpts.isPidAlive, archivedSendChecks
    });
  } catch { activeTasks = { count: 0, by_state: {}, tasks: [], errors: ['ACTIVE_TASK_SCAN_FAILED'] }; }
  const supplemental = legacyTaskIsolation.collectSupplementalEvidence(root, activeTasks, {
    isPidAlive: probeOpts.isPidAlive, archivedSendChecks
  });
  const childExits = archivedStoppedSend.inspectArchivedChildExits(root, archivedSendChecks || {});
  const activeTaskSessionEnds = terminalEvidence.inspectActiveTaskProofs(root, activeTasks);
  const lateEventFenceConfigured = hookFenceConfigured();
  const legacyIsolation = legacyTaskIsolation.read(root);
  const authorizationVerified = transaction.authorization_reference_status === 'INDEPENDENTLY_VERIFIED' ||
    legacyTaskIsolation.isBoundForTransaction(root, transaction) ||
    !!require('./runtime-disaster-recovery.js').bound(root, transaction);
  let cursorProcessTree;
  try { cursorProcessTree = cursorProcessProbe(); }
  catch { cursorProcessTree = { status: 'INCOMPLETE', process_count: null, root_count: null }; }
  const cursorProcessTreeAbsent = cursorProcessInventory.isQuiescent(cursorProcessTree);
  const taskStopProven = (activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent) ||
    (cursorProcessTreeAbsent && authorizationVerified && activeTasks.count === 0 &&
      activeTaskSessionEnds.tasks.length === 0);
  const blockers = [];
  if (maintenance.state !== 'DRAINING' || maintenance.maintenance_id !== transaction.maintenance_id) {
    blockers.push('MAINTENANCE_BINDING_NOT_ACTIVE');
  }
  if (!authorizationVerified) {
    blockers.push('MAINTENANCE_AUTHORIZATION_NOT_VERIFIED');
  }
  if (!servicesAbsent) blockers.push('REGISTERED_SERVICES_NOT_PROVEN_STOPPED');
  if (!serviceRegistryMatches) blockers.push('SERVICE_REGISTRY_IDENTITY_MISMATCH');
  if (!registryDigestMatches) blockers.push('SERVICE_REGISTRY_CHANGED_SINCE_PREPARE');
  const serviceProcessPresent = processObservation.services.some((entry) =>
    entry.status === 'IDENTIFIED_RUNNING' || entry.status === 'MULTIPLE_MATCHES');
  if (serviceProcessPresent) blockers.push('LEGACY_GRACEFUL_STOP_PATH_UNAVAILABLE');
  if (maintenance.active_send_records || maintenance.unreadable_send_records ||
      maintenance.running_receiver_claims || maintenance.unreadable_receiver_claims ||
      maintenance.admission_lock !== 'ABSENT') blockers.push('SEND_OR_RECEIVER_DRAIN_NOT_PROVEN');
  if ((maintenance.active_agy_executions || 0) > 0 || (maintenance.unreadable_agy_executions || 0) > 0) {
    blockers.push('AGY_EXECUTION_DRAIN_NOT_PROVEN');
  }
  if (childExits.unproven > 0) blockers.push('ARCHIVED_CHILD_EXITS_NOT_PROVEN');
  const observerStopFences = listActiveObserverStopFences(root);
  if (observerStopFences.length > 0) blockers.push('OBSERVER_STOP_FENCE_ACTIVE');
  if (activeTasks.count > 0) blockers.push('ACTIVE_TASKS_PRESENT');
  for (const item of supplemental.blocked) {
    blockers.push(`SUPPLEMENTAL_TASK_EVIDENCE_BLOCKED:${item.task_token}:${item.reason_code}`);
  }
  if (activeTasks.errors?.length) blockers.push('ACTIVE_TASK_SCAN_NOT_CLEAR');
  if (currentManifest.unreadable > 0) blockers.push('CURRENT_RECORD_SNAPSHOT_UNREADABLE');
  if (maintenance.unreadable_send_intents > 0) blockers.push('LEGACY_INTENT_SCAN_NOT_CLEAR');
  if (newWrite) blockers.push('POST_SNAPSHOT_PRODUCTION_WRITE_DETECTED');
  if (preservationDrift) blockers.push('PRESERVED_RUNTIME_RECORD_SET_CHANGED');
  if (maintenance.shared_ui_lease !== 'ABSENT') blockers.push('SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
  if (!taskStopProven) {
    blockers.push('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN');
  }
  if (!lateEventFenceConfigured || !taskStopProven) {
    blockers.push('LATE_EVENT_FENCE_NOT_PROVEN');
  }
  return {
    ok: true,
    transaction_id: transaction.transaction_id,
    maintenance_id: transaction.maintenance_id,
    transaction_disposition: transactionDisposition,
    superseded_by_maintenance_id: transactionIsCurrent ? null : maintenance.maintenance_id,
    snapshot_disposition: snapshotDisposition,
    snapshot_delta: { added, changed, removed, current_unreadable: currentManifest.unreadable },
    scope: transaction.scope,
    authorization_reference_status: transaction.authorization_reference_status,
    authorization_scope_verified: authorizationVerified,
    observed_at: now().toISOString(),
    ready_to_migrate: blockers.length === 0,
    blockers,
    process_observation: processObservation,
    service_registry_matches: serviceRegistryMatches,
    service_registry_digest_matches: registryDigestMatches,
    active_tasks: activeTasks,
    active_task_session_end_evidence: activeTaskSessionEnds,
    cursor_process_tree: cursorProcessTree,
    agy_executions: {
      active: maintenance.active_agy_executions || 0,
      unreadable: maintenance.unreadable_agy_executions || 0,
      summary: maintenance.agy_execution_summary || null
    },
    observer_stop_fence: {
      active: observerStopFences.length > 0,
      count: observerStopFences.length
    },
    relay_cooperative_stop_excluded: true,
    supplemental_task_evidence: {
      inspected_count: supplemental.inspected_count,
      provable_tokens: supplemental.provable_tokens,
      blocked: supplemental.blocked,
      bound_tokens: Array.isArray(transaction.supplemental_task_proofs)
        ? transaction.supplemental_task_proofs.map((item) => item.task_token) : []
    },
    archived_child_exits: {
      proven: childExits.proven,
      unproven: childExits.unproven,
      items: childExits.items
    },
    cursor_write_stop_proven: taskStopProven,
    late_event_fence: !lateEventFenceConfigured ? 'HOOK_REGISTRATION_UNVERIFIED' :
      activeTaskSessionEnds.all_active_sessions_ended
        ? 'ACTIVE_TASK_GENERATIONS_FENCED_BY_VERIFIED_SESSION_END_EVIDENCE'
        : activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent
          ? 'ACTIVE_TASK_GENERATIONS_FENCED_BY_VERIFIED_BUILD_COMPLETE_RESPONSE'
        : taskStopProven ? 'GLOBAL_CURSOR_PROCESS_ABSENCE_AND_EXACT_LEGACY_TASK_ISOLATION'
          : 'HOOK_ADAPTER_CONFIGURED_BUT_ACTIVE_TASK_GENERATION_FENCE_UNVERIFIED',
    service_control: servicesAbsent ? 'NO_SERVICE_STOP_REQUIRED; ALL_REGISTERED_SERVICES_PROVEN_ABSENT' :
      'CURRENT_STOP_HELPER_USES_FORCE; NO_COOPERATIVE_SHUTDOWN_PROTOCOL',
    cursor_control: activeTaskSessionEnds.all_active_sessions_ended
      ? 'TASK_SCOPED_SESSION_END_HOOK_EVIDENCE_VERIFIED'
      : activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent
        ? 'TASK_SCOPED_BUILD_COMPLETE_RESPONSE_PROOF_VERIFIED'
        : taskStopProven ? 'NO_CURSOR_PROCESS_TREE_OBSERVED_WITH_EXACT_LEGACY_TASK_ISOLATION'
        : 'WAIT_FOR_MATCHING_TASK_SCOPED_SESSION_END_HOOK_EVIDENCE',
    authorization_gate: 'REFERENCE_ONLY; MAINTENANCE_WINDOW_APPROVAL_NOT_VERIFIED_BY_CLI',
    manual_actions_required: [
      'Obtain the authorized maintenance window outside this CLI; the reference string is audit metadata, not approval.',
      ...(!servicesAbsent ? ['Do not use the current force-stop helper as a graceful drain; a cooperative service shutdown or separately authorized exact-process stop is required.'] : []),
      ...(!(activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent) &&
          !activeTaskSessionEnds.all_active_sessions_ended
        ? ['For each active task, save normally and end only its exact bound Cursor session; this CLI does not close Cursor or infer stop from silence.'] : [])
    ],
    records: {
      baseline_count: transaction.record_count,
      current_count: currentManifest.records.length,
      added,
      changed,
      removed,
      unreadable: currentManifest.unreadable,
      unchanged_digest: currentManifest.digest === transaction.record_manifest_digest
    },
    intents: {
      durable_baseline_count: transaction.intent_count,
      current_unmatched: maintenance.unmatched_send_intents,
      unreadable: maintenance.unreadable_send_intents,
      treatment: 'PRESERVE_UNCHANGED_UNKNOWN_NO_RETRY'
    },
    post_snapshot_record_growth_detected: added > 0,
    new_runtime_admission_opened_at: transaction.new_runtime_admission_opened_at || null,
    rollback_boundary: newWrite ? 'NEW_RUNTIME_ADMISSION_OPENED_OR_POST_SNAPSHOT_WRITE_DETECTED; PRESERVE_AND_RECONCILE_NEW_RUN_AND_RECEIPT_EVIDENCE_BEFORE_ROLLBACK' :
      preservationDrift ? 'BASELINE_RECORDS_CHANGED_OR_DISAPPEARED; RECONCILE_BEFORE_ANY_RESTORE' :
        'NO_POST_SNAPSHOT_RECORD_CHANGE_DETECTED; PRIOR_RUNTIME_RESTORE_REMAINS_ELIGIBLE_AFTER_ALL_OTHER_GATES',
    side_effects: []
  };
}

module.exports = { SCOPE, transactionPath, readTransaction, recordManifest, prepare, refreshTelemetrySnapshot,
  maintenanceGate, preStop, verifyStarted, startPreflight, reconcileObservedReviewEvents, recordSupplementalProof,
  ensureRuntimePreflight, inspect, hookFenceConfigured, listActiveObserverStopFences, createAgyPidAliveProbe };
