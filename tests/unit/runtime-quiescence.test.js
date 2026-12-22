'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');

const quiescence=require('../../src/core/runtime-quiescence.js');
const cli=require('../../src/core/runtime-quiescence-cli.js');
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
 const status=quiescence.inspect(root);
 assert.equal(status.cursor_writes,'UNVERIFIED_NO_SUPPORTED_GENERATION_STOP_PROOF');
 assert.equal(status.cutover_ready,false);
 assert.equal(status.updated_source_admission_drained,true);
 assert.equal(status.legacy_services_gate_aware,false);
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
