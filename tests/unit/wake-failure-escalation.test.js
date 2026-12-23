'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { escalateWakeFailure } = require('../../src/dispatcher/wake-failure-escalation.js');
const { readMessage } = require('../../src/dispatcher/message-store.js');

test('wake failure escalation publishes one metadata-only, identity-bound system event', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-failure-escalation-'));
  try {
    const claimFile = path.join(dataRoot, 'state', 'cursor-wake-event-claims', 'a'.repeat(64) + '.json');
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    const claim = { schema_version: 1, status: 'COMPOSER_NOT_EMPTY', receiver_status: 'COMPOSER_NOT_EMPTY',
      receiver_exit_code: 4, receiver_send_attempted: false, no_retry: true,
      receiver_stages: ['post_idle_composer_pattern_verified'],
      receiver_diagnostics: { composer_count: 1, composer_value_state: 'NONEMPTY',
        composer_value_length: 37, composer_visible: true, user_text: 'never copy this' },
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase: 'PlanReady', run_id: 'run-117', event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    let comment;
    const options = { dataRoot, issueNumber: 118, verifyTarget: () => ({ ok: true }),
      postComment: (repo, issue, body) => {
        assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
        assert.equal(issue, 118); comment = body;
        return { ok: true, comment_id: 8123,
          url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/118#issuecomment-8123' };
      } };
    const first = escalateWakeFailure(claim, claimFile, options);
    assert.equal(first.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(first.send_state, 'NOT_SENT');
    assert.match(comment, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(comment, /phase: PlanReady/);
    assert.match(comment, /conversation_id: e9f00000-0000-4000-8000-000000000004/);
    assert.match(comment, /generation_id: e9f00000-0000-4000-8000-000000000006/);
    assert.match(comment, /claim_id: a{64}/);
    assert.match(comment, /receiver_status: COMPOSER_NOT_EMPTY/);
    assert.match(comment, /receiver_exit_code: 4/);
    assert.match(comment, /send_state: NOT_SENT/);
    assert.match(comment, /receiver_stage: post_idle_composer_pattern_verified/);
    assert.match(comment, /composer_diagnostics: \{"composer_count":1,"composer_value_length":37,"value_state":"NONEMPTY","visible":true\}/);
    assert.match(comment, /recipient_received: UNVERIFIED/);
    assert.doesNotMatch(comment, /never copy this/);
    assert.ok(comment.endsWith('【系统信息】 无'));
    assert.doesNotMatch(comment, /composer contents|stderr|trace path/i);
    const source = readMessage(first.event_message_id, { dataRoot });
    assert.equal(source.ok, true);
    assert.equal(source.record.source.role, 'runner');
    assert.equal(source.record.task_id, claim.task_id);
    assert.equal(source.record.system_event_delivery.state, 'GITHUB_COMMENT_CREATED_UNREAD');
    const details = JSON.parse(source.record.original_body);
    assert.equal(details.composer_diagnostics.composer_value_length, 37);
    assert.equal(Object.hasOwn(details.composer_diagnostics, 'user_text'), false);
    const second = escalateWakeFailure(claim, claimFile, options);
    assert.equal(second.code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(second.send_state, 'NOT_SENT');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('unknown send status is preserved as unknown and unsafe claims are rejected', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-failure-unknown-'));
  try {
    const claimFile = path.join(root, 'b'.repeat(64) + '.json');
    const base = { status: 'SEND_UNCERTAIN_NO_RETRY', receiver_status: 'SEND_UNCERTAIN_NO_RETRY',
      receiver_exit_code: 5, receiver_send_attempted: null, no_retry: true,
      task_id: 'DOT-LEARN-117-AR03-BACKEND-20261224-0140', task_token: 'DOT_LEARN_117_AR03_BACKEND_20261224_0140',
      phase: 'PlanReady', event: { conversation_id: 'e9f00000-0000-4000-8000-000000000004',
        generation_id: 'e9f00000-0000-4000-8000-000000000006' } };
    const event = escalateWakeFailure(base, claimFile, { dataRoot: root,
      verifyTarget: () => ({ ok: true }), postComment: () => ({ ok: true, comment_id: 9,
        url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/118#issuecomment-9' }) });
    assert.equal(event.send_state, 'UNKNOWN');
    assert.equal(event.code, 'GITHUB_COMMENT_CREATED_UNREAD');
    assert.equal(escalateWakeFailure({ ...base, no_retry: false }, claimFile, { dataRoot: root }).code,
      'WAKE_FAILURE_EVENT_NOT_ELIGIBLE_NO_SEND');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
