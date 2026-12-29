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

test('probeUsage parses native agy usage --json bucket envelope, preserves 50% boundary precision, and fails closed on invalid or duplicate buckets', () => {
  const realShaped = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6419, reset_time: '2027-01-03T10:01:33Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.755, reset_time: '2026-12-28T16:43:30Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.4788, reset_time: '2027-01-03T17:38:17Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1 }
            ]
          }
        ]
      }
    }
  };

  const runProbe = (payload) => probeUsage({
    agyExe: 'agy',
    now: NOW,
    spawnSyncFn: () => ({
      status: 0,
      stdout: JSON.stringify(payload),
      stderr: ''
    })
  });

  const ok = runProbe(realShaped);
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 'OBSERVED');
  assert.equal(ok.code, 'AGY_USAGE_OBSERVED');
  assert.equal(ok.source, 'AGY_CLI_USAGE_JSON');
  assert.equal(ok.observed_at, NOW_ISO);
  assert.match(ok.evidence_sha256, /^[A-F0-9]{64}$/);
  assert.equal(ok.observations.length, 4);
  assert.equal(ok.groups.gemini.weekly.remaining_pct, 64.19);
  assert.equal(ok.groups.gemini.weekly.exhausted, false);
  assert.equal(ok.groups.gemini.weekly.reset_at, '2027-01-03T10:01:33.000Z');
  assert.equal(ok.groups.gemini['5h'].remaining_pct, 75.5);
  assert.equal(ok.groups.gemini['5h'].reset_at, '2026-12-28T16:43:30.000Z');
  assert.equal(ok.groups['claude-third-party'].weekly.remaining_pct, 47.88);
  assert.equal(ok.groups['claude-third-party'].weekly.reset_at, '2027-01-03T17:38:17.000Z');
  assert.equal(ok.groups['claude-third-party']['5h'].remaining_pct, 100);
  assert.equal(ok.groups['claude-third-party']['5h'].exhausted, false);
  assert.equal(ok.groups['claude-third-party']['5h'].reset_at, null);

  const policyAllowed = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: ok.observations,
    now: NOW
  });
  assert.equal(policyAllowed.allow, true);
  assert.equal(policyAllowed.weekly_remaining_pct, 64.19);

  // 50% boundary precision: exact 0.5 -> protected, just above 0.5 -> allowed, 0 -> exhausted
  const makeGeminiPayload = (weeklyFraction, fiveHourFraction = 0.5) => ({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [{
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: weeklyFraction, reset_time: '2027-01-03T10:01:33Z' },
            { id: 'gemini-5h', window: '5h', remaining_fraction: fiveHourFraction }
          ]
        }]
      }
    }
  });

  const atExact50 = runProbe(makeGeminiPayload(0.5));
  assert.equal(atExact50.ok, true);
  assert.equal(atExact50.groups.gemini.weekly.remaining_pct, 50);
  const evalAt50 = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: atExact50.observations,
    now: NOW
  });
  assert.equal(evalAt50.allow, false);
  assert.equal(evalAt50.code, 'AGY_GEMINI_WEEKLY_RESERVE_PROTECTED');

  const justAbove50 = runProbe(makeGeminiPayload(0.5001));
  assert.equal(justAbove50.ok, true);
  assert.equal(justAbove50.groups.gemini.weekly.remaining_pct, 50.01);
  const evalAbove50 = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: justAbove50.observations,
    now: NOW
  });
  assert.equal(evalAbove50.allow, true);
  assert.equal(evalAbove50.weekly_remaining_pct, 50.01);

  const tinyAbove50 = runProbe(makeGeminiPayload(0.500001));
  assert.equal(tinyAbove50.ok, true);
  assert.equal(tinyAbove50.groups.gemini.weekly.remaining_pct, 50.0001);
  assert.equal(evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    observations: tinyAbove50.observations,
    now: NOW
  }).allow, true);

  const zeroExhausted = runProbe(makeGeminiPayload(0, 0));
  assert.equal(zeroExhausted.ok, true);
  assert.equal(zeroExhausted.groups.gemini.weekly.remaining_pct, 0);
  assert.equal(zeroExhausted.groups.gemini.weekly.exhausted, true);
  assert.equal(zeroExhausted.groups.gemini['5h'].exhausted, true);

  // Fail-closed invalid, mismatched, missing, token-only, and duplicate cases
  const invalidCases = [
    ['non-SUCCESS status', { ...realShaped, status: 'ERROR' }],
    ['wrong command name', { status: 'SUCCESS', command: { name: 'models', data: realShaped.command.data } }],
    ['token-only native data', { status: 'SUCCESS', command: { name: 'usage', data: { usage: { input_tokens: 100 } } } }],
    ['empty groups', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }],
    ['unknown group name', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Other Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.8 }] }] } } }],
    ['unknown bucket id', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-monthly', window: 'weekly', remaining_fraction: 0.8 }] }] } } }],
    ['mismatched group and bucket id', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Claude and GPT models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.8 }] }] } } }],
    ['mismatched window and bucket id', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: '5h', remaining_fraction: 0.8 }] }] } } }],
    ['fraction below 0', makeGeminiPayload(-0.01)],
    ['fraction above 1', makeGeminiPayload(1.01)],
    ['fraction as string', makeGeminiPayload('0.6419')],
    ['exhausted with positive fraction', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6, exhausted: true }] }] } } }],
    ['invalid reset_time', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6, reset_time: 'not-a-timestamp' }] }] } } }],
    ['contradictory exhausted flag', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0, exhausted: false }] }] } } }],
    ['duplicate bucket same value', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6 }, { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6 }] }] } } }],
    ['contradictory duplicate bucket', { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.6 }, { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.2 }] }] } } }]
  ];

  for (const [label, payload] of invalidCases) {
    const res = runProbe(payload);
    assert.equal(res.ok, false, `expected fail-closed for ${label}`);
    assert.equal(res.status, 'UNKNOWN', `expected UNKNOWN status for ${label}`);
    assert.equal(res.observations.length, 0, `expected empty observations for ${label}`);
    assert.deepEqual(res.groups, {}, `expected empty groups for ${label}`);
  }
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

