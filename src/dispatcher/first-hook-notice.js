'use strict';
// Reuse the authorized Dispatcher system-event route. No prompt or response text is published.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const first=require('../core/first-hook-profile.js');
const {ingestEnvelope}=require('./message-store.js');
const {publishSystemEvent}=require('./system-event-outbox.js');
const {INFRA,messageRoute}=require('../core/dispatcher-notification-route.js');
function destinationForTask(taskId){
 const id=typeof taskId==='string'?taskId.toUpperCase().replace(/-/g,'_'):'';
 if(/^DOT_LEARN_\d{1,4}_[A-Z0-9_]+$/.test(id)){
  const match=/^DOT_LEARN_(\d{1,4})_/.exec(id);
  return {repo:INFRA,issue:86,default_pr:125,project_id:'Multiagent_Loop'};
 }
 return {repo:INFRA,issue:125,default_pr:125,project_id:'Multiagent_Loop'};
}

function id(seed){
 const b=crypto.createHash('sha256').update(seed).digest().subarray(0,16);
 b[6]=(b[6]&15)|0x50;b[8]=(b[8]&63)|0x80;
 const h=b.toString('hex');return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
function notifyFirstHook(root,b,phase,conversationId,generationId,options={}){
 try{
  const e=JSON.parse(fs.readFileSync(path.join(root,'envelopes',b.task_token+'.json'),'utf8'));
  const m={task_id:b.task_id,task_token:b.task_token,plan_token:b.plan_token};
  const p=first.reviewEvidence({root,traceRoot:options.traceRoot,m,e,b,phase,conversationId,generationId,inspectOnly:true});
  const messageId=id(['first-hook-review',b.task_token,phase,conversationId,generationId,p.evidence_sha256].join(':'));
  const body=JSON.stringify({schema_version:1,event_type:p.familyMatches?'FIRST_HOOK_REVIEW_REQUIRED':'FIRST_HOOK_MODEL_MISMATCH',task_id:b.task_id,task_token:b.task_token,
   phase,conversation_id:conversationId,generation_id:generationId,model:p.model,
   profile_sha256:first.profileHash(p.profile),evidence_sha256:p.evidence_sha256,
   candidate_sha256:first.sha(JSON.stringify(p.candidate)),wake_send_state:'NOT_SENT',
   recommended_action:p.familyMatches?'INSPECT_FIRST_HOOK_AND_REVIEW':'PRESERVE_AND_REVIEW_MODEL_MISMATCH'});
  const dest=destinationForTask(b.task_id);
  const accepted=(options.ingest||ingestEnvelope)({schema_version:1,message_id:messageId,kind:'system_event',
   source:{role:'runner',id:'cursor-hook-wake-consumer'},target:{role:'dot',id:'main-controller'},
   project_id:'Multiagent_Loop',task_id:b.task_id,body},{dataRoot:root});
  if(!accepted.ok)return {code:'FIRST_HOOK_NOTICE_INGEST_FAILED_NO_SEND'};
  const route=messageRoute({schema_version:1,kind:'system_event',message_id:messageId,
   project_id:dest.project_id,task_id:b.task_id,
   source:{role:'runner',id:'cursor-hook-wake-consumer'},target:{role:'dot',id:'main-controller'},body},
   dest.repo,dest.default_pr);
  if(!route)return {code:'FIRST_HOOK_NOTICE_ROUTE_UNVERIFIED_NO_SEND',message_id:messageId};
  const sent=(options.publish||publishSystemEvent)(messageId,dest.repo,dest.default_pr,{dataRoot:root});
  return {code:sent.code||'FIRST_HOOK_NOTICE_UNKNOWN_NO_RETRY',message_id:messageId,
   comment_id:sent.comment_id||null,target_repo:dest.repo,target_pr:dest.default_pr};
 }catch(error){return {code:'FIRST_HOOK_NOTICE_EVIDENCE_NOT_READY_NO_SEND',
  reason:String(error.message||error).match(/^[A-Z0-9_]+/)?.[0]||'EVIDENCE_UNAVAILABLE'};}
}
module.exports={notifyFirstHook};
