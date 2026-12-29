'use strict';
/**
 * shadow-controller-worker-adapter.js
 * ---------------------------------------------------------------------------
 * Opt-in orchestration adapter connecting an isolated AGY Gemini deputy
 * dispatch record (`src/dispatcher/message-store.js`) to the registered
 * Cursor Runner (`src/dispatch/controller-dispatch-task.js`).
 *
 * Guarantees:
 *   - Strictly rejects production DATA_ROOT (including resolved/symlinked paths).
 *   - Requires explicit `execute: true` opt-in.
 *   - Never writes `HANDOVER_COMMITTED`; preserves original Codex identity.
 *   - Enforces safe boundary, fresh receiver proof, and AGY Gemini quota policy.
 *   - Stops before `ISOLATED_DEPUTY_DISPATCH_INTENT` if `preflight` fails.
 *   - Persists durable `ISOLATED_DEPUTY_DISPATCH_INTENT` (`no_retry: true`) before
 *     single-shot Runner invocation, and binds real receipt or terminal UNKNOWN.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const { CODE_ROOT } = require('../core/paths.js');
const {
  validateControllerIdentity,
  controllerIdentityEqual,
  validateSafeBoundary,
  validateReceiverProof
} = require('../core/controller-client-identity.js');
const { evaluateControllerAction } = require('../core/controller-quota-policy.js');
const { WORKSPACE } = require('../driver/cursor-primary-task-runner.js');
const {
  checkIsolatedDataRoot,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256,
  readControllerControlState,
  readIsolatedDeputyDispatch,
  beginIsolatedDeputyDispatch,
  recordIsolatedDeputyDispatchResult,
  recordIsolatedDeputyDispatchUnknown
} = require('../dispatcher/message-store.js');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[A-F0-9]{64}$/;
const DEFAULT_MAX_DECISION_AGE_MS = 5 * 60 * 1000;
const DEFAULT_MAX_FUTURE_SKEW_MS = 60 * 1000;
const DEFAULT_RECEIPT_WAIT_TIMEOUT_MS = 90 * 1000;
const DEFAULT_RECEIPT_POLL_INTERVAL_MS = 250;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

function canonicalWorkspacePath(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const cursorDrivePath = value.match(/^\/([a-z]):[\\/](.*)$/i);
  const normalized = cursorDrivePath
    ? cursorDrivePath[1] + ':\\' + cursorDrivePath[2].replace(/[\\/]+/g, '\\')
    : value;
  const resolved = path.resolve(normalized);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function parseNowMs(nowOption) {
  const raw = typeof nowOption === 'function' ? nowOption() : nowOption;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  return Date.now();
}

function extractSafeErrorCode(value, fallback) {
  const raw = String(value?.code || value?.message || value || '');
  const match = raw.match(/\b([A-Z][A-Z0-9_]{2,79})\b/);
  return match ? match[1] : fallback;
}

/**
 * Verify that `dataRoot` is an explicit, non-production directory path.
 * Throws fail-closed with `.code` and `.no_retry = true` on violation.
 */
function assertIsolatedDataRoot(dataRoot) {
  const checked = checkIsolatedDataRoot(dataRoot);
  if (!checked.ok) {
    const err = new Error(checked.code);
    err.code = checked.code;
    err.no_retry = true;
    throw err;
  }
  return checked.resolved;
}

/**
 * Verify identity, origin preservation, isolated control state, safe boundary,
 * receiver proof, AGY Gemini quota policy, and decision freshness.
 */
