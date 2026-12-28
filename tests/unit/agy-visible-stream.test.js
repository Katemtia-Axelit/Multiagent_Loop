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
