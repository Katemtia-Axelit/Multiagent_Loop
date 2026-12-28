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

function readBoundedJsonSafe(file, maxBytes = 8 * 1024 * 1024) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return { present: false, value: null, bytes: null };
    throw Error('UNSAFE_OR_UNREADABLE_EVIDENCE');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    throw Error('UNSAFE_OR_UNREADABLE_EVIDENCE');
  }
  const bytes = fs.readFileSync(file);
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID');
    return { present: true, value, bytes, size_bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase() };
  } catch {
    throw Error('UNSAFE_OR_UNREADABLE_EVIDENCE');
  }
}

function collectTaskSourceHashes(root, token) {
  const candidates = {
    task_state: path.join(root, 'state', token + '.json'),
    task: path.join(root, 'tasks', token + '.json'),
    dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
    runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
    dispatch_receipt: path.join(root, 'dispatches', token + '.json'),
    archive: path.join(root, 'state', 'cursor-wake-binding-archives', token + '.json')
  };
  const out = {};
  for (const [key, file] of Object.entries(candidates)) {
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (error) {
      if (error.code === 'ENOENT') { out[key] = { present: false }; continue; }
      throw Error('UNSAFE_OR_UNREADABLE_EVIDENCE');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) {
      throw Error('UNSAFE_OR_UNREADABLE_EVIDENCE');
    }
    const bytes = fs.readFileSync(file);
    out[key] = {
      present: true,
      size_bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase()
    };
  }
  return out;
}

function verifyArchiveSourcesMatchDisk(root, archive) {
  const sources = archive?.source_snapshot?.sources;
  if (!sources || typeof sources !== 'object') return false;
  const pathMap = {
    task: (t) => path.join(root, 'tasks', t + '.json'),
    dispatch_intent: (t) => path.join(root, 'state', 'dispatch-auto', t + '.json'),
    runtime: (t) => path.join(root, 'state', 'dispatch-auto-runtime', t + '.json'),
    worker_log: (t) => path.join(root, 'logs', 'dispatch-workers', t + '.log'),
    dispatch_receipt: (t) => path.join(root, 'dispatches', t + '.json')
  };
  for (const [key, expected] of Object.entries(sources)) {
    if (!expected || typeof expected !== 'object' || !pathMap[key]) continue;
    const file = pathMap[key](archive.task_token);
    if (expected.present === false) {
      if (fs.existsSync(file)) return false;
      continue;
    }
    if (expected.present === true) {
      let stat;
      try { stat = fs.lstatSync(file); } catch { return false; }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) return false;
      const bytes = fs.readFileSync(file);
      const actualSha = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
      if (expected.size_bytes !== bytes.length || String(expected.sha256 || '').toUpperCase() !== actualSha) {
        return false;
      }
    }
  }
  return true;
}

function hasActiveClaimForToken(root, token) {
  const dir = path.join(root, 'state', 'cursor-wake-event-claims');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); }
  catch (error) { return error.code !== 'ENOENT'; }
  for (const name of names) {
    try {
      const claim = readBoundedJsonSafe(path.join(dir, name), 128 * 1024).value;
      if (claim?.task_token === token && claim.status === 'WAKE_RECEIVER_RUNNING_NO_RETRY') return true;
    } catch { return true; }
  }
  return false;
}

