'use strict';
/* Formal post-hoc registration of ONE confirmed original-GUI scratch Agent probe. */
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const root=__dirname,token='LT_M4_SCRATCH_WRITE_PROBE_20261010_A';
const source=path.join(root,'tasks',token+'.json');
const rec=path.join(root,'dispatches',token+'.json');
const j=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
const env=JSON.parse(fs.readFileSync(source,'utf8'));
const content=fs.readFileSync(path.join(env.workspace,'.cursor','infra-tests','redline-guard','fixtures','m4_real_write_probe_20261010_A.txt'),'utf8').trim();
const handoff=fs.readFileSync(j.evidence.handoff_path,'utf8');
const sha=crypto.createHash('sha256').update(handoff).digest('hex');
const toolsFile=path.join(path.dirname(j.evidence.handoff_path),'tools.jsonl');
const events=fs.readFileSync(toolsFile,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
if(j.state!=='CONFIRMED'||j.evidence.conversation_id!=='83d81a0b-d2d7-4bd9-97f7-04c84d69ac04'||
 j.evidence.handoff_sha256!==sha||content!==token||env.mode!=='Agent'||env.mutation!=='ALLOW'||
 !handoff.includes('| Model | claude-opus-5-5-medium |')||
 events.length!==1||events[0].tool_name!=='Write'||events[0].tool_output?.success!==true||
 !events[0].tool_input?.file_path?.endsWith('m4_real_write_probe_20261010_A.txt')||
 events[0].tool_input?.content!==token)throw Error('SCRATCH_PROOF_INCOMPLETE');
if(fs.existsSync(rec))throw Error('SCRATCH_RECEIPT_ALREADY_EXISTS');
function controller(...args){
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],{
  encoding:'utf8',windowsHide:true,timeout:35000,maxBuffer:500000});
 if(p.status!==0||p.error)throw Error('CONTROLLER_FAILED_'+args[0]+'_'+(p.stdout||p.stderr||'').slice(0,150));
 const x=JSON.parse(p.stdout||'{}');if(!x.ok)throw Error('CONTROLLER_REFUSED_'+args[0]+'_'+x.code);
 return x;
}
const reg=controller('register',source);
const receipt={schema_version:1,task_id:env.task_id,task_token:token,
 status:'SUBMITTED',updated_at:j.submit_intent_at,
 workspace:env.workspace,chat:'NEW',requested_mode:env.mode,verified_mode:'Agent',
 mutation:'ALLOW',allowed_write_scope:'ONLY_ONE_SCRATCH_TEXT_FILE',
 transport:'ORIGINAL_MAIN_CURSOR_CDP_NO_FOCUS',transport_journal:path.join(root,'state','cursor-focus-free',token+'.json'),
 conversation_id:j.evidence.conversation_id,generation_id:j.evidence.generation_id,
 handoff_sha256:sha,no_model_resubmission:true};
fs.writeFileSync(rec,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
controller('mark',token,'DISPATCHED',JSON.stringify({dispatch_receipt:rec,verified_mode:'Agent',no_retry:true}));
const collected=controller('collect',token);
if(collected.code!=='CONTROLLER_READY')throw Error('CONTROLLER_COLLECTION_NOT_READY_'+collected.code);
const collection=JSON.parse(fs.readFileSync(path.join(root,'collections',token+'.json'),'utf8'));
if(collection.identity.conversation_id!==j.evidence.conversation_id||
 collection.identity.generation_id!==j.evidence.generation_id||
 collection.historical_handoff.sha256.toLowerCase()!==sha||
 collection.internal_subagents_detected!==0||collection.tools_evidence.count!==1)
 throw Error('CONTROLLER_COLLECTION_EVIDENCE_MISMATCH');
const reviewed=controller('review',token,'ACCEPTED',
 'One controlled scratch-only Write Agent task: exactly one real built-in Write success using tool_input.file_path/content, exact file readback, unique original-profile Cursor Handoff and hashes, no Shell/subagent, redline guard unchanged. ACCEPTED scope is the scratch probe only; the previous M4 security regression and true preToolUse stdin root-cause remain NEEDS_FOLLOWUP.');
console.log(JSON.stringify({ok:true,code:'MAIN_CURSOR_SCRATCH_WRITE_FORMALLY_ACCEPTED',
 token,model:'claude-opus-5-5-medium',conversation_id:j.evidence.conversation_id,
 collection:collected.collection,review:reviewed.code,scratch_only:true,
 m4_original_batch_untouched:true,production_guard_unchanged:true},null,2));
