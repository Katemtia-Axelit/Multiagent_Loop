'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,id='LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008';
const token='LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008';
const ledgerFile=path.join(root,'batch-ledgers',id+'.json');
const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
const collection=fs.readFileSync(path.join(root,'collections',token+'.json'));
const reviewHash=crypto.createHash('sha256').update(collection).digest('hex').toUpperCase();
if(review.decision!=='NEEDS_FOLLOWUP'||review.collection_sha256!==reviewHash)
 throw Error('REVIEW_COLLECTION_HASH_NOT_VERIFIED');
const ledger=JSON.parse(fs.readFileSync(ledgerFile,'utf8'));
if(ledger.batch_id!==id||ledger.status!=='OPEN'||ledger.tasks.length!==8)
 throw Error('UNEXPECTED_BATCH_STATE');
const matches=ledger.tasks.filter(t=>t.task_token===token);
if(matches.length!==1||matches[0].resolution!==null)
 throw Error('M4_FOLLOWUP_ALREADY_RESOLVED_NO_OVERWRITE');
const backup=path.join(root,'batch-ledgers',id+'.before_diag_reconciliation_20261009.bak.json');
fs.copyFileSync(ledgerFile,backup,fs.constants.COPYFILE_EXCL);
matches[0].resolution='NEEDS_FOLLOWUP';
matches[0].resolution_note='MAIN_GUI_CDPCOLLECTED_READ_ONLY_DIAG_HARDENED_FORMAT_NONCOMPLIANCE; ORIGINAL_WRITE_TOOL_USE_HAD_PATH_STRING; RAW_HOOK_STDIN_NOT_OBSERVED; NO_GUARD_MUTATION';
matches[0].resolved_at=new Date().toISOString();
ledger.updated_at=new Date().toISOString();
const seq=Math.max(0,...ledger.actions.map(a=>a.sequence||0))+1;
ledger.actions.push({sequence:seq,label:'M4_DIAG_MAIN_CDP_INDEPENDENT_REVIEW_NEEDS_FOLLOWUP',
 note:'main_profile_Ask_Handoff_hash_verified_Read_Grep_only_8_events_0_write_0_subagent_no_resend_controller_review_NEEDS_FOLLOWUP_original_AMBIGUOUS_NO_RETRY_preserved; root_cause_unknown',at:new Date().toISOString()});
const file=ledgerFile+'.'+process.pid+'.tmp';
fs.writeFileSync(file,JSON.stringify(ledger,null,2)+'\n');
fs.renameSync(file,ledgerFile);
const after=JSON.parse(fs.readFileSync(ledgerFile,'utf8'));
console.log(JSON.stringify({ok:after.status==='OPEN',batch_id:id,batch_status:after.status,
 task_token:token,resolution:matches[0].resolution,
 old_backup_sha256:crypto.createHash('sha256').update(fs.readFileSync(backup)).digest('hex'),
 review_sha256:reviewHash,backup,unchanged_task_resolutions:after.tasks.slice(0,7).map(t=>t.resolution),
 unknown_root_cause:true},null,2));
