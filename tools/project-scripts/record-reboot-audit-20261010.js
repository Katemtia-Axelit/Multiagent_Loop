'use strict';
const fs=require('fs'),path=require('path');
const root=__dirname,p=path.join(root,'TAKEOVER_STATE.json');
const o=JSON.parse(fs.readFileSync(p,'utf8'));
const ledger=JSON.parse(fs.readFileSync(path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json'),'utf8'));
const review=JSON.parse(fs.readFileSync(path.join(root,'reviews','LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008.json'),'utf8'));
const stale=path.join(root,'events','stale','2026-10-09T15-20-17-700Z_12040_4c4362b8.stale.json');
if(ledger.status!=='OPEN'||review.decision!=='NEEDS_FOLLOWUP'||!fs.existsSync(stale))throw Error('ASSERT_FAILED');
if(fs.readdirSync(path.join(root,'events')).some(n=>n.endsWith('.json')))throw Error('PENDING_ROOT_EVENT_EXISTS');
o.updated_at=new Date().toISOString();
o.post_reboot_audit_20261010={
 audited_at:o.updated_at,
 last_boot_local:'2026-10-10T09:53:19.500+08:00',
 desktop_commander_remote_ping_verified:true,
 oneclick_bat_status_exit:0,clash_running:true,edge_running:true,
 original_cursor_pid_at_audit:19312,original_cursor_profile_verified:true,
 primary_cdp_port:41383,primary_cdp_loopback_verified:true,
 cursor_model_label:'Claude Opus 5.5 Medium',
 primary_cursor_minimized:true,edge_relay_running:true,watcher_running:true,
 edge_chat_tab_heartbeat:'FRESH',scheduled_task_last_result:0,
 m4_ready_event_sent:true,m4_review:'NEEDS_FOLLOWUP',
 m4_review_collection_sha_current:true,batch_status:'OPEN',
 previous_decision_event_stale_archived:true,pending_root_events:0,
 redline_harness_pass:'42/42',observer_parity_pass:'42/42',
 production_guard_changed:false,observer_installed:false,raw_pretooluse_observed:false,
 no_model_task_submitted_during_audit:true,
 handoff_report:'REBOOT_AUDIT_20261010.md'};
o.immediate_next='2026-10-10 reboot audit PASS: original main Cursor+CDP41383/Claude Opus 5.5 Medium and Desktop Commander Online and Edge Bridge FRESH; one stale M4 decision event archived after verified historical review; batch OPEN, M4 NEEDS_FOLLOWUP. Continue only with safe real preToolUse envelope metadata evidence or an independently verified one-shot scratch reproduction. Never weaken production redline guard on inference. Details REBOOT_AUDIT_20261010.md.';
const tmp=p+'.reboot-audit-'+process.pid+'.tmp';
fs.writeFileSync(tmp,JSON.stringify(o,null,2)+'\n');
fs.renameSync(tmp,p);
const v=JSON.parse(fs.readFileSync(p,'utf8'));
console.log(JSON.stringify({ok:true,updated_at:v.updated_at,audit_document:v.post_reboot_audit_20261010.handoff_report,batch:v.post_reboot_audit_20261010.batch_status,pending_root_events:v.post_reboot_audit_20261010.pending_root_events}));
