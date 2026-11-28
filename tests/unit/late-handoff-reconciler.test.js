'use strict';
const assert=require('assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const {cycle,findFinal}=require('../../src/watchers/late-handoff-reconciler.js');
const cycleTest=options=>{
 const root=options.root||path.join(tmp,'ctrl'),traceRoot=options.traceRoot||path.join(tmp,'trace');
 const collectFn=options.collectFn?token=>{
  const readFile=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}};
  const stateFile=path.join(root,'state',token+'.json');
  const journalFile=path.join(root,'state','cursor-focus-free',token+'.json');
  const taskFile=path.join(root,'tasks',token+'.json');
  const priorState=readFile(stateFile),journal=readFile(journalFile),task=readFile(taskFile);
  const handoff=findFinal(root,traceRoot,token,journal,task);
  const result=options.collectFn(token);
  if(result?.ok&&['CONTROLLER_READY','CONTROLLER_READY_ALREADY_COLLECTED'].includes(result.code)&&
     handoff.code==='UNIQUE_FINAL_HANDOFF'){
   const timedOut=journal?.state==='AMBIGUOUS_NO_RETRY'||priorState?.state==='TIMEOUT';
   const submitMs=Date.parse(journal?.submit_intent_at||''),timeoutMs=Date.parse(journal?.updated_at||'');
   const completedMs=Date.parse(handoff.completed_at||'');
   const timeoutInvestigation=timedOut&&Number.isFinite(submitMs)&&Number.isFinite(timeoutMs)&&Number.isFinite(completedMs)?{
    reason:'CONFIRM_WINDOW_EXPIRED_BEFORE_CURSOR_FINAL_RESPONSE',
    dispatch_intent_at:journal.submit_intent_at,transport_timed_out_at:journal.updated_at,
    cursor_completed_at:handoff.completed_at,
    dispatch_to_timeout_seconds:Math.round((timeoutMs-submitMs)/1000),
    timeout_to_completion_seconds:Math.round((completedMs-timeoutMs)/1000),
    root_cause:'Synchronous dispatcher waited for final Handoff instead of recording submission and monitoring execution independently'
   }:null;
   write(path.join(root,'state','late-completions',token+'.json'),{
    schema_version:1,task_token:token,
    status:timedOut?'TIMED_OUT_THEN_COMPLETED_INVESTIGATE':'COMPLETED_AFTER_SUBMISSION',
    execution_outcome:'CURSOR_FINAL_RESPONSE_CONFIRMED',delivery_outcome:'COLLECTED',
    timeout_investigation:timeoutInvestigation,
    evidence:{conversation_id:handoff.conversation_id,generation_id:handoff.generation_id,
     handoff_path:handoff.handoff_path,handoff_sha256:handoff.handoff_sha256,
     terminal_token_format:handoff.terminal_token_format||'CANONICAL'},
    previous_controller_state:priorState?.state||null,
    review_outcome:'PENDING_INDEPENDENT_REVIEW',original_transport_journal_preserved:true,
    no_token_replay:true,recorded_at:new Date().toISOString()
   });
  }
  return result;
 }:undefined;
 return cycle({...options,root,traceRoot,collectFn});
};
const write=(file,v)=>{
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,typeof v==='string'?v:JSON.stringify(v));
 if(path.basename(path.dirname(file))==='tasks'&&v&&typeof v==='object'&&v.task_token&&!String(v.task_token).startsWith('LATE_TERMINAL_TASK_')){
  const syntheticRoot=path.dirname(path.dirname(file));
  const batchId='CIG_TEST_BATCH_LATE_20261119';
  const batchFile=path.join(syntheticRoot,'batch-ledgers',batchId+'.json');
  fs.mkdirSync(path.dirname(batchFile),{recursive:true});
  let batch;
  try{batch=JSON.parse(fs.readFileSync(batchFile,'utf8'))}catch{batch={schema_version:1,batch_id:batchId,status:'OPEN',tasks:[]}}
  if(!batch.tasks.some(row=>row.task_token===v.task_token||row.token===v.task_token)){
   batch.tasks.push({sequence:batch.tasks.length+1,task_token:v.task_token,
    task_id:v.task_id||v.task_token,resolution:null,resolution_note:null});
  }
  fs.writeFileSync(batchFile,JSON.stringify(batch,null,2));
 }
};
const t='LATE_TASK_TEST_20261010_X',project='synthetic-only',cid='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',gid='11111111-2222-3333-4444-555555555555';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'lt-late-reconcile-'));
try{
 const root=path.join(tmp,'ctrl'),trace=path.join(tmp,'trace');
 const timeout='2026-10-10T05:08:00.000Z',intent='2026-10-10T05:00:00.000Z',completion='2026-10-10T05:15:00.000Z';
 const j={task_token:t,state:'AMBIGUOUS_NO_RETRY',submit_intent_at:intent,updated_at:timeout};
 write(path.join(root,'state','cursor-focus-free',t+'.json'),j);
 write(path.join(root,'state',t+'.json'),{task_token:t,state:'NEEDS_CONTROLLER_DECISION'});
 write(path.join(root,'tasks',t+'.json'),{task_token:t,workspace:'D:\\Synthetic\\'+project});
 let d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.completed,0);assert.equal(d.items[0].status,'NOT_YET_COMPLETED');
 assert.equal(fs.existsSync(path.join(root,'state','late-completions',t+'.json')),false);
 const dir=path.join(trace,project,cid);
 write(path.join(dir,'responses.jsonl'),JSON.stringify({conversation_id:cid,generation_id:gid,
   timestamp:completion,text:'synthetic complete\nTASK_TOKEN: '+t})+'\n');
 write(path.join(dir,'LATEST_HANDOFF.md'),[
   '# CURSOR AGENT HANDOFF', '| Conversation ID | '+cid+' |',
   '| Generation ID | '+gid+' |','TASK_TOKEN: '+t].join('\n'));
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 if(d.items[0].status!=='WOULD_COLLECT_LATE_HANDOFF') console.error('LATE_DIAG',JSON.stringify({match:findFinal(root,trace,t,j,{task_token:t,workspace:'D:\\Synthetic\\'+project}),items:d.items}));
 assert.equal(d.items[0].status,'WOULD_COLLECT_LATE_HANDOFF');
 assert.equal(fs.existsSync(path.join(root,'state','late-completions',t+'.json')),false);
 let collected=0;
 d=cycleTest({root,traceRoot:trace,collectFn:token=>{
   assert.equal(token,t);collected++;
   write(path.join(root,'collections',t+'.json'),{task_token:t});
   write(path.join(root,'state',t+'.json'),{task_token:t,state:'CONTROLLER_READY'});
   return {ok:true,code:'CONTROLLER_READY'};
 }});
 assert.equal(d.completed,1);assert.equal(collected,1);
 const result=JSON.parse(fs.readFileSync(path.join(root,'state','late-completions',t+'.json')));
 assert.equal(result.status,'TIMED_OUT_THEN_COMPLETED_INVESTIGATE');
 assert.equal(result.execution_outcome,'CURSOR_FINAL_RESPONSE_CONFIRMED');
 assert.equal(result.delivery_outcome,'COLLECTED');
 assert.equal(result.timeout_investigation.timeout_to_completion_seconds,420);
 assert.equal(result.original_transport_journal_preserved,true);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',t+'.json'))).state,'AMBIGUOUS_NO_RETRY');
 d=cycleTest({root,traceRoot:trace,collectFn:()=>{throw Error('MUST_NOT_RECOLLECT')}});
 assert.equal(d.investigated,0);assert.equal(collected,1);
 // SUBMITTING regression: a persisted send intent can outlive the synchronous
 // dispatcher process. It must be watched for a bound final Handoff, not skipped.
 const submitting=t.replace('_X','_S'),submittingCid='99999999-aaaa-bbbb-cccc-dddddddddddd';
 const submittingJournal={...j,task_token:submitting,state:'SUBMITTING'};
 write(path.join(root,'state','cursor-focus-free',submitting+'.json'),submittingJournal);
 write(path.join(root,'state',submitting+'.json'),{task_token:submitting,state:'READY',updated_at:intent});
 write(path.join(root,'tasks',submitting+'.json'),{task_token:submitting,workspace:'D:\\\\Synthetic\\\\'+project});
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===submitting).status,'NOT_YET_COMPLETED');
 assert.equal(fs.existsSync(path.join(root,'state','late-completions',submitting+'.json')),false);
 const submittingDir=path.join(trace,project,submittingCid);
 const submittingTranscript=path.join(tmp,'submitting-transcript.jsonl');
 write(submittingTranscript,[JSON.stringify({type:'turn_started'}),
   JSON.stringify({type:'turn_ended',status:'success'})].join('\n')+'\n');
 write(path.join(submittingDir,'responses.jsonl'),JSON.stringify({conversation_id:submittingCid,
   generation_id:gid,timestamp:completion,transcript_path:submittingTranscript,
   text:'Worker completed\n'+submitting})+'\n');
 write(path.join(submittingDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+submittingCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+submitting
 ].join('\n'));
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===submitting).status,'WOULD_COLLECT_LATE_HANDOFF');
 let submittingCollected=0;
 d=cycleTest({root,traceRoot:trace,collectFn:token=>{
   assert.equal(token,submitting);submittingCollected++;
   write(path.join(root,'collections',submitting+'.json'),{task_token:submitting});
   write(path.join(root,'state',submitting+'.json'),{task_token:submitting,state:'CONTROLLER_READY'});
   return {ok:true,code:'CONTROLLER_READY'};
 }});
 assert.equal(d.items.find(x=>x.task_token===submitting).status,'COMPLETED_AFTER_SUBMISSION');
 assert.equal(submittingCollected,1);
 const submittingReport=JSON.parse(fs.readFileSync(path.join(root,'state','late-completions',submitting+'.json')));
 assert.equal(submittingReport.delivery_outcome,'COLLECTED');
 assert.equal(submittingReport.timeout_investigation,null);
 assert.equal(submittingReport.original_transport_journal_preserved,true);
 assert.equal(submittingReport.no_token_replay,true);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',submitting+'.json'))).state,'SUBMITTING');
 assert.equal(fs.existsSync(path.join(root,'dispatches',submitting+'.json')),false);
 d=cycleTest({root,traceRoot:trace,collectFn:()=>{throw Error('MUST_NOT_RECOLLECT')}});
 assert.equal(d.investigated,0);assert.equal(submittingCollected,1);

 // An untrusted response without the exact terminal token cannot confirm completion.
 const u=t.replace('_X','_Y');
 write(path.join(root,'state','cursor-focus-free',u+'.json'),{...j,task_token:u});
 write(path.join(root,'state',u+'.json'),{task_token:u,state:'NEEDS_CONTROLLER_DECISION'});
 write(path.join(root,'tasks',u+'.json'),{task_token:u,workspace:'D:\\Synthetic\\'+project});
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.filter(x=>x.task_token===u)[0].status,'NOT_YET_COMPLETED');
 const normal=t.replace('_X','_Z');
 const normalCid='bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
 write(path.join(root,'state','cursor-focus-free',normal+'.json'),{
   ...j,task_token:normal,state:'CONFIRMED',confirmation:'CURSOR_USER_TRANSCRIPT_CONFIRMED'
 });
 write(path.join(root,'tasks',normal+'.json'),{task_token:normal,workspace:'D:\\Synthetic\\'+project});
 write(path.join(root,'state',normal+'.json'),{task_token:normal,state:'DISPATCHED'});
 const normDir=path.join(trace,project,normalCid);
 write(path.join(normDir,'responses.jsonl'),JSON.stringify({conversation_id:normalCid,generation_id:gid,
   timestamp:completion,text:'normal completion\n`TASK_TOKEN: '+normal+'`'})+'\n');
 write(path.join(normDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+normalCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+normal
 ].join('\n'));
 d=cycleTest({root,traceRoot:trace,collectFn:token=>{
   assert.equal(token,normal);return {ok:true,code:'CONTROLLER_READY'};
 }});
 assert.equal(d.items.find(x=>x.task_token===normal).status,'COMPLETED_AFTER_SUBMISSION');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state','late-completions',normal+'.json'))).timeout_investigation,null);
 // M1.3A regression: Cursor echoed the instruction cue before a valid terminal token.
 // Accept ONLY this exact one-line prefix, bound to the actual submitted conversation.
 const pref=t.replace('_X','_P'),prefCid='cccccccc-dddd-eeee-aaaa-bbbbbbbbbbbb';
 const pj={...j,task_token:pref,state:'CONFIRMED',confirmation:'CURSOR_USER_TRANSCRIPT_CONFIRMED',
   evidence:{conversation_id:prefCid}};
 write(path.join(root,'state','cursor-focus-free',pref+'.json'),pj);
 write(path.join(root,'state',pref+'.json'),{task_token:pref,state:'DISPATCHED'});
 write(path.join(root,'tasks',pref+'.json'),{task_token:pref,workspace:'D:\\\\Synthetic\\\\'+project});
 const prefDir=path.join(trace,project,prefCid);
 write(path.join(prefDir,'responses.jsonl'),JSON.stringify({conversation_id:prefCid,generation_id:gid,
   timestamp:completion,text:'model finished work\nEnd exactly: TASK_TOKEN: '+pref})+'\n');
 write(path.join(prefDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+prefCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+pref
 ].join('\n'));
 const identified=findFinal(root,trace,pref,pj,{task_token:pref,workspace:'D:\\\\Synthetic\\\\'+project});
 assert.equal(identified.code,'UNIQUE_FINAL_HANDOFF');
 assert.equal(identified.terminal_token_format,'PREFIXED_END_EXACTLY');
 assert.equal(findFinal(root,trace,pref,{...pj,evidence:{conversation_id:cid}},
   {task_token:pref,workspace:'D:\\\\Synthetic\\\\'+project}).code,'NOT_YET_COMPLETED');
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===pref).status,'WOULD_COLLECT_LATE_HANDOFF');
 d=cycleTest({root,traceRoot:trace,collectFn:token=>{
   assert.equal(token,pref);
   write(path.join(root,'collections',pref+'.json'),{task_token:pref});
   return {ok:true,code:'CONTROLLER_READY'};
 }});
 assert.equal(d.items.find(x=>x.task_token===pref).status,'COMPLETED_AFTER_SUBMISSION');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state','late-completions',pref+'.json')))
   .evidence.terminal_token_format,'PREFIXED_END_EXACTLY');
 // W06 regression: valid Markdown-labelled identity and a bare exact final token
 // must count as completion when source conversation/generation match.
 const bare=t.replace('_X','_B'),bareCid='aabbccdd-eeee-1111-2222-333344445555';
 const bareJ={...pj,task_token:bare,evidence:{conversation_id:bareCid}};
 write(path.join(root,'state','cursor-focus-free',bare+'.json'),bareJ);
 write(path.join(root,'state',bare+'.json'),{task_token:bare,state:'DISPATCHED'});
 write(path.join(root,'tasks',bare+'.json'),{task_token:bare,workspace:'D:\\\\Synthetic\\\\'+project});
 const bareDir=path.join(trace,project,bareCid);
 const bareResponse='# Historical Handoff\n\n## TASK_TOKEN\n`'+bare+'`\n\nWork complete.\n\n'+bare;
 // A bare final token is only terminal when the response names a transcript
 // that provably ended in success, even if the body labels the token.
 const bareTranscript=path.join(tmp,'bare-transcript.jsonl');
 write(bareTranscript,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
 write(path.join(bareDir,'responses.jsonl'),JSON.stringify({conversation_id:bareCid,generation_id:gid,
   timestamp:completion,transcript_path:bareTranscript,text:bareResponse})+'\n');
 write(path.join(bareDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+bareCid+' |','| Generation ID | '+gid+' |',
   '## TASK_TOKEN', '`'+bare+'`'
 ].join('\n'));
 const bareResult=findFinal(root,trace,bare,bareJ,{task_token:bare,workspace:'D:\\\\Synthetic\\\\'+project});
 assert.equal(bareResult.code,'UNIQUE_FINAL_HANDOFF');
 assert.equal(bareResult.terminal_token_format,'BARE_TOKEN_EXPLICIT_ID');
 // Avoid a later cycle trying to invoke the production collector from this
 // pure synthetic findFinal test; collection is exercised above with a stub.
 write(path.join(root,'state','late-completions',bare+'.json'),{task_token:bare});
 const bareNoLabel=t.replace('_X','_N'),bareNoLabelCid='eeccaa11-dd22-bb33-aabb-445566778899';
 const noLabelJ={...bareJ,task_token:bareNoLabel,evidence:{conversation_id:bareNoLabelCid}};
 const noLabelDir=path.join(trace,project,bareNoLabelCid);
 write(path.join(noLabelDir,'responses.jsonl'),JSON.stringify({conversation_id:bareNoLabelCid,
   generation_id:gid,timestamp:completion,text:'Some result with no explicit task identity\n'+bareNoLabel})+'\n');
 write(path.join(noLabelDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+bareNoLabelCid+' |','| Generation ID | '+gid+' |',
   '## TASK_TOKEN', '`'+bareNoLabel+'`'
 ].join('\n'));
 assert.equal(findFinal(root,trace,bareNoLabel,noLabelJ,{task_token:bareNoLabel,
   workspace:'D:\\\\Synthetic\\\\'+project}).code,'NOT_YET_COMPLETED');
 // A token embedded in nonterminal prose must still fail closed.
 const bad=t.replace('_X','_Q'),badCid='dddddddd-eeee-aaaa-bbbb-cccccccccccc';
 const bj={...pj,task_token:bad,evidence:{conversation_id:badCid}};
 write(path.join(root,'state','cursor-focus-free',bad+'.json'),bj);
 write(path.join(root,'tasks',bad+'.json'),{task_token:bad,workspace:'D:\\\\Synthetic\\\\'+project});
 const badDir=path.join(trace,project,badCid);
 write(path.join(badDir,'responses.jsonl'),JSON.stringify({conversation_id:badCid,generation_id:gid,
   timestamp:completion,text:'model finished\nEnd exactly: TASK_TOKEN: '+bad+' and more text'})+'\n');
 write(path.join(badDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+badCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+bad
 ].join('\n'));
 assert.equal(findFinal(root,trace,bad,bj,{task_token:bad,
   workspace:'D:\\\\Synthetic\\\\'+project}).code,'NOT_YET_COMPLETED');
 // A genuinely ended turn with a misplaced token MUST alert, but cannot collect.
 const warn=t.replace('_X','_W'),warnCid='eeeeeeee-aaaa-bbbb-cccc-dddddddddddd';
 const wj={...pj,task_token:warn,evidence:{conversation_id:warnCid}};
 const wt=path.join(tmp,'warn-transcript.jsonl');
 write(wt,JSON.stringify({type:'turn_ended',status:'success'})+'\n');
 write(path.join(root,'state','cursor-focus-free',warn+'.json'),wj);
 write(path.join(root,'state',warn+'.json'),{task_token:warn,state:'DISPATCHED'});
 write(path.join(root,'tasks',warn+'.json'),{task_token:warn,workspace:'D:\\\\Synthetic\\\\'+project});
 const warnDir=path.join(trace,project,warnCid);
 write(path.join(warnDir,'responses.jsonl'),JSON.stringify({
   conversation_id:warnCid,generation_id:gid,timestamp:completion,transcript_path:wt,
   text:'## Worker report\n- 本任务：`'+warn+'`\nfinal Handoff said TASK_TOKEN: '+warn+'\nsummary is last line'})+'\n');
 write(path.join(warnDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+warnCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+warn
 ].join('\n'));
 assert.equal(findFinal(root,trace,warn,wj,{task_token:warn,
   workspace:'D:\\\\Synthetic\\\\'+project}).code,'FINAL_RESPONSE_TOKEN_NOT_TERMINAL');
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===warn).status,'WOULD_ALERT_NONTERMINAL_FINAL');
 let alerts=0;
 d=cycleTest({root,traceRoot:trace,alertFn:(tok,detail)=>{
   assert.equal(tok,warn);assert.equal(detail.collection_not_accepted,true);alerts++;
   write(path.join(root,'state',warn+'.json'),{task_token:warn,state:'NEEDS_CONTROLLER_DECISION'});
   return {ok:true};
 }});
 assert.equal(d.items.find(x=>x.task_token===warn).status,'CONTROLLER_DECISION_EVENT_EMITTED');
 assert.equal(alerts,1);
 assert.equal(fs.existsSync(path.join(root,'collections',warn+'.json')),false);
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===warn).status,'CONTROLLER_DECISION_ALREADY_PENDING');
 // A W02-style audit may quote another task's token after declaring its own identity.
 // The quoted token must not be misattributed to the audit's Conversation/Generation.
 const foreign=t.replace('_X','_V'),primary=t.replace('_X','_P2');
 const foreignCid='dddd1111-2222-3333-4444-555566667777';
 const foreignJ={...j,task_token:foreign,evidence:{conversation_id:foreignCid}};
 const foreignWs={task_token:foreign,workspace:'D:\\\\Synthetic\\\\'+project};
 write(path.join(root,'state','cursor-focus-free',foreign+'.json'),foreignJ);
 write(path.join(root,'state',foreign+'.json'),{task_token:foreign,state:'NEEDS_CONTROLLER_DECISION'});
 write(path.join(root,'tasks',foreign+'.json'),foreignWs);
 const foreignDir=path.join(trace,project,foreignCid);
 write(path.join(foreignDir,'responses.jsonl'),JSON.stringify({conversation_id:foreignCid,
   generation_id:gid,timestamp:completion,transcript_path:wt,
   text:'## W02 audit report\n- 本任务：`'+primary+'`\n- 关联 W01 token `'+foreign+'`\n\n审计引用 TASK_TOKEN: '+foreign+'\nsummary is last line'})+'\n');
 write(path.join(foreignDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+foreignCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+foreign
 ].join('\n'));
 assert.equal(findFinal(root,trace,foreign,foreignJ,foreignWs).code,'NOT_YET_COMPLETED');
 d=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(d.items.find(x=>x.task_token===foreign).status,'NOT_YET_COMPLETED');
 // CTRL_LATE_HANDOFF_BARE_TOKEN_FIX: the official Worker contract ends the final
 // response with the raw TASK_TOKEN and no in-body label. That combination is a
 // valid terminal candidate ONLY when a bound transcript provably ended in
 // success and the Handoff matches token + Conversation ID + Generation ID.
 const btr=t.replace('_X','_R'),btrCid='f00df00d-1111-2222-3333-444455556666';
 const btrJ={...pj,task_token:btr,evidence:{conversation_id:btrCid}};
 const btrWs={task_token:btr,workspace:'D:\\\\Synthetic\\\\'+project};
 write(path.join(root,'state','cursor-focus-free',btr+'.json'),btrJ);
 write(path.join(root,'tasks',btr+'.json'),btrWs);
 const btrDir=path.join(trace,project,btrCid);
 const btrTranscript=path.join(tmp,'btr-transcript.jsonl');
 write(btrTranscript,[JSON.stringify({type:'turn_started'}),JSON.stringify({type:'turn_ended',status:'success'})].join('\n')+'\n');
 write(path.join(btrDir,'responses.jsonl'),JSON.stringify({conversation_id:btrCid,generation_id:gid,
   timestamp:completion,transcript_path:btrTranscript,
   text:'# Historical Handoff\n\n已按任务合同完成。\n\n'+btr})+'\n');
 write(path.join(btrDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+btrCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+btr
 ].join('\n'));
 const btrResult=findFinal(root,trace,btr,btrJ,btrWs);
 assert.equal(btrResult.code,'UNIQUE_FINAL_HANDOFF');
 assert.equal(btrResult.terminal_token_format,'BARE_TOKEN_TRANSCRIPT_CONFIRMED');
 assert.equal(btrResult.conversation_id,btrCid);
 assert.equal(btrResult.generation_id,gid);
 assert.equal(btrResult.handoff_path,path.join(btrDir,'LATEST_HANDOFF.md'));
 // The same bare final token must still fail closed when the transcript did not
 // end successfully, when no transcript is bound, or when the Handoff identity
 // does not match the response.
 const btrFail=path.join(tmp,'btr-failed-transcript.jsonl');
 write(btrFail,[JSON.stringify({type:'turn_started'}),JSON.stringify({type:'turn_ended',status:'error'})].join('\n')+'\n');
 for(const [suffix,failText,failTranscript,failHandoffGen] of [
   ['_E','failed work\n\n',btrFail,gid],                                  // transcript status=error
   ['_F','failed work\n\n',null,gid],                                     // no transcript_path
   ['_G','genuinely done\n\n',btrTranscript,'99999999-8888-7777-6666-555555555555'] // Handoff gen mismatch
 ]){
   const bt=t.replace('_X',suffix),cidX=('f00df00d-1111-2222-3333-44445555'+String(5566+(suffix==='_E'?1:suffix==='_F'?2:3)));
   const btJ={...pj,task_token:bt,evidence:{conversation_id:cidX}};
   const btWs={task_token:bt,workspace:'D:\\\\Synthetic\\\\'+project};
   const btDir=path.join(trace,project,cidX);
   write(path.join(btDir,'responses.jsonl'),JSON.stringify({conversation_id:cidX,generation_id:gid,
     timestamp:completion,...(failTranscript?{transcript_path:failTranscript}:{}),
     text:failText+bt})+'\n');
   write(path.join(btDir,'LATEST_HANDOFF.md'),[
     '| Conversation ID | '+cidX+' |','| Generation ID | '+failHandoffGen+' |','TASK_TOKEN: '+bt
   ].join('\n'));
   assert.equal(findFinal(root,trace,bt,btJ,btWs).code,'NOT_YET_COMPLETED',suffix);
 }
 // CTRL_LATE_HANDOFF_BARE_TOKEN_STRICT: an in-body TASK_TOKEN label must not
 // bypass transcript evidence. A labelled body + bare final token + fully
 // matching Handoff is still closed unless the named transcript ended in success.
 for(const [suffix,labelLine,strictTranscript] of [
   ['_H','## TASK_TOKEN\n`{T}`',null],                        // label present, no transcript_path
   ['_J','TASK_TOKEN: {T}',null],                             // second label form, no transcript_path
   ['_K','## TASK_TOKEN\n`{T}`',btrFail],                     // label present, transcript status=error
   ['_L','**TASK_TOKEN:** `{T}`',btrFail]                     // third label form, transcript status=error
 ]){
   const st=t.replace('_X',suffix),cidS='0badc0de-1111-2222-3333-44445555'+String(5566+['_H','_J','_K','_L'].indexOf(suffix));
   const stJ={...pj,task_token:st,evidence:{conversation_id:cidS}};
   const stWs={task_token:st,workspace:'D:\\\\Synthetic\\\\'+project};
   const stDir=path.join(trace,project,cidS);
   const stText='# Historical Handoff\n\n'+labelLine.replace('{T}',st)+
     '\n\nWork complete.\n\n'+st;
   write(path.join(stDir,'responses.jsonl'),JSON.stringify({conversation_id:cidS,generation_id:gid,
     timestamp:completion,...(strictTranscript?{transcript_path:strictTranscript}:{}),
     text:stText})+'\n');
   write(path.join(stDir,'LATEST_HANDOFF.md'),[
     '| Conversation ID | '+cidS+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+st
   ].join('\n'));
   assert.equal(findFinal(root,trace,st,stJ,stWs).code,'NOT_YET_COMPLETED',suffix);
 }
 // A bare token with a successful transcript but NOT on the last line stays closed.
 const btm=t.replace('_X','_M'),btmCid='f00df00d-1234-2222-3333-444455556666';
 const btmJ={...pj,task_token:btm,evidence:{conversation_id:btmCid}};
 const btmWs={task_token:btm,workspace:'D:\\\\Synthetic\\\\'+project};
 const btmDir=path.join(trace,project,btmCid);
 write(path.join(btmDir,'responses.jsonl'),JSON.stringify({conversation_id:btmCid,generation_id:gid,
   timestamp:completion,transcript_path:btrTranscript,text:'done\n'+btm+'\ntrailing prose'})+'\n');
 write(path.join(btmDir,'LATEST_HANDOFF.md'),[
   '| Conversation ID | '+btmCid+' |','| Generation ID | '+gid+' |','TASK_TOKEN: '+btm
 ].join('\n'));
 assert.equal(findFinal(root,trace,btm,btmJ,btmWs).code,'NOT_YET_COMPLETED');
 // A successful transcript cannot rescue a journal pinned to another conversation.
 assert.equal(findFinal(root,trace,btr,{...btrJ,evidence:{conversation_id:cid}},btrWs).code,
   'NOT_YET_COMPLETED');
 // A valid Handoff arriving after DISPATCH_FAILED + canonical NEEDS_FOLLOWUP
 // must create a Controller decision event, never resurrect Collection or Batch resolution.
 const lateToken='LATE_TERMINAL_TASK_20261030',lateCid='12345678-1234-1234-1234-123456789012';
 const lateJournal={task_token:lateToken,state:'AMBIGUOUS_NO_RETRY',submit_intent_at:intent,updated_at:timeout};
 write(path.join(root,'state','cursor-focus-free',lateToken+'.json'),lateJournal);
 write(path.join(root,'state',lateToken+'.json'),{task_token:lateToken,state:'DISPATCH_FAILED'});
 write(path.join(root,'tasks',lateToken+'.json'),{task_token:lateToken,workspace:'D:\\\\Synthetic\\\\'+project});
 const lateBatch='LATE_TERMINAL_BATCH_20261030';
 write(path.join(root,'batch-ledgers',lateBatch+'.json'),{schema_version:1,batch_id:lateBatch,status:'OPEN',
   tasks:[{task_token:lateToken,resolution:'NEEDS_FOLLOWUP'}]});
 const lateDir=path.join(trace,project,lateCid),lateTranscript=path.join(tmp,'late-terminal-transcript.jsonl');
 write(lateTranscript,[JSON.stringify({type:'turn_started'}),JSON.stringify({type:'turn_ended',status:'success'})].join('\n')+'\n');
 write(path.join(lateDir,'responses.jsonl'),JSON.stringify({conversation_id:lateCid,generation_id:gid,
   timestamp:completion,transcript_path:lateTranscript,text:'Late completed work\n'+lateToken})+'\n');
 write(path.join(lateDir,'LATEST_HANDOFF.md'),['| Conversation ID | '+lateCid+' |',
   '| Generation ID | '+gid+' |','TASK_TOKEN: '+lateToken].join('\n'));
 const lateDry=cycleTest({root,traceRoot:trace,dryRun:true});
 assert.equal(lateDry.items.find(x=>x.task_token===lateToken).status,'WOULD_ALERT_LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 let forbiddenCollects=0;
 const lateFinal=findFinal(root,trace,lateToken,lateJournal,{task_token:lateToken,workspace:'D:\\\\Synthetic\\\\'+project});
 assert.equal(lateFinal.code,'UNIQUE_FINAL_HANDOFF');
 const lateRun=cycleTest({root,traceRoot:trace,
  decisionFn:token=>{
   assert.equal(token,lateToken);
   const eventPath=path.join(root,'events','synthetic-late-decision.json');
   const detail={reason:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',no_retry:true,
    manual_review_required:true,collection_not_accepted:true,batch_id:lateBatch,
    batch_status:'OPEN',batch_resolution:'NEEDS_FOLLOWUP',task_state:'DISPATCH_FAILED',
    conversation_id:lateCid,generation_id:gid,handoff_path:lateFinal.handoff_path,
    handoff_sha256:lateFinal.handoff_sha256};
   write(eventPath,{schema_version:1,event_id:'synthetic-late-decision',event_type:'TASK_NEEDS_CONTROLLER_DECISION',
    task_token:lateToken,batch_id:lateBatch,detail});
   write(path.join(root,'state','late-completions',lateToken+'.json'),{
    schema_version:1,task_token:lateToken,status:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
    execution_outcome:'CURSOR_FINAL_RESPONSE_CONFIRMED',
    delivery_outcome:'CONTROLLER_DECISION_EVENT_EMITTED',
    review_outcome:'NOT_COLLECTED_TERMINAL_BATCH_RESOLUTION',
    collection_not_accepted:true,previous_controller_state:'DISPATCH_FAILED',
    batch_id:lateBatch,batch_status:'OPEN',batch_resolution:'NEEDS_FOLLOWUP',
    evidence:{conversation_id:lateCid,generation_id:gid,completed_at:completion,
     handoff_path:lateFinal.handoff_path,handoff_sha256:lateFinal.handoff_sha256},
    controller_event_id:'synthetic-late-decision',controller_event_path:eventPath,
    original_transport_journal_preserved:true,no_token_replay:true,recorded_at:new Date().toISOString()
   });
   return {ok:false,code:'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',event:eventPath};
  },
  collectFn:token=>{if(token===lateToken){forbiddenCollects++;throw Error('MUST_NOT_COLLECT_TERMINAL_ROW')}return {ok:true,code:'CONTROLLER_READY'}}
 });
 const lateItem=lateRun.items.find(x=>x.task_token===lateToken);
 assert.equal(lateItem.status,'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 assert.equal(forbiddenCollects,0);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state',lateToken+'.json'))).state,'DISPATCH_FAILED');
 assert.equal(fs.existsSync(path.join(root,'collections',lateToken+'.json')),false);
 const lateReport=JSON.parse(fs.readFileSync(path.join(root,'state','late-completions',lateToken+'.json')));
 assert.equal(lateReport.batch_resolution,'NEEDS_FOLLOWUP');
 assert.equal(lateReport.collection_not_accepted,true);
 const lateEvents=fs.readdirSync(path.join(root,'events')).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(fs.readFileSync(path.join(root,'events',n),'utf8')))
   .filter(e=>e.task_token===lateToken&&e.detail?.reason==='LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION');
 assert.equal(lateEvents.length,1);
 assert.equal(lateEvents[0].event_type,'TASK_NEEDS_CONTROLLER_DECISION');
 assert.equal(lateEvents[0].batch_id,lateBatch);
 const lateAgain=cycleTest({root,traceRoot:trace});
 assert.equal(lateAgain.items.some(x=>x.task_token===lateToken),false,'late alert must be idempotent');
 console.log('LATE_COMPLETION_UNIT_PASS: strict collection, terminal late-Handoff decision alert, no auto-acceptance/replay');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
