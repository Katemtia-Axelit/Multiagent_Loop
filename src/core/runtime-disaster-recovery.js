'use strict';

// Offline maintenance handover. Old outcomes and leases remain untouched.
// This module does not stop processes, send work, or open admission.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const q = require('./runtime-quiescence.js');
const pool = require('./worker-pool-store.js');
const services = require('./runtime-services.js');
const stopped = require('./stopped-writer-recovery.js');
const scope = require('./workspace-snapshot.js');
const observer = require('./runtime-observer-ownership.js');
const { CODE_ROOT } = require('./paths.js');
const CONFIRM = 'CONFIRM_EXACT_LEGACY_HANDOVER_NO_RETRY';
const ROLLBACK = 'ROLLBACK_BEFORE_NEW_ADMISSION';
const sha = data => crypto.createHash('sha256').update(data).digest('hex').toUpperCase();
const check = (v, code) => { if (!v) throw Error('DISASTER_HANDOVER_' + code); };
const validId = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v || '');
const base = root => path.join(root, '.runtime-disaster-handover');
const journalFile = root => path.join(base(root), 'journal.json');
const certificateFile = root => path.join(base(root), 'certificate.json');
function plainParents(file) {
  const absolute = path.resolve(file), parent = path.dirname(absolute);
  const root = path.parse(parent).root;
  let current = root;
  for (const part of path.relative(root, parent).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      check(stat.isDirectory() && !stat.isSymbolicLink(), 'UNSAFE_PARENT');
    } catch (e) { if (e.code === 'ENOENT') break; throw e; }
  }
}
function bytes(file, limit = 32 * 1024 * 1024) {
  plainParents(file);
  const s = fs.lstatSync(file);
  check(s.isFile() && !s.isSymbolicLink() && s.size <= limit, 'UNSAFE_FILE');
  return fs.readFileSync(file);
}
function optional(file) {
  try { return bytes(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function read(file) { const b = optional(file); return b && JSON.parse(b.toString('utf8')); }
function blob(root, hash) {
  check(/^[A-F0-9]{64}$/.test(hash || ''), 'HASH_INVALID');
  return path.join(base(root), 'blobs', hash + '.blob');
}
function publish(file, data, immutable = false) {
  plainParents(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  plainParents(file);
  const existing = optional(file);
  if (immutable && existing) {
    check(sha(existing) === sha(data), 'IMMUTABLE_COLLISION');
    return;
  }
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    // All publishers hold the canonical maintenance control lock.
    if (immutable) check(!optional(file), 'IMMUTABLE_COLLISION');
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}
function save(root, value) { plainParents(journalFile(root)); q.writeAtomic(journalFile(root), value); }
function stub(id, service) {
  return Buffer.from("'use strict';\n// Retired registered legacy launcher " + id + ' ' + service +
    ".\nthrow Error('LEGACY_RUNTIME_RETIRED_NO_RETRY');\n");
}
function readJournal(root) {
  const j = read(journalFile(root));
  if (!j) return null;
  check(j.schema_version === 1 && validId(j.maintenance_id) &&
    ['PREPARED','FENCING','SEALED','ROLLING_BACK','ROLLED_BACK'].includes(j.phase) &&
    Array.isArray(j.tasks) && Array.isArray(j.launchers) &&
    j.launchers.length === services.SERVICES.length, 'JOURNAL_INVALID');
  for (const s of services.SERVICES) {
    const l = j.launchers.find(x => x.id === s.id);
    check(l && l.relative === s.legacy &&
      (l.original_sha256 === null || /^[A-F0-9]{64}$/.test(l.original_sha256)) &&
      l.retired_sha256 === sha(stub(j.maintenance_id, s.id)), 'JOURNAL_INVALID');
  }
  const facts = { maintenance_id: j.maintenance_id, authorization_reference: j.authorization_reference,
    source_manifest_sha256: j.source_manifest_sha256, deployed_source_sha256: j.deployed_source_sha256,
    tasks: j.tasks, launchers: j.launchers };
  check(sha(JSON.stringify(facts)) === j.observation_sha256, 'JOURNAL_INVALID');
  return j;
}
function decideHandover(f) {
  const required = ['admission_closed', 'services_stopped', 'writers_stopped', 'source_unchanged',
    'artifacts_preserved', 'launchers_fenced', 'identity_matches'];
  const missing = required.filter(k => f?.[k] !== true);
  if (!['PLAN_UNKNOWN', 'BUILD_NOT_SENT', 'PROVIDER_SUCCESS_RUNNER_TIMEOUT'].includes(f?.evidence_kind))
    missing.push('evidence_kind');
  return { handover: !missing.length, missing, outcome: 'UNKNOWN', no_retry: true, release_old_lease: false };
}
function nativeDependencies() {
  return {
    services: () => require('./cutover-cli.js').processes(),
    cursor: () => require('./cursor-process-inventory.js').inspect(),
    inspectTask: require('./stopped-writer-evidence.js').inspectStoppedWriter,
    codeRoot: CODE_ROOT,
    registeredRoot: () => require('./workspace-registry.js').workspacePath('multiagent-loop')
  };
}
function certificate(root) {
  const c = read(certificateFile(root));
  if (!c) return null;
  const { certificate_sha256, ...body } = c;
  check(body.schema_version === 1 && body.kind === 'LEGACY_WRITER_HANDOVER_NO_RETRY' &&
    validId(body.maintenance_id) && body.no_retry === true && body.outcome === 'UNKNOWN' &&
    Array.isArray(body.tasks) && Array.isArray(body.launchers) &&
    sha(JSON.stringify(body)) === certificate_sha256, 'CERTIFICATE_INVALID');
  return c;
}
// A sealed certificate is useful for recovery only while every retained
// original remains readable and matches its content-addressed identity.
function assertPreserved(root, record) {
  const hashes = new Set();
  for (const launcher of record.launchers) if (launcher.original_sha256) hashes.add(launcher.original_sha256);
  for (const task of record.tasks) {
    for (const artifact of task.evidence.workspace_snapshot?.artifacts || [])
      if (artifact.sha256 !== 'ABSENT') hashes.add(artifact.sha256);
    for (const [key, hash] of Object.entries(task.evidence.sources))
      if (key !== 'workspace_snapshot') hashes.add(hash);
  }
  for (const hash of hashes) {
    const data = optional(blob(root, hash));
    check(data && sha(data) === hash, 'BACKUP_INVALID');
  }
}
function bound(root, tx) {
  const c = certificate(root);
  if (!c || !tx || c.maintenance_id !== tx.maintenance_id ||
      c.authorization_reference !== tx.authorization_reference ||
      c.certificate_sha256 !== tx.disaster_handover_sha256) return null;
  const j = readJournal(root);
  if (j?.phase !== 'SEALED' || j.certificate_sha256 !== c.certificate_sha256) return null;
  assertPreserved(root, c);
  for (const item of c.launchers) {
    const service = services.SERVICES.find(s => s.id === item.id);
    check(service && service.legacy === item.relative &&
      sha(bytes(path.join(root, service.legacy))) === sha(stub(c.maintenance_id, service.id)),
    'LAUNCH_FENCE_CHANGED');
  }
  for (const t of c.tasks) {
    check(sha(bytes(pool.leasePath(root, t.worker_id))) === t.lease_sha256 &&
      sha(bytes(pool.workspaceLockPath(root, t.workspace_path))) === t.lock_sha256,
    'OLD_AUTHORITY_CHANGED');
  }
  return c;
}
function assertNotQuarantined(root, token) {
  const c = certificate(root);
  if (c?.tasks.some(t => t.task_token === token)) check(false, 'TASK_FENCED_NO_RETRY');
}
function assertHandoverReady(root, tx) {
  const j = readJournal(root);
  if (!j || j.phase === 'ROLLED_BACK') return;
  check(j.phase === 'SEALED' && !!bound(root, tx), 'HANDOVER_INCOMPLETE');
}
function assertResumeAllowed(root, maintenanceId) {
  const j = readJournal(root);
  if (!j || j.phase === 'ROLLED_BACK') return;
  const tx = require('./runtime-maintenance-transaction.js').readTransaction(root, maintenanceId);
  assertHandoverReady(root, tx);
  check(tx?.cutover_verified_at && tx.maintenance_id === maintenanceId, 'CUTOVER_NOT_VERIFIED');
}
// A legacy process without a cooperative owner cannot be stopped by this
// protocol. Never substitute a process kill or an inferred PID identity.
function requestCooperativeStop(root, { maintenanceId, authorizationReference,
  serviceId, instanceId, rollbackRoot, confirmation }, deps = nativeDependencies()) {
  check(observer.IDS.has(serviceId) && validId(instanceId) &&
    confirmation === 'STOP_OBSERVER_' + instanceId, 'STOP_CONFIRMATION_REQUIRED');
  const tx = require('./runtime-maintenance-transaction.js').readTransaction(root, maintenanceId);
  const latch = q.readState(root);
  check(tx?.authorization_reference === authorizationReference && tx.phase === 'PREPARED_NOT_QUIESCENT' &&
    !tx.new_runtime_admission_opened_at && latch?.state === 'DRAINING' &&
    latch.maintenance_id === maintenanceId, 'ADMISSION_NOT_DRAINED');
  const inventory = deps.services();
  const rows = inventory?.services?.filter(s => s.id === serviceId) || [];
  check(inventory?.process_inventory_status === 'COMPLETE' && rows.length === 1 &&
    rows[0].probe_status === 'IDENTIFIED_RUNNING' && rows[0].from_repo === true &&
    !rows[0].from_other_root && rows[0].matching_processes === 1 &&
    Number.isInteger(rows[0].pid), 'STOP_OWNER_UNPROVEN');
  return observer.requestStop(root, serviceId, rows[0], instanceId, confirmation, rollbackRoot);
}
function stoppedServices(root, id, auth, deps) {
  check(validId(id) && /^[A-Z0-9][A-Z0-9._:-]{2,95}$/i.test(auth || ''), 'AUTHORIZATION_REQUIRED');
  const tx = require('./runtime-maintenance-transaction.js').readTransaction(root, id);
  const latch = q.inspect(root);
  check(tx?.authorization_reference === auth && tx.phase === 'PREPARED_NOT_QUIESCENT' &&
    !tx.new_runtime_admission_opened_at && !tx.cutover_verified_at &&
    latch.state === 'DRAINING' && latch.maintenance_id === id &&
    latch.admission_lock === 'ABSENT' && latch.shared_ui_lease === 'ABSENT' &&
    !latch.active_send_records && !latch.unreadable_send_records &&
    !latch.running_receiver_claims && !latch.unreadable_receiver_claims &&
    !latch.unreadable_send_intents && !latch.unmatched_send_intents && !latch.active_agy_executions &&
    !latch.unreadable_agy_executions, 'ADMISSION_NOT_DRAINED');
  const observed = deps.services();
  check(observed?.process_inventory_status === 'COMPLETE' &&
    JSON.stringify((observed.services || []).map(s => s.id).sort()) ===
    JSON.stringify(services.SERVICES.map(s => s.id).sort()) &&
    observed.services.every(s => s.probe_status === 'PROVEN_ABSENT'), 'SERVICE_STOP_NOT_PROVEN');
  check(require('./cursor-process-inventory.js').isQuiescent(deps.cursor()), 'CURSOR_STOP_NOT_PROVEN');
  const manifest = require('./runtime-maintenance-transaction.js').recordManifest(root);
  check(!manifest.unreadable && manifest.digest === tx.record_manifest_digest, 'SOURCE_CHANGED');
  const registered = deps.registeredRoot();
  check(registered && observer.sourceTree(registered) === observer.sourceTree(deps.codeRoot),
    'DEPLOYED_SOURCE_MISMATCH');
  return { tx, manifest, source: observer.sourceTree(registered) };
}
function preserveSources(root, task) {
  const token = task.task_token, at = (...p) => path.join(root, ...p);
  const record = dir => at(...dir.split('/'), token + '.json');
  const files = {
    task: record('tasks'), envelope: record('envelopes'), state: record('state'),
    runtime: record('state/dispatch-auto-runtime'), intent: record('state/dispatch-auto'),
    dispatch: record('dispatches'), review: record('reviews'), collection: record('collections'),
    preflight: record('state/agy-build-preflight'),
    archive: require('./cursor-wake-binding-store.js').forceArchivePath(root, token),
    journal: at('state', 'agy-cli', token + '.agent.json'),
    events: at('state', 'agy-cli', token + '.agent.events.jsonl'),
    worker_log: at('logs', 'dispatch-workers', token + '.log'),
    dispatch_intent: record('state/dispatch-auto'), dispatch_receipt: record('dispatches')
  };
  const sources = task.evidence.sources;
  if (sources.plan) {
    const collection = read(record('collections'));
    files.plan = sources.preflight ? at('state', 'agy-plans', token + '.plan.md') : collection?.plan_artifact?.path;
    check(typeof files.plan === 'string' && path.isAbsolute(files.plan), 'PLAN_SOURCE_MISSING');
  }
  for (const [key, expected] of Object.entries(sources)) {
    if (key === 'workspace_snapshot') continue; // canonical snapshot is embedded in the journal
    check(files[key] && /^[A-F0-9]{64}$/.test(expected), 'SOURCE_UNMAPPED');
    const data = bytes(files[key]);
    check(sha(data) === expected, 'SOURCE_CHANGED');
    publish(blob(root, expected), data, true);
  }
}
function observe(root, id, auth, deps = nativeDependencies(), journal = null) {
  const { manifest, source } = stoppedServices(root, id, auth, deps);
  const leases = fs.existsSync(pool.configPath(root)) ? pool.readLeases(root) : [];
  const locks = fs.existsSync(pool.configPath(root)) ? pool.readWorkspaceLocks(root) : [];
  check(locks.every(k => leases.some(l => l.worker_id === k.worker_id &&
    l.task_token === k.task_token && l.lease_epoch === k.lease_epoch)), 'ORPHAN_LOCK');
  const tasks = leases.map(l => {
    check(pool.verifyIdentity(root, { worker_id: l.worker_id, task_id: l.task_id,
      task_token: l.task_token, workspace_path: l.workspace_path, executor: l.executor }).ok && l.no_retry === true &&
      ['ACTIVE', 'UNKNOWN'].includes(l.state), 'IDENTITY_MISMATCH');
    const k = pool.readWorkspaceLock(root, l.workspace_path);
    check(k && k.worker_id === l.worker_id && k.task_token === l.task_token &&
      k.lease_epoch === l.lease_epoch && l.workspace_write_owner === l.worker_id, 'LOCK_MISMATCH');
    // The existing native evidence reader recognizes only independently proven
    // preflight rejection, archived Plan, or provider-success/runner-timeout.
    const e = deps.inspectTask(root, l, k, { workspaceScope: scope });
    const decision = stopped.decideStoppedWriter({ ...e, lease: l, lock: k, fence_verified: false });
    check(decision.eligible_for_fence === true, decision.code || 'STOP_NOT_PROVEN');
    return { task_id: l.task_id, task_token: l.task_token, worker_id: l.worker_id,
      controller_id: l.controller_id, workspace_id: l.workspace_id, workspace_path: l.workspace_path,
      lease_epoch: l.lease_epoch, identity_sha256: l.identity_sha256,
      lease_sha256: sha(bytes(pool.leasePath(root, l.worker_id))),
      lock_sha256: sha(bytes(pool.workspaceLockPath(root, l.workspace_path))),
      evidence: e, outcome: 'UNKNOWN', no_retry: true };
  }).sort((a,b) => a.task_token.localeCompare(b.task_token));
  const active = require('./runtime-path-scope.js').inspectActiveTasks(root, { transaction:
    require('./runtime-maintenance-transaction.js').readTransaction(root, id) });
  check(!active.errors.length && active.tasks.every(t => tasks.some(v =>
    v.task_token === t.task_token && (!t.task_id || v.task_id === t.task_id))), 'UNBOUND_ACTIVE_TASK');
  const launchers = services.SERVICES.map(s => {
    const data = optional(path.join(root, s.legacy));
    const current = data ? sha(data) : null;
    const retired = sha(stub(id, s.id));
    const prior = journal?.launchers.find(l => l.id === s.id);
    if (prior) check(current === prior.original_sha256 || current === retired, 'LAUNCHER_CHANGED');
    return { id: s.id, relative: s.legacy, original_sha256: prior ? prior.original_sha256 : current,
      retired_sha256: retired };
  });
  const facts = { maintenance_id: id, authorization_reference: auth, source_manifest_sha256: manifest.digest,
    deployed_source_sha256: source, tasks, launchers };
  return { ...facts, observation_sha256: sha(JSON.stringify(facts)) };
}
function prepare(root, { maintenanceId, authorizationReference, expectedSha, confirmation }, deps = nativeDependencies()) {
  check(confirmation === CONFIRM && /^[A-F0-9]{64}$/.test(expectedSha || ''), 'CONFIRMATION_REQUIRED');
  const lock = q.acquireMaintenanceControl(root, 'disaster-handover-prepare');
  try {
    const prior = readJournal(root);
    if (prior) {
      check(prior.maintenance_id === maintenanceId && prior.authorization_reference === authorizationReference &&
        prior.observation_sha256 === expectedSha && ['PREPARED','FENCING','SEALED'].includes(prior.phase),
      'JOURNAL_CONFLICT');
      return prior;
    }
    const f = observe(root, maintenanceId, authorizationReference, deps);
    check(f.observation_sha256 === expectedSha, 'CAS_MISMATCH');
    for (const l of f.launchers) if (l.original_sha256) {
      const data = bytes(path.join(root, l.relative));
      check(sha(data) === l.original_sha256, 'LAUNCHER_CHANGED');
      publish(blob(root, l.original_sha256), data, true);
    }
    for (const t of f.tasks) {
      preserveSources(root, t);
      for (const a of t.evidence.workspace_snapshot?.artifacts || []) {
        if (a.sha256 === 'ABSENT') continue;
        const data = bytes(scope.safeFile(t.workspace_path, a.path));
        check(sha(data) === a.sha256, 'ARTIFACT_CHANGED');
        publish(blob(root, a.sha256), data, true);
      }
    }
    check(observe(root, maintenanceId, authorizationReference, deps).observation_sha256 === expectedSha,
      'SOURCE_CHANGED');
    const j = { schema_version: 1, phase: 'PREPARED', ...f, prepared_at: new Date().toISOString() };
    save(root, j);
    return j;
  } finally { lock.release(); }
}
function seal(root, { maintenanceId, authorizationReference, expectedSha, confirmation }, deps = nativeDependencies()) {
  check(confirmation === CONFIRM, 'CONFIRMATION_REQUIRED');
  const lock = q.acquireMaintenanceControl(root, 'disaster-handover-seal');
  try {
    let j = readJournal(root);
    check(j && ['PREPARED','FENCING','SEALED'].includes(j.phase) &&
      j.maintenance_id === maintenanceId && j.authorization_reference === authorizationReference &&
      j.observation_sha256 === expectedSha, 'JOURNAL_MISMATCH');
    const txApi = require('./runtime-maintenance-transaction.js');
    let tx = txApi.readTransaction(root, maintenanceId);
    if (j.phase === 'SEALED') {
      check(bound(root, tx), 'CERTIFICATE_UNBOUND');
      return j;
    }
    check(observe(root, maintenanceId, authorizationReference, deps, j).observation_sha256 === expectedSha,
      'SOURCE_CHANGED');
    assertPreserved(root, j);
    j = { ...j, phase: 'FENCING' }; save(root, j);
    for (const l of j.launchers) {
      const file = path.join(root, l.relative), current = optional(file);
      if (current && sha(current) === l.retired_sha256) continue;
      check((current ? sha(current) : null) === l.original_sha256, 'LAUNCHER_CHANGED');
      publish(file, stub(maintenanceId, l.id));
      deps.afterLauncher?.(l.id); // deterministic fault injection in isolated tests
    }
    check(observe(root, maintenanceId, authorizationReference, deps, j).observation_sha256 === expectedSha,
      'SOURCE_CHANGED');
    for (const l of j.launchers)
      check(sha(bytes(path.join(root, l.relative))) === l.retired_sha256, 'LAUNCH_FENCE_CHANGED');
    for (const t of j.tasks) {
      const kinds = { LOCAL_BUILD_PREFLIGHT_REJECTED: 'BUILD_NOT_SENT',
        ARCHIVED_PLAN_UNKNOWN: 'PLAN_UNKNOWN', AGY_SUCCESS_RUNNER_TIMEOUT: 'PROVIDER_SUCCESS_RUNNER_TIMEOUT' };
      check(decideHandover({ admission_closed: true, services_stopped: true, writers_stopped: true,
        source_unchanged: true, artifacts_preserved: true, launchers_fenced: true, identity_matches: true,
        evidence_kind: kinds[t.evidence.evidence_kind] }).handover, 'PROOF_INCOMPLETE');
    }
    const body = { schema_version: 1, kind: 'LEGACY_WRITER_HANDOVER_NO_RETRY',
      maintenance_id: maintenanceId, authorization_reference: authorizationReference,
      outcome: 'UNKNOWN', no_retry: true, observation_sha256: expectedSha,
      source_manifest_sha256: j.source_manifest_sha256, deployed_source_sha256: j.deployed_source_sha256,
      tasks: j.tasks, launchers: j.launchers };
    const c = { ...body, certificate_sha256: sha(JSON.stringify(body)) };
    publish(certificateFile(root), Buffer.from(JSON.stringify(c)), true);
    tx = txApi.readTransaction(root, maintenanceId);
    check(tx.phase === 'PREPARED_NOT_QUIESCENT' && !tx.new_runtime_admission_opened_at &&
      (!tx.disaster_handover_sha256 || tx.disaster_handover_sha256 === c.certificate_sha256), 'TRANSACTION_CHANGED');
    q.writeAtomic(txApi.transactionPath(root, maintenanceId), { ...tx, disaster_handover_sha256: c.certificate_sha256 });
    j = { ...j, phase: 'SEALED', certificate_sha256: c.certificate_sha256 }; save(root, j);
    return j;
  } finally { lock.release(); }
}
function rollback(root, { maintenanceId, confirmation }, deps = nativeDependencies()) {
  check(confirmation === ROLLBACK, 'CONFIRMATION_REQUIRED');
  const lock = q.acquireMaintenanceControl(root, 'disaster-handover-rollback');
  try {
    let j = readJournal(root);
    check(j && j.maintenance_id === maintenanceId &&
      ['PREPARED','FENCING','SEALED','ROLLING_BACK','ROLLED_BACK'].includes(j.phase), 'JOURNAL_MISMATCH');
    if (j.phase === 'ROLLED_BACK') return j;
    const txApi = require('./runtime-maintenance-transaction.js');
    const tx = txApi.readTransaction(root, maintenanceId);
    check(tx && !tx.new_runtime_admission_opened_at && !tx.cutover_verified_at, 'ROLLBACK_BOUNDARY_PASSED');
    const latch = q.inspect(root);
    check(latch.state === 'DRAINING' && latch.maintenance_id === maintenanceId &&
      latch.admission_lock === 'ABSENT' && latch.shared_ui_lease === 'ABSENT' &&
      !latch.active_send_records && !latch.running_receiver_claims && !latch.active_agy_executions &&
      !latch.unreadable_send_records && !latch.unreadable_receiver_claims &&
      !latch.unreadable_send_intents && !latch.unreadable_agy_executions, 'ADMISSION_NOT_DRAINED');
    const p = deps.services();
    check(p?.process_inventory_status === 'COMPLETE' &&
      JSON.stringify((p.services || []).map(s => s.id).sort()) ===
      JSON.stringify(services.SERVICES.map(s => s.id).sort()) &&
      p.services.every(s => s.probe_status === 'PROVEN_ABSENT') &&
      require('./cursor-process-inventory.js').isQuiescent(deps.cursor()), 'SERVICE_STOP_NOT_PROVEN');
    for (const l of j.launchers) {
      const current = optional(path.join(root, l.relative));
      check((current ? sha(current) : null) === l.original_sha256 ||
        (current && sha(current) === l.retired_sha256), 'LAUNCHER_CHANGED');
      if (l.original_sha256) check(sha(bytes(blob(root, l.original_sha256))) === l.original_sha256, 'BACKUP_INVALID');
    }
    j = { ...j, phase: 'ROLLING_BACK' }; save(root, j);
    for (const l of j.launchers) {
      const file = path.join(root, l.relative), current = optional(file);
      if ((current ? sha(current) : null) === l.original_sha256) continue;
      if (l.original_sha256) publish(file, bytes(blob(root, l.original_sha256)));
      else fs.unlinkSync(file);
    }
    const c = certificate(root);
    if (c) {
      check(!tx.disaster_handover_sha256 || tx.disaster_handover_sha256 === c.certificate_sha256, 'TRANSACTION_CHANGED');
      publish(path.join(base(root), 'certificate.' + c.certificate_sha256 + '.rolled-back.json'),
        bytes(certificateFile(root)), true);
    }
    const { disaster_handover_sha256, ...prior } = tx;
    q.writeAtomic(txApi.transactionPath(root, maintenanceId), prior);
    if (c) fs.unlinkSync(certificateFile(root));
    j = { ...j, phase: 'ROLLED_BACK' }; save(root, j);
    return j;
  } finally { lock.release(); }
}
module.exports = { CONFIRM, ROLLBACK, decideHandover, observe, prepare, seal, rollback,
  certificate, bound, assertNotQuarantined, assertHandoverReady, assertResumeAllowed, requestCooperativeStop };
