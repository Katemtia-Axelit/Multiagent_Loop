'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cp=require('node:child_process');
const crypto=require('node:crypto');

const quiescence=require('../../src/core/runtime-quiescence.js');
const cli=require('../../src/core/runtime-quiescence-cli.js');
const maintenanceTransaction=require('../../src/core/runtime-maintenance-transaction.js');
const runtimePathScope=require('../../src/core/runtime-path-scope.js');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-quiescence-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return root;
}

test('a maintenance latch closes admission and exact resume reopens it',t=>{
 const root=fixture(t);
 assert.equal(quiescence.inspect(root).admission,'OPEN');
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 assert.equal(begun.state,'DRAINING');
 assert.throws(()=>quiescence.withAdmission(root,'test',()=>true),/RUNTIME_QUIESCING_NO_SEND/);
 assert.throws(()=>quiescence.resume(root,'wrong-id'),/RUNTIME_QUIESCENCE_ID_MISMATCH/);
 const resumed=quiescence.resume(root,begun.maintenance_id);
 assert.equal(resumed.state,'OPEN');
 assert.equal(quiescence.withAdmission(root,'test',()=>true),true);
});

test('a new maintenance id explicitly supersedes but preserves the prior transaction record', t => {
 const root=fixture(t);
 const first=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 maintenanceTransaction.prepare(root,{maintenanceId:first.maintenance_id,
  authorizationReference:'TEST_APPROVED',processProbe:()=>({process_inventory_status:'COMPLETE',services:[]})});
 quiescence.resume(root,first.maintenance_id);
 const priorFile=maintenanceTransaction.transactionPath(root,first.maintenance_id);
 const priorBytes=fs.readFileSync(priorFile,'utf8');
 const second=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 assert.notEqual(second.maintenance_id,first.maintenance_id);
 assert.equal(second.supersedes_maintenance_id,first.maintenance_id);
 assert.equal(second.superseded_transaction_disposition,'PRESERVED_AS_NONCURRENT_REQUIRES_INSPECTION');
 assert.equal(fs.readFileSync(priorFile,'utf8'),priorBytes);
});

test('maintenance closes admission while an already admitted operation remains visible',t=>{
 const root=fixture(t);
 const lease=quiescence.acquireAdmission(root,'test-run');
 try{
  const begun=quiescence.begin(root,{reason:'CUTOVER',operator:'test'});
  const status=quiescence.inspect(root);
  assert.equal(status.maintenance_id,begun.maintenance_id);
  assert.equal(status.admission,'CLOSED');
  assert.equal(status.admission_lock,'PRESENT_UNKNOWN_LIVE_OR_STALE');
  assert.equal(status.updated_source_admission_drained,false);
  assert.throws(()=>quiescence.acquireAdmission(root,'new-run'),/RUNTIME_ADMISSION_BUSY/);
 }finally{lease.release();}
 assert.equal(quiescence.inspect(root).admission_lock,'ABSENT');
 assert.equal(quiescence.inspect(root).updated_source_admission_drained,true);
 assert.throws(()=>quiescence.acquireAdmission(root,'new-run'),/RUNTIME_QUIESCING_NO_SEND/);
});

test('quiescence status never claims Cursor write-stop without supported evidence',t=>{
 const root=fixture(t);
 quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const status=cli.main(['status'],root,()=>({services:[],process_inventory_status:'COMPLETE'}));
 assert.equal(status.cursor_writes,'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF');
 assert.equal(status.cutover_ready,false);
 assert.equal(status.task_dispatch_gate,'CLOSED_MAINTENANCE');
 assert.equal(status.task_preflight_required,true);
 assert.equal(status.updated_source_admission_drained,true);
 assert.equal(status.legacy_services_gate_aware,false);
});

test('quiescence status distinguishes open task admission from task-specific preflight',t=>{
 const root=fixture(t);
 let status=quiescence.inspect(root);
 assert.equal(status.task_dispatch_gate,'OPEN_TASK_PREFLIGHT_REQUIRED');
 assert.equal(status.task_preflight_required,true);
 const lease=quiescence.acquireAdmission(root,'preflight-status-test');
 try{
  status=quiescence.inspect(root);
  assert.equal(status.task_dispatch_gate,'BUSY_OR_UNKNOWN');
 }finally{lease.release()}
 assert.equal(quiescence.inspect(root).task_dispatch_gate,'OPEN_TASK_PREFLIGHT_REQUIRED');
});

test('shared UI lease probe distinguishes missing, readable, locked, and unavailable evidence',t=>{
 const root=fixture(t);
 assert.equal(quiescence.probeSharedUiLease(root,{platform:'win32'}),'ABSENT');
 fs.writeFileSync(path.join(root,'dispatch-ui.lock'),'metadata');
 assert.equal(quiescence.probeSharedUiLease(root,{platform:'win32'}),'ABSENT');
 const locked=quiescence.probeSharedUiLease(root,{platform:'win32',openSync:()=>{const e=Error('sharing');e.code='EBUSY';throw e;}});
 assert.equal(locked,'HELD_OR_ACCESS_DENIED');
 assert.equal(quiescence.probeSharedUiLease(root,{platform:'linux'}),'UNKNOWN_PLATFORM_FILESHARE_CONTRACT');
});

test('an observed active send or receiver claim keeps the drain incomplete',t=>{
 const root=fixture(t);
 const runtime=path.join(root,'state','dispatch-auto-runtime','RUNNER_TOKEN_EXAMPLE.json');
 fs.mkdirSync(path.dirname(runtime),{recursive:true});
 fs.writeFileSync(runtime,JSON.stringify({status:'RUNNER_RUNNING'}));
 const claims=path.join(root,'state','cursor-wake-event-claims','claim.json');
 fs.mkdirSync(path.dirname(claims),{recursive:true});
 fs.writeFileSync(claims,JSON.stringify({status:'WAKE_RECEIVER_RUNNING_NO_RETRY'}));
 quiescence.begin(root,{reason:'PLANNED_CUTOVER'});
 const status=quiescence.inspect(root);
 assert.equal(status.active_send_records,1);
 assert.equal(status.running_receiver_claims,1);
 assert.equal(status.updated_source_admission_drained,false);
});

