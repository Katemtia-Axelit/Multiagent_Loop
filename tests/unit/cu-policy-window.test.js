'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

const { createController } = require('../../src/viz/gui/cu-policy-window.js');
const { readRecentControlEvents } = require('../../src/viz/gui/control-events.js');

function harness() {
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  const windows = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.webContents = { on: (name, fn) => { this.webContents[name] = fn; },
        setWindowOpenHandler: (fn) => { this.webContents.openHandler = fn; } };
      this.listeners = new Map();
      this.loadedFile = null;
      this.visible = false;
      this.destroyed = false;
      windows.push(this);
    }
    loadFile(file) { this.loadedFile = file; }
    on(name, fn) { this.listeners.set(name, fn); }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    show() { this.visible = true; }
    focus() { this.focused = true; }
    showInactive() { this.visible = true; this.focused = false; this.shownInactive = true; }
  }
  const preference = { status: 'UNSET', mode: null, effectiveMode: 'never', revision: 0 };
  const store = {
    read: () => preference,
    set: (request) => ({ status: 'SAVED', preference: { ...preference, status: 'READY', mode: request.mode, effectiveMode: request.mode, revision: 1 } })
  };
  return { handlers, ipcMain, windows, FakeWindow, store };
}

test('control window uses a separate sandbox preload and only its owner may call the narrow API', async () => {
  const h = harness();
  const controller = createController({ BrowserWindow: h.FakeWindow, ipcMain: h.ipcMain, store: h.store,
    statusReader: async () => ({ observed_at: '2026-12-23T10:00:00.000Z',
      dispatcher: { state: 'ENTRY_AVAILABLE' }, recent_events: { state: 'OBSERVED', count: 1, items: [] },
      runner: { runtime_services: [{ service_id: 'watchdog', loaded_source: 'UNKNOWN', process_state: 'UNKNOWN' }] } }) });
  const window = controller.open();

  assert.equal(window.options.webPreferences.contextIsolation, true);
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.match(window.options.webPreferences.preload, /cu-policy-preload\.js$/);
  assert.match(window.loadedFile, /cu-policy-panel\.html$/);
  assert.equal(controller.open(), window);
  assert.equal(h.windows.length, 1);

  assert.equal((await h.handlers.get('cu-policy:read')({ sender: window.webContents })).status, 'UNSET');
  const saved = await h.handlers.get('cu-policy:set')(
    { sender: window.webContents }, { mode: 'free', expectedRevision: 0 }
  );
  assert.equal(saved.preference.options[2].value, 'free');
  const status = await h.handlers.get('cu-policy:status')({ sender: window.webContents });
  assert.equal(status.dispatcher.state, 'ENTRY_AVAILABLE');
  assert.equal(status.recent_events.state, 'OBSERVED');
  assert.equal(status.runner.runtime_services[0].process_state, 'UNKNOWN');
  assert.throws(
    () => h.handlers.get('cu-policy:set')({ sender: {} }, { mode: 'free', expectedRevision: 0 }),
    /UNTRUSTED_SENDER/
  );
  await assert.rejects(h.handlers.get('cu-policy:status')({ sender: {} }), /UNTRUSTED_SENDER/);
});

test('control panel can open independently without taking screen focus', async () => {
  const h = harness();
  const controller = createController({ BrowserWindow: h.FakeWindow, ipcMain: h.ipcMain, store: h.store });
  const window = controller.open({ focus: false });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(window.options.show, false);
  assert.equal(window.visible, true);
  assert.equal(window.shownInactive, true);
  assert.equal(window.focused, false);
});

test('issue links open externally without navigating the privileged control window', () => {
  const h = harness(), opened = [];
  const window = createController({ BrowserWindow: h.FakeWindow, ipcMain: h.ipcMain,
    store: h.store, openExternal: (url) => opened.push(url) }).open({ focus: false });
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  window.webContents['will-navigate'](event, 'https://github.com/example/repo/issues/38');
  window.webContents['will-navigate'](event, 'https://example.org/');
  assert.equal(prevented, 2);
  assert.deepEqual(opened, ['https://github.com/example/repo/issues/38']);
  assert.deepEqual(window.webContents.openHandler(), { action: 'deny' });
});

