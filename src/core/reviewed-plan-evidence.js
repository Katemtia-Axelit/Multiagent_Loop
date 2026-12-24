'use strict';
// A committed, accepted Plan is product evidence, even if its wake telemetry
// was never captured. This path does not create a hook or recipient claim.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
const check=(ok,code)=>{if(!ok)throw Error(code)};
function bytes(file,max=32*1024*1024){
 const st=fs.lstatSync(file);
 check(st.isFile()&&!st.isSymbolicLink()&&st.size<=max,'REVIEWED_PLAN_FILE_INVALID');
 return fs.readFileSync(file);
}
const json=file=>JSON.parse(bytes(file,4*1024*1024));
const workspace=x=>path.resolve(x||'').toLowerCase();
// Cursor may mark Plan todos completed after an authorized Build. Return the
// exact original bytes only when the original digest proves that sole change.
function verifiedPlanBytes(content, expectedSha, completedBuild=false) {
 const original=Buffer.isBuffer(content)?content:Buffer.from(content);
 if(sha(original)===expectedSha)return original;
 if(!completedBuild)return null;
 const text=original.toString('utf8'),front=text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
 if(!front)return null;
 const restored=Buffer.from(front.replace(/status: completed/g,'status: pending')+text.slice(front.length));
 return sha(restored)===expectedSha?restored:null;
}
function reviewedPlan({root,m,e,binding,expectedModel,completedBuild=false}){
 check(/^[A-Z0-9_]{12,110}$/.test(m.task_token||'')&&binding?.task_id===m.task_id&&
  binding.task_token===m.task_token&&binding.plan_token===m.plan_token&&
  UUID.test(binding.codex_thread_id||'')&&workspace(binding.expected_workspace)===workspace(e.workspace),
  'REVIEWED_PLAN_BINDING_INVALID');
 const file=path.join(root,'collections',m.task_token+'.json'),cbytes=bytes(file,4*1024*1024),
  c=JSON.parse(cbytes),digest=sha(cbytes),state=json(path.join(root,'state',m.task_token+'.json')),
  review=json(path.join(root,'reviews',m.task_token+'.json')),
  dispatchFile=path.join(root,'dispatches',m.task_token+'.json'),dispatch=json(dispatchFile);
 const id=c.identity,r=c.response_evidence,p=c.plan_artifact,commit=state.collection_commit;
 check(c.task_token===m.task_token&&c.envelope?.task_id===m.task_id&&c.envelope.mode==='Plan'&&
  workspace(id?.workspace)===workspace(e.workspace)&&UUID.test(id?.conversation_id||'')&&
  UUID.test(id?.generation_id||'')&&(!binding.conversation_id||binding.conversation_id===id.conversation_id)&&
  r?.conversation_id===id.conversation_id&&r.generation_id===id.generation_id&&r.model===expectedModel&&
  state.state==='CONTROLLER_READY'&&state.task_token===m.task_token&&state.collection_sha256===digest&&
  commit?.status==='COMMITTED'&&commit.task_id===m.task_id&&commit.task_token===m.task_token&&
  commit.collection_sha256===digest&&commit.transaction_id===c.collection_commit_transaction_id&&
  commit.conversation_id===id.conversation_id&&commit.generation_id===id.generation_id&&
  review.task_id===m.task_id&&review.task_token===m.task_token&&review.decision==='ACCEPTED'&&
  review.collection_sha256===digest&&path.resolve(review.collection_path)===path.resolve(file)&&
  dispatch.status==='SUBMITTED'&&dispatch.task_id===m.task_id&&dispatch.task_token===m.task_token&&
  dispatch.conversation_id===id.conversation_id&&dispatch.verified_mode==='Plan'&&
  c.dispatch?.envelope_sha256===dispatch.envelope_sha256&&
  dispatch.envelope_sha256===sha(bytes(path.join(root,'envelopes',m.task_token+'.json'))),
  'REVIEWED_PLAN_COLLECTION_NOT_PROVEN');
 check(p?.sha256&&p.token_verified===true&&p.mode==='Plan'&&
  workspace(path.dirname(path.resolve(p.path)))===workspace(binding.plans_directory)&&
  !!verifiedPlanBytes(bytes(p.path,200000),p.sha256,completedBuild)&&
  (completedBuild||sha(bytes(c.transcript.path))===c.transcript.sha256),
  'REVIEWED_PLAN_ARTIFACT_CHANGED');
 const body=bytes(p.path,200000).toString('utf8');
 check(body.includes(m.task_id)&&body.includes(m.task_token)&&
  body.trimEnd().split(/\r?\n/).at(-1)==='PLAN_TOKEN: '+m.plan_token,
  'REVIEWED_PLAN_TOKEN_MISMATCH');
 return {conversation_id:id.conversation_id,generation_id:id.generation_id,model:r.model,
  plan_file:p.path,plan_sha256:p.sha256,collection_sha256:digest,
  source:'COMMITTED_ACCEPTED_PLAN_COLLECTION_NO_WAKE'};
}
module.exports={reviewedPlan,verifiedPlanBytes};