function inspectSupplementalTaskEvidence(root, taskRow, options = {}) {
  const token = typeof taskRow?.task_token === 'string' ? taskRow.task_token : '';
  const rowTaskId = typeof taskRow?.task_id === 'string' && taskRow.task_id ? taskRow.task_id : null;
  const observedState = typeof taskRow?.state === 'string' ? taskRow.state : null;
  const base = { task_token: token, task_id: rowTaskId, observed_state: observedState,
    provable: false, disposition: 'BLOCKED_UNPROVABLE', evidence_kind: null, archive_sha256: null, source_hashes: null };
  if (!/^[A-Za-z0-9_.-]{6,160}$/.test(token)) {
    return { ...base, reason_code: 'TASK_TOKEN_INVALID' };
  }
  if (APPROVED_TOKENS.has(token)) {
    return { ...base, disposition: 'EXACT_TEN_MANAGED_SEPARATELY', reason_code: 'EXACT_TEN_MANAGED_SEPARATELY' };
  }
  let sourceHashes;
  try { sourceHashes = collectTaskSourceHashes(root, token); }
  catch { return { ...base, reason_code: 'UNSAFE_OR_UNREADABLE_EVIDENCE' }; }
  let stateRec;
  let intentRec;
  let runtimeRec;
  let archiveRec;
  try {
    stateRec = readBoundedJsonSafe(path.join(root, 'state', token + '.json'), 1024 * 1024);
    intentRec = readBoundedJsonSafe(path.join(root, 'state', 'dispatch-auto', token + '.json'), 128 * 1024);
    runtimeRec = readBoundedJsonSafe(path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'));
    archiveRec = readBoundedJsonSafe(path.join(root, 'state', 'cursor-wake-binding-archives', token + '.json'), 128 * 1024);
  } catch {
    return { ...base, source_hashes: sourceHashes, reason_code: 'UNSAFE_OR_UNREADABLE_EVIDENCE' };
  }
  const effectiveTaskId = rowTaskId || stateRec.value?.task_id || intentRec.value?.task_id || runtimeRec.value?.task_id || null;
  const idChecks = [stateRec.value, intentRec.value, runtimeRec.value, archiveRec.value].filter(Boolean);
  if (idChecks.some((doc) => (doc.task_token && doc.task_token !== token) ||
      (effectiveTaskId && doc.task_id && doc.task_id !== effectiveTaskId))) {
    return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'TASK_IDENTITY_MISMATCH' };
  }
  if (hasActiveClaimForToken(root, token)) {
    return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_RECEIVER_CLAIM_PRESENT' };
  }
  const store = require('./cursor-wake-binding-store.js');
  const pool = require('./worker-pool-store.js');
  try {
    if (fs.existsSync(pool.configPath(root))) {
      const leases = pool.readLeases(root);
      if (leases.some((l) => l.task_token === token && ['ACTIVE', 'RESERVED'].includes(l.state))) {
        return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_POOL_LEASE_PRESENT' };
      }
    }
  } catch {
    return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'UNSAFE_OR_UNREADABLE_EVIDENCE' };
  }
  let scopedBinding = null;
  try { scopedBinding = store.readTaskBinding(root, token); }
  catch { return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'UNSAFE_OR_UNREADABLE_EVIDENCE' }; }
  let compatPointer = null;
  try { compatPointer = store.readCompatibilityPointer(root); } catch {}
  if (compatPointer && compatPointer.task_token === token && compatPointer.state === 'ARMED' && !scopedBinding) {
    scopedBinding = compatPointer;
  }

  const archivedSend = require('./archived-stopped-send.js');
  const recovery = require('./runtime-admission-recovery.js');
  const checks = { inventory: recovery.inventory, signalAbsent: recovery.signalAbsent, ...(options.archivedSendChecks || {}) };

  if (runtimeRec.present) {
    const rt = runtimeRec.value;
    if (rt.status === 'CHILD_EXITED_WITHOUT_RECEIPT') {
      const res = archivedSend.verifyArchivedChildExit(root, token, rt, options.archivedSendChecks || {});
      if (res.ok) {
        return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
          reason_code: null, evidence_kind: 'VERIFIED_ARCHIVED_CHILD_EXIT',
          archive_sha256: res.archive_sha256, source_hashes: sourceHashes };
      }
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: res.reason };
    }
    if (['STARTING', 'RUNNER_STARTING', 'RUNNER_RUNNING', 'RECEIPT_RECONCILIATION_FAILED',
        'DECIDED_NO_RETRY_SEND_UNCERTAIN'].includes(rt.status)) {
      if (!archiveRec.present) {
        return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'MISSING_ARCHIVE' };
      }
      const arch = archiveRec.value;
      const singleOk = (() => {
        try {
          return archivedSend.verifyArchivedStoppedRuntime(root, token, rt, {
            taskProcessAbsent: () => true, ...checks
          }) === true;
        } catch { return false; }
      })();
      const archOk = arch.schema_version === 1 && arch.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
        arch.task_token === token && (!effectiveTaskId || arch.task_id === effectiveTaskId) &&
        arch.delivery_outcome === 'UNKNOWN' && arch.no_retry === true &&
        arch.authorization?.source === 'USER_DIRECT' &&
        arch.authorization?.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' &&
        arch.operator_observation?.status === 'USER_CONFIRMED_STOPPED' &&
        verifyArchiveSourcesMatchDisk(root, arch) && singleOk;
      if (archOk) {
        return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
          reason_code: null, evidence_kind: 'VERIFIED_ARCHIVED_STOPPED_SEND',
          archive_sha256: archiveRec.sha256, source_hashes: sourceHashes };
      }
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'STOPPED_SEND_EVIDENCE_UNVERIFIED' };
    }
    if (rt.status === 'SPAWN_FAILED_NO_RETRY' && rt.no_retry === true && rt.supervisor_pid == null &&
        typeof rt.failed_at === 'string' && rt.failed_at.length > 0 && scopedBinding?.state !== 'ARMED') {
      return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
        reason_code: null, evidence_kind: 'VERIFIED_SPAWN_FAILURE_NO_RETRY', source_hashes: sourceHashes };
    }
  }

  const isPidAlive = typeof options.isPidAlive === 'function' ? options.isPidAlive
    : (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'ESRCH' ? false : null; } };
  const agyFiles = [
    path.join(root, 'state', 'agy-cli', token + '.plan.json'),
    path.join(root, 'state', 'agy-cli', token + '.agent.json'),
    path.join(root, 'state', 'agy-build-invocations', token + '.json')
  ];
  let agyPreSubmitCount = 0;
  for (const agyFile of agyFiles) {
    let agy;
    try { agy = readBoundedJsonSafe(agyFile); }
    catch { return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'UNSAFE_OR_UNREADABLE_EVIDENCE' }; }
    if (!agy.present) continue;
    const doc = agy.value;
    if (doc.task_token !== token || (effectiveTaskId && doc.task_id !== effectiveTaskId)) {
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'TASK_IDENTITY_MISMATCH' };
    }
    if (['SPAWNING_NO_RETRY', 'BUILD_EXEC_INTENT_NO_RETRY'].includes(doc.status)) {
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_OR_UNVERIFIED_PROCESS' };
    }
    const completed = Date.parse(doc.completed_at || '');
    const started = Date.parse(doc.started_at || '');
    if (doc.schema_version === 1 && doc.executor === 'agy-cli' && doc.status === 'FAILED_NOT_SUBMITTED' &&
        doc.submission_state === 'NOT_SUBMITTED' && doc.no_retry === true &&
        Number.isSafeInteger(doc.runner_pid) && doc.runner_pid > 0 && isPidAlive(doc.runner_pid, doc, completed) === false &&
        Number.isFinite(started) && Number.isFinite(completed) && completed >= started &&
        typeof doc.error_code === 'string' && doc.error_code.length > 0) {
      agyPreSubmitCount++;
    } else {
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'ASSERTED_STATUS_NOT_STOP_PROOF' };
    }
  }
  if (agyPreSubmitCount > 0 && scopedBinding?.state !== 'ARMED') {
    return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
      reason_code: null, evidence_kind: 'VERIFIED_AGY_PRE_SUBMIT_FAILURE', source_hashes: sourceHashes };
  }

  if (archiveRec.present) {
    const arch = archiveRec.value;
    const archivedStateOk = scopedBinding?.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' &&
      scopedBinding.no_retry === true && scopedBinding.task_token === token &&
      (!effectiveTaskId || scopedBinding.task_id === effectiveTaskId) &&
      scopedBinding.operator_archived_at === arch.archived_at &&
      scopedBinding.operator_archive_sha256 === store.bindingDigest(arch);
    const metaOk = arch.schema_version === 1 && arch.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
      arch.delivery_outcome === 'UNKNOWN' && arch.no_retry === true &&
      arch.authorization?.source === 'USER_DIRECT' &&
      arch.authorization?.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' &&
      arch.operator_observation?.status === 'USER_CONFIRMED_STOPPED' &&
      verifyArchiveSourcesMatchDisk(root, arch) && archivedStateOk;
    if (!metaOk) {
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'ARCHIVE_VERIFICATION_FAILED' };
    }
    if (arch.stopped_unbound_send_evidence) {
      const pids = [arch.stopped_unbound_send_evidence.runner_pid, arch.stopped_unbound_send_evidence.supervisor_pid]
        .filter((p) => p !== null && p !== undefined);
      if (!pids.length || pids.some((p) => !Number.isSafeInteger(p) || p < 1)) {
        return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_OR_UNVERIFIED_PROCESS' };
      }
      for (const pid of [...new Set(pids)]) {
        let inv;
        try { inv = checks.inventory(pid); } catch { inv = null; }
        if (!inv || inv.complete !== true || inv.matches !== 0 || checks.signalAbsent(pid) !== true) {
          return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_OR_UNVERIFIED_PROCESS' };
        }
      }
      if (typeof checks.taskProcessAbsent === 'function' && checks.taskProcessAbsent(token) !== true) {
        return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_OR_UNVERIFIED_PROCESS' };
      }
    }
    return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
      reason_code: null, evidence_kind: 'VERIFIED_OPERATOR_ARCHIVE',
      archive_sha256: archiveRec.sha256, source_hashes: sourceHashes };
  }

  if (scopedBinding && (!effectiveTaskId || scopedBinding.task_id === effectiveTaskId)) {
    const terminalEvidence = require('./cursor-terminal-evidence.js');
    const sessionEnd = terminalEvidence.findSessionEndProof(root, scopedBinding);
    const buildEnd = sessionEnd.status === 'SESSION_END_PROVEN' ? sessionEnd : terminalEvidence.findBuildCompleteResponseProof(root, scopedBinding);
    const terminal = buildEnd.status === 'NO_STOP_PROOF' ? terminalEvidence.findReviewedBuildEndProof(root, scopedBinding) : buildEnd;
    if (['SESSION_END_PROVEN', 'GENERATION_RESPONSE_END_PROVEN', 'REVIEWED_BUILD_RESPONSE_END_PROVEN'].includes(terminal.status)) {
      return { ...base, task_id: effectiveTaskId, provable: true, disposition: 'VERIFIED_STOPPED_OR_FENCED',
        reason_code: null, evidence_kind: 'VERIFIED_CURSOR_TERMINAL_PROOF',
        proof_sha256: terminal.proof_sha256 || null, source_hashes: sourceHashes };
    }
    if (scopedBinding.state === 'ARMED') {
      return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'LIVE_OR_ARMED_BINDING_PRESENT' };
    }
  }

  if (intentRec.present && !archiveRec.present) {
    return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'MISSING_ARCHIVE' };
  }
  return { ...base, task_id: effectiveTaskId, source_hashes: sourceHashes, reason_code: 'ASSERTED_STATUS_NOT_STOP_PROOF' };
}

