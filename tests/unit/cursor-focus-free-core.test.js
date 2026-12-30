'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {OneShotDispatcher,validateEnvelope,preflightFailureReceipt,read,atomicJson,classifyDispatchFailure,sha}=require('../../src/driver/cursor-focus-free-core.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cursor-focusfree-unit-'));
{
 const network=classifyDispatchFailure(Object.assign(new Error('connect ECONNREFUSED C:\\private\\trace.log'),{code:'ECONNREFUSED'}),'SUBMITTING');
 assert.equal(network.failure_stage,'SUBMITTING');assert.equal(network.failure_category,'NETWORK_TRANSPORT');
 assert.equal(network.failure_code,'ECONNREFUSED');assert.equal(network.failure_message.includes('C:\\private\\trace.log'),false);
 const local=classifyDispatchFailure(new Error('MODEL_PROFILE_VERIFY_FAILED'),'MODE_VERIFIED');
 assert.equal(local.failure_category,'EXECUTION');assert.equal(local.failure_stage,'MODE_VERIFIED');
 assert.equal(local.failure_code,'MODEL_PROFILE_VERIFY_FAILED');
}
const workspace=path.join(root,'scratch-workspace');
fs.mkdirSync(workspace);
const original={schema_version:1,task_id:'ISOLATED-ONLY',task_token:'SIMULATED_NOFOCUS_001',
 workspace,mode:'Agent',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
 prompt:'TASK_TOKEN: SIMULATED_NOFOCUS_001\nOnly synthetic test; never execute in Cursor.'};
let checks=0;const ok=(condition,message)=>{assert.ok(condition,message);checks++};
function Driver(opts={}){
 const actions=[];let mode='Ask',draft='';
 const status={no_focus_capability:true,workspace_matches:1,editor_count:1,input_empty:true,
  new_agent_invokable:true,mode_dropdown_invokable:true,assistant_busy:false,...(opts.inspect||{})};
 return {actions,status,
  async inspect(){actions.push('inspect');return status},
  async newChat(){actions.push('newChat');if(opts.throwAt==='newChat')throw Error('NEW_CHAT_INDETERMINATE');return opts.newChat||{created:true,unique:true}},
  async selectMode(m){actions.push('selectMode');if(opts.throwAt==='mode')throw Error('MODE_ACTION_FAILED');mode=m},
  async readMode(){actions.push('readMode');return opts.badMode?'Ask':mode},
  async writePrompt(text){actions.push('writePrompt');if(opts.throwAt==='write')throw Error('EDITOR_WRITE_INDETERMINATE');draft=text},
  async readPrompt(){actions.push('readPrompt');return opts.badPrompt?'WRONG':draft},
  async submit(){actions.push('submit');if(opts.throwAt==='submit')throw Error('SUBMIT_INDETERMINATE')},
  async confirm(){actions.push('confirm');return opts.badConfirm?{unique_visible_token:false}:{unique_visible_token:true,new_chat:true}}
 };
}
let suffix=10;
function envelope(){const task_token='SIMULATED_NOFOCUS_'+(++suffix);return {...original,task_token,
 prompt:'TASK_TOKEN: '+task_token+'\nStrict isolated simulation only.'}}

// Regression: Windows sharing violations may transiently block replacement.
// Retry must preserve atomic rename semantics; persistent denial must preserve
// the old journal and leave the complete temp file for Controller recovery.
const transientTarget=path.join(root,'atomic-journal-transient.json');
fs.writeFileSync(transientTarget,JSON.stringify({state:'OLD'}));
const nativeRename=fs.renameSync;let transientDenials=0;
fs.renameSync=function(from,to){
 if(path.resolve(to)===path.resolve(transientTarget)&&transientDenials<2){
  transientDenials++;const e=Error('simulated Windows sharing violation');e.code='EPERM';throw e;
 }
 return nativeRename.call(fs,from,to);
};
try{atomicJson(transientTarget,{state:'NEW'})}finally{fs.renameSync=nativeRename}
ok(transientDenials===2,'atomic journal writer retries transient EPERM');
ok(read(transientTarget).state==='NEW','atomic journal replacement succeeds after transient EPERM');
ok(!fs.readdirSync(root).some(n=>n.startsWith('atomic-journal-transient.json.')&&n.endsWith('.tmp')),
 'successful atomic replacement removes temp file');

