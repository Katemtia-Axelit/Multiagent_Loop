'use strict';
const assert=require('assert');
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const {startSendWorker}=require('../../src/dispatch/controller-dispatch-task.js');
const {inspectToken}=require('../../src/collect/controller-lifecycle-inspect.js');
const workerSource=path.join(__dirname, '../../src/dispatch/controller-dispatch-worker.js');
const token='TEST_REAL_DETACHED_SUPERVISOR_20261116';
const shaFile=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-real-supervisor-'));
 let supervisorPid=null,finished=false;
 try{
  for(const d of ['state','state/dispatch-auto-runtime','tasks','dispatches','logs/dispatch-workers'])
   fs.mkdirSync(path.join(root,d),{recursive:true});
  fs.copyFileSync(workerSource,path.join(root,'controller-dispatch-worker.js'));
  const task={task_token:token,task_id:'TEST-REAL-DETACHED-SUPERVISOR',mode:'Agent',batch_id:'TEST_BATCH'};
  const taskFile=path.join(root,'tasks',token+'.json');
  fs.writeFileSync(taskFile,JSON.stringify(task,null,2)+'\n','utf8');
  fs.writeFileSync(path.join(root,'state',token+'.json'),JSON.stringify({task_token:token,state:'READY'}));
  const runner=[
   "const fs=require('fs'),path=require('path'),crypto=require('crypto');",
   "const token=process.argv[3],root=__dirname,taskFile=path.join(root,'tasks',token+'.json');",
   "const task=JSON.parse(fs.readFileSync(taskFile,'utf8'));",
   "const envelopeSha=crypto.createHash('sha256').update(fs.readFileSync(taskFile)).digest('hex').toUpperCase();",
   "const receipt={schema_version:1,task_token:token,task_id:task.task_id,status:'SUBMITTED',",
   " requested_mode:task.mode,verified_mode:task.mode,envelope_sha256:envelopeSha};",
   "fs.writeFileSync(path.join(root,'dispatches',token+'.json'),JSON.stringify(receipt,null,2),'utf8');",
   "process.stdout.write('SYNTHETIC_SUBMISSION_RECEIPT_WRITTEN');"
  ].join('\n');
  fs.writeFileSync(path.join(root,'cursor-primary-task-runner.js'),runner,'utf8');
  const controller=[
   "const fs=require('fs'),path=require('path');",
   "const [action,token,state]=process.argv.slice(2);",
   "if(action==='mark'){",
   " const p=path.join(__dirname,'state',token+'.json');",
   " const current=JSON.parse(fs.readFileSync(p,'utf8'));current.state=state;",
   " fs.writeFileSync(p,JSON.stringify(current,null,2));",
   " process.stdout.write(JSON.stringify({ok:true,code:'STATE_UPDATED',event:'SYNTHETIC_DISPATCH_EVENT'}));",
   "}else if(action==='dispatch-event'){",
   " process.stdout.write(JSON.stringify({ok:true,code:'DISPATCH_EVENT_ENSURED',event:'SYNTHETIC_DISPATCH_EVENT'}));",
   "}else process.exit(2);"
  ].join('\n');
  fs.writeFileSync(path.join(root,'controller-loop.js'),controller,'utf8');
  let supervisorExitPromise=null;
  const startedAt=Date.now();
  const started=startSendWorker({task_token:token,task_id:task.task_id,mode:'Agent'},
   {sha256:shaFile(taskFile)},{root,workerScript:path.join(root,'controller-dispatch-worker.js'),spawnFn:(exe,args,options)=>{
    const child=cp.spawn(exe,args,options);
    supervisorExitPromise=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
    return child;
   }});
  const returnMs=Date.now()-startedAt;
  assert.strictEqual(started.stage,'SUBMISSION_STARTED');
  assert.strictEqual(started.code,'PRIMARY_DISPATCH_STARTED');
  assert.strictEqual(started.receipt_pending,true);
  assert(returnMs<1000,'parent dispatch call must not wait for worker completion');
  supervisorPid=started.supervisor_pid;
  assert(supervisorPid,'detached supervisor PID should be returned when available');
  // Hosted Windows runners can take longer to schedule a detached process
  // even though the same supervisor completes in tens of milliseconds locally.
  // Keep the real receipt assertion, but allow one bounded 30-second startup.
  const deadline=Date.now()+30000;
  let runtime=null;
  while(Date.now()<deadline){
   try{runtime=JSON.parse(fs.readFileSync(started.runtime_file,'utf8'))}catch{}
   if(runtime&&['RECEIPT_CONFIRMED','RECEIPT_RECONCILIATION_FAILED',
      'CHILD_EXITED_WITHOUT_RECEIPT','RECEIPT_IDENTITY_CONFLICT'].includes(runtime.status))break;
   await sleep(50);
  }
  assert(runtime,'runtime record must be written');
  if(runtime.status!=='RECEIPT_CONFIRMED')console.error('RUNNER_LOG:\n'+fs.readFileSync(started.log_file,'utf8'));
  assert.strictEqual(runtime.status,'RECEIPT_CONFIRMED',JSON.stringify(runtime));
  assert.strictEqual(runtime.runner_exit_code,0);
  assert.strictEqual(runtime.receipt_path,path.join(root,'dispatches',token+'.json'));
  assert.strictEqual(runtime.event_path,'SYNTHETIC_DISPATCH_EVENT');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8')).state,'DISPATCHED');
  assert(fs.existsSync(started.log_file),'worker log should exist');
  assert(fs.readFileSync(started.log_file,'utf8').includes('SYNTHETIC_SUBMISSION_RECEIPT_WRITTEN'));
  const exitInfo=await Promise.race([supervisorExitPromise,sleep(3000).then(()=>null)]);
  assert(exitInfo,'supervisor process must exit before Windows temp-folder cleanup');
  assert.strictEqual(exitInfo.code,0);
  // Read-only lifecycle inspection over the same temp root: it must add no
  // evidence, authorize no resend, and write nothing.
  const treeSnapshot=dir=>{
   const out=[];
   const walk=(current,rel)=>{
    for(const name of fs.readdirSync(current).sort()){
     const abs=path.join(current,name),childRel=rel?rel+'/'+name:name;
     if(fs.statSync(abs).isDirectory())walk(abs,childRel);
     else out.push(childRel);
    }
   };
   if(fs.existsSync(dir))walk(dir,'');
   return out.join('\n');
  };
  const treeBeforeInspect=treeSnapshot(root);
  const lifecycle=inspectToken(root,null,token);
  assert.strictEqual(treeSnapshot(root),treeBeforeInspect,'lifecycle inspection must not write');
  assert.strictEqual(lifecycle.handoff.stages.produced,'UNKNOWN');
  assert.strictEqual(lifecycle.handoff.stages.sent,'UNKNOWN');
  assert.strictEqual(lifecycle.handoff.stages.received,'UNKNOWN');
  assert.strictEqual(lifecycle.handoff.stages.processed,'UNKNOWN');
  assert.strictEqual(lifecycle.handoff.first_missing_stage,'produced');
  assert.notStrictEqual(lifecycle.handoff.retry_disposition,'NO_ACTION_REQUIRED');
  assert(!/RESEND|REPLAY_ONLY|SEND_AGAIN/.test(lifecycle.handoff.next_safe_action),
   'inspection must not authorize a replay');
  finished=true;
  console.log(JSON.stringify({ok:true,return_ms:returnMs,supervisor_pid:supervisorPid,supervisor_exit_code:exitInfo.code,
   final_runtime_status:runtime.status,runner_exit_code:runtime.runner_exit_code,
   receipt_sha256:shaFile(path.join(root,'dispatches',token+'.json')),
   event_path:runtime.event_path,tests:[
    'real detached supervisor starts and parent returns before runner completion',
    'supervisor runs synthetic primary runner and captures its log',
    'receipt identity and envelope hash are reconciled after child exit',
    'receipt-backed DISPATCHED state and outbox event are confirmed'
   ]},null,2));
 }finally{
  if(!finished&&supervisorPid&&process.platform==='win32'){
   try{cp.spawnSync('taskkill',['/PID',String(supervisorPid),'/T','/F'],{windowsHide:true,timeout:3000})}catch{}
  }
  fs.rmSync(root,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
