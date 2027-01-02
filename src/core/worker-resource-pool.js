'use strict';

/**
 * worker-resource-pool.js
 * ---------------------------------------------------------------------------
 * Pure contract for a bounded, configurable Worker resource pool.
 *
 * No I/O side effects: callers supply records and resolved registry paths.
 * Identity, capacity, admission and same-workspace write conflict rules live
 * here so that both the store and its tests validate the same invariants.
 *
 * Default capacity is 1, which preserves historical single-slot behavior.
 * Capacity and registered resources are data-driven (DATA_ROOT/state/worker-pool/config.json),
 * never hardcoded to two projects or two slots.
 */
const crypto = require('node:crypto');

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;
const TOKEN = /^[A-Z0-9_]{12,110}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLOT_STATES = new Set(['FREE', 'RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING']);
const RESOURCE_STATUSES = new Set(['REGISTERED', 'BUSY', 'OFFLINE', 'UNKNOWN', 'DRAINING']);
const EXECUTORS = new Set(['cursor', 'agy-cli']);
const UUID_FIELDS = ['task_id', 'run_id', 'session_id', 'conversation_id', 'generation_id', 'event_id', 'controller_id', 'source_controller_id', 'target_controller_id'];

const fail = code => { throw Error(code); };
const check = (ok, code) => { if (!ok) fail(code); };
const bounded = (value, max = 160) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function normalizeWorkspace(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let normalized = value.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\');
  try { return pathNormalize(normalized).replace(/[\\/]+$/, '').toLowerCase(); }
  catch { return null; }
}
function pathNormalize(value) {
  // Mirror Node's path.win32.resolve without importing path semantics that
  // differ across hosts when the manifest names Windows drive paths.
  const replaced = String(value).replace(/\//g, '\\');
  const parts = replaced.split('\\');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') { stack.pop(); continue; }
    stack.push(part);
  }
  return stack.join('\\');
}

function resourceKey(resource) {
  const key = [
    resource.worker_id, resource.project_id, resource.workspace_id,
    resource.controller_id, resource.session_scope || ''
  ].join('|');
  return crypto.createHash('sha256').update(key).digest('hex').toUpperCase();
}

function validateCapabilities(capabilities) {
  if (capabilities === undefined) return undefined;
  check(capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities), 'POOL_CAPABILITIES_INVALID');
  const keys = Object.keys(capabilities);
  check(keys.length === 1 && keys[0] === 'executors', 'POOL_CAPABILITIES_INVALID');
  const executors = capabilities.executors;
  check(Array.isArray(executors) && executors.length > 0 && executors.length <= EXECUTORS.size, 'POOL_CAPABILITIES_INVALID');
  const seen = new Set();
  for (const executor of executors) {
    check(EXECUTORS.has(executor) && !seen.has(executor), 'POOL_CAPABILITIES_INVALID');
    seen.add(executor);
  }
  return capabilities;
}

function supportedExecutors(resource) {
  if (resource?.capabilities?.executors) return [...resource.capabilities.executors];
  return [resource?.executor || 'cursor'];
}

function supportsExecutor(resource, executor) {
  return EXECUTORS.has(executor) && supportedExecutors(resource).includes(executor);
}

function resolveRunExecutor(resource, requestedExecutor) {
  if (requestedExecutor === undefined) return { ok: true, executor: resource?.executor };
  if (!EXECUTORS.has(requestedExecutor)) return { ok: false, code: 'POOL_EXECUTOR_INVALID', no_retry: true };
  if (!supportsExecutor(resource, requestedExecutor)) return { ok: false, code: 'POOL_EXECUTOR_MISMATCH', no_retry: true };
  return { ok: true, executor: requestedExecutor };
}

