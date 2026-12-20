'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),crypto=require('crypto');
const workerSource=path.join(__dirname, '../../src/dispatch/controller-dispatch-worker.js');
const tokenA='TEST_WORKER_NO_RECEIPT_20261115',tokenB='TEST_WORKER_RECEIPT_20261115',tokenC='TEST_WORKER_DECISION_20261115';
function setup(token,state){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-worker-supervisor-'));
 for(const d of ['state','state/dispatch-auto-runtime','tasks','dispatches','logs/dispatch-workers'])fs.mkdirSync(path.join(root,d),{recursive:true});
 fs.copyFileSync(workerSource,path.join(root,'controller-dispatch-worker.js'));
 fs.writeFileSync(path.join(root,'cursor-primary-task-runner.js'),"process.stdout.write('synthetic runner finished');\\n",'utf8');
 fs.writeFileSync(path.join(root,'state',token+'.json'),JSON.stringify({task_token:token,state}));
 fs.writeFileSync(path.join(root,'state','dispatch-auto-runtime',token+'.json'),JSON.stringify({task_token:token,status:'RUNNER_RUNNING',no_retry:true}));
 return root;
}
try{
 const a=setup(tokenA,'READY');
 let r=cp.spawnSync(process.execPath,[path.join(a,'controller-dispatch-worker.js'),tokenA],{cwd:a,encoding:'utf8',timeout:8000});
 assert.strictEqual(r.status,1);
 const ar=JSON.parse(fs.readFileSync(path.join(a,'state','dispatch-auto-runtime',tokenA+'.json'),'utf8'));
 assert.strictEqual(ar.status,'CHILD_EXITED_WITHOUT_RECEIPT');
 assert.strictEqual(ar.runner_received_task_token,tokenA);
 assert.strictEqual(ar.runner_receive_result,'ACCEPTED');
 assert(Number.isFinite(Date.parse(ar.runner_received_at)));
 assert(fs.readFileSync(path.join(a,'logs','dispatch-workers',tokenA+'.log'),'utf8').includes('synthetic runner finished'));

 const b=setup(tokenB,'READY');
 const binding={schema_version:1,state:'ARMED',no_retry:true,task_id:'TEST-WORKER-RECEIPT',task_token:tokenB,phase:'PlanReady',expected_workspace:'C:\\workspace\\project',expected_model:'claude-opus-5-5-xhigh-fast',conversation_id:null};
 fs.writeFileSync(path.join(b,'state','cursor-wake-binding.json'),JSON.stringify(binding)); const task={task_token:tokenB,task_id:'TEST-WORKER-RECEIPT',mode:'Agent',batch_id:'TEST_BATCH'};
 fs.writeFileSync(path.join(b,'tasks',tokenB+'.json'),JSON.stringify(task));
 const taskFile=path.join(b,'tasks',tokenB+'.json');
 const receipt={task_token:tokenB,task_id:task.task_id,status:'SUBMITTED',requested_mode:'Agent',verified_mode:'Agent',
  envelope_sha256:crypto.createHash('sha256').update(fs.readFileSync(taskFile)).digest('hex').toUpperCase()};
 fs.writeFileSync(path.join(b,'dispatches',tokenB+'.json'),JSON.stringify(receipt));
 fs.writeFileSync(path.join(b,'controller-loop.js'),[
  "const fs=require('fs'),path=require('path');",
  "const a=process.argv.slice(2);",
  "if(a[0]==='mark'){const p=path.join(__dirname,'state',a[1]+'.json');const s=JSON.parse(fs.readFileSync(p,'utf8'));s.state=a[2];fs.writeFileSync(p,JSON.stringify(s));console.log(JSON.stringify({ok:true,code:'STATE_UPDATED',event:'fake-dispatch-event'}));}",
  "else if(a[0]==='dispatch-event')console.log(JSON.stringify({ok:true,code:'DISPATCH_EVENT_ENSURED',event:'fake-dispatch-event'}));",
  "else process.exit(2);"
 ].join('\n'),'utf8');
 r=cp.spawnSync(process.execPath,[path.join(b,'controller-dispatch-worker.js'),tokenB],{cwd:b,encoding:'utf8',timeout:8000});
 assert.strictEqual(r.status,0,r.stderr);
 const br=JSON.parse(fs.readFileSync(path.join(b,'state','dispatch-auto-runtime',tokenB+'.json'),'utf8'));
 assert.strictEqual(br.status,'RECEIPT_CONFIRMED');
 assert.strictEqual(br.wake_binding_reconciliation.status,'WAITING_FOR_CONVERSATION_BINDING');
 assert.strictEqual(br.wake_binding_reconciliation.conversation_bound,false); // A different task's global binding is reported without adopting it.
 fs.writeFileSync(path.join(b,'state','cursor-wake-binding.json'),JSON.stringify({...binding,task_token:'OTHER_WORKER_TASK_20261115',task_id:'OTHER-WORKER-TASK'}));
 r=cp.spawnSync(process.execPath,[path.join(b,'controller-dispatch-worker.js'),tokenB],{cwd:b,encoding:'utf8',timeout:8000});
 assert.strictEqual(r.status,0,r.stderr);
 const mismatch=JSON.parse(fs.readFileSync(path.join(b,'state','dispatch-auto-runtime',tokenB+'.json'),'utf8'));
 assert.strictEqual(mismatch.wake_binding_reconciliation.status,'WAKE_BINDING_TASK_MISMATCH');
 assert.strictEqual(br.receipt_path,path.join(b,'dispatches',tokenB+'.json'));
 assert.strictEqual(JSON.parse(fs.readFileSync(path.join(b,'state',tokenB+'.json'),'utf8')).state,'DISPATCHED');

 const c=setup(tokenC,'NEEDS_CONTROLLER_DECISION');
 r=cp.spawnSync(process.execPath,[path.join(c,'controller-dispatch-worker.js'),tokenC],{cwd:c,encoding:'utf8',timeout:8000});
 assert.strictEqual(r.status,0,r.stderr);
 const cr=JSON.parse(fs.readFileSync(path.join(c,'state','dispatch-auto-runtime',tokenC+'.json'),'utf8'));
 assert.strictEqual(cr.status,'DECISION_REQUIRED');
 console.log(JSON.stringify({ok:true,tests:[
  'worker supervisor records exit without receipt as a no-retry failure',
  'worker supervisor reconciles a written receipt and emits the dispatch event',
  'worker supervisor preserves NEEDS_CONTROLLER_DECISION when no receipt exists'
 ]},null,2));
}finally{}
