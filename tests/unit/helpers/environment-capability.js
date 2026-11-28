'use strict';
/**
 * environment-capability.js
 * ---------------------------------------------------------------------------
 * Shared precondition probes for tests that need real machine resources
 * (a live isolated Cursor instance, a registered git worktree).
 *
 * A test whose precondition is absent must report an EXPLICIT SKIP with a
 * reason. It must never report a pass: an unmet precondition is UNKNOWN,
 * not success. See AGENTS.md §4 ("do not turn UNKNOWN into PASS").
 *
 * This file is not a test file; it is required by the tests that need it.
 */

const fs = require('node:fs');
const net = require('node:net');

/** Probe a TCP port for a loopback listener. */
function portListening(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

/**
 * Whether an isolated Cursor CDP target is reachable on `port`.
 * @returns {Promise<{ready:boolean, reason:string}>}
 */
async function isolatedCursorReady(port) {
  const listening = await portListening(port);
  if (!listening) {
    return {
      ready: false,
      reason:
        'ISOLATED_CURSOR_NOT_RUNNING:no loopback CDP listener on port ' +
        port +
        '; this test drives a real isolated Cursor instance'
    };
  }
  return { ready: true, reason: 'isolated Cursor CDP listener reachable' };
}

/**
 * Whether a directory exists and is a real directory.
 * @returns {{ready:boolean, reason:string}}
 */
function directoryExists(dir) {
  if (!dir) return { ready: false, reason: 'WORKTREE_PATH_UNKNOWN' };
  try {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory()) return { ready: false, reason: 'WORKTREE_NOT_A_DIRECTORY:' + dir };
    return { ready: true, reason: 'directory present: ' + dir };
  } catch (error) {
    return { ready: false, reason: 'WORKTREE_ABSENT:' + dir };
  }
}

/**
 * Whether the pinned Puppeteer build is available locally.
 *
 * The browser-driving tests need a specific, audited Puppeteer release in the
 * local npx cache. A CI runner does not have it, so these tests must report
 * an EXPLICIT SKIP there rather than a failure or, worse, a pass.
 *
 * @returns {{ready:boolean, reason:string}}
 */
function puppeteerReady() {
  const transport = require('../../../src/transport/focus-free-transport.js');
  try {
    transport.findPuppeteer();
    return { ready: true, reason: 'pinned Puppeteer build available' };
  } catch (error) {
    return {
      ready: false,
      reason:
        'PUPPETEER_NOT_AVAILABLE:' +
        (error && error.message ? error.message : String(error)) +
        '; this test drives a real browser via the pinned Puppeteer build'
    };
  }
}

/**
 * Whether a registered workspace directory is present on this machine.
 *
 * The workspace registry names real machine directories. A CI runner does
 * not have them, so binding checks that need the directory to exist must
 * report an EXPLICIT SKIP there.
 *
 * @param {string} dir
 * @returns {{ready:boolean, reason:string}}
 */
function workspaceDirectoryReady(dir) {
  if (!dir) return { ready: false, reason: 'WORKSPACE_PATH_UNKNOWN' };
  const present = directoryExists(dir);
  return present.ready ? present : { ready: false, reason: 'WORKSPACE_ABSENT:' + dir };
}

module.exports = {
  portListening,
  isolatedCursorReady,
  directoryExists,
  puppeteerReady,
  workspaceDirectoryReady
};
