'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../../src/core/agy-cli-contract');
const conv = '11111111-2222-4333-8444-555555555555';
const other = '99999999-2222-4333-8444-555555555555';
const token = 'PLAN_AGY_TEST_TOKEN_20261227_01';
const model = 'gemini-helium-high';
const init = { event: 'init', conversation_id: conv, init: { model } };
const step = (index, state, delta, overrides = {}) => ({ event: 'step_update', step_update: {
  conversation_id: conv, step_index: index, step_type: 'agent_response', state, text_delta: delta, ...overrides
} });
const result = (response = '') => ({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response } });
const reduce = (events) => c.reduceStreamEvents(events.map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 })),
  { requestedModel: model, planToken: token, phase: 'plan' });
const footer = 'PLAN_TOKEN: ' + token;

test('binds completed visible deltas to a unique successful result without private fields', () => {
  const r = reduce([init, step(1, 'ACTIVE', 'Plan\n', { thinking: 'PRIVATE' }), step(1, 'DONE', footer), result()]);
  assert.equal(r.visible_response, 'Plan\n' + footer);
  assert.equal(r.visible_response_source, 'agent_response');
  assert.equal(r.plan_token_last_line, true);
  assert.equal(r.result_is_error, false);
  assert.equal(JSON.stringify(r).includes('PRIVATE'), false);
  assert.equal(c.planTerminalProtocolVerdict(r, { planToken: token }).code, 'VALID');
});

test('rejects mismatched, repeated, incomplete, oversized, conflicting and tool-error streams', () => {
  const bad = [
    [step(1, 'DONE', footer, { conversation_id: other })],
    [step(1, 'DONE', footer), step(1, 'DONE', footer)],
    [step(1, 'ACTIVE', footer)],
    [step(1, 'DONE', 'x'.repeat(65537))],
    [step(1, 'DONE', footer), step(2, 'DONE', footer)],
    [step(1, 'DONE', footer, { step_type: 'tool', tool_info: { error: { type: 'failure' } } }), step(2, 'DONE', footer)]
  ];
  for (const steps of bad) {
    const r = reduce([init, ...steps, result()]);
    assert.equal(r.result_is_error, true);
    assert.notEqual(c.planTerminalProtocolVerdict(r, { planToken: token }).code, 'VALID');
  }
  assert.equal(reduce([init, step(1, 'DONE', footer), result('different')]).result_is_error, true);
  assert.equal(reduce([init, step(1, 'DONE', footer), result(footer), result(footer)]).result_is_error, true);
  assert.equal(reduce([init, step(1, 'DONE', 'unfinished'), result()]).plan_token_last_line, false);
  assert.equal(reduce([init, step(1, 'DONE', footer), result(footer)]).visible_response_source, 'result');
});

test('truncated disk projections never pass planTerminalProtocolVerdict and summarizeStreamAnomaly flags AR05-like runs without reasoning', () => {
  const longWithFooter = 'P'.repeat(8100) + '\n' + footer;
  const truncatedReduced = reduce([init, result(longWithFooter)]);
  assert.equal(truncatedReduced.visible_response_truncated, true);
  const verdict = c.planTerminalProtocolVerdict(truncatedReduced, { planToken: token });
  assert.equal(verdict.code, 'TRUNCATED_PROJECTION');
  assert.equal(verdict.recoverable_from_local_evidence, false);
  assert.equal(verdict.no_retry, true);

  const manySteps = Array.from({ length: 547 }, (_, i) => ({
    event: 'step_update',
    step_update: {
      conversation_id: conv,
      step_index: i + 1,
      step_type: i === 12 ? 'tool_call' : 'tool',
      tool_name: 'read_file',
      state: i === 12 ? 'ERROR' : 'COMPLETED',
      is_error: i === 12,
      thinking: 'PRIVATE_THINKING_MUST_NOT_LEAK'
    }
  }));
  const events = [
    init,
    ...manySteps,
    step(548, 'ACTIVE', 'partial visible '),
    step(548, 'DONE', 'stream tail'),
    result('R'.repeat(9000))
  ].map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 }));
  const r = c.reduceStreamEvents(events, { requestedModel: model, planToken: token, phase: 'plan' });
  assert.equal(r.result_is_error, true);
  assert.equal(r.step_count, 549);
  assert.equal(r.visible_response_truncated, true);
  const anomaly = c.summarizeStreamAnomaly(events, r, { eventsTruncated: false, eventsDroppedCount: 0 });
  assert.equal(anomaly.stream_ambiguous, true);
  assert.equal(anomaly.tool_error_count, 1);
  assert.equal(anomaly.disk_projection_truncated, true);
  assert.equal(anomaly.recoverable_from_local_evidence, false);
  assert.ok(anomaly.reason_codes.includes('TRUNCATED_DISK_PROJECTION'));
  assert.ok(anomaly.reason_codes.includes('TOOL_STEP_ERROR_WITH_STREAM_DELTAS'));
  assert.equal(JSON.stringify(anomaly).includes('PRIVATE_THINKING_MUST_NOT_LEAK'), false);

  const excerpt = c.sanitizeVisibleExcerpt('Bearer sk-secret1234567890abcdef ' + 'A'.repeat(9000) + ' TAIL_MARKER', {
    headChars: 64,
    tailChars: 32
  });
  assert.equal(excerpt.truncated, true);
  assert.equal(excerpt.head.includes('[REDACTED]'), true);
  assert.equal(excerpt.tail.endsWith('TAIL_MARKER'), true);
});

