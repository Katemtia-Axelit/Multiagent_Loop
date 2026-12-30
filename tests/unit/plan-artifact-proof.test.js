'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {selectPlanArtifact}=require('../../src/core/plan-artifact-proof.js');

test('native Write binds one completed Plan turn and rejects altered or repeated writes',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-plan-proof-'));
 try{
  const {nativeWrittenPlan}=require('../../src/core/plan-artifact-proof.js');
  const file=path.join(dir,'actual.plan.md'),token='TEST_PLAN_TOKEN_20261224',body='# Plan\n'+token;
  fs.writeFileSync(file,body);
  const write={role:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{path:file,contents:body+'\n'}}]}};
  const final={role:'assistant',message:{content:[{type:'text',text:'Plan saved'}]}};
  const end={type:'turn_ended',status:'success'},tx=[write,final,end];
  const responses=[{generation_id:'original',text:'Plan saved'},{generation_id:'summary',text:'Checks complete'}];
  assert.equal(nativeWrittenPlan(tx,responses,token,dir)?.file,file);
  assert.equal(nativeWrittenPlan([write,write,final,end],responses,token,dir),null);
  assert.equal(nativeWrittenPlan([write,final,{...end,status:'failed'}],responses,token,dir),null);
  fs.writeFileSync(file,body+' changed');
  assert.equal(nativeWrittenPlan(tx,responses,token,dir),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('multiple token-bearing plans require one exact CreatePlan body and name',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'plan-proof-'));
 try{
  const token='TEST_PLAN_TOKEN_20261224',body='# Reviewed plan\n'+token;
  const first=path.join(dir,'written.plan.md'),second=path.join(dir,'created.plan.md');
  const transcript=path.join(dir,'transcript.jsonl');
  fs.writeFileSync(first,'---\nname: Preliminary\n---\n# Draft\n'+token);
  fs.writeFileSync(second,'---\nname: Final\n---\n'+body+'\n');
  const call={type:'tool_use',name:'CreatePlan',input:{name:'Final',plan:body}};
  const writeCalls=calls=>fs.writeFileSync(transcript,JSON.stringify({role:'assistant',message:{content:calls}})+'\n');
  writeCalls([call]);
  assert.equal(selectPlanArtifact([second],transcript,token,{requireCreatePlan:true}),second);
  assert.equal(selectPlanArtifact([first],transcript,token,{requireCreatePlan:true}),null);
  assert.equal(selectPlanArtifact([first,second],transcript,token),second);
  const duplicate=path.join(dir,'duplicate.plan.md');fs.copyFileSync(second,duplicate);
  assert.equal(selectPlanArtifact([first,second,duplicate],transcript,token),null);
  writeCalls([call,call]);
  assert.equal(selectPlanArtifact([first,second],transcript,token),null);
  writeCalls([{...call,input:{name:'Final',plan:body+' changed'}}]);
  assert.equal(selectPlanArtifact([first,second],transcript,token),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});


