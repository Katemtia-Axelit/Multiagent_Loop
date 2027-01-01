#!/usr/bin/env node
'use strict';
/**
 * agy-primary-task-runner.js
 * ---------------------------------------------------------------------------
 * Thin one-shot runner (`driver` -> `core`, `transport`, `driver`) for tasks
 * targeting `executor: 'agy-cli'`.
 *
 * CLI:
 *   node src/driver/agy-primary-task-runner.js validate <TOKEN>
 *   node src/driver/agy-primary-task-runner.js preflight <TOKEN>
 *   node src/driver/agy-primary-task-runner.js send <TOKEN>
 *
 * Build execution is invoked programmatically via `executeBuild(...)` from
 * `src/dispatch/controller-dispatch-task.js#invokeBuildOnce` after explicit
 * Plan review and scope freeze/arm-build.
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const { DATA_ROOT: DEFAULT_ROOT, CODE_ROOT } = require('../core/paths.js');
const agyContract = require('../core/agy-cli-contract.js');
const wakeEscalation = require('../dispatcher/wake-failure-escalation.js');
const registry = require('../core/workspace-registry.js');
const runtimeQuiescence = require('../core/runtime-quiescence.js');
const poolStore = require('../core/worker-pool-store.js');
const poolContract = require('../core/worker-resource-pool.js');
const bindingStore = require('../core/cursor-wake-binding-store.js');
const derivedScope = require('../transport/derived-build-scope-store.js');
const runInheritance = require('../transport/run-artifact-inheritance.js');
const { validateTask, gateBatch } = require('./cursor-primary-task-runner.js');
const agyDriver = require('./agy-cli-driver.js');

const TOKEN = agyContract.TOKEN;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function check(ok, code) {
  if (!ok) throw new Error(code);
}

function readJsonlMaybe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    return fs.readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line.replace(/^\uFEFF/, '')));
  } catch {
    return [];
  }
}

function readJsonMaybe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function writeOnce(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

function quotaStatusPath(root = DEFAULT_ROOT) {
  return path.join(root, 'state', 'agy-cli', 'quota-status.json');
}

function quotaStatusLockPath(root = DEFAULT_ROOT) {
  return path.join(root, 'state', 'agy-cli', '.quota-status.lock');
}

function readQuotaStatus(root = DEFAULT_ROOT) {
  return readJsonMaybe(quotaStatusPath(root));
}

function withQuotaStatusLock(root, fn, { retries = 8, retryDelayMs = 15, sleep = null } = {}) {
  const lockPath = quotaStatusLockPath(root);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const nonce = crypto.randomBytes(16).toString('hex');
  const record = { pid: process.pid, nonce, created_at: new Date().toISOString() };
  const boundedRetries = Number.isInteger(retries) && retries >= 0 ? retries : 8;
  const delayMs = Number.isFinite(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : 15;
  const wait = typeof sleep === 'function'
    ? sleep
    : (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let fd = null;
  for (let attempt = 0; attempt <= boundedRetries; attempt++) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (attempt === boundedRetries) {
        const busy = new Error('AGY_QUOTA_STATUS_LOCK_BUSY');
        busy.code = 'AGY_QUOTA_STATUS_LOCK_BUSY';
        throw busy;
      }
      wait(delayMs);
    }
  }
  let result, callbackError = null;
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
    result = fn();
  } catch (error) { callbackError = error; }
  finally {
    try { fs.closeSync(fd); } catch {}
    let current = null;
    try { current = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
    if (current?.nonce !== nonce) {
      if (!callbackError) callbackError = new Error('AGY_QUOTA_STATUS_LOCK_OWNERSHIP_LOST');
    } else {
      try { fs.unlinkSync(lockPath); }
      catch (error) { if (!callbackError) callbackError = new Error('AGY_QUOTA_STATUS_LOCK_RELEASE_FAILED:' + error.message); }
    }
  }
  if (callbackError) throw callbackError;
  return result;
}

function normalizeExpiryEvidence(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const expiry = agyContract.quotaExpiryMs({ expires_at: raw });
  if (expiry === null) return { invalid: true };
  if (!expiry.ok) return { invalid: true };
  // Return the actual expiry fact (past or future); the merge step decides
  // whether an expired record may supersede an existing unexpired group.
  return { iso: new Date(expiry.ms).toISOString() };
}

function normalizeQuotaExpiryField(item) {
  const expiry = agyContract.quotaExpiryMs(item);
  if (!expiry) return;
  if (!expiry.ok) {
    // Never let an invalid/contradictory expiry masquerade as an unexpired group.
    item.expires_at_invalid = true;
    for (const key of ['expires_at', ...agyContract.QUOTA_EXPIRY_KEYS]) delete item[key];
    return;
  }
  for (const key of ['reset_at', 'reset_time', 'quota_reset_at', 'expires_epoch_ms', 'reset_epoch_ms']) {
    delete item[key];
  }
  item.expires_at = new Date(expiry.ms).toISOString();
}

function quotaEvidenceObservedMs(item) {
  const ms = Date.parse(item.observed_at || '');
  return Number.isFinite(ms) ? ms : 0;
}

function quotaEvidenceTieKey(item) {
  return [quotaEvidenceObservedMs(item), String(item.source_task_token || '')];
}

function compareTieKey(a, b) {
  for (let i = 0; i < 2; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Higher rank wins: finite expiry is its epoch ms; unknown/unbounded and
 * invalid/contradictory expiry are +Infinity. Invalid always beats a finite or
 * unknown expiry, and is never cleared by a later entry. Ties resolve by
 * (observed_at, source_task_token) deterministically, never by shorter expiry.
 */
function mergeQuotaCandidates(candidates, nowMs) {
  const byGroup = new Map();
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        raw.status !== 'EXHAUSTED' || raw.failure_category !== 'QUOTA_EXHAUSTED' ||
        raw.overage_policy !== 'DENY_PAID_OVERAGE') {
      throw new Error('AGY_QUOTA_EVIDENCE_INVALID');
    }
    const item = { ...raw };
    const sharedScope = item.scope === agyContract.QUOTA_SCOPE_SHARED ||
      item.model_group === agyContract.QUOTA_SCOPE_SHARED ||
      item.scope !== agyContract.QUOTA_SCOPE_PROVIDER_GROUP ||
      typeof item.model !== 'string' ||
      agyContract.providerGroupOf(item.model) === agyContract.QUOTA_SCOPE_SHARED ||
      item.model_group !== agyContract.providerGroupOf(item.model);

    const group = sharedScope
      ? agyContract.QUOTA_SCOPE_SHARED
      : agyContract.providerGroupOf(item.model);
    // Normalize legacy expiry aliases into a single `expires_at` fact.
    normalizeQuotaExpiryField(item);
    // Bounded legacy-only explicit countdown, anchored to the original
    // validated `observed_at`; never inferred for live incoming evidence.
    if (item.expires_at === undefined && !item.expires_at_invalid && item.quota_legacy_countdown) {
      item.expires_at = item.quota_legacy_countdown;
    }
    const rank = agyContract.quotaEvidenceRank(item);
    if (!rank.invalid && Number.isFinite(rank.order) && rank.order <= nowMs) continue;
    const prior = byGroup.get(group);
    if (!prior) {
      byGroup.set(group, item);
      continue;
    }
    const priorRank = agyContract.quotaEvidenceRank(prior);
    let replace = false;
    if (rank.invalid !== priorRank.invalid) {
      replace = rank.invalid;
    } else if (rank.order !== priorRank.order) {
      replace = rank.order > priorRank.order;
    } else {
      replace = compareTieKey(quotaEvidenceTieKey(item), quotaEvidenceTieKey(prior)) >= 0;
    }
    if (replace) byGroup.set(group, item);
  }
  return byGroup;
}

