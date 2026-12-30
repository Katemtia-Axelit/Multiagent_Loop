'use strict';
// Read-only evidence binding for Cursor Plan mode: empty afterAgentResponse + separate .plan.md.
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const { DATA_ROOT: root } = require('./paths.js');
const traceRoot=path.join(os.homedir(),'.cursor','agent-traces');
const plansDir=path.join(os.homedir(),'.cursor','plans');
function json(p){try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}}
function rows(p){try{return fs.readFileSync(p,'utf8').split(/\r?\n/).filter(Boolean).map(s=>{try{return JSON.parse(s.replace(/^\uFEFF/,''))}catch{return null}}).filter(Boolean)}catch{return[]}}
function hash(p){return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase()}
function table(md,field){const m=md.match(new RegExp('^\\|\\s*'+field+'\\s*\\|\\s*(.*?)\\s*\\|\\s*$','mi'));return m?.[1]?.trim()||null}
const TOKEN_RE=/^[A-Z0-9_]{12,110}$/,UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function levenshteinDistance(a,b){
 if(a===b)return 0;
 const m=a.length,n=b.length;
 if(!m)return n;if(!n)return m;
 let prev=Array.from({length:n+1},(_,j)=>j);
 for(let i=1;i<=m;i++){
  const curr=[i];
  for(let j=1;j<=n;j++){
   const cost=a[i-1]===b[j-1]?0:1;
   curr[j]=Math.min(curr[j-1]+1,prev[j]+1,prev[j-1]+cost);
  }
  prev=curr;
 }
 return prev[n];
}
function singleCharTaskTokenTypo(candidate,expectedToken){
 if(typeof candidate!=='string'||typeof expectedToken!=='string'||
    !/^[A-Z0-9_-]{12,110}$/.test(candidate)||!TOKEN_RE.test(expectedToken)||candidate===expectedToken)return null;
 if(candidate.length===expectedToken.length){
  let diff=-1,count=0;
  for(let i=0;i<candidate.length;i++){
   if(candidate[i]!==expectedToken[i]){diff=i;if(++count>1)return null;}
  }
  return count===1?{kind:'SUBSTITUTION',index:diff,expected_char:expectedToken[diff],actual_char:candidate[diff]}:null;
 }
 if(candidate.length===expectedToken.length+1){
  let i=0,j=0,index=-1;
  while(i<candidate.length&&j<expectedToken.length){
   if(candidate[i]===expectedToken[j]){i++;j++;continue;}
   if(index>=0)return null;
   index=i++;
  }
  if(index<0)index=candidate.length-1;
  return {kind:'INSERTION',index,expected_char:null,actual_char:candidate[index]};
 }
 if(candidate.length+1===expectedToken.length){
  let i=0,j=0,index=-1;
  while(i<candidate.length&&j<expectedToken.length){
   if(candidate[i]===expectedToken[j]){i++;j++;continue;}
   if(index>=0)return null;
   index=j++;
  }
  if(index<0)index=expectedToken.length-1;
  return {kind:'DELETION',index,expected_char:expectedToken[index],actual_char:null};
 }
 return null;
}
function extractTaskTokenTypo(text,expectedToken){
 if(typeof text!=='string'||!TOKEN_RE.test(expectedToken||''))return null;
 if(text.includes(expectedToken))return null;
 const typoHits=new Map();
 for(const match of text.matchAll(/[A-Za-z0-9_-]{10,112}/g)){
  const word=match[0];
  if(word===expectedToken)continue;
  const edit=singleCharTaskTokenTypo(word,expectedToken);
  if(edit){
   const prior=typoHits.get(word);
   typoHits.set(word,{edit,count:(prior?.count||0)+1});
  }else if(levenshteinDistance(word,expectedToken)<=2||
           singleCharTaskTokenTypo(word.toUpperCase(),expectedToken)){
   return null;
  }
 }
 if(typoHits.size!==1)return null;
 const [typoToken,info]=[...typoHits.entries()][0];
 for(const m of text.matchAll(/\bTASK_TOKEN\s*:\s*([^\s`"'*]+)/gi)){
  if(m[1]!==typoToken)return null;
 }
 return {matched:true,typo_token:typoToken,edit_kind:info.edit.kind,edit_index:info.edit.index,occurrences:info.count};
}
// A preliminary Write can leave another token-bearing plan in the same window.
// Only the exact body emitted by the unique CreatePlan call resolves ambiguity.
function selectPlanArtifactFromRows(files,txRows,token,{requireCreatePlan=false}={}){
  if(files.length===1&&!requireCreatePlan)return files[0];
  if(!files.length||!Array.isArray(txRows)||!txRows.length)return null;
  const calls=[];
  for(const row of txRows){
    if(row.role!=='assistant'||!Array.isArray(row.message?.content))continue;
    for(const item of row.message.content){
      if(item.type!=='tool_use')continue;
      // Cursor 3.27 can expose the same native tool through its dynamic
      // dispatcher. Only the exact Cursor namespace and tool are equivalent.
      const input=item.name==='CreatePlan'?item.input:
        item.name==='CallDynamicTool'&&item.input?.namespace==='cursor'&&
        item.input?.toolName==='CreatePlan'?item.input.arguments:null;
      if(typeof input?.plan==='string'&&input.plan.includes(token))calls.push({input});
    }
  }
  if(calls.length!==1||typeof calls[0].input.name!=='string')return null;
  const {name,plan}=calls[0].input;
  const matches=files.filter(file=>{
    try{
      const st=fs.lstatSync(file);
      if(!st.isFile()||st.isSymbolicLink()||st.size>200000)return false;
      const md=fs.readFileSync(file,'utf8');
      const front=md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
      if(!front||/[\r\n]/.test(name))return false;
      // Cursor may serialize the same YAML scalar with quotes, notably for
      // names beginning with '#'. Compare only exact scalar encodings.
      const names=front[1].split(/\r?\n/).filter(line=>/^name:\s/.test(line));
      const encodings=['name: '+name,'name: '+JSON.stringify(name),
        "name: '"+name.replace(/'/g,"''")+"'"];
      return names.length===1&&encodings.includes(names[0])&&
        md.slice(front[0].length).trim()===plan.trim();
    }catch{return false}
  });
  return matches.length===1?matches[0]:null;
}
function selectPlanArtifact(files,transcriptPath,token,{requireCreatePlan=false}={}){
  if(files.length===1&&!requireCreatePlan)return files[0];
  if(!files.length||!transcriptPath)return null;
  return selectPlanArtifactFromRows(files,rows(transcriptPath),token,{requireCreatePlan});
}
function selectBoundPlan(files,{workspace,conversationId,generationId,token}){
  if(files.length<=1)return files.length===1?files[0]:null;
  if(!workspace||!conversationId||!generationId)return null;
  const responseFile=path.join(traceRoot,path.win32.basename(workspace),conversationId,'responses.jsonl');
  const responses=rows(responseFile).filter(r=>r.conversation_id===conversationId&&
    r.generation_id===generationId&&r.text===''&&typeof r.transcript_path==='string');
  if(responses.length!==1)return null;
  const transcript=responses[0].transcript_path;
  if(path.win32.basename(transcript).toLowerCase()!==conversationId.toLowerCase()+'.jsonl'||
     path.win32.basename(path.win32.dirname(transcript)).toLowerCase()!==conversationId.toLowerCase())return null;
  return selectPlanArtifact(files,transcript,token);
}
function submissionTime(dispatch,token,task){
 // A recovered receipt is written after the original response. Use only the
 // original confirmed journal time, with its immutable hash and task binding.
 let observedAt=dispatch.updated_at;
 if(dispatch.recovery?.kind==='CONFIRMED_UI_JOURNAL_AND_TERMINAL_PLAN'){
   try{
     const journalFile=dispatch.transport_journal,j=json(journalFile);
     if(!j||hash(journalFile)!==dispatch.recovery.journal_sha256||j.state!=='CONFIRMED'||
        j.task_token!==token||j.task_id!==task.task_id||j.requested_mode!=='Plan'||
        j.verified_mode!=='Plan'||j.confirmation!=='UNIQUE_CHAT_TOKEN_VISIBLE')return null;
     observedAt=j.confirmed_at;
   }catch{return null}
 }
 return observedAt||null;
}
// Cursor can write the Plan with its native Write tool and then emit a
// nonempty summary. Bind only the unique successful turn and exact file bytes
// (allowing the editor's single trailing newline normalization).
function nativeWrittenPlan(tx,responses,token,plansRoot){
 const text=x=>(x.message?.content||[]).filter?.(y=>y.type==='text').map(y=>y.text||'').join('')||'';
 const normalize=s=>s.replace(/\r\n/g,'\n').replace(/\n$/,'');
 const matches=[];
 for(const response of responses){
  if(typeof response.text!=='string'||!response.text)continue;
  const hits=tx.map((x,i)=>x.role==='assistant'&&text(x)===response.text?i:-1).filter(i=>i>=0);
  if(hits.length!==1)continue;
  const end=tx.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
  if(end?.type!=='turn_ended'||end.status!=='success')continue;
  let start=hits[0]-1;while(start>=0&&tx[start].type!=='turn_ended')start--;
  const writes=tx.slice(start+1,hits[0]).flatMap(x=>(x.message?.content||[]).filter?.(y=>
   y.type==='tool_use'&&y.name==='Write'&&typeof y.input?.path==='string'&&
   path.resolve(path.dirname(y.input.path))===path.resolve(plansRoot)&&y.input.path.endsWith('.plan.md')&&
   typeof y.input.contents==='string'&&y.input.contents.includes(token))||[]);
  if(writes.length!==1)continue;
  const file=path.resolve(writes[0].input.path);
  const mutations=tx.flatMap(x=>(x.message?.content||[]).filter?.(y=>y.type==='tool_use'&&
   ['Write','StrReplace'].includes(y.name)&&typeof y.input?.path==='string'&&path.resolve(y.input.path)===file)||[]);
  try{
   const st=fs.lstatSync(file),body=fs.readFileSync(file,'utf8');
   if(mutations.length===1&&st.isFile()&&!st.isSymbolicLink()&&st.size<=200000&&
      normalize(body)===normalize(writes[0].input.contents))matches.push({response,file});
  }catch{}
 }
 return matches.length===1?matches[0]:null;
}
function probe(token,transcriptPath,{confirmedDispatch=null}={}){
  if(!/^[A-Za-z0-9_.:-]{8,}$/.test(token||'')||!transcriptPath)return null;
  const task=json(path.join(root,'tasks',token+'.json'));
  const dispatch=json(path.join(root,'dispatches',token+'.json'))||confirmedDispatch;
  if(task?.mode!=='Plan'||dispatch?.status!=='SUBMITTED'||
     dispatch?.task_token!==token||dispatch?.verified_mode!=='Plan'||
     dispatch?.requested_mode!=='Plan'||!task.workspace)return null;
  const tx=rows(transcriptPath),last=tx[tx.length-1];
  if(last?.type!=='turn_ended'||last?.status!=='success')return null;
  if(!tx.some(x=>x?.role==='user'&&JSON.stringify(x.message||{}).includes(token)))return null;
  const conv=path.basename(path.dirname(transcriptPath));
  if(!/^[0-9a-f-]{36}$/.test(conv))return null;
  const project=path.win32.basename(task.workspace);
  const traceDir=path.join(traceRoot,project,conv);
  const responses=rows(path.join(traceDir,'responses.jsonl'));
  const observedAt=submissionTime(dispatch,token,task);
  if(!observedAt)return null;
  const sent=Date.parse(observedAt||'');
  if(!Number.isFinite(sent))return null;
  const eligible=responses.filter(x=>x?.conversation_id===conv&&Date.parse(x.timestamp||'')>=sent);
  const empty=eligible.filter(x=>x.text==='');
  const written=empty.length===0?nativeWrittenPlan(tx,eligible,token,plansDir):null;
  if(empty.length!==1&&!written)return null;
  const response=written?.response||empty[0];
  const respTime=Date.parse(response.timestamp||'');
  if(!Number.isFinite(respTime)||!response.generation_id)return null;
  if(!response.transcript_path||
     path.win32.normalize(response.transcript_path).toLowerCase()!==path.win32.normalize(transcriptPath).toLowerCase())return null;
  const handoffDir=path.join(traceDir,'handoffs');
  let handoffs=[];try{handoffs=fs.readdirSync(handoffDir).filter(n=>n.endsWith('.md')).map(n=>path.join(handoffDir,n))}catch{return null}
  const hs=handoffs.filter(p=>{
    try{const md=fs.readFileSync(p,'utf8');return table(md,'Conversation ID')===conv&&
      table(md,'Generation ID')===response.generation_id}catch{return false}
  });
  if(hs.length!==1)return null;
  let plans=[];try{plans=fs.readdirSync(plansDir).filter(n=>n.endsWith('.plan.md')).map(n=>path.join(plansDir,n))}catch{return null}
  const valid=plans.filter(p=>{
    try{
      const m=fs.statSync(p).mtimeMs;
      if(m<sent||m>respTime+60000)return false;
      const md=fs.readFileSync(p,'utf8');
      return md.includes(token)&&md.includes('isProject: false');
    }catch{return false}
  });
  const plan=written?(valid.some(p=>path.resolve(p)===written.file)?written.file:null):
   selectPlanArtifact(valid,transcriptPath,token,{requireCreatePlan:true});
  if(!plan)return null;
  return {type:'CURSOR_PLAN_ARTIFACT',task_token:token,
    conversation_id:conv,generation_id:response.generation_id,project,
    workspace:task.workspace,transcript_path:transcriptPath,
    response_path:path.join(traceDir,'responses.jsonl'),
    response_time:response.timestamp,response_sha256:crypto.createHash('sha256').update(response.text).digest('hex').toUpperCase(),
    handoff_path:hs[0],handoff_sha256:hash(hs[0]),
    plan_path:plan,plan_sha256:hash(plan),plan_bytes:fs.statSync(plan).size,
    verified_mode:'Plan',token_in_plan:true,final_response_empty:!written,...(written?{native_write_verified:true}:{})};
}
function probeUnboundTypoPlan(token,transcriptPath,{confirmedDispatch=null,expectedTaskId=null,
  expectedPlanToken=null,dataRoot=root,traceRoot:customTraceRoot=require('./paths.js').TRACE_ROOT,plansDir:customPlansDir=plansDir}={}){
  if(!TOKEN_RE.test(token||'')||!transcriptPath)return null;
  const taskFile=path.join(dataRoot,'tasks',token+'.json');
  const task=json(taskFile);
  const dispatch=json(path.join(dataRoot,'dispatches',token+'.json'))||confirmedDispatch;
  if(!task||task.task_token!==token||task.mode!=='Plan'||task.mutation!=='READ_ONLY'||
     typeof task.workspace!=='string'||!task.workspace||typeof task.prompt!=='string')return null;
  if(expectedTaskId&&task.task_id!==expectedTaskId)return null;
  const planToken=task.prompt.match(/^PLAN_TOKEN:\s*([A-Z0-9_]+)\s*$/m)?.[1]||null;
  if(!planToken||(expectedPlanToken&&planToken!==expectedPlanToken))return null;
  try{
    if(!dispatch||dispatch.status!=='SUBMITTED'||dispatch.task_token!==token||
       dispatch.task_id!==task.task_id||dispatch.requested_mode!=='Plan'||
       dispatch.verified_mode!=='Plan'||dispatch.no_retry!==true||
       dispatch.envelope_sha256!==hash(taskFile))return null;
  }catch{return null}
  const tx=rows(transcriptPath),last=tx[tx.length-1];
  if(!tx.length||last?.type!=='turn_ended'||last?.status!=='success')return null;
 // Cursor may repeat the identical original query around its injected
 // subagent catalog. Reject any distinct user query or unknown user message.
 for(const row of tx.filter(x=>x?.role==='user')){
  const s=(row.message?.content||[]).filter(i=>i?.type==='text').map(i=>i.text||'').join('');
  const query=s.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1];
  if(query!=null){
   if(query.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
  }else if(!s.startsWith('<available_subagent_types>')&&
            s.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
 }
 const firstUser=tx.find(x=>x?.role==='user');
  const userText=(firstUser?.message?.content||[]).filter(i=>i?.type==='text').map(i=>i.text||'').join('');
  const unwrapped=userText.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||userText;
  if(!firstUser||unwrapped.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
  const conv=path.basename(path.dirname(transcriptPath));
  if(!UUID_RE.test(conv))return null;
  if(dispatch.conversation_id!=null&&dispatch.conversation_id!==conv)return null;
  if(dispatch.conversation_id==null&&dispatch.conversation_binding_pending!==true)return null;
  const observedAt=submissionTime(dispatch,token,task);
  const sent=Date.parse(observedAt||'');
  if(!observedAt||!Number.isFinite(sent))return null;
  const project=path.win32.basename(task.workspace);
  const traceDir=path.join(customTraceRoot,project,conv);
  const responsesFile=path.join(traceDir,'responses.jsonl');
  const responses=rows(responsesFile);
  const eligible=responses.filter(x=>x?.conversation_id===conv&&Date.parse(x.timestamp||'')>=sent);
  const empty=eligible.filter(x=>x.hook_event_name==='afterAgentResponse'&&x.text==='');
  if(empty.length!==1)return null;
  const response=empty[0];
  if(responses.filter(x=>x.generation_id===response.generation_id).length!==1)return null;
  const respTime=Date.parse(response.timestamp||'');
  if(!Number.isFinite(respTime)||!UUID_RE.test(response.generation_id||''))return null;
  if(!response.transcript_path||
     path.win32.normalize(response.transcript_path).toLowerCase()!==path.win32.normalize(transcriptPath).toLowerCase())return null;
  const canonWs=x=>path.win32.resolve(String(x||'').replace(/^\/(?=[a-z]:[\\/])/i,'')).replace(/[\\/]+$/,'').toLowerCase();
 if(!response.workspace_root||canonWs(response.workspace_root)!==canonWs(task.workspace))return null;
  const {matchesProfileFamily}=require('./first-hook-profile.js');
  const planProfile=task.phase_model_profiles?.plan||task.model_profile;
  if(!planProfile||!matchesProfileFamily(planProfile,response.model))return null;
  const handoffDir=path.join(traceDir,'handoffs');
  let handoffs=[];try{handoffs=fs.readdirSync(handoffDir).filter(n=>n.endsWith('.md')).map(n=>path.join(handoffDir,n))}catch{return null}
  const hs=handoffs.filter(p=>{
    try{const md=fs.readFileSync(p,'utf8');return table(md,'Conversation ID')===conv&&
      table(md,'Generation ID')===response.generation_id}catch{return false}
  });
  if(hs.length!==1)return null;
  let plans=[];try{plans=fs.readdirSync(customPlansDir).filter(n=>n.endsWith('.plan.md')).map(n=>path.join(customPlansDir,n))}catch{return null}
  const valid=[],typoByPath=new Map();
  for(const p of plans){
    try{
      const st=fs.lstatSync(p);
      if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
      if(st.mtimeMs<sent||st.mtimeMs>respTime+60000)continue;
      const md=fs.readFileSync(p,'utf8');
      if(md.includes(token))return null;
      if(!md.includes('isProject: false')||!md.includes(task.task_id)||
         md.trimEnd().split(/\r?\n/).at(-1)!=='PLAN_TOKEN: '+planToken)continue;
      const typo=extractTaskTokenTypo(md,token);
      if(typo){valid.push(p);typoByPath.set(p,typo);}
    }catch{}
  }
  if(!valid.length)return null;
  const distinctTypos=new Set([...typoByPath.values()].map(x=>x.typo_token));
  if(distinctTypos.size!==1)return null;
  const typoToken=[...distinctTypos][0];
  const plan=selectPlanArtifactFromRows(valid,tx,typoToken,{requireCreatePlan:true});
  if(!plan)return null;
  const typoInfo=typoByPath.get(plan);
  return {type:'CURSOR_UNBOUND_TYPO_PLAN_ARTIFACT',accepted:false,token_in_plan:false,
    token_match_kind:'SINGLE_CHAR_TASK_TOKEN_TYPO',original_collection_absent:true,
    task_token:token,task_id:task.task_id,plan_token:planToken,
    typo_token:typoInfo.typo_token,edit_kind:typoInfo.edit_kind,edit_index:typoInfo.edit_index,
    typo_occurrences:typoInfo.occurrences,
    conversation_id:conv,generation_id:response.generation_id,model:response.model,project,
    workspace:task.workspace,transcript_path:transcriptPath,transcript_sha256:hash(transcriptPath),
    response_path:responsesFile,response_time:response.timestamp,
    response_sha256:crypto.createHash('sha256').update(JSON.stringify(response)).digest('hex').toUpperCase(),
    handoff_path:hs[0],handoff_sha256:hash(hs[0]),
    plan_path:plan,plan_sha256:hash(plan),plan_bytes:fs.statSync(plan).size,
    verified_mode:'Plan',final_response_empty:true,create_plan_verified:true};
}
function hasExactTokenAndMissingTaskId(md,expectedToken,expectedTaskId,expectedPlanToken){
 if(typeof md!=='string'||!TOKEN_RE.test(expectedToken||'')||
    typeof expectedTaskId!=='string'||!expectedTaskId||
    typeof expectedPlanToken!=='string'||!expectedPlanToken)return false;
 if(!md.includes('isProject: false')||!md.includes(expectedToken))return false;
 if(md.trimEnd().split(/\r?\n/).at(-1)!=='PLAN_TOKEN: '+expectedPlanToken)return false;
 if(md.includes(expectedTaskId))return false;
 // Cursor may serialize the final ID separator as "_" in the task header.
 // Accept only that exact spelling, never a different or conflicting ID.
 const cut=expectedTaskId.lastIndexOf('-');
 const alternate=cut>0?expectedTaskId.slice(0,cut)+'_'+expectedTaskId.slice(cut+1):null;
 const idLabels=[...md.matchAll(/\bTASK_ID\s*:/gi)];
 const ids=[...md.matchAll(/\bTASK_ID\s*:\s*([A-Za-z0-9_-]+)/gi)];
 if(idLabels.length!==ids.length||ids.some(x=>x[1]!==alternate))return false;
 for(const m of md.matchAll(/\bTASK_TOKEN\s*:\s*([^\s`"'*]+)/gi)){
  if(m[1]!==expectedToken)return false;
 }
 return true;
}
function probeUnboundMissingTaskIdPlan(token,transcriptPath,{confirmedDispatch=null,expectedTaskId=null,
  expectedPlanToken=null,dataRoot=root,traceRoot:customTraceRoot=require('./paths.js').TRACE_ROOT,plansDir:customPlansDir=plansDir}={}){
  if(!TOKEN_RE.test(token||'')||!transcriptPath)return null;
  const taskFile=path.join(dataRoot,'tasks',token+'.json');
  const task=json(taskFile);
  const dispatch=json(path.join(dataRoot,'dispatches',token+'.json'))||confirmedDispatch;
  if(!task||task.task_token!==token||task.mode!=='Plan'||task.mutation!=='READ_ONLY'||
     typeof task.workspace!=='string'||!task.workspace||typeof task.prompt!=='string'||
     typeof task.task_id!=='string'||!task.task_id)return null;
  if(expectedTaskId&&task.task_id!==expectedTaskId)return null;
  const planToken=task.prompt.match(/^PLAN_TOKEN:\s*([A-Z0-9_]+)\s*$/m)?.[1]||null;
  if(!planToken||(expectedPlanToken&&planToken!==expectedPlanToken))return null;
  try{
    if(!dispatch||dispatch.status!=='SUBMITTED'||dispatch.task_token!==token||
       dispatch.task_id!==task.task_id||dispatch.requested_mode!=='Plan'||
       dispatch.verified_mode!=='Plan'||dispatch.no_retry!==true||
       dispatch.envelope_sha256!==hash(taskFile))return null;
  }catch{return null}
  const tx=rows(transcriptPath),last=tx[tx.length-1];
  if(!tx.length||last?.type!=='turn_ended'||last?.status!=='success')return null;
  for(const row of tx.filter(x=>x?.role==='user')){
   const s=(row.message?.content||[]).filter(i=>i?.type==='text').map(i=>i.text||'').join('');
   const query=s.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1];
   if(query!=null){
    if(query.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
   }else if(!s.startsWith('<available_subagent_types>')&&
             s.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
  }
  const firstUser=tx.find(x=>x?.role==='user');
  const userText=(firstUser?.message?.content||[]).filter(i=>i?.type==='text').map(i=>i.text||'').join('');
  const unwrapped=userText.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1]||userText;
  if(!firstUser||unwrapped.replace(/\s+/g,'')!==task.prompt.replace(/\s+/g,''))return null;
  const conv=path.basename(path.dirname(transcriptPath));
  if(!UUID_RE.test(conv))return null;
  if(dispatch.conversation_id!=null&&dispatch.conversation_id!==conv)return null;
  if(dispatch.conversation_id==null&&dispatch.conversation_binding_pending!==true)return null;
  const observedAt=submissionTime(dispatch,token,task);
  const sent=Date.parse(observedAt||'');
  if(!observedAt||!Number.isFinite(sent))return null;
  const project=path.win32.basename(task.workspace);
  const traceDir=path.join(customTraceRoot,project,conv);
  const responsesFile=path.join(traceDir,'responses.jsonl');
  const responses=rows(responsesFile);
  const eligible=responses.filter(x=>x?.conversation_id===conv&&Date.parse(x.timestamp||'')>=sent);
  const empty=eligible.filter(x=>x.hook_event_name==='afterAgentResponse'&&x.text==='');
  if(empty.length!==1)return null;
  const response=empty[0];
  if(responses.filter(x=>x.generation_id===response.generation_id).length!==1)return null;
  const respTime=Date.parse(response.timestamp||'');
  if(!Number.isFinite(respTime)||!UUID_RE.test(response.generation_id||''))return null;
  if(!response.transcript_path||
     path.win32.normalize(response.transcript_path).toLowerCase()!==path.win32.normalize(transcriptPath).toLowerCase())return null;
  const canonWs=x=>path.win32.resolve(String(x||'').replace(/^\/(?=[a-z]:[\\/])/i,'')).replace(/[\\/]+$/,'').toLowerCase();
  if(!response.workspace_root||canonWs(response.workspace_root)!==canonWs(task.workspace))return null;
  const {matchesProfileFamily}=require('./first-hook-profile.js');
  const planProfile=task.phase_model_profiles?.plan||task.model_profile;
  if(!planProfile||!matchesProfileFamily(planProfile,response.model))return null;
  const handoffDir=path.join(traceDir,'handoffs');
  let handoffs=[];try{handoffs=fs.readdirSync(handoffDir).filter(n=>n.endsWith('.md')).map(n=>path.join(handoffDir,n))}catch{return null}
  const hs=handoffs.filter(p=>{
    try{const md=fs.readFileSync(p,'utf8');return table(md,'Conversation ID')===conv&&
      table(md,'Generation ID')===response.generation_id}catch{return false}
  });
  if(hs.length!==1)return null;
  let plans=[];try{plans=fs.readdirSync(customPlansDir).filter(n=>n.endsWith('.plan.md')).map(n=>path.join(customPlansDir,n))}catch{return null}
  const valid=[];
  for(const p of plans){
    try{
      const st=fs.lstatSync(p);
      if(!st.isFile()||st.isSymbolicLink()||st.size>200000)continue;
      if(st.mtimeMs<sent||st.mtimeMs>respTime+60000)continue;
      const md=fs.readFileSync(p,'utf8');
      if(md.includes(token)&&md.includes(task.task_id))return null;
      if(hasExactTokenAndMissingTaskId(md,token,task.task_id,planToken))valid.push(p);
    }catch{}
  }
  if(!valid.length)return null;
  const plan=selectPlanArtifactFromRows(valid,tx,token,{requireCreatePlan:true});
  if(!plan)return null;
  return {type:'CURSOR_UNBOUND_MISSING_TASK_ID_PLAN_ARTIFACT',accepted:false,
    token_in_plan:true,task_id_in_plan:false,missing_kind:'MISSING_TASK_ID',
    original_collection_absent:true,
    task_token:token,task_id:task.task_id,plan_token:planToken,
    conversation_id:conv,generation_id:response.generation_id,model:response.model,project,
    workspace:task.workspace,transcript_path:transcriptPath,transcript_sha256:hash(transcriptPath),
    response_path:responsesFile,response_time:response.timestamp,
    response_sha256:crypto.createHash('sha256').update(JSON.stringify(response)).digest('hex').toUpperCase(),
    handoff_path:hs[0],handoff_sha256:hash(hs[0]),
    plan_path:plan,plan_sha256:hash(plan),plan_bytes:fs.statSync(plan).size,
    verified_mode:'Plan',final_response_empty:true,create_plan_verified:true};
}
module.exports={probe,probeUnboundTypoPlan,probeUnboundMissingTaskIdPlan,hasExactTokenAndMissingTaskId,submissionTime,selectPlanArtifact,selectPlanArtifactFromRows,selectBoundPlan,nativeWrittenPlan,singleCharTaskTokenTypo,extractTaskTokenTypo};
