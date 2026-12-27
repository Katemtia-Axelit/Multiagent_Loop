'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const w=require('../../src/watchers/controller-activity-watchdog.js');
const runner=require('../../src/driver/cursor-primary-task-runner.js');
const bindingStore=require('../../src/core/cursor-wake-binding-store.js');
const bridge=require('../../src/transport/focus-free-bridge.js');
const transport=require('../../src/transport/focus-free-transport.js');
const now=Date.parse('2026-10-23T05:00:00Z');
const TOKEN='TEST_WATCHDOG_TASK_A_0001',BATCH='TEST_WATCHDOG_BATCH_0001';
function write(file,data){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));
}
function fixture(startMinutes=8){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'controller-watchdog-test-'));
 const workspace=path.join(root,'workspace');fs.mkdirSync(workspace);
 const start=new Date(now-startMinutes*60000).toISOString();
 write(path.join(root,'batch-ledgers',BATCH+'.json'),{batch_id:BATCH,status:'OPEN',
   tasks:[{task_token:TOKEN,resolution:null}]});
 write(path.join(root,'dispatches',TOKEN+'.json'),{task_token:TOKEN,status:'SUBMITTED',
   updated_at:start,conversation_id:'00000000-0000-0000-0000-000000000051',workspace});
 write(path.join(root,'state',TOKEN+'.json'),{task_token:TOKEN,state:'DISPATCHED',updated_at:start});
 write(path.join(root,'tasks',TOKEN+'.json'),{task_token:TOKEN,workspace,deliverables:['output.txt']});
 return {root,workspace,start,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('5 minutes of no evidence produces a durable actionable wakeup, not a retry',()=>{
 const f=fixture();
 try{
  const dry=w.cycle(f.root,now,true);
  assert.equal(dry.alerts_due,1);
  assert.equal(fs.existsSync(path.join(f.root,'state','controller-watchdog','tracker.json')),false);
  const sent=w.cycle(f.root,now,false);
  assert.equal(sent.events_emitted,1);
  const payload=JSON.parse(fs.readFileSync(sent.event_files[0]));
  assert.equal(payload.event_type,w.EVENT_TYPE);
  assert.equal(payload.detail.no_retry,true);
  assert.equal(bridge.actionability(payload,f.root).code,'ACTIONABLE');
  assert.match(transport.messageFor(payload,sent.event_files[0]),/NEVER retry/);
  assert.equal(w.cycle(f.root,now+60000,false).events_emitted,0);
  assert.equal(bridge.actionability(payload,f.root).code,'ACTIONABLE');
  const q=path.join(f.root,'events','sent');
  fs.mkdirSync(q,{recursive:true});
  fs.renameSync(sent.event_files[0],path.join(q,'was-sent.json'));
  assert.equal(w.cycle(f.root,now+5*60000+1000,false).events_emitted,1);
 }finally{f.cleanup()}
});
test('fresh deliverable defeats staleness and invalidates old event',()=>{
 const f=fixture();
 try{
  const first=w.cycle(f.root,now);
  const ev=JSON.parse(fs.readFileSync(first.event_files[0]));
  const output=path.join(f.workspace,'output.txt');
  fs.writeFileSync(output,'progress');
  const moment=new Date(now+5000);fs.utimesSync(output,moment,moment);
  w.cycle(f.root,now+5000);
  assert.equal(bridge.actionability(ev,f.root).code,'STALE_PROGRESS_CHANGED');
  assert.equal(w.cycle(f.root,now+60_000).events_emitted,0);
 }finally{f.cleanup()}
});
test('normal completion event takes priority and avoids duplicate watchdog queue',()=>{
 const f=fixture();
 try{
  write(path.join(f.root,'events','ready.json'),{event_type:'TASK_CONTROLLER_READY',task_token:TOKEN});
  assert.equal(w.cycle(f.root,now).events_emitted,0);
 }finally{f.cleanup()}
});
test('explicit pause disables inspection alerts and relay actionability until resume',()=>{
 const f=fixture();
 try{
  let result=w.cycle(f.root,now);const ev=JSON.parse(fs.readFileSync(result.event_files[0]));
  assert.equal(bridge.actionability(ev,f.root).code,'ACTIONABLE');
  assert.equal(w.command('pause',['Requires','owner','decision'],f.root).paused,true);
  assert.equal(bridge.actionability(ev,f.root).code,'WATCHDOG_PAUSED');
  assert.equal(w.cycle(f.root,now+REPEAT(),false).events_emitted,0);
  assert.equal(w.command('resume',[],f.root).paused,false);
  assert.equal(bridge.actionability(ev,f.root).code,'ACTIONABLE');
 }finally{f.cleanup()}
});
function REPEAT(){return 5*60000}
test('short Controller lease blocks an idle wakeup but expires instead of suppressing forever',()=>{
 const f=fixture();
 try{
  w.command('heartbeat',[],f.root);
  const real=Date.now();
  // The clock is realistic for Controller heartbeats.
  write(path.join(f.root,'dispatches',TOKEN+'.json'),{task_token:TOKEN,status:'SUBMITTED',
    updated_at:new Date(real-7*60000).toISOString(),conversation_id:'00000000-0000-0000-0000-000000000051'});
  write(path.join(f.root,'state',TOKEN+'.json'),{task_token:TOKEN,state:'DISPATCHED',updated_at:new Date(real-7*60000).toISOString()});
  assert.equal(w.cycle(f.root,real).events_emitted,0);
  assert.equal(w.cycle(f.root,real+w.LEASE_MS+1).events_emitted,1);
 }finally{f.cleanup()}
});
test('resolved or terminal batch never produces a new wakeup',()=>{
 const f=fixture();
 try{
  const p=path.join(f.root,'batch-ledgers',BATCH+'.json');
  const data=JSON.parse(fs.readFileSync(p));
  data.tasks[0].resolution='ACCEPTED';write(p,data);
  assert.equal(w.cycle(f.root,now).events_emitted,0);
  data.tasks[0].resolution=null;data.status='CLOSED';write(p,data);
  assert.equal(w.cycle(f.root,now).events_emitted,0);
 }finally{f.cleanup()}
});
test('path traversal is never probed outside a contracted workspace',()=>{
 const dir='C:\\test-workspace';
 assert.equal(w.safeOutput(dir,'..\\outside.txt'),null);
 assert.equal(w.safeOutput(dir,'D:\\escape.txt'),null);
 assert.equal(w.safeOutput(dir,'inside\\file.txt'),'C:\\test-workspace\\inside\\file.txt');
});


test('pinned Cursor tools.jsonl resets five-minute watchdog and invalidates an old alert',()=>{
 const f=fixture();
 try{
  const traceRoot=path.join(f.root,'isolated-agent-traces');
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.workspace='C:\\safe-workspace\\study-project';
  write(receiptFile,receipt);
  const taskFile=path.join(f.root,'tasks',TOKEN+'.json'),task=JSON.parse(fs.readFileSync(taskFile,'utf8'));
  task.workspace=receipt.workspace;write(taskFile,task);
  const first=w.cycle(f.root,now,false,{traceRoot});
  assert.equal(first.events_emitted,1);
  const firstEvent=JSON.parse(fs.readFileSync(first.event_files[0],'utf8'));
  const sentDir=path.join(f.root,'events','sent');fs.mkdirSync(sentDir,{recursive:true});
  fs.renameSync(first.event_files[0],path.join(sentDir,'old.sent.json'));
  const toolsFile=path.join(traceRoot,'study-project',receipt.conversation_id,'tools.jsonl');
  write(toolsFile,'{"tool_name":"Read","timestamp":"2026-10-23T05:00:01Z"}\\n');
  const fresh=new Date(now+1000);fs.utimesSync(toolsFile,fresh,fresh);
  const updated=w.cycle(f.root,now+2000,false,{traceRoot});
  assert.equal(updated.events_emitted,0);
  assert.equal(bridge.actionability(firstEvent,f.root).code,'STALE_PROGRESS_CHANGED');
  assert.equal(updated.jobs[0].idle_seconds,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'))).items[TOKEN].progress_kind,'cursor-tools');
  assert.equal(w.cycle(f.root,now+4*60000,false,{traceRoot}).events_emitted,0);
 }finally{f.cleanup()}
});

test('unrelated Cursor trace never masquerades as pinned worker progress',()=>{
 const f=fixture();
 try{
  const traceRoot=path.join(f.root,'isolated-agent-traces');
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.workspace='C:\\safe-workspace\\study-project';
  write(receiptFile,receipt);
  const other=path.join(traceRoot,'study-project','00000000-0000-0000-0000-000000000099','tools.jsonl');
  write(other,'unrelated');
  const fresh=new Date(now);fs.utimesSync(other,fresh,fresh);
  const dry=w.cycle(f.root,now,true,{traceRoot});
  assert.equal(dry.alerts_due,1);
 }finally{f.cleanup()}
});

test('bound trace progress is append-recorded without reading or storing trace text',()=>{
 const f=fixture();
 try{
  const traceRoot=path.join(f.root,'isolated-agent-traces');
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_WATCHDOG_TASK_ID';
  receipt.workspace='C:\\safe-workspace\\study-project';
  write(receiptFile,receipt);
  const taskFile=path.join(f.root,'tasks',TOKEN+'.json'),task=JSON.parse(fs.readFileSync(taskFile,'utf8'));
  task.task_id=receipt.task_id;task.workspace=receipt.workspace;write(taskFile,task);
  const traceFile=path.join(traceRoot,'study-project',receipt.conversation_id,'tools.jsonl');
  write(traceFile,'private trace line\n');
  write(path.join(f.root,'state','cursor-wake-binding.json'),{state:'ARMED',no_retry:true,task_token:TOKEN,
   task_id:receipt.task_id,expected_workspace:receipt.workspace,conversation_id:receipt.conversation_id,
   phase:'PlanReady',generation_id:'00000000-0000-0000-0000-000000000052'});
  const first=w.cycle(f.root,now,false,{traceRoot});
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  const firstRow=JSON.parse(fs.readFileSync(sampleFile,'utf8').trim());
  assert.equal(firstRow.task_id,'TEST_WATCHDOG_TASK_ID');
  assert.equal(firstRow.phase,'PlanReady');
  assert.equal(firstRow.generation_id,'00000000-0000-0000-0000-000000000052');
  assert.equal(firstRow.status,'UNCHANGED');
  assert.equal(firstRow.baseline,true);
  assert.equal(firstRow.execution_evidence_status,'UNKNOWN');
  assert.equal(firstRow.activity_accounting,'UNKNOWN_NO_ACTIVE_TIME_CREDIT');
  assert.equal(firstRow.bytes_total,19);
  assert.equal(JSON.stringify(firstRow).includes('private trace line'),false);
  fs.appendFileSync(traceFile,'another private line\n');
  const second=w.cycle(f.root,now+60_000,false,{traceRoot});
  const rows=fs.readFileSync(sampleFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(rows.length,2);
  assert.equal(rows[1].status,'GROWING');
  assert.equal(rows[1].delta_bytes,21);
  assert.equal(rows[1].execution_evidence_status,'ACTIVE_ACTIVITY_OBSERVED');
  assert.equal(rows[1].execution_evidence_source,'PINNED_CURSOR_TOOLS_TRACE_STAT');
  assert.equal(rows[1].activity_accounting,'OBSERVED_STATUS_ONLY_NO_DURATION_INFERENCE');
  assert.equal(rows[1].observation_window_start_at,rows[0].sampled_at);
  const resumed=w.traceProgressSample(f.root,task,receipt,{state:'DISPATCHED'},
   {conversation_id:receipt.conversation_id,native_interaction:{status:'NETWORK_FAILURE_VISIBLE',
    observed_at:new Date(now+60000).toISOString(),source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY'}},now+120000,
   {traceRoot,nativeInteraction:{status:'GENERATING',source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY'}}).record;
  assert.equal(resumed.execution_evidence_status,'ACTIVE_GENERATING_OBSERVED');
  assert.equal(resumed.interruption_transition.status,'ACTIVITY_OBSERVED_AFTER_INTERRUPTION');
  assert.equal(resumed.interruption_transition.interval_precision,'BOUNDED_BY_OBSERVATIONS_NO_DURATION_INFERENCE');
  assert.equal(resumed.interruption_transition.current_generation_id,'00000000-0000-0000-0000-000000000052');
  assert.equal(second.jobs[0].idle_seconds,0);
 }finally{f.cleanup()}
});

test('watchdog can trace one exact active binding when the submitted receipt lacks conversation binding',()=>{
 const f=fixture(),traceRoot=path.join(f.root,'isolated-agent-traces');
 try{
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_WATCHDOG_LATE_BIND_TASK';receipt.workspace='C:\\safe-workspace\\study-project';
  receipt.conversation_id=null;write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,
   workspace:receipt.workspace,deliverables:[]});
  const conversation='00000000-0000-4000-8000-000000000053';
  write(path.join(f.root,'state','cursor-wake-binding.json'),{schema_version:1,state:'ARMED',no_retry:true,
   task_token:TOKEN,task_id:receipt.task_id,phase:'BuildComplete',expected_workspace:receipt.workspace,
   conversation_id:conversation,generation_id:null});
  const traceFile=path.join(traceRoot,'study-project',conversation,'tools.jsonl');
  write(traceFile,'private trace line\n');
  const result=w.cycle(f.root,now,false,{traceRoot});
  assert.equal(result.jobs[0].progress_kind,'cursor-tools');
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  const sample=JSON.parse(fs.readFileSync(sampleFile,'utf8').trim());
  assert.equal(sample.status,'UNCHANGED');
  assert.equal(sample.phase,'BuildComplete');
  assert.equal(sample.conversation_id,conversation);
  assert.equal(sample.trace_identity_source,'EXACT_ACTIVE_WAKE_BINDING');
  assert.equal(sample.generation_id,null,'the armed Plan generation is not mislabeled as a Build generation');
  assert.equal(JSON.stringify(sample).includes('private trace line'),false);
 }finally{f.cleanup()}
});

test('watchdog refuses a receipt-to-binding conversation or workspace conflict',()=>{
 const f=fixture(),traceRoot=path.join(f.root,'isolated-agent-traces');
 try{
  const receipt=JSON.parse(fs.readFileSync(path.join(f.root,'dispatches',TOKEN+'.json'),'utf8'));
  receipt.task_id='TEST_WATCHDOG_BINDING_CONFLICT';receipt.workspace='C:\\safe-workspace\\study-project';
  receipt.conversation_id=null;
  write(path.join(f.root,'dispatches',TOKEN+'.json'),receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,
   workspace:receipt.workspace,deliverables:[]});
  write(path.join(f.root,'state','cursor-wake-binding.json'),{schema_version:1,state:'ARMED',no_retry:true,
   task_token:TOKEN,task_id:receipt.task_id,phase:'BuildComplete',expected_workspace:'C:\\other-workspace\\study-project',
   conversation_id:'00000000-0000-4000-8000-000000000055'});
  const unrelated=path.join(traceRoot,'study-project','00000000-0000-4000-8000-000000000056','tools.jsonl');
  write(unrelated,'not the pinned trace');
  const result=w.cycle(f.root,now,false,{traceRoot});
  assert.equal(result.jobs[0].progress_kind,'dispatch');
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  const sample=JSON.parse(fs.readFileSync(sampleFile,'utf8').trim());
  assert.equal(sample.status,'UNAVAILABLE');
  assert.equal(sample.reason_code,'TRACE_BINDING_UNAVAILABLE');
  assert.equal(sample.conversation_id,null);
  assert.equal(sample.trace_identity_source,null);
 }finally{f.cleanup()}
});

test('watchdog incrementally records structured transcript turn errors without transcript text',()=>{
 const f=fixture(),projectsRoot=path.join(f.root,'projects'),conversation='00000000-0000-4000-8000-000000000057';
 try{
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json'),receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_WATCHDOG_TRANSCRIPT_ERROR';receipt.workspace=f.workspace;receipt.conversation_id=conversation;
  write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,workspace:f.workspace,deliverables:[]});
  const transcript=path.join(projectsRoot,'project','agent-transcripts',conversation,conversation+'.jsonl');
  write(transcript,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
  const baseline=w.cycle(f.root,now,false,{projectsRoot});
  assert.equal(baseline.transcript_error_candidates,0);
  const previous=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'),'utf8'));
  const offset=previous.items[TOKEN].transcript_cursor.offset_bytes;
  const secretBody='PRIVATE_USER_TEXT_THAT_MUST_NOT_BE_STORED';
  const firstText='\n'+JSON.stringify({type:'turn_ended',status:'error',error:'Connection failed repeatedly',message:secretBody})+'\n';
  fs.appendFileSync(transcript,firstText);
  const observed=w.cycle(f.root,now+60000,false,{projectsRoot});
  assert.equal(observed.transcript_error_candidates,1);
  assert.equal(observed.transcript_error_records_written,1);
  const errorFile=path.join(f.root,'state','controller-watchdog','transcript-errors',TOKEN+'.jsonl');
  const event=JSON.parse(fs.readFileSync(errorFile,'utf8').trim());
  assert.equal(event.error_category,'NETWORK_TRANSPORT');
  assert.equal(event.error_code,'CURSOR_CONNECTION_FAILED_REPEATEDLY');
  assert.equal(event.line_offset_bytes,offset+1,'blank JSONL lines still advance the byte location');
  assert.equal(event.transcript_event_timestamp,null);
  assert.equal(event.generation_id,null);
  assert.equal(event.task_outcome,'UNKNOWN');
  assert.equal(event.no_retry,true);
  assert.equal(event.requires_current_ui_verification,true);
  assert.equal(JSON.stringify(event).includes(secretBody),false);
  const duplicate=w.cycle(f.root,now+120000,false,{projectsRoot});
  assert.equal(duplicate.transcript_error_candidates,0);
  assert.equal(duplicate.transcript_error_records_written,0);
  assert.equal(fs.readFileSync(errorFile,'utf8').trim().split(/\r?\n/).length,1);
  const secondRow=JSON.stringify({type:'turn_ended',status:'error',error:'ERR_CONNECTION_RESET'});
  fs.appendFileSync(transcript,secondRow+'\n');
  const second=w.cycle(f.root,now+180000,false,{projectsRoot});
  assert.equal(second.transcript_error_records_written,1);
  const events=fs.readFileSync(errorFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(events.length,2);
  assert.equal(events[1].line_offset_bytes,offset+Buffer.byteLength(firstText));
  assert.equal(events[1].error_category,'NETWORK_TRANSPORT');
 }finally{f.cleanup()}
});

test('watchdog distinguishes non-network turn errors and retains the cursor after event-log write failure',()=>{
 const f=fixture(),projectsRoot=path.join(f.root,'projects'),conversation='00000000-0000-4000-8000-000000000058';
 try{
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json'),receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_WATCHDOG_TRANSCRIPT_WRITE_FAILURE';receipt.workspace=f.workspace;receipt.conversation_id=conversation;
  write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,workspace:f.workspace,deliverables:[]});
  const transcript=path.join(projectsRoot,'project','agent-transcripts',conversation,conversation+'.jsonl');
  write(transcript,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
  w.cycle(f.root,now,false,{projectsRoot});
  const prior=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'),'utf8'))
   .items[TOKEN].transcript_cursor;
  fs.appendFileSync(transcript,JSON.stringify({type:'turn_ended',status:'error',error:'Build assertion failed'})+'\n');
  write(path.join(f.root,'state','controller-watchdog','transcript-errors'),'not a directory');
  const failed=w.cycle(f.root,now+60000,false,{projectsRoot});
  assert.equal(failed.transcript_error_write_failures,1);
  let tracker=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'),'utf8'));
  assert.equal(tracker.items[TOKEN].transcript_cursor.offset_bytes,prior.offset_bytes);
  fs.rmSync(path.join(f.root,'state','controller-watchdog','transcript-errors'));
  const retried=w.cycle(f.root,now+120000,false,{projectsRoot});
  assert.equal(retried.transcript_error_records_written,1);
  const event=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','transcript-errors',TOKEN+'.jsonl'),'utf8').trim());
  assert.equal(event.error_category,'EXECUTION');
  assert.equal(event.task_outcome,'UNKNOWN');
  tracker=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'),'utf8'));
  assert.ok(tracker.items[TOKEN].transcript_cursor.offset_bytes>prior.offset_bytes);
 }finally{f.cleanup()}
});

test('trace rotation, unavailable binding and sample-log failure do not alter task state',()=>{
 const f=fixture();
 try{
  const traceRoot=path.join(f.root,'isolated-agent-traces');
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.workspace='C:\\safe-workspace\\study-project';
  write(receiptFile,receipt);
  const taskFile=path.join(f.root,'tasks',TOKEN+'.json'),task=JSON.parse(fs.readFileSync(taskFile,'utf8'));
  task.workspace=receipt.workspace;write(taskFile,task);
  const traceFile=path.join(traceRoot,'study-project',receipt.conversation_id,'tools.jsonl');
  write(traceFile,'12345678901234567890');
  w.cycle(f.root,now,false,{traceRoot});
  write(traceFile,'short');
  w.cycle(f.root,now+60_000,false,{traceRoot});
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  const rows=fs.readFileSync(sampleFile,'utf8').trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(rows[1].status,'ROTATED');
  fs.rmSync(traceFile);
  w.cycle(f.root,now+120_000,false,{traceRoot});
  assert.equal(JSON.parse(fs.readFileSync(sampleFile,'utf8').trim().split(/\r?\n/).at(-1)).status,'UNAVAILABLE');
  fs.mkdirSync(sampleFile+'.blocked');
  fs.renameSync(sampleFile,sampleFile+'.blocked/original.jsonl');
  fs.mkdirSync(sampleFile);
  const result=w.cycle(f.root,now+180_000,false,{traceRoot});
  assert.equal(result.jobs.length,1);
  assert.equal(result.jobs[0].state,'DISPATCHED');
  assert.equal(result.events_emitted,0);
  assert.equal(result.trace_sample_write_failures,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json')))
   .items[TOKEN].trace_sample.log_status,'WRITE_FAILED');
 }finally{f.cleanup()}
});

test('watchdog once CLI honors the configured trace root and appends a bound sample',()=>{
 const f=fixture();
 try{
  const traceRoot=path.join(f.root,'configured-traces');
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_WATCHDOG_CLI_TASK';
  receipt.workspace='C:\\safe-workspace\\study-project';
  write(receiptFile,receipt);
  const taskFile=path.join(f.root,'tasks',TOKEN+'.json'),task=JSON.parse(fs.readFileSync(taskFile,'utf8'));
  task.task_id=receipt.task_id;task.workspace=receipt.workspace;write(taskFile,task);
  write(path.join(f.root,'state','cursor-wake-binding.json'),{state:'ARMED',no_retry:true,task_token:TOKEN,
   task_id:receipt.task_id,expected_workspace:receipt.workspace,conversation_id:receipt.conversation_id,
   generation_id:'00000000-0000-0000-0000-000000000053',
   phase:'BuildComplete'});
  const traceFile=path.join(traceRoot,'study-project',receipt.conversation_id,'tools.jsonl');
  write(traceFile,'must not be copied into the sample');
  const cli=cp.spawnSync(process.execPath,[path.resolve(__dirname,'../../src/watchers/controller-activity-watchdog.js'),'once'],{
   encoding:'utf8',windowsHide:true,timeout:10_000,env:{...process.env,
    CONTROLLER_LOOP_ROOT:f.root,CONTROLLER_LOOP_TRACE_ROOT:traceRoot}});
  assert.equal(cli.status,0,cli.stderr);
  const outcome=JSON.parse(cli.stdout);
  assert.equal(outcome.active_tasks,1);
  assert.equal(outcome.events_emitted,0);
  assert.equal(outcome.trace_samples_written,1);
  assert.equal(outcome.trace_sample_write_failures,0);
  const day=new Date().toISOString().slice(0,10);
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.'+day+'.jsonl');
  const sample=JSON.parse(fs.readFileSync(sampleFile,'utf8').trim());
  assert.equal(sample.status,'UNCHANGED');
  assert.equal(sample.baseline,true);
  assert.equal(sample.task_id,'TEST_WATCHDOG_CLI_TASK');
  assert.equal(sample.generation_id,'00000000-0000-0000-0000-000000000053');
  assert.equal(JSON.stringify(sample).includes('must not be copied'),false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'state',TOKEN+'.json'))).state,'DISPATCHED');
 }finally{f.cleanup()}
});

test('watchdog binds a late unique exact transcript once and leaves ambiguous receipts unbound',()=>{
 const runCase=ambiguous=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'watchdog-late-binding-'));
  const transcriptRoot=path.join(root,'isolated-transcripts');
  const token=ambiguous?'TEST_LATE_BIND_AMBIG_0001':'TEST_LATE_BIND_UNIQUE_0001';
  const taskId='TEST-LATE-BIND-'+(ambiguous?'AMBIG':'UNIQUE');
  const workspace=runner.WORKSPACE;
  const prompt='TASK_TOKEN: '+token+'\nTASK_ID: '+taskId+'\nExact test prompt for delayed transcript binding.';
  const updatedAt=new Date(Date.now()-5000).toISOString();
  write(path.join(root,'dispatches',token+'.json'),{task_token:token,task_id:taskId,status:'SUBMITTED',
   workspace,updated_at:updatedAt,conversation_id:null,conversation_binding_pending:true,no_retry:true});
  write(path.join(root,'tasks',token+'.json'),{task_token:token,task_id:taskId,workspace,prompt,deliverables:[]});
  write(path.join(root,'state',token+'.json'),{task_token:token,state:'DISPATCHED',updated_at:updatedAt});
  write(path.join(root,'batch-ledgers','TEST_LATE_BIND_BATCH_0001.json'),{batch_id:'TEST_LATE_BIND_BATCH_0001',
   status:'OPEN',tasks:[{task_token:token,task_id:taskId,resolution:null}]});
  bindingStore.writeActiveBinding(root,{task_id:taskId,task_token:token,plan_token:'TEST_LATE_BIND_PLAN_0001',
   run_id:'TEST_LATE_BIND_RUN_0001',expected_workspace:workspace,state:'ARMED',no_retry:true,
   phase:'PlanReady',expected_model:{model:'test-model'},conversation_id:null,generation_id:null});
  const ids=['00000000-0000-4000-8000-000000000071'];
  if(ambiguous)ids.push('00000000-0000-4000-8000-000000000072');
  for(const id of ids){
   const transcriptFile=path.join(transcriptRoot,id,id+'.jsonl');
   write(transcriptFile,JSON.stringify({role:'user',message:{content:[{type:'text',text:prompt}]}})+'\n');
  }
  const first=w.cycle(root,Date.now(),false,{transcriptRoot});
  const receiptFile=path.join(root,'dispatches',token+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  if(ambiguous){
   assert.equal(first.conversation_binding_reconciliation.items[0].status,'AMBIGUOUS');
   assert.equal(receipt.conversation_id,null);
   assert.equal(bindingStore.readActiveBinding(root).conversation_id,null);
  }else{
   assert.equal(first.conversation_binding_reconciliation.bound,1);
   assert.equal(receipt.conversation_id,ids[0]);
   assert.equal(receipt.conversation_binding_pending,false);
   assert.equal(receipt.no_retry,true);
   assert.equal(bindingStore.readActiveBinding(root).conversation_id,ids[0]);
   const before=fs.readFileSync(receiptFile,'utf8');
   const second=w.cycle(root,Date.now()+1000,false,{transcriptRoot});
   assert.equal(second.conversation_binding_reconciliation.bound,0);
   assert.equal(fs.readFileSync(receiptFile,'utf8'),before,'reconciliation is idempotent');
  }
  fs.rmSync(root,{recursive:true,force:true});
 };
 runCase(false);runCase(true);
});

