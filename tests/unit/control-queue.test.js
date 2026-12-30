'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { readControlQueue, bucketFor, freshness, evidenceKind, issueRef } = require('../../src/viz/gui/control-queue.js');
const { readRecentControlEvents } = require('../../src/viz/gui/control-events.js');

const NOW = Date.parse('2026-12-24T16:30:00.000Z');
const time = (minutes) => new Date(NOW + minutes * 60000).toISOString();
const TOKEN_A = 'DOT_INFRA_38_LIVE_QUEUE_TEST_20261224_2345';
const TASK_A = 'DOT-INFRA-38-LIVE-QUEUE-TEST-20261224-2345';
const TOKEN_B = 'DOT_LEARN_38_FAILURE_QUEUE_TEST_20261224_2345';
const TASK_B = 'DOT-LEARN-38-FAILURE-QUEUE-TEST-20261224-2345';

function writeJson(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-queue-'));
  writeJson(root, 'state/worker-pool/config.json', { schema_version: 1, resources: [
    { worker_id: 'infra-worker', project_id: 'Multiagent_Loop', status: 'REGISTERED' },
    { worker_id: 'learning-worker', project_id: 'Learning tool', status: 'REGISTERED' }
  ] });
  writeJson(root, 'state/worker-pool/leases/infra-worker.json', { state: 'ACTIVE', worker_id: 'infra-worker',
    project_id: 'Multiagent_Loop', task_token: TOKEN_A, task_id: TASK_A, run_id: 'RUN_A',
    acquired_at: time(-2), updated_at: time(-1) });
  writeJson(root, 'dispatches/' + TOKEN_A + '.json', { task_token: TOKEN_A, task_id: TASK_A,
    status: 'SUBMITTED', updated_at: time(-1), pool_identity: { worker_id: 'infra-worker', project_id: 'Multiagent_Loop' },
    next_run_at: time(5), prompt: 'PRIVATE_PROMPT' });
  writeJson(root, 'state/' + TOKEN_A + '.json', { task_token: TOKEN_A, state: 'RUNNING',
    updated_at: time(-1), next_run_at: time(5), detail: { private: 'PRIVATE_DETAIL' } });
  writeJson(root, 'events/live.json', { event_id: 'event-a', event_type: 'TASK_CONTROLLER_READY',
    task_token: TOKEN_A, batch_id: TOKEN_A, emitted_at: time(-1),
    detail: { task_id: TASK_A, status: 'ACTIVE', reason: 'PRIVATE_EVENT_TEXT' } });
  writeJson(root, 'dispatcher/messages/receipt.json', { message_id: 'msg-a', kind: 'task_receipt',
    task_id: TASK_A, run_id: 'RUN_A', received_at: time(-1), delivery_state: 'RECIPIENT_RECEIVED',
    original_body: 'PRIVATE_ORIGINAL_BODY', final_body: 'PRIVATE_FINAL_BODY',
    system_event_delivery: { target_repo: 'Katemtia-Axelit/Multiagent_Loop', target_issue: 38 } });
  writeJson(root, 'dispatches/' + TOKEN_B + '.json', { task_token: TOKEN_B, task_id: TASK_B,
    status: 'DISPATCH_FAILED', updated_at: time(-30), pool_identity: { worker_id: 'learning-worker' },
    next_run_at: 'not-a-timestamp', response: 'PRIVATE_RESPONSE' });
  writeJson(root, 'events/failed.json', { event_id: 'event-b', event_type: 'TASK_DISPATCH_FAILED',
    task_token: TOKEN_B, emitted_at: time(-30), detail: { task_id: TASK_B, status: 'FAILED' } });
  return root;
}

