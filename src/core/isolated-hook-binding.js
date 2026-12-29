'use strict';
/**
 * isolated-hook-binding.js
 * ---------------------------------------------------------------------------
 * Workspace-bound isolated Cursor GUI callback registration, launch contract
 * parsing/formatting, and exact identity validation (#311).
 *
 * Layering: `core` only (Node built-ins + sibling `core` modules).
 * Fail-closed: rejects missing, wrong, stale, symlinked, or production roots
 * with `no_retry: true` and never falls back to production `DATA_ROOT`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { verifyPinnedRuntime } = require('./registered-hook-runtime.js');
const poolStore = require('./worker-pool-store.js');
const bindingStore = require('./cursor-wake-binding-store.js');
const { controllerIdentityEqual } = require('./controller-client-identity.js');
const workspaceRegistry = require('./workspace-registry.js');

const SCHEMA_VERSION = 1;
const ISOLATED_MODE = 'ISOLATED_CALLBACK';
const ISOLATED_ENV_FLAG = 'CONTROLLER_LOOP_ISOLATED_CALLBACK';
const HOOK_EVENTS = Object.freeze(['afterAgentResponse', 'stop', 'sessionEnd']);
const TOKEN_RE = /^[A-Z0-9_]{12,110}$/;
const TASK_ID_RE = /^[A-Z0-9-]{10,110}$/;
const SHA256_RE = /^[A-F0-9]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_PRODUCTION_DATA_ROOT = path.join(os.homedir(), '.cursor', 'controller-loop');
const ISOLATED_FLAGS = Object.freeze({
  DATA_ROOT: '--isolated-data-root',
  WORKSPACE: '--isolated-workspace',
  TASK_TOKEN: '--isolated-task-token',
  REGISTRATION_SHA256: '--isolated-registration-sha256'
});
const ISOLATED_FLAG_SET = new Set(Object.values(ISOLATED_FLAGS));
const LEASE_TARGET_FIELDS = Object.freeze(['browser_key', 'target_key', 'window_id', 'cdp_page_id']);

function fail(code) {
  const err = new Error(code);
  err.code = code;
  err.no_retry = true;
  throw err;
}

function normPlatformPath(value) {
  const resolved = path.resolve(String(value || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeWorkspace(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  let normalized = value.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\');
  try {
    return path.resolve(normalized).replace(/[\\/]+$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function resolveExistingPrefixRealpath(target) {
  const abs = path.resolve(String(target || ''));
  const parts = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync.native(cur);
      return parts.length ? path.join(real, ...parts.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      parts.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isSameOrDescendantPath(candidate, base) {
  const rel = path.relative(normPlatformPath(base), normPlatformPath(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
}

function sha256File(filePath) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('ISOLATED_HOOK_FILE_INVALID_NO_SEND');
  return sha256Hex(fs.readFileSync(filePath));
}

/**
 * Verify that `dataRoot` is an explicit, non-production directory path.
 * Rejects empty, relative, symlinked, missing, or production-aliased roots.
 */