test('an unmatched durable send intent keeps the drain incomplete',t=>{
 const root=fixture(t);
 const file=path.join(root,'state','dispatch-auto','TOKEN_QUIESCENCE_TEST.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({task_id:'DOT-INFRA-Q-TEST',task_token:'TOKEN_QUIESCENCE_TEST',
  status:'SEND_INTENT_NO_AUTO_RETRY'}));
 quiescence.begin(root,{reason:'PLANNED_CUTOVER'});
 const status=quiescence.inspect(root);
 assert.equal(status.send_intent_records,1);
 assert.equal(status.unmatched_send_intents,1);
 assert.equal(status.updated_source_admission_drained,false);
});

test('cutover scope blocks a task runtime or unmatched intent even when the task scan is empty',t=>{
 const root=fixture(t),codeRoot=path.join(root,'repo'),dataRoot=path.join(root,'runtime');
 const hookFile=path.join(codeRoot,'.cursor','hooks.json');
 fs.mkdirSync(path.dirname(hookFile),{recursive:true});
 fs.mkdirSync(path.join(dataRoot,'state','dispatch-auto'),{recursive:true});
 fs.mkdirSync(path.join(dataRoot,'state','dispatch-auto-runtime'),{recursive:true});
 fs.writeFileSync(hookFile,JSON.stringify({hooks:{afterAgentResponse:[{command:'node src/watchers/cursor-hook-wake-consumer.js'}]}}));
 fs.writeFileSync(path.join(dataRoot,'state','dispatch-auto','TOKEN_QUIESCENCE_SCOPE.json'),JSON.stringify({
  task_id:'DOT-INFRA-Q-TEST',task_token:'TOKEN_QUIESCENCE_SCOPE',status:'SEND_INTENT_NO_AUTO_RETRY'}));
 const report=runtimePathScope.inspectRuntimePathScope({codeRoot,dataRoot,traceRoot:path.join(root,'traces'),
  projectsRoot:path.join(root,'projects'),hookFile,services:[],binding:null,
  activeTasks:{count:0,by_state:{},errors:[]}});
 assert.ok(report.errors.includes('RUNTIME_WORK_IN_FLIGHT'));
});

test('a malformed maintenance record fails closed',t=>{
 const root=fixture(t);
 const file=quiescence.statePath(root);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,'not-json');
 assert.throws(()=>quiescence.withAdmission(root,'test',()=>true),/RUNTIME_QUIESCENCE_RECORD_INVALID/);
});

test('the supported CLI exposes read status, explicit begin and exact-id resume',t=>{
 const root=fixture(t);
 const probe=()=>({process_inventory_status:'INCOMPLETE',services:[{id:'a',pid:null,running:false,from_repo:null,probe_status:'UNKNOWN',matching_processes:0,command_line:'private'}]});
 const initial=cli.main(['status'],root,probe);
 assert.equal(initial.state,'OPEN');
 assert.equal(initial.service_probe_status,'INCOMPLETE');
 assert.equal(initial.legacy_services_stopped,false);
 assert.equal(initial.legacy_services[0].probe_status,'UNKNOWN');
 assert.equal(initial.process_inventory_status,'INCOMPLETE');
 assert.equal(initial.legacy_services[0].matching_processes,0);
 assert.equal(Object.hasOwn(initial.legacy_services[0],'command_line'),false);
 const begun=cli.main(['begin','PLANNED_CUTOVER'],root,probe);
 assert.equal(begun.state,'DRAINING');
 assert.equal(cli.main(['status'],root,probe).maintenance_id,begun.maintenance_id);
 assert.equal(cli.main(['resume',begun.maintenance_id],root,probe).state,'OPEN');
 assert.throws(()=>cli.main(['resume','wrong'],root,probe),/RUNTIME_NOT_QUIESCING/);
});

test('missing service evidence cannot be mistaken for a verified stopped service',t=>{
 const root=fixture(t);
 const probe=()=>({services:[
  {id:'a',pid:null,running:false,from_repo:null,probe_status:'PROVEN_ABSENT'},
  {id:'b',pid:null,running:false,from_repo:null,probe_status:'UNKNOWN'}
 ]});
 const status=cli.main(['status'],root,probe);
 assert.equal(status.service_probe_status,'INCOMPLETE');
 assert.equal(status.legacy_services_stopped,false);
 assert.equal(status.legacy_services[1].probe_status,'UNKNOWN');
});

test('migration dry plan preserves unmatched intents and cannot turn missing evidence into readiness',t=>{
 const root=fixture(t);
 const intentDir=path.join(root,'state','dispatch-auto');
 fs.mkdirSync(intentDir,{recursive:true});
 const intentFile=path.join(intentDir,'TOKEN_MIGRATION_UNKNOWN.json');
 const original='{"task_id":"DOT-INFRA-MIGRATION-TEST","task_token":"TOKEN_MIGRATION_UNKNOWN","status":"SEND_INTENT_NO_AUTO_RETRY"}\n';
 fs.writeFileSync(intentFile,original);
 const plan=cli.main(['migration-plan'],root,()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))}));
 assert.equal(plan.mode,'READ_ONLY_DRY_PLAN');
 assert.equal(plan.ready_to_migrate,false);
 assert.ok(plan.blockers.includes('MAINTENANCE_LATCH_NOT_DRAINING'));
 assert.ok(plan.blockers.includes('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN'));
 assert.ok(plan.blockers.includes('LATE_EVENT_FENCE_NOT_PROVEN'));
 assert.equal(plan.evidence.late_event_fence,'HOOK_ADAPTER_CONFIGURED_BUT_ACTIVE_TASK_GENERATION_FENCE_UNVERIFIED');
 assert.equal(plan.legacy_intents.total,1);
 assert.equal(plan.legacy_intents.unmatched,1);
 assert.equal(plan.legacy_intents.per_record_mutation_required,false);
 assert.equal(plan.legacy_intents.treatment,'PRESERVE_UNCHANGED_UNKNOWN_NO_RETRY');
 assert.equal(fs.readFileSync(intentFile,'utf8'),original);
 assert.equal(fs.existsSync(quiescence.statePath(root)),false,'dry plan must not create a maintenance latch');
 assert.deepEqual(plan.side_effects,[]);
});

