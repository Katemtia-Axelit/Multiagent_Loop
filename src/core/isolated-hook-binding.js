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
const cp = require('node:child_process');

const { verifyPinnedRuntime } = require('./registered-hook-runtime.js');
const poolStore = require('./worker-pool-store.js');
const poolContract = require('./worker-resource-pool.js');
const bindingStore = require('./cursor-wake-binding-store.js');
const runtimeQuiescence = require('./runtime-quiescence.js');
const { controllerIdentityEqual, validateControllerIdentity } = require('./controller-client-identity.js');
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
const CALLER_CALLBACK_CLAIM_FIELDS = Object.freeze([
  'callback_verified',
  'real_cursor_receipt_claimed',
  'real_cursor_received',
  'recipient_received',
  'recipient_processed',
  'wake_confirmed'
]);
const STANDARD_LIFECYCLE_COMMAND = 'node src/watchers/cursor-lifecycle-hook.js';
const STANDARD_LIFECYCLE_TIMEOUT = 900;
const STANDARD_LIFECYCLE_REL_PATH = path.join('src', 'watchers', 'cursor-lifecycle-hook.js');
const MAX_MIGRATABLE_HOOKS_BYTES = 16 * 1024;
const STANDARD_LIFECYCLE_HOOKS_CONFIG = Object.freeze({
  version: 1,
  hooks: Object.freeze({
    afterAgentResponse: Object.freeze([Object.freeze({ command: STANDARD_LIFECYCLE_COMMAND, timeout: STANDARD_LIFECYCLE_TIMEOUT })]),
    stop: Object.freeze([Object.freeze({ command: STANDARD_LIFECYCLE_COMMAND, timeout: STANDARD_LIFECYCLE_TIMEOUT })]),
    sessionEnd: Object.freeze([Object.freeze({ command: STANDARD_LIFECYCLE_COMMAND, timeout: STANDARD_LIFECYCLE_TIMEOUT })])
  })
});
const CANONICAL_STANDARD_HOOKS_JSON = JSON.stringify(STANDARD_LIFECYCLE_HOOKS_CONFIG, null, 2);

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
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT,
  requireRegistrationSha256 = false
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
  if (requireRegistrationSha256 && !SHA256_RE.test(expected?.registrationSha256 || '')) {
    fail('ISOLATED_HOOK_REGISTRATION_SHA_INVALID_NO_SEND');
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
      const regShaMissingOrMismatch = requireRegistrationSha256
        ? parsedIso.registrationSha256 !== expected.registrationSha256
        : Boolean(expected.registrationSha256 && parsedIso.registrationSha256 &&
            parsedIso.registrationSha256 !== expected.registrationSha256);
      if (normPlatformPath(cmdRoot) !== normPlatformPath(expectedRoot) ||
          normalizeWorkspace(parsedIso.workspace) !== expectedWsNorm ||
          parsedIso.taskToken !== expected.taskToken ||
          regShaMissingOrMismatch) {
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
  if (record.codex_native_callback !== undefined) {
    const direct = record.codex_native_callback;
    const identity = validateControllerIdentity(record.controller_identity, {
      requireExecutionControl: true, requireSessionId: true
    });
    return record.isolated_deputy_dispatch === undefined &&
      direct?.schema_version === 1 && direct.mode === 'CODEX_NATIVE_CURSOR' &&
      SHA256_RE.test(direct.manifest_sha256 || '') && SHA256_RE.test(direct.previous_hooks_sha256 || '') &&
      identity.ok && identity.normalized.client_kind === 'codex' &&
      identity.normalized.session_id === record.codex_thread_id &&
      controllerIdentityEqual(record.controller_identity, record.origin_controller);
  }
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

// A native Codex callback is authorized by the exact local task manifest, not
// by an invented AGY deputy or a caller's claim about a previous hook.
function assertCodexNativeAuthority(record, root) {
  const direct = record.codex_native_callback;
  if (!direct) return;
  const file = path.join(root, 'dispatch-plans', record.task_token + '.json');
  const manifest = readBoundedJsonNoSymlink(file, 18000, 'CODEX_HOOK_MANIFEST_INVALID_NO_SEND');
  const m = manifest.value;
  if (!manifest.exists || sha256Hex(manifest.rawBytes) !== direct.manifest_sha256 ||
      m?.task_id !== record.task_id || m?.task_token !== record.task_token ||
      m?.plan_token !== record.plan_token || m?.mode !== 'Plan' ||
      (m?.executor || 'cursor') !== 'cursor' ||
      normalizeWorkspace(m?.workspace) !== normalizeWorkspace(record.workspace) ||
      m?.worker_id !== record.worker_id || m?.codex_thread_id !== record.codex_thread_id ||
      m?.isolated_deputy_dispatch !== undefined ||
      m?.isolated_codex_callback?.schema_version !== 1 ||
      m?.isolated_codex_callback?.previous_hooks_sha256 !== direct.previous_hooks_sha256 ||
      !controllerIdentityEqual(m?.controller_identity, record.controller_identity)) {
    fail('CODEX_HOOK_MANIFEST_MISMATCH_NO_SEND');
  }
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
  assertCodexNativeAuthority(registration, resolvedRoot);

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

function provisionTransactionPath(dataRoot, taskToken) {
  if (!TOKEN_RE.test(taskToken || '')) fail('ISOLATED_HOOK_TASK_TOKEN_INVALID_NO_SEND');
  return path.join(dataRoot, 'state', 'isolated-hook-bindings', 'transactions', taskToken + '.json');
}

function readBoundedJsonNoSymlink(filePath, maxBytes, invalidCode) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, value: null, raw: null, rawBytes: null };
    fail(invalidCode);
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maxBytes) {
    fail(invalidCode);
  }
  const rawBytes = fs.readFileSync(filePath);
  if (rawBytes.length === 0 || rawBytes.length > maxBytes) {
    fail(invalidCode);
  }
  const raw = rawBytes.toString('utf8');
  try {
    return { exists: true, value: JSON.parse(raw), raw, rawBytes };
  } catch {
    fail(invalidCode);
  }
}

function writeAtomicJsonNoSymlink(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const isBuf = Buffer.isBuffer(value);
  const serialized = isBuf ? value : (typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    if (isBuf) fs.writeFileSync(fd, serialized);
    else fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(temp, filePath);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}

function acquireExclusiveLock(lockFile, metadata) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = JSON.stringify({
    schema_version: 1,
    pid: process.pid,
    nonce,
    created_at: new Date().toISOString(),
    ...metadata
  }, null, 2) + '\n';
  let fd;
  try {
    fd = fs.openSync(lockFile, 'wx', 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') fail('ISOLATED_HOOK_WRITER_BUSY_NO_SEND');
    throw error;
  }
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return {
    release() {
      try {
        const stat = fs.lstatSync(lockFile);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024) return;
        const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (parsed?.nonce === nonce) fs.unlinkSync(lockFile);
      } catch {}
    }
  };
}