test('classifyRecoveredIntermediateToolError accepts 1921-like intermediate read_file error on intact Build while keeping strict reducer defaults', () => {
  const hydrogen = 'gemini-4-hydrogen-high';
  const buildToken = 'DOT_INFRA_BUILD_1921_TEST_20261228';
  const buildFooter = 'TASK_TOKEN: ' + buildToken;
  const body = 'Build verified.\n' + 'B'.repeat(5100) + '\n' + buildFooter;
  const steps = Array.from({ length: 412 }, (_, i) => ({
    event: 'step_update',
    step_update: {
      conversation_id: conv,
      step_index: i + 1,
      step_type: 'tool_call',
      tool_name: i === 22 ? 'read_file' : 'edit_file',
      state: i === 22 ? 'ERROR' : 'COMPLETED',
      is_error: i === 22,
      path: 'src/app.js'
    }
  }));
  const rawEvents = [
    { event: 'init', conversation_id: conv, init: { model: hydrogen } },
    ...steps,
    step(413, 'ACTIVE', body.slice(0, 1200)),
    step(413, 'DONE', body.slice(1200)),
    { event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: body } }
  ].map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 }));

  const reduced = c.reduceStreamEvents(rawEvents, { requestedModel: hydrogen, taskToken: buildToken, phase: 'build' });
  assert.equal(reduced.result_is_error, true);
  assert.ok(reduced.stream_anomaly_reasons.includes('TOOL_STEP_ERROR_WITH_STREAM_DELTAS'));
  assert.equal(reduced.errors.some((e) => e.error_code === 'AGY_VISIBLE_STREAM_AMBIGUOUS'), true);
  const anomaly = c.summarizeStreamAnomaly(rawEvents, reduced, { eventsTruncated: false, eventsDroppedCount: 0 });
  assert.equal(anomaly.stream_ambiguous, true);
  assert.equal(anomaly.recoverable_from_local_evidence, false);

  const ok = c.classifyRecoveredIntermediateToolError(rawEvents, reduced, {
    expectedConversationId: conv,
    expectedModel: hydrogen,
    phase: 'build',
    taskToken: buildToken,
    eventsTruncated: false,
    eventsDroppedCount: 0
  });
  assert.equal(ok.eligible, true);
  assert.equal(ok.code, 'RECOVERED_INTERMEDIATE_READ_TOOL_ERROR');
  assert.equal(ok.recovered_tool_errors.length, 1);
  assert.equal(ok.recovered_tool_errors[0].step_index, 23);
  assert.equal(ok.recovered_tool_errors[0].tool_name, 'read_file');

  // Negative cases: non-build phase, non-read_file tool, unrecovered final error, truncation, delta conflict, missing token.
  assert.equal(c.classifyRecoveredIntermediateToolError(rawEvents, reduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'plan', taskToken: buildToken
  }).eligible, false);

  const badEditEvents = rawEvents.map((ev) => ev.step_index === 23 ? { ...ev, tool_name: 'edit_file' } : ev);
  assert.equal(c.classifyRecoveredIntermediateToolError(badEditEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_RECOVERABLE_ALLOWLIST');

  const terminalErrEvents = [
    c.parseStreamJsonLine(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: hydrogen } }), { seq: 1 }),
    c.parseStreamJsonLine(JSON.stringify({
      event: 'step_update', step_update: {
        conversation_id: conv, step_index: 1, step_type: 'tool_call', tool_name: 'read_file', state: 'ERROR', is_error: true
      }
    }), { seq: 2 }),
    c.parseStreamJsonLine(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: buildFooter } }), { seq: 3 })
  ];
  assert.equal(c.classifyRecoveredIntermediateToolError(terminalErrEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_FOLLOWED_BY_CONTINUED_WORK');

  assert.equal(c.classifyRecoveredIntermediateToolError(rawEvents, reduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken, eventsTruncated: true
  }).eligible, false);

  const deltaConflictReduced = { ...reduced, visible_response: 'CONFLICTING_TEXT\n' + buildFooter,
    stream_anomaly_reasons: ['TOOL_STEP_ERROR_WITH_STREAM_DELTAS', 'RESULT_DELTA_CONFLICT'] };
  assert.equal(c.classifyRecoveredIntermediateToolError(rawEvents, deltaConflictReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).eligible, false);

  const missingTokenEvents = rawEvents.map((ev) => ev.type === 'result'
    ? c.parseStreamJsonLine(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'missing footer' } }), { seq: 999 })
    : ev);
  assert.equal(c.classifyRecoveredIntermediateToolError(missingTokenEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TERMINAL_TASK_TOKEN_MISMATCH');
});

