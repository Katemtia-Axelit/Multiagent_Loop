'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto');
const {stoppedAgyDirectAgentEvidence:prove}=require('../../src/dispatch/controller-dispatch-task');

test('pre-init AGY direct eligibility failure remains unknown and requires independent writer proof',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-preinit-direct-'));
 try{
  const root=path.join(dir,'data'),workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);
  const git=(...args)=>cp.execFileSync('git',args,{cwd:workspace,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  const head=git('rev-parse','HEAD'),token='DOT_TEST_AGY_PREINIT_20270102',id='DOT-TEST-AGY-PREINIT';
  const hash=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
  const put=(parts,value,raw=false)=>{const f=path.join(root,...parts);fs.mkdirSync(path.dirname(f),{recursive:true});
   fs.writeFileSync(f,raw?value:JSON.stringify(value));return f};
  const m={task_id:id,task_token:token},e={...m,executor:'agy-cli',mode:'Agent',mutation:'ALLOW',workspace,
   model_profile:{model:'Gemini Helium',reasoning:'Medium',fast:false,context:'default'},write_scope:['a.txt']};
  const lease={state:'UNKNOWN',no_retry:true,task_id:id,task_token:token,workspace_path:workspace,
   worker_id:'test-worker',workspace_id:'test-workspace',project_id:'test-project',controller_id:'test-controller',
   identity_sha256:'TEST-POOL-IDENTITY'};
  const env=put(['envelopes',token+'.json'],e);put(['tasks',token+'.json'],e);
  const envSha=hash(fs.readFileSync(env)),scope=hash(JSON.stringify(e.write_scope));
  put(['state',token+'.json'],{task_token:token,state:'NEEDS_CONTROLLER_DECISION'});
  put(['state','dispatch-auto',token+'.json'],{...m,executor:'agy-cli',requested_mode:'Agent',
   status:'SEND_INTENT_NO_AUTO_RETRY',envelope_sha256:envSha,allowed_write_scope_sha256:scope,
   worker_id:lease.worker_id,workspace_id:lease.workspace_id,project_id:lease.project_id,controller_id:lease.controller_id});
  put(['state','dispatch-auto-runtime',token+'.json'],{...m,status:'DECISION_REQUIRED',runner_pid:1234,
   runner_exit_code:2,runner_exited_at:'2027-01-02T00:00:00Z',no_retry:true,envelope_sha256:envSha});
  const error='Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF';
  const flags={terminal_incomplete:true,conversation_mismatch:false,events_truncated:false,tool_error:false};
  const events=[{type:'result',status:'ERROR',is_error:true,response_chars:0,conversation_id:null,error_message:error},
   {type:'visible_diagnostic_summary',conversation_id:null,stream_anomaly:{outcome_flags:flags}}].map(JSON.stringify).join('\n')+'\n';
  const eventsFile=put(['state','agy-cli',token+'.agent.events.jsonl'],events,true);
  const baseline={head,dirty:[]},j={...m,schema_version:1,execution_kind:'DIRECT_AGENT',mutation:'ALLOW',
   completed_at:'2027-01-02T00:00:00Z',approved_write_scope:e.write_scope,executor:'agy-cli',phase:'agent',mode:'Agent',
   status:'FAILED_UNKNOWN_NO_RETRY',submission_state:'UNKNOWN',no_retry:true,error_code:'AGY_EXIT_1',
   exit_code:1,failure_category:'UNKNOWN_OUTCOME',step_count:0,model_verified:false,
   requested_model:'gemini-helium-medium',observed_model:null,conversation_id:null,
   worker_id:lease.worker_id,pool_identity_sha256:lease.identity_sha256,workspace,runner_pid:1234,
   local_invocation_id:'agy_inv_55f5b1e6-d5df-4319-b2ee-7959506f90ed',approved_write_scope_sha256:scope,
   events_file:eventsFile,events_sha256:hash(events),events_truncated:false,visible_response_truncated:false,
   events_dropped_count:0,sanitized_error:'error: '+error,baseline,baseline_head:head,
   baseline_sha256:hash(JSON.stringify(baseline)),stream_anomaly:{outcome_flags:flags},
   scope_diff_verdict:{status:'WITHIN_FROZEN_SCOPE',changed_paths:[],violations:[],intent_violations:[],base_head:head,current_head:head}};
  const save=()=>put(['state','agy-cli',token+'.agent.json'],j);save();
  const proof=prove(root,m,e,lease);
  assert.equal(proof?.kind,'STOPPED_AGY_DIRECT_AGENT_PREINIT_ELIGIBILITY_UNKNOWN_NO_RETRY');
  assert.equal(proof.delivery_outcome,'UNKNOWN');assert.equal(proof.no_retry,true);
  assert.deepEqual(proof.preexisting_snapshot,{head,dirty:[],artifacts:[]});
  assert.equal(prove(root,m,e,{...lease,identity_sha256:'OTHER'}),null);
  for(const [key,value] of [['runner_pid',999],['model_verified',true],['conversation_id','other'],
   ['events_sha256','BAD'],['baseline_sha256','BAD'],['events_dropped_count',1],['step_count',1]]){
   const old=j[key];j[key]=value;save();assert.equal(prove(root,m,e,lease),null,key);j[key]=old;
  }
  save();fs.writeFileSync(path.join(workspace,'unexpected.txt'),'changed');
  assert.equal(prove(root,m,e,lease),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
