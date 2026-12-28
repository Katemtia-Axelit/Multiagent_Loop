'use strict';
/**
 * run-artifact-inheritance.js
 * ---------------------------------------------------------------------------
 * Opt-in, session-independent cross-run artifact inheritance contract
 * (`transport` -> `core`).
 *
 * Allows a new task (with a fresh `task_token` and new session) to consume
 * hash-verified partial/completed deliverables from an interrupted or
 * `UNKNOWN`/`no-retry` prior Run (AGY CLI or Cursor) without:
 *   - reviving or reusing the prior session (`conversation_id`),
 *   - retrying or mutating the prior `task_token`, journal, events, receipt,
 *     lease, or batch ledger,
 *   - rewriting preexisting unrelated user dirty files,
 *   - promoting `UNKNOWN` or truncated/insufficient evidence into `PASS`.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { checkBoundedFile, MAX_WRITE_SCOPE_FILES } = require('../core/scope-policy.js');
const agyContract = require('../core/agy-cli-contract.js');
const agyPublicRecovery = require('../core/agy-public-plan-recovery.js');
const poolContract = require('../core/worker-resource-pool.js');
const poolStore = require('../core/worker-pool-store.js');
const bindingStore = require('../core/cursor-wake-binding-store.js');
const { createAgyPidAliveProbe } = require('../core/runtime-maintenance-transaction.js');

const SCHEMA_VERSION = 1;
const SHA256_RE = /^[A-F0-9]{64}$/;
const TASK_ID_RE = /^[A-Za-z0-9_.:-]{8,110}$/;
const ITEM_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_EVIDENCE_ITEMS = 16;
const MAX_DIRTY_PROTECTION_ITEMS = 64;
const MAX_FILE_READ_BYTES = 16 * 1024 * 1024;

const INHERITANCE_STATUS = Object.freeze({
  VERIFIED: 'VERIFIED',
  DEGRADED_INSUFFICIENT_EVIDENCE: 'DEGRADED_INSUFFICIENT_EVIDENCE',
  REJECTED: 'REJECTED'
});

const SOURCE_EXECUTORS = Object.freeze(['agy-cli', 'cursor']);
const SOURCE_OUTCOMES = Object.freeze([
  'FAILED_UNKNOWN_NO_RETRY',
  'QUOTA_EXHAUSTED_NOT_SUBMITTED',
  'DISCONNECTED_UNKNOWN_NO_RETRY',
  'STOPPED_PARTIAL_NO_RETRY'
]);
const EVIDENCE_KINDS = Object.freeze([
  'journal',
  'events',
  'receipt',
  'collection',
  'review',
  'plan',
  'partial_response',
  'runtime',
  'archive',
  'settlement'
]);
const DEGRADATION_POLICIES = Object.freeze([
  'EXPLICIT_DEGRADE_NO_FAKE_PASS',
  'FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE'
]);

const ALLOWED_TOP_KEYS = new Set([
  'schema_version',
  'opt_in',
  'require_new_session',
  'source_task_token',
  'source_task_id',
  'source_executor',
  'source_outcome',
  'source_workspace',
  'source_delivery_policy',
  'source_evidence',
  'preexisting_user_dirty',
  'completed_artifacts',
  'partial_artifacts',
  'remaining_items',
  'remaining_write_scope',
  'degradation_policy'
]);

const ACTIVE_RUNTIME_STATUSES = new Set([
  'STARTING',
  'RUNNER_STARTING',
  'RUNNER_RUNNING',
  'RECEIPT_RECONCILIATION_FAILED'
]);

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
}

function hashCanonical(value) {
  return sha256Buffer(Buffer.from(JSON.stringify(value), 'utf8'));
}

function normalizeWorkspace(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cursorDrivePath = value.trim().match(/^\/([a-z]):[\\/](.*)$/i);
  const normalized = cursorDrivePath
    ? cursorDrivePath[1] + ':\\' + cursorDrivePath[2].replace(/[\\/]+/g, '\\')
    : value.trim();
  const resolved = path.resolve(normalized);
  try {
    return (fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved)).toLowerCase();
  } catch {
    return resolved.toLowerCase();
  }
}

function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 190) return false;
  if (rel.includes('\\') || rel.includes(':') || rel.includes('*') || rel.startsWith('/') || rel.endsWith('/')) {
    return false;
  }
  const parts = rel.split('/');
  return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function safeResolveUnder(baseDir, relPath, errorCode) {
  if (!isSafeRelativePath(relPath)) {
    throw Object.assign(new Error(errorCode), { code: errorCode });
  }
  const rootResolved = path.resolve(baseDir);
  let current = rootResolved;
  for (const seg of relPath.split('/')) {
    current = path.join(current, seg);
    let stat = null;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (stat && stat.isSymbolicLink()) {
      throw Object.assign(new Error(errorCode + '_SYMLINK'), { code: errorCode + '_SYMLINK' });
    }
  }
  if (!current.toLowerCase().startsWith(rootResolved.toLowerCase() + path.sep)) {
    throw Object.assign(new Error(errorCode), { code: errorCode });
  }
  return current;
}

function readRegularBounded(filePath, maxBytes = MAX_FILE_READ_BYTES) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    throw Object.assign(new Error('INHERITANCE_FILE_UNSAFE'), { code: 'INHERITANCE_FILE_UNSAFE' });
  }
  return fs.readFileSync(filePath);
}

function writeImmutable(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!readRegularBounded(file).equals(bytes)) throw Error('INHERITANCE_SNAPSHOT_CONFLICT');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Preserve only explicitly authorized evidence and deliverables, never user-dirty
// files. The manifest is committed last so an interrupted copy can be resumed.
function persistInheritanceSnapshot({ root, spec, workspace, taskToken }) {
  if (!agyContract.TOKEN.test(taskToken || '')) throw Error('INHERITANCE_SNAPSHOT_TOKEN_INVALID');
  const checked = validateInheritanceContract(spec, { currentTaskToken: taskToken, currentWorkspace: workspace });
  if (!checked.ok) throw Error(checked.issues[0]);
  const norm = checked.normalized;
  const entries = [];
  let total = 0;
  const sources = [
    ...norm.source_evidence.map((e) => ({ kind: e.kind, path: e.rel_path, sha256: e.sha256, root })),
    ...norm.completed_artifacts.map((e) => ({ kind: 'completed', ...e, root: workspace })),
    ...norm.partial_artifacts.map((e) => ({ kind: 'partial', ...e, root: workspace }))
  ];
  for (const source of sources) {
    const file = safeResolveUnder(source.root, source.path, 'INHERITANCE_SNAPSHOT_PATH_INVALID');
    const bytes = readRegularBounded(file);
    total += bytes.length;
    if (total > 64 * 1024 * 1024) throw Error('INHERITANCE_SNAPSHOT_TOO_LARGE');
    if (sha256Buffer(bytes) !== source.sha256) throw Error('INHERITANCE_SNAPSHOT_HASH_MISMATCH');
    const blob = safeResolveUnder(root, `state/run-artifact-inheritance/blobs/${source.sha256}.bin`, 'INHERITANCE_SNAPSHOT_PATH_INVALID');
    writeImmutable(blob, bytes);
    entries.push({ kind: source.kind, path: source.path, sha256: source.sha256 });
  }
  const manifest = { schema_version: 1, task_token: taskToken, source_task_token: norm.source_task_token,
    contract_sha256: checked.contract_sha256, entries, remaining_items: norm.remaining_items,
    remaining_write_scope: norm.remaining_write_scope };
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const file = safeResolveUnder(root, `state/run-artifact-inheritance/${taskToken}.json`, 'INHERITANCE_SNAPSHOT_PATH_INVALID');
  writeImmutable(file, bytes);
  return { path: file, sha256: sha256Buffer(bytes) };
}

function verifyInheritanceSnapshot({ root, spec, taskToken }) {
  if (!agyContract.TOKEN.test(taskToken || '')) throw Error('INHERITANCE_SNAPSHOT_TOKEN_INVALID');
  const checked = validateInheritanceContract(spec, { currentTaskToken: taskToken });
  if (!checked.ok) throw Error(checked.issues[0]);
  const file = safeResolveUnder(root, `state/run-artifact-inheritance/${taskToken}.json`, 'INHERITANCE_SNAPSHOT_PATH_INVALID');
  const bytes = readRegularBounded(file);
  const manifest = JSON.parse(bytes.toString('utf8'));
  const expectedEntries = [
    ...checked.normalized.source_evidence.map((e) => ({ kind: e.kind, path: e.rel_path, sha256: e.sha256 })),
    ...checked.normalized.completed_artifacts.map((e) => ({ kind: 'completed', path: e.path, sha256: e.sha256 })),
    ...checked.normalized.partial_artifacts.map((e) => ({ kind: 'partial', path: e.path, sha256: e.sha256 }))
  ];
  if (manifest.task_token !== taskToken || manifest.source_task_token !== spec.source_task_token ||
      manifest.contract_sha256 !== checked.contract_sha256 ||
      JSON.stringify(manifest.entries) !== JSON.stringify(expectedEntries) ||
      JSON.stringify(manifest.remaining_items) !== JSON.stringify(checked.normalized.remaining_items) ||
      JSON.stringify(manifest.remaining_write_scope) !== JSON.stringify(checked.normalized.remaining_write_scope)) {
    throw Error('INHERITANCE_SNAPSHOT_BINDING_MISMATCH');
  }
  for (const entry of manifest.entries) {
    if (!SHA256_RE.test(entry.sha256 || '')) throw Error('INHERITANCE_SNAPSHOT_HASH_INVALID');
    const blob = safeResolveUnder(root, `state/run-artifact-inheritance/blobs/${entry.sha256}.bin`, 'INHERITANCE_SNAPSHOT_PATH_INVALID');
    if (sha256Buffer(readRegularBounded(blob)) !== entry.sha256) throw Error('INHERITANCE_SNAPSHOT_HASH_MISMATCH');
  }
  return { path: file, sha256: sha256Buffer(bytes) };
}

function validateArtifactList(list, fieldCode, issues) {
  if (!Array.isArray(list) || list.length > MAX_WRITE_SCOPE_FILES) {
    issues.push(fieldCode + '_INVALID');
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push(fieldCode + '_ENTRY_INVALID');
      continue;
    }
    if (checkBoundedFile(item.path) !== item.path) {
      issues.push(fieldCode + '_PATH_INVALID');
      continue;
    }
    if (!['ADD', 'MODIFY'].includes(item.intent)) {
      issues.push(fieldCode + '_INTENT_INVALID');
    }
    if (!SHA256_RE.test(item.sha256 || '')) {
      issues.push(fieldCode + '_SHA256_INVALID');
    }
    if (!ITEM_ID_RE.test(item.item_id || '')) {
      issues.push(fieldCode + '_ITEM_ID_INVALID');
    }
    if (typeof item.summary !== 'string' || !item.summary.trim() || item.summary.length > 300) {
      issues.push(fieldCode + '_SUMMARY_INVALID');
    }
    const lower = item.path.toLowerCase();
    if (seen.has(lower)) issues.push(fieldCode + '_DUPLICATE_PATH');
    seen.add(lower);
    out.push({
      path: item.path,
      intent: item.intent,
      sha256: item.sha256,
      item_id: item.item_id,
      summary: item.summary.trim()
    });
  }
  return out;
}

/**
 * Pure schema & scope validation for `run_artifact_inheritance`.
 */
