'use strict';
// A controller correction is separate from the original review and Plan.
// It can constrain only files already authorized by the original contract.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readEffectiveAgyPlan,readEffectiveAgyDispatch}=require('./agy-public-plan-recovery.js');
const {scanPromptSecrets,isValidUuid,isValidLocalInvocationId}=require('./agy-cli-contract.js');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const check=(ok,code)=>{if(!ok)throw Error(code)};
function bytes(file,max=200000){
 const s=fs.lstatSync(file);
 check(s.isFile()&&!s.isSymbolicLink()&&s.size<=max,'AGY_SUPPLEMENT_FILE_INVALID');
 return fs.readFileSync(file);
}
const json=file=>JSON.parse(bytes(file,4*1024*1024));
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&
 path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const recordPath=(root,token)=>path.join(root,'state','agy-plan-supplements',token+'.json');
function evidence({root,m,e,binding}){
 const t=m.task_token;
 check(/^[A-Z0-9_]{12,110}$/.test(t||'')&&e.executor==='agy-cli'&&e.mode==='Plan'&&
  m.build_mutation==='ALLOW'&&!m.build_scope_policy&&Array.isArray(m.build_allowed_write_files)&&
  m.build_allowed_write_files.length>0&&new Set(m.build_allowed_write_files).size===m.build_allowed_write_files.length&&
  binding?.executor==='agy-cli'&&binding.state==='ARMED'&&binding.no_retry===true&&
  ['PlanReady','BuildComplete'].includes(binding.phase)&&binding.task_id===m.task_id&&
  binding.task_token===t&&binding.plan_token===m.plan_token&&samePath(binding.expected_workspace,e.workspace),
  'AGY_SUPPLEMENT_BINDING_INVALID');
 const file=dir=>path.join(root,dir,t+'.json');
 const journal=readEffectiveAgyPlan(root,t,m);
 const cb=bytes(file('collections'),4*1024*1024),c=JSON.parse(cb),collectionSha=sha(cb);
 const rb=bytes(file('reviews'),4*1024*1024),review=JSON.parse(rb);
 const state=json(path.join(root,'state',t+'.json')),commit=state.collection_commit;
 const dispatch=readEffectiveAgyDispatch(root,t,m),eb=bytes(file('envelopes'),4*1024*1024),envelope=JSON.parse(eb);
 const id=c.identity,r=c.response_evidence,p=c.plan_artifact;
 const scope=m.build_allowed_write_files;
 check(journal.status==='COMPLETED'&&journal.submission_state==='SUBMITTED'&&journal.no_retry===true&&
  journal.task_id===m.task_id&&journal.task_token===t&&journal.plan_token===m.plan_token&&
  samePath(journal.workspace,e.workspace)&&isValidUuid(journal.conversation_id)&&
  isValidLocalInvocationId(journal.local_invocation_id)&&binding.conversation_id===journal.conversation_id&&
  binding.plan_local_invocation_id===journal.local_invocation_id&&
  c.task_token===t&&c.executor==='agy-cli'&&c.envelope?.task_id===m.task_id&&
  id?.conversation_id===journal.conversation_id&&id.local_invocation_id===journal.local_invocation_id&&
  samePath(id.workspace,e.workspace)&&r?.model_verified===true&&r.model===binding.plan_expected_model&&
  r.conversation_id===id.conversation_id&&p?.token_verified===true&&p.mode==='Plan'&&
  samePath(p.path,journal.plan_file)&&samePath(path.dirname(p.path),binding.plans_directory)&&
  p.sha256===journal.plan_sha256&&sha(bytes(p.path))===p.sha256&&
  state.task_token===t&&state.state==='CONTROLLER_READY'&&state.collection_sha256===collectionSha&&
  commit?.status==='COMMITTED'&&commit.task_token===t&&commit.task_id===m.task_id&&
  commit.collection_sha256===collectionSha&&commit.transaction_id===c.collection_commit_transaction_id&&
  commit.conversation_id===id.conversation_id&&samePath(commit.handoff_path,p.path)&&commit.handoff_sha256===p.sha256&&
  review.task_token===t&&review.task_id===m.task_id&&review.batch_id===m.batch_id&&
  review.decision==='NEEDS_FOLLOWUP'&&review.collection_sha256===collectionSha&&samePath(review.collection_path,file('collections'))&&
  ['SUBMITTED','AGY_PUBLIC_RESULT_VERIFIED'].includes(dispatch?.status)&&dispatch.verified_mode==='Plan'&&dispatch.task_id===m.task_id&&
  dispatch.task_token===t&&dispatch.conversation_id===id.conversation_id&&dispatch.envelope_sha256===sha(eb)&&
  envelope.task_id===m.task_id&&envelope.task_token===t&&envelope.executor==='agy-cli'&&
  samePath(envelope.workspace,e.workspace)&&envelope.phase_write_profiles?.build?.mutation==='ALLOW'&&
  JSON.stringify(envelope.phase_write_profiles.build.write_scope)===JSON.stringify(scope),
  'AGY_SUPPLEMENT_EVIDENCE_MISMATCH');
 const body=bytes(p.path).toString('utf8');
 check(body.includes(m.task_id)&&body.includes(t)&&body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token,
  'AGY_SUPPLEMENT_PLAN_IDENTITY_MISMATCH');
 return {task_id:m.task_id,task_token:t,plan_token:m.plan_token,workspace:path.resolve(e.workspace),
  conversation_id:id.conversation_id,plan_local_invocation_id:journal.local_invocation_id,
  plan_sha256:p.sha256,collection_sha256:collectionSha,review_sha256:sha(rb),
  envelope_sha256:sha(eb),scope_sha256:sha(JSON.stringify(scope)),scope,body};
}
function corrections(spec,scope){
 check(spec&&Object.keys(spec).length===1&&Array.isArray(spec.corrections)&&
  spec.corrections.length>0&&spec.corrections.length<=scope.length,'AGY_SUPPLEMENT_SPEC_INVALID');
 const seen=new Set();
 for(const item of spec.corrections){
  check(item&&Object.keys(item).length===2&&scope.includes(item.path)&&!seen.has(item.path)&&
   typeof item.instruction==='string'&&item.instruction.trim().length>=12&&item.instruction.length<=2000&&
   scanPromptSecrets(item.instruction).ok,'AGY_SUPPLEMENT_SCOPE_OR_INSTRUCTION_INVALID');
  seen.add(item.path);
 }
 return spec;
}
function createSupplement(ctx,{planSha,collectionSha,reviewSha,specFile,specSha,confirmed}){
 check(confirmed===true,'AGY_SUPPLEMENT_CONFIRMATION_REQUIRED');
 const ev=evidence(ctx),{root,m,binding}=ctx;
 check(binding.phase==='PlanReady'&&!binding.build_armed_at&&
  !fs.existsSync(path.join(root,'state','agy-build-invocations',m.task_token+'.json')),
  'AGY_SUPPLEMENT_BUILD_ALREADY_ARMED_OR_SENT');
 const sb=bytes(specFile,8000);
 check(ev.plan_sha256===planSha&&ev.collection_sha256===collectionSha&&ev.review_sha256===reviewSha&&sha(sb)===specSha,
  'AGY_SUPPLEMENT_APPROVAL_HASH_MISMATCH');
 const spec=corrections(JSON.parse(sb),ev.scope);
 const {body,scope,...identity}=ev;
 const record={schema_version:1,kind:'CONTROLLER_REVIEW_SUPPLEMENT',...identity,
  spec_sha256:sha(JSON.stringify(spec)),spec,approved_at:new Date().toISOString()};
 const out=recordPath(root,m.task_token);
 fs.mkdirSync(path.dirname(out),{recursive:true});
 const fd=fs.openSync(out,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n');fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 return {stage:'AGY_PLAN_SUPPLEMENT_RECORDED',path:out,sha256:sha(bytes(out)),no_send:true};
}
function readSupplement(ctx){
 const file=recordPath(ctx.root,ctx.m.task_token);
 if(!fs.existsSync(file))return null;
 const ev=evidence(ctx),raw=bytes(file,20000),record=JSON.parse(raw),{body,scope,...identity}=ev;
 check(record.schema_version===1&&record.kind==='CONTROLLER_REVIEW_SUPPLEMENT'&&
  Object.entries(identity).every(([k,v])=>record[k]===v)&&
  record.spec_sha256===sha(JSON.stringify(record.spec)),'AGY_SUPPLEMENT_CHANGED');
 corrections(record.spec,scope);
 return {sha256:sha(raw),spec:record.spec,plan:body};
}
module.exports={createSupplement,readSupplement,recordPath,corrections,evidence};
