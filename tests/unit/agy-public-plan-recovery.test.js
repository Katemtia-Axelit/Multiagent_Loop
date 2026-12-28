'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyPublicPlan, recoverAgyPublicPlan, readEffectiveAgyPlan, readEffectiveAgyDispatch } =
  require('../../src/core/agy-public-plan-recovery.js');
const sha = s => crypto.createHash('sha256').update(s).digest('hex').toUpperCase();

test('recover only an exact public response, preserving the original failed journal', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-public-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TEST_TASK_TOKEN', task = { task_id: 'TEST-TASK', task_token: token,
    plan_token: 'TEST_PLAN_TOKEN', executor: 'agy-cli', mode: 'Plan', workspace: root,
    prompt: 'test prompt', model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false } };
  const conv = '11111111-2222-4333-8444-555555555555', body = 'TEST-TASK TEST_TASK_TOKEN\n' +
    Array.from({ length: 50 }, (_, i) => 'visible-' + i + ' ').join('') +
    '\nPLAN_TOKEN: TEST_PLAN_TOKEN\n';
  const file = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const events = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: body.slice(0, 180),
      response_chars: body.length, response_sha256: sha(body) },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { tail: body.slice(80) } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(eventsFile, events);
  const journal = { task_id: task.task_id, task_token: token, plan_token: task.plan_token,
    status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_RESPONSE_TOKEN_MISMATCH',
    submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
    requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high', conversation_id: conv,
    workspace: root, local_invocation_id: 'agy_inv_11111111-2222-4333-8444-555555555555',
    visible_response_truncated: true, events_truncated: false, events_file: eventsFile,
    events_sha256: sha(events), baseline_head: 'base', canonical_prompt_sha256: sha(task.prompt) };
  const original = JSON.stringify(journal);
  fs.writeFileSync(file, original);
  const binding = { executor: 'agy-cli', state: 'ARMED', phase: 'PlanReady',
    task_id: task.task_id, task_token: token, plan_token: task.plan_token, expected_workspace: root };
  const baseline = () => ({ head: 'base', dirty: [] });
  assert.equal(verifyPublicPlan(root, token, task, journal).body, body);
  assert.throws(() => recoverAgyPublicPlan(root, token, task, binding, baseline, 'BAD'));
  assert.throws(() => recoverAgyPublicPlan(root, token, task, binding, () => ({ head: 'base', dirty: ['x'] }), sha(body)));
  recoverAgyPublicPlan(root, token, task, binding, baseline, sha(body));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(readEffectiveAgyPlan(root, token, task).plan_sha256, sha(body));
  const put = (parts, value) => {
    const target = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const envelopeSha = sha(JSON.stringify(task));
  put(['tasks', token + '.json'], task);
  put(['envelopes', token + '.json'], task);
  put(['state', 'dispatch-auto', token + '.json'], { task_id: task.task_id, task_token: token,
    executor: 'agy-cli', requested_mode: 'Plan', status: 'SEND_INTENT_NO_AUTO_RETRY', envelope_sha256: envelopeSha });
  const runtime = { task_id: task.task_id, task_token: token, envelope_sha256: envelopeSha,
    status: 'DECISION_REQUIRED', runner_exit_code: 2, no_retry: true, receipt_missing: true,
    runner_received_task_token: token, runner_receive_result: 'ACCEPTED', runner_exited_at: 'time' };
  put(['state', 'dispatch-auto-runtime', token + '.json'], runtime);
  assert.equal(readEffectiveAgyDispatch(root, token, task).status, 'AGY_PUBLIC_RESULT_VERIFIED');
  put(['state', 'dispatch-auto-runtime', token + '.json'], { ...runtime, no_retry: false });
  assert.throws(() => readEffectiveAgyDispatch(root, token, task));
  fs.appendFileSync(eventsFile, '{}\n');
  assert.throws(() => readEffectiveAgyPlan(root, token, task));
});