function legacyQuotaCandidates(existing) {
  const base = {
    status: existing.status,
    failure_category: existing.failure_category,
    overage_policy: existing.overage_policy,
    scope: existing.scope,
    model_group: existing.model_group,
    source_task_token: existing.source_task_token,
    source_submission_state: existing.source_submission_state,
    model: existing.model,
    error_code: existing.error_code,
    sanitized_message: existing.sanitized_message,
    observed_at: existing.observed_at
  };
  for (const key of agyContract.QUOTA_EXPIRY_KEYS) {
    if (existing[key] !== undefined) base[key] = existing[key];
  }
  if (existing.expires_at_invalid === true) base.expires_at_invalid = true;
  const structured = agyContract.quotaExpiryMs(existing);
  if (!agyContract.quotaLegacyEvidenceConsistent(existing)) {
    // Conflicting structured expiry and explicit provider countdown: fail closed.
    base.expires_at_invalid = true;
  }
  const countdown = agyContract.quotaLegacyCountdownExpiryMs(existing);
  if (countdown && countdown.ok) {
    base.quota_legacy_countdown = new Date(countdown.ms).toISOString();
  } else if (structured === null && !base.expires_at_invalid &&
      typeof existing.sanitized_message === 'string' &&
      /resets?\s+in\s+\d+h\d+m\d+s/i.test(existing.sanitized_message)) {
    // Malformed or conflicting explicit countdown phrasing is never
    // inferred into an expiry; fail closed under SHARED_OR_UNKNOWN.
    base.expires_at_invalid = true;
  } else if (structured === null && !base.expires_at_invalid &&
      agyContract.providerGroupOf(existing.model) !== agyContract.QUOTA_SCOPE_SHARED &&
      existing.scope === agyContract.QUOTA_SCOPE_PROVIDER_GROUP &&
      existing.model_group === agyContract.providerGroupOf(existing.model)) {
    // A validated legacy scoped record with no countdown and no structured
    // expiry has unknown/unbounded expiry, but keeps its proven provider
    // group; never infer a finite reset from general text or clock.
    base.model_group = agyContract.providerGroupOf(existing.model);
    base.quota_legacy_scoped = true;
  } else if (structured === null && !base.expires_at_invalid) {
    // Legacy evidence that is not a uniquely parsed countdown and not a
    // consistent scoped provider-group record fails closed globally.
    base.scope = agyContract.QUOTA_SCOPE_SHARED;
    base.model_group = agyContract.QUOTA_SCOPE_SHARED;
  }
  if (base.scope === agyContract.QUOTA_SCOPE_PROVIDER_GROUP &&
      base.model_group === agyContract.providerGroupOf(base.model) &&
      agyContract.providerGroupOf(base.model) !== agyContract.QUOTA_SCOPE_SHARED) {
    base.quota_legacy_scoped = true;
  }
  if (base.scope !== agyContract.QUOTA_SCOPE_PROVIDER_GROUP ||
      base.model_group !== agyContract.providerGroupOf(base.model) ||
      agyContract.providerGroupOf(base.model) === agyContract.QUOTA_SCOPE_SHARED) {
    base.scope = agyContract.QUOTA_SCOPE_SHARED;
    base.model_group = agyContract.QUOTA_SCOPE_SHARED;
  }
  return [base];
}

function mergeQuotaExhaustionRecord(existing, record, now) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  if (!Number.isFinite(nowMs)) throw new Error('AGY_QUOTA_INVALID_NOW');
  const candidates = [];

  if (existing != null && (typeof existing !== 'object' || Array.isArray(existing) ||
      (existing.status !== 'EXHAUSTED' && agyContract.quotaScopeAllows('unknown', existing, { now }).code !==
        'NO_PROVEN_QUOTA_EXHAUSTION') ||
      (existing.status === 'EXHAUSTED' && (existing.failure_category !== 'QUOTA_EXHAUSTED' ||
        existing.overage_policy !== 'DENY_PAID_OVERAGE' ||
        (Array.isArray(existing.groups) && existing.groups.length === 0))))) {
    throw new Error('AGY_QUOTA_STATUS_INVALID');
  }
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    if (Array.isArray(existing.groups)) {
      // v2 `groups` are the sole authority; never re-pool advisory top-level
      // provenance as legacy evidence (it lacks per-group expiry facts).
      candidates.push(...existing.groups);
    } else if (existing.status === 'EXHAUSTED' &&
        existing.failure_category === 'QUOTA_EXHAUSTED' &&
        existing.overage_policy === 'DENY_PAID_OVERAGE') {
      // Legacy single-record evidence is upgraded into `groups` on merge.
      candidates.push(...legacyQuotaCandidates(existing));
    }
  }

  const statusShaped = record && record.status === 'EXHAUSTED' &&
    record.failure_category === 'QUOTA_EXHAUSTED' &&
    record.overage_policy === 'DENY_PAID_OVERAGE' &&
    record.observed_at !== undefined;
  if (statusShaped) {
    candidates.push(...legacyQuotaCandidates(record));
  } else {
    const group = agyContract.providerGroupOf(record.model);
    const suppliedGroup = record.modelGroup ?? record.model_group;
    const isShared = record.scope !== agyContract.QUOTA_SCOPE_PROVIDER_GROUP ||
      group === agyContract.QUOTA_SCOPE_SHARED || suppliedGroup !== group;
    const expiryIso = normalizeExpiryEvidence(record.expiresAt ?? record.expires_at);
    const candidate = {
      status: 'EXHAUSTED',
      failure_category: 'QUOTA_EXHAUSTED',
      overage_policy: 'DENY_PAID_OVERAGE',
      scope: isShared ? agyContract.QUOTA_SCOPE_SHARED : agyContract.QUOTA_SCOPE_PROVIDER_GROUP,
      model_group: isShared ? agyContract.QUOTA_SCOPE_SHARED : group,
      model: record.model || null,
      source_task_token: record.taskToken ?? record.source_task_token,
      source_submission_state: record.submissionState ?? record.source_submission_state,
      error_code: record.errorCode || record.error_code || 'AGY_QUOTA_EXHAUSTED',
      sanitized_message: record.sanitized_message,
      observed_at: record.observed_at,
      ...(expiryIso?.invalid ? { expires_at_invalid: true } : {}),
      ...(expiryIso?.iso ? { expires_at: expiryIso.iso } : {})
    };
    // Live incoming evidence never uses legacy countdown inference.
    for (const key of agyContract.QUOTA_EXPIRY_KEYS) {
      if (key !== 'expires_at') delete candidate[key];
    }
    candidates.push(candidate);
  }

  const groupsByGroup = mergeQuotaCandidates(candidates, nowMs);
  const sharedRestriction = groupsByGroup.get(agyContract.QUOTA_SCOPE_SHARED) || null;
  const activeGroups = [...groupsByGroup.values()];
  const activeCount = activeGroups.length;
  let groups = activeGroups.sort((a, b) => {
    const order = [agyContract.QUOTA_SCOPE_SHARED, 'claude-third-party', 'gemini'];
    const ai = order.indexOf(a.model_group), bi = order.indexOf(b.model_group);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });

  // Cap inactive metadata first; never drop an active restriction. If active
  // entries exceed the cap, fail closed with one shared restriction.
  if (groups.length > agyContract.QUOTA_EVIDENCE_LIMIT) {
    if (activeCount > agyContract.QUOTA_EVIDENCE_LIMIT) {
      const nowIso = new Date(nowMs).toISOString();
      groups = [{
        status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
        overage_policy: 'DENY_PAID_OVERAGE', scope: agyContract.QUOTA_SCOPE_SHARED,
        model_group: agyContract.QUOTA_SCOPE_SHARED, model: null,
        source_task_token: 'AGY_QUOTA_EVIDENCE_OVERFLOW',
        source_submission_state: 'UNKNOWN',
        error_code: 'AGY_QUOTA_EXHAUSTED',
        sanitized_message: 'Multiple active quota restrictions exceed evidence cap',
        observed_at: nowIso
      }];
    } else {
      groups = groups.slice(0, agyContract.QUOTA_EVIDENCE_LIMIT);
    }
  }

  const primary = sharedRestriction || activeGroups.find((g) => g.model_group !== agyContract.QUOTA_SCOPE_SHARED) || activeGroups[0];
  if (!primary) {
    // No active restrictions remain: keep the executor/status metadata minimal
    // with an empty authoritative group array so admission can proceed.
    return {
      schema_version: agyContract.QUOTA_EVIDENCE_SCHEMA,
      executor: agyContract.EXECUTOR_ID,
      status: 'NO_ACTIVE_EXHAUSTION',
      failure_category: null,
      overage_policy: 'DENY_PAID_OVERAGE',
      scope: agyContract.QUOTA_SCOPE_PROVIDER_GROUP,
      model_group: null,
      model: null,
      error_code: record.errorCode || record.error_code || 'AGY_QUOTA_EXHAUSTED',
      sanitized_message: record.sanitized_message || '',
      observed_at: now.toISOString(),
      groups: []
    };
  }
  const sharedTop = groups.find((g) => g.model_group === agyContract.QUOTA_SCOPE_SHARED) || null;
  return {
    schema_version: agyContract.QUOTA_EVIDENCE_SCHEMA,
    executor: agyContract.EXECUTOR_ID,
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    scope: sharedTop ? agyContract.QUOTA_SCOPE_SHARED : primary.scope,
    model_group: sharedTop ? agyContract.QUOTA_SCOPE_SHARED : primary.model_group,
    source_task_token: sharedTop ? sharedTop.source_task_token : primary.source_task_token,
    source_submission_state: sharedTop ? sharedTop.source_submission_state : primary.source_submission_state,
    model: sharedTop ? sharedTop.model || null : primary.model || null,
    ...(sharedTop?.expires_at ? { expires_at: sharedTop.expires_at } : {}),
    error_code: sharedTop ? sharedTop.error_code || 'AGY_QUOTA_EXHAUSTED'
      : primary.error_code || 'AGY_QUOTA_EXHAUSTED',
    sanitized_message: sharedTop ? sharedTop.sanitized_message || ''
      : primary.sanitized_message || '',
    observed_at: sharedTop ? sharedTop.observed_at || now.toISOString()
      : primary.observed_at || now.toISOString(),
    groups
  };
}

