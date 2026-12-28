'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const quiescence = require('../../src/core/runtime-quiescence.js');
const transaction = require('../../src/core/runtime-maintenance-transaction.js');
const cli = require('../../src/core/runtime-quiescence-cli.js');
const isolation = require('../../src/core/runtime-legacy-task-isolation.js');
const services = require('../../src/core/runtime-services.js').SERVICES;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const row of isolation.APPROVED_RECORDS) {
    fs.mkdirSync(path.join(root, 'state'), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', row.task_token + '.json'), JSON.stringify({
      task_id: row.task_id, task_token: row.task_token, state: row.state
    }) + '\n');
  }
  const ledgerDir = path.join(root, 'batch-ledgers');
  fs.mkdirSync(ledgerDir, { recursive: true });
  fs.writeFileSync(path.join(ledgerDir, 'LEGACY_ISOLATION_BATCH_01.json'), JSON.stringify({
    batch_id: 'LEGACY_ISOLATION_BATCH_01', status: 'OPEN',
    tasks: isolation.APPROVED_RECORDS.filter((row) => row.task_id).map((row) => ({
      task_id: row.task_id, task_token: row.task_token, state: row.state
    }))
  }) + '\n');
  return root;
}

function serviceProbe() {
  return { process_inventory_status: 'COMPLETE', services:
    services.map((service) => ({ id: service.id, probe_status: 'PROVEN_ABSENT' })) };
}
const cursorGone = () => ({ status: 'COMPLETE', process_count: 0, root_count: 0,
  descendant_process_count: 0, known_hook_process_count: 0, relevant_process_count: 0 });

function prepared(root) {
  const begun = quiescence.begin(root, { reason: 'APPROVED_CUTOVER' });
  transaction.prepare(root, { maintenanceId: begun.maintenance_id,
    authorizationReference: 'USER_APPROVED_EXACT_TEN', processProbe: serviceProbe });
  return begun.maintenance_id;
}

test('approved UIA readback scope matches the exact registered task token', () => {
  const row = isolation.APPROVED_RECORDS.find((item) => item.task_id === 'DOT-INFRA-36-UIA-READBACK-20261219-07');
  assert.deepEqual(row, {
    task_token: 'DOT_INFRA_36_UIA_READBACK_20261219_07',
    task_id: 'DOT-INFRA-36-UIA-READBACK-20261219-07',
    state: 'DISPATCHED'
  });
});

test('a fresh maintenance transaction can inherit the exact unchanged ten-row isolation proof', (t) => {
  const root = fixture(t);
  const priorId = quiescence.begin(root, { reason: 'APPROVED_CUTOVER' }).maintenance_id;
  transaction.prepare(root, { maintenanceId: priorId,
    authorizationReference: 'USER_APPROVED_EXACT_TEN', processProbe: serviceProbe });
  cli.main(['isolate-approved-legacy', priorId, 'USER_APPROVED_EXACT_TEN',
    'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'], root, serviceProbe, cursorGone);
  quiescence.resume(root, priorId);
  const isolationFile = isolation.filePath(root);
  const before = fs.readFileSync(isolationFile, 'utf8');
  const currentId = quiescence.begin(root, { reason: 'APPROVED_RUNTIME_CUTOVER' }).maintenance_id;
  const watchdog = path.join(root, 'state', 'controller-watchdog');
  fs.mkdirSync(watchdog, { recursive: true });
  const tracker = path.join(watchdog, 'tracker.json');
  fs.writeFileSync(tracker, '{"sample":1}\n');
  transaction.prepare(root, { maintenanceId: currentId,
    authorizationReference: 'USER_APPROVED_FRESH_CUTOVER', processProbe: serviceProbe });
  fs.writeFileSync(tracker, '{"sample":2}\n');
  const inherited = cli.main(['inherit-prior-legacy-isolation', currentId, 'USER_APPROVED_FRESH_CUTOVER',
    'INHERIT_PRIOR_EXACT_TEN_SCOPE_NO_RECORD_CHANGES'], root, serviceProbe, cursorGone);
  assert.equal(inherited.inherited, true);
  assert.equal(inherited.inherited_by_maintenance_id, currentId);
  assert.equal(inherited.records_modified, false);
  assert.equal(inherited.reconciled_volatile_records, 1);
  assert.equal(fs.readFileSync(isolationFile, 'utf8'), before);
  const inheritedTransaction = transaction.readTransaction(root, currentId);
  assert.equal(isolation.isBoundForTransaction(root, inheritedTransaction), true);
  assert.equal(inheritedTransaction.post_snapshot_reconciliations[0].reason, 'KNOWN_WATCHDOG_TELEMETRY_ONLY');
  assert.equal(inheritedTransaction.post_snapshot_reconciliations[0].no_task_or_intent_mutation, true);
  const plan = cli.main(['migration-plan'], root, serviceProbe, cursorGone);
  assert.equal(plan.ready_to_migrate, true, JSON.stringify(plan.blockers));
});