function validateResource(resource, { registeredWorkspaces = [] } = {}) {
  check(resource && typeof resource === 'object' && !Array.isArray(resource), 'POOL_RESOURCE_INVALID');
  check(ID.test(resource.worker_id || ''), 'POOL_WORKER_ID_INVALID');
  check(ID.test(resource.project_id || ''), 'POOL_PROJECT_ID_INVALID');
  check(ID.test(resource.workspace_id || ''), 'POOL_WORKSPACE_ID_INVALID');
  check(bounded(resource.controller_id, 120), 'POOL_CONTROLLER_ID_INVALID');
  if (resource.source_controller_id !== undefined)
    check(bounded(resource.source_controller_id, 120), 'POOL_SOURCE_CONTROLLER_INVALID');
  if (resource.target_controller_id !== undefined)
    check(bounded(resource.target_controller_id, 120), 'POOL_TARGET_CONTROLLER_INVALID');
  if (resource.session_scope !== undefined)
    check(bounded(resource.session_scope, 120), 'POOL_SESSION_SCOPE_INVALID');
  if (resource.executor !== undefined)
    check(EXECUTORS.has(resource.executor), 'POOL_EXECUTOR_INVALID');
  if (resource.capabilities !== undefined)
    validateCapabilities(resource.capabilities);
  check(RESOURCE_STATUSES.has(resource.status || 'REGISTERED'), 'POOL_RESOURCE_STATUS_INVALID');
  if (Array.isArray(registeredWorkspaces) && registeredWorkspaces.length)
    check(registeredWorkspaces.includes(resource.workspace_id), 'POOL_WORKSPACE_NOT_REGISTERED');
  return resource;
}

function validateConfig(config, { registeredWorkspaces = [] } = {}) {
  check(config && typeof config === 'object' && !Array.isArray(config), 'POOL_CONFIG_INVALID');
  check(config.schema_version === 1, 'POOL_CONFIG_SCHEMA_INVALID');
  const capacity = config.capacity === undefined ? 1 : config.capacity;
  check(Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= 32, 'POOL_CAPACITY_INVALID');
  check(Array.isArray(config.resources), 'POOL_RESOURCES_INVALID');
  check(config.resources.length <= capacity, 'POOL_RESOURCES_EXCEED_CAPACITY');
  const seenWorkers = new Set();
  const seenWorkspaces = new Set();
  for (const resource of config.resources) {
    validateResource(resource, { registeredWorkspaces });
    const key = resource.worker_id.toLowerCase();
    check(!seenWorkers.has(key), 'POOL_WORKER_ID_DUPLICATE');
    seenWorkers.add(key);
    const workspace = normalizeWorkspace(resource.workspace_path);
    check(workspace !== null, 'POOL_WORKSPACE_PATH_REQUIRED');
    check(!seenWorkspaces.has(workspace), 'POOL_SHARED_WORKSPACE_RESOURCE_DUPLICATE');
    seenWorkspaces.add(workspace);
  }
  return { ...config, capacity };
}

function capacityFor(config) {
  return validateConfig(config).capacity;
}

