'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const R=__dirname;
const rd=f=>JSON.parse(fs.readFileSync(path.join(R,f),'utf8'));
const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(path.join(R,f))).digest('hex').toUpperCase();
const expected=[
  ['pending','2026-10-24T04-05-20-040Z_36772_19062ce7da385066','LT_M02_S02_G01_W01_20261024','TASK_CONTROLLER_STALL_WATCHDOG','ACCEPTED'],
  ['pending','2026-10-24T05-32-53-503Z_13116_ab24c9e7','LT_M02_S02_G01_W03_20261024','TASK_NEEDS_CONTROLLER_DECISION','SUPERSEDED'],
  ['pending','2026-10-24T09-58-24-774Z_45456_65b81ae9','LT_M02_S02_G01_W05_20261024','TASK_CONTROLLER_READY','ACCEPTED'],
  ['pending','2026-10-24T10-34-20-249Z_36772_c3401cdd782b4305','LT_M02_S02_G01_W06_20261024','TASK_CONTROLLER_STALL_WATCHDOG','ACCEPTED'],
  ['pending','2026-10-24T10-39-48-838Z_7364_c0bb3cea','LT_M02_S02_G01_W06_20261024','TASK_CONTROLLER_READY','ACCEPTED'],
  ['inflight','2026-10-24T07-03-20-143Z_36772_057e06a839f15283','LT_M02_S02_G01_W05_20261024','TASK_CONTROLLER_STALL_WATCHDOG','ACCEPTED']
];
const ledger=rd('batch-ledgers/LEARNING_TOOL_M02_S02_G01_20261024.json');
if(ledger.status!=='OPEN'||ledger.tasks.some(x=>!x.resolution))throw Error('BATCH_NOT_ALL_RESOLVED');
const pending=fs.readdirSync(path.join(R,'events')).filter(x=>x.endsWith('.json')).sort();
const inflight=fs.readdirSync(path.join(R,'events/inflight')).filter(x=>x.endsWith('.json')).sort();
if(pending.length!==5||inflight.length!==1||expected.some(([kind,id])=>
 !(kind==='pending'?pending:inflight).includes(id+'.json')))throw Error('QUEUE_CHANGED_REFUSE_ARCHIVE');
const audit='state/visible-extension/20261024-reviewed-event-backlog-audit.json';
if(fs.existsSync(path.join(R,audit)))throw Error('ARCHIVE_ALREADY_PERFORMED');
const records=expected.map(([kind,id,token,type,resolution])=>{
 const source=(kind==='pending'?'events/':'events/inflight/')+id+'.json';
 const target='events/stale/'+id+'.stale.json';
 if(fs.existsSync(path.join(R,target)))throw Error('TARGET_EXISTS_'+id);
 const ev=rd(source),task=ledger.tasks.find(x=>x.task_token===token),state=rd('state/'+token+'.json');
 if(ev.event_id!==id||ev.event_type!==type||ev.task_token!==token||
  task?.resolution!==resolution)throw Error('EVENT_OR_BATCH_MISMATCH_'+id);
 if(resolution==='ACCEPTED'){
  const review=rd('reviews/'+token+'.json'),coll='collections/'+token+'.json';
  if(review.task_token!==token||review.decision!=='ACCEPTED'||
   review.collection_sha256!==sha(coll)||state.state!=='CONTROLLER_READY')throw Error('REVIEW_MISMATCH_'+id);
 }else if(resolution==='SUPERSEDED'&&state.state!=='DISPATCH_FAILED')throw Error('SUPERSEDED_NOT_FAILED_'+id);
 if(kind==='inflight'){
  const j=rd('state/visible-extension/'+id+'.json.json');
  if(j.id!==id||j.state!=='CLAIMED'||j.failure_reason!=='INSERT_TEXT_MISMATCH')
   throw Error('INFLIGHT_JOURNAL_UNEXPECTED_'+id);
 }
 return {kind,event_id:id,task_token:token,event_type:type,batch_resolution:resolution,
  prior_source:source,archived_path:target,sha256:sha(source),
  delivery_status:kind==='inflight'?'CLAIMED_INSERT_TEXT_MISMATCH_UNCONFIRMED':'PENDING_UNDELIVERED',
  reason:'TASK_ALREADY_FORMALLY_RESOLVED_NO_NOTIFICATION_REPLAY'};
});
const summary={schema_version:1,created_at:new Date().toISOString(),
 reason:'Move only six independently resolved stale notifications to preserve new-event queue. Never imply UI delivery or repeat task.',
 automatic_delivery_accepted:false,prior_inflight_journal_unmodified:true,no_task_replay:true,
 active_tasks:0,records};
fs.mkdirSync(path.join(R,'events/stale'),{recursive:true});
fs.writeFileSync(path.join(R,audit),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
for(const x of records){
 fs.renameSync(path.join(R,x.prior_source),path.join(R,x.archived_path));
 if(sha(x.archived_path)!==x.sha256)throw Error('ARCHIVED_HASH_MISMATCH_'+x.event_id);
}
console.log(JSON.stringify({ok:true,code:'REVIEWED_STALE_QUEUE_ARCHIVED',count:records.length,audit,
 pending_remaining:fs.readdirSync(path.join(R,'events')).filter(x=>x.endsWith('.json')).length,
 inflight_remaining:fs.readdirSync(path.join(R,'events/inflight')).filter(x=>x.endsWith('.json')).length}));
