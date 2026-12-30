'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),
 os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const {proveStoppedCursorBuild}=require('../../src/core/stopped-cursor-build-evidence.js');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'stopped-build-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=path.join(base,'state-root'),ws=path.join(base,'workspace'),traces=path.join(base,'traces'),
 projects=path.join(base,'projects'),plans=path.join(base,'plans');
 const write=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v,null,2)+'\n');return f};
 const token='DOT_SYNTH_BUILD_20261230_1345',id='DOT-SYNTH-BUILD-1345',pt='DOT_SYNTH_PLAN_20261230_1345';
 const conv='5c31c628-61cc-4f16-88d0-86fddc91a9ee',pg='4775ee43-3c54-46e7-81a6-e5180b01130b',
 gen='1a2a9e5a-ecaf-4aba-a5ae-b5baad3cfd9d',thread='01a2785c-625d-79a1-b728-68899efd09e7';
 fs.mkdirSync(ws,{recursive:true});fs.mkdirSync(plans,{recursive:true});fs.mkdirSync(projects,{recursive:true});
 const git=(...args)=>cp.execFileSync('git',['-C',ws,...args],{stdio:'pipe'});
 git('init');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
 write(path.join(ws,'base.txt'),'base');git('add','.');git('commit','-m','base');
 const scope=['src/example.txt'];write(path.join(ws,scope[0]),'real synthetic output');
 const m={task_id:id,task_token:token,plan_token:pt};
 const e={...m,workspace:ws,mode:'Plan',phase_write_profiles:{build:{mutation:'ALLOW',write_scope:scope}},
  phase_model_profiles:{build:{model:'GPT-6 Luna',reasoning:'High',fast:false,context:'272K'}}};
 const plan=write(path.join(plans,'plan.md'),[id,token,'PLAN_TOKEN: '+pt].join('\n'));
 const psha=sha(fs.readFileSync(plan)),model='gpt-6.2-sol-high';
 const envelope=write(path.join(root,'envelopes',token+'.json'),e);
 write(path.join(root,'dispatch-plans',token+'.json'),m);
 const dispatch={status:'SUBMITTED',task_id:id,task_token:token,conversation_id:conv,verified_mode:'Plan',
  envelope_sha256:sha(fs.readFileSync(envelope))};
 write(path.join(root,'dispatches',token+'.json'),dispatch);
 const collection={task_token:token,envelope:{task_id:id,mode:'Plan'},
  identity:{workspace:ws,conversation_id:conv,generation_id:pg},
  response_evidence:{conversation_id:conv,generation_id:pg,model},
  plan_artifact:{path:plan,sha256:psha,token_verified:true,mode:'Plan'},
  collection_commit_transaction_id:'tx',dispatch};
 const cf=write(path.join(root,'collections',token+'.json'),collection),cs=sha(fs.readFileSync(cf));
 write(path.join(root,'state',token+'.json'),{state:'CONTROLLER_READY',task_token:token,collection_sha256:cs,
  collection_commit:{status:'COMMITTED',task_id:id,task_token:token,collection_sha256:cs,transaction_id:'tx',
   conversation_id:conv,generation_id:pg}});
 write(path.join(root,'reviews',token+'.json'),{task_id:id,task_token:token,decision:'ACCEPTED',
  collection_path:cf,collection_sha256:cs});
 const sourceFiles={task:['tasks',token+'.json'],dispatch_intent:['state','dispatch-auto',token+'.json'],
  runtime:['state','dispatch-auto-runtime',token+'.json'],dispatch_receipt:['dispatches',token+'.json'],
  worker_log:['logs','dispatch-workers',token+'.log']};
 const sources={};for(const [k,parts] of Object.entries(sourceFiles)){
  const f=path.join(root,...parts);if(!fs.existsSync(f))write(f,{task_id:id,task_token:token});
  const b=fs.readFileSync(f);sources[k]={present:true,size_bytes:b.length,sha256:sha(b)};
 }
 const transcript=path.join(projects,conv,conv+'.jsonl');
 const prompt=[id,token,pt,...scope].join(' '),response='Finished '+token;
 const msg=(role,s)=>({role,message:{content:[{type:'text',text:s}]}});
 write(transcript,[msg('user',prompt),msg('assistant',response),{type:'turn_ended',status:'success'}].map(x=>JSON.stringify(x)).join('\n'));
 write(path.join(traces,path.basename(ws),conv,'responses.jsonl'),JSON.stringify({hook_event_name:'afterAgentResponse',
  conversation_id:conv,generation_id:gen,workspace_root:ws,model:'gpt-6-luna-high',
  timestamp:'2026-12-30T08:48:13.956Z',text:response,transcript_path:transcript}));
 const lease={state:'ACTIVE',no_retry:true,task_id:id,task_token:token,workspace_path:ws};
 const b={state:'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY',phase:'BuildComplete',no_retry:true,task_id:id,task_token:token,
  expected_workspace:ws,conversation_id:conv,build_armed_from_generation:pg,codex_thread_id:thread,
  plan_token:pt,plan_expected_model:model,build_plan_sha256:psha,build_plan_file:plan,plans_directory:plans,
  build_armed_at:'2026-12-30T07:53:49.626Z'};
 const archive={kind:'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY',task_id:id,task_token:token,phase:'BuildComplete',
  delivery_outcome:'UNKNOWN',no_retry:true,authorization:{source:'USER_DIRECT',confirmation:'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'},
  operator_observation:{status:'USER_CONFIRMED_STOPPED'},binding_sha256:'a'.repeat(64),
  source_snapshot:{binding_sha256:'a'.repeat(64),sources}};
 return {root,lease,b,archive,options:{traceRoot:traces,projectsRoot:projects},ws,transcript,write,token};
}
test('preserves independently proven stopped native build without claiming delivery',t=>{
 const f=fixture(t),p=proveStoppedCursorBuild(f.root,f.lease,f.b,f.archive,f.options);
 assert.equal(p.delivery_outcome,'UNKNOWN');assert.equal(p.terminal_status,'SUCCESS');assert.equal(p.no_retry,true);
 assert.equal(p.artifacts[0].path,'src/example.txt');assert.ok(p.artifacts[0].bytes_base64);
});
test('rejects changed identity, unproven terminal, unexpected writes and formal invocation',t=>{
 const f=fixture(t),prove=()=>proveStoppedCursorBuild(f.root,f.lease,f.b,f.archive,f.options);
 f.b.build_plan_sha256='B'.repeat(64);assert.throws(prove);
 f.b.build_plan_sha256=require('../../src/core/reviewed-plan-evidence.js').reviewedPlan({root:f.root,
  m:JSON.parse(fs.readFileSync(path.join(f.root,'dispatch-plans',f.token+'.json'))),
  e:JSON.parse(fs.readFileSync(path.join(f.root,'envelopes',f.token+'.json'))),binding:f.b,
  expectedModel:f.b.plan_expected_model,completedBuild:true}).plan_sha256;
 f.write(path.join(f.ws,'unexpected.txt'),'unexpected');assert.throws(prove,/UNEXPECTED_CHANGE/);
 fs.unlinkSync(path.join(f.ws,'unexpected.txt'));
 const inv=path.join(f.root,'state','cursor-build-invocations',f.token+'.json');f.write(inv,{});
 assert.throws(prove,/INVOCATION_EXISTS/);fs.unlinkSync(inv);
 fs.writeFileSync(f.transcript,fs.readFileSync(f.transcript,'utf8').replace('"success"','"error"'));
 assert.throws(prove,/TERMINAL/);
});