function validateLease(lease) {
  check(lease && typeof lease === 'object' && !Array.isArray(lease), 'POOL_LEASE_INVALID');
  check(lease.schema_version === 1, 'POOL_LEASE_SCHEMA_INVALID');
  check(ID.test(lease.worker_id || ''), 'POOL_LEASE_WORKER_INVALID');
  check(ID.test(lease.project_id || ''), 'POOL_LEASE_PROJECT_INVALID');
  check(ID.test(lease.workspace_id || ''), 'POOL_LEASE_WORKSPACE_INVALID');
  check(TOKEN.test(lease.task_token || ''), 'POOL_LEASE_TOKEN_INVALID');
  check(bounded(lease.task_id, 110), 'POOL_LEASE_TASK_ID_INVALID');
  check(bounded(lease.controller_id, 120), 'POOL_LEASE_CONTROLLER_INVALID');
  if (lease.browser_key !== undefined) check(bounded(lease.browser_key, 160), 'POOL_LEASE_BROWSER_KEY_INVALID');
  if (lease.target_key !== undefined) check(bounded(lease.target_key, 160), 'POOL_LEASE_TARGET_KEY_INVALID');
  if (lease.window_id !== undefined && lease.window_id !== null) check(bounded(lease.window_id, 80), 'POOL_LEASE_WINDOW_INVALID');
  if (lease.cdp_page_id !== undefined && lease.cdp_page_id !== null) check(bounded(lease.cdp_page_id, 120), 'POOL_LEASE_PAGE_INVALID');
  if (lease.executor !== undefined) check(EXECUTORS.has(lease.executor), 'POOL_LEASE_EXECUTOR_INVALID');
  if (lease.local_invocation_id !== undefined && lease.local_invocation_id !== null)
    check(bounded(lease.local_invocation_id, 120), 'POOL_LEASE_LOCAL_INVOCATION_ID_INVALID');
  check(lease.state !== undefined, 'POOL_LEASE_STATE_INVALID');
  check(SLOT_STATES.has(lease.state), 'POOL_LEASE_STATE_INVALID');
  check(Number.isSafeInteger(lease.lease_epoch) && lease.lease_epoch >= 1, 'POOL_LEASE_EPOCH_INVALID');
  check(normalizeWorkspace(lease.workspace_path) !== null, 'POOL_LEASE_WORKSPACE_PATH_INVALID');
  for (const field of UUID_FIELDS) {
    if (lease[field] !== undefined && lease[field] !== null)
      check(UUID.test(lease[field]) || bounded(lease[field], 120), 'POOL_LEASE_' + field.toUpperCase() + '_INVALID');
  }
  if (lease.state === 'UNKNOWN') check(lease.no_retry === true, 'POOL_UNKNOWN_LEASE_REQUIRES_NO_RETRY');
  return lease;
}

function validateWorkspaceLock(lock) {
  check(lock && typeof lock === 'object' && !Array.isArray(lock), 'POOL_WORKSPACE_LOCK_INVALID');
  check(lock.schema_version === 1, 'POOL_WORKSPACE_LOCK_SCHEMA_INVALID');
  check(ID.test(lock.worker_id || ''), 'POOL_WORKSPACE_LOCK_WORKER_INVALID');
  check(TOKEN.test(lock.task_token || ''), 'POOL_WORKSPACE_LOCK_TOKEN_INVALID');
  check(normalizeWorkspace(lock.workspace_path) !== null, 'POOL_WORKSPACE_LOCK_PATH_INVALID');
  check(Number.isSafeInteger(lock.lease_epoch) && lock.lease_epoch >= 1, 'POOL_WORKSPACE_LOCK_EPOCH_INVALID');
  check(bounded(lock.owner, 160), 'POOL_WORKSPACE_LOCK_OWNER_INVALID');
  if (lock.browser_key !== undefined) check(bounded(lock.browser_key, 160), 'POOL_WORKSPACE_LOCK_BROWSER_INVALID');
  if (lock.target_key !== undefined) check(bounded(lock.target_key, 160), 'POOL_WORKSPACE_LOCK_TARGET_INVALID');
  if (lock.window_id !== undefined && lock.window_id !== null) check(bounded(lock.window_id, 80), 'POOL_WORKSPACE_LOCK_WINDOW_INVALID');
  if (lock.cdp_page_id !== undefined && lock.cdp_page_id !== null) check(bounded(lock.cdp_page_id, 120), 'POOL_WORKSPACE_LOCK_PAGE_INVALID');
  return lock;
}