test('migration dry plan requires a complete process inventory and reports unreadable intent evidence',t=>{
 const root=fixture(t);
 const intentDir=path.join(root,'state','dispatch-auto');
 fs.mkdirSync(intentDir,{recursive:true});
 fs.writeFileSync(path.join(intentDir,'BROKEN.json'),'{');
 const plan=cli.main(['migration-plan'],root,()=>({process_inventory_status:'INCOMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))}));
 assert.equal(plan.ready_to_migrate,false);
 assert.ok(plan.blockers.includes('LEGACY_SERVICE_STOP_NOT_PROVEN'));
 assert.equal(plan.legacy_intents.unreadable,1);
 assert.equal(plan.legacy_intents.migration_effect,'BLOCKED_UNREADABLE_RECORDS_MUST_BE_PRESERVED_AND_REVIEWED');
});

test('migration dry plan independently requires a complete Cursor process inventory with no remaining process tree',t=>{
 const root=fixture(t);
 const serviceProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 const present=cli.main(['migration-plan'],root,serviceProbe,()=>({status:'COMPLETE',process_count:3,root_count:1,descendant_process_count:0,known_hook_process_count:0,relevant_process_count:3}));
 assert.ok(present.blockers.includes('CURSOR_PROCESS_TREE_PRESENT'));
 assert.equal(present.evidence.cursor_process_tree.status,'COMPLETE');
 assert.equal(present.evidence.cursor_process_tree.process_count,3);
 const absent=cli.main(['migration-plan'],root,serviceProbe,()=>({status:'COMPLETE',process_count:0,root_count:0,
  descendant_process_count:0,known_hook_process_count:0,relevant_process_count:0}));
 assert.ok(!absent.blockers.includes('CURSOR_PROCESS_TREE_PRESENT'));
 assert.equal(absent.evidence.cursor_process_tree.status,'COMPLETE');
 const unknown=cli.main(['migration-plan'],root,serviceProbe,()=>({status:'INCOMPLETE',process_count:null,root_count:null,descendant_process_count:null,known_hook_process_count:null,relevant_process_count:null}));
 assert.ok(unknown.blockers.includes('CURSOR_PROCESS_INVENTORY_NOT_COMPLETE'));
 assert.ok(unknown.blockers.includes('CURSOR_PROCESS_TREE_WRITE_STOP_NOT_PROVEN'));
});

test('an exact BuildComplete generation proof allows maintenance without treating an idle Cursor process as a writer',t=>{
 const root=fixture(t);
 const conversation='a1111111-1111-4111-8111-111111111111';
 const generation='b2222222-2222-4222-8222-222222222222';
 const taskId='DOT-LEARN-TERMINAL-TEST-20261223-01';
 const token='DOT_LEARN_TERMINAL_TEST_20261223_01';
 const start='2026-12-22T12:00:00.000Z';
 const binding={state:'ARMED',no_retry:true,task_id:taskId,task_token:token,phase:'BuildComplete',
  expected_workspace:'D:\\workspace\\repo',expected_model:'gemini-4-neon-high',conversation_id:conversation,
  task_started_utc:start,build_armed_at:start,codex_thread_id:'c3333333-3333-4333-8333-333333333333',
  codex_thread_title:'fixture'};
 require('../../src/core/cursor-wake-binding-store.js').writeActiveBinding(root,binding);
 const claim={schema_version:1,task_id:taskId,task_token:token,phase:'BuildComplete',conversation_id:conversation,
  generation_id:generation,workspace:binding.expected_workspace,model:binding.expected_model,
  status:'SEND_UNCERTAIN_NO_RETRY',no_retry:true,claimed_at:'2026-12-22T12:01:00.000Z',
  completed_at:'2026-12-22T12:01:05.000Z',binding,event:{hook_event_name:'afterAgentResponse',conversation_id:conversation,
   generation_id:generation,timestamp:null,model:binding.expected_model,workspace_roots:['/D:/workspace/repo']},
  receiver_stages:['session_binding_verified','expected_generation_found','transcript_success_verified',
   'plan_binding_verified','bound_generation_validated']};
 const claimDir=path.join(root,'state','cursor-wake-event-claims');
 fs.mkdirSync(claimDir,{recursive:true});
 fs.writeFileSync(path.join(claimDir,'build-complete.json'),JSON.stringify(claim));
 quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const serviceProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 const prepared=maintenanceTransaction.prepare(root,{maintenanceId:quiescence.inspect(root).maintenance_id,
  authorizationReference:'FIXTURE_AUTHORIZATION',processProbe:serviceProbe});
 assert.equal(prepared.phase,'PREPARED_NOT_QUIESCENT');
 const proof=maintenanceTransaction.preStop(root,{maintenanceId:prepared.maintenance_id,processProbe:serviceProbe,
  cursorProcessProbe:()=>({status:'COMPLETE',process_count:18,root_count:1,descendant_process_count:5,
   known_hook_process_count:0,relevant_process_count:23})});
 assert.equal(proof.ok,true);
 assert.equal(proof.cursor_process_tree.process_count,18);
 assert.equal(proof.cursor_task_generation_proof[0].task_token,token);
 assert.equal(proof.cursor_task_generation_proof[0].status,'GENERATION_RESPONSE_END_PROVEN');
});

test('maintenance transaction binds the latch and audit reference, is idempotent, and never claims Cursor authorization',t=>{
 const root=fixture(t);
 const intentFile=path.join(root,'state','dispatch-auto','TOKEN_TX_TEST.json');
 fs.mkdirSync(path.dirname(intentFile),{recursive:true});
 const intentBytes='{"task_id":"DOT-INFRA-TX-TEST","task_token":"TOKEN_TX_TEST","status":"SEND_INTENT_NO_AUTO_RETRY"}\n';
 fs.writeFileSync(intentFile,intentBytes);
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const probe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 assert.throws(()=>maintenanceTransaction.prepare(root,{maintenanceId:'wrong',authorizationReference:'ML32-E2E-1219-2116',processProbe:probe}),/RUNTIME_QUIESCENCE_ID_MISMATCH/);
 const first=maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 const second=maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 assert.equal(first.phase,'PREPARED_NOT_QUIESCENT');
 assert.equal(first.scope,maintenanceTransaction.SCOPE);
 assert.equal(first.authorization_reference_status,'RECORDED_NOT_INDEPENDENTLY_VERIFIED');
 assert.equal(second.idempotent,true);
 assert.equal(second.transaction_id,first.transaction_id);
 const transactionFile=maintenanceTransaction.transactionPath(root,begun.maintenance_id);
 const transactionBytes=fs.readFileSync(transactionFile);
 const inspected=maintenanceTransaction.inspect(root,{maintenanceId:begun.maintenance_id,processProbe:probe});
 assert.equal(inspected.ready_to_migrate,false);
 assert.ok(inspected.blockers.includes('MAINTENANCE_AUTHORIZATION_NOT_VERIFIED'));
 assert.equal(inspected.intents.durable_baseline_count,1);
 assert.equal(inspected.intents.current_unmatched,1);
 assert.equal(inspected.service_control,'NO_SERVICE_STOP_REQUIRED; ALL_REGISTERED_SERVICES_PROVEN_ABSENT');
 assert.deepEqual(fs.readFileSync(transactionFile),transactionBytes,
  'read-only inspect does not update the transaction');
 assert.equal(fs.readFileSync(intentFile,'utf8'),intentBytes);
 assert.ok(inspected.blockers.includes('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN'));
 assert.ok(inspected.blockers.includes('LATE_EVENT_FENCE_NOT_PROVEN'));
 assert.equal(inspected.rollback_boundary.startsWith('NO_POST_SNAPSHOT_RECORD_CHANGE_DETECTED'),true);
});

test('maintenance manifest accepts the existing bounded runtime record volume above 32 MiB',t=>{
 const root=fixture(t);
 const directory=path.join(root,'collections');
 fs.mkdirSync(directory,{recursive:true});
 const bytes=Buffer.alloc(1024*1024,0x41);
 for(let index=0;index<33;index++){
  fs.writeFileSync(path.join(directory,`manifest-capacity-${String(index).padStart(2,'0')}.json`),bytes);
 }
 const manifest=maintenanceTransaction.recordManifest(root);
 assert.equal(manifest.unreadable,0);
 assert.equal(manifest.records.length,33);
 assert.match(manifest.digest,/^[a-f0-9]{64}$/);
});

test('maintenance can refresh only allowlisted volatile telemetry while draining',t=>{
 const root=fixture(t);
 const health=path.join(root,'state','controller-runtime-health-last.json');
 fs.mkdirSync(path.dirname(health),{recursive:true});
 fs.writeFileSync(health,'{"ok":true,"observed_at":"before"}\n');
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const probe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 const cursorProbe=()=>({status:'COMPLETE',process_count:0,root_count:0,descendant_process_count:0,
  known_hook_process_count:0,relevant_process_count:0});
 const first=maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 fs.writeFileSync(health,'{"ok":true,"observed_at":"after"}\n');
 const refreshed=cli.main(['transaction-refresh-telemetry',begun.maintenance_id,'REFRESH_KNOWN_RUNTIME_TELEMETRY'],
  root,probe,cursorProbe);
 assert.equal(refreshed.refreshed_key_count,1);
 assert.notEqual(refreshed.manifest_digest,first.record_manifest_digest);
 const current=maintenanceTransaction.readTransaction(root,begun.maintenance_id);
 assert.equal(current.manifest_refreshes.length,1);
 assert.equal(current.manifest_refreshes[0].previous_manifest_digest,first.record_manifest_digest);
 assert.equal(current.manifest_refreshes[0].reason,'KNOWN_VOLATILE_RUNTIME_TELEMETRY_ONLY');
 assert.equal(maintenanceTransaction.recordManifest(root).digest,current.record_manifest_digest);
 const taskFile=path.join(root,'tasks','NEW_TASK_RECORD.json');
 fs.mkdirSync(path.dirname(taskFile),{recursive:true});
 fs.writeFileSync(taskFile,'{"state":"DISPATCHED"}\n');
 const transactionBytes=fs.readFileSync(maintenanceTransaction.transactionPath(root,begun.maintenance_id));
 assert.throws(()=>cli.main(['transaction-refresh-telemetry',begun.maintenance_id,'REFRESH_KNOWN_RUNTIME_TELEMETRY'],
  root,probe,cursorProbe),
 /MAINTENANCE_RECORD_SNAPSHOT_CHANGED/);
 assert.deepEqual(fs.readFileSync(maintenanceTransaction.transactionPath(root,begun.maintenance_id)),transactionBytes);
});

test('maintenance transaction flags any post-snapshot record growth before rollback',t=>{
 const root=fixture(t);
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const probe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 const newRecord=path.join(root,'dispatches','NEW_RUN.json');
 fs.mkdirSync(path.dirname(newRecord),{recursive:true});
 fs.writeFileSync(newRecord,'{"status":"SUBMITTED"}\n');
 const inspected=maintenanceTransaction.inspect(root,{maintenanceId:begun.maintenance_id,processProbe:probe});
 assert.equal(inspected.post_snapshot_record_growth_detected,true);
 assert.equal(inspected.transaction_disposition,'CURRENT_DRAINING');
 assert.equal(inspected.snapshot_disposition,'STALE_RECORD_SNAPSHOT');
 assert.equal(inspected.snapshot_delta.added,1);
 assert.equal(inspected.rollback_boundary,'NEW_RUNTIME_ADMISSION_OPENED_OR_POST_SNAPSHOT_WRITE_DETECTED; PRESERVE_AND_RECONCILE_NEW_RUN_AND_RECEIPT_EVIDENCE_BEFORE_ROLLBACK');
 assert.ok(inspected.blockers.includes('LATE_EVENT_FENCE_NOT_PROVEN'));
});

test('task-scoped Cursor terminal evidence is separately verified and does not look like a new business write',t=>{
 const root=fixture(t);
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const probe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 const evidenceFile=path.join(root,'state','cursor-terminal-evidence','proof.json');
 fs.mkdirSync(path.dirname(evidenceFile),{recursive:true});
 fs.writeFileSync(evidenceFile,'{"schema_version":1,"no_wake":true,"no_retry":true}\n');
 const inspected=maintenanceTransaction.inspect(root,{maintenanceId:begun.maintenance_id,processProbe:probe});
 assert.equal(inspected.records.unchanged_digest,true);
 assert.equal(inspected.post_snapshot_record_growth_detected,false);
});

test('reopening admission durably marks the conservative rollback boundary before sends resume',t=>{
 const root=fixture(t);
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const probe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(service=>({id:service.id,probe_status:'PROVEN_ABSENT'}))});
 maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'ML32-E2E-1219-2116',processProbe:probe});
 const resumed=quiescence.resume(root,begun.maintenance_id);
 assert.equal(resumed.state,'OPEN');
 const tx=maintenanceTransaction.readTransaction(root,begun.maintenance_id);
 assert.equal(typeof tx.new_runtime_admission_opened_at,'string');
 assert.equal(tx.rollback_boundary,'RECONCILE_NEW_RUN_AND_RECEIPT_EVIDENCE_BEFORE_ROLLBACK');
 const inspected=maintenanceTransaction.inspect(root,{maintenanceId:begun.maintenance_id,processProbe:probe});
 assert.equal(inspected.records.unchanged_digest,true,'maintenance control records are outside the business-record snapshot');
 assert.equal(inspected.rollback_boundary,
  'NEW_RUNTIME_ADMISSION_OPENED_OR_POST_SNAPSHOT_WRITE_DETECTED; PRESERVE_AND_RECONCILE_NEW_RUN_AND_RECEIPT_EVIDENCE_BEFORE_ROLLBACK');
});

