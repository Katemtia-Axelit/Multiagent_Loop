'use strict';
// Pure contract regression: no GUI, no filesystem mutations, no real submission.
//
// The replay guard must be checked against a record that belongs to THIS
// test, not against whatever the machine happens to have in its runtime data
// root. The historical token used to be proved only by a leftover record in
// the legacy ~/.cursor/controller-loop tree, which made the assertion pass on
// the author's machine and fail everywhere else.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const fixtureRoot=fs.mkdtempSync(path.join(os.tmpdir(),'primary-task-runner-fixture-'));
const historicalToken='LT_M1_5A_ASSET_SEAM_CONTRACT_20261012_M';
fs.mkdirSync(path.join(fixtureRoot,'dispatches'),{recursive:true});
fs.writeFileSync(path.join(fixtureRoot,'dispatches',historicalToken+'.json'),
  JSON.stringify({task_token:historicalToken,task_id:'LT-M1-5A-ASSET-SEAM-CONTRACT',batch_id:'LEARNING_TOOL_M1_CORE_LOOP_20261011'})+'\n','utf8');
// DATA_ROOT is read when the module loads, so the override must be set first.
process.env.CONTROLLER_LOOP_ROOT=fixtureRoot;

const R=require('../../src/driver/cursor-primary-task-runner.js');
const {workspaceDirectoryReady}=require('./helpers/environment-capability.js');
// The task contract is bound to a real machine workspace, and validateTask
// verifies that the directory exists. A CI runner does not have it, so the
// contract checks must report an EXPLICIT SKIP there rather than fail.
const workspaceCapability=workspaceDirectoryReady(R.WORKSPACE);
if(!workspaceCapability.ready){
 console.log(JSON.stringify({ok:false,skipped:true,reason:workspaceCapability.reason,
  synthetic_only:true,no_real_cursor:true,no_file_writes:true}));
 fs.rmSync(fixtureRoot,{recursive:true,force:true});
 process.exit(0);
}
const t='LT_SYNTHETIC_RUNNER_CONTRACT_20261012_Z';
const taskId='LT-SYNTHETIC-RUNNER-CONTRACT';
const sample={
 schema_version:1,contract_version:3,task_id:taskId,task_token:t,
 workspace:R.WORKSPACE,mode:'Agent',chat:'NEW',mutation:'ALLOW',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
 batch_id:'LEARNING_TOOL_M1_CORE_LOOP_20261011',
 purpose:'Synthetic validation for fixed primary Cursor task runner',
 deliverables:['src/index.html'],write_scope:['src/index.html'],
 execution_budget:{max_tool_calls:35,max_debug_cycles:2},
 prompt:'TASK_TOKEN: '+t+'\nTASK_ID: '+taskId+'\n'+
  'Pure contract validation. No Cursor UI dispatch. '.repeat(10)+
  '\nTASK_TOKEN: '+t
};
let checks=0;
const ok=(condition,message)=>{assert.ok(condition,message);checks++};
const reject=(overrides,message)=>{
 const e={...sample,...overrides,
  execution_budget:{...sample.execution_budget,...(overrides.execution_budget||{})}};
 ok(R.validateTask(e).length>0,message);
};
ok(R.validateTask(sample).length===0,'valid baseline v3');
for(const s of [
 '../src/index.html','C:/Users/win/private','.cursor/hooks/x.js',
 'config/config.json','data/task_publisher.db','src/notes/private.md',
 'src\\index.html','/etc/passwd','src//index.html'
]){
 assert.throws(()=>R.boundedFile(s));checks++;
}
reject({workspace:'C:/Windows'},'workspace mismatch');
reject({contract_version:2},'v3 mandatory');
reject({mode:'Ask'},'non-agent mode cannot mutate');
for(const mode of ['Ask','Plan','Debug']){
 const e={...sample,mode,mutation:'READ_ONLY',write_scope:[],deliverables:['Evidence-only Historical Handoff']};
 ok(R.validateTask(e).length===0,mode+' read-only accepted');
 reject({mode,mutation:'ALLOW'},mode+' write scope rejected');
}
reject({mode:'UNSUPPORTED'},'invalid native mode');
reject({chat:'CURRENT'},'new chat only');
reject({mutation:'READ_ONLY'},'readonly cannot write');
reject({write_scope:[]},'mutating must have write scope');
reject({write_scope:['src/index.html','src/index.html']},'no duplicate scope');
reject({deliverables:['not-allowed.txt']},'deliverables bounded');
reject({execution_budget:{max_tool_calls:201}},'finite tool budget');
reject({execution_budget:{max_debug_cycles:11}},'finite debug budget');
reject({prompt:sample.prompt+'\nextra prose'},'terminal exact task token');
reject({task_token:'BAD'},'safe token');
let batchRejected=false;try{R.gateBatch(sample)}catch{batchRejected=true}
ok(batchRejected,'unregistered token refused by Batch gate');
let priorRejected=false;
try{R.noReuse(historicalToken)}catch{priorRejected=true}
ok(priorRejected,'historical M token cannot replay');
const intentToken='LT_MATCHING_DISPATCH_INTENT_20261217_A';
const intentTaskId='LT-MATCHING-DISPATCH-INTENT';
const intentSha='A'.repeat(64);
const intentEnvelope={...sample,task_token:intentToken,task_id:intentTaskId};
const intentDir=path.join(fixtureRoot,'state','dispatch-auto');
const runtimeDir=path.join(fixtureRoot,'state','dispatch-auto-runtime');
fs.mkdirSync(intentDir,{recursive:true});fs.mkdirSync(runtimeDir,{recursive:true});
fs.writeFileSync(path.join(intentDir,intentToken+'.json'),JSON.stringify({
 task_token:intentToken,task_id:intentTaskId,envelope_sha256:intentSha,requested_mode:intentEnvelope.mode,
 requested_model_profile:null,status:'SEND_INTENT_NO_AUTO_RETRY'
}));
const matchingRuntime={task_token:intentToken,task_id:intentTaskId,envelope_sha256:intentSha,
 requested_mode:intentEnvelope.mode,status:'RUNNER_RUNNING',runner_pid:process.pid,no_retry:true};