test('classifyRecoveredIntermediateEditToolError and verifyRecoveredAgyBuildEditSidecarShape enforce edit recovery invariants', () => {
  const hydrogen = 'gemini-4-hydrogen-high';
  const buildToken = 'DOT_INFRA_EDIT_REC_TEST_20261228';
  const buildFooter = 'TASK_TOKEN: ' + buildToken;
  const body = 'Build verified after edit_file recovery.\n' + 'E'.repeat(1200) + '\n' + buildFooter;
  const makeEvents = (errOverrides = {}, extraSteps = []) => [
    { event: 'init', conversation_id: conv, init: { model: hydrogen } },
    {
      event: 'step_update',
      step_update: {
        conversation_id: conv, step_index: 1, step_type: 'tool_call',
        tool_name: 'read_file', state: 'COMPLETED', path: 'src/app.js'
      }
    },
    {
      event: 'step_update',
      step_update: {
        conversation_id: conv, step_index: 2, step_type: 'tool_call',
        tool_name: 'edit_file', state: 'ERROR', is_error: true, path: 'src/app.js',
        ...errOverrides
      }
    },
    ...extraSteps,
    {
      event: 'step_update',
      step_update: {
        conversation_id: conv, step_index: 4, step_type: 'tool_call',
        tool_name: 'edit_file', state: 'COMPLETED', path: 'src/app.js'
      }
    },
    step(5, 'ACTIVE', body.slice(0, 600)),
    step(5, 'DONE', body.slice(600)),
    { event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: body } }
  ].map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 }));

  // Positive 1: explicit safe target path followed by later successful edit on same path.
  const explicitEvents = makeEvents();
  const explicitReduced = c.reduceStreamEvents(explicitEvents, { requestedModel: hydrogen, taskToken: buildToken, phase: 'build' });
  const okExplicit = c.classifyRecoveredIntermediateEditToolError(explicitEvents, explicitReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  });
  assert.equal(okExplicit.eligible, true);
  assert.equal(okExplicit.code, 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR');
  assert.equal(okExplicit.recovered_tool_errors.length, 1);
  assert.equal(okExplicit.recovered_tool_errors[0].tool_name, 'edit_file');
  assert.equal(okExplicit.recovered_tool_errors[0].target_path_rel, 'src/app.js');
  assert.equal(okExplicit.recovered_tool_errors[0].later_successful_edit_step_index, 4);

  // Read-only classifier still rejects edit_file error.
  assert.equal(c.classifyRecoveredIntermediateToolError(explicitEvents, explicitReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_RECOVERABLE_ALLOWLIST');

  // Positive 2: unknown edit target stays null and is never inferred from the later edit step.
  const nullTargetEvents = makeEvents({ path: undefined });
  const okNullTarget = c.classifyRecoveredIntermediateEditToolError(nullTargetEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  });
  assert.equal(okNullTarget.eligible, true);
  assert.equal(okNullTarget.recovered_tool_errors[0].target_path_rel, null);
  assert.equal(okNullTarget.recovered_tool_errors[0].later_successful_edit_step_index, 4);

  // Negative cases: non-build phase, read_file error, unknown tool, no later edit, different target, escaping path, truncation, delta conflict.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(explicitEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'plan', taskToken: buildToken
  }).code, 'NON_BUILD_PHASE_UNSUPPORTED');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(makeEvents({ tool_name: 'read_file' }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'READ_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_READ');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(makeEvents({ tool_name: 'write_file' }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_RECOVERABLE_EDIT_ALLOWLIST');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(makeEvents({}, [{
    event: 'step_update',
    step_update: { conversation_id: conv, step_index: 3, step_type: 'tool_call', tool_name: 'unknown_tool', state: 'COMPLETED' }
  }]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'UNKNOWN_OR_DISALLOWED_TOOL_PRESENT');

  const noLaterEditEvents = makeEvents().filter((ev) => !(ev.type === 'step_update' && ev.step_index === 4));
  const activeOnlyEvents = makeEvents().map((ev) => ev.type === 'step_update' && ev.step_index === 4
    ? { ...ev, state: 'ACTIVE' } : ev);
  assert.equal(c.classifyRecoveredIntermediateEditToolError(activeOnlyEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).eligible, false);
  assert.equal(c.classifyRecoveredIntermediateEditToolError(noLaterEditEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_EDIT');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(makeEvents({ path: 'src/other.js' }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_EDIT');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(makeEvents({ path: '../outside.js' }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_TARGET_PATH_INVALID');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(explicitEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken, eventsTruncated: true
  }).code, 'TRUNCATED_EVENTS_FILE');

  // Fingerprint canonicalization & edit sidecar shape verification.
  const fp = c.canonicalizeArtifactFingerprints([
    { path: 'src/b.js', sha256: 'B'.repeat(64) },
    { path: 'src/a.js', sha256: 'A'.repeat(64) }
  ]);
  assert.deepEqual(fp.map((x) => x.path), ['src/a.js', 'src/b.js']);
  const fpSha = c.artifactFingerprintsSha256(fp);
  assert.equal(fpSha, c.artifactFingerprintsSha256([fp[1], fp[0]]));
  assert.equal(c.canonicalizeArtifactFingerprints([{ path: '../x.js', sha256: 'A'.repeat(64) }]), null);

  const localInv = 'agy_inv_11111111-2222-4333-8444-555555555555';
  const planInv = 'agy_inv_22222222-2222-4333-8444-555555555555';
  const task = { task_token: buildToken, task_id: 'DOT-EDIT-01', plan_token: 'PLAN_EDIT_REC_TEST_20261228' };
  const inv = {
    executor: 'agy-cli', status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY', submission_state: 'UNKNOWN',
    no_retry: true, outcome: 'AGY_EXIT_0', task_token: buildToken, task_id: task.task_id,
    conversation_id: conv, observed_conversation_id: conv,
    local_invocation_id: localInv, plan_local_invocation_id: planInv,
    events_sha256: 'C'.repeat(64), response_sha256: okNullTarget.response_sha256
  };
  const binding = {
    executor: 'agy-cli', phase: 'BuildComplete', no_retry: true, state: 'ARMED',
    task_token: buildToken, task_id: task.task_id, plan_token: task.plan_token,
    conversation_id: conv, plan_local_invocation_id: planInv,
    build_plan_sha256: 'D'.repeat(64), plan_review_sha256: 'E'.repeat(64),
    approved_write_scope_sha256: 'F'.repeat(64)
  };
  const sidecar = {
    schema_version: 1,
    recovery_kind: c.EDIT_RECOVERY_KIND,
    status: c.EDIT_RECOVERY_STATUS,
    no_retry: true, review_required: true, active_writer_detected: false,
    executor: 'agy-cli', phase: 'BuildComplete',
    task_token: buildToken, task_id: task.task_id, plan_token: task.plan_token,
    original_build_status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY', original_submission_state: 'UNKNOWN', exit_code: 0,
    conversation_id: conv, local_invocation_id: localInv, plan_local_invocation_id: planInv,
    binding_state: 'ARMED', binding_file_sha256: '1'.repeat(64),
    invocation_sha256: '2'.repeat(64), events_sha256: 'C'.repeat(64),
    response_sha256: okNullTarget.response_sha256, response_chars: okNullTarget.response_chars,
    plan_sha256: 'D'.repeat(64), plan_review_sha256: 'E'.repeat(64),
    approved_write_scope_sha256: 'F'.repeat(64),
    recovered_tool_errors: okNullTarget.recovered_tool_errors,
    artifact_fingerprints: fp,
    approved_artifact_fingerprints_sha256: fpSha
  };
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape(sidecar, inv, binding, task), true);
  assert.equal(c.verifyRecoveredAgyBuildSidecarShape(sidecar, inv, binding, task), false);
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({ ...sidecar, active_writer_detected: true }, inv, binding, task), false);
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape(sidecar, { ...inv, exit_code: 1 }, binding, task), false);
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({ ...sidecar, approved_artifact_fingerprints_sha256: '0'.repeat(64) }, inv, binding, task), false);
});

