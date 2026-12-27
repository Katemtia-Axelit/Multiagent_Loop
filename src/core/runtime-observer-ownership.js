'use strict';

// Cooperative ownership for the three synchronous polling observers. The relay
// is deliberately excluded because it owns a live HTTP listener.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const Module = require('node:module');
const { CODE_ROOT, DATA_ROOT } = require('./paths.js');
const IDS = new Set(['controller-activity-watchdog', 'late-handoff-reconciler', 'long-running-watch']);
const loaded = new Map();
let installed = false;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
function sourceTree(root) {
  const entries = [];
  function visit(relative) {
    const full = path.join(root, relative), stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw Error('OBSERVER_SOURCE_SYMLINK');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full).sort()) visit(relative + '/' + name);
    } else if (stat.isFile()) entries.push([relative, hash(fs.readFileSync(full))]);
    else throw Error('OBSERVER_SOURCE_INVALID');
  }
  visit('src'); visit('package.json'); visit('package-lock.json');
  return hash(JSON.stringify(entries));
}
function installCapture() {
  if (installed) return;
  installed = true;
  const compile = Module.prototype._compile;
  const root = path.join(CODE_ROOT, 'src') + path.sep;
  Module.prototype._compile = function(content, filename) {
    if (path.resolve(filename).toLowerCase().startsWith(root.toLowerCase()))
      loaded.set(path.relative(CODE_ROOT, filename).replace(/\\/g, '/'), hash(content.replace(/^\uFEFF/, '')));
    return compile.call(this, content, filename);
  };
}
function paths(root, id, instance) {
  if (!IDS.has(id)) throw Error('OBSERVER_SERVICE_NOT_SUPPORTED');
  if (instance && !/^[0-9a-f-]{36}$/i.test(instance)) throw Error('OBSERVER_INSTANCE_INVALID');
  const base = path.join(root, 'state', 'runtime-observer-ownership', id);
  return { owner: base + '.owner.json', request: base + '.stop.json',
    receipt: instance ? base + '.' + instance + '.stopped.json' : null,
    version: instance ? base + '.' + instance + '.version.json' : null };
}
function read(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) throw Error('OBSERVER_RECORD_INVALID');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function write(file, value, exclusive = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (exclusive) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    return;
  }
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, file);
}
function runObserver(id, run, interval, root = DATA_ROOT) {
  const instance = crypto.randomUUID(), p = paths(root, id, instance);
  const tree = sourceTree(CODE_ROOT);
  const owner = { schema_version: 1, service_id: id, instance_id: instance, pid: process.pid,
    started_at: new Date().toISOString(), code_root: CODE_ROOT, capture_installed: installed };
  write(p.owner, owner, true); // A stale owner is never silently removed.
  const snapshot = () => write(p.version, { ...owner, source_tree_sha256: tree, observed_at: new Date().toISOString(),
    modules: [...loaded].sort(([a],[b]) => a.localeCompare(b)) });
  function stopIfRequested() {
    const request = read(p.request);
    if (!request || request.instance_id !== instance || request.pid !== process.pid ||
        request.service_id !== id || request.action !== 'STOP_AFTER_CYCLE') return false;
    snapshot();
    write(p.receipt, { ...owner, request_id: request.request_id, stopped_at: new Date().toISOString(),
      state: 'CYCLE_FINISHED_OWNER_RELEASED' }, true);
    if (read(p.owner)?.instance_id !== instance) throw Error('OBSERVER_OWNER_CHANGED');
    fs.unlinkSync(p.owner);
    // Keep the stop request as a keeper fence until the replacement is verified.
    process.exit(0); // All registered observer cycles are synchronous.
  }
  function cycle() {
    if (stopIfRequested()) return;
    try { run(); } finally { snapshot(); }
  }
  cycle();
  setInterval(cycle, interval);
  setInterval(() => { try { stopIfRequested(); } catch (error) { console.error('OBSERVER_STOP_ERROR', error.message); } }, 1000);
}
function observe(root, serviceId, processRow) {
  const p = paths(root, serviceId), owner = read(p.owner);
  if (!owner) return { status: 'COOPERATIVE_OWNER_ABSENT' };
  if (owner.service_id !== serviceId || owner.pid !== processRow?.pid ||
      path.resolve(owner.code_root || '').toLowerCase() !== path.resolve(CODE_ROOT).toLowerCase() ||
      !/^[0-9a-f-]{36}$/i.test(owner.instance_id || '')) return { status: 'OWNER_IDENTITY_UNVERIFIED' };
  const started = Date.parse(processRow.started_at), recorded = Date.parse(owner.started_at);
  if (!Number.isFinite(started) || !Number.isFinite(recorded) || recorded < started - 5000 || recorded > started + 600000)
    return { status: 'OWNER_START_UNVERIFIED' };
  const v = read(paths(root, serviceId, owner.instance_id).version);
  if (!owner.capture_installed || !v?.capture_installed || v.pid !== owner.pid ||
      v.instance_id !== owner.instance_id || !Array.isArray(v.modules) || !v.modules.length)
    return { status: 'LOADED_MODULES_UNKNOWN', instance_id: owner.instance_id };
  let mismatch = 0;
  for (const [relative, digest] of v.modules) {
    if (typeof relative !== 'string' || !relative.startsWith('src/') || relative.includes('..') ||
        !/^[A-F0-9]{64}$/.test(digest)) { mismatch++; continue; }
    try { if (hash(fs.readFileSync(path.join(CODE_ROOT, relative), 'utf8').replace(/^\uFEFF/, '')) !== digest) mismatch++; }
    catch { mismatch++; }
  }
  return { status: mismatch ? 'LOADED_MODULES_DIFFER' : 'LOADED_MODULES_MATCH',
    instance_id: owner.instance_id, pid: owner.pid, module_count: v.modules.length,
    mismatch_count: mismatch, observed_at: v.observed_at, manifest_sha256: hash(JSON.stringify(v.modules)),
    source_tree_sha256: v.source_tree_sha256 || null };
}
function requestStop(root, id, processRow, expectedInstance, confirmation, rollbackRoot) {
  const evidence = observe(root, id, processRow);
  if (!['LOADED_MODULES_MATCH', 'LOADED_MODULES_DIFFER'].includes(evidence.status) ||
      evidence.instance_id !== expectedInstance || confirmation !== 'STOP_OBSERVER_' + expectedInstance)
    return { ok: false, code: 'OBSERVER_STOP_IDENTITY_UNPROVEN_NO_WRITE', evidence };
  try {
    const version = read(paths(root, id, expectedInstance).version);
    if (!path.isAbsolute(rollbackRoot || '') ||
        fs.realpathSync(rollbackRoot).toLowerCase() === fs.realpathSync(CODE_ROOT).toLowerCase() ||
        !evidence.source_tree_sha256 || sourceTree(rollbackRoot) !== evidence.source_tree_sha256 ||
        !Array.isArray(version?.modules) || version.modules.some(([relative, digest]) =>
          !relative.startsWith('src/') || relative.includes('..') ||
          hash(fs.readFileSync(path.join(rollbackRoot, relative), 'utf8').replace(/^\uFEFF/, '')) !== digest))
      return { ok: false, code: 'OBSERVER_ROLLBACK_SOURCE_NOT_VERIFIED_NO_WRITE', evidence };
  } catch { return { ok: false, code: 'OBSERVER_ROLLBACK_SOURCE_NOT_VERIFIED_NO_WRITE', evidence }; }
  const p = paths(root, id);
  const request = { schema_version: 1, service_id: id, pid: evidence.pid, instance_id: expectedInstance,
    request_id: crypto.randomUUID(), action: 'STOP_AFTER_CYCLE', rollback_root: path.resolve(rollbackRoot),
    rollback_source_tree_sha256: evidence.source_tree_sha256, requested_at: new Date().toISOString() };
  try { write(p.request, request, true); }
  catch (error) { return { ok: false, code: error.code === 'EEXIST' ? 'OBSERVER_STOP_ALREADY_REQUESTED' : 'OBSERVER_STOP_WRITE_FAILED' }; }
  return { ok: true, code: 'OBSERVER_STOP_REQUESTED', request };
}
function stopped(root, id, instance, processRow) {
  const p = paths(root, id, instance), receipt = read(p.receipt);
  if (processRow || read(p.owner) || !receipt || receipt.instance_id !== instance ||
      receipt.service_id !== id || receipt.state !== 'CYCLE_FINISHED_OWNER_RELEASED')
    return { ok: false, code: 'OBSERVER_EXIT_NOT_PROVEN' };
  return { ok: true, code: 'OBSERVER_EXIT_PROVEN', receipt };
}
function complete(root, id, priorInstance, processRow, expectedTree) {
  const p = paths(root, id, priorInstance), request = read(p.request), receipt = read(p.receipt);
  const current = observe(root, id, processRow);
  if (!request || !receipt || request.instance_id !== priorInstance ||
      receipt.request_id !== request.request_id || receipt.state !== 'CYCLE_FINISHED_OWNER_RELEASED' ||
      current.status !== 'LOADED_MODULES_MATCH' || current.instance_id === priorInstance ||
      !/^[A-F0-9]{64}$/.test(expectedTree || '') || current.source_tree_sha256 !== expectedTree)
    return { ok: false, code: 'OBSERVER_REPLACEMENT_NOT_VERIFIED_FENCE_RETAINED', current };
  fs.unlinkSync(p.request);
  return { ok: true, code: 'OBSERVER_REPLACEMENT_VERIFIED', current };
}
function archiveDeadOwner(root, id, instance, expectedHash, confirmation, options = {}) {
  const quiescence = require('./runtime-quiescence.js');
  const pool = require('./worker-pool-store.js');
  const processEvidence = require('./runtime-admission-recovery.js');
  const probe = options.processProbe || require('./cutover-cli.js').processes;
  const pidProbe = options.pidProbe || processEvidence.inventory;
  const absent = options.signalAbsent || processEvidence.signalAbsent;
  if (!IDS.has(id) || !/^[0-9a-f-]{36}$/i.test(instance || '') ||
      !/^[A-F0-9]{64}$/.test(expectedHash || '') || confirmation !== 'ARCHIVE_DEAD_OWNER_' + instance)
    throw Error('OBSERVER_DEAD_OWNER_CONFIRMATION_REQUIRED');
  const control = quiescence.acquireMaintenanceControl(root, 'archive-dead-observer-owner');
  try {
    const p = paths(root, id, instance);
    function inspect() {
      const owner = read(p.owner), version = read(p.version);
      const registryRoot = require('./workspace-registry.js').workspacePath('multiagent-loop');
      const ownerRoot = owner?.code_root && path.resolve(owner.code_root).toLowerCase();
      const currentRoot = path.resolve(CODE_ROOT).toLowerCase();
      const registeredRoot = registryRoot && path.resolve(registryRoot).toLowerCase();
      if (!owner || owner.service_id !== id || owner.instance_id !== instance ||
          !Number.isSafeInteger(owner.pid) || owner.pid < 1 || !owner.capture_installed ||
          !ownerRoot || (ownerRoot !== currentRoot && ownerRoot !== registeredRoot) ||
          !version || version.pid !== owner.pid || version.instance_id !== instance ||
          version.service_id !== id || version.started_at !== owner.started_at ||
          !/^[A-F0-9]{64}$/.test(version.source_tree_sha256 || '') ||
          hash(fs.readFileSync(p.owner)) !== expectedHash || fs.existsSync(p.request))
        throw Error('OBSERVER_DEAD_OWNER_IDENTITY_UNPROVEN_NO_WRITE');
      const processes = probe(), rows = processes.services?.filter(row => row.id === id);
      // A versioned runtime can recover a dead owner from the registered
      // repository only after checking that original entry point too.
      if (ownerRoot !== currentRoot) {
        const cutover=require('./cutover-cli.js');
        const inventory=(options.originalInventory || cutover.enumerateNodeProcesses)();
        const service=require('./runtime-services.js').SERVICES.find(s=>s.id===id);
        if (!inventory.complete || !service ||
            cutover.classifyServiceProcesses(service,inventory,owner.code_root,root).probe_status!=='PROVEN_ABSENT')
          throw Error('OBSERVER_ORIGINAL_PROCESS_ABSENCE_UNPROVEN_NO_WRITE');
      }
      const pid = pidProbe(owner.pid);
      const gate = quiescence.inspect(root), resources = pool.inspectPool(root);
      const archivedSends=gate.active_send_records ?
        require('./archived-stopped-send.js').inspectArchivedStoppedSends(root,options.sendChecks) :
        {proven:0,unproven:0};
      if (processes.process_inventory_status !== 'COMPLETE' || rows?.length !== 1 ||
          rows[0].probe_status !== 'PROVEN_ABSENT' || !pid.complete || pid.matches !== 0 ||
          owner.pid === process.pid || !absent(owner.pid) ||
          gate.state !== 'OPEN' || gate.admission_lock !== 'ABSENT' ||
          archivedSends.unproven !== 0 || gate.active_send_records !== archivedSends.proven ||
          gate.unreadable_send_records !== 0 || gate.active_agy_executions !== 0 ||
          gate.unreadable_agy_executions !== 0 ||
          gate.running_receiver_claims !== 0 || gate.unreadable_receiver_claims !== 0 ||
          gate.shared_ui_lease !== 'ABSENT' || resources.active_leases !== 0 ||
          !Array.isArray(resources.leases) || !Array.isArray(resources.workspace_locks) ||
          resources.leases.some(l => l.state !== 'UNKNOWN') ||
          resources.workspace_locks.some(k => !resources.leases.some(l =>
            l.task_token === k.task_token && l.worker_id === k.worker_id &&
            l.lease_epoch === k.lease_epoch &&
            path.resolve(l.workspace_path).toLowerCase() === path.resolve(k.workspace_path).toLowerCase())))
        throw Error('OBSERVER_DEAD_OWNER_QUIESCENCE_UNPROVEN_NO_WRITE');
      return { owner, version_sha256: hash(fs.readFileSync(p.version)),
        process_inventory: { status: processes.process_inventory_status, service: rows[0].probe_status,
          pid_matches: pid.matches, process_count: pid.count },
        admission: gate.state, active_sends: 0, archived_stopped_sends:archivedSends.proven, receiver_claims: 0,
        preserved_resources_sha256: hash(JSON.stringify([resources.leases, resources.workspace_locks])),
        unknown_leases: resources.unknown_leases, workspace_locks: resources.workspace_locks.length };
    }
    const first = inspect(), archiveId = crypto.randomUUID();
    const dir = path.join(root, 'state', 'runtime-observer-owner-evidence', id, archiveId);
    fs.mkdirSync(dir, { recursive: true });
    write(path.join(dir, 'prepared.json'), { schema_version: 1, action: 'ARCHIVE_PROVEN_DEAD_OWNER',
      at: new Date().toISOString(), expected_owner_sha256: expectedHash, evidence: first,
      disposition: 'UNEXPECTED_EXIT_UNKNOWN_NO_COOPERATIVE_STOP_RECEIPT' }, true);
    fs.copyFileSync(p.version, path.join(dir, 'version.json'), fs.constants.COPYFILE_EXCL);
    const second = inspect();
    if (first.preserved_resources_sha256 !== second.preserved_resources_sha256 ||
        first.version_sha256 !== second.version_sha256 || JSON.stringify(first.owner) !== JSON.stringify(second.owner))
      throw Error('OBSERVER_DEAD_OWNER_CHANGED_NO_WRITE');
    const archive = path.join(dir, 'owner.json');
    fs.renameSync(p.owner, archive);
    if (hash(fs.readFileSync(archive)) !== expectedHash) throw Error('OBSERVER_DEAD_OWNER_ARCHIVE_HASH_MISMATCH');
    write(path.join(dir, 'receipt.json'), { schema_version: 1, action: 'DEAD_OWNER_ARCHIVED',
      at: new Date().toISOString(), owner_sha256: expectedHash, evidence: second,
      cooperative_stop_proven: false, task_records_changed: false, no_retry: true }, true);
    return { ok: true, code: 'DEAD_OWNER_ARCHIVED', archive, evidence_directory: dir,
      cooperative_stop_proven: false, no_retry: true };
  } finally { control.release(); }
}
module.exports = { IDS, installCapture, runObserver, observe, requestStop, stopped, complete, sourceTree, archiveDeadOwner };