test('inheritance refuses a live Cursor process when no task-generation proof exists', (t) => {
  const root = fixture(t);
  const priorId = quiescence.begin(root, { reason: 'APPROVED_CUTOVER' }).maintenance_id;
  transaction.prepare(root, { maintenanceId: priorId,
    authorizationReference: 'USER_APPROVED_EXACT_TEN', processProbe: serviceProbe });
  cli.main(['isolate-approved-legacy', priorId, 'USER_APPROVED_EXACT_TEN',
    'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'], root, serviceProbe, cursorGone);
  quiescence.resume(root, priorId);
  const currentId = quiescence.begin(root, { reason: 'APPROVED_RUNTIME_CUTOVER' }).maintenance_id;
  transaction.prepare(root, { maintenanceId: currentId,
    authorizationReference: 'USER_APPROVED_FRESH_CUTOVER', processProbe: serviceProbe });
  const present = () => ({ status: 'COMPLETE', process_count: 1, root_count: 1,
    descendant_process_count: 0, known_hook_process_count: 0, relevant_process_count: 1 });
  assert.throws(() => cli.main(['inherit-prior-legacy-isolation', currentId, 'USER_APPROVED_FRESH_CUTOVER',
    'INHERIT_PRIOR_EXACT_TEN_SCOPE_NO_RECORD_CHANGES'], root, serviceProbe, present),
  /MAINTENANCE_CURSOR_GENERATION_NOT_QUIESCENT/);
  assert.equal(isolation.read(root).record.maintenance_id, priorId);
});
test('formal maintenance CLI isolates only the exact ten after all current writers are proven absent', (t) => {
  const root = fixture(t);
  const sourceFiles = isolation.APPROVED_RECORDS.map((row) => {
    const file = path.join(root, 'state', row.task_token + '.json');
    return [file, fs.readFileSync(file, 'utf8')];
  });
  const intentDir = path.join(root, 'state', 'dispatch-auto');
  fs.mkdirSync(intentDir, { recursive: true });
  const intentSnapshots = new Map();
  for (let index = 0; index < 99; index++) {
    const token = `UNKNOWN_OLD_INTENT_${String(index + 1).padStart(2, '0')}`;
    const intent = path.join(intentDir, token + '.json');
    const intentBytes = JSON.stringify({ status: 'SEND_INTENT_NO_AUTO_RETRY', task_token: token,
      legacy_marker: `preserve-${index + 1}` }) + '\n';
    fs.writeFileSync(intent, intentBytes);
    intentSnapshots.set(intent, intentBytes);
  }
  const maintenanceId = quiescence.begin(root, { reason: 'APPROVED_CUTOVER' }).maintenance_id;
  transaction.prepare(root, { maintenanceId, authorizationReference: 'USER_APPROVED_EXACT_TEN', processProbe: serviceProbe });
  const args = ['isolate-approved-legacy', maintenanceId, 'USER_APPROVED_EXACT_TEN', 'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'];
  const record = cli.main(args, root,
    serviceProbe, cursorGone);
  assert.equal(record.kind, 'OPERATOR_LEGACY_TASK_ISOLATION');
  assert.equal(record.delivery_outcome, 'UNKNOWN');
  assert.equal(record.no_retry, true);
  assert.equal(runtimeTaskCount(root), 0);
  for (const [file, bytes] of sourceFiles) assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  for (const [intent, intentBytes] of intentSnapshots) {
    assert.equal(fs.readFileSync(intent, 'utf8'), intentBytes, `legacy intent changed: ${path.basename(intent)}`);
  }
  assert.equal(isolation.read(root).status, 'VALID');
  const plan = cli.main(['migration-plan'], root, serviceProbe,
    cursorGone);
  assert.equal(plan.ready_to_migrate, true, JSON.stringify(plan.blockers));
  assert.equal(plan.legacy_intents.unmatched, 99);
  assert.equal(plan.legacy_intents.treatment, 'PRESERVE_UNCHANGED_UNKNOWN_NO_RETRY');
  const again = cli.main(args, root,
    serviceProbe, cursorGone);
  assert.equal(again.idempotent, true);
  const txFile = transaction.transactionPath(root, maintenanceId);
  const txBytes = fs.readFileSync(txFile, 'utf8');
  const tx = JSON.parse(txBytes);
  const unbound = { ...tx, authorization_reference_status: 'RECORDED_NOT_INDEPENDENTLY_VERIFIED' };
  delete unbound.legacy_task_isolation_sha256;
  fs.writeFileSync(txFile, JSON.stringify(unbound) + '\n');
  const taskScan = require('../../src/core/runtime-path-scope.js').inspectActiveTasks(root);
  assert.equal(taskScan.count, isolation.APPROVED_RECORDS.length);
  assert.ok(taskScan.errors.includes('LEGACY_TASK_ISOLATION_TRANSACTION_UNBOUND'));
  assert.equal(isolation.isTokenIsolated(root, isolation.APPROVED_RECORDS[0].task_token), false);
  assert.throws(() => cli.main(args, root, serviceProbe,
    () => ({ ...cursorGone(), process_count: 1, root_count: 1, relevant_process_count: 1 })),
  /MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT/);
  fs.writeFileSync(txFile, txBytes);
  const inspection = transaction.inspect(root, { maintenanceId, processProbe: serviceProbe,
    cursorProcessProbe: cursorGone });
  assert.equal(inspection.ready_to_migrate, true);
  assert.equal(inspection.authorization_scope_verified, true);
  assert.equal(inspection.cursor_write_stop_proven, true);
  const stopProof = cli.main(['pre-stop', maintenanceId], root, serviceProbe,
    cursorGone);
  assert.equal(stopProof.stage, 'PRE_STOP_PROVEN');
  assert.deepEqual(stopProof.side_effects, []);
  const partialStartup = () => ({ process_inventory_status: 'COMPLETE', services:
    services.map((service, index) => index === 0
      ? { id: service.id, probe_status: 'IDENTIFIED_RUNNING', from_repo: true,
        matching_processes: 1, pid: 3999, runtime_version: { status: 'UNKNOWN' } }
      : { id: service.id, probe_status: 'PROVEN_ABSENT' }) });
  const recovery = cli.main(['transaction-start-preflight', maintenanceId], root,
    partialStartup, cursorGone);
  assert.equal(recovery.stage, 'START_OR_RESUME_REPOSITORY_SERVICES');
  assert.equal(recovery.services.filter(row => row.status === 'IDENTIFIED_RUNNING').length, 1);
  const startedServices = () => ({ process_inventory_status: 'COMPLETE', services:
    services.map((service, index) => ({ id: service.id, probe_status: 'IDENTIFIED_RUNNING',
      from_repo: true, matching_processes: 1, pid: 4000 + index,
      runtime_version: { status: 'VERIFIED_LOADED_SOURCE_MATCH', instance_id: `instance-${index}` } })) });
  assert.throws(() => transaction.verifyStarted(root, { maintenanceId,
    processProbe: serviceProbe,
    cursorProcessProbe: cursorGone }),
  /NEW_RUNTIME_REPOSITORY_SERVICES_NOT_VERIFIED/);
  const startProof = transaction.verifyStarted(root, { maintenanceId,
    processProbe: startedServices,
    cursorProcessProbe: cursorGone });
  assert.equal(startProof.stage, 'NEW_RUNTIME_VERIFIED_ADMISSION_STILL_CLOSED');
  assert.equal(startProof.services.length, services.length);
  assert.equal(quiescence.inspect(root).state, 'DRAINING');
  assert.equal(cli.main(['resume', maintenanceId], root, startedServices, cursorGone).state, 'OPEN');
  const ensure = cli.main(['ensure-preflight', maintenanceId], root, startedServices, cursorGone);
  assert.equal(ensure.ready_to_ensure, true);
  assert.equal(ensure.preserved_unmatched_intents, 99);
  const legacyProcess = () => ({ ...startedServices(), services: startedServices().services.map((row, index) =>
    index === 0 ? { ...row, from_repo: false } : row) });
  assert.throws(() => cli.main(['ensure-preflight', maintenanceId], root, legacyProcess, cursorGone),
    /RUNTIME_ENSURE_LEGACY_OR_AMBIGUOUS_SERVICE_PRESENT/);
  fs.writeFileSync(path.join(root, 'state', 'DOT_NEW_RUN.json'), JSON.stringify({
    task_id: 'DOT-NEW-RUN', task_token: 'DOT_NEW_RUN', state: 'DISPATCHED'
  }) + '\n');
  assert.equal(cli.main(['ensure-preflight', maintenanceId], root, startedServices, cursorGone).active_tasks, 1,
    'service ensure must remain available while a valid new task is active');
});