function assertRealDirectoryNoSymlink(dirPath, errorCode) {
  if (typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) fail(errorCode);
  let stat;
  try {
    stat = fs.lstatSync(dirPath);
  } catch {
    fail(errorCode);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(errorCode);
  let real;
  try {
    real = fs.realpathSync.native(dirPath);
  } catch {
    fail(errorCode);
  }
  if (normalizeWorkspace(real) !== normalizeWorkspace(dirPath)) fail(errorCode);
  return real;
}

function assertUniqueRegisteredWorkspace(workspace, resolvedRoot, registryView) {
  const wsReal = assertRealDirectoryNoSymlink(workspace, 'ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND');
  const wsNorm = normalizeWorkspace(workspace);
  const view = registryView || workspaceRegistry.forRoot(resolvedRoot);
  const wsId = view.workspaceIdFor(workspace);
  if (!wsId) fail('ISOLATED_HOOK_WORKSPACE_NOT_REGISTERED_NO_SEND');
  const matchingIds = [];
  for (const id of view.workspaceIds()) {
    const candidate = view.workspacePath(id);
    if (!candidate) continue;
    const candReal = resolveExistingPrefixRealpath(candidate);
    if (isSameOrDescendantPath(workspace, candidate) ||
        isSameOrDescendantPath(candidate, workspace) ||
        isSameOrDescendantPath(wsReal, candReal) ||
        isSameOrDescendantPath(candReal, wsReal)) {
      matchingIds.push(id);
    }
  }
  if (matchingIds.length !== 1 || matchingIds[0] !== wsId ||
      normalizeWorkspace(view.workspacePath(wsId)) !== wsNorm) {
    fail('ISOLATED_HOOK_WORKSPACE_NOT_UNIQUE_NO_SEND');
  }
  const descriptor = view.describe(wsId);
  if (descriptor?.kind === 'worktree') {
    const issues = view.validateWorkspaceBinding(workspace);
    if (Array.isArray(issues) && issues.length > 0) {
      fail('ISOLATED_HOOK_WORKSPACE_NOT_REGISTERED_NO_SEND');
    }
  }
  return { wsId, wsReal, wsNorm, descriptor };
}

function assertNoActiveOrUnknownWriters(resolvedRoot, taskToken, { checkRuntimeQuiescence = true } = {}) {
  const lockCandidates = [
    path.join(resolvedRoot, 'state', 'worker-pool', '.pool.lock'),
    path.join(resolvedRoot, 'state', 'cursor-wake-binding.json.lock'),
    path.join(resolvedRoot, 'state', 'cursor-wake-bindings', taskToken + '.json.lock'),
    runtimeQuiescence.lockPath(resolvedRoot)
  ];
  for (const lockFile of lockCandidates) {
    try {
      fs.lstatSync(lockFile);
      fail('ISOLATED_HOOK_WRITER_BUSY_NO_SEND');
    } catch (error) {
      if (error?.code === 'ISOLATED_HOOK_WRITER_BUSY_NO_SEND') throw error;
      if (error?.code !== 'ENOENT') fail('ISOLATED_HOOK_WRITER_BUSY_NO_SEND');
    }
  }
  if (!checkRuntimeQuiescence) return;
  let status;
  try {
    status = runtimeQuiescence.inspect(resolvedRoot);
  } catch {
    fail('ISOLATED_HOOK_WRITER_ACTIVE_OR_UNKNOWN_NO_SEND');
  }
  if (status.state !== 'OPEN') fail('ISOLATED_HOOK_RUNTIME_QUIESCING_NO_SEND');
  if (status.admission_lock !== 'ABSENT' ||
      status.shared_ui_lock_file !== 'ABSENT' ||
      (process.platform === 'win32' && status.shared_ui_lease !== 'ABSENT')) {
    fail('ISOLATED_HOOK_WRITER_BUSY_NO_SEND');
  }
  if (status.active_send_records > 0 || status.unreadable_send_records > 0 ||
      status.running_receiver_claims > 0 || status.unreadable_receiver_claims > 0 ||
      status.active_agy_executions > 0 || status.unreadable_agy_executions > 0 ||
      status.unmatched_send_intents > 0 || status.unreadable_send_intents > 0) {
    fail('ISOLATED_HOOK_WRITER_ACTIVE_OR_UNKNOWN_NO_SEND');
  }
}

function scanPoolDirBounded(dirPath) {
  let names;
  try {
    names = fs.readdirSync(dirPath).filter((n) => n.endsWith('.json')).sort();
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    fail('ISOLATED_HOOK_POOL_STATE_UNREADABLE_NO_SEND');
  }
  const records = [];
  for (const name of names) {
    const read = readBoundedJsonNoSymlink(
      path.join(dirPath, name),
      256 * 1024,
      'ISOLATED_HOOK_POOL_STATE_UNREADABLE_NO_SEND'
    );
    if (read.exists) records.push(read.value);
  }
  return records;
}

function assertExclusivePoolAndLease(resolvedRoot, wsNorm, candidateRecord, {
  requirePoolResource = true,
  requireActiveLease = true
} = {}) {
  const poolCfgPresent = fs.existsSync(poolStore.configPath(resolvedRoot));
  if (!poolCfgPresent) {
    if (requirePoolResource) fail('ISOLATED_HOOK_POOL_REQUIRED_NO_SEND');
  } else {
    let poolCfg;
    try {
      poolCfg = poolStore.readConfig(resolvedRoot);
    } catch {
      fail('ISOLATED_HOOK_POOL_STATE_UNREADABLE_NO_SEND');
    }
    const resources = Array.isArray(poolCfg?.resources) ? poolCfg.resources : [];
    const matching = resources.filter((r) =>
      normalizeWorkspace(r.workspace_path) === wsNorm ||
      r.worker_id === candidateRecord.worker_id
    );
    if (matching.length !== 1) fail('ISOLATED_HOOK_RESOURCE_CONFLICT_NO_SEND');
    const res = matching[0];
    if (normalizeWorkspace(res.workspace_path) !== wsNorm ||
        res.worker_id !== candidateRecord.worker_id ||
        res.controller_id !== candidateRecord.controller_id ||
        !poolContract.supportsExecutor(res, 'cursor')) {
      fail('ISOLATED_HOOK_RESOURCE_CONFLICT_NO_SEND');
    }
    for (const other of resources) {
      if (other.worker_id === res.worker_id) continue;
      if (isSameOrDescendantPath(other.workspace_path, candidateRecord.workspace) ||
          isSameOrDescendantPath(candidateRecord.workspace, other.workspace_path)) {
        fail('ISOLATED_HOOK_RESOURCE_CONFLICT_NO_SEND');
      }
    }
  }

  const rawLeases = scanPoolDirBounded(path.join(resolvedRoot, 'state', 'worker-pool', 'leases'));
  const rawLocks = scanPoolDirBounded(path.join(resolvedRoot, 'state', 'worker-pool', 'workspace-locks'));
  let leases;
  let locks;
  try {
    leases = poolStore.readLeases(resolvedRoot);
    locks = poolStore.readWorkspaceLocks(resolvedRoot);
  } catch {
    fail('ISOLATED_HOOK_POOL_STATE_UNREADABLE_NO_SEND');
  }
  if (rawLeases.length !== leases.length || rawLocks.length !== locks.length) {
    fail('ISOLATED_HOOK_POOL_STATE_UNREADABLE_NO_SEND');
  }

  const matchingLeases = [];
  for (const lease of leases) {
    const sameWs = normalizeWorkspace(lease.workspace_path) === wsNorm;
    const sameWorker = lease.worker_id === candidateRecord.worker_id;
    if (!sameWs && !sameWorker) continue;
    if (['UNKNOWN', 'DRAINING'].includes(lease.state)) {
      fail('ISOLATED_HOOK_LEASE_UNSAFE_NO_SEND');
    }
    if (lease.state === 'SETTLED') continue;
    if (!sameWs || !sameWorker ||
        lease.task_token !== candidateRecord.task_token ||
        lease.task_id !== candidateRecord.task_id ||
        lease.controller_id !== candidateRecord.controller_id ||
        lease.controller_id !== candidateRecord.codex_thread_id ||
        lease.identity_sha256 !== candidateRecord.identity_sha256 ||
        lease.lease_epoch !== candidateRecord.lease_epoch) {
      fail('ISOLATED_HOOK_LEASE_CONFLICT_NO_SEND');
    }
    for (const field of LEASE_TARGET_FIELDS) {
      if (candidateRecord[field] && lease[field] !== candidateRecord[field]) {
        fail('ISOLATED_HOOK_LEASE_CONFLICT_NO_SEND');
      }
    }
    matchingLeases.push(lease);
  }
  if (requireActiveLease && matchingLeases.length !== 1) {
    fail('ISOLATED_HOOK_LEASE_MISSING_OR_AMBIGUOUS_NO_SEND');
  }

  for (const lock of locks) {
    const sameWs = normalizeWorkspace(lock.workspace_path) === wsNorm;
    const sameWorker = lock.worker_id === candidateRecord.worker_id;
    if (!sameWs && !sameWorker) continue;
    if (!sameWs || !sameWorker ||
        lock.task_token !== candidateRecord.task_token ||
        lock.lease_epoch !== candidateRecord.lease_epoch) {
      fail('ISOLATED_HOOK_WORKSPACE_LOCK_CONFLICT_NO_SEND');
    }
    for (const field of LEASE_TARGET_FIELDS) {
      if (candidateRecord[field] && lock[field] && lock[field] !== candidateRecord[field]) {
        fail('ISOLATED_HOOK_WORKSPACE_LOCK_CONFLICT_NO_SEND');
      }
    }
  }

  return { lease: matchingLeases[0] || null };
}

function matchCanonicalStandardLifecycleHooks(parsed, { rawBytes, workspace, adapterSha256 } = {}) {
  if (!Buffer.isBuffer(rawBytes) || rawBytes.length === 0 || rawBytes.length > MAX_MIGRATABLE_HOOKS_BYTES) {
    return null;
  }
  const rawText = rawBytes.toString('utf8');
  if (rawText.charCodeAt(0) === 0xFEFF) return null;
  if (rawText.replace(/\r\n/g, '\n').replace(/\n$/, '') !== CANONICAL_STANDARD_HOOKS_JSON) {
    return null;
  }
  const topKeys = Object.keys(parsed);
  if (parsed.version !== 1 || topKeys.length !== 2 ||
      topKeys[0] !== 'version' || topKeys[1] !== 'hooks' ||
      !parsed.hooks || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks)) {
    return null;
  }
  const hookKeys = Object.keys(parsed.hooks);
  if (hookKeys.length !== HOOK_EVENTS.length ||
      HOOK_EVENTS.some((eventName, idx) => hookKeys[idx] !== eventName)) {
    return null;
  }
  for (const eventName of HOOK_EVENTS) {
    const entries = parsed.hooks[eventName];
    if (!Array.isArray(entries) || entries.length !== 1) return null;
    const entry = entries[0];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const entryKeys = Object.keys(entry);
    if (entryKeys.length !== 2 || entryKeys[0] !== 'command' || entryKeys[1] !== 'timeout') {
      return null;
    }
    if (entry.command !== STANDARD_LIFECYCLE_COMMAND || entry.timeout !== STANDARD_LIFECYCLE_TIMEOUT) {
      return null;
    }
  }

  // Canonical standard three-event lifecycle text matched; verify workspace adapter identity.
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || !SHA256_RE.test(adapterSha256 || '')) {
    fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  }
  const parsedCmd = parseHookCommand(STANDARD_LIFECYCLE_COMMAND, workspace);
  const expectedAdapterPath = path.join(workspace, STANDARD_LIFECYCLE_REL_PATH);
  if (!parsedCmd || parsedCmd.restArgs.length !== 0 ||
      normPlatformPath(parsedCmd.targetPath) !== normPlatformPath(expectedAdapterPath)) {
    fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  }
  assertRealDirectoryNoSymlink(path.join(workspace, 'src'), 'ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  assertRealDirectoryNoSymlink(path.join(workspace, 'src', 'watchers'), 'ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  let adapterDigest;
  try {
    const stat = fs.lstatSync(expectedAdapterPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
    }
    const realAdapter = fs.realpathSync.native(expectedAdapterPath);
    if (normPlatformPath(realAdapter) !== normPlatformPath(expectedAdapterPath)) {
      fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
    }
    adapterDigest = sha256File(realAdapter);
  } catch (error) {
    if (String(error?.code || '').startsWith('ISOLATED_HOOK_')) throw error;
    fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  }
  if (adapterDigest !== adapterSha256) {
    fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
  }
  return {
    kind: 'STANDARD_MIGRATABLE',
    adapterPath: expectedAdapterPath,
    adapterSha256: adapterDigest,
    rawBytes,
    rawSha256: sha256Hex(rawBytes)
  };
}

