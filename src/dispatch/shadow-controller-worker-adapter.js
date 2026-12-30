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
const isolatedHookBinding = require('../core/isolated-hook-binding.js');
const { verifyPinnedRuntime } = require('../core/registered-hook-runtime.js');
const workspaceRegistry = require('../core/workspace-registry.js');
const {
  validateControllerIdentity,
  controllerIdentityEqual
} = require('../core/controller-client-identity.js');
const agyContract = require('../core/agy-cli-contract.js');
const runtimeQuiescence = require('../core/runtime-quiescence.js');
const poolStore = require('../core/worker-pool-store.js');
const poolContract = require('../core/worker-resource-pool.js');
const { evaluateControllerAction } = require('../core/controller-quota-policy.js');
const { WORKSPACE } = require('../driver/cursor-primary-task-runner.js');
const {
  checkIsolatedDataRoot,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256,
  computeIsolatedDecisionSha256,
  validateStructuredIsolatedDecision,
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
const CALLER_CALLBACK_CLAIM_FIELDS = Object.freeze([
  'callback_verified',
  'real_cursor_receipt_claimed',
  'real_cursor_received',
  'recipient_received',
  'recipient_processed',
  'wake_confirmed'
]);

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
 * Independently verify that the isolated dataRoot target and pool/workspace
 * leases are quiescent on disk. Never inspects or claims production idleness.
 */
function verifyIsolatedTargetQuiescence({
  dataRoot,
  targetWorkspace,
  workerId = null,
  taskToken = null,
  now = () => new Date(),
  isolatedQuiescenceEvidence = undefined,
  maxAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS
} = {}) {
  const rootCheck = checkIsolatedDataRoot(dataRoot);
  if (!rootCheck.ok) {
    return { ok: false, code: rootCheck.code, no_retry: true };
  }
  const isolatedRoot = rootCheck.resolved;
  const normTargetWs = canonicalWorkspacePath(targetWorkspace);
  if (!normTargetWs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_WORKSPACE_INVALID_NO_SEND', no_retry: true };
  }

  let status;
  try {
    status = runtimeQuiescence.inspect(isolatedRoot);
  } catch {
    return { ok: false, code: 'ISOLATED_QUIESCENCE_INSPECT_FAILED_NO_SEND', no_retry: true };
  }
  if (status.state !== 'OPEN') {
    return { ok: false, code: 'ISOLATED_RUNTIME_QUIESCING_NO_SEND', no_retry: true };
  }
  if (status.admission_lock !== 'ABSENT') {
    return { ok: false, code: 'ISOLATED_ADMISSION_LOCK_BUSY_NO_SEND', no_retry: true };
  }
  if (status.active_send_records > 0 || status.unreadable_send_records > 0) {
    return { ok: false, code: 'ISOLATED_TARGET_ACTIVE_SEND_NO_SEND', no_retry: true };
  }
  if (status.running_receiver_claims > 0 || status.unreadable_receiver_claims > 0) {
    return { ok: false, code: 'ISOLATED_TARGET_ACTIVE_RECEIVER_NO_SEND', no_retry: true };
  }
  if (status.active_agy_executions > 0 || status.unreadable_agy_executions > 0) {
    return { ok: false, code: 'ISOLATED_TARGET_ACTIVE_AGY_NO_SEND', no_retry: true };
  }
  if (status.unmatched_send_intents > 0 || status.unreadable_send_intents > 0) {
    return { ok: false, code: 'ISOLATED_TARGET_UNMATCHED_INTENT_NO_SEND', no_retry: true };
  }
  if (status.shared_ui_lock_file !== 'ABSENT' ||
      (process.platform === 'win32' && status.shared_ui_lease !== 'ABSENT')) {
    return { ok: false, code: 'ISOLATED_SHARED_UI_LEASE_BUSY_NO_SEND', no_retry: true };
  }

  const scanPoolJsonDir = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
    } catch (error) {
      if (error?.code === 'ENOENT') return { ok: true, records: [] };
      return { ok: false };
    }
    const records = [];
    for (const name of names) {
      try {
        records.push(readJsonBounded(path.join(dir, name), 256 * 1024));
      } catch {
        return { ok: false };
      }
    }
    return { ok: true, records };
  };

  const poolDir = path.join(isolatedRoot, 'state', 'worker-pool');
  const rawLeases = scanPoolJsonDir(path.join(poolDir, 'leases'));
  if (!rawLeases.ok) {
    return { ok: false, code: 'ISOLATED_POOL_STATE_UNREADABLE_NO_SEND', no_retry: true };
  }
  for (const lease of rawLeases.records) {
    const sameWs = canonicalWorkspacePath(lease?.workspace_path) === normTargetWs;
    const sameWorker = Boolean(workerId && lease?.worker_id === workerId);
    if ((sameWs || sameWorker) && lease?.state !== 'SETTLED') {
      return { ok: false, code: 'ISOLATED_TARGET_LEASE_NOT_QUIESCENT_NO_SEND', no_retry: true };
    }
  }
  const rawLocks = scanPoolJsonDir(path.join(poolDir, 'workspace-locks'));
  if (!rawLocks.ok) {
    return { ok: false, code: 'ISOLATED_POOL_STATE_UNREADABLE_NO_SEND', no_retry: true };
  }
  for (const lock of rawLocks.records) {
    const sameWs = canonicalWorkspacePath(lock?.workspace_path) === normTargetWs;
    const sameWorker = Boolean(workerId && lock?.worker_id === workerId);
    if (sameWs || sameWorker) {
      return { ok: false, code: 'ISOLATED_TARGET_WORKSPACE_LOCKED_NO_SEND', no_retry: true };
    }
  }

  try {
    if (fs.existsSync(poolStore.configPath(isolatedRoot))) {
      const poolCfg = poolStore.readConfig(isolatedRoot);
      const matchingResource = (poolCfg.resources || []).find((r) =>
        canonicalWorkspacePath(r.workspace_path) === normTargetWs &&
        poolContract.supportsExecutor(r, 'cursor') &&
        (!workerId || r.worker_id === workerId)
      );
      if (!matchingResource) {
        return { ok: false, code: 'ISOLATED_TARGET_RESOURCE_NOT_REGISTERED_NO_SEND', no_retry: true };
      }
    }
    const validLeases = poolStore.readLeases(isolatedRoot);
    for (const lease of validLeases) {
      const sameWs = canonicalWorkspacePath(lease.workspace_path) === normTargetWs;
      const sameWorker = Boolean(workerId && lease.worker_id === workerId);
      if ((sameWs || sameWorker) && ['RESERVED', 'ACTIVE', 'UNKNOWN', 'DRAINING'].includes(lease.state)) {
        return { ok: false, code: 'ISOLATED_TARGET_LEASE_NOT_QUIESCENT_NO_SEND', no_retry: true };
      }
    }
    const validLocks = poolStore.readWorkspaceLocks(isolatedRoot);
    for (const lock of validLocks) {
      const sameWs = canonicalWorkspacePath(lock.workspace_path) === normTargetWs;
      const sameWorker = Boolean(workerId && lock.worker_id === workerId);
      if (sameWs || sameWorker) {
        return { ok: false, code: 'ISOLATED_TARGET_WORKSPACE_LOCKED_NO_SEND', no_retry: true };
      }
    }
  } catch {
    return { ok: false, code: 'ISOLATED_POOL_STATE_UNREADABLE_NO_SEND', no_retry: true };
  }

  if (typeof taskToken === 'string' && taskToken.trim()) {
    for (const rel of [
      path.join('dispatches', taskToken + '.json'),
      path.join('state', 'dispatch-auto', taskToken + '.json'),
      path.join('state', 'dispatch-auto-runtime', taskToken + '.json'),
      path.join('state', 'cursor-focus-free', taskToken + '.json')
    ]) {
      if (fs.existsSync(path.join(isolatedRoot, rel))) {
        return { ok: false, code: 'ISOLATED_TARGET_TASK_ALREADY_ATTEMPTED_NO_SEND', no_retry: true };
      }
    }
  }

  if (isolatedQuiescenceEvidence !== undefined) {
    if (!isolatedQuiescenceEvidence || typeof isolatedQuiescenceEvidence !== 'object' ||
        Array.isArray(isolatedQuiescenceEvidence)) {
      return { ok: false, code: 'ISOLATED_QUIESCENCE_EVIDENCE_INVALID_NO_SEND', no_retry: true };
    }
    if (isolatedQuiescenceEvidence.quiescent === false ||
        isolatedQuiescenceEvidence.lease_quiescent === false ||
        isolatedQuiescenceEvidence.active_send_intent === true ||
        isolatedQuiescenceEvidence.active_build_intent === true ||
        isolatedQuiescenceEvidence.lease_held === true ||
        isolatedQuiescenceEvidence.workspace_locked === true) {
      return { ok: false, code: 'ISOLATED_TARGET_NOT_QUIESCENT_NO_SEND', no_retry: true };
    }
    if (isolatedQuiescenceEvidence.data_root !== undefined &&
        canonicalWorkspacePath(isolatedQuiescenceEvidence.data_root) !== canonicalWorkspacePath(isolatedRoot)) {
      return { ok: false, code: 'ISOLATED_QUIESCENCE_DATA_ROOT_MISMATCH_NO_SEND', no_retry: true };
    }
    const evWs = isolatedQuiescenceEvidence.target_workspace ?? isolatedQuiescenceEvidence.workspace;
    if (evWs !== undefined && canonicalWorkspacePath(evWs) !== normTargetWs) {
      return { ok: false, code: 'ISOLATED_QUIESCENCE_WORKSPACE_MISMATCH_NO_SEND', no_retry: true };
    }
    if (isolatedQuiescenceEvidence.observed_at !== undefined) {
      const nowMs = parseNowMs(now);
      const obsMs = typeof isolatedQuiescenceEvidence.observed_at === 'string'
        ? Date.parse(isolatedQuiescenceEvidence.observed_at)
        : NaN;
      if (nowMs === null || !Number.isFinite(obsMs)) {
        return { ok: false, code: 'ISOLATED_QUIESCENCE_TIMESTAMP_INVALID_NO_SEND', no_retry: true };
      }
      if (obsMs > nowMs + maxFutureSkewMs) {
        return { ok: false, code: 'ISOLATED_QUIESCENCE_FUTURE_NO_SEND', no_retry: true };
      }
      if (nowMs - obsMs > maxAgeMs) {
        return { ok: false, code: 'ISOLATED_QUIESCENCE_STALE_NO_SEND', no_retry: true };
      }
    }
  }

  return {
    ok: true,
    code: 'ISOLATED_TARGET_AND_LEASE_QUIESCENT',
    isolated_root: isolatedRoot,
    target_workspace: targetWorkspace
  };
}

