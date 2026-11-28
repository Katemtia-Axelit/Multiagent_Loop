'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const R=__dirname, f=(...a)=>path.join(R,...a), rd=x=>JSON.parse(fs.readFileSync(x,'utf8'));
const hash=x=>crypto.createHash('sha256').update(fs.readFileSync(x)).digest('hex').toUpperCase();
const entries=[
['inflight','2026-10-10T04-58-16-303Z_42040_29847f09','LT_P0_GACHA_REPLACE_NO_REPEAT_20261010_D','TASK_CONTROLLER_READY'],
['pending','2026-10-10T05-39-15-593Z_32988_f63bdcd8','LT_P0_MULTIDRAW_FACTORY_20261010_E','TASK_NEEDS_CONTROLLER_DECISION'],
['pending','2026-10-10T05-56-45-865Z_44780_8026fdc9','LT_P0_MULTIDRAW_FACTORY_20261010_E','TASK_CONTROLLER_READY'],
['pending','2026-10-10T06-07-56-305Z_33984_5890dead','LT_P0_MULTIDRAW_TIME_RESTORE_20261010_F','TASK_NEEDS_CONTROLLER_DECISION'],
['pending','2026-10-10T06-39-26-553Z_36940_67bf0554','LT_P0_MULTIDRAW_TIME_RESTORE_20261010_F','TASK_CONTROLLER_READY']
];
const audit=f('state','visible-extension','20261010-notification-reconciliation.json');
if(fs.existsSync(audit))throw Error('RECONCILIATION_ALREADY_DONE_NO_REPLAY');
const records=entries.map(([where,id,token,type])=>{
 const src=where==='inflight'?f('events','inflight',id+'.json'):f('events',id+'.json'),
       dst=f('events','stale',id+'.stale.json');
 if(!fs.existsSync(src)||fs.existsSync(dst))throw Error('QUEUE_PRECONDITION_FAILED_'+id);
 const ev=rd(src),st=rd(f('state',token+'.json')),
       cf=f('collections',token+'.json'),rp=f('reviews',token+'.json'),rv=rd(rp);
 if(ev.event_id!==id||ev.event_type!==type||ev.task_token!==token||
   st.state!=='CONTROLLER_READY'||rv.task_token!==token||
   rv.collection_sha256!==hash(cf))throw Error('IDENTITY_OR_REVIEW_INVALID_'+id);
 const bid=token.includes('REPLACE_NO_REPEAT')?'LEARNING_TOOL_P0_CORE_FLOW_20261010':'LEARNING_TOOL_P0_TIME_MATCH_20261010';
 if(!rd(f('batch-ledgers',bid+'.json')).tasks.some(t=>t.task_token===token&&t.resolution))
    throw Error('BATCH_UNRESOLVED_'+id);
 if(where==='inflight'){
   const j=rd(f('state','visible-extension',id+'.json.json'));
   if(j.id!==id||j.state!=='SUBMITTING')throw Error('NOT_UNCERTAIN_CLAIM_'+id);
 }
 return {id,token,type,src,dst,sha256:hash(src),reason:where==='inflight'?'UNCERTAIN_DELIVERY_PRESERVED_NO_RETRY':'SUPERSEDED_BY_INDEPENDENT_CONTROLLER_REVIEW',review_decision:rv.decision};
});
fs.writeFileSync(audit,JSON.stringify({schema_version:1,at:new Date().toISOString(),
 reason:'Old SUBMITTING claimed event blocks newer queue. All events already handled by Controller and independent review. No delivery confirmation is invented; no message is resent.',
 automatic_delivery_accepted:false,prior_inflight_journal_unmodified:true,records},null,2)+'\n',{flag:'wx'});
for(const x of records){fs.mkdirSync(path.dirname(x.dst),{recursive:true});fs.renameSync(x.src,x.dst);if(hash(x.dst)!==x.sha256)throw Error('ARCHIVE_HASH_MISMATCH_'+x.id);}
console.log(JSON.stringify({ok:true,code:'ARCHIVED_REVIEWED_EVENTS_NO_RETRY',count:records.length,audit, ids:records.map(x=>x.id),source_code_changed:false},null,2));