function poolIdentityKey(identity, resource) {
  check(identity && typeof identity === 'object', 'POOL_IDENTITY_REQUIRED');
  check(TOKEN.test(identity.task_token || ''), 'POOL_IDENTITY_TOKEN_INVALID');
  check(bounded(identity.task_id, 110), 'POOL_IDENTITY_TASK_ID_INVALID');
  check(ID.test(identity.worker_id || ''), 'POOL_IDENTITY_WORKER_INVALID');
  const workspace = normalizeWorkspace(identity.workspace_path);
  check(workspace !== null, 'POOL_IDENTITY_WORKSPACE_INVALID');
  if (resource) {
    check(resource.worker_id === identity.worker_id, 'POOL_IDENTITY_WORKER_MISMATCH');
    check(normalizeWorkspace(resource.workspace_path) === workspace, 'POOL_IDENTITY_WORKSPACE_MISMATCH');
    if (resource.project_id !== undefined)
      check(resource.project_id === identity.project_id, 'POOL_IDENTITY_PROJECT_MISMATCH');
    if (resource.controller_id !== undefined)
      check(resource.controller_id === identity.controller_id, 'POOL_IDENTITY_CONTROLLER_MISMATCH');
  }
  const parts = [
    identity.worker_id, identity.task_id, identity.task_token,
    identity.project_id || '', identity.workspace_id || '', workspace,
    identity.controller_id || '', identity.run_id || '', identity.session_id || '',
    identity.conversation_id || '', identity.generation_id || '', identity.event_id || ''
  ];
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').toUpperCase();
}

// Resolve only an exact worker and/or workspace. A controller may own multiple slots.
function resolveResourceCandidate(config, request) {
  const reject = code => ({ ok: false, code, no_retry: true });
  const worker = request?.worker_id;
  const paths = [request?.workspace_path, request?.workspace].filter(v => v !== undefined);
  if (worker === undefined && !paths.length) return reject('POOL_RESOURCE_SELECTOR_REQUIRED');
  if ((worker !== undefined && !ID.test(worker || '')) || paths.some(p => normalizeWorkspace(p) === null))
    return reject('POOL_WORKSPACE_NOT_REGISTERED');
  const normalized = paths.map(normalizeWorkspace);
  if (new Set(normalized).size > 1) return reject('POOL_WORKSPACE_NOT_REGISTERED');
  const matches = config.resources.filter(r => (worker === undefined || r.worker_id === worker) &&
    (!normalized.length || normalizeWorkspace(r.workspace_path) === normalized[0]));
  if (!matches.length) return reject('POOL_WORKSPACE_NOT_REGISTERED');
  if (matches.length !== 1) return reject('POOL_TARGET_AMBIGUOUS');
  const resource = matches[0];
  if ((request?.controller_id !== undefined && request.controller_id !== resource.controller_id) ||
      (request?.project_id !== undefined && request.project_id !== resource.project_id))
    return reject('POOL_RESOURCE_OWNER_MISMATCH');
  return { ok: true, resource };
}

