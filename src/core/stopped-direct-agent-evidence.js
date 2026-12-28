'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const quotaFailure=s=>typeof s==='string'&&/^密钥额度已用尽，请续费后使用\s*\(\d{13}-[0-9a-f]{8}\)$/.test(s.trim());
const canonical=s=>typeof s==='string'?path.resolve(s.replace(/^\/(?=[a-z]:[\\/])/i,'')).toLowerCase():null;
function proveStoppedDirectAgent({root,m,e,lease,expectedModel,findTaskTranscript,
  traceRoot=TRACE_ROOT,projectsRoot=PROJECTS_ROOT}) {
  const check=(v,c)=>{if(!v)throw Error('STOPPED_DIRECT_AGENT_'+c)};
  const read=f=>{const st=fs.lstatSync(f);check(st.isFile()&&!st.isSymbolicLink()&&st.size<=32*1024*1024,'FILE_INVALID');
    return fs.readFileSync(f)};
  const json=f=>JSON.parse(read(f).toString('utf8').replace(/^\0+/,''));
  const rows=f=>read(f).toString('utf8').split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s.replace(/^\0+/,'')));
  const token=m.task_token,ws=canonical(e.workspace),file=(dir)=>path.join(root,dir,token+'.json');
  check(/^[A-Z0-9_]{12,110}$/.test(token)&&e.mode==='Agent'&&(e.executor||'cursor')==='cursor'&&
    e.mutation==='ALLOW'&&lease.task_id===m.task_id&&lease.task_token===token&&
    lease.state==='ACTIVE'&&lease.no_retry===true&&canonical(lease.workspace_path)===ws,'IDENTITY_INVALID');
  const taskFile=file('tasks'),envFile=file('envelopes'),stateFile=file('state'),
    dispatchFile=file('dispatches'),runtimeFile=file('state/dispatch-auto-runtime'),intentFile=file('state/dispatch-auto');
  const task=json(taskFile),env=json(envFile),state=json(stateFile),dispatch=json(dispatchFile),
    runtime=json(runtimeFile),intent=json(intentFile);
  const envSha=sha(read(envFile));
  check(task.task_id===m.task_id&&task.task_token===token&&task.prompt===env.prompt&&
    env.task_id===m.task_id&&env.task_token===token&&canonical(env.workspace)===ws&&
    state.task_token===token&&state.state==='DISPATCHED'&&
    dispatch.task_id===m.task_id&&dispatch.task_token===token&&dispatch.status==='SUBMITTED'&&dispatch.no_retry===true&&
    canonical(dispatch.workspace)===ws&&dispatch.pool_identity?.identity_sha256===lease.identity_sha256&&
    dispatch.pool_identity?.worker_id===lease.worker_id&&
    runtime.task_id===m.task_id&&runtime.task_token===token&&runtime.status==='RECEIPT_CONFIRMED'&&
    runtime.runner_exit_code===0&&!!runtime.runner_exited_at&&runtime.envelope_sha256===envSha&&
    runtime.receipt_sha256===sha(read(dispatchFile))&&intent.task_id===m.task_id&&intent.task_token===token&&
    intent.status==='SEND_INTENT_NO_AUTO_RETRY'&&intent.requested_mode==='Agent'&&intent.envelope_sha256===envSha,
    'DISPATCH_IDENTITY_INVALID');
  check(!fs.existsSync(file('collections'))&&!fs.existsSync(file('reviews'))&&
    !fs.existsSync(file('state/cursor-build-invocations')),'RESULT_ALREADY_RECORDED');
  const located=findTaskTranscript(token);
  check(located?.count===1&&typeof located.path==='string','TRANSCRIPT_NOT_UNIQUE');
  const transcript=fs.realpathSync(located.path),projects=fs.realpathSync(projectsRoot),relative=path.relative(projects,transcript);
  const conversation=path.basename(path.dirname(transcript));
  check(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)&&
    uuid.test(conversation)&&path.basename(transcript).toLowerCase()===conversation.toLowerCase()+'.jsonl','TRANSCRIPT_PATH_INVALID');
  const trace=path.join(traceRoot,path.win32.basename(e.workspace),conversation);
  const responseFile=path.join(trace,'responses.jsonl'),toolFile=path.join(trace,'tools.jsonl');
  const responses=rows(responseFile),tools=rows(toolFile),tx=rows(transcript);
  const text=x=>(x?.message?.content||[]).filter(c=>c.type==='text').map(c=>c.text||'').join('');
  const norm=s=>String(s||'').replace(/\s+/g,'');
  const unwrap=s=>s.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||s;
  const users=tx.filter(x=>x.role==='user').map(text);
  const exactPrompt=s=>norm(unwrap(s))===norm(task.prompt);
  // Cursor can re-emit its tool catalog before an identical task prompt.
  const catalog=s=>s.length<=32768&&!s.includes('<user_query>')&&
    ['available_subagent_types','dynamic_tool_catalog','dynamic_tool_namespaces'].every(k=>
      s.includes('<'+k+'>')&&s.includes('</'+k+'>'));
  const followup=s=>/^<timestamp>[^<]+<\/timestamp>\s*<user_query>Briefly inform the user about the task result and perform any follow-up actions \(if needed\)\.<\/user_query>\s*$/.test(s);
  check(users.some(exactPrompt)&&users.every(s=>exactPrompt(s)||catalog(s)||followup(s)||/^<timestamp>[^<]+<\/timestamp>\s*$/.test(s)),
    'PROMPT_NOT_UNIQUE_TO_TASK');
  const start=Date.parse(runtime.runner_started_at||runtime.started_at||'');
  check(Number.isFinite(start)&&responses.length>=1&&responses.length<=2&&
    new Set(responses.map(r=>r.generation_id)).size===responses.length&&
    responses.every(r=>r.hook_event_name==='afterAgentResponse'&&r.conversation_id===conversation&&
      uuid.test(r.generation_id||'')&&r.model===expectedModel&&canonical(r.workspace_root)===ws&&
      canonical(r.transcript_path)===canonical(transcript)&&Date.parse(r.timestamp)>=start&&quotaFailure(r.text)),
    'TERMINAL_NOT_PROVEN');
  const lastTime=Math.max(...responses.map(r=>Date.parse(r.timestamp)));
  check(tools.every(t=>t.conversation_id===conversation&&Number.isFinite(Date.parse(t.timestamp))&&
    Date.parse(t.timestamp)<=lastTime),'LATER_TOOL_ACTIVITY');
  for(const r of responses){
    const hits=tx.map((x,i)=>x.role==='assistant'&&text(x)===r.text?i:-1).filter(i=>i>=0);
    check(hits.length===1,'RESPONSE_NOT_UNIQUE');
    const boundary=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
    check(boundary?.type==='turn_ended'&&boundary.status==='success','TERMINAL_BOUNDARY_INVALID');
  }
  check(tx.at(-1)?.type==='turn_ended'&&tx.at(-1).status==='success','TRANSCRIPT_NOT_STOPPED');
  return {kind:'STOPPED_DIRECT_AGENT_QUOTA_UNKNOWN_NO_RETRY',no_retry:true,task_id:m.task_id,task_token:token,
    conversation_id:conversation,expected_model:expectedModel,generation_ids:responses.map(r=>r.generation_id),
    envelope_sha256:envSha,dispatch_sha256:sha(read(dispatchFile)),runtime_sha256:sha(read(runtimeFile)),
    intent_sha256:sha(read(intentFile)),state_sha256:sha(read(stateFile)),transcript_sha256:sha(read(transcript)),
    responses_sha256:sha(read(responseFile)),tools_sha256:sha(read(toolFile)),delivery_outcome:'UNKNOWN'};
}
module.exports={proveStoppedDirectAgent,quotaFailure};
