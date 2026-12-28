'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateControllerIdentity,
  canonicalControllerIdentity,
  controllerIdentityDigest,
  legacyCodexIdentity,
  validateSafeBoundary,
  validateReceiverProof,
  validateHandoverRecord,
  canTransitionControlState,
  buildHandoverRecord
} = require('../../src/core/controller-client-identity.js');

const CODEX_UUID = '01a2785c-625d-79a1-b728-68899efd09e7';
const AGY_UUID = '78fd4745-df10-4597-9ec6-b49e5490259d';
const NOW = () => new Date('2026-12-28T12:00:00.000Z');
const FRESH_AT = '2026-12-28T11:59:00.000Z';

function baseHandover() {
  const origin = legacyCodexIdentity({
    logicalControllerId: 'ctrl:Multiagent_Loop:main',
    codexThreadId: CODEX_UUID
  }).normalized;
  const agyTarget = validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-helium-high'
  }, { requireExecutionControl: true }).normalized;
  return {
    origin,
    agyTarget,
    record: buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 1,
      boundaryKind: 'QUOTA_SAFE_PAUSE',
      originController: origin,
      fromController: origin,
      toController: agyTarget,
      taskRefs: [{
        task_id: 'DOT-INFRA-311-TEST-20261228',
        task_token: 'DOT_INFRA_311_TEST_20261228',
        state: 'CONTROLLER_READY'
      }],
      planRefs: [{
        plan_token: 'DOT_INFRA_311_PLAN_20261228',
        plan_sha256: 'A'.repeat(64)
      }],
      artifactRefs: [{
        path: 'src/core/controller-client-identity.js',
        sha256: 'B'.repeat(64),
        task_token: 'DOT_INFRA_311_TEST_20261228'
      }],
      unknownStates: [{
        task_token: 'DOT_INFRA_311_PRIOR_UNKNOWN_20261228',
        phase: 'BuildComplete',
        send_state: 'UNKNOWN',
        no_retry: true,
        evidence_ref: 'state/agy-build-invocations/DOT_INFRA_311_PRIOR_UNKNOWN_20261228.json'
      }],
      inFlightChecks: {
        active_send_intent: false,
        active_build_intent: false,
        active_turn: false,
        simultaneous_controllers: false
      },
      receiverProof: {
        verified: true,
        source: 'AGY_CLI_USAGE_AND_PROBE',
        logical_controller_id: 'ctrl:Multiagent_Loop:main',
        client_kind: 'agy-cli',
        session_id: AGY_UUID,
        observed_at: FRESH_AT,
        idle: true
      },
      quotaEvidenceRef: 'CODEX_WEEKLY_9PCT_AGY_GEMINI_75PCT',
      reasonCode: 'CODEX_WEEKLY_THRESHOLD_REACHED',
      recordedAt: '2026-12-28T12:00:00.000Z'
    })
  };
}

test('validates Codex and AGY Gemini execution control and limits AGY Claude to consultation only', () => {
  const codex = legacyCodexIdentity({
    logicalControllerId: 'ctrl:Multiagent_Loop:main',
    codexThreadId: CODEX_UUID
  });
  assert.equal(codex.ok, true);
  assert.equal(codex.normalized.client_kind, 'codex');

  const gemini = validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-4-hydrogen-high'
  }, { requireExecutionControl: true });
  assert.equal(gemini.ok, true);
  assert.ok(/^[A-F0-9]{64}$/.test(controllerIdentityDigest(gemini.normalized)));

  const claudeConsult = validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    role_mode: 'CONSULTATION_ONLY',
    model: 'claude-sonnet-5-5-medium'
  }, { requireExecutionControl: false });
  assert.equal(claudeConsult.ok, true);

  const claudeControl = validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    role_mode: 'EXECUTION_CONTROL',
    model: 'claude-opus-5-5-medium'
  }, { requireExecutionControl: true });
  assert.equal(claudeControl.ok, false);
  assert.equal(claudeControl.code, 'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL');

  const claudeControlDefault = validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    model: 'claude-sonnet-5-5-medium'
  });
  assert.equal(claudeControlDefault.ok, false);
  assert.equal(claudeControlDefault.code, 'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL');

  assert.equal(validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: 'not-a-uuid',
    model: 'gemini-helium-high'
  }).code, 'CONTROLLER_SESSION_ID_INVALID');

  assert.equal(canonicalControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    model: 'unknown-model'
  }), null);
});