test('CreatePlan proof accepts exact quoted YAML names without relaxing body or uniqueness',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'quoted-plan-proof-'));
 try{
  const file=path.join(dir,'actual.plan.md'),other=path.join(dir,'other.plan.md');
  const transcript=path.join(dir,'transcript.jsonl');
  const token='TEST_QUOTED_PLAN_TOKEN',name='#142 protection gaps',body='# Plan\n'+token;
  const call={type:'tool_use',name:'CreatePlan',input:{name,plan:body}};
  fs.writeFileSync(transcript,JSON.stringify({role:'assistant',message:{content:[call]}})+'\n');
  const write=(f,front,b=body)=>fs.writeFileSync(f,'---\n'+front+'\n---\n'+b+'\n');
  write(file,'name: "#142 protection gaps"');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),file);
  write(file,"name: '#142 protection gaps'");
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),file);
  write(file,'name: "#142 protection gaps"',body+' changed');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),null);
  write(file,'name: "#142 protection gaps"\nname: other');
  assert.equal(selectPlanArtifact([file],transcript,token,{requireCreatePlan:true}),null);
  write(file,'name: "#142 protection gaps"');write(other,'name: "#142 protection gaps"');
  assert.equal(selectPlanArtifact([file,other],transcript,token,{requireCreatePlan:true}),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('Cursor dynamic CreatePlan requires exact namespace, tool and artifact',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dynamic-plan-proof-'));
 try{
  const file=path.join(dir,'actual.plan.md'),tx=path.join(dir,'transcript.jsonl');
  const token='TEST_DYNAMIC_PLAN_TOKEN',name='Native plan',plan='# Plan\n'+token;
  fs.writeFileSync(file,'---\nname: Native plan\n---\n'+plan+'\n');
  const write=(namespace,toolName,body=plan,repeat=false)=>{
   const call={type:'tool_use',name:'CallDynamicTool',input:{namespace,toolName,arguments:{name,plan:body}}};
   fs.writeFileSync(tx,JSON.stringify({role:'assistant',message:{content:repeat?[call,call]:[call]}})+'\n');
  };
  write('cursor','CreatePlan');
  assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),file);
  write('other','CreatePlan');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','Other');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','CreatePlan',plan+' changed');assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
  write('cursor','CreatePlan',plan,true);assert.equal(selectPlanArtifact([file],tx,token,{requireCreatePlan:true}),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('singleCharTaskTokenTypo and extractTaskTokenTypo accept only unique 1-edit task token typos',()=>{
 const {singleCharTaskTokenTypo,extractTaskTokenTypo}=require('../../src/core/plan-artifact-proof.js');
 const expected='DOT_INFRA_TASK_TOKEN_20261229_0250';
 const sub='DOT_INFRA_TASK_TOKEH_20261229_0250';
 const ins='DOT_INFRA_TASK_TOKENX_20261229_0250';
 const del='DOT_INFRA_TASK_TOKE_20261229_0250';
 assert.equal(singleCharTaskTokenTypo(sub,expected)?.kind,'SUBSTITUTION');
 assert.equal(singleCharTaskTokenTypo(ins,expected)?.kind,'INSERTION');
 assert.equal(singleCharTaskTokenTypo(del,expected)?.kind,'DELETION');
 assert.equal(singleCharTaskTokenTypo(expected,expected),null);
 assert.equal(singleCharTaskTokenTypo('DOT_INFRA_TASK_TOKEH_20261229_0251',expected),null);
 assert.equal(singleCharTaskTokenTypo('DOT_INFRA_TASK_TOKEh_20261229_0250',expected),null);

 const planBody=(tokLine)=>`# Plan\nTASK_ID: DOT-INFRA-TASK-1\n${tokLine}\nPLAN_TOKEN: DOT_INFRA_PLAN_20261229_0250\n`;
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+sub),expected)?.typo_token,sub);
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+ins),expected)?.edit_kind,'INSERTION');
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+del),expected)?.edit_kind,'DELETION');
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+expected),expected),null);
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+sub+'\n'+expected),expected),null);
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+sub+'\nTASK_TOKEN: '+ins),expected),null);
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: DOT_INFRA_TASK_TOKEH_20261229_0251'),expected),null);
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: DOT_INFRA_TASK_TOKEh_20261229_0250'),expected),null);
 const real='DOT_LEARN_10_68_M05_CURSOR_20261229_0045';
 const hyphen='DOT_LEARN_10_68_M05_CURSOR_20261229-0045';
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+hyphen),real)?.typo_token,hyphen);
 assert.equal(singleCharTaskTokenTypo(hyphen,real)?.kind,'SUBSTITUTION');
 assert.equal(extractTaskTokenTypo(planBody('TASK_TOKEN: '+hyphen+'\nTASK_TOKEN: '+real),real),null);
 assert.equal(singleCharTaskTokenTypo(hyphen.replace('0045','0046'),real),null);
});