test('the production CLI transaction entry operates against an isolated data root',t=>{
 const root=fixture(t);
 const cliFile=path.resolve(__dirname,'../../src/core/runtime-quiescence-cli.js');
 const env={...process.env,CONTROLLER_LOOP_ROOT:root};
 const run=(...args)=>cp.spawnSync(process.execPath,[cliFile,...args],{encoding:'utf8',env,timeout:15000});
 const begun=run('begin','PLANNED_CUTOVER');
 assert.equal(begun.status,0,begun.stderr);
 const maintenanceId=JSON.parse(begun.stdout).maintenance_id;
 const prepared=run('transaction-prepare',maintenanceId,'ML32-E2E-1219-2116');
 assert.equal(prepared.status,0,prepared.stderr);
 assert.equal(JSON.parse(prepared.stdout).authorization_reference_status,'RECORDED_NOT_INDEPENDENTLY_VERIFIED');
 const inspected=run('transaction-inspect',maintenanceId);
 assert.equal(inspected.status,0,inspected.stderr);
 const result=JSON.parse(inspected.stdout);
 assert.equal(result.ready_to_migrate,false);
 assert.ok(result.blockers.includes('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN'));
 assert.equal(fs.existsSync(maintenanceTransaction.transactionPath(root,maintenanceId)),true);
});

