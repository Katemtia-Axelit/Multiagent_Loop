'use strict';
/**
 * main.js
 * ---------------------------------------------------------------------------
 * The Electron MAIN process of the M3 visualization front end (V3).
 *
 * WHAT THIS PROCESS DOES: it reads the read-only snapshot and hands it
 * to the renderer over a whitelisted IPC channel. That is all.
 *
 * WHAT THIS PROCESS DOES NOT DO:
 *
 *   - It never spawns a child process. `child_process` is not imported
 *     anywhere under `src/viz/gui/`. The A-16 assertion scans for it.
 *   - It never starts, restarts or probes a component. Opening the GUI
 *     must not change the system it observes.
 *   - It never writes to the runtime state. The only write in the whole
 *     GUI is the repair audit trail, which is the existing
 *     `DATA_ROOT/events/` trail and is written by `repair-audit.js`.
 *
 * The renderer is sandboxed: `contextIsolation: true`,
 * `nodeIntegration: false`, `sandbox: true`. It receives exactly the
 * API listed in `ipc-contract.js` and nothing else.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §4.1 (#11).
 */

const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const { DATA_ROOT, CODE_ROOT } = require('../../core/paths.js');
const guiSnapshot = require('../gui-snapshot.js');
const ipcContract = require('../ipc-contract.js');
const repairAudit = require('../repair-audit.js');
const authorizationUi = require('../authorization-ui.js');

/** The window title. */
const TITLE = 'Multiagent_Loop · 基础设施可视化';

/**
 * The contract, as it travels to the sandboxed preload.
 *
 * The preload runs in a sandbox and cannot `require` a sibling file, so
 * the contract travels through `additionalArguments` instead. It is
 * still declared exactly once, in `ipc-contract.js`.
 *
 * @returns {{channels:string[], exposed:string[], bindings:Array<object>}}
 */
function contractPayload() {
  return {
    channels: ipcContract.CHANNELS.slice(),
    exposed: ipcContract.EXPOSED_API.slice(),
    bindings: ipcContract.API_BINDINGS.map((b) => ({ name: b.name, channel: b.channel }))
  };
}

/**
 * Build the renderer window.
 *
 * The security baseline is asserted mechanically by
 * `tests/unit/viz-gui-security.test.js`:
 *
 *   contextIsolation === true
 *   nodeIntegration  === false
 *   sandbox          === true
 *
 * @returns {BrowserWindow}
 */
function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    title: TITLE,
    backgroundColor: '#101418',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      additionalArguments: ['--viz-ipc-contract=' + JSON.stringify(contractPayload())]
    }
  });

  window.loadFile(path.join(__dirname, 'renderer.html'));
  return window;
}

/**
 * Register the whitelisted IPC handlers.
 *
 * Every handler is a READ. The channel name is checked against the
 * whitelist before it is served, so an unknown channel is refused
 * rather than silently answered.
 *
 * @param {Electron.IpcMain} target
 */
function registerHandlers(target) {
  const handlers = {
    'snapshot:get': () => guiSnapshot.snapshot({ dataRoot: DATA_ROOT }),
    'component:list': () => guiSnapshot.componentView(DATA_ROOT),
    'flow:list': () => guiSnapshot.flowView(DATA_ROOT),
    'abstraction:read': () => guiSnapshot.abstractionView(DATA_ROOT),
    'diagnosis:list': () => guiSnapshot.diagnosisView(DATA_ROOT),
    'repair:evaluate': (payload) => {
      const p = payload || {};
      const decision = authorizationUi.evaluate({
        component: p.component,
        state: p.state,
        action: p.action,
        authorization: p.authorization || null
      });
      if (!decision.allowed) {
        // A refusal leaves a trace. A refusal that leaves no trace is
        // indistinguishable from a request that never happened.
        repairAudit.recordUnauthorized({
          dataRoot: DATA_ROOT,
          component: p.component,
          state: p.state,
          action: p.action,
          reason: decision.reason
        });
      }
      return decision;
    },
    'repair:request': (payload) => {
      const p = payload || {};
      return authorizationUi.request({
        component: p.component,
        state: p.state,
        action: p.action,
        requestedBy: p.requestedBy || 'gui-operator'
      });
    },
    'repair:history': () => guiSnapshot.diagnosisView(DATA_ROOT).history
  };

  for (const channel of ipcContract.CHANNELS) {
    if (!handlers[channel]) continue;
    target.handle(channel, (_event, payload) => handlers[channel](payload));
  }
}

app.whenReady().then(() => {
  registerHandlers(ipcMain);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

module.exports = { createWindow, registerHandlers, TITLE, CODE_ROOT };