test('pending binding uses unique native task markers to classify Questions without storing question text',()=>{
 const f=fixture(8),conversation='00000000-0000-4000-8000-000000000091',taskId='TEST_PENDING_NATIVE_QUESTION';
 try{
  const prompt='TASK_TOKEN: '+TOKEN+'\nTASK_ID: '+taskId+'\nExact registered task prompt.';
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  write(receiptFile,{task_token:TOKEN,task_id:taskId,status:'SUBMITTED',workspace:f.workspace,
   updated_at:new Date(now-8*60000).toISOString(),conversation_id:null,conversation_binding_pending:true,
   no_retry:true,envelope_sha256:'a'.repeat(64)});
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:taskId,workspace:f.workspace,
   prompt,deliverables:[]});
  write(path.join(f.root,'state',TOKEN+'.json'),{task_token:TOKEN,state:'DISPATCHED',updated_at:new Date(now-8*60000).toISOString()});
  write(path.join(f.root,'batch-ledgers',BATCH+'.json'),{batch_id:BATCH,status:'OPEN',tasks:[{task_token:TOKEN,task_id:taskId,resolution:null}]});
  bindingStore.writeActiveBinding(f.root,{task_id:taskId,task_token:TOKEN,plan_token:'TEST_PENDING_PLAN_0001',
   run_id:'TEST_PENDING_RUN_0001',expected_workspace:f.workspace,state:'ARMED',no_retry:true,phase:'PlanReady',
   expected_model:{model:'test-model'},conversation_id:null,generation_id:null});
  const options={nativePendingConversationObserver:()=>({ok:true,stage:'PENDING_CONVERSATION_OBSERVATION',
    task_token:TOKEN,task_id:taskId,workspace_binding:'EXACT_REGISTERED_TASK',status:'WAITING_FOR_ANSWER',
    conversation_id:conversation,task_identity_source:'EXACT_TASK_AND_TOKEN_IN_SELECTED_CONVERSATION',
    task_marker_visible:true,task_id_marker_visible:true,task_marker_message_count:1,selected_conversation_count:1,
    question_surface:'CURSOR_QUESTIONNAIRE_DOM',question_option_count:3,observed_at:new Date(now).toISOString(),
    no_focus:true,focus_state_unchanged:true}),
   nativeInteractionObserver:scope=>({status:'WAITING_FOR_ANSWER',source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',
    observed_at:scope.observed_at,conversation_id:scope.identity.conversation_id,generation_id:null,
    generation_bound:false,question_surface:'CURSOR_QUESTIONNAIRE_DOM',question_option_count:3,
    selected_question_option_count:0,task_outcome:'UNKNOWN',no_retry:true,no_auto_action:true}),
   transcriptRoot:path.join(f.root,'isolated-transcripts'),traceRoot:path.join(f.root,'traces'),
   projectsRoot:path.join(f.root,'projects')};
  const first=w.cycle(f.root,now,false,options);
  assert.equal(first.conversation_binding_reconciliation.bound,1);
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  assert.equal(receipt.conversation_id,conversation);
  assert.equal(receipt.conversation_binding_pending,false);
  assert.equal(receipt.conversation_binding.generation_bound,false);
  assert.equal(bindingStore.readActiveBinding(f.root).generation_id,null);
  assert.equal(first.jobs[0].waiting_for_answer,true);
  assert.equal(first.jobs[0].native_interaction_status,'WAITING_FOR_ANSWER');
  const traceSample=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl'),'utf8').trim());
  assert.equal(traceSample.execution_evidence_status,'WAITING_FOR_ANSWER');
  assert.equal(traceSample.execution_evidence_source,'PRIMARY_CURSOR_CDP_DOM_READ_ONLY');
  assert.equal(traceSample.activity_accounting,'OBSERVED_STATUS_ONLY_NO_DURATION_INFERENCE');
  assert.equal(traceSample.generation_id,null);
  assert.equal(first.interaction_events_due,1);
  assert.equal(first.events_emitted,1);
  const event=JSON.parse(fs.readFileSync(first.event_files[0],'utf8'));
  assert.equal(event.detail.conversation_id,conversation);
  assert.equal(event.detail.generation_bound,false);
  assert.equal(event.detail.no_auto_action,true);
  assert.equal(JSON.stringify(first).includes('question text must never persist'),false);
  const saved=fs.readFileSync(path.join(f.root,'dispatches',TOKEN+'.json'),'utf8');
  assert.equal(w.cycle(f.root,now+60000,false,options).events_emitted,0);
  assert.equal(fs.readFileSync(path.join(f.root,'dispatches',TOKEN+'.json'),'utf8'),saved);
 }finally{f.cleanup()}
});