function verifyIsolatedDeputyAdmission({
  request,
  controlState = null,
  switchEvidence,
  now = () => new Date(),
  maxDecisionAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS
} = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      request.mode !== 'ISOLATED_DEPUTY_DISPATCH') {
    return { ok: false, code: 'ISOLATED_DEPUTY_REQUEST_INVALID_NO_SEND', no_retry: true };
  }

  const deputyCheck = validateControllerIdentity(request.deputy_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!deputyCheck.ok) {
    return { ok: false, code: deputyCheck.code, no_retry: true };
  }
  const deputy = deputyCheck.normalized;
  if (deputy.client_kind !== 'agy-cli') {
    return { ok: false, code: 'ISOLATED_DEPUTY_MUST_BE_AGY_GEMINI_NO_SEND', no_retry: true };
  }

  const originCheck = validateControllerIdentity(request.origin_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!originCheck.ok || originCheck.normalized.client_kind !== 'codex') {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_CONTROLLER_INVALID_NO_SEND', no_retry: true };
  }
  const origin = originCheck.normalized;
  if (origin.logical_controller_id !== deputy.logical_controller_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_LOGICAL_ID_MISMATCH_NO_SEND', no_retry: true };
  }
  if (origin.session_id === deputy.session_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_SESSION_COLLISION_NO_SEND', no_retry: true };
  }

  if (controlState !== null && controlState !== undefined) {
    if (typeof controlState !== 'object' || Array.isArray(controlState) ||
        controlState.logical_controller_id !== deputy.logical_controller_id ||
        controlState.boundary_kind === 'RESET_VERIFIED_RETURN' ||
        controlState.reset_verified === true ||
        controlState.control_plane?.state === 'RETURN_COMMITTED') {
      return { ok: false, code: 'ISOLATED_DEPUTY_CONTROL_STATE_CONFLICT_NO_SEND', no_retry: true };
    }
    const acting = controlState.control_plane?.acting_controller;
    if (acting && !controllerIdentityEqual(acting, deputy) && !controllerIdentityEqual(acting, origin)) {
      return { ok: false, code: 'ISOLATED_DEPUTY_ACTING_OWNER_CONFLICT_NO_SEND', no_retry: true };
    }
  }

  if (!switchEvidence || typeof switchEvidence !== 'object' || Array.isArray(switchEvidence)) {
    return { ok: false, code: 'AGY_CONTROLLER_SWITCH_EVIDENCE_REQUIRED_NO_SEND', no_retry: true };
  }
  const boundary = validateSafeBoundary(switchEvidence.in_flight_checks);
  if (!boundary.ok) {
    return { ok: false, code: boundary.code, no_retry: true };
  }
  if (switchEvidence.target_receiver !== undefined && switchEvidence.target_receiver !== null &&
      !controllerIdentityEqual(switchEvidence.target_receiver, origin)) {
    return { ok: false, code: 'AGY_CONTROLLER_TARGET_RECEIVER_MISMATCH_NO_SEND', no_retry: true };
  }
  const receiverCheck = validateReceiverProof(switchEvidence.receiver_proof, origin, { now });
  if (!receiverCheck.ok) {
    return { ok: false, code: receiverCheck.code, no_retry: true };
  }

  const quotaEval = evaluateControllerAction({
    action: 'EVALUATE_AGY_CONTROLLER_WORKER_REQUEST',
    currentController: deputy,
    originController: origin,
    targetController: origin,
    observations: switchEvidence.observations || [],
    agyQuotaStatus: switchEvidence.agy_quota_status ?? null,
    receiverProof: switchEvidence.receiver_proof || null,
    policy: undefined,
    now
  });
  if (!quotaEval || quotaEval.allow !== true) {
    return {
      ok: false,
      code: quotaEval?.code || 'AGY_CONTROLLER_QUOTA_OR_RECEIVER_UNVERIFIED_NO_SEND',
      no_retry: true
    };
  }

  const nowMs = parseNowMs(now);
  const issuedMs = typeof request.decision_issued_at === 'string'
    ? Date.parse(request.decision_issued_at)
    : NaN;
  if (nowMs === null || !Number.isFinite(issuedMs)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_TIMESTAMP_INVALID_NO_SEND', no_retry: true };
  }
  if (issuedMs > nowMs + maxFutureSkewMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_FUTURE_NO_SEND', no_retry: true };
  }
  if (nowMs - issuedMs > maxDecisionAgeMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND', no_retry: true };
  }

  return {
    ok: true,
    code: 'ISOLATED_DEPUTY_ADMISSION_VERIFIED',
    origin_controller: origin,
    deputy_controller: deputy,
    quota_evaluation: quotaEval,
    receiver_proof: receiverCheck.normalized,
    decision_issued_at: new Date(issuedMs).toISOString()
  };
}

function writeFileIfAbsentOrIdentical(filePath, content, conflictCode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return { ok: true, created: true };
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      return { ok: false, code: 'ISOLATED_DEPUTY_INPUT_WRITE_FAILED_NO_SEND' };
    }
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || fs.readFileSync(filePath, 'utf8') !== content) {
        return { ok: false, code: conflictCode };
      }
      return { ok: true, created: false };
    } catch {
      return { ok: false, code: conflictCode };
    }
  }
}