function validateShadowOriginProof(switchEvidence, origin, {
  nowMs,
  maxDecisionAgeMs,
  maxFutureSkewMs
}) {
  if (switchEvidence.target_receiver !== undefined && switchEvidence.target_receiver !== null &&
      !controllerIdentityEqual(switchEvidence.target_receiver, origin)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_IDENTITY_MISMATCH_NO_SEND', no_retry: true };
  }
  if (switchEvidence.origin_controller !== undefined && switchEvidence.origin_controller !== null &&
      !controllerIdentityEqual(switchEvidence.origin_controller, origin)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_IDENTITY_MISMATCH_NO_SEND', no_retry: true };
  }
  if (switchEvidence.in_flight_checks !== undefined &&
      (!switchEvidence.in_flight_checks || typeof switchEvidence.in_flight_checks !== 'object' ||
       Array.isArray(switchEvidence.in_flight_checks))) {
    return { ok: false, code: 'ISOLATED_DEPUTY_SWITCH_EVIDENCE_INVALID_NO_SEND', no_retry: true };
  }

  const hasOriginProof = switchEvidence.origin_proof !== undefined && switchEvidence.origin_proof !== null;
  const hasReceiverProof = switchEvidence.receiver_proof !== undefined && switchEvidence.receiver_proof !== null;
  if (hasOriginProof && hasReceiverProof &&
      JSON.stringify(switchEvidence.origin_proof) !== JSON.stringify(switchEvidence.receiver_proof)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_PROOF_CONFLICT_NO_SEND', no_retry: true };
  }

  const rawProof = hasOriginProof ? switchEvidence.origin_proof : switchEvidence.receiver_proof;
  if (!rawProof || typeof rawProof !== 'object' || Array.isArray(rawProof) || rawProof.verified !== true) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_PROOF_REQUIRED_NO_SEND', no_retry: true };
  }
  if (typeof rawProof.source !== 'string' || !rawProof.source.trim()) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_PROVENANCE_REQUIRED_NO_SEND', no_retry: true };
  }
  if (rawProof.client_kind !== origin.client_kind ||
      rawProof.session_id !== origin.session_id ||
      rawProof.logical_controller_id !== origin.logical_controller_id) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_IDENTITY_MISMATCH_NO_SEND', no_retry: true };
  }
  if (rawProof.status !== undefined && !['ACTIVE', 'IDLE'].includes(rawProof.status)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_STATUS_INVALID_NO_SEND', no_retry: true };
  }
  const prodActiveSignal = rawProof.status === 'ACTIVE' ||
    rawProof.active_turn === true ||
    switchEvidence.in_flight_checks?.active_turn === true;
  if (prodActiveSignal && (rawProof.idle === true || rawProof.quiescent === true)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_CONTRADICTORY_ORIGIN_STATE_NO_SEND', no_retry: true };
  }
  if (rawProof.status === 'IDLE' &&
      (rawProof.idle === false || rawProof.quiescent === false || rawProof.active_turn === true)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_CONTRADICTORY_ORIGIN_STATE_NO_SEND', no_retry: true };
  }
  const observedMs = typeof rawProof.observed_at === 'string' ? Date.parse(rawProof.observed_at) : NaN;
  if (nowMs === null || !Number.isFinite(observedMs)) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_TIMESTAMP_INVALID_NO_SEND', no_retry: true };
  }
  if (observedMs > nowMs + maxFutureSkewMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_FUTURE_NO_SEND', no_retry: true };
  }
  if (nowMs - observedMs > maxDecisionAgeMs) {
    return { ok: false, code: 'ISOLATED_DEPUTY_ORIGIN_OBSERVATION_STALE_NO_SEND', no_retry: true };
  }

  const normalized = {
    verified: true,
    source: rawProof.source.trim().slice(0, 80),
    logical_controller_id: origin.logical_controller_id,
    client_kind: origin.client_kind,
    session_id: origin.session_id,
    status: rawProof.status || (prodActiveSignal || rawProof.idle === false || rawProof.quiescent === false ? 'ACTIVE' : 'IDLE'),
    idle: rawProof.idle === true,
    quiescent: rawProof.quiescent === true,
    observed_at: new Date(observedMs).toISOString(),
    ...(rawProof.evidence_sha256 && SHA256_RE.test(rawProof.evidence_sha256)
      ? { evidence_sha256: rawProof.evidence_sha256 }
      : {})
  };
  return { ok: true, normalized };
}