test('classifyRecoveredIntermediateEditToolError and sidecar verifier accept mixed read_file/edit_file errors with non-error write_file and fail closed on violations', () => {
  const hydrogen = 'gemini-4-hydrogen-high';
  const buildToken = 'DOT_INFRA_MIXED_REC_TEST_20261229';
  const buildFooter = 'TASK_TOKEN: ' + buildToken;
  const body = 'Build verified after mixed read/edit recovery.\n' + 'M'.repeat(600) + '\n' + buildFooter;
  const mkTool = (index, toolName, state, overrides = {}) => ({
    event: 'step_update',
    step_update: {
      conversation_id: conv,
      step_index: index,
      step_type: 'tool_call',
      tool_name: toolName,
      state,
      ...(state === 'ERROR' ? { is_error: true } : {}),
      ...overrides
    }
  });
  const parseAll = (rawEvents) => rawEvents.map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 }));
  const make0355Events = (steps, overrides = {}) => parseAll([
    { event: 'init', conversation_id: conv, init: { model: overrides.model || hydrogen } },
    ...steps,
    step(20, 'ACTIVE', body.slice(0, 300)),
    step(20, 'DONE', body.slice(300)),
    { event: 'result', result: { conversation_id: overrides.resultConv || conv, status: 'SUCCESS', response: overrides.response ?? body } }
  ]);

  // Positive 1: 0355-shaped stream with null targets: 1 read_file error, 2 edit_file errors, non-error write_file, later same-kind successes.
  const mixed0355Steps = [
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'edit_file', 'ERROR'),
    mkTool(4, 'write_file', 'COMPLETED'),
    mkTool(5, 'read_file', 'COMPLETED'),
    mkTool(6, 'edit_file', 'COMPLETED')
  ];
  const mixedEvents = make0355Events(mixed0355Steps);
  const mixedReduced = c.reduceStreamEvents(mixedEvents, { requestedModel: hydrogen, taskToken: buildToken, phase: 'build' });
  assert.equal(mixedReduced.result_is_error, true);

  const okMixed = c.classifyRecoveredIntermediateEditToolError(mixedEvents, mixedReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  });
  assert.equal(okMixed.eligible, true);
  assert.equal(okMixed.code, 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR');
  assert.deepEqual(okMixed.recovered_tool_errors, [
    {
      step_index: 1, step_type: 'tool_call', tool_name: 'read_file', state: 'ERROR',
      target_path_rel: null, later_successful_read_step_index: 5
    },
    {
      step_index: 2, step_type: 'tool_call', tool_name: 'edit_file', state: 'ERROR',
      target_path_rel: null, later_successful_edit_step_index: 6
    },
    {
      step_index: 3, step_type: 'tool_call', tool_name: 'edit_file', state: 'ERROR',
      target_path_rel: null, later_successful_edit_step_index: 6
    }
  ]);

  // Read-only classifier still rejects mixed edit_file errors.
  assert.equal(c.classifyRecoveredIntermediateToolError(mixedEvents, mixedReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_RECOVERABLE_ALLOWLIST');

  // Positive 2: known safe paths match same-kind target path, non-error write_file allowed.
  const knownPathEvents = make0355Events([
    mkTool(1, 'read_file', 'ERROR', { path: 'src/app.js' }),
    mkTool(2, 'edit_file', 'ERROR', { path: 'src/app.js' }),
    mkTool(3, 'write_file', 'COMPLETED', { path: 'src/new.js' }),
    mkTool(4, 'read_file', 'COMPLETED', { path: 'src/app.js' }),
    mkTool(5, 'edit_file', 'COMPLETED', { path: 'src/app.js' })
  ]);
  const okKnown = c.classifyRecoveredIntermediateEditToolError(knownPathEvents, null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  });
  assert.equal(okKnown.eligible, true);
  assert.equal(okKnown.recovered_tool_errors[0].target_path_rel, 'src/app.js');
  assert.equal(okKnown.recovered_tool_errors[0].later_successful_read_step_index, 4);
  assert.equal(okKnown.recovered_tool_errors[1].target_path_rel, 'src/app.js');
  assert.equal(okKnown.recovered_tool_errors[1].later_successful_edit_step_index, 5);

  // Explicit provider errors cannot be promoted by later successful tool steps.
  for (const error of [{ type: 'PERMISSION_DENIED' }, { code: 'HTTP_429' }, { type: 'UNAUTHENTICATED' }]) {
    const reported = make0355Events([
      mkTool(1, 'read_file', 'ERROR', { tool_info: { error } }),
      mkTool(2, 'edit_file', 'ERROR'),
      mkTool(3, 'read_file', 'COMPLETED'),
      mkTool(4, 'edit_file', 'COMPLETED')
    ]);
    const verdict = c.classifyRecoveredIntermediateEditToolError(reported, null, {
      expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
    });
    assert.equal(verdict.eligible, false);
    assert.ok(verdict.rejected_reasons.includes('PROVIDER_REPORTED_TOOL_ERROR'));
  }

  // Negative 1: write_file error fails closed even with later write_file success.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'write_file', 'ERROR'),
    mkTool(4, 'write_file', 'COMPLETED'),
    mkTool(5, 'read_file', 'COMPLETED'),
    mkTool(6, 'edit_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TOOL_ERROR_NOT_RECOVERABLE_EDIT_ALLOWLIST');

  // Negative 2: read_file error missing later same-kind read_file success fails closed.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'edit_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'READ_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_READ');

  // Negative 3: edit_file error missing later same-kind edit_file success fails closed even with later read_file success.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'read_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_EDIT');

  // Negative 4: read_file-only error stream with later read_file success fails closed in edit recovery path.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'read_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_RECOVERY_REQUIRES_EDIT_TOOL_ERROR');

  // Negative 5: known read_file error path mismatch with later read_file success fails closed.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR', { path: 'src/a.js' }),
    mkTool(2, 'edit_file', 'ERROR', { path: 'src/a.js' }),
    mkTool(3, 'read_file', 'COMPLETED', { path: 'src/b.js' }),
    mkTool(4, 'edit_file', 'COMPLETED', { path: 'src/a.js' })
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'READ_ERROR_NOT_FOLLOWED_BY_SUCCESSFUL_READ');

  // Negative 6: unknown tool present fails closed.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    ...mixed0355Steps,
    mkTool(7, 'run_command', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'UNKNOWN_OR_DISALLOWED_TOOL_PRESENT');

  // Negative 7: unsafe known path on write_file or read_file (traversal or external) fails closed.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR'),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'write_file', 'COMPLETED', { path: '../outside.js' }),
    mkTool(4, 'read_file', 'COMPLETED'),
    mkTool(5, 'edit_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_TARGET_PATH_INVALID');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events([
    mkTool(1, 'read_file', 'ERROR', { path: 'C:\\external\\secret.txt' }),
    mkTool(2, 'edit_file', 'ERROR'),
    mkTool(3, 'read_file', 'COMPLETED'),
    mkTool(4, 'edit_file', 'COMPLETED')
  ]), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'EDIT_TARGET_PATH_INVALID');

  // Negative 8: truncation, identity mismatch, terminal token mismatch all fail closed.
  assert.equal(c.classifyRecoveredIntermediateEditToolError(mixedEvents, mixedReduced, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken, eventsTruncated: true
  }).code, 'TRUNCATED_EVENTS_FILE');

  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events(mixed0355Steps, { resultConv: other }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).eligible, false);

  assert.equal(c.classifyRecoveredIntermediateEditToolError(make0355Events(mixed0355Steps, { response: 'missing footer' }), null, {
    expectedConversationId: conv, expectedModel: hydrogen, phase: 'build', taskToken: buildToken
  }).code, 'TERMINAL_TASK_TOKEN_MISMATCH');

  // Sidecar verifier: mixed recovery sidecar passes; wrong/ambiguous fields fail closed.
  const fp = c.canonicalizeArtifactFingerprints([{ path: 'src/a.js', sha256: 'A'.repeat(64) }]);
  const fpSha = c.artifactFingerprintsSha256(fp);
  const localInv = 'agy_inv_33333333-2222-4333-8444-555555555555';
  const planInv = 'agy_inv_44444444-2222-4333-8444-555555555555';
  const task = { task_token: buildToken, task_id: 'DOT-MIXED-01', plan_token: 'PLAN_MIXED_REC_TEST_20261229' };
  const inv = {
    executor: 'agy-cli', status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY', submission_state: 'UNKNOWN',
    no_retry: true, outcome: 'AGY_EXIT_0', task_token: buildToken, task_id: task.task_id,
    conversation_id: conv, observed_conversation_id: conv,
    local_invocation_id: localInv, plan_local_invocation_id: planInv,
    events_sha256: 'C'.repeat(64), response_sha256: okMixed.response_sha256
  };
  const binding = {
    executor: 'agy-cli', phase: 'BuildComplete', no_retry: true, state: 'ARMED',
    task_token: buildToken, task_id: task.task_id, plan_token: task.plan_token,
    conversation_id: conv, plan_local_invocation_id: planInv,
    build_plan_sha256: 'D'.repeat(64), plan_review_sha256: 'E'.repeat(64),
    approved_write_scope_sha256: 'F'.repeat(64)
  };
  const mixedSidecar = {
    schema_version: 1,
    recovery_kind: c.EDIT_RECOVERY_KIND,
    status: c.EDIT_RECOVERY_STATUS,
    no_retry: true, review_required: true, active_writer_detected: false,
    executor: 'agy-cli', phase: 'BuildComplete',
    task_token: buildToken, task_id: task.task_id, plan_token: task.plan_token,
    original_build_status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY', original_submission_state: 'UNKNOWN', exit_code: 0,
    conversation_id: conv, local_invocation_id: localInv, plan_local_invocation_id: planInv,
    binding_state: 'ARMED', binding_file_sha256: '1'.repeat(64),
    invocation_sha256: '2'.repeat(64), events_sha256: 'C'.repeat(64),
    response_sha256: okMixed.response_sha256, response_chars: okMixed.response_chars,
    plan_sha256: 'D'.repeat(64), plan_review_sha256: 'E'.repeat(64),
    approved_write_scope_sha256: 'F'.repeat(64),
    recovered_tool_errors: okMixed.recovered_tool_errors,
    artifact_fingerprints: fp,
    approved_artifact_fingerprints_sha256: fpSha
  };
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape(mixedSidecar, inv, binding, task), true);

  // Ambiguous read entry using later_successful_edit_step_index fails closed.
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({
    ...mixedSidecar,
    recovered_tool_errors: [
      { step_index: 1, step_type: 'tool_call', tool_name: 'read_file', state: 'ERROR', target_path_rel: null, later_successful_edit_step_index: 5 },
      okMixed.recovered_tool_errors[1]
    ]
  }, inv, binding, task), false);

  // Ambiguous edit entry carrying both later_successful_edit_step_index and later_successful_read_step_index fails closed.
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({
    ...mixedSidecar,
    recovered_tool_errors: [
      okMixed.recovered_tool_errors[0],
      { ...okMixed.recovered_tool_errors[1], later_successful_read_step_index: 5 }
    ]
  }, inv, binding, task), false);

  // Read-only sidecar fails closed under edit recovery sidecar verifier.
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({
    ...mixedSidecar,
    recovered_tool_errors: [okMixed.recovered_tool_errors[0]]
  }, inv, binding, task), false);

  // Write error entry fails closed under edit recovery sidecar verifier.
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({
    ...mixedSidecar,
    recovered_tool_errors: [
      { step_index: 1, step_type: 'tool_call', tool_name: 'write_file', state: 'ERROR', target_path_rel: null, later_successful_edit_step_index: 6 },
      okMixed.recovered_tool_errors[1]
    ]
  }, inv, binding, task), false);

  // Missing or non-later read step index fails closed.
  assert.equal(c.verifyRecoveredAgyBuildEditSidecarShape({
    ...mixedSidecar,
    recovered_tool_errors: [
      { ...okMixed.recovered_tool_errors[0], later_successful_read_step_index: 1 },
      okMixed.recovered_tool_errors[1]
    ]
  }, inv, binding, task), false);
});

