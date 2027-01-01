'use strict';

// Project carriers are an explicit allowlist. Task IDs and controller identities
// come from the registered resource and immutable dispatch, never a task regex.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { INFRA, LEARNING } = require('../core/dispatcher-notification-route.js');
const registry = require('../core/workspace-registry.js');
const pool = require('../core/worker-resource-pool.js');
const store = require('../core/worker-pool-store.js');
const carriers = Object.freeze({
  'super-automation-learning-tool': Object.freeze({ repo: LEARNING, issue: 136, marker: 'DOT-LEARN-136', title_marker: null }),
  Litorbit: Object.freeze({ repo: INFRA, issue: 125, marker: 'DOT-INFRA-86-DISPATCHER-20261222',
    title_marker: 'DOT-INFRA-86-DISPATCHER-20261222' })
});
const sha = data => crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
// Select the new contract by project, before consulting mutable registration.
// A missing/corrupt registry or wrong controller must not select the legacy path.
function isProjectTaskReceipt(record) {
  return record?.kind === 'task_receipt' && Object.hasOwn(carriers, record.project_id);
}
function readFile(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) throw Error('UNSAFE_RECORD');
  const bytes = fs.readFileSync(file);
  return { bytes, value: JSON.parse(bytes.toString('utf8')) };
}
function resolveLiveTaskReceiptCarrier(record, root) {
  if (!root || record?.kind !== 'task_receipt' || record.source?.role !== 'sub_controller' ||
      record.target?.role !== 'dot' || record.target.id !== 'main-controller' ||
      !Object.hasOwn(carriers, record.project_id) ||
      !/^[A-Z0-9][A-Z0-9_-]{11,109}$/.test(record.task_id || '') ||
      !/^[0-9a-f-]{36}$/i.test(record.message_id || '')) return null;
  try {
    const messages = require('./message-store.js');
    const loaded = messages.readMessage(record.message_id, { dataRoot: root });
    if (!loaded.ok) return null;
    const local = loaded.record;
    if (local.schema_version !== 2 || !local.identity_bound || local.kind !== 'task_receipt' ||
        local.source?.role !== record.source.role || local.target?.role !== record.target.role ||
        local.identity_sha256 !== messages.messageIdentityDigest(local) ||
        local.identity_sha256 !== record.identity_sha256 ||
        local.original_body_sha256 !== record.original_body_sha256 ||
        local.final_body_sha256 !== record.final_body_sha256 ||
        local.task_id !== record.task_id || local.project_id !== record.project_id ||
        local.source?.id !== record.source.id || local.target?.id !== record.target.id) return null;
    // Task IDs and tokens are distinct. Resolve the unique candidate by the
    // filename convention, then require exact IDs in every authoritative record.
    const names = fs.readdirSync(path.join(root, 'dispatches'));
    if (names.length > 2048) return null;
    const candidates = names.filter(n => n.endsWith('.json') &&
      n.slice(0, -5).replace(/_/g, '-') === record.task_id.replace(/_/g, '-'));
    if (candidates.length !== 1) return null;
    const token = candidates[0].slice(0, -5);
    if (!/^[A-Z0-9_]{12,110}$/.test(token)) return null;
    const dispatch = readFile(path.join(root, 'dispatches', token + '.json')).value;
    const envelope = readFile(path.join(root, 'envelopes', token + '.json'));
    const task = readFile(path.join(root, 'tasks', token + '.json'));
    const d = dispatch, e = envelope.value, id = d.pool_identity;
    if (d.status !== 'SUBMITTED' || d.no_retry !== true || d.task_id !== record.task_id ||
        d.task_token !== token || e.task_id !== record.task_id || e.task_token !== token ||
        task.value.task_id !== record.task_id || task.value.task_token !== token ||
        sha(envelope.bytes) !== d.envelope_sha256 || sha(task.bytes) !== d.envelope_sha256 ||
        !id || id.project_id !== record.project_id || id.controller_id !== record.source.id ||
        id.worker_id !== e.worker_id || d.executor !== id.executor ||
        pool.normalizeWorkspace(d.workspace) !== pool.normalizeWorkspace(e.workspace)) return null;
    const reg = registry.readDynamicRegistry(root);
    if (!reg.present || reg.issues.length || !Object.hasOwn(reg.workspaces, id.workspace_id)) return null;
    const config = store.readConfig(root);
    if (config.dynamic_issues?.length) return null;
    const matches = config.resources.filter(r => r.worker_id === id.worker_id && r.workspace_id === id.workspace_id &&
      r.project_id === record.project_id && r.controller_id === record.source.id &&
      (r.target_controller_id || r.controller_id) === record.source.id &&
      (r.source_controller_id || 'main-controller') === 'main-controller' &&
      pool.normalizeWorkspace(r.workspace_path) === pool.normalizeWorkspace(d.workspace));
    if (matches.length !== 1 || pool.poolIdentityKey({ ...id, task_id: d.task_id,
      task_token: token, workspace_path: d.workspace }, matches[0]) !== id.identity_sha256) return null;
    const carrier = carriers[record.project_id];
    return { ...carrier, fallback_prs: [carrier.issue] };
  } catch { return null; }
}
function resolveTaskReceiptCarrier(record, root) {
  const live = resolveLiveTaskReceiptCarrier(record, root);
  if (live || !root || record?.kind !== 'task_receipt' || record.source?.role !== 'sub_controller' ||
      record.target?.role !== 'dot' || record.target.id !== 'main-controller' ||
      !Object.hasOwn(carriers, record.project_id) || !record.reply_to_message_id) return live;
  const proof = require('./archived-task-receipt.js').resolveArchivedReceipt(record, root);
  return proof ? { ...carriers[record.project_id], fallback_prs: [carriers[record.project_id].issue],
    archived_receipt_proof: proof } : null;
}
function receiptAwareRoute(record, repo, issue, root, options = {}) {
  if (record?.kind === 'task_receipt' && Object.hasOwn(carriers, record.project_id)) {
    const route = resolveTaskReceiptCarrier(record, root);
    if (route && route.repo === repo && route.issue === issue) return route;
    // Preserve the pre-existing, title-verified learning route only for
    // records predating the new outbox contract. Queued records never fall
    // back when their registered task evidence fails.
    if (record.task_receipt_outbox || record.project_id !== 'super-automation-learning-tool') return null;
    // A caller cannot remove the marker from its in-memory copy to obtain the
    // legacy route. Only an actual pre-existing stored record can use it.
    try {
      const loaded = require('./message-store.js').readMessage(record.message_id, { dataRoot: root });
      const saved = loaded.ok && loaded.record;
      if (!saved || saved.task_receipt_outbox || saved.identity_sha256 !== record.identity_sha256 ||
          saved.original_body_sha256 !== record.original_body_sha256 ||
          saved.final_body_sha256 !== record.final_body_sha256 || saved.source?.id !== record.source?.id ||
          saved.target?.id !== record.target?.id || saved.task_id !== record.task_id ||
          saved.project_id !== record.project_id) return null;
    } catch { return null; }
    const legacy = require('../core/dispatcher-notification-route.js').messageRoute(record, repo, issue, options);
    return legacy && (issue === legacy.issue || legacy.fallback_prs?.includes(issue)) ? legacy : null;
  }
  return require('../core/dispatcher-notification-route.js').messageRoute(record, repo, issue, options);
}
module.exports = { projectTaskReceiptCarrier: project => Object.hasOwn(carriers, project) ? carriers[project] : null, isProjectTaskReceipt, resolveTaskReceiptCarrier, receiptAwareRoute };
