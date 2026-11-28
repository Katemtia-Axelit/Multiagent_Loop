'use strict';
/**
 * long-running-watch.test.js
 *
 * Covers the CANONICAL batch ledger (`batch-ledgers/<ID>.json`, `tasks[]`)
 * as the source of truth, plus the legacy `batches/<ID>.json` fallback.
 *
 * The regression this locks: the watcher used to read only the legacy
 * `workers[]` layout, so against a canonical ledger it always reported
 * pending=0 and silently never alerted. See PLAN_MULTIAGENT_LOOP.md §1.1 D11.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const watch=require('../../src/watchers/long-running-watch.js');
const lint=require('../../src/core/task-contract-v2.js');

const TOKEN='LT_FAKE_SAFE_TEST_TOKEN',BATCH='LT_FAKE_WAVE';
const NOW=Date.UTC(2026,9,8,8,5,0);

function makeRoot(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'lt_watch_test_'));
 const put=(sub,name,value)=>{
  const dir=path.join(root,sub);fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value));
 };
 return {root,put};
}

function dispatchRecord(now){
 return {task_token:TOKEN,status:'SUBMITTED',updated_at:new Date(now-50*60000).toISOString()};
}

/** A canonical ledger with one unresolved, in-flight task row. */
function canonicalLedger(now,overrides={}){
 return {
  schema_version:1,batch_id:BATCH,title:'synthetic',status:'OPEN',
  tasks:[{sequence:1,task_token:TOKEN,task_id:'T',state:'RUNNING',mode:'Agent',resolution:null}],
  ...overrides
 };
}

test('canonical ledger row produces an overdue alert',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW));
 const found=watch.inspect(root,NOW);
 assert.equal(found.length,1,'canonical ledger row is overdue');
 assert.equal(found[0].task_token,TOKEN);
 assert.equal(found[0].batch_id,BATCH);
 assert.equal(found[0].no_auto_stop,true);
 assert.equal(found[0].review_only,true);
});

test('canonical ledger row is not alerted before the threshold',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW));
 assert.equal(watch.inspect(root,NOW-30*60000).length,0,'early work not alerted');
});

test('a canonical ledger alone yields pending > 0 (the D11 regression)',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW));
 const result=watch.cycle(root,false,NOW);
 assert.equal(result.pending,1,'pending is counted from the canonical ledger');
 assert.equal(result.emitted,1,'first event emitted');
 assert.equal(watch.cycle(root,false,NOW).emitted,0,'duplicate suppressed');
 const event=JSON.parse(fs.readFileSync(result.workers[0].event_file,'utf8'));
 assert.equal(event.event_type,'BATCH_LONG_RUNNING_REVIEW_REQUIRED');
 assert.equal(event.detail.no_auto_stop,true);
});

test('a resolved canonical row is never overdue',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW,{tasks:[{
  sequence:1,task_token:TOKEN,task_id:'T',state:'RUNNING',mode:'Agent',resolution:'ACCEPTED'}]}));
 assert.equal(watch.inspect(root,NOW).length,0,'resolved row skipped');
});

test('a closed canonical batch is never overdue',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW,{status:'CLOSED'}));
 assert.equal(watch.inspect(root,NOW).length,0,'closed batch skipped');
});

test('a finished worker state is never overdue',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'CONTROLLER_READY'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW));
 assert.equal(watch.inspect(root,NOW).length,0,'finished worker skipped');
});

test('a task-specific review budget is honored',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batch-ledgers',BATCH,canonicalLedger(NOW));
 put('tasks',TOKEN,{execution_budget:{review_after_minutes:90}});
 assert.equal(watch.inspect(root,NOW).length,0,'task-specific budget honored');
});

test('the legacy batches layout is still read when no canonical ledger exists',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batches',BATCH,{batch_id:BATCH,status:'RUNNING',
  workers:[{task_token:TOKEN,task_id:'T',state:'RUNNING',mode:'Agent'}]});
 const found=watch.inspect(root,NOW);
 assert.equal(found.length,1,'legacy worker found');
 assert.equal(found[0].batch_id,BATCH);
});

test('a legacy terminal batch is skipped',(t)=>{
 const {root,put}=makeRoot();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put('state',TOKEN,{task_token:TOKEN,state:'RUNNING'});
 put('dispatches',TOKEN,dispatchRecord(NOW));
 put('batches',BATCH,{batch_id:BATCH,status:'ACCEPTED',
  workers:[{task_token:TOKEN,task_id:'T',state:'RUNNING',mode:'Agent'}]});
 assert.equal(watch.inspect(root,NOW).length,0,'terminal batch skipped');
});

test('rowsFromLedger ignores rows without a usable token',()=>{
 assert.deepEqual(watch.rowsFromLedger('B',{tasks:[{sequence:1}]}),[]);
 assert.deepEqual(watch.rowsFromLedger('B',{tasks:'not-an-array'}),[]);
 assert.deepEqual(watch.rowsFromLegacy({workers:'not-an-array'}),[]);
});

test('contract validator still accepts a well formed contract',()=>{
 const good={contract_version:2,task_token:'NEW_TASK_TOKEN_20261008',mode:'Agent',mutation:'ALLOW',
  execution_budget:{expected_minutes:15,review_after_minutes:45,max_tool_calls:45,max_debug_cycles:2},
  deliverables:['file'],non_goals:['not gacha'],acceptance_tests:['test x passes'],
  stop_conditions:['stop on pass'],prompt:'TASK_TOKEN: NEW_TASK_TOKEN_20261008\n...\nNEW_TASK_TOKEN_20261008'};
 assert.deepEqual(lint.validate(good,['tests/characterize/']),[]);
 assert.ok(lint.validate({...good,non_goals:[]},['tests/characterize/']).length);
});
