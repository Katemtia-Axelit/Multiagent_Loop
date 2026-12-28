'use strict';
/**
 * controller-client-identity.js
 * ---------------------------------------------------------------------------
 * Pure (`core`, zero I/O) contract for logical project controller identity,
 * original Codex anchor preservation, execution-control vs. artifact-fact
 * separation, and safe-boundary handover/return state transitions (#311).
 *
 * Layering: `core` only (may require sibling `core` modules; zero I/O).
 */

const crypto = require('node:crypto');
const agyContract = require('./agy-cli-contract.js');

const SCHEMA_VERSION = 1;
const CLIENT_KINDS = Object.freeze(['codex', 'agy-cli']);
const CONTROLLER_CLASSES = Object.freeze(['PROJECT_CONTROLLER', 'KNOWLEDGE_CONTROLLER']);
const ROLE_MODES = Object.freeze(['EXECUTION_CONTROL', 'CONSULTATION_ONLY']);
const BOUNDARY_KINDS = Object.freeze([
  'TASK_IDLE',
  'PLAN_REVIEWED_IDLE',
  'QUOTA_SAFE_PAUSE',
  'RESET_VERIFIED_RETURN'
]);
const CONTROL_STATES = Object.freeze([
  'CODEX_ORIGIN_ACTIVE',
  'HANDOVER_PREPARED',
  'HANDOVER_COMMITTED',
  'RETURN_PREPARED',
  'RETURN_COMMITTED'
]);

const LOGICAL_ID_RE = /^[a-z0-9][a-z0-9:._-]{2,119}$/i;
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
const TOKEN_RE = /^[A-Z0-9_]{12,110}$/;
const TASK_ID_RE = /^[A-Z0-9][A-Z0-9_-]{3,110}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[A-F0-9]{64}$/;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseIsoMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function nowMsFrom(now) {
  const raw = typeof now === 'function' ? now() : now;
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.getTime() : null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  return parseIsoMs(raw);
}

/**
 * Validate a logical project controller identity.
 * Fail closed on missing session UUID, unrecognized client kind, or any
 * attempt to grant AGY Claude execution control (consultation only).
 */
function validateControllerIdentity(value, {
  requireExecutionControl = false,
  requireSessionId = true
} = {}) {
  if (!isPlainObject(value)) {
    return { ok: false, code: 'CONTROLLER_IDENTITY_INVALID', normalized: null };
  }
  const logicalId = value.logical_controller_id;
  if (typeof logicalId !== 'string' || !LOGICAL_ID_RE.test(logicalId)) {
    return { ok: false, code: 'CONTROLLER_LOGICAL_ID_INVALID', normalized: null };
  }
  const clientKind = value.client_kind;
  if (!CLIENT_KINDS.includes(clientKind)) {
    return { ok: false, code: 'CONTROLLER_CLIENT_KIND_INVALID', normalized: null };
  }
  const controllerClass = value.controller_class === undefined
    ? 'PROJECT_CONTROLLER'
    : value.controller_class;
  if (!CONTROLLER_CLASSES.includes(controllerClass)) {
    return { ok: false, code: 'CONTROLLER_CLASS_INVALID', normalized: null };
  }
  const roleMode = value.role_mode === undefined
    ? 'EXECUTION_CONTROL'
    : value.role_mode;
  if (!ROLE_MODES.includes(roleMode)) {
    return { ok: false, code: 'CONTROLLER_ROLE_MODE_INVALID', normalized: null };
  }
  const sessionId = value.session_id ?? null;
  if (sessionId !== null && (typeof sessionId !== 'string' || !UUID_RE.test(sessionId))) {
    return { ok: false, code: 'CONTROLLER_SESSION_ID_INVALID', normalized: null };
  }
  if ((requireSessionId || requireExecutionControl) && !sessionId) {
    return { ok: false, code: 'CONTROLLER_SESSION_ID_REQUIRED', normalized: null };
  }
  if (requireExecutionControl && roleMode !== 'EXECUTION_CONTROL') {
    return { ok: false, code: 'CONTROLLER_EXECUTION_CONTROL_REQUIRED', normalized: null };
  }

  let model = null;
  if (value.model !== undefined && value.model !== null) {
    if (typeof value.model !== 'string' || !value.model.trim()) {
      return { ok: false, code: 'CONTROLLER_MODEL_INVALID', normalized: null };
    }
    model = value.model.trim();
  }

  if (clientKind === 'agy-cli') {
    const group = model ? agyContract.providerGroupOf(model) : agyContract.QUOTA_SCOPE_SHARED;
    if (group === 'claude-third-party') {
      if (roleMode !== 'CONSULTATION_ONLY' || requireExecutionControl) {
        return { ok: false, code: 'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL', normalized: null };
      }
    } else if (roleMode === 'EXECUTION_CONTROL' || requireExecutionControl) {
      if (!model || group !== 'gemini') {
        return { ok: false, code: 'AGY_EXECUTION_CONTROL_REQUIRES_GEMINI', normalized: null };
      }
    } else if (model && group === agyContract.QUOTA_SCOPE_SHARED) {
      return { ok: false, code: 'AGY_CONTROLLER_MODEL_UNSUPPORTED', normalized: null };
    }
  }

  const normalized = Object.freeze({
    logical_controller_id: logicalId,
    client_kind: clientKind,
    session_id: sessionId,
    controller_class: controllerClass,
    role_mode: roleMode,
    ...(model ? { model } : {})
  });
  return { ok: true, code: 'CONTROLLER_IDENTITY_VALID', normalized };
}

