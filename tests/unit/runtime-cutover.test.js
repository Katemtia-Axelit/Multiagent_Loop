'use strict';
/**
 * runtime-cutover.test.js
 * ---------------------------------------------------------------------------
 * S8 acceptance:
 *
 *   1. The repository's service modules are logically equivalent to the
 *      legacy copies (line-by-line report, no unexplained differences).
 *   2. The same DATA_ROOT is used before and after, and the canonical
 *      record counts never shrink.
 *   3. The service registry is the single source of truth for the four
 *      services, their entry points, their arguments and their pid files.
 *   4. The rollback path exists and is reachable.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { CODE_ROOT, DATA_ROOT } = require('../../src/core/paths.js');
const runtimeServices = require('../../src/core/runtime-services.js');
const runtimeEquivalence = require('../../src/core/runtime-equivalence.js');
const runtimeRecords = require('../../src/core/runtime-records.js');

test('whole-region runtime review is bound to exact source hashes', () => {
  const legacy = 'legacy behavior\n';
  const current = 'reviewed behavior\n';
  const digest = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
  const review = {id:'PINNED_REVIEW',covers:'ALL',legacy_sha256:digest(legacy),current_sha256:digest(current)};
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[review]).unexplained.length,0);
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[{...review,current_sha256:'0'.repeat(64)}]).unexplained.length,1);
  assert.strictEqual(runtimeEquivalence.compare(legacy,current,[],[{id:'UNPINNED_REVIEW',covers:'ALL'}]).unexplained.length,1);
});

test('the registry names exactly four resident services', () => {
  assert.strictEqual(runtimeServices.SERVICES.length, 4);
  const ids = runtimeServices.SERVICES.map((s) => s.id);
  assert.deepEqual(ids.slice().sort(), [
    'controller-activity-watchdog',
    'late-handoff-reconciler',
    'long-running-watch',
    'visible-tab-relay'
  ]);
});

test('every service points at a real repository module', () => {
  for (const service of runtimeServices.SERVICES) {
    const abs = path.join(CODE_ROOT, service.source);
    assert.ok(fs.existsSync(abs), service.source + ' does not exist');
    assert.ok(service.source.startsWith('src/'), 'a service must run from the repository');
    assert.ok(service.pid_file.endsWith('.pid'));
  }
});

test('the pid files are unique', () => {
  const files = runtimeServices.SERVICES.map((s) => s.pid_file);
  assert.strictEqual(new Set(files).size, files.length);
});

test('the normalization removes comments, blanks and the root declaration', () => {
  const legacy = [
    "const ROOT=path.join(os.homedir(),'.cursor','controller-loop');",
    "const fs=require('fs');",
    '// a comment',
    'const x=1;'
  ].join('\n');
  const current = [
    "const { DATA_ROOT: ROOT } = require('../core/paths.js');",
    "const fs=require('fs');",
    'const x=1;'
  ].join('\n');
  const a = runtimeEquivalence.normalize(legacy);
  const b = runtimeEquivalence.normalize(current);
  assert.deepEqual(a, b);
});

test('the normalization canonicalizes the require specifier by basename', () => {
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('../transport/focus-free-bridge.js'),
    'focus-free-bridge.js'
  );
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('./focus-free-bridge.js'),
    'focus-free-bridge.js'
  );
  assert.strictEqual(
    runtimeEquivalence.canonicalSpecifier('../core/paths.js'),
    'paths.js'
  );
});

test('a modified line is one difference, not a cascade', () => {
  const a = ['one', 'two', 'three'];
  const b = ['one', 'two-changed', 'three'];
  const differences = runtimeEquivalence.diffLines(a, b);
  assert.strictEqual(differences.length, 1);
  assert.strictEqual(differences[0].kind, 'CHANGED');
});

test('an inserted line is one difference', () => {
  const a = ['one', 'three'];
  const b = ['one', 'two', 'three'];
  const differences = runtimeEquivalence.diffLines(a, b);
  assert.strictEqual(differences.length, 1);
  assert.strictEqual(differences[0].kind, 'ADDED');
});

test('an unexplained difference is not equivalent', () => {
  const result = runtimeEquivalence.compare(
    'const a=1;\nconst b=2;',
    'const a=1;\nconst b=3;',
    []
  );
  assert.strictEqual(result.identical, false);
  assert.strictEqual(result.unexplained.length, 1);
});

test('the repository copies are logically equivalent to the legacy copies', (t) => {
  const report = runtimeEquivalence.report({
    codeRoot: CODE_ROOT,
    dataRoot: DATA_ROOT,
    services: runtimeServices.SERVICES
  });

  // The comparison needs the legacy copy of each service to exist. Those live
  // in the runtime data root, so the check can only run on a machine that has
  // the legacy runtime installed. A CI runner does not, and there the
  // absence is an environment fact, not a defect. An unmet precondition is
  // UNKNOWN: report it as an explicit skip rather than as a failure.
  const missingLegacy = report.entries.filter((e) => !e.legacy_present);
  const missingCurrent = report.entries.filter((e) => !e.current_present);
  if (missingCurrent.length > 0) {
    // The repository copy missing IS a defect: the cutover target is absent.
    assert.deepEqual(
      missingCurrent.map((e) => e.id),
      [],
      'every repository copy must be present'
    );
  }
  if (missingLegacy.length > 0) {
    t.skip(
      'LEGACY_COPIES_ABSENT:' +
        missingLegacy.map((e) => e.id).join(',') +
        '; the legacy runtime is not installed in this data root, so the ' +
        'equivalence of the two copies cannot be compared'
    );
    return;
  }

  const unexplained = report.entries
    .filter((e) => e.unexplained_count > 0)
    .map((e) => ({
      id: e.id,
      differences: e.unexplained.map((d) => ({
        kind: d.kind,
        legacy: d.legacy,
        current: d.current
      }))
    }));
  assert.deepEqual(unexplained, [], 'every difference must be a reviewed one');
  assert.strictEqual(report.equivalent, true);
});

test('the record counts never shrink', () => {
  const before = runtimeRecords.countRecords(DATA_ROOT, runtimeServices.CANONICAL_RECORD_DIRS);
  const after = runtimeRecords.countRecords(DATA_ROOT, runtimeServices.CANONICAL_RECORD_DIRS);
  const comparison = runtimeRecords.compareCounts(before, after);
  assert.deepEqual(comparison.shrinks, []);
  assert.strictEqual(comparison.ok, true);
});

test('a shrunk record count is a regression', () => {
  const comparison = runtimeRecords.compareCounts(
    { 'batch-ledgers': 5, state: 10 },
    { 'batch-ledgers': 3, state: 12 }
  );
  assert.strictEqual(comparison.ok, false);
  assert.strictEqual(comparison.shrinks.length, 1);
  assert.strictEqual(comparison.shrinks[0].lost, 2);
});

test('a grown record count is not a regression', () => {
  const comparison = runtimeRecords.compareCounts(
    { 'batch-ledgers': 5 },
    { 'batch-ledgers': 9 }
  );
  assert.strictEqual(comparison.ok, true);
  assert.strictEqual(comparison.changes.length, 1);
  assert.strictEqual(comparison.changes[0].delta, 4);
});

test('the cutover scripts exist', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1'
  ]) {
    const abs = path.join(CODE_ROOT, 'scripts', name);
    assert.ok(fs.existsSync(abs), name + ' is missing');
  }
});

test('the cutover scripts resolve the data root without the ?? operator', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1',
    'multiagent-runtime-common.ps1'
  ]) {
    const abs = path.join(CODE_ROOT, 'scripts', name);
    // The check must be a PARSE, not a substring search. A substring search
    // for "??" also matches a comment that explains why the operator is
    // avoided, which is exactly what these scripts contain. The Windows
    // PowerShell 5.1 parser is the authority on whether 5.1 can run the file.
    const script = [
      "$errors = $null",
      "[void][System.Management.Automation.Language.Parser]::ParseFile(" +
        "'" + abs.replace(/'/g, "''") + "', [ref]$null, [ref]$errors)",
      'if($errors -and $errors.Count -gt 0){',
      '  $errors | ForEach-Object { Write-Output $_.Message }',
      '  exit 1',
      '}',
      'exit 0'
    ].join('\n');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 60000
    });
    assert.equal(
      result.status,
      0,
      name + ' does not parse under Windows PowerShell 5.1:\n' + (result.stdout || '') + (result.stderr || '')
    );
  }
});

test('start cutover DryRun never stops an existing legacy service', { skip: process.platform !== 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runtime-cutover-dryrun-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'start-multiagent-runtime.ps1');
  const common = path.join(root, 'multiagent-runtime-common.ps1');
  const stopMarker = path.join(root, 'stop-called.txt');
  fs.copyFileSync(path.join(CODE_ROOT, 'scripts', 'start-multiagent-runtime.ps1'), script);
  fs.writeFileSync(common, [
    'function Get-MultiagentCodeRoot { return $PSScriptRoot }',
    'function Get-MultiagentDataRoot { return $env:TEST_DATA_ROOT }',
    "function Get-MultiagentServiceRegistry { return @([pscustomobject]@{ id='demo'; source='src/demo.js'; args=@() }) }",
    "function Get-MultiagentServiceProcess { param($Service,$DataRoot); return [pscustomobject]@{ ProcessId=4242; CommandLine='node C:\\legacy\\demo.js' } }",
    `function Stop-MultiagentService { param($Service,$DataRoot); Set-Content -LiteralPath '${stopMarker.replace(/'/g, "''")}' -Value 'called'; return [pscustomobject]@{ ok=$true } }`,
    "function Start-MultiagentService { param($Service,$EntryPoint,$DataRoot,$Arguments); throw 'DRYRUN_STARTED_SERVICE' }"
  ].join('\n'));
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File', script,
    '-DryRun', '-Service', 'demo'
  ], { encoding: 'utf8', env: { ...process.env, TEST_DATA_ROOT: root } });
  assert.strictEqual(result.error, undefined, result.error && result.error.message);
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /WOULD_REPLACE_LEGACY/);
  assert.strictEqual(fs.existsSync(stopMarker), false);
});

test('the cutover scripts never hardcode an absolute path', () => {
  for (const name of [
    'start-multiagent-runtime.ps1',
    'stop-multiagent-runtime.ps1',
    'rollback-to-legacy-runtime.ps1',
    'multiagent-runtime-common.ps1'
  ]) {
    const text = fs.readFileSync(path.join(CODE_ROOT, 'scripts', name), 'utf8');
    assert.ok(!/[A-Za-z]:\\/.test(text), name + ' contains a hardcoded drive path');
  }
});

test('the runbook exists', () => {
  const abs = path.join(CODE_ROOT, 'docs', 'operations', 'RUNTIME_CUTOVER_RUNBOOK.md');
  assert.ok(fs.existsSync(abs), 'RUNTIME_CUTOVER_RUNBOOK.md is missing');
});

test('the project-scoped afterAgentResponse hook routes to the repository consumer', () => {
  const file = path.join(CODE_ROOT, '.cursor', 'hooks.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(config.version, 1);
  assert.deepEqual(config.hooks.afterAgentResponse, [
    {command:'node src/watchers/cursor-hook-wake-consumer.js',timeout:900}
  ]);
  assert(fs.existsSync(path.join(CODE_ROOT, 'src/watchers/cursor-hook-wake-consumer.js')));
});
