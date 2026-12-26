'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {activeBindingPath,forceArchivePath,readActiveBinding,writeActiveBinding}=require('../../src/core/cursor-wake-binding-store.js');
const {CODE_ROOT}=require('../../src/core/paths.js');
const {workspacePath}=require('../../src/core/workspace-registry.js');
const {forceArchiveStoppedUnknownBinding,inspectBindingScope,previousBindingSettled,
 preparePlanWakeBinding}=require('../../src/dispatch/controller-dispatch-task.js');
const {consume}=require('../../src/watchers/cursor-hook-wake-consumer.js');

const token='DOT_INFRA_38_RUNTIME_FOLLOWUP_20261220_02';
const taskId='DOT-INFRA-38-RUNTIME-FOLLOWUP-20261220-02';
const workspace=workspacePath('multiagent-loop');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'operator-force-archive-'));
let checks=0;
const check=(condition,message)=>{assert.ok(condition,message);checks++};
const put=(relative,value)=>{
 const file=path.join(root,relative);fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n','utf8');return file;
};
const m={task_id:taskId,task_token:token};
const e={task_id:taskId,task_token:token,workspace};
const binding={schema_version:1,state:'ARMED',no_retry:true,task_id:taskId,task_token:token,
 plan_token:'PLAN_INFRA_38_RUNTIME_FOLLOWUP_20261220_02',phase:'PlanReady',expected_workspace:workspace,
 expected_model:'claude-opus-5-5-xhigh-fast',plan_expected_model:'claude-opus-5-5-xhigh-fast',
 build_expected_model:'gemini-4-neon-high',codex_thread_id:'e9f00000-0000-4000-8000-000000000001',
 codex_thread_title:'Infrastructure test thread',plans_directory:path.join(root,'plans'),conversation_id:null,
 generation_id:null,task_started_utc:'2026-12-20T00:00:00.000Z'};