function canAdmit(config, leases, workspaceLocks, request, { registeredWorkspaces = [], targets = null } = {}) {
  const validated = validateConfig(config, { registeredWorkspaces });
  const selection = resolveResourceCandidate(validated, request);
  if (!selection.ok) return selection;
  const candidate = selection.resource;
  const resolvedExecutor = resolveRunExecutor(candidate, request?.executor);
  if (!resolvedExecutor.ok) return resolvedExecutor;
  const selectedExecutor = request?.executor !== undefined ? request.executor : (candidate.executor || 'cursor');
  const isCrossExecutor = request?.executor !== undefined && request.executor !== (candidate.executor || 'cursor');
  if (targets) {
    const target = targets.find(t => t.worker_id === candidate.worker_id &&
      (t.executor || 'cursor') === selectedExecutor);
    if (!target) return { ok: false, code: 'POOL_TARGET_NOT_REGISTERED', no_retry: true };
    if (isCrossExecutor && selectedExecutor === 'cursor' &&
        (target.identity_observed !== true || !target.window_id || !target.cdp_page_id))
      return { ok: false, code: 'POOL_TARGET_OBSERVATION_UNPROVEN', no_retry: true };
    if (isCrossExecutor && selectedExecutor === 'agy-cli' &&
        (request?.window_id !== undefined && request.window_id !== null ||
         request?.cdp_page_id !== undefined && request.cdp_page_id !== null))
      return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
    if ((request?.target_key && target.target_key !== request.target_key) ||
        (request?.browser_key && target.browser_key !== request.browser_key) ||
        (request?.window_id && target.window_id !== request.window_id) ||
        (request?.cdp_page_id && target.cdp_page_id !== request.cdp_page_id))
      return { ok: false, code: 'POOL_TARGET_IDENTITY_MISMATCH', no_retry: true };
    const activeTargets = new Set(leases.filter(l => ['RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING'].includes(l.state))
      .map(l => l.target_key).filter(Boolean));
    if (activeTargets.has(target.target_key))
      return { ok: false, code: 'POOL_SLOT_BUSY_OR_UNKNOWN', no_retry: true };
    // A different logical target key does not prove a different physical browser target.
    const physicalConflict = record => target.browser_key && record.browser_key === target.browser_key &&
      ((target.window_id && record.window_id === target.window_id) ||
       (target.cdp_page_id && record.cdp_page_id === target.cdp_page_id));
    if (leases.some(l => ['RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING'].includes(l.state) && physicalConflict(l)) ||
        workspaceLocks.some(physicalConflict))
      return { ok: false, code: 'POOL_SLOT_BUSY_OR_UNKNOWN', no_retry: true };
  }
  const workspace = normalizeWorkspace(candidate.workspace_path);
  const active = leases.filter(l =>
    (l.worker_id === candidate.worker_id || normalizeWorkspace(l.workspace_path) === workspace) &&
    ['RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING'].includes(l.state));
  if (active.length) return { ok: false, code: 'POOL_SLOT_BUSY_OR_UNKNOWN', no_retry: true };
  const blocking = workspaceLocks.filter(l => normalizeWorkspace(l.workspace_path) === workspace);
  if (blocking.length) return { ok: false, code: 'WORKSPACE_WRITE_CONFLICT', no_retry: true };
  return { ok: true, code: 'POOL_ADMISSION_GRANTED', resource: candidate, workspace_key: workspace };
}

function assertWorkspaceWritable(workspaceLocks, { worker_id, task_token, workspace_path }) {
  const workspace = normalizeWorkspace(workspace_path);
  check(workspace !== null, 'POOL_WORKSPACE_PATH_INVALID');
  const conflicting = workspaceLocks.filter(lock =>
    normalizeWorkspace(lock.workspace_path) === workspace &&
    (lock.worker_id !== worker_id || lock.task_token !== task_token));
  if (conflicting.length) fail('WORKSPACE_WRITE_CONFLICT');
  return { ok: true, workspace_key: workspace };
}

/**
 * Pure evidence gate for retiring or re-registering one idle dynamic resource.
 * No I/O: callers supply the sidecar record, validated config, leases and locks.
 * Anything UNKNOWN, active, mismatched or unproven fails closed.
 */
