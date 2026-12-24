'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { readRunSummaries, activityWindows } = require('../../src/viz/gui/control-run-summary.js');
const conversation = '11111111-1111-4111-8111-111111111111';
const generation = '22222222-2222-4222-8222-222222222222';
const t = 'DOT_LEARN_TEST_20261224_1234', task = 'DOT-LEARN-97-TEST';
const time = n => new Date(Date.parse('2026-12-24T00:00:00Z') + n * 60000).toISOString();
function sample(n, status, extra = {}) {
  return { task_id: task, task_token: t, conversation_id: conversation, generation_id: generation,
    generation_bound: true, sampled_at: time(n), observation_window_start_at: time(n - 1),
    sample_interval_ms: 60000, native_interaction_status: status, ...extra };
}

test('windows require bound identity and never credit continuous time from samples', () => {
  const rows = [sample(1, 'GENERATING', { active_activity_observed: true }),
    sample(2, 'WAITING_FOR_ANSWER'), sample(3, 'WAITING_FOR_ANSWER'),
    sample(4, 'NETWORK_FAILURE_VISIBLE'), sample(5, 'NETWORK_FAILURE_VISIBLE'),
    sample(6, 'GENERATING', { generation_bound: false, active_activity_observed: true })];
  const result = activityWindows(rows, { conversation, generation });
  assert.equal(result.activity_window_ms, 60000);
  assert.equal(result.question_window_ms, 60000);
  assert.equal(result.network_window_ms, 60000);
  assert.equal(result.proven_continuous_activity_lower_ms, 0);
  assert.equal(result.possible_activity_upper_ms, 360000);
  assert.equal(activityWindows(rows, { conversation: null, generation }).observed_span_ms, null);
});

test('two project projections bind records and omit private content and stale activity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-summary-'));
  const put = (file, value) => {
    const f = path.join(root, file); fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    put('dispatcher/messages/handoff.json', { kind: 'task_handoff', project_id: 'Multiagent_Loop',
      task_id: 'DOT-INFRA-86-TEST', message_id: 'm', source: { role: 'dot', id: 'main-controller' },
      target: { role: 'sub_controller', id: 'controller' }, received_at: time(1),
      receipt_levels: { L2_ANCHORED_ACK: true }, handoff_ack: { recorded_at: time(2) }, body: 'PRIVATE' });
    put('dispatches/' + t + '.json', { task_id: task, task_token: t, updated_at: time(1),
      phase_model_profiles: { plan: { model: 'Plan Model', reasoning: 'High' },
        build: { model: 'Build Model', reasoning: 'High' } }, prompt: 'PRIVATE' });
    put('state/cursor-build-invocations/' + t + '.json', { task_id: task, task_token: t,
      conversation_id: conversation, status: 'BUILD_CLICK_SUBMITTED', submitted_at: time(2),
      target_check: { build_model: 'Build Model High' }, plan_file: 'PRIVATE' });
    put('state/cursor-wake-event-claims/plan.json', { task_id: task, task_token: t,
      conversation_id: conversation, generation_id: generation, phase: 'PlanReady',
      model: 'plan-model-high', claimed_at: time(1), completed_at: time(1) });
    put('state/controller-watchdog/trace-samples/' + t + '.day.jsonl',
      [sample(3, 'GENERATING', { active_activity_observed: true, private_text: 'PRIVATE' }),
        sample(4, 'WAITING_FOR_ANSWER')].map(JSON.stringify).join('\n'));
    const result = readRunSummaries({ dataRoot: root, now: Date.parse(time(10)) });
    assert.equal(result.projects.length, 2);
    assert.equal(result.projects[0].agents.codex, 'HANDOFF_ACK_OBSERVED');
    assert.equal(result.projects[1].phase, 'BUILD_SUBMITTED');
    assert.equal(result.projects[1].agents.worker, 'UNKNOWN');
    assert.equal(result.projects[1].freshness, 'STALE');
    assert.equal(result.projects[1].actual_models.build, null);
    assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