function collectSupplementalEvidence(root, activeTasks, options = {}) {
  const items = [];
  const provableTokens = [];
  const blocked = [];
  const seen = new Set();
  for (const row of (activeTasks?.tasks || [])) {
    if (!row?.task_token || APPROVED_TOKENS.has(row.task_token) || seen.has(row.task_token)) continue;
    seen.add(row.task_token);
    const result = inspectSupplementalTaskEvidence(root, row, options);
    items.push(result);
    if (result.provable) provableTokens.push(row.task_token);
    else blocked.push({ task_token: result.task_token, task_id: result.task_id,
      state: result.observed_state, reason_code: result.reason_code, evidence_kind: result.evidence_kind });
  }
  return { inspected_count: items.length, provable_tokens: provableTokens, blocked, items };
}

function buildSupplementalProofRecord(transaction, evidence) {
  const body = {
    schema_version: 1,
    kind: 'OPERATOR_SUPPLEMENTAL_TASK_PROOF',
    maintenance_id: transaction.maintenance_id,
    authorization_reference: transaction.authorization_reference,
    task_token: evidence.task_token,
    task_id: evidence.task_id,
    delivery_outcome: 'UNKNOWN',
    no_retry: true,
    evidence_kind: evidence.evidence_kind,
    archive_sha256: evidence.archive_sha256 || null,
    proof_sha256_ref: evidence.proof_sha256 || null,
    source_hashes: evidence.source_hashes
  };
  return { ...body, record_sha256: digest(JSON.stringify(body)) };
}

