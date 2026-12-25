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
const TITLE = 'Multiagent Loop · 本机控制面';

function withPresentation(preference) {
  return {
    ...preference,
    options: cuPolicy.MODE_OPTIONS
  };
}

function createController({ BrowserWindow, ipcMain, store = createStore(), statusReader = readControlStatus,
  dataRoot, codeRoot, openExternal = (url) => require('electron').shell.openExternal(url) }) {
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

  function open(options = {}) {
    const focus = options.focus !== false;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      if (focus) { window.show(); window.focus(); }
      else window.showInactive();
      return window;
    }
    window = new BrowserWindow({
      width: 820,
      height: 760,
      minWidth: 600,
      minHeight: 520,
      maxWidth: 1000,
      maxHeight: 960,
      resizable: true,
      title: TITLE,
      backgroundColor: '#101418',
      show: focus,
      webPreferences: {
        preload: path.join(__dirname, 'cu-policy-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false
      }
    });
    window.webContents.on?.('will-navigate', (event, url) => {
      event.preventDefault();
      if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+$/.test(url))
        Promise.resolve(openExternal(url)).catch(() => {});
    });
    window.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    const loaded = window.loadFile(path.join(__dirname, 'cu-policy-panel.html'));
    if (!focus) Promise.resolve(loaded).then(() => {
      if (window && !window.isDestroyed()) window.showInactive();
    }).catch(() => {});
    window.on('closed', () => { window = null; });
    return window;
  }

  return { open, getWindow: () => window };
}

module.exports = { READ_CHANNEL, SET_CHANNEL, STATUS_CHANNEL, TITLE, createController };