test('pending native identity ambiguity never binds a conversation or emits a question event',()=>{
 const f=fixture(8),taskId='TEST_PENDING_NATIVE_AMBIGUOUS';
 try{
  const prompt='TASK_TOKEN: '+TOKEN+'\nTASK_ID: '+taskId+'\nExact registered task prompt.';
  write(path.join(f.root,'dispatches',TOKEN+'.json'),{task_token:TOKEN,task_id:taskId,status:'SUBMITTED',
   workspace:f.workspace,updated_at:new Date(now-8*60000).toISOString(),conversation_id:null,
   conversation_binding_pending:true,no_retry:true,envelope_sha256:'b'.repeat(64)});
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:taskId,workspace:f.workspace,prompt,deliverables:[]});
  write(path.join(f.root,'state',TOKEN+'.json'),{task_token:TOKEN,state:'DISPATCHED',updated_at:new Date(now-8*60000).toISOString()});
  write(path.join(f.root,'batch-ledgers',BATCH+'.json'),{batch_id:BATCH,status:'OPEN',tasks:[{task_token:TOKEN,task_id:taskId,resolution:null}]});
  bindingStore.writeActiveBinding(f.root,{task_id:taskId,task_token:TOKEN,plan_token:'TEST_PENDING_PLAN_0002',
   run_id:'TEST_PENDING_RUN_0002',expected_workspace:f.workspace,state:'ARMED',no_retry:true,phase:'PlanReady',conversation_id:null,generation_id:null});
  const result=w.cycle(f.root,now,false,{transcriptRoot:path.join(f.root,'isolated-transcripts'),
   nativePendingConversationObserver:()=>({ok:true,stage:'PENDING_CONVERSATION_OBSERVATION',task_token:TOKEN,
    task_id:taskId,workspace_binding:'EXACT_REGISTERED_TASK',status:'WAITING_FOR_ANSWER',
    conversation_id:'00000000-0000-4000-8000-000000000092',task_identity_source:'EXACT_TASK_AND_TOKEN_IN_SELECTED_CONVERSATION',
    task_marker_visible:true,task_id_marker_visible:true,task_marker_message_count:2,selected_conversation_count:1,
    no_focus:true,focus_state_unchanged:true})});
  assert.equal(result.conversation_binding_reconciliation.items[0].status,'TRANSCRIPT_AND_NATIVE_BINDING_UNAVAILABLE');
  assert.equal(result.conversation_binding_reconciliation.items[0].native_reason_code,'TASK_MARKER_PROOF_INCOMPLETE');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'dispatches',TOKEN+'.json'),'utf8')).conversation_id,null);
  assert.equal(bindingStore.readActiveBinding(f.root).conversation_id,null);
  assert.equal(result.interaction_events_due,0);
 }finally{f.cleanup()}
});

