'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,token='LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B',batchId='LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008';
const ledgerPath=path.join(root,'batch-ledgers',batchId+'.json');
const statePath=path.join(root,'TAKEOVER_STATE.json');
const collection=path.join(root,'collections',token+'.json');
const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
const rec=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.independent-review.json'),'utf8'));
const sha=crypto.createHash('sha256').update(fs.readFileSync(collection)).digest('hex').toUpperCase();
const ledger=JSON.parse(fs.readFileSync(ledgerPath,'utf8'));
if(review.collection_sha256!==sha||review.decision!=='NEEDS_FOLLOWUP'||rec.collection_sha256!==sha||
 ledger.batch_id!==batchId||ledger.status!=='OPEN'||ledger.tasks.length!==8||
 ledger.tasks.filter(x=>x.task_token.startsWith('LT_M4_')&&x.resolution==='NEEDS_FOLLOWUP').length!==2)
 throw Error('M4_REVIEW_LEDGER_PRECONDITION_FAILED');
const label='M4_20261010_NEW_AGENT_SYNTHETIC_REGRESSION_BLOCKED_SAFELY';
if(ledger.actions.some(a=>a.label===label))throw Error('ACTION_ALREADY_RECORDED');
const backup=ledgerPath+'.before_synthetic_worker_B_20261010.bak';
fs.copyFileSync(ledgerPath,backup,fs.constants.COPYFILE_EXCL);
const sequence=Math.max(0,...ledger.actions.map(a=>a.sequence||0))+1;
ledger.actions.push({sequence,label,at:new Date().toISOString(),
 note:'Independent Main Cursor Agent new token '+token+
 ': unique Handoff CONFIRMED and Controller review NEEDS_FOLLOWUP; source transcript 5 rejected Write attempts (path:string/contents:string), no target unittest and no tests run, 13 read/grep postToolUses only. Previous scratch success file_path/content remains ACCEPTED in separate task. Raw preToolUse stdin unknown; redline 45/45, no guard or protected data changes. No retry and no forced accept.'});
ledger.updated_at=new Date().toISOString();
const tmp=ledgerPath+'.'+process.pid+'.tmp';
fs.writeFileSync(tmp,JSON.stringify(ledger,null,2)+'\n');
fs.renameSync(tmp,ledgerPath);
const s=JSON.parse(fs.readFileSync(statePath,'utf8'));
s.updated_at=new Date().toISOString();
s.m4_synthetic_worker_B_20261010={
 event_id:'2026-10-10T02-47-57-096Z_40584_0620456f',
 original_scratch_probe:'LT_M4_SCRATCH_WRITE_PROBE_20261010_A',original_scratch_event_review_verified:true,
 new_m4_worker_token:token,new_m4_worker_review:'NEEDS_FOLLOWUP',formal_collection_sha256:sha,
 main_cursor_no_focus:true,cursor_model:'claude-opus-5-5-medium',
 raw_transcript_denied_write_attempts:5,
 attempted_write_input_fields:['path:string','contents:string'],
 actual_pretooluse_stdin_observed:false,new_test_file_created:false,new_tests_executed:0,
 redline_harness_pass:'45/45',production_hook_changes:false,
 no_task_retries:true,batch_status:'OPEN',document:'M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md'
};
s.immediate_next='2026-10-10 Controller accepted original scratch Write wake event via 18 grounded checks; new Main Cursor M4 synthetic regression Agent B was dispatched one time but five Write(path,contents) calls were denied, no test file, no tests. B Controller review NEEDS_FOLLOWUP, original two M4 entries unchanged, Batch OPEN. Need controlled metadata-only real preToolUse stdin observation with explicit reversible guard/backup plan before any guard alteration. See M4_WAKE_AND_SYNTHETIC_FOLLOWUP_20261010.md.';
const st=statePath+'.'+process.pid+'.tmp';
fs.writeFileSync(st,JSON.stringify(s,null,2)+'\n');fs.renameSync(st,statePath);
console.log(JSON.stringify({ok:true,code:'BATCH_M4_FOLLOWUP_BLOCK_RECORDED',batch_status:ledger.status,
 new_action:label,old_resolutions_unchanged:true,collection_sha_current:true,
 report:s.m4_synthetic_worker_B_20261010.document},null,2));
