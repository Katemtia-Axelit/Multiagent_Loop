'use strict';
/**
 * worker-resource-target.js
 * ---------------------------------------------------------------------------
 * Pure two-layer Cursor target contract for the registered Worker resource pool.
 *
 * Layer A: shared browser instance identity (exe, original profile, loopback
 *          CDP endpoint, owning process). Phase 1 has one authorized
 *          original-profile browser on 127.0.0.1:41383.
 * Layer B: per-slot identity (workspace, controller, observed native window
 *          HWND, observed CDP targetId). Multiple independent workspace
 *          windows/pages live inside Layer A.
 *
 * No I/O side effects. Callers supply validated pool config/resources and
 * registry-backed paths plus independently observed native/CDP identity.
 * Never launches clients, copies credentials, changes settings, or closes or
 * replaces an existing browser. Expected IDs echoed by a verifier are never
 * treated as observed identity.
 */
const crypto = require('node:crypto');

const DEFAULT_CDP_PORT = 41383;
const CDP_HOST = '127.0.0.1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,80}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,120}$/;
const HWND = /^[1-9][0-9]{1,18}$/;
const CDP_PAGE_ID = /^[A-Za-z0-9_-]{8,120}$/;

const fail = code => { throw Error(code); };
const check = (ok, code) => { if (!ok) fail(code); };
const bounded = (value, max = 160) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const norm = value => {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\')
    .replace(/[\\/]+$/, '').toLowerCase();
};
const sha = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

function normalizeProfile(value) {
  const normalized = norm(value);
  return normalized && normalized.replace(/[\\/]+$/, '') || null;
}

function validateWindowId(value, code = 'POOL_TARGET_WINDOW_INVALID') {
  if (value === undefined || value === null || value === '') return null;
  check(typeof value === 'string' && HWND.test(value.trim()), code);
  return value.trim();
}

function validateCdpPageId(value, code = 'POOL_TARGET_PAGE_INVALID') {
  if (value === undefined || value === null || value === '') return null;
  check(typeof value === 'string' && CDP_PAGE_ID.test(value.trim()), code);
  return value.trim();
}

/**
 * Layer A identity for the authorized original-profile browser.
 * `registry` supplies workspacePath(id) and toolPath(id) from
 * src/core/workspace-registry.js (dependency injected to stay pure/testable).
 */
function browserIdentity(registry = {}, { cdp_port = DEFAULT_CDP_PORT, profile_path = null } = {}) {
  const port = cdp_port === undefined ? DEFAULT_CDP_PORT : cdp_port;
  check(Number.isSafeInteger(port) && port >= 1024 && port <= 65535, 'POOL_TARGET_PORT_INVALID');
  const exe = typeof registry.toolPath === 'function' ? registry.toolPath('cursor') : null;
  check(bounded(exe, 400), 'POOL_TARGET_CURSOR_TOOL_UNKNOWN');
  const originalProfile = process.env.APPDATA ? norm(process.env.APPDATA + '\\Cursor') : null;
  const explicit = profile_path === undefined || profile_path === null ? null : normalizeProfile(profile_path);
  if (explicit) check(explicit === originalProfile, 'POOL_TARGET_UNAUTHORIZED_PROFILE');
  const profile = explicit || originalProfile;
  check(profile !== null, 'POOL_TARGET_PROFILE_UNKNOWN');
  const key = sha(JSON.stringify([CDP_HOST, port, profile, norm(exe)]));
  return Object.freeze({
    browser_key: key,
    exe_path: exe,
    profile_path: profile,
    cdp_host: CDP_HOST,
    cdp_port: port,
    owner_pid: null,
    process_started_at: null,
    registry_backed: true
  });
}

/**
 * Layer A identity for the headless Antigravity CLI executor.
 * Uses registry-backed `tools.agy`; requires no browser profile, CDP port, or HWND.
 */
function cliExecutorIdentity(registry = {}) {
  const exe = typeof registry.toolPath === 'function' ? registry.toolPath('agy') : null;
  check(bounded(exe, 400), 'POOL_TARGET_AGY_TOOL_UNKNOWN');
  const key = sha(JSON.stringify(['agy-cli', norm(exe)]));
  return Object.freeze({
    executor: 'agy-cli',
    browser_key: key,
    exe_path: exe,
    profile_path: null,
    cdp_host: null,
    cdp_port: null,
    owner_pid: null,
    process_started_at: null,
    registry_backed: true
  });
}