test('watchdog records waiting-for-answer separately and suppresses only that stall alert',()=>{
 const f=fixture(8);
 try{
  const project='study-project',conversation='00000000-0000-4000-8000-000000000081';
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_ASK_STATE';receipt.workspace='C:\\safe-workspace\\'+project;receipt.conversation_id=conversation;
  write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:'TEST_ASK_STATE',workspace:receipt.workspace,deliverables:[]});
  const projectsRoot=path.join(f.root,'projects');
  const transcript=path.join(projectsRoot,project,'agent-transcripts',conversation,conversation+'.jsonl');
  const ask={role:'assistant',message:{content:[{type:'tool_use',name:'AskQuestion',input:{question:'synthetic private-choice-text'}}]}};
  write(transcript,JSON.stringify(ask)+'\n');
  const waiting=w.cycle(f.root,now,false,{traceRoot:path.join(f.root,'traces'),projectsRoot});
  assert.equal(waiting.events_emitted,0);
  assert.equal(waiting.jobs[0].waiting_for_answer,true);
  assert.equal(waiting.jobs[0].interaction_status,'WAITING_FOR_ANSWER');
  assert.equal(waiting.jobs[0].progress_kind,'cursor-question');
  assert.equal(JSON.stringify(waiting).includes('synthetic private-choice-text'),false);
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  assert.equal(JSON.parse(fs.readFileSync(sampleFile,'utf8').trim()).interaction_status,'WAITING_FOR_ANSWER');
  fs.appendFileSync(transcript,JSON.stringify({role:'user',message:{content:[{type:'text',text:'selected'}]}})+'\n');
  const answered=w.cycle(f.root,now+60_000,false,{traceRoot:path.join(f.root,'traces'),projectsRoot});
  assert.equal(answered.jobs[0].waiting_for_answer,false);
  assert.equal(answered.jobs[0].interaction_status,'QUESTION_ANSWERED');
  assert.equal(answered.events_emitted,0,'answer transition resets the no-progress clock');
  assert.equal(w.cycle(f.root,now+7*60_000,false,{traceRoot:path.join(f.root,'traces'),projectsRoot}).events_emitted,1,
   'ordinary stall monitoring resumes after a question is answered');
 }finally{f.cleanup()}
});

