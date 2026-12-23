'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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
    statusReader: async () => ({ observed_at: '2026-12-23T10:00:00.000Z', dispatcher: { state: 'ENTRY_AVAILABLE' } }) });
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
  for (const id of ['refresh', 'proxy-status', 'dispatcher-status', 'runner-status', 'consumption-status'])
    assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\//);
});
