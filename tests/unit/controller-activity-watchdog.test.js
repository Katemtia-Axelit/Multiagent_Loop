'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const w=require('../../src/watchers/controller-activity-watchdog.js');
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
   updated_at:start,conversation_id:'00000000-0000-0000-0000-000000000051'});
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