test('isolation fails closed for a remaining Cursor process or changed task scope', (t) => {
  const root = fixture(t);
  const maintenanceId = prepared(root);
  const present = () => ({ ...cursorGone(), process_count: 1, root_count: 1, relevant_process_count: 1 });
  const args = ['isolate-approved-legacy', maintenanceId, 'USER_APPROVED_EXACT_TEN', 'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'];
  const detachedHook = () => ({ ...cursorGone(), known_hook_process_count: 1, relevant_process_count: 1 });
  assert.throws(() => cli.main(args, root, serviceProbe, detachedHook),
    /MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT/);
  assert.throws(() => cli.main(args, root,
    serviceProbe, present), /MAINTENANCE_CURSOR_PROCESS_TREE_NOT_PROVEN_ABSENT/);
  assert.equal(isolation.read(root).status, 'ABSENT');
  const extra = path.join(root, 'state', 'EXTRA_TASK_TOKEN.json');
  fs.writeFileSync(extra, JSON.stringify({ task_token: 'EXTRA_TASK_TOKEN', state: 'DISPATCHED' }));
  assert.throws(() => cli.main(args, root,
    serviceProbe, cursorGone), /LEGACY_TASK_SCOPE_MISMATCH/);
  assert.equal(isolation.read(root).status, 'ABSENT');
});