function recordQuotaExhausted(root, {
  taskToken, model, scope, modelGroup, errorCode, submissionState, sanitizedMessage, expiresAt = null,
  now = () => new Date(), lockRetries = 8, lockRetryDelayMs = 15, lockSleep = null
} = {}) {
  const at = now();
  const requestedExpiry = normalizeExpiryEvidence(expiresAt);
  const record = withQuotaStatusLock(root, () => {
    const existing = readQuotaStatus(root);
    const updated = mergeQuotaExhaustionRecord(existing, {
      taskToken, model, scope, modelGroup, errorCode, submissionState,
      sanitized_message: agyContract.redactSecrets(sanitizedMessage || '', 300),
      observed_at: at.toISOString(),
      ...(requestedExpiry?.invalid ? { expires_at_invalid: true } : {}),
      ...(requestedExpiry?.iso ? { expires_at: requestedExpiry.iso } : {})
    }, at);
    writeAtomic(quotaStatusPath(root), updated);
    return updated;
  }, { retries: lockRetries, retryDelayMs: lockRetryDelayMs, sleep: lockSleep });
  return record;
}

function quotaGateForModel(root, model, { now = () => new Date() } = {}) {
  const quota = readQuotaStatus(root);
  return { quota, decision: agyContract.quotaScopeAllows(model, quota, { now }) };
}

function readEnvelope(root, token) {
  check(TOKEN.test(token || ''), 'BAD_TOKEN');
  const file = path.join(root, 'envelopes', token + '.json');
  const stat = fs.lstatSync(file);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 35000, 'INVALID_INPUT_FILE');
  const e = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(e.task_token === token, 'TOKEN_FILE_MISMATCH');
  check(e.executor === agyContract.EXECUTOR_ID, 'EXECUTOR_NOT_AGY_CLI');
  const issues = [...validateTask(e), ...agyContract.validateAgyTaskContract(e, e)];
  check(!issues.length, 'INVALID_ENVELOPE:' + issues.join(','));
  return { file, e, digest: sha256File(file) };
}

function noReuseAgy(root, token, e, { allowMatchingDispatchIntent = false, envelopeSha256 = null } = {}) {
  for (const rel of ['dispatches', 'collections', 'reviews', 'state/cursor-focus-free']) {
    check(!fs.existsSync(path.join(root, rel, token + '.json')), 'TOKEN_PREVIOUSLY_USED_NO_RETRY:' + rel);
  }
  for (const rel of [
    'state/agy-cli/' + token + '.plan.json',
    'state/agy-cli/' + token + '.agent.json',
    'state/agy-cli/' + token + '.plan.events.jsonl',
    'state/agy-cli/' + token + '.agent.events.jsonl',
    'state/agy-cli/' + token + '.build.events.jsonl',
    'state/agy-build-invocations/' + token + '.json'
  ]) {
    check(!fs.existsSync(path.join(root, rel)), 'TOKEN_PREVIOUSLY_USED_NO_RETRY:' + rel);
  }
  const intentFile = path.join(root, 'state', 'dispatch-auto', token + '.json');
  if (fs.existsSync(intentFile)) {
    const intent = readJsonMaybe(intentFile);
    check(
      allowMatchingDispatchIntent &&
      intent?.task_token === token &&
      intent.task_id === e.task_id &&
      intent.envelope_sha256 === envelopeSha256 &&
      intent.status === 'SEND_INTENT_NO_AUTO_RETRY',
      'DISPATCH_INTENT_CONTRACT_MISMATCH'
    );
  }
}

function registrationLockBusy(result) {
  if (result.error || result.status === 0) return false;
  try {
    const out = JSON.parse(result.stdout);
    return out.ok === false && out.code === 'BATCH_LEDGER_LOCK_BUSY' && out.reason === 'BATCH_LEDGER_LOCK_BUSY';
  } catch { return false; }
}

function invokeController(root, args) {
  const invoke = () => cp.spawnSync(process.execPath, [path.join(CODE_ROOT, 'src', 'collect', 'controller-loop.js'), ...args], {
    cwd: CODE_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 50000,
    maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root }
  });
  let result = invoke();
  // The lock refusal occurs before registration and before any AGY invocation.
  // Retry only this local operation, never an unknown or submitted model request.
  if (args[0] === 'register') {
    for (const delay of [100, 250, 500, 1000]) {
      if (!registrationLockBusy(result)) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      result = invoke();
    }
  }
  check(!result.error && result.status === 0, 'CONTROLLER_' + args[0] + '_FAILED:' + String(result.stdout || result.stderr || '').slice(0, 300));
  const parsed = JSON.parse(result.stdout);
  check(parsed.ok === true, 'CONTROLLER_' + args[0] + '_REFUSED');
  return parsed;
}

function safeBaseline(workspace) {
  try {
    return derivedScope.baseline(workspace);
  } catch {
    return null;
  }
}

function baselinesEqual(before, after) {
  if (!before || !after) return false;
  if (before.head !== after.head) return false;
  return JSON.stringify(before.dirty) === JSON.stringify(after.dirty);
}

function markPoolSlotUnknownIfLeased(root, e, reasonCode) {
  if (!fs.existsSync(poolStore.configPath(root))) return null;
  const lease = poolStore.readLeases(root).find((l) => l.task_token === e.task_token);
  if (!lease) return null;
  return poolStore.markSlotUnknown(root, {
    worker_id: lease.worker_id,
    task_token: lease.task_token,
    task_id: lease.task_id,
    workspace_path: lease.workspace_path
  }, { reason_code: reasonCode });
}

function findPoolLeaseForTask(root, e, workerId = null) {
  if (!fs.existsSync(poolStore.configPath(root))) return null;
  if (workerId) {
    const byWorker = poolStore.readLease(root, workerId);
    if (byWorker) return byWorker;
  }
  return poolStore.readLeases(root).find((l) => l.task_token === e.task_token) || null;
}

function explicitAgentFiles(workspace, writeScope) {
  return (writeScope || []).map((p) => ({
    path: p,
    intent: fs.existsSync(path.join(workspace, p)) ? 'MODIFY' : 'ADD'
  }));
}

function agyWakeOptions(root, e, { workerId = null, phase = null } = {}) {
  const binding = bindingStore.scopedBinding(root, e.task_token);
  const lease = findPoolLeaseForTask(root, e, workerId);
  const effectiveWorkerId = workerId || e.worker_id || lease?.worker_id || process.env.CONTROLLER_LOOP_WORKER_ID || null;
  const manifest = readJsonMaybe(path.join(root, 'dispatch-plans', e.task_token + '.json'));
  const targetThreadId = binding?.codex_thread_id || lease?.controller_id || manifest?.codex_thread_id || null;
  const targetThreadTitle = binding?.codex_thread_title ||
    (targetThreadId && manifest?.codex_thread_id === targetThreadId ? (manifest.codex_thread_title || null) : null) ||
    null;
  const targetThreadSource = binding?.codex_wake_target_source ||
    (binding?.codex_thread_id ? 'REGISTERED_TASK_BINDING'
      : targetThreadId && lease?.controller_id === targetThreadId ? 'POOL_LEASE_CONTROLLER'
        : targetThreadId ? 'MANIFEST_OVERRIDE' : null);
  return {
    dataRoot: root,
    phase: phase || 'PlanReady',
    taskToken: e.task_token,
    workerId: effectiveWorkerId,
    targetThreadId,
    targetThreadSource,
    targetThreadTitle,
    ...(optionsFromEnv())
  };
}

