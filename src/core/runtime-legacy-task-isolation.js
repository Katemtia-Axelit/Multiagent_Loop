'use strict';

// One-time, operator-authorized quarantine of the ten unresolved legacy task
// rows. Source records remain unchanged and UNKNOWN/no-retry. Application is
// allowed only after the formal maintenance, service, Cursor-process, UI-lock,
// send and receiver observations all prove quiescence.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const quiescence = require('./runtime-quiescence.js');

const FILE = path.join('state', 'legacy-task-isolation.json');
const SCOPE = 'EXACT_TEN_LEGACY_TASKS_UNKNOWN_NO_RETRY';
const APPROVED_RECORDS = [
  ['DOT_INFRA_36_BUILD_VERIFY_20261219_06', 'DOT-INFRA-36-BUILD-VERIFY-20261219-06', 'DISPATCHED'],
  ['DOT_INFRA_36_HOOK_SYNC_PLAN_20261219_01', 'DOT-INFRA-36-HOOK-SYNC-20261219-01', 'DISPATCHED'],
  ['DOT_INFRA_36_HOOK_SYNC_PLAN_20261219_02', 'DOT-INFRA-36-HOOK-SYNC-20261219-02', 'DISPATCHED'],
  ['DOT_INFRA_36_HOOK_SYNC_PLAN_20261219_03', 'DOT-INFRA-36-HOOK-SYNC-20261219-03', 'DISPATCHED'],
  ['DOT_INFRA_36_HOOK_SYNC_PLAN_20261219_04', 'DOT-INFRA-36-HOOK-SYNC-20261219-04', 'DISPATCHED'],
  ['DOT_INFRA_36_PREARM_20261219_08', 'DOT-INFRA-36-PREARM-20261219-08', 'DISPATCHED'],
  ['DOT_INFRA_36_UIA_NOFOCUS_PLAN_20261219_05', 'DOT-INFRA-36-UIA-NOFOCUS-20261219-05', 'DISPATCHED'],
  ['DOT_INFRA_36_UIA_READBACK_20261219_07', 'DOT-INFRA-36-UIA-READBACK-20261219-07', 'DISPATCHED'],
  ['DOT_INFRA_38_RUNTIME_20261219_1852', null, 'NEEDS_CONTROLLER_DECISION'],
  ['LT_AR03_G15_TASK_LIFECYCLE_PLAN_W02_20261104', null, 'NEEDS_CONTROLLER_DECISION']
].map(([task_token, task_id, state]) => ({ task_token, task_id, state }));
const APPROVED_TOKENS = new Set(APPROVED_RECORDS.map((row) => row.task_token));

function filePath(root) { return path.join(root, FILE); }
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function expectedRows(rows) {
  if (!Array.isArray(rows) || rows.length !== APPROVED_RECORDS.length) return false;
  const actual = new Map(rows.map((row) => [row.task_token, row]));
  return actual.size === APPROVED_RECORDS.length && APPROVED_RECORDS.every((expected) => {
    const row = actual.get(expected.task_token);
    return row && row.task_id === expected.task_id && row.state === expected.state;
  });
}

function read(root) {
  const file = filePath(root);
  let record;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) return { status: 'INVALID' };
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return error.code === 'ENOENT' ? { status: 'ABSENT' } : { status: 'INVALID' };
  }
  const { record_sha256: actualSha, ...body } = record || {};
  if (record?.schema_version !== 1 || record.kind !== 'OPERATOR_LEGACY_TASK_ISOLATION' ||
      record.scope !== SCOPE || !/^[0-9a-f-]{36}$/i.test(record.maintenance_id || '') ||
      record.delivery_outcome !== 'UNKNOWN' || record.no_retry !== true ||
      typeof record.authorization_reference !== 'string' || !record.authorization_reference ||
      !/^[a-f0-9]{64}$/i.test(record.source_manifest_digest || '') ||
      typeof record.isolated_at !== 'string' || !expectedRows(record.records) ||
      !/^[a-f0-9]{64}$/i.test(actualSha || '') || digest(JSON.stringify(body)) !== actualSha) {
    return { status: 'INVALID' };
  }
  return { status: 'VALID', record, tokens: new Set(record.records.map((row) => row.task_token)) };
}

