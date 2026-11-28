'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const watch=require('../../src/watchers/long-running-watch.js');
const lint=require('../../src/core/task-contract-v2.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'lt_watch_test_'));
const put=(sub,name,value)=>{const dir=path.join(root,sub);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value));};
const token='LT_FAKE_SAFE_TEST_TOKEN',batch='LT_FAKE_WAVE',now=Date.UTC(2026,9,8,8,5,0);
function state(s){put('state',token,{state:s});}
const dispatch={task_token:token,status:'SUBMITTED',updated_at:new Date(now-50*60000).toISOString()};
function wave(status='RUNNING',worker='RUNNING'){put('batches',batch,{batch_id:batch,status,workers:[{task_token:token,task_id:'T',state:worker,mode:'Agent'}]});}
try{
  state('RUNNING');put('dispatches',token,dispatch);wave();
  assert.strictEqual(watch.inspect(root,now).length,1,'overdue active work found');
  assert.strictEqual(watch.inspect(root,now-30*60000).length,0,'early work not alerted');
  const e1=watch.cycle(root,false,now);assert.strictEqual(e1.emitted,1,'first event emitted');
  assert.strictEqual(watch.cycle(root,false,now).emitted,0,'duplicate suppressed');
  const event=JSON.parse(fs.readFileSync(e1.workers[0].event_file,'utf8'));
  assert.strictEqual(event.event_type,'BATCH_LONG_RUNNING_REVIEW_REQUIRED');
  assert.strictEqual(event.detail.no_auto_stop,true);
  state('CONTROLLER_READY');assert.strictEqual(watch.inspect(root,now).length,0,'finished worker skipped');
  state('RUNNING');wave('ACCEPTED');assert.strictEqual(watch.inspect(root,now).length,0,'terminal batch skipped');
  wave();put('tasks',token,{execution_budget:{review_after_minutes:90}});
  assert.strictEqual(watch.inspect(root,now).length,0,'task-specific budget honored');
  const good={contract_version:2,task_token:'NEW_TASK_TOKEN_20261008',mode:'Agent',mutation:'ALLOW',
    execution_budget:{expected_minutes:15,review_after_minutes:45,max_tool_calls:45,max_debug_cycles:2},
    deliverables:['file'],non_goals:['not gacha'],acceptance_tests:['test x passes'],
    stop_conditions:['stop on pass'],prompt:'TASK_TOKEN: NEW_TASK_TOKEN_20261008\n...\nNEW_TASK_TOKEN_20261008'};
  assert.deepStrictEqual(lint.validate(good,['tests/characterize/']),[]);
  assert.ok(lint.validate({...good,non_goals:[]},['tests/characterize/']).length);
  console.log('PASS: watchdog 7 checks; contract validator 2 checks');
}finally{fs.rmSync(root,{recursive:true,force:true});}