// Only the explicitly pinned, clean tracked legacy file may be migrated.
// Its old adapter is never invoked or trusted as a runtime.
function matchPinnedCodexLegacyHooks(parsed, { rawBytes, workspace, expectedLegacySha256 } = {}) {
  if (!SHA256_RE.test(expectedLegacySha256 || '') || !Buffer.isBuffer(rawBytes) ||
      rawBytes.length > MAX_MIGRATABLE_HOOKS_BYTES ||
      sha256Hex(rawBytes) !== expectedLegacySha256) return null;
  // Round-trip the original text so duplicate keys or ambiguous encodings
  // cannot hide additional hooks from the parsed-object checks.
  const text = rawBytes.toString('utf8').replace(/\r\n/g, '\n');
  const canonical = JSON.stringify(parsed, null, 2);
  if (!Buffer.from(rawBytes.toString('utf8'), 'utf8').equals(rawBytes) ||
      (text !== canonical && text !== canonical + '\n')) return null;
  if (!parsed || parsed.version !== 1 || Object.keys(parsed).length !== 2 ||
      !parsed.hooks || Object.keys(parsed.hooks).length !== HOOK_EVENTS.length) return null;
  let adapter = null;
  for (const event of HOOK_EVENTS) {
    const entries = parsed.hooks[event];
    if (!Array.isArray(entries) || entries.length !== 1 ||
        Object.keys(entries[0] || {}).some(k => !['command', 'timeout'].includes(k)) ||
        entries[0]?.timeout !== 900) return null;
    const cmd = parseHookCommand(entries[0].command, workspace);
    const tokens = tokenizeShellArgs(entries[0].command);
    if (!cmd || !tokens || !path.isAbsolute(tokens[1] || '') || cmd.restArgs.length ||
        !/[\\/]src[\\/]watchers[\\/]cursor-lifecycle-hook\.js$/i.test(cmd.targetPath)) return null;
    if (adapter && normPlatformPath(adapter) !== normPlatformPath(cmd.targetPath)) return null;
    adapter = cmd.targetPath;
  }
  try {
    const git = args => cp.execFileSync('git', ['-C', workspace, ...args], {
      windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024
    });
    // The provisioning transaction itself holds this exact lock during its
    // second check. No other tracked or untracked changes are permitted.
    const status = git(['status', '--porcelain', '--untracked-files=normal', '--', '.',
      ':(exclude).cursor/hooks.json.lock']).toString();
    const matches = git(['hash-object', '--path=.cursor/hooks.json', '.cursor/hooks.json']).toString().trim() ===
          git(['rev-parse', 'HEAD:.cursor/hooks.json']).toString().trim();
    if (status.length || !matches) return null;
  } catch { return null; }
  return { kind: 'LEGACY_PINNED_MIGRATABLE', adapterPath: adapter, adapterSha256: null,
    rawBytes, rawSha256: expectedLegacySha256 };
}

