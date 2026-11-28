'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert');
const q=require('../../src/transport/focus-free-bridge.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'focus-free-queue-test-'));
const put=(dir,name,obj)=>{const d=path.join(root,dir);fs.mkdirSync(d,{recursive:true});
 const f=path.join(d,name);fs.writeFileSync(f,JSON.stringify(obj));return f;};
const batch='TEST_WAVE',token='TEST_TOKEN',now=new Date().toISOString();
try{
 const terminal={event_type:'BATCH_TERMINAL',batch_id:batch};
 const pending={event_type:'BATCH_CONTROLLER_REVIEW_REQUIRED',batch_id:batch};
 const done={event_type:'TASK_CONTROLLER_READY',task_token:token};
 const b={batch_id:batch,status:'RUNNING',updated_at:now,workers:[{task_token:token}]};
 put('batches',batch+'.json',b);
 put('state',token+'.json',{task_token:token,state:'CONTROLLER_READY'});
 assert.strictEqual(q.actionability(terminal,root).code,'STALE');
 assert.strictEqual(q.actionability(done,root).code,'WAIT_BATCH_AGGREGATION');
 b.updated_at=new Date(Date.now()-120000).toISOString();
 put('batches',batch+'.json',b);
 assert.strictEqual(q.actionability(done,root).code,'ACTIONABLE');
 b.status='WAITING_CONTROLLER';b.wait_reason='CONTROLLER_REVIEW_REQUIRED';put('batches',batch+'.json',b);
 assert.strictEqual(q.actionability(done,root).code,'BATCH_OWNED');
 assert.strictEqual(q.actionability(pending,root).code,'ACTIONABLE');
 assert.strictEqual(q.actionability(terminal,root).code,'STALE');
 b.status='ACCEPTED';put('batches',batch+'.json',b);
 assert.strictEqual(q.actionability(terminal,root).code,'ACTIONABLE');
 const canonical={batch_id:'CANONICAL_TEST',status:'OPEN',
   tasks:[{task_token:token,resolution:null}]};
 put('batch-ledgers','CANONICAL_TEST.json',canonical);
 assert.strictEqual(q.actionability(done,root).code,'ACTIONABLE');
 canonical.tasks[0].resolution='ACCEPTED';put('batch-ledgers','CANONICAL_TEST.json',canonical);
 assert.strictEqual(q.actionability(done,root).code,'STALE');
 const file=put('events','local-completed.json',terminal);
 assert.strictEqual(q.nextEvent(root).file,file);
 q.assertNoInflight(root);
 const claimed=q.claim(file,root);
 assert.strictEqual(fs.existsSync(file),false);
 assert.strictEqual(fs.existsSync(claimed),true);
 assert.throws(()=>q.assertNoInflight(root),/INFLIGHT_REQUIRES_RECONCILIATION/);
 const lateToken='LATE_TERMINAL_EVENT_TEST',lateBatch='LATE_TERMINAL_EVENT_BATCH',lateSha='A'.repeat(64);
 put('state',lateToken+'.json',{task_token:lateToken,state:'DISPATCH_FAILED'});
 put('state/late-completions',lateToken+'.json',{status:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
   batch_id:lateBatch,batch_resolution:'NEEDS_FOLLOWUP',evidence:{handoff_sha256:lateSha}});
 put('batch-ledgers',lateBatch+'.json',{batch_id:lateBatch,status:'OPEN',
   tasks:[{task_token:lateToken,resolution:'NEEDS_FOLLOWUP'}]});
 const lateEvent={event_type:'TASK_NEEDS_CONTROLLER_DECISION',task_token:lateToken,batch_id:lateBatch,
   detail:{reason:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',handoff_sha256:lateSha,batch_resolution:'NEEDS_FOLLOWUP'}};
 assert.strictEqual(q.actionability(lateEvent,root).code,'ACTIONABLE');
 assert.strictEqual(q.actionability({...lateEvent,detail:{...lateEvent.detail,handoff_sha256:'B'.repeat(64)}},root).code,'STALE');
 const lateLedger={batch_id:lateBatch,status:'CLOSED',tasks:[{task_token:lateToken,resolution:'NEEDS_FOLLOWUP'}]};
 put('batch-ledgers',lateBatch+'.json',lateLedger);
 assert.strictEqual(q.actionability(lateEvent,root).code,'STALE');
 console.log(JSON.stringify({ok:true,checks:16,synthetic_only:true,no_real_events_modified:true}));
}finally{fs.rmSync(root,{recursive:true,force:true})}