function canonicalControllerIdentity(identity) {
  const checked = validateControllerIdentity(identity, {
    requireExecutionControl: false,
    requireSessionId: true
  });
  return checked.ok ? checked.normalized : null;
}

function controllerIdentityEqual(a, b) {
  const ca = canonicalControllerIdentity(a);
  const cb = canonicalControllerIdentity(b);
  if (!ca || !cb) return false;
  return JSON.stringify(ca) === JSON.stringify(cb);
}

function controllerIdentityDigest(identity) {
  const canonical = canonicalControllerIdentity(identity);
  if (!canonical) return null;
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').toUpperCase();
}

function legacyCodexIdentity({
  logicalControllerId,
  codexThreadId,
  controllerClass = 'PROJECT_CONTROLLER'
} = {}) {
  const checked = validateControllerIdentity({
    logical_controller_id: logicalControllerId,
    client_kind: 'codex',
    session_id: codexThreadId,
    controller_class: controllerClass,
    role_mode: 'EXECUTION_CONTROL'
  }, { requireExecutionControl: true, requireSessionId: true });
  return checked;
}

function validateSafeBoundary(inFlightChecks) {
  if (!isPlainObject(inFlightChecks)) {
    return { ok: false, code: 'SAFE_BOUNDARY_CHECKS_REQUIRED' };
  }
  if (inFlightChecks.active_send_intent !== false ||
      inFlightChecks.active_build_intent !== false ||
      inFlightChecks.active_turn !== false ||
      inFlightChecks.simultaneous_controllers === true) {
    return { ok: false, code: 'SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER' };
  }
  return { ok: true, code: 'SAFE_BOUNDARY_QUIESCENT' };
}

function validateReceiverProof(proof, targetController, {
  now = () => new Date(),
  maxAgeMs = 5 * 60 * 1000,
  maxFutureSkewMs = 60 * 1000
} = {}) {
  const targetCheck = validateControllerIdentity(targetController, {
    requireExecutionControl: false,
    requireSessionId: true
  });
  if (!targetCheck.ok) return { ok: false, code: targetCheck.code };
  if (!isPlainObject(proof) || proof.verified !== true) {
    return { ok: false, code: 'RECEIVER_UNVERIFIED_NO_SWITCH' };
  }
  if (proof.client_kind !== targetCheck.normalized.client_kind ||
      proof.session_id !== targetCheck.normalized.session_id ||
      proof.logical_controller_id !== targetCheck.normalized.logical_controller_id) {
    return { ok: false, code: 'RECEIVER_IDENTITY_MISMATCH_NO_SWITCH' };
  }
  if (typeof proof.source !== 'string' || !proof.source.trim()) {
    return { ok: false, code: 'RECEIVER_PROVENANCE_REQUIRED_NO_SWITCH' };
  }
  if (proof.idle === false || proof.quiescent === false) {
    return { ok: false, code: 'RECEIVER_NOT_QUIESCENT_NO_SWITCH' };
  }
  const observedMs = parseIsoMs(proof.observed_at);
  const nowMs = nowMsFrom(now);
  if (observedMs === null || nowMs === null) {
    return { ok: false, code: 'RECEIVER_TIMESTAMP_INVALID_NO_SWITCH' };
  }
  if (observedMs > nowMs + maxFutureSkewMs) {
    return { ok: false, code: 'RECEIVER_TIMESTAMP_FUTURE_NO_SWITCH' };
  }
  if (nowMs - observedMs > maxAgeMs) {
    return { ok: false, code: 'RECEIVER_OBSERVATION_STALE_NO_SWITCH' };
  }
  return {
    ok: true,
    code: 'RECEIVER_VERIFIED',
    normalized: Object.freeze({
      verified: true,
      source: proof.source.trim().slice(0, 80),
      logical_controller_id: proof.logical_controller_id,
      client_kind: proof.client_kind,
      session_id: proof.session_id,
      observed_at: new Date(observedMs).toISOString(),
      ...(proof.evidence_sha256 && SHA256_RE.test(proof.evidence_sha256)
        ? { evidence_sha256: proof.evidence_sha256 }
        : {})
    })
  };
}