test('isolation refuses active services, missing authorization, and changed baseline', (t) => {
  const root = fixture(t);
  const maintenanceId = prepared(root);
  const activeServices = () => ({ process_inventory_status: 'COMPLETE', services:
    services.map((service, index) => ({ id: service.id,
      probe_status: index === 0 ? 'IDENTIFIED_RUNNING' : 'PROVEN_ABSENT' })) });
  const args = ['isolate-approved-legacy', maintenanceId, 'USER_APPROVED_EXACT_TEN', 'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'];
  assert.throws(() => cli.main(args, root,
    activeServices, cursorGone), /MAINTENANCE_REGISTERED_SERVICES_NOT_PROVEN_STOPPED/);
  assert.equal(isolation.read(root).status, 'ABSENT');
  const source = path.join(root, 'state', isolation.APPROVED_RECORDS[0].task_token + '.json');
  fs.appendFileSync(source, ' ');
  assert.throws(() => cli.main(args, root,
    serviceProbe, cursorGone), /MAINTENANCE_RECORD_SNAPSHOT_CHANGED/);
  assert.equal(isolation.read(root).status, 'ABSENT');
});

function runtimeTaskCount(root) {
  return require('../../src/core/runtime-path-scope.js').inspectActiveTasks(root).count;
}

test('inheritance verifies every intervening transaction without rewriting the original isolation', t=>{
 const root=fixture(t);
 const original=quiescence.begin(root,{reason:'APPROVED_CUTOVER'}).maintenance_id;
 transaction.prepare(root,{maintenanceId:original,authorizationReference:'USER_APPROVED_EXACT_TEN',processProbe:serviceProbe});
 cli.main(['isolate-approved-legacy',original,'USER_APPROVED_EXACT_TEN',
  'USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY'],root,serviceProbe,cursorGone);
 const bytes=fs.readFileSync(isolation.filePath(root),'utf8');
 quiescence.resume(root,original);
 const inherit=()=>{
  const id=quiescence.begin(root,{reason:'APPROVED_RUNTIME_CUTOVER'}).maintenance_id;
  transaction.prepare(root,{maintenanceId:id,authorizationReference:'USER_APPROVED_FRESH_CUTOVER',processProbe:serviceProbe});
  cli.main(['inherit-prior-legacy-isolation',id,'USER_APPROVED_FRESH_CUTOVER',
   'INHERIT_PRIOR_EXACT_TEN_SCOPE_NO_RECORD_CHANGES'],root,serviceProbe,cursorGone);
  return id;
 };
 const middle=inherit();quiescence.resume(root,middle);
 const last=inherit(),row=transaction.readTransaction(root,last);
 assert.equal(isolation.isBoundForTransaction(root,row),true);
 assert.equal(fs.readFileSync(isolation.filePath(root),'utf8'),bytes);
 const middleFile=path.join(root,'state','runtime-maintenance-transactions',middle+'.json');
 const damaged=JSON.parse(fs.readFileSync(middleFile,'utf8'));
 damaged.legacy_task_isolation_sha256='0'.repeat(64);
 fs.writeFileSync(middleFile,JSON.stringify(damaged));
 assert.equal(isolation.isBoundForTransaction(root,row),false);
});

