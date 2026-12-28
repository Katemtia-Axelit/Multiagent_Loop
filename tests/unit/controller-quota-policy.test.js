'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateUsageObservation,
  evaluateControllerAction
} = require('../../src/core/controller-quota-policy.js');
const {
  validateControllerIdentity,
  legacyCodexIdentity,
  buildHandoverRecord
} = require('../../src/core/controller-client-identity.js');
const { probeUsage } = require('../../src/driver/agy-cli-driver.js');
const {
  commitControllerHandover,
  commitControllerReturn,
  readControllerControlState
} = require('../../src/dispatcher/message-store.js');

const CODEX_UUID = '01a2785c-625d-79a1-b728-68899efd09e7';
const AGY_UUID = '78fd4745-df10-4597-9ec6-b49e5490259d';
const NOW_ISO = '2026-12-28T12:00:00.000Z';
const NOW = () => new Date(NOW_ISO);
const OBS_AT = '2026-12-28T11:55:00.000Z';

function makeCodex(controllerClass = 'PROJECT_CONTROLLER') {
  return legacyCodexIdentity({
    logicalControllerId: 'ctrl:Multiagent_Loop:main',
    codexThreadId: CODEX_UUID,
    controllerClass
  }).normalized;
}

function makeAgyGemini(model = 'gemini-helium-high') {
  return validateControllerIdentity({
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: AGY_UUID,
    role_mode: 'EXECUTION_CONTROL',
    model
  }, { requireExecutionControl: true }).normalized;
}

function makeReceiver(controller, observedAt = OBS_AT) {
  return {
    verified: true,
    source: 'PROBE',
    logical_controller_id: controller.logical_controller_id,
    client_kind: controller.client_kind,
    session_id: controller.session_id,
    observed_at: observedAt,
    idle: true
  };
}

test('enforces strict >50% AGY Gemini weekly reserve for ordinary Workers and independent 5h availability', () => {
  const obs5hOk = {
    source: 'AGY_CLI_USAGE_JSON',
    client_kind: 'agy-cli',
    group: 'gemini',
    window: '5h',
    observed_at: OBS_AT,
    remaining_pct: 80,
    exhausted: false
  };

  // At exactly 50% -> protected (control reserve preserved)
  const at50 = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: [
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 50, exhausted: false },
      obs5hOk
    ],
    now: NOW
  });
  assert.equal(at50.allow, false);
  assert.equal(at50.code, 'AGY_GEMINI_WEEKLY_RESERVE_PROTECTED');

  // Strictly > 50% with 5h available -> allowed
  const above50 = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: [
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 50.1, exhausted: false },
      obs5hOk
    ],
    now: NOW
  });
  assert.equal(above50.allow, true);
  assert.equal(above50.code, 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED');

  // Weekly > 50% but 5h exhausted in agyQuotaStatus or 5h observation -> denied
  const fiveHourBlocked = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: [
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 90, exhausted: false },
      { ...obs5hOk, remaining_pct: 0, exhausted: true }
    ],
    now: NOW
  });
  assert.equal(fiveHourBlocked.allow, false);
  assert.equal(fiveHourBlocked.code, 'AGY_GEMINI_5H_QUOTA_EXHAUSTED');

  const fiveHourScopeExhausted = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: [
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 90, exhausted: false },
      obs5hOk
    ],
    agyQuotaStatus: {
      schema_version: 2,
      executor: 'agy-cli',
      status: 'EXHAUSTED',
      failure_category: 'QUOTA_EXHAUSTED',
      overage_policy: 'DENY_PAID_OVERAGE',
      scope: 'PROVIDER_GROUP',
      model_group: 'gemini',
      model: 'gemini-helium-high',
      groups: [{
        status: 'EXHAUSTED',
        failure_category: 'QUOTA_EXHAUSTED',
        overage_policy: 'DENY_PAID_OVERAGE',
        scope: 'PROVIDER_GROUP',
        model_group: 'gemini',
        model: 'gemini-helium-high',
        expires_at: '2026-12-28T16:00:00.000Z'
      }]
    },
    now: NOW
  });
  assert.equal(fiveHourScopeExhausted.allow, false);
  assert.equal(fiveHourScopeExhausted.code, 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN');

  // At <= 50% (e.g. 30%) + 5h available -> control reserve permits AGY controller Worker request
  const agy = makeAgyGemini();
  const controlReserve = evaluateControllerAction({
    action: 'EVALUATE_AGY_CONTROLLER_WORKER_REQUEST',
    currentController: agy,
    targetController: makeCodex(),
    receiverProof: makeReceiver(makeCodex()),
    observations: [
      { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 30, exhausted: false },
      obs5hOk
    ],
    now: NOW
  });
  assert.equal(controlReserve.allow, true);
  assert.equal(controlReserve.within_control_reserve, true);
});