test('probeUnboundTypoPlan binds unique CreatePlan with 1-char typo while keeping ordinary probe strict',()=>{
 const {probe,probeUnboundTypoPlan,selectPlanArtifact}=require('../../src/core/plan-artifact-proof.js');
 const crypto=require('node:crypto');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'unbound-typo-proof-'));
 try{
  const token='DOT_INFRA_TYPO_TEST_20261229_0250';
  const typo='DOT_INFRA_TYPO_TSET_20261229_0250'.replace('TSET','TESY');
  const id='DOT-INFRA-TYPO-TEST-20261229-0250';
  const planToken='DOT_INFRA_TYPO_TEST_PLAN_20261229_0250';
  const conv='11111111-1111-4111-8111-111111111111';
  const gen='22222222-2222-4222-8222-222222222222';
  const dataRoot=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),plansDir=path.join(tmp,'plans');
  const workspace=path.join(tmp,'ws','proj');
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`;
  const sent=new Date(Date.now()-10000).toISOString(),respAt=new Date(Date.now()-2000).toISOString();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(dataRoot,'tasks',token+'.json');
  put(taskFile,{task_token:token,task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   phase_model_profiles:{plan:{model:'GPT-6.2 Astra',reasoning:'Max',fast:false,context:'272K'}}});
  const envHash=crypto.createHash('sha256').update(fs.readFileSync(taskFile)).digest('hex').toUpperCase();
  const dispatchFile=path.join(dataRoot,'dispatches',token+'.json');
  const baseDispatch={status:'SUBMITTED',task_token:token,task_id:id,requested_mode:'Plan',verified_mode:'Plan',
   no_retry:true,conversation_id:conv,envelope_sha256:envHash,updated_at:sent};
  put(dispatchFile,baseDispatch);
  const tx=path.join(tmp,'projects','proj','agent-transcripts',conv,conv+'.jsonl');
  const planBody=`# Plan\nTASK_ID: ${id}\nTASK_TOKEN: ${typo}\nPLAN_TOKEN: ${planToken}`;
  const planFile=path.join(plansDir,'native.plan.md');
  put(planFile,'---\nname: Native Typo Plan\nisProject: false\n---\n\n'+planBody+'\n');
  const writeTx=(toolItem)=>put(tx,[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:'<user_query>\n'+prompt+'</user_query>'}]}}),
   JSON.stringify({role:'assistant',message:{content:[toolItem]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ].join('\n')+'\n');
  const createCall={type:'tool_use',name:'CreatePlan',input:{name:'Native Typo Plan',plan:planBody}};
  writeTx(createCall);
  const traceDir=path.join(traceRoot,'proj',conv);
  const respFile=path.join(traceDir,'responses.jsonl');
  const writeResp=(r)=>put(respFile,JSON.stringify({hook_event_name:'afterAgentResponse',conversation_id:conv,
   generation_id:gen,model:'gpt-6.2-astra-max',workspace_root:workspace,transcript_path:tx,timestamp:respAt,text:'',...r})+'\n');
  writeResp({});
  const handoffFile=path.join(traceDir,'handoffs','h.md');
  put(handoffFile,`| Conversation ID | ${conv} |\n| Generation ID | ${gen} |\n`);
  const opts={expectedTaskId:id,expectedPlanToken:planToken,dataRoot,traceRoot,plansDir};
  const proof=probeUnboundTypoPlan(token,tx,opts);
  assert.equal(proof?.type,'CURSOR_UNBOUND_TYPO_PLAN_ARTIFACT');
  assert.equal(proof.accepted,false);
  assert.equal(proof.token_in_plan,false);
  assert.equal(proof.original_collection_absent,true);
  assert.equal(proof.typo_token,typo);
  assert.equal(proof.plan_path,planFile);
  // Ordinary path must remain strict and reject the typo plan.
  assert.equal(selectPlanArtifact([planFile],tx,token,{requireCreatePlan:true}),null);
  assert.equal(probe(token,tx),null);
  // Dynamic CreatePlan equivalence also works.
  writeTx({type:'tool_use',name:'CallDynamicTool',input:{namespace:'cursor',toolName:'CreatePlan',
   arguments:{name:'Native Typo Plan',plan:planBody}}});
  assert.equal(probeUnboundTypoPlan(token,tx,opts)?.typo_token,typo);
  writeTx(createCall);
  // Negative cases: Write-only, non-empty response, wrong model, wrong workspace, wrong envelope hash, extra candidate.
  writeTx({type:'tool_use',name:'Write',input:{path:planFile,contents:planBody}});
  assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  writeTx(createCall);
  writeResp({text:'non-empty'});assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  writeResp({model:'other-model'});assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  writeResp({workspace_root:path.join(tmp,'other')});assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  writeResp({workspace_root:null});assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  writeResp({});
  put(dispatchFile,{...baseDispatch,envelope_sha256:'0'.repeat(64)});
  assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  put(dispatchFile,baseDispatch);
  const extra=path.join(plansDir,'extra.plan.md');
  put(extra,'---\nname: Native Typo Plan\nisProject: false\n---\n\n'+planBody+'\n');
  assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
  fs.unlinkSync(extra);
  put(planFile,'---\nname: Native Typo Plan\nisProject: false\n---\n\n# Plan\nTASK_ID: WRONG\nTASK_TOKEN: '+typo+'\nPLAN_TOKEN: '+planToken+'\n');
  assert.equal(probeUnboundTypoPlan(token,tx,opts),null);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});