function makeLargeStepUpdates(targetBytes=180*1024){
 const padding='x'.repeat(512);
 const steps=[];
 while(JSON.stringify(steps).length<targetBytes){
  steps.push({type:'step_update',seq:steps.length+1,step_type:'tool_call',state:'done',note:padding});
 }
 return steps;
}

test('large (>128 KiB) verified terminal AGY records and quota status pass quiescence unchanged',t=>{
 const root=fixture(t);
 const cliDir=path.join(root,'state','agy-cli');
 const buildDir=path.join(root,'state','agy-build-invocations');
 fs.mkdirSync(cliDir,{recursive:true});
 fs.mkdirSync(buildDir,{recursive:true});
 const quotaFile=path.join(cliDir,'quota-status.json');
 fs.writeFileSync(quotaFile,JSON.stringify({schema_version:2,executor:'agy-cli',status:'NO_ACTIVE_EXHAUSTION'}));
 const steps=makeLargeStepUpdates();
 const planFile=path.join(cliDir,'TOKEN_AGY_PLAN_LARGE_001.plan.json');
 const planPayload=JSON.stringify({
  schema_version:1,executor:'agy-cli',phase:'plan',mode:'Plan',
  task_id:'DOT-AGY-PLAN-001',task_token:'TOKEN_AGY_PLAN_LARGE_001',no_retry:true,
  status:'COMPLETED',submission_state:'SUBMITTED',model_verified:true,
  conversation_id:'11111111-1111-4111-8111-111111111111',
  local_invocation_id:'agy_inv_22222222-2222-4222-8222-222222222222',
  runner_pid:999991,started_at:'2026-12-28T01:00:00.000Z',completed_at:'2026-12-28T01:05:00.000Z',
  step_updates:steps
 });
 assert.ok(Buffer.byteLength(planPayload)>128*1024);
 fs.writeFileSync(planFile,planPayload);
 const agentFile=path.join(cliDir,'TOKEN_AGY_AGENT_LARGE_002.agent.json');
 const agentPayload=JSON.stringify({
  schema_version:1,executor:'agy-cli',phase:'agent',mode:'Agent',
  task_id:'DOT-AGY-AGENT-002',task_token:'TOKEN_AGY_AGENT_LARGE_002',no_retry:true,
  status:'FAILED_UNKNOWN_NO_RETRY',submission_state:'UNKNOWN',error_code:'AGY_EXIT_1',
  runner_pid:null,started_at:'2026-12-28T02:00:00.000Z',completed_at:'2026-12-28T02:04:00.000Z',
  step_updates:steps
 });
 assert.ok(Buffer.byteLength(agentPayload)>128*1024);
 fs.writeFileSync(agentFile,agentPayload);
 const buildFile=path.join(buildDir,'TOKEN_AGY_BUILD_LARGE_003.json');
 const buildPayload=JSON.stringify({
  schema_version:1,executor:'agy-cli',
  task_id:'DOT-AGY-BUILD-003',task_token:'TOKEN_AGY_BUILD_LARGE_003',no_retry:true,
  status:'BUILD_EXEC_COMPLETED',submission_state:'SUBMITTED',outcome:'AGY_BUILD_STREAM_COMPLETED',
  model_verified:true,conversation_id:'33333333-3333-4333-8333-333333333333',
  observed_conversation_id:'33333333-3333-4333-8333-333333333333',
  local_invocation_id:'agy_inv_44444444-4444-4444-8444-444444444444',
  runner_pid:999993,created_at:'2026-12-28T03:00:00.000Z',completed_at:'2026-12-28T03:05:00.000Z',
  step_updates:steps
 });
 assert.ok(Buffer.byteLength(buildPayload)>128*1024);
 fs.writeFileSync(buildFile,buildPayload);

 quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const status=quiescence.inspect(root,{isPidAlive:()=>false});
 assert.equal(status.active_agy_executions,0);
 assert.equal(status.unreadable_agy_executions,0);
 assert.equal(status.updated_source_admission_drained,true);
 assert.equal(status.agy_execution_summary.verified_terminal,3);
 assert.equal(status.agy_execution_summary.quota_records,1);
 assert.equal(fs.readFileSync(planFile,'utf8'),planPayload);
 assert.equal(fs.readFileSync(agentFile,'utf8'),agentPayload);
 assert.equal(fs.readFileSync(buildFile,'utf8'),buildPayload);
});