test('EVALUATE_ORDINARY_WORKER_DISPATCH enforces Gemini-only execution, denies Claude as consultation-only, and scopes 5h checks to requested model', () => {
  const obs = [
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: OBS_AT, remaining_pct: 65, exhausted: false },
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: OBS_AT, remaining_pct: 80, exhausted: false },
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'claude-third-party', window: 'weekly', observed_at: OBS_AT, remaining_pct: 90, exhausted: false },
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'claude-third-party', window: '5h', observed_at: OBS_AT, remaining_pct: 90, exhausted: false }
  ];

  const geminiAllowed = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-4-hydrogen-high',
    observations: obs,
    agyQuotaStatus: {
      schema_version: 2,
      executor: 'agy-cli',
      status: 'EXHAUSTED',
      failure_category: 'QUOTA_EXHAUSTED',
      overage_policy: 'DENY_PAID_OVERAGE',
      scope: 'PROVIDER_GROUP',
      model_group: 'claude-third-party',
      model: 'claude-opus-5-5-medium',
      groups: [{
        status: 'EXHAUSTED',
        failure_category: 'QUOTA_EXHAUSTED',
        overage_policy: 'DENY_PAID_OVERAGE',
        scope: 'PROVIDER_GROUP',
        model_group: 'claude-third-party',
        model: 'claude-opus-5-5-medium',
        expires_at: '2026-12-28T16:00:00.000Z'
      }]
    },
    now: NOW
  });
  assert.equal(geminiAllowed.allow, true);
  assert.equal(geminiAllowed.requested_model, 'gemini-4-hydrogen-high');

  const claudeDenied = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'claude-opus-5-5-medium',
    observations: obs,
    now: NOW
  });
  assert.equal(claudeDenied.allow, false);
  assert.equal(claudeDenied.code, 'AGY_CLAUDE_CONSULTATION_ONLY_NO_EXECUTION');
  assert.equal(claudeDenied.no_retry, true);

  const unsupportedDenied = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'unknown-model',
    observations: obs,
    now: NOW
  });
  assert.equal(unsupportedDenied.allow, false);
  assert.equal(unsupportedDenied.code, 'AGY_MODEL_GROUP_UNSUPPORTED');
});

