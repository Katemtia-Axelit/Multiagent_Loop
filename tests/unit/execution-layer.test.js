'use strict';
/**
 * execution-layer.test.js
 *
 * Covers the execution layer: the adapter contract, the fail-closed
 * availability rules, the worktree isolation and the read-only scope diff
 * gate.
 *
 * The acceptance criteria the plan names explicitly:
 *   - `cursor-cli` reports NOT_AUTHENTICATED
 *   - `cli-generic` reports UNVERIFIED_NO_EXPERIMENT CONSTANTLY
 *   - the worktree is built under DATA_ROOT, never inside the repository
 *   - `scope-diff-check` reports SCOPE_VIOLATION and exits non-zero
 *   - NO code path executes `git merge` or `git push`
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const adapterAvailability = require('../../src/execution/adapter-availability.js');
const cursorIdeCdp = require('../../src/execution/adapters/cursor-ide-cdp.js');
const cursorCli = require('../../src/execution/adapters/cursor-cli.js');
const cliGeneric = require('../../src/execution/adapters/cli-generic.js');
const uiaHeadless = require('../../src/execution/adapters/uia-headless.js');
const worktree = require('../../src/execution/worktree.js');
const scopeDiffCheck = require('../../src/execution/scope-diff-check.js');
const adapterRegistry = require('../../src/core/adapter-registry.js');

const CODE_ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(CODE_ROOT, 'src');

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'execution_test_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// --- adapters --------------------------------------------------------------

test('the cursor CLI adapter reports NOT_AUTHENTICATED', async () => {
  const result = await cursorCli.availability();
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'NOT_AUTHENTICATED');
});

test('the generic CLI adapter reports UNVERIFIED_NO_EXPERIMENT', async () => {
  const result = await cliGeneric.availability();
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'UNVERIFIED_NO_EXPERIMENT');
});

test('the generic CLI adapter reports the same thing every time', async () => {
  const a = await cliGeneric.availability();
  const b = await cliGeneric.availability();
  assert.equal(a.ready, b.ready);
  assert.equal(a.reason, b.reason);
});

test('the generic CLI adapter reason is a constant, not a computed value', () => {
  assert.equal(cliGeneric.REASON, 'UNVERIFIED_NO_EXPERIMENT');
});

test('the UIA adapter refuses a workspace that is not whitelisted', async () => {
  const result = await uiaHeadless.availability({ workspaceId: 'main' });
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'WORKSPACE_NOT_BOUND');
});

test('the UIA adapter refuses an unbound workspace', async () => {
  const result = await uiaHeadless.availability({});
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'WORKSPACE_NOT_BOUND');
});

test('the CDP adapter probes a closed port as closed', async () => {
  // Port 1 is never a CDP listener on this machine.
  const result = await cursorIdeCdp.probe({ port: 1 });
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'CDP_PORT_CLOSED');
});

test('the CDP adapter aligns default port and canonical dispatch receipt path', () => {
  assert.equal(cursorIdeCdp.DEFAULT_CDP_PORT, 41383);
  const res = cursorIdeCdp.submit({ identity: { task_token: 'ML_TEST_20261201_001' } });
  assert.equal(res.ok, true);
  assert.equal(res.receipt_ref, 'dispatches/ML_TEST_20261201_001.json');
});

test('every adapter declares submit and collect', () => {
  for (const adapter of adapterAvailability.ADAPTERS) {
    assert.equal(adapter.CAPABILITIES.submit, true, adapter.ADAPTER_ID + ' can submit');
    assert.equal(adapter.CAPABILITIES.collect, true, adapter.ADAPTER_ID + ' can collect');
  }
});

test('the adapter survey aggregates the availability', async () => {
  const result = await adapterAvailability.survey({ port: 1 });
  assert.equal(result.unavailable.length + result.degraded.length + result.available.length,
    adapterAvailability.ADAPTERS.length);
  assert.ok(result.byId['cli-generic']);
  assert.equal(result.byId['cli-generic'].reason, 'UNVERIFIED_NO_EXPERIMENT');
});

test('the survey never reports the generic CLI adapter as available', async () => {
  const result = await adapterAvailability.survey({ port: 1 });
  assert.equal(result.available.some((a) => a.id === 'cli-generic'), false);
});

test('an unknown adapter is reported as unknown', async () => {
  const result = await adapterAvailability.availabilityOf('nope');
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'ADAPTER_UNKNOWN');
});

// --- worktree --------------------------------------------------------------

test('the worktree lives under the data root, not the repository', () => {
  const root = path.join(os.tmpdir(), 'data_root');
  const target = worktree.worktreePath(root, 'TOKEN00000001');
  assert.ok(target.startsWith(root));
  assert.ok(target.includes(path.join('worktrees', 'TOKEN00000001')));
});

test('the worktree plan reports that it is outside the repository', () => {
  const plan = worktree.plan({
    dataRoot: path.join(os.tmpdir(), 'data_root'),
    repoRoot: CODE_ROOT,
    taskToken: 'TOKEN00000001'
  });
  assert.equal(plan.outside_repository, true);
});

test('the branch is named after the task token', () => {
  assert.equal(worktree.branchFor('TOKEN00000001'), 'task/TOKEN00000001');
});

test('a task token is sanitized before it becomes a path', () => {
  const target = worktree.worktreePath(path.join(os.tmpdir(), 'd'), 'tok/../evil');
  assert.ok(!target.includes('..'));
});

test('a worktree inside the repository is refused', (t) => {
  const root = makeRoot(t);
  // The data root IS the repo root here, so the worktree would land
  // inside the repository. The refusal happens before any git call.
  const result = worktree.create({
    dataRoot: root,
    repoRoot: root,
    taskToken: 'TOKEN00000001'
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'WORKTREE_MUST_BE_OUTSIDE_THE_REPOSITORY');
});

test('the changed-file read is read-only and reports a missing worktree', () => {
  const result = worktree.changedFiles({ worktreePath: path.join(os.tmpdir(), 'no_such_worktree') });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'WORKTREE_MISSING');
  assert.deepEqual(result.files, []);
});

// --- scope diff check ------------------------------------------------------

test('a diff inside the scope passes', () => {
  const verdict = scopeDiffCheck.check({
    scope: { kind: 'files', files: ['src/a.js'] },
    changedFiles: ['src/a.js'],
    repoRoot: CODE_ROOT
  });
  assert.equal(verdict.ok, true);
  assert.equal(scopeDiffCheck.exitCode(verdict), 0);
});

test('a diff outside the scope is a SCOPE_VIOLATION', () => {
  const verdict = scopeDiffCheck.check({
    scope: { kind: 'files', files: ['src/a.js'] },
    changedFiles: ['src/a.js', 'src/b.js'],
    repoRoot: CODE_ROOT
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.some((i) => i.code === 'SCOPE_VIOLATION' && i.file === 'src/b.js'));
});

test('a scope violation exits non-zero', () => {
  const verdict = scopeDiffCheck.check({
    scope: { kind: 'files', files: ['src/a.js'] },
    changedFiles: ['src/b.js'],
    repoRoot: CODE_ROOT
  });
  assert.notEqual(scopeDiffCheck.exitCode(verdict), 0);
});

test('an excessive change volume is flagged', () => {
  const verdict = scopeDiffCheck.check({
    scope: { kind: 'files', files: ['src/a.js'] },
    changedFiles: ['src/a.js', 'src/b.js', 'src/c.js'],
    repoRoot: CODE_ROOT
  });
  assert.ok(verdict.issues.some((i) => i.code === 'SCOPE_CHANGE_VOLUME_EXCEEDED'));
});

test('the report names the violation', () => {
  const verdict = scopeDiffCheck.check({
    scope: { kind: 'files', files: ['src/a.js'] },
    changedFiles: ['src/b.js'],
    repoRoot: CODE_ROOT
  });
  assert.match(scopeDiffCheck.report(verdict), /SCOPE_DIFF_FAILED/);
  assert.match(scopeDiffCheck.report(verdict), /src\/b\.js/);
});

// --- the merge path must not exist ----------------------------------------

test('no source file executes git merge or git push', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|cjs|ps1)$/.test(entry.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (/git\s+['"]?,?\s*merge/.test(text) || /['"]merge['"]/.test(text) && /git/.test(text)) {
        offenders.push(path.relative(CODE_ROOT, full).split(path.sep).join('/'));
      }
      if (/git\s+['"]?,?\s*push/.test(text) || /['"]push['"]/.test(text) && /git/.test(text)) {
        offenders.push(path.relative(CODE_ROOT, full).split(path.sep).join('/'));
      }
    }
  };
  walk(SRC);
  assert.deepEqual(offenders, []);
});

test('the merge gate does not exist', () => {
  assert.equal(fs.existsSync(path.join(SRC, 'execution', 'merge-gate.js')), false);
  assert.equal(fs.existsSync(path.join(SRC, 'execution', 'merge-gate.ps1')), false);
});

test('the execution CLI has no merge subcommand', () => {
  const cli = require('../../src/execution/execution-cli.js');
  const seen = [];
  cli.main(['merge'], { out: () => seen.push('out'), err: () => seen.push('err') });
  assert.ok(seen.includes('err'));
});