fs.writeFileSync(path.join(runtimeDir,intentToken+'.json'),JSON.stringify(matchingRuntime));
R.noReuse(intentToken,intentEnvelope,{allowMatchingDispatchIntent:true,envelopeSha256:intentSha});
checks++;
fs.writeFileSync(path.join(runtimeDir,intentToken+'.json'),JSON.stringify({...matchingRuntime,runner_pid:process.pid+1}));
let unownedWorkerRejected=false;
try{R.noReuse(intentToken,intentEnvelope,{allowMatchingDispatchIntent:true,envelopeSha256:intentSha})}
catch(e){unownedWorkerRejected=e.message==='DISPATCH_WORKER_IDENTITY_NOT_OWNED'}
ok(unownedWorkerRejected,'matching intent is accepted only by its recorded active worker PID');
let mismatchedIntentRejected=false;
try{R.noReuse(intentToken,intentEnvelope,{allowMatchingDispatchIntent:true,envelopeSha256:'B'.repeat(64)})}
catch(e){mismatchedIntentRejected=e.message==='DISPATCH_INTENT_CONTRACT_MISMATCH'}
ok(mismatchedIntentRejected,'intent envelope mismatch remains fail closed');
ok(R.userQueryMatches(sample.prompt,sample.prompt),'raw exact prompt');
const flattened=sample.prompt.replace(/\s+/g,'');
ok(R.userQueryMatches('<timestamp>TEST</timestamp>\n<user_query>\n'+flattened+'\n</user_query>',sample.prompt),'Cursor flattened multiline prompt');
ok(!R.userQueryMatches('<user_query>'+flattened+'INJECTED</user_query>',sample.prompt),'reject extra appended content');
ok(!R.userQueryMatches('<user_query>'+flattened.replace('LT-SYNTHETIC-RUNNER-CONTRACT','FAKE-TASK')+'</user_query>',sample.prompt),'reject wrong task identifier');
ok(!R.userQueryMatches('<user_query>'+flattened.replace('validation','EXTRA')+'</user_query>',sample.prompt),'reject modified content');
const transcriptRoot=path.join(fixtureRoot,'transcripts');
const transcriptToken='LT_TRANSCRIPT_BINDING_20261221_A';
const transcriptTaskId='LT-TRANSCRIPT-BINDING';
const transcriptPrompt='TASK_TOKEN: '+transcriptToken+'\nTASK_ID: '+transcriptTaskId+'\n'+
 'Exact synthetic prompt for transcript binding validation.';
