'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const DIR = path.join(__dirname, '..', '..', 'src', 'viz', 'gui');

test('four-page MAL console HTML/CSS/JS stays native, CSP-locked and permission-preserving', () => {
  const html = fs.readFileSync(path.join(DIR, 'cu-policy-panel.html'), 'utf8');
  const css = fs.readFileSync(path.join(DIR, 'cu-policy-panel.css'), 'utf8');
  const js = fs.readFileSync(path.join(DIR, 'cu-policy-panel.js'), 'utf8');
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self';/);
  assert.doesNotMatch(html, /https?:\/\//);
  for (const page of ['overview', 'task-log', 'settings', 'system'])
    assert.match(html, new RegExp('data-page="' + page + '"'));
  assert.match(html, /type="range"/);
  assert.match(html, /min="0"/);
  assert.match(html, /max="2"/);
  for (const id of ['policy', 'status', 'refresh', 'consumption-status', 'observed-at', 'run-summaries',
    'dynamic-slots', 'dynamic-slot-count', 'queue-list', 'queue-count', 'event-list', 'event-count', 'task-log-list', 'global-event-list',
    'filter-task', 'filter-phase', 'filter-status', 'filter-source', 'filter-time-from', 'filter-time-to',
    'filter-run', 'system-view'])
    assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(css, /\.page\.active/);
  assert.match(css, /\.run-summaries/);
  assert.match(css, /\.dynamic-slots/);
  assert.match(css, /\.system-view/);
  assert.doesNotMatch(html + css + js, /<script[^>]+src=["']https?:|cdn\.|react|vue|angular/);
  assert.doesNotMatch(js, /child_process|\.innerHTML\s*=|ipcRenderer|require\(/);
  assert.match(js, /window\.cuPolicy\.read\(\)/);
  assert.match(js, /window\.cuPolicy\.set\(/);
  assert.match(js, /window\.cuPolicy\.status\(\)/);
  assert.match(js, /ISSUE_LINK/);
});

function domHarness() {
  const tabs = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element('button', page);
    node.attrs['data-page'] = page;
    return node;
  });
  const pages = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element('section', '', page);
    node.attrs['data-page'] = page;
    return node;
  });
  const ids = ['policy', 'status', 'refresh', 'consumption-status', 'observed-at', 'run-summaries',
    'dynamic-slots', 'dynamic-slot-count', 'queue-list', 'queue-count', 'event-list', 'event-count', 'task-log-list', 'task-count',
    'global-event-list', 'global-event-count', 'system-view', 'system-observed', 'open-task-log',
    'filter-task', 'filter-phase', 'filter-status', 'filter-source', 'filter-time-from',
    'filter-time-to', 'filter-run'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element('input', id)]));
  elements.policy.value = '0';
  const document = {
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => new Element(tag),
    querySelectorAll: (selector) => selector === '.page-tab' ? tabs : pages
  };
  return { elements, document, tabs, pages };
}

