'use strict';
/**
 * agy-cli-contract.test.js
 *
 * Pure unit tests for src/core/agy-cli-contract.js:
 * - Strict model/effort mapping
 * - CLI arg builder & pre-spawn prompt secret rejection
 * - Grounded stream-json parsing (init, step_update, result, error)
 * - Nullable provider_generation_id vs. local_invocation_id
 * - Requested vs. observed model and present vs. absent usage
 * - Private reasoning stripping & secret redaction
 * - Honest quota vs. network/model/auth/unknown classification
 * - Safe next-task Cursor fallback predicate
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../../src/core/agy-cli-contract.js');

const CONV_ID = '11111111-2222-4333-8444-555555555555';
const TASK_TOKEN = 'DOT_AGY_TEST_TOKEN_20261227_01';
const PLAN_TOKEN = 'PLAN_AGY_TEST_TOKEN_20261227_01';

test('unscoped v1 countdown expires only the shared restriction at its original time', () => {
  const legacy = { schema_version: 1, executor: 'agy-cli', status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED', overage_policy: 'DENY_PAID_OVERAGE',
    error_code: 'AGY_QUOTA_EXHAUSTED', source_task_token: TASK_TOKEN,
    source_submission_state: 'UNKNOWN',
    model: 'claude-opus-5-5-medium', observed_at: '2026-12-27T18:11:32.373Z',
    sanitized_message: '5-hour third-party usage limit reached. Resets in 4h26m43s.' };
  const legacySnapshot = JSON.stringify(legacy);
  const decision = (record, model, time) => c.quotaScopeAllows(model, record, { now: () => new Date(time) });
  for (const variant of [legacy, { ...legacy, model: 'Claude Opus 5.5' }]) {
    for (const model of ['claude-sonnet-5-5-medium', 'gemini-4-neon-high', 'gemini-helium-high']) {
      const before = decision(variant, model, '2026-12-27T22:38:15.372Z');
      assert.equal(before.allow, false);
      assert.equal(before.quota_scope, c.QUOTA_SCOPE_SHARED);
      const atReset = decision(variant, model, '2026-12-27T22:38:15.373Z');
      assert.equal(atReset.allow, true);
      assert.equal(atReset.code, 'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION');
      assert.equal(atReset.quota_scope, c.QUOTA_SCOPE_SHARED);
      assert.equal(atReset.quota_group, c.QUOTA_SCOPE_SHARED);
    }
  }
  assert.equal(JSON.stringify(legacy), legacySnapshot);
  for (const model of ['claude-sonnet-5-5-medium', 'gemini-4-neon-high']) {
    for (const change of [{ scope: 'invalid' }, { model_group: 'claude-third-party' },
      { executor: 'other' }, { sanitized_message: '5-hour limit reached.' },
      { sanitized_message: 'Resets in 4h26m43s. Resets in 2h00m00s.' },
      { observed_at: 'invalid' }, { reset_at: 'invalid' },
      { expires_at: '2026-12-27T22:38:15.373Z' }, { expires_at: '2026-12-27T23:00:00.000Z' }]) {
      assert.equal(decision({ ...legacy, ...change }, model, '2026-12-27T23:59:59.000Z').allow, false);
    }
  }
  assert.equal(c.quotaLegacyEvidenceConsistent({
    ...legacy, scope: c.QUOTA_SCOPE_PROVIDER_GROUP, model_group: 'claude-third-party',
    expires_at: '2026-12-27T22:38:15.373Z'
  }), true);
  assert.equal(c.quotaLegacyEvidenceConsistent({
    ...legacy, scope: c.QUOTA_SCOPE_PROVIDER_GROUP, model_group: 'claude-third-party',
    expires_at: '2026-12-27T23:00:00.000Z'
  }), false);
});

test('user AGY profiles map to the locally listed CLI IDs without broadening effort or context', () => {
  for (const [model, reasoning, id, effort] of [
    ['Gemini Helium', 'High', 'gemini-helium-high', 'high'],
    ['Gemini Helium', 'Medium', 'gemini-helium-medium', 'medium'],
    ['Gemini Hydrogen', 'High', 'gemini-4-hydrogen-high', 'high'],
    ['Claude Opus 5.5', 'Medium', 'claude-opus-5-5-medium', 'medium'],
    ['Claude Sonnet 5.5', 'Medium', 'claude-sonnet-5-5-medium', 'medium']
  ]) assert.deepEqual(c.resolveAgyProfile({ model, reasoning, context: 'default', fast: false }), { model: id, effort });
  assert.throws(() => c.resolveAgyProfile({ model: 'Gemini Hydrogen', reasoning: 'Max', context: 'default', fast: false }));
  assert.throws(() => c.resolveAgyProfile({ model: 'Claude Sonnet 5.5', reasoning: 'Medium', context: '300K', fast: false }));
  assert.throws(() => c.resolveAgyProfile({ model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: true }));
});

test('resolveAgyProfile maps only verified Gemini 4 Neon High/Low profiles', () => {
  assert.deepEqual(
    c.resolveAgyProfile({ model: 'Gemini 4 Neon', context: 'default', reasoning: 'High', fast: false }),
    { model: 'gemini-4-neon-high', effort: 'high' }
  );
  assert.deepEqual(
    c.resolveAgyProfile({ model: 'Gemini 4 Neon', context: 'default', reasoning: 'Low', fast: false }),
    { model: 'gemini-4-neon-low', effort: 'low' }
  );
  for (const bad of [
    { model: 'Gemini 4 Neon', context: 'default', reasoning: 'Medium', fast: false },
    { model: 'Gemini 4 Neon', context: 'default', reasoning: 'High', fast: true },
    { model: 'Claude Opus 5.5', context: '300K', reasoning: 'High', fast: false },
    null
  ]) {
    assert.throws(() => c.resolveAgyProfile(bad), /AGY_MODEL_PROFILE_UNSUPPORTED/);
  }
});

test('buildAgyArgs enforces phase flags, conversation binding, delivery modes and prompt secret guard', () => {
  const plan = c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-4-neon-low',
    effort: 'low',
    prompt: 'TASK_TOKEN: ' + TASK_TOKEN + '\nInspect repository read-only.'
  });
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.prompt_delivery, 'argv_bounded');
  assert.equal(plan.stdin_payload, null);
  assert.deepEqual(plan.args.slice(0, 9), [
    '--mode', 'plan', '--model', 'gemini-4-neon-low', '--effort', 'low',
    '--output-format', 'stream-json', '--print'
  ]);

  const buildArgs = c.buildAgyArgs({
    phase: 'build',
    model: 'gemini-4-neon-high',
    effort: 'high',
    conversationId: CONV_ID,
    prompt: 'Execute reviewed Plan.'
  });
  assert.equal(buildArgs.mode, 'accept-edits');
  assert.equal(buildArgs.stdin_payload, null);
  assert.deepEqual(buildArgs.args, [
    '--mode', 'accept-edits',
    '--model', 'gemini-4-neon-high',
    '--effort', 'high',
    '--conversation', CONV_ID,
    '--output-format', 'stream-json',
    '--print',
    'Execute reviewed Plan.'
  ]);
  assert.ok(buildArgs.args.indexOf('--conversation') < buildArgs.args.indexOf('--print'));
  assert.equal(buildArgs.args.at(-1), 'Execute reviewed Plan.');

  assert.throws(() => c.buildAgyArgs({
    phase: 'build',
    model: 'gemini-4-neon-high',
    effort: 'high',
    conversationId: CONV_ID,
    prompt: 'Execute reviewed Plan.',
    promptDelivery: 'stdin'
  }), /AGY_STDIN_DELIVERY_UNVERIFIED/);

  assert.throws(() => c.buildAgyArgs({
    phase: 'build', model: 'gemini-4-neon-low', effort: 'low', prompt: 'Missing conv'
  }), /AGY_BUILD_CONVERSATION_ID_REQUIRED/);

  assert.throws(() => c.buildAgyArgs({
    phase: 'plan', model: 'gemini-4-neon-low', effort: 'low', conversationId: CONV_ID, prompt: 'Plan with conv'
  }), /AGY_PLAN_MUST_START_NEW_CONVERSATION/);

  assert.throws(() => c.buildAgyArgs({
    phase: 'plan', model: 'gemini-4-neon-low', effort: 'high', prompt: 'Effort mismatch'
  }), /AGY_MODEL_EFFORT_MISMATCH/);

  for (const leaky of [
    'Use Bearer secretToken1234567890',
    'Token sk-abcdefghij1234567890',
    'api_key=supersecretvalue123'
  ]) {
    assert.throws(() => c.buildAgyArgs({
      phase: 'plan', model: 'gemini-4-neon-low', effort: 'low', prompt: leaky
    }), /AGY_PROMPT_SECRET_REJECTED_NO_SEND/);
  }
});

test('parseStreamJsonLine and reduceStreamEvents handle real agy 1.5.10 envelopes, usage metadata, nullable provider ID, and fail closed on mismatches/truncation', () => {
  const realLines = [
    JSON.stringify({
      event: 'init',
      conversation_id: CONV_ID,
      init: {
        model: 'gemini-4-neon-low',
        thinking: 'private thought must never survive',
        reasoning_content: 'hidden reasoning'
      }
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: CONV_ID,
        step_index: 0,
        state: 'COMPLETED',
        step_type: 'TOOL_CALL',
        tool_name: 'read_file',
        path: 'C:\\ws\\repo\\src\\a.js',
        thought: 'secret internal monologue'
      }
    }),
    JSON.stringify({
      event: 'result',
      result: {
        conversation_id: CONV_ID,
        status: 'SUCCESS',
        response: 'TASK_TOKEN: ' + TASK_TOKEN + '\nPlan ready.\nPLAN_TOKEN: ' + PLAN_TOKEN,
        duration_seconds: 1.42,
        num_turns: 1,
        usage: {
          input_tokens: 150,
          output_tokens: 40,
          thinking_tokens: 25,
          cache_read_tokens: 80,
          total_tokens: 215
        },
        signature: 'raw-sig-must-be-stripped'
      }
    })
  ];

  const parsed = realLines.map((l, i) => c.parseStreamJsonLine(l, { workspace: 'C:\\ws\\repo', seq: i + 1 }));
  const serialized = JSON.stringify(parsed);
  assert.equal(serialized.includes('private thought'), false);
  assert.equal(serialized.includes('hidden reasoning'), false);
  assert.equal(serialized.includes('secret internal monologue'), false);
  assert.equal(serialized.includes('raw-sig-must-be-stripped'), false);

  const reduced = c.reduceStreamEvents(parsed, {
    requestedModel: 'gemini-4-neon-low',
    taskToken: TASK_TOKEN,
    planToken: PLAN_TOKEN,
    phase: 'plan'
  });
  assert.equal(reduced.conversation_id, CONV_ID);
  assert.equal(reduced.conversation_mismatch, false);
  assert.equal(reduced.provider_generation_id, null);
  assert.equal(reduced.requested_model, 'gemini-4-neon-low');
  assert.equal(reduced.observed_model, 'gemini-4-neon-low');
  assert.equal(reduced.model_verified, true);
  assert.equal(reduced.result_status, 'SUCCESS');
  assert.equal(reduced.result_is_error, false);
  assert.equal(reduced.duration_seconds, 1.42);
  assert.equal(reduced.num_turns, 1);
  assert.equal(reduced.step_count, 1);
  assert.equal(reduced.step_updates[0].step_index, 0);
  assert.equal(reduced.step_updates[0].step_type, 'TOOL_CALL');
  assert.equal(reduced.step_updates[0].tool_name, 'read_file');
  assert.equal(reduced.step_updates[0].state, 'COMPLETED');
  assert.equal(reduced.step_updates[0].target_path_rel, 'src/a.js');
  assert.equal(reduced.usage_observed, true);
  assert.deepEqual(reduced.usage, {
    input_tokens: 150,
    output_tokens: 40,
    thinking_tokens: 25,
    cache_read_tokens: 80,
    total_tokens: 215
  });
  assert.equal(reduced.terminal_token_present, true);
  assert.equal(reduced.plan_token_last_line, true);

  // Absent usage and absent init.model fail closed on model verification without fabricating values.
  const noModelOrUsage = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify({ event: 'init', conversation_id: CONV_ID, init: {} })),
    c.parseStreamJsonLine(JSON.stringify({
      event: 'result',
      result: { conversation_id: CONV_ID, status: 'SUCCESS', response: 'TASK_TOKEN: ' + TASK_TOKEN }
    }))
  ], { requestedModel: 'gemini-4-neon-low', taskToken: TASK_TOKEN, phase: 'build' });
  assert.equal(noModelOrUsage.observed_model, null);
  assert.equal(noModelOrUsage.model_verified, false);
  assert.equal(noModelOrUsage.provider_generation_id, null);
  assert.equal(noModelOrUsage.usage_observed, false);
  assert.equal(noModelOrUsage.usage, null);

  // Truncated stream (no result event) fails closed.
  const truncated = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify({ event: 'init', conversation_id: CONV_ID, init: { model: 'gemini-4-neon-low' } }))
  ], { requestedModel: 'gemini-4-neon-low', taskToken: TASK_TOKEN, phase: 'plan' });
  assert.equal(truncated.result_is_error, true);

  // Mismatched conversation_id across events fails closed.
  const mismatched = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify({ event: 'init', conversation_id: CONV_ID, init: { model: 'gemini-4-neon-low' } })),
    c.parseStreamJsonLine(JSON.stringify({
      event: 'result',
      result: { conversation_id: '99999999-2222-4333-8444-555555555555', status: 'SUCCESS', response: 'TASK_TOKEN: ' + TASK_TOKEN }
    }))
  ], { requestedModel: 'gemini-4-neon-low', taskToken: TASK_TOKEN, phase: 'build' });
  assert.equal(mismatched.conversation_mismatch, true);
  assert.equal(mismatched.conversation_id, null);
  assert.equal(mismatched.result_is_error, true);
});

test('classifyAgyFailure separates quota exhaustion from network/model/auth/unknown and preserves UNKNOWN on side effects', () => {
  const quotaClean = c.classifyAgyFailure({
    exitCode: 1, stderr: 'HTTP 429 RESOURCE_EXHAUSTED: quota exceeded',
    stepCount: 0, hasVisibleOutput: false, workspaceChanged: false
  });
  assert.equal(quotaClean.failure_category, 'QUOTA_EXHAUSTED');
  assert.equal(quotaClean.submission_state, 'NOT_SUBMITTED');
  assert.equal(quotaClean.quota_exhausted, true);

  const quotaAfterSteps = c.classifyAgyFailure({
    exitCode: 1, stderr: 'RESOURCE_EXHAUSTED',
    stepCount: 2, hasVisibleOutput: false, workspaceChanged: false
  });
  assert.equal(quotaAfterSteps.failure_category, 'QUOTA_EXHAUSTED');
  assert.equal(quotaAfterSteps.submission_state, 'UNKNOWN');

  const net = c.classifyAgyFailure({ exitCode: 1, stderr: 'connect ECONNRESET' });
  assert.equal(net.failure_category, 'NETWORK_ERROR');
  assert.equal(net.quota_exhausted, false);

  const auth = c.classifyAgyFailure({ exitCode: 1, stderr: 'HTTP 401 UNAUTHENTICATED' });
  assert.equal(auth.failure_category, 'AUTH_ERROR');
  assert.equal(auth.quota_exhausted, false);

  const model = c.classifyAgyFailure({ exitCode: 1, stderr: 'MODEL_NOT_FOUND: unknown model' });
  assert.equal(model.failure_category, 'MODEL_ERROR');
  assert.equal(model.quota_exhausted, false);

  const timeout = c.classifyAgyFailure({ timedOut: true });
  assert.equal(timeout.failure_category, 'UNKNOWN_OUTCOME');
  assert.equal(timeout.submission_state, 'UNKNOWN');
});

test('canFallbackNextTaskToCursor allows fallback only for a fresh unused opted-in task after proven quota non-submission', () => {
  const quotaStatus = {
    schema_version: 1,
    executor: 'agy-cli',
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    source_task_token: 'DOT_AGY_PRIOR_TOKEN_20261227_00',
    source_submission_state: 'NOT_SUBMITTED'
  };
  const nextManifest = {
    task_token: TASK_TOKEN,
    executor: 'agy-cli',
    executor_fallback: 'CURSOR_NEXT_TASK_ONLY'
  };

  const allowed = c.canFallbackNextTaskToCursor({
    manifest: nextManifest,
    quotaStatus,
    taskUnused: true,
    activeOrUnknownLeaseOnWorkspace: false
  });
  assert.equal(allowed.allow, true);
  assert.equal(allowed.reason, 'AGY_QUOTA_EXHAUSTED_SAFE_NEXT_TASK_FALLBACK');
  assert.match(allowed.prior_quota_event_sha256, /^[A-F0-9]{64}$/);

  // Same token as quota source is never retried via fallback.
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: { ...nextManifest, task_token: quotaStatus.source_task_token },
    quotaStatus, taskUnused: true, activeOrUnknownLeaseOnWorkspace: false
  }).allow, false);

  // Active or UNKNOWN lease blocks fallback.
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: nextManifest, quotaStatus, taskUnused: true, activeOrUnknownLeaseOnWorkspace: true
  }).allow, false);

  // Non-opt-in manifest blocks fallback.
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: { ...nextManifest, executor_fallback: 'NONE' },
    quotaStatus, taskUnused: true, activeOrUnknownLeaseOnWorkspace: false
  }).allow, false);

  // Already-used task blocks fallback.
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: nextManifest, quotaStatus, taskUnused: false, activeOrUnknownLeaseOnWorkspace: false
  }).allow, false);
});

test('result event projection persists bounded sanitized visible text while retaining original response_sha256', () => {
  const secretResponse = [
    'Build done.',
    'Authorization: Bearer super_secret_token_12345',
    'api_key=my_secret_key_value',
    'Token sk-abcdefgh1234567890',
    'TASK_TOKEN: ' + TASK_TOKEN
  ].join('\n');
  const line = JSON.stringify({
    event: 'result',
    result: {
      conversation_id: CONV_ID,
      status: 'SUCCESS',
      response: secretResponse,
      thinking: 'PRIVATE_REASONING_NEVER_PERSIST'
    }
  });
  const parsed = c.parseStreamJsonLine(line);
  assert.equal(parsed.type, 'result');
  assert.equal(parsed.response_sha256, c.sha256(secretResponse));
  assert.equal(parsed.response_chars, secretResponse.length);
  assert.equal(parsed.visible_response_truncated, false);
  assert.equal(parsed.visible_response_sanitized.includes('super_secret_token_12345'), false);
  assert.equal(parsed.visible_response_sanitized.includes('my_secret_key_value'), false);
  assert.equal(parsed.visible_response_sanitized.includes('sk-abcdefgh1234567890'), false);
  assert.equal(parsed.visible_response_sanitized.includes('PRIVATE_REASONING_NEVER_PERSIST'), false);
  assert.equal(parsed.visible_response_sanitized.includes('Bearer [REDACTED]'), true);
  assert.equal(parsed.visible_response_sanitized.includes('[REDACTED_TOKEN]'), true);
  assert.equal(parsed.visible_response_sanitized.endsWith('TASK_TOKEN: ' + TASK_TOKEN), true);

  // Oversized response is bounded in event projection while retaining exact original response_sha256.
  const longResponse = 'x'.repeat(9000) + '\nTASK_TOKEN: ' + TASK_TOKEN;
  const longParsed = c.parseStreamJsonLine(JSON.stringify({
    event: 'result',
    result: { conversation_id: CONV_ID, status: 'SUCCESS', response: longResponse }
  }));
  assert.equal(longParsed.response_sha256, c.sha256(longResponse));
  assert.equal(longParsed.visible_response_truncated, true);
  assert.equal(longParsed.visible_response_sanitized.length, 8000);
});

test('reduceStreamEvents enforces strict unformatted final TASK_TOKEN line', () => {
  const initEv = c.parseStreamJsonLine(JSON.stringify({
    event: 'init',
    conversation_id: CONV_ID,
    init: { model: 'gemini-4-neon-low' }
  }));

  for (const badLastLine of [
    '`TASK_TOKEN: ' + TASK_TOKEN + '`',
    '**TASK_TOKEN: ' + TASK_TOKEN + '**',
    'TASK_TOKEN: ' + TASK_TOKEN + '.',
    'TASK_TOKEN: ' + TASK_TOKEN + '\nextra trailing line'
  ]) {
    const resEv = c.parseStreamJsonLine(JSON.stringify({
      event: 'result',
      result: { conversation_id: CONV_ID, status: 'SUCCESS', response: 'Done.\n' + badLastLine }
    }));
    const reduced = c.reduceStreamEvents([initEv, resEv], {
      requestedModel: 'gemini-4-neon-low',
      taskToken: TASK_TOKEN,
      phase: 'build'
    });
    assert.equal(reduced.terminal_last_line_token, false, 'should reject: ' + badLastLine);
  }

  const goodResEv = c.parseStreamJsonLine(JSON.stringify({
    event: 'result',
    result: { conversation_id: CONV_ID, status: 'SUCCESS', response: 'Done.\nTASK_TOKEN: ' + TASK_TOKEN }
  }));
  const goodReduced = c.reduceStreamEvents([initEv, goodResEv], {
    requestedModel: 'gemini-4-neon-low',
    taskToken: TASK_TOKEN,
    phase: 'build'
  });
  assert.equal(goodReduced.terminal_last_line_token, true);
});

test('provider-group quota isolation separates evidenced Claude exhaustion from Gemini while failing closed on shared/unknown', () => {
  const claudeQuota = {
    schema_version: 1,
    executor: 'agy-cli',
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    source_task_token: 'DOT_INFRA_AGY_CLAUDE_FAILURE_GUIDE_20261228_0210',
    source_submission_state: 'UNKNOWN',
    model: 'claude-opus-5-5-medium',
    model_group: c.providerGroupOf('claude-opus-5-5-medium'),
    scope: c.QUOTA_SCOPE_PROVIDER_GROUP,
    error_code: 'AGY_QUOTA_EXHAUSTED'
  };
  assert.equal(c.providerGroupOf('claude-opus-5-5-medium'), 'claude-third-party');
  assert.equal(c.providerGroupOf('claude-sonnet-5-5-medium'), 'claude-third-party');
  assert.equal(c.providerGroupOf('gemini-helium-high'), 'gemini');
  assert.equal(c.providerGroupOf('other-model'), c.QUOTA_SCOPE_SHARED);

  const same = c.quotaScopeAllows('claude-sonnet-5-5-medium', claudeQuota);
  assert.equal(same.allow, false);
  assert.equal(same.code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  assert.equal(same.quota_scope, c.QUOTA_SCOPE_PROVIDER_GROUP);

  const cross = c.quotaScopeAllows('gemini-helium-high', claudeQuota);
  assert.equal(cross.allow, true);
  assert.equal(cross.code, 'QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED');

  for (const bad of [
    { ...claudeQuota, model: null },
    { ...claudeQuota, model: 'unknown-model' },
    { ...claudeQuota, scope: c.QUOTA_SCOPE_SHARED },
    { ...claudeQuota, source_submission_state: 'UNKNOWN', overage_policy: 'ALLOW_PAID' }
  ]) {
    const verdict = c.quotaScopeAllows('gemini-helium-high', bad);
    assert.equal(verdict.allow, false, JSON.stringify(bad));
  }
  assert.equal(c.quotaScopeAllows('gemini-helium-high', null).allow, true);

  // Cross-group allowance never relaxes the original next-task Cursor fallback contract.
  const quotaStatus = {
    schema_version: 1,
    executor: 'agy-cli',
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    source_task_token: 'DOT_AGY_PRIOR_TOKEN_20261227_00',
    source_submission_state: 'NOT_SUBMITTED',
    model: 'claude-opus-5-5-medium'
  };
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: { task_token: TASK_TOKEN, executor: 'agy-cli', executor_fallback: 'NONE' },
    quotaStatus, taskUnused: true, activeOrUnknownLeaseOnWorkspace: false
  }).allow, false);
  assert.equal(c.canFallbackNextTaskToCursor({
    manifest: { task_token: TASK_TOKEN, executor: 'agy-cli', executor_fallback: 'CURSOR_NEXT_TASK_ONLY' },
    quotaStatus, taskUnused: true, activeOrUnknownLeaseOnWorkspace: true
  }).allow, false);
});

test('multi-group quota evidence respects actual expiry and fails closed on missing/invalid/contradictory scope or group', () => {
  const now = new Date('2026-12-28T05:00:00.000Z');
  const future = '2026-12-28T09:00:00.000Z';
  const past = '2026-12-28T04:00:00.000Z';
  const entry = (model, expires_at = future) => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'PROVIDER_GROUP',
    model_group: c.providerGroupOf(model), model, expires_at
  });
  const status = (groups, extra = {}) => ({
    schema_version: c.QUOTA_EVIDENCE_SCHEMA, executor: 'agy-cli',
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'PROVIDER_GROUP',
    model: groups[0]?.model || null,
    model_group: c.providerGroupOf(groups[0]?.model || null),
    groups, ...extra
  });

  const both = status([entry('claude-opus-5-5-medium'), entry('gemini-helium-high')]);
  for (const model of ['claude-sonnet-5-5-medium', 'gemini-4-neon-low']) {
    const d = c.quotaScopeAllows(model, both, { now });
    assert.equal(d.allow, false);
    assert.equal(d.code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  }

  // Expired Claude evidence does not block Claude; unexpired Gemini still blocks Gemini.
  const claudeExpired = status([entry('claude-opus-5-5-medium', past), entry('gemini-helium-high')]);
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', claudeExpired, { now }).allow, true);
  assert.equal(c.quotaScopeAllows('gemini-4-neon-low', claudeExpired, { now }).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  // Unlisted/unknown requested model fails closed whenever any active v2 restriction exists.
  const unknownOnActiveV2 = c.quotaScopeAllows('unlisted-model', claudeExpired, { now });
  assert.equal(unknownOnActiveV2.allow, false);
  assert.equal(unknownOnActiveV2.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
  // Reverse order: expired Gemini, unexpired Claude.
  const geminiExpired = status([entry('gemini-helium-high', past), entry('claude-opus-5-5-medium')]);
  assert.equal(c.quotaScopeAllows('gemini-4-neon-low', geminiExpired, { now }).allow, true);
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', geminiExpired, { now }).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  assert.equal(c.quotaScopeAllows('unlisted-model', geminiExpired, { now }).code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
  // All expired means no active exhaustion; no reset time is invented.
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', status([entry('claude-opus-5-5-medium', past)]), { now }).allow, true);
  assert.equal(c.quotaScopeAllows('unlisted-model', status([entry('claude-opus-5-5-medium', past)]), { now }).allow, true);

  // Legacy single-record read compatibility (no schema_version/groups) requires valid scope and matching group.
  const legacy = { status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: c.QUOTA_SCOPE_PROVIDER_GROUP,
    model_group: c.providerGroupOf('claude-opus-5-5-medium'),
    model: 'claude-opus-5-5-medium' };
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', legacy, { now }).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  assert.equal(c.quotaScopeAllows('gemini-helium-high', legacy, { now }).allow, true);
  const legacyExpired = { ...legacy, reset_at: past };
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', legacyExpired, { now }).code,
    'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION');

  const malformed = [
    status([{ ...entry('claude-opus-5-5-medium'), scope: undefined }]),
    status([{ ...entry('claude-opus-5-5-medium'), scope: 'SHARED_OR_UNKNOWN' }]),
    status([{ ...entry('claude-opus-5-5-medium'), model: null }]),
    status([{ ...entry('claude-opus-5-5-medium'), model: 'unknown-model' }]),
    status([{ ...entry('claude-opus-5-5-medium'), model_group: 'gemini' }]),
    status([{ ...entry('claude-opus-5-5-medium'), overage_policy: 'ALLOW_PAID' }]),
    status([{ ...entry('claude-opus-5-5-medium'), status: 'ACTIVE' }]),
    status([{ ...entry('claude-opus-5-5-medium'), expires_at: 'not-a-date' }]),
    status([{ ...entry('claude-opus-5-5-medium'), expires_at: future, reset_at: past }]),
    status([entry('gemini-helium-high', past), { ...entry('claude-opus-5-5-medium'), expires_at: 'garbage' }]),
    status([entry('claude-opus-5-5-medium')], { scope: 'SHARED_OR_UNKNOWN' }),
    status([])
  ];
  for (const bad of malformed) {
    for (const model of ['claude-opus-5-5-medium', 'gemini-helium-high', 'unlisted-model']) {
      const verdict = c.quotaScopeAllows(model, bad, { now });
      assert.equal(verdict.allow, false, JSON.stringify({ bad, model }));
      assert.equal(verdict.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    }
  }
  assert.equal(c.quotaExpiryMs({ expires_at: future, reset_at: future }).ok, true);
  assert.equal(c.quotaExpiryMs({ expires_at: future, reset_at: past }).code, 'QUOTA_EXPIRY_CONTRADICTORY');
  assert.equal(c.quotaExpiryMs({ expires_at: 'nope' }).code, 'QUOTA_EXPIRY_INVALID');
});

test('v2 groups are the sole authority: expired shared evidence never blocks Gemini, and advisory top-level fields never override groups', () => {
  const now = new Date('2026-12-28T07:00:00.000Z');
  const entry = (model, expires_at, scope = 'PROVIDER_GROUP') => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope,
    model_group: scope === 'SHARED_OR_UNKNOWN' ? 'SHARED_OR_UNKNOWN' : c.providerGroupOf(model),
    model, ...(expires_at ? { expires_at } : {})
  });
  const status = (groups, extra = {}) => ({
    schema_version: c.QUOTA_EVIDENCE_SCHEMA, executor: 'agy-cli',
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'PROVIDER_GROUP',
    model: 'gemini-helium-high', model_group: 'gemini', groups, ...extra
  });

  // Shared entry positively expired at 06:00Z; Gemini remains blocked until 09:00Z.
  const sharedExpired = status([
    entry(null, '2026-12-28T06:00:00.000Z', 'SHARED_OR_UNKNOWN'),
    entry('gemini-helium-high', '2026-12-28T09:00:00.000Z')
  ]);
  assert.equal(c.quotaScopeAllows('gemini-helium-high', sharedExpired, { now }).code,
    'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  assert.equal(c.quotaScopeAllows('gemini-helium-high', sharedExpired,
    { now: new Date('2026-12-28T09:00:00.000Z') }).allow, true);

  // Shared entry unexpired blocks every model, regardless of advisory top-level scope.
  const sharedActive = status([
    entry(null, '2026-12-28T08:00:00.000Z', 'SHARED_OR_UNKNOWN'),
    entry('gemini-helium-high', '2026-12-28T09:00:00.000Z')
  ], { scope: 'SHARED_OR_UNKNOWN' });
  for (const model of ['claude-opus-5-5-medium', 'gemini-helium-high', 'unlisted-model']) {
    assert.equal(c.quotaScopeAllows(model, sharedActive, { now }).code,
      'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
  }
  // Once shared expires, surviving Claude still blocks Claude while Gemini is allowed.
  const sharedExpiredClaude = status([
    entry(null, '2026-12-28T06:00:00.000Z', 'SHARED_OR_UNKNOWN'),
    entry('claude-opus-5-5-medium', '2026-12-28T09:00:00.000Z')
  ]);
  assert.equal(c.quotaScopeAllows('gemini-helium-high', sharedExpiredClaude, { now }).allow, true);
  assert.equal(c.quotaScopeAllows('claude-sonnet-5-5-medium', sharedExpiredClaude, { now }).code,
    'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
});

test('quotaEvidenceRank is monotone: unknown and invalid expiry outrank any finite expiry', () => {
  const finite = c.quotaEvidenceRank({ expires_at: '2026-12-28T09:00:00.000Z' });
  const laterFinite = c.quotaEvidenceRank({ expires_at: '2026-12-28T12:00:00.000Z' });
  const unknown = c.quotaEvidenceRank({ observed_at: '2026-12-28T05:00:00.000Z' });
  const invalid = c.quotaEvidenceRank({ expires_at: 'not-a-date' });
  const contradictory = c.quotaEvidenceRank({
    expires_at: '2026-12-28T09:00:00.000Z', reset_at: '2026-12-28T08:00:00.000Z'
  });
  const invalidMarker = c.quotaEvidenceRank({ expires_at_invalid: true });
  assert.equal(finite.order, Date.parse('2026-12-28T09:00:00.000Z'));
  assert.ok(laterFinite.order > finite.order);
  assert.equal(unknown.order, Number.POSITIVE_INFINITY);
  assert.equal(invalid.order, Number.POSITIVE_INFINITY);
  assert.equal(contradictory.order, Number.POSITIVE_INFINITY);
  assert.equal(invalidMarker.order, Number.POSITIVE_INFINITY);
  assert.equal(unknown.invalid, false);
  assert.equal(invalid.invalid, true);
  assert.equal(contradictory.invalid, true);
  assert.equal(invalidMarker.invalid, true);
});

test('bounded legacy explicit countdown parses Resets in 4h26m43s at the exact expiry boundary and rejects ambiguous evidence', () => {
  const observedAt = '2026-12-27T18:11:32.373Z';
  const exactExpiry = Date.parse('2026-12-27T22:38:15.373Z');
  const legacy = (extra = {}) => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'PROVIDER_GROUP',
    model: 'claude-opus-5-5-medium', model_group: 'claude-third-party',
    observed_at: observedAt,
    sanitized_message: '5-hour third-party usage limit reached. Resets in 4h26m43s. Switch to Gemini models or wait for your limit to reset.',
    ...extra
  });

  const parsed = c.quotaLegacyCountdownExpiryMs(legacy());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ms, exactExpiry);
  assert.equal(c.quotaEvidenceExpiryMs(legacy()).ms, exactExpiry);

  // 1ms before expiry Claude stays blocked; at the exact expiry it is positively expired.
  const before = c.quotaScopeAllows('claude-sonnet-5-5-medium', legacy(),
    { now: new Date('2026-12-27T22:38:15.372Z') });
  assert.equal(before.code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
  const at = c.quotaScopeAllows('claude-sonnet-5-5-medium', legacy(),
    { now: new Date('2026-12-27T22:38:15.373Z') });
  assert.equal(at.allow, true);
  assert.equal(at.code, 'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION');
  // Gemini was never blocked by the Claude-only legacy record.
  assert.equal(c.quotaScopeAllows('gemini-helium-high', legacy(),
    { now: new Date('2026-12-27T22:38:15.372Z') }).allow, true);

  // Negative: generic text, elapsed-time-only, model identity, missing/invalid observed_at.
  const negatives = [
    legacy({ sanitized_message: '5-hour third-party usage limit reached. Switch to Gemini models.' }),
    legacy({ observed_at: undefined }),
    legacy({ observed_at: 'not-a-timestamp' }),
    legacy({ sanitized_message: 'Resets in 4h60m43s' }),
    legacy({ sanitized_message: 'Resets in 4h26m60s' }),
    legacy({ sanitized_message: 'Resets in 6h00m00s' }),
    legacy({ sanitized_message: 'Resets in 4h26m43s. Resets in 4h26m44s' }),
    legacy({ sanitized_message: 'Resets in 4h26m43s. Reset time 22:00.' }),
    legacy({ sanitized_message: 'Resets in 4h26m43s', expires_at: '2026-12-27T23:00:00.000Z' }),
    legacy({ sanitized_message: 'Resets in 4h26m43s', reset_at: '2026-12-27T23:00:00.000Z' }),
    legacy({ schema_version: 2 }),
  ];
  for (const bad of negatives) {
    assert.equal(c.quotaLegacyCountdownExpiryMs(bad), null, JSON.stringify(bad));
    const verdict = c.quotaScopeAllows('claude-sonnet-5-5-medium', bad,
      { now: new Date('2026-12-27T23:59:59.000Z') });
    assert.equal(verdict.allow, false, JSON.stringify(bad));
  }
});

test('exhausted legacy evidence with missing or BOGUS scope denies Gemini even with a known Claude model', () => {
  const now = new Date('2026-12-28T05:00:00.000Z');
  const base = {
    status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE',
    model: 'claude-opus-5-5-medium'
  };
  const scoped = {
    ...base, scope: c.QUOTA_SCOPE_PROVIDER_GROUP,
    model_group: c.providerGroupOf(base.model)
  };

  assert.equal(c.quotaScopeAllows('gemini-helium-high', scoped, { now }).allow, true);
  for (const bad of [
    { ...base },
    { ...base, scope: null },
    { ...base, scope: 'BOGUS' },
    { ...base, scope: c.QUOTA_SCOPE_SHARED },
    { ...base, scope: c.QUOTA_SCOPE_PROVIDER_GROUP, model_group: 'BOGUS' },
    { ...base, scope: c.QUOTA_SCOPE_PROVIDER_GROUP, model_group: 'gemini' }
  ]) {
    for (const requested of ['gemini-helium-high', 'claude-sonnet-5-5-medium', 'unlisted-model']) {
      const verdict = c.quotaScopeAllows(requested, bad, { now });
      assert.equal(verdict.allow, false, JSON.stringify({ bad, requested }));
      assert.equal(verdict.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
      assert.equal(verdict.quota_scope, c.QUOTA_SCOPE_SHARED);
    }
  }
  // A conflicting paid-overage policy must not authorize a submission.
  assert.equal(c.quotaScopeAllows('gemini-helium-high',
    { ...base, overage_policy: 'ALLOW_PAID' }, { now }).allow, false);
});

test('planTerminalProtocolVerdict classifies real Helium terminal shapes without repairing or retrying', () => {
  const init = c.parseStreamJsonLine(JSON.stringify({
    event: 'init', conversation_id: CONV_ID, init: { model: 'gemini-helium-high' }
  }));
  const success = (response, truncated = false) => c.reduceStreamEvents([init, c.parseStreamJsonLine(JSON.stringify({
    event: 'result',
    result: { conversation_id: CONV_ID, status: 'SUCCESS', is_error: false, response, response_chars: response.length }
  }))], { requestedModel: 'gemini-helium-high', taskToken: TASK_TOKEN, planToken: PLAN_TOKEN, phase: 'plan' });

  const valid = c.planTerminalProtocolVerdict(success('Plan text\nPLAN_TOKEN: ' + PLAN_TOKEN),
    { model: 'gemini-helium-high', phase: 'plan', planToken: PLAN_TOKEN, taskToken: TASK_TOKEN });
  assert.equal(valid.code, 'VALID');
  assert.equal(valid.no_retry, false);

  // Helium 2325: 573-char intro-only SUCCESS with no terminal footer.
  const intro = 'I will inspect the repository structure and existing terminal-wake, dispatch, dispatcher, and watcher contracts strictly read-only.';
  const short = c.planTerminalProtocolVerdict(success(intro),
    { model: 'gemini-helium-high', phase: 'plan', planToken: PLAN_TOKEN, taskToken: TASK_TOKEN });
  assert.equal(short.code, 'TERMINAL_FOOTER_MISSING');
  assert.equal(short.recoverable_from_local_evidence, false);
  assert.equal(short.no_retry, true);

  // Helium 2335: 20256-char SUCCESS projected at MAX_VISIBLE_RESPONSE_EVENT_CHARS = 8000.
  const long = 'x'.repeat(c.MAX_VISIBLE_RESPONSE_EVENT_CHARS);
  const longReduced = success(long);
  longReduced.visible_response_truncated = true;
  longReduced.response_chars = 20256;
  const truncated = c.planTerminalProtocolVerdict(longReduced,
    { model: 'gemini-helium-high', phase: 'plan', planToken: PLAN_TOKEN, taskToken: TASK_TOKEN });
  assert.equal(truncated.code, 'TRUNCATED_PROJECTION');
  assert.equal(truncated.recoverable_from_local_evidence, false);
  assert.equal(truncated.no_retry, true);

  const empty = c.planTerminalProtocolVerdict(success(''),
    { model: 'gemini-helium-high', phase: 'plan', planToken: PLAN_TOKEN, taskToken: TASK_TOKEN });
  assert.equal(empty.code, 'INCOMPLETE_PREFIX');
  assert.equal(c.planTerminalProtocolVerdict({ ...longReduced, model_verified: false },
    { model: 'gemini-helium-high', phase: 'plan', planToken: PLAN_TOKEN }).code, 'UNKNOWN_PROTOCOL_OUTCOME');
});

test('pure dynamic retirement evidence and transition plan fail closed on unknown or active resources', () => {
  const pool = require('../../src/core/worker-resource-pool.js');
  const resource = { executor: 'agy-cli', status: 'REGISTERED', workspace_id: 'multiagent-agy-3',
    workspace_path: 'C:\\ws\\agy-third', worker_id: 'agy-infra-worker-3', project_id: 'Multiagent_Loop',
    controller_id: 'ctl-3' };
  const registryRecord = { revision: 1, workspaces: { 'multiagent-agy-3': { path: resource.workspace_path, executor: 'agy-cli' } },
    resources: [resource] };
  const config = { schema_version: 1, capacity: 2, resources: [
    { worker_id: 'learning-worker', workspace_path: 'D:\\ws\\learning' }
  ] };
  const expectedResourceSha256 = c.sha256(JSON.stringify(resource));
  const request = { workspace_id: 'multiagent-agy-3', worker_id: 'agy-infra-worker-3',
    expectedRevision: 1, expectedResourceSha256 };
  const ok = pool.validateRetirementEvidence({ registryRecord, config, request });
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 'DYNAMIC_RETIREMENT_EVIDENCE_PROVEN');
  const plan = pool.planDynamicResourceTransition({ registryRecord, config, request,
    action: 'RETIRE_IDLE', nowIso: '2026-12-28T00:00:00Z' });
  assert.equal(plan.ok, true);
  assert.equal(plan.next_revision, 2);
  assert.notEqual(plan.before_resources_sha256, plan.after_resources_sha256);

  assert.equal(pool.validateRetirementEvidence({ registryRecord, config,
    request: { ...request, expectedRevision: 0 } }).code, 'DYNAMIC_RETIREMENT_REVISION_CONFLICT');
  assert.equal(pool.validateRetirementEvidence({ registryRecord, config,
    request: { ...request, expectedResourceSha256: 'A'.repeat(64) } }).code, 'DYNAMIC_RETIREMENT_RESOURCE_SHA_MISMATCH');
  assert.equal(pool.validateRetirementEvidence({ registryRecord, config, leases: [
    { worker_id: 'agy-infra-worker-3', state: 'UNKNOWN', workspace_path: resource.workspace_path }
  ], request }).code, 'DYNAMIC_RETIREMENT_ACTIVE_OR_UNKNOWN_LEASE');
  assert.equal(pool.validateRetirementEvidence({ registryRecord, config, workspaceLocks: [
    { worker_id: 'other', workspace_path: resource.workspace_path }
  ], request }).code, 'DYNAMIC_RETIREMENT_WORKSPACE_LOCK_PRESENT');
  assert.equal(pool.planDynamicResourceTransition({ registryRecord, config, request,
    action: 'UNSUPPORTED' }).code, 'DYNAMIC_TRANSITION_ACTION_INVALID');
});

test('reviewed Build accepts a full long Plan and refuses an oversized Windows command line', () => {
  const args = { phase: 'build', model: 'gemini-4-neon-high', effort: 'high', conversationId: CONV_ID };
  const full = 'a'.repeat(16682) + '\nFINAL_PLAN_REQUIREMENT';
  assert.equal(c.buildAgyArgs({ ...args, prompt: full }).args.at(-1), full);
  assert.throws(() => c.buildAgyArgs({ ...args, prompt: '"'.repeat(20000) }),
    /AGY_BUILD_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND/);
  assert.throws(() => c.buildAgyArgs({ ...args, prompt: 'a'.repeat(c.MAX_BUILD_PROMPT_CHARS + 1) }),
    /AGY_PROMPT_EXCEEDS_BOUND/);
});
test('direct Agent phase builds accept-edits new-session args and enforces ALLOW + safe write_scope', () => {
  const agentArgs = c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: 'TASK_TOKEN: ' + TASK_TOKEN + '\nApply bounded edit.\nTASK_TOKEN: ' + TASK_TOKEN
  });
  assert.equal(agentArgs.mode, 'accept-edits');
  assert.equal(agentArgs.stdin_payload, null);
  assert.deepEqual(agentArgs.args.slice(0, 8), [
    '--mode', 'accept-edits',
    '--model', 'gemini-helium-high',
    '--effort', 'high',
    '--output-format', 'stream-json'
  ]);
  assert.equal(agentArgs.args.includes('--conversation'), false);

  assert.throws(() => c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-helium-high',
    effort: 'high',
    conversationId: CONV_ID,
    prompt: 'Agent must start new conversation.'
  }), /AGY_AGENT_MUST_START_NEW_CONVERSATION/);

  const validManifest = { executor: 'agy-cli', mode: 'Agent' };
  const validEnvelope = {
    executor: 'agy-cli',
    mode: 'Agent',
    mutation: 'ALLOW',
    write_scope: ['src/app.js'],
    model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
    prompt: 'TASK_TOKEN: ' + TASK_TOKEN + '\nUpdate src/app.js.\nTASK_TOKEN: ' + TASK_TOKEN
  };
  assert.equal(c.isAgyDirectAgent(validEnvelope), true);
  assert.deepEqual(c.validateAgyTaskContract(validManifest, validEnvelope), []);

  assert.ok(c.validateAgyTaskContract(validManifest, {
    ...validEnvelope, mutation: 'READ_ONLY'
  }).includes('AGY_DIRECT_AGENT_REQUIRES_ALLOW_MUTATION'));
  assert.ok(c.validateAgyTaskContract({ ...validManifest, plan_token: PLAN_TOKEN }, validEnvelope)
    .includes('AGY_DIRECT_AGENT_PLAN_TOKEN_FORBIDDEN'));

  for (const badScope of [
    [],
    ['../outside.js'],
    ['C:\\abs\\file.js'],
    ['/abs/file.js'],
    ['src/notes/secret.md'],
    ['data/state.json'],
    ['config/config.json'],
    ['src/app.js', 'src/App.js']
  ]) {
    assert.ok(
      c.validateAgyTaskContract(validManifest, { ...validEnvelope, write_scope: badScope })
        .includes('AGY_DIRECT_AGENT_WRITE_SCOPE_INVALID'),
      'expected invalid scope rejection for ' + JSON.stringify(badScope)
    );
  }

  const initEv = c.parseStreamJsonLine(JSON.stringify({
    event: 'init',
    conversation_id: CONV_ID,
    init: { model: 'gemini-helium-high' }
  }));
  const resEv = c.parseStreamJsonLine(JSON.stringify({
    event: 'result',
    result: { conversation_id: CONV_ID, status: 'SUCCESS', response: 'Applied edit.\nTASK_TOKEN: ' + TASK_TOKEN }
  }));
  const reduced = c.reduceStreamEvents([initEv, resEv], {
    requestedModel: 'gemini-helium-high',
    taskToken: TASK_TOKEN,
    phase: 'agent'
  });
  assert.equal(reduced.plan_token_last_line, null);
  assert.equal(reduced.terminal_last_line_token, true);
  assert.equal(reduced.model_verified, true);
});

test('opt-in inherited initial prompts allow bounded 24000 limit while keeping ordinary 9500 bound, full secret scan, and Windows cmd limit across phases', () => {
  const inheritanceBlock = [
    '--- RUN ARTIFACT INHERITANCE (OPT-IN NEW SESSION) ---',
    'Contract SHA-256: ' + 'A'.repeat(64),
    'Source Run: task_token=DOT_SOURCE_AGY_1546_20261228 executor=agy-cli outcome=FAILED_UNKNOWN_NO_RETRY (read-only; do NOT resume or retry prior session/token)',
    'Source Evidence (read-only, relative to controller data root):',
    '- plan: state/agy-cli/source.public-plan.md (SHA-256 ' + 'B'.repeat(64) + ')',
    'Public Plan evidence follows as quoted source material. The approved remaining scope controls execution.',
    'Public Plan state/agy-cli/source.public-plan.md (SHA-256 ' + 'B'.repeat(64) + '):',
    '> ' + 'x'.repeat(18059),
    'Locked Completed Artifacts (DO NOT MODIFY):',
    '- (none)',
    'Verified Partial Artifacts (continue only inside remaining_write_scope):',
    '- (none)',
    'Remaining Write Scope ONLY: ["src/app.js"]',
    'Remaining Items to Complete:',
    '- [ITEM-1] Finish src/app.js -> ["src/app.js"]',
    '--- END RUN ARTIFACT INHERITANCE ---'
  ].join('\n');

  const fullInheritedPrompt = `TASK_TOKEN: ${TASK_TOKEN}\n${inheritanceBlock}\nPLAN_TOKEN: ${PLAN_TOKEN}`;
  assert.ok(fullInheritedPrompt.length > c.MAX_PROMPT_CHARS);
  assert.ok(fullInheritedPrompt.length <= c.MAX_INHERITED_PROMPT_CHARS);

  // Ordinary Plan/Agent prompts without opt-in inheritance stay strictly bounded at 9500 chars
  assert.throws(() => c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: 'x'.repeat(c.MAX_PROMPT_CHARS + 1)
  }), /AGY_PROMPT_EXCEEDS_BOUND/);
  assert.throws(() => c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: 'x'.repeat(c.MAX_PROMPT_CHARS + 1)
  }), /AGY_PROMPT_EXCEEDS_BOUND/);

  // Opt-in inherited Plan and Direct Agent accept full 18059-char public source within 24000 & 32767
  const planBuilt = c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: fullInheritedPrompt
  });
  assert.equal(planBuilt.args.at(-1), fullInheritedPrompt);

  const agentPrompt = `TASK_TOKEN: ${TASK_TOKEN}\n${inheritanceBlock}\nTASK_TOKEN: ${TASK_TOKEN}`;
  const agentBuilt = c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: agentPrompt
  });
  assert.equal(agentBuilt.args.at(-1), agentPrompt);

  // Full secret scanning is never relaxed for opt-in inherited prompts
  const leakyInherited = fullInheritedPrompt.replace('> ' + 'x'.repeat(20), '> Bearer secretToken1234567890');
  assert.throws(() => c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: leakyInherited
  }), /AGY_PROMPT_SECRET_REJECTED_NO_SEND/);
  assert.equal(c.scanSecretPatterns('ok\napi_key=supersecretvalue123\nok').code, 'AGY_PROMPT_SECRET_REJECTED_NO_SEND');

  // Windows command-line bound (32767) is enforced on plan and agent as well as build
  const quoteHeavyInherited = fullInheritedPrompt.replace('x'.repeat(18059), '"'.repeat(18059));
  assert.throws(() => c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: quoteHeavyInherited
  }), /AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND/);
  assert.throws(() => c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: quoteHeavyInherited
  }), /AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND/);

  // Over MAX_INHERITED_PROMPT_CHARS (24000) still fails closed
  const tooLongInherited = fullInheritedPrompt.replace('x'.repeat(18059), 'x'.repeat(24000));
  assert.throws(() => c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-helium-high',
    effort: 'high',
    prompt: tooLongInherited
  }), /AGY_PROMPT_EXCEEDS_BOUND/);
});

test('sanitizeVisibleResponse reports redaction status and safe step error classifier stays UNKNOWN on generic/unsafe inputs', () => {
  const clean = c.sanitizeVisibleResponse('Clean visible response', 100);
  assert.equal(clean.redacted, false);
  assert.equal(clean.truncated, false);

  const redacted = c.sanitizeVisibleResponse('Authorization: Bearer super_secret_token_999', 100);
  assert.equal(redacted.redacted, true);
  assert.equal(redacted.text.includes('super_secret_token_999'), false);

  const genericErr = c.parseStreamJsonLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: CONV_ID,
      step_index: 1,
      step_type: 'tool',
      tool_name: 'read_file',
      state: 'ERROR',
      is_error: true,
      tool_info: { error: { type: 'failure', code: 'UNKNOWN' } }
    }
  }), { seq: 5 });
  assert.equal(genericErr.error_classification, 'UNKNOWN');
  assert.equal(genericErr.provider_reason_present, true);

  const unsafePathErr = c.parseStreamJsonLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: CONV_ID,
      step_index: 2,
      step_type: 'tool',
      tool_name: 'read_file',
      state: 'ERROR',
      is_error: true,
      tool_info: { error: { type: 'C:\\secret\\path with spaces', code: 'invalid code' } }
    }
  }), { seq: 6 });
  assert.equal(unsafePathErr.error_type, null);
  assert.equal(unsafePathErr.error_code, null);
  assert.equal(unsafePathErr.error_classification, 'UNKNOWN');
  assert.equal(unsafePathErr.provider_reason_present, false);

  // Tool error without agent_response deltas still marks anomaly non-recoverable.
  const initEv = c.parseStreamJsonLine(JSON.stringify({ event: 'init', conversation_id: CONV_ID, init: { model: 'gemini-helium-high' } }), { seq: 1 });
  const resEv = c.parseStreamJsonLine(JSON.stringify({ event: 'result', result: { conversation_id: CONV_ID, status: 'SUCCESS', response: 'Done\nPLAN_TOKEN: ' + PLAN_TOKEN } }), { seq: 7 });
  const reduced = c.reduceStreamEvents([initEv, genericErr, resEv], { requestedModel: 'gemini-helium-high', planToken: PLAN_TOKEN, phase: 'plan' });
  const anomaly = c.summarizeStreamAnomaly([initEv, genericErr, resEv], reduced);
  assert.equal(anomaly.stream_ambiguous, true);
  assert.equal(anomaly.recoverable_from_local_evidence, false);
  assert.equal(anomaly.outcome_classification, 'TOOL_ERROR');
  assert.equal(anomaly.first_tool_error.seq, 5);
});

test('gemini-4-hydrogen-high omits unsupported --effort flag in command construction and preflight length check while preserving other models and guards', () => {
  const planArgs = c.buildAgyArgs({
    phase: 'plan',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: 'TASK_TOKEN: ' + TASK_TOKEN + '\nInspect repository read-only.\nPLAN_TOKEN: ' + PLAN_TOKEN
  });
  assert.equal(planArgs.model, 'gemini-4-hydrogen-high');
  assert.equal(planArgs.effort, 'high');
  assert.equal(planArgs.args.includes('--effort'), false);
  assert.deepEqual(planArgs.args.slice(0, 7), [
    '--mode', 'plan', '--model', 'gemini-4-hydrogen-high',
    '--output-format', 'stream-json', '--print'
  ]);

  const buildArgs = c.buildAgyArgs({
    phase: 'build',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    conversationId: CONV_ID,
    prompt: 'Execute reviewed Plan.'
  });
  assert.equal(buildArgs.model, 'gemini-4-hydrogen-high');
  assert.equal(buildArgs.effort, 'high');
  assert.equal(buildArgs.args.includes('--effort'), false);
  assert.deepEqual(buildArgs.args, [
    '--mode', 'accept-edits',
    '--model', 'gemini-4-hydrogen-high',
    '--conversation', CONV_ID,
    '--output-format', 'stream-json',
    '--print',
    'Execute reviewed Plan.'
  ]);

  const agentArgs = c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: 'TASK_TOKEN: ' + TASK_TOKEN + '\nApply bounded edit.\nTASK_TOKEN: ' + TASK_TOKEN
  });
  assert.equal(agentArgs.model, 'gemini-4-hydrogen-high');
  assert.equal(agentArgs.effort, 'high');
  assert.equal(agentArgs.args.includes('--effort'), false);
  assert.deepEqual(agentArgs.args.slice(0, 7), [
    '--mode', 'accept-edits', '--model', 'gemini-4-hydrogen-high',
    '--output-format', 'stream-json', '--print'
  ]);

  // Effort mismatch and conversation-binding guards remain enforced.
  assert.throws(() => c.buildAgyArgs({
    phase: 'build',
    model: 'gemini-4-hydrogen-high',
    effort: 'low',
    conversationId: CONV_ID,
    prompt: 'Effort mismatch'
  }), /AGY_MODEL_EFFORT_MISMATCH/);
  assert.throws(() => c.buildAgyArgs({
    phase: 'build',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: 'Missing conversation'
  }), /AGY_BUILD_CONVERSATION_ID_REQUIRED/);

  // All other allowlisted models preserve the --effort flag.
  for (const [model, spec] of Object.entries(c.ALLOWED_MODELS)) {
    if (model === 'gemini-4-hydrogen-high') continue;
    const built = c.buildAgyArgs({
      phase: 'build',
      model,
      effort: spec.effort,
      conversationId: CONV_ID,
      prompt: 'Execute reviewed Plan.'
    });
    assert.deepEqual(built.args.slice(0, 6), [
      '--mode', 'accept-edits',
      '--model', spec.model,
      '--effort', spec.effort
    ], 'expected --effort preserved for ' + model);
  }

  // Preflight length calculation in validateAgyTaskContract and buildAgyArgs
  // matches the omitted --effort flag (18 chars saved relative to --effort high).
  const fillerLen = 20000;
  const makeInheritedPrompt = (quoteCount) => [
    'TASK_TOKEN: ' + TASK_TOKEN,
    '--- RUN ARTIFACT INHERITANCE (OPT-IN NEW SESSION) ---',
    'Contract SHA-256: ' + 'A'.repeat(64),
    'Source Run: task_token=DOT_SOURCE_AGY_1546_20261228 executor=agy-cli outcome=FAILED_UNKNOWN_NO_RETRY',
    '> ' + '"'.repeat(quoteCount) + 'x'.repeat(fillerLen - quoteCount),
    'Remaining Write Scope ONLY: ["src/core/agy-cli-contract.js"]',
    'Remaining Items to Complete:',
    '- [ITEM-1] Fix argument incompatibility',
    '--- END RUN ARTIFACT INHERITANCE ---',
    'TASK_TOKEN: ' + TASK_TOKEN
  ].join('\n');

  const zeroQuotePrompt = makeInheritedPrompt(0);
  const withoutEffortBound = c.windowsCommandLineUpperBound([
    '--mode', 'accept-edits', '--model', 'gemini-4-hydrogen-high',
    '--output-format', 'stream-json', '--print', zeroQuotePrompt
  ]);
  const exactFitQuotes = c.WINDOWS_COMMAND_LINE_MAX - withoutEffortBound;
  assert.ok(exactFitQuotes > 0 && exactFitQuotes < fillerLen);

  const exactFitPrompt = makeInheritedPrompt(exactFitQuotes);
  const withEffortBound = c.windowsCommandLineUpperBound([
    '--mode', 'accept-edits', '--model', 'gemini-4-hydrogen-high', '--effort', 'high',
    '--output-format', 'stream-json', '--print', exactFitPrompt
  ]);
  assert.equal(
    c.windowsCommandLineUpperBound([
      '--mode', 'accept-edits', '--model', 'gemini-4-hydrogen-high',
      '--output-format', 'stream-json', '--print', exactFitPrompt
    ]),
    c.WINDOWS_COMMAND_LINE_MAX
  );
  assert.ok(withEffortBound > c.WINDOWS_COMMAND_LINE_MAX);

  const manifest = {
    executor: 'agy-cli',
    mode: 'Agent',
    run_artifact_inheritance: { opt_in: true }
  };
  const envelope = {
    task_token: TASK_TOKEN,
    executor: 'agy-cli',
    mode: 'Agent',
    mutation: 'ALLOW',
    write_scope: ['src/core/agy-cli-contract.js'],
    model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
    run_artifact_inheritance: {
      schema_version: 1,
      opt_in: true,
      require_new_session: true,
      source_task_token: 'DOT_SOURCE_AGY_1546_20261228',
      source_evidence: ['plan'],
      remaining_items: ['ITEM-1']
    },
    prompt: exactFitPrompt
  };
  assert.deepEqual(c.validateAgyTaskContract(manifest, envelope), []);
  assert.equal(c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: exactFitPrompt
  }).args.includes('--effort'), false);

  const oneTooLongPrompt = makeInheritedPrompt(exactFitQuotes + 1);
  assert.deepEqual(
    c.validateAgyTaskContract(manifest, { ...envelope, prompt: oneTooLongPrompt }),
    ['AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND']
  );
  assert.throws(() => c.buildAgyArgs({
    phase: 'agent',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    prompt: oneTooLongPrompt
  }), /AGY_COMMAND_LINE_EXCEEDS_BOUND_NO_SEND/);
});

test('dispatch parseManifest and contract enforce AGY headless Direct Agent vs Plan boundaries without changing other executors', () => {
  const { parseManifest, contract } = require('../../src/dispatch/controller-dispatch-task.js');
  const agyProfile = { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false };
  const cursorProfile = { model: 'Auto', context: 'Auto', reasoning: 'Auto', fast: false };
  const promptBody = 'Synthetic headless contract verification body. '.repeat(5).trim();
  const baseManifest = {
      workspace: require('../../src/core/paths.js').CODE_ROOT,
    schema_version: 1,
    task_token: TASK_TOKEN,
    task_id: 'DOT-AGY-TEST-20261230-01',
    batch_id: 'BATCH_AGY_TEST_20261230',
    purpose: 'Verify AGY headless dispatch contract boundary.',
    model_profile: agyProfile,
    deliverables: ['src/app.js'],
    allowed_write_files: ['src/app.js'],
    mutation: 'ALLOW',
    max_tool_calls: 10,
    max_debug_cycles: 0,
    executor: 'agy-cli'
  };
  const parse = (overrides = {}) => parseManifest(JSON.stringify({ ...baseManifest, ...overrides }), TASK_TOKEN);

  // 1. Valid AGY Plan keeps READ_ONLY and warns that headless read_file remains permission-gated.
  const validPlan = parse({
    mode: 'Plan',
    mutation: 'READ_ONLY',
    allowed_write_files: [],
    deliverables: ['read-only plan'],
    plan_token: PLAN_TOKEN
  });
  const planEnvelope = contract(validPlan, promptBody);
  assert.equal(planEnvelope.mode, 'Plan');
  assert.equal(planEnvelope.mutation, 'READ_ONLY');
  assert.deepEqual(planEnvelope.write_scope, []);
  assert.match(planEnvelope.prompt, /Do NOT call run_command or any shell tool/);
    assert.match(planEnvelope.prompt, /Tool permissions still apply; do NOT self-approve or bypass permissions\./);
  assert.match(planEnvelope.prompt, /If any tool call is denied or unavailable, stop immediately and emit a visible final response reporting limitations without claiming success\./);

  // 2. Valid AGY Direct Agent passes parseManifest and contract with explicit or defaulted mode.
  for (const modeOverride of [{ mode: 'Agent' }, {}]) {
    const validAgent = parse(modeOverride);
    const agentEnvelope = contract(validAgent, promptBody);
    assert.equal(agentEnvelope.mode, 'Agent');
    assert.equal(agentEnvelope.mutation, 'ALLOW');
    assert.deepEqual(agentEnvelope.write_scope, ['src/app.js']);
  }

  // 3. Invalid AGY Direct Agent with READ_ONLY fails closed before send (explicit, defaulted, and inferred executor).
  for (const invalidReadOnly of [
    { mode: 'Agent', mutation: 'READ_ONLY' },
    { mutation: 'READ_ONLY' },
    { executor: undefined, mode: 'Agent', mutation: 'READ_ONLY' }
  ]) {
    assert.throws(() => parse(invalidReadOnly), /AGY_DIRECT_AGENT_REQUIRES_ALLOW_MUTATION/);
  }

  // 4. Invalid AGY Direct Agent with empty or missing write scope fails closed before send.
  for (const invalidEmptyScope of [
    { mode: 'Agent', allowed_write_files: [] },
    { allowed_write_files: [] }
  ]) {
    assert.throws(() => parse(invalidEmptyScope), /AGY_DIRECT_AGENT_WRITE_SCOPE_INVALID/);
  }
  assert.throws(() => parse({ mode: 'Agent', allowed_write_files: null }), /WRITE_FILE_LIST_INVALID/);

  // 5. Non-AGY (Cursor) READ_ONLY Agent manifest behavior remains unchanged.
  const cursorReadOnlyAgent = parse({
    executor: 'cursor',
    mode: 'Agent',
    mutation: 'READ_ONLY',
    allowed_write_files: [],
    deliverables: ['read-only report'],
    model_profile: cursorProfile
  });
  assert.equal(cursorReadOnlyAgent.executor, 'cursor');
  assert.equal(cursorReadOnlyAgent.mutation, 'READ_ONLY');
});
