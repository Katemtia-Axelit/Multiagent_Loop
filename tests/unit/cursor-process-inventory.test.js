'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const inventory = require('../../src/core/cursor-process-inventory.js');

test('Cursor process inventory reports only aggregate process-tree evidence', () => {
  const result = inventory.normalizeRows([
    { ProcessId: 10, ParentProcessId: 1, Name: 'Cursor.exe', CreationDate: '2026-12-22T00:00:00Z' },
    { ProcessId: 11, ParentProcessId: 10, Name: 'node.exe', CreationDate: '2026-12-22T00:00:01Z' },
    { ProcessId: 12, ParentProcessId: 11, Name: 'powershell.exe', CreationDate: '2026-12-22T00:00:02Z' },
    { ProcessId: 13, ParentProcessId: 1, Name: 'powershell.exe', CreationDate: '2026-12-22T00:00:03Z' }
  ], 1);
  assert.deepEqual(result, { status: 'COMPLETE', process_count: 1, root_count: 1,
    descendant_process_count: 2, known_hook_process_count: 1, relevant_process_count: 4 });
  assert.equal(inventory.isQuiescent(result), false);
  assert.equal(inventory.isQuiescent(inventory.normalizeRows([], 1)), false,
    'a detached known Hook or receiver process blocks cutover even with no Cursor.exe');
});

test('empty complete inventory proves only point-in-time process absence', () => {
  const result = inventory.normalizeRows([], 0);
  assert.deepEqual(result, { status: 'COMPLETE', process_count: 0, root_count: 0,
    descendant_process_count: 0, known_hook_process_count: 0, relevant_process_count: 0 });
  assert.equal(inventory.isQuiescent(result), true);
  assert.equal(inventory.isQuiescent({ status: 'COMPLETE', process_count: 0, root_count: 0 }), false);
});

test('malformed inventory or query failure stays incomplete', () => {
  assert.equal(inventory.inspect({ platform: 'win32', execFileSync: () => '[{"ProcessId":1}]' }).status, 'INCOMPLETE');
  assert.equal(inventory.inspect({ platform: 'win32', execFileSync: () => { const e = Error('no'); e.code = 'E_ACCESS'; throw e; } }).error_code, 'E_ACCESS');
});