try{
 writeActiveBinding(root,binding);
 put(path.join('tasks',token+'.json'),{schema_version:1,task_id:taskId,task_token:token,workspace,mode:'Plan'});
 put(path.join('state',token+'.json'),{schema_version:1,task_id:taskId,task_token:token,state:'DISPATCHED'});
 put(path.join('state','dispatch-auto',token+'.json'),{task_id:taskId,task_token:token,status:'SEND_INTENT_NO_AUTO_RETRY'});
 put(path.join('state','dispatch-auto-runtime',token+'.json'),{task_id:taskId,task_token:token,
  status:'RECEIPT_CONFIRMED',runner_exit_code:0,runner_exited_at:'2026-12-20T00:02:00.000Z'});
 put(path.join('dispatches',token+'.json'),{task_id:taskId,task_token:token,status:'SUBMITTED',workspace});
 put(path.join('logs','dispatch-workers',token+'.log'),'synthetic redacted worker log\n');
 const occupancy={matching_task_process_count:0,shared_ui_lease_available:true,sampled_at:'2026-12-21T08:00:00.000Z'};
 const archived=forceArchiveStoppedUnknownBinding(m,e,{root,workspaceId:'multiagent-loop',
  confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',occupancyProbe:()=>occupancy,
  now:()=>new Date('2026-12-21T08:01:00.000Z')});
 check(archived.stage==='OPERATOR_FORCE_ARCHIVED_UNKNOWN_NO_RETRY','archives exact stopped task once');
 check(archived.delivery_outcome==='UNKNOWN'&&archived.no_retry===true,'keeps delivery unknown and no-retry');
 const tombstone=readActiveBinding(root);
 check(tombstone.task_token===token&&tombstone.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  'releases active dispatch slot with an inactive task tombstone');
 check(previousBindingSettled(root,tombstone,token)==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  'formal prior-task gate recognizes only the exact explicit archive token');
 const scope=inspectBindingScope(workspace,{root});
 check(scope.stage==='ARCHIVED_PRIOR_BINDING_AWAITING_TASK_CONTEXT'&&scope.active_binding===false&&
  scope.prior_disposition==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&scope.can_replace===false,
  'read-only Runner scope distinguishes the archived task from an active binding without authorizing a new task');
 assert.throws(()=>previousBindingSettled(root,tombstone,undefined),/PRIOR_OPERATOR_ARCHIVE_REQUIRES_EXPLICIT_TOKEN/);
 checks++;
 const second=forceArchiveStoppedUnknownBinding(m,e,{root,workspaceId:'multiagent-loop',
  confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',occupancyProbe:()=>occupancy});
 check(second.stage==='OPERATOR_BINDING_ALREADY_ARCHIVED','exact repeat is idempotent');
 check(JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8')).state==='DISPATCHED',
  'task lifecycle outcome is not rewritten');
 check(JSON.parse(fs.readFileSync(path.join(root,'dispatches',token+'.json'),'utf8')).status==='SUBMITTED',
  'original dispatch receipt is retained');
 const archive=JSON.parse(fs.readFileSync(forceArchivePath(root,token),'utf8'));
 check(archive.delivery_outcome==='UNKNOWN'&&archive.no_retry===true&&archive.source_snapshot.sources.worker_log.present,
  'archive preserves bounded source hashes and log provenance without copying task text');
 writeActiveBinding(root,binding);
 assert.throws(()=>forceArchiveStoppedUnknownBinding(m,e,{root,workspaceId:'multiagent-loop',
  confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',
  occupancyProbe:()=>({...occupancy,matching_task_process_count:1})}),/OPERATOR_ARCHIVE_TASK_PROCESS_ACTIVE/);
 check(readActiveBinding(root).state==='ARMED','partial archive recovery remains blocked by a live exact-task process');
 const recovered=forceArchiveStoppedUnknownBinding(m,e,{root,workspaceId:'multiagent-loop',
  confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',occupancyProbe:()=>occupancy});
 check(recovered.stage==='OPERATOR_FORCE_ARCHIVED_UNKNOWN_NO_RETRY'&&readActiveBinding(root).state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  'partial archive recovery rechecks occupancy and then completes the exact tombstone');
 const event={hook_event_name:'afterAgentResponse',conversation_id:'e9f00000-0000-4000-8000-000000000004',
  generation_id:'e9f00000-0000-4000-8000-000000000006',model:'claude-opus-5-5-xhigh-fast',
  workspace_roots:[workspace],text:'synthetic late event'};
 const late=consume(event,{dataRoot:root,validateOnly:true});
 check(late.status==='NO_ACTIVE_WAKE_BINDING','late Hook event cannot wake from archived binding');
 const next={task_id:'DOT-INFRA-32-NEXT-TASK-20261221-01',task_token:'DOT_INFRA_32_NEXT_TASK_20261221_01',
  plan_token:'PLAN_INFRA_32_NEXT_TASK_20261221_01',mode:'Plan',
  plan_model_profile:{model:'Claude Opus 5.5',context:'1M',reasoning:'Extra High',fast:true},
  build_model_profile:{model:'Gemini 4 Neon',context:'default',reasoning:'High',fast:false}};
 const nextEnvelope={mode:'Plan',workspace};
 const nextOptions={root,workspace,codeRoot:CODE_ROOT};
 assert.throws(()=>preparePlanWakeBinding({...next,resolves_prior_task_token:'WRONG_TOKEN'},nextEnvelope,nextOptions),
  /PRIOR_OPERATOR_ARCHIVE_REQUIRES_EXPLICIT_TOKEN/);
 check(readActiveBinding(root).state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',
  'wrong explicit resolution token cannot replace the archived binding');
 const prepared=preparePlanWakeBinding({...next,resolves_prior_task_token:token},nextEnvelope,nextOptions);
 check(prepared.previous_task_disposition==='PRIOR_TASK_OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&
  readActiveBinding(root).task_token===next.task_token&&readActiveBinding(root).state==='ARMED',
  'formal Plan binding entry accepts a new task only with the exact archived token');
 const afterReplacement=consume({...event,text:`TASK_ID: ${taskId}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${binding.plan_token}`},
  {dataRoot:root,validateOnly:true});
 check(afterReplacement.status!=='WAKE_CONFIRMED','late old-task event cannot claim the new task after explicit replacement');
 check(!fs.existsSync(path.join(root,'state','cursor-wake-event-claims')),
  'late event creates no claim or wake side effect');
 const badRoot=fs.mkdtempSync(path.join(os.tmpdir(),'operator-force-archive-busy-'));
 try{
  writeActiveBinding(badRoot,binding);
  for(const [relative,value] of [
   [path.join('tasks',token+'.json'),{task_id:taskId,task_token:token,workspace}],
   [path.join('state',token+'.json'),{task_id:taskId,task_token:token,state:'DISPATCHED'}],
   [path.join('state','dispatch-auto',token+'.json'),{task_id:taskId,task_token:token,status:'SEND_INTENT_NO_AUTO_RETRY'}],
   [path.join('state','dispatch-auto-runtime',token+'.json'),{task_id:taskId,task_token:token,status:'RECEIPT_CONFIRMED',runner_exit_code:0,runner_exited_at:'2026-12-20T00:02:00.000Z'}],
   [path.join('dispatches',token+'.json'),{task_id:taskId,task_token:token,status:'SUBMITTED',workspace}]
  ]){const file=path.join(badRoot,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));}
  const stateFile=path.join(badRoot,'state',token+'.json');
  const originalState=fs.readFileSync(stateFile);
  fs.writeFileSync(stateFile,JSON.stringify({task_id:taskId,task_token:token,state:'CONTROLLER_READY'}));
  assert.throws(()=>forceArchiveStoppedUnknownBinding(m,e,{root:badRoot,workspaceId:'multiagent-loop',
   confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',occupancyProbe:()=>occupancy}),
   /OPERATOR_ARCHIVE_REVIEWED_PLAN_NOT_PROVEN/);
  check(!fs.existsSync(forceArchivePath(badRoot,token)),'unproven Plan cannot be archived');
  fs.writeFileSync(stateFile,originalState);
  fs.writeFileSync(activeBindingPath(badRoot)+'.lock','held\n');
  assert.throws(()=>forceArchiveStoppedUnknownBinding(m,e,{root:badRoot,workspaceId:'multiagent-loop',
   confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY',occupancyProbe:()=>occupancy}),/WAKE_BINDING_UPDATE_IN_PROGRESS_NO_SEND/);
  check(fs.existsSync(activeBindingPath(badRoot)+'.lock'),'busy binding lock is retained');
  check(!fs.existsSync(forceArchivePath(badRoot,token)),'busy lock prevents archive and release');
 }finally{fs.rmSync(badRoot,{recursive:true,force:true})}
 console.log(JSON.stringify({ok:true,checks,synthetic_only:true,old_outcome:'UNKNOWN',no_retry:true,
  archive_once:true,late_event_no_wake:true,task_state_preserved:true,lock_busy_fail_closed:true}));
}finally{fs.rmSync(root,{recursive:true,force:true})}
