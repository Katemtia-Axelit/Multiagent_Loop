'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const policy = require('../../src/core/cu-screen-policy.js');
const { createStore } = require('../../src/transport/cu-screen-policy-store.js');

function withRoot(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-cu-policy-'));
  try {
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('unset preference is fail-closed and a saved choice is versioned and readable', () => {
  withRoot((dataRoot) => {
    const store = createStore({ dataRoot, now: () => new Date('2026-12-22T15:00:00.000Z') });

    assert.deepEqual(store.read(), {
      schemaVersion: 1,
      status: 'UNSET',
      mode: null,
      effectiveMode: 'never',
      revision: 0,
      updatedAt: null,
      source: null
    });

    assert.deepEqual(store.set({ mode: 'on_error', expectedRevision: 0 }), {
      status: 'SAVED',
      preference: {
        schemaVersion: 1,
        status: 'READY',
        mode: 'on_error',
        effectiveMode: 'on_error',
        revision: 1,
        updatedAt: '2026-12-22T15:00:00.000Z',
        source: 'electron-control-window'
      }
    });
    assert.equal(store.read().mode, 'on_error');
    const next = store.set({ mode: 'free', expectedRevision: 1 });
    assert.equal(next.status, 'SAVED');
    assert.equal(next.preference.revision, 2);
    assert.equal(store.read().mode, 'free');
  });
});

test('stale writes and invalid records cannot overwrite the authoritative preference', () => {
  withRoot((dataRoot) => {
    const store = createStore({ dataRoot, now: () => new Date('2026-12-22T15:00:00.000Z') });
    store.set({ mode: 'free', expectedRevision: 0 });

    assert.equal(store.set({ mode: 'never', expectedRevision: 0 }).status, 'REVISION_CONFLICT');
    assert.equal(store.read().mode, 'free');

    const file = store.filePath;
    const malformed = '{not-json';
    fs.writeFileSync(file, malformed, 'utf8');
    assert.equal(store.read().status, 'INVALID');
    assert.equal(store.read().effectiveMode, 'never');
    assert.equal(store.set({ mode: 'free', expectedRevision: 1 }).status, 'INVALID_RECORD');
    assert.equal(fs.readFileSync(file, 'utf8'), malformed);
  });
});

test('only the three declared user intent values are accepted', () => {
  withRoot((dataRoot) => {
    const store = createStore({ dataRoot });
    assert.equal(store.set({ mode: 'auto', expectedRevision: 0 }).status, 'INVALID_REQUEST');
    assert.equal(store.set({ mode: 'never', expectedRevision: -1 }).status, 'INVALID_REQUEST');
    assert.equal(store.read().status, 'UNSET');
  });
});

test('a held writer lock rejects an update without changing the preference', () => {
  withRoot((dataRoot) => {
    const store = createStore({ dataRoot });
    store.set({ mode: 'never', expectedRevision: 0 });
    fs.writeFileSync(store.filePath + '.lock', '', 'utf8');
    assert.equal(store.set({ mode: 'free', expectedRevision: 1 }).status, 'WRITE_IN_PROGRESS');
    assert.equal(store.read().mode, 'never');
  });
});

test('policy text states the screen-use preference without granting platform permissions', () => {
  assert.match(policy.formatAgentInstruction({ mode: 'never', revision: 4 }), /do not take screen focus/i);
  assert.match(policy.formatAgentInstruction({ mode: 'on_error', revision: 5 }), /actual error or exception/i);
  assert.match(policy.formatAgentInstruction({ mode: 'free', revision: 6 }), /when the user does not need the screen/i);
  assert.match(policy.formatAgentInstruction({ mode: null, revision: 0 }), /fail-closed as never/i);
  assert.match(policy.formatAgentInstruction({ mode: 'free', revision: 6 }), /does not grant platform permissions/i);
});
