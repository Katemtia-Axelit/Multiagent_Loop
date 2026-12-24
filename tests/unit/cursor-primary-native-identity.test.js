'use strict';
/**
 * cursor-primary-native-identity.test.js
 *
 * Real Windows PowerShell 5.1 parser + synthetic observer validation for
 * native HWND <-> CDP targetId association. No live browser, profile or
 * outbound transport is touched; synthetic inventory/page fixtures live in
 * temp files under os.tmpdir().
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths');

const SCRIPT = path.join(CODE_ROOT, 'src', 'driver', 'cursor-primary-cdp-cutover.ps1');
const WORKSPACE = 'D:\\synthetic\\multiagent_loop';
const wsNorm = WORKSPACE.toLowerCase();

function runObserve(inventory, pages, extraArgs = [], stage = 'VerifyTarget') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-identity-'));
  const inv = path.join(dir, 'inventory.json');
  const cdp = path.join(dir, 'cdp.json');
  fs.writeFileSync(inv, JSON.stringify(inventory));
  fs.writeFileSync(cdp, JSON.stringify(pages));
  try {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-Stage', stage, '-Workspace', WORKSPACE, '-SyntheticInventoryFile', inv,
      '-SyntheticCdpPagesFile', cdp, ...extraArgs];
    const r = cp.spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: 30000, windowsHide: true });
    let report = null;
    try { report = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop()); } catch {}
    return { status: r.status, report, stderr: r.stderr || '' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const win = (handle, title, extra = {}) => ({
  handle, pid: 4242, title, class: 'Chrome_WidgetWin_1', rect: [0, 0, 100, 100],
  uia_exact_workspace_match: true, ...extra
});
const page = (targetId, title, extra = {}) => ({
  target_id: targetId, title, url: 'vscode-file://vscode-app/workspace', ...extra
});

test('Windows PowerShell 5.1 parses cutover script and PowerShell sources have no line prefixes',
  { skip: process.platform !== 'win32' }, () => {
  const script = [
    '$errors = $null',
    `[void][System.Management.Automation.Language.Parser]::ParseFile('${SCRIPT.replace(/'/g, "''")}', [ref]$null, [ref]$errors)`,
    'if($errors.Count){$errors|ForEach-Object{Write-Output $_.Message};exit 1}',
    'exit 0'
  ].join('\n');
  const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, 'PS 5.1 parse failed: ' + (r.stdout || r.stderr));
  const psFiles = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git' && e.name !== 'archive') walk(abs); }
      else if (e.name.toLowerCase().endsWith('.ps1')) psFiles.push(abs);
    }
  };
  walk(CODE_ROOT);
  assert.ok(psFiles.length > 0);
  for (const file of psFiles) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /^\s*\d+\|/m, 'line-number prefix in ' + file);
    assert.doesNotMatch(text, /^\s*\d+:/m, 'line-number prefix in ' + file);
  }
});

test('same-PID multiple windows and duplicate titles resolve only by observed exact evidence',
  { skip: process.platform !== 'win32' }, () => {
  const inventory = [
    win('11111', 'Cursor', { uia_exact_workspace_match: false }),
    win('22222', WORKSPACE + ' - Multiagent_Loop - Cursor'),
    win('33333', WORKSPACE + ' - Multiagent_Loop - Cursor')
  ];
  const pages = [page('PAGE_B', WORKSPACE + ' - Multiagent_Loop - Cursor')];
  const ambiguous = runObserve(inventory, pages);
  assert.equal(ambiguous.status, 6);
  assert.equal(ambiguous.report.code, 'TARGET_WORKSPACE_WINDOW_NOT_UNIQUE');

  const unique = runObserve([inventory[0], inventory[1]],
    [page('PAGE_OTHER', 'Other - Cursor'), pages[0]], [], 'ObserveTarget');
  assert.equal(unique.status, 0);
  assert.equal(unique.report.code, 'TARGET_IDENTITY_OBSERVED');
  assert.equal(unique.report.window_id, '22222');
  assert.equal(unique.report.cdp_page_id, 'PAGE_B');
  assert.equal(unique.report.observed_window_count, 2);
});

test('wrong workspace/page, unproven observation and expected-ID echo all fail closed',
  { skip: process.platform !== 'win32' }, () => {
  const goodWin = win('22222', WORKSPACE + ' - Multiagent_Loop - Cursor');
  const goodPage = page('PAGE_B', WORKSPACE + ' - Multiagent_Loop - Cursor');
  const wrongPage = runObserve([goodWin], [page('PAGE_X', 'D:\\other\\project - Cursor')]);
  assert.equal(wrongPage.status, 6);
  assert.equal(wrongPage.report.code, 'POOL_TARGET_OBSERVATION_UNPROVEN');

  const wrongWin = runObserve([win('22222', 'D:\\other\\project - Cursor')], [goodPage]);
  assert.equal(wrongWin.status, 6);
  assert.equal(wrongWin.report.code, 'POOL_TARGET_OBSERVATION_UNPROVEN');

  const noUia = runObserve([win('22222', WORKSPACE + ' - Multiagent_Loop - Cursor',
    { uia_exact_workspace_match: false })], [goodPage]);
  assert.equal(noUia.status, 6);
  assert.equal(noUia.report.code, 'POOL_TARGET_OBSERVATION_UNPROVEN');

  // Expected IDs are compared against observed identity, never echoed as truth.
  const expectedMismatch = runObserve([goodWin], [goodPage], ['-ExpectedWindowId', '99999']);
  assert.equal(expectedMismatch.status, 6);
  assert.equal(expectedMismatch.report.code, 'TARGET_WINDOW_ID_MISMATCH');
  const pageMismatch = runObserve([goodWin], [goodPage], ['-ExpectedCdpPageId', 'PAGE_OTHER']);
  assert.equal(pageMismatch.status, 6);
  assert.equal(pageMismatch.report.code, 'TARGET_PAGE_ID_MISMATCH');
  const exact = runObserve([goodWin], [goodPage],
    ['-ExpectedWindowId', '22222', '-ExpectedCdpPageId', 'PAGE_B']);
  assert.equal(exact.status, 0);
  assert.equal(exact.report.identity_evidence, 'EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION');
  assert.ok(!JSON.stringify(exact.report).toLowerCase().includes(wsNorm));
});