const persistentTarget=path.join(root,'atomic-journal-persistent.json');
fs.writeFileSync(persistentTarget,JSON.stringify({state:'OLD'}));
let persistentDenials=0,persistentError=null;
fs.renameSync=function(from,to){
 if(path.resolve(to)===path.resolve(persistentTarget)){
  persistentDenials++;const e=Error('simulated persistent Windows sharing violation');e.code='EPERM';throw e;
 }
 return nativeRename.call(fs,from,to);
};
try{atomicJson(persistentTarget,{state:'NEW'})}catch(e){persistentError=e}finally{fs.renameSync=nativeRename}
ok(persistentDenials===6&&persistentError?.code==='EPERM','persistent EPERM fails closed after bounded retries');
ok(read(persistentTarget).state==='OLD','persistent EPERM preserves existing journal');
const recoveryTemps=fs.readdirSync(root).filter(n=>n.startsWith('atomic-journal-persistent.json.')&&n.endsWith('.tmp'));
ok(recoveryTemps.length===1&&JSON.parse(fs.readFileSync(path.join(root,recoveryTemps[0]),'utf8')).state==='NEW',
 'persistent EPERM preserves complete temp journal evidence');

(async()=>{
 const first=envelope(),d=Driver(),runner=new OneShotDispatcher({root,driver:d});
 const view=await runner.preflight(first);
 ok(view.ok&&view.code==='READY_FOR_FOCUS_FREE_DISPATCH','preflight good');
 ok(!fs.existsSync(runner.journalFile(first.task_token)),'dry run never creates journal');
 ok(d.actions.length===1&&d.actions[0]==='inspect','preflight no mutations');
 const result=await runner.dispatch(first);
 ok(result.ok&&result.code==='CONFIRMED','simulation success: '+JSON.stringify(result));
 ok(read(result.journal).state==='CONFIRMED','durable confirmed');
 ok(read(result.journal).send_attempted===true&&read(result.journal).independent_receipt===true&&
   read(result.journal).delivery_outcome==='CONFIRMED'&&read(result.journal).draft_written===true&&
   read(result.journal).draft_sha256===sha(first.prompt),'confirmed journal records send and receipt metadata');
 ok(read(result.journal).submit_intent_at&&read(result.journal).confirmed_at,'durable submit intent before confirm');
 ok(d.actions.filter(x=>x==='submit').length===1,'exactly one submit');
 ok((await runner.dispatch(first)).code==='TOKEN_ALREADY_ATTEMPTED_NO_RETRY','no replay after confirm');
 ok(d.actions.filter(x=>x==='submit').length===1,'never submit twice');
 const recoveryEnv=envelope(),recoveryWorkspaceHash=sha(path.resolve(recoveryEnv.workspace).toLowerCase());
 const recoveryJournal=path.join(root,'state','cursor-focus-free',recoveryEnv.task_token+'.json');
 atomicJson(recoveryJournal,{schema_version:1,task_token:recoveryEnv.task_token,task_id:recoveryEnv.task_id,
  requested_mode:recoveryEnv.mode,prompt_hash:sha(recoveryEnv.prompt),workspace_sha256:recoveryWorkspaceHash,
  transport:'PRIMARY_CURSOR_CDP',
  state:'AMBIGUOUS_NO_RETRY',failure_category:'NETWORK_TRANSPORT',failure_stage:'SUBMITTING',
  failure_code:'ECONNRESET',updated_at:'2026-12-21T20:00:00.000Z',no_retry:true});
 const recoveryDriver={actions:[],async inspect(workspace){this.actions.push(['inspect',workspace]);return {
  no_focus_capability:true,workspace_matches:1}}};
 const recoveryDispatcher=new OneShotDispatcher({root,driver:recoveryDriver,transport:'PRIMARY_CURSOR_CDP'});
 const recovered=await recoveryDispatcher.verifyNetworkRecovery(recoveryEnv);
 ok(recovered.ok&&recovered.code==='NETWORK_CHANNEL_RECOVERED_TASK_STILL_UNKNOWN',
  'same-task primary channel recovery is recorded without changing the task outcome');
 ok(recoveryDriver.actions.length===1&&recoveryDriver.actions[0][0]==='inspect',
  'recovery verification only inspects the existing channel');
 const recoveredJournal=read(recoveryJournal),recoveryEvents=fs.readdirSync(path.join(root,'events','network-recovery'));
 ok(recoveredJournal.state==='AMBIGUOUS_NO_RETRY'&&recoveredJournal.no_retry===true&&
   recoveredJournal.task_outcome==='UNKNOWN'&&recoveredJournal.network_recovery_event_id===recovered.event_id,
  'network recovery never clears the no-retry or unknown-delivery state');
 ok(recoveryEvents.length===1&&read(path.join(root,'events','network-recovery',recoveryEvents[0])).failure_code==='ECONNRESET',
  'one task-scoped recovery event retains the original failure code');
 const recoveryEvent=read(path.join(root,'events','network-recovery',recoveryEvents[0]));
 ok(recoveryEvent.failure_channel==='PRIMARY_CURSOR_CDP'&&recoveryEvent.probe_channel==='PRIMARY_CURSOR_CDP',
  'a recovery event requires the failed and probed channels to match');
 const repeatedRecovery=await recoveryDispatcher.verifyNetworkRecovery(recoveryEnv);
 ok(repeatedRecovery.code==='NETWORK_RECOVERY_ALREADY_RECORDED'&&recoveryEvents.length===1,
  'a repeated probe does not append a second recovery event');
 const wrongWorkspace={...recoveryEnv,workspace:path.join(root,'other-workspace')};
 ok((await recoveryDispatcher.verifyNetworkRecovery(wrongWorkspace)).code==='RECOVERY_TASK_IDENTITY_MISMATCH',
  'recovery cannot be attached to a different workspace');
 const wrongChannelEnv=envelope(),wrongChannelJournal=path.join(root,'state','cursor-focus-free',wrongChannelEnv.task_token+'.json');
 atomicJson(wrongChannelJournal,{task_token:wrongChannelEnv.task_token,task_id:wrongChannelEnv.task_id,
  requested_mode:wrongChannelEnv.mode,prompt_hash:sha(wrongChannelEnv.prompt),
  workspace_sha256:sha(path.resolve(wrongChannelEnv.workspace).toLowerCase()),transport:'PRIMARY_CURSOR_CDP',state:'PAUSED_NO_RETRY',
  failure_category:'NETWORK_TRANSPORT',failure_stage:'MODE_VERIFIED',failure_code:'ECONNREFUSED',
  updated_at:'2026-12-21T20:01:00.000Z',no_retry:true});
 const wrongChannel=new OneShotDispatcher({root,transport:'PRIMARY_CURSOR_CDP',
  driver:{async inspect(){return {no_focus_capability:true,workspace_matches:0}}}});
 ok((await wrongChannel.verifyNetworkRecovery(wrongChannelEnv)).code==='RECOVERY_CHANNEL_IDENTITY_UNVERIFIED',
  'a recovered but wrong workspace is not reported as channel recovery');
 const mismatchedTransport=new OneShotDispatcher({root,driver:recoveryDriver,transport:'OTHER_TRANSPORT'});
 ok((await mismatchedTransport.verifyNetworkRecovery(recoveryEnv)).code==='RECOVERY_FAILURE_CHANNEL_MISMATCH',
  'a healthy probe on another transport is not reported as recovery');
 const unknownChannelEnv=envelope(),unknownChannelJournal=path.join(root,'state','cursor-focus-free',unknownChannelEnv.task_token+'.json');
 atomicJson(unknownChannelJournal,{task_token:unknownChannelEnv.task_token,task_id:unknownChannelEnv.task_id,
  requested_mode:unknownChannelEnv.mode,prompt_hash:sha(unknownChannelEnv.prompt),
  workspace_sha256:sha(path.resolve(unknownChannelEnv.workspace).toLowerCase()),state:'AMBIGUOUS_NO_RETRY',
  failure_category:'NETWORK_TRANSPORT',failure_stage:'SUBMITTING',failure_code:'ECONNRESET',
  updated_at:'2026-12-21T20:02:00.000Z',no_retry:true});
 ok((await recoveryDispatcher.verifyNetworkRecovery(unknownChannelEnv)).code==='RECOVERY_FAILURE_CHANNEL_UNKNOWN',
  'an older failure without a recorded channel cannot be called recovered');
 const noFocus=Driver({inspect:{no_focus_capability:false}}),x=envelope();
 const noFocusRunner=new OneShotDispatcher({root,driver:noFocus});
 const noFocusPreflight=await noFocusRunner.preflight(x);
 ok(noFocusPreflight.stage==='CLIENT_PREFLIGHT'&&noFocusPreflight.first_manual_breakpoint==='NO_FOCUS_TRANSPORT_UNPROVEN',
  'preflight failure records the first human handoff breakpoint');
 ok(noFocusPreflight.diagnostic.no_focus_capability===false&&noFocusPreflight.manual_handoff_required===true&&
  noFocusPreflight.no_retry===true,'preflight records only bounded transport diagnostics and preserves no-retry');
 const noFocusReceipt=preflightFailureReceipt(noFocusPreflight);
 ok(noFocusReceipt.stage==='CLIENT_PREFLIGHT'&&noFocusReceipt.code==='PRIMARY_CLIENT_PREFLIGHT_REFUSED_NO_FOCUS_TRANSPORT_UNPROVEN'&&
  noFocusReceipt.first_manual_breakpoint==='NO_FOCUS_TRANSPORT_UNPROVEN'&&noFocusReceipt.no_auto_retry===true,
  'formal entry receipt preserves the preflight breakpoint without a task mutation');
 const noFocusRes=await new OneShotDispatcher({root,driver:noFocus}).dispatch(x);
 ok(noFocusRes.code==='NO_FOCUS_TRANSPORT_UNPROVEN','reject unproven nofocus transport');
 ok(noFocus.actions.every(action=>action==='inspect'),'no UI mutation if focus is not proven');
 const inspectError=Driver();inspectError.inspect=async()=>{const e=Error('ORIGINAL_PRIMARY_PROFILE_AND_CDP_NOT_VERIFIED');e.code='EACCES';throw e};
 const inspectErrorResult=await new OneShotDispatcher({root,driver:inspectError}).preflight(envelope());
 ok(inspectErrorResult.code==='CLIENT_INSPECTION_FAILED'&&inspectErrorResult.stage==='CLIENT_PREFLIGHT'&&
  inspectErrorResult.first_manual_breakpoint==='CLIENT_INSPECTION_FAILED','thrown discovery failures are classified at preflight');
 ok(inspectErrorResult.diagnostic.inspection_error_code==='EACCES'&&
  !JSON.stringify(inspectErrorResult).includes('ORIGINAL_PRIMARY_PROFILE'),'failure details retain safe error code without raw message');
 const dirty=Driver({inspect:{input_empty:false}}),dirtyE=envelope();
 ok((await new OneShotDispatcher({root,driver:dirty}).dispatch(dirtyE)).code==='COMPOSER_NOT_UNIQUELY_EMPTY','refuse existing draft');
 ok(!fs.existsSync(new OneShotDispatcher({root,driver:dirty}).journalFile(dirtyE.task_token)),'no journal on preflight failure');
 const duplicate=Driver({inspect:{workspace_matches:2}}),de=envelope();
 ok((await new OneShotDispatcher({root,driver:duplicate}).dispatch(de)).code==='WORKSPACE_WINDOW_NOT_UNIQUE','refuse other workspace');
 for(const [key,value] of [['chat','CURRENT'],['mode','Multitask'],['subagent_policy','ALLOW_INTERNAL'],['handoff_policy','NONE']]){
  const wrong={...envelope(),[key]:value};
  ok(validateEnvelope(wrong).length>0,'invalid contract '+key);
 }
 ok(validateEnvelope({...envelope(),prompt:'no token'}).length>0,'token must appear in prompt');
 for(const [option,expected] of [
   [{badMode:true},'PAUSED_NO_RETRY'],
   [{badPrompt:true},'PAUSED_NO_RETRY'],
   [{throwAt:'newChat'},'PAUSED_NO_RETRY'],
   [{throwAt:'write'},'PAUSED_NO_RETRY'],
   [{throwAt:'submit'},'AMBIGUOUS_NO_RETRY'],
   [{badConfirm:true},'AMBIGUOUS_NO_RETRY']]){
  const dr=Driver(option),e=envelope(),unit=new OneShotDispatcher({root,driver:dr});
  const outcome=await unit.dispatch(e);
  ok(outcome.code===expected,'fail closed '+JSON.stringify(option));
  const saved=read(outcome.journal);
  ok(saved.state===expected,'journal fail closed');
  if(expected==='AMBIGUOUS_NO_RETRY'){
   ok(saved.send_attempted===true&&saved.independent_receipt===false&&saved.delivery_outcome==='UNKNOWN',
    'ambiguous submit keeps send_attempted true and delivery UNKNOWN');
  }else{
   ok(saved.send_attempted===false&&saved.independent_receipt===false&&saved.delivery_outcome==='NOT_SENT',
    'pre-submit pause records proven not-sent metadata');
  }
  if(option.badPrompt){
   ok(saved.draft_written===true&&saved.composer_matches_machine_draft===false&&
     saved.draft_cleanup==='NOT_EXACT_DRAFT_PRESERVED'&&saved.user_draft_protected===true&&
     !JSON.stringify(saved).includes(e.prompt),'prompt mismatch protects draft without storing raw text');
  }
  const attempts=dr.actions.filter(x=>x==='newChat').length;
  ok((await unit.dispatch(e)).code==='TOKEN_ALREADY_ATTEMPTED_NO_RETRY','no second UI mutation');
  ok(dr.actions.filter(x=>x==='newChat').length===attempts,'no duplicate session');
 }
 const changedDriver=Driver(),origRead=changedDriver.readPrompt;
 let readCount=0;changedDriver.readPrompt=async()=>{readCount++;return readCount===1?origRead():'USER_EDITED_DRAFT'};
 const changedEnv=envelope();
 const changedRes=await new OneShotDispatcher({root,driver:changedDriver}).dispatch(changedEnv);
 const changedJournal=read(changedRes.journal);
 ok(changedRes.code==='PAUSED_NO_RETRY'&&changedJournal.failure_code==='PRE_SUBMIT_EDITOR_CHANGED'&&
   changedJournal.send_attempted===false&&changedJournal.composer_matches_machine_draft===false&&
   changedJournal.draft_cleanup==='NOT_EXACT_DRAFT_PRESERVED'&&changedJournal.user_draft_protected===true,
   'pre-submit editor change protects user draft and marks not sent');
 // Competing independent TASK_TOKENs must never share the same Cursor Composer.
 let release,started;
 const entered=new Promise(r=>{started=r});
 const held=new Promise(r=>{release=r});
 const slow=Driver(),baseNew=slow.newChat;
 slow.newChat=async(...a)=>{started();await held;return baseNew(...a)};
 const firstRace=envelope(),secondRace=envelope();
 const inflight=new OneShotDispatcher({root,driver:slow}).dispatch(firstRace);
 await entered;
 const competing=Driver();
 const denied=await new OneShotDispatcher({root,driver:competing}).dispatch(secondRace);
 ok(denied.code==='CURSOR_DISPATCH_LOCKED','serialize different tokens');
 ok(!competing.actions.includes('newChat'),'no competing Cursor UI mutation');
 release();
 const finished=await inflight;
 ok(finished.code==='CONFIRMED','owner of lock can finish');
 // The shared legacy file remains on disk; a new lease proves the prior one released.
 const {acquireSharedCursorLock}=require('../../src/core/cursor-shared-lock.js');
 const reacquired=await acquireSharedCursorLock(root,'SIMULATED_NOFOCUS_NEW_LEASE');
 ok(reacquired.acquired===true,'successful finish releases shared Windows file lock');
 await reacquired.release();
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,no_actual_cursor_mutation:true,
  contract_validated:true,exactly_once_submit_intent:true,ambiguous_no_retry:true,
  workspace_unique_guard:true,mode_verification:true,visible_token_confirmation:true}));
 fs.rmSync(root,{recursive:true,force:true});
})().catch(e=>{console.error(e.stack);process.exitCode=1});