function classifyExistingHooksConfig(parsed, expectedHooksConfig, options = {}) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
  }
  if (JSON.stringify(parsed) === JSON.stringify(expectedHooksConfig)) {
    return { kind: 'IDENTICAL' };
  }
  const pinnedLegacy = matchPinnedCodexLegacyHooks(parsed, options);
  if (pinnedLegacy) return pinnedLegacy;
  const standardMatch = matchCanonicalStandardLifecycleHooks(parsed, options);
  if (standardMatch) {
    return standardMatch;
  }
  const topKeys = Object.keys(parsed);
  if (parsed.version !== 1 || topKeys.some((k) => k !== 'version' && k !== 'hooks') ||
      !parsed.hooks || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks)) {
    fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
  }
  const hookKeys = Object.keys(parsed.hooks);
  if (hookKeys.some((k) => !HOOK_EVENTS.includes(k))) {
    fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
  }
  for (const eventName of HOOK_EVENTS) {
    const entries = parsed.hooks[eventName];
    if (entries === undefined) continue;
    if (!Array.isArray(entries) || entries.length > 1) {
      fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
    }
    if (entries.length === 1) {
      const entry = entries[0];
      const cmd = entry?.command;
      if (typeof cmd !== 'string') fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
      const expectedEntry = expectedHooksConfig.hooks[eventName][0];
      const parsedCmd = parseHookCommand(cmd, '.');
      const expectedCmd = parseHookCommand(expectedEntry.command, '.');
      if (!parsedCmd || !expectedCmd ||
          path.basename(parsedCmd.targetPath).toLowerCase() !==
          path.basename(expectedCmd.targetPath).toLowerCase()) {
        fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
      }
      if (Object.keys(entry).some((k) => k !== 'command' && k !== 'timeout')) {
        fail('ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
      }
    }
  }
  fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
}

function resolveProvisionNowIso(nowOption) {
  const raw = typeof nowOption === 'function' ? nowOption() : nowOption;
  if (raw instanceof Date && Number.isFinite(raw.getTime())) return raw.toISOString();
  if (typeof raw === 'number' && Number.isFinite(raw)) return new Date(raw).toISOString();
  if (typeof raw === 'string' && Number.isFinite(Date.parse(raw))) return new Date(Date.parse(raw)).toISOString();
  return new Date().toISOString();
}

/**
 * Explicitly, idempotently, and transactionally provision an isolated
 * workspace `.cursor/hooks.json` and `DATA_ROOT` hook binding registration.
 * Fails closed on any ambiguity, unsafe merge, active writer, or conflict.
 */