function invokeRegisteredRunnerSubprocess({ action, token, dataRoot, timeoutMs = 120000 }) {
  const runnerScript = path.join(CODE_ROOT, 'src', 'dispatch', 'controller-dispatch-task.js');
  const child = cp.spawnSync(process.execPath, [runnerScript, action, token], {
    cwd: CODE_ROOT,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: dataRoot },
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024
  });
  if (child.error) {
    const err = new Error(child.error.code || child.error.message || 'RUNNER_SUBPROCESS_ERROR');
    err.code = extractSafeErrorCode(child.error, 'RUNNER_SUBPROCESS_ERROR');
    throw err;
  }
  let parsed = null;
  const stdout = String(child.stdout || '').trim();
  if (stdout) {
    try {
      parsed = JSON.parse(stdout);
    } catch {
      const err = new Error('RUNNER_OUTPUT_JSON_INVALID');
      err.code = 'RUNNER_OUTPUT_JSON_INVALID';
      throw err;
    }
  }
  if (child.status !== 0 || !parsed || parsed.ok !== true) {
    const stderrCode = extractSafeErrorCode(child.stderr, null);
    const parsedErr = parsed?.error || parsed?.code || stderrCode || `RUNNER_EXIT_${child.status}`;
    const err = new Error(String(parsedErr));
    err.code = extractSafeErrorCode(parsedErr, 'RUNNER_SUBPROCESS_FAILED');
    throw err;
  }
  return parsed;
}

