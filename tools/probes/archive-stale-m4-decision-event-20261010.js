'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {actionability}=require('../../src/transport/focus-free-bridge.js');
const root=__dirname,token='LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008',
  id='2026-10-09T15-20-17-700Z_12040_4c4362b8';
const original=path.join(root,'events',id+'.json');
const sent=path.join(root,'events','sent','2026-10-09T15-23-11-042Z_19044_9072ad0e.sent.json');
if(!fs.existsSync(original)||!fs.existsSync(sent))throw Error('EXPECTED_EVENT_FILES_MISSING_STOP');
const event=JSON.parse(fs.readFileSync(original,'utf8'));
const sentEvent=JSON.parse(fs.readFileSync(sent,'utf8'));
const task=JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8'));
const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const colFile=path.join(root,'collections',token+'.json');
const colHash=crypto.createHash('sha256').update(fs.readFileSync(colFile)).digest('hex').toUpperCase();
if(event.event_id!==id||event.task_token!==token||event.event_type!=='TASK_NEEDS_CONTROLLER_DECISION'||
  sentEvent.task_token!==token||sentEvent.event_type!=='TASK_CONTROLLER_READY'||
  task.state!=='CONTROLLER_READY'||review.decision!=='NEEDS_FOLLOWUP'||review.collection_sha256!==colHash||
  ledger.status!=='OPEN'||ledger.tasks.filter(x=>x.task_token===token&&x.resolution==='NEEDS_FOLLOWUP').length!==1)
 throw Error('CURRENT_REVIEW_OR_BATCH_DOES_NOT_MATCH');
const action=actionability(event,root);
if(action.code!=='STALE')throw Error('EVENT_STILL_ACTIONABLE_DO_NOT_ARCHIVE_'+action.code);
const targetDir=path.join(root,'events','stale');
fs.mkdirSync(targetDir,{recursive:true});
const dst=path.join(targetDir,id+'.stale.json');
if(fs.existsSync(dst))throw Error('ALREADY_ARCHIVED');
const before=crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex');
fs.renameSync(original,dst);
const after=crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
if(before!==after)throw Error('MOVE_HASH_MISMATCH');
console.log(JSON.stringify({ok:true,code:'SUPERSEDED_DECISION_EVENT_ARCHIVED_NO_REPLAY',
 task_token:token,old_event_id:id,event_status:'STALE',collection_sha256:colHash,
 review_status:review.decision,batch_status:ledger.status,
 archived_path:dst,content_sha256:after,
 event_body_unchanged:true,model_tasks_sent:0,production_files_changed:0}));