test('hasExactTokenAndMissingTaskId and probeUnboundMissingTaskIdPlan bind only exact-token missing-task-id CreatePlan artifacts',()=>{
 const {probeUnboundMissingTaskIdPlan,hasExactTokenAndMissingTaskId}=require('../../src/core/plan-artifact-proof.js');
 const crypto=require('node:crypto');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'unbound-missing-id-proof-'));
 try{
  const token='DOT_INFRA_MISSING_ID_20261230_1440';
  const id='DOT-INFRA-MISSING-ID-20261230-1440';
  const planToken='DOT_INFRA_MISSING_ID_PLAN_20261230_1440';
  const conv='11111111-1111-4111-8111-111111111111';
  const gen='22222222-2222-4222-8222-222222222222';
  const dataRoot=path.join(tmp,'data'),traceRoot=path.join(tmp,'traces'),plansDir=path.join(tmp,'plans');
  const workspace=path.join(tmp,'ws','proj');
  const prompt=`TASK_ID: ${id}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`;
  const sent=new Date(Date.now()-10000).toISOString(),respAt=new Date(Date.now()-2000).toISOString();
  const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof v==='string'?v:JSON.stringify(v))};
  const taskFile=path.join(dataRoot,'tasks',token+'.json');
  put(taskFile,{task_token:token,task_id:id,mode:'Plan',mutation:'READ_ONLY',workspace,prompt,
   phase_model_profiles:{plan:{model:'Gemini Helium',reasoning:'High',fast:false,context:'default'}}});
  const envHash=crypto.createHash('sha256').update(fs.readFileSync(taskFile)).digest('hex').toUpperCase();
  const dispatchFile=path.join(dataRoot,'dispatches',token+'.json');
  const baseDispatch={status:'SUBMITTED',task_token:token,task_id:id,requested_mode:'Plan',verified_mode:'Plan',
   no_retry:true,conversation_id:conv,envelope_sha256:envHash,updated_at:sent};
  put(dispatchFile,baseDispatch);
  const tx=path.join(tmp,'projects','proj','agent-transcripts',conv,conv+'.jsonl');
  const planBody=`# Plan\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}`;
  const fullPlan='---\nname: Native Missing Id Plan\nisProject: false\n---\n\n'+planBody+'\n';
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan,token,id,planToken),true);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace('# Plan','# Plan\nTASK_ID: '+id),token,id,planToken),false);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace('# Plan','# Plan\nTASK_ID: OTHER-ID'),token,id,planToken),false);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace(token,token.replace('1440','1441')),token,id,planToken),false);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace('# Plan','# Plan\nTASK_TOKEN: '+token.replace('1440','1441')),token,id,planToken),false);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace(planToken,'OTHER_PLAN'),token,id,planToken),false);
  assert.equal(hasExactTokenAndMissingTaskId(fullPlan.replace('isProject: false','isProject: true'),token,id,planToken),false);

  const planFile=path.join(plansDir,'missing-id.plan.md');
  put(planFile,fullPlan);
  const writeTx=(toolItem)=>put(tx,[
   JSON.stringify({role:'user',message:{content:[{type:'text',text:'<user_query>\n'+prompt+'</user_query>'}]}}),
   JSON.stringify({role:'assistant',message:{content:[toolItem]}}),
   JSON.stringify({type:'turn_ended',status:'success'})
  ].join('\n')+'\n');
  const createCall={type:'tool_use',name:'CreatePlan',input:{name:'Native Missing Id Plan',plan:planBody}};
  writeTx(createCall);
  const traceDir=path.join(traceRoot,'proj',conv);
  const respFile=path.join(traceDir,'responses.jsonl');
  const writeResp=(r)=>put(respFile,JSON.stringify({hook_event_name:'afterAgentResponse',conversation_id:conv,
   generation_id:gen,model:'gemini-helium-high',workspace_root:workspace,transcript_path:tx,timestamp:respAt,text:'',...r})+'\n');
  writeResp({});
  const handoffFile=path.join(traceDir,'handoffs','h.md');
  put(handoffFile,`| Conversation ID | ${conv} |\n| Generation ID | ${gen} |\n`);
  const opts={expectedTaskId:id,expectedPlanToken:planToken,dataRoot,traceRoot,plansDir};
  const proof=probeUnboundMissingTaskIdPlan(token,tx,opts);
  assert.equal(proof?.type,'CURSOR_UNBOUND_MISSING_TASK_ID_PLAN_ARTIFACT');
  assert.equal(proof.accepted,false);
  assert.equal(proof.token_in_plan,true);
  assert.equal(proof.task_id_in_plan,false);
  assert.equal(proof.missing_kind,'MISSING_TASK_ID');
  assert.equal(proof.original_collection_absent,true);
  assert.equal(proof.plan_path,planFile);
  // Dynamic CreatePlan equivalence works.
  writeTx({type:'tool_use',name:'CallDynamicTool',input:{namespace:'cursor',toolName:'CreatePlan',
   arguments:{name:'Native Missing Id Plan',plan:planBody}}});
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts)?.plan_path,planFile);
  writeTx(createCall);
  // Negative cases: Write-only, non-empty response, wrong model, wrong/null workspace, wrong envelope hash, extra candidate, complete plan present, wrong TASK_ID.
  writeTx({type:'tool_use',name:'Write',input:{path:planFile,contents:planBody}});
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  writeTx(createCall);
  writeResp({text:'non-empty'});assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  writeResp({model:'other-model'});assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  writeResp({workspace_root:path.join(tmp,'other')});assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  writeResp({workspace_root:null});assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  writeResp({});
  put(dispatchFile,{...baseDispatch,envelope_sha256:'0'.repeat(64)});
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  put(dispatchFile,baseDispatch);
  const extra=path.join(plansDir,'extra.plan.md');
  put(extra,fullPlan);
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  fs.unlinkSync(extra);
  const complete=path.join(plansDir,'complete.plan.md');
  put(complete,fullPlan.replace('# Plan','# Plan\nTASK_ID: '+id));
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
  fs.unlinkSync(complete);
  put(planFile,fullPlan.replace('# Plan','# Plan\nTASK_ID: WRONG-ID'));
  assert.equal(probeUnboundMissingTaskIdPlan(token,tx,opts),null);
 }finally{fs.rmSync(tmp,{recursive:true,force:true})}
});
test('missing exact task ID permits only the final separator variant in a native header',()=>{
 const {hasExactTokenAndMissingTaskId:check}=require('../../src/core/plan-artifact-proof.js');
 const id='DOT-LEARN-M05-SIM-CURSOR-20261230-1345';
 const token='DOT_LEARN_M05_SIM_CURSOR_20261230_1345';
 const planToken='DOT_LEARN_M05_SIM_CURSOR_PLAN_20261230_1345';
 const plan=header=>'isProject: false\n'+header+'\nPLAN_TOKEN: '+planToken;
 const header='# TASK_ID: DOT-LEARN-M05-SIM-CURSOR-20261230_1345 | TASK_TOKEN: '+token;
 assert.equal(check(plan(header),token,id,planToken),true);
 assert.equal(check(plan(header+'\nTASK_ID: OTHER-ID'),token,id,planToken),false);
 assert.equal(check(plan(header.replace('_1345','_1346')),token,id,planToken),false);
 assert.equal(check(plan(header.replace('DOT-LEARN','OTHER-LEARN')),token,id,planToken),false);
 assert.equal(check(plan('TASK_ID: '+id+' | TASK_TOKEN: '+token),token,id,planToken),false);
});