test('AGY record verification fails closed on active, unknown, missing-proof, oversized, or live-PID records',t=>{
 const cases=[
  {name:'active-spawn',dir:'agy-cli',file:'TOKEN_AGY_CASE_001.plan.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'plan',task_id:'TASK-1',task_token:'TOKEN_AGY_CASE_001',
    no_retry:true,status:'SPAWNING_NO_RETRY',runner_pid:999991,started_at:'2026-12-28T00:00:00.000Z',
    step_updates:makeLargeStepUpdates()},expectActive:1,expectUnreadable:0,summaryKey:'active'},
  {name:'active-build',dir:'agy-build-invocations',file:'TOKEN_AGY_CASE_002.json',
   doc:{schema_version:1,executor:'agy-cli',task_id:'TASK-2',task_token:'TOKEN_AGY_CASE_002',
    no_retry:true,status:'BUILD_EXEC_INTENT_NO_RETRY',runner_pid:999992,created_at:'2026-12-28T00:00:00.000Z'},
   expectActive:1,expectUnreadable:0,summaryKey:'active'},
  {name:'unknown-status',dir:'agy-cli',file:'TOKEN_AGY_CASE_003.agent.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'agent',task_id:'TASK-3',task_token:'TOKEN_AGY_CASE_003',
    no_retry:true,status:'CUSTOM_UNKNOWN_TERMINAL',runner_pid:null,completed_at:'2026-12-28T00:01:00.000Z',
    step_updates:makeLargeStepUpdates()},expectActive:0,expectUnreadable:1,summaryKey:'unknown_status'},
  {name:'missing-timestamp',dir:'agy-cli',file:'TOKEN_AGY_CASE_004.plan.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'plan',task_id:'TASK-4',task_token:'TOKEN_AGY_CASE_004',
    no_retry:true,status:'COMPLETED',submission_state:'SUBMITTED',model_verified:true,
    conversation_id:'11111111-1111-4111-8111-111111111111',
    local_invocation_id:'agy_inv_22222222-2222-4222-8222-222222222222',runner_pid:null},
   expectActive:0,expectUnreadable:1,summaryKey:'missing_stop_proof'},
  {name:'retryable-flag',dir:'agy-cli',file:'TOKEN_AGY_CASE_005.plan.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'plan',task_id:'TASK-5',task_token:'TOKEN_AGY_CASE_005',
    no_retry:false,status:'COMPLETED',runner_pid:null,completed_at:'2026-12-28T00:01:00.000Z'},
   expectActive:0,expectUnreadable:1,summaryKey:'missing_stop_proof'},
  {name:'token-mismatch',dir:'agy-build-invocations',file:'TOKEN_AGY_CASE_006.json',
   doc:{schema_version:1,executor:'agy-cli',task_id:'TASK-6',task_token:'TOKEN_OTHER_999999',
    no_retry:true,status:'BUILD_EXEC_UNCERTAIN_NO_RETRY',outcome:'ERR',submission_state:'UNKNOWN',
    runner_pid:null,failed_at:'2026-12-28T00:01:00.000Z'},
   expectActive:0,expectUnreadable:1,summaryKey:'identity_mismatch'},
  {name:'live-pid',dir:'agy-cli',file:'TOKEN_AGY_CASE_007.agent.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'agent',task_id:'TASK-7',task_token:'TOKEN_AGY_CASE_007',
    no_retry:true,status:'FAILED_NOT_SUBMITTED',submission_state:'NOT_SUBMITTED',error_code:'CLI_ERR',
    runner_pid:424242,completed_at:'2026-12-28T00:01:00.000Z'},
   isPidAlive:()=>true,expectActive:0,expectUnreadable:1,summaryKey:'live_or_unverified_pid'},
  {name:'unverified-pid',dir:'agy-cli',file:'TOKEN_AGY_CASE_008.agent.json',
   doc:{schema_version:1,executor:'agy-cli',phase:'agent',task_id:'TASK-8',task_token:'TOKEN_AGY_CASE_008',
    no_retry:true,status:'FAILED_NOT_SUBMITTED',submission_state:'NOT_SUBMITTED',error_code:'CLI_ERR',
    runner_pid:424242,completed_at:'2026-12-28T00:01:00.000Z'},
   isPidAlive:()=>null,expectActive:0,expectUnreadable:1,summaryKey:'live_or_unverified_pid'},
  {name:'corrupt-json',dir:'agy-cli',file:'TOKEN_AGY_CASE_009.plan.json',
   raw:'{bad',expectActive:0,expectUnreadable:1,summaryKey:'parse_error'},
  {name:'oversized',dir:'agy-cli',file:'TOKEN_AGY_CASE_010.plan.json',
   raw:'{"a":"'+'z'.repeat(4096)+'"}',maxBytes:1024,expectActive:0,expectUnreadable:1,summaryKey:'oversized'}
 ];
 for(const c of cases){
  const root=fixture(t);
  const target=path.join(root,'state',c.dir,c.file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,c.raw!==undefined?c.raw:JSON.stringify(c.doc));
  quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
  const status=quiescence.inspect(root,{
   isPidAlive:c.isPidAlive||(()=>false),
   ...(c.maxBytes?{maxBytes:c.maxBytes}:{})
  });
  assert.equal(status.active_agy_executions,c.expectActive,c.name);
  assert.equal(status.unreadable_agy_executions,c.expectUnreadable,c.name);
  assert.equal(status.updated_source_admission_drained,false,c.name);
  assert.equal(status.agy_execution_summary[c.summaryKey],1,c.name);
 }
});