class Element {
  constructor(tag, id, page) {
    this.tagName = tag; this.id = id; this.className = page || '';
    this.children = []; this.listeners = {}; this.dataset = {};
    this.value = ''; this.textContent = ''; this.attrs = {}; this.href = null;
  }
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

function collectText(node) {
  return [node.textContent, ...(node.children || []).map(collectText)].join(' ');
}

test('four-page renderer shows real issue anchors, task flow, system rows and preserves CU slider behavior', async () => {
  const { elements, document, tabs, pages } = domHarness();
  const preference = { status: 'READY', mode: 'never', revision: 3,
    options: [{ value: 'never', label: '绝不' }, { value: 'on_error', label: '必要时' }, { value: 'free', label: '任意' }] };
  const issueUrl = 'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/38';
  const status = {
    observed_at: '2026-12-25T08:00:00.000Z',
    policy_consumption: { state: 'EXACT_READBACK_CONFIRMED', policy_revision: 3, mode: 'never',
      recipient_role: 'sub_controller', confirmed_at: '2026-12-25T07:59:00.000Z',
      source: 'dispatcher/policy-consumption' },
    run_summaries: { projects: [{ project: 'Multiagent_Loop', task_id: 'DOT-INFRA-A', run_id: 'RUN-A',
      phase: 'BUILD_SUBMITTED', latest_action: 'TRACE_ACTIVITY_OBSERVED', freshness: 'FRESH',
      observed_at: '2026-12-25T08:00:00.000Z', issue_ref: { url: issueUrl },
      expected_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
      actual_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
      agents: { dot: 'UNKNOWN', codex: 'UNKNOWN', worker: 'GENERATING' },
      expected_models: { plan: 'Opus', build: 'Sonnet' },
      actual_models: { plan: 'Opus', build: null },
      timing: { observed_span_ms: 60000, possible_activity_upper_ms: 60000,
        activity_window_ms: 60000, question_window_ms: 0, network_window_ms: 0, unclassified_ms: 0 } }] },
    dynamic_slots: { state: 'OBSERVED', count: 2, observed_at: '2026-12-25T08:00:00.000Z', slots: [
      { task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A', run_id: 'RUN-A', worker_id: 'W1',
        project: 'Multiagent_Loop', queue_bucket: 'RUNNING', binding_scope: 'TASK_SCOPED',
        route_source: 'TASK_SCOPED_BINDING', phase: 'BUILD_SUBMITTED',
        latest_action: 'TRACE_ACTIVITY_OBSERVED', source: 'state/worker-pool/leases/w1.json',
        source_at: '2026-12-25T07:59:30.000Z', freshness: 'FRESH', evidence_kind: 'LIVE_EVIDENCE',
        expected_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
        actual_models: { plan: 'Opus 5.6 High', build: 'Sonnet 5.6 Low' },
        issue_ref: { url: issueUrl } },
      { task_id: 'DOT-INFRA-B', task_token: 'TASK_TOKEN_B', run_id: 'RUN-B', worker_id: 'W2',
        project: 'Learning tool', queue_bucket: 'TERMINAL', phase: null, latest_action: null,
        source: 'dispatches/old.json', source_at: '2026-12-25T07:00:00.000Z',
        freshness: 'STALE', evidence_kind: 'SAVED_HISTORY', issue_ref: null }
    ] },
    queue: { state: 'OBSERVED', count: 1, observed_at: '2026-12-25T08:00:00.000Z', items: [
      { task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A', run_id: 'RUN-A', project: 'Multiagent_Loop',
        queue_bucket: 'WAITING', status: 'SUBMITTED', source_at: '2026-12-25T07:59:00.000Z',
        issue_ref: { url: issueUrl } }
    ] },
    recent_events: { state: 'OBSERVED', count: 2, observed_at: '2026-12-25T08:00:00.000Z', items: [
      { at: '2026-12-25T07:59:10.000Z', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A',
        run_id: 'RUN-A', phase: 'PlanReady', status: 'WAITING', source: 'event-log',
        event_type: 'TASK_WAITING', reference: 'event-1' },
      { at: '2026-12-25T07:59:40.000Z', task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A',
        run_id: 'RUN-A', phase: 'BuildComplete', status: 'ERROR', error_code: 'CONNECTION_FAILED',
        source: 'minute-trace', event_type: 'NETWORK_ERROR', sample_interval_ms: 60000,
        reference: 'trace-2' }
    ] },
    task_log: { state: 'OBSERVED', count: 1, observed_at: '2026-12-25T08:00:00.000Z', tasks: [
      { task_id: 'DOT-INFRA-A', task_token: 'TASK_TOKEN_A', run_id: 'RUN-A', freshness: 'FRESH',
        issue_ref: { url: issueUrl }, observed_at: '2026-12-25T07:59:40.000Z',
        flow: [{ stage: 'WAITING', status: 'SUBMITTED', at: '2026-12-25T07:59:00.000Z',
          source: 'queue', freshness: 'FRESH' }],
        events: [{ at: '2026-12-25T07:59:10.000Z', task_id: 'DOT-INFRA-A', phase: 'PlanReady',
          status: 'WAITING', source: 'event-log', reference: 'event-1' }],
        minute_summaries: [{ minute: '2026-12-25T07:59:00.000Z', activity_label: 'GENERATING',
          phase: 'BuildComplete', last_sample_at: '2026-12-25T07:59:40.000Z',
          sample_interval_ms: 60000, source: 'minute-trace', freshness: 'FRESH',
          evidence_kind: 'LIVE_EVIDENCE' }] }
    ] },
    system: { observed_at: '2026-12-25T08:00:00.000Z',
      network: { observed_at: '2026-12-25T08:00:00.000Z',
        proxy_configuration: { state: 'CONFIGURED', source: 'HTTPS_PROXY', reason: null },
        local_listener: { state: 'LISTENING', observed_at: '2026-12-25T07:59:00.000Z',
          source: 'bounded loopback TCP connect', reason: null },
        mihomo: { state: 'UNKNOWN', reason: 'NO_RECORD', source: 'UNKNOWN', observed_at: null },
        external_connectivity: { state: 'UNKNOWN', reason: 'NO_FRESH_PROXY_SPECIFIC_EGRESS_OBSERVATION' } },
      connectivity: { runner: { state: 'ENTRY_AVAILABLE', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'src/dispatch/controller-dispatch-task.js', reason: 'ENTRY_AVAILABILITY_DOES_NOT_PROVE_PROCESS_LIVENESS',
          current_execution: 'UNKNOWN', watchdog_health: { state: 'UNKNOWN', observed_at: null,
            source: 'health/watchdog.json', reason: 'NO_OBSERVATION' } },
        dispatcher: { state: 'ENTRY_AVAILABLE', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'src/dispatcher/dispatcher-cli.js', reason: 'ON_DEMAND_ENTRY_NOT_A_RESIDENT_SERVICE', mode: 'ON_DEMAND' },
        codex: { state: 'UNKNOWN', observed_at: null, source: 'UNKNOWN', reason: 'NO_FRESH_CODEX_CONNECTIVITY_EVIDENCE' },
        dot: { state: 'UNKNOWN', observed_at: null, source: 'UNKNOWN', reason: 'NO_FRESH_DOT_CONNECTIVITY_EVIDENCE' } },
      resources: { memory: { state: 'OBSERVED', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'node:os', reason: null, total_bytes: 16 * 1024 ** 3, available_bytes: 6 * 1024 ** 3 },
        cpu: { logical_count: { state: 'OBSERVED', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'node:os', reason: null, count: 4 },
          load_average_1m: { state: 'UNKNOWN', observed_at: '2026-12-25T08:00:00.000Z',
            source: 'node:os', reason: 'LOADAVG_NOT_AVAILABLE_ON_PLATFORM' } },
        uptime: { state: 'OBSERVED', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'node:os', reason: null, seconds: 3600 },
        data_volume: { state: 'UNKNOWN', observed_at: '2026-12-25T08:00:00.000Z',
          source: 'fs.statfsSync(DATA_ROOT)', reason: 'STATFS_UNAVAILABLE_ON_PLATFORM' } } }
  };
  const source = fs.readFileSync(path.join(DIR, 'cu-policy-panel.js'), 'utf8');
  vm.runInNewContext(source, { document, window: { cuPolicy: { read: async () => preference,
    status: async () => status, set: async () => ({ status: 'SAVED', preference: { ...preference, revision: 4 } }) } },
    Date, console });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(elements['run-summaries'].children.length, 1);
  assert.equal(elements['dynamic-slots'].children.length, 2);
  const slotsText = collectText(elements['dynamic-slots']);
  assert.match(slotsText, /BUILD_SUBMITTED/);
  assert.match(slotsText, /TRACE_ACTIVITY_OBSERVED/);
  assert.match(slotsText, /Opus 5\.6 High/);
  assert.match(slotsText, /Sonnet 5\.6 Low/);
  assert.match(slotsText, /state\/worker-pool\/leases\/w1\.json/);
  assert.match(slotsText, /FRESH/);
  assert.match(slotsText, /STALE/);
  assert.match(slotsText, /UNKNOWN/);
  assert.match(elements['dynamic-slot-count'].textContent, /显示 2 条/);
  const anchors = [];
  const walk = (node) => { if (node.href) anchors.push(node.href); node.children.forEach(walk); };
  for (const root of [...elements['dynamic-slots'].children, ...elements['run-summaries'].children,
    ...elements['queue-list'].children, ...elements['task-log-list'].children]) walk(root);
  assert.ok(anchors.length >= 4 && anchors.every((a) => a === issueUrl));
  assert.equal(elements['event-list'].children.length, 2);
  assert.equal(elements['global-event-list'].children.length, 2);
  assert.equal(elements['task-log-list'].children.length, 1);
  assert.match(collectText(elements['task-log-list']), /GENERATING/);
  assert.match(collectText(elements['system-view']), /Codex：UNKNOWN/);
  assert.match(collectText(elements['system-view']), /LOADAVG_NOT_AVAILABLE_ON_PLATFORM/);
  assert.equal(elements.policy.value, '0');
  assert.match(elements.status.textContent, /v3/);

  tabs[3].listeners.click();
  assert.match(tabs[3].className, /active/);
  assert.match(pages[3].className, /active/);
  assert.doesNotMatch(pages[0].className, /active/);

  elements['filter-phase'].value = 'BuildComplete';
  elements['filter-phase'].listeners.input();
  assert.equal(elements['global-event-list'].children.length, 1);
  assert.match(elements['global-event-count'].textContent, /显示 1 \/ 2 条/);
  assert.doesNotMatch(collectText(elements), /private prompt|original_body|final_body/);
});
