'use strict';

/**
 * worker-pool-store.js
 * ---------------------------------------------------------------------------
 * DATA_ROOT-backed storage for the bounded Worker resource pool.
 *
 * All mutations are serialized under the canonical ledger mutation lock
 * (`batch-token-ownership.js#withLedgerMutationLock`) followed by a dedicated
 * pool lock, so a canonical ledger row and its slot lease/workspace lock can
 * never diverge or lose a task update.
 *
 * No production transport, process control or automatic retry exists here.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pool = require('./worker-resource-pool.js');
const registry = require('./workspace-registry.js');
const targetContract = require('./worker-resource-target.js');
const quiescence = require('./runtime-quiescence.js');
const { withLedgerMutationLock } = require('./batch-token-ownership.js');

const MAX_BYTES = 256 * 1024;
const WORKER_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;
const sha = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

function poolDir(root) { return path.join(root, 'state', 'worker-pool'); }
function configPath(root) { return path.join(poolDir(root), 'config.json'); }
function poolLockPath(root) { return path.join(poolDir(root), '.pool.lock'); }
function leaseDir(root) { return path.join(poolDir(root), 'leases'); }
function leasePath(root, workerId) {
  if (!WORKER_FILE.test(workerId || '')) throw Error('POOL_WORKER_ID_INVALID');
  return path.join(leaseDir(root), workerId + '.json');
}
function workspaceLockDir(root) { return path.join(poolDir(root), 'workspace-locks'); }
function workspaceKey(workspacePath) {
  const normalized = pool.normalizeWorkspace(workspacePath);
  if (!normalized) throw Error('POOL_WORKSPACE_PATH_INVALID');
  return crypto.createHash('sha256').update(normalized).digest('hex').toUpperCase().toLowerCase();
}
function workspaceLockPath(root, workspacePath) {
  return path.join(workspaceLockDir(root), workspaceKey(workspacePath) + '.json');
}
function readJsonMaybe(file, maxBytes = MAX_BYTES) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw Error('POOL_RECORD_UNSAFE');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  try { fs.renameSync(temp, file); }
  catch (error) { try { fs.unlinkSync(temp); } catch {} throw error; }
}

// Legacy config.json is validated against the STATIC manifest only, exactly as
// released readers do. A dynamic workspace id in config.json is rejected.
function validateConfigWithRegistry(root, config) {
  const view = registry.forRoot(null);
  const validated = pool.validateConfig(config, { registeredWorkspaces: view.workspaceIds() });
  for (const resource of validated.resources) {
    const expected = view.workspacePath(resource.workspace_id) || null;
    if (!expected) throw Error('POOL_WORKSPACE_NOT_REGISTERED');
    if (pool.normalizeWorkspace(expected) !== pool.normalizeWorkspace(resource.workspace_path))
      throw Error('POOL_WORKSPACE_PATH_MISMATCH');
  }
  targetContract.validateTargets(validated, view);
  return validated;
}
function defaultConfig() {
  return { schema_version: 1, capacity: 1, resources: [] };
}
function readLegacyConfig(root) {
  const raw = readJsonMaybe(configPath(root));
  if (!raw) return defaultConfig();
  return validateConfigWithRegistry(root, raw);
}

const DYNAMIC_CONTROLLER_FIELDS = ['worker_id', 'project_id', 'controller_id', 'slot_id',
  'target_controller_id', 'source_controller_id', 'session_scope'];

// Merge strictly validated sidecar resources into an already validated legacy
// config. Invalid dynamic resources are excluded (fail closed) and reported;
// they can never make the legacy resources unreadable.
function mergeDynamicResources(legacy, reg) {
  if (!reg.present && !reg.issues.length) return legacy;
  const view = registry.forRegistry(reg);
  const staticIds = new Set(registry.forRoot(null).workspaceIds().map(id => id.toLowerCase()));
  const issues = reg.issues.slice();
  const kept = [];
  const workers = new Set(legacy.resources.map(r => r.worker_id.toLowerCase()));
  const paths = new Set(legacy.resources.map(r => pool.normalizeWorkspace(r.workspace_path)));
  for (const candidate of reg.resources) {
    const label = String(candidate && candidate.worker_id).slice(0, 80);
    try {
      pool.validateResource(candidate, {});
      const entry = Object.prototype.hasOwnProperty.call(reg.workspaces, candidate.workspace_id)
        ? reg.workspaces[candidate.workspace_id] : null;
      if (!entry || staticIds.has(candidate.workspace_id.toLowerCase()))
        throw Error('DYNAMIC_RESOURCE_WORKSPACE_NOT_DYNAMIC');
      if (!['agy-cli', 'cursor'].includes(candidate.executor) || candidate.executor !== entry.executor)
        throw Error('DYNAMIC_RESOURCE_EXECUTOR_INVALID');
      if (candidate.executor === 'cursor' && (!candidate.window_id || !candidate.cdp_page_id ||
          candidate.cdp_port !== 41383)) throw Error('DYNAMIC_CURSOR_TARGET_REQUIRED');
      const normalized = pool.normalizeWorkspace(candidate.workspace_path);
      if (normalized === null || normalized !== pool.normalizeWorkspace(entry.path))
        throw Error('DYNAMIC_RESOURCE_PATH_MISMATCH');
      if (workers.has(candidate.worker_id.toLowerCase())) throw Error('DYNAMIC_RESOURCE_WORKER_DUPLICATE');
      if (paths.has(normalized)) throw Error('DYNAMIC_RESOURCE_PATH_DUPLICATE');
      if (legacy.capacity + kept.length + 1 > 32) throw Error('DYNAMIC_RESOURCE_CAPACITY_EXCEEDED');
      targetContract.validateTargets({ resources: [...legacy.resources, ...kept, candidate] }, view);
      kept.push(candidate);
      workers.add(candidate.worker_id.toLowerCase());
      paths.add(normalized);
    } catch (error) {
      issues.push(String(error.message || error).slice(0, 120) + ':' + label);
    }
  }
  if (!kept.length) return { ...legacy, dynamic_issues: issues };
  const merged = { ...legacy, capacity: Math.min(32, legacy.capacity + kept.length),
    resources: [...legacy.resources, ...kept], dynamic_issues: issues };
  try {
    pool.validateConfig(merged, { registeredWorkspaces: view.workspaceIds() });
    targetContract.validateTargets(merged, view);
  } catch (error) {
    return { ...legacy, dynamic_issues: [...issues, 'DYNAMIC_MERGE_REJECTED:' + String(error.message || error).slice(0, 120)] };
  }
  return merged;
}
function readConfig(root) {
  return mergeDynamicResources(readLegacyConfig(root), registry.readDynamicRegistry(root));
}
function writeConfig(root, config, { confirmation = 'POOL_CONFIG_UPDATE_AUTHORIZED' } = {}) {
  if (confirmation !== 'POOL_CONFIG_UPDATE_AUTHORIZED') throw Error('POOL_CONFIG_CONFIRMATION_REQUIRED');
  return withPoolLock(root, { operation: 'POOL_CONFIG_WRITE' }, () => {
    const validated = validateConfigWithRegistry(root, config);
    writeAtomic(configPath(root), validated);
    return validated;
  });
}
  function withPoolLock(root, metadata, fn) {
  if (typeof fn !== 'function') throw Error('POOL_LOCK_CALLBACK_REQUIRED');
  const lockPath = poolLockPath(root);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const nonce = crypto.randomBytes(16).toString('hex');
  const record = { schema_version: 1, pid: process.pid, created_at: new Date().toISOString(),
    operation: String(metadata?.operation || 'UNSPECIFIED'),
    task_token: metadata?.task_token || null, worker_id: metadata?.worker_id || null, nonce };
  let fd;
  try { fd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') {
      const busy = new Error('POOL_LOCK_BUSY');
      busy.code = 'POOL_LOCK_BUSY';
      try { busy.lock_metadata = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
      throw busy;
    }
    throw error;
  }
  let result, callbackError = null;
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
    result = fn();
    if (result && typeof result.then === 'function') throw Error('POOL_LOCK_ASYNC_NOT_SUPPORTED');
  } catch (error) { callbackError = error; }
  finally {
    try { fs.closeSync(fd); } catch {}
    let current = null;
    try { current = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
    if (current?.nonce !== nonce) {
      if (!callbackError) callbackError = new Error('POOL_LOCK_OWNERSHIP_LOST');
    } else {
      try { fs.unlinkSync(lockPath); }
      catch (error) { if (!callbackError) callbackError = new Error('POOL_LOCK_RELEASE_FAILED:' + error.message); }
    }
  }
  if (callbackError) throw callbackError;
  return result;
}
function withPoolTransaction(root, metadata, fn) {
  return withLedgerMutationLock(root, { ...metadata, ...{ operation: 'POOL:' + String(metadata?.operation || 'UNSPECIFIED') } },
    () => withPoolLock(root, metadata, fn));
}
function listRecords(dir, validate) {
  let names;
  try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const out = [];
  for (const name of names) {
    const record = readJsonMaybe(path.join(dir, name));
    if (record) out.push(validate ? validate(record) : record);
  }
  return out;
}
function readLeases(root) { return listRecords(leaseDir(root), pool.validateLease); }
function readLease(root, workerId) {
  const record = readJsonMaybe(leasePath(root, workerId));
  return record ? pool.validateLease(record) : null;
}
function readWorkspaceLocks(root) { return listRecords(workspaceLockDir(root), pool.validateWorkspaceLock); }
function readWorkspaceLock(root, workspacePath) {
  const record = readJsonMaybe(workspaceLockPath(root, workspacePath));
  return record ? pool.validateWorkspaceLock(record) : null;
}

function targetBindingDigest(lease, resourceExecutor = null) {
  return sha(JSON.stringify({
    worker_id: lease.worker_id,
    workspace_id: lease.workspace_id,
    workspace_path: pool.normalizeWorkspace(lease.workspace_path),
    task_id: lease.task_id,
    task_token: lease.task_token,
    lease_epoch: lease.lease_epoch,
    executor: lease.executor || 'cursor',
    resource_executor: resourceExecutor !== null ? resourceExecutor : (lease.resource_executor || null),
    browser_key: lease.browser_key || null,
    target_key: lease.target_key || null,
    slot_id: lease.slot_id || null,
    cdp_host: lease.cdp_host || null,
    cdp_port: lease.cdp_port ?? null,
    profile_path: lease.profile_path || null,
    window_id: lease.window_id || null,
    cdp_page_id: lease.cdp_page_id || null
  }));
}

function findObservationForWorker(observationsByWorker, workerId) {
  if (!observationsByWorker) return null;
  const list = Array.isArray(observationsByWorker) ? observationsByWorker : [observationsByWorker];
  return list.find(o => o && o.worker_id === workerId) || null;
}

function stripDefaultTargetFields(resource, selectedExecutor) {
  const clone = { ...resource, executor: selectedExecutor };
  delete clone.target_key;
  delete clone.window_id;
  delete clone.cdp_page_id;
  return clone;
}

function makeIdentity(request, resource, target = null) {
  const effectiveExecutor = request?.executor !== undefined ? request.executor : resource.executor;
  const identity = {
    worker_id: resource.worker_id,
    project_id: resource.project_id,
    workspace_id: resource.workspace_id,
    workspace_path: resource.workspace_path,
    controller_id: resource.controller_id,
    ...(effectiveExecutor ? { executor: effectiveExecutor } : {}),
    ...(request.local_invocation_id ? { local_invocation_id: request.local_invocation_id } : {}),
    ...(target ? {
      browser_key: target.browser_key,
      target_key: target.target_key,
      slot_id: target.slot_id,
      cdp_host: target.cdp_host,
      cdp_port: target.cdp_port,
      profile_path: target.profile_path,
      window_id: target.window_id,
      cdp_page_id: target.cdp_page_id
    } : {}),
    task_id: request.task_id,
    task_token: request.task_token,
    run_id: request.run_id || null,
    session_id: request.session_id || null,
    conversation_id: request.conversation_id || null,
    generation_id: request.generation_id || null,
    event_id: request.event_id || null
  };
  identity.identity_sha256 = pool.poolIdentityKey(identity, resource);
  return identity;
}

function acquireSlotLease(root, request, { now = () => new Date(), observationsByWorker = null } = {}) {
  return withPoolTransaction(root, { operation: 'ACQUIRE_SLOT_LEASE', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const dynamic = registry.readDynamicRegistry(root);
    if (!fs.existsSync(configPath(root)) && (dynamic.present || dynamic.issues.length))
      return { ok: false, code: 'DYNAMIC_POOL_NOT_INITIALIZED_NO_SEND', no_retry: true };
    const state = quiescence.readState(root);
    if (state && state.state !== 'OPEN') return { ok: false, code: 'RUNTIME_QUIESCING_NO_SEND', no_retry: true };
    const config = readConfig(root);
    const view = registry.forRoot(root);
    const leases = readLeases(root), locks = readWorkspaceLocks(root);
    const selection = pool.resolveResourceCandidate(config, request);
    if (!selection.ok) return selection;
    const candidate = selection.resource;
    const resolvedExec = pool.resolveRunExecutor(candidate, request?.executor);
    if (!resolvedExec.ok) return resolvedExec;
    const defaultExecutor = candidate.executor || 'cursor';
    const effectiveExecutor = request?.executor !== undefined ? request.executor : defaultExecutor;
    const isCrossExecutor = request?.executor !== undefined && effectiveExecutor !== defaultExecutor;
    // Dynamic GUI resources always require a fresh observation, even when the
    // requested executor is the resource's default.
    if (defaultExecutor === 'cursor' && Object.prototype.hasOwnProperty.call(dynamic.workspaces, candidate.workspace_id)) {
      const observed = findObservationForWorker(observationsByWorker, candidate.worker_id);
      if (!observed || observed.evidence !== true || !observed.window_id || !observed.cdp_page_id ||
          !observed.workspace_path || pool.normalizeWorkspace(observed.workspace_path) !== pool.normalizeWorkspace(candidate.workspace_path))
        return { ok: false, code: 'POOL_TARGET_OBSERVATION_UNPROVEN', no_retry: true };
      if (observed.window_id !== candidate.window_id || observed.cdp_page_id !== candidate.cdp_page_id)
        return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
    }

    let effectiveConfig = config;
    let targets;
    let target;
    if (isCrossExecutor) {
      const defaultTarget = targetContract.resolveResourceTarget(candidate, view, null);
      const selectedResource = stripDefaultTargetFields(candidate, effectiveExecutor);
      const observed = findObservationForWorker(observationsByWorker, candidate.worker_id);
      if (effectiveExecutor === 'cursor') {
        if (!observed || observed.evidence !== true || !observed.window_id || !observed.cdp_page_id) {
          return { ok: false, code: 'POOL_TARGET_OBSERVATION_UNPROVEN', no_retry: true };
        }
        if (observed.workspace_path !== undefined &&
            pool.normalizeWorkspace(observed.workspace_path) !== pool.normalizeWorkspace(candidate.workspace_path)) {
          return { ok: false, code: 'POOL_TARGET_WORKSPACE_MISMATCH', no_retry: true };
        }
      } else if (request?.window_id !== undefined && request.window_id !== null ||
          request?.cdp_page_id !== undefined && request.cdp_page_id !== null) {
        return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
      }
      effectiveConfig = {
        ...config,
        resources: config.resources.map(r => r.worker_id === candidate.worker_id ? selectedResource : r)
      };
      targets = targetContract.resolveRunTargets(config, view, candidate.worker_id, effectiveExecutor, observed || null);
      target = targets.find(t => t.worker_id === candidate.worker_id);
      if (!target || target.browser_key === defaultTarget.browser_key || target.target_key === defaultTarget.target_key) {
        return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
      }
      if (effectiveExecutor === 'cursor' &&
          (!target.identity_observed || !target.window_id || !target.cdp_page_id || !target.browser_key || !target.target_key)) {
        return { ok: false, code: 'POOL_TARGET_OBSERVATION_UNPROVEN', no_retry: true };
      }
      if (effectiveExecutor === 'agy-cli' &&
          (target.executor !== 'agy-cli' || !target.browser_key || !target.target_key ||
           target.window_id !== null || target.cdp_page_id !== null)) {
        return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
      }
    } else {
      targets = targetContract.validateTargets(config, view, observationsByWorker).resources;
      target = targets.find(t => t.worker_id === candidate.worker_id) || null;
    }

    const admission = pool.canAdmit(effectiveConfig, leases, locks, request,
      { registeredWorkspaces: view.workspaceIds(), targets });
    if (!admission.ok) return admission;
    const resource = admission.resource;
    const identity = makeIdentity(request, resource, target);
    const epoch = Math.max(0, ...leases.filter(l => l.worker_id === resource.worker_id).map(l => l.lease_epoch)) + 1;
    const at = now().toISOString();
    const lease = {
      schema_version: 1, state: 'ACTIVE', lease_epoch: epoch,
      ...identity, workspace_write_owner: resource.worker_id,
      ...(isCrossExecutor ? { cross_executor: true, resource_executor: defaultExecutor } : {}),
      no_retry: true, acquired_at: at, updated_at: at
    };
    if (isCrossExecutor) {
      lease.target_binding_sha256 = targetBindingDigest(lease, defaultExecutor);
    }
    pool.validateLease(lease);
    const lock = {
      schema_version: 1, workspace_path: resource.workspace_path,
      workspace_key: admission.workspace_key, worker_id: resource.worker_id,
      task_token: request.task_token, lease_epoch: epoch,
      ...(target ? { browser_key: target.browser_key, target_key: target.target_key,
        window_id: target.window_id, cdp_page_id: target.cdp_page_id } : {}),
      owner: String(request.owner || 'pool-slot').slice(0, 160),
      acquired_at: at
    };
    writeAtomic(leasePath(root, resource.worker_id), lease);
    writeAtomic(workspaceLockPath(root, resource.workspace_path), lock);
    return { ok: true, code: 'POOL_SLOT_LEASED', lease, workspace_lock: lock, identity_sha256: identity.identity_sha256 };
  });
}

function verifyIdentity(root, request) {
  const lease = readLease(root, request?.worker_id);
  if (!lease) return { ok: false, code: 'POOL_LEASE_MISSING', no_retry: true };
  const expectedExecutor = lease.executor || 'cursor';
  if (request?.executor !== undefined && request.executor !== expectedExecutor)
    return { ok: false, code: 'POOL_LEASE_EXECUTOR_MISMATCH', no_retry: true };
  if (lease.task_token !== request.task_token || lease.task_id !== request.task_id ||
      pool.normalizeWorkspace(lease.workspace_path) !== pool.normalizeWorkspace(request.workspace_path))
    return { ok: false, code: 'POOL_LEASE_IDENTITY_MISMATCH', no_retry: true };
  if (lease.cross_executor === true || lease.target_binding_sha256 !== undefined) {
    if (lease.cross_executor !== true || typeof lease.target_binding_sha256 !== 'string' ||
        !pool.EXECUTORS.has(lease.executor) || !pool.EXECUTORS.has(lease.resource_executor) ||
        lease.executor === lease.resource_executor || !lease.browser_key || !lease.target_key) {
      return { ok: false, code: 'POOL_LEASE_TARGET_BINDING_MISMATCH', no_retry: true };
    }
    if (lease.executor === 'cursor' &&
        (!lease.window_id || !lease.cdp_page_id || !lease.cdp_host || !lease.cdp_port || !lease.profile_path)) {
      return { ok: false, code: 'POOL_LEASE_TARGET_BINDING_MISMATCH', no_retry: true };
    }
    if (lease.executor === 'agy-cli' &&
        (lease.window_id !== null || lease.cdp_page_id !== null ||
         lease.cdp_host !== null || lease.cdp_port !== null || lease.profile_path !== null)) {
      return { ok: false, code: 'POOL_LEASE_TARGET_BINDING_MISMATCH', no_retry: true };
    }
    if (targetBindingDigest(lease) !== lease.target_binding_sha256) {
      return { ok: false, code: 'POOL_LEASE_TARGET_BINDING_MISMATCH', no_retry: true };
    }
  }
  const observedFields = ['browser_key', 'target_key', 'window_id', 'cdp_page_id'];
  for (const field of observedFields) {
    if (request[field] !== undefined && lease[field] !== undefined && request[field] !== lease[field])
      return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
  }
  const expectedBase = {
    worker_id: lease.worker_id, project_id: lease.project_id,
    workspace_id: lease.workspace_id, workspace_path: lease.workspace_path,
    controller_id: lease.controller_id,
    ...(lease.executor ? { executor: lease.executor } : {}), browser_key: lease.browser_key || null,
    target_key: lease.target_key || null, slot_id: lease.slot_id || null,
    cdp_host: lease.cdp_host || null, cdp_port: lease.cdp_port || null,
    profile_path: lease.profile_path || null, window_id: lease.window_id || null,
    cdp_page_id: lease.cdp_page_id || null,
    task_id: lease.task_id, task_token: lease.task_token,
    run_id: lease.run_id, session_id: lease.session_id,
    conversation_id: request.conversation_id ?? lease.conversation_id,
    generation_id: request.generation_id ?? lease.generation_id,
    event_id: request.event_id ?? lease.event_id
  };
  const expected = pool.poolIdentityKey(expectedBase);
  if (expected !== lease.identity_sha256 && request.conversation_id === undefined &&
      request.generation_id === undefined && request.event_id === undefined)
    return { ok: false, code: 'POOL_LEASE_IDENTITY_MISMATCH', no_retry: true };
  return { ok: true, lease };
}

function renewSlotLease(root, request, { now = () => new Date() } = {}) {
  return withPoolTransaction(root, { operation: 'RENEW_SLOT_LEASE', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    if (!['RESERVED', 'ACTIVE'].includes(lease.state)) return { ok: false, code: 'POOL_LEASE_NOT_ACTIVE', no_retry: true };
    const next = { ...lease, ...(request.conversation_id ? { conversation_id: request.conversation_id } : {}),
      ...(request.generation_id ? { generation_id: request.generation_id } : {}),
      ...(request.event_id ? { event_id: request.event_id } : {}),
      updated_at: now().toISOString() };
    next.identity_sha256 = pool.poolIdentityKey(next);
    pool.validateLease(next);
    writeAtomic(leasePath(root, lease.worker_id), next);
    return { ok: true, code: 'POOL_LEASE_RENEWED', lease: next };
  });
}

function releaseSlotLease(root, request, { now = () => new Date(), verifyDirectAgent = null,
  stoppedDirectAgent = false } = {}) {
  if (stoppedDirectAgent && typeof verifyDirectAgent !== 'function')
    throw Error('STOPPED_DIRECT_AGENT_PROOF_REQUIRED');
  return withPoolTransaction(root, { operation: 'RELEASE_SLOT_LEASE', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    if (lease.state === 'UNKNOWN' && !(stoppedDirectAgent && verifyDirectAgent))
      return { ok: false, code: 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE', no_retry: true };
    const lock = readWorkspaceLock(root, lease.workspace_path);
    if (lock && (lock.worker_id !== lease.worker_id || lock.task_token !== lease.task_token))
      return { ok: false, code: 'WORKSPACE_WRITE_CONFLICT', no_retry: true };
    let receipt = null;
    if (verifyDirectAgent) {
      if (!(lease.state === 'ACTIVE' || (stoppedDirectAgent && lease.state === 'UNKNOWN')) ||
          lease.no_retry !== true || !lock || lock.lease_epoch !== lease.lease_epoch)
        return { ok: false, code: 'DIRECT_AGENT_LEASE_NOT_PROVEN', no_retry: true };
      const proof = verifyDirectAgent(lease, lock);
      if (!proof) return { ok: false, code: 'DIRECT_AGENT_TERMINAL_NOT_PROVEN', no_retry: true };
      const dir = path.join(poolDir(root), 'recovery-evidence');
      fs.mkdirSync(dir, { recursive: true });
      receipt = path.join(dir, lease.worker_id + '.' + crypto.randomUUID() + '.receipt.json');
      durableNew(receipt, { schema_version: 1, code: stoppedDirectAgent
        ? 'STOPPED_DIRECT_AGENT_SLOT_RELEASED_UNKNOWN_NO_RETRY' : 'REVIEWED_DIRECT_AGENT_SLOT_RELEASED',
        task_id: lease.task_id, task_token: lease.task_token, worker_id: lease.worker_id,
        lease_epoch: lease.lease_epoch, lease_sha256: sha(fs.readFileSync(leasePath(root, lease.worker_id))),
        lock_sha256: sha(fs.readFileSync(workspaceLockPath(root, lease.workspace_path))),
        proof, released_at: now().toISOString(), no_retry: true });
    }
    fs.unlinkSync(leasePath(root, lease.worker_id));
    if (lock) fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
    return { ok: true, code: receipt ? (stoppedDirectAgent
      ? 'STOPPED_DIRECT_AGENT_SLOT_RELEASED_UNKNOWN_NO_RETRY' : 'REVIEWED_DIRECT_AGENT_SLOT_RELEASED') : 'POOL_SLOT_RELEASED',
      worker_id: lease.worker_id, released_at: now().toISOString(), ...(receipt ? { receipt } : {}) };
  });
}

function markSlotUnknown(root, request, { reason_code = 'POOL_DELIVERY_UNKNOWN', now = () => new Date() } = {}) {
  return withPoolTransaction(root, { operation: 'MARK_SLOT_UNKNOWN', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    const lock = readWorkspaceLock(root, lease.workspace_path);
    if (!lock || lock.worker_id !== lease.worker_id || lock.task_token !== lease.task_token)
      return { ok: false, code: 'POOL_WORKSPACE_LOCK_MISSING_NO_UNKNOWN', no_retry: true };
    const next = { ...lease, state: 'UNKNOWN', no_retry: true,
      unknown_reason_code: String(reason_code).replace(/[^A-Z0-9_]/gi, '').slice(0, 64) || 'POOL_DELIVERY_UNKNOWN',
      unknown_at: now().toISOString(), updated_at: now().toISOString() };
    writeAtomic(leasePath(root, lease.worker_id), next);
    return { ok: true, code: 'POOL_SLOT_UNKNOWN_ISOLATED', lease: next, workspace_lock: lock, no_retry: true };
  });
}

function acquireWorkspaceWriteLock(root, request, { now = () => new Date() } = {}) {
  return withPoolTransaction(root, { operation: 'ACQUIRE_WORKSPACE_WRITE_LOCK', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    if (lease.state === 'UNKNOWN') return { ok: false, code: 'POOL_UNKNOWN_LEASE_NO_WRITE', no_retry: true };
    const locks = readWorkspaceLocks(root);
    pool.assertWorkspaceWritable(locks, { worker_id: lease.worker_id,
      task_token: lease.task_token, workspace_path: lease.workspace_path });
    const at = now().toISOString();
    const lock = readWorkspaceLock(root, lease.workspace_path) || {
      schema_version: 1, workspace_path: lease.workspace_path,
      workspace_key: workspaceKey(lease.workspace_path),
      worker_id: lease.worker_id, task_token: lease.task_token,
      lease_epoch: lease.lease_epoch, owner: String(request.owner || 'pool-slot').slice(0, 160), acquired_at: at
    };
    writeAtomic(workspaceLockPath(root, lease.workspace_path), lock);
    return { ok: true, code: 'WORKSPACE_WRITE_LOCK_HELD', workspace_lock: lock };
  });
}

function releaseWorkspaceWriteLock(root, request) {
  return withPoolTransaction(root, { operation: 'RELEASE_WORKSPACE_WRITE_LOCK', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    if (lease.state === 'UNKNOWN') return { ok: false, code: 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE', no_retry: true };
    const lock = readWorkspaceLock(root, lease.workspace_path);
    if (lock && (lock.worker_id !== lease.worker_id || lock.task_token !== lease.task_token))
      return { ok: false, code: 'WORKSPACE_WRITE_CONFLICT', no_retry: true };
    if (lock) fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
    return { ok: true, code: 'WORKSPACE_WRITE_LOCK_RELEASED' };
  });
}

function inspectPool(root) {
  const config = readConfig(root);
  const leases = readLeases(root);
  const workspaceLocks = readWorkspaceLocks(root);
  return {
    schema_version: 1, capacity: config.capacity,
    registered_resources: config.resources.length,
    active_leases: leases.filter(l => ['RESERVED', 'ACTIVE'].includes(l.state)).length,
    unknown_leases: leases.filter(l => l.state === 'UNKNOWN').length,
    workspace_locks: workspaceLocks.length,
    leases, workspace_locks: workspaceLocks,
    quiescence: quiescence.inspect(root).state
  };
}

function readBindingForTask(root, taskToken) {
  const lease = readLeases(root).find(l => l.task_token === taskToken);
  if (!lease) return null;
  const config = readConfig(root);
  const resource = config.resources.find(r => r.worker_id === lease.worker_id) || null;
  return { lease, resource, identity_sha256: lease.identity_sha256 };
}

function durableNew(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

// A stopped result and a released writer are separate facts. The pool owns
// this fence, under the same ledger/pool locks as admission and settlement.
function stoppedWriterSlot(root, request, { confirmation, expected, inspectOnly = false, workspaceScope } = {}) {
  const recovery = require('./stopped-writer-recovery.js');
  const evidence = require('./stopped-writer-evidence.js');
  if (!inspectOnly && confirmation !== 'USER_CONFIRMED_STOPPED_WRITER_NO_RETRY')
    throw Error('STOPPED_WRITER_CONFIRMATION_REQUIRED');
  function receiptFor(fence) {
    const dir = path.join(poolDir(root), 'recovery-evidence');
    fs.mkdirSync(dir, { recursive: true });
    const receipt = path.join(dir, fence.task_token + '.stopped-writer.receipt.json');
    const fenceSha = sha(fs.readFileSync(recovery.fencePath(root, fence.task_token)));
    const prior = readJsonMaybe(receipt);
    if (prior && (prior.fence_sha256 !== fenceSha || prior.code !== 'STOPPED_WRITER_SLOT_RELEASED_NO_RETRY'))
      throw Error('STOPPED_WRITER_RECEIPT_CONFLICT');
    if (!prior) durableNew(receipt, { schema_version: 1, code: 'STOPPED_WRITER_SLOT_RELEASED_NO_RETRY',
      task_id: fence.task_id, task_token: fence.task_token, worker_id: fence.lease.worker_id,
      lease_epoch: fence.lease.lease_epoch, fence_sha256: fenceSha, released_at: new Date().toISOString(),
      no_retry: true, task_records_changed: false });
    return receipt;
  }
  return quiescence.withAdmission(root, 'stopped-writer-settlement', () =>
    withPoolTransaction(root, { operation: 'SETTLE_STOPPED_WRITER', task_token: request?.task_token,
      worker_id: request?.worker_id }, () => {
      const token = request.task_token;
      const previous = recovery.readFence(root, token);
      const verified = verifyIdentity(root, request);
      if (!verified.ok) {
        if (!inspectOnly && previous && !readLease(root, request.worker_id) &&
            !readWorkspaceLock(root, request.workspace_path) && previous.lease.task_id === request.task_id &&
            previous.lease.worker_id === request.worker_id && previous.lease.workspace_path === request.workspace_path &&
            expected?.lease_sha256 === previous.expected.lease_sha256 &&
            expected?.lock_sha256 === previous.expected.lock_sha256 &&
            expected?.lease_epoch === previous.lease.lease_epoch)
          return { ok: true, code: 'STOPPED_WRITER_ALREADY_RELEASED_NO_RETRY', receipt: receiptFor(previous), no_retry: true };
        return verified;
      }
      const lease = verified.lease, lock = readWorkspaceLock(root, lease.workspace_path);
      const leaseBytes = fs.readFileSync(leasePath(root, lease.worker_id));
      const leaseSha = sha(leaseBytes);
      const lockSha = lock ? sha(fs.readFileSync(workspaceLockPath(root, lease.workspace_path))) : previous?.expected.lock_sha256;
      const cas = { lease_epoch: lease.lease_epoch, lease_sha256: leaseSha, lock_sha256: lockSha };
      if ((!lock && !previous) || (!inspectOnly && (!expected ||
          Object.keys(cas).some(k => expected[k] !== cas[k]))) ||
          (previous && (previous.expected.lease_sha256 !== leaseSha ||
            previous.expected.lock_sha256 !== lockSha || previous.lease.task_id !== lease.task_id)))
        return { ok: false, code: 'STOPPED_WRITER_CAS_MISMATCH', no_retry: true };
      const currentLock = lock || previous.lock;
      // Binding writers take these locks. Refuse a competing writer rather
      // than waiting while holding the canonical ledger lock.
      const files = [require('./cursor-wake-binding-store.js').activeBindingPath(root) + '.lock',
        require('./cursor-wake-binding-store.js').taskBindingPath(root, token) + '.lock'];
      const held = [];
      try {
        for (const file of files) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          held.push([file, fs.openSync(file, 'wx', 0o600)]);
        }
        const facts = evidence.inspectStoppedWriter(root, lease, currentLock, { workspaceScope });
        // Evaluate eligibility for a fence; no deletion occurs until the
        // complete immutable fence is published and independently reread.
        const decision = recovery.decideStoppedWriter({ ...facts, lease, lock: currentLock, fence_verified: false });
        if (!decision.eligible_for_fence) return { ok: false, code: decision.code, no_retry: true };
        if (previous && JSON.stringify(previous.sources) !== JSON.stringify(facts.sources))
          return { ok: false, code: 'STOPPED_WRITER_SOURCE_CHANGED', no_retry: true };
        if (inspectOnly) return { ok: true, code: 'STOPPED_WRITER_REVIEW_REQUIRED', expected: cas,
          evidence_kind: facts.evidence_kind, outcome: facts.outcome, sources: facts.sources, no_retry: true };
        evidence.preserveArtifacts(root, token, lease.workspace_path, facts.workspace_snapshot, workspaceScope);
        if (!previous) recovery.writeFence(root, token, { schema_version: 1,
          kind: 'STOPPED_WRITER_FENCE_NO_RETRY', task_id: lease.task_id, task_token: token,
          lease, lock: currentLock, expected: cas, sources: facts.sources,
          workspace_snapshot: facts.workspace_snapshot, evidence_kind: facts.evidence_kind,
          outcome: facts.outcome, provider_outcome: facts.provider_outcome, external_action: facts.external_action, no_retry: true,
            confirmation, authorization_scope: 'EXACT_STOPPED_WRITER_FENCE_AND_RELEASE',
          authorizes_new_release: false, fenced_at: new Date().toISOString() });
        const fence = recovery.readFence(root, token);
        if (!fence || fence.expected.lease_sha256 !== leaseSha || fence.expected.lock_sha256 !== lockSha ||
            JSON.stringify(fence.sources) !== JSON.stringify(facts.sources))
          throw Error('STOPPED_WRITER_FENCE_CHANGED_NO_RELEASE');
        if (!recovery.decideStoppedWriter({ ...facts, lease, lock: currentLock, fence_verified: true }).release)
          throw Error('STOPPED_WRITER_FENCE_NOT_PROVEN');
        const rechecked = evidence.inspectStoppedWriter(root, lease, currentLock, { workspaceScope });
        if (JSON.stringify(rechecked.sources) !== JSON.stringify(fence.sources) ||
            rechecked.writer_inventory?.complete !== true || rechecked.writer_inventory.matching_writers !== 0 ||
            rechecked.writer_inventory.ui_send_active !== false)
          throw Error('STOPPED_WRITER_CHANGED_AFTER_FENCE_NO_RELEASE');
        // The lock is removed first. A crash leaves the old lease blocking
        // admission; the same fenced CAS can finish without touching a new owner.
        if (lock) fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
        fs.unlinkSync(leasePath(root, lease.worker_id));
        const receipt = receiptFor(fence);
        return { ok: true, code: 'STOPPED_WRITER_SLOT_RELEASED_NO_RETRY', receipt, no_retry: true };
      } finally {
        for (const [file, fd] of held.reverse()) { try { fs.closeSync(fd); } finally { fs.unlinkSync(file); } }
      }
    }));
}

function resourceDigest(resource) {
  return crypto.createHash('sha256').update(JSON.stringify(resource)).digest('hex').toUpperCase();
}

function writeDynamicRegistry(root, reg) {
  writeAtomic(registry.dynamicRegistryPath(root), {
    schema_version: registry.DYNAMIC_SCHEMA_VERSION, kind: registry.DYNAMIC_KIND,
    revision: reg.revision, workspaces: reg.workspaces, resources: reg.resources
  });
}

function settleTaskSlot(root, request, { now = () => new Date(), archive = null } = {}) {
  return withPoolTransaction(root, { operation: 'SETTLE_TASK_SLOT', task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease;
    const at = now().toISOString();
    const bindingStore = require('./cursor-wake-binding-store.js');
    const current = bindingStore.readTaskBinding(root, lease.task_token);
    if (!current || current.task_token !== lease.task_token || current.task_id !== lease.task_id ||
        pool.normalizeWorkspace(current.expected_workspace) !== pool.normalizeWorkspace(lease.workspace_path))
      return { ok: false, code: 'TASK_BINDING_NOT_FOUND_NO_RELEASE', no_retry: true };
    const snapshotPath = bindingStore.taskBindingPath(root, lease.task_token);
    const snapshotSha = crypto.createHash('sha256').update(fs.readFileSync(snapshotPath)).digest('hex').toUpperCase();
    const disposition = String(archive?.disposition || 'TASK_SETTLED_SLOT_RELEASED')
      .replace(/[^A-Z0-9_]/g, '').slice(0, 64) || 'TASK_SETTLED_SLOT_RELEASED';
    if (lease.state === 'UNKNOWN') {
      return { ok: false, code: 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE', no_retry: true,
        task_token: lease.task_token, worker_id: lease.worker_id, snapshot_sha256: snapshotSha };
    }
    const lock = readWorkspaceLock(root, lease.workspace_path);
    if (lock && (lock.worker_id !== lease.worker_id || lock.task_token !== lease.task_token))
      return { ok: false, code: 'WORKSPACE_WRITE_CONFLICT', no_retry: true };
    const settled = { ...current, state: String(archive?.state || 'SETTLED'), no_retry: true,
      settlement_disposition: disposition, settled_at: at };
    const settledRecord = { schema_version: 1, scope_version: 1, record_kind: 'BINDING_SNAPSHOT',
      task_id: settled.task_id, task_token: settled.task_token, run_id: settled.run_id || null,
      workspace: settled.expected_workspace, phase: settled.phase,
      conversation_id: settled.conversation_id || null, generation_id: settled.generation_id || null,
      updated_at: at, binding: settled,
      settlement: { disposition, lease_epoch: lease.lease_epoch, worker_id: lease.worker_id,
        snapshot_sha256: snapshotSha, settled_at: at, no_retry: true } };
    writeAtomic(snapshotPath, settledRecord);
    const compat = (() => {
      try {
        const stat = fs.lstatSync(bindingStore.activeBindingPath(root));
        return stat.isFile() && stat.size <= 16 * 1024
          ? JSON.parse(fs.readFileSync(bindingStore.activeBindingPath(root), 'utf8')) : null;
      } catch { return null; }
    })();
    if (current.executor !== 'agy-cli' && compat?.task_token === lease.task_token) {
      writeAtomic(bindingStore.activeBindingPath(root), { ...settled, binding_scope_version: 1 });
    }
    fs.unlinkSync(leasePath(root, lease.worker_id));
    if (lock) fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
    return { ok: true, code: 'POOL_TASK_SETTLED_AND_SLOT_RELEASED', task_token: lease.task_token,
      worker_id: lease.worker_id, disposition, snapshot_sha256: snapshotSha, released_at: at };
  });
}

// An exact archived AGY registration refusal has no task state or wake claim.
// Preserve the archived evidence and recheck all source files before release.
function archivedAgyRegistrationLeaseEvidence(root, lease, binding, record, workspaceBaseline) {
  try {
    const proof = record?.stopped_agy_registration_evidence, snap = record?.source_snapshot;
    const token = lease.task_token;
    if (lease.state !== 'ACTIVE' || lease.no_retry !== true || binding.executor !== 'agy-cli' ||
        binding.phase !== 'PlanReady' || binding.build_armed_from_generation || record.observed_build ||
        proof?.kind !== 'STOPPED_AGY_REGISTRATION_LOCK_BUSY_UNKNOWN' || proof.no_retry !== true ||
        proof.delivery_outcome !== 'UNKNOWN' || snap?.phase !== 'PlanReady' ||
        snap.lifecycle?.task_state !== null || snap.lifecycle?.receipt_status !== null ||
        snap.lifecycle?.claim_count !== 0 || snap.lifecycle?.runtime_status !== 'CHILD_EXITED_WITHOUT_RECEIPT' ||
        snap.lifecycle?.runner_exit_code !== 1 || snap.lifecycle?.dispatch_intent_status !== 'SEND_INTENT_NO_AUTO_RETRY') return false;
    const files = {
      task: path.join(root, 'tasks', token + '.json'),
      dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
      runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
      worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log')
    };
    for (const [name, file] of Object.entries(files)) {
      const expected = snap.sources?.[name], stat = fs.lstatSync(file);
      if (!expected?.present || !stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024 ||
          stat.size !== expected.size_bytes || sha(fs.readFileSync(file)) !== expected.sha256) return false;
    }
    if (sha(fs.readFileSync(files.task)) !== proof.task_sha256 ||
        sha(fs.readFileSync(files.worker_log)) !== proof.worker_log_sha256 ||
        fs.existsSync(path.join(root, 'state', token + '.json')) ||
        fs.existsSync(path.join(root, 'dispatches', token + '.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.plan.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.agent.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.build.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-plans', token + '.plan.md')) ||
        fs.existsSync(path.join(root, 'state', 'agy-build-invocations', token + '.json')) ||
        fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json'))) return false;
    const dir = path.join(root, 'state', 'cursor-wake-event-claims');
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 ||
          readJsonMaybe(file)?.task_token === token) return false;
    }
    if (typeof workspaceBaseline !== 'function') return false;
    const base = workspaceBaseline(lease.workspace_path);
    return base.head === proof.baseline_head && base.dirty.length === 0;
  } catch { return false; }
}

// A reviewed AGY Plan may be armed but rejected before any Build invocation.
// Release only the exact archived, unchanged, stopped local lifecycle.
function archivedAgyUninvokedBuildEvidence(root, lease, binding, record, workspaceBaseline) {
  try {
    const snap = record?.source_snapshot, life = snap?.lifecycle, token = lease.task_token;
    if (lease.state !== 'ACTIVE' || lease.no_retry !== true || binding.executor !== 'agy-cli' ||
        binding.phase !== 'BuildComplete' || !binding.build_armed_at || record.observed_build ||
        record.authorization?.scope !== 'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING' ||
        snap?.phase !== 'BuildComplete' || life?.task_state !== 'CONTROLLER_READY' ||
        life.dispatch_intent_status !== 'SEND_INTENT_NO_AUTO_RETRY' ||
        life.runtime_status !== 'RECEIPT_CONFIRMED' || life.runner_exit_code !== 0 ||
        life.receipt_status !== 'SUBMITTED' || life.claim_count !== 0 ||
        !Array.isArray(life.claims) || life.claims.length !== 0) return false;
    const files = {
      task: path.join(root, 'tasks', token + '.json'),
      dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
      runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
      dispatch_receipt: path.join(root, 'dispatches', token + '.json'),
      worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log')
    };
    for (const [name, file] of Object.entries(files)) {
      const expected = snap.sources?.[name], stat = fs.lstatSync(file);
      if (!expected?.present || !stat.isFile() || stat.isSymbolicLink() ||
          stat.size > 8 * 1024 * 1024 || stat.size !== expected.size_bytes ||
          sha(fs.readFileSync(file)) !== expected.sha256) return false;
    }
    const state = readJsonMaybe(path.join(root, 'state', token + '.json'));
    const journal = readJsonMaybe(path.join(root, 'state', 'agy-cli', token + '.plan.json'), 8 * 1024 * 1024);
    const planFile = path.join(root, 'state', 'agy-plans', token + '.plan.md');
    if (state?.task_token !== token || state.state !== 'CONTROLLER_READY' ||
        (state.task_id !== undefined && state.task_id !== lease.task_id) ||
        journal?.task_id !== lease.task_id || journal.task_token !== token ||
        journal.status !== 'COMPLETED' || journal.model_verified !== true ||
        journal.observed_model !== binding.plan_expected_model ||
        journal.local_invocation_id !== binding.plan_local_invocation_id ||
        journal.conversation_id !== binding.conversation_id ||
        journal.post_plan_diff_empty !== true ||
        journal.plan_sha256 !== binding.plan_sha256 ||
        sha(fs.readFileSync(planFile)) !== binding.plan_sha256 ||
        sha(fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl'))) !== journal.events_sha256 ||
        fs.existsSync(path.join(root, 'state', 'agy-build-invocations', token + '.json')) ||
        fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.build.json')) ||
        fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl'))) return false;
    const dir = path.join(root, 'state', 'cursor-wake-event-claims');
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 ||
          readJsonMaybe(file)?.task_token === token) return false;
    }
    if (typeof workspaceBaseline !== 'function') return false;
    const base = workspaceBaseline(lease.workspace_path);
    return base.head === binding.derived_scope_base?.head && base.dirty.length === 0;
  } catch { return false; }
}

// An archived PlanReady task may still have its original ACTIVE lease. Only
// release it when the archived source snapshot still proves the same stopped
// Plan-only lifecycle. Never infer a failed or unsubmitted Build from ACTIVE.
function archivedPlanOnlyLeaseEvidence(root, lease, binding, record) {
  const snapshot = record?.source_snapshot;
  const lifecycle = snapshot?.lifecycle;
  if (lease.state !== 'ACTIVE' || lease.no_retry !== true ||
      binding.phase !== 'PlanReady' || binding.build_armed_from_generation ||
      record.authorization?.scope !== 'EXACT_TASK_FORCE_ARCHIVE_AND_RELEASE_BINDING' ||
      record.observed_build || snapshot?.phase !== 'PlanReady' ||
      lifecycle?.task_state !== 'CONTROLLER_READY' ||
      lifecycle.dispatch_intent_status !== 'SEND_INTENT_NO_AUTO_RETRY' ||
      lifecycle.runtime_status !== 'RECEIPT_CONFIRMED' || lifecycle.runner_exit_code !== 0 ||
      lifecycle.receipt_status !== 'SUBMITTED' || lifecycle.claim_count !== 1 ||
      lifecycle.claims?.length !== 1 || lifecycle.claims[0]?.phase !== 'PlanReady' ||
      !['WAKE_CONFIRMED','EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE'].includes(lifecycle.claims[0]?.status) ||
      lifecycle.claims[0]?.no_retry !== true)
    return false;
  const token = lease.task_token;
  if (fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json'))) return false;
  const files = {
    task: path.join(root, 'tasks', token + '.json'),
    dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
    runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
    dispatch_receipt: path.join(root, 'dispatches', token + '.json'),
    worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log')
  };
  try {
    for (const [name, file] of Object.entries(files)) {
      const expected = snapshot.sources?.[name];
      const stat = fs.lstatSync(file);
      if (!expected?.present || !stat.isFile() || stat.isSymbolicLink() ||
          stat.size > 8 * 1024 * 1024 || stat.size !== expected.size_bytes ||
          sha(fs.readFileSync(file)) !== expected.sha256) return false;
    }
    const state = readJsonMaybe(path.join(root, 'state', token + '.json'));
    if (state?.task_token !== token || state.state !== 'CONTROLLER_READY' ||
        (state.task_id !== undefined && state.task_id !== lease.task_id)) return false;
    const dir = path.join(root, 'state', 'cursor-wake-event-claims');
    const claims = [];
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return false;
      const claim = readJsonMaybe(file);
      if (claim?.task_token === token) claims.push(claim);
    }
    const claim = claims[0];
    const bound=claims.length === 1 && claim.task_id === lease.task_id &&
      pool.normalizeWorkspace(claim.workspace) === pool.normalizeWorkspace(lease.workspace_path) &&
      claim.phase === 'PlanReady' && claim.status === lifecycle.claims[0].status && claim.no_retry === true;
    if (!bound) return false;
    if (claim.status === 'WAKE_CONFIRMED') return true;
    // Re-prove the archive-only native Plan evidence. A failed wake is never
    // converted into a confirmed wake, and a changed proof cannot release a slot.
    const saved=record.reviewed_plan_terminal_evidence;
    if (saved?.wake_outcome !== 'NOT_SENT' || saved.disposition !== 'ARCHIVE_ONLY_UNKNOWN_NO_RETRY') return false;
    const m=readJsonMaybe(path.join(root,'dispatch-plans',token+'.json'));
    const e=readJsonMaybe(path.join(root,'envelopes',token+'.json'));
    if (m?.task_id !== lease.task_id || m.task_token !== token || e?.task_token !== token) return false;
    const live=require('./reviewed-plan-evidence.js').reviewedPlanForStoppedArchive({root,m,e,binding});
    return JSON.stringify(live) === JSON.stringify(saved);
  } catch { return false; }
}

// A reviewed same-conversation revision can leave two proven pre-send refusals.
// This permits archival release only. It never creates a successful wake claim.
function archivedReviewedRevisionNoSendEvidence(root, lease, binding, record, workspaceBaseline) {
  try {
    const token = lease.task_token, snapshot = record?.source_snapshot, life = snapshot?.lifecycle;
    if (lease.state !== 'ACTIVE' || lease.no_retry !== true || binding.phase !== 'PlanReady' ||
        binding.build_armed_from_generation || record.observed_build || snapshot?.phase !== 'PlanReady' ||
        life?.task_state !== 'CONTROLLER_READY' || life.dispatch_intent_status !== 'SEND_INTENT_NO_AUTO_RETRY' ||
        life.runtime_status !== 'RECEIPT_CONFIRMED' || life.runner_exit_code !== 0 ||
        life.receipt_status !== 'SUBMITTED' || life.claim_count !== 2 || life.claims?.length !== 2 ||
        typeof workspaceBaseline !== 'function') return false;
    const files = {
      task: path.join(root, 'tasks', token + '.json'),
      dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
      runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'),
      dispatch_receipt: path.join(root, 'dispatches', token + '.json'),
      worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log')
    };
    for (const [name, file] of Object.entries(files)) {
      const expected = snapshot.sources?.[name], stat = fs.lstatSync(file);
      if (!expected?.present || !stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024 ||
          stat.size !== expected.size_bytes || sha(fs.readFileSync(file)) !== expected.sha256) return false;
    }
    for (const name of ['cursor-build-invocations', 'agy-build-invocations'])
      if (fs.existsSync(path.join(root, 'state', name, token + '.json'))) return false;
    const manifest = readJsonMaybe(path.join(root, 'dispatch-plans', token + '.json'));
    if (manifest?.task_id !== lease.task_id || manifest.task_token !== token || manifest.mode !== 'Plan' ||
        manifest.executor !== 'cursor' || manifest.mutation !== 'READ_ONLY') return false;
    const proof = require('./reviewed-plan-evidence.js').reviewedPlan({ root, m: manifest,
      e: { workspace: lease.workspace_path }, binding, expectedModel: binding.plan_expected_model });
    const collection = readJsonMaybe(path.join(root, 'collections', token + '.json'));
    const original = collection?.revision_evidence?.original_generation_id;
    if (!proof.revision_marker || !original || original === proof.generation_id) return false;
    const dir = path.join(root, 'state', 'cursor-wake-event-claims'), claims = [];
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return false;
      const claim = readJsonMaybe(file);
      if (claim?.task_token === token) claims.push(claim);
    }
    const norm = x => pool.normalizeWorkspace(typeof x === 'string' ? x.replace(/^\/(?=[A-Za-z]:[\\/])/, '') : x);
    const matches = (c, generation) => c?.phase === 'PlanReady' && c.task_id === lease.task_id &&
      c.generation_id === generation && c.conversation_id === proof.conversation_id && c.model === binding.plan_expected_model &&
      c.no_retry === true && c.receiver_send_method == null && norm(c.workspace) === norm(lease.workspace_path) &&
      c.binding?.task_id === lease.task_id && c.binding.task_token === token && c.binding.plan_token === manifest.plan_token &&
      c.binding.codex_thread_id === binding.codex_thread_id && norm(c.binding.expected_workspace) === norm(lease.workspace_path) &&
      c.event?.hook_event_name === 'afterAgentResponse' && c.event.conversation_id === proof.conversation_id &&
      c.event.generation_id === generation && c.event.model === binding.plan_expected_model &&
      Array.isArray(c.event.workspace_roots) && c.event.workspace_roots.length === 1 && norm(c.event.workspace_roots[0]) === norm(lease.workspace_path);
    const first = claims.filter(c => matches(c, original) && c.status === 'EXPECTED_GENERATION_PLAN_BINDING_MISSING' &&
      c.receiver_status === c.status && c.receiver_exit_code === 3 && c.receiver_ok === false && c.receiver_send_attempted === false &&
      Array.isArray(c.receiver_stages) && c.receiver_stages.includes('transcript_success_verified') &&
      !c.receiver_stages.some(s => /draft_written|send_button_invoke|enter_sent|message_marker_readback_verified/.test(s)));
    const second = claims.filter(c => matches(c, proof.generation_id) && c.status === 'DRAFT_READBACK_MISMATCH_NO_SEND' &&
      c.receiver_status === c.status && c.receiver_exit_code === 4 && c.receiver_ok === false && c.receiver_send_attempted !== true &&
      Array.isArray(c.receiver_stages) && c.receiver_stages.at(-1) === 'draft_written' &&
      c.receiver_stages.includes('bound_generation_validated') && c.receiver_stages.includes('plan_binding_verified') &&
      !c.receiver_stages.some(s => /send_button_invoke|enter_sent|message_marker_readback_verified/.test(s)));
    if (claims.length !== 2 || first.length !== 1 || second.length !== 1 ||
        !Number.isFinite(Date.parse(first[0].completed_at)) || !Number.isFinite(Date.parse(second[0].claimed_at)) ||
        Date.parse(first[0].completed_at) >= Date.parse(second[0].claimed_at) ||
        !life.claims.every(c => c.phase === 'PlanReady' && c.no_retry === true && claims.some(x => x.status === c.status))) return false;
    const base = workspaceBaseline(lease.workspace_path);
    if (!/^[a-f0-9]{40}$/i.test(base.head || '') || !Array.isArray(base.dirty)) return false;
    if (!base.dirty.length) return true;
    // The registered project hook may have been installed after the read-only
    // Plan. Preserve it and accept no other workspace changes for this proof.
    const hookFile = path.join(lease.workspace_path, '.cursor', 'hooks.json');
    if (base.dirty.length !== 1 || base.dirty[0]?.path !== '.cursor/hooks.json' ||
        pool.normalizeWorkspace(binding.preflight?.hook_config) !== pool.normalizeWorkspace(hookFile) ||
        sha(fs.readFileSync(hookFile)) !== base.dirty[0].sha256) return false;
    const hook = readJsonMaybe(hookFile), adapter = path.join(registry.workspacePath('multiagent-loop'),
      'src', 'watchers', 'cursor-lifecycle-hook.js');
    const expected = 'node "' + adapter + '"';
    return ['afterAgentResponse', 'stop', 'sessionEnd'].every(event =>
      Array.isArray(hook?.hooks?.[event]) && hook.hooks[event].length === 1 &&
      String(hook.hooks[event][0]?.command || '').toLowerCase() === expected.toLowerCase());
  } catch { return false; }
}

// Reopen only the exact isolated lease whose public Plan was independently
// recovered and reviewed. This never retries the uncertain Plan or a Build.
function resumeReviewedAgyLease(root, request, { confirmation, verify, now = () => new Date() } = {}) {
  if (confirmation !== 'CONTROLLER_CONFIRMED' || typeof verify !== 'function')
    throw Error('REVIEWED_AGY_LEASE_CONFIRMATION_REQUIRED');
  return withPoolTransaction(root, { operation: 'RESUME_REVIEWED_AGY_LEASE',
    task_token: request?.task_token, worker_id: request?.worker_id }, () => {
    const checked = verifyIdentity(root, request);
    if (!checked.ok) return checked;
    const lease = checked.lease, lock = readWorkspaceLock(root, lease.workspace_path);
    if (lease.executor !== 'agy-cli' || lease.state !== 'UNKNOWN' || lease.no_retry !== true ||
        lease.unknown_reason_code !== 'AGY_RESPONSE_TOKEN_MISMATCH' || !lock ||
        lock.worker_id !== lease.worker_id || lock.task_token !== lease.task_token ||
        lock.lease_epoch !== lease.lease_epoch)
      return { ok: false, code: 'REVIEWED_AGY_LEASE_IDENTITY_MISMATCH', no_retry: true };
    const proof = verify(lease, lock);
    if (!proof || proof.occupancy?.matching_task_process_count !== 0 ||
        proof.occupancy?.shared_ui_lease_available !== true)
      return { ok: false, code: 'REVIEWED_AGY_LEASE_PROOF_REQUIRED', no_retry: true };
    const dir = path.join(poolDir(root), 'recovery-evidence');
    fs.mkdirSync(dir, { recursive: true });
    const receipt = path.join(dir, lease.worker_id + '.' + crypto.randomUUID() + '.reviewed-plan.json');
    durableNew(receipt, { schema_version: 1, code: 'REVIEWED_AGY_LEASE_RESUMED',
      at: now().toISOString(), prior_lease: lease, lock_sha256: sha(fs.readFileSync(workspaceLockPath(root, lease.workspace_path))),
      proof, no_retry: true });
    const next = { ...lease, state: 'ACTIVE', updated_at: now().toISOString() };
    pool.validateLease(next);
    writeAtomic(leasePath(root, lease.worker_id), next);
    return { ok: true, code: 'REVIEWED_AGY_LEASE_RESUMED', receipt, no_retry: true };
  });
}

// Release only a user-authorized, independently archived task. Keep
// the binding and its archive unchanged; never promote UNKNOWN to success.
function releaseArchivedTaskSlot(root, request, { confirmation, probe, workspaceBaseline, now = () => new Date() } = {}) {
  if (confirmation !== 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' || typeof probe !== 'function')
    throw Error('OPERATOR_ARCHIVE_CONFIRMATION_REQUIRED');
  return withPoolTransaction(root, { operation: 'RELEASE_ARCHIVED_TASK_SLOT', task_token: request?.task_token,
    worker_id: request?.worker_id }, () => {
    const verified = verifyIdentity(root, request);
    if (!verified.ok) return verified;
    const lease = verified.lease, store = require('./cursor-wake-binding-store.js');
    const binding = store.readTaskBinding(root, lease.task_token);
    const archiveFile = store.forceArchivePath(root, lease.task_token);
    const record = readJsonMaybe(archiveFile);
    const lock = readWorkspaceLock(root, lease.workspace_path);
    if (!['UNKNOWN', 'ACTIVE'].includes(lease.state) || lease.no_retry !== true || !binding ||
        binding.state !== 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' || binding.no_retry !== true ||
        binding.task_id !== lease.task_id || binding.task_token !== lease.task_token ||
        pool.normalizeWorkspace(binding.expected_workspace) !== pool.normalizeWorkspace(lease.workspace_path) ||
        record?.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' || record.task_id !== lease.task_id ||
        record.task_token !== lease.task_token || record.workspace !== binding.expected_workspace ||
        record.authorization?.source !== 'USER_DIRECT' || record.authorization?.confirmation !== confirmation ||
        record.delivery_outcome !== 'UNKNOWN' || record.no_retry !== true ||
        binding.operator_archive_sha256 !== store.bindingDigest(record) ||
        !lock || lock.task_token !== lease.task_token || lock.worker_id !== lease.worker_id ||
        lock.lease_epoch !== lease.lease_epoch)
      return { ok: false, code: 'ARCHIVED_TASK_SLOT_IDENTITY_MISMATCH', no_retry: true };
    let stoppedBuild = null;
    if (lease.state === 'ACTIVE' && !archivedPlanOnlyLeaseEvidence(root, lease, binding, record) &&
        !archivedReviewedRevisionNoSendEvidence(root, lease, binding, record, workspaceBaseline) &&
        !archivedAgyRegistrationLeaseEvidence(root, lease, binding, record, workspaceBaseline) &&
        !archivedAgyUninvokedBuildEvidence(root, lease, binding, record, workspaceBaseline)) {
      try { stoppedBuild = require('./stopped-cursor-build-evidence.js').proveStoppedCursorBuild(root, lease, binding, record); }
      catch { return { ok: false, code: 'ARCHIVED_ACTIVE_PLAN_ONLY_NOT_PROVEN', no_retry: true }; }
    }
    const occupancy = probe(root, lease.task_token);
    if (occupancy?.matching_task_process_count !== 0 || occupancy?.shared_ui_lease_available !== true)
      return { ok: false, code: 'ARCHIVED_TASK_SLOT_OCCUPANCY_UNPROVEN', no_retry: true };
    const dir = path.join(poolDir(root), 'recovery-evidence');
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID(), at = now().toISOString();
    const evidence = { lease_sha256: sha(fs.readFileSync(leasePath(root, lease.worker_id))),
      lock_sha256: sha(fs.readFileSync(workspaceLockPath(root, lease.workspace_path))),
      operator_archive_sha256: binding.operator_archive_sha256 };
    durableNew(path.join(dir, lease.worker_id + '.' + id + '.lease.json'), lease);
    durableNew(path.join(dir, lease.worker_id + '.' + id + '.lock.json'), lock);
    let stoppedBuildEvidence = null;
    if (stoppedBuild) {
      let current;
      try { current = require('./stopped-cursor-build-evidence.js').proveStoppedCursorBuild(root, lease, binding, record); }
      catch { return { ok: false, code: 'STOPPED_CURSOR_BUILD_CHANGED_NO_RELEASE', no_retry: true }; }
      if (JSON.stringify(current) !== JSON.stringify(stoppedBuild))
        return { ok: false, code: 'STOPPED_CURSOR_BUILD_CHANGED_NO_RELEASE', no_retry: true };
      const file = path.join(dir, lease.task_token + '.stopped-build.json');
      durableNew(file, current);
      stoppedBuildEvidence = { path: file, sha256: sha(fs.readFileSync(file)), kind: current.kind };
      durableNew(path.join(dir, lease.task_token + '.stopped-build-status.json'), {
        schema_version: 1, kind: current.kind, task_id: current.task_id, task_token: current.task_token,
        conversation_id: current.conversation_id, generation_id: current.generation_id, model: current.model,
        response_at: current.response_at, terminal_status: current.terminal_status,
        delivery_outcome: 'UNKNOWN', no_retry: true, review_required: true, evidence_sha256: stoppedBuildEvidence.sha256
      });
    }
    durableNew(path.join(dir, lease.worker_id + '.' + id + '.receipt.json'), {
      schema_version: 1, code: 'POOL_ARCHIVED_TASK_SLOT_RELEASED_NO_RETRY', at,
      task_token: lease.task_token, worker_id: lease.worker_id, lease_epoch: lease.lease_epoch,
      evidence, occupancy, ...(stoppedBuildEvidence ? { stopped_build_evidence: stoppedBuildEvidence } : {}), task_records_changed: false, no_retry: true });
    fs.unlinkSync(leasePath(root, lease.worker_id));
    fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
    return { ok: true, code: 'POOL_ARCHIVED_TASK_SLOT_RELEASED_NO_RETRY', task_token: lease.task_token,
      worker_id: lease.worker_id, lease_epoch: lease.lease_epoch, evidence, no_retry: true };
  });
}

function drainAndRecover(root, { maintenanceId, confirmation, archiveLease, now = () => new Date() } = {}) {
  if (confirmation !== 'POOL_DRAIN_RECOVERY_CONFIRMED') throw Error('POOL_DRAIN_CONFIRMATION_REQUIRED');
  return withPoolTransaction(root, { operation: 'DRAIN_AND_RECOVER' }, () => {
    const state = quiescence.readState(root);
    if (!state || state.state !== 'DRAINING') return { ok: false, code: 'POOL_RUNTIME_NOT_DRAINING', no_retry: true };
    if (state.maintenance_id !== maintenanceId) return { ok: false, code: 'POOL_MAINTENANCE_ID_MISMATCH', no_retry: true };
    const leases = readLeases(root), locks = readWorkspaceLocks(root);
    const report = { schema_version: 1, maintenance_id: maintenanceId,
      observed_at: now().toISOString(), active_leases: leases.length,
      workspace_locks: locks.length, quarantined: [], preserved: [], new_admissions: 0 };
    for (const lease of leases) {
      if (typeof archiveLease === 'function' && archiveLease(lease) === true && lease.state === 'UNKNOWN') {
        const lock = readWorkspaceLock(root, lease.workspace_path);
        const leaseBytes = fs.readFileSync(leasePath(root, lease.worker_id));
        const lockBytes = lock ? fs.readFileSync(workspaceLockPath(root, lease.workspace_path)) : Buffer.alloc(0);
        const evidence = { lease_sha256: sha(leaseBytes), lock_sha256: lock ? sha(lockBytes) : null };
  const dir = path.join(poolDir(root), 'recovery-evidence');
  fs.mkdirSync(dir, { recursive: true });
  const id = crypto.randomUUID();
        const leaseArchive = path.join(dir, lease.worker_id + '.' + id + '.lease.json');
        const lockArchive = path.join(dir, lease.worker_id + '.' + id + '.lock.json');
        const receipt = path.join(dir, lease.worker_id + '.' + id + '.receipt.json');
        durableNew(leaseArchive, lease);
        if (lock) durableNew(lockArchive, lock);
        durableNew(receipt, { schema_version: 1, code: 'POOL_UNKNOWN_LEASE_QUARANTINED_NO_RETRY',
          at: report.observed_at, maintenance_id: maintenanceId, evidence,
          task_records_changed: false, task_settled: false, no_retry: true });
        fs.unlinkSync(leasePath(root, lease.worker_id));
        if (lock) fs.unlinkSync(workspaceLockPath(root, lease.workspace_path));
        report.quarantined.push({ worker_id: lease.worker_id, task_token: lease.task_token, evidence });
      } else {
        report.preserved.push({ worker_id: lease.worker_id, task_token: lease.task_token, state: lease.state });
      }
    }
    return { ok: true, code: report.preserved.length ? 'POOL_DRAIN_PRESERVED_ACTIVE_LEASES' : 'POOL_DRAIN_RECOVERY_COMPLETE', ...report };
  });
}

// Guarded, explicit registration of one dynamic workspace + resource into
// the versioned sidecar. Never writes config.json, leases, workspace locks or
// the static manifest. Serialized under the ledger lock + pool lock; revision
// compare-and-swap; fails closed on any validation problem.
const DYNAMIC_CONFIRMATION = 'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED';
function registerDynamicWorkspace(root, request, { confirmation, expectedRevision, now = () => new Date() } = {}) {
  if (confirmation !== DYNAMIC_CONFIRMATION) throw Error('DYNAMIC_REGISTRATION_CONFIRMATION_REQUIRED');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw Error('DYNAMIC_REGISTRY_EXPECTED_REVISION_REQUIRED');
  const input = request && typeof request === 'object' ? request : {};
  const given = input.resource && typeof input.resource === 'object' ? input.resource : {};
  return withPoolTransaction(root, { operation: 'REGISTER_DYNAMIC_WORKSPACE', worker_id: given.worker_id }, () => {
    const reject = (code, extra = {}) => ({ ok: false, code, no_retry: true, ...extra });
    const state = quiescence.readState(root);
    if (state && state.state !== 'OPEN') return reject('RUNTIME_QUIESCING_NO_REGISTER');
    const reg = registry.readDynamicRegistry(root);
    if (reg.issues.length) return reject('DYNAMIC_REGISTRY_UNHEALTHY', { issues: reg.issues });

    const hasInputCaps = input.capabilities !== undefined;
    const hasResourceCaps = given.capabilities !== undefined;
    const validateCaps = (caps) => {
      try {
        return pool.validateCapabilities(caps);
      } catch {
        return null;
      }
    };
    const capKey = (caps) => {
      const valid = validateCaps(caps);
      return valid ? JSON.stringify([...valid.executors].sort()) : null;
    };
    const sameCapabilities = (a, b) => {
      if (a === undefined && b === undefined) return true;
      if (a === undefined || b === undefined) return false;
      const ka = capKey(a);
      const kb = capKey(b);
      return ka !== null && kb !== null && ka === kb;
    };

    const executor = input.executor ?? 'agy-cli';
    if (!['agy-cli', 'cursor'].includes(executor))
      return reject('DYNAMIC_WORKSPACE_EXECUTOR_INVALID');
    if (given.executor !== undefined && given.executor !== executor)
      return reject('DYNAMIC_RESOURCE_EXECUTOR_INVALID');
    if (executor === 'cursor' && (typeof given.window_id !== 'string' || !/^[1-9][0-9]{1,18}$/.test(given.window_id) ||
        typeof given.cdp_page_id !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(given.cdp_page_id) ||
        given.cdp_port !== 41383)) return reject('DYNAMIC_CURSOR_TARGET_REQUIRED');

    let capabilities;
    if (hasInputCaps || hasResourceCaps) {
      const inputCaps = hasInputCaps ? validateCaps(input.capabilities) : undefined;
      if (hasInputCaps && !inputCaps) return reject('DYNAMIC_WORKSPACE_CAPABILITIES_INVALID');
      const resourceCaps = hasResourceCaps ? validateCaps(given.capabilities) : undefined;
      if (hasResourceCaps && !resourceCaps) return reject('DYNAMIC_WORKSPACE_CAPABILITIES_INVALID');
      if (hasInputCaps && hasResourceCaps && capKey(inputCaps) !== capKey(resourceCaps))
        return reject('DYNAMIC_WORKSPACE_CAPABILITIES_MISMATCH');
      const chosen = hasInputCaps ? inputCaps : resourceCaps;
      if (!chosen.executors.includes(executor) || (executor === 'cursor' && chosen.executors.length !== 1))
        return reject('DYNAMIC_WORKSPACE_CAPABILITIES_INVALID');
      capabilities = { executors: [...chosen.executors] };
    }

    const resource = { executor, status: 'REGISTERED',
      workspace_id: input.id, workspace_path: input.path };
    for (const field of DYNAMIC_CONTROLLER_FIELDS) if (given[field] !== undefined) resource[field] = given[field];
    if (executor === 'cursor') for (const field of ['window_id', 'cdp_page_id', 'cdp_port']) resource[field] = given[field];
    if (capabilities !== undefined) resource.capabilities = { executors: [...capabilities.executors] };
    const sameResource = (a, b) => Object.keys({ ...a, ...b }).every(k =>
      k === 'capabilities' ? sameCapabilities(a[k], b[k]) : (a[k] ?? null) === (b[k] ?? null));
    const has = (map, id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(map, id);

    // Identical re-registration is an idempotent no-op (retry-safe, no write).
    const existing = has(reg.workspaces, input.id) ? reg.workspaces[input.id] : null;
    if (existing && typeof input.path === 'string' &&
        registry.normWin(existing.path) === registry.normWin(input.path)) {
      const prior = reg.resources.find(r => r && r.workspace_id === input.id);
      if (prior && sameCapabilities(existing.capabilities, capabilities) && sameResource(prior, resource))
        return { ok: true, code: 'DYNAMIC_WORKSPACE_ALREADY_REGISTERED', no_op: true, revision: reg.revision };
    }
    if (reg.revision !== expectedRevision)
      return reject('DYNAMIC_REGISTRY_REVISION_CONFLICT', { current_revision: reg.revision });
    if (existing) return reject('DYNAMIC_WORKSPACE_ID_DUPLICATE');

    const entry = { path: input.path, kind: 'workspace', executor,
      purpose: typeof input.purpose === 'string' ? input.purpose.slice(0, 160) : null,
      registered_at: now().toISOString(),
      registered_by: String(input.registered_by || 'operator').slice(0, 80) };
    if (capabilities !== undefined) entry.capabilities = { executors: [...capabilities.executors] };
    const taken = new Set();
    for (const id of Object.keys(reg.workspaces)) {
      taken.add(registry.normWin(reg.workspaces[id].path));
      try { taken.add(registry.normWin(fs.realpathSync.native(reg.workspaces[id].path))); } catch {}
    }
    const entryIssues = registry.validateDynamicWorkspace(input.id, entry, { taken });
    if (entryIssues.length) return reject(entryIssues[0]);

    const workspaces = Object.assign(Object.create(null), reg.workspaces);
    const beforeEntries = Object.fromEntries(Object.entries(reg.workspaces).map(
      ([id, entry]) => [id, { ...entry, kind: entry.kind, path: entry.path, executor: entry.executor }]));
    for (const [id, entry] of Object.entries(reg.workspaces)) {
      if (entry && entry.workspace_state === 'RETIRED') {
        const restored = { ...entry };
        delete restored.workspace_state;
        delete restored.retired_at;
        delete restored.retired_by;
        delete restored.retirement_reason;
        workspaces[id] = restored;
      }
    }
    workspaces[input.id] = entry;
    const resources = [...reg.resources, resource];
    const candidate = { present: true, revision: reg.revision, workspaces,
      resources, issues: [] };
    const merged = mergeDynamicResources(readLegacyConfig(root), candidate);
    if (!merged.resources.includes(resource)) {
      const why = merged.dynamic_issues[merged.dynamic_issues.length - 1] || 'DYNAMIC_RESOURCE_REJECTED';
      return reject('DYNAMIC_REGISTRATION_REJECTED', { issues: [why] });
    }

    const wid = resource.worker_id.toLowerCase();
    const wanted = pool.normalizeWorkspace(resource.workspace_path);
    const busy = record => String(record.worker_id).toLowerCase() === wid ||
      pool.normalizeWorkspace(record.workspace_path) === wanted;
    if (readLeases(root).some(busy) || readWorkspaceLocks(root).some(busy))
      return reject('DYNAMIC_REGISTRATION_ACTIVE_LEASE');

    const revision = reg.revision + 1;
    const nextWorkspaces = Object.assign(Object.create(null), reg.retired, {
      ...workspaces,
      [input.id]: entry
    });
    writeDynamicRegistry(root, {
      revision, workspaces: nextWorkspaces,
      resources
    });
    return { ok: true, code: 'DYNAMIC_WORKSPACE_REGISTERED', revision, workspace_id: input.id,
      worker_id: resource.worker_id };
  });
}

const DYNAMIC_RETIRE_CONFIRMATION = 'DYNAMIC_WORKSPACE_RETIRE_AUTHORIZED';

// Guarded, auditable retirement of a proven-idle dynamic AGY workspace/resource.
// Never writes config.json, leases or workspace locks; revision CAS + pool
// transaction serialize the change with all canonical ledger mutations.
function retireDynamicWorkspace(root, request, { confirmation, expectedRevision, expectedResourceSha256,
  reason = 'OPERATOR_IDLE_RESOURCE_RETIREMENT', now = () => new Date() } = {}) {
  if (confirmation !== DYNAMIC_RETIRE_CONFIRMATION) throw Error('DYNAMIC_RETIRE_CONFIRMATION_REQUIRED');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw Error('DYNAMIC_RETIRE_EXPECTED_REVISION_REQUIRED');
  if (!/^[A-Z0-9_]{4,120}$/.test(reason)) throw Error('DYNAMIC_RETIRE_REASON_INVALID');
  const input = request && typeof request === 'object' ? request : {};
  return withPoolTransaction(root, { operation: 'RETIRE_DYNAMIC_WORKSPACE',
    worker_id: input.worker_id }, () => {
    const reject = (code, extra = {}) => ({ ok: false, code, no_retry: true, ...extra });
    const state = quiescence.readState(root);
    if (state && state.state !== 'OPEN') return reject('RUNTIME_QUIESCING_NO_RETIRE');
    const reg = registry.readDynamicRegistry(root);
    if (reg.issues.length) return reject('DYNAMIC_REGISTRY_UNHEALTHY', { issues: reg.issues });
    const evidence = pool.validateRetirementEvidence({
      registryRecord: { ...reg, revision: reg.revision, workspaces: reg.workspaces,
        resources: reg.resources },
      config: readLegacyConfig(root),
      leases: readLeases(root),
      workspaceLocks: readWorkspaceLocks(root),
      request: { ...input, expectedRevision, expectedResourceSha256 }
    });
    if (!evidence.ok) return evidence;
    const current = reg.workspaces[evidence.workspace_id];
    const at = now().toISOString();
    const beforeBytes = fs.readFileSync(registry.dynamicRegistryPath(root));
    // readDynamicRegistry splits active and retired into separate maps; persist both
    // so earlier retired entries and their identities survive subsequent writes.
    const workspaces = { ...reg.retired, ...reg.workspaces, [evidence.workspace_id]: {
      ...current,
      workspace_state: 'RETIRED',
      retired_at: at,
      retired_by: String(input.retired_by || 'operator').slice(0, 80),
      retirement_reason: reason
    } };
    const resources = reg.resources.filter(r => !(r && r.workspace_id === evidence.workspace_id &&
      r.worker_id === evidence.worker_id));
    const revision = reg.revision + 1;
    writeDynamicRegistry(root, { revision, workspaces, resources });
    const afterBytes = fs.readFileSync(registry.dynamicRegistryPath(root));
    const dir = path.join(poolDir(root), 'transition-evidence');
    fs.mkdirSync(dir, { recursive: true });
    const receipt = path.join(dir, evidence.worker_id + '.' + crypto.randomUUID() + '.retire.json');
    durableNew(receipt, {
      schema_version: 1, code: 'DYNAMIC_IDLE_WORKSPACE_RETIRED',
      action: 'RETIRE_IDLE', at, revision, next_revision: revision,
      before_sha256: sha(beforeBytes), after_sha256: sha(afterBytes),
      workspace_id: evidence.workspace_id, worker_id: evidence.worker_id,
      workspace_key: evidence.workspace_key,
      expected_resource_sha256: evidence.expected_resource_sha256,
      reason, retired_by: String(input.retired_by || 'operator').slice(0, 80),
      lease_count_matching: 0, workspace_lock_count_matching: 0,
      config_path: configPath(root), config_sha256: sha(fs.readFileSync(configPath(root))),
      task_records_changed: false, no_retry: true
    });
    return { ok: true, code: 'DYNAMIC_IDLE_WORKSPACE_RETIRED', revision, receipt,
      workspace_id: evidence.workspace_id, worker_id: evidence.worker_id, no_retry: true };
  });
}

module.exports = {
  poolDir, configPath, poolLockPath, leasePath, workspaceLockPath, workspaceKey,
  readConfig, readLegacyConfig, writeConfig, registerDynamicWorkspace, retireDynamicWorkspace,
  readLeases, readLease, readWorkspaceLocks, readWorkspaceLock,
  withPoolLock, withPoolTransaction, acquireSlotLease, verifyIdentity, renewSlotLease,
  releaseSlotLease, settleTaskSlot, stoppedWriterSlot, markSlotUnknown, acquireWorkspaceWriteLock, releaseWorkspaceWriteLock,
  inspectPool, readBindingForTask, drainAndRecover, releaseArchivedTaskSlot, archivedAgyRegistrationLeaseEvidence,
  archivedAgyUninvokedBuildEvidence, archivedReviewedRevisionNoSendEvidence, resumeReviewedAgyLease
};
