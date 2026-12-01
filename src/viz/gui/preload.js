'use strict';
/**
 * preload.js
 * ---------------------------------------------------------------------------
 * The Electron PRELOAD script of the M3 visualization front end (V3).
 *
 * This is the only bridge between the sandboxed renderer and the main
 * process. It exposes EXACTLY the read-only API declared in
 * `ipc-contract.js` and nothing else.
 *
 * WHY THE CONTRACT IS INJECTED RATHER THAN REQUIRED: the preload runs
 * in a SANDBOX. A sandboxed preload can only `require` `electron`
 * itself; it cannot load a sibling file. So the main process passes the
 * contract through `additionalArguments`, and this script builds the
 * bridge from that table. The table is still declared exactly once, in
 * `ipc-contract.js`.
 *
 * There is no `ipcRenderer.on` here: the renderer cannot receive an
 * unsolicited push, and it cannot send an arbitrary channel. Every
 * call goes through one named function, and each of those names is on
 * the whitelist.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §6 A-26.
 */

const { contextBridge, ipcRenderer } = require('electron');

/**
 * The injected contract.
 *
 * The main process puts it in `process.argv` as a JSON blob after a
 * marker, because the sandboxed preload cannot read a file.
 *
 * @returns {{channels:string[], exposed:string[], bindings:Array<{name:string, channel:string}>}}
 */
function injectedContract() {
  const marker = '--viz-ipc-contract=';
  const arg = process.argv.find((a) => a.startsWith(marker));
  if (!arg) return { channels: [], exposed: [], bindings: [] };
  try {
    return JSON.parse(arg.slice(marker.length));
  } catch {
    return { channels: [], exposed: [], bindings: [] };
  }
}

const contract = injectedContract();

/**
 * The exposed API, built from the injected bindings.
 *
 * A member whose name is not on the allowed list does not reach the
 * renderer at all - it is not merely hidden, it is absent.
 */
const exposed = {};
for (const binding of contract.bindings) {
  if (!contract.exposed.includes(binding.name)) continue;
  if (!contract.channels.includes(binding.channel)) continue;
  exposed[binding.name] = (payload) => ipcRenderer.invoke(binding.channel, payload);
}

contextBridge.exposeInMainWorld('viz', exposed);
