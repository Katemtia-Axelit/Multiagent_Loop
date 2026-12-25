'use strict';
// Isolated temp data root integration from the real hook-consumer trigger to one
// bounded Dot route event. External authenticated GitHub transport is disabled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { runClaim } = require('../../src/watchers/cursor-hook-wake-consumer.js');
const { escalateContinuationRequired } = require('../../src/dispatcher/wake-failure-escalation.js');
const { readMessage } = require('../../src/dispatcher/message-store.js');
const { messageRoute, INFRA } = require('../../src/core/dispatcher-notification-route.js');

const TOKEN = 'DOT_INFRA_32_INTEGRATION_20261225';
const TASK_ID = 'DOT-INFRA-32-INTEGRATION-20261225';
const THREAD = '01a2785c-625d-79a1-b728-68899efd09e7';
const CONV = '971a311e-f7aa-47d1-a3fb-39a9f1377734';
const GEN = '8ad66825-99a4-432f-ba37-ec4761b92085';

test('real runClaim -> one bounded runner-continuation-required Dot route event', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-continuation-outbox-'));
  try {
    const waker = path.join(root, 'waker.ps1');
    fs.writeFileSync(waker, '# synthetic fixture\n');
    const binding = {
      schema_version: 1, state: 'ARMED', no_retry: true, task_id: TASK_ID,
      task_token: TOKEN, plan_token: 'DOT_INFRA_32_INTEGRATION_PLAN', phase: 'PlanReady',
      expected_model: 'claude-opus-5-6-high', expected_workspace: path.join(root, 'workspace'),
      codex_thread_id: THREAD, codex_wake_target_source: 'REGISTERED_TASK_BINDING',
      codex_thread_title: 'Multiagent Loop', plans_directory: path.join(root, 'plans'),
      conversation_id: CONV, task_started_utc: '2026-12-25T00:00:00.000Z'
    };
    fs.mkdirSync(binding.expected_workspace, { recursive: true });
    fs.mkdirSync(path.dirname(path.join(root, 'state', 'cursor-wake-binding.json')), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', 'cursor-wake-binding.json'), JSON.stringify(binding));
    const claimId = crypto.createHash('sha256')
      .update([TOKEN, 'PlanReady', CONV, GEN].join('\n')).digest('hex');
    const claimFile = path.join(root, 'state', 'cursor-wake-event-claims', claimId + '.json');
    fs.mkdirSync(path.dirname(claimFile), { recursive: true });
    fs.writeFileSync(claimFile, JSON.stringify({
      schema_version: 1, status: 'WAKE_RECEIVER_RUNNING_NO_RETRY', no_retry: true,
      task_id: TASK_ID, task_token: TOKEN, phase: 'PlanReady', binding,
      event: { hook_event_name: 'afterAgentResponse', conversation_id: CONV,
        generation_id: GEN, model: binding.expected_model,
        workspace_roots: [binding.expected_workspace] }
    }));
    let comments = 0, body, thrown;
    const completed = runClaim(claimFile, {
      wakerPath: waker, dataRoot: root,
      escalateWakeFailure: false, escalateRunnerPhaseTerminal: false,
      spawnSyncFn: () => ({ status: 4,
        stdout: '{"code":"COMPOSER_NOT_EMPTY","ok":false,"send_attempted":false}\n',
        stderr: 'UIA_WAKE_STAGE:post_idle_composer_pattern_verified\n' }),
      escalateContinuationRequired: (claim, file, options) => {
        try {
          return escalateContinuationRequired(claim, file, {
            ...options, dataRoot: root, issueNumber: 125,
            verifyTarget: () => ({ ok: true }),
            postComment: (repo, issue, text) => {
              comments++; body = text;
              assert.equal(repo, 'Katemtia-Axelit/Multiagent_Loop');
              assert.equal(issue, 125);
              return { ok: true, comment_id: 777,
                url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/125#issuecomment-777' };
            }
          });
        } catch (err) { thrown = err; return { ok: false, code: 'ESCALATION_THROWN_NO_RETRY' }; }
      }
    });
    assert.equal(completed.status, 'COMPOSER_NOT_EMPTY');
    assert.equal(completed.receiver_send_attempted, false);
    assert.equal(completed.dispatcher_continuation.code, 'GITHUB_COMMENT_CREATED_UNREAD',String(thrown?.stack||''));
    assert.equal(completed.dispatcher_continuation.recipient_received, false);
    assert.equal(comments, 1);
    const stored = readMessage(completed.dispatcher_continuation.event_message_id, { dataRoot: root });
    assert.equal(stored.ok, true);
    const details = JSON.parse(stored.record.original_body);
    const route = messageRoute(stored.record, INFRA, 125);
    assert.equal(route.repo, 'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(route.issue, 86);
    assert.equal(details.event_type, 'runner-continuation-required');
    assert.equal(details.claim_id, claimId);
    assert.equal(details.target_thread_id, THREAD);
    assert.equal(details.send_state, 'NOT_SENT');
    assert.equal(details.review_turn_id, null);
    assert.match(body, /^\[DOT-WAKE\] #86 DOT-INFRA-86-DISPATCHER-20261222 SYSTEM_EVENT/);
    assert.match(body, new RegExp('evidence_sha256: ' + details.evidence_sha256));
    assert.match(body, /recipient_received: UNVERIFIED/);
    assert.equal(stored.record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
    assert.equal(stored.record.no_auto_send, true);
    assert.equal(stored.record.recipient_received, false);
    assert.equal(stored.record.recipient_processed, false);
    const blocked = escalateContinuationRequired(completed, claimFile, {
      dataRoot: root, verifyTarget: () => ({ ok: true }) });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'CONTINUATION_EVENT_PERSIST_FAILED');
    assert.equal(comments, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});