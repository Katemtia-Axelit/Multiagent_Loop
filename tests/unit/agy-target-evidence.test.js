'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStreamJsonLine, summarizeStreamAnomaly } = require('../../src/core/agy-cli-contract.js');
const workspace = 'D:/work/project';
function event(fields) {
  return parseStreamJsonLine(JSON.stringify({ event: 'step_update', step_update: {
    step_index: 3, step_type: 'tool', tool_name: 'read_file', state: 'ERROR',
    is_error: true, tool_info: { error: { code: 'PERMISSION_DENIED' } }, ...fields
  } }), { workspace, seq: 7 });
}
test('reported in-workspace target and structured denial survive the first-error summary', () => {
  const ev = event({ target_path: 'D:\\work\\project\\src\\app.js' });
  assert.equal(ev.target_path_rel, 'src/app.js');
  assert.equal(ev.target_path_evidence, 'WORKSPACE_RELATIVE');
  const summary = summarizeStreamAnomaly([ev], { step_updates: [ev] });
  assert.equal(summary.first_tool_error.target_path_rel, 'src/app.js');
  assert.equal(summary.first_tool_error.target_path_evidence, 'WORKSPACE_RELATIVE');
  assert.equal(summary.first_tool_error.error_code, 'PERMISSION_DENIED');
  assert.equal(summary.first_tool_error.error_classification, 'PERMISSION_DENIED');
});
test('generic provider errors and unreported paths do not become permission or path claims', () => {
  const ev = event({ tool_info: { error: { code: 'UNKNOWN' }, args: { Path: 'src/private.js' } } });
  assert.equal(ev.target_path_evidence, 'NOT_PROVIDED');
  assert.equal(ev.target_path_rel, null);
  assert.equal(ev.error_classification, 'UNKNOWN');
  assert.equal(ev.error_code, null);
});
test('missing, external, traversal, and secret targets remain distinguishable without disclosure', () => {
  for (const [fields, status] of [
    [{}, 'NOT_PROVIDED'],
    [{ path: 'D:/other/private.txt' }, 'EXTERNAL_REDACTED'],
    [{ path: '../private.txt' }, 'INVALID_REDACTED'],
    [{ path: 'D:/work/project/../private.txt' }, 'INVALID_REDACTED'],
    [{ path: 'src/' + 'x'.repeat(200) }, 'INVALID_REDACTED'],
    [{ path: 'src/ghp_' + 'a'.repeat(30) }, 'INVALID_REDACTED']
  ]) {
    const ev = event(fields);
    assert.equal(ev.target_path_evidence, status);
    assert.ok(ev.target_path_rel === null || ev.target_path_rel === '[EXTERNAL_PATH]');
    const summary = summarizeStreamAnomaly([ev], { step_updates: [ev] });
    assert.equal(summary.first_tool_error.target_path_rel, null);
    assert.equal(summary.first_tool_error.target_path_evidence, status);
  }
});
