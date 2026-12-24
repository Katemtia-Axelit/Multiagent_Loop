'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const quota=require('../../src/core/cursor-quota-evidence.js');
const {publish}=require('../../src/dispatcher/quota-escalation.js');

const conv='00000000-0000-4000-8000-000000000001';
const gen='00000000-0000-4000-8000-000000000002';
const gen2='00000000-0000-4000-8000-000000000003';
const plan='00000000-0000-4000-8000-000000000004';
const target='00000000-0000-4000-8000-000000000005';
const token='DOT_LEARN_1243_QUOTA_TEST_20261224';
const taskId='DOT-LEARN-1243-QUOTA-TEST-20261224';
const workspace='D:\\work\\learning';
const model='gemini-4-neon-high';
const sha='a'.repeat(64);
function write(file,data){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data))}
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'quota-test-')),traceRoot=path.join(root,'traces');
 const binding={schema_version:1,state:'ARMED',no_retry:true,phase:'BuildComplete',task_id:taskId,task_token:token,
  expected_workspace:workspace,conversation_id:conv,codex_thread_id:target,build_expected_model:model,build_plan_sha256:sha};
 write(path.join(root,'state','cursor-wake-binding.json'),binding);
 write(path.join(root,'tasks',token+'.json'),{task_id:taskId,task_token:token,workspace});
 write(path.join(root,'dispatches',token+'.json'),{task_id:taskId,task_token:token,workspace,status:'SUBMITTED',no_retry:true});
 write(path.join(root,'state','cursor-build-invocations',token+'.json'),{task_id:taskId,task_token:token,workspace,
  conversation_id:conv,plan_generation_id:plan,expected_model:model,plan_sha256:sha,status:'BUILD_CLICK_SUBMITTED',
  no_retry:true,submitted_at:'2026-12-24T05:00:00Z'});
 const journal=path.join(traceRoot,'learning',conv,'responses.jsonl');
 fs.mkdirSync(path.dirname(journal),{recursive:true});
 const row={hook_event_name:'afterAgentResponse',conversation_id:conv,generation_id:gen,model,
  workspace_root:'/D:/work/learning',timestamp:'2026-12-24T08:02:09Z',
  text:'密钥额度已用尽，请续费后使用 (1798099309589-16ee6ce2)'};
 const set=rows=>fs.writeFileSync(journal,rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
 set([row,{...row,generation_id:gen2,timestamp:'2026-12-24T08:03:10Z'}]);
 return {root,traceRoot,row,set,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('only exact pinned build quota responses are observed and notified once',()=>{
 const f=fixture();try{
  const r=quota.observe(f.root,token,f);assert.equal(r.code,'QUOTA_EXHAUSTED_OBSERVED');assert.equal(r.observations.length,2);
  assert.equal(r.observations[0].error_category,'QUOTA_EXHAUSTED');assert.equal(r.observations[0].no_retry,true);
  let calls=0;
  const options={...f,publish:(item,file)=>{calls++;return publish(item,file,{dataRoot:f.root,traceRoot:f.traceRoot,
   verifyTarget:()=>({ok:true}),postComment:(repo,n)=>({ok:true,comment_id:123,url:'https://github.com/'+repo+'/pull/'+n+'#issuecomment-123'})})}};
  assert.deepEqual(quota.cycle(f.root,options),{observed:2,written:2,published:1,code:'QUOTA_EXHAUSTED_OBSERVED'});
  assert.equal(quota.cycle(f.root,options).published,0);assert.equal(calls,1);
  assert.equal(fs.existsSync(quota.observationPath(f.root,r.observations[0])),true);
 }finally{f.cleanup()}
});
test('quotes, wrong identity, stale responses and later normal output do not trigger quota recovery',()=>{
 const f=fixture();try{
  f.set([{...f.row,text:'Quoted: '+f.row.text},{...f.row,model:'other'},
   {...f.row,workspace_root:'/D:/other'},{...f.row,conversation_id:target},
   {...f.row,generation_id:plan},{...f.row,timestamp:'2026-12-24T04:00:00Z'}]);
  assert.equal(quota.observe(f.root,token,f).observations.length,0);
  f.set([f.row,{...f.row,generation_id:gen2,timestamp:'2026-12-24T09:00:00Z',text:'Completed'}]);
  assert.equal(quota.observe(f.root,token,f).code,'QUOTA_NOT_CURRENT_NO_SEND');
 }finally{f.cleanup()}
});
test('later bound tool activity supersedes an old quota error without claiming completion',()=>{
 const f=fixture();try{
  const file=path.join(f.traceRoot,'learning',conv,'tools.jsonl');
  const tool={hook_event_name:'postToolUse',project:'learning',conversation_id:conv,
   generation_id:target,transcript_path:'C:/Users/test/'+conv+'.jsonl',timestamp:'2026-12-24T09:00:00Z'};
  fs.writeFileSync(file,JSON.stringify({...tool,conversation_id:gen})+'\n');
  assert.equal(quota.observe(f.root,token,f).code,'QUOTA_EXHAUSTED_OBSERVED');
  fs.writeFileSync(file,JSON.stringify(tool)+'\n');
  const r=quota.observe(f.root,token,f);
  assert.equal(r.code,'QUOTA_SUPERSEDED_BY_LATER_ACTIVITY_NO_SEND');assert.deepEqual(r.observations,[]);
  let sends=0;assert.equal(quota.cycle(f.root,{...f,publish:()=>{sends++}}).published,0);assert.equal(sends,0);
  f.set([f.row,{...f.row,generation_id:gen2,timestamp:'2026-12-24T10:00:00Z'}]);
  const newer=quota.observe(f.root,token,f);
  assert.equal(newer.observations.length,1);assert.equal(newer.observations[0].generation_id,gen2);
 }finally{f.cleanup()}
});
