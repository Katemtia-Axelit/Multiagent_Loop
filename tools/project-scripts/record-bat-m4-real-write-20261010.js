'use strict';
const fs=require('fs'),path=require('path');
const root=__dirname,token='LT_M4_SCRATCH_WRITE_PROBE_20261010_A';
const stateFile=path.join(root,'TAKEOVER_STATE.json');
const ledgerFile=path.join(root,'batch-ledgers','LEARNING_TOOL_FACTORY_UPGRADE_M0_M5_20261008.json');
const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
const ledger=JSON.parse(fs.readFileSync(ledgerFile,'utf8'));
const review=JSON.parse(fs.readFileSync(path.join(root,'reviews',token+'.json'),'utf8'));
if(review.decision!=='ACCEPTED'||ledger.status!=='OPEN'||
 ledger.tasks.filter(x=>x.resolution==='NEEDS_FOLLOWUP'&&x.task_token==='LT_M4_AGENT_PROMPTS_SECURITY_REGRESSION_AGENT_20261008').length!==1)
 throw Error('M4_ACCEPTANCE_SCOPE_OR_BATCH_UNEXPECTED');
const already=ledger.actions.some(x=>x.label==='M4_REAL_SCRATCH_WRITE_20261010_CONFIRMED');
if(!already){
 const backup=ledgerFile+'.before_m4_scratch_20261010.bak';
 fs.copyFileSync(ledgerFile,backup,fs.constants.COPYFILE_EXCL);
 const seq=Math.max(0,...ledger.actions.map(x=>x.sequence||0))+1;
 ledger.actions.push({sequence:seq,label:'M4_REAL_SCRATCH_WRITE_20261010_CONFIRMED',
  note:'original main Cursor/Claude Opus 5.5 Medium; unique scratch-only Write succeeded using file_path/content; task token '+token+' independently collected and reviewed ACCEPTED; 3 synthetic deny fixtures added, guard regression 45/45, parity 45/45. Original M4 NEEDS_FOLLOWUP; hook stdin NOT OBSERVED; no production guard change',at:new Date().toISOString()});
 ledger.updated_at=new Date().toISOString();
 const tmp=ledgerFile+'.'+process.pid+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(ledger,null,2)+'\n');fs.renameSync(tmp,ledgerFile);
}
state.updated_at=new Date().toISOString();
state.bat_and_m4_real_write_20261010={
 report:'BAT_AND_M4_REAL_WRITE_20261010.md',
 desktop_bat:'C:\\Users\\wn\\Desktop\\Start_Dev_Environment.bat',
 bat_doctor_available:true,doctor_script:'controller-dev-doctor.js',
 doctor_verified_ready_and_degraded_branches:true,
 dc_launcher_direct_node_npx_cli:true,
 dc_cold_start_verified:false,
 primary_cursor_real_agent_probe_token:token,
 cursor_conversation_id:'83d81a0b-d2d7-4bd9-97f7-04c84d69ac04',
 cursor_model:'claude-opus-5-5-medium',
 scratch_write_success:true,scratch_file_content_verified:true,
 scratch_controller_review:'ACCEPTED',
 old_m4_review:'NEEDS_FOLLOWUP',old_batch_status:'OPEN',
 redline_harness_pass:'45/45',observer_parity_pass:'45/45',
 new_synthetic_fixtures:3,original_guard_changed:false,
 real_pretooluse_envelope_captured:false,
 edge_extension_hidden_heartbeat_stale_observed:true,
 edge_hidden_tab_issue_unresolved:true
};
state.immediate_next='BAT doctor is now truthfully fail-closed on missing Edge heartbeat; DC headless launcher no longer uses cmd/npx.cmd; real scratch Write in original main Cursor succeeded and Controller ACCEPTED, 45/45 redline and observer parity. The old M4 task remains NEEDS_FOLLOWUP, raw preToolUse input NOT_OBSERVED. The Edge hidden-tab heartbeat turned STALE and queued event may be delayed; prioritize robust no-focus heartbeat delivery before relying on autonomous notification. See BAT_AND_M4_REAL_WRITE_20261010.md';
const tmp=stateFile+'.'+process.pid+'.tmp';
fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n');fs.renameSync(tmp,stateFile);
console.log(JSON.stringify({ok:true,code:'M4_AND_BAT_PROGRESS_RECORDED',batch_status:ledger.status,review:review.decision,
 unchanged_old_tasks:true,report:state.bat_and_m4_real_write_20261010.report}));