function isBound(root, record = read(root).record) {
  if (!record) return false;
  const transactionFile = path.join(root, 'state', 'runtime-maintenance-transactions', record.maintenance_id + '.json');
  try {
    const stat = fs.lstatSync(transactionFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return false;
    const transaction = JSON.parse(fs.readFileSync(transactionFile, 'utf8'));
    return transaction?.schema_version === 1 && transaction.maintenance_id === record.maintenance_id &&
      transaction.scope === 'REGISTERED_RUNTIME_SERVICES_AND_EXISTING_DATA_ROOT' &&
      transaction.authorization_reference_status === 'OPERATOR_CONFIRMED_EXACT_SCOPE' &&
      transaction.authorization_reference === record.authorization_reference &&
      transaction.legacy_task_isolation_sha256 === record.record_sha256;
  } catch { return false; }
}

function readPriorTransaction(root, id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '')) return null;
  try {
    const file = path.join(root, 'state', 'runtime-maintenance-transactions', id + '.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value.maintenance_id === id ? value : null;
  } catch { return null; }
}

function isBoundForTransaction(root, transaction) {
  const prior = read(root);
  if (prior.status !== 'VALID' || !isBound(root, prior.record)) return false;
  const record = prior.record, seen = new Set();
  for (let row = transaction; row && seen.size < 32;) {
    if (row.schema_version !== 1 || row.scope !== 'REGISTERED_RUNTIME_SERVICES_AND_EXISTING_DATA_ROOT' ||
        !row.maintenance_id || seen.has(row.maintenance_id) || row.legacy_task_isolation_sha256 !== record.record_sha256) return false;
    seen.add(row.maintenance_id);
    if (row.maintenance_id === record.maintenance_id)
      return row.authorization_reference === record.authorization_reference &&
        row.authorization_reference_status === 'OPERATOR_CONFIRMED_EXACT_SCOPE';
    if (row.authorization_reference_status !== 'INHERITED_OPERATOR_CONFIRMED_EXACT_SCOPE' ||
        row.legacy_task_isolation_inherited_from !== record.maintenance_id) return false;
    if (row.supersedes_maintenance_id === record.maintenance_id) return true;
    row = readPriorTransaction(root, row.supersedes_maintenance_id);
  }
  return false;
}

