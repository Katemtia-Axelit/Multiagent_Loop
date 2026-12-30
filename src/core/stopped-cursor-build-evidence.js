'use strict';
// Archive-only proof for an operator-stopped Cursor Build with no formal click
// invocation. This does not establish delivery or authorize another execution.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cp=require('node:child_process');
const {TRACE_ROOT,PROJECTS_ROOT}=require('./paths.js');
const {reviewedPlan}=require('./reviewed-plan-evidence.js');
const {matchesProfileFamily}=require('./first-hook-profile.js');
function canonicalWorkspacePath(value){
 if(typeof value!=='string'||!value.trim())return null;
 const m=value.match(/^\/([a-z]):[\\/](.*)$/i);
 return path.resolve(m?m[1]+':\\'+m[2].replace(/[\\/]+/g,'\\'):value).toLowerCase();
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const check=(v,c)=>{if(!v)throw Error('STOPPED_CURSOR_BUILD_'+c)};
function bytes(f,max=32*1024*1024){
 const s=fs.lstatSync(f);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=max,'FILE_INVALID');
 return fs.readFileSync(f);
}
const json=f=>JSON.parse(bytes(f,4*1024*1024).toString('utf8').replace(/^\u0000+/,''));
const rows=f=>bytes(f).toString('utf8').split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s.replace(/^\uFEFF/,'')));
const text=x=>(x.message?.content||[]).filter(y=>y.type==='text').map(y=>y.text||'').join('');
function proveStoppedCursorBuild(root,lease,b,archive,{traceRoot=TRACE_ROOT,projectsRoot=PROJECTS_ROOT}={}){
 const token=lease.task_token,ws=canonicalWorkspacePath(lease.workspace_path);
 check(lease.state==='ACTIVE'&&lease.no_retry===true&&b.state==='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'&&
  b.phase==='BuildComplete'&&b.no_retry===true&&b.task_id===lease.task_id&&b.task_token===token&&
  canonicalWorkspacePath(b.expected_workspace)===ws&&UUID.test(b.conversation_id||'')&&
  UUID.test(b.build_armed_from_generation||'')&&UUID.test(b.codex_thread_id||'')&&
  archive?.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY'&&archive.task_id===b.task_id&&
  archive.task_token===token&&archive.phase==='BuildComplete'&&archive.delivery_outcome==='UNKNOWN'&&
  archive.no_retry===true&&archive.authorization?.source==='USER_DIRECT'&&
  archive.authorization?.confirmation==='USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY'&&
  archive.operator_observation?.status==='USER_CONFIRMED_STOPPED'&&
  archive.source_snapshot?.binding_sha256===archive.binding_sha256,'IDENTITY');
 const src=archive.source_snapshot?.sources||{};
 const files={task:path.join(root,'tasks',token+'.json'),
  dispatch_intent:path.join(root,'state','dispatch-auto',token+'.json'),
  runtime:path.join(root,'state','dispatch-auto-runtime',token+'.json'),
  dispatch_receipt:path.join(root,'dispatches',token+'.json'),
  worker_log:path.join(root,'logs','dispatch-workers',token+'.log')};
 for(const [k,f] of Object.entries(files)){
  const data=bytes(f,8*1024*1024);check(src[k]?.present&&src[k].size_bytes===data.length&&src[k].sha256===sha(data),'SOURCE_CHANGED');
 }
 check(!fs.existsSync(path.join(root,'state','cursor-build-invocations',token+'.json')),'INVOCATION_EXISTS');
 const claimDir=path.join(root,'state','cursor-wake-event-claims');
 if(fs.existsSync(claimDir))for(const name of fs.readdirSync(claimDir).filter(x=>x.endsWith('.json'))){
  const c=json(path.join(claimDir,name));check(c.task_token!==token||c.phase==='PlanReady','BUILD_CLAIM_EXISTS');
 }
 const m=json(path.join(root,'dispatch-plans',token+'.json')),e=json(path.join(root,'envelopes',token+'.json'));
 check(m.task_id===b.task_id&&m.task_token===token&&m.plan_token===b.plan_token&&
  canonicalWorkspacePath(e.workspace)===ws&&e.phase_write_profiles?.build?.mutation==='ALLOW','CONTRACT');
 const plan=reviewedPlan({root,m,e,binding:b,expectedModel:b.plan_expected_model,completedBuild:true});
 check(plan.generation_id===b.build_armed_from_generation&&plan.plan_sha256===b.build_plan_sha256&&
  canonicalWorkspacePath(plan.plan_file)===canonicalWorkspacePath(b.build_plan_file),'PLAN');
 const scope=e.phase_write_profiles.build.write_scope;
 check(Array.isArray(scope)&&scope.length>0&&scope.length<=100&&new Set(scope).size===scope.length&&
  scope.every(s=>typeof s==='string'&&!path.isAbsolute(s)&&!s.split(/[\\/]/).includes('..')),'SCOPE');
 const trace=path.join(traceRoot,path.win32.basename(b.expected_workspace),b.conversation_id,'responses.jsonl');
 const rr=rows(trace).filter(r=>r.hook_event_name==='afterAgentResponse'&&r.conversation_id===b.conversation_id&&
  UUID.test(r.generation_id||'')&&r.generation_id!==plan.generation_id&&
  canonicalWorkspacePath(r.workspace_root)===ws&&Date.parse(r.timestamp)>=Date.parse(b.build_armed_at)&&
  matchesProfileFamily(e.phase_model_profiles.build,r.model)&&
  r.model.toLowerCase().split(/[^a-z0-9]+/).includes(e.phase_model_profiles.build.reasoning==='Extra High'?'xhigh':e.phase_model_profiles.build.reasoning.toLowerCase())&&typeof r.text==='string'&&r.text.includes(token));
 check(rr.length===1,'RESPONSE_NOT_UNIQUE');
 const r=rr[0],tx=fs.realpathSync(r.transcript_path),pr=fs.realpathSync(projectsRoot),rel=path.relative(pr,tx);
 check(rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)&&
  path.win32.basename(tx).toLowerCase()===b.conversation_id.toLowerCase()+'.jsonl'&&
  path.win32.basename(path.win32.dirname(tx)).toLowerCase()===b.conversation_id.toLowerCase(),'TRANSCRIPT_PATH');
 const transcript=rows(tx),hits=transcript.map((x,i)=>x.role==='assistant'&&text(x)===r.text?i:-1).filter(i=>i>=0);
 const prompts=transcript.map((x,i)=>x.role==='user'&&text(x).includes(token)&&text(x).includes(b.plan_token)&&
  text(x).includes(b.task_id)&&scope.every(s=>text(x).includes(s))?i:-1).filter(i=>i>=0);
 check(hits.length===1&&prompts.length===1&&prompts[0]<hits[0],'PROMPT_AMBIGUOUS');
 const end=transcript.slice(hits[0]+1).find(x=>x.type==='turn_ended'||x.role==='assistant'||x.role==='user');
 check(end?.type==='turn_ended'&&end.status==='success','TERMINAL');
 const real=fs.realpathSync.native(lease.workspace_path);
 const git=(...args)=>cp.execFileSync('git',['-C',real,...args],{encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:4*1024*1024});
 check(canonicalWorkspacePath(fs.realpathSync.native(git('rev-parse','--show-toplevel').trim()))===
  canonicalWorkspacePath(real),'REPO_ROOT');
 const head=git('rev-parse','HEAD').trim(),entries=git('status','--porcelain=v1','-z','--untracked-files=all').split('\0').filter(Boolean);
 const artifacts=[];let total=0;
 for(const line of entries){
  const status=line.slice(0,2),name=line.slice(3);
  check(!/[RC]/.test(status)&&(scope.includes(name)||name==='.cursor/hooks.json'),'UNEXPECTED_CHANGE');
  const f=path.join(real,name),resolved=fs.realpathSync(f),relative=path.relative(real,resolved);
  check(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative),'ARTIFACT_PATH');
  const data=bytes(f,4*1024*1024);total+=data.length;check(total<=16*1024*1024,'ARTIFACT_LIMIT');
  if(name==='.cursor/hooks.json'){
   const h=JSON.parse(data.toString('utf8'));
   check(h.hooks?.preToolUse?.some(x=>x.command==='node .cursor/hooks/redline-guard.js'&&x.failClosed===true),'GUARD_CONFIG');
  }
  artifacts.push({path:name,status,sha256:sha(data),bytes_base64:data.toString('base64')});
 }
 check(scope.every(s=>artifacts.some(a=>a.path===s)),'SCOPE_INCOMPLETE');
 return {kind:'STOPPED_CURSOR_BUILD_ARCHIVE_ONLY_NO_RETRY',task_id:b.task_id,task_token:token,
  conversation_id:b.conversation_id,generation_id:r.generation_id,model:r.model,response_at:r.timestamp,terminal_status:'SUCCESS',plan_sha256:plan.plan_sha256,
  plan_collection_sha256:plan.collection_sha256,response_sha256:sha(JSON.stringify(r)),
  transcript_sha256:sha(bytes(tx)),terminal_sha256:sha(JSON.stringify(end)),workspace_head:head,
  artifacts,delivery_outcome:'UNKNOWN',no_retry:true};
}
module.exports={proveStoppedCursorBuild};
