'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const { stoppedAgyPlanEvidence } = require('../../src/dispatch/controller-dispatch-task.js');
const { recoverAgyPublicPlan } = require('../../src/core/agy-public-plan-recovery.js');
const sha = s => crypto.createHash('sha256').update(s).digest('hex').toUpperCase();

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-recovered-archive-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'runtime'), workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace);
  const git = (...args) => cp.execFileSync('git', args, { cwd: workspace, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  git('init', '-q'); git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','baseline');
  const head = git('rev-parse','HEAD'), token = 'TEST_RECOVERED_PLAN_ARCHIVE', id = 'TEST-RECOVERED-PLAN-ARCHIVE';
  const conv = '11111111-2222-4333-8444-555555555555', planToken = 'TEST_RECOVERED_PLAN_TOKEN';
  const m = { task_id:id, task_token:token, plan_token:planToken, executor:'agy-cli', mode:'Plan', workspace,
    prompt:'synthetic plan request', model_profile:{model:'Gemini Helium',reasoning:'High',context:'default',fast:false} };
  const e = { ...m }, binding = { executor:'agy-cli', state:'ARMED', phase:'PlanReady', no_retry:true,
    task_id:id, task_token:token, plan_token:planToken, expected_workspace:workspace };
  const put = (f, value, raw=false) => { fs.mkdirSync(path.dirname(f), {recursive:true}); fs.writeFileSync(f, raw ? value : JSON.stringify(value)); };
  const body = id+' '+token+'\n'+Array.from({length:50},(_,i)=>'visible-'+i+' ').join('')+'\nPLAN_TOKEN: '+planToken+'\n';
  const dir = path.join(root,'state','agy-cli'), journal = path.join(dir,token+'.plan.json');
  const eventsFile = path.join(dir,token+'.plan.events.jsonl');
  const events = [ {type:'init',conversation_id:conv,model:'gemini-helium-high'},
    {type:'result',conversation_id:conv,status:'SUCCESS',is_error:false,visible_response_truncated:true,
      visible_response_sanitized:body.slice(0,180),response_chars:body.length,response_sha256:sha(body)},
    {type:'visible_diagnostic_summary',conversation_id:conv,stream_anomaly:{reason_codes:['TRUNCATED_DISK_PROJECTION']},
      visible_excerpt:{tail:body.slice(80)}} ].map(x=>JSON.stringify(x)).join('\n')+'\n';
  put(eventsFile,events,true);
  const j = { task_id:id,task_token:token,plan_token:planToken,executor:'agy-cli',workspace,
    status:'FAILED_UNKNOWN_NO_RETRY',error_code:'AGY_RESPONSE_TOKEN_MISMATCH',submission_state:'UNKNOWN',no_retry:true,
    exit_code:0,model_verified:true,requested_model:'gemini-helium-high',observed_model:'gemini-helium-high',
    conversation_id:conv,local_invocation_id:'agy_inv_11111111-2222-4333-8444-555555555555',
    visible_response_truncated:true,events_truncated:false,events_file:eventsFile,events_sha256:sha(events),
    baseline_head:head,canonical_prompt_sha256:sha(m.prompt) };
  put(journal,j);
  const env = JSON.stringify(m), envelopeSha = sha(env);
  put(path.join(root,'envelopes',token+'.json'),env,true);
  put(path.join(root,'tasks',token+'.json'),env,true);
  const state={task_token:token,task_id:id,state:'NEEDS_CONTROLLER_DECISION'};
  const runtime={task_token:token,task_id:id,state:'NEEDS_CONTROLLER_DECISION',status:'DECISION_REQUIRED',
    runner_exit_code:2,runner_exited_at:'2026-12-27T00:00:00Z',no_retry:true,receipt_missing:true,envelope_sha256:envelopeSha,
    runner_received_task_token:token,runner_receive_result:'ACCEPTED'};
  const intent={task_token:token,task_id:id,executor:'agy-cli',requested_mode:'Plan',
    status:'SEND_INTENT_NO_AUTO_RETRY',envelope_sha256:envelopeSha};
  put(path.join(root,'state','dispatch-auto',token+'.json'),intent);
  put(path.join(root,'state','dispatch-auto-runtime',token+'.json'),runtime);
  const proof = (r=runtime,receipt=null,b=binding) => stoppedAgyPlanEvidence(root,m,e,b,state,r,receipt,intent);
  return {root,workspace,token,m,e,binding,head,body,journal,eventsFile,put,proof,runtime,
    recover:()=>recoverAgyPublicPlan(root,token,m,binding,()=>({head,dirty:[]}),sha(body)),
    plan:path.join(root,'state','agy-plans',token+'.plan.md'),
    recovery:path.join(root,'state','agy-plan-recoveries',token+'.json')};
}

test('exact recovered public Plan is archivable only as stopped UNKNOWN', t => {
  const f=fixture(t), original=fs.readFileSync(f.journal);
  const record=f.recover();
  const proof=f.proof();
  assert.ok(proof, 'a verified recovery artifact must not itself block safe UNKNOWN archival');
  assert.equal(proof.delivery_outcome,'UNKNOWN'); assert.equal(proof.no_retry,true);
  assert.equal(record.plan_sha256,sha(f.body)); assert.deepEqual(fs.readFileSync(f.journal),original);
  assert.equal(f.proof({...f.runtime,runner_exit_code:0}),null);
  assert.equal(f.proof({...f.runtime,runner_exited_at:null}),null);
  assert.equal(f.proof({...f.runtime,no_retry:false}),null);
  assert.equal(f.proof(f.runtime,{status:'SUBMITTED'}),null);
  assert.equal(f.proof(f.runtime,null,{...f.binding,task_token:'OTHER_TASK_TOKEN'}),null);
  for (const file of [f.plan,f.recovery,f.eventsFile,f.journal]) {
    const before=fs.readFileSync(file); fs.appendFileSync(file,' ');
    assert.equal(f.proof(),null, 'tampering must reject '+path.basename(file)); fs.writeFileSync(file,before);
  }
  const intent=path.join(f.root,'state','dispatch-auto',f.token+'.json');
  const savedIntent=fs.readFileSync(intent); fs.appendFileSync(intent,' ');
  const altered=JSON.parse(savedIntent); altered.task_id='OTHER-TASK'; fs.writeFileSync(intent,JSON.stringify(altered));
  assert.equal(f.proof(),null,'foreign send intent must reject'); fs.writeFileSync(intent,savedIntent);
  const dirty=path.join(f.workspace,'unexpected.txt'); fs.writeFileSync(dirty,'synthetic');
  assert.equal(f.proof(),null,'changed workspace must reject'); fs.unlinkSync(dirty);
  const build=path.join(f.root,'state','agy-build-invocations',f.token+'.json');
  f.put(build,{}); assert.equal(f.proof(),null); fs.unlinkSync(build);
  fs.unlinkSync(f.recovery); assert.equal(f.proof(),null, 'unbound Plan must reject');
});