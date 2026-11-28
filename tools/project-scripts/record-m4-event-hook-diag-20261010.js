'use strict';
const fs=require('fs'),path=require('path');
const p=path.join(__dirname,'TAKEOVER_STATE.json');
const v=JSON.parse(fs.readFileSync(p,'utf8'));
const review=JSON.parse(fs.readFileSync(path.join(__dirname,'reviews','LT_M4_AGENT_PROMPTS_SYNTHETIC_20261010_B.json'),'utf8'));
const batch=JSON.parse(fs.readFileSync(path.join(__dirname,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const eid='2026-10-10T03-15-28-944Z_26068_fbc8d79b';
if(review.decision!=='NEEDS_FOLLOWUP'||batch.status!=='OPEN'||!fs.existsSync(path.join(__dirname,'events','sent',eid+'.sent.json')))throw Error('STATUS_MOVED_ABORT');
const at=new Date().toISOString();
v.updated_at=at;
v.m4_event_and_hook_diag_20261010={
  checked_at:at,event_id:eid,event_sent:true,
  original_worker_review:'NEEDS_FOLLOWUP',batch_status:'OPEN',event_queue_empty_at_review:true,
  guard_direct_offline_comparison:'6/6',canonical_file_path_content:'ALLOW',legacy_path_contents:'ALLOW',
  malformed_four_cases:'DENY',script:'m4-offline-direct-hook-input-compare-20261010.js',
  production_hooks_changed:false,real_pretooluse_stdin_observed:false,
  temporary_production_observer_authorized:false,
  report:'M4_EVENT_AND_HOOK_DIAG_20261010.md'
};
v.immediate_next='2026-10-10: New M4 worker B READY event delivered and reviewed NEEDS_FOLLOWUP. Direct unchanged hook accepts BOTH file_path/content and path/contents synthetic stdin, rejects malformed shapes (6/6). Do not claim simple field mismatch as root cause. Raw real preToolUse stdin NOT OBSERVED. Prepare controlled metadata-only observer and rollback, require explicit user approval before changing production .cursor/hooks.json. See M4_EVENT_AND_HOOK_DIAG_20261010.md.';
const temp=p+'.m4diag-'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(v,null,2)+'\n');fs.renameSync(temp,p);
console.log(JSON.stringify({ok:true,updated_at:v.updated_at,report:v.m4_event_and_hook_diag_20261010.report,
  user_approval_required:true,production_hook_modified:false}));