const writeTranscript=(conversationId)=>{
 const dir=path.join(transcriptRoot,conversationId);
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,conversationId+'.jsonl'),JSON.stringify({role:'user',message:{content:[
  {type:'text',text:transcriptPrompt}
 ]}})+'\n','utf8');
};
const conversationA='00000000-0000-4000-8000-000000000011';
writeTranscript(conversationA);
const uniqueTranscript=R.userTranscript(transcriptToken,transcriptTaskId,Date.now(),transcriptPrompt,transcriptRoot,R.WORKSPACE);
ok(uniqueTranscript?.conversation_id===conversationA,'unique exact transcript binds the submitted task');
writeTranscript('00000000-0000-4000-8000-000000000012');
assert.throws(()=>R.userTranscript(transcriptToken,transcriptTaskId,Date.now(),transcriptPrompt,transcriptRoot,R.WORKSPACE),
 /MULTIPLE_USER_TRANSCRIPTS/);checks++;
assert.throws(()=>R.userTranscript(transcriptToken,transcriptTaskId,Date.now(),transcriptPrompt,transcriptRoot,'D:\\Unregistered\\Workspace'),
 /TRANSCRIPT_WORKSPACE_NOT_REGISTERED/);checks++;
const unreadableRoot=path.join(fixtureRoot,'unreadable-transcripts');
fs.mkdirSync(unreadableRoot,{recursive:true});
const unreadableConversation='00000000-0000-4000-8000-000000000013';
fs.mkdirSync(path.join(unreadableRoot,unreadableConversation),{recursive:true});
fs.writeFileSync(path.join(unreadableRoot,unreadableConversation,unreadableConversation+'.jsonl'),'{bad json\n','utf8');
// Corrupt rows are ignored; they cannot become a conversation binding.
ok(R.userTranscript(transcriptToken,transcriptTaskId,Date.now(),transcriptPrompt,unreadableRoot,R.WORKSPACE)===null,
 'unreadable transcript content never creates a binding');
const confirmed={
 state:'CONFIRMED',confirmation:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
 task_token:t,task_id:taskId,requested_mode:'Agent',verified_mode:'Agent',
 evidence:{kind:'CURSOR_USER_TRANSCRIPT',conversation_id:'00000000-0000-4000-8000-000000000007'}
};
const receipt=R.buildReceipt(sample,confirmed,'SYNTHETIC_SHA','SYNTHETIC_JOURNAL');
ok(receipt.status==='SUBMITTED','receipt submitted');
ok(receipt.task_token===sample.task_token,'receipt token matches');
ok(receipt.requested_mode===sample.mode&&receipt.verified_mode===sample.mode,'consumer mode fields present');
ok(receipt.conversation_id===confirmed.evidence.conversation_id,'real conversation binding');
ok(receipt.allowed_write_scope[0]==='src/index.html','scope retained in receipt');
ok(receipt.no_retry===true,'receipt forbids replay');
for(const mode of ['Ask','Plan','Debug']){
 const e={...sample,mode,mutation:'READ_ONLY',write_scope:[],deliverables:['Evidence-only Historical Handoff']};
 const proof={...confirmed,requested_mode:mode,verified_mode:mode};
 const r=R.buildReceipt(e,proof,'SYNTHETIC_SHA','SYNTHETIC_JOURNAL');
 ok(r.requested_mode===mode&&r.verified_mode===mode,mode+' genuine mode receipt');
}
assert.throws(()=>R.buildReceipt(sample,{...confirmed,requested_mode:'Plan'},'',''),/RECEIPT_IDENTITY_OR_MODE_MISMATCH/);checks++;
assert.throws(()=>R.buildReceipt(sample,{...confirmed,verified_mode:'Ask'},'',''),/RECEIPT_IDENTITY_OR_MODE_MISMATCH/);checks++;
assert.throws(()=>R.buildReceipt(sample,{...confirmed,task_token:'DIFFERENT_TOKEN'},'',''),/RECEIPT_IDENTITY_OR_MODE_MISMATCH/);checks++;
assert.throws(()=>R.buildReceipt(sample,{...confirmed,state:'SUBMITTING'},'',''),/PROOF_MISSING/);checks++;
console.log(JSON.stringify({ok:true,checks,synthetic_only:true,no_real_cursor:true,no_file_writes:true}));
fs.rmSync(fixtureRoot,{recursive:true,force:true});
