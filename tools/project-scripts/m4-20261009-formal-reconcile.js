'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const root=__dirname,token='LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008';
const get=(...args)=>{
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],
  {encoding:'utf8',timeout:40000,windowsHide:true,maxBuffer:700000});
 if(p.status!==0||p.error)throw Error('CTRL_COMMAND_FAIL_'+args[0]+'_'+(p.stdout||p.stderr||'').slice(0,230));
 const j=JSON.parse(p.stdout||'{}');if(!j.ok)throw Error('CTRL_REFUSED_'+args[0]+'_'+j.code);
 return j;
};
const journal=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
const recon=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.reconciliation.json'),'utf8'));
const task=JSON.parse(fs.readFileSync(path.join(root,'tasks',token+'.json'),'utf8'));
const state=JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8'));
if(journal.state!=='AMBIGUOUS_NO_RETRY'||state.state!=='NEEDS_CONTROLLER_DECISION'||
   task.mode!=='Ask'||task.mutation!=='READ_ONLY'||recon.task_token!==token||
   recon.reply_contains_exact_token!==true||recon.reply_token_is_standalone_line!==false||
   recon.no_write_tool_name_observed!==true||recon.root_cause_confirmed!==false)
 throw Error('RECONCILIATION_GUARD_FAILED');
const digest=crypto.createHash('sha256').update(fs.readFileSync(recon.handoff_path)).digest('hex');
if(digest!==recon.handoff_sha256)throw Error('HANDOFF_CHANGED_AFTER_INDEPENDENT_REVIEW');
const receipt=path.join(root,'dispatches',token+'.json');
if(fs.existsSync(receipt)||fs.existsSync(path.join(root,'collections',token+'.json')))
 throw Error('ALREADY_RECONCILED_REFUSE_OVERWRITE');
const output={
 schema_version:1,task_id:task.task_id,task_token:token,status:'SUBMITTED',
 updated_at:journal.submit_intent_at,
 reconciliation_at:new Date().toISOString(),cursor_pid:null,workspace:task.workspace,
 chat:'NEW',requested_mode:'Ask',verified_mode:'Ask',mutation:'READ_ONLY',
 ui_transport:'ORIGINAL_MAIN_CURSOR_ELECTRON_CDP_NO_FOCUS',
 transport_journal:path.join(root,'state','cursor-focus-free',token+'.json'),
 transport_journal_state:'AMBIGUOUS_NO_RETRY',
 independent_reconciliation:path.join(root,'state','cursor-focus-free',token+'.reconciliation.json'),
 response_token_in_text:true,reply_format_noncompliant:true,
 conversation_id:recon.conversation_id,generation_id:recon.generation_id,
 handoff_sha256:recon.handoff_sha256,
 no_os_keys_or_clipboard:true,no_model_resubmission:true
};
fs.writeFileSync(receipt,JSON.stringify(output,null,2)+'\n',{flag:'wx'});
const marked=get('mark',token,'DISPATCHED',
 JSON.stringify({dispatch_receipt:receipt,transport:'ORIGINAL_MAIN_CURSOR_CDP_INDEPENDENT_HANDOFF_RECONCILIATION',
   format_noncompliance:true,original_journal_state:'AMBIGUOUS_NO_RETRY',no_retry:true}));
const collected=get('collect',token);
if(collected.code!=='CONTROLLER_READY')throw Error('COLLECTION_NOT_CONTROLLER_READY_'+collected.code);
const collection=JSON.parse(fs.readFileSync(path.join(root,'collections',token+'.json'),'utf8'));
if(collection.identity.conversation_id!==recon.conversation_id||
   collection.identity.generation_id!==recon.generation_id||
   collection.historical_handoff.sha256.toLowerCase()!==recon.handoff_sha256.toLowerCase()||
   collection.internal_subagents_detected!==0)throw Error('COLLECTION_EVIDENCE_DIFFERS_FROM_RECONCILIATION');
const note='Independent Controller review: unique original-GUI Ask Handoff verified, 8 Read/Grep only, 0 mutation or subagent. Reply did not place exact TASK_TOKEN as a standalone first/last line; original dispatcher AMBIGUOUS_NO_RETRY retained, no replay. Diagnostic inferred missing tool_input but original Write transcript contained contents:string/path:string. Raw preToolUse stdin NOT_OBSERVED; no root-cause proof. Safely requires metadata-only hook envelope capture, fixture replication, fail-closed preservation. M4 root bug NOT FIXED.';
const review=get('review',token,'NEEDS_FOLLOWUP',note);
console.log(JSON.stringify({ok:true,code:'M4_DIAG_INDEPENDENTLY_COLLECTED_REVIEWED_NEEDS_FOLLOWUP',
 token,receipt,collection:collected.collection,review:review.code,
 main_handoff:recon.conversation_id,sha:recon.handoff_sha256,
 root_cause_confirmed:false,original_journal_retained:true,no_resubmission:true},null,2));
