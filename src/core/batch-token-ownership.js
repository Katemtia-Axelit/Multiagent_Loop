'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const BATCH_ID = /^[A-Z0-9_]{10,110}$/;

function canonicalBatchFiles(root) {
  const dir = path.join(root, 'batch-ledgers');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json')).sort()) {
    const file = path.join(dir, name);
    let ledger;
    try {
      ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      const stem = name.slice(0, -5);
      if (BATCH_ID.test(stem)) {
        const wrapped = new Error('CANONICAL_BATCH_LEDGER_UNREADABLE:' + name);
        wrapped.cause = error;
        throw wrapped;
      }
      continue;
    }
    if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger) ||
        typeof ledger.batch_id !== 'string' || !BATCH_ID.test(ledger.batch_id)) continue;
    if (name.toLowerCase() !== (ledger.batch_id + '.json').toLowerCase()) continue;
    if (!Array.isArray(ledger.tasks)) {
      throw new Error('CANONICAL_BATCH_TASKS_INVALID:' + ledger.batch_id);
    }
    out.push({ path: file, batch_id: ledger.batch_id, ledger });
  }
  return out;
}

function rowToken(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const hasCurrent = Object.prototype.hasOwnProperty.call(row, 'task_token');
  const hasLegacy = Object.prototype.hasOwnProperty.call(row, 'token');
  if (hasCurrent && (typeof row.task_token !== 'string' || !row.task_token.trim())) {
    throw new Error('TASK_TOKEN_IDENTITY_INVALID');
  }
  if (hasLegacy && (typeof row.token !== 'string' || !row.token.trim())) {
    throw new Error('LEGACY_TOKEN_IDENTITY_INVALID');
  }
  if (hasCurrent && hasLegacy && row.task_token !== row.token) {
    throw new Error('TASK_TOKEN_IDENTITY_CONFLICT');
  }
  return hasCurrent ? row.task_token : (hasLegacy ? row.token : null);
}

function findCanonicalMembership(root, token) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('INVALID_TASK_TOKEN');
  const matches = [];
  for (const item of canonicalBatchFiles(root)) {
    for (let index = 0; index < item.ledger.tasks.length; index++) {
      const row = item.ledger.tasks[index];
      let candidate;
      try {
        candidate = rowToken(row);
      } catch (error) {
        const wrapped = new Error(error.message + ':' + item.batch_id + ':' + index);
        wrapped.cause = error;
        throw wrapped;
      }
      if (candidate === token) {
        matches.push({
          batch_id: item.batch_id,
          batch_path: item.path,
          ledger: item.ledger,
          row,
          row_index: index,
          legacy_token: !Object.prototype.hasOwnProperty.call(row, 'task_token')
        });
      }
    }
  }
  return matches;
}

function withLedgerMutationLock(root, metadata, fn) {
  if (typeof fn !== 'function') throw new Error('LOCK_CALLBACK_REQUIRED');
  const dir = path.join(root, 'batch-ledgers');
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, '.controller-lifecycle.lock');
  const nonce = crypto.randomBytes(16).toString('hex');
  const record = {
    schema_version: 1,
    pid: process.pid,
    created_at: new Date().toISOString(),
    operation: String(metadata?.operation || 'UNSPECIFIED'),
    task_token: metadata?.task_token || null,
    batch_id: metadata?.batch_id || null,
    nonce
  };
  // Waiting is opt-in and covers only exclusive lock acquisition. The callback
  // is never retried, and no existing lock is removed or inferred to be stale.
  const waitMs = metadata?.contention_wait_ms ?? 0;
  if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 5000)
    throw new Error('LOCK_CONTENTION_WAIT_INVALID');
  const deadline = performance.now() + waitMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const busy = new Error('BATCH_LEDGER_LOCK_BUSY');
      busy.code = 'BATCH_LEDGER_LOCK_BUSY';
      busy.lock_path = lockPath;
      try { busy.lock_metadata = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
      const remaining = deadline - performance.now();
      // A synchronous nested acquisition cannot make progress in this process.
      if (remaining <= 0 || busy.lock_metadata?.pid === process.pid) throw busy;
      Atomics.wait(sleeper, 0, 0, Math.min(remaining, crypto.randomInt(10, 31)));
    }
  }

  let result;
  let callbackError = null;
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
    if (metadata?.operation !== 'POOL:SETTLE_STOPPED_WRITER')
      require('./stopped-writer-recovery.js').assertTaskNotFenced(root, metadata?.task_token);
    result = fn({ lock_path: lockPath, nonce, metadata: record });
    if (result && typeof result.then === 'function') {
      throw new Error('ASYNC_CALLBACK_NOT_SUPPORTED_BY_LIFECYCLE_LOCK');
    }
  } catch (error) {
    callbackError = error;
  } finally {
    try { fs.closeSync(fd); } catch {}
    let current = null;
    try { current = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
    if (current?.nonce !== nonce) {
      if (!callbackError) callbackError = new Error('BATCH_LEDGER_LOCK_OWNERSHIP_LOST');
    } else {
      try { fs.unlinkSync(lockPath); }
      catch (error) { if (!callbackError) callbackError = new Error('BATCH_LEDGER_LOCK_RELEASE_FAILED:' + error.message); }
    }
  }
  if (callbackError) throw callbackError;
  return result;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function withPoolLedgerMutation(root, metadata, fn) {
  return withLedgerMutationLock(root, {
    operation: 'POOL_LEDGER:' + String(metadata?.operation || 'UNSPECIFIED'),
    task_token: metadata?.task_token || null,
    batch_id: metadata?.batch_id || null,
    worker_id: metadata?.worker_id || null
  }, (lockInfo) => require('./worker-pool-store.js').withPoolLock(root, metadata, () => fn(lockInfo)));
}

module.exports = {
  canonicalBatchFiles,
  rowToken,
  findCanonicalMembership,
  withLedgerMutationLock,
  withPoolLedgerMutation,
  sha256File
};