function optionsFromEnv() {
  const options = {};
  // Fail closed before any transport when a synthetic test child is isolated.
  // This wins over the synthetic success stubs so no subprocess can reach GitHub.
  if (process.env.CONTROLLER_LOOP_WAKE_OFFLINE === '1') {
    options.verifyTarget = () => ({ ok: false, code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND',
      diagnostic: { stage: 'GET', attempts: [] } });
    options.postComment = () => ({ ok: false, code: 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND' });
    return options;
  }
  if (process.env.CONTROLLER_LOOP_WAKE_VERIFY_TARGET === '1')
    options.verifyTarget = () => ({ ok: true });
  if (process.env.CONTROLLER_LOOP_WAKE_POST_COMMENT === '1')
    options.postComment = () => ({ ok: true, comment_id: 0,
      url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-0' });
  return options;
}

function emitAgyTerminalWake(root, e, eventType, options = {}) {
  // The original-controller queue owns this delivery when enabled. Do not also
  // publish the same terminal to the legacy GitHub route, including on UNKNOWN.
  if (options.originalControllerQueue !== false &&
      process.env.CONTROLLER_LOOP_AGY_ORIGINAL_CONTROLLER_QUEUE !== '0') {
    return { ok: false, code: 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND', no_retry: true,
      recipient_received: false };
  }
  try {
    const wake = wakeEscalation[eventType === 'runner-phase-terminal'
      ? 'escalateRunnerPhaseTerminal' : 'escalateWakeFailure'](null, null, {
      ...agyWakeOptions(root, e, options),
      agyTerminalWake: { phase: options.phase || 'PlanReady', eventType }
    });
    return { ...wake, ...(wake.ok ? {} : { wake_no_retry: true }) };
  } catch (error) {
    return { ok: false, code: 'AGY_WAKE_INTERNAL_NO_SEND', error: String(error?.message || error).slice(0, 160),
      no_retry: true, wake_no_retry: true };
  }
}

function emitAgyOriginalControllerContinuation(root, e, eventType, options = {}) {
  if (options.originalControllerQueue === false ||
      process.env.CONTROLLER_LOOP_AGY_ORIGINAL_CONTROLLER_QUEUE === '0') {
    return { ok: false, code: 'AGY_ORIGINAL_CONTROLLER_DISABLED_NO_SEND', no_retry: true,
      recipient_received: false, recipient_processed: false };
  }
  try {
    const offlineBlock = options.offlineBlock !== undefined
      ? options.offlineBlock
      : process.env.CONTROLLER_LOOP_WAKE_OFFLINE === '1';
    const wakeOpts = agyWakeOptions(root, e, options);
    return wakeEscalation.continueAgyToOriginalController(eventType, {
      dataRoot: wakeOpts.dataRoot,
      phase: wakeOpts.phase,
      taskToken: wakeOpts.taskToken,
      workerId: wakeOpts.workerId,
      targetThreadId: wakeOpts.targetThreadId,
      targetThreadSource: wakeOpts.targetThreadSource,
      targetThreadTitle: wakeOpts.targetThreadTitle,
      offlineBlock,
      ...(options.runQueue ? { runQueue: options.runQueue } : {}),
      ...(options.codexPath ? { codexPath: options.codexPath } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  } catch (error) {
    return { ok: false, code: 'AGY_ORIGINAL_CONTROLLER_INTERNAL_NO_SEND',
      error: String(error?.message || error).slice(0, 160),
      no_retry: true, recipient_received: false, recipient_processed: false };
  }
}

function buildAgyReceipt(e, journal, digest, journalPath, { root = DEFAULT_ROOT, workerId = null } = {}) {
  check(journal?.status === 'COMPLETED' && journal.submission_state === 'SUBMITTED', 'AGY_RECEIPT_PROOF_MISSING');
  check(journal.task_token === e.task_token && journal.task_id === e.task_id, 'AGY_RECEIPT_IDENTITY_MISMATCH');
  check(agyContract.isValidUuid(journal.conversation_id), 'AGY_RECEIPT_CONVERSATION_INVALID');
  check(agyContract.isValidLocalInvocationId(journal.local_invocation_id), 'AGY_RECEIPT_INVOCATION_ID_INVALID');

  const isDirectAgent = e.mode === 'Agent';
  const effectiveWorkerId = workerId || e.worker_id || process.env.CONTROLLER_LOOP_WORKER_ID ||
    (isDirectAgent ? findPoolLeaseForTask(root, e)?.worker_id : null) || null;
  let poolIdentity = null;
  if (effectiveWorkerId && fs.existsSync(poolStore.configPath(root))) {
    const lease = poolStore.readLease(root, effectiveWorkerId);
    check(
      lease && lease.task_token === e.task_token && lease.task_id === e.task_id &&
      (lease.executor || 'cursor') === agyContract.EXECUTOR_ID &&
      poolContract.normalizeWorkspace(lease.workspace_path) === poolContract.normalizeWorkspace(e.workspace),
      'POOL_RECEIPT_IDENTITY_MISMATCH'
    );
    poolIdentity = {
      worker_id: lease.worker_id,
      project_id: lease.project_id,
      workspace_id: lease.workspace_id,
      controller_id: lease.controller_id,
      executor: lease.executor || agyContract.EXECUTOR_ID,
      identity_sha256: lease.identity_sha256
    };
  }

  return {
    schema_version: 1,
    executor: agyContract.EXECUTOR_ID,
    task_token: e.task_token,
    task_id: e.task_id,
    status: 'SUBMITTED',
    workspace: e.workspace,
    chat: e.chat,
    requested_mode: e.mode,
    verified_mode: e.mode,
    mutation: e.mutation,
    allowed_write_scope: e.write_scope,
    envelope_sha256: digest,
    conversation_id: journal.conversation_id,
    local_invocation_id: journal.local_invocation_id,
    provider_generation_id: journal.provider_generation_id ?? null,
    requested_model: journal.requested_model,
    observed_model: journal.observed_model,
    model_verified: journal.model_verified === true,
    transport_journal: journalPath,
    submission_proof: 'AGY_CLI_STREAM_JSON_CONFIRMED',
    conversation_binding_pending: false,
    final_handoff_pending: false,
    no_retry: true,
    ...(poolIdentity ? { pool_identity: poolIdentity } : {}),
    model_profile: e.model_profile || null,
    ...(isDirectAgent ? {
      execution_kind: 'DIRECT_AGENT',
      approved_write_scope_sha256: journal.approved_write_scope_sha256,
      scope_diff_verdict: journal.scope_diff_verdict
    } : {
      phase_model_profiles: e.phase_model_profiles || { plan: e.model_profile || null, build: e.model_profile || null }
    }),
    updated_at: new Date().toISOString()
  };
}

function buildAgyPlanCliPrompt(canonicalPrompt, taskToken, planToken) {
  check(typeof canonicalPrompt === 'string' && canonicalPrompt.startsWith('TASK_TOKEN: ' + taskToken + '\n'), 'AGY_PLAN_PROMPT_HEADER_INVALID');
  check(typeof planToken === 'string' && TOKEN.test(planToken), 'AGY_PLAN_TOKEN_REQUIRED');
  const trimmed = canonicalPrompt.trimEnd();
  const expectedFooter = '\nTASK_TOKEN: ' + taskToken;
  check(trimmed.endsWith(expectedFooter), 'AGY_PLAN_PROMPT_FOOTER_INVALID');
  return trimmed.slice(0, -expectedFooter.length) + '\n' + require('../core/agy-read-path-guidance.js').READ_PATH_GUIDANCE + '\nPLAN_TOKEN: ' + planToken;
}

async function executeSend(root, token, { agyExe = null, promptDelivery = agyContract.DEFAULT_PROMPT_DELIVERY, timeoutMs = agyDriver.DEFAULT_TIMEOUT_MS, runQueue = null, originalControllerQueue = true, continuationOfflineBlock, now = () => new Date() } = {}) {
  check(continuationOfflineBlock !== false || typeof runQueue === 'function', 'AGY_OFFLINE_OVERRIDE_REQUIRES_INJECTED_QUEUE');
  const { e, digest } = readEnvelope(root, token);
  gateBatch(e);
  noReuseAgy(root, token, e, { allowMatchingDispatchIntent: true, envelopeSha256: digest });

  const isDirectAgent = e.mode === 'Agent';
  if (isDirectAgent) {
    check(e.mutation === 'ALLOW', 'AGY_DIRECT_AGENT_REQUIRES_ALLOW_MUTATION');
    check(Array.isArray(e.write_scope) && e.write_scope.length > 0, 'AGY_DIRECT_AGENT_WRITE_SCOPE_INVALID');
    if (fs.existsSync(poolStore.configPath(root))) {
      const lease = findPoolLeaseForTask(root, e, e.worker_id || process.env.CONTROLLER_LOOP_WORKER_ID || null);
      check(
        lease && ['RESERVED', 'ACTIVE'].includes(lease.state) &&
        lease.task_token === token && lease.task_id === e.task_id &&
        (lease.executor || 'cursor') === agyContract.EXECUTOR_ID &&
        poolContract.normalizeWorkspace(lease.workspace_path) === poolContract.normalizeWorkspace(e.workspace) &&
        (!e.worker_id || lease.worker_id === e.worker_id),
        'AGY_DIRECT_AGENT_POOL_LEASE_INVALID'
      );
    }
  }

  const planSpec = agyContract.resolveAgyProfile(e.phase_model_profiles?.plan || e.model_profile);
  const buildSpec = agyContract.resolveAgyProfile(e.phase_model_profiles?.build || e.model_profile);
  const planGate = quotaGateForModel(root, planSpec.model, { now });
  if (!planGate.decision.allow) {
    return {
      ok: false, stage: 'SUBMISSION', code: 'AGY_QUOTA_EXHAUSTED_NO_RETRY',
      failure_category: 'QUOTA_EXHAUSTED',
      submission_state: 'NOT_SUBMITTED', no_retry: true,
      quota_scope_decision: planGate.decision,
      quota_status: planGate.quota
    };
  }
  const buildGate = quotaGateForModel(root, buildSpec.model, { now });
  if (!buildGate.decision.allow) {
    return {
      ok: false, stage: 'SUBMISSION', code: 'AGY_QUOTA_EXHAUSTED_NO_RETRY',
      failure_category: 'QUOTA_EXHAUSTED',
      submission_state: 'NOT_SUBMITTED', no_retry: true,
      quota_scope_decision: buildGate.decision,
      quota_status: buildGate.quota
    };
  }

  const prepared = await runtimeQuiescence.withAdmissionAsync(root, 'agy-primary-task-runner:send', () => {
    const manifest = readJsonMaybe(path.join(root, 'dispatch-plans', token + '.json')) || {};
    const planToken = e.mode === 'Plan' ? manifest.plan_token || null : null;
    const cliPrompt = e.mode === 'Plan' ? buildAgyPlanCliPrompt(e.prompt, token, planToken) : e.prompt;
    const beforeBase = safeBaseline(e.workspace);
    if (isDirectAgent) {
      check(
        beforeBase && /^[0-9a-f]{40}$/i.test(beforeBase.head || '') && Array.isArray(beforeBase.dirty),
        'AGY_DIRECT_AGENT_BASELINE_REQUIRED'
      );
    }
    const approvedFiles = isDirectAgent ? explicitAgentFiles(e.workspace, e.write_scope) : [];
    const approvedScopeSha256 = isDirectAgent ? sha256(JSON.stringify(e.write_scope)) : null;
    const lease = isDirectAgent ? findPoolLeaseForTask(root, e, e.worker_id || process.env.CONTROLLER_LOOP_WORKER_ID || null) : null;

    let inheritanceCheck = null;
    if (e.run_artifact_inheritance) {
      inheritanceCheck = runInheritance.verifyInheritanceOnDisk({
        root,
        spec: e.run_artifact_inheritance,
        workspace: e.workspace,
        currentTaskToken: token,
        baselineFn: derivedScope.baseline,
        safeFileFn: derivedScope.safeFile,
        taskContractContext: {
          mutation: e.mutation,
          writeScope: e.write_scope,
          buildAllowedWriteFiles: e.phase_write_profiles?.build?.write_scope
        }
      });
      check(inheritanceCheck.ok, inheritanceCheck.code);
      const snapshot = runInheritance.verifyInheritanceSnapshot({ root, spec: e.run_artifact_inheritance, taskToken: token });
      inheritanceCheck.snapshot_sha256 = snapshot.sha256;
    }

    const taskFile = path.join(root, 'tasks', token + '.json');
    writeOnce(taskFile, e);
    invokeController(root, ['register', taskFile]);

    const phase = isDirectAgent ? 'agent' : 'plan';
    const localInvocationId = agyContract.newLocalInvocationId();
    const journalPath = path.join(root, 'state', 'agy-cli', `${token}.${phase}.json`);
    const initialJournal = {
      schema_version: 1,
      executor: agyContract.EXECUTOR_ID,
      phase,
      mode: e.mode,
      task_id: e.task_id,
      task_token: token,
      ...(isDirectAgent ? {
        execution_kind: 'DIRECT_AGENT',
        mutation: e.mutation,
        approved_write_scope: e.write_scope,
        approved_write_scope_sha256: approvedScopeSha256,
        baseline: beforeBase,
        baseline_sha256: sha256(JSON.stringify(beforeBase)),
        ...(lease ? { worker_id: lease.worker_id, pool_identity_sha256: lease.identity_sha256 } : {})
      } : {
        plan_token: planToken
      }),
      ...(inheritanceCheck ? {
        inheritance_contract_sha256: inheritanceCheck.contract_sha256,
        inheritance_snapshot_sha256: inheritanceCheck.snapshot_sha256,
        source_task_token: e.run_artifact_inheritance.source_task_token,
        inheritance_status: inheritanceCheck.status,
        inheritance_degradation_reason: inheritanceCheck.degradation_reason || null
      } : {}),
      workspace: path.resolve(e.workspace),
      local_invocation_id: localInvocationId,
      provider_generation_id: null,
      conversation_id: null,
      requested_model: planSpec.model,
      requested_effort: planSpec.effort,
      observed_model: null,
      model_verified: false,
      usage_observed: false,
      usage: null,
      canonical_prompt_sha256: sha256(e.prompt),
      prompt_sha256: sha256(cliPrompt),
      baseline_head: beforeBase?.head || null,
      runner_pid: process.pid,
      status: 'SPAWNING_NO_RETRY',
      submission_state: 'UNKNOWN',
      no_retry: true,
      started_at: new Date().toISOString()
    };
    writeOnce(journalPath, initialJournal);
    return {
      e, digest, phase, planSpec, planToken, cliPrompt, beforeBase,
      approvedFiles, approvedScopeSha256, localInvocationId, journalPath, initialJournal
    };
  });

  const {
    phase, planToken, cliPrompt, beforeBase, approvedFiles,
    localInvocationId, journalPath, initialJournal
  } = prepared;

  const runResult = await agyDriver.executeAgyRun({
    root,
    taskToken: token,
    phase,
    workspace: e.workspace,
    model: planSpec.model,
    effort: planSpec.effort,
    conversationId: null,
    prompt: cliPrompt,
    planToken,
    localInvocationId,
    promptDelivery,
    timeoutMs,
    agyExe
  });

  const afterBase = safeBaseline(e.workspace);
  const reduced = runResult.reduced;

  const lockedInheritancePaths = e.run_artifact_inheritance
    ? [
        ...(e.run_artifact_inheritance.completed_artifacts || []).map((a) => a.path),
        ...(e.run_artifact_inheritance.preexisting_user_dirty || []).map((d) => d.path)
      ]
    : undefined;

  let scopeDiffVerdict = null;
  let workspaceChanged = false;
  if (isDirectAgent) {
    try {
      scopeDiffVerdict = derivedScope.inspectBuildDiff(
        e.workspace,
        beforeBase,
        approvedFiles,
        lockedInheritancePaths ? { lockedPaths: lockedInheritancePaths } : {}
      );
      workspaceChanged = scopeDiffVerdict.changed_paths.length > 0 || scopeDiffVerdict.status !== 'WITHIN_FROZEN_SCOPE';
    } catch (err) {
      scopeDiffVerdict = {
        status: 'SCOPE_UNVERIFIED',
        error: String(err?.message || err).slice(0, 120),
        changed_paths: [],
        violations: [],
        intent_violations: []
      };
      workspaceChanged = true;
    }
  } else {
    workspaceChanged = Boolean(beforeBase && afterBase && !baselinesEqual(beforeBase, afterBase));
  }

  const inheritancePostCheck = e.run_artifact_inheritance
    ? runInheritance.verifyInheritedPostRun({
        root,
        spec: e.run_artifact_inheritance,
        workspace: e.workspace,
        safeFileFn: derivedScope.safeFile
      })
    : null;

  if (e.mode === 'Plan' && workspaceChanged) {
    const failedJournal = {
      ...initialJournal,
      status: 'FAILED_UNKNOWN_NO_RETRY',
      submission_state: 'UNKNOWN',
      failure_category: 'UNKNOWN_OUTCOME',
      error_code: 'AGY_PLAN_MUTATION_VIOLATION',
      conversation_id: reduced.conversation_id,
      provider_generation_id: reduced.provider_generation_id,
      observed_model: reduced.observed_model,
      model_verified: reduced.model_verified,
      usage_observed: reduced.usage_observed,
      usage: reduced.usage,
      events_file: runResult.events_file,
      events_sha256: runResult.events_sha256,
      step_count: reduced.step_count,
      completed_at: new Date().toISOString()
    };
    writeAtomic(journalPath, failedJournal);
    const wake = emitAgyTerminalWake(root, e, 'runner-wake-failure', { phase: 'PlanReady', originalControllerQueue });
    const controllerContinuation = emitAgyOriginalControllerContinuation(root, e, 'runner-wake-failure', {
      phase: 'PlanReady', runQueue, originalControllerQueue, offlineBlock: continuationOfflineBlock
    });
    markPoolSlotUnknownIfLeased(root, e, 'AGY_PLAN_MUTATION_VIOLATION');
    invokeController(root, ['mark', token, 'NEEDS_CONTROLLER_DECISION', JSON.stringify({
      reason: 'AGY_PLAN_MUTATION_VIOLATION', no_retry: true
    })]);
    return { ok: false, stage: 'SUBMISSION', code: 'AGY_PLAN_MUTATION_VIOLATION',
      submission_state: 'UNKNOWN', no_retry: true, terminal_wake: wake,
      controller_continuation: controllerContinuation };
  }

  const hasPermissionAutoDenied = isDirectAgent && (
    /headless mode cannot prompt/i.test(runResult.stderr || '') ||
    reduced.errors.some((err) => /headless mode cannot prompt|auto-denied|permission/i.test(err.sanitized_message || ''))
  );
  const hasToolStepError = isDirectAgent && reduced.step_updates.some((s) => s.is_error === true);
  // The persisted event projection is bounded, but an in-memory Plan may
  // still be complete. Only accept it when its full length and hash agree.
  const completePlanResponse = e.mode === 'Plan' && typeof reduced.visible_response === 'string' &&
    reduced.visible_response.length === reduced.response_chars &&
    sha256(reduced.visible_response) === reduced.response_sha256;
  const streamTruncated = runResult.events_truncated === true ||
    (reduced.visible_response_truncated === true && !completePlanResponse);
  const scopeWithin = isDirectAgent && scopeDiffVerdict?.status === 'WITHIN_FROZEN_SCOPE';
  const inheritancePreserved = !inheritancePostCheck || inheritancePostCheck.ok === true;

  const succeeded = isDirectAgent
    ? (
      !runResult.spawn_error &&
      !runResult.timed_out &&
      !runResult.signal &&
      runResult.exit_code === 0 &&
      !reduced.result_is_error &&
      /^success$/i.test(reduced.result_status || '') &&
      agyContract.isValidUuid(reduced.conversation_id) &&
      !reduced.conversation_mismatch &&
      reduced.model_verified === true &&
      !streamTruncated &&
      !hasPermissionAutoDenied &&
      !hasToolStepError &&
      typeof reduced.visible_response === 'string' &&
      reduced.visible_response.length > 0 &&
      reduced.terminal_last_line_token === true &&
      scopeWithin &&
      inheritancePreserved
    )
    : (
      !runResult.spawn_error &&
      !runResult.timed_out &&
      runResult.exit_code === 0 &&
      !reduced.result_is_error &&
      agyContract.isValidUuid(reduced.conversation_id) &&
      reduced.model_verified === true &&
      !streamTruncated &&
      typeof reduced.visible_response === 'string' &&
      reduced.terminal_token_present &&
      (e.mode !== 'Plan' || reduced.plan_token_last_line === true) &&
      inheritancePreserved
    );

  if (!succeeded) {
    let failure;
    if (!inheritancePreserved) {
      failure = {
        failure_category: 'UNKNOWN_OUTCOME',
        error_code: 'AGY_INHERITANCE_CONSTRAINT_VIOLATION',
        submission_state: 'UNKNOWN',
        sanitized_message: (inheritancePostCheck?.violations || []).join('; ').slice(0, 300) || 'inheritance post-run check failed',
        quota_exhausted: false
      };
    } else if (!runResult.spawn_error && !runResult.timed_out && !runResult.signal &&
        runResult.exit_code === 0 && !reduced.result_is_error &&
        (!isDirectAgent || /^success$/i.test(reduced.result_status || ''))) {
      const planTokenMissing = !isDirectAgent && (
        typeof reduced.visible_response !== 'string' ||
        !reduced.terminal_token_present ||
        (e.mode === 'Plan' && reduced.plan_token_last_line !== true)
      );
      const code = !agyContract.isValidUuid(reduced.conversation_id) || reduced.conversation_mismatch
        ? 'AGY_CONVERSATION_ID_MISSING'
        : !reduced.observed_model
          ? 'AGY_MODEL_OBSERVATION_MISSING'
          : !reduced.model_verified
            ? 'AGY_MODEL_BINDING_MISMATCH'
            : hasPermissionAutoDenied
              ? 'AGY_DIRECT_AGENT_PERMISSION_DENIED'
              : hasToolStepError
                ? 'AGY_DIRECT_AGENT_TOOL_ERROR'
                : (isDirectAgent && streamTruncated)
                  ? 'AGY_DIRECT_AGENT_STREAM_TRUNCATED'
                  : (isDirectAgent && !scopeWithin)
                    ? 'AGY_DIRECT_AGENT_SCOPE_VIOLATION'
                    : planTokenMissing
                      ? 'AGY_RESPONSE_TOKEN_MISMATCH'
                      : (!isDirectAgent && streamTruncated)
                        ? 'AGY_PLAN_STREAM_TRUNCATED'
                        : 'AGY_RESPONSE_TOKEN_MISMATCH';
      failure = {
        failure_category: code.includes('MODEL') ? 'MODEL_ERROR' : 'UNKNOWN_OUTCOME',
        error_code: code,
        submission_state: 'UNKNOWN',
        sanitized_message: code,
        quota_exhausted: false
      };
    } else {
      failure = agyContract.classifyAgyFailure({
        exitCode: runResult.exit_code,
        signal: runResult.signal,
        timedOut: runResult.timed_out,
        spawnError: runResult.spawn_error,
        stderr: runResult.stderr,
        errors: reduced.errors,
        stepCount: reduced.step_count,
        hasVisibleOutput: reduced.response_chars > 0,
        workspaceChanged
      });
    }

    if (failure.quota_exhausted) {
      recordQuotaExhausted(root, {
        taskToken: token,
        model: planSpec.model,
        errorCode: failure.error_code,
        submissionState: failure.submission_state,
        sanitizedMessage: failure.sanitized_message,
        now: typeof now === 'function' ? now : () => new Date(now)
      });
    }

    const failedJournal = {
      ...initialJournal,
      status: failure.submission_state === 'NOT_SUBMITTED' ? 'FAILED_NOT_SUBMITTED' : 'FAILED_UNKNOWN_NO_RETRY',
      submission_state: failure.submission_state,
      failure_category: failure.failure_category,
      error_code: failure.error_code,
      sanitized_error: failure.sanitized_message,
      conversation_id: reduced.conversation_id,
      provider_generation_id: reduced.provider_generation_id,
      observed_model: reduced.observed_model,
      model_verified: reduced.model_verified,
      usage_observed: reduced.usage_observed,
      usage: reduced.usage,
      events_file: runResult.events_file,
      events_sha256: runResult.events_sha256,
      events_truncated: runResult.events_truncated === true,
      events_dropped_count: runResult.events_dropped_count || 0,
      visible_response_truncated: reduced.visible_response_truncated === true,
      stream_anomaly: runResult.stream_anomaly || null,
      step_count: reduced.step_count,
      exit_code: runResult.exit_code,
      ...(isDirectAgent ? { scope_diff_verdict: scopeDiffVerdict } : {}),
      ...(inheritancePostCheck ? { inheritance_post_check: inheritancePostCheck } : {}),
      ...(!isDirectAgent
        ? { protocol_verdict: agyContract.planTerminalProtocolVerdict(reduced, {
          model: planSpec.model, phase: 'plan', planToken, taskToken: token
        }) }
        : {}),
      completed_at: new Date().toISOString()
    };
    writeAtomic(journalPath, failedJournal);

    const wakePhase = isDirectAgent ? 'DirectAgent' : 'PlanReady';
    const wake = failure.submission_state === 'UNKNOWN'
      ? emitAgyTerminalWake(root, e, 'runner-wake-failure', { phase: wakePhase, originalControllerQueue }) : null;
    const controllerContinuation = emitAgyOriginalControllerContinuation(root, e, 'runner-wake-failure', {
      phase: wakePhase, runQueue, originalControllerQueue, offlineBlock: continuationOfflineBlock
    });

    if (failure.submission_state === 'UNKNOWN') {
      markPoolSlotUnknownIfLeased(root, e, failure.error_code);
      invokeController(root, ['mark', token, 'NEEDS_CONTROLLER_DECISION', JSON.stringify({
        reason: failure.error_code,
        failure_category: failure.failure_category,
        submission_state: 'UNKNOWN',
        no_retry: true
      })]);
    } else {
      invokeController(root, ['mark', token, 'DISPATCH_FAILED', JSON.stringify({
        reason: failure.error_code,
        failure_category: failure.failure_category,
        submission_state: 'NOT_SUBMITTED',
        no_retry: true
      })]);
    }
    return {
      ok: false,
      stage: 'SUBMISSION',
      phase,
      ...(isDirectAgent ? { execution_kind: 'DIRECT_AGENT', scope_diff_verdict: scopeDiffVerdict } : {}),
      code: failure.error_code,
      failure_category: failure.failure_category,
      submission_state: failure.submission_state,
      no_retry: true,
      ...(wake ? { terminal_wake: wake } : {}),
      controller_continuation: controllerContinuation
    };
  }

  let planFile = null;
  let planSha256 = null;
  if (e.mode === 'Plan') {
    planFile = path.join(root, 'state', 'agy-plans', token + '.plan.md');
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    const fd = fs.openSync(planFile, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, reduced.visible_response, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    planSha256 = sha256File(planFile);
  }

  const sanitizedDirectVisible = isDirectAgent
    ? agyContract.sanitizeVisibleResponse(reduced.visible_response, agyContract.MAX_VISIBLE_STREAM_CHARS).text
    : null;

  const completedJournal = {
    ...initialJournal,
    status: 'COMPLETED',
    submission_state: 'SUBMITTED',
    conversation_id: reduced.conversation_id,
    provider_generation_id: reduced.provider_generation_id,
    observed_model: reduced.observed_model,
    model_verified: true,
    usage_observed: reduced.usage_observed,
    usage: reduced.usage,
    result_status: reduced.result_status,
    response_sha256: reduced.response_sha256,
    response_chars: reduced.response_chars,
    events_truncated: runResult.events_truncated === true,
    visible_response_truncated: reduced.visible_response_truncated === true,
    ...(isDirectAgent ? {
      visible_response: sanitizedDirectVisible,
      scope_diff_verdict: scopeDiffVerdict,
      post_baseline_verified: true
    } : {
      plan_file: planFile,
      plan_sha256: planSha256,
      post_plan_diff_empty: true
    }),
    step_count: reduced.step_count,
    step_updates: reduced.step_updates,
    events_file: runResult.events_file,
    events_sha256: runResult.events_sha256,
    stream_anomaly: runResult.stream_anomaly || null,
    ...(inheritancePostCheck ? { inheritance_post_check: inheritancePostCheck } : {}),
    completed_at: new Date().toISOString()
  };
  writeAtomic(journalPath, completedJournal);

  if (e.mode === 'Plan') {
    const existingBinding = bindingStore.readTaskBinding(root, token);
    if (existingBinding && existingBinding.state === 'ARMED' && existingBinding.executor === agyContract.EXECUTOR_ID) {
      const updatedBinding = {
        ...existingBinding,
        conversation_id: reduced.conversation_id,
        plan_local_invocation_id: localInvocationId,
        plan_provider_generation_id: reduced.provider_generation_id,
        plan_file: planFile,
        plan_sha256: planSha256
      };
      bindingStore.writeTaskBinding(root, updatedBinding, {
        expectedTaskSha256: bindingStore.bindingDigest(existingBinding),
        skipCompatPointer: true
      });
    }
  }

  const receiptPath = path.join(root, 'dispatches', token + '.json');
  writeOnce(receiptPath, buildAgyReceipt(e, completedJournal, digest, journalPath, { root }));
  invokeController(root, ['mark', token, 'DISPATCHED', JSON.stringify({
    receipt: receiptPath,
    executor: agyContract.EXECUTOR_ID,
    ...(isDirectAgent ? { execution_kind: 'DIRECT_AGENT' } : {}),
    local_invocation_id: localInvocationId,
    conversation_id: reduced.conversation_id,
    no_retry: true
  })]);

  const wakePhase = isDirectAgent ? 'DirectAgent' : 'PlanReady';
  const wake = emitAgyTerminalWake(root, e, 'runner-phase-terminal', {
    phase: wakePhase, originalControllerQueue
  });
  const controllerContinuation = emitAgyOriginalControllerContinuation(root, e, 'runner-phase-terminal', {
    phase: wakePhase, runQueue, originalControllerQueue, offlineBlock: continuationOfflineBlock
  });

  return {
    ok: true,
    code: 'AGY_DISPATCH_CONFIRMED',
    phase,
    ...(isDirectAgent ? {
      execution_kind: 'DIRECT_AGENT',
      requested_model: planSpec.model,
      observed_model: reduced.observed_model,
      model_verified: true,
      usage_observed: reduced.usage_observed,
      usage: reduced.usage,
      scope_diff_verdict: scopeDiffVerdict,
      events_file: runResult.events_file,
      events_sha256: runResult.events_sha256,
      journal_file: journalPath
    } : {}),
    task_token: token,
    receipt: receiptPath,
    local_invocation_id: localInvocationId,
    conversation_id: reduced.conversation_id,
    provider_generation_id: reduced.provider_generation_id,
    no_retry: true,
    terminal_wake: { ...wake, wake_target: wake.wake_target ? {
      ...wake.wake_target, local_invocation_id: localInvocationId,
      provider_generation_id: reduced.provider_generation_id ?? null
    } : undefined },
    controller_continuation: controllerContinuation
  };
}

/**
 * Execute same-conversation Build (`--mode accept-edits --conversation <id>`)
 * after `controller-dispatch-task.js#invokeBuildOnce` has verified Plan review,
 * scope freeze/approval, active pool lease, and persisted the `wx` build intent.
 */
async function executeBuild({
  root = DEFAULT_ROOT,
  e,
  binding,
  intentFile,
  intent,
  approvedFiles,
  base,
  buildPrompt,
  agyExe = null,
  promptDelivery = agyContract.DEFAULT_PROMPT_DELIVERY,
  timeoutMs = agyDriver.DEFAULT_TIMEOUT_MS,
  runQueue = null,
  originalControllerQueue = true,
  now = () => new Date()
}) {
  check(intent && intent.status === 'BUILD_EXEC_INTENT_NO_RETRY' && intent.no_retry === true, 'AGY_BUILD_INTENT_INVALID');
  check(agyContract.isValidUuid(binding.conversation_id), 'AGY_BUILD_CONVERSATION_INVALID');
  check(agyContract.isValidLocalInvocationId(intent.local_invocation_id), 'AGY_BUILD_INVOCATION_ID_INVALID');

  const nowFn = typeof now === 'function' ? now : () => new Date(now);
  const buildSpec = agyContract.resolveAgyProfile(e.phase_model_profiles?.build || e.model_profile);
  const buildGate = quotaGateForModel(root, buildSpec.model, { now: nowFn });
  if (!buildGate.decision.allow) {
    writeAtomic(intentFile, {
      ...intent,
      status: 'BUILD_EXEC_NOT_SUBMITTED_QUOTA_BLOCKED',
      outcome: 'AGY_QUOTA_EXHAUSTED_NO_RETRY',
      submission_state: 'NOT_SUBMITTED',
      failure_category: 'QUOTA_EXHAUSTED',
      no_retry: true,
      quota_scope_decision: buildGate.decision,
      quota_status: buildGate.quota,
      blocked_at: nowFn().toISOString()
    });
    throw Object.assign(new Error('AGY_QUOTA_EXHAUSTED_NO_RETRY'), {
      code: 'AGY_QUOTA_EXHAUSTED_NO_RETRY',
      failure_category: 'QUOTA_EXHAUSTED',
      submission_state: 'NOT_SUBMITTED',
      no_retry: true,
      quota_scope_decision: buildGate.decision
    });
  }
  const runResult = await agyDriver.executeAgyRun({
    root,
    taskToken: e.task_token,
    phase: 'build',
    workspace: e.workspace,
    model: buildSpec.model,
    effort: buildSpec.effort,
    conversationId: binding.conversation_id,
    prompt: buildPrompt,
    localInvocationId: intent.local_invocation_id,
    promptDelivery,
    timeoutMs,
    agyExe
  });

  const reduced = runResult.reduced;
  const lockedPaths = e.run_artifact_inheritance
    ? [
        ...(e.run_artifact_inheritance.completed_artifacts || []).map((a) => a.path),
        ...(e.run_artifact_inheritance.preexisting_user_dirty || []).map((d) => d.path)
      ]
    : undefined;
  const diffVerdict = base
    ? derivedScope.inspectBuildDiff(
        e.workspace,
        base,
        approvedFiles,
        lockedPaths ? { lockedPaths } : {}
      )
    : null;
  const inheritancePostCheck = e.run_artifact_inheritance
    ? runInheritance.verifyInheritedPostRun({
        root,
        spec: e.run_artifact_inheritance,
        workspace: e.workspace,
        safeFileFn: derivedScope.safeFile
      })
    : null;
  const streamTruncated = runResult.events_truncated === true || reduced.visible_response_truncated === true;
  const conversationMatches = reduced.conversation_id === binding.conversation_id;
  const inheritancePreserved = !inheritancePostCheck || inheritancePostCheck.ok === true;
  const succeeded =
    !runResult.spawn_error &&
    !runResult.timed_out &&
    runResult.exit_code === 0 &&
    !reduced.result_is_error &&
    !streamTruncated &&
    conversationMatches &&
    reduced.model_verified === true &&
    typeof reduced.visible_response === 'string' &&
    reduced.terminal_last_line_token === true &&
    inheritancePreserved;

  if (!succeeded) {
    const failure = !inheritancePreserved
      ? {
          failure_category: 'UNKNOWN_OUTCOME',
          error_code: 'AGY_INHERITANCE_CONSTRAINT_VIOLATION',
          submission_state: 'UNKNOWN',
          sanitized_message: (inheritancePostCheck?.violations || []).join('; ').slice(0, 300) || 'inheritance post-run check failed',
          quota_exhausted: false
        }
      : (!runResult.spawn_error && !runResult.timed_out && runResult.exit_code === 0 && !reduced.result_is_error)
      ? {
          failure_category: !conversationMatches ? 'UNKNOWN_OUTCOME' : !reduced.model_verified ? 'MODEL_ERROR' : 'UNKNOWN_OUTCOME',
          error_code: !conversationMatches
            ? 'AGY_BUILD_CONVERSATION_MISMATCH'
            : !reduced.observed_model
              ? 'AGY_MODEL_OBSERVATION_MISSING'
              : !reduced.model_verified
                ? 'AGY_MODEL_BINDING_MISMATCH'
                : streamTruncated
                  ? 'AGY_BUILD_STREAM_TRUNCATED'
                  : 'AGY_BUILD_RESPONSE_TOKEN_MISMATCH',
          submission_state: 'UNKNOWN',
          sanitized_message: 'build verification failed',
          quota_exhausted: false
        }
      : agyContract.classifyAgyFailure({
          exitCode: runResult.exit_code,
          signal: runResult.signal,
          timedOut: runResult.timed_out,
          spawnError: runResult.spawn_error,
          stderr: runResult.stderr,
          errors: reduced.errors,
          stepCount: reduced.step_count,
          hasVisibleOutput: reduced.response_chars > 0,
          workspaceChanged: Boolean(diffVerdict && diffVerdict.changed_paths.length > 0)
        });

    if (failure.quota_exhausted) {
      recordQuotaExhausted(root, {
        taskToken: e.task_token,
        model: buildSpec.model,
        errorCode: failure.error_code,
        submissionState: failure.submission_state,
        sanitizedMessage: failure.sanitized_message,
        now: nowFn
      });
    }

    const hasBuildPermissionDenied = /headless mode cannot prompt/i.test(runResult.stderr || '') ||
      reduced.errors.some((err) => /headless mode cannot prompt|auto-denied|permission/i.test(err.sanitized_message || ''));
    const rawEvents = readJsonlMaybe(runResult.events_file);
    const rawIntermediateVerdict = agyContract.classifyRecoveredIntermediateToolError(rawEvents, reduced, {
      expectedConversationId: binding.conversation_id,
      expectedModel: buildSpec.model,
      phase: 'build',
      taskToken: e.task_token,
      eventsTruncated: runResult.events_truncated === true,
      eventsDroppedCount: runResult.events_dropped_count || 0
    });
    const intermediateToolErrorVerdict = hasBuildPermissionDenied && rawIntermediateVerdict.eligible
      ? { ...rawIntermediateVerdict, eligible: false, code: 'PERMISSION_AUTO_DENIED',
          recovered_tool_errors: [], rejected_reasons: ['PERMISSION_AUTO_DENIED'] }
      : rawIntermediateVerdict;

    const failedRecord = {
      ...intent,
      status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY',
      outcome: failure.error_code,
      submission_state: failure.submission_state,
      failure_category: failure.failure_category,
      observed_conversation_id: reduced.conversation_id,
      provider_generation_id: reduced.provider_generation_id,
      observed_model: reduced.observed_model,
      model_verified: reduced.model_verified,
      usage_observed: reduced.usage_observed,
      usage: reduced.usage,
      result_status: reduced.result_status ?? null,
      response_sha256: reduced.response_sha256 ?? null,
      response_chars: reduced.response_chars ?? 0,
      terminal_last_line_token: reduced.terminal_last_line_token === true,
      events_file: runResult.events_file,
      events_sha256: runResult.events_sha256,
      events_truncated: runResult.events_truncated === true,
      events_dropped_count: runResult.events_dropped_count || 0,
      visible_response_truncated: reduced.visible_response_truncated === true,
      stream_anomaly: runResult.stream_anomaly || null,
      intermediate_tool_error_verdict: intermediateToolErrorVerdict,
      step_count: reduced.step_count,
      scope_diff_verdict: diffVerdict,
      ...(inheritancePostCheck ? { inheritance_post_check: inheritancePostCheck } : {}),
      failed_at: new Date().toISOString()
    };
    writeAtomic(intentFile, failedRecord);
    const wake = failure.submission_state === 'UNKNOWN'
      ? emitAgyTerminalWake(root, e, 'runner-wake-failure', { phase: 'BuildComplete', originalControllerQueue }) : null;
    const controllerContinuation = emitAgyOriginalControllerContinuation(root, e, 'runner-wake-failure', {
      phase: 'BuildComplete', runQueue, originalControllerQueue
    });
    markPoolSlotUnknownIfLeased(root, e, failure.error_code);
    throw Object.assign(new Error(failure.error_code), {
      terminal_wake: wake,
      controller_continuation: controllerContinuation
    });
  }

  const sanitizedBuildVisible = agyContract.sanitizeVisibleResponse(
    reduced.visible_response,
    agyContract.MAX_VISIBLE_STREAM_CHARS
  ).text;

  const completedRecord = {
    ...intent,
    status: 'BUILD_EXEC_COMPLETED',
    outcome: 'AGY_BUILD_STREAM_COMPLETED',
    submission_state: 'SUBMITTED',
    observed_conversation_id: reduced.conversation_id,
    provider_generation_id: reduced.provider_generation_id,
    observed_model: reduced.observed_model,
    model_verified: true,
    usage_observed: reduced.usage_observed,
    usage: reduced.usage,
    result_status: reduced.result_status,
    response_sha256: reduced.response_sha256,
    response_chars: reduced.response_chars,
    events_truncated: runResult.events_truncated === true,
    visible_response_truncated: reduced.visible_response_truncated === true,
    visible_response: sanitizedBuildVisible,
    stream_anomaly: runResult.stream_anomaly || null,
    step_count: reduced.step_count,
    step_updates: reduced.step_updates,
    events_file: runResult.events_file,
    events_sha256: runResult.events_sha256,
    scope_diff_verdict: diffVerdict,
    ...(inheritancePostCheck ? { inheritance_post_check: inheritancePostCheck } : {}),
    completed_at: new Date().toISOString()
  };
  writeAtomic(intentFile, completedRecord);
  const wake = emitAgyTerminalWake(root, e, 'runner-phase-terminal', { phase: 'BuildComplete', originalControllerQueue });
  const controllerContinuation = emitAgyOriginalControllerContinuation(root, e, 'runner-phase-terminal', {
    phase: 'BuildComplete', runQueue, originalControllerQueue
  });
  return { ...completedRecord, terminal_wake: wake, controller_continuation: controllerContinuation };
}

async function runUnlocked(action, token, { root = DEFAULT_ROOT, agyExe = null, promptDelivery = agyContract.DEFAULT_PROMPT_DELIVERY, now = () => new Date() } = {}) {
  if (action === 'send') require('../core/stopped-writer-recovery.js').assertTaskNotFenced(root, token);
  check(['validate', 'preflight', 'send'].includes(action), 'USAGE: validate|preflight|send TASK_TOKEN');
  const { e, digest } = readEnvelope(root, token);
  gateBatch(e);
  if (action === 'validate') {
    return { ok: true, stage: 'VALIDATED', executor: agyContract.EXECUTOR_ID, task_token: token, sha256: digest };
  }
  noReuseAgy(root, token, e, { allowMatchingDispatchIntent: action === 'send', envelopeSha256: digest });
  if (action === 'preflight') {
    const probe = agyDriver.probeVersion({ agyExe });
    if (!probe.ok) {
      return { ok: false, stage: 'PREFLIGHT', code: probe.code, submission_state: 'NOT_SUBMITTED', no_retry: true };
    }
    const planSpec = agyContract.resolveAgyProfile(e.phase_model_profiles?.plan || e.model_profile);
    const buildSpec = agyContract.resolveAgyProfile(e.phase_model_profiles?.build || e.model_profile);
    const planGate = quotaGateForModel(root, planSpec.model, { now });
    if (!planGate.decision.allow) {
      return {
        ok: false,
        stage: 'PREFLIGHT',
        code: 'AGY_QUOTA_EXHAUSTED_PREFLIGHT_BLOCKED',
        submission_state: 'NOT_SUBMITTED',
        no_retry: true,
        quota_scope_decision: planGate.decision,
        quota_status: planGate.quota
      };
    }
    const buildGate = quotaGateForModel(root, buildSpec.model, { now });
    if (!buildGate.decision.allow) {
      return {
        ok: false,
        stage: 'PREFLIGHT',
        code: 'AGY_QUOTA_EXHAUSTED_PREFLIGHT_BLOCKED',
        submission_state: 'NOT_SUBMITTED',
        no_retry: true,
        quota_scope_decision: buildGate.decision,
        quota_status: buildGate.quota
      };
    }
    return {
      ok: true,
      stage: 'PREFLIGHT',
      code: 'READY_FOR_AGY_CLI_DISPATCH',
      executor: agyContract.EXECUTOR_ID,
      sha256: digest,
      quota_scope_decision: planGate.decision,
      report: { cli_version: probe.version, exe_path: probe.exe_path }
    };
  }
  return executeSend(root, token, { agyExe, promptDelivery, now });
}

async function run(action, token, options = {}) {
  const root = options.root || DEFAULT_ROOT;
  if (action === 'validate') return runUnlocked(action, token, options);
  if (action === 'send') return executeSend(root, token, options);
  const lease = runtimeQuiescence.acquireAdmission(root, 'agy-primary-task-runner:' + action);
  try {
    return await runUnlocked(action, token, options);
  } finally {
    lease.release();
  }
}

if (require.main === module) {
  run(process.argv[2], process.argv[3]).then((out) => {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    if (!out.ok) process.exitCode = 2;
  }).catch((err) => {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err.message || err).slice(0, 450), no_retry: true }) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  run,
  registrationLockBusy,
  readQuotaStatus,
  recordQuotaExhausted,
  withQuotaStatusLock,
  mergeQuotaExhaustionRecord,
  quotaStatusPath,
  quotaStatusLockPath,
  buildAgyPlanCliPrompt,
  buildAgyReceipt,
  executeSend,
  executeBuild
};