function assertIsolatedHookDataRoot(dataRoot, {
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT,
  requireExists = true
} = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot.trim() || !path.isAbsolute(dataRoot)) {
    fail('ISOLATED_HOOK_DATA_ROOT_INVALID_NO_SEND');
  }
  const resolved = path.resolve(dataRoot);
  const prodLiteral = path.resolve(productionRoot);
  const prodReal = resolveExistingPrefixRealpath(prodLiteral);
  const actualReal = resolveExistingPrefixRealpath(resolved);
  if (isSameOrDescendantPath(resolved, prodLiteral) ||
      isSameOrDescendantPath(resolved, prodReal) ||
      isSameOrDescendantPath(actualReal, prodLiteral) ||
      isSameOrDescendantPath(actualReal, prodReal)) {
    fail('ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
  }
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      if (!requireExists) return resolved;
      fail('ISOLATED_HOOK_DATA_ROOT_MISSING_NO_SEND');
    }
    fail('ISOLATED_HOOK_DATA_ROOT_UNSAFE_NO_SEND');
  }
  if (stat.isSymbolicLink()) {
    let targetReal = null;
    try {
      targetReal = fs.realpathSync.native(resolved);
    } catch {
      try {
        const rawTarget = fs.readlinkSync(resolved);
        targetReal = resolveExistingPrefixRealpath(path.resolve(path.dirname(resolved), rawTarget));
      } catch {}
    }
    if (targetReal && (
      isSameOrDescendantPath(targetReal, prodLiteral) ||
      isSameOrDescendantPath(targetReal, prodReal)
    )) {
      fail('ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
    }
    fail('ISOLATED_HOOK_DATA_ROOT_SYMLINK_FORBIDDEN_NO_SEND');
  }
  if (!stat.isDirectory()) fail('ISOLATED_HOOK_DATA_ROOT_NOT_DIRECTORY_NO_SEND');
  let real;
  try {
    real = fs.realpathSync.native(resolved);
  } catch {
    fail('ISOLATED_HOOK_DATA_ROOT_UNSAFE_NO_SEND');
  }
  if (normPlatformPath(real) !== normPlatformPath(resolved)) {
    fail('ISOLATED_HOOK_DATA_ROOT_REALPATH_MISMATCH_NO_SEND');
  }
  return resolved;
}

function tokenizeShellArgs(command) {
  if (typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command)) return null;
  const tokens = [];
  let i = 0;
  const len = command.length;
  while (i < len) {
    while (i < len && /\s/.test(command[i])) i++;
    if (i >= len) break;
    const ch = command[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      const start = i;
      while (i < len && command[i] !== quote) i++;
      if (i >= len) return null;
      tokens.push(command.slice(start, i));
      i++;
      if (i < len && !/\s/.test(command[i])) return null;
    } else {
      const start = i;
      while (i < len && !/\s/.test(command[i])) {
        if (command[i] === '"' || command[i] === "'" || /[|&;<>`$`]/.test(command[i])) return null;
        i++;
      }
      tokens.push(command.slice(start, i));
    }
  }
  return tokens;
}

function parseHookCommand(command, workspace) {
  const tokens = tokenizeShellArgs(command);
  if (!tokens || tokens.length < 2 || !/^(?:node|node\.exe)$/i.test(tokens[0])) {
    return null;
  }
  const targetPath = path.resolve(workspace, tokens[1]);
  return {
    nodeExe: tokens[0],
    targetPath,
    restArgs: tokens.slice(2)
  };
}

function parseIsolatedHookArgs(argv = [], env = process.env, { allowFlags = [] } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  const allowedNonIso = new Set(allowFlags);
  const seen = Object.create(null);
  let sawIsolatedFlag = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string') fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
    if (arg === '--validate-only' && allowedNonIso.has('--validate-only')) continue;
    if (arg === '--run-claim' && allowedNonIso.has('--run-claim')) {
      if (i + 1 >= args.length || !args[i + 1]) fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
      i++;
      continue;
    }
    if (arg.startsWith('--isolated-')) {
      sawIsolatedFlag = true;
      if (!ISOLATED_FLAG_SET.has(arg) || Object.prototype.hasOwnProperty.call(seen, arg)) {
        fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
      }
      const val = args[i + 1];
      if (typeof val !== 'string' || !val.trim() || val.startsWith('--')) {
        fail('ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND');
      }
      seen[arg] = val;
      i++;
      continue;
    }
    if (sawIsolatedFlag) fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
  }

  const envFlagSet = env && Object.prototype.hasOwnProperty.call(env, ISOLATED_ENV_FLAG) &&
    env[ISOLATED_ENV_FLAG] !== undefined && env[ISOLATED_ENV_FLAG] !== '';
  if (!sawIsolatedFlag) {
    if (envFlagSet) fail('ISOLATED_HOOK_ARGS_MISSING_NO_SEND');
    return { mode: 'PRODUCTION' };
  }

  const dataRoot = seen[ISOLATED_FLAGS.DATA_ROOT];
  const workspace = seen[ISOLATED_FLAGS.WORKSPACE];
  const taskToken = seen[ISOLATED_FLAGS.TASK_TOKEN];
  const registrationSha256 = seen[ISOLATED_FLAGS.REGISTRATION_SHA256] || null;
  if (!dataRoot || !workspace || !taskToken) {
    fail('ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND');
  }
  if (!path.isAbsolute(dataRoot) || !path.isAbsolute(workspace)) {
    fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
  }
  if (!TOKEN_RE.test(taskToken)) {
    fail('ISOLATED_HOOK_TASK_TOKEN_INVALID_NO_SEND');
  }
  if (registrationSha256 !== null && !SHA256_RE.test(registrationSha256)) {
    fail('ISOLATED_HOOK_REGISTRATION_SHA_INVALID_NO_SEND');
  }
  return {
    mode: 'ISOLATED',
    dataRoot: path.resolve(dataRoot),
    workspace: path.resolve(workspace),
    taskToken,
    registrationSha256
  };
}

