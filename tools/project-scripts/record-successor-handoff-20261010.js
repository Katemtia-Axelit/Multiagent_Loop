'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname,project='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const original=path.join(root,'TAKEOVER_STATE.json');
const data=JSON.parse(fs.readFileSync(original,'utf8'));
const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const m4=path.join(project,'tests','characterize','test_m4_agent_prompts_contract.py');
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const guard=path.join(project,'.cursor','hooks','redline-guard.js');
const conf=path.join(project,'.cursor','hooks.json');
const expectConfig='4ED8FA157A3300C526376F8FF1206B16D0AF88B47ACD066CA6735C0294CE8B07';
const expectGuard='1FE4E3BE3F6518AEE716AB5A9494817371FB35A5F70116EABA29CC5EDB010038';
if(ledger.status!=='OPEN'||ledger.tasks.length!==8||!fs.existsSync(m4)||
 hash(conf)!==expectConfig||hash(guard)!==expectGuard||data.schema_version!==3)
 throw Error('LATEST_HANDOFF_FACTS_PRECONDITION_NOT_MET');
const backup=path.join(root,'TAKEOVER_STATE.before_successor_20261010.json');
fs.copyFileSync(original,backup,fs.constants.COPYFILE_EXCL);
const at=new Date().toISOString();
data.updated_at=at;
data.current_delta='SUCCESSOR_DELTA_20261010.md';
data.change_record='HANDOFF_CHANGELOG_20261010.md';
data.current_git_head='f611116bb7c7899e71087fccaca084f2b378111e';
data.current_git_head_verification='READ_ONLY_GIT_REV_PARSE_2026_10_10_1155_PLUS08; HEAD_COMMIT_DATED_2026_10_08';
data.physical_ide_dispatch='ORIGINAL_MAIN_CURSOR_PROFILE_CDP41383_REAL_AGENT_SCRATCH_WRITE_ACCEPTED; M4_SYNTHETIC_WORKER_B_FAIL_REVIEWED; NO_AUTO_RESEND';
data.wake_bridge.last_verified_on='2026-10-10T11:55:00+08:00';
data.wake_bridge.real_chatgpt_delivery='MULTIPLE_REAL_USER_RECEIVED_TASK_CONTROLLER_READY_EVENTS_ARCHIVED_IN_EVENTS_SENT_2026_10_09_AND_10; FRESH_HEARTBEAT_AT_1155_2026_10_10; TRANSIENT_HIDDEN_TAB_STALE_IS_NOT_PERSISTENT_OUTAGE';
data.wake_bridge.latest_verified_20261010={
 mode:'visible-extension',target_heartbeat:'FRESH',
 relay_running:true,watcher_running:true,pending:0,inflight:0,
 actual_user_received_events:true,poll_time_local:'2026-10-10T11:55:00+08:00',
 caveat:'Heartbeat and user-visible confirmations are point-in-time, recheck on takeover'
};
data.M0_M5_status.M4='OLD_M4_WORKERS_NEEDS_FOLLOWUP; NEW_UNTRACKED_TEST_FILE_EXISTS_2026_10_10_1147; 3_OF_3_SYNTHETIC_UNITTEST_PASS; FORMAL_CONTROLLER_REVIEW_NOT_YET_ACCEPTED';
data.M0_M5_status.M4_diag='REAL_ASK_DISPATCHED_AND_COLLECTED_NEEDS_FOLLOWUP; ORIGINAL_AMBIGUOUS_NO_RETRY_RETAINED; REAL_PRETOOLUSE_STDIN_UNKNOWN';
for(const row of data.open_batches||[]){
 if(row.batch_id==='LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008'){
  row.last_checked='2026-10-10T11:55:00+08:00';
  row.issues=['M1_PLAN_NEEDS_FOLLOWUP','M4_OLD_TWO_TASKS_NEEDS_FOLLOWUP',
   'M4_NEW_SYNTHETIC_TEST_3_3_PASS_UNTRACKED_FORMAL_REVIEW_PENDING',
   'M2_AND_M5_FULL_PARITY_NOT_ACCEPTED'];
 }
}
const newRule='2026-10-10 USER: Avoid overengineering/defensive infrastructure for simple fixes. Directly edit existing production worktree within authorized scope, keep an appropriate rollback point, run relevant tests, and continue; preserve data redlines, no unsafe retries or tool-safety circumvention.';
if(!data.critical_controller_rules.includes(newRule))data.critical_controller_rules.push(newRule);
data.handoff_scope_note='2026-10-10 SUCCESSOR HANDOFF ONLY: no new Cursor task dispatched and no production hook/business data modification; synthetic 3/3 M4 test independently executed via existing project venv.';
data.immediate_next='Read SUCCESSOR_DELTA_20261010.md and NEXT_CONTROLLER_INIT_20261010.md. Latest NEW untracked M4 synthetic unittest exists and 3/3 PASS via project .venv, not yet formal Controller ACCEPTED or attributable to prior failed worker B. Prioritize minimal independent review/integration and real product progress; do not build new hook infrastructure. Actual preToolUse stdin unresolved; hook lease was never installed. Batch OPEN.';
data.latest_successor_handoff_20261010={
 compiled_at:at,entry:'START_HERE_CONTROLLER.md',
 authoritative_delta:'SUCCESSOR_DELTA_20261010.md',
 changelog:'HANDOFF_CHANGELOG_20261010.md',
 initializer:'NEXT_CONTROLLER_INIT_20261010.md',
 latest_controller_model:'ChatGPT Controller -> original-profile Cursor GUI CDP 41383 -> Handoff -> independent review -> Edge MV3/Relay wake',
 current_batch:'LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008',
 current_batch_state:'OPEN',batch_tasks:8,
 old_m4_review:'NEEDS_FOLLOWUP',new_m4_worker_B:'NEEDS_FOLLOWUP',
 m4_recent_new_file:'tests/characterize/test_m4_agent_prompts_contract.py',
 m4_file_hash:hash(m4),m4_file_git_state:'UNTRACKED',m4_file_author:'UNKNOWN',
 m4_test_command:'<PROJECT>\\.venv\\Scripts\\python.exe -B -m unittest discover -s tests/characterize -p test_m4_agent_prompts_contract.py -v',
 m4_test_result:'3/3 PASS, TEST_EXIT=0 (synthetic legacy/factory) during handoff',
 m4_formal_review:'PENDING_SEPARATE_REVIEW',scope_is_not_full_factory_parity:true,
 guard_sha256:hash(guard),hooks_sha256:hash(conf),
 hook_observer_production_installed:false,hook_lease_prepared:false,
 raw_pretooluse_stdin_observed:false,
 previous_hook_prepare_execution:'BLOCKED_BY_REMOTE_TOOL_SAFETY_CHECK',
 latest_desktop_commander:'ONLINE_AND_PONG_2026_10_10_1155_PLUS08',
 primary_cursor_gui:'PID19312_SNAPSHOT; UNIQUE_LOOPBACK_CDP41383; ORIGINAL_PROFILE',
 edge_mode:'visible-extension',edge_heartbeat:'FRESH_AT_1155_PLUS08',
 pending_events:0,inflight_events:0,
 currently_dispatched_new_cursor_task_during_handoff:false,
 live_runtime_recheck_required:true,
 user_latest_preference:'DIRECT_WORKTREE_CHANGES_WITH_ROLLBACK; STOP_OVERENGINEERING; KEEP_IRREVERSIBLE_DATA_GUARDS',
 git_head:'f611116bb7c7899e71087fccaca084f2b378111e',
 git_head_commit_date:'2026-10-08 14:54:19 +0800',
 notes:'Old nested TAKEOVER_STATE fields remain as historical artifacts when contradictory; latest_successor_handoff_20261010 plus live data take precedence.'
};
const staged=original+'.successor-'+process.pid+'.tmp';
fs.writeFileSync(staged,JSON.stringify(data,null,2)+'\n');
JSON.parse(fs.readFileSync(staged,'utf8'));
fs.renameSync(staged,original);
const after=JSON.parse(fs.readFileSync(original,'utf8'));
console.log(JSON.stringify({ok:true,code:'20261010_HANDOFF_STATE_UPDATED',
 delta:after.current_delta,last:after.latest_successor_handoff_20261010.compiled_at,
 m4_test:after.latest_successor_handoff_20261010.m4_test_result,
 batch:after.latest_successor_handoff_20261010.current_batch_state,
 guard_unchanged:hash(guard)===expectGuard,
 backup,previous_keys_preserved:Object.keys(data).length>=40},null,2));