function validateInheritanceContract(spec, {
  currentTaskToken = null,
  currentWorkspace = null,
  mutation = null,
  writeScope = null,
  buildAllowedWriteFiles = null,
  hasDerivedScopePolicy = false
} = {}) {
  const issues = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, issues: ['INHERITANCE_CONTRACT_NOT_OBJECT'], normalized: null, contract_sha256: null };
  }
  for (const key of Object.keys(spec)) {
    if (!ALLOWED_TOP_KEYS.has(key)) issues.push('INHERITANCE_UNKNOWN_KEY:' + key);
  }
  if (spec.schema_version !== SCHEMA_VERSION) issues.push('INHERITANCE_SCHEMA_VERSION_INVALID');
  if (spec.opt_in !== true) issues.push('INHERITANCE_OPT_IN_REQUIRED');
  if (spec.require_new_session !== true) issues.push('INHERITANCE_NEW_SESSION_REQUIRED');
  if (!agyContract.TOKEN.test(spec.source_task_token || '')) {
    issues.push('INHERITANCE_SOURCE_TOKEN_INVALID');
  } else if (currentTaskToken && spec.source_task_token === currentTaskToken) {
    issues.push('INHERITANCE_SAME_TOKEN_REPLAY_FORBIDDEN');
  }
  if (!TASK_ID_RE.test(spec.source_task_id || '')) issues.push('INHERITANCE_SOURCE_TASK_ID_INVALID');
  if (!SOURCE_EXECUTORS.includes(spec.source_executor)) issues.push('INHERITANCE_SOURCE_EXECUTOR_INVALID');
  if (!SOURCE_OUTCOMES.includes(spec.source_outcome)) issues.push('INHERITANCE_SOURCE_OUTCOME_INVALID');
  if (spec.source_delivery_policy !== 'NO_RETRY_PRESERVE_UNKNOWN') {
    issues.push('INHERITANCE_SOURCE_DELIVERY_POLICY_INVALID');
  }
  if (typeof spec.source_workspace !== 'string' || !spec.source_workspace.trim()) {
    issues.push('INHERITANCE_SOURCE_WORKSPACE_REQUIRED');
  } else if (currentWorkspace && normalizeWorkspace(spec.source_workspace) !== normalizeWorkspace(currentWorkspace)) {
    issues.push('INHERITANCE_WORKSPACE_MISMATCH');
  }

  const evidence = [];
  if (!Array.isArray(spec.source_evidence) || spec.source_evidence.length === 0 ||
      spec.source_evidence.length > MAX_EVIDENCE_ITEMS) {
    issues.push('INHERITANCE_SOURCE_EVIDENCE_REQUIRED');
  } else {
    const seenRel = new Set();
    for (const ev of spec.source_evidence) {
      if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
        issues.push('INHERITANCE_SOURCE_EVIDENCE_ENTRY_INVALID');
        continue;
      }
      if (!EVIDENCE_KINDS.includes(ev.kind)) issues.push('INHERITANCE_EVIDENCE_KIND_INVALID');
      if (!isSafeRelativePath(ev.rel_path)) issues.push('INHERITANCE_EVIDENCE_PATH_INVALID');
      if (!SHA256_RE.test(ev.sha256 || '')) issues.push('INHERITANCE_EVIDENCE_SHA256_INVALID');
      const relNorm = String(ev.rel_path || '').toLowerCase();
      if (seenRel.has(relNorm)) issues.push('INHERITANCE_EVIDENCE_DUPLICATE');
    seenRel.add(relNorm);
      evidence.push({ kind: ev.kind, rel_path: ev.rel_path, sha256: ev.sha256 });
    }
    const hasPlanEv = evidence.some((ev) => ev.kind === 'plan');
    const hasPartialEv = evidence.some((ev) => ev.kind === 'partial_response');
    if (hasPlanEv && hasPartialEv) {
      issues.push('INHERITANCE_PARTIAL_AND_PLAN_CONFLICT');
    }
  }

  const userDirty = [];
  if (spec.preexisting_user_dirty !== undefined) {
    if (!Array.isArray(spec.preexisting_user_dirty) ||
        spec.preexisting_user_dirty.length > MAX_DIRTY_PROTECTION_ITEMS) {
      issues.push('INHERITANCE_USER_DIRTY_INVALID');
    } else {
      const seenDirty = new Set();
      for (const entry of spec.preexisting_user_dirty) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
            !isSafeRelativePath(entry.path) || !SHA256_RE.test(entry.sha256 || '')) {
          issues.push('INHERITANCE_USER_DIRTY_ENTRY_INVALID');
          continue;
        }
        const key = entry.path.toLowerCase();
        if (seenDirty.has(key)) issues.push('INHERITANCE_USER_DIRTY_DUPLICATE');
        seenDirty.add(key);
        userDirty.push({ path: entry.path, sha256: entry.sha256 });
      }
    }
  }

  const completed = spec.completed_artifacts === undefined
    ? []
    : validateArtifactList(spec.completed_artifacts, 'INHERITANCE_COMPLETED_ARTIFACTS', issues);
  const partial = spec.partial_artifacts === undefined
    ? []
    : validateArtifactList(spec.partial_artifacts, 'INHERITANCE_PARTIAL_ARTIFACTS', issues);

  const completedSet = new Set(completed.map((a) => a.path.toLowerCase()));
  for (const p of partial) {
    if (completedSet.has(p.path.toLowerCase())) {
      issues.push('INHERITANCE_COMPLETED_PARTIAL_OVERLAP');
    }
  }

  const remainingWriteScope = [];
  if (!Array.isArray(spec.remaining_write_scope) ||
      spec.remaining_write_scope.length > MAX_WRITE_SCOPE_FILES) {
    issues.push('INHERITANCE_REMAINING_SCOPE_INVALID');
  } else {
    const seenScope = new Set();
    for (const rel of spec.remaining_write_scope) {
      if (checkBoundedFile(rel) !== rel) {
        issues.push('INHERITANCE_REMAINING_SCOPE_PATH_INVALID');
        continue;
      }
      const lower = rel.toLowerCase();
      if (seenScope.has(lower)) issues.push('INHERITANCE_REMAINING_SCOPE_DUPLICATE');
      if (completedSet.has(lower)) issues.push('INHERITANCE_COMPLETED_IN_REMAINING_SCOPE');
      seenScope.add(lower);
      remainingWriteScope.push(rel);
    }
  }
  const remainingScopeSet = new Set(remainingWriteScope.map((p) => p.toLowerCase()));

  for (const p of partial) {
    if (!remainingScopeSet.has(p.path.toLowerCase())) {
      issues.push('INHERITANCE_PARTIAL_OUTSIDE_REMAINING_SCOPE');
    }
  }

  const remainingItems = [];
  if (!Array.isArray(spec.remaining_items) || spec.remaining_items.length === 0 ||
      spec.remaining_items.length > MAX_WRITE_SCOPE_FILES) {
    issues.push('INHERITANCE_REMAINING_ITEMS_REQUIRED');
  } else {
    const seenItems = new Set();
    for (const item of spec.remaining_items) {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
          !ITEM_ID_RE.test(item.item_id || '') ||
          typeof item.description !== 'string' || !item.description.trim() || item.description.length > 300 ||
          !Array.isArray(item.paths) || item.paths.length > MAX_WRITE_SCOPE_FILES) {
        issues.push('INHERITANCE_REMAINING_ITEM_INVALID');
        continue;
      }
      if (seenItems.has(item.item_id)) issues.push('INHERITANCE_REMAINING_ITEM_DUPLICATE');
      seenItems.add(item.item_id);
      for (const p of item.paths) {
        if (checkBoundedFile(p) !== p) issues.push('INHERITANCE_REMAINING_ITEM_PATH_INVALID');
        else if (!remainingScopeSet.has(p.toLowerCase())) issues.push('INHERITANCE_REMAINING_ITEM_OUTSIDE_SCOPE');
      }
      remainingItems.push({
        item_id: item.item_id,
        description: item.description.trim(),
        paths: item.paths.slice()
      });
    }
  }

  const effectiveScope = mutation === 'ALLOW' && Array.isArray(writeScope)
    ? writeScope
    : mutation === 'READ_ONLY'
      ? (Array.isArray(buildAllowedWriteFiles)
        ? buildAllowedWriteFiles
        : (hasDerivedScopePolicy ? null : (Array.isArray(writeScope) ? writeScope : [])))
      : Array.isArray(buildAllowedWriteFiles) && buildAllowedWriteFiles.length > 0
        ? buildAllowedWriteFiles
        : null;
  if (effectiveScope) {
    const effectiveSet = new Set(effectiveScope.map((p) => String(p).toLowerCase()));
    for (const rel of remainingWriteScope) {
      if (!effectiveSet.has(rel.toLowerCase())) {
        issues.push('INHERITANCE_REMAINING_SCOPE_EXCEEDS_TASK_SCOPE');
      }
    }
    for (const c of completed) {
      if (effectiveSet.has(c.path.toLowerCase())) {
        issues.push('INHERITANCE_COMPLETED_IN_MUTABLE_TASK_SCOPE');
      }
    }
  }

  const degradationPolicy = spec.degradation_policy || 'EXPLICIT_DEGRADE_NO_FAKE_PASS';
  if (!DEGRADATION_POLICIES.includes(degradationPolicy)) {
    issues.push('INHERITANCE_DEGRADATION_POLICY_INVALID');
  }

  const uniqueIssues = [...new Set(issues)];
  if (uniqueIssues.length > 0) {
    return { ok: false, issues: uniqueIssues, normalized: null, contract_sha256: null };
  }
  const normalized = {
    schema_version: SCHEMA_VERSION,
    opt_in: true,
    require_new_session: true,
    source_task_token: spec.source_task_token,
    source_task_id: spec.source_task_id,
    source_executor: spec.source_executor,
    source_outcome: spec.source_outcome,
    source_workspace: spec.source_workspace,
    source_delivery_policy: 'NO_RETRY_PRESERVE_UNKNOWN',
    source_evidence: evidence,
    preexisting_user_dirty: userDirty,
    completed_artifacts: completed,
    partial_artifacts: partial,
    remaining_items: remainingItems,
    remaining_write_scope: remainingWriteScope,
    degradation_policy: degradationPolicy
  };
  return {
    ok: true,
    issues: [],
    normalized,
    contract_sha256: hashCanonical(normalized)
  };
}