test('maintenance transaction gates block on AGY executions and observer stop fences, and CLI forwards cursor probe',t=>{
 const root=fixture(t);
 const begun=quiescence.begin(root,{reason:'PLANNED_CUTOVER',operator:'test'});
 const serviceProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(s=>({id:s.id,probe_status:'PROVEN_ABSENT'}))});
 const cursorProbe=()=>({status:'COMPLETE',process_count:0,root_count:0,descendant_process_count:0,
  known_hook_process_count:0,relevant_process_count:0});
 maintenanceTransaction.prepare(root,{maintenanceId:begun.maintenance_id,
  authorizationReference:'AGY_GATE_TEST',processProbe:serviceProbe});
 const inspectedWithProbe=cli.main(['transaction-inspect',begun.maintenance_id],root,serviceProbe,cursorProbe);
 assert.equal(inspectedWithProbe.cursor_process_tree.status,'COMPLETE');
 assert.equal(inspectedWithProbe.agy_executions.active,0);
 assert.equal(inspectedWithProbe.agy_executions.unreadable,0);

 const agyFile=path.join(root,'state','agy-cli','TOKEN_AGY_GATE_BLOCK.plan.json');
 fs.mkdirSync(path.dirname(agyFile),{recursive:true});
 fs.writeFileSync(agyFile,JSON.stringify({
  schema_version:1,executor:'agy-cli',phase:'plan',task_id:'TASK-GATE',task_token:'TOKEN_AGY_GATE_BLOCK',
  no_retry:true,status:'SPAWNING_NO_RETRY',runner_pid:999991,started_at:'2026-12-28T00:00:00.000Z'
 }));
 assert.throws(()=>maintenanceTransaction.refreshTelemetrySnapshot(root,{
  maintenanceId:begun.maintenance_id,confirmation:'REFRESH_KNOWN_RUNTIME_TELEMETRY',
  processProbe:serviceProbe,cursorProcessProbe:cursorProbe
 }),/MAINTENANCE_SEND_RECEIVER_DRAIN_NOT_PROVEN/);
 assert.throws(()=>maintenanceTransaction.maintenanceGate(root,begun.maintenance_id,{
  processProbe:serviceProbe,cursorProcessProbe:cursorProbe
 }),/MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN/);
 assert.throws(()=>maintenanceTransaction.reconcileObservedReviewEvents(root,{
  maintenanceId:begun.maintenance_id,confirmation:'RECONCILE_STALE_REVIEW_EVENTS_NO_REDISPATCH',
  processProbe:serviceProbe,cursorProcessProbe:cursorProbe
 }),/MAINTENANCE_AGY_EXECUTION_DRAIN_NOT_PROVEN/);
 const inspectedBlocked=maintenanceTransaction.inspect(root,{
  maintenanceId:begun.maintenance_id,processProbe:serviceProbe,cursorProcessProbe:cursorProbe
 });
 assert.ok(inspectedBlocked.blockers.includes('AGY_EXECUTION_DRAIN_NOT_PROVEN'));

 const fence=path.join(root,'state','runtime-observer-ownership','controller-activity-watchdog.stop.json');
 fs.mkdirSync(path.dirname(fence),{recursive:true});
 fs.writeFileSync(fence,JSON.stringify({schema_version:1,action:'STOP_AFTER_CYCLE'}));
 const inspectedFenced=maintenanceTransaction.inspect(root,{
  maintenanceId:begun.maintenance_id,processProbe:serviceProbe,cursorProcessProbe:cursorProbe
 });
 assert.ok(inspectedFenced.blockers.includes('OBSERVER_STOP_FENCE_ACTIVE'));
 assert.equal(inspectedFenced.observer_stop_fence.active,true);
 assert.throws(()=>maintenanceTransaction.ensureRuntimePreflight(root,{
  maintenanceId:begun.maintenance_id,processProbe:serviceProbe
 }),/OBSERVER_STOP_FENCE_ACTIVE/);
});

test('first-start-admission rejects unknown dispatch-auto-runtime status and retryable runtime records',t=>{
 const serviceProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(s=>({id:s.id,probe_status:'PROVEN_ABSENT'}))});
 for(const runtimeDoc of [
  {task_id:'DOT-FS-1',task_token:'TOKEN_FS_TEST_001',status:'UNRECOGNIZED_STATUS',no_retry:true},
  {task_id:'DOT-FS-2',task_token:'TOKEN_FS_TEST_001',status:'RECEIPT_CONFIRMED',no_retry:false}
 ]){
  const root=fixture(t);
  fs.mkdirSync(path.join(root,'state','dispatch-auto'),{recursive:true});
  fs.mkdirSync(path.join(root,'state','dispatch-auto-runtime'),{recursive:true});
  fs.writeFileSync(path.join(root,'state','dispatch-auto','TOKEN_FS_TEST_001.json'),JSON.stringify({
   task_id:runtimeDoc.task_id,task_token:runtimeDoc.task_token,status:'SEND_INTENT_NO_AUTO_RETRY'
  }));
  fs.writeFileSync(path.join(root,'state','dispatch-auto-runtime','TOKEN_FS_TEST_001.json'),JSON.stringify(runtimeDoc));
  const res=cli.main(['first-start-admission'],root,serviceProbe);
  assert.equal(res.ok,false);
  assert.ok(res.errors.includes('UNMATCHED_SEND_INTENTS_PRESENT'));
 }
});