test('transcript absence does not claim that Cursor native Questions are clear',()=>{
 const f=fixture(8);
 try{
  const project='study-project',conversation='00000000-0000-4000-8000-000000000082';
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_NATIVE_QUESTION_UNKNOWN';receipt.workspace='C:\\safe-workspace\\'+project;
  receipt.conversation_id=conversation;write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,
   workspace:receipt.workspace,deliverables:[]});
  const projectsRoot=path.join(f.root,'projects');
  const transcript=path.join(projectsRoot,project,'agent-transcripts',conversation,conversation+'.jsonl');
  write(transcript,JSON.stringify({role:'assistant',message:{content:[{type:'text',text:'working'}]}})+'\n');
  const result=w.cycle(f.root,now,false,{traceRoot:path.join(f.root,'traces'),projectsRoot});
  assert.equal(result.jobs[0].interaction_status,'NO_TRANSCRIPT_ASKQUESTION');
  assert.equal(result.jobs[0].waiting_for_answer,false);
  assert.equal(result.jobs[0].native_question_surface,'NOT_OBSERVED');
  assert.equal(result.jobs[0].question_observation_source,'CURSOR_AGENT_TRANSCRIPT');
  const sampleFile=path.join(f.root,'state','controller-watchdog','trace-samples',TOKEN+'.2026-10-23.jsonl');
  const sample=JSON.parse(fs.readFileSync(sampleFile,'utf8').trim());
  assert.equal(sample.question_observation_source,'CURSOR_AGENT_TRANSCRIPT');
  assert.equal(sample.native_question_surface,'NOT_OBSERVED');
  assert.equal(JSON.stringify(result).includes('working'),false);
 }finally{f.cleanup()}
});

