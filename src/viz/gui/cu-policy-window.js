'use strict';

/**
 * Isolated local control window for the user's screen-focus preference.
 * The existing visualization window retains its A-26 read-only contract.
 */

const path = require('node:path');
const cuPolicy = require('../../core/cu-screen-policy.js');
const { createStore } = require('../../transport/cu-screen-policy-store.js');
const { readControlStatus } = require('./control-status.js');

const READ_CHANNEL = 'cu-policy:read';
const SET_CHANNEL = 'cu-policy:set';
const STATUS_CHANNEL = 'cu-policy:status';
const TITLE = 'Multiagent Loop · CU 屏幕使用策略';

function withPresentation(preference) {
  return {
    ...preference,
    options: cuPolicy.MODE_OPTIONS
  };
}

function createController({ BrowserWindow, ipcMain, store = createStore(), statusReader = readControlStatus,
  dataRoot, codeRoot }) {
  if (!BrowserWindow || !ipcMain || !store) throw new TypeError('CONTROL_WINDOW_DEPENDENCY_REQUIRED');
  let window = null;

  function isTrusted(sender) {
    return Boolean(window && !window.isDestroyed() && sender === window.webContents);
  }

  ipcMain.handle(READ_CHANNEL, (event) => {
    if (!isTrusted(event.sender)) throw new Error('UNTRUSTED_SENDER');
    return withPresentation(store.read());
  });
  ipcMain.handle(SET_CHANNEL, (event, request) => {
    if (!isTrusted(event.sender)) throw new Error('UNTRUSTED_SENDER');
    const result = store.set(request);
    return result.preference
      ? { ...result, preference: withPresentation(result.preference) }
      : result;
  });
  ipcMain.handle(STATUS_CHANNEL, async (event) => {
    if (!isTrusted(event.sender)) throw new Error('UNTRUSTED_SENDER');
    return statusReader({ dataRoot, codeRoot });
  });

  function open() {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return window;
    }
    window = new BrowserWindow({
      width: 620,
      height: 460,
      minWidth: 560,
      minHeight: 400,
      maxWidth: 760,
      maxHeight: 600,
      resizable: true,
      title: TITLE,
      backgroundColor: '#101418',
      webPreferences: {
        preload: path.join(__dirname, 'cu-policy-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    });
    window.loadFile(path.join(__dirname, 'cu-policy-panel.html'));
    window.on('closed', () => { window = null; });
    return window;
  }

  return { open, getWindow: () => window };
}

module.exports = { READ_CHANNEL, SET_CHANNEL, STATUS_CHANNEL, TITLE, createController };