test('panel presents the four pages, three-position slider and source-backed controls', () => {
  const file = path.join(__dirname, '..', '..', 'src', 'viz', 'gui', 'cu-policy-panel.html');
  const html = fs.readFileSync(file, 'utf8');
  assert.match(html, /type="range"/);
  assert.match(html, /min="0"/);
  assert.match(html, /max="2"/);
  assert.match(html, /绝不/);
  assert.match(html, /必要时/);
  assert.match(html, /任意/);
  assert.match(html, /id="status"/);
  for (const page of ['overview', 'task-log', 'settings', 'system'])
    assert.match(html, new RegExp('data-page="' + page + '"'));
  for (const id of ['refresh', 'consumption-status', 'observed-at', 'run-summaries', 'queue-list', 'queue-count',
    'event-count', 'event-list', 'task-log-list', 'global-event-list', 'system-view',
    'filter-task', 'filter-phase', 'filter-status', 'filter-source',
    'filter-time-from', 'filter-time-to', 'filter-run'])
    assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\//);
  const renderer = fs.readFileSync(path.join(path.dirname(file), 'cu-policy-panel.js'), 'utf8');
  assert.match(renderer, /renderEvents/);
  assert.match(renderer, /appendEvent/);
  assert.match(renderer, /targetList\.appendChild/);
  assert.doesNotMatch(renderer, /\.innerHTML\s*=/);
});

test('panel filters structured timeline metadata by phase without rendering private bodies', async () => {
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
  const ids = ['policy', 'status', 'refresh', 'consumption-status', 'observed-at', 'run-summaries',
    'queue-list', 'queue-count', 'event-count', 'event-list', 'task-log-list', 'task-count',
    'global-event-count', 'global-event-list', 'system-view', 'system-observed', 'open-task-log',
    'filter-task', 'filter-phase', 'filter-status', 'filter-source', 'filter-time-from',
    'filter-time-to', 'filter-run'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.policy.value = '0';
  const tabs = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element();
    node.attrs['data-page'] = page;
    return node;
  });
  const pages = ['overview', 'task-log', 'settings', 'system'].map((page) => {
    const node = new Element();
    node.attrs['data-page'] = page;
    return node;
  });
  const document = {
    getElementById: (id) => elements[id],
    createElement: () => new Element(),
    querySelectorAll: (selector) => selector === '.page-tab' ? tabs : pages
  };
  const preference = { status: 'UNSET', mode: null,
    options: [{ value: 'never', label: '绝不' }, { value: 'on_error', label: '必要时' }, { value: 'free', label: '任意' }] };
  const status = { observed_at: '2026-12-23T10:05:00.000Z', proxy: {}, dispatcher: {}, runner: {},
    run_summaries: { projects: [{ project: 'Learning tool', task_id: 'DOT-LEARN-TEST',
      phase: 'BUILD_SUBMITTED', latest_action: 'TRACE_ACTIVITY_OBSERVED', freshness: 'STALE',
      agents: { dot: 'UNKNOWN', codex: 'UNKNOWN', worker: 'UNKNOWN' },
      expected_models: { plan: 'Plan Model', build: 'Build Model' }, actual_models: { plan: null, build: null },
      timing: { observed_span_ms: 60000, possible_activity_upper_ms: 60000, activity_window_ms: 0,
        question_window_ms: 0, network_window_ms: 0, unclassified_ms: 60000 } }] },
    recent_events: { state: 'OBSERVED', count: 2, observed_at: '2026-12-23T10:04:00.000Z', items: [
      { at: '2026-12-23T10:02:00.000Z', task_id: 'TASK-A', phase: 'PlanReady', status: 'WAITING',
        error_code: null, source: 'event-log', event_type: 'TASK_WAITING', reference: 'event-1' },
      { at: '2026-12-23T10:04:00.000Z', task_id: 'TASK-A', phase: 'BuildComplete', status: 'ERROR',
        error_code: 'CONNECTION_FAILED', source: 'minute-trace', event_type: 'NETWORK_ERROR',
        sample_interval_ms: 60000, reference: 'trace-2' }
    ] },
    system: { observed_at: '2026-12-23T10:05:00.000Z' } };
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'viz', 'gui', 'cu-policy-panel.js'), 'utf8');
  vm.runInNewContext(source, { document, window: { cuPolicy: { read: async () => preference,
    status: async () => status, set: async () => ({ status: 'INVALID_RECORD' }) } }, Date, console });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements['global-event-list'].children.length, 2);
  assert.equal(elements['run-summaries'].children.length, 1);
  assert.match(elements['run-summaries'].children[0].children.map((c) => c.textContent).join(' '), /DOT-LEARN-TEST/);
  elements['filter-phase'].value = 'BuildComplete';
  elements['filter-phase'].listeners.input();
  assert.equal(elements['global-event-list'].children.length, 1);
  assert.match(elements['event-list'].children[0].children[1].textContent, /CONNECTION_FAILED/);
  assert.match(elements['event-count'].textContent, /显示 1 \/ 2 条/);
  assert.doesNotMatch(JSON.stringify(elements), /original_body|final_body|question text|prompt text/);
});