test('Codex <=10% triggers handover for ordinary projects, preserves knowledge-controller exemption, and fails closed on stale/missing/invocation-only evidence', () => {
  const codex = makeCodex('PROJECT_CONTROLLER');
  const knowledge = makeCodex('KNOWLEDGE_CONTROLLER');
  const agy = makeAgyGemini();
  const agyObservations = [
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 40, exhausted: false },
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: OBS_AT, remaining_pct: 70, exhausted: false }
  ];

  // Knowledge controller stays Codex even when Codex <= 10%
  const exempt = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: knowledge,
    originController: knowledge,
    targetController: { ...agy, controller_class: 'KNOWLEDGE_CONTROLLER' },
    receiverProof: makeReceiver({ ...agy, controller_class: 'KNOWLEDGE_CONTROLLER' }),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 5, exhausted: false },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(exempt.allow, false);
  assert.equal(exempt.code, 'KNOWLEDGE_CONTROLLER_EXEMPTION');
  assert.equal(exempt.keep_origin, true);

  // Codex > 10% stays Codex
  const sufficient = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: codex,
    originController: codex,
    targetController: agy,
    receiverProof: makeReceiver(agy),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 11, exhausted: false },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(sufficient.allow, false);
  assert.equal(sufficient.code, 'CODEX_WEEKLY_QUOTA_SUFFICIENT_NO_SWITCH');

  // Codex <= 10% with fresh AGY + receiver proof -> handover allowed
  const trigger = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: codex,
    originController: codex,
    targetController: agy,
    receiverProof: makeReceiver(agy),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 10, exhausted: false },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(trigger.allow, true);
  assert.equal(trigger.code, 'HANDOVER_TO_AGY_GEMINI_ALLOWED');
  assert.equal(trigger.ordinary_workers_allowed, false);

  // Invocation usage alone is rejected as remaining quota
  const invOnly = validateUsageObservation({
    source: 'AGY_STREAM_RESULT_USAGE',
    client_kind: 'agy-cli',
    group: 'gemini',
    window: 'invocation',
    observed_at: OBS_AT,
    usage: { input_tokens: 100, output_tokens: 50 }
  }, { now: NOW });
  assert.equal(invOnly.provenance_only, true);

  const missingCodex = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: codex,
    originController: codex,
    targetController: agy,
    receiverProof: makeReceiver(agy),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'invocation', observed_at: OBS_AT, usage: { total_tokens: 50 } },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(missingCodex.allow, false);
  assert.equal(missingCodex.code, 'CODEX_WEEKLY_QUOTA_UNKNOWN_OR_STALE_NO_SWITCH');

  // Stale & contradictory observations fail closed
  const stale = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: codex,
    originController: codex,
    targetController: agy,
    receiverProof: makeReceiver(agy),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: '2026-12-28T11:00:00.000Z', remaining_pct: 5, exhausted: false },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(stale.allow, false);
  assert.equal(stale.code, 'CODEX_WEEKLY_QUOTA_UNKNOWN_OR_STALE_NO_SWITCH');

  const contradictory = evaluateControllerAction({
    action: 'EVALUATE_HANDOVER',
    currentController: codex,
    originController: codex,
    targetController: agy,
    receiverProof: makeReceiver(agy),
    observations: [
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 5, exhausted: false },
      { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 80, exhausted: false },
      ...agyObservations
    ],
    now: NOW
  });
  assert.equal(contradictory.allow, false);
  assert.equal(contradictory.code, 'CODEX_WEEKLY_QUOTA_UNKNOWN_OR_STALE_NO_SWITCH');
});