function validateRetirementEvidence({ registryRecord, config, leases = [], workspaceLocks = [], request = {} } = {}) {
  const reject = code => ({ ok: false, code, no_retry: true });
  if (!registryRecord || typeof registryRecord !== 'object' ||
      !Number.isSafeInteger(registryRecord.revision) || registryRecord.revision < 1 ||
      !registryRecord.workspaces || typeof registryRecord.workspaces !== 'object' ||
      !Array.isArray(registryRecord.resources)) {
    return reject('DYNAMIC_RETIREMENT_REGISTRY_INVALID');
  }
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision !== registryRecord.revision) {
    return reject('DYNAMIC_RETIREMENT_REVISION_CONFLICT');
  }
  const id = request.workspace_id;
  const workerId = request.worker_id;
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(registryRecord.workspaces, id)) {
    return reject('DYNAMIC_RETIREMENT_WORKSPACE_NOT_REGISTERED');
  }
  const entry = registryRecord.workspaces[id];
  const resource = registryRecord.resources.find(r => r && r.workspace_id === id && r.worker_id === workerId);
  if (!resource || !EXECUTORS.has(resource.executor) || resource.executor !== entry.executor) {
    return reject('DYNAMIC_RETIREMENT_RESOURCE_MISMATCH');
  }
  const actualSha = crypto.createHash('sha256').update(JSON.stringify(resource)).digest('hex').toUpperCase();
  if (!/^[A-F0-9]{64}$/.test(request.expectedResourceSha256 || '') ||
      request.expectedResourceSha256 !== actualSha) {
    return reject('DYNAMIC_RETIREMENT_RESOURCE_SHA_MISMATCH');
  }
  const wanted = normalizeWorkspace(resource.workspace_path);
  if (wanted === null || normalizeWorkspace(entry.path) !== wanted) {
    return reject('DYNAMIC_RETIREMENT_PATH_MISMATCH');
  }
  const busyLease = leases.find(l => l && (
    String(l.worker_id).toLowerCase() === String(workerId).toLowerCase() ||
    normalizeWorkspace(l.workspace_path) === wanted));
  if (busyLease) {
    return reject(busyLease.state === 'UNKNOWN' || ['RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING'].includes(busyLease.state)
      ? 'DYNAMIC_RETIREMENT_ACTIVE_OR_UNKNOWN_LEASE' : 'DYNAMIC_RETIREMENT_LEASE_PRESENT');
  }
  const busyLock = workspaceLocks.find(l => l && (
    String(l.worker_id).toLowerCase() === String(workerId).toLowerCase() ||
    normalizeWorkspace(l.workspace_path) === wanted));
  if (busyLock) return reject('DYNAMIC_RETIREMENT_WORKSPACE_LOCK_PRESENT');
  if (Array.isArray(config?.resources)) {
    for (const other of config.resources) {
      if (!other || other.worker_id === workerId) continue;
      if (normalizeWorkspace(other.workspace_path) === wanted) {
        return reject('DYNAMIC_RETIREMENT_SHARED_WORKSPACE');
      }
    }
  }
  return {
    ok: true,
    code: 'DYNAMIC_RETIREMENT_EVIDENCE_PROVEN',
    workspace_id: id, worker_id: workerId,
    workspace_path: resource.workspace_path,
    workspace_key: wanted,
    revision: registryRecord.revision,
    expected_resource_sha256: actualSha
  };
}

/** Pure audit-event draft for an idle dynamic resource lifecycle transition. */
function planDynamicResourceTransition({ registryRecord, config, leases = [], workspaceLocks = [], request = {}, action = 'RETIRE_IDLE', nowIso = null } = {}) {
  if (!['RETIRE_IDLE', 'RE_REGISTER_SAME_OR_REPLACEMENT'].includes(action)) {
    return { ok: false, code: 'DYNAMIC_TRANSITION_ACTION_INVALID', no_retry: true };
  }
  const evidence = validateRetirementEvidence({ registryRecord, config, leases, workspaceLocks, request });
  if (!evidence.ok) return evidence;
  const beforeSha = crypto.createHash('sha256').update(JSON.stringify(registryRecord.resources)).digest('hex').toUpperCase();
  const remaining = registryRecord.resources.filter(r => !(r && r.workspace_id === evidence.workspace_id && r.worker_id === evidence.worker_id));
  const afterSha = crypto.createHash('sha256').update(JSON.stringify(remaining)).digest('hex').toUpperCase();
  return {
    ok: true,
    code: 'DYNAMIC_TRANSITION_PLANNED',
    action,
    evidence,
    revision: evidence.revision,
    next_revision: evidence.revision + 1,
    before_resources_sha256: beforeSha,
    after_resources_sha256: afterSha,
    at: typeof nowIso === 'string' ? nowIso : null,
    no_retry: true
  };
}

module.exports = {
  ID, TOKEN, UUID, SLOT_STATES, RESOURCE_STATUSES, EXECUTORS,
  normalizeWorkspace, resourceKey, validateConfig, validateResource, validateCapabilities,
  supportedExecutors, supportsExecutor, resolveRunExecutor,
  validateLease, validateWorkspaceLock, poolIdentityKey, capacityFor,
  resolveResourceCandidate, canAdmit, assertWorkspaceWritable,
  validateRetirementEvidence, planDynamicResourceTransition
};
