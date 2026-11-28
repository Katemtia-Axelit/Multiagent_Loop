'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const R=__dirname,at=(...p)=>path.join(R,...p);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const audit=at('state','visible-extension','20261022-reviewed-event-reconciliation.json');
if(fs.existsSync(audit))throw Error('AUDIT_ALREADY_EXISTS_NO_REPLAY');
const inflight=at('events','inflight');
if(fs.existsSync(inflight)&&fs.readdirSync(inflight).some(x=>x.endsWith('.json')))throw Error('INFLIGHT_MUST_RECONCILE_SEPARATELY');
const ids=[
['2026-10-22T04-52-47-352Z_14148_23ae7c16','LT_BOOTSTRAP_G1_BROWSER_QA_20261022_B','SUPERSEDED'],
['2026-10-22T05-14-15-963Z_31048_07cf2582','LT_BOOTSTRAP_SAFE_LAUNCH_G1_20261022_C','ACCEPTED'],
['2026-10-22T06-59-43-036Z_31832_3f66cc11','LT_BOOTSTRAP_POLICY_PUBLISHER_SYNTHETIC_20261022_D','SUPERSEDED'],
['2026-10-22T07-58-49-646Z_31452_c1c73472','LT_BOOTSTRAP_PUBLISHER_METADATA_QA_20261022_E','ACCEPTED'],
['2026-10-22T07-58-53-564Z_43936_2cbf6428','LT_BOOTSTRAP_PUBLISHER_METADATA_QA_20261022_E','ACCEPTED']
];
const ledger=read(at('batch-ledgers','LEARNING_TOOL_BOOTSTRAP_P0_20261021.json'));
if(ledger.status!=='OPEN')throw Error('BATCH_STATUS_UNEXPECTED');
const records=ids.map(([id,token,resolution])=>{
 const src=at('events',id+'.json'),dst=at('events','stale',id+'.stale.json');
 if(!fs.existsSync(src)||fs.existsSync(dst))throw Error('EVENT_SOURCE_OR_TARGET_UNEXPECTED_'+id);
 const ev=read(src),rv=read(at('reviews',token+'.json')),coll=at('collections',token+'.json');
 const st=read(at('state',token+'.json'));
 const task=ledger.tasks.find(x=>x.task_token===token);
 if(ev.event_id!==id||ev.task_token!==token||ev.event_type!=='TASK_CONTROLLER_READY'||st.state!=='CONTROLLER_READY'||
 rv.task_token!==token||rv.collection_sha256!==sha(coll)||!task||task.resolution!==resolution||!task.quiescence_confirmed)
  throw Error('EVENT_REVIEW_LEDGER_MISMATCH_'+id);
 return {id,token,src,dst,hash:sha(src),decision:rv.decision,resolution};
});
fs.mkdirSync(path.dirname(audit),{recursive:true});
fs.writeFileSync(audit,JSON.stringify({schema_version:1,at:new Date().toISOString(),reason:'Reviewed Controller-ready events handled independently; do not repeat stale UI notifications.',automatic_delivery_accepted:false,events:records.map(({id,token,hash,decision,resolution})=>({id,token,hash,decision,resolution}))},null,2)+'\n',{flag:'wx'});
for(const x of records){fs.mkdirSync(path.dirname(x.dst),{recursive:true});fs.renameSync(x.src,x.dst);if(sha(x.dst)!==x.hash)throw Error('ARCHIVE_HASH_MISMATCH_'+x.id);}
console.log(JSON.stringify({ok:true,code:'REVIEWED_EVENTS_ARCHIVED_WITH_AUDIT',count:records.length,audit,delivery_claim:false},null,2));