#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {OneShotDispatcher,validateEnvelope,preflightFailureReceipt}=require('../driver/cursor-focus-free-core.js');
const {CursorIsolatedCDPDriver}=require('../driver/cursor-cdp-isolated-driver.js');
const {PrimaryCursorCDPDriver}=require('../driver/cursor-primary-cdp-driver.js');
const { DATA_ROOT: root } = require('../core/paths.js');
const registry=require('../core/workspace-registry.js');
const slot=process.argv[3]||'MAIN';
const safeSlots={
    MAIN:{workspace:registry.workspacePath('main'),port:41383,primary:true},
 A:{workspace:path.join(root,'scratch-cursor-focusfree'),port:41381,profilePath:path.join(root,'cursor-cdp-isolated-profile')},
 B:{workspace:path.join(root,'scratch-cursor-focusfree-2'),port:41382,profilePath:path.join(root,'cursor-cdp-isolated-profile-B')}
};
if(!Object.hasOwn(safeSlots,slot))throw Error('UNKNOWN_CURSOR_SLOT');
// A/B activated the extension but did not hold primary CursorFree pool-account metadata;
// forbid formal dispatch through those alternate profiles to avoid unintended free-tier usage.
if(slot!=='MAIN')throw Error('UNVERIFIED_CURSORFREE_ISOLATED_PROFILE_FORMAL_DISPATCH_DISABLED');
const config=safeSlots[slot],workspace=config.workspace;
const writeOnce=(file,data)=>{
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(data,null,2)+'\n')}finally{fs.closeSync(fd)}
};
const controller=(...parts)=>{
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...parts],
   {encoding:'utf8',timeout:60000,windowsHide:true,maxBuffer:128*1024});
 if(p.error||p.status!==0)throw Error('CONTROLLER_COMMAND_FAILED_'+parts[0]);
 const data=JSON.parse(p.stdout||'{}');
 if(!data.ok)throw Error('CONTROLLER_REFUSED_'+data.code);
 return data;
};
(async()=>{
 const target=process.argv[2];
 if(!target)throw Error('ENVELOPE_REQUIRED');
 const source=path.resolve(target);
 const env=JSON.parse(fs.readFileSync(source,'utf8'));
 const errors=validateEnvelope(env);
 if(errors.length)throw Error('INVALID_ENVELOPE_'+errors.join('_'));
 if(path.resolve(env.workspace)!==path.resolve(workspace)||!['Agent','Ask','Plan','Debug'].includes(env.mode)||
   env.chat!=='NEW'||env.mutation!=='READ_ONLY')throw Error('ONLY_ISOLATED_NEW_READONLY_SUPPORTED');
 if(!env.prompt.includes('RESULT: OK')||!env.prompt.includes('TASK_TOKEN: '+env.task_token))
   throw Error('SYNTHETIC_RESPONSE_CONTRACT_REQUIRED');
 const safe=env.task_token.replace(/:/g,'_');
 for(const sub of ['tasks/'+safe+'.json','dispatches/'+safe+'.json',
    'state/cursor-focus-free/'+safe+'.json']){
  if(fs.existsSync(path.join(root,sub)))throw Error('TOKEN_ALREADY_USED');
 }
 const driver=config.primary?
   new PrimaryCursorCDPDriver({root,workspace}):
   new CursorIsolatedCDPDriver({root,...config});
 // Refuse unready / wrong workspace before adding anything to official ledger.
 const preflight=await new OneShotDispatcher({root,driver}).preflight(env);
 if(!preflight.ok){
  console.log(JSON.stringify(preflightFailureReceipt(preflight)));
  process.exitCode=1;return;
 }
 controller('register',source);
 let result;
 try{result=await new OneShotDispatcher({root,driver}).dispatch(env)}
 finally{await driver.close()}
 if(!result.ok){
  // A possibly submitted message is never relabeled terminal-failed or replayed.
  const uncertain=result.code==='AMBIGUOUS_NO_RETRY';
  controller('mark',env.task_token,uncertain?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
    JSON.stringify({transport:'cursor-cdp-isolated',code:result.code,
      no_retry:true,manual_handoff_reconciliation_required:uncertain}));
  console.log(JSON.stringify({ok:false,code:result.code,task_token:env.task_token,no_retry:true}));
  process.exitCode=1;return;
 }
 const journal=JSON.parse(fs.readFileSync(result.journal,'utf8'));
 if(journal.state!=='CONFIRMED'||journal.evidence?.conversation_id===undefined)
  throw Error('CONFIRMED_HANDOFF_EVIDENCE_MISSING');
 const receipt=path.join(root,'dispatches',safe+'.json');
 writeOnce(receipt,{schema_version:1,task_id:env.task_id,task_token:env.task_token,
  status:'SUBMITTED',updated_at:new Date().toISOString(),cursor_pid:driver.pid,
  workspace:env.workspace,chat:'NEW',requested_mode:env.mode,verified_mode:env.mode,
  ui_transport:'ISOLATED_CURSOR_ELECTRON_CDP_NO_FOCUS',
  transport_journal:result.journal,
  conversation_id:journal.evidence.conversation_id,
  generation_id:journal.evidence.generation_id,
  handoff_sha256:journal.evidence.handoff_sha256,
  no_os_keys_or_clipboard:true});
 controller('mark',env.task_token,'DISPATCHED',JSON.stringify({
  dispatch_receipt:receipt,ui_transport:'ISOLATED_CURSOR_ELECTRON_CDP_NO_FOCUS',
  verified_mode:env.mode,conversation_id:journal.evidence.conversation_id}));
 console.log(JSON.stringify({ok:true,code:'FORMAL_READONLY_TEST_DISPATCHED',
  task_token:env.task_token,receipt,conversation_id:journal.evidence.conversation_id,
  handoff_verified:true,slot,mode:env.mode,watcher_next:'node controller-loop.js watch TOKEN 180 2'},null,2));
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),no_auto_retry:true}));process.exitCode=1});