function verifyIsolatedDeputyIdentityAndDecision({
  request,
  controlState = null,
  switchEvidence,
  dataRoot,
  targetWorkspace = null,
  now = () => new Date(),
  maxDecisionAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS,
  publicAgyEvidence = undefined,
  publicAgyJournal = undefined,
  publicEvidenceFilter = undefined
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
  const modelSpec = agyContract.ALLOWED_MODELS[deputy.model];
  if (!modelSpec || agyContract.providerGroupOf(modelSpec.model) !== 'gemini') {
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

  const decisionCheck = validateStructuredIsolatedDecision(request.structured_decision, {
    task_id: request.task_id,
    task_token: request.task_token,
    plan_token: request.plan_token,
    request_id: request.request_id,
    target_workspace: targetWorkspace || request.target_workspace,
    target_batch_id: request.target_batch_id,
    body_sha256: typeof request.body === 'string' ? sha256(request.body) : request.body_sha256,
    runner_manifest_sha256: request.runner_manifest_sha256,
    decision_sha256: request.decision_sha256,
    decision_issued_at: request.decision_issued_at,
    origin_controller: origin,
    deputy_controller: deputy
  }, {
    now,
    maxDecisionAgeMs,
    maxFutureSkewMs,
    dataRoot,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {}),
    checkFreshness: true
  });
  if (!decisionCheck.ok) {
    return { ...decisionCheck, no_retry: true };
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

  const nowMs = parseNowMs(now);
  const originProofCheck = validateShadowOriginProof(switchEvidence, origin, {
    nowMs,
    maxDecisionAgeMs,
    maxFutureSkewMs
  });
  if (!originProofCheck.ok) {
    return originProofCheck;
  }

  const quotaEval = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: modelSpec.model,
    observations: switchEvidence.observations || [],
    agyQuotaStatus: switchEvidence.agy_quota_status ?? null,
    now
  });
  if (!quotaEval || quotaEval.allow !== true) {
    return {
      ok: false,
      code: quotaEval?.code || 'AGY_GEMINI_QUOTA_DENIED_NO_SEND',
      no_retry: true
    };
  }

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
    origin_controller: origin,
    deputy_controller: deputy,
    quota_evaluation: quotaEval,
    origin_proof: originProofCheck.normalized,
    decision_sha256: decisionCheck.decision_sha256,
    decision_issued_at: new Date(issuedMs).toISOString()
  };
}

