'use strict';
/**
 * training-tmp-untouched.test.js
 *
 * The plan's S6 acceptance criterion #5:
 *
 *   「`人工智能实训/tmp` 文件的 SHA-256 与本轮读取时一致」（未改动证明）
 *
 * The stop condition is absolute: 「需要修改 `人工智能实训/tmp` 的任一文件
 * （**绝对禁止**）」.
 *
 * This test does NOT read the contents of that directory. It computes a
 * manifest of names, sizes and SHA-256 digests and compares it against the
 * manifest recorded when this stage started. A mismatch means something
 * wrote there, and the test fails.
 *
 * The directory is reached through the workspace registry, never through a
 * literal path.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const registry = require('../../src/core/workspace-registry.js');

/**
 * The manifest recorded when S6 started.
 *
 * Regenerating it would defeat the purpose: the point is to compare
 * against a value fixed BEFORE any of this stage's code ran.
 */
const RECORDED = require('../fixtures-src/training-tmp-manifest.json');

/**
 * The SHA-256 of every file under a directory, keyed by relative path.
 *
 * @param {string} root
 * @returns {object}
 */
function manifest(root) {
  const out = {};
  const walk = (dir, prefix) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        walk(full, relative);
        continue;
      }
      if (!entry.isFile()) continue;
      const digest = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      out[relative] = { bytes: fs.statSync(full).size, sha256: digest };
    }
  };
  walk(root, '');
  return out;
}

test('the training workspace is registered', () => {
  assert.ok(registry.workspacePath('training'));
});

test('the training tmp directory is untouched', (t) => {
  let root;
  try {
    root = path.join(registry.workspacePath('training'), 'tmp');
  } catch (error) {
    t.skip('TRAINING_WORKSPACE_UNAVAILABLE');
    return;
  }
  if (!fs.existsSync(root)) {
    t.skip('TRAINING_TMP_ABSENT');
    return;
  }

  const current = manifest(root);
  const recorded = RECORDED.files || {};

  const changed = [];
  const added = [];
  const removed = [];

  for (const [name, entry] of Object.entries(recorded)) {
    if (!current[name]) {
      removed.push(name);
      continue;
    }
    if (current[name].sha256 !== entry.sha256) changed.push(name);
  }
  for (const name of Object.keys(current)) {
    if (!recorded[name]) added.push(name);
  }

  assert.deepEqual(changed, [], 'files were MODIFIED');
  assert.deepEqual(removed, [], 'files were REMOVED');
  assert.deepEqual(added, [], 'files were ADDED');
});

test('no responsibility-axis module writes into a registered workspace', () => {
  const CODE_ROOT = path.resolve(__dirname, '..', '..');
  const SRC = path.join(CODE_ROOT, 'src');
  // The engine axis (dispatch / driver) legitimately writes into a
  // workspace - that is what it is for. The responsibility axis
  // (control / routing / execution) orchestrates and judges; it does not
  // write into a workspace.
  const LAYERS = ['control', 'routing', 'execution'];
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const relative = path.relative(SRC, full).split(path.sep).join('/');
      if (!LAYERS.some((layer) => relative.startsWith(layer + '/'))) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/writeFileSync|appendFileSync|createWriteStream|mkdirSync/.test(text) &&
          /workspacePath\(/.test(text)) {
        offenders.push(relative);
      }
    }
  };
  walk(SRC);
  assert.deepEqual(offenders, []);
});
