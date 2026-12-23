'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createController } = require('../../src/viz/gui/cu-policy-window.js');

function harness() {
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  const windows = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.webContents = {};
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

test('panel presents the three-position slider and source-backed status rows', () => {
  const file = path.join(__dirname, '..', '..', 'src', 'viz', 'gui', 'cu-policy-panel.html');
  const html = fs.readFileSync(file, 'utf8');
  assert.match(html, /type="range"/);
  assert.match(html, /min="0"/);
  assert.match(html, /max="2"/);
  assert.match(html, /绝不/);
  assert.match(html, /必要时/);
  assert.match(html, /任意/);
  assert.match(html, /id="status"/);
  for (const id of ['refresh', 'proxy-status', 'dispatcher-status', 'runner-status', 'runtime-services',
    'consumption-status', 'event-count', 'event-list', 'filter-task', 'filter-phase', 'filter-status', 'filter-source',
    'filter-time-from', 'filter-time-to'])
    assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\//);
  const renderer = fs.readFileSync(path.join(path.dirname(file), 'cu-policy-panel.js'), 'utf8');
  assert.match(renderer, /renderEvents/);
  assert.match(renderer, /eventList\.appendChild/);
  assert.doesNotMatch(renderer, /\.innerHTML\s*=/);
});

test('panel filters structured timeline metadata by phase without rendering private bodies', async () => {
  class Element {
    constructor() { this.children = []; this.listeners = {}; this.dataset = {}; this.value = ''; this.textContent = ''; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute() {}
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
  }
  const ids = ['policy', 'status', 'refresh', 'proxy-status', 'dispatcher-status', 'runner-status',
    'consumption-status', 'observed-at', 'runtime-services', 'event-count', 'event-list', 'filter-task',
    'filter-phase', 'filter-status', 'filter-source', 'filter-time-from', 'filter-time-to'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.policy.value = '0';
  const document = { getElementById: (id) => elements[id], createElement: () => new Element() };
  const preference = { status: 'UNSET', mode: null,
    options: [{ value: 'never', label: '绝不' }, { value: 'on_error', label: '必要时' }, { value: 'free', label: '任意' }] };
  const status = { observed_at: '2026-12-23T10:05:00.000Z', proxy: {}, dispatcher: {}, runner: { runtime_services: [] },
    recent_events: { state: 'OBSERVED', count: 2, observed_at: '2026-12-23T10:04:00.000Z', items: [
      { at: '2026-12-23T10:02:00.000Z', task_id: 'TASK-A', phase: 'PlanReady', status: 'WAITING',
        error_code: null, source: 'event-log', event_type: 'TASK_WAITING', reference: 'event-1' },
      { at: '2026-12-23T10:04:00.000Z', task_id: 'TASK-A', phase: 'BuildComplete', status: 'ERROR',
        error_code: 'CONNECTION_FAILED', source: 'minute-trace', event_type: 'NETWORK_ERROR',
        sample_interval_ms: 60000, reference: 'trace-2' }
    ] } };
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'viz', 'gui', 'cu-policy-panel.js'), 'utf8');
  vm.runInNewContext(source, { document, window: { cuPolicy: { read: async () => preference,
    status: async () => status, set: async () => ({ status: 'INVALID_RECORD' }) } }, Date, console });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements['event-list'].children.length, 2);
  elements['filter-phase'].value = 'BuildComplete';
  elements['filter-phase'].listeners.input();
  assert.equal(elements['event-list'].children.length, 1);
  assert.match(elements['event-list'].children[0].children[1].textContent, /CONNECTION_FAILED/);
  assert.match(elements['event-count'].textContent, /显示 1 \/ 2 条/);
  assert.doesNotMatch(JSON.stringify(elements), /original_body|final_body|question text|prompt text/);
});
