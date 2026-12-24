const test = require('node:test');
const assert = require('node:assert/strict');
const { preSubmitStopCode } = require('../../src/core/pre-submit-dispatch-stop');
const stopped = {
  state: 'PAUSED_NO_RETRY', failed_from: 'NEW_CHAT_INTENT', requested_mode: 'Plan',
  no_retry: true, failure_code: 'PRIMARY_CDP_VERIFY_FAILED',
  failure_message: 'PRIMARY_CDP_VERIFY_FAILED:WAITING_FOR_MAIN_CURSOR_CDP:exit=3:win=0:listeners=1'
};
test('only exact pre-write verification failure is settleable', () => {
  assert.equal(preSubmitStopCode(stopped), 'PRIMARY_CDP_VERIFY_FAILED');
  for (const change of [{ submit_intent_at: 'x' }, { prepared_at: 'x' },
    { verified_mode: 'Plan' }, { failed_from: 'SUBMITTING' }, { no_retry: false },
    { failure_message: 'PRIMARY_CDP_VERIFY_FAILED:UNKNOWN' }])
    assert.equal(preSubmitStopCode({ ...stopped, ...change }), null);
  assert.equal(preSubmitStopCode({ ...stopped, failure_code: 'MODEL_EDIT_RETRIES_EXHAUSTED:3' }),
    'MODEL_EDIT_RETRIES_EXHAUSTED');
});

test('native observation failure is only settleable before any write or submit', () => {
  const native = { ...stopped, failure_message: 'PRIMARY_CDP_VERIFY_FAILED:POOL_TARGET_OBSERVATION_UNPROVEN:exit=6:win=2:listeners=1' };
  assert.equal(preSubmitStopCode(native), 'PRIMARY_CDP_VERIFY_FAILED');
  for (const change of [{ submit_intent_at: 'x' }, { prepared_at: 'x' }, { failed_from: 'SUBMITTING' },
    { failure_message: native.failure_message.replace('listeners=1', 'listeners=2') }])
    assert.equal(preSubmitStopCode({ ...native, ...change }), null);
});