test('real legacy unscoped v1 record + observed 95.88%/83.52% Gemini usage preserves UNKNOWN, never infers scope, and enforces active negatives & ordering', () => {
  const legacyRecord = {
    schema_version: 1,
    executor: 'agy-cli',
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    error_code: 'AGY_QUOTA_EXHAUSTED',
    source_task_token: 'DOT_INFRA_LEGACY_SAMPLE_20261227_01',
    source_submission_state: 'UNKNOWN',
    model: 'Claude Opus 5.5',
    observed_at: '2026-12-27T18:11:32.373Z',
    sanitized_message: '5-hour third-party usage limit reached. Resets in 4h26m43s.'
  };
  const legacySnapshot = JSON.stringify(legacyRecord);

  const freshGeminiObs = (nowIso) => ([
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: nowIso, remaining_pct: 95.88, exhausted: false },
    { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: nowIso, remaining_pct: 83.52, exhausted: false }
  ]);

  // 1ms before 22:38:15.373Z: fresh 95.88%/83.52% usage must NOT establish scope or bypass the legacy block
  const preResetIso = '2026-12-27T22:38:15.372Z';
  const beforeReset = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-helium-high',
    observations: freshGeminiObs(preResetIso),
    agyQuotaStatus: legacyRecord,
    now: () => new Date(preResetIso)
  });
  assert.equal(beforeReset.allow, false);
  assert.equal(beforeReset.code, 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN');
  assert.equal(beforeReset.five_hour.scope_decision.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
  assert.equal(beforeReset.five_hour.scope_decision.quota_scope, 'SHARED_OR_UNKNOWN');

  // At exact reset 22:38:15.373Z: verified countdown retires the quota block; original record & UNKNOWN state remain untouched
  const atResetIso = '2026-12-27T22:38:15.373Z';
  const atReset = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-helium-high',
    observations: freshGeminiObs(atResetIso),
    agyQuotaStatus: legacyRecord,
    now: () => new Date(atResetIso)
  });
  assert.equal(atReset.allow, true);
  assert.equal(atReset.code, 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED');
  assert.equal(atReset.weekly_remaining_pct, 95.88);
  assert.equal(atReset.five_hour_observation.remaining_pct, 83.52);
  assert.equal(JSON.stringify(legacyRecord), legacySnapshot);
  assert.equal(legacyRecord.source_submission_state, 'UNKNOWN');

  // Genuinely unknown unbounded legacy record (no countdown/expiry) remains blocked even after reset time
  const unknownUnbounded = {
    ...legacyRecord,
    sanitized_message: '5-hour usage limit reached.'
  };
  const unboundedDenied = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-helium-high',
    observations: freshGeminiObs(atResetIso),
    agyQuotaStatus: unknownUnbounded,
    now: () => new Date(atResetIso)
  });
  assert.equal(unboundedDenied.allow, false);
  assert.equal(unboundedDenied.code, 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN');
  assert.equal(unboundedDenied.five_hour.scope_decision.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');

  // Active same-provider (gemini) exhaustion blocks even with fresh 95.88%/83.52%
  const activeSameProvider = evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-4-hydrogen-high',
    observations: freshGeminiObs(atResetIso),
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
        expires_at: '2026-12-27T23:30:00.000Z'
      }]
    },
    now: () => new Date(atResetIso)
  });
  assert.equal(activeSameProvider.allow, false);
  assert.equal(activeSameProvider.code, 'AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN');
  assert.equal(activeSameProvider.five_hour.scope_decision.code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');

  // Ordering & expiry: expired shared + active claude-third-party allows Gemini; active shared + expired claude blocks Gemini
  const expiredSharedActiveClaude = {
    schema_version: 2,
    executor: 'agy-cli',
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    scope: 'PROVIDER_GROUP',
    model_group: 'claude-third-party',
    model: 'claude-opus-5-5-medium',
    groups: [
      {
        status: 'EXHAUSTED',
        failure_category: 'QUOTA_EXHAUSTED',
        overage_policy: 'DENY_PAID_OVERAGE',
        scope: 'SHARED_OR_UNKNOWN',
        model_group: 'SHARED_OR_UNKNOWN',
        model: null,
        expires_at: '2026-12-27T22:38:15.373Z'
      },
      {
        status: 'EXHAUSTED',
        failure_category: 'QUOTA_EXHAUSTED',
        overage_policy: 'DENY_PAID_OVERAGE',
        scope: 'PROVIDER_GROUP',
        model_group: 'claude-third-party',
        model: 'claude-opus-5-5-medium',
        expires_at: '2026-12-28T01:00:00.000Z'
      }
    ]
  };
  assert.equal(evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-4-hydrogen-high',
    observations: freshGeminiObs(atResetIso),
    agyQuotaStatus: expiredSharedActiveClaude,
    now: () => new Date(atResetIso)
  }).allow, true);

  const activeSharedExpiredClaude = {
    ...expiredSharedActiveClaude,
    scope: 'SHARED_OR_UNKNOWN',
    model_group: 'SHARED_OR_UNKNOWN',
    model: null,
    groups: [
      { ...expiredSharedActiveClaude.groups[1], expires_at: '2026-12-27T22:00:00.000Z' },
      { ...expiredSharedActiveClaude.groups[0], expires_at: '2026-12-28T01:00:00.000Z' }
    ]
  };
  assert.equal(evaluateControllerAction({
    action: 'EVALUATE_ORDINARY_WORKER_DISPATCH',
    requestedModel: 'gemini-4-hydrogen-high',
    observations: freshGeminiObs(atResetIso),
    agyQuotaStatus: activeSharedExpiredClaude,
    now: () => new Date(atResetIso)
  }).allow, false);
});

