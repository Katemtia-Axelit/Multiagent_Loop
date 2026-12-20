'use strict';

/**
 * Training workspace integrity tests.
 *
 * The routine test suite uses a known-content repository fixture redirected
 * through the supported workspace override. The real training workspace is
 * checked only by the explicit cutover guard; no test here reads or writes it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const guard = require('../../tools/operations/training-tmp-guard.cjs');

const CODE_ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(CODE_ROOT, 'tools', 'operations', 'training-tmp-guard.cjs');
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'training-tmp-integrity');

function fixtureWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-training-integrity-'));
  const workspace = path.join(root, 'workspace');
  const tmp = path.join(workspace, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  fs.cpSync(FIXTURE, tmp, { recursive: true });
  const snapshot = path.join(root, 'before.json');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, workspace, tmp, snapshot };
}

function invoke(args, workspace) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: CODE_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, CONTROLLER_LOOP_WS_TRAINING: workspace }
  });
}

test('the training workspace remains registered', () => {
  const registry = require('../../src/core/workspace-registry.js');
  assert.ok(registry.workspacePath('training'));
});

test('the explicit guard snapshots and verifies a known isolated fixture', (t) => {
  const fixture = fixtureWorkspace(t);
  const saved = invoke(['snapshot', '--out', fixture.snapshot], fixture.workspace);
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /result=SNAPSHOT_WRITTEN files=2/);
  assert.doesNotMatch(saved.stdout, /baseline\.txt|baseline\.json/);
  const snapshot = JSON.parse(fs.readFileSync(fixture.snapshot, 'utf8'));
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'file_count', 'generated_at', 'root_fingerprint', 'schema_version', 'tree_sha256'
  ]);
  assert.doesNotMatch(JSON.stringify(snapshot), /baseline\.txt|baseline\.json/);

  const verified = invoke(['verify', '--before', fixture.snapshot], fixture.workspace);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /result=TRAINING_TMP_UNCHANGED/);
});

test('the explicit guard fails closed when the isolated tree changes', (t) => {
  const fixture = fixtureWorkspace(t);
  const saved = invoke(['snapshot', '--out', fixture.snapshot], fixture.workspace);
  assert.equal(saved.status, 0, saved.stderr);

  fs.writeFileSync(path.join(fixture.tmp, 'new-entry.txt'), 'synthetic change\n');
  const verified = invoke(['verify', '--before', fixture.snapshot], fixture.workspace);
  assert.equal(verified.status, 1, verified.stderr);
  assert.match(verified.stdout, /result=TRAINING_TMP_CHANGED/);
  assert.doesNotMatch(verified.stdout + verified.stderr, /new-entry\.txt/);
});

test('the explicit guard fails closed when the protected directory is absent', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-training-missing-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const result = invoke(['snapshot', '--out', path.join(workspace, 'baseline.json')], workspace);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /result=TRAINING_TMP_MISSING/);
  assert.equal(fs.existsSync(path.join(workspace, 'baseline.json')), false);
});

test('the explicit guard refuses to write snapshots inside the repository', (t) => {
  const fixture = fixtureWorkspace(t);
  const output = path.join(CODE_ROOT, 'tests', 'unit', `blocked-snapshot-${process.pid}.json`);
  assert.equal(fs.existsSync(output), false);
  const result = invoke(['snapshot', '--out', output], fixture.workspace);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /result=SNAPSHOT_MUST_BE_OUTSIDE_REPOSITORY/);
  assert.equal(fs.existsSync(output), false);
});

test('snapshot comparison rejects malformed input and root changes', () => {
  const valid = {
    schema_version: 1,
    root_fingerprint: 'a'.repeat(64),
    file_count: 1,
    tree_sha256: 'b'.repeat(64)
  };
  assert.deepEqual(guard.compareSnapshots({}, valid), {
    ok: false,
    code: 'SNAPSHOT_INVALID'
  });
  assert.deepEqual(guard.compareSnapshots(valid, {
    ...valid,
    root_fingerprint: 'c'.repeat(64)
  }), {
    ok: false,
    code: 'TRAINING_TMP_ROOT_CHANGED'
  });
});

test('historical frozen-manifest audit remains a distinct fail-closed check', (t) => {
  const fixture = fixtureWorkspace(t);
  const entries = guard.readTree(fixture.tmp);
  const manifest = {
    files: Object.fromEntries(entries.map((entry) => [entry.path, {
      bytes: entry.size,
      sha256: entry.sha256
    }]))
  };
  assert.equal(guard.historicalCheck(fixture.tmp, manifest).code, 'HISTORICAL_BASELINE_MATCH');

  const extraManifest = { files: { ...manifest.files, 'removed.txt': { bytes: 0, sha256: '0'.repeat(64) } } };
  const result = guard.historicalCheck(fixture.tmp, extraManifest);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'HISTORICAL_BASELINE_MISMATCH');
  assert.equal(result.removed_count, 1);
});
