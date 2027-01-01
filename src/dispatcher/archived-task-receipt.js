'use strict';

// Read-only proof for a *new* supplementary receipt replying to an unsent
// receipt of an exactly archived task. Never turns the archived task into a
// successful dispatch. Publication claims are exclusive and never retried.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const pool = require('../core/worker-resource-pool.js');
const store = require('../core/worker-pool-store.js');
const bindings = require('../core/cursor-wake-binding-store.js');
const registry = require('../core/workspace-registry.js');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tokenRe = /^[A-Z0-9_]{12,110}$/;
const check = value => { if (!value) throw Error('ARCHIVED_RECEIPT_UNPROVEN'); };
const samePath = (a, b) => pool.normalizeWorkspace(a) !== null &&
  pool.normalizeWorkspace(a) === pool.normalizeWorkspace(b);
function bytes(root, file) {
  const stat = fs.lstatSync(file), base = fs.realpathSync.native(root), actual = fs.realpathSync.native(file);
  const relative = path.relative(base, actual);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2 * 1024 * 1024 &&
    relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  return fs.readFileSync(file);
}
function json(root, file) { const raw = bytes(root, file); return { raw, value: JSON.parse(raw.toString('utf8')) }; }
function names(dir) { const result = fs.readdirSync(dir); check(result.length <= 2048); return result; }
function absent(file) {
  try { fs.lstatSync(file); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}
function readArchiveProof(root, taskId, project, controller) {
  const archiveDir = path.join(root, 'state', 'cursor-wake-binding-archives');
  const matches = [];
  for (const name of names(archiveDir)) {
    if (!/^[A-Z0-9_]{12,110}\.json$/.test(name)) continue;
    const candidate = json(root, path.join(archiveDir, name));
    if (candidate.value.task_id === taskId) matches.push(candidate);
  }
  check(matches.length === 1);
  const archive = matches[0].value, token = archive.task_token;
  check(tokenRe.test(token) && fs.existsSync(bindings.forceArchivePath(root, token)) &&
    sha(bytes(root, bindings.forceArchivePath(root, token))) === sha(matches[0].raw) && archive.schema_version === 1 &&
    archive.kind === 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
    archive.delivery_outcome === 'UNKNOWN' && archive.no_retry === true &&
    archive.authorization?.source === 'USER_DIRECT' &&
    archive.authorization?.confirmation === 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY');
  const binding = bindings.readTaskBinding(root, token);
  check(binding?.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' && binding.no_retry === true &&
    binding.task_id === taskId && binding.task_token === token &&
    samePath(binding.expected_workspace, archive.workspace) &&
    binding.operator_archive_sha256 === bindings.bindingDigest(archive) &&
    archive.source_snapshot?.workspace_id && archive.source_snapshot.binding_sha256 === archive.binding_sha256);
  const dir = path.join(store.poolDir(root), 'recovery-evidence');
  const receipts = [];
  for (const name of names(dir)) {
    if (!name.endsWith('.receipt.json')) continue;
    const entry = json(root, path.join(dir, name));
    if (entry.value.task_token === token && entry.value.code === 'POOL_ARCHIVED_TASK_SLOT_RELEASED_NO_RETRY')
      receipts.push({ ...entry, name });
  }
  check(receipts.length === 1);
  const { value: receipt, name, raw: receiptRaw } = receipts[0];
  check(/^[a-z0-9._-]+\.receipt\.json$/i.test(name) && receipt.schema_version === 1 &&
    receipt.no_retry === true && receipt.task_records_changed === false &&
    receipt.occupancy?.matching_task_process_count === 0 &&
    receipt.occupancy?.shared_ui_lease_available === true &&
    receipt.evidence?.operator_archive_sha256 === binding.operator_archive_sha256 &&
    Number.isSafeInteger(receipt.lease_epoch) && receipt.lease_epoch > 0 &&
    Number.isFinite(Date.parse(receipt.at)) && Date.parse(receipt.at) >= Date.parse(archive.archived_at));
  const prefix = name.slice(0, -'.receipt.json'.length);
  const leaseFile = json(root, path.join(dir, prefix + '.lease.json'));
  const lockFile = json(root, path.join(dir, prefix + '.lock.json'));
  const lease = leaseFile.value, lock = lockFile.value;
  check(sha(leaseFile.raw) === receipt.evidence.lease_sha256 &&
    sha(lockFile.raw) === receipt.evidence.lock_sha256 &&
    lease.task_id === taskId && lease.task_token === token && lease.worker_id === receipt.worker_id &&
    lease.project_id === project && lease.controller_id === controller &&
    lease.lease_epoch === receipt.lease_epoch && lease.no_retry === true &&
    ['UNKNOWN', 'ACTIVE'].includes(lease.state) && samePath(lease.workspace_path, archive.workspace) &&
    lease.workspace_id === archive.source_snapshot.workspace_id &&
    lock.task_token === token && lock.worker_id === lease.worker_id &&
    lock.lease_epoch === lease.lease_epoch && samePath(lock.workspace_path, lease.workspace_path));
  const reg = registry.readDynamicRegistry(root), config = store.readConfig(root);
  check(reg.present && !reg.issues.length && !config.dynamic_issues?.length);
  const resources = config.resources.filter(r => r.worker_id === lease.worker_id &&
    r.workspace_id === lease.workspace_id && r.project_id === project &&
    r.controller_id === controller && samePath(r.workspace_path, lease.workspace_path));
  check(resources.length === 1 && pool.poolIdentityKey(lease, resources[0]) === lease.identity_sha256);
  const sources = archive.source_snapshot.sources;
  for (const [key, segments] of [
    ['task', ['tasks', token + '.json']],
    ['dispatch_intent', ['state', 'dispatch-auto', token + '.json']],
    ['runtime', ['state', 'dispatch-auto-runtime', token + '.json']]
  ]) {
    const raw = bytes(root, path.join(root, ...segments));
    check(sources?.[key]?.present === true && sources[key].size_bytes === raw.length && sources[key].sha256 === sha(raw));
    const value = JSON.parse(raw.toString('utf8'));
    check(value.task_id === taskId && value.task_token === token);
    if (key === 'dispatch_intent') check(value.status === 'SEND_INTENT_NO_AUTO_RETRY' && value.project_id === project &&
      value.controller_id === controller && value.worker_id === lease.worker_id &&
      value.workspace_id === lease.workspace_id);
    if (key === 'dispatch_intent') {
      const taskBytes = bytes(root, path.join(root, 'tasks', token + '.json'));
      const envelopeBytes = bytes(root, path.join(root, 'envelopes', token + '.json'));
      check(value.envelope_sha256 === sha(taskBytes) && sha(envelopeBytes) === sha(taskBytes));
    }
    if (key === 'runtime') check(value.no_retry === true && value.state === 'NEEDS_CONTROLLER_DECISION' &&
      Number.isFinite(Date.parse(value.runner_exited_at)));
  }
  const currentLease = store.readLease(root, lease.worker_id);
  const currentLock = store.readWorkspaceLock(root, lease.workspace_path);
  check(sources.dispatch_receipt?.present === false &&
    absent(path.join(root, 'dispatches', token + '.json')) &&
    (!currentLease || currentLease.task_token !== token) && (!currentLock || currentLock.task_token !== token));
  return { token, archive_sha256: sha(matches[0].raw), release_sha256: sha(receiptRaw),
    lease_identity_sha256: lease.identity_sha256, released_at: receipt.at };
}
function resolveArchivedReceipt(record, root) {
  if (!record?.reply_to_message_id || !uuid.test(record.reply_to_message_id) ||
      record.reply_to_message_id === record.message_id) return null;
  try {
    const messages = require('./message-store.js');
    const loaded = messages.readMessage(record.message_id, { dataRoot: root });
    const old = messages.readMessage(record.reply_to_message_id, { dataRoot: root });
    if (!loaded.ok || !old.ok) return null;
    const current = loaded.record, original = old.record;
    check(current.schema_version === 2 && current.kind === 'task_receipt' &&
      current.source?.role === 'sub_controller' && current.target?.role === 'dot' &&
      current.target.id === 'main-controller' && current.reply_to_message_id === original.message_id &&
      current.task_receipt_outbox?.schema_version === 1 && current.task_receipt_outbox.state === 'PENDING' &&
      current.task_receipt_outbox.message_id === current.message_id &&
      current.identity_sha256 === messages.messageIdentityDigest(current) &&
      record.identity_sha256 === messages.messageIdentityDigest(record) &&
      current.identity_sha256 === record.identity_sha256 && current.original_body_sha256 === record.original_body_sha256 &&
      current.final_body_sha256 === record.final_body_sha256 &&
      original.schema_version === 2 && original.identity_sha256 === messages.messageIdentityDigest(original) &&
      original.kind === 'task_receipt' && original.project_id === current.project_id &&
      original.task_id === current.task_id && original.source?.role === 'sub_controller' &&
      original.source.id === current.source?.id && original.target?.role === 'dot' &&
      original.target.id === 'main-controller' && original.task_receipt_outbox?.state === 'PENDING' &&
      original.task_receipt_outbox.message_id === original.message_id &&
      original.delivery_state === 'ACCEPTED_LOCAL_NOT_SENT' && !original.system_event_delivery &&
      !original.reply_to_message_id);
    const proof = readArchiveProof(root, current.task_id, current.project_id, current.source.id);
    check(Number.isFinite(Date.parse(proof.released_at)) &&
      Date.parse(current.created_at) >= Date.parse(proof.released_at) &&
      Date.parse(current.received_at) >= Date.parse(proof.released_at));
    return { original_message_id: original.message_id, ...proof };
  } catch { return null; }
}
// One durable claim per original unsent receipt. A crash after claiming
// requires reconciliation; even the same UUID cannot automatically resend.
function claimArchivedReceipt(root, record, proof) {
  const dir = path.join(store.poolDir(root), 'recovery-evidence');
  const file = path.join(dir, 'supplementary-' + proof.original_message_id + '.claim.json');
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify({ schema_version: 1, message_id: record.message_id,
      identity_sha256: record.identity_sha256, final_body_sha256: record.final_body_sha256,
      ...proof, claimed_at: new Date().toISOString() }) + '\n');
    fs.fsyncSync(fd);
    return true;
  } catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
module.exports = { readArchiveProof, resolveArchivedReceipt, claimArchivedReceipt };