function inheritPrior(root, { maintenanceId, authorizationReference, confirmation, transaction,
  processProbe, cursorProcessProbe, activeTaskInspector, activeTaskProofInspector, recordManifest } = {}) {
  if (confirmation !== 'INHERIT_PRIOR_EXACT_TEN_SCOPE_NO_RECORD_CHANGES')
    throw Error('LEGACY_ISOLATION_INHERIT_CONFIRMATION_REQUIRED');
  if (!transaction || transaction.maintenance_id !== maintenanceId ||
      transaction.authorization_reference !== authorizationReference || typeof recordManifest !== 'function')
    throw Error('MAINTENANCE_TRANSACTION_NOT_PREPARED');
  const prior = read(root);
  const parent = prior.status === 'VALID' ? readPriorTransaction(root, transaction.supersedes_maintenance_id) : null;
  if (prior.status !== 'VALID' || !isBound(root, prior.record) || !parent ||
      !isBoundForTransaction(root, parent))
    throw Error('PRIOR_LEGACY_ISOLATION_NOT_INHERITABLE');
  const latch = quiescence.inspect(root);
  if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId ||
      latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents ||
      latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
  let processes;
  try { processes = processProbe(); } catch { throw Error('MAINTENANCE_SERVICE_INVENTORY_INCOMPLETE'); }
  const registered = require('./runtime-services.js').SERVICES.map((row) => row.id).sort();
  const observed = Array.isArray(processes?.services) ? processes.services : [];
  if (processes?.process_inventory_status !== 'COMPLETE' ||
      JSON.stringify(observed.map((row) => row.id).sort()) !== JSON.stringify(registered) ||
      observed.some((row) => !['IDENTIFIED_RUNNING', 'PROVEN_ABSENT'].includes(row.probe_status) ||
        (row.probe_status === 'IDENTIFIED_RUNNING' && (row.from_repo !== true || row.matching_processes !== 1))))
    throw Error('MAINTENANCE_SERVICE_IDENTITY_UNVERIFIED');
  let active;
  try { active = activeTaskInspector(root); } catch { throw Error('MAINTENANCE_ACTIVE_TASK_SCAN_NOT_CLEAR'); }
  if (active.errors?.length || active.count !== 0) throw Error('MAINTENANCE_ACTIVE_TASK_SCAN_NOT_CLEAR');
  let proofs;
  try { proofs = activeTaskProofInspector(root, active); } catch { throw Error('MAINTENANCE_CURSOR_GENERATION_PROOF_UNAVAILABLE'); }
  if (proofs?.complete_inventory !== true || proofs?.active_task_count !== 0)
    throw Error('MAINTENANCE_CURSOR_GENERATION_PROOF_UNAVAILABLE');
  let generationStopProven = proofs.all_active_generations_quiescent === true;
  if (!generationStopProven && active.count === 0) {
    let cursor;
    try { cursor = cursorProcessProbe(); } catch { throw Error('MAINTENANCE_CURSOR_PROCESS_INVENTORY_INCOMPLETE'); }
    generationStopProven = require('./cursor-process-inventory.js').isQuiescent(cursor);
  }
  if (!generationStopProven) throw Error('MAINTENANCE_CURSOR_GENERATION_NOT_QUIESCENT');
  const current = recordManifest(root);
  if (current.unreadable) throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
  const before = new Map(transaction.record_manifest.map((row) => [row.key_sha256, row.content_sha256]));
  const after = new Map(current.records.map((row) => [row.key_sha256, row.content_sha256]));
  const added = [...after.keys()].filter((key) => !before.has(key));
  const removed = [...before.keys()].filter((key) => !after.has(key));
  const changed = [...before].filter(([key, value]) => after.has(key) && after.get(key) !== value)
    .map(([key]) => key);
  const knownTelemetry = new Set(['state/controller-watchdog/tracker.json',
    'state/controller-watchdog/last-inspection.json', 'state/controller-runtime-health-last.json']
    .map((relative) => digest(relative)));
  const traceSampleDir = path.join(root, 'state', 'controller-watchdog', 'trace-samples');
  let traceSampleKeys = new Set();
  try { traceSampleKeys = new Set(fs.readdirSync(traceSampleDir)
    .filter((name) => /^[A-Za-z0-9_.-]{8,160}\.\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .map((name) => digest(path.join('state', 'controller-watchdog', 'trace-samples', name).replace(/\\/g, '/')))); }
  catch (error) { if (error.code !== 'ENOENT') throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED'); }
  if (added.length || removed.length || changed.some((key) => !knownTelemetry.has(key) && !traceSampleKeys.has(key)))
    throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
  const txFile = path.join(root, 'state', 'runtime-maintenance-transactions', maintenanceId + '.json');
  const reconciliation = changed.length ? { observed_at: new Date().toISOString(),
    previous_manifest_digest: transaction.record_manifest_digest, refreshed_manifest_digest: current.digest,
    changed_key_sha256: changed.sort(), reason: 'KNOWN_WATCHDOG_TELEMETRY_ONLY',
    no_task_or_intent_mutation: true } : null;
  const updated = { ...transaction, authorization_reference_status: 'INHERITED_OPERATOR_CONFIRMED_EXACT_SCOPE',
    legacy_task_isolation_sha256: prior.record.record_sha256,
    legacy_task_isolation_inherited_from: prior.record.maintenance_id,
    legacy_isolation_inherited_at: new Date().toISOString(),
    ...(changed.length ? { record_manifest: current.records, record_manifest_digest: current.digest,
      record_count: current.records.length,
      post_snapshot_reconciliations: [...(Array.isArray(transaction.post_snapshot_reconciliations)
        ? transaction.post_snapshot_reconciliations : []), reconciliation] } : {}) };
  quiescence.writeAtomic(txFile, updated);
  return { ...prior.record, inherited: true, inherited_by_maintenance_id: maintenanceId,
    legacy_task_isolation_sha256: prior.record.record_sha256, records_modified: false,
    reconciled_volatile_records: changed.length, current_manifest_digest: current.digest };
}

function apply(root, { maintenanceId, authorizationReference, transaction,
  confirmation, processProbe, cursorProcessProbe, activeTaskInspector, recordManifest, now = () => new Date() } = {}) {
  if (typeof maintenanceId !== 'string' || !maintenanceId) throw Error('RUNTIME_QUIESCENCE_ID_REQUIRED');
  if (typeof authorizationReference !== 'string' || !/^[A-Z0-9][A-Z0-9._:-]{2,95}$/i.test(authorizationReference)) {
    throw Error('MAINTENANCE_AUTHORIZATION_REFERENCE_REQUIRED');
  }
  if (confirmation !== 'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY') {
    throw Error('LEGACY_TASK_ISOLATION_CONFIRMATION_REQUIRED');
  }
  if (!transaction || transaction.maintenance_id !== maintenanceId || typeof recordManifest !== 'function') {
    throw Error('MAINTENANCE_TRANSACTION_NOT_PREPARED');
  }
  const prior = read(root);
  if (prior.status === 'INVALID') throw Error('LEGACY_TASK_ISOLATION_RECORD_INVALID');
  if (prior.status === 'VALID') {
    if (prior.record.maintenance_id !== maintenanceId || prior.record.authorization_reference !== authorizationReference) {
      throw Error('LEGACY_TASK_ISOLATION_CONFLICT');
    }
    if (isBound(root, prior.record)) return { ...prior.record, idempotent: true };
  }
  const latch = quiescence.inspect(root);
  if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId) throw Error('MAINTENANCE_LATCH_NOT_BOUND');
  if (latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents) {
    throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
  }
  if (latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
  let services;
  try { services = processProbe(); } catch { throw Error('MAINTENANCE_SERVICE_INVENTORY_INCOMPLETE'); }
  const registered = require('./runtime-services.js').SERVICES.map((row) => row.id).sort();
  const observed = Array.isArray(services?.services) ? services.services : [];
  if (services?.process_inventory_status !== 'COMPLETE' ||
      JSON.stringify(observed.map((row) => row.id).sort()) !== JSON.stringify(registered) ||
      observed.some((row) => row.probe_status !== 'PROVEN_ABSENT')) {
    throw Error('MAINTENANCE_REGISTERED_SERVICES_NOT_PROVEN_STOPPED');
  }
  let cursor;
  try { cursor = cursorProcessProbe(); } catch { throw Error('MAINTENANCE_CURSOR_PROCESS_INVENTORY_INCOMPLETE'); }
  if (!require('./cursor-process-inventory.js').isQuiescent(cursor)) {
    throw Error('MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT');
  }
  if (typeof activeTaskInspector !== 'function') throw Error('LEGACY_TASK_INSPECTOR_REQUIRED');
  let active;
  try { active = activeTaskInspector(root); } catch { throw Error('LEGACY_TASK_SCAN_FAILED'); }
  if (active.errors?.length) throw Error('LEGACY_TASK_SCAN_NOT_CLEAR');
  if (!expectedRows(active.tasks)) throw Error('LEGACY_TASK_SCOPE_MISMATCH');
  const manifest = recordManifest(root);
  if (manifest.unreadable || manifest.digest !== transaction.record_manifest_digest) {
    throw Error('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
  }
  if (prior.status === 'VALID') {
    const transactionFile = path.join(root, 'state', 'runtime-maintenance-transactions', maintenanceId + '.json');
    quiescence.writeAtomic(transactionFile, { ...transaction,
      authorization_reference_status: 'OPERATOR_CONFIRMED_EXACT_SCOPE',
      legacy_task_isolation_sha256: prior.record.record_sha256 });
    return { ...prior.record, idempotent: true, binding_repaired: true };
  }
  const body = {
    schema_version: 1,
    kind: 'OPERATOR_LEGACY_TASK_ISOLATION',
    scope: SCOPE,
    maintenance_id: maintenanceId,
    authorization_reference: authorizationReference,
    isolated_at: now().toISOString(),
    delivery_outcome: 'UNKNOWN',
    no_retry: true,
    source_manifest_digest: manifest.digest,
    source_record_count: manifest.records.length,
    cursor_process_observation: { status: cursor.status, process_count: cursor.process_count, root_count: cursor.root_count,
      descendant_process_count: cursor.descendant_process_count,
      known_hook_process_count: cursor.known_hook_process_count,
      relevant_process_count: cursor.relevant_process_count },
    service_ids: registered,
    records: APPROVED_RECORDS
  };
  const record = { ...body, record_sha256: digest(JSON.stringify(body)) };
  const file = filePath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(file, 'wx');
    try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('LEGACY_TASK_ISOLATION_RACE_NO_RETRY');
    throw error;
  }
  const transactionFile = path.join(root, 'state', 'runtime-maintenance-transactions', maintenanceId + '.json');
  quiescence.writeAtomic(transactionFile, { ...transaction,
    authorization_reference_status: 'OPERATOR_CONFIRMED_EXACT_SCOPE',
    legacy_task_isolation_sha256: record.record_sha256 });
  return record;
}

function isTokenIsolated(root, token) {
  if (!APPROVED_TOKENS.has(token)) return false;
  const value = read(root);
  return value.status === 'VALID' && isBound(root, value.record) && value.tokens.has(token);
}

module.exports = { FILE, SCOPE, APPROVED_RECORDS, filePath, read, isBound, isBoundForTransaction,
  inheritPrior, apply, isTokenIsolated };