function readJsonBounded(filePath, maxBytes = 512 * 1024) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > maxBytes) {
    throw Object.assign(new Error('ISOLATED_DEPUTY_RECEIPT_FILE_UNSAFE'), {
      code: 'ISOLATED_DEPUTY_RECEIPT_FILE_UNSAFE'
    });
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const TERMINAL_RUNTIME_FAILURE_STATUSES = new Set([
  'SPAWN_FAILED_NO_RETRY',
  'CHILD_EXITED_WITHOUT_RECEIPT',
  'DECISION_REQUIRED',
  'DISPATCH_FAILED',
  'RECEIPT_RECONCILIATION_FAILED',
  'RECEIPT_IDENTITY_CONFLICT',
  'RECEIPT_WRITTEN_STATE_MISSING',
  'RECEIPT_WRITTEN_NONACTIONABLE_STATE'
]);

async function waitForDetachedReceipt({
  receiptFile,
  runtimeFile,
  timeoutMs,
  pollIntervalMs
}) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    if (fs.existsSync(receiptFile)) {
      if (!runtimeFile || !fs.existsSync(runtimeFile)) return { ready: true };
      try {
        const runtime = readJsonBounded(runtimeFile);
        if (['RECEIPT_CONFIRMED', 'RECEIPT_CONFIRMED_DECISION_REQUIRED'].includes(runtime?.status)) {
          return { ready: true };
        }
        if (TERMINAL_RUNTIME_FAILURE_STATUSES.has(runtime?.status)) {
          return { ready: false, code: runtime.status };
        }
      } catch {}
    } else if (runtimeFile && fs.existsSync(runtimeFile)) {
      try {
        const runtime = readJsonBounded(runtimeFile);
        if (TERMINAL_RUNTIME_FAILURE_STATUSES.has(runtime?.status)) {
          return { ready: false, code: runtime.status };
        }
      } catch {}
    }
    if (Date.now() >= deadline) {
      return { ready: false, code: 'ISOLATED_DEPUTY_RECEIPT_WAIT_TIMEOUT' };
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

/**
 * Opt-in single-shot dispatch of an accepted isolated AGY deputy request to
 * the registered Cursor Runner inside `dataRoot` (never production DATA_ROOT).
 */
async function dispatchIsolatedDeputyTask({
  messageId,
  dataRoot,
  manifest,
  promptBody,
  switchEvidence,
  execute = false,
  now = () => new Date(),
  maxDecisionAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
  runRunnerFn = null,
  receiptWaitTimeoutMs = DEFAULT_RECEIPT_WAIT_TIMEOUT_MS,
  receiptPollIntervalMs = DEFAULT_RECEIPT_POLL_INTERVAL_MS
} = {}) {
  if (execute !== true) {
    return { ok: false, code: 'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND', no_retry: true };
  }

  let isolatedRoot;
  try {
    isolatedRoot = assertIsolatedDataRoot(dataRoot);
  } catch (error) {
    return { ok: false, code: error.code || 'ISOLATED_DATA_ROOT_REQUIRED_NO_SEND', no_retry: true };
  }

  if (typeof messageId !== 'string' || !UUID_RE.test(messageId)) {
    return { ok: false, code: 'MESSAGE_ID_INVALID', no_retry: true };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_MANIFEST_INVALID_NO_SEND', no_retry: true };
  }
  if (typeof promptBody !== 'string' || !promptBody.length) {
    return { ok: false, code: 'ISOLATED_DEPUTY_BODY_INVALID_NO_SEND', no_retry: true };
  }

  const loaded = readIsolatedDeputyDispatch(messageId, { dataRoot: isolatedRoot });
  if (!loaded.ok) return { ...loaded, no_retry: true };
  const record = loaded.record;
  const route = record.isolated_deputy_route;

  if (record.delivery_state !== 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT') {
    return {
      ok: false,
      code: 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY',
      message_id: messageId,
      delivery_state: record.delivery_state,
      no_retry: true
    };
  }

  if (promptBody !== record.original_body || sha256(promptBody) !== route.body_sha256) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  const effectiveSwitchEvidence = switchEvidence !== undefined
    ? switchEvidence
    : manifest.controller_switch_evidence;
  if (manifest.controller_switch_evidence !== undefined && switchEvidence !== undefined &&
      JSON.stringify(manifest.controller_switch_evidence) !== JSON.stringify(switchEvidence)) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_SWITCH_EVIDENCE_MISMATCH_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  const controlRes = readControllerControlState(route.deputy_controller.logical_controller_id, {
    dataRoot: isolatedRoot,
    now
  });
  if (!controlRes.ok) return { ...controlRes, message_id: messageId, no_retry: true };

  const admission = verifyIsolatedDeputyAdmission({
    request: {
      mode: 'ISOLATED_DEPUTY_DISPATCH',
      origin_controller: route.origin_controller,
      deputy_controller: route.deputy_controller,
      decision_issued_at: route.decision_issued_at
    },
    controlState: controlRes.record,
    switchEvidence: effectiveSwitchEvidence,
    now,
    maxDecisionAgeMs
  });
  if (!admission.ok) return { ...admission, message_id: messageId };

  const targetWorkspace = manifest.workspace === undefined ? WORKSPACE : manifest.workspace;
  if (manifest.schema_version !== 1 ||
      manifest.task_id !== route.task_id ||
      manifest.task_token !== route.task_token ||
      manifest.batch_id !== route.target_batch_id ||
      (manifest.plan_token !== undefined && manifest.plan_token !== route.plan_token) ||
      canonicalWorkspacePath(targetWorkspace) !== canonicalWorkspacePath(route.target_workspace) ||
      (manifest.executor || 'cursor') !== 'cursor' ||
      manifest.codex_thread_id !== route.origin_controller.session_id ||
      !controllerIdentityEqual(manifest.controller_identity, route.deputy_controller)) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_MANIFEST_BINDING_MISMATCH_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  if (computeRunnerManifestSha256(manifest) !== route.runner_manifest_sha256) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_MANIFEST_HASH_MISMATCH_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  const expectedIsoBinding = {
    schema_version: 1,
    mode: 'ISOLATED_DEPUTY_DISPATCH',
    message_id: messageId,
    request_id: route.request_id,
    task_id: route.task_id,
    task_token: route.task_token,
    plan_token: route.plan_token,
    decision_sha256: route.decision_sha256
  };
  if (manifest.isolated_deputy_dispatch !== undefined) {
    const actualIso = manifest.isolated_deputy_dispatch;
    const expectedKeys = Object.keys(expectedIsoBinding);
    const matchesIso = actualIso && typeof actualIso === 'object' && !Array.isArray(actualIso) &&
      Object.keys(actualIso).length === expectedKeys.length &&
      expectedKeys.every((k) => actualIso[k] === expectedIsoBinding[k]);
    if (!matchesIso) {
      return {
        ok: false,
        code: 'ISOLATED_DEPUTY_MANIFEST_BINDING_MISMATCH_NO_SEND',
        message_id: messageId,
        no_retry: true
      };
    }
  }

  const manifestToWrite = {
    ...manifest,
    controller_switch_evidence: effectiveSwitchEvidence,
    isolated_deputy_dispatch: expectedIsoBinding
  };
  if (computeRunnerManifestSha256(manifestToWrite) !== route.runner_manifest_sha256) {
    return {
      ok: false,
      code: 'ISOLATED_DEPUTY_MANIFEST_HASH_MISMATCH_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  const { parseManifest, contract } = require('./controller-dispatch-task.js');
  let parsedManifest;
  let generatedEnvelope;
  try {
    parsedManifest = parseManifest(JSON.stringify(manifestToWrite), route.task_token);
    generatedEnvelope = contract(parsedManifest, promptBody, { root: isolatedRoot });
  } catch (error) {
    return {
      ok: false,
      code: extractSafeErrorCode(error, 'ISOLATED_DEPUTY_CONTRACT_INVALID_NO_SEND'),
      message_id: messageId,
      no_retry: true
    };
  }
  const expectedEnvelopeSha256 = sha256(JSON.stringify(generatedEnvelope, null, 2) + '\n');

  const planFile = path.join(isolatedRoot, 'dispatch-plans', route.task_token + '.json');
  const promptFile = path.join(isolatedRoot, 'dispatch-prompts', route.task_token + '.md');
  const planWrite = writeFileIfAbsentOrIdentical(
    planFile,
    JSON.stringify(manifestToWrite, null, 2) + '\n',
    'ISOLATED_DEPUTY_PLAN_FILE_CONFLICT_NO_SEND'
  );
  if (!planWrite.ok) return { ...planWrite, message_id: messageId, no_retry: true };
  const promptWrite = writeFileIfAbsentOrIdentical(
    promptFile,
    promptBody,
    'ISOLATED_DEPUTY_PROMPT_FILE_CONFLICT_NO_SEND'
  );
  if (!promptWrite.ok) return { ...promptWrite, message_id: messageId, no_retry: true };

  const invokeRunner = async (action) => {
    if (typeof runRunnerFn === 'function') {
      return runRunnerFn({
        action,
        token: route.task_token,
        dataRoot: isolatedRoot,
        manifest: manifestToWrite,
        parsedManifest,
        envelope: generatedEnvelope,
        envelopeSha256: expectedEnvelopeSha256
      });
    }
    return invokeRegisteredRunnerSubprocess({
      action,
      token: route.task_token,
      dataRoot: isolatedRoot
    });
  };

  let preflightRes;
  try {
    preflightRes = await invokeRunner('preflight');
  } catch (error) {
    return {
      ok: false,
      code: extractSafeErrorCode(error, 'ISOLATED_DEPUTY_PREFLIGHT_FAILED_NO_SEND'),
      stage: 'PREFLIGHT_FAILED_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }
  if (!preflightRes || preflightRes.ok !== true || preflightRes.stage !== 'PREFLIGHT' ||
      preflightRes.sha256 !== expectedEnvelopeSha256) {
    return {
      ok: false,
      code: extractSafeErrorCode(preflightRes, 'ISOLATED_DEPUTY_PREFLIGHT_MISMATCH_NO_SEND'),
      stage: 'PREFLIGHT_FAILED_NO_SEND',
      message_id: messageId,
      no_retry: true
    };
  }

  const authSnapshot = {
    quota_decision_code: admission.quota_evaluation.code,
    receiver_proof_sha256: sha256(JSON.stringify(admission.receiver_proof)),
    boundary_ok: true,
    production_handover_committed: false,
    decision_sha256: route.decision_sha256,
    runner_manifest_sha256: route.runner_manifest_sha256,
    envelope_sha256: expectedEnvelopeSha256
  };
  const intentRes = beginIsolatedDeputyDispatch(messageId, {
    dataRoot: isolatedRoot,
    now,
    maxDecisionAgeMs,
    authSnapshot
  });
  if (!intentRes.ok) {
    return {
      ...intentRes,
      stage: 'DISPATCH_INTENT_REJECTED_NO_SEND'
    };
  }

  let runRes;
  try {
    runRes = await invokeRunner('run');
  } catch (error) {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      extractSafeErrorCode(error, 'ISOLATED_DEPUTY_RUNNER_EXEC_UNKNOWN'),
      error?.message || error,
      { dataRoot: isolatedRoot, now }
    );
  }
  if (!runRes || runRes.ok !== true || runRes.stage === 'SUBMISSION_NOT_STARTED') {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      extractSafeErrorCode(runRes, 'ISOLATED_DEPUTY_RUNNER_RESULT_UNKNOWN'),
      JSON.stringify(runRes || {}),
      { dataRoot: isolatedRoot, now }
    );
  }

  const receiptFile = runRes.receipt_file
    ? path.resolve(runRes.receipt_file)
    : path.join(isolatedRoot, 'dispatches', route.task_token + '.json');
  const expectedReceiptFile = path.join(isolatedRoot, 'dispatches', route.task_token + '.json');
  if (canonicalWorkspacePath(receiptFile) !== canonicalWorkspacePath(expectedReceiptFile)) {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      'ISOLATED_DEPUTY_RECEIPT_PATH_MISMATCH_UNKNOWN',
      receiptFile,
      { dataRoot: isolatedRoot, now }
    );
  }

  if (!fs.existsSync(receiptFile) && runRes.stage === 'SUBMISSION_STARTED') {
    const runtimeFile = runRes.runtime_file ||
      path.join(isolatedRoot, 'state', 'dispatch-auto-runtime', route.task_token + '.json');
    const waited = await waitForDetachedReceipt({
      receiptFile,
      runtimeFile,
      timeoutMs: receiptWaitTimeoutMs,
      pollIntervalMs: receiptPollIntervalMs
    });
    if (!waited.ready) {
      return recordIsolatedDeputyDispatchUnknown(
        messageId,
        extractSafeErrorCode(waited.code, 'ISOLATED_DEPUTY_RECEIPT_MISSING_UNKNOWN'),
        waited.code,
        { dataRoot: isolatedRoot, now }
      );
    }
  }

  let receiptOnDisk;
  try {
    if (!fs.existsSync(receiptFile)) {
      throw Object.assign(new Error('ISOLATED_DEPUTY_RECEIPT_MISSING_UNKNOWN'), {
        code: 'ISOLATED_DEPUTY_RECEIPT_MISSING_UNKNOWN'
      });
    }
    receiptOnDisk = readJsonBounded(receiptFile);
  } catch (error) {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      extractSafeErrorCode(error, 'ISOLATED_DEPUTY_RECEIPT_UNREADABLE_UNKNOWN'),
      error?.message || error,
      { dataRoot: isolatedRoot, now }
    );
  }

  if (!receiptOnDisk || typeof receiptOnDisk !== 'object' || Array.isArray(receiptOnDisk) ||
      receiptOnDisk.schema_version !== 1 ||
      receiptOnDisk.status !== 'SUBMITTED' ||
      receiptOnDisk.task_token !== route.task_token ||
      receiptOnDisk.task_id !== route.task_id ||
      canonicalWorkspacePath(receiptOnDisk.workspace) !== canonicalWorkspacePath(route.target_workspace) ||
      receiptOnDisk.envelope_sha256 !== expectedEnvelopeSha256 ||
      receiptOnDisk.no_retry !== true ||
      !['CURSOR_USER_TRANSCRIPT_CONFIRMED', 'CURSOR_DOM_SUBMISSION_ACK'].includes(receiptOnDisk.submission_proof) ||
      (receiptOnDisk.submission_proof === 'CURSOR_USER_TRANSCRIPT_CONFIRMED' &&
        !UUID_RE.test(receiptOnDisk.conversation_id || ''))) {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      'ISOLATED_DEPUTY_RECEIPT_MISMATCH_UNKNOWN',
      JSON.stringify({
        task_token: receiptOnDisk?.task_token,
        task_id: receiptOnDisk?.task_id,
        status: receiptOnDisk?.status,
        submission_proof: receiptOnDisk?.submission_proof
      }),
      { dataRoot: isolatedRoot, now }
    );
  }

  const bound = recordIsolatedDeputyDispatchResult(messageId, {
    ...receiptOnDisk,
    decision_sha256: route.decision_sha256
  }, { dataRoot: isolatedRoot, now });

  if (!bound.ok) {
    return recordIsolatedDeputyDispatchUnknown(
      messageId,
      extractSafeErrorCode(bound.code, 'ISOLATED_DEPUTY_RECEIPT_BIND_FAILED_UNKNOWN'),
      bound.code,
      { dataRoot: isolatedRoot, now }
    );
  }

  return {
    ...bound,
    receipt_file: receiptFile,
    plan_file: planFile,
    prompt_file: promptFile,
    conversation_id: receiptOnDisk.conversation_id || null,
    conversation_binding_pending: !receiptOnDisk.conversation_id
  };
}

module.exports = {
  assertIsolatedDataRoot,
  verifyIsolatedDeputyAdmission,
  dispatchIsolatedDeputyTask,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256
};