/**
 * Validate one resource's Layer B fields against registry-backed identity.
 * `observed` supplies independently observed `{window_id, cdp_page_id}` evidence;
 * configured placeholder IDs are accepted only when `observed` explicitly
 * confirms them, preventing verifier echo from becoming identity.
 */
function validateTarget(resource, registry = {}, observed = null) {
  check(resource && typeof resource === 'object' && !Array.isArray(resource), 'POOL_RESOURCE_INVALID');
  check(ID.test(resource.worker_id || ''), 'POOL_WORKER_ID_INVALID');
  check(ID.test(resource.workspace_id || ''), 'POOL_WORKSPACE_ID_INVALID');
  check(bounded(resource.controller_id, 120), 'POOL_CONTROLLER_ID_INVALID');
  if (resource.target_controller_id !== undefined)
    check(bounded(resource.target_controller_id, 120), 'POOL_TARGET_CONTROLLER_INVALID');
  if (resource.source_controller_id === resource.controller_id &&
      resource.controller_id === 'main-controller')
    fail('POOL_TARGET_CONTROLLER_UNKNOWN');
  const registered = typeof registry.workspacePath === 'function' ? registry.workspacePath(resource.workspace_id) : null;
  check(registered !== null && registered !== undefined, 'POOL_TARGET_NOT_REGISTERED');
  const expectedWorkspace = norm(registered);
  const actualWorkspace = norm(resource.workspace_path || registered);
  check(actualWorkspace !== null && actualWorkspace === expectedWorkspace, 'POOL_TARGET_WORKSPACE_MISMATCH');
  if (resource.slot_id !== undefined) check(KEY.test(resource.slot_id), 'POOL_TARGET_SLOT_INVALID');
  if (resource.target_key !== undefined) check(KEY.test(resource.target_key), 'POOL_TARGET_KEY_INVALID');
  const configuredWindow = validateWindowId(resource.window_id);
  const configuredPage = validateCdpPageId(resource.cdp_page_id);
  let observedWindow = null, observedPage = null;
  if (observed !== undefined && observed !== null) {
    check(observed && typeof observed === 'object' && !Array.isArray(observed), 'POOL_TARGET_OBSERVATION_INVALID');
    if (observed.workspace_path !== undefined)
      check(norm(observed.workspace_path) === actualWorkspace, 'POOL_TARGET_WORKSPACE_MISMATCH');
    check(observed.evidence === true, 'POOL_TARGET_OBSERVATION_UNPROVEN');
    observedWindow = validateWindowId(observed.window_id, 'POOL_TARGET_WINDOW_INVALID');
    observedPage = validateCdpPageId(observed.cdp_page_id, 'POOL_TARGET_PAGE_INVALID');
    check(observedWindow !== null && observedPage !== null, 'POOL_TARGET_OBSERVATION_UNPROVEN');
    if (configuredWindow !== null) check(configuredWindow === observedWindow, 'POOL_TARGET_IDENTITY_MISMATCH');
    if (configuredPage !== null) check(configuredPage === observedPage, 'POOL_TARGET_IDENTITY_MISMATCH');
  }
  const executor = resource.executor || 'cursor';
  if (executor === 'agy-cli') {
    const layerA = cliExecutorIdentity(registry);
    const slotId = resource.slot_id || resource.worker_id;
    const controllerId = resource.controller_id;
    const targetController = resource.target_controller_id || controllerId;
    const key = sha(JSON.stringify([layerA.browser_key, slotId, actualWorkspace, controllerId, targetController]));
    return Object.freeze({
      executor: 'agy-cli',
      target_key: resource.target_key || key,
      slot_id: slotId,
      worker_id: resource.worker_id,
      workspace_id: resource.workspace_id,
      workspace_path: registered,
      browser_key: layerA.browser_key,
      cdp_host: null,
      cdp_port: null,
      profile_path: null,
      controller_id: controllerId,
      target_controller_id: targetController,
      exe_path: layerA.exe_path,
      window_id: null,
      cdp_page_id: null,
      identity_observed: false,
      registry_backed: true
    });
  }
  const layerA = browserIdentity(registry, {
    cdp_port: resource.cdp_port === undefined ? DEFAULT_CDP_PORT : resource.cdp_port,
    profile_path: resource.profile_path
  });
  const slotId = resource.slot_id || resource.worker_id;
  const controllerId = resource.controller_id;
  const targetController = resource.target_controller_id || controllerId;
  const key = sha(JSON.stringify([layerA.browser_key, slotId, actualWorkspace, controllerId, targetController]));
  return Object.freeze({
    target_key: resource.target_key || key,
    slot_id: slotId,
    worker_id: resource.worker_id,
    workspace_id: resource.workspace_id,
    workspace_path: registered,
    browser_key: layerA.browser_key,
    cdp_host: layerA.cdp_host,
    cdp_port: layerA.cdp_port,
    profile_path: layerA.profile_path,
    controller_id: controllerId,
    target_controller_id: targetController,
    exe_path: layerA.exe_path,
    window_id: observedWindow || configuredWindow || null,
    cdp_page_id: observedPage || configuredPage || null,
    identity_observed: observed !== undefined && observed !== null,
    registry_backed: true
  });
}