test('status only projects a matching intact archive observation',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'stopped-status-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const dir=path.join(base,'state','worker-pool','recovery-evidence');fs.mkdirSync(dir,{recursive:true});
 const token='DOT_SYNTH_BUILD_20261230_1345',id='DOT-SYNTH-BUILD-1345';
 const proof=Buffer.from(JSON.stringify({kind:'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY',task_id:id,task_token:token,
  generation_id:'1a2a9e5a-ecaf-4aba-a5ae-b5baad3cfd9d',response_at:'2026-12-30T08:48:13.956Z',
  terminal_status:'SUCCESS',delivery_outcome:'UNKNOWN',no_retry:true}));fs.writeFileSync(path.join(dir,token+'.stopped-build.json'),proof);
 const status={kind:'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY',task_id:id,task_token:token,
  generation_id:'1a2a9e5a-ecaf-4aba-a5ae-b5baad3cfd9d',response_at:'2026-12-30T08:48:13.956Z',
  terminal_status:'SUCCESS',delivery_outcome:'UNKNOWN',no_retry:true,evidence_sha256:sha(proof)};
 fs.writeFileSync(path.join(dir,token+'.stopped-build-status.json'),JSON.stringify(status));
 const {readStoppedBuildObservation:read}=require('../../src/viz/gui/control-status.js');
 assert.equal(read(base,token,id).delivery,'UNKNOWN');assert.equal(read(base,token,'wrong'),null);
 fs.writeFileSync(path.join(dir,token+'.stopped-build.json'),'changed');assert.equal(read(base,token,id),null);
});