test('queue buckets and evidence kinds stay conservative on missing or unmapped states', () => {
  assert.equal(bucketFor('ACTIVE', 'CONTROLLER_READY', null), 'WAITING');
  assert.equal(bucketFor('RESERVED', null, 'RESERVED'), 'QUEUED');
  for (const state of ['ARMED', 'DISPATCHED', 'SUBMITTED', 'HANDOFF_FOUND'])
    assert.equal(bucketFor(state, null, null), 'WAITING');
  assert.equal(bucketFor('ARMED', 'RUNNING', 'RESERVED'), 'RUNNING');
  assert.equal(bucketFor('WAITING_FOR_ANSWER', null, null), 'WAITING');
  assert.equal(bucketFor('NETWORK_FAILURE_VISIBLE', null, null), 'RECOVERY');
  assert.equal(bucketFor('MANUAL_REQUIRED', null, null), 'MANUAL');
  assert.equal(bucketFor('COMPLETED', null, null), 'TERMINAL');
  assert.equal(bucketFor('NEEDS_CONTROLLER_DECISION', null, null), 'UNKNOWN');
  assert.equal(freshness(time(-1), NOW), 'FRESH');
  assert.equal(freshness(time(-5), NOW), 'STALE');
  assert.equal(freshness(time(5), NOW), 'UNKNOWN');
  assert.equal(freshness(null, NOW), 'UNKNOWN');
  assert.equal(evidenceKind('FRESH', 'RUNNING'), 'LIVE_EVIDENCE');
  assert.equal(evidenceKind('FRESH', 'TERMINAL'), 'SAVED_HISTORY');
  assert.equal(evidenceKind('STALE', 'RUNNING'), 'SAVED_HISTORY');
  assert.equal(evidenceKind('UNKNOWN', 'UNKNOWN'), 'UNKNOWN');
  assert.deepEqual(issueRef('https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38'),
    { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' });
  assert.equal(issueRef('see issue 38 in text'), null);
});

test('live and failed queue rows expose source timestamps, evidenced NextRun, issue links and task/run filter keys', () => {
  const root = fixture();
  try {
    const result = readControlQueue({ dataRoot: root, now: NOW });
    assert.equal(result.state, 'OBSERVED');
    const a = result.items.find(x => x.task_token === TOKEN_A);
    const b = result.items.find(x => x.task_token === TOKEN_B);
    assert.ok(a && b);
    assert.equal(a.project, 'Multiagent_Loop');
    assert.equal(a.task_id, TASK_A);
    assert.equal(a.run_id, 'RUN_A');
    assert.equal(a.worker_id, 'infra-worker');
    assert.equal(a.queue_bucket, 'RUNNING');
    assert.equal(a.freshness, 'FRESH');
    assert.equal(a.evidence_kind, 'LIVE_EVIDENCE');
    assert.equal(a.source_at, time(-1));
    assert.equal(a.next_run.state, 'EVIDENCED');
    assert.equal(a.next_run.at, time(5));
    assert.equal(a.next_run.source, 'state/' + TOKEN_A + '.json.next_run_at');
    assert.equal(a.next_run.freshness, 'SCHEDULED');
    assert.deepEqual(a.issue_ref, { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' });
    assert.equal(a.latest_event_ref.reference, 'event-a');
    assert.equal(b.queue_bucket, 'RECOVERY');
    assert.equal(b.freshness, 'STALE');
    assert.equal(b.evidence_kind, 'SAVED_HISTORY');
    assert.equal(b.next_run.state, 'UNKNOWN');
    assert.equal(b.next_run.reason, 'NEXT_TRIGGER_STALE_OR_INVALID');
    assert.equal(b.issue_ref, null);
    const serialized = JSON.stringify(result);
    for (const secret of ['PRIVATE_PROMPT', 'PRIVATE_DETAIL', 'PRIVATE_EVENT_TEXT', 'PRIVATE_RESPONSE'])
      assert.equal(serialized.includes(secret), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('missing, stale, unreadable and future records stay UNKNOWN without inventing NextRun', () => {
  const root = fixture();
  try {
    const stale = readControlQueue({ dataRoot: root, now: NOW + 10 * 60000 });
    assert.equal(stale.items.find(x => x.task_token === TOKEN_A).freshness, 'STALE');
    assert.equal(stale.items.find(x => x.task_token === TOKEN_A).evidence_kind, 'SAVED_HISTORY');
    const future = readControlQueue({ dataRoot: root, now: NOW - 60 * 60000 });
    assert.equal(future.items.find(x => x.task_token === TOKEN_A).freshness, 'UNKNOWN');
    writeJson(root, 'state/worker-pool/leases/broken.json', '{not-json');
    writeJson(root, 'state/BAD_TOKEN.json', { task_token: 'bad token', status: 'UNKNOWN_STATE', updated_at: time(-1) });
    const withBroken = readControlQueue({ dataRoot: root, now: NOW });
    assert.equal(withBroken.state, 'OBSERVED');
    assert.equal(withBroken.items.find(x => x.task_token === TOKEN_A).next_run.state, 'EVIDENCED');
    assert.equal(withBroken.items.find(x => x.task_token === TOKEN_A).next_run.source,
      'state/' + TOKEN_A + '.json.next_run_at');
    assert.equal(withBroken.items.some(x => x.next_run.state === 'EVIDENCED' && !x.next_run.at), false);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'control-queue-empty-'));
    try {
      const none = readControlQueue({ dataRoot: empty, now: NOW });
      assert.equal(none.state, 'UNKNOWN');
      assert.equal(none.items.length, 0);
      assert.equal(none.reason, 'NO_READABLE_QUEUE_RECORDS');
    } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('control events add freshness, run_id and structured issue_ref with strict task/run filtering', () => {
  const root = fixture();
  try {
    const events = readRecentControlEvents({ dataRoot: root, now: NOW });
    const live = events.items.find(x => x.source === 'event-log' && x.task_token === TOKEN_A);
    const receipt = events.items.find(x => x.source === 'dispatcher' && x.task_id === TASK_A);
    const failed = events.items.find(x => x.source === 'event-log' && x.task_token === TOKEN_B);
    assert.equal(live.freshness, 'FRESH');
    assert.equal(live.evidence_kind, 'LIVE_EVIDENCE');
    assert.equal(receipt.run_id, 'RUN_A');
    assert.deepEqual(receipt.issue_ref, { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' });
    assert.equal(failed.freshness, 'STALE');
    assert.equal(failed.evidence_kind, 'SAVED_HISTORY');
    const sameTask = events.items.filter(x => x.task_token === TOKEN_A || x.task_id === TASK_A);
    const sameRun = sameTask.filter(x => x.run_id === 'RUN_A');
    assert.equal(sameRun.length, 1);
    assert.equal(sameTask.every(x => x.task_token !== TOKEN_B), true);
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE_/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('panel queue rows link to same task/run event filtering without rendering private bodies', async () => {
  const file = path.join(__dirname, '..', '..', 'src', 'viz', 'gui', 'cu-policy-panel.html');
  const html = fs.readFileSync(file, 'utf8');
  assert.match(html, /id="queue-list"/);
  assert.match(html, /id="filter-run"/);
  assert.match(html, /id="filter-task"/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\//);

  class Element {
    constructor() { this.children = []; this.listeners = {}; this.dataset = {}; this.value = ''; this.textContent = ''; this.className = ''; this.attrs = {}; this.href = null; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return this.attrs[name]; }
    classList = { toggle: (name, on) => {
      const parts = this.className.split(/\s+/).filter(Boolean).filter((p) => p !== name);
      if (on) parts.push(name);
      this.className = parts.join(' ');
    } };
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
  }
  const ids = ['policy', 'status', 'refresh', 'consumption-status', 'observed-at',
    'event-count', 'event-list', 'filter-task', 'filter-phase', 'filter-status', 'filter-source',
    'filter-time-from', 'filter-time-to', 'filter-run', 'run-summaries', 'dynamic-slots',
    'dynamic-slot-count', 'queue-list', 'queue-count',
    'global-event-count', 'global-event-list', 'task-log-list', 'task-count', 'system-view',
    'system-observed', 'open-task-log'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.policy.value = '0';
  const tabs = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element(); node.attrs['data-page'] = page; return node;
  });
  const pages = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element(); node.attrs['data-page'] = page; return node;
  });
  const document = { getElementById: (id) => elements[id], createElement: () => new Element(),
    querySelectorAll: (selector) => selector === '.page-tab' ? tabs : pages };
  const status = { observed_at: time(0), proxy: {}, dispatcher: {}, runner: {},
    run_summaries: { projects: [] },
    dynamic_slots: { state: 'OBSERVED', observed_at: time(0), count: 1, slots: [
      { task_id: TASK_A, task_token: TOKEN_A, run_id: 'RUN_A', worker_id: 'infra-worker',
        project: 'Multiagent_Loop', queue_bucket: 'RUNNING', binding_scope: 'TASK_SCOPED',
        route_source: 'TASK_SCOPED_BINDING', phase: 'PlanReady', status: 'ACTIVE',
        latest_action: 'GENERATING', source: 'state/worker-pool/leases/infra-worker.json',
        source_at: time(-1), freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE',
        expected_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
        actual_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
        issue_ref: { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' } }
    ] },
    task_log: { state: 'OBSERVED', observed_at: time(0), count: 2, tasks: [
      { task_id: TASK_A, task_token: TOKEN_A, run_id: 'RUN_A', freshness: 'FRESH',
        issue_ref: { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' },
        flow: [{ stage: 'RUNNING', status: 'ACTIVE', at: time(-1), source: 'queue', freshness: 'FRESH' }],
        events: [], minute_summaries: [] },
      { task_id: TASK_B, task_token: TOKEN_B, run_id: 'RUN_B', freshness: 'STALE',
        flow: [], events: [], minute_summaries: [] }
    ] },
    system: { observed_at: time(0) },
    queue: { state: 'OBSERVED', observed_at: time(0), count: 1, items: [
      { project: 'Multiagent_Loop', task_id: TASK_A, task_token: TOKEN_A, run_id: 'RUN_A',
        worker_id: 'infra-worker', queue_bucket: 'RUNNING', phase: 'PlanReady', status: 'ACTIVE',
        source: 'events/live.json', source_at: time(-1), freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE',
        next_run: { state: 'EVIDENCED', at: time(5), source: 'dispatches/x.next_run_at', reason: null },
        issue_ref: { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' },
        latest_event_ref: { at: time(-1), status: 'ACTIVE', source: 'events', reference: 'event-a' } }
    ] },
    recent_events: { state: 'OBSERVED', count: 2, observed_at: time(0), items: [
      { at: time(-1), task_id: TASK_A, task_token: TOKEN_A, run_id: 'RUN_A', phase: 'PlanReady',
        status: 'ACTIVE', source: 'event-log', event_type: 'TASK_CONTROLLER_READY', freshness: 'FRESH',
        evidence_kind: 'LIVE_EVIDENCE', issue_ref: { url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38' } },
      { at: time(-2), task_id: TASK_B, task_token: TOKEN_B, run_id: 'RUN_B', phase: 'BuildComplete',
        status: 'FAILED', source: 'event-log', event_type: 'TASK_DISPATCH_FAILED', freshness: 'STALE',
        evidence_kind: 'SAVED_HISTORY', issue_ref: null }
    ] } };
  const preference = { status: 'UNSET', mode: null, options: [
    { value: 'never', label: '绝不' }, { value: 'on_error', label: '必要时' }, { value: 'free', label: '任意' }
  ] };
  const source = fs.readFileSync(path.join(path.dirname(file), 'cu-policy-panel.js'), 'utf8');
  vm.runInNewContext(source, { document, URL, setImmediate, window: { cuPolicy: { read: async () => preference,
    status: async () => status, set: async () => ({ status: 'INVALID_RECORD' }) } }, Date, console });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements['queue-list'].children.length, 1);
  assert.equal(elements['dynamic-slots'].children.length, 1);
  assert.equal(elements['task-log-list'].children.length, 2);
  const slotCard = elements['dynamic-slots'].children[0];
  const slotButton = slotCard.children[0].listeners.click;
  assert.ok(slotButton);
  slotButton();
  assert.equal(elements['filter-task'].value, TOKEN_A);
  assert.equal(elements['filter-run'].value, 'RUN_A');
  assert.equal(elements['global-event-list'].children.length, 1);
  assert.match(elements['global-event-list'].children[0].children[1].textContent, /Run RUN_A/);
  assert.equal(elements['task-log-list'].children.length, 1);
  assert.match(elements['task-log-list'].children[0].children[0].children[0].textContent, new RegExp(TASK_A));

  const card = elements['queue-list'].children[0];
  const button = card.children[0].listeners.click;
  assert.ok(button);
  button();
  assert.equal(elements['filter-task'].value, TOKEN_A);
  assert.equal(elements['filter-run'].value, 'RUN_A');
  assert.equal(elements['global-event-list'].children.length, 1);
  assert.match(elements['global-event-list'].children[0].children[1].textContent, /Run RUN_A/);
  assert.equal(elements['task-log-list'].children.length, 1);
  assert.doesNotMatch(JSON.stringify(elements), /PRIVATE_/);
});

test('queue read model exposes contract id, supersedes historical refusals, and never marks stale records live', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'control-queue-311-'));
  const tokenSuperseded = 'DOT_INFRA_311_SUPERSEDED_20261230';
  const taskSuperseded = 'DOT-INFRA-311-SUPERSEDED-20261230';
  const tokenUnknown = 'DOT_INFRA_311_UNKNOWN_SEND_20261230';
  const taskUnknown = 'DOT-INFRA-311-UNKNOWN-SEND-20261230';
  const tokenDraft = 'DOT_INFRA_311_DRAFT_NOT_SENT_20261230';
  const taskDraft = 'DOT-INFRA-311-DRAFT-NOT-SENT-20261230';
  try {
    writeJson(root, 'state/cursor-build-refusals/' + tokenSuperseded + '.json', {
      task_id: taskSuperseded, task_token: tokenSuperseded, record_kind: 'PRE_CLICK_REFUSAL',
      attempt: 'PRE_CLICK', no_retry: true, status: 'PRIMARY_CDP_VERIFY_FAILED', observed_at: time(-10)
    });
    writeJson(root, 'state/cursor-build-invocations/' + tokenSuperseded + '.json', {
      task_id: taskSuperseded, task_token: tokenSuperseded, status: 'BUILD_CLICK_SUBMITTED',
      click_evidence: { clicked: true }, submitted_at: time(-1), no_retry: true
    });
    writeJson(root, 'state/cursor-focus-free/' + tokenUnknown + '.json', {
      schema_version: 1, task_id: taskUnknown, task_token: tokenUnknown, state: 'AMBIGUOUS_NO_RETRY',
      submit_intent_at: time(-1), updated_at: time(-1), no_retry: true, prompt: 'SECRET_PROMPT_BODY'
    });
    writeJson(root, 'state/cursor-wake-event-claims/draft.json', {
      schema_version: 1, status: 'DRAFT_READBACK_MISMATCH_NO_SEND', no_retry: true,
      task_id: taskDraft, task_token: tokenDraft, phase: 'PlanReady',
      receiver_status: 'DRAFT_READBACK_MISMATCH_NO_SEND', receiver_exit_code: 4,
      receiver_ok: false, receiver_send_attempted: false,
      receiver_stages: ['draft_written', 'draft_cleanup_cleared'],
      receiver_machine_message_sha256: 'D'.repeat(64),
      receiver_current_composer_matches_machine_message: false,
      receiver_draft_cleanup: 'CLEARED',
      completed_at: time(-1)
    });
    writeJson(root, 'state/cursor-build-refusals/broken.json', '{not-json');

    const result = readControlQueue({ dataRoot: root, now: NOW });
    assert.equal(result.read_only_contract, 'DISPATCH_STATE_READ_MODEL_V1');
    const sup = result.items.find(x => x.task_token === tokenSuperseded);
    assert.equal(sup.dispatch_state.state, 'SENT_OR_RUNNING');
    assert.equal(sup.dispatch_state.superseded_history.length, 1);
    assert.equal(sup.dispatch_state.superseded_history[0].kind, 'PRE_CLICK_REFUSAL');
    assert.equal(sup.dispatch_state.recovery_suggestion.allowed, false);

    const unk = result.items.find(x => x.task_token === tokenUnknown);
    assert.equal(unk.dispatch_state.state, 'SEND_ATTEMPT_UNKNOWN');
    assert.equal(unk.dispatch_state.send_attempted, true);
    assert.equal(unk.dispatch_state.recovery_suggestion.allowed, false);
    assert.equal(JSON.stringify(result).includes('SECRET_PROMPT_BODY'), false);

    const draft = result.items.find(x => x.task_token === tokenDraft);
    assert.equal(draft.dispatch_state.state, 'PROVEN_MACHINE_DRAFT_NOT_SENT');
    assert.equal(draft.dispatch_state.delivery_outcome, 'NOT_SENT');
    // The queue has not independently verified a unique live target or draft hash.
    assert.equal(draft.dispatch_state.recovery_suggestion.allowed, false);
    assert.equal(draft.dispatch_state.recovery_suggestion.auto_replay, false);

    const stale = readControlQueue({ dataRoot: root, now: NOW + 10 * 60000 });
    const staleDraft = stale.items.find(x => x.task_token === tokenDraft);
    assert.equal(staleDraft.dispatch_state.freshness, 'STALE');
    assert.equal(staleDraft.dispatch_state.is_live, false);
    assert.equal(staleDraft.dispatch_state.evidence_kind, 'SAVED_HISTORY');
    assert.equal(staleDraft.dispatch_state.recovery_suggestion.allowed, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
