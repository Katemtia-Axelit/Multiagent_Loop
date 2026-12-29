'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {proveStoppedDirectAgent}=require('../../src/core/stopped-direct-agent-evidence');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
function fixture(){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'stopped-agent-')),root=path.join(base,'data'),
  projectsRoot=path.join(base,'projects'),traceRoot=path.join(base,'traces'),
  conversation='11111111-1111-4111-8111-111111111111',generation='22222222-2222-4222-8222-222222222222',
  token='DOT_TEST_STOPPED_AGENT_001',id='DOT-TEST-STOPPED-AGENT-001',model='claude-sonnet-5-6-low',
  workspace=path.join(base,'workspace'),transcript=path.join(projectsRoot,conversation,conversation+'.jsonl');
 const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value))};
 const lines=(file,values)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,values.map(x=>JSON.stringify(x)).join('\n')+'\n')};
 const file=dir=>path.join(root,dir,token+'.json'),prompt='TASK_TOKEN: '+token;
 const task={task_id:id,task_token:token,workspace,prompt};
 put(file('tasks'),task);put(file('envelopes'),task);
 const envSha=sha(fs.readFileSync(file('envelopes')));
 put(file('state'),{task_token:token,state:'DISPATCHED'});
 const lease={task_id:id,task_token:token,worker_id:'infra-worker',workspace_path:workspace,
  state:'ACTIVE',no_retry:true,identity_sha256:'identity'};
 const dispatch={task_id:id,task_token:token,workspace,status:'SUBMITTED',no_retry:true,
  pool_identity:{identity_sha256:'identity',worker_id:'infra-worker'}};
 put(file('dispatches'),dispatch);
 put(file('state/dispatch-auto-runtime'),{task_id:id,task_token:token,status:'RECEIPT_CONFIRMED',
  runner_exit_code:0,runner_exited_at:'2026-12-28T01:00:01Z',runner_started_at:'2026-12-28T01:00:00Z',
  envelope_sha256:envSha,receipt_sha256:sha(fs.readFileSync(file('dispatches')))});
 put(file('state/dispatch-auto'),{task_id:id,task_token:token,status:'SEND_INTENT_NO_AUTO_RETRY',
  requested_mode:'Agent',envelope_sha256:envSha});
 const failure='密钥额度已用尽，请续费后使用 (1798425995508-87555c1f)';
 const response={hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,
  model,workspace_root:workspace,transcript_path:transcript,timestamp:'2026-12-28T01:01:00Z',text:failure};
 const msg=(role,text)=>({role,message:{content:[{type:'text',text}]}});
 lines(transcript,[msg('user',prompt),msg('assistant',failure),{type:'turn_ended',status:'success'}]);
 const trace=path.join(traceRoot,path.win32.basename(workspace),conversation);
 lines(path.join(trace,'responses.jsonl'),[response]);
 lines(path.join(trace,'tools.jsonl'),[{conversation_id:conversation,timestamp:'2026-12-28T01:00:30Z'}]);
 const args={root,m:{task_id:id,task_token:token},e:{...task,mode:'Agent',mutation:'ALLOW'},lease,
  expectedModel:model,traceRoot,projectsRoot,findTaskTranscript:()=>({count:1,path:transcript})};
 return {args,trace,lines,response,cleanup:()=>fs.rmSync(base,{recursive:true,force:true})};
}
test('proves only exact stopped quota responses and preserves unknown delivery',()=>{
 const f=fixture();try{
  const p=proveStoppedDirectAgent(f.args);
  assert.equal(p.delivery_outcome,'UNKNOWN');assert.equal(p.no_retry,true);
  assert.throws(()=>proveStoppedDirectAgent({...f.args,expectedModel:'wrong'}),/TERMINAL_NOT_PROVEN/);
  assert.throws(()=>proveStoppedDirectAgent({...f.args,lease:{...f.args.lease,task_token:'OTHER'}}),/IDENTITY_INVALID/);
  f.lines(path.join(f.trace,'tools.jsonl'),[{conversation_id:f.response.conversation_id,timestamp:'2026-12-28T01:02:00Z'}]);
  assert.throws(()=>proveStoppedDirectAgent(f.args),/LATER_TOOL_ACTIVITY/);
 }finally{f.cleanup()}
});
test('rejects unknown terminal text and a second transcript',()=>{
 const f=fixture();try{
  f.lines(path.join(f.trace,'responses.jsonl'),[{...f.response,text:'completed'}]);
  assert.throws(()=>proveStoppedDirectAgent(f.args),/TERMINAL_NOT_PROVEN/);
  assert.throws(()=>proveStoppedDirectAgent({...f.args,findTaskTranscript:()=>({count:2})}),/TRANSCRIPT_NOT_UNIQUE/);
 }finally{f.cleanup()}
});

test('archives an inline-token terminal only with bound, preserved scoped changes',()=>{
 const f=fixture();try{
  const {root,e,m}=f.args,ws=e.workspace,put=(p,x)=>fs.writeFileSync(p,JSON.stringify(x));
  const git=(...args)=>require('node:child_process').execFileSync('git',['-C',ws,...args],{stdio:'pipe'});
  fs.mkdirSync(ws,{recursive:true});git('init','-q');git('config','core.autocrlf','false');
  fs.writeFileSync(path.join(ws,'a.txt'),'before\n');git('add','a.txt');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  fs.writeFileSync(path.join(ws,'a.txt'),'after\n');
  const file=d=>path.join(root,d,m.task_token+'.json');
  const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
  for(const d of ['tasks','envelopes']){const p=file(d),j=read(p);j.write_scope=['a.txt'];put(p,j)}
  const envSha=sha(fs.readFileSync(file('envelopes')));
  for(const d of ['state/dispatch-auto-runtime','state/dispatch-auto']){
   const p=file(d),j=read(p);j.envelope_sha256=envSha;put(p,j)
  }
  const response={...f.response,text:'Done. TASK_TOKEN: '+m.task_token};
  f.lines(path.join(f.trace,'responses.jsonl'),[response]);
  const transcript=f.args.findTaskTranscript().path;
  f.lines(transcript,[{role:'user',message:{content:[{type:'text',text:'TASK_TOKEN: '+m.task_token}]}},
   {role:'assistant',message:{content:[{type:'text',text:response.text}]}},{type:'turn_ended',status:'success'}]);
  const proof=proveStoppedDirectAgent(f.args);
  assert.equal(proof.kind,'STOPPED_DIRECT_AGENT_INLINE_TOKEN_UNKNOWN_NO_RETRY');
  assert.equal(proof.delivery_outcome,'UNKNOWN');
  assert.equal(sha(Buffer.from(proof.preserved_patch_base64,'base64')),proof.patch_sha256);
  assert.deepEqual(proof.changed_paths,['a.txt']);
  fs.writeFileSync(path.join(ws,'outside.txt'),'untracked');
  assert.throws(()=>proveStoppedDirectAgent(f.args),/WORKSPACE_DIFF_OUTSIDE_SCOPE/);
 }finally{f.cleanup()}
});