test('control event projection exposes runner wake failure metadata without system body', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-control-events-'));
  try {
    const dir = path.join(root, 'dispatcher', 'messages');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'wake.json'), JSON.stringify({
      kind: 'system_event', source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      task_id: 'DOT-LEARN-117-AR03-CORRECTIVE-TAGS-20261224-0442',
      message_id: 'wake-message-id', created_at: '2026-12-23T22:00:00.000Z',
      original_body: JSON.stringify({ event_type: 'runner-wake-failure',
        task_id: 'DOT-LEARN-117-AR03-CORRECTIVE-TAGS-20261224-0442', phase: 'PlanReady',
        receiver_status: 'COMPOSER_NOT_EMPTY', conversation_id: '89b34083-1061-4460-8515-0a170c76d308',
        generation_id: '72f55eb9-8d7c-4d59-b4d2-614062ad26e0', claim_id: 'claim-id',
        receiver_stage: 'post_idle_composer_pattern_verified',
        composer_diagnostics: { composer_count: 1, composer_value_state: 'NONEMPTY', composer_value_length: 37,
          user_text: 'must never render' } }),
      final_body: 'private and unnecessary rendered system content'
    }));
    fs.writeFileSync(path.join(dir, 'terminal.json'), JSON.stringify({
      kind: 'system_event', source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
      task_id: 'DOT-LEARN-117-AR03-CORRECTIVE-TAGS-20261224-0442',
      message_id: 'terminal-message-id', created_at: '2026-12-23T22:01:00.000Z',
      original_body: JSON.stringify({ event_type: 'runner-phase-terminal',
        task_id: 'DOT-LEARN-117-AR03-CORRECTIVE-TAGS-20261224-0442', phase: 'BuildComplete',
        receiver_status: 'WAKE_CONFIRMED', conversation_id: '89b34083-1061-4460-8515-0a170c76d308',
        generation_id: '72f55eb9-8d7c-4d59-b4d2-614062ad26e0', claim_id: 'a'.repeat(64),
        review_turn_id: null, review_turn_source: 'NATIVE_TARGET_READ_REQUIRED' })
    }));
    const snapshot = readRecentControlEvents({ dataRoot: root });
    const item = snapshot.items.find(x => x.source === 'runner-wake-failure');
    assert.equal(item.source, 'runner-wake-failure');
    assert.equal(item.event_type, 'RUNNER_WAKE_FAILURE');
    assert.equal(item.status, 'COMPOSER_NOT_EMPTY');
    assert.equal(item.phase, 'PlanReady');
    assert.equal(item.conversation_id, '89b34083-1061-4460-8515-0a170c76d308');
    assert.equal(item.generation_id, '72f55eb9-8d7c-4d59-b4d2-614062ad26e0');
    assert.equal(item.receiver_stage, 'post_idle_composer_pattern_verified');
    assert.equal(item.composer_diagnostics.composer_value_length, 37);
    assert.equal(Object.hasOwn(item.composer_diagnostics, 'user_text'), false);
    const terminal = snapshot.items.find(x => x.source === 'runner-phase-terminal');
    assert.equal(terminal.event_type, 'RUNNER_PHASE_TERMINAL');
    assert.equal(terminal.status, 'WAKE_CONFIRMED');
    assert.equal(terminal.error_code, null);
    assert.equal(terminal.conversation_id, '89b34083-1061-4460-8515-0a170c76d308');
    assert.equal(JSON.stringify(snapshot).includes('private and unnecessary'), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
