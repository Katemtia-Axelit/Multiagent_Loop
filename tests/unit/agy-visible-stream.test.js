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