/**
 * Resolve every resource in a validated pool config into a unique Layer B target.
 * Duplicate workspace, controller or slot within the same browser fails closed.
 * `observationsByWorker` supplies independently observed `{worker_id, window_id,
 * cdp_page_id, evidence:true}` records; when a per-worker observation is present
 * its HWND and CDP targetId must also be unique across the shared browser.
 */
function validateTargets(config, registry = {}, observationsByWorker = null) {
  check(config && typeof config === 'object' && Array.isArray(config.resources), 'POOL_CONFIG_INVALID');
  const observations = observationsByWorker === undefined || observationsByWorker === null ? null :
    Array.isArray(observationsByWorker) ? observationsByWorker : [observationsByWorker];
  const byWorker = new Map();
  if (observations) {
    for (const o of observations) {
      check(o && bounded(o.worker_id, 80), 'POOL_TARGET_OBSERVATION_INVALID');
      check(!byWorker.has(o.worker_id), 'POOL_TARGET_AMBIGUOUS');
      byWorker.set(o.worker_id, o);
    }
  }
  const resources = config.resources.map(r => validateTarget(r, registry, byWorker.get(r.worker_id) || null));
  const seenWorkspace = new Set();
  const seenController = new Map();
  const seenSlot = new Set();
  const seenKey = new Set();
  const seenWindow = new Set();
  const seenPage = new Set();
  for (const [index, target] of resources.entries()) {
    const source = config.resources[index];
    const workspaceKey = norm(target.workspace_path) + '|' + target.browser_key;
    const controllerKey = target.controller_id + '|' + target.browser_key;
    const slotKey = target.slot_id + '|' + target.browser_key;
    check(!seenWorkspace.has(workspaceKey), 'POOL_TARGET_DUPLICATE_WORKSPACE');
    const prior = seenController.get(controllerKey);
    if (prior) {
      // One logical controller may own independent native AGY slots in the same project.
      // Cursor and differing ownership remain unique, and all target guards still apply.
      const sameOwner = (a, b) => bounded(a.project_id, 120) && a.project_id === b.project_id &&
        (a.source_controller_id || a.controller_id) === (b.source_controller_id || b.controller_id) &&
        (a.target_controller_id || a.controller_id) === (b.target_controller_id || b.controller_id) &&
        (a.session_scope || null) === (b.session_scope || null);
      check(prior.target.executor === 'agy-cli' && target.executor === 'agy-cli' &&
        sameOwner(prior.source, source), 'POOL_TARGET_DUPLICATE_CONTROLLER');
    }
    check(!seenSlot.has(slotKey), 'POOL_TARGET_DUPLICATE_SLOT');
    check(!seenKey.has(target.target_key), 'POOL_TARGET_DUPLICATE_KEY');
    // Configured physical identities must not alias another slot either. Admission
    // still requires a fresh independent observation of the selected target.
    if (target.window_id && target.cdp_page_id) {
      const windowKey = target.window_id + '|' + target.browser_key;
      const pageKey = target.cdp_page_id + '|' + target.browser_key;
      check(!seenWindow.has(windowKey), 'POOL_TARGET_DUPLICATE_WINDOW');
      check(!seenPage.has(pageKey), 'POOL_TARGET_DUPLICATE_PAGE');
      seenWindow.add(windowKey);
      seenPage.add(pageKey);
    }
    seenWorkspace.add(workspaceKey);
    if (!prior) seenController.set(controllerKey, { target, source });
    seenSlot.add(slotKey);
    seenKey.add(target.target_key);
  }
  const hasCursor = config.resources.length === 0 || config.resources.some(r => (r.executor || 'cursor') === 'cursor');
  return { browser: hasCursor ? browserIdentity(registry) : cliExecutorIdentity(registry), resources };
}