function assertCleanQuoteValue(value, code) {
  if (typeof value !== 'string' || !value.trim() || /["\r\n\0]/.test(value)) fail(code);
  return value;
}

function formatIsolatedHookCommand(adapterPath, {
  dataRoot,
  workspace,
  taskToken,
  registrationSha256 = null,
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT
} = {}) {
  assertCleanQuoteValue(adapterPath, 'ISOLATED_HOOK_ADAPTER_INVALID_NO_SEND');
  assertCleanQuoteValue(workspace, 'ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  if (!path.isAbsolute(adapterPath) || !path.isAbsolute(workspace)) {
    fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
  }
  const safeRoot = assertIsolatedHookDataRoot(
    assertCleanQuoteValue(dataRoot, 'ISOLATED_HOOK_DATA_ROOT_INVALID_NO_SEND'),
    { productionRoot, requireExists: false }
  );
  if (!TOKEN_RE.test(taskToken || '')) fail('ISOLATED_HOOK_TASK_TOKEN_INVALID_NO_SEND');
  const parts = [
    'node',
    `"${path.resolve(adapterPath)}"`,
    ISOLATED_FLAGS.DATA_ROOT,
    `"${safeRoot}"`,
    ISOLATED_FLAGS.WORKSPACE,
    `"${path.resolve(workspace)}"`,
    ISOLATED_FLAGS.TASK_TOKEN,
    `"${taskToken}"`
  ];
  if (registrationSha256 !== null && registrationSha256 !== undefined) {
    if (!SHA256_RE.test(registrationSha256)) fail('ISOLATED_HOOK_REGISTRATION_SHA_INVALID_NO_SEND');
    parts.push(ISOLATED_FLAGS.REGISTRATION_SHA256, `"${registrationSha256}"`);
  }
  return parts.join(' ');
}

function buildIsolatedHookConfig(adapterPath, spec) {
  const command = formatIsolatedHookCommand(adapterPath, spec);
  const entry = { command, timeout: 720 };
  return {
    version: 1,
    hooks: {
      afterAgentResponse: [{ ...entry }],
      stop: [{ ...entry }],
      sessionEnd: [{ ...entry }]
    }
  };
}

function verifyWorkspaceIsolatedHookConfig(workspace, hookAdapter, expected, {
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT
} = {}) {
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) {
    fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  }
  if (typeof hookAdapter !== 'string' || !path.isAbsolute(hookAdapter)) {
    fail('ISOLATED_HOOK_ADAPTER_INVALID_NO_SEND');
  }
  const expectedRoot = assertIsolatedHookDataRoot(expected?.dataRoot, {
    productionRoot,
    requireExists: false
  });
  const expectedWsNorm = normalizeWorkspace(expected?.workspace || workspace);
  if (!expectedWsNorm || !TOKEN_RE.test(expected?.taskToken || '')) {
    fail('ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
  }
  const hooksFile = path.join(workspace, '.cursor', 'hooks.json');
  let config;
  try {
    const stat = fs.lstatSync(hooksFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) {
      fail('WAKE_HOOK_CONFIG_UNAVAILABLE');
    }
    config = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
  } catch (error) {
    if (error?.code === 'WAKE_HOOK_CONFIG_UNAVAILABLE') throw error;
    fail('WAKE_HOOK_CONFIG_UNAVAILABLE');
  }
  const adapterNorm = normPlatformPath(hookAdapter);
  const adapterBasename = path.basename(hookAdapter).toLowerCase();
  for (const eventName of HOOK_EVENTS) {
    const entries = config?.hooks?.[eventName];
    if (!Array.isArray(entries) || entries.length === 0) {
      fail(eventName === 'afterAgentResponse'
        ? 'ISOLATED_HOOK_NOT_REGISTERED_NO_SEND'
        : 'CURSOR_TERMINAL_HOOK_NOT_REGISTERED');
    }
    let matchedCount = 0;
    for (const entry of entries) {
      if (!Number.isInteger(entry?.timeout) || entry.timeout < 720 || typeof entry.command !== 'string') {
        fail('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
      }
      const parsed = parseHookCommand(entry.command, workspace);
      if (!parsed) fail('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
      const targetNorm = normPlatformPath(parsed.targetPath);
      if (targetNorm !== adapterNorm) {
        if (path.basename(parsed.targetPath).toLowerCase() === adapterBasename) {
          fail('ISOLATED_HOOK_ADAPTER_MISMATCH_NO_SEND');
        }
        fail('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
      }
      const parsedIso = parseIsolatedHookArgs(parsed.restArgs, {});
      if (parsedIso.mode !== 'ISOLATED') fail('ISOLATED_HOOK_LAUNCH_ARGS_REQUIRED_NO_SEND');
      const cmdRoot = assertIsolatedHookDataRoot(parsedIso.dataRoot, {
        productionRoot,
        requireExists: false
      });
      if (normPlatformPath(cmdRoot) !== normPlatformPath(expectedRoot) ||
          normalizeWorkspace(parsedIso.workspace) !== expectedWsNorm ||
          parsedIso.taskToken !== expected.taskToken ||
          (expected.registrationSha256 && parsedIso.registrationSha256 &&
           parsedIso.registrationSha256 !== expected.registrationSha256)) {
        fail('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
      }
      matchedCount++;
    }
    if (matchedCount !== 1) fail('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
  }
  return { hooks_file: hooksFile };
}

function registrationPath(dataRoot, taskToken) {
  if (!TOKEN_RE.test(taskToken || '')) fail('ISOLATED_HOOK_TASK_TOKEN_INVALID_NO_SEND');
  return path.join(dataRoot, 'state', 'isolated-hook-bindings', taskToken + '.json');
}

function computeRegistrationSha256(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const copy = { ...record };
  delete copy.registration_sha256;
  return sha256Hex(JSON.stringify(copy));
}

function validateRegistrationShape(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.schema_version !== SCHEMA_VERSION ||
      record.mode !== ISOLATED_MODE ||
      record.state !== 'REGISTERED' ||
      record.no_retry !== true) return false;
  if (typeof record.data_root !== 'string' || !path.isAbsolute(record.data_root) ||
      typeof record.workspace !== 'string' || !path.isAbsolute(record.workspace) ||
      typeof record.task_id !== 'string' || !TASK_ID_RE.test(record.task_id) ||
      typeof record.task_token !== 'string' || !TOKEN_RE.test(record.task_token) ||
      typeof record.plan_token !== 'string' || !TOKEN_RE.test(record.plan_token) ||
      record.plan_token === record.task_token ||
      !UUID_RE.test(record.codex_thread_id || '')) return false;
  if (typeof record.worker_id !== 'string' || !record.worker_id.trim() ||
      typeof record.controller_id !== 'string' || record.controller_id !== record.codex_thread_id ||
      !SHA256_RE.test(record.identity_sha256 || '') ||
      !Number.isSafeInteger(record.lease_epoch) || record.lease_epoch < 1) return false;
  if (typeof record.hook_adapter !== 'string' || !path.isAbsolute(record.hook_adapter) ||
      !SHA256_RE.test(record.adapter_sha256 || '') ||
      typeof record.hooks_file !== 'string' || !path.isAbsolute(record.hooks_file) ||
      typeof record.consumer !== 'string' || !path.isAbsolute(record.consumer) ||
      !SHA256_RE.test(record.consumer_sha256 || '') ||
      typeof record.runtime_root !== 'string' || !path.isAbsolute(record.runtime_root) ||
      !/^[a-f0-9]{40}$/i.test(record.runtime_commit || '') ||
      !SHA256_RE.test(record.runtime_consumer_sha256 || '') ||
      record.consumer_sha256 !== record.runtime_consumer_sha256) return false;
  const iso = record.isolated_deputy_dispatch;
  if (!iso || typeof iso !== 'object' || Array.isArray(iso) ||
      iso.schema_version !== 1 || iso.mode !== 'ISOLATED_DEPUTY_DISPATCH' ||
      !UUID_RE.test(iso.message_id || '') ||
      typeof iso.request_id !== 'string' || !TOKEN_RE.test(iso.request_id) ||
      iso.task_id !== record.task_id || iso.task_token !== record.task_token ||
      iso.plan_token !== record.plan_token ||
      !SHA256_RE.test(iso.decision_sha256 || '') ||
      iso.production_handover_committed !== false) return false;
  if (!record.controller_identity || !record.origin_controller) return false;
  return true;
}

function writeIsolatedHookRegistration(dataRoot, record, {
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT
} = {}) {
  const resolvedRoot = assertIsolatedHookDataRoot(dataRoot, { productionRoot });
  if (!validateRegistrationShape(record) ||
      normPlatformPath(record.data_root) !== normPlatformPath(resolvedRoot)) {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  const registration_sha256 = computeRegistrationSha256(record);
  const fullRecord = { ...record, registration_sha256 };
  const serialized = JSON.stringify(fullRecord, null, 2) + '\n';
  const file = registrationPath(resolvedRoot, record.task_token);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, serialized, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return { file, registration: fullRecord, registration_sha256, created: true };
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch {
      fail('ISOLATED_HOOK_REGISTRATION_CONFLICT_NO_SEND');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) {
      fail('ISOLATED_HOOK_REGISTRATION_CONFLICT_NO_SEND');
    }
    const existingRaw = fs.readFileSync(file, 'utf8');
    if (existingRaw !== serialized) fail('ISOLATED_HOOK_REGISTRATION_CONFLICT_NO_SEND');
    return { file, registration: fullRecord, registration_sha256, created: false };
  }
}

function readIsolatedHookRegistration(dataRoot, taskToken, {
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT
} = {}) {
  const resolvedRoot = assertIsolatedHookDataRoot(dataRoot, { productionRoot });
  const file = registrationPath(resolvedRoot, taskToken);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT') fail('ISOLATED_HOOK_REGISTRATION_MISSING_NO_SEND');
    fail('ISOLATED_HOOK_REGISTRATION_UNREADABLE_NO_SEND');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 128 * 1024) {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  if (!validateRegistrationShape(parsed)) fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  if (!SHA256_RE.test(parsed.registration_sha256 || '') ||
      computeRegistrationSha256(parsed) !== parsed.registration_sha256) {
    fail('ISOLATED_HOOK_REGISTRATION_TAMPERED_NO_SEND');
  }
  return { file, registration: parsed };
}

/**
 * Validate complete workspace-bound isolated callback identity before any wake,
 * terminal fence write, ingress audit, claim, or UIA send.
 */
function validateIsolatedHookContext({
  dataRoot,
  workspace,
  taskToken,
  registrationSha256 = null,
  event = null,
  consumerPath = null,
  installedAdapter = null,
  trustedRepo = undefined,
  verifyPinnedRuntimeFn = verifyPinnedRuntime,
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT,
  requireHooksConfig = true
} = {}) {
  const resolvedRoot = assertIsolatedHookDataRoot(dataRoot, { productionRoot });
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) {
    fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  }
  const argWsNorm = normalizeWorkspace(workspace);
  if (!argWsNorm) fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  try {
    const wsStat = fs.lstatSync(workspace);
    if (!wsStat.isDirectory() || wsStat.isSymbolicLink()) {
      fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
    }
    if (normalizeWorkspace(fs.realpathSync.native(workspace)) !== argWsNorm) {
      fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
    }
  } catch (error) {
    if (error?.code === 'ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND') throw error;
    fail('ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  }
  if (!TOKEN_RE.test(taskToken || '')) fail('ISOLATED_HOOK_TASK_TOKEN_INVALID_NO_SEND');
  if (registrationSha256 !== null && registrationSha256 !== undefined &&
      !SHA256_RE.test(registrationSha256)) {
    fail('ISOLATED_HOOK_REGISTRATION_SHA_INVALID_NO_SEND');
  }

  const { file: registrationFile, registration } = readIsolatedHookRegistration(resolvedRoot, taskToken, {
    productionRoot
  });
  if (registrationSha256 && registration.registration_sha256 !== registrationSha256) {
    fail('ISOLATED_HOOK_REGISTRATION_SHA_MISMATCH_NO_SEND');
  }
  if (normPlatformPath(registration.data_root) !== normPlatformPath(resolvedRoot)) {
    fail('ISOLATED_HOOK_DATA_ROOT_MISMATCH_NO_SEND');
  }
  if (normalizeWorkspace(registration.workspace) !== argWsNorm) {
    fail('ISOLATED_HOOK_WORKSPACE_MISMATCH_NO_SEND');
  }
  if (registration.task_token !== taskToken) {
    fail('ISOLATED_HOOK_TASK_TOKEN_MISMATCH_NO_SEND');
  }

  if (requireHooksConfig) {
    verifyWorkspaceIsolatedHookConfig(workspace, registration.hook_adapter, {
      dataRoot: resolvedRoot,
      workspace,
      taskToken,
      registrationSha256
    }, { productionRoot });
  }

  if (event !== null && event !== undefined) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      fail('ISOLATED_HOOK_EVENT_INVALID_NO_SEND');
    }
    if (!Array.isArray(event.workspace_roots) || event.workspace_roots.length !== 1 ||
        normalizeWorkspace(event.workspace_roots[0]) !== argWsNorm) {
      fail('ISOLATED_HOOK_WORKSPACE_MISMATCH_NO_SEND');
    }
    if (event.hook_event_name === 'afterAgentResponse' &&
        (!UUID_RE.test(event.conversation_id || '') || !UUID_RE.test(event.generation_id || ''))) {
      fail('ISOLATED_HOOK_EVENT_IDENTITY_INVALID_NO_SEND');
    }
  }

  let binding;
  try {
    binding = bindingStore.readTaskBinding(resolvedRoot, taskToken);
  } catch {
    fail('ISOLATED_HOOK_TASK_BINDING_INVALID_NO_SEND');
  }
  if (!binding || binding.schema_version !== 1 || binding.state !== 'ARMED' ||
      binding.no_retry !== true ||
      binding.task_token !== registration.task_token ||
      binding.task_id !== registration.task_id ||
      binding.plan_token !== registration.plan_token ||
      normalizeWorkspace(binding.expected_workspace) !== argWsNorm ||
      binding.codex_thread_id !== registration.codex_thread_id ||
      !controllerIdentityEqual(binding.controller_identity, registration.controller_identity) ||
      !controllerIdentityEqual(binding.origin_controller, registration.origin_controller)) {
    fail('ISOLATED_HOOK_TASK_BINDING_MISMATCH_NO_SEND');
  }
  const pin = binding.preflight;
  if (!pin ||
      pin.isolated_callback_registration_sha256 !== registration.registration_sha256 ||
      normPlatformPath(pin.consumer) !== normPlatformPath(registration.consumer) ||
      normPlatformPath(pin.runtime_root) !== normPlatformPath(registration.runtime_root) ||
      String(pin.runtime_commit || '').toLowerCase() !== registration.runtime_commit.toLowerCase() ||
      pin.runtime_consumer_sha256 !== registration.runtime_consumer_sha256) {
    fail('ISOLATED_HOOK_PIN_MISMATCH_NO_SEND');
  }
  if (binding.conversation_id != null) {
    if (!UUID_RE.test(binding.conversation_id)) fail('ISOLATED_HOOK_SESSION_MISMATCH_NO_SEND');
    if (event?.conversation_id && event.conversation_id !== binding.conversation_id) {
      fail('ISOLATED_HOOK_SESSION_MISMATCH_NO_SEND');
    }
  }

  if (!fs.existsSync(poolStore.configPath(resolvedRoot))) {
    fail('ISOLATED_HOOK_POOL_REQUIRED_NO_SEND');
  }
  let leases;
  try {
    leases = poolStore.readLeases(resolvedRoot);
  } catch {
    fail('ISOLATED_HOOK_LEASE_UNREADABLE_NO_SEND');
  }
  const activeWsLeases = leases.filter(l =>
    normalizeWorkspace(l.workspace_path) === argWsNorm &&
    ['RESERVED', 'ACTIVE'].includes(l.state)
  );
  if (activeWsLeases.length !== 1) fail('ISOLATED_HOOK_LEASE_MISSING_OR_AMBIGUOUS_NO_SEND');
  const lease = activeWsLeases[0];
  if (lease.task_token !== registration.task_token ||
      lease.task_id !== registration.task_id ||
      lease.worker_id !== registration.worker_id ||
      lease.controller_id !== registration.controller_id ||
      lease.controller_id !== registration.codex_thread_id ||
      lease.identity_sha256 !== registration.identity_sha256 ||
      lease.lease_epoch !== registration.lease_epoch) {
    fail('ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND');
  }
  if (lease.conversation_id && event?.conversation_id && lease.conversation_id !== event.conversation_id) {
    fail('ISOLATED_HOOK_SESSION_MISMATCH_NO_SEND');
  }
  for (const field of LEASE_TARGET_FIELDS) {
    if (registration[field] && lease[field] !== registration[field]) {
      fail('ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND');
    }
    if (event && event[field] && lease[field] && event[field] !== lease[field]) {
      fail('ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND');
    }
  }

  const effectiveAdapter = installedAdapter || registration.hook_adapter;
  const effectiveTrustedRepo = trustedRepo !== undefined
    ? trustedRepo
    : workspaceRegistry.workspacePath('multiagent-loop');
  const verifiedRuntime = verifyPinnedRuntimeFn(
    registration.runtime_root,
    registration.runtime_commit,
    effectiveAdapter,
    effectiveTrustedRepo
  );
  if (!verifiedRuntime ||
      normPlatformPath(verifiedRuntime.consumer) !== normPlatformPath(registration.consumer) ||
      verifiedRuntime.consumer_sha256 !== registration.consumer_sha256 ||
      verifiedRuntime.consumer_sha256 !== registration.runtime_consumer_sha256) {
    fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
  }
  if (consumerPath) {
    let actualConsumerReal;
    try {
      const cStat = fs.lstatSync(consumerPath);
      if (!cStat.isFile() || cStat.isSymbolicLink()) fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
      actualConsumerReal = fs.realpathSync.native(consumerPath);
      const expectedConsumerReal = fs.realpathSync.native(registration.consumer);
      if (normPlatformPath(actualConsumerReal) !== normPlatformPath(expectedConsumerReal)) {
        fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
      }
      if (sha256File(actualConsumerReal) !== registration.consumer_sha256) {
        fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
      }
    } catch (error) {
      if (String(error?.code || error?.message || '').startsWith('ISOLATED_HOOK_')) throw error;
      fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
    }
  }

  return {
    ok: true,
    dataRoot: resolvedRoot,
    workspace: registration.workspace,
    registration_file: registrationFile,
    registration,
    binding,
    lease,
    verifiedRuntime
  };
}

module.exports = {
  SCHEMA_VERSION,
  ISOLATED_MODE,
  ISOLATED_ENV_FLAG,
  HOOK_EVENTS,
  ISOLATED_FLAGS,
  DEFAULT_PRODUCTION_DATA_ROOT,
  normPlatformPath,
  normalizeWorkspace,
  sha256Hex,
  sha256File,
  assertIsolatedHookDataRoot,
  tokenizeShellArgs,
  parseHookCommand,
  parseIsolatedHookArgs,
  formatIsolatedHookCommand,
  buildIsolatedHookConfig,
  verifyWorkspaceIsolatedHookConfig,
  registrationPath,
  computeRegistrationSha256,
  writeIsolatedHookRegistration,
  readIsolatedHookRegistration,
  validateIsolatedHookContext
};