function verifySupplementalProofBinding(root, transaction, proofRecord, options = {}) {
  if (!transaction || transaction.schema_version !== 1 ||
      transaction.scope !== 'REGISTERED_RUNTIME_SERVICES_AND_EXISTING_DATA_ROOT' ||
      !proofRecord || proofRecord.schema_version !== 1 ||
      proofRecord.kind !== 'OPERATOR_SUPPLEMENTAL_TASK_PROOF' ||
      proofRecord.maintenance_id !== transaction.maintenance_id ||
      proofRecord.authorization_reference !== transaction.authorization_reference ||
      proofRecord.delivery_outcome !== 'UNKNOWN' || proofRecord.no_retry !== true ||
      APPROVED_TOKENS.has(proofRecord.task_token)) {
    return { ok: false, reason_code: 'SUPPLEMENTAL_EVIDENCE_UNBOUND' };
  }
  const { record_sha256: actualSha, ...body } = proofRecord;
  if (!/^[a-f0-9]{64}$/i.test(actualSha || '') || digest(JSON.stringify(body)) !== actualSha ||
      transaction.supplemental_proof_digests?.[proofRecord.task_token] !== actualSha) {
    return { ok: false, reason_code: 'SUPPLEMENTAL_PROOF_HASH_MISMATCH' };
  }
  const live = inspectSupplementalTaskEvidence(root, { task_token: proofRecord.task_token, task_id: proofRecord.task_id }, options);
  if (!live.provable) return { ok: false, reason_code: live.reason_code || 'SUPPLEMENTAL_EVIDENCE_UNPROVABLE' };
  if (live.evidence_kind !== proofRecord.evidence_kind ||
      (live.archive_sha256 || null) !== (proofRecord.archive_sha256 || null) ||
      (live.proof_sha256 || null) !== (proofRecord.proof_sha256_ref || null) ||
      JSON.stringify(live.source_hashes) !== JSON.stringify(proofRecord.source_hashes)) {
    return { ok: false, reason_code: 'SOURCE_HASH_MISMATCH' };
  }
  return { ok: true, proof: proofRecord, live };
}

