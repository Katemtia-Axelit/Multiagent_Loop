'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const EventEmitter=require('events');
const {CODE_ROOT}=require('../../src/core/paths.js');
const {startSendWorker,siblingScript}=require('../../src/dispatch/controller-dispatch-task.js');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-worker-async-'));
 try{
  const make=(token)=>({task_token:token,task_id:'TEST-'+token,mode:'Agent'});
  const ready={sha256:'A'.repeat(64)};
  const child=new EventEmitter();child.pid=31415;child.unref=()=>{child.unrefed=true};
  let captured=null;
  const started=startSendWorker(make('TEST_DISPATCH_ASYNC_SUCCESS'),ready,{
   root,spawnFn:(exe,args,options)=>{captured={exe,args,options};setImmediate(()=>child.emit('spawn'));return child;}
  });
  assert.strictEqual(started.stage,'SUBMISSION_STARTED');
  assert.strictEqual(started.code,'PRIMARY_DISPATCH_STARTED');
  assert.strictEqual(started.receipt_pending,true);
  await wait(30);
  const runtime=JSON.parse(fs.readFileSync(started.runtime_file,'utf8'));
  assert.strictEqual(runtime.status,'STARTING');
  assert.strictEqual(runtime.supervisor_pid,null);
  assert.strictEqual(runtime.no_retry,true);
  assert.strictEqual(captured.options.detached,true);
  assert.strictEqual(captured.options.windowsHide,true);
  assert.strictEqual(captured.options.stdio,'ignore');
  assert.strictEqual(captured.args[0],path.join(CODE_ROOT,'src','dispatch','controller-dispatch-worker.js'));
  assert.strictEqual(captured.options.cwd,CODE_ROOT);
  assert.strictEqual(captured.options.env.CONTROLLER_LOOP_ROOT,root);
  assert.strictEqual(child.unrefed,true);
  assert.strictEqual(fs.existsSync(started.log_file),true);
  assert.strictEqual(runtime.supervisor_pid,null);
  assert.strictEqual(siblingScript('cursor-primary-task-runner.js'),
   path.join(CODE_ROOT,'src','driver','cursor-primary-task-runner.js'));
  assert.strictEqual(siblingScript('batch-supervisor.js',root),
   path.join(root,'batch-supervisor.js'));

  const failedChild=new EventEmitter();
  const failed=startSendWorker(make('TEST_DISPATCH_ASYNC_ERROR'),ready,{
   root,spawnFn:()=>{setImmediate(()=>failedChild.emit('error',new Error('synthetic spawn failure')));return failedChild;}
  });
  assert.strictEqual(failed.stage,'SUBMISSION_STARTED');
  await wait(30);
  const failedRuntime=JSON.parse(fs.readFileSync(failed.runtime_file,'utf8'));
  assert.strictEqual(failedRuntime.status,'SPAWN_FAILED_NO_RETRY');
  assert.match(failedRuntime.error,/synthetic spawn failure/);

  const syncFailed=startSendWorker(make('TEST_DISPATCH_ASYNC_THROW'),ready,{
   root,spawnFn:()=>{throw new Error('synthetic synchronous spawn failure')}
  });
  assert.strictEqual(syncFailed.stage,'SUBMISSION_NOT_STARTED');
  assert.strictEqual(syncFailed.code,'SPAWN_FAILED_NO_RETRY');
  const syncRuntime=JSON.parse(fs.readFileSync(syncFailed.runtime_file,'utf8'));
  assert.strictEqual(syncRuntime.status,'SPAWN_FAILED_NO_RETRY');
  console.log(JSON.stringify({ok:true,tests:[
   'supervisor detached and parent receives SUBMISSION_STARTED immediately',
   'parent leaves runtime ownership to detached supervisor and releases child handle',
   'asynchronous spawn error persisted as no-retry failure',
   'synchronous spawn failure persisted as no-retry failure'
  ]},null,2));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