test('native interaction observation is task-scoped before generation binding and emits once',()=>{
 const f=fixture(8);
 try{
  const conversation='00000000-0000-4000-8000-000000000083',taskId='TEST_NATIVE_WAITING';
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id=taskId;receipt.workspace=f.workspace;receipt.conversation_id=conversation;receipt.no_retry=true;
  write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:taskId,
   workspace:f.workspace,deliverables:[]});
  bindingStore.writeActiveBinding(f.root,{state:'ARMED',no_retry:true,task_id:taskId,task_token:TOKEN,
   expected_workspace:f.workspace,phase:'PlanReady',conversation_id:conversation,generation_id:null});
  const observer=scope=>({status:'WAITING_FOR_ANSWER',source:'PRIMARY_CURSOR_CDP_DOM_READ_ONLY',
   observed_at:scope.observed_at,conversation_id:scope.identity.conversation_id,generation_id:null,
   generation_bound:false,question_surface:'CURSOR_QUESTIONNAIRE_DOM',question_option_count:4,
   selected_question_option_count:1,task_outcome:'UNKNOWN',no_retry:true,no_auto_action:true});
  const options={nativeInteractionObserver:observer,traceRoot:path.join(f.root,'traces'),
   projectsRoot:path.join(f.root,'projects')};
  const first=w.cycle(f.root,now,false,options);
  assert.equal(first.jobs[0].waiting_for_answer,true);
  assert.equal(first.jobs[0].native_interaction_status,'WAITING_FOR_ANSWER');
  assert.equal(first.jobs[0].native_resume_control_count,undefined);
  assert.equal(first.jobs[0].native_interaction_event_id.length,16);
  assert.equal(first.interaction_events_due,1);
  assert.equal(first.events_emitted,1);
  const savedTracker=JSON.parse(fs.readFileSync(path.join(f.root,'state','controller-watchdog','tracker.json'),'utf8'));
  assert.equal(savedTracker.items[TOKEN].native_interaction.generation_bound,false);
  assert.equal(JSON.stringify(first).includes('private-choice-text'),false);
  const event=JSON.parse(fs.readFileSync(first.event_files[0],'utf8'));
  assert.equal(event.event_type,'TASK_CONTROLLER_INTERACTION_OBSERVED');
  assert.equal(event.detail.reason,'WAITING_FOR_ANSWER');
  assert.equal(event.detail.generation_bound,false);
  assert.equal(event.detail.no_auto_action,true);
  assert.equal(bridge.actionability(event,f.root).code,'ACTIONABLE');
  assert.equal(w.cycle(f.root,now+60000,false,options).events_emitted,0,'same interaction is deduplicated');
 }finally{f.cleanup()}
});

test('native interaction observer is not called for a conversation or binding mismatch',()=>{
 const f=fixture(1);let calls=0;
 try{
  const receiptFile=path.join(f.root,'dispatches',TOKEN+'.json'),receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
  receipt.task_id='TEST_NATIVE_MISMATCH';receipt.workspace=f.workspace;
  write(receiptFile,receipt);
  write(path.join(f.root,'tasks',TOKEN+'.json'),{task_token:TOKEN,task_id:receipt.task_id,
   workspace:f.workspace,deliverables:[]});
  bindingStore.writeActiveBinding(f.root,{state:'ARMED',no_retry:true,task_id:'OTHER_TASK',task_token:TOKEN,
   expected_workspace:f.workspace,phase:'PlanReady',conversation_id:receipt.conversation_id,generation_id:null});
  const result=w.cycle(f.root,now,false,{nativeInteractionObserver:()=>{calls++;return {status:'WAITING_FOR_ANSWER'}},
   traceRoot:path.join(f.root,'traces'),projectsRoot:path.join(f.root,'projects')});
  assert.equal(calls,0,JSON.stringify(result.jobs[0]));
  assert.equal(result.jobs[0].native_interaction_status,'UNKNOWN');
  assert.equal(result.jobs[0].native_interaction_reason_code,'ACTIVE_BINDING_SCOPE_UNVERIFIED');
  assert.equal(result.events_emitted,0);
 }finally{f.cleanup()}
});

test('cycle assesses real terminal evidence without inventing a claim or native handoff',()=>{
 const f=fixture(1);
 try{
  const conv='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333';
  const b={schema_version:1,state:'ARMED',no_retry:true,task_id:'DOT-INFRA-32-WATCHDOG-TEST-20261225',
   task_token:TOKEN,phase:'PlanReady',expected_model:'claude-opus-5-6-high',
   expected_workspace:f.workspace,codex_thread_id:thread,codex_thread_title:'test',
   plan_token:'PLAN_WATCHDOG_TEST_20261225',plans_directory:f.root,conversation_id:conv};
  bindingStore.writeActiveBinding(f.root,b);
  const traceDir=path.join(f.root,'traces',path.win32.basename(f.workspace),conv);
  const tx=path.join(traceDir,conv+'.jsonl');
  write(tx,[{role:'user',message:{content:[{type:'text',text:'TASK_TOKEN: '+TOKEN}]}},
   {type:'turn_ended',status:'success'}].map(x=>JSON.stringify(x)).join('\n')+'\n');
  write(path.join(traceDir,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',
   conversation_id:conv,generation_id:gen,transcript_path:tx})+'\n');
  let escalations=0;
  const result=w.cycle(f.root,now,false,{traceRoot:path.join(f.root,'traces'),
   escalateContinuationRequired:()=>{escalations++;return {ok:true,code:'TEST_NO_SEND'}}});
  assert.equal(result.continuation_assessment.status,'UNCLAIMED_REAL_TERMINAL_OBSERVED');
  assert.equal(result.continuation_assessment.claim_id,null);
  assert.equal(result.continuation_assessment.claim_file,null);
  assert.equal(result.continuation_assessment.receipt_claimed,false);
  assert.equal(result.continuation_assessment.send_state,'UNKNOWN');
  assert.equal(result.continuation_assessment.escalation_attempted,false);
  assert.equal(escalations,0);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-event-claims')),false);
 }finally{f.cleanup()}
});