function verifiedSupplementalTokensForTransaction(root, transaction, options = {}) {
  const tokens = new Set();
  const list = Array.isArray(transaction?.supplemental_task_proofs) ? transaction.supplemental_task_proofs : [];
  for (const record of list) {
    const verified = verifySupplementalProofBinding(root, transaction, record, options);
    if (verified.ok) tokens.add(record.task_token);
  }
  return tokens;
}

function inheritPrior(root, { maintenanceId, authorizationReference, confirmation, transaction,
  processProbe, cursorProcessProbe, activeTaskInspector, activeTaskProofInspector, recordManifest, isPidAlive } = {}) {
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
  const latch = quiescence.inspect(root, typeof isPidAlive === 'function' ? { isPidAlive } : {});
  if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId ||
      latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents ||
      latch.shared_ui_lease !== 'ABSENT') throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
  if ((latch.active_agy_executions || 0) > 0 || (latch.unreadable_agy_executions || 0) > 0)
    throw Error('MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN');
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
  confirmation, processProbe, cursorProcessProbe, activeTaskInspector, recordManifest, isPidAlive, now = () => new Date() } = {}) {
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
  const latch = quiescence.inspect(root, typeof isPidAlive === 'function' ? { isPidAlive } : {});
  if (latch.state !== 'DRAINING' || latch.maintenance_id !== maintenanceId) throw Error('MAINTENANCE_LATCH_NOT_BOUND');
  if (latch.admission_lock !== 'ABSENT' || latch.active_send_records || latch.unreadable_send_records ||
      latch.running_receiver_claims || latch.unreadable_receiver_claims || latch.unreadable_send_intents) {
    throw Error('MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN');
  }
  if ((latch.active_agy_executions || 0) > 0 || (latch.unreadable_agy_executions || 0) > 0) {
    throw Error('MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN');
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
  inheritPrior, apply, isTokenIsolated, inspectSupplementalTaskEvidence, collectSupplementalEvidence,
  buildSupplementalProofRecord, verifySupplementalProofBinding, verifiedSupplementalTokensForTransaction };