test('safe-boundary handover and verified-reset return enforce CAS, single actor, immutable origin, and UNKNOWN carryover', () => {
  const { origin, agyTarget, record } = baseHandover();
  const v1 = canTransitionControlState({ current: null, next: record, now: NOW });
  assert.equal(v1.ok, true);

  // Active turn or simultaneous controllers fail closed
  assert.equal(validateSafeBoundary({
    active_send_intent: false,
    active_build_intent: false,
    active_turn: true
  }).code, 'SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER');

  assert.equal(canTransitionControlState({
    current: null,
    next: { ...record, control_plane: { ...record.control_plane, active_controllers_count: 2 } },
    now: NOW
  }).code, 'HANDOVER_CONTROL_PLANE_INVALID');

  // Stale or mismatched receiver proof fails closed
  assert.equal(validateReceiverProof({
    verified: true,
    source: 'PROBE',
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    observed_at: '2026-12-28T11:50:00.000Z'
  }, agyTarget, { now: NOW }).code, 'RECEIVER_OBSERVATION_STALE_NO_SWITCH');

  // Epoch CAS conflict rejected
  assert.equal(canTransitionControlState({
    current: v1.normalized,
    next: { ...record, handover_epoch: 1 },
    now: NOW
  }).code, 'HANDOVER_EPOCH_CAS_CONFLICT');

  // Dropping carried UNKNOWN state rejected
  const returnRecord = buildHandoverRecord({
    projectId: 'Multiagent_Loop',
    logicalControllerId: 'ctrl:Multiagent_Loop:main',
    handoverEpoch: 2,
    boundaryKind: 'RESET_VERIFIED_RETURN',
    originController: origin,
    fromController: agyTarget,
    toController: origin,
    taskRefs: record.task_refs,
    planRefs: record.plan_refs,
    artifactRefs: record.artifact_refs,
    unknownStates: record.unknown_states,
    inFlightChecks: record.in_flight_checks,
    receiverProof: {
      verified: true,
      source: 'CODEX_APP_READ_THREAD',
      logical_controller_id: 'ctrl:Multiagent_Loop:main',
      client_kind: 'codex',
      session_id: CODEX_UUID,
      observed_at: FRESH_AT,
      idle: true
    },
    quotaEvidenceRef: 'CODEX_WEEKLY_100PCT_POST_RESET',
    reasonCode: 'CODEX_WEEKLY_RESET_VERIFIED',
    resetVerified: true,
    recordedAt: '2026-12-28T12:00:00.000Z'
  });

  assert.equal(canTransitionControlState({
    current: v1.normalized,
    next: { ...returnRecord, unknown_states: [] },
    now: NOW
  }).code, 'UNKNOWN_STATE_CANNOT_BE_DROPPED');

  // Return without reset_verified=true rejected
  assert.equal(canTransitionControlState({
    current: v1.normalized,
    next: { ...returnRecord, reset_verified: false },
    now: NOW
  }).code, 'RETURN_REQUIRES_VERIFIED_RESET');

  // Return to different Codex session rejected
  const otherCodex = legacyCodexIdentity({
    logicalControllerId: 'ctrl:Multiagent_Loop:main',
    codexThreadId: '11111111-2222-4333-8444-555555555555'
  }).normalized;
  assert.equal(canTransitionControlState({
    current: v1.normalized,
    next: {
      ...returnRecord,
      to_controller: otherCodex,
      control_plane: { ...returnRecord.control_plane, acting_controller: otherCodex }
    },
    now: NOW
  }).code, 'RETURN_MUST_RESTORE_ORIGINAL_CODEX');

  // Valid return succeeds
  const v2 = canTransitionControlState({ current: v1.normalized, next: returnRecord, now: NOW });
  assert.equal(v2.ok, true);
  assert.equal(v2.normalized.handover_epoch, 2);
  assert.equal(v2.normalized.control_plane.state, 'RETURN_COMMITTED');
});