test('maintenance snapshots exclude only registered observer attestation files', t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'observer-snapshot-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'state','runtime-observer-ownership');fs.mkdirSync(dir,{recursive:true});
 const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 for(const name of ['controller-activity-watchdog.owner.json','late-handoff-reconciler.'+id+'.version.json',
  'long-running-watch.'+id+'.stopped.json','unknown.owner.json','controller-activity-watchdog.user.json'])
  fs.writeFileSync(path.join(dir,name),'{}');
  const manifest=require('../../src/core/runtime-maintenance-transaction.js').recordManifest(root);
 assert.equal(manifest.unreadable,0);
 assert.equal(manifest.records.length,2);
});

test('original exact-ten stays unchanged while supplemental proof inspects live, rejects asserted status, and binds verified proof by hash', (t) => {
 const root = fixture(t);
 const crypto = require('node:crypto');
 const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
 const put = (rel, val) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const bytes = Buffer.from(typeof val === 'string' ? val : JSON.stringify(val));
  fs.writeFileSync(f, bytes);
  return { present: true, size_bytes: bytes.length, sha256: sha(bytes) };
 };

 const exactTenBefore = JSON.stringify(isolation.APPROVED_RECORDS);
 const unprovable0333 = 'DOT_HIST_UNPROVABLE_0333';
 const unprovable0439 = 'DOT_HIST_UNARCHIVE_0439';
 const provable1415 = 'DOT_HIST_CHILD_EXIT_1415';
 put('state/' + unprovable0333 + '.json', { task_id: 'DOT-0333', task_token: unprovable0333, state: 'DISPATCHED' });
 put('state/' + unprovable0439 + '.json', { task_id: 'DOT-0439', task_token: unprovable0439, state: 'DISPATCHED' });
 put('state/dispatch-auto/' + unprovable0439 + '.json', { task_id: 'DOT-0439', task_token: unprovable0439, status: 'SEND_INTENT_NO_AUTO_RETRY' });
 put('state/dispatch-auto-runtime/' + unprovable0439 + '.json', { task_id: 'DOT-0439', task_token: unprovable0439, status: 'RUNNER_RUNNING', no_retry: true, runner_pid: 43901 });

 put('state/' + provable1415 + '.json', { task_id: 'DOT-1415', task_token: provable1415, state: 'DISPATCHED' });
 const sources1415 = {
  task: put('tasks/' + provable1415 + '.json', { task_id: 'DOT-1415', task_token: provable1415 }),
  dispatch_intent: put('state/dispatch-auto/' + provable1415 + '.json', { task_id: 'DOT-1415', task_token: provable1415, status: 'SEND_INTENT_NO_AUTO_RETRY' }),
  runtime: put('state/dispatch-auto-runtime/' + provable1415 + '.json', { task_id: 'DOT-1415', task_token: provable1415, status: 'CHILD_EXITED_WITHOUT_RECEIPT', no_retry: true, runner_pid: 14151 }),
  dispatch_receipt: { present: false }
 };
 put('state/cursor-wake-binding-archives/' + provable1415 + '.json', {
  schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY', task_id: 'DOT-1415', task_token: provable1415,
  workspace: 'ws', delivery_outcome: 'UNKNOWN', no_retry: true, archived_at: '2026-12-28T00:00:00.000Z',
  authorization: { source: 'USER_DIRECT', confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
  operator_observation: { status: 'USER_CONFIRMED_STOPPED' },
  source_snapshot: { conversation_bound: false, generation_bound: false, occupancy: { matching_task_process_count: 0 }, sources: sources1415 }
 });

 // Collect read-only evidence while services are still running.
 const activeScan = require('../../src/core/runtime-path-scope.js').inspectActiveTasks(root);
 const checks = { inventory: () => ({ complete: true, matches: 0 }), signalAbsent: () => true, taskProcessAbsent: () => true };
 const report = isolation.collectSupplementalEvidence(root, activeScan, { archivedSendChecks: checks });
 assert.deepEqual(report.provable_tokens, [provable1415]);
 const blockedMap = new Map(report.blocked.map((b) => [b.task_token, b.reason_code]));
 assert.equal(blockedMap.get(unprovable0333), 'ASSERTED_STATUS_NOT_STOP_PROOF');
 assert.equal(blockedMap.get(unprovable0439), 'MISSING_ARCHIVE');

 const begun = quiescence.begin(root, { reason: 'APPROVED_CUTOVER' }).maintenance_id;
 transaction.prepare(root, { maintenanceId: begun, authorizationReference: 'USER_APPROVED_SUPP', processProbe: serviceProbe });
 assert.throws(() => transaction.recordSupplementalProof(root, {
  maintenanceId: begun, authorizationReference: 'USER_APPROVED_SUPP',
  confirmation: 'RECORD_VERIFIED_SUPPLEMENTAL_TASK_PROOF_NO_RECORD_CHANGES',
  taskToken: unprovable0333, archivedSendChecks: checks
 }), /SUPPLEMENTAL_TASK_PROOF_NOT_VERIFIED:ASSERTED_STATUS_NOT_STOP_PROOF/);
 assert.throws(() => transaction.recordSupplementalProof(root, {
  maintenanceId: begun, authorizationReference: 'USER_APPROVED_SUPP',
  confirmation: 'RECORD_VERIFIED_SUPPLEMENTAL_TASK_PROOF_NO_RECORD_CHANGES',
  taskToken: unprovable0439, archivedSendChecks: checks
 }), /SUPPLEMENTAL_TASK_PROOF_NOT_VERIFIED:MISSING_ARCHIVE/);

 const state1415Before = fs.readFileSync(path.join(root, 'state', provable1415 + '.json'), 'utf8');
 const bound = transaction.recordSupplementalProof(root, {
  maintenanceId: begun, authorizationReference: 'USER_APPROVED_SUPP',
  confirmation: 'RECORD_VERIFIED_SUPPLEMENTAL_TASK_PROOF_NO_RECORD_CHANGES',
  taskToken: provable1415, archivedSendChecks: checks
 });
 assert.equal(bound.bound, true);
 assert.equal(bound.records_modified, false);
 assert.equal(fs.readFileSync(path.join(root, 'state', provable1415 + '.json'), 'utf8'), state1415Before);
 assert.equal(JSON.stringify(isolation.APPROVED_RECORDS), exactTenBefore);

 const tx = transaction.readTransaction(root, begun);
 assert.equal(isolation.verifiedSupplementalTokensForTransaction(root, tx, { archivedSendChecks: checks }).has(provable1415), true);
 // Tampered hash or live process fails closed.
 const tampered = { ...tx, supplemental_proof_digests: { [provable1415]: '0'.repeat(64) } };
 assert.equal(isolation.verifiedSupplementalTokensForTransaction(root, tampered, { archivedSendChecks: checks }).has(provable1415), false);
 assert.equal(isolation.verifiedSupplementalTokensForTransaction(root, tx, {
  archivedSendChecks: { ...checks, signalAbsent: () => false }
 }).has(provable1415), false);
 assert.equal(fs.existsSync(path.join(root, 'events')), false);
});
