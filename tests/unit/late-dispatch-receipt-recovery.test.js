'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),cp=require('node:child_process');
const {findFinal,labelledToken}=require('../../src/watchers/late-handoff-reconciler.js');
const shaFile=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
const token='LT_TEST_RECEIPT_RECOVERY_20261115';
const taskId='TEST-RECEIPT-RECOVERY-W02';
const conversation='11111111-2222-4333-8444-555555555555';
const generation1='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const generation2='ffffffff-1111-4222-8333-444444444444';
const basePrompt='Read-only recovery fixture: verify the exact task prompt and produce no source changes.';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'late-receipt-recovery-'));
const traceRoot=path.join(root,'trace');
const controllerLoop=path.join(__dirname, '../../src/collect/controller-loop.js');
const project='ar03-recovery-fixture';
const workspace='D:\\Synthetic\\'+project;
const dirs=['tasks','dispatches','collections','batch-ledgers','events',
 'state','state/dispatch-auto','state/cursor-focus-free','state/late-completions'];
for(const dir of dirs)fs.mkdirSync(path.join(root,dir),{recursive:true});
function write(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n','utf8');
}
function runCollect(taskToken){
 const child=cp.spawnSync(process.execPath,[controllerLoop,'collect',taskToken],{
  cwd:__dirname,encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:4*1024*1024,
  env:Object.assign({},process.env,{
   CONTROLLER_LOOP_ROOT:root,CONTROLLER_LOOP_TRACE_ROOT:traceRoot
  })
 });
 if(child.error)throw child.error;
 try{return JSON.parse(child.stdout||'')}
 catch(_){throw new Error('COLLECTOR_OUTPUT_UNREADABLE:'+String(child.stderr||child.stdout||child.status))}
}
function createFixture(taskToken,{batchStatus='OPEN',resolution=null,includeIntent=true,
 failureReason='TRANSPORT_TIMEOUT_AMBIGUOUS',conversationId=conversation,g1=generation1,g2=generation2}={}){
 const id=taskToken===token?taskId:taskId+'_'+taskToken.slice(-6);
 const prompt='TASK_TOKEN: '+taskToken+'\nTASK_ID: '+id+'\n'+basePrompt;
 const env={schema_version:1,task_token:taskToken,task_id:id,
  batch_id:'TEST_BATCH_'+taskToken.slice(-12),workspace,mode:'Agent',chat:'NEW',
  mutation:'READ_ONLY',write_scope:[],prompt,
  model_profile:{model:'test-model',context:'300K',reasoning:'High',fast:false}};
 const taskFile=path.join(root,'tasks',taskToken+'.json');
 write(taskFile,env);
 const now=Date.now(),intentAt=new Date(now-600000).toISOString();
 const submitAt=new Date(now-590000).toISOString();
 const completed1=new Date(now-300000).toISOString();
 const completed2=new Date(now-240000).toISOString();
 if(includeIntent){
  write(path.join(root,'state','dispatch-auto',taskToken+'.json'),{
   schema_version:1,task_token:taskToken,task_id:id,envelope_sha256:shaFile(taskFile),
   requested_mode:'Agent',status:'SEND_INTENT_NO_AUTO_RETRY',created_at:intentAt
  });
 }
 write(path.join(root,'state','cursor-focus-free',taskToken+'.json'),{
  task_token:taskToken,task_id:id,state:'SUBMITTING',requested_mode:'Agent',
  verified_mode:'Agent',prompt_hash:crypto.createHash('sha256').update(prompt).digest('hex'),
  submit_intent_at:submitAt,evidence:{conversation_id:conversationId}
 });
 write(path.join(root,'state',taskToken+'.json'),{
  schema_version:1,task_token:taskToken,state:'DISPATCH_FAILED',
  detail:{reason:failureReason,no_retry:true}
 });
 write(path.join(root,'batch-ledgers',env.batch_id+'.json'),{
  schema_version:1,batch_id:env.batch_id,status:batchStatus,
  tasks:[{sequence:1,task_token:taskToken,task_id:id,purpose:'receipt recovery fixture',
   resolution,resolution_note:resolution?'previously settled fixture':null}]
 });
 const convDir=path.join(traceRoot,project,conversationId);
 const handoffs=path.join(convDir,'handoffs');
 fs.mkdirSync(handoffs,{recursive:true});
 const transcriptPath=path.join(convDir,conversationId+'.jsonl');
 const transcript=[
  {role:'user',message:{content:[{type:'text',text:'<user_query>\n'+prompt+'\n</user_query>'}]}},
  {role:'assistant',message:{content:[{type:'text',text:'First final response.\n'+taskToken}]}},
  {type:'turn_ended',status:'success'},
  {role:'assistant',message:{content:[{type:'text',text:'Final follow-up response.\n'+taskToken}]}},
  {type:'turn_ended',status:'success'}
 ];
 write(transcriptPath,transcript.map(x=>JSON.stringify(x)).join('\n')+'\n');
 const handoffText=generation=>[
  '| Project | '+project+' |',
  '| Workspace | '+workspace+' |',
  '| Conversation ID | '+conversationId+' |',
  '| Generation ID | '+generation+' |',
  '| Task Token | '+taskToken+' |',
  '| Final Response | '+(generation===g1?completed1:completed2)+' |',
  'TASK_TOKEN: `'+taskToken+'`（Mode=Agent，Mutation=READ_ONLY，write_scope=[]）'
 ].join('\n');
 const firstHandoff=path.join(handoffs,'2026-11-15T10-04-00_first.md');
 const finalHandoff=path.join(convDir,'LATEST_HANDOFF.md');
 write(firstHandoff,handoffText(g1));
 write(finalHandoff,handoffText(g2));
 const firstTime=new Date(now-2000),finalTime=new Date(now);
 fs.utimesSync(firstHandoff,firstTime,firstTime);
 fs.utimesSync(finalHandoff,finalTime,finalTime);
 const responses=[
  {timestamp:completed1,conversation_id:conversationId,generation_id:g1,hook_event_name:'afterAgentResponse',
   transcript_path:transcriptPath,text:'First final response.\n'+taskToken},
  {timestamp:completed2,conversation_id:conversationId,generation_id:g2,hook_event_name:'afterAgentResponse',
   transcript_path:transcriptPath,text:'Final follow-up response.\n'+taskToken}
 ];
 write(path.join(convDir,'responses.jsonl'),responses.map(x=>JSON.stringify(x)).join('\n')+'\n');
 return {env,taskId:id,taskFile,convDir,transcriptPath,finalHandoff,batchId:env.batch_id};
}
try{
 const main=createFixture(token);
 assert.strictEqual(labelledToken(fs.readFileSync(main.finalHandoff,'utf8'),token),true,
  'metadata suffix after a backtick-wrapped token must be accepted');
 const final=findFinal(root,traceRoot,token,
  JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8')),main.env);
 assert.strictEqual(final.code,'UNIQUE_FINAL_HANDOFF');
 assert.strictEqual(final.generation_id,generation2,'latest successful generation in the same conversation should win');
 assert.strictEqual(final.same_conversation_intermediate_generations.length,1);
 assert.strictEqual(final.transcript_path,main.transcriptPath);
 assert.strictEqual(fs.existsSync(path.join(root,'dispatches',token+'.json')),false,
  'read-only candidate discovery must not create a Receipt');
 const collected=runCollect(token);
 assert.strictEqual(collected.ok,true,JSON.stringify(collected));
 assert.strictEqual(collected.code,'CONTROLLER_READY');
 const receiptFile=path.join(root,'dispatches',token+'.json');
 const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
 const receiptSha=shaFile(receiptFile);
 assert.strictEqual(receipt.status,'SUBMITTED');
 assert.strictEqual(receipt.recovered_after_timeout,true);
 assert.strictEqual(receipt.submission_proof,'CURSOR_FINAL_RESPONSE_AND_HANDOFF_RECOVERED');
 assert.strictEqual(receipt.recovery.user_prompt_exact_match,true);
 assert.strictEqual(receipt.recovery.generation_id,generation2);
 assert.strictEqual(receipt.recovery.handoff_sha256,final.handoff_sha256);
 assert.strictEqual(fs.existsSync(path.join(root,'collections',token+'.json')),true);
 assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'state',token+'.json'),'utf8')).state,'CONTROLLER_READY');
 const repeated=runCollect(token);
 assert.strictEqual(repeated.ok,true);
 assert.strictEqual(repeated.code,'CONTROLLER_READY_ALREADY_COLLECTED');
 assert.strictEqual(shaFile(receiptFile),receiptSha,'repeated collection must not rewrite the recovered Receipt');

 const closedToken=token+'_CLOSED';
 createFixture(closedToken,{batchStatus:'CLOSED',resolution:'NEEDS_FOLLOWUP',
  conversationId:'22222222-3333-4444-8555-666666666666'});
 const closed=runCollect(closedToken);
 assert.strictEqual(closed.ok,false);
 assert.strictEqual(closed.code,'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 assert.strictEqual(fs.existsSync(path.join(root,'dispatches',closedToken+'.json')),false,
  'closed Batch must prevent recovered Receipt creation');
 assert.strictEqual(fs.existsSync(path.join(root,'collections',closedToken+'.json')),false);
 assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'state',closedToken+'.json'),'utf8')).state,'DISPATCH_FAILED');
 const lateReportPath=path.join(root,'state','late-completions',closedToken+'.json');
 assert.strictEqual(fs.existsSync(lateReportPath),true);
 const lateReportBytes=fs.readFileSync(lateReportPath,'utf8');
 const lateReport=JSON.parse(lateReportBytes);
 assert.strictEqual(lateReport.status,'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 assert.strictEqual(lateReport.collection_not_accepted,true);
 assert.strictEqual(lateReport.no_token_replay,true);
 assert.strictEqual(lateReport.delivery_outcome,'CONTROLLER_DECISION_EVENT_EMITTED');
 const lateEvents=fs.readdirSync(path.join(root,'events')).filter(name=>name.endsWith('.json'))
  .map(name=>JSON.parse(fs.readFileSync(path.join(root,'events',name),'utf8')))
  .filter(event=>event.task_token===closedToken);
 assert.strictEqual(lateEvents.length,1);
 assert.strictEqual(lateEvents[0].event_type,'TASK_NEEDS_CONTROLLER_DECISION');
 assert.strictEqual(lateEvents[0].detail.reason,'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 const closedAgain=runCollect(closedToken);
 assert.strictEqual(closedAgain.ok,false);
 assert.strictEqual(closedAgain.code,'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 assert.strictEqual(fs.readFileSync(lateReportPath,'utf8'),lateReportBytes,
  'repeated late discovery must preserve the original audit report');
 const repeatedLateEvents=fs.readdirSync(path.join(root,'events')).filter(name=>name.endsWith('.json'))
  .map(name=>JSON.parse(fs.readFileSync(path.join(root,'events',name),'utf8')))
  .filter(event=>event.task_token===closedToken);
 assert.strictEqual(repeatedLateEvents.length,1,'late decision event must be idempotent');

 const preSubmitToken=token+'_PRE_SUBMIT';
 createFixture(preSubmitToken,{failureReason:'SPAWN_FAILED_BEFORE_SUBMISSION'});
 const preSubmit=runCollect(preSubmitToken);
 assert.strictEqual(preSubmit.ok,false);
 assert.strictEqual(preSubmit.code,'DISPATCH_RECEIPT_RECOVERY_EVIDENCE_INVALID');
 assert.strictEqual(fs.existsSync(path.join(root,'dispatches',preSubmitToken+'.json')),false,
  'explicit pre-submit failure must never be recovered as a submitted task');

 const missingIntentToken=token+'_NO_INTENT';
 createFixture(missingIntentToken,{includeIntent:false});
 const missingIntent=runCollect(missingIntentToken);
 assert.strictEqual(missingIntent.ok,false);
 assert.strictEqual(missingIntent.code,'SEND_INTENT_MISSING_AUTOMATIC_RECOVERY_REFUSED');
 assert.strictEqual(fs.existsSync(path.join(root,'dispatches',missingIntentToken+'.json')),false,
  'a transport journal without SEND_INTENT must not create a Receipt');

 console.log(JSON.stringify({ok:true,tests:[
  'metadata-suffixed TASK_TOKEN accepted',
  'latest same-conversation generation selected',
  'exact user prompt and successful terminal transcript required',
  'Controller Collector recovers a Receipt under the shared lifecycle lock',
  'recovered Receipt is write-once and repeated collection is idempotent',
  'closed Batch blocks Receipt and Collection recovery',
  'explicit pre-submit failure blocks Receipt recovery',
  'missing SEND_INTENT blocks automatic Receipt recovery'
 ]},null,2));
}finally{fs.rmSync(root,{recursive:true,force:true})}
