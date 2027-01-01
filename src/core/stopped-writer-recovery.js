'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const TOKEN = /^[A-Z0-9_]{12,110}$/;
function fenceDirectory(root, token) {
  if (!TOKEN.test(token || '')) throw Error('STOPPED_WRITER_TOKEN_INVALID');
  return path.join(root, 'state', 'worker-pool', 'stopped-writer-fences', token + '.json');
}
function fencePath(root, token) { return path.join(fenceDirectory(root, token), 'record.json'); }
function assertTaskNotFenced(root, token) {
  require('./runtime-disaster-recovery.js').assertNotQuarantined(root, token);
  if (TOKEN.test(token || '') && fs.existsSync(fenceDirectory(root, token))) throw Error('STOPPED_WRITER_FENCED_NO_RETRY');
}
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase(); }
function readFence(root, token) {
  const directory = fenceDirectory(root, token);
  const file = fencePath(root, token);
  let stat;
  try { stat = fs.lstatSync(directory); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('STOPPED_WRITER_FENCE_INVALID');
  try {
    stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error('STOPPED_WRITER_FENCE_INVALID');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.schema_version !== 1 || value.task_token !== token ||
        value.kind !== 'STOPPED_WRITER_FENCE_NO_RETRY' || value.no_retry !== true)
      throw Error('STOPPED_WRITER_FENCE_INVALID');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('STOPPED_WRITER_FENCE_INCOMPLETE');
    throw error;
  }
}
function syncDirectory(directory) {
  // Windows does not generally allow opening directory handles via Node.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function writeFence(root, token, value) {
  const directory = fenceDirectory(root, token);
  const file = fencePath(root, token);
  const parent = path.dirname(directory);
  fs.mkdirSync(parent, { recursive: true });
  const temp = directory + '.' + crypto.randomUUID() + '.tmp';
  fs.mkdirSync(temp);
  const record = path.join(temp, 'record.json');
  try {
    const fd = fs.openSync(record, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    syncDirectory(temp);
    // Published directories always contain a record. A rename cannot replace
    // a nonempty directory. The caller also holds the canonical pool lock.
    if (fs.existsSync(directory)) throw Error('STOPPED_WRITER_FENCE_EXISTS');
    fs.renameSync(temp, directory);
    syncDirectory(parent);
  } finally {
    try { fs.unlinkSync(record); } catch {}
    try { fs.rmdirSync(temp); } catch {}
  }
  return file;
}

// Pure decision only. Facts must be obtained by the native evidence reader;
// this function never releases a lease or establishes a fence.
function decideStoppedWriter(f) {
  const deny = code => ({ release: false, code, no_retry: true, authorizes_new_release: false });
  const l = f?.lease, k = f?.lock, o = f?.observed;
  const keys = ['task_id', 'task_token', 'worker_id', 'controller_id', 'workspace_id',
    'workspace_path', 'lease_epoch', 'identity_sha256'];
  if (!l || !k || !o || !['ACTIVE', 'UNKNOWN'].includes(l.state) || l.no_retry !== true ||
      keys.some(key => l[key] == null || l[key] !== o[key]) ||
      ['task_token', 'worker_id', 'workspace_path', 'lease_epoch'].some(key => l[key] !== k[key]) ||
      l.workspace_write_owner !== l.worker_id || typeof k.owner !== 'string' || !k.owner ||
      k.owner !== o.lock_owner) return deny('STOPPED_WRITER_AUTHORITY_MISMATCH');
  if (f.source_hashes_verified !== true || f.authorization_verified !== true || f.no_retry !== true)
    return deny('STOPPED_WRITER_EVIDENCE_INCOMPLETE');
  if (f.writer_inventory?.complete !== true || f.writer_inventory.matching_writers !== 0 ||
      f.writer_inventory.ui_send_active !== false)
    return deny('STOPPED_WRITER_NOT_PROVEN');
  const cases = {
    LOCAL_BUILD_PREFLIGHT_REJECTED: ['UNKNOWN', 'BUILD_NOT_SENT'],
    ARCHIVED_PLAN_UNKNOWN: ['UNKNOWN', 'UNKNOWN'],
    AGY_PLAN_IDENTITY_UNCONFIRMED: ['UNKNOWN', 'UNKNOWN'],
    AGY_SUCCESS_RUNNER_TIMEOUT: ['SUCCESS', 'SUBMITTED']
  };
  const expected = cases[f.evidence_kind];
  if (!expected || expected[0] !== f.provider_outcome || expected[1] !== f.external_action ||
      f.outcome !== 'UNKNOWN')
    return deny('STOPPED_WRITER_OUTCOME_CONFLICT');
  return { release: f.fence_verified === true, eligible_for_fence: true,
    code: f.fence_verified === true ? 'STOPPED_WRITER_FENCE_VERIFIED' : 'STOPPED_WRITER_FENCE_REQUIRED', outcome: 'UNKNOWN',
    no_retry: true, authorizes_new_release: false };
}

module.exports = { decideStoppedWriter, fencePath, assertTaskNotFenced, readFence, writeFence, digest };
