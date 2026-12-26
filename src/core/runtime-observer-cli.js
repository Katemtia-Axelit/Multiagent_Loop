#!/usr/bin/env node
'use strict';
const { DATA_ROOT, CODE_ROOT } = require('./paths.js');
const observer = require('./runtime-observer-ownership.js');
const { processes } = require('./cutover-cli.js');

function main(args, root = DATA_ROOT, probe = processes) {
  const [action, id, instance, rollbackRoot, confirmation] = args;
  if (action === 'source-tree' && args.length <= 2)
    return { ok: true, source_tree_sha256: observer.sourceTree(id || CODE_ROOT) };
  if (!observer.IDS.has(id)) return { ok: false, code: 'OBSERVER_SERVICE_NOT_SUPPORTED' };
  if (action === 'archive-dead-owner' && args.length === 5)
    return observer.archiveDeadOwner(root, id, instance, rollbackRoot, confirmation, { processProbe: probe });
  const inventory = probe();
  if (inventory.process_inventory_status !== 'COMPLETE')
    return { ok: false, code: 'OBSERVER_PROCESS_INVENTORY_INCOMPLETE_NO_WRITE' };
  const rows = inventory.services.filter(s => s.id === id);
  if (rows.length !== 1 || !['IDENTIFIED_RUNNING', 'PROVEN_ABSENT'].includes(rows[0].probe_status))
    return { ok: false, code: 'OBSERVER_PROCESS_IDENTITY_AMBIGUOUS_NO_WRITE' };
  const row = rows[0].probe_status === 'IDENTIFIED_RUNNING' && rows[0].from_repo ? rows[0] : null;
  if (rows[0].probe_status === 'IDENTIFIED_RUNNING' && !row)
    return { ok: false, code: 'OBSERVER_NONREPOSITORY_PROCESS_NO_WRITE' };
  if (action === 'status' && args.length === 2)
    return { ok: true, service: id, process_status: rows[0].probe_status,
      ownership: observer.observe(root, id, row) };
  if (action === 'request-stop' && args.length === 5 && row)
    return observer.requestStop(root, id, row, instance, confirmation, rollbackRoot);
  if (action === 'verify-stopped' && args.length === 3 && rows[0].probe_status === 'PROVEN_ABSENT')
    return observer.stopped(root, id, instance, null);
  if (action === 'complete' && args.length === 4 && row)
    return observer.complete(root, id, instance, row, rollbackRoot);
  return { ok: false, code: 'OBSERVER_ACTION_NOT_PROVEN_NO_WRITE' };
}
if (require.main === module) {
  try {
    const result = main(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ ok: false, code: String(error.message || error).slice(0, 100) }));
    process.exitCode = 1;
  }
}
module.exports = { main };