function validateTaskRefs(taskRefs) {
  if (!Array.isArray(taskRefs)) return false;
  return taskRefs.every((ref) =>
    isPlainObject(ref) &&
    typeof ref.task_id === 'string' && TASK_ID_RE.test(ref.task_id) &&
    typeof ref.task_token === 'string' && TOKEN_RE.test(ref.task_token) &&
    typeof ref.state === 'string' && ref.state.trim().length > 0
  );
}

function validatePlanRefs(planRefs) {
  if (!Array.isArray(planRefs)) return false;
  return planRefs.every((ref) =>
    isPlainObject(ref) &&
    typeof ref.plan_token === 'string' && TOKEN_RE.test(ref.plan_token) &&
    typeof ref.plan_sha256 === 'string' && SHA256_RE.test(ref.plan_sha256)
  );
}

function validateArtifactRefs(artifactRefs) {
  if (!Array.isArray(artifactRefs)) return false;
  return artifactRefs.every((ref) =>
    isPlainObject(ref) &&
    typeof ref.path === 'string' && ref.path.trim().length > 0 &&
    typeof ref.sha256 === 'string' && SHA256_RE.test(ref.sha256) &&
    (ref.task_token === undefined || TOKEN_RE.test(ref.task_token))
  );
}

function validateUnknownStates(unknownStates) {
  if (!Array.isArray(unknownStates)) return false;
  return unknownStates.every((item) =>
    isPlainObject(item) &&
    typeof item.task_token === 'string' && TOKEN_RE.test(item.task_token) &&
    typeof item.phase === 'string' && item.phase.trim().length > 0 &&
    item.send_state === 'UNKNOWN' &&
    item.no_retry === true &&
    typeof item.evidence_ref === 'string' && item.evidence_ref.trim().length > 0
  );
}

function unknownStateKey(item) {
  return `${item.task_token}|${item.phase}|${item.evidence_ref}`;
}

function buildHandoverRecord({
  projectId,
  logicalControllerId,
  handoverEpoch,
  boundaryKind,
  originController,
  fromController,
  toController,
  taskRefs = [],
  planRefs = [],
  artifactRefs = [],
  unknownStates = [],
  inFlightChecks,
  receiverProof,
  quotaEvidenceRef,
  reasonCode,
  resetVerified = false,
  recordedAt
} = {}) {
  const isReturn = boundaryKind === 'RESET_VERIFIED_RETURN';
  return {
    schema_version: SCHEMA_VERSION,
    project_id: projectId,
    logical_controller_id: logicalControllerId,
    handover_epoch: handoverEpoch,
    boundary_kind: boundaryKind,
    origin_controller: originController,
    from_controller: fromController,
    to_controller: toController,
    control_plane: {
      state: isReturn ? 'RETURN_COMMITTED' : 'HANDOVER_COMMITTED',
      acting_epoch: handoverEpoch,
      acting_controller: toController,
      active_controllers_count: 1,
      no_retry: true
    },
    task_refs: taskRefs,
    plan_refs: planRefs,
    artifact_refs: artifactRefs,
    unknown_states: unknownStates,
    in_flight_checks: inFlightChecks,
    receiver_verified: receiverProof?.verified === true,
    receiver_proof: receiverProof,
    quota_evidence_ref: quotaEvidenceRef,
    reset_verified: isReturn ? resetVerified === true : false,
    original_task_evidence_untouched: true,
    reason_code: reasonCode,
    recorded_at: recordedAt
  };
}

