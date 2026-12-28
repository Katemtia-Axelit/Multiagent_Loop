'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process'),crypto=require('node:crypto');
const {stoppedAgyPlanEvidence}=require('../../src/dispatch/controller-dispatch-task.js');

test('only an exact stopped invalid AGY Plan can be archived as unknown',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'agy-stopped-archive-'));
 try{
  const workspace=path.join(temp,'workspace'),root=path.join(temp,'data');fs.mkdirSync(workspace);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','baseline');
  const head=git('rev-parse','HEAD'),token='DOT_TEST_AGY_ARCHIVE_20261227',id='DOT-TEST-AGY-ARCHIVE',
   conv='0f986b84-323e-47bf-8980-c2d4f94328a8';
  const put=(file,value,raw=false)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,raw?value:JSON.stringify(value));};
  const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
  const envelope=path.join(root,'envelopes',token+'.json');put(envelope,{});const envelopeHash=hash(envelope);
  const dir=path.join(root,'state','agy-cli'),events=path.join(dir,token+'.plan.events.jsonl');
  put(events,[{type:'init',conversation_id:conv,model:'gemini-helium-high'},
   {type:'result',conversation_id:conv,status:'SUCCESS',is_error:false,response_chars:0}].map(x=>JSON.stringify(x)).join('\n')+'\n',true);
  put(path.join(dir,token+'.plan.json'),{executor:'agy-cli',task_id:id,task_token:token,workspace,
   status:'FAILED_UNKNOWN_NO_RETRY',no_retry:true,submission_state:'UNKNOWN',error_code:'AGY_RESPONSE_TOKEN_MISMATCH',
   exit_code:0,model_verified:true,requested_model:'gemini-helium-high',observed_model:'gemini-helium-high',
   conversation_id:conv,events_file:events,events_sha256:hash(events),baseline_head:head});
  const m={task_id:id,task_token:token},e={executor:'agy-cli',mode:'Plan',workspace,
   model_profile:{model:'Gemini Helium',fast:false,reasoning:'High',context:'default'}},
   binding={executor:'agy-cli',phase:'PlanReady',state:'ARMED',no_retry:true},
   state={task_token:token,state:'NEEDS_CONTROLLER_DECISION'},
   runtime={task_token:token,task_id:id,state:'NEEDS_CONTROLLER_DECISION',runner_exit_code:2,
    runner_exited_at:'2026-12-27T00:00:00Z',no_retry:true,envelope_sha256:envelopeHash},
   intent={task_token:token,task_id:id,status:'SEND_INTENT_NO_AUTO_RETRY',envelope_sha256:envelopeHash};
  const proof=(r=runtime,rec=null)=>stoppedAgyPlanEvidence(root,m,e,binding,state,r,rec,intent);
  assert.equal(proof()?.kind,'STOPPED_AGY_PLAN_EMPTY_TERMINAL_UNKNOWN');
  assert.equal(proof({...runtime,runner_exit_code:0}),null);
  assert.equal(proof(runtime,{status:'SUBMITTED'}),null);
  const journal=path.join(dir,token+'.plan.json');
  const original=JSON.parse(fs.readFileSync(journal,'utf8'));
  const quota='5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset.';
  const failedResult={type:'result',conversation_id:conv,status:'ERROR',is_error:true,
   response_chars:quota.length,visible_response_sanitized:quota,visible_response_truncated:false,
   response_sha256:crypto.createHash('sha256').update(quota).digest('hex').toUpperCase(),error_message:quota};
  const failedJournal={...original,plan_token:'DOT_TEST_AGY_PLAN_20261227',exit_code:3,
   failure_category:'QUOTA_EXHAUSTED',error_code:'AGY_QUOTA_EXHAUSTED',step_count:17};
  const putFailure=(result=failedResult,journalFields={})=>{
   put(events,[{type:'init',conversation_id:conv,model:'gemini-helium-high'},result]
    .map(x=>JSON.stringify(x)).join('\n')+'\n',true);
   put(journal,{...failedJournal,...journalFields,events_sha256:hash(events)});
   return proof();
  };
  assert.equal(putFailure()?.kind,'STOPPED_AGY_PLAN_INVALID_TERMINAL_UNKNOWN');
  assert.equal(putFailure(failedResult,{error_code:'AGY_NETWORK_ERROR'}),null);
  assert.equal(putFailure({...failedResult,conversation_id:'other'}),null);
  assert.equal(putFailure({...failedResult,error_message:'unclassified failure'}),null);
  assert.equal(putFailure(failedResult,{model_verified:false}),null);
  assert.equal(putFailure(failedResult,{exit_code:0}),null);
  assert.equal(putFailure(failedResult,{no_retry:false}),null);
  put(path.join(root,'state','agy-build-invocations',token+'.json'),{});
  assert.equal(putFailure(),null);
  fs.unlinkSync(path.join(root,'state','agy-build-invocations',token+'.json'));
  const withResponse=(visible,extra={})=>{
   const result={type:'result',conversation_id:conv,status:'SUCCESS',is_error:false,
    response_chars:visible.length,visible_response_sanitized:visible,visible_response_truncated:false,
    response_sha256:crypto.createHash('sha256').update(visible).digest('hex').toUpperCase(),...extra};
   put(events,[{type:'init',conversation_id:conv,model:'gemini-helium-high'},result]
    .map(x=>JSON.stringify(x)).join('\n')+'\n',true);
   put(journal,{...original,plan_token:'DOT_TEST_AGY_PLAN_20261227',events_sha256:hash(events)});
   return proof();
  };
  assert.equal(withResponse('Unable to list files.')?.kind,'STOPPED_AGY_PLAN_INVALID_TERMINAL_UNKNOWN');
  assert.equal(withResponse('Plan\nPLAN_TOKEN: DOT_TEST_AGY_PLAN_20261227'),null);
  assert.equal(withResponse('Incomplete',{visible_response_truncated:true}),null);
  assert.equal(withResponse('Changed',{response_sha256:'BAD'}),null);
  assert.equal(withResponse('Bounded prefix',{visible_response_truncated:true,response_chars:20000,
   response_sha256:'A'.repeat(64)})?.kind,'STOPPED_AGY_PLAN_INVALID_TERMINAL_UNKNOWN');
  assert.equal(withResponse('Bounded prefix',{visible_response_truncated:true,response_chars:20000,
   response_sha256:'BAD'}),null);
  // Real CLI shape: exit zero and SUCCESS result despite a denied headless command.
  const planToken='DOT_TEST_AGY_PLAN_20261227';
  m.plan_token=planToken;
  const permissionEvents=[{type:'init',conversation_id:conv,model:'gemini-helium-high'},
   {type:'step_update',conversation_id:conv,step_index:10,step_type:'tool',tool_name:'run_command',state:'ERROR',is_error:true},
   {type:'result',conversation_id:conv,status:'SUCCESS',is_error:false,response_chars:0}];
  const permissionJournal={...original,plan_token:planToken,error_code:'AGY_EXIT_0',failure_category:'UNKNOWN_OUTCOME',
   sanitized_error:'agy: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.'};
  const permissionProof=(ev=permissionEvents,j=permissionJournal)=>{
   put(events,ev.map(x=>JSON.stringify(x)).join('\n')+'\n',true);
   put(journal,{...j,events_sha256:hash(events)});
   return proof();
  };
  assert.equal(permissionProof()?.kind,'STOPPED_AGY_PLAN_PERMISSION_DENIED_UNKNOWN');
  assert.equal(permissionProof(permissionEvents,{...permissionJournal,sanitized_error:'unclassified'}),null);
  assert.equal(permissionProof(permissionEvents,{...permissionJournal,plan_token:'OTHER_TOKEN'}),null);
  assert.equal(permissionProof(permissionEvents.map(x=>x.type==='step_update'?{...x,is_error:false}:x)),null);
  assert.equal(permissionProof([...permissionEvents,{type:'visible_stream_projection'}]),null);
  assert.equal(permissionProof(permissionEvents.map(x=>x.type==='result'?{...x,response_chars:12}:x)),null);
  assert.equal(permissionProof(permissionEvents,{...permissionJournal,no_retry:false}),null);
  // A bounded public projection can be archived as partial evidence only.
  const ambiguousResult={type:'result',conversation_id:conv,status:'SUCCESS',is_error:false,
   response_chars:20000,visible_response_sanitized:'Public plan prefix',visible_response_truncated:true,
   response_sha256:'A'.repeat(64)};
  const ambiguousJournal={...original,plan_token:planToken,error_code:'AGY_EXIT_0',
   failure_category:'UNKNOWN_OUTCOME',visible_response_truncated:true};
  const ambiguousProof=(result=ambiguousResult,j=ambiguousJournal)=>{
   put(events,[{type:'init',conversation_id:conv,model:'gemini-helium-high'},result]
    .map(x=>JSON.stringify(x)).join('\n')+'\n',true);
   put(journal,{...j,events_sha256:hash(events)});return proof();
  };
  assert.equal(ambiguousProof()?.kind,'STOPPED_AGY_PLAN_AMBIGUOUS_VISIBLE_UNKNOWN');
  assert.equal(ambiguousProof({...ambiguousResult,response_sha256:'BAD'}),null);
  assert.equal(ambiguousProof(ambiguousResult,{...ambiguousJournal,plan_token:'OTHER'}),null);
  assert.equal(ambiguousProof({...ambiguousResult,conversation_id:'other'}),null);
  // A verified public footer is not a committed Plan when stream binding failed.
  const visible='Public plan\nPLAN_TOKEN: '+planToken;
  const complete={...ambiguousResult,response_chars:visible.length,visible_response_sanitized:visible,
   visible_response_truncated:false,response_sha256:crypto.createHash('sha256').update(visible).digest('hex').toUpperCase()};
  const completeJournal={...ambiguousJournal,visible_response_truncated:false,
   sanitized_error:'AGY_VISIBLE_STREAM_AMBIGUOUS Visible response stream could not be bound uniquely to the terminal result'};
  assert.equal(ambiguousProof(complete,completeJournal)?.kind,'STOPPED_AGY_PLAN_AMBIGUOUS_VISIBLE_UNKNOWN');
  assert.equal(ambiguousProof({...complete,response_sha256:'BAD'},completeJournal),null);
  assert.equal(ambiguousProof(complete,{...completeJournal,sanitized_error:'unclassified'}),null);
  assert.equal(ambiguousProof(complete,{...completeJournal,plan_token:'OTHER'}),null);
  assert.equal(ambiguousProof({...complete,conversation_id:'other'},completeJournal),null);

  // An exact pre-init eligibility error has no observed model or conversation.
  const eligibility='Eligibility check failed: Get "https://www.googleapis.com/oauth2/v2/userinfo": EOF';
  const preinit={...original,plan_token:planToken,exit_code:1,error_code:'AGY_EXIT_1',
   failure_category:'UNKNOWN_OUTCOME',step_count:0,model_verified:false,observed_model:null,
   conversation_id:null,sanitized_error:'error: '+eligibility};
  const preinitResult={type:'result',status:'ERROR',is_error:true,response_chars:0,
   conversation_id:null,error_message:eligibility};
  const preinitProof=(result=preinitResult,j=preinit)=>{
   put(events,JSON.stringify(result)+'\n',true);put(journal,{...j,events_sha256:hash(events)});return proof();
  };
  assert.equal(preinitProof()?.kind,'STOPPED_AGY_PREINIT_ELIGIBILITY_FAILURE_UNKNOWN');
  assert.equal(preinitProof({...preinitResult,error_message:'unknown error'}),null);
  assert.equal(preinitProof({...preinitResult,response_chars:1}),null);
  assert.equal(preinitProof(preinitResult,{...preinit,step_count:1}),null);
  assert.equal(preinitProof(preinitResult,{...preinit,model_verified:true}),null);
  assert.ok(withResponse('No valid plan.'));
  put(path.join(root,'state','agy-plans',token+'.plan.md'),'existing plan',true);
  assert.equal(proof(),null);
  fs.unlinkSync(path.join(root,'state','agy-plans',token+'.plan.md'));
  put(path.join(workspace,'unexpected.txt'),'changed',true);assert.equal(proof(),null);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