/** Resolve one resource to its Layer A + Layer B bound target. */
function resolveResourceTarget(resource, registry = {}, observed = null) {
  const result = validateTargets({ resources: [resource] }, registry, observed);
  const target = result.resources[0];
  return Object.freeze({ ...target, browser_key: result.browser.browser_key, browser: result.browser,
    identity_sha256: targetKeyHash(target) });
}

/**
 * Resolve a per-run executor override after validating the registered pool.
 * A controller may own separate registered workspaces on different executors.
 * Switching one run does not create a second registered controller. Physical
 * target, workspace and slot collisions still fail closed.
 */
function resolveRunTargets(config, registry, workerId, executor, observed = null) {
  const original = validateTargets(config, registry).resources;
  const matches = config.resources.filter(r => r.worker_id === workerId);
  check(matches.length === 1, 'POOL_TARGET_AMBIGUOUS');
  const resource = matches[0];
  check(executor === 'cursor' || executor === 'agy-cli', 'POOL_TARGET_EXECUTOR_INVALID');
  const selected = { ...resource, executor };
  delete selected.target_key;
  delete selected.window_id;
  delete selected.cdp_page_id;
  const target = resolveResourceTarget(selected, registry, observed);
  const others = original.filter(t => t.worker_id !== workerId);
  for (const other of others) {
    check(norm(target.workspace_path) !== norm(other.workspace_path), 'POOL_TARGET_DUPLICATE_WORKSPACE');
    check(target.slot_id !== other.slot_id, 'POOL_TARGET_DUPLICATE_SLOT');
    check(target.target_key !== other.target_key, 'POOL_TARGET_DUPLICATE_KEY');
    if (target.identity_observed && other.identity_observed && target.browser_key === other.browser_key) {
      check(target.window_id !== other.window_id, 'POOL_TARGET_DUPLICATE_WINDOW');
      check(target.cdp_page_id !== other.cdp_page_id, 'POOL_TARGET_DUPLICATE_PAGE');
    }
  }
  return original.map(t => t.worker_id === workerId ? target : t);
}

/** Resolve a pool config resource for an exact workspace path. */
function resolveTargetForWorkspace(config, workspacePath, registry = {}, observationsByWorker = null) {
  const wanted = norm(workspacePath);
  check(wanted !== null, 'POOL_TARGET_NOT_REGISTERED');
  const result = validateTargets(config, registry, observationsByWorker);
  const matches = result.resources.filter(r => norm(r.workspace_path) === wanted);
  check(matches.length > 0, 'POOL_TARGET_NOT_REGISTERED');
  check(matches.length === 1, 'POOL_TARGET_AMBIGUOUS');
  return Object.freeze({ ...matches[0], browser: result.browser,
    identity_sha256: targetKeyHash(matches[0]) });
}

/** Deterministic identity hash for a resolved target. */
function targetKeyHash(target) {
  return sha(JSON.stringify([
    target.browser_key, target.target_key, target.slot_id,
    target.workspace_id, norm(target.workspace_path),
    target.controller_id, target.target_controller_id,
    target.window_id || '', target.cdp_page_id || ''
  ]));
}

module.exports = {
  DEFAULT_CDP_PORT, CDP_HOST, browserIdentity, cliExecutorIdentity, validateTarget,
  validateTargets, resolveResourceTarget, resolveRunTargets, resolveTargetForWorkspace, targetKeyHash,
  normalizeProfile, norm, validateWindowId, validateCdpPageId
};
