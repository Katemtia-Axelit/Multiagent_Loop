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