function provisionIsolatedHookBinding({
  confirm = null,
  execute = undefined,
  dataRoot,
  workspace,
  registration,
  productionRoot = DEFAULT_PRODUCTION_DATA_ROOT,
  trustedRepo = undefined,
  registryView = undefined,
  verifyPinnedRuntimeFn = verifyPinnedRuntime,
  now = () => new Date(),
  requirePoolResource = true,
  requireActiveLease = true,
  requireTaskBinding = false,
  checkRuntimeQuiescence = true
} = {}) {
  if (execute === false || (execute !== true && confirm !== 'PROVISION_ISOLATED_HOOK_BINDING')) {
    fail('ISOLATED_HOOK_PROVISION_OPT_IN_REQUIRED_NO_SEND');
  }
  if (!registration || typeof registration !== 'object' || Array.isArray(registration)) {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  for (const field of CALLER_CALLBACK_CLAIM_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(registration, field)) {
      fail('ISOLATED_HOOK_CALLER_CLAIM_FORBIDDEN_NO_SEND');
    }
  }

  const resolvedRoot = assertIsolatedHookDataRoot(dataRoot, { productionRoot });
  const { wsReal, wsNorm } = assertUniqueRegisteredWorkspace(workspace, resolvedRoot, registryView);

  const candidateRecord = { ...registration };
  const suppliedRegSha = candidateRecord.registration_sha256;
  delete candidateRecord.registration_sha256;
  if (!validateRegistrationShape(candidateRecord) ||
      normPlatformPath(candidateRecord.data_root) !== normPlatformPath(resolvedRoot) ||
      normalizeWorkspace(candidateRecord.workspace) !== wsNorm) {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  if (candidateRecord.codex_native_callback) {
    assertCodexNativeAuthority(candidateRecord, resolvedRoot);
  } else if (candidateRecord.controller_identity?.client_kind !== 'agy-cli' ||
      candidateRecord.origin_controller?.client_kind !== 'codex' ||
      candidateRecord.controller_identity.logical_controller_id !==
        candidateRecord.origin_controller.logical_controller_id ||
      candidateRecord.controller_identity.session_id === candidateRecord.origin_controller.session_id ||
      candidateRecord.origin_controller.session_id !== candidateRecord.codex_thread_id) {
    fail('ISOLATED_HOOK_IDENTITY_CONFLICT_NO_SEND');
  }
  const expectedHooksFile = path.join(wsReal, '.cursor', 'hooks.json');
  if (normPlatformPath(candidateRecord.hooks_file) !== normPlatformPath(expectedHooksFile)) {
    fail('ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND');
  }
  const computedRegSha = computeRegistrationSha256(candidateRecord);
  if (suppliedRegSha !== undefined && suppliedRegSha !== computedRegSha) {
    fail('ISOLATED_HOOK_REGISTRATION_SHA_MISMATCH_NO_SEND');
  }

  const taskLockFile = path.join(resolvedRoot, 'state', 'isolated-hook-bindings', candidateRecord.task_token + '.lock');
  const taskLock = acquireExclusiveLock(taskLockFile, {
    operation: 'PROVISION_ISOLATED_HOOK_BINDING',
    task_token: candidateRecord.task_token,
    workspace: wsReal
  });

  try {
    assertNoActiveOrUnknownWriters(resolvedRoot, candidateRecord.task_token, { checkRuntimeQuiescence });

    if (sha256File(candidateRecord.hook_adapter) !== candidateRecord.adapter_sha256 ||
        sha256File(candidateRecord.consumer) !== candidateRecord.consumer_sha256) {
      fail('ISOLATED_HOOK_RUNTIME_FILE_MISMATCH_NO_SEND');
    }
    const effectiveTrustedRepo = trustedRepo !== undefined
      ? trustedRepo
      : workspaceRegistry.workspacePath('multiagent-loop');
    const verifiedRuntime = verifyPinnedRuntimeFn(
      candidateRecord.runtime_root,
      candidateRecord.runtime_commit,
      candidateRecord.hook_adapter,
      effectiveTrustedRepo
    );
    if (!verifiedRuntime ||
        normPlatformPath(verifiedRuntime.consumer) !== normPlatformPath(candidateRecord.consumer) ||
        verifiedRuntime.consumer_sha256 !== candidateRecord.consumer_sha256 ||
        verifiedRuntime.consumer_sha256 !== candidateRecord.runtime_consumer_sha256 ||
        verifiedRuntime.adapter_sha256 !== candidateRecord.adapter_sha256) {
      fail('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
    }

    assertExclusivePoolAndLease(resolvedRoot, wsNorm, candidateRecord, {
      requirePoolResource,
      requireActiveLease
    });

    const fullRecord = { ...candidateRecord, registration_sha256: computedRegSha };
    const serializedRegistration = JSON.stringify(fullRecord, null, 2) + '\n';
    const expectedRegShaHex = sha256Hex(serializedRegistration);
    const expectedHooksConfig = buildIsolatedHookConfig(candidateRecord.hook_adapter, {
      dataRoot: resolvedRoot,
      workspace: wsReal,
      taskToken: candidateRecord.task_token,
      registrationSha256: computedRegSha,
      productionRoot
    });
    const expectedHooksText = JSON.stringify(expectedHooksConfig, null, 2) + '\n';
    const expectedHooksSha256 = sha256Hex(expectedHooksText);

    const regFile = registrationPath(resolvedRoot, candidateRecord.task_token);
    const existingReg = readBoundedJsonNoSymlink(regFile, 128 * 1024, 'ISOLATED_HOOK_REGISTRATION_CONFLICT_NO_SEND');
    if (existingReg.exists && existingReg.raw !== serializedRegistration) {
      fail('ISOLATED_HOOK_REGISTRATION_CONFLICT_NO_SEND');
    }

    const txFile = provisionTransactionPath(resolvedRoot, candidateRecord.task_token);
    const existingTx = readBoundedJsonNoSymlink(txFile, 128 * 1024, 'ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
    // An unresolved transaction must not be reclassified as a new configuration.
    if (existingTx.exists && existingTx.value?.state !== 'PROVISIONED') {
      fail('ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
    }

    const hooksDir = path.join(wsReal, '.cursor');
    let hooksDirPreexisted = false;
    try {
      fs.lstatSync(hooksDir);
      hooksDirPreexisted = true;
      assertRealDirectoryNoSymlink(hooksDir, 'ISOLATED_HOOK_DIR_UNSAFE_NO_SEND');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    let hooksNeedsWrite = true;
    let hooksNeedsMigration = false;
    let previousHooksBytes = null;
    let previousHooksSha256 = null;
    let previousHooksAdapterPath = null;
    let previousHooksAdapterSha256 = null;
    let previousHooksMode = 'STANDARD_LIFECYCLE';
    const legacyOptions = candidateRecord.codex_native_callback
      ? { expectedLegacySha256: candidateRecord.codex_native_callback.previous_hooks_sha256 } : {};
    if (candidateRecord.codex_native_callback && !hooksDirPreexisted) {
      fail('CODEX_HOOK_PREVIOUS_CONFIG_MISSING_NO_SEND');
    }
    if (hooksDirPreexisted) {
      const existingHooks = readBoundedJsonNoSymlink(
        expectedHooksFile,
        256 * 1024,
        'ISOLATED_HOOK_CONFIG_UNSAFE_NO_SEND'
      );
      if (candidateRecord.codex_native_callback && !existingHooks.exists) {
        fail('CODEX_HOOK_PREVIOUS_CONFIG_MISSING_NO_SEND');
      }
      if (existingHooks.exists) {
        const hooksClass = classifyExistingHooksConfig(existingHooks.value, expectedHooksConfig, {
          rawBytes: existingHooks.rawBytes,
          workspace: wsReal,
          adapterSha256: candidateRecord.adapter_sha256,
          ...legacyOptions
        });
        if (candidateRecord.codex_native_callback &&
            !['IDENTICAL', 'LEGACY_PINNED_MIGRATABLE'].includes(hooksClass.kind)) {
          fail('CODEX_HOOK_PREVIOUS_CONFIG_MISMATCH_NO_SEND');
        }
        if (hooksClass.kind === 'IDENTICAL') {
          if (candidateRecord.codex_native_callback && !existingTx.exists) {
            fail('CODEX_HOOK_PROVISION_HISTORY_REQUIRED_NO_SEND');
          }
          hooksNeedsWrite = false;
        } else if (['STANDARD_MIGRATABLE', 'LEGACY_PINNED_MIGRATABLE'].includes(hooksClass.kind)) {
          previousHooksMode = hooksClass.kind === 'LEGACY_PINNED_MIGRATABLE'
            ? 'LEGACY_PINNED_LIFECYCLE' : 'STANDARD_LIFECYCLE';
          hooksNeedsWrite = true;
          hooksNeedsMigration = true;
          previousHooksBytes = hooksClass.rawBytes;
          previousHooksSha256 = hooksClass.rawSha256;
          previousHooksAdapterPath = hooksClass.adapterPath;
          previousHooksAdapterSha256 = hooksClass.adapterSha256;
        } else {
          fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
        }
      }
    }

    if (existingTx.exists) {
      const tx = existingTx.value;
      if (tx?.schema_version !== 1 ||
          tx.mode !== 'ISOLATED_CALLBACK_PROVISION' ||
          tx.state !== 'PROVISIONED' ||
          tx.no_retry !== true ||
          tx.registration_sha256 !== computedRegSha ||
          tx.hooks_sha256 !== expectedHooksSha256 ||
          normPlatformPath(tx.data_root) !== normPlatformPath(resolvedRoot) ||
          normalizeWorkspace(tx.workspace) !== wsNorm ||
          tx.task_id !== candidateRecord.task_id ||
          tx.task_token !== candidateRecord.task_token ||
          tx.worker_id !== candidateRecord.worker_id ||
          tx.controller_id !== candidateRecord.controller_id ||
          tx.lease_epoch !== candidateRecord.lease_epoch) {
        fail('ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
      }
      if (tx.hooks_migrated === true) {
        if (tx.previous_hooks_present !== true ||
            !SHA256_RE.test(tx.previous_hooks_sha256 || '') ||
            typeof tx.previous_hooks_bytes_base64 !== 'string' ||
            !tx.previous_hooks_bytes_base64.length ||
            sha256Hex(Buffer.from(tx.previous_hooks_bytes_base64, 'base64')) !== tx.previous_hooks_sha256) {
          fail('ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
        }
      }
      if (!existingReg.exists || hooksNeedsWrite) {
        fail('ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
      }
      readIsolatedHookRegistration(resolvedRoot, candidateRecord.task_token, { productionRoot });
      verifyWorkspaceIsolatedHookConfig(wsReal, candidateRecord.hook_adapter, {
        dataRoot: resolvedRoot,
        workspace: wsReal,
        taskToken: candidateRecord.task_token,
        registrationSha256: computedRegSha
      }, { productionRoot, requireRegistrationSha256: true });
      if (requireTaskBinding) {
        validateIsolatedHookContext({
          dataRoot: resolvedRoot,
          workspace: wsReal,
          taskToken: candidateRecord.task_token,
          registrationSha256: computedRegSha,
          consumerPath: candidateRecord.consumer,
          installedAdapter: candidateRecord.hook_adapter,
          trustedRepo: effectiveTrustedRepo,
          verifyPinnedRuntimeFn,
          productionRoot,
          requireHooksConfig: true
        });
      }
      const txSha = sha256Hex(existingTx.raw);
      return {
        ok: true,
        code: 'ISOLATED_HOOK_ALREADY_PROVISIONED',
        created: false,
        idempotent: true,
        data_root: resolvedRoot,
        workspace: wsReal,
        task_id: candidateRecord.task_id,
        task_token: candidateRecord.task_token,
        plan_token: candidateRecord.plan_token,
        worker_id: candidateRecord.worker_id,
        controller_id: candidateRecord.controller_id,
        lease_epoch: candidateRecord.lease_epoch,
        registration_file: regFile,
        registration_sha256: computedRegSha,
        hooks_file: expectedHooksFile,
        hooks_sha256: expectedHooksSha256,
        transaction_file: txFile,
        transaction_sha256: txSha,
        registration_created: false,
        hooks_created: false,
        hooks_migrated: false,
        ...(tx.hooks_migrated === true && tx.previous_hooks_sha256
          ? { previous_hooks_sha256: tx.previous_hooks_sha256 }
          : {}),
        task_binding_state: requireTaskBinding ? 'ARMED_VERIFIED' : 'PENDING_ARMED_BINDING',
        callback_verified: false,
        real_cursor_receipt_claimed: false
      };
    }

    for (const rel of [
      path.join('dispatches', candidateRecord.task_token + '.json'),
      path.join('state', 'dispatch-auto', candidateRecord.task_token + '.json'),
      path.join('state', 'dispatch-auto-runtime', candidateRecord.task_token + '.json'),
      path.join('state', 'cursor-focus-free', candidateRecord.task_token + '.json')
    ]) {
      try {
        fs.lstatSync(path.join(resolvedRoot, rel));
        fail('ISOLATED_HOOK_TASK_ALREADY_ATTEMPTED_NO_SEND');
      } catch (error) {
        if (error?.code === 'ISOLATED_HOOK_TASK_ALREADY_ATTEMPTED_NO_SEND') throw error;
        if (error?.code !== 'ENOENT') fail('ISOLATED_HOOK_TASK_ALREADY_ATTEMPTED_NO_SEND');
      }
    }

    if (!hooksDirPreexisted) {
      fs.mkdirSync(hooksDir, { recursive: true });
      assertRealDirectoryNoSymlink(hooksDir, 'ISOLATED_HOOK_DIR_UNSAFE_NO_SEND');
    }

    const hooksLock = acquireExclusiveLock(path.join(hooksDir, 'hooks.json.lock'), {
      operation: 'PROVISION_ISOLATED_HOOK_CONFIG',
      task_token: candidateRecord.task_token,
      workspace: wsReal
    });

    let regCreated = false;
    let hooksCreated = false;
    let hooksMigrated = false;
    let hooksConflict = false;
    const nowIso = resolveProvisionNowIso(now);
    const intentTx = {
      schema_version: 1,
      mode: 'ISOLATED_CALLBACK_PROVISION',
      state: 'PROVISION_INTENT',
      no_retry: true,
      data_root: resolvedRoot,
      workspace: wsReal,
      task_id: candidateRecord.task_id,
      task_token: candidateRecord.task_token,
      plan_token: candidateRecord.plan_token,
      worker_id: candidateRecord.worker_id,
      controller_id: candidateRecord.controller_id,
      identity_sha256: candidateRecord.identity_sha256,
      lease_epoch: candidateRecord.lease_epoch,
      registration_file: regFile,
      registration_sha256: computedRegSha,
      hooks_file: expectedHooksFile,
      hooks_sha256: expectedHooksSha256,
      previous_registration_present: existingReg.exists,
      previous_hooks_present: hooksNeedsMigration ? true : !hooksNeedsWrite,
      ...(hooksNeedsMigration ? {
        hooks_migration: true,
        previous_hooks_mode: previousHooksMode,
        previous_hooks_sha256: previousHooksSha256,
        previous_hooks_size: previousHooksBytes.length,
        previous_hooks_bytes_base64: previousHooksBytes.toString('base64'),
        previous_hooks_adapter_path: previousHooksAdapterPath,
        previous_hooks_adapter_sha256: previousHooksAdapterSha256
      } : {}),
      callback_verified: false,
      real_cursor_receipt_claimed: false,
      created_at: nowIso
    };

    try {
      const recheckHooks = readBoundedJsonNoSymlink(
        expectedHooksFile,
        256 * 1024,
        'ISOLATED_HOOK_CONFIG_UNSAFE_NO_SEND'
      );
      if (hooksNeedsMigration) {
        if (!recheckHooks.exists || sha256Hex(recheckHooks.rawBytes) !== previousHooksSha256) {
          fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
        }
        const recheckClass = classifyExistingHooksConfig(recheckHooks.value, expectedHooksConfig, {
          rawBytes: recheckHooks.rawBytes,
          workspace: wsReal,
          adapterSha256: candidateRecord.adapter_sha256,
          ...legacyOptions
        });
        if (!['STANDARD_MIGRATABLE', 'LEGACY_PINNED_MIGRATABLE'].includes(recheckClass.kind)) {
          fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
        }
      } else if (recheckHooks.exists) {
        const recheckClass = classifyExistingHooksConfig(recheckHooks.value, expectedHooksConfig, {
          rawBytes: recheckHooks.rawBytes,
          workspace: wsReal,
          adapterSha256: candidateRecord.adapter_sha256
        });
        if (recheckClass.kind !== 'IDENTICAL') {
          fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
        }
        hooksNeedsWrite = false;
      } else {
        hooksNeedsWrite = true;
      }

      fs.mkdirSync(path.dirname(txFile), { recursive: true });
      try {
        const txFd = fs.openSync(txFile, 'wx', 0o600);
        try {
          fs.writeFileSync(txFd, JSON.stringify(intentTx, null, 2) + '\n', 'utf8');
          fs.fsyncSync(txFd);
        } finally {
          fs.closeSync(txFd);
        }
      } catch (error) {
        if (error?.code === 'EEXIST') fail('ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND');
        throw error;
      }

      try {
        const regWrite = writeIsolatedHookRegistration(resolvedRoot, candidateRecord, { productionRoot });
        regCreated = regWrite.created === true;

        if (hooksNeedsWrite) {
          if (hooksNeedsMigration) {
            let preReplace;
            try {
              preReplace = readBoundedJsonNoSymlink(
                expectedHooksFile,
                MAX_MIGRATABLE_HOOKS_BYTES,
                'ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND'
              );
            } catch (error) {
              hooksConflict = true;
              throw error;
            }
            if (!preReplace.exists || sha256Hex(preReplace.rawBytes) !== previousHooksSha256) {
              hooksConflict = true;
              fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
            }
            writeAtomicJsonNoSymlink(expectedHooksFile, expectedHooksText);
            hooksMigrated = true;
          } else {
            let hooksFd;
            try {
              hooksFd = fs.openSync(expectedHooksFile, 'wx', 0o600);
            } catch (error) {
              if (error?.code === 'EEXIST') fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
              throw error;
            }
            try {
              fs.writeFileSync(hooksFd, expectedHooksText, 'utf8');
              fs.fsyncSync(hooksFd);
            } finally {
              fs.closeSync(hooksFd);
            }
            hooksCreated = true;
          }
        }

        const verifiedReg = readIsolatedHookRegistration(resolvedRoot, candidateRecord.task_token, {
          productionRoot
        });
        if (verifiedReg.registration.registration_sha256 !== computedRegSha) {
          fail('ISOLATED_HOOK_REGISTRATION_SHA_MISMATCH_NO_SEND');
        }
        verifyWorkspaceIsolatedHookConfig(wsReal, candidateRecord.hook_adapter, {
          dataRoot: resolvedRoot,
          workspace: wsReal,
          taskToken: candidateRecord.task_token,
          registrationSha256: computedRegSha
        }, { productionRoot, requireRegistrationSha256: true });
        if ((hooksCreated || hooksMigrated) &&
            sha256File(expectedHooksFile) !== expectedHooksSha256) {
          hooksConflict = true;
          fail('ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND');
        }

        if (requireTaskBinding) {
          validateIsolatedHookContext({
            dataRoot: resolvedRoot,
            workspace: wsReal,
            taskToken: candidateRecord.task_token,
            registrationSha256: computedRegSha,
            consumerPath: candidateRecord.consumer,
            installedAdapter: candidateRecord.hook_adapter,
            trustedRepo: effectiveTrustedRepo,
            verifyPinnedRuntimeFn,
            productionRoot,
            requireHooksConfig: true
          });
        }

        const completedAt = resolveProvisionNowIso(now);
        const committedTx = {
          ...intentTx,
          state: 'PROVISIONED',
          registration_created: regCreated,
          hooks_created: hooksCreated,
          hooks_migrated: hooksMigrated,
          task_binding_state: requireTaskBinding ? 'ARMED_VERIFIED' : 'PENDING_ARMED_BINDING',
          completed_at: completedAt
        };
        const txText = JSON.stringify(committedTx, null, 2) + '\n';
        writeAtomicJsonNoSymlink(txFile, txText);

        return {
          ok: true,
          code: 'ISOLATED_HOOK_PROVISIONED',
          created: true,
          idempotent: false,
          data_root: resolvedRoot,
          workspace: wsReal,
          task_id: candidateRecord.task_id,
          task_token: candidateRecord.task_token,
          plan_token: candidateRecord.plan_token,
          worker_id: candidateRecord.worker_id,
          controller_id: candidateRecord.controller_id,
          lease_epoch: candidateRecord.lease_epoch,
          registration_file: regFile,
          registration_sha256: computedRegSha,
          hooks_file: expectedHooksFile,
          hooks_sha256: expectedHooksSha256,
          transaction_file: txFile,
          transaction_sha256: sha256Hex(txText),
          registration_created: regCreated,
          hooks_created: hooksCreated,
          hooks_migrated: hooksMigrated,
          ...(hooksMigrated ? { previous_hooks_sha256: previousHooksSha256 } : {}),
          task_binding_state: committedTx.task_binding_state,
          callback_verified: false,
          real_cursor_receipt_claimed: false
        };
      } catch (error) {
        const errorCode = String(error?.code || error?.message || 'ISOLATED_HOOK_PROVISION_FAILED_NO_SEND');
        let rollbackError = null;
        let hooksRestored = false;
        let outcomeUnknown = hooksConflict;
        try {
          if (hooksCreated) {
            const hStat = fs.lstatSync(expectedHooksFile);
            if (!hStat.isFile() || hStat.isSymbolicLink() ||
                sha256File(expectedHooksFile) !== expectedHooksSha256) {
              throw new Error('HOOKS_ROLLBACK_HASH_MISMATCH');
            }
            fs.unlinkSync(expectedHooksFile);
          } else if (hooksMigrated) {
            const hStat = fs.lstatSync(expectedHooksFile);
            if (!hStat.isFile() || hStat.isSymbolicLink() ||
                sha256File(expectedHooksFile) !== expectedHooksSha256) {
              throw new Error('HOOKS_ROLLBACK_HASH_MISMATCH');
            }
            writeAtomicJsonNoSymlink(expectedHooksFile, previousHooksBytes);
            if (sha256File(expectedHooksFile) !== previousHooksSha256) {
              throw new Error('HOOKS_RESTORE_HASH_MISMATCH');
            }
            hooksRestored = true;
          }
          if (regCreated) {
            const rStat = fs.lstatSync(regFile);
            if (!rStat.isFile() || rStat.isSymbolicLink() ||
                sha256File(regFile) !== expectedRegShaHex) {
              throw new Error('REGISTRATION_ROLLBACK_HASH_MISMATCH');
            }
            fs.unlinkSync(regFile);
          }
        } catch (rbErr) {
          outcomeUnknown = true;
          rollbackError = String(rbErr?.message || rbErr).slice(0, 160);
        }
        try {
          const failedAt = resolveProvisionNowIso(now);
          writeAtomicJsonNoSymlink(txFile, {
            ...intentTx,
            state: outcomeUnknown
              ? 'PROVISION_OUTCOME_UNKNOWN_NO_RETRY'
              : 'PROVISION_FAILED_ROLLED_BACK_NO_SEND',
            error_code: errorCode.slice(0, 120),
            ...(rollbackError ? { rollback_error: rollbackError } : {}),
            registration_created: regCreated,
            hooks_created: hooksCreated,
            hooks_migrated: hooksMigrated,
            ...(hooksMigrated ? { hooks_restored: hooksRestored } : {}),
            failed_at: failedAt
          });
        } catch {}
        if (error && typeof error === 'object') error.no_retry = true;
        throw error;
      }
    } finally {
      hooksLock.release();
    }
  } finally {
    taskLock.release();
  }
}

// Restore only the exact preserved configuration after all ownership has
// ended. An interrupted restore leaves a durable intent for inspection.
function restoreCodexNativeHook({ dataRoot, taskToken, confirm, productionRoot = DEFAULT_PRODUCTION_DATA_ROOT } = {}) {
  if (confirm !== 'RESTORE_CODEX_NATIVE_HOOK') fail('CODEX_HOOK_RESTORE_CONFIRMATION_REQUIRED_NO_SEND');
  const root = assertIsolatedHookDataRoot(dataRoot, { productionRoot });
  const { registration: reg } = readIsolatedHookRegistration(root, taskToken, { productionRoot });
  if (!reg.codex_native_callback) fail('CODEX_HOOK_RESTORE_AUTHORITY_INVALID_NO_SEND');
  assertCodexNativeAuthority(reg, root);
  assertUniqueRegisteredWorkspace(reg.workspace, root);
  if (normPlatformPath(reg.hooks_file) !== normPlatformPath(path.join(reg.workspace, '.cursor', 'hooks.json'))) {
    fail('CODEX_HOOK_RESTORE_CONFIG_INVALID_NO_SEND');
  }
  const taskLock = acquireExclusiveLock(path.join(root, 'state', 'isolated-hook-bindings', taskToken + '.lock'), {
    operation: 'RESTORE_CODEX_NATIVE_HOOK', task_token: taskToken
  });
  let hookLock;
  try {
    assertNoActiveOrUnknownWriters(root, taskToken);
    return poolStore.withPoolTransaction(root, { operation: 'RESTORE_CODEX_NATIVE_HOOK', task_token: taskToken }, () => {
    const same = x => normalizeWorkspace(x.workspace_path) === normalizeWorkspace(reg.workspace) ||
      x.worker_id === reg.worker_id;
    if (poolStore.readLeases(root).some(same) || poolStore.readWorkspaceLocks(root).some(same)) {
      fail('CODEX_HOOK_RESTORE_WRITER_PRESENT_NO_SEND');
    }
    const binding = bindingStore.readTaskBinding(root, taskToken);
    const sent = ['dispatches', path.join('state', 'dispatch-auto'), path.join('state', 'dispatch-auto-runtime')]
      .some(dir => fs.existsSync(path.join(root, dir, taskToken + '.json')));
    if (sent && (!binding || binding.state !== 'SETTLED' || binding.task_id !== reg.task_id ||
        binding.preflight?.isolated_callback_registration_sha256 !== reg.registration_sha256)) {
      fail('CODEX_HOOK_RESTORE_TASK_NOT_SETTLED_NO_SEND');
    }
    const txFile = provisionTransactionPath(root, taskToken);
    const tx = readBoundedJsonNoSymlink(txFile, 128 * 1024, 'CODEX_HOOK_RESTORE_TX_INVALID_NO_SEND').value;
    if (!tx || tx.state !== 'PROVISIONED' || tx.mode !== 'ISOLATED_CALLBACK_PROVISION' ||
        tx.registration_sha256 !== reg.registration_sha256 || tx.task_id !== reg.task_id ||
        tx.previous_hooks_mode !== 'LEGACY_PINNED_LIFECYCLE' ||
        tx.previous_hooks_sha256 !== reg.codex_native_callback.previous_hooks_sha256 ||
        normPlatformPath(tx.hooks_file) !== normPlatformPath(reg.hooks_file) ||
        typeof tx.previous_hooks_bytes_base64 !== 'string') fail('CODEX_HOOK_RESTORE_TX_INVALID_NO_SEND');
    const previous = Buffer.from(tx.previous_hooks_bytes_base64, 'base64');
    if (sha256Hex(previous) !== tx.previous_hooks_sha256) fail('CODEX_HOOK_RESTORE_BYTES_INVALID_NO_SEND');
    hookLock = acquireExclusiveLock(path.join(path.dirname(reg.hooks_file), 'hooks.json.lock'), {
      operation: 'RESTORE_CODEX_NATIVE_HOOK', task_token: taskToken
    });
    const current = readBoundedJsonNoSymlink(reg.hooks_file, 256 * 1024, 'CODEX_HOOK_RESTORE_CONFIG_INVALID_NO_SEND');
    if (!current.exists || sha256Hex(current.rawBytes) !== tx.hooks_sha256) {
      fail('CODEX_HOOK_RESTORE_CONFIG_CHANGED_NO_SEND');
    }
    const dir = path.join(root, 'state', 'isolated-hook-bindings', 'restores');
    fs.mkdirSync(dir, { recursive: true });
    const intentFile = path.join(dir, taskToken + '.intent.json');
    const receiptFile = path.join(dir, taskToken + '.receipt.json');
    const writeOnce = (file, obj) => {
      const fd = fs.openSync(file, 'wx', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n'); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
    };
    const proof = { schema_version: 1, task_id: reg.task_id, task_token: taskToken,
      registration_sha256: reg.registration_sha256, provision_sha256: sha256Hex(fs.readFileSync(txFile)),
      from_sha256: tx.hooks_sha256, to_sha256: tx.previous_hooks_sha256, no_retry: true };
    writeOnce(intentFile, { ...proof, state: 'RESTORE_INTENT' });
    writeAtomicJsonNoSymlink(reg.hooks_file, previous);
    if (sha256File(reg.hooks_file) !== tx.previous_hooks_sha256) fail('CODEX_HOOK_RESTORE_READBACK_FAILED_NO_SEND');
    writeOnce(receiptFile, { ...proof, state: 'RESTORED' });
    return { ok: true, code: 'CODEX_HOOK_RESTORED', receipt_file: receiptFile, no_retry: true };
    });
  } finally {
    if (hookLock) hookLock.release();
    taskLock.release();
  }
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
  provisionTransactionPath,
  computeRegistrationSha256,
  writeIsolatedHookRegistration,
  readIsolatedHookRegistration,
  validateIsolatedHookContext,
  provisionIsolatedHookBinding,
  restoreCodexNativeHook
};