test('first-start-admission blocks other-root processes, preserves read-only counters, and integrates verified child exits separately',t=>{
 const root=fixture(t);
 const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
 const put=(rel,val)=>{
  const f=path.join(root,rel);fs.mkdirSync(path.dirname(f),{recursive:true});
  const bytes=Buffer.from(typeof val==='string'?val:JSON.stringify(val));
  fs.writeFileSync(f,bytes);return {present:true,size_bytes:bytes.length,sha256:sha(bytes)};
 };
 const absentProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(s=>({id:s.id,probe_status:'PROVEN_ABSENT'}))});
 const otherRootProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map((s,i)=>i===0
   ?{id:s.id,probe_status:'IDENTIFIED_RUNNING',from_repo:false,from_other_root:true,match_scope:'OTHER_ROOT',pid:6161}
   :{id:s.id,probe_status:'PROVEN_ABSENT'})});

 const blockedOther=quiescence.inspectFirstStart(root,{
  processes:otherRootProbe(),activeTasks:null
 });
 assert.equal(blockedOther.ok,false);
 assert.equal(blockedOther.read_only,true);
 assert.equal(blockedOther.cutover_performed,false);
 assert.deepEqual(blockedOther.side_effects,[]);
 assert.ok(blockedOther.errors.includes('ACTIVE_TASK_SCAN_NOT_PROVIDED'));
 assert.ok(blockedOther.errors.some(e=>e.startsWith('SERVICE_PROCESS_PRESENT:')));

 const token='TOKEN_CHILD_EXIT_1415';
 const taskId='DOT-CHILD-1415';
 const sources={
  task:put('tasks/'+token+'.json',{task_token:token,task_id:taskId}),
  dispatch_intent:put('state/dispatch-auto/'+token+'.json',{task_token:token,task_id:taskId,status:'SEND_INTENT_NO_AUTO_RETRY'}),
  runtime:put('state/dispatch-auto-runtime/'+token+'.json',{task_token:token,task_id:taskId,status:'CHILD_EXITED_WITHOUT_RECEIPT',no_retry:true,runner_pid:9101}),
  dispatch_receipt:{present:false}
 };
 const archive={schema_version:1,kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_token:token,task_id:taskId,
  workspace:'ws',delivery_outcome:'UNKNOWN',no_retry:true,archived_at:'2026-12-28T00:00:00.000Z',
  authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
  operator_observation:{status:'USER_CONFIRMED_STOPPED'},
  source_snapshot:{conversation_bound:false,generation_bound:false,occupancy:{matching_task_process_count:0},sources}};
 put('state/cursor-wake-binding-archives/'+token+'.json',archive);

 const verified=quiescence.inspectFirstStart(root,{
  processes:absentProbe(),activeTasks:{count:0,by_state:{},tasks:[],errors:[]},
  inventory:()=>({complete:true,matches:0}),signalAbsent:()=>true,taskProcessAbsent:()=>true
 });
 assert.equal(verified.ok,true);
 assert.equal(verified.archived_stopped_send_records,0);
 assert.equal(verified.archived_child_exit_records,1);
 assert.equal(verified.archived_child_exit_unproven,0);
 assert.equal(fs.existsSync(path.join(root,'events')),false);

 const unarchivedToken='TOKEN_UNARCHIVED_0439';
 put('state/dispatch-auto/'+unarchivedToken+'.json',{task_token:unarchivedToken,task_id:'DOT-0439',status:'SEND_INTENT_NO_AUTO_RETRY'});
 put('state/dispatch-auto-runtime/'+unarchivedToken+'.json',{task_token:unarchivedToken,task_id:'DOT-0439',status:'CHILD_EXITED_WITHOUT_RECEIPT',no_retry:true,runner_pid:9102});
 const unarchived=quiescence.inspectFirstStart(root,{
  processes:absentProbe(),activeTasks:{count:0,by_state:{},tasks:[],errors:[]},
  inventory:()=>({complete:true,matches:0}),signalAbsent:()=>true,taskProcessAbsent:()=>true
 });
 assert.equal(unarchived.ok,false);
 assert.ok(unarchived.errors.includes('ARCHIVED_CHILD_EXITS_NOT_PROVEN'));
 assert.ok(unarchived.errors.includes('UNMATCHED_SEND_INTENTS_PRESENT'));
 assert.equal(fs.existsSync(path.join(root,'events')),false);
});

test('first-start-admission CLI fails closed on probe error and migration-plan exposes per-item supplemental blockers without notifications',t=>{
 const root=fixture(t);
 const failAdmission=cli.main(['first-start-admission'],root,()=>{throw Error('PROBE_DOWN');});
 assert.equal(failAdmission.ok,false);
 assert.equal(failAdmission.read_only,true);
 assert.equal(failAdmission.cutover_performed,false);
 assert.ok(failAdmission.errors.includes('PROCESS_INVENTORY_INCOMPLETE'));

 fs.mkdirSync(path.join(root,'state'),{recursive:true});
 const unprovable='DOT_HIST_UNPROVABLE_0333';
 fs.writeFileSync(path.join(root,'state',unprovable+'.json'),JSON.stringify({
  task_id:'DOT-HIST-0333',task_token:unprovable,state:'NEEDS_CONTROLLER_DECISION'
 }));
 const serviceProbe=()=>({process_inventory_status:'COMPLETE',services:
  require('../../src/core/runtime-services.js').SERVICES.map(s=>({id:s.id,probe_status:'PROVEN_ABSENT'}))});
 const plan=cli.main(['migration-plan'],root,serviceProbe,()=>({status:'COMPLETE',process_count:0,root_count:0,
  descendant_process_count:0,known_hook_process_count:0,relevant_process_count:0}));
 assert.equal(plan.ready_to_migrate,false);
 assert.equal(plan.evidence.relay_cooperative_stop_excluded,true);
 assert.ok(plan.blockers.includes('SUPPLEMENTAL_TASK_EVIDENCE_BLOCKED:DOT_HIST_UNPROVABLE_0333:ASSERTED_STATUS_NOT_STOP_PROOF'));
 assert.equal(fs.existsSync(path.join(root,'events')),false);
});
