'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const ROOT=__dirname,controller=path.join(require('../../src/core/paths.js').CODE_ROOT, 'src', 'collect', 'controller-loop.js');
// Pin the runtime data root to this test's own directory so that the code
// under test reads the SAME fixtures this test writes, and so that the real
// runtime data root is never touched.
process.env.CONTROLLER_LOOP_ROOT=__dirname;
const bad='TEST_MARK_NO_RECEIPT_20261116',good='TEST_MARK_WITH_RECEIPT_20261116';
const batch='TEST_BATCH_MARK_DISPATCH_20261116';
const shaFile=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const paths=[
 path.join(ROOT,'tasks',bad+'.json'),path.join(ROOT,'state',bad+'.json'),
 path.join(ROOT,'dispatches',bad+'.json'),
 path.join(ROOT,'tasks',good+'.json'),path.join(ROOT,'state',good+'.json'),
 path.join(ROOT,'dispatches',good+'.json'),path.join(ROOT,'state','dispatch-auto-runtime',good+'.json'),
 path.join(ROOT,'batch-ledgers',batch+'.json')
];
function cleanEvents(){
 const dirs=['events','events/inflight','events/sent','events/stale','events/failed'];
 for(const rel of dirs){
  const dir=path.join(ROOT,rel);if(!fs.existsSync(dir))continue;
  for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json'))){
   const file=path.join(dir,name);let e;try{e=JSON.parse(fs.readFileSync(file,'utf8'))}catch{continue}
   if(e.task_token===bad||e.task_token===good)fs.rmSync(file,{force:true});
  }
 }
}
try{
 for(const p of paths)assert(!fs.existsSync(p),'TEST_FIXTURE_COLLISION:'+p);
 for(const d of ['tasks','state','dispatches','state/dispatch-auto-runtime','batch-ledgers','events'])
  fs.mkdirSync(path.join(ROOT,d),{recursive:true});

 const badTask={task_token:bad,task_id:'TEST-MARK-NO-RECEIPT',mode:'Agent',batch_id:batch};
 fs.writeFileSync(paths[0],JSON.stringify(badTask,null,2));
 fs.writeFileSync(paths[1],JSON.stringify({task_token:bad,state:'READY'}));
 const rejected=cp.spawnSync(process.execPath,[controller,'mark',bad,'DISPATCHED','{}'],{
  cwd: require('../../src/core/paths.js').CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:30000
 });
 assert.notStrictEqual(rejected.status,0,'DISPATCHED without receipt must be rejected');
 const badState=JSON.parse(fs.readFileSync(paths[1],'utf8'));
 assert.strictEqual(badState.state,'READY','failed receipt validation must not mutate task state');

 const goodTask={task_token:good,task_id:'TEST-MARK-WITH-RECEIPT',mode:'Agent',batch_id:batch};
 fs.writeFileSync(paths[3],JSON.stringify(goodTask,null,2));
 fs.writeFileSync(paths[4],JSON.stringify({task_token:good,state:'READY'}));
 const receipt={schema_version:1,task_token:good,task_id:goodTask.task_id,status:'SUBMITTED',
  requested_mode:'Agent',verified_mode:'Agent',envelope_sha256:shaFile(paths[3]),
  submission_proof:'SYNTHETIC_RECEIPT_TEST',recovered_after_timeout:false};
 fs.writeFileSync(paths[5],JSON.stringify(receipt,null,2));
 fs.writeFileSync(paths[6],JSON.stringify({task_token:good,status:'STARTING',no_retry:true}));
 fs.writeFileSync(paths[7],JSON.stringify({batch_id:batch,status:'OPEN',
  tasks:[{task_token:good,task_id:goodTask.task_id,resolution:null}]}));
 const accepted=cp.spawnSync(process.execPath,[controller,'mark',good,'DISPATCHED','{}'],{
  cwd: require('../../src/core/paths.js').CODE_ROOT,encoding:'utf8',windowsHide:true,timeout:30000
 });
 assert.strictEqual(accepted.status,0,accepted.stdout+'\n'+accepted.stderr);
 const result=JSON.parse(accepted.stdout);
 assert.strictEqual(result.ok,true);
 assert.strictEqual(JSON.parse(fs.readFileSync(paths[4],'utf8')).state,'DISPATCHED');
 const runtime=JSON.parse(fs.readFileSync(paths[6],'utf8'));
 assert.strictEqual(runtime.status,'RECEIPT_CONFIRMED');
 assert.strictEqual(runtime.dispatch_receipt,paths[5]);
 const events=[];
 const eventDir=path.join(ROOT,'events');
 for(const name of fs.readdirSync(eventDir).filter(n=>n.endsWith('.json'))){
  let e;try{e=JSON.parse(fs.readFileSync(path.join(eventDir,name),'utf8'))}catch{continue}
  if(e.task_token===good&&e.event_type==='TASK_DISPATCHED')events.push({file:path.join(eventDir,name),event:e});
 }
 assert.strictEqual(events.length,1,'exactly one receipt-bound dispatch event should be created');
 const {actionability}=require('../../src/transport/focus-free-bridge.js');
 assert.strictEqual(actionability(events[0].event,ROOT).code,'ACTIONABLE');
 console.log(JSON.stringify({ok:true,tests:[
  'DISPATCHED rejected without a valid SUBMITTED receipt',
  'state remains READY when receipt validation fails',
  'valid receipt creates one deterministic dispatch event before state transition',
  'state and runtime become DISPATCHED / RECEIPT_CONFIRMED only after receipt validation',
  'created event is actionable against the canonical open Batch'
 ]},null,2));
}finally{
 cleanEvents();
 for(const p of paths)fs.rmSync(p,{force:true});
}