test('cycle deduplicates identity-bound continuation across cycles for persisted proven refusal',()=>{
 const f=fixture(1);
 try{
  const conv='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333';
  const b={schema_version:1,state:'ARMED',no_retry:true,task_id:'DOT-INFRA-32-WATCHDOG-TEST-20261225',
   task_token:TOKEN,phase:'PlanReady',expected_model:'claude-opus-5-6-high',
   expected_workspace:f.workspace,codex_thread_id:thread,codex_thread_title:'test',
   plan_token:'PLAN_WATCHDOG_TEST_20261225',plans_directory:f.root,conversation_id:conv};
  bindingStore.writeActiveBinding(f.root,b);
  const claim={schema_version:1,status:'COMPOSER_NOT_EMPTY',no_retry:true,task_id:b.task_id,
   task_token:TOKEN,phase:'PlanReady',receiver_status:'COMPOSER_NOT_EMPTY',receiver_exit_code:4,
   receiver_send_attempted:false,receiver_stages:['post_idle_composer_pattern_verified'],
   binding:{...b,codex_wake_target_source:'REGISTERED_TASK_BINDING'},
   event:{hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,model:b.expected_model}};
  const cid=require('node:crypto').createHash('sha256')
   .update([TOKEN,'PlanReady',conv,gen].join('\n')).digest('hex');
  write(path.join(f.root,'state','cursor-wake-event-claims',cid+'.json'),claim);
  let escalations=0;
  const opts={traceRoot:path.join(f.root,'traces'),
   escalateContinuationRequired:(c,file)=>{escalations++;assert.equal(path.basename(file),cid+'.json');
     return {ok:true,code:'TEST_NO_NETWORK'}}};
  const first=w.cycle(f.root,now,false,opts);
  assert.equal(first.continuation_assessment.status,'CONTINUATION_PRE_SEND_REFUSAL');
  assert.equal(first.continuation_assessment.escalation_attempted,true);
  assert.equal(escalations,1);
  const second=w.cycle(f.root,now+60000,false,opts);
  assert.equal(escalations,1,'one authenticated event per identity marker across cycles; no resend');
  assert.equal(second.continuation_assessment.escalation_attempted,false);
  assert.equal(second.continuation_assessment.already_attempted,true);
  assert.equal(second.continuation_assessment.reason_code,'CONTINUATION_EVENT_ALREADY_ATTEMPTED_NO_RESEND');
  assert.equal(second.continuation_assessment.claim_id,cid);
 }finally{f.cleanup()}
});test('cross-project cycle posts one authenticated continuation event with zero claims and deduplicates across cycles',()=>{
 const f=fixture(1);
 try{
  const crypto=require('node:crypto');
  const taskId='DOT-LEARN-32-TEST-CONT-20261225',token='DOT_LEARN_32_TEST_CONT_20261225';
  const conv='971a311e-f7aa-47d1-a3fb-39a9f1377734',gen='8ad66825-99a4-432f-ba37-ec4761b92085';
  const thread='01a2785c-625d-79a1-b728-68899efd09e7',planToken='DOT_LEARN_32_TEST_PLAN_20261225';
  const projectId='super-automation-learning-tool';
  const workspace=path.join(f.root,projectId);fs.mkdirSync(workspace,{recursive:true});
  const plansDir=path.join(f.root,'plans');fs.mkdirSync(plansDir,{recursive:true});
  const planContent='# Plan\nTASK_ID: '+taskId+'\nTASK_TOKEN: '+token+'\nPLAN_TOKEN: '+planToken+'\n';
  const planFile=path.join(plansDir,'plan.plan.md');fs.writeFileSync(planFile,planContent);
  const planSha=crypto.createHash('sha256').update(planContent).digest('hex').toUpperCase();
  const b={schema_version:1,state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
   phase:'PlanReady',expected_model:'claude-opus-5-6-high',expected_workspace:workspace,
   codex_thread_id:thread,codex_wake_target_source:'REGISTERED_TASK_BINDING',
   plan_token:planToken,plans_directory:plansDir,conversation_id:conv};
  bindingStore.writeActiveBinding(f.root,b);
  write(path.join(f.root,'dispatches',token+'.json'),{task_token:token,task_id:taskId,
   status:'SUBMITTED',conversation_id:conv,plan_token:planToken,plan_sha256:planSha,workspace});
  write(path.join(f.root,'tasks',token+'.json'),{task_token:token,task_id:taskId,workspace});
  const traceDir=path.join(f.root,'traces',projectId,conv);
  const tx=path.join(traceDir,conv+'.jsonl');
  write(tx,'{"role":"user","message":{"content":[]}}\n{"type":"turn_ended","status":"success"}\n');
  write(path.join(traceDir,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',
   conversation_id:conv,generation_id:gen,transcript_path:tx,text:'',
   timestamp:'2026-12-25T03:11:12.000Z'})+'\n');
  write(path.join(traceDir,'handoffs','2026-12-25T03-11-12_'+gen+'.md'),
   '| Final Response | 2026-12-25T03:11:12.000Z |\n## 4. Final Response\n\n');
  const escalator=require('../../src/dispatcher/wake-failure-escalation.js');
  let comments=0,bodies=[];
  const options={traceRoot:path.join(f.root,'traces'),
   escalationOptions:{verifyTarget:()=>({ok:true}),postComment:(repo,issue,text)=>{
    comments++;bodies.push(text);
    assert.equal(repo,'Katemtia-Axelit/Multiagent_Loop');
    assert.equal(issue,32);
    return {ok:true,comment_id:5551,
     url:'https://github.com/Katemtia-Axelit/Multiagent_Loop/issues/32#issuecomment-5551'};
   }}};
  const first=w.cycle(f.root,now,false,options);
  assert.equal(first.continuation_assessment.status,'CONTINUATION_UNCLAIMED_REAL_TERMINAL');
  assert.equal(first.continuation_assessment.claim_id,null);
  assert.equal(first.continuation_assessment.claim_file,null);
  assert.equal(first.continuation_assessment.send_state,'UNKNOWN');
  assert.equal(first.continuation_assessment.escalation_attempted,true);
  assert.equal(first.continuation_assessment.code,'GITHUB_COMMENT_CREATED_UNREAD');
  assert.equal(comments,1);
  assert.equal(fs.existsSync(path.join(f.root,'state','cursor-wake-event-claims')),false);
  assert.match(bodies[0],/^\[DOT-WAKE\] #32 DOT-INFRA-32-CONTINUATION-EVIDENCE-20261225-1148 SYSTEM_EVENT/);
  assert.match(bodies[0],/claim_id: UNKNOWN/);
  assert.match(bodies[0],/send_state: UNKNOWN/);
  assert.match(bodies[0],/continuation_class: UNCLAIMED_REAL_TERMINAL/);
  assert.match(bodies[0],/evidence_sha256: [A-F0-9]{64}/);
  const second=w.cycle(f.root,now+60000,false,options);
  assert.equal(comments,1,'one event per identity marker across cycles; no resend on UNKNOWN');
  assert.equal(second.continuation_assessment.escalation_attempted,false);
  assert.equal(second.continuation_assessment.already_attempted,true);
  assert.equal(second.continuation_assessment.reason_code,'CONTINUATION_EVENT_ALREADY_ATTEMPTED_NO_RESEND');
 }finally{f.cleanup()}
});