function readJsonSafe(filePath, maxBytes = 2 * 1024 * 1024) {
  try {
    const buf = readRegularBounded(filePath, maxBytes);
    return JSON.parse(buf.toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Verify that neither the source task nor the target workspace currently has an
 * active writer, unreleased source lease, or in-flight runtime record.
 * Never mutates or releases any source lease/binding/ledger.
 */
function detectSourceActiveWriter({
  root,
  sourceTaskToken,
  workspace,
  currentTaskToken = null,
  activeWriterProbe = null,
  pidAliveProbe = null,
  requireSuccessorOwnership = false,
  requireStoppedSource = false
}) {
  if (typeof activeWriterProbe === 'function') {
    const probe = activeWriterProbe({ root, sourceTaskToken, workspace, currentTaskToken });
    if (probe && (probe.active === true || probe.conflict === true)) {
      return {
        ok: false,
        code: probe.code || 'INHERITANCE_ACTIVE_WRITER_CONFLICT',
        detail: probe.detail || 'active writer probe reported conflict'
      };
    }
  }

  const targetNorm = poolContract.normalizeWorkspace(workspace);
  const poolConfigured = fs.existsSync(poolStore.configPath(root));
  if (poolConfigured) {
    const leases = poolStore.readLeases(root);
    const sourceLease = leases.find((l) => l.task_token === sourceTaskToken);
    if (sourceLease) {
      return {
        ok: false,
        code: sourceLease.state === 'UNKNOWN'
          ? 'INHERITANCE_SOURCE_UNKNOWN_LEASE_NOT_ISOLATED'
          : 'INHERITANCE_SOURCE_LEASE_STILL_ACTIVE',
        detail: `source lease held by ${sourceLease.worker_id} (${sourceLease.state})`
      };
    }
    const workspaceLease = leases.find((l) =>
      l.task_token !== currentTaskToken &&
      poolContract.normalizeWorkspace(l.workspace_path) === targetNorm &&
      ['RESERVED', 'ACTIVE', 'DRAINING', 'UNKNOWN'].includes(l.state)
    );
    if (workspaceLease) {
      return {
        ok: false,
        code: 'INHERITANCE_WORKSPACE_LEASE_CONFLICT',
        detail: `workspace lease held by ${workspaceLease.task_token} (${workspaceLease.state})`
      };
    }
    const locks = poolStore.readWorkspaceLocks(root);
    const conflictLock = locks.find((lock) =>
      lock.task_token !== currentTaskToken &&
      poolContract.normalizeWorkspace(lock.workspace_path) === targetNorm
    );
    if (conflictLock) {
      return {
        ok: false,
        code: 'INHERITANCE_WORKSPACE_LOCK_CONFLICT',
        detail: `workspace lock held by ${conflictLock.task_token}`
      };
    }
    if (requireSuccessorOwnership) {
      const ownLeases = leases.filter((l) =>
        l.task_token === currentTaskToken &&
        poolContract.normalizeWorkspace(l.workspace_path) === targetNorm &&
        ['RESERVED', 'ACTIVE'].includes(l.state)
      );
      const ownLocks = locks.filter((lock) =>
        lock.task_token === currentTaskToken &&
        poolContract.normalizeWorkspace(lock.workspace_path) === targetNorm
      );
      if (ownLeases.length !== 1 || ownLocks.length !== 1) {
        return {
          ok: false,
          code: 'INHERITANCE_SUCCESSOR_WRITE_OWNERSHIP_REQUIRED',
          detail: `expected exclusive successor lease/lock for ${currentTaskToken || 'UNKNOWN'}`
        };
      }
    }
  }

  const runtime = readJsonSafe(path.join(root, 'state', 'dispatch-auto-runtime', sourceTaskToken + '.json'));
  if (runtime && ACTIVE_RUNTIME_STATUSES.has(String(runtime.status || ''))) {
    return {
      ok: false,
      code: 'INHERITANCE_SOURCE_RUNTIME_ACTIVE',
      detail: `source runtime status is ${runtime.status}`
    };
  }

  const aliveFn = typeof pidAliveProbe === 'function' ? pidAliveProbe : createAgyPidAliveProbe();
  if (runtime && Number.isInteger(runtime.runner_pid) && runtime.runner_pid > 0) {
    const endMs = Date.parse(runtime.runner_exited_at || runtime.failed_at || runtime.started_at || '');
    if (Number.isFinite(endMs) && aliveFn(runtime.runner_pid, runtime, endMs) !== false) {
      return {
        ok: false,
        code: 'INHERITANCE_SOURCE_WRITER_ALIVE',
        detail: `source runtime PID ${runtime.runner_pid} is still alive or unverified`
      };
    }
  }

  let hasStoppedAgyJournal = false;
  for (const suffix of ['.plan.json', '.agent.json', '.build.json']) {
    const journal = readJsonSafe(path.join(root, 'state', 'agy-cli', sourceTaskToken + suffix));
    if (!journal) continue;
    if (journal.status === 'SPAWNING_NO_RETRY') {
      return {
        ok: false,
        code: 'INHERITANCE_SOURCE_EXECUTION_IN_FLIGHT',
        detail: `source AGY journal ${suffix} is still SPAWNING_NO_RETRY`
      };
    }
    if (Number.isInteger(journal.runner_pid) && journal.runner_pid > 0) {
      const endMs = Date.parse(journal.finished_at || journal.failed_at || journal.started_at || '');
      if (Number.isFinite(endMs) && aliveFn(journal.runner_pid, journal, endMs) !== false) {
        return {
          ok: false,
          code: 'INHERITANCE_SOURCE_WRITER_ALIVE',
          detail: `source AGY journal ${suffix} PID ${journal.runner_pid} is still alive or unverified`
        };
      }
    }
    if (['FAILED_UNKNOWN_NO_RETRY', 'FAILED_NOT_SUBMITTED'].includes(journal.status) && journal.no_retry === true) {
      hasStoppedAgyJournal = true;
    }
  }

  const agyBuild = readJsonSafe(path.join(root, 'state', 'agy-build-invocations', sourceTaskToken + '.json'));
  if (agyBuild && agyBuild.status === 'BUILD_EXEC_INTENT_NO_RETRY') {
    return {
      ok: false,
      code: 'INHERITANCE_SOURCE_BUILD_IN_FLIGHT',
      detail: 'source AGY build invocation is still BUILD_EXEC_INTENT_NO_RETRY'
    };
  }
  const cursorBuild = readJsonSafe(path.join(root, 'state', 'cursor-build-invocations', sourceTaskToken + '.json'));
  if (cursorBuild && cursorBuild.status === 'BUILD_CLICK_INTENT_NO_RETRY') {
    return {
      ok: false,
      code: 'INHERITANCE_SOURCE_BUILD_IN_FLIGHT',
      detail: 'source Cursor build invocation is still BUILD_CLICK_INTENT_NO_RETRY'
    };
  }

  const sourceBinding = bindingStore.scopedBinding(root, sourceTaskToken);
  if (sourceBinding && sourceBinding.state === 'ARMED') {
    const stoppedBuild = agyBuild && agyBuild.status === 'BUILD_EXEC_UNCERTAIN_NO_RETRY';
    const stoppedRuntime = runtime && !ACTIVE_RUNTIME_STATUSES.has(String(runtime.status || ''));
    if (!hasStoppedAgyJournal && !stoppedBuild && !stoppedRuntime) {
      return {
        ok: false,
        code: 'INHERITANCE_SOURCE_BINDING_STILL_ARMED',
        detail: 'source binding is ARMED with no terminal/stopped evidence'
      };
    }
  }

  if (requireStoppedSource && !hasStoppedAgyJournal &&
      !(runtime && ['DECISION_REQUIRED', 'SPAWN_FAILED_NO_RETRY', 'CHILD_EXITED_WITHOUT_RECEIPT'].includes(String(runtime.status || '')))) {
    return {
      ok: false,
      code: 'INHERITANCE_SOURCE_NOT_PROVEN_STOPPED',
      detail: 'source task lacks stopped terminal/journal evidence'
    };
  }

  const bindingsDir = path.join(root, 'state', 'cursor-wake-bindings');
  if (fs.existsSync(bindingsDir)) {
    for (const fileName of fs.readdirSync(bindingsDir).filter((n) => n.endsWith('.json'))) {
      const other = readJsonSafe(path.join(bindingsDir, fileName));
      const b = other?.record_kind === 'BINDING_SNAPSHOT' ? other.binding : other;
      if (!b || b.task_token === currentTaskToken || b.task_token === sourceTaskToken) continue;
      if (normalizeWorkspace(b.expected_workspace) !== targetNorm) continue;
      if (b.state === 'ARMED') {
        const otherRuntime = readJsonSafe(path.join(root, 'state', 'dispatch-auto-runtime', b.task_token + '.json'));
        const otherStopped = ['.plan.json', '.build.json'].some((suffix) => {
          const j = readJsonSafe(path.join(root, 'state', 'agy-cli', b.task_token + suffix));
          return j && ['FAILED_UNKNOWN_NO_RETRY', 'FAILED_NOT_SUBMITTED'].includes(j.status);
        }) || (otherRuntime && !ACTIVE_RUNTIME_STATUSES.has(String(otherRuntime.status || '')));
        if (!otherStopped) {
          return {
            ok: false,
            code: 'INHERITANCE_WORKSPACE_OTHER_ACTIVE_BINDING',
            detail: `other ARMED binding held by ${b.task_token}`
          };
        }
      }
    }
  }

  return { ok: true, code: 'NO_ACTIVE_WRITER_PROVEN' };
}

function inspectEvidenceRecord(kind, rawText, expectedSourceToken, spec) {
  if (kind === 'events') {
    const lines = rawText.split(/\r?\n/).filter((l) => l.trim());
    let truncated = false;
    let ambiguous = false;
    let stepCount = 0;
    for (const line of lines) {
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'step_update') stepCount++;
      if (ev.type === 'result') {
        if (ev.visible_response_truncated === true) truncated = true;
        if (ev.is_error === true) ambiguous = true;
      }
      if (ev.type === 'visible_diagnostic_summary' && ev.stream_anomaly?.stream_ambiguous) {
        ambiguous = true;
      }
    }
    return { truncated, ambiguous, stepCount };
  }
  if (kind === 'partial_response') {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw Object.assign(new Error('INHERITANCE_PARTIAL_RESPONSE_INVALID_JSON'), {
        code: 'INHERITANCE_PARTIAL_RESPONSE_INVALID_JSON'
      });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        parsed.schema_version !== 1 ||
        parsed.kind !== agyPublicRecovery.PARTIAL_HANDOFF_KIND ||
        parsed.unverified_partial_context !== true ||
        parsed.reconstructed !== false ||
        parsed.original_status !== 'FAILED_UNKNOWN_NO_RETRY' ||
        parsed.original_submission_state !== 'UNKNOWN' ||
        parsed.no_retry !== true ||
        parsed.task_token !== expectedSourceToken ||
        parsed.source_task_token !== expectedSourceToken ||
        parsed.task_id !== spec.source_task_id ||
        parsed.source_task_id !== spec.source_task_id ||
        spec.source_executor !== 'agy-cli' ||
        normalizeWorkspace(parsed.workspace) !== normalizeWorkspace(spec.source_workspace) ||
        !agyContract.isValidUuid(parsed.conversation_id) ||
        !agyContract.isValidLocalInvocationId(parsed.local_invocation_id) ||
        parsed.model_verified !== true ||
        !parsed.requested_model || parsed.requested_model !== parsed.observed_model ||
        !SHA256_RE.test(parsed.journal_sha256 || '') ||
        !SHA256_RE.test(parsed.events_sha256 || '')) {
      throw Object.assign(new Error('INHERITANCE_PARTIAL_RESPONSE_IDENTITY_INVALID'), {
        code: 'INHERITANCE_PARTIAL_RESPONSE_IDENTITY_INVALID'
      });
    }
    if (parsed.classification !== agyPublicRecovery.PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE ||
        parsed.usable_text !== true) {
      throw Object.assign(new Error('INHERITANCE_PARTIAL_RESPONSE_NOT_USABLE'), {
        code: 'INHERITANCE_PARTIAL_RESPONSE_NOT_USABLE'
      });
    }
    if (typeof parsed.excerpt_text !== 'string' || !parsed.excerpt_text.trim() ||
        !Number.isInteger(parsed.excerpt_chars) ||
        parsed.excerpt_chars !== parsed.excerpt_text.length ||
        parsed.excerpt_chars > agyPublicRecovery.MAX_PARTIAL_EXCERPT_CHARS ||
        sha256Buffer(Buffer.from(parsed.excerpt_text, 'utf8')) !== parsed.excerpt_sha256) {
      throw Object.assign(new Error('INHERITANCE_PARTIAL_RESPONSE_EXCERPT_INVALID'), {
        code: 'INHERITANCE_PARTIAL_RESPONSE_EXCERPT_INVALID'
      });
    }
    const secretScan = agyContract.scanSecretPatterns(parsed.excerpt_text);
    if (!secretScan.ok) {
      throw Object.assign(new Error(secretScan.code), { code: secretScan.code });
    }
    return parsed;
  }
  if (!['journal', 'receipt', 'collection', 'review', 'runtime', 'archive', 'settlement'].includes(kind)) {
    return null;
  }
  const parsed = JSON.parse(rawText);
  if (['journal', 'receipt'].includes(kind) &&
      (!parsed || parsed.task_token !== expectedSourceToken || parsed.task_id !== spec.source_task_id ||
       (parsed.workspace && normalizeWorkspace(parsed.workspace) !== normalizeWorkspace(spec.source_workspace)) ||
       (parsed.executor && parsed.executor !== spec.source_executor))) {
    throw Object.assign(new Error('INHERITANCE_SOURCE_EVIDENCE_IDENTITY_MISMATCH'), {
      code: 'INHERITANCE_SOURCE_EVIDENCE_IDENTITY_MISMATCH'
    });
  }
  if (kind === 'collection' &&
      (parsed?.task_token !== expectedSourceToken || parsed?.executor !== spec.source_executor ||
       !parsed?.identity?.workspace || normalizeWorkspace(parsed.identity.workspace) !== normalizeWorkspace(spec.source_workspace))) {
    throw Object.assign(new Error('INHERITANCE_SOURCE_EVIDENCE_IDENTITY_MISMATCH'), {
      code: 'INHERITANCE_SOURCE_EVIDENCE_IDENTITY_MISMATCH'
    });
  }
  if (parsed && typeof parsed === 'object' && parsed.task_token && parsed.task_token !== expectedSourceToken) {
    throw Object.assign(new Error('INHERITANCE_SOURCE_EVIDENCE_TOKEN_MISMATCH'), {
      code: 'INHERITANCE_SOURCE_EVIDENCE_TOKEN_MISMATCH'
    });
  }
  if (kind === 'journal') {
    if (parsed?.status === 'SPAWNING_NO_RETRY') {
      throw Object.assign(new Error('INHERITANCE_SOURCE_EXECUTION_IN_FLIGHT'), {
        code: 'INHERITANCE_SOURCE_EXECUTION_IN_FLIGHT'
      });
    }
    if (spec.source_outcome === 'QUOTA_EXHAUSTED_NOT_SUBMITTED' &&
        parsed?.submission_state && parsed.submission_state !== 'NOT_SUBMITTED') {
      throw Object.assign(new Error('INHERITANCE_SOURCE_OUTCOME_MISMATCH'), {
        code: 'INHERITANCE_SOURCE_OUTCOME_MISMATCH'
      });
    }
  }
  return parsed;
}

function resolveWorkspacePath(workspace, relPath, safeFileFn) {
  if (typeof safeFileFn === 'function') return safeFileFn(workspace, relPath);
  return safeResolveUnder(workspace, relPath, 'INHERITANCE_WORKSPACE_PATH_INVALID');
}

function verifyWorkspaceEntries(workspace, entries, safeFileFn, mismatchCode) {
  const verified = [];
  for (const entry of entries) {
    let abs;
    try {
      abs = entry.intent
        ? resolveWorkspacePath(workspace, entry.path, safeFileFn)
        : safeResolveUnder(workspace, entry.path, 'INHERITANCE_USER_DIRTY_PATH_INVALID');
    } catch (error) {
      return { ok: false, code: error.code || mismatchCode, detail: entry.path };
    }
    let buf;
    try {
      buf = readRegularBounded(abs);
    } catch {
      return { ok: false, code: mismatchCode, detail: `missing or unreadable: ${entry.path}` };
    }
    const actualSha = sha256Buffer(buf);
    if (actualSha !== entry.sha256) {
      return {
        ok: false,
        code: mismatchCode,
        detail: `${entry.path} expected ${entry.sha256} got ${actualSha}`
      };
    }
    verified.push({ ...entry, actual_sha256: actualSha, bytes: buf.length });
  }
  return { ok: true, verified };
}

function modelProfileForAgyModel(modelId) {
  const map = {
    'gemini-4-neon-high': { model: 'Gemini 4 Neon', reasoning: 'High', context: 'default', fast: false },
    'gemini-4-neon-low': { model: 'Gemini 4 Neon', reasoning: 'Low', context: 'default', fast: false },
    'gemini-helium-high': { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false },
    'gemini-helium-medium': { model: 'Gemini Helium', reasoning: 'Medium', context: 'default', fast: false },
    'gemini-4-hydrogen-high': { model: 'Gemini Hydrogen', reasoning: 'High', context: 'default', fast: false },
    'claude-opus-5-5-medium': { model: 'Claude Opus 5.5', reasoning: 'Medium', context: 'default', fast: false },
    'claude-sonnet-5-5-medium': { model: 'Claude Sonnet 5.5', reasoning: 'Medium', context: 'default', fast: false }
  };
  return map[modelId] || null;
}

function buildSourceTaskForPartialRevalidation(root, norm, partialManifest) {
  const sourceTaskPath = path.join(root, 'tasks', norm.source_task_token + '.json');
  const storedTask = readJsonSafe(sourceTaskPath);
  if (storedTask) {
    if (storedTask.task_token !== norm.source_task_token ||
        storedTask.task_id !== norm.source_task_id ||
        storedTask.executor !== 'agy-cli' ||
        storedTask.mode !== 'Plan' ||
        normalizeWorkspace(storedTask.workspace) !== normalizeWorkspace(norm.source_workspace)) {
      throw Object.assign(new Error('INHERITANCE_SOURCE_TASK_IDENTITY_MISMATCH'), {
        code: 'INHERITANCE_SOURCE_TASK_IDENTITY_MISMATCH'
      });
    }
    return storedTask;
  }
  const modelProfile = modelProfileForAgyModel(partialManifest.requested_model);
  if (!modelProfile) {
    throw Object.assign(new Error('INHERITANCE_SOURCE_MODEL_PROFILE_UNSUPPORTED'), {
      code: 'INHERITANCE_SOURCE_MODEL_PROFILE_UNSUPPORTED'
    });
  }
  return {
    task_id: norm.source_task_id,
    task_token: norm.source_task_token,
    executor: 'agy-cli',
    mode: 'Plan',
    workspace: norm.source_workspace,
    model_profile: modelProfile
  };
}

/**
 * Full disk-grounded verification of an opt-in inheritance contract before
 * prepare/preflight/send/build.
 */
function verifyInheritanceOnDisk({
  root,
  spec,
  workspace,
  currentTaskToken = null,
  activeWriterProbe = null,
  pidAliveProbe = null,
  baselineFn = null,
  safeFileFn = null,
  checkWriter = true,
  requireSuccessorOwnership = false,
  verifyPartialBaseline = true,
  taskContractContext = {}
}) {
  const contractCheck = validateInheritanceContract(spec, {
    currentTaskToken,
    currentWorkspace: workspace,
    ...taskContractContext
  });
  if (!contractCheck.ok) {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      code: contractCheck.issues[0] || 'INHERITANCE_CONTRACT_INVALID',
      issues: contractCheck.issues,
      degradation_reason: null,
      contract_sha256: null
    };
  }
  const norm = contractCheck.normalized;
  const hasPartialResponseEvidence = norm.source_evidence.some((ev) => ev.kind === 'partial_response');

  if (checkWriter) {
    const writer = detectSourceActiveWriter({
      root,
      sourceTaskToken: norm.source_task_token,
      workspace,
      currentTaskToken,
      activeWriterProbe,
      pidAliveProbe,
      requireSuccessorOwnership,
      requireStoppedSource: hasPartialResponseEvidence
    });
    if (!writer.ok) {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: writer.code,
        detail: writer.detail,
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
  }

  const evidenceSnapshot = [];
  let streamTruncatedOrAmbiguous = false;
  let hasJournalOrReceipt = false;
  let hasEventsOrCollection = false;
  let journalIndicatesEmptyUnknown = false;
  let journalEventsSha = null;
  let journalEvidenceSha = null;
  const eventHashes = [];
  const partialResponses = [];

  for (const ev of norm.source_evidence) {
    let abs;
    try {
      abs = safeResolveUnder(root, ev.rel_path, 'INHERITANCE_SOURCE_EVIDENCE_PATH_INVALID');
    } catch (error) {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: error.code || 'INHERITANCE_SOURCE_EVIDENCE_PATH_INVALID',
        detail: ev.rel_path,
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
    let buf;
    try {
      buf = readRegularBounded(abs);
    } catch {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_SOURCE_EVIDENCE_MISSING',
        detail: ev.rel_path,
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
    const actualSha = sha256Buffer(buf);
    if (actualSha !== ev.sha256) {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_SOURCE_EVIDENCE_HASH_MISMATCH',
        detail: `${ev.rel_path} expected ${ev.sha256} got ${actualSha}`,
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
    let parsedMeta = null;
    try {
      parsedMeta = inspectEvidenceRecord(ev.kind, buf.toString('utf8'), norm.source_task_token, norm);
    } catch (error) {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: error.code || 'INHERITANCE_SOURCE_EVIDENCE_INVALID',
        detail: ev.rel_path,
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
    if (ev.kind === 'journal' || ev.kind === 'receipt') hasJournalOrReceipt = true;
    if (ev.kind === 'journal') journalEvidenceSha = actualSha;
    if (ev.kind === 'events') eventHashes.push(actualSha);
    if (ev.kind === 'collection') hasEventsOrCollection = true;
    if (ev.kind === 'partial_response') {
      partialResponses.push({ ev, parsedMeta, actualSha });
    }
    if (ev.kind === 'journal' && parsedMeta) {
      journalEventsSha = parsedMeta.events_sha256 || null;
      if (parsedMeta.events_truncated === true || parsedMeta.visible_response_truncated === true) {
        streamTruncatedOrAmbiguous = true;
      }
      if ((parsedMeta.response_chars === 0 || parsedMeta.response_chars == null) &&
          (parsedMeta.step_count === 0 || parsedMeta.step_count == null)) {
        journalIndicatesEmptyUnknown = true;
      }
    }
    if (ev.kind === 'events' && parsedMeta && (parsedMeta.truncated || parsedMeta.ambiguous)) {
      streamTruncatedOrAmbiguous = true;
    }
    evidenceSnapshot.push({ ...ev, bytes: buf.length, actual_sha256: actualSha });
  }
  if (journalEventsSha && eventHashes.length) {
    if (!eventHashes.includes(journalEventsSha)) {
      return { ok: false, status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_SOURCE_EVENTS_JOURNAL_MISMATCH',
        degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
    }
    hasEventsOrCollection = true;
  }

  for (const { parsedMeta } of partialResponses) {
    if (journalEvidenceSha && parsedMeta.journal_sha256 !== journalEvidenceSha) {
      return { ok: false, status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_PARTIAL_RESPONSE_JOURNAL_SHA_MISMATCH',
        degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
    }
    if (eventHashes.length && !eventHashes.includes(parsedMeta.events_sha256)) {
      return { ok: false, status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_PARTIAL_RESPONSE_EVENTS_SHA_MISMATCH',
        degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
    }
    if (parsedMeta.excerpt_file) {
      try {
        const excerptAbs = safeResolveUnder(root, parsedMeta.excerpt_file, 'INHERITANCE_PARTIAL_EXCERPT_PATH_INVALID');
        const excerptBytes = readRegularBounded(excerptAbs, agyPublicRecovery.MAX_PARTIAL_EXCERPT_CHARS * 4);
        if (sha256Buffer(excerptBytes) !== parsedMeta.excerpt_sha256 ||
            excerptBytes.toString('utf8') !== parsedMeta.excerpt_text) {
          return { ok: false, status: INHERITANCE_STATUS.REJECTED,
            code: 'INHERITANCE_PARTIAL_EXCERPT_HASH_MISMATCH',
            degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
        }
      } catch (error) {
        return { ok: false, status: INHERITANCE_STATUS.REJECTED,
          code: error.code || 'INHERITANCE_PARTIAL_EXCERPT_INVALID',
          degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
      }
    }
    let liveClassified;
    try {
      const sourceTask = buildSourceTaskForPartialRevalidation(root, norm, parsedMeta);
      liveClassified = agyPublicRecovery.classifyAgyPublicOutput(root, norm.source_task_token, sourceTask);
    } catch (error) {
      return { ok: false, status: INHERITANCE_STATUS.REJECTED,
        code: error.code || error.message || 'INHERITANCE_PARTIAL_SOURCE_REVALIDATION_FAILED',
        degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
    }
    if (liveClassified.classification !== agyPublicRecovery.PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE ||
        liveClassified.journal_sha256 !== parsedMeta.journal_sha256 ||
        liveClassified.events_sha256 !== parsedMeta.events_sha256 ||
        liveClassified.conversation_id !== parsedMeta.conversation_id ||
        liveClassified.local_invocation_id !== parsedMeta.local_invocation_id ||
        liveClassified.requested_model !== parsedMeta.requested_model ||
        liveClassified.observed_model !== parsedMeta.observed_model ||
        liveClassified.excerpt_sha256 !== parsedMeta.excerpt_sha256 ||
        liveClassified.excerpt_text !== parsedMeta.excerpt_text) {
      return { ok: false, status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_PARTIAL_SOURCE_REVALIDATION_MISMATCH',
        degradation_reason: null, contract_sha256: contractCheck.contract_sha256 };
    }
  }

  if (typeof baselineFn === 'function') {
    let base;
    try {
      base = baselineFn(workspace);
    } catch {
      return {
        ok: false,
        status: INHERITANCE_STATUS.REJECTED,
        code: 'INHERITANCE_WORKSPACE_BASELINE_UNVERIFIED',
        degradation_reason: null,
        contract_sha256: contractCheck.contract_sha256
      };
    }
    if (norm.preexisting_user_dirty.length > 0) {
      const dirtyMap = new Map((base.dirty || []).map((d) => [d.path.toLowerCase(), d.sha256]));
      for (const expected of norm.preexisting_user_dirty) {
        if (dirtyMap.get(expected.path.toLowerCase()) !== expected.sha256) {
          return {
            ok: false,
            status: INHERITANCE_STATUS.REJECTED,
            code: 'INHERITANCE_USER_DIRTY_BASELINE_MISMATCH',
            detail: expected.path,
            degradation_reason: null,
            contract_sha256: contractCheck.contract_sha256
          };
        }
      }
    }
  }

  const completedCheck = verifyWorkspaceEntries(
    workspace,
    norm.completed_artifacts,
    safeFileFn,
    'INHERITANCE_COMPLETED_ARTIFACT_HASH_MISMATCH'
  );
  if (!completedCheck.ok) {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      code: completedCheck.code,
      detail: completedCheck.detail,
      degradation_reason: null,
      contract_sha256: contractCheck.contract_sha256
    };
  }

  const partialCheck = verifyPartialBaseline ? verifyWorkspaceEntries(
    workspace,
    norm.partial_artifacts,
    safeFileFn,
    'INHERITANCE_PARTIAL_ARTIFACT_HASH_MISMATCH'
  ) : { ok: true, verified: [] };
  if (!partialCheck.ok) {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      code: partialCheck.code,
      detail: partialCheck.detail,
      degradation_reason: null,
      contract_sha256: contractCheck.contract_sha256
    };
  }

  const dirtyCheck = verifyWorkspaceEntries(
    workspace,
    norm.preexisting_user_dirty,
    null,
    'INHERITANCE_USER_DIRTY_HASH_MISMATCH'
  );
  if (!dirtyCheck.ok) {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      code: dirtyCheck.code,
      detail: dirtyCheck.detail,
      degradation_reason: null,
      contract_sha256: contractCheck.contract_sha256
    };
  }

  // Evaluate evidence sufficiency for honest degradation without fabricating PASS.
  let degradationReason = null;
  const hasVerifiedArtifacts = norm.completed_artifacts.length > 0 || norm.partial_artifacts.length > 0;
  if (partialResponses.length > 0) {
    degradationReason = 'SOURCE_PARTIAL_UNVERIFIED_CONTEXT_ONLY';
  } else if (!hasJournalOrReceipt || !hasEventsOrCollection) {
    degradationReason = !hasVerifiedArtifacts
      ? 'SOURCE_EVIDENCE_INCOMPLETE_NO_VERIFIED_WORKSPACE_ARTIFACTS'
      : 'SOURCE_EVIDENCE_PARTIAL_MISSING_COMPANION_RECORD';
  } else if (streamTruncatedOrAmbiguous) {
    degradationReason = hasVerifiedArtifacts
      ? 'SOURCE_STREAM_TRUNCATED_OR_AMBIGUOUS_DISK_HASHES_VERIFIED'
      : 'SOURCE_STREAM_TRUNCATED_OR_AMBIGUOUS_NO_ARTIFACTS';
  } else if (journalIndicatesEmptyUnknown && !hasVerifiedArtifacts) {
    degradationReason = 'SOURCE_JOURNAL_EMPTY_NO_VERIFIED_ARTIFACTS';
  }

  const status = degradationReason
    ? INHERITANCE_STATUS.DEGRADED_INSUFFICIENT_EVIDENCE
    : INHERITANCE_STATUS.VERIFIED;

  if (status === INHERITANCE_STATUS.DEGRADED_INSUFFICIENT_EVIDENCE &&
      norm.degradation_policy === 'FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE') {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      code: 'INHERITANCE_INSUFFICIENT_EVIDENCE_REJECTED',
      degradation_reason: degradationReason,
      contract_sha256: contractCheck.contract_sha256,
      source_evidence_snapshot: evidenceSnapshot
    };
  }

  return {
    ok: true,
    status,
    code: status === INHERITANCE_STATUS.VERIFIED
      ? 'INHERITANCE_VERIFIED'
      : 'INHERITANCE_DEGRADED_EXPLICIT_REASON',
    degradation_reason: degradationReason,
    contract_sha256: contractCheck.contract_sha256,
    source_evidence_snapshot: evidenceSnapshot,
    verified_completed: completedCheck.verified,
    verified_partial: partialCheck.verified,
    protected_user_dirty: dirtyCheck.verified
  };
}

/**
 * Post-run verification ensuring the successor Run left all source evidence,
 * locked completed artifacts, and preexisting user dirty files untouched.
 */
function verifyInheritedPostRun({
  root,
  spec,
  workspace,
  safeFileFn = null
}) {
  const contractCheck = validateInheritanceContract(spec, { currentWorkspace: workspace });
  if (!contractCheck.ok) {
    return {
      ok: false,
      status: INHERITANCE_STATUS.REJECTED,
      source_evidence_immutable: false,
      completed_items_preserved: false,
      preexisting_user_dirty_preserved: false,
      violations: contractCheck.issues
    };
  }
  const norm = contractCheck.normalized;
  const violations = [];

  let sourceImmutable = true;
  for (const ev of norm.source_evidence) {
    try {
      const abs = safeResolveUnder(root, ev.rel_path, 'INHERITANCE_SOURCE_EVIDENCE_PATH_INVALID');
      const actual = sha256Buffer(readRegularBounded(abs));
      if (actual !== ev.sha256) {
        sourceImmutable = false;
        violations.push('SOURCE_EVIDENCE_MUTATED:' + ev.rel_path);
      }
    } catch {
      sourceImmutable = false;
      violations.push('SOURCE_EVIDENCE_MISSING:' + ev.rel_path);
    }
  }

  const completedCheck = verifyWorkspaceEntries(
    workspace,
    norm.completed_artifacts,
    safeFileFn,
    'COMPLETED_ARTIFACT_MODIFIED'
  );
  if (!completedCheck.ok) violations.push(completedCheck.code + ':' + completedCheck.detail);

  const dirtyCheck = verifyWorkspaceEntries(
    workspace,
    norm.preexisting_user_dirty,
    null,
    'USER_DIRTY_MODIFIED'
  );
  if (!dirtyCheck.ok) violations.push(dirtyCheck.code + ':' + dirtyCheck.detail);

  return {
    ok: violations.length === 0,
    status: violations.length === 0 ? INHERITANCE_STATUS.VERIFIED : INHERITANCE_STATUS.REJECTED,
    source_evidence_immutable: sourceImmutable,
    completed_items_preserved: completedCheck.ok,
    preexisting_user_dirty_preserved: dirtyCheck.ok,
    violations
  };
}

/**
 * Render a deterministic prompt block so the successor Run consumes the verified
 * inheritance contract and works ONLY on remaining items.
 *
 * - Initial inherited prompts (`plan` / `agent`) preserve the complete verified
 *   public Plan(s) on disk without truncation.
 * - Same-conversation Build avoids duplicating already-supplied public Plan(s)
 *   only when bound to a verified same-conversation Plan delivery.
 * - Fails closed before sending if required complete content exceeds `maxChars`.
 */
function renderInheritancePromptSection(spec, verification = null, {
  root = null,
  taskToken = null,
  maxChars = null,
  sameConversationDelivery = null
} = {}) {
  const checkRes = validateInheritanceContract(spec);
  if (!checkRes.ok) {
    throw Object.assign(new Error(checkRes.issues[0] || 'INHERITANCE_CONTRACT_INVALID'), {
      code: checkRes.issues[0] || 'INHERITANCE_CONTRACT_INVALID'
    });
  }
  const norm = checkRes.normalized;
  let boundDelivery = null;
  if (sameConversationDelivery !== null && sameConversationDelivery !== undefined) {
    if (!sameConversationDelivery || typeof sameConversationDelivery !== 'object' || Array.isArray(sameConversationDelivery) ||
        !agyContract.isValidUuid(sameConversationDelivery.conversationId) ||
        !agyContract.isValidLocalInvocationId(sameConversationDelivery.planLocalInvocationId) ||
        !SHA256_RE.test(sameConversationDelivery.canonicalPromptSha256 || '') ||
        sameConversationDelivery.contractSha256 !== checkRes.contract_sha256) {
      throw Object.assign(new Error('INHERITANCE_SAME_CONVERSATION_DELIVERY_INVALID'), {
        code: 'INHERITANCE_SAME_CONVERSATION_DELIVERY_INVALID'
      });
    }
    boundDelivery = sameConversationDelivery;
  }
  const completedLines = norm.completed_artifacts.length
    ? norm.completed_artifacts.map((a) => `- [LOCKED ${a.item_id}] ${a.path} (SHA-256 ${a.sha256.slice(0, 16)}...)`)
    : ['- (none)'];
  const partialLines = norm.partial_artifacts.length
    ? norm.partial_artifacts.map((a) => `- [PARTIAL ${a.item_id}] ${a.path} (base SHA-256 ${a.sha256.slice(0, 16)}...)`)
    : ['- (none)'];
  const remainingLines = norm.remaining_items.map(
    (item) => `- [${item.item_id}] ${item.description} -> ${JSON.stringify(item.paths)}`
  );
  const publicPlans = [];
  const partialResponses = [];
  let publicPlanBytes = 0;
  let omittedAlreadySupplied = false;
  if (root) {
    const suppliedMap = new Set(
      Array.isArray(boundDelivery?.suppliedPlanSha256s)
        ? boundDelivery.suppliedPlanSha256s.map((s) => String(s).toUpperCase())
        : []
    );
    for (const evidence of norm.source_evidence.filter((e) => e.kind === 'plan')) {
      const file = safeResolveUnder(root, evidence.rel_path, 'INHERITANCE_PLAN_PATH_INVALID');
      const bytes = readRegularBounded(file, 64 * 1024);
      publicPlanBytes += bytes.length;
      if (publicPlanBytes > 64 * 1024) {
        throw Object.assign(new Error('INHERITANCE_PUBLIC_PLANS_TOO_LARGE'), { code: 'INHERITANCE_PUBLIC_PLANS_TOO_LARGE' });
      }
      if (sha256Buffer(bytes) !== evidence.sha256 || bytes.includes(0)) {
        throw Object.assign(new Error('INHERITANCE_PLAN_CONTENT_MISMATCH'), { code: 'INHERITANCE_PLAN_CONTENT_MISMATCH' });
      }
      const planText = bytes.toString('utf8');
      const secretScan = agyContract.scanSecretPatterns(planText);
      if (!secretScan.ok) {
        throw Object.assign(new Error(secretScan.code), { code: secretScan.code });
      }
      const alreadyDelivered = Boolean(boundDelivery &&
        (suppliedMap.size === 0 || suppliedMap.has(evidence.sha256)));
      if (alreadyDelivered) {
        omittedAlreadySupplied = true;
        publicPlans.push(
          `Public Plan ${evidence.rel_path} (SHA-256 ${evidence.sha256}, ${planText.length} chars): ` +
          `already delivered in full in same-conversation Plan turn ` +
          `(conversation_id=${boundDelivery.conversationId}, ` +
          `plan_local_invocation_id=${boundDelivery.planLocalInvocationId}, ` +
          `canonical_prompt_sha256=${boundDelivery.canonicalPromptSha256}); ` +
          `duplicate inline text omitted while all requirements remain binding.`
        );
      } else {
        publicPlans.push(`Public Plan ${evidence.rel_path} (SHA-256 ${evidence.sha256}):`,
          ...planText.split(/\r?\n/).map((line) => '> ' + line));
      }
    }
    for (const evidence of norm.source_evidence.filter((e) => e.kind === 'partial_response')) {
      const file = safeResolveUnder(root, evidence.rel_path, 'INHERITANCE_PARTIAL_PATH_INVALID');
      const bytes = readRegularBounded(file, 256 * 1024);
      if (sha256Buffer(bytes) !== evidence.sha256 || bytes.includes(0)) {
        throw Object.assign(new Error('INHERITANCE_PARTIAL_RESPONSE_HASH_MISMATCH'), {
          code: 'INHERITANCE_PARTIAL_RESPONSE_HASH_MISMATCH'
        });
      }
      const parsed = inspectEvidenceRecord('partial_response', bytes.toString('utf8'), norm.source_task_token, norm);
      partialResponses.push(
        '--- UNVERIFIED PARTIAL RESPONSE FROM STOPPED UNKNOWN RUN ---',
        'WARNING: This excerpt is UNVERIFIED partial output from a stopped FAILED_UNKNOWN_NO_RETRY run (submission_state=UNKNOWN, no_retry=true). It is NOT a valid Plan or Build completion. Omitted or truncated text is NOT reconstructed.',
        `Source Identity: task_token=${parsed.source_task_token} task_id=${parsed.source_task_id} conversation_id=${parsed.conversation_id} local_invocation_id=${parsed.local_invocation_id} model=${parsed.observed_model}`,
        `Immutable Digests: journal_sha256=${parsed.journal_sha256} events_sha256=${parsed.events_sha256} response_sha256=${parsed.response_sha256 || 'NONE'} excerpt_sha256=${parsed.excerpt_sha256} excerpt_chars=${parsed.excerpt_chars} response_chars=${parsed.response_chars} truncated=${parsed.truncated}`,
        `Reason Codes: ${JSON.stringify(parsed.reason_codes)}`,
        ...parsed.excerpt_text.split(/\r?\n/).map((line) => '> ' + line),
        '--- END UNVERIFIED PARTIAL RESPONSE ---'
      );
    }
  }
  const lines = [
    '--- RUN ARTIFACT INHERITANCE (OPT-IN NEW SESSION) ---',
    `Contract SHA-256: ${checkRes.contract_sha256}`,
    ...(taskToken ? [`Preserved snapshot: state/run-artifact-inheritance/${taskToken}.json`,
      ...(verification?.snapshot_sha256 ? [`Snapshot SHA-256: ${verification.snapshot_sha256}`] : [])] : []),
    `Source Run: task_token=${norm.source_task_token} executor=${norm.source_executor} outcome=${norm.source_outcome} (read-only; do NOT resume or retry prior session/token)`,
    ...(verification?.degradation_reason ? [`Degradation Notice: ${verification.degradation_reason}`] : []),
    'Source Evidence (read-only, relative to controller data root):',
    ...norm.source_evidence.map((e) => `- ${e.kind}: ${e.rel_path} (SHA-256 ${e.sha256})`),
    ...(publicPlans.length ? [
      omittedAlreadySupplied
        ? 'Public Plan source reference is bound to the verified original Plan delivery in this same conversation. The approved remaining scope and reviewed Plan govern execution.'
        : 'Public Plan evidence follows as quoted source material. The approved remaining scope controls execution.',
      ...publicPlans
    ] : []),
    ...(partialResponses.length ? partialResponses : []),
    'Locked Completed Artifacts (DO NOT MODIFY):',
    ...completedLines,
    'Verified Partial Artifacts (continue only inside remaining_write_scope):',
    ...partialLines,
    `Remaining Write Scope ONLY: ${JSON.stringify(norm.remaining_write_scope)}`,
    'Remaining Items to Complete:',
    ...remainingLines,
    '--- END RUN ARTIFACT INHERITANCE ---'
  ];
  const rendered = lines.join('\n');
  if (Number.isInteger(maxChars) && rendered.length > maxChars) {
    throw Object.assign(new Error('INHERITANCE_PROMPT_EXCEEDS_BOUND_NO_SEND'), {
      code: 'INHERITANCE_PROMPT_EXCEEDS_BOUND_NO_SEND'
    });
  }
  return rendered;
}

module.exports = {
  SCHEMA_VERSION,
  INHERITANCE_STATUS,
  SOURCE_EXECUTORS,
  SOURCE_OUTCOMES,
  EVIDENCE_KINDS,
  DEGRADATION_POLICIES,
  hashCanonical,
  persistInheritanceSnapshot,
  verifyInheritanceSnapshot,
  normalizeWorkspace,
  validateInheritanceContract,
  detectSourceActiveWriter,
  verifyInheritanceOnDisk,
  verifyInheritedPostRun,
  renderInheritancePromptSection
};