/**
 * Validate a durable single-actor handover or return record.
 * Enforces CAS epoch monotonicity, single-actor exclusivity, safe boundary,
 * immutable original Codex identity, carried UNKNOWN states, and receiver proof.
 */
function validateHandoverRecord(record, {
  expectedEpoch = null,
  priorRecord = null,
  now = () => new Date(),
  maxReceiverAgeMs = 5 * 60 * 1000
} = {}) {
  if (!isPlainObject(record) || record.schema_version !== SCHEMA_VERSION) {
    return { ok: false, code: 'HANDOVER_RECORD_SCHEMA_INVALID' };
  }
  if (typeof record.project_id !== 'string' || !PROJECT_ID_RE.test(record.project_id)) {
    return { ok: false, code: 'HANDOVER_PROJECT_ID_INVALID' };
  }
  if (typeof record.logical_controller_id !== 'string' || !LOGICAL_ID_RE.test(record.logical_controller_id)) {
    return { ok: false, code: 'HANDOVER_LOGICAL_ID_INVALID' };
  }
  if (!Number.isSafeInteger(record.handover_epoch) || record.handover_epoch < 1) {
    return { ok: false, code: 'HANDOVER_EPOCH_INVALID' };
  }
  if (expectedEpoch !== null && record.handover_epoch !== expectedEpoch) {
    return { ok: false, code: 'HANDOVER_EPOCH_CAS_CONFLICT' };
  }
  if (!BOUNDARY_KINDS.includes(record.boundary_kind)) {
    return { ok: false, code: 'HANDOVER_BOUNDARY_KIND_INVALID' };
  }

  const originCheck = validateControllerIdentity(record.origin_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!originCheck.ok || originCheck.normalized.client_kind !== 'codex') {
    return { ok: false, code: 'ORIGIN_CONTROLLER_MUST_BE_CODEX' };
  }
  const fromCheck = validateControllerIdentity(record.from_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!fromCheck.ok) return { ok: false, code: 'FROM_CONTROLLER_' + fromCheck.code };

  const toCheck = validateControllerIdentity(record.to_controller, {
    requireExecutionControl: true,
    requireSessionId: true
  });
  if (!toCheck.ok) return { ok: false, code: toCheck.code };

  if (originCheck.normalized.logical_controller_id !== record.logical_controller_id ||
      fromCheck.normalized.logical_controller_id !== record.logical_controller_id ||
      toCheck.normalized.logical_controller_id !== record.logical_controller_id) {
    return { ok: false, code: 'HANDOVER_LOGICAL_ID_MISMATCH' };
  }

  if (controllerIdentityEqual(fromCheck.normalized, toCheck.normalized)) {
    return { ok: false, code: 'HANDOVER_NO_OP_CONTROLLER_IDENTITY' };
  }

  const cp = record.control_plane;
  if (!isPlainObject(cp) || !CONTROL_STATES.includes(cp.state) ||
      cp.acting_epoch !== record.handover_epoch ||
      cp.active_controllers_count !== 1 ||
      cp.no_retry !== true ||
      !controllerIdentityEqual(cp.acting_controller, toCheck.normalized)) {
    return { ok: false, code: 'HANDOVER_CONTROL_PLANE_INVALID' };
  }

  const isReturn = record.boundary_kind === 'RESET_VERIFIED_RETURN' ||
    cp.state === 'RETURN_PREPARED' || cp.state === 'RETURN_COMMITTED';
  if (isReturn) {
    if (!controllerIdentityEqual(toCheck.normalized, originCheck.normalized)) {
      return { ok: false, code: 'RETURN_MUST_RESTORE_ORIGINAL_CODEX' };
    }
    if (record.reset_verified !== true) {
      return { ok: false, code: 'RETURN_REQUIRES_VERIFIED_RESET' };
    }
  }

  const boundary = validateSafeBoundary(record.in_flight_checks);
  if (!boundary.ok) return boundary;

  if (record.receiver_verified !== true) {
    return { ok: false, code: 'RECEIVER_UNVERIFIED_NO_SWITCH' };
  }
  const receiverCheck = validateReceiverProof(record.receiver_proof, toCheck.normalized, {
    now,
    maxAgeMs: maxReceiverAgeMs
  });
  if (!receiverCheck.ok) return receiverCheck;

  if (!validateTaskRefs(record.task_refs) ||
      !validatePlanRefs(record.plan_refs) ||
      !validateArtifactRefs(record.artifact_refs) ||
      !validateUnknownStates(record.unknown_states)) {
    return { ok: false, code: 'HANDOVER_EVIDENCE_REFS_INVALID' };
  }
  if (record.original_task_evidence_untouched !== true) {
    return { ok: false, code: 'ORIGINAL_TASK_EVIDENCE_MUST_REMAIN_UNTOUCHED' };
  }
  if (typeof record.quota_evidence_ref !== 'string' || !record.quota_evidence_ref.trim()) {
    return { ok: false, code: 'HANDOVER_QUOTA_EVIDENCE_REF_REQUIRED' };
  }
  if (typeof record.reason_code !== 'string' || !record.reason_code.trim()) {
    return { ok: false, code: 'HANDOVER_REASON_CODE_REQUIRED' };
  }
  if (parseIsoMs(record.recorded_at) === null) {
    return { ok: false, code: 'HANDOVER_RECORDED_AT_INVALID' };
  }

  if (priorRecord) {
    if (priorRecord.project_id !== record.project_id ||
        priorRecord.logical_controller_id !== record.logical_controller_id) {
      return { ok: false, code: 'HANDOVER_PRIOR_IDENTITY_MISMATCH' };
    }
    if (record.handover_epoch !== priorRecord.handover_epoch + 1) {
      return { ok: false, code: 'HANDOVER_EPOCH_CAS_CONFLICT' };
    }
    if (!controllerIdentityEqual(priorRecord.origin_controller, originCheck.normalized)) {
      return { ok: false, code: 'ORIGIN_CONTROLLER_IMMUTABLE_CONFLICT' };
    }
    if (!controllerIdentityEqual(priorRecord.control_plane?.acting_controller, fromCheck.normalized)) {
      return { ok: false, code: 'HANDOVER_FROM_ACTING_MISMATCH' };
    }
    const nextUnknownKeys = new Set(record.unknown_states.map(unknownStateKey));
    for (const prevUnknown of priorRecord.unknown_states || []) {
      if (!nextUnknownKeys.has(unknownStateKey(prevUnknown))) {
        return { ok: false, code: 'UNKNOWN_STATE_CANNOT_BE_DROPPED' };
      }
    }
  }

  return {
    ok: true,
    code: 'HANDOVER_RECORD_VALID',
    normalized: Object.freeze({
      ...record,
      origin_controller: originCheck.normalized,
      from_controller: fromCheck.normalized,
      to_controller: toCheck.normalized,
      control_plane: Object.freeze({
        ...cp,
        acting_controller: toCheck.normalized
      }),
      receiver_proof: receiverCheck.normalized
    })
  };
}

function canTransitionControlState({
  current = null,
  next,
  now = () => new Date(),
  maxReceiverAgeMs = 5 * 60 * 1000
} = {}) {
  const expectedEpoch = current ? current.handover_epoch + 1 : 1;
  return validateHandoverRecord(next, {
    expectedEpoch,
    priorRecord: current,
    now,
    maxReceiverAgeMs
  });
}

module.exports = {
  SCHEMA_VERSION,
  CLIENT_KINDS,
  CONTROLLER_CLASSES,
  ROLE_MODES,
  BOUNDARY_KINDS,
  CONTROL_STATES,
  LOGICAL_ID_RE,
  PROJECT_ID_RE,
  TOKEN_RE,
  UUID_RE,
  SHA256_RE,
  validateControllerIdentity,
  canonicalControllerIdentity,
  controllerIdentityEqual,
  controllerIdentityDigest,
  legacyCodexIdentity,
  validateSafeBoundary,
  validateReceiverProof,
  validateHandoverRecord,
  canTransitionControlState,
  buildHandoverRecord
};