/**
 * Verify identity, origin preservation (allowing an active production Codex
 * origin), structured AGY decision binding, independently verifiable isolated
 * target/lease quiescence, and AGY Gemini quota policy.
 */
function verifyIsolatedDeputyAdmission({
  request,
  controlState = null,
  switchEvidence,
  dataRoot,
  targetWorkspace = null,
  workerId = null,
  now = () => new Date(),
  maxDecisionAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
  maxFutureSkewMs = DEFAULT_MAX_FUTURE_SKEW_MS,
  publicAgyEvidence = undefined,
  publicAgyJournal = undefined,
  publicEvidenceFilter = undefined
} = {}) {
  const verified = verifyIsolatedDeputyIdentityAndDecision({
    request,
    controlState,
    switchEvidence,
    dataRoot,
    targetWorkspace,
    now,
    maxDecisionAgeMs,
    maxFutureSkewMs,
    publicAgyEvidence,
    publicAgyJournal,
    publicEvidenceFilter
  });
  if (!verified.ok) return verified;

  const quiescenceCheck = verifyIsolatedTargetQuiescence({
    dataRoot,
    targetWorkspace: targetWorkspace || request.target_workspace,
    workerId,
    taskToken: request.task_token,
    now,
    isolatedQuiescenceEvidence: switchEvidence.isolated_quiescence,
    maxAgeMs: maxDecisionAgeMs,
    maxFutureSkewMs
  });
  if (!quiescenceCheck.ok) {
    return quiescenceCheck;
  }

  return {
    ok: true,
    code: 'ISOLATED_DEPUTY_ADMISSION_VERIFIED',
    origin_controller: verified.origin_controller,
    deputy_controller: verified.deputy_controller,
    quota_evaluation: verified.quota_evaluation,
    origin_proof: verified.origin_proof,
    isolated_quiescence: quiescenceCheck,
    decision_sha256: verified.decision_sha256,
    decision_issued_at: verified.decision_issued_at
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

function verifyDeputyManifestBinding({
  messageId,
  manifest,
  route,
  effectiveSwitchEvidence
}) {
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
  return { ok: true, manifestToWrite, expectedIsoBinding };
}

function hasCallerCallbackClaims(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return CALLER_CALLBACK_CLAIM_FIELDS.some((field) =>
    Object.prototype.hasOwnProperty.call(obj, field)
  );
}

/**
 * Explicitly, idempotently, and transactionally provision the isolated
 * workspace hook config and registration for an accepted deputy dispatch
 * without triggering Runner preflight/execution or claiming Cursor receipt.
 */
function provisionIsolatedDeputyHookBinding(options = {}) {
  const {
    provision = false,
    messageId,
    dataRoot,
    manifest,
    promptBody,
    switchEvidence,
    workerId,
    identitySha256,
    leaseEpoch,
    runtimeRoot,
    runtimeCommit,
    hookAdapter = null,
    browserKey = undefined,
    targetKey = undefined,
    windowId = undefined,
    cdpPageId = undefined,
    trustedRepo = undefined,
    verifyPinnedRuntimeFn = verifyPinnedRuntime,
    productionRoot = undefined,
    registryView = undefined,
    requirePoolResource = true,
    requireActiveLease = true,
    requireTaskBinding = false,
    checkRuntimeQuiescence = true,
    codeRoot = CODE_ROOT,
    now = () => new Date(),
    maxDecisionAgeMs = DEFAULT_MAX_DECISION_AGE_MS,
    publicAgyEvidence = undefined,
    publicAgyJournal = undefined,
    publicEvidenceFilter = undefined
  } = options;

  if (provision !== true) {
    return { ok: false, code: 'ISOLATED_HOOK_PROVISION_OPT_IN_REQUIRED_NO_SEND', no_retry: true };
  }
  if (hasCallerCallbackClaims(options) || hasCallerCallbackClaims(manifest) ||
      hasCallerCallbackClaims(manifest?.isolated_deputy_dispatch)) {
    return { ok: false, code: 'ISOLATED_HOOK_CALLER_CLAIM_FORBIDDEN_NO_SEND', no_retry: true };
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
  if (typeof workerId !== 'string' || !workerId.trim() ||
      !SHA256_RE.test(identitySha256 || '') ||
      !Number.isSafeInteger(leaseEpoch) || leaseEpoch < 1) {
    return { ok: false, code: 'ISOLATED_HOOK_IDENTITY_CONFLICT_NO_SEND', message_id: messageId, no_retry: true };
  }
  if (manifest.worker_id !== undefined && manifest.worker_id !== workerId) {
    return { ok: false, code: 'ISOLATED_DEPUTY_MANIFEST_BINDING_MISMATCH_NO_SEND', message_id: messageId, no_retry: true };
  }

  const loaded = readIsolatedDeputyDispatch(messageId, {
    dataRoot: isolatedRoot,
    now,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {})
  });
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

  const verified = verifyIsolatedDeputyIdentityAndDecision({
    request: {
      mode: 'ISOLATED_DEPUTY_DISPATCH',
      task_id: route.task_id,
      task_token: route.task_token,
      plan_token: route.plan_token,
      request_id: route.request_id,
      target_workspace: route.target_workspace,
      target_batch_id: route.target_batch_id,
      body: record.original_body,
      body_sha256: route.body_sha256,
      runner_manifest_sha256: route.runner_manifest_sha256,
      decision_sha256: route.decision_sha256,
      structured_decision: route.structured_decision,
      origin_controller: route.origin_controller,
      deputy_controller: route.deputy_controller,
      decision_issued_at: route.decision_issued_at
    },
    controlState: controlRes.record,
    switchEvidence: effectiveSwitchEvidence,
    dataRoot: isolatedRoot,
    targetWorkspace: route.target_workspace,
    now,
    maxDecisionAgeMs,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {})
  });
  if (!verified.ok) return { ...verified, message_id: messageId };

  const manifestBinding = verifyDeputyManifestBinding({
    messageId,
    manifest,
    route,
    effectiveSwitchEvidence
  });
  if (!manifestBinding.ok) return manifestBinding;

  const { parseManifest } = require('./controller-dispatch-task.js');
  try {
    parseManifest(JSON.stringify(manifestBinding.manifestToWrite), route.task_token);
  } catch (error) {
    return {
      ok: false,
      code: extractSafeErrorCode(error, 'ISOLATED_DEPUTY_CONTRACT_INVALID_NO_SEND'),
      message_id: messageId,
      no_retry: true
    };
  }

  try {
    const selectedAdapter = hookAdapter || path.join(codeRoot, 'src', 'watchers', 'cursor-lifecycle-hook.js');
    const effectiveTrustedRepo = trustedRepo !== undefined
      ? trustedRepo
      : workspaceRegistry.workspacePath('multiagent-loop');
    const verifiedRuntime = verifyPinnedRuntimeFn(
      runtimeRoot,
      runtimeCommit,
      selectedAdapter,
      effectiveTrustedRepo
    );
    const nowMs = parseNowMs(now);
    const registeredAt = new Date(nowMs !== null ? nowMs : Date.now()).toISOString();
    const registration = {
      schema_version: isolatedHookBinding.SCHEMA_VERSION,
      mode: isolatedHookBinding.ISOLATED_MODE,
      state: 'REGISTERED',
      no_retry: true,
      data_root: isolatedRoot,
      workspace: route.target_workspace,
      task_id: route.task_id,
      task_token: route.task_token,
      plan_token: route.plan_token,
      codex_thread_id: route.origin_controller.session_id,
      controller_identity: route.deputy_controller,
      origin_controller: route.origin_controller,
      isolated_deputy_dispatch: {
        ...manifestBinding.expectedIsoBinding,
        production_handover_committed: false
      },
      worker_id: workerId,
      controller_id: route.origin_controller.session_id,
      identity_sha256: identitySha256,
      lease_epoch: leaseEpoch,
      ...(browserKey !== undefined ? { browser_key: browserKey } : {}),
      ...(targetKey !== undefined ? { target_key: targetKey } : {}),
      ...(windowId !== undefined ? { window_id: windowId } : {}),
      ...(cdpPageId !== undefined ? { cdp_page_id: cdpPageId } : {}),
      hook_adapter: selectedAdapter,
      adapter_sha256: verifiedRuntime.adapter_sha256,
      hooks_file: path.join(route.target_workspace, '.cursor', 'hooks.json'),
      consumer: verifiedRuntime.consumer,
      consumer_sha256: verifiedRuntime.consumer_sha256,
      runtime_root: runtimeRoot,
      runtime_commit: runtimeCommit,
      runtime_consumer_sha256: verifiedRuntime.consumer_sha256,
      registered_at: registeredAt
    };

    const provRes = isolatedHookBinding.provisionIsolatedHookBinding({
      confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
      dataRoot: isolatedRoot,
      workspace: route.target_workspace,
      registration,
      ...(productionRoot !== undefined ? { productionRoot } : {}),
      trustedRepo: effectiveTrustedRepo,
      ...(registryView !== undefined ? { registryView } : {}),
      verifyPinnedRuntimeFn,
      now,
      requirePoolResource,
      requireActiveLease,
      requireTaskBinding,
      checkRuntimeQuiescence
    });
    return {
      ...provRes,
      message_id: messageId,
      callback_verified: false,
      real_cursor_receipt_claimed: false
    };
  } catch (error) {
    return {
      ok: false,
      code: extractSafeErrorCode(error, 'ISOLATED_HOOK_PROVISION_FAILED_NO_SEND'),
      message_id: messageId,
      no_retry: true
    };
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
  receiptPollIntervalMs = DEFAULT_RECEIPT_POLL_INTERVAL_MS,
  codeRoot = CODE_ROOT,
  hookAdapter = null,
  trustedRepo = undefined,
  verifyPinnedRuntimeFn = verifyPinnedRuntime,
  requirePinnedRuntime = false,
  requireHookRegistration = false,
  requireRegistrationSha256 = requireHookRegistration,
  productionRoot = undefined,
  publicAgyEvidence = undefined,
  publicAgyJournal = undefined,
  publicEvidenceFilter = undefined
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

  const loaded = readIsolatedDeputyDispatch(messageId, {
    dataRoot: isolatedRoot,
    now,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {})
  });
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
      task_id: route.task_id,
      task_token: route.task_token,
      plan_token: route.plan_token,
      request_id: route.request_id,
      target_workspace: route.target_workspace,
      target_batch_id: route.target_batch_id,
      body: record.original_body,
      body_sha256: route.body_sha256,
      runner_manifest_sha256: route.runner_manifest_sha256,
      decision_sha256: route.decision_sha256,
      structured_decision: route.structured_decision,
      origin_controller: route.origin_controller,
      deputy_controller: route.deputy_controller,
      decision_issued_at: route.decision_issued_at
    },
    controlState: controlRes.record,
    switchEvidence: effectiveSwitchEvidence,
    dataRoot: isolatedRoot,
    targetWorkspace: route.target_workspace,
    workerId: manifest.worker_id || null,
    now,
    maxDecisionAgeMs,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {})
  });
  if (!admission.ok) return { ...admission, message_id: messageId };

  const manifestBinding = verifyDeputyManifestBinding({
    messageId,
    manifest,
    route,
    effectiveSwitchEvidence
  });
  if (!manifestBinding.ok) return manifestBinding;
  const manifestToWrite = manifestBinding.manifestToWrite;

  try {
    const registeredRoot = workspaceRegistry.workspacePath('multiagent-loop');
    const directAdapter = hookAdapter || path.join(codeRoot, 'src', 'watchers', 'cursor-lifecycle-hook.js');
    const registeredAdapter = registeredRoot
      ? path.join(registeredRoot, 'src', 'watchers', 'cursor-lifecycle-hook.js')
      : null;
    let selectedAdapter = directAdapter;
    if (registeredAdapter &&
        isolatedHookBinding.normPlatformPath(registeredAdapter) !==
        isolatedHookBinding.normPlatformPath(directAdapter)) {
      try {
        const hooksJson = JSON.parse(fs.readFileSync(path.join(route.target_workspace, '.cursor', 'hooks.json'), 'utf8'));
        const firstCmd = hooksJson?.hooks?.afterAgentResponse?.[0]?.command;
        const parsedCmd = isolatedHookBinding.parseHookCommand(firstCmd, route.target_workspace);
        if (parsedCmd && isolatedHookBinding.normPlatformPath(parsedCmd.targetPath) ===
            isolatedHookBinding.normPlatformPath(registeredAdapter)) {
          selectedAdapter = registeredAdapter;
        }
      } catch {}
    }

    const regPath = isolatedHookBinding.registrationPath(isolatedRoot, route.task_token);
    let regPresent = false;
    try {
      fs.lstatSync(regPath);
      regPresent = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') regPresent = true;
    }

    let expectedRegSha = null;
    if (requireHookRegistration || regPresent) {
      const regRead = isolatedHookBinding.readIsolatedHookRegistration(
        isolatedRoot,
        route.task_token,
        productionRoot ? { productionRoot } : {}
      );
      const reg = regRead.registration;
      if (isolatedHookBinding.normPlatformPath(reg.data_root) !==
          isolatedHookBinding.normPlatformPath(isolatedRoot) ||
          isolatedHookBinding.normalizeWorkspace(reg.workspace) !==
          isolatedHookBinding.normalizeWorkspace(route.target_workspace) ||
          reg.task_token !== route.task_token ||
          reg.task_id !== route.task_id ||
          reg.plan_token !== route.plan_token ||
          reg.codex_thread_id !== route.origin_controller.session_id ||
          reg.controller_id !== route.origin_controller.session_id ||
          !controllerIdentityEqual(reg.controller_identity, route.deputy_controller) ||
          !controllerIdentityEqual(reg.origin_controller, route.origin_controller) ||
          reg.isolated_deputy_dispatch.message_id !== messageId ||
          reg.isolated_deputy_dispatch.request_id !== route.request_id ||
          reg.isolated_deputy_dispatch.decision_sha256 !== route.decision_sha256 ||
          reg.isolated_deputy_dispatch.production_handover_committed !== false ||
          (manifest.worker_id !== undefined && reg.worker_id !== manifest.worker_id) ||
          isolatedHookBinding.normPlatformPath(reg.hook_adapter) !==
          isolatedHookBinding.normPlatformPath(selectedAdapter)) {
        const mismatchErr = new Error('ISOLATED_HOOK_REGISTRATION_MISMATCH_NO_SEND');
        mismatchErr.code = 'ISOLATED_HOOK_REGISTRATION_MISMATCH_NO_SEND';
        throw mismatchErr;
      }
      const verifiedRegRt = verifyPinnedRuntimeFn(
        reg.runtime_root,
        reg.runtime_commit,
        selectedAdapter,
        trustedRepo !== undefined ? trustedRepo : registeredRoot
      );
      if (!verifiedRegRt ||
          isolatedHookBinding.normPlatformPath(verifiedRegRt.consumer) !==
          isolatedHookBinding.normPlatformPath(reg.consumer) ||
          verifiedRegRt.consumer_sha256 !== reg.consumer_sha256 ||
          verifiedRegRt.consumer_sha256 !== reg.runtime_consumer_sha256 ||
          verifiedRegRt.adapter_sha256 !== reg.adapter_sha256) {
        const rtErr = new Error('ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND');
        rtErr.code = 'ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND';
        throw rtErr;
      }
      expectedRegSha = reg.registration_sha256;
    }

    isolatedHookBinding.verifyWorkspaceIsolatedHookConfig(
      route.target_workspace,
      selectedAdapter,
      {
        dataRoot: isolatedRoot,
        workspace: route.target_workspace,
        taskToken: route.task_token,
        ...(expectedRegSha ? { registrationSha256: expectedRegSha } : {})
      },
      {
        ...(productionRoot ? { productionRoot } : {}),
        requireRegistrationSha256: Boolean(requireRegistrationSha256)
      }
    );
    const sameRoot = isolatedHookBinding.normPlatformPath(selectedAdapter) ===
      isolatedHookBinding.normPlatformPath(path.join(codeRoot, 'src', 'watchers', 'cursor-lifecycle-hook.js'));
    if (!regPresent && (!sameRoot || requirePinnedRuntime)) {
      const commit = cp.execFileSync('git', ['-C', codeRoot, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000
      }).trim();
      verifyPinnedRuntimeFn(
        codeRoot,
        commit,
        selectedAdapter,
        trustedRepo !== undefined ? trustedRepo : registeredRoot
      );
    }
  } catch (error) {
    return {
      ok: false,
      code: extractSafeErrorCode(error, 'ISOLATED_HOOK_NOT_REGISTERED_NO_SEND'),
      stage: 'HOOK_REGISTRATION_INVALID_NO_SEND',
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

  const originProofSha = sha256(JSON.stringify(admission.origin_proof));
  const authSnapshot = {
    quota_decision_code: admission.quota_evaluation.code,
    origin_proof_sha256: originProofSha,
    receiver_proof_sha256: originProofSha,
    isolated_quiescence_verified: true,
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
    authSnapshot,
    ...(publicAgyEvidence !== undefined ? { publicAgyEvidence } : {}),
    ...(publicAgyJournal !== undefined ? { publicAgyJournal } : {}),
    ...(publicEvidenceFilter !== undefined ? { publicEvidenceFilter } : {})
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
  verifyIsolatedTargetQuiescence,
  verifyIsolatedDeputyAdmission,
  provisionIsolatedDeputyHookBinding,
  dispatchIsolatedDeputyTask,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256,
  computeIsolatedDecisionSha256
};