test('multi-slot active leases never escalate observed continuation',()=>{
 const f=fixture(1);
 try{
  const socket=require('node:net');
  const conv='971a311e-f7aa-47d1-a3fb-39a9f1377734',gen='8ad66825-99a4-432f-ba37-ec4761b92085';
  const thread='01a2785c-625d-79a1-b728-68899efd09e7';
  const b={schema_version:1,state:'ARMED',no_retry:true,task_id:'DOT-INFRA-32-WATCHDOG-TEST-20261225',
   task_token:TOKEN,phase:'PlanReady',expected_model:'claude-opus-5-6-high',
   expected_workspace:f.workspace,codex_thread_id:thread,codex_wake_target_source:'REGISTERED_TASK_BINDING',
   plan_token:'PLAN_WATCHDOG_TEST_20261225',plans_directory:f.root,conversation_id:conv};
  bindingStore.writeActiveBinding(f.root,b);
  const poolStore=require('../../src/core/worker-pool-store.js');
  const savedWsMain=process.env.CONTROLLER_LOOP_WS_MAIN,savedWsTraining=process.env.CONTROLLER_LOOP_WS_TRAINING;
  const savedRoot=process.env.CONTROLLER_LOOP_ROOT;
  const dirA=fs.mkdtempSync(path.join(os.tmpdir(),'pool-a-')),dirB=fs.mkdtempSync(path.join(os.tmpdir(),'pool-b-'));
  process.env.CONTROLLER_LOOP_WS_MAIN=dirA;
  process.env.CONTROLLER_LOOP_WS_TRAINING=dirB;
  process.env.CONTROLLER_LOOP_ROOT=f.root;
  try{
   poolStore.writeConfig(f.root,{schema_version:1,capacity:2,resources:[
    {worker_id:'worker-1',project_id:'project-1',workspace_id:'main',workspace_path:dirA,
     controller_id:'sub-1',source_controller_id:'main-controller',target_controller_id:'sub-1',
     session_scope:'isolated',status:'REGISTERED'},
    {worker_id:'worker-2',project_id:'project-2',workspace_id:'training',workspace_path:dirB,
     controller_id:'sub-2',source_controller_id:'main-controller',target_controller_id:'sub-2',
     session_scope:'isolated',status:'REGISTERED'}]});
   poolStore.withPoolLock(f.root,{operation:'TEST_MULTI_LEASE'},()=>{
    for(const [i,token] of [TOKEN,'DOT_INFRA_32_OTHER_SLOT_0001'].entries()){
     const file=path.join(f.root,'state','worker-pool','leases','worker-'+(i+1)+'.json');
     fs.mkdirSync(path.dirname(file),{recursive:true});
     write(file,{schema_version:1,worker_id:'worker-'+(i+1),project_id:'project-'+(i+1),
      workspace_id:i?'training':'main',workspace_path:i?dirB:dirA,controller_id:'sub-'+(i+1),
      task_id:b.task_id,task_token:token,state:'ACTIVE',lease_epoch:1,no_retry:true,
      acquired_at:new Date(now).toISOString(),renewed_at:new Date(now).toISOString()});
    }
   });
   const result=w.cycle(f.root,now,false,{traceRoot:path.join(f.root,'traces'),
    escalateContinuationRequired:()=>{throw Error('MUST_NOT_ESCALATE_MULTI_SLOT')}});
   assert.equal(result.continuation_assessment.status,'NO_CONTINUATION_ELIGIBLE');
   assert.equal(result.continuation_assessment.reason_code,'POOL_TARGET_AMBIGUOUS_NO_SEND');
  }finally{
   if(savedWsMain===undefined)delete process.env.CONTROLLER_LOOP_WS_MAIN;else process.env.CONTROLLER_LOOP_WS_MAIN=savedWsMain;
   if(savedWsTraining===undefined)delete process.env.CONTROLLER_LOOP_WS_TRAINING;else process.env.CONTROLLER_LOOP_WS_TRAINING=savedWsTraining;
   if(savedRoot===undefined)delete process.env.CONTROLLER_LOOP_ROOT;else process.env.CONTROLLER_LOOP_ROOT=savedRoot;
   fs.rmSync(dirA,{recursive:true,force:true});fs.rmSync(dirB,{recursive:true,force:true});
  }
 }finally{f.cleanup()}
});

test('watchdog binds wake target identity on mismatch without releasing slots or using option injection',()=>{
 const f=fixture(1);
 try{
  const conv='11111111-1111-4111-8111-111111111111',gen='22222222-2222-4222-8222-222222222222';
  const thread='33333333-3333-4333-8333-333333333333';
  const b={schema_version:1,state:'ARMED',no_retry:true,
   task_id:'DOT-LEARN-110-124-FRONTEND-CONTINUATION-20261227-0615',
   task_token:'DOT_LEARN_110_124_FRONTEND_CONTINUATION_20261227_0615',phase:'BuildComplete',
   expected_model:'claude-opus-5-6-high',expected_workspace:f.workspace,
   codex_thread_id:thread,codex_thread_title:'学习控制器',
   plan_token:'DOT_LEARN_110_124_FRONTEND_CONTINUATION_PLAN',plans_directory:f.root,conversation_id:conv};
  bindingStore.writeActiveBinding(f.root,b);
  const claim={schema_version:1,status:'TARGET_THREAD_OR_MODE_MISMATCH',no_retry:true,
   task_id:b.task_id,task_token:b.task_token,phase:'BuildComplete',model:b.expected_model,
   receiver_status:'TARGET_THREAD_OR_MODE_MISMATCH',receiver_exit_code:4,
   receiver_send_attempted:false,receiver_ok:false,
   receiver_stages:['target_thread_and_composer_verified'],
   receiver_diagnostics:{observed_title:'观察',expected_title:'学习控制器'},
   binding:{...b,codex_wake_target_source:'REGISTERED_TASK_BINDING'},
   event:{hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,model:b.expected_model}};
  const cid=require('node:crypto').createHash('sha256')
   .update([b.task_token,'BuildComplete',conv,gen].join('\n')).digest('hex');
  write(path.join(f.root,'state','cursor-wake-event-claims',cid+'.json'),claim);
  const result=w.cycle(f.root,now,false,{traceRoot:path.join(f.root,'traces'),
   escalateContinuationRequired:()=>{throw Error('MUST_NOT_ESCALATE_MISMATCH')}});
  const assessment=result.continuation_assessment;
  assert.equal(assessment.wake_target.mismatch,true);
  assert.equal(assessment.wake_target.codex_thread_id,thread);
  assert.equal(assessment.wake_target.codex_thread_title,'学习控制器');
  assert.equal(assessment.wake_target.workspace,f.workspace);
  assert.equal(assessment.wake_target.conversation_id,conv);
  assert.equal(assessment.wake_target.model,b.expected_model);
  assert.equal(assessment.wake_target.observed_thread_title,'观察');
  assert.equal(assessment.wake_target.wake_send_state,'NOT_SENT');
  assert.equal(assessment.wake_target.recipient_received,false);
  assert.equal(assessment.wake_target.select_or_click_wrong_thread,false);
  assert.equal(assessment.wake_target.read_only,true);
  assert.equal(assessment.wake_target.slot_scoped,true);
  assert.equal(assessment.slot_released,false);
  assert.equal(assessment.wake_sent,false);
 }finally{f.cleanup()}
});
