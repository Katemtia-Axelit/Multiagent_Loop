'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto');
const {stoppedAgyDirectAgentEvidence:prove}=require('../../src/dispatch/controller-dispatch-task');

test('stopped AGY direct Agent preserves exact partial files and unknown outcome',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-stopped-direct-'));
 try{
  const root=path.join(dir,'data'),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  const head=git('rev-parse','HEAD'),token='DOT_TEST_AGY_DIRECT_20261227',id='DOT-TEST-AGY-DIRECT',
   conv='3282aa2c-df3a-48bd-93e5-96d6e73f1fdf',model='gemini-4-hydrogen-high';
  const hash=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const put=(parts,value,raw=false)=>{const f=path.join(root,...parts);fs.mkdirSync(path.dirname(f),{recursive:true});
   fs.writeFileSync(f,raw?value:JSON.stringify(value));return f};
  const m={task_id:id,task_token:token},e={...m,executor:'agy-cli',mode:'Agent',mutation:'ALLOW',workspace,
   model_profile:{model:'Gemini Hydrogen',reasoning:'High',fast:false,context:'default'},write_scope:['partial.txt']};
  const lease={state:'UNKNOWN',no_retry:true,task_id:id,task_token:token,workspace_path:workspace,
   worker_id:'test-worker',workspace_id:'test-workspace',project_id:'test-project',controller_id:'test-controller',identity_sha256:'TEST-POOL-IDENTITY'};
  const env=put(['envelopes',token+'.json'],e);put(['tasks',token+'.json'],e);const envSha=hash(fs.readFileSync(env));
  const scope=hash(JSON.stringify(e.write_scope));
  put(['state',token+'.json'],{task_token:token,state:'NEEDS_CONTROLLER_DECISION'});
  put(['state','dispatch-auto',token+'.json'],{...m,executor:'agy-cli',requested_mode:'Agent',status:'SEND_INTENT_NO_AUTO_RETRY',
   envelope_sha256:envSha,allowed_write_scope_sha256:scope,worker_id:lease.worker_id,workspace_id:lease.workspace_id,
   project_id:lease.project_id,controller_id:lease.controller_id});
  put(['state','dispatch-auto-runtime',token+'.json'],{...m,status:'DECISION_REQUIRED',runner_exit_code:2,
   runner_exited_at:'2026-12-27T00:00:00Z',no_retry:true,envelope_sha256:envSha});
  const events=[{type:'init',model,conversation_id:conv},{type:'result',status:'SUCCESS',is_error:false,conversation_id:conv}]
   .map(JSON.stringify).join('\n')+'\n';
  const eventsFile=put(['state','agy-cli',token+'.agent.events.jsonl'],events,true);
  fs.writeFileSync(path.join(workspace,'partial.txt'),'retained');
  const journal={...m,executor:'agy-cli',mode:'Agent',phase:'agent',status:'FAILED_UNKNOWN_NO_RETRY',no_retry:true,
   submission_state:'UNKNOWN',error_code:'AGY_EXIT_0',exit_code:0,failure_category:'UNKNOWN_OUTCOME',
   sanitized_error:'AGY_VISIBLE_STREAM_AMBIGUOUS Visible response stream could not be bound uniquely to the terminal result',
   model_verified:true,requested_model:model,observed_model:model,conversation_id:conv,
   local_invocation_id:'agy_inv_d3820789-dd8e-4702-9eb7-0e74a481bf74',events_file:eventsFile,events_sha256:hash(events),
   worker_id:lease.worker_id,pool_identity_sha256:lease.identity_sha256,workspace,
   completed_at:'2026-12-27T00:00:00Z',baseline_sha256:hash(JSON.stringify({head,dirty:[]})),
   approved_write_scope_sha256:scope,baseline:{head,dirty:[]},scope_diff_verdict:{status:'WITHIN_FROZEN_SCOPE',
    base_head:head,changed_paths:['partial.txt']}};
  put(['state','agy-cli',token+'.agent.json'],journal);
  assert.equal(prove(root,m,e,lease)?.kind,'STOPPED_AGY_DIRECT_AGENT_PARTIAL_UNKNOWN_NO_RETRY');
  assert.equal(prove(root,m,e,{...lease,task_id:'OTHER'}),null);
  fs.writeFileSync(path.join(workspace,'unexpected.txt'),'outside');assert.equal(prove(root,m,e,lease),null);
  fs.unlinkSync(path.join(workspace,'unexpected.txt'));fs.unlinkSync(path.join(workspace,'partial.txt'));
  journal.scope_diff_verdict.changed_paths=[];
  const failedEvents=[{type:'init',model,conversation_id:conv},
   {type:'step_update',step_type:'tool',tool_name:'read_file',state:'ERROR',conversation_id:conv},
   {type:'result',status:'SUCCESS',is_error:false,response_chars:0,conversation_id:conv}].map(JSON.stringify).join('\n')+'\n';
  fs.writeFileSync(eventsFile,failedEvents);journal.events_sha256=hash(failedEvents);
  journal.sanitized_error='headless permission denied | '+journal.sanitized_error;
  journal.stream_anomaly={outcome_flags:{tool_error:true},reason_codes:['AGY_VISIBLE_STREAM_AMBIGUOUS']};
  const save=()=>put(['state','agy-cli',token+'.agent.json'],journal);save();
  assert.equal(prove(root,m,e,lease)?.kind,'STOPPED_AGY_DIRECT_AGENT_CLEAN_UNKNOWN_NO_RETRY');
  const prior=path.join(workspace,'prior.txt');fs.writeFileSync(prior,'pre-existing user work');
  const scopeStore=require('../../src/transport/derived-build-scope-store');
  journal.baseline=scopeStore.baseline(workspace);journal.baseline_sha256=hash(JSON.stringify(journal.baseline));save();
  const unchanged=prove(root,m,e,lease);
  assert.equal(unchanged?.kind,'STOPPED_AGY_DIRECT_AGENT_UNCHANGED_BASELINE_UNKNOWN_NO_RETRY');
  const {preserveArtifacts}=require('../../src/core/stopped-writer-evidence');
  preserveArtifacts(root,token,workspace,unchanged.preexisting_snapshot,scopeStore);
  const priorSha=unchanged.preexisting_snapshot.artifacts[0].sha256;
  const blob=path.join(root,'state','worker-pool','stopped-writer-artifacts',token,priorSha+'.blob');
  assert.equal(hash(fs.readFileSync(blob)),priorSha);
  fs.writeFileSync(prior,'changed after start');assert.equal(prove(root,m,e,lease),null);
  assert.throws(()=>preserveArtifacts(root,token,workspace,unchanged.preexisting_snapshot,scopeStore));
  assert.equal(hash(fs.readFileSync(blob)),priorSha);
  fs.writeFileSync(prior,'pre-existing user work');
  journal.scope_diff_verdict.changed_paths=['prior.txt'];save();assert.equal(prove(root,m,e,lease),null);
  journal.scope_diff_verdict.changed_paths=[];fs.unlinkSync(prior);
  journal.baseline={head,dirty:[]};journal.baseline_sha256=hash(JSON.stringify(journal.baseline));save();
  assert.equal(prove(root,m,e,{...lease,identity_sha256:'OTHER'}),null);
  journal.baseline.head='wrong';save();assert.equal(prove(root,m,e,lease),null);
  journal.baseline.head=head; journal.stream_anomaly.outcome_flags.tool_error=false;save();
  assert.equal(prove(root,m,e,lease),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