test('0200-shaped 1844-event stream preserves first tool error at seq 32 as UNKNOWN without leaking args/reasoning or promoting truncated result', () => {
  const errorIndices = new Set([30]); // seq 1 is init, seq 2..31 are steps 1..30, seq 32 is step 31
  while (errorIndices.size < 28) errorIndices.add(30 + errorIndices.size * 50);
  const steps = Array.from({ length: 1842 }, (_, i) => {
    const isErr = errorIndices.has(i);
    return {
      event: 'step_update',
      step_update: {
        conversation_id: conv,
        step_index: i + 1,
        step_type: 'tool',
        tool_name: 'read_file',
        state: isErr ? 'ERROR' : 'COMPLETED',
        is_error: isErr,
        args: { path: 'SECRET_ARG_MUST_NOT_SURVIVE' },
        thinking: 'PRIVATE_0200_REASONING'
      }
    };
  });
  const longNoToken = 'Public analysis prefix.\n' + 'Z'.repeat(25110);
  assert.equal(longNoToken.length, 25134);
  const rawEvents = [
    init,
    ...steps,
    { event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: longNoToken } }
  ];
  const parsed = rawEvents.map((e, i) => c.parseStreamJsonLine(JSON.stringify(e), { seq: i + 1 }));
  assert.equal(parsed.length, 1844);
  assert.equal(JSON.stringify(parsed).includes('SECRET_ARG_MUST_NOT_SURVIVE'), false);
  assert.equal(JSON.stringify(parsed).includes('PRIVATE_0200_REASONING'), false);

  const reduced = c.reduceStreamEvents(parsed, { requestedModel: model, planToken: token, phase: 'plan' });
  assert.equal(reduced.response_chars, 25134);
  assert.equal(reduced.response_length_verified, true);
  assert.equal(reduced.response_sha256_verified, true);
  assert.equal(reduced.visible_response_truncated, true);
  assert.equal(reduced.plan_token_last_line, false);

  const anomaly = c.summarizeStreamAnomaly(parsed, reduced, { eventsTruncated: false, eventsDroppedCount: 0 });
  assert.equal(anomaly.stream_ambiguous, true);
  assert.equal(anomaly.recoverable_from_local_evidence, false);
  assert.equal(anomaly.outcome_classification, 'TOOL_ERROR');
  assert.equal(anomaly.outcome_flags.tool_error, true);
  assert.equal(anomaly.outcome_flags.projection_truncated, true);
  assert.equal(anomaly.outcome_flags.response_integrity_ok, true);
  assert.equal(anomaly.tool_error_count, 28);
  assert.deepEqual(anomaly.first_tool_error, {
    seq: 32,
    step_index: 31,
    step_type: 'tool',
    tool_name: 'read_file',
    state: 'ERROR',
    target_path_rel: null,
    target_path_evidence: 'NOT_PROVIDED',
    error_stage: 'TOOL_EXECUTION',
    error_type: null,
    error_code: null,
    error_classification: 'UNKNOWN',
    provider_reason_present: false
  });
  assert.deepEqual(anomaly.tool_error_summary, {
    total: 28,
    repeated_tool_counts: { read_file: 28 },
    by_classification: { UNKNOWN: 28 }
  });
  assert.ok(anomaly.reason_codes.includes('TOOL_STEP_ERROR'));
  assert.ok(anomaly.reason_codes.includes('TRUNCATED_DISK_PROJECTION'));

  const verdict = c.planTerminalProtocolVerdict(reduced, { model, phase: 'plan', planToken: token });
  assert.equal(verdict.code, 'TRUNCATED_PROJECTION');
  assert.equal(verdict.recoverable_from_local_evidence, false);
  assert.equal(verdict.no_retry, true);
});