test('ordinary AGY Plan preflight and Build invokeBuildOnce enforce the same scoped policy, Gemini weekly >50%, and usable 5h offline', async () => {
  const crypto = require('node:crypto');
  const controllerDispatch = require('../../src/dispatch/controller-dispatch-task.js');
  const agyRunner = require('../../src/driver/agy-primary-task-runner.js');
  const { writeTaskBinding } = require('../../src/core/cursor-wake-binding-store.js');
  const { workspacePath } = require('../../src/core/workspace-registry.js');

  const sha = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plan-build-gate-'));
  try {
    const taskToken = 'DOT_INFRA_AGY_GATE_TEST_20261230_0001';
    const planToken = 'DOT_INFRA_AGY_GATE_PLAN_20261230_0001';
    const taskId = 'DOT-INFRA-AGY-GATE-TEST-20261230-0001';
    const workspace = workspacePath('multiagent-loop');

    const manifest = {
      schema_version: 1,
      task_token: taskToken,
      task_id: taskId,
      batch_id: 'BATCH_GATE_20261230',
      purpose: 'Verify ordinary AGY Plan and Build quota gate parity offline.',
      executor: 'agy-cli',
      mode: 'Plan',
      mutation: 'READ_ONLY',
      allowed_write_files: [],
      build_mutation: 'ALLOW',
      build_allowed_write_files: ['src/core/agy-cli-contract.js'],
      plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['Plan', 'Build'],
      max_tool_calls: 10,
      max_debug_cycles: 1,
      workspace,
      plan_token: planToken
    };
    const body = 'Inspect and verify the ordinary AGY Plan and Build quota gate strictly offline without touching any shared runtime state or external messaging channels. Keep everything deterministic and synthetic.';
    const envelope = controllerDispatch.contract(manifest, body, { root });

    const planFile = path.join(root, 'state', 'agy-plans', `${taskToken}.plan.md`);
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    fs.writeFileSync(planFile, `TASK_TOKEN: ${taskToken}\nPlan ok.\nPLAN_TOKEN: ${planToken}\n`, 'utf8');
    const planSha = sha(fs.readFileSync(planFile));

    const reviewFile = path.join(root, 'reviews', `${taskToken}.json`);
    fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
    fs.writeFileSync(reviewFile, JSON.stringify({
      schema_version: 1, task_token: taskToken, task_id: taskId, decision: 'ACCEPTED'
    }, null, 2) + '\n', 'utf8');
    const reviewSha = sha(fs.readFileSync(reviewFile));

    const binding = {
      schema_version: 1,
      executor: 'agy-cli',
      state: 'ARMED',
      no_retry: true,
      phase: 'BuildComplete',
      task_id: taskId,
      task_token: taskToken,
      plan_token: planToken,
      expected_workspace: path.resolve(workspace),
      expected_model: 'gemini-4-hydrogen-high',
      plan_expected_model: 'gemini-helium-high',
      build_expected_model: 'gemini-4-hydrogen-high',
      conversation_id: AGY_UUID,
      plan_local_invocation_id: 'agy_inv_11111111-2222-4333-8444-555555555555',
      plan_provider_generation_id: null,
      plans_directory: path.dirname(planFile),
      build_plan_file: planFile,
      build_plan_sha256: planSha,
      plan_review_sha256: reviewSha
    };
    writeTaskBinding(root, binding, { skipCompatPointer: true });

    const quotaPath = agyRunner.quotaStatusPath(root);
    const writeQuota = (obj) => {
      fs.mkdirSync(path.dirname(quotaPath), { recursive: true });
      fs.writeFileSync(quotaPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    };
    const makeProbe = (weeklyPct, fiveHourPct, nowIso) => () => ({
      ok: true,
      status: 'OBSERVED',
      source: 'AGY_CLI_USAGE_JSON',
      observed_at: nowIso,
      observations: [
        { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: 'weekly', observed_at: nowIso, remaining_pct: weeklyPct, exhausted: weeklyPct <= 0 },
        { source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini', window: '5h', observed_at: nowIso, remaining_pct: fiveHourPct, exhausted: fiveHourPct <= 0 }
      ]
    });

    const intentFile = path.join(root, 'state', 'agy-build-invocations', `${taskToken}.json`);
    const nowAt = (iso) => () => new Date(iso);
    const stubPrepare = () => ({ stage: 'VALIDATED', sha256: 'A'.repeat(64) });
    const stubInvoke = () => ({ stage: 'PREFLIGHT', code: 'READY_FOR_AGY_CLI_DISPATCH', sha256: 'A'.repeat(64), report: {} });

    // 1. Weekly <= 50% (50%) denies both Plan preflight and Build invokeBuildOnce before writing build intent
    await assert.rejects(
      () => Promise.resolve().then(() => controllerDispatch.preflight(manifest, envelope, {
        root, now: nowAt(NOW_ISO), prepareFn: stubPrepare, invokeFn: stubInvoke, probeUsageFn: makeProbe(50, 83.52, NOW_ISO)
      })),
      /AGY_GEMINI_WEEKLY_RESERVE_PROTECTED/
    );
    await assert.rejects(
      () => controllerDispatch.invokeBuildOnce(manifest, envelope, {
        root, workspace, now: nowAt(NOW_ISO), probeUsageFn: makeProbe(50, 83.52, NOW_ISO)
      }),
      /AGY_GEMINI_WEEKLY_RESERVE_PROTECTED/
    );
    assert.equal(fs.existsSync(intentFile), false);

    // 2. Usable 5h missing/exhausted (0%) denies both Plan and Build
    await assert.rejects(
      () => Promise.resolve().then(() => controllerDispatch.preflight(manifest, envelope, {
        root, now: nowAt(NOW_ISO), prepareFn: stubPrepare, invokeFn: stubInvoke, probeUsageFn: makeProbe(95.88, 0, NOW_ISO)
      })),
      /AGY_GEMINI_5H_QUOTA_EXHAUSTED/
    );
    await assert.rejects(
      () => controllerDispatch.invokeBuildOnce(manifest, envelope, {
        root, workspace, now: nowAt(NOW_ISO), probeUsageFn: makeProbe(95.88, 0, NOW_ISO)
      }),
      /AGY_GEMINI_5H_QUOTA_EXHAUSTED/
    );
    assert.equal(fs.existsSync(intentFile), false);

    // 3. Pre-expiry legacy v1 record in quota-status.json blocks both Plan and Build even with 95.88% / 83.52%
    const preResetIso = '2026-12-27T22:38:15.372Z';
    const legacyV1 = {
      schema_version: 1,
      executor: 'agy-cli',
      status: 'EXHAUSTED',
      failure_category: 'QUOTA_EXHAUSTED',
      overage_policy: 'DENY_PAID_OVERAGE',
      error_code: 'AGY_QUOTA_EXHAUSTED',
      source_task_token: 'DOT_INFRA_LEGACY_SAMPLE_20261227_01',
      source_submission_state: 'UNKNOWN',
      model: 'claude-opus-5-5-medium',
      observed_at: '2026-12-27T18:11:32.373Z',
      sanitized_message: '5-hour third-party usage limit reached. Resets in 4h26m43s.'
    };
    writeQuota(legacyV1);
    await assert.rejects(
      () => Promise.resolve().then(() => controllerDispatch.preflight(manifest, envelope, {
        root, now: nowAt(preResetIso), prepareFn: stubPrepare, invokeFn: stubInvoke, probeUsageFn: makeProbe(95.88, 83.52, preResetIso)
      })),
      /AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN/
    );
    await assert.rejects(
      () => controllerDispatch.invokeBuildOnce(manifest, envelope, {
        root, workspace, now: nowAt(preResetIso), probeUsageFn: makeProbe(95.88, 83.52, preResetIso)
      }),
      /AGY_GEMINI_5H_QUOTA_UNAVAILABLE_OR_UNKNOWN/
    );
    assert.equal(fs.existsSync(intentFile), false);

    // 4. Direct executeBuild defense-in-depth also blocks pre-reset without spawning agy
    fs.mkdirSync(path.dirname(intentFile), { recursive: true });
    const directIntent = {
      schema_version: 1,
      executor: 'agy-cli',
      task_id: taskId,
      task_token: taskToken,
      plan_token: planToken,
      status: 'BUILD_EXEC_INTENT_NO_RETRY',
      no_retry: true,
      conversation_id: AGY_UUID,
      local_invocation_id: 'agy_inv_22222222-2222-4333-8444-555555555555'
    };
    fs.writeFileSync(intentFile, JSON.stringify(directIntent, null, 2) + '\n', 'utf8');
    await assert.rejects(
      () => agyRunner.executeBuild({
        root,
        e: envelope,
        binding,
        intentFile,
        intent: directIntent,
        approvedFiles: [],
        base: null,
        buildPrompt: 'Execute reviewed Plan.',
        agyExe: path.join(root, 'nonexistent-agy-exe'),
        now: nowAt(preResetIso)
      }),
      /AGY_QUOTA_EXHAUSTED_NO_RETRY/
    );
    const blockedIntent = JSON.parse(fs.readFileSync(intentFile, 'utf8'));
    assert.equal(blockedIntent.submission_state, 'NOT_SUBMITTED');
    assert.equal(blockedIntent.failure_category, 'QUOTA_EXHAUSTED');
    assert.equal(blockedIntent.no_retry, true);

    // 5. After exact reset 22:38:15.373Z with 95.88%/83.52%, Plan preflight & Build gate authorization succeed and quota-status.json remains unmutated
    const atResetIso = '2026-12-27T22:38:15.373Z';
    const ready = controllerDispatch.preflight(manifest, envelope, {
      root, now: nowAt(atResetIso), prepareFn: stubPrepare, invokeFn: stubInvoke, probeUsageFn: makeProbe(95.88, 83.52, atResetIso)
    });
    assert.equal(ready.stage, 'PREFLIGHT');
    assert.equal(ready.quota_gate.weekly_remaining_pct, 95.88);
    assert.equal(ready.quota_gate.five_hour_remaining_pct, 83.52);
    const buildGateAuth = controllerDispatch.assertControllerDispatchAuthorized(root, manifest, envelope, {
      now: nowAt(atResetIso), probeUsageFn: makeProbe(95.88, 83.52, atResetIso)
    });
    assert.equal(buildGateAuth.authorized, true);
    assert.equal(buildGateAuth.quota_gate.build_model, 'gemini-4-hydrogen-high');
    assert.equal(buildGateAuth.quota_gate.weekly_remaining_pct, 95.88);
    assert.equal(JSON.parse(fs.readFileSync(quotaPath, 'utf8')).source_submission_state, 'UNKNOWN');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
