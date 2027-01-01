'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const store = require('../../src/core/worker-pool-store.js');
const pool = require('../../src/core/worker-resource-pool.js');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
function bindReceiptTask(root, { project_id, controller_id, task_id }) {
  const requested = path.join(root, 'fixture-workspace');
  fs.mkdirSync(requested);
  // Windows CI may expose TEMP through a short-name or redirected parent.
  // Registration requires the actual canonical workspace, not that alias.
  const workspace = fs.realpathSync.native(requested);
  const worker = 'fixture-worker', workspaceId = 'fixture-workspace';
  const reg = store.registerDynamicWorkspace(root, { id: workspaceId, path: workspace,
    purpose: 'synthetic receipt test', resource: { worker_id: worker, project_id, controller_id } },
  { confirmation: 'DYNAMIC_WORKSPACE_REGISTRATION_AUTHORIZED', expectedRevision: 0 });
  if (!reg.ok) throw Error(reg.code);
  const token = task_id.replace(/-/g, '_');
  const resource = store.readConfig(root).resources.find(r => r.worker_id === worker);
  const task = { task_id, task_token: token, workspace, worker_id: worker };
  const bytes = Buffer.from(JSON.stringify(task));
  const identity = { worker_id: worker, project_id, workspace_id: workspaceId, controller_id, executor: 'agy-cli' };
  identity.identity_sha256 = pool.poolIdentityKey({ ...identity, task_id, task_token: token, workspace_path: workspace }, resource);
  const dispatch = { ...task, status: 'SUBMITTED', no_retry: true, executor: 'agy-cli',
    envelope_sha256: sha(bytes), pool_identity: identity };
  for (const dir of ['tasks', 'envelopes', 'dispatches']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const dir of ['tasks', 'envelopes']) fs.writeFileSync(path.join(root, dir, token + '.json'), bytes);
  fs.writeFileSync(path.join(root, 'dispatches', token + '.json'), JSON.stringify(dispatch));
  return { token, workspace };
}
module.exports = { bindReceiptTask };