test('parseStreamJsonLine extracts safe structured tool error classification, detects provider digest mismatch, and isolates conversation/terminal failures', () => {
  const safeErrStep = c.parseStreamJsonLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: conv,
      step_index: 3,
      step_type: 'tool_call',
      tool_name: 'read_file',
      state: 'ERROR',
      is_error: true,
      tool_info: {
        error: {
          type: 'RESOURCE_EXHAUSTED',
          code: 'HTTP_429',
          message: 'Bearer sk-secret1234567890abcdef'
        },
        args: { path: 'C:\\secret\\file.txt' }
      }
    }
  }), { seq: 4 });
  assert.equal(safeErrStep.error_stage, 'TOOL_EXECUTION');
  assert.equal(safeErrStep.error_type, 'RESOURCE_EXHAUSTED');
  assert.equal(safeErrStep.error_code, 'HTTP_429');
  assert.equal(safeErrStep.error_classification, 'QUOTA_EXHAUSTED');
  assert.equal(safeErrStep.provider_reason_present, true);
  assert.equal(JSON.stringify(safeErrStep).includes('sk-secret1234567890abcdef'), false);
  assert.equal(JSON.stringify(safeErrStep).includes('secret\\file.txt'), false);

  const secretIdentifier = c.parseStreamJsonLine(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: conv, step_index: 4, step_type: 'tool_call',
      tool_name: 'read_file', state: 'ERROR', is_error: true,
      tool_info: { error: { type: 'sk-secret1234567890abcdef', code: 'ghp_0123456789abcdef' } }
    }
  }), { seq: 5 });
  assert.equal(secretIdentifier.error_type, null);
  assert.equal(secretIdentifier.error_code, null);
  assert.equal(secretIdentifier.error_classification, 'UNKNOWN');
  assert.equal(JSON.stringify(secretIdentifier).includes('secret1234567890abcdef'), false);

  // Provider-reported length/hash mismatch on result fails integrity checks.
  const tamperedResult = c.parseStreamJsonLine(JSON.stringify({
    event: 'result',
    result: {
      conversation_id: conv,
      status: 'SUCCESS',
      response: 'Plan body\n' + footer,
      response_chars: 99999,
      response_sha256: '0'.repeat(64)
    }
  }), { seq: 2 });
  const mismatchReduced = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify(init), { seq: 1 }),
    tamperedResult
  ], { requestedModel: model, planToken: token, phase: 'plan' });
  assert.equal(mismatchReduced.result_is_error, true);
  assert.equal(mismatchReduced.response_length_verified, false);
  assert.equal(mismatchReduced.response_sha256_verified, false);
  assert.ok(mismatchReduced.stream_anomaly_reasons.includes('PROVIDER_RESPONSE_INTEGRITY_MISMATCH'));

  // Missing terminal result and conversation mismatch classify distinctly.
  const noResult = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify(init), { seq: 1 })
  ], { requestedModel: model, planToken: token, phase: 'plan' });
  assert.equal(c.summarizeStreamAnomaly([], noResult).outcome_classification, 'TERMINAL_INCOMPLETE');

  const wrongConv = c.reduceStreamEvents([
    c.parseStreamJsonLine(JSON.stringify(init), { seq: 1 }),
    c.parseStreamJsonLine(JSON.stringify({ event: 'result', result: { conversation_id: other, status: 'SUCCESS', response: footer } }), { seq: 2 })
  ], { requestedModel: model, planToken: token, phase: 'plan' });
  assert.equal(c.summarizeStreamAnomaly([], wrongConv).outcome_classification, 'CONVERSATION_MISMATCH');
});
