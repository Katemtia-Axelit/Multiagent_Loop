'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const {
  canonicalBatchFiles, rowToken, findCanonicalMembership, withLedgerMutationLock
} = require('../../src/core/batch-token-ownership.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cig-token-ownership-'));
const batchDir = path.join(root, 'batch-ledgers');
fs.mkdirSync(batchDir, { recursive: true });
const put = (name, value) => fs.writeFileSync(path.join(batchDir, name), JSON.stringify(value, null, 2) + '\n');
const batch = (id, tasks, status = 'OPEN') => ({ schema_version: 1, batch_id: id, status, tasks });

try {
  const legacy = 'CIG_TEST_LEGACY_TOKEN_20261119';
  const current = 'CIG_TEST_CURRENT_TOKEN_20261119';
  put('CIG_TEST_BATCH_ALPHA_20261119.json', batch('CIG_TEST_BATCH_ALPHA_20261119', [
    { token: legacy, task_id: 'CIG-LEGACY-TASK' }
  ], 'CLOSED'));
  put('CIG_TEST_BATCH_BETA_20261119.json', batch('CIG_TEST_BATCH_BETA_20261119', [
    { task_token: current, task_id: 'CIG-CURRENT-TASK' }
  ]));
  put('CIG_TEST_BATCH_ALPHA_20261119.backup.json', batch('CIG_TEST_BATCH_ALPHA_20261119', [
    { task_token: 'CIG_BACKUP_ONLY_TOKEN_20261119' }
  ]));
  fs.writeFileSync(path.join(batchDir, 'CIG_TEST_BATCH_GAMMA_20261119.json.tmp'), '{}');
  assert.equal(canonicalBatchFiles(root).length, 2, 'only exact canonical filename is live membership');
  assert.equal(rowToken({ token: legacy }), legacy, 'legacy token alias is recognized');
  assert.equal(rowToken({ task_token: current, token: current }), current, 'equal aliases are accepted');
  assert.throws(() => rowToken({ task_token: current, token: legacy }), /TASK_TOKEN_IDENTITY_CONFLICT/);
  assert.equal(findCanonicalMembership(root, legacy).length, 1, 'closed legacy membership still reserves token');
  assert.equal(findCanonicalMembership(root, current)[0].batch_id, 'CIG_TEST_BATCH_BETA_20261119');
  assert.equal(findCanonicalMembership(root, 'CIG_BACKUP_ONLY_TOKEN_20261119').length, 0,
    'backup copy is not canonical membership');

  put('CIG_TEST_BATCH_GAMMA_20261119.json', batch('CIG_TEST_BATCH_GAMMA_20261119', [
    { task_token: legacy, task_id: 'CIG-DUPLICATE-TASK' }
  ]));
  assert.equal(findCanonicalMembership(root, legacy).length, 2,
    'duplicate membership is surfaced across open and closed ledgers');

  const lockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cig-lock-'));
  try {
    const result = withLedgerMutationLock(lockRoot, { operation: 'PARENT_TEST' }, () => {
      const script = [
        "const {withLedgerMutationLock}=require('../../src/core/batch-token-ownership.js');",
        "try { withLedgerMutationLock(process.argv[1],{operation:'CHILD'},()=>{}); process.exit(3); }",
        "catch(e) { if(e.code==='BATCH_LEDGER_LOCK_BUSY'||e.message==='BATCH_LEDGER_LOCK_BUSY') process.exit(0); console.error(e.stack); process.exit(2); }"
      ].join('\n');
      const child = cp.spawnSync(process.execPath, ['-e', script, lockRoot], {
        cwd: __dirname, encoding: 'utf8', timeout: 5000
      });
      assert.equal(child.status, 0, 'concurrent contender fails closed without waiting: status=' + child.status + ' stdout=' + child.stdout + ' stderr=' + child.stderr);
      return 'LOCK_EXCLUSION_PASS';
    });
    assert.equal(result, 'LOCK_EXCLUSION_PASS');
    assert.equal(fs.existsSync(path.join(lockRoot, 'batch-ledgers', '.controller-lifecycle.lock')), false,
      'owner releases only its own lock');
    const staleDir = path.join(lockRoot, 'batch-ledgers');
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, '.controller-lifecycle.lock'), '{not-json');
    assert.throws(() => withLedgerMutationLock(lockRoot, { operation: 'AFTER_CRASH' }, () => {}),
      /BATCH_LEDGER_LOCK_BUSY/, 'ambiguous stale lock is never age-deleted');
    assert.equal(fs.existsSync(path.join(staleDir, '.controller-lifecycle.lock')), true,
      'stale lock evidence is preserved');
  } finally {
    fs.rmSync(lockRoot, { recursive: true, force: true });
  }
  console.log(JSON.stringify({
    ok: true,
    tests: [
      'canonical filename filtering excludes backups and staging files',
      'legacy token alias and conflicting dual-token identity handling',
      'global membership includes CLOSED history and detects duplicates',
      'exclusive lifecycle lock fails closed under contention',
      'stale or unreadable lock is preserved for manual review'
    ],
    synthetic_only: true
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