test('verified reset return rejects premature/pre-handover/clock-only evidence and allows fresh post-reset return', () => {
  const codex = makeCodex();
  const handoverAt = '2026-12-28T10:00:00.000Z';
  const resetAt = '2026-12-28T11:30:00.000Z';

  // Pre-handover observation rejected even if remaining_pct=100
  const preHandover = evaluateControllerAction({
    action: 'EVALUATE_RETURN_TO_ORIGIN',
    originController: codex,
    targetController: codex,
    receiverProof: makeReceiver(codex),
    handoverAt,
    observations: [{
      source: 'CODEX_USAGE_REPORT',
      client_kind: 'codex',
      window: 'weekly',
      observed_at: '2026-12-28T10:00:00.000Z',
      remaining_pct: 100,
      exhausted: false
    }],
    policy: { max_observation_age_ms: 4 * 60 * 60 * 1000 },
    now: NOW
  });
  assert.equal(preHandover.allow, false);
  assert.equal(preHandover.code, 'CODEX_RESET_NOT_POST_HANDOVER_NO_RETURN');

  // Observation before reset_at rejected
  const beforeReset = evaluateControllerAction({
    action: 'EVALUATE_RETURN_TO_ORIGIN',
    originController: codex,
    targetController: codex,
    receiverProof: makeReceiver(codex),
    handoverAt,
    priorResetAt: resetAt,
    observations: [{
      source: 'CODEX_USAGE_REPORT',
      client_kind: 'codex',
      window: 'weekly',
      observed_at: '2026-12-28T11:25:00.000Z',
      remaining_pct: 20,
      exhausted: false
    }],
    policy: { max_observation_age_ms: 4 * 60 * 60 * 1000 },
    now: NOW
  });
  assert.equal(beforeReset.allow, false);
  assert.equal(beforeReset.code, 'CODEX_RESET_NOT_REACHED_NO_RETURN');

  // Observation at exactly threshold (10%) rejected
  const atThreshold = evaluateControllerAction({
    action: 'EVALUATE_RETURN_TO_ORIGIN',
    originController: codex,
    targetController: codex,
    receiverProof: makeReceiver(codex),
    handoverAt,
    priorResetAt: resetAt,
    observations: [{
      source: 'CODEX_USAGE_REPORT',
      client_kind: 'codex',
      window: 'weekly',
      observed_at: OBS_AT,
      remaining_pct: 10,
      exhausted: false
    }],
    now: NOW
  });
  assert.equal(atThreshold.allow, false);
  assert.equal(atThreshold.code, 'CODEX_WEEKLY_QUOTA_NOT_RESET_NO_RETURN');

  // Fresh post-handover & post-reset observation > threshold -> allowed
  const okReturn = evaluateControllerAction({
    action: 'EVALUATE_RETURN_TO_ORIGIN',
    originController: codex,
    targetController: codex,
    receiverProof: makeReceiver(codex),
    handoverAt,
    priorResetAt: resetAt,
    observations: [{
      source: 'CODEX_USAGE_REPORT',
      client_kind: 'codex',
      window: 'weekly',
      observed_at: OBS_AT,
      remaining_pct: 100,
      exhausted: false,
      reset_at: '2027-01-04T11:30:00.000Z'
    }],
    now: NOW
  });
  assert.equal(okReturn.allow, true);
  assert.equal(okReturn.reset_verified, true);
});

test('probeUsage uses agy usage --json, preserves provenance/timestamps, and fails closed on missing or invalid output', () => {
  let capturedArgs = null;
  const ok = probeUsage({
    agyExe: 'agy',
    now: NOW,
    spawnSyncFn: (_cmd, args) => {
      capturedArgs = args;
      return {
        status: 0,
        stdout: JSON.stringify({
          groups: {
            gemini: {
              weekly: { remaining_pct: 62, exhausted: false, reset_at: '2027-01-01T00:00:00.000Z' },
              '5h': { remaining_pct: 95, exhausted: false, reset_at: '2026-12-28T16:00:00.000Z' }
            },
            'claude-third-party': {
              weekly: { remaining_pct: 0, exhausted: true, reset_at: '2026-12-28T15:00:00.000Z' }
            }
          }
        }),
        stderr: ''
      };
    }
  });
  assert.deepEqual(capturedArgs, ['usage', '--json']);
  assert.equal(ok.ok, true);
  assert.equal(ok.source, 'AGY_CLI_USAGE_JSON');
  assert.equal(ok.observed_at, NOW_ISO);
  assert.equal(ok.groups.gemini.weekly.remaining_pct, 62);
  assert.equal(ok.groups.gemini['5h'].remaining_pct, 95);
  assert.equal(ok.groups['claude-third-party'].weekly.exhausted, true);

  // Token-only JSON without weekly/5h pct must fail closed (UNKNOWN)
  const tokenOnly = probeUsage({
    agyExe: 'agy',
    now: NOW,
    spawnSyncFn: () => ({
      status: 0,
      stdout: JSON.stringify({ usage: { input_tokens: 500, output_tokens: 200 } }),
      stderr: ''
    })
  });
  assert.equal(tokenOnly.ok, false);
  assert.equal(tokenOnly.status, 'UNKNOWN');
  assert.equal(tokenOnly.code, 'AGY_USAGE_FIELDS_UNAVAILABLE');

  // Non-zero exit redacts any secret and returns UNKNOWN
  const failed = probeUsage({
    agyExe: 'agy',
    now: NOW,
    spawnSyncFn: () => ({
      status: 1,
      stdout: '',
      stderr: 'AUTH_ERR Bearer secret-token-12345678'
    })
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'UNKNOWN');
  assert.ok(!failed.error_summary.includes('secret-token-12345678'));
});

test('durable handover and return persist atomically with CAS, UNKNOWN preservation, and wrong-identity rejection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrl-handover-cas-'));
  try {
    const codex = makeCodex();
    const agy = makeAgyGemini();
    const taskPath = path.join(root, 'tasks', 'DOT_INFRA_311_SAMPLE_20261228.json');
    fs.mkdirSync(path.dirname(taskPath), { recursive: true });
    fs.writeFileSync(taskPath, JSON.stringify({ task_token: 'DOT_INFRA_311_SAMPLE_20261228', immutable: true }), 'utf8');
    const beforeTask = fs.readFileSync(taskPath, 'utf8');

    const handoverQuota = evaluateControllerAction({
      action: 'EVALUATE_HANDOVER',
      currentController: codex,
      originController: codex,
      targetController: agy,
      receiverProof: makeReceiver(agy),
      observations: [
        { source: 'CODEX_USAGE_REPORT', client_kind: 'codex', window: 'weekly', observed_at: OBS_AT, remaining_pct: 8, exhausted: false },
        { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 45, exhausted: false },
        { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: OBS_AT, remaining_pct: 80, exhausted: false }
      ],
      now: NOW
    });
    assert.equal(handoverQuota.allow, true);

    const rec1 = buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 1,
      boundaryKind: 'QUOTA_SAFE_PAUSE',
      originController: codex,
      fromController: codex,
      toController: agy,
      taskRefs: [{ task_id: 'DOT-INFRA-311-SAMPLE-20261228', task_token: 'DOT_INFRA_311_SAMPLE_20261228', state: 'CONTROLLER_READY' }],
      unknownStates: [{
        task_token: 'DOT_INFRA_311_UNKNOWN_20261228',
        phase: 'BuildComplete',
        send_state: 'UNKNOWN',
        no_retry: true,
        evidence_ref: 'state/agy-build-invocations/DOT_INFRA_311_UNKNOWN_20261228.json'
      }],
      inFlightChecks: { active_send_intent: false, active_build_intent: false, active_turn: false },
      receiverProof: makeReceiver(agy),
      quotaEvidenceRef: 'CODEX_8PCT_AGY_45PCT',
      reasonCode: 'CODEX_WEEKLY_BELOW_10PCT',
      recordedAt: NOW_ISO
    });

    const committed1 = commitControllerHandover(rec1, { dataRoot: root, quotaInput: { observations: [handoverQuota.codex_weekly_observation, handoverQuota.agy_weekly_observation, handoverQuota.agy_five_hour_observation] }, now: NOW });
    assert.equal(committed1.ok, true);
    assert.equal(committed1.handover_epoch, 1);

    // Replaying epoch 1 fails CAS conflict
    const dup = commitControllerHandover(rec1, { dataRoot: root, quotaInput: { observations: [handoverQuota.codex_weekly_observation, handoverQuota.agy_weekly_observation, handoverQuota.agy_five_hour_observation] }, now: NOW });
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'HANDOVER_EPOCH_CAS_CONFLICT');

    // Return with wrong identity or dropped UNKNOWN rejected
    const returnQuota = evaluateControllerAction({
      action: 'EVALUATE_RETURN_TO_ORIGIN',
      originController: codex,
      targetController: codex,
      receiverProof: makeReceiver(codex, '2026-12-28T13:05:00.000Z'),
      handoverAt: NOW_ISO,
      observations: [{
        source: 'CODEX_USAGE_REPORT',
        client_kind: 'codex',
        window: 'weekly',
        observed_at: '2026-12-28T13:05:00.000Z',
        remaining_pct: 100,
        exhausted: false
      }],
      now: () => new Date('2026-12-28T13:10:00.000Z')
    });
    assert.equal(returnQuota.allow, true);

    const badReturn = buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 2,
      boundaryKind: 'RESET_VERIFIED_RETURN',
      originController: codex,
      fromController: agy,
      toController: codex,
      unknownStates: [],
      inFlightChecks: { active_send_intent: false, active_build_intent: false, active_turn: false },
      receiverProof: makeReceiver(codex, '2026-12-28T13:05:00.000Z'),
      quotaEvidenceRef: 'CODEX_RESET_100PCT',
      reasonCode: 'CODEX_RESET_VERIFIED',
      resetVerified: true,
      recordedAt: '2026-12-28T13:10:00.000Z'
    });
    assert.equal(commitControllerReturn(badReturn, {
      dataRoot: root,
      quotaInput: { observations: [returnQuota.codex_weekly_observation] },
      now: () => new Date('2026-12-28T13:10:00.000Z')
    }).code, 'UNKNOWN_STATE_CANNOT_BE_DROPPED');

    const goodReturn = buildHandoverRecord({
      projectId: 'Multiagent_Loop',
      logicalControllerId: 'ctrl:Multiagent_Loop:main',
      handoverEpoch: 2,
      boundaryKind: 'RESET_VERIFIED_RETURN',
      originController: codex,
      fromController: agy,
      toController: codex,
      unknownStates: rec1.unknown_states,
      inFlightChecks: { active_send_intent: false, active_build_intent: false, active_turn: false },
      receiverProof: makeReceiver(codex, '2026-12-28T13:05:00.000Z'),
      quotaEvidenceRef: 'CODEX_RESET_100PCT',
      reasonCode: 'CODEX_RESET_VERIFIED',
      resetVerified: true,
      recordedAt: '2026-12-28T13:10:00.000Z'
    });
    const committed2 = commitControllerReturn(goodReturn, {
      dataRoot: root,
      quotaInput: { observations: [returnQuota.codex_weekly_observation] },
      now: () => new Date('2026-12-28T13:10:00.000Z')
    });
    assert.equal(committed2.ok, true);
    assert.equal(committed2.handover_epoch, 2);
    assert.equal(readControllerControlState('ctrl:Multiagent_Loop:main', { dataRoot: root, now: () => new Date('2026-12-28T13:10:00.000Z') }).record.unknown_states.length, 1);
    assert.equal(fs.readFileSync(taskPath, 'utf8'), beforeTask);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
