'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {matchesDiagnosticReply}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const token=process.argv[2];
if(!/^CURSOR_FOCUSFREE_[A-Z0-9_]{12,100}$/.test(token||''))throw Error('INVALID_DIAGNOSTIC_TOKEN');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const file=path.join(root,'state','cursor-focus-free',token+'.json');
const j=JSON.parse(fs.readFileSync(file,'utf8'));
if(j.task_token!==token||j.state!=='AMBIGUOUS_NO_RETRY'||!j.submit_intent_at)
 throw Error('ONLY_AMBIGUOUS_UNRETRIED_JOURNAL_CAN_BE_RECONCILED');
const candidate=[];
for(const leaf of ['scratch-cursor-focusfree','scratch-cursor-focusfree-2']){
 const trace=path.join(os.homedir(),'.cursor','agent-traces',leaf);
 if(!fs.existsSync(trace))continue;
 for(const conv of fs.readdirSync(trace)){
  if(!/^[0-9a-f-]{36}$/.test(conv))continue;
  const dir=path.join(trace,conv),handoff=path.join(dir,'LATEST_HANDOFF.md'),
  responses=path.join(dir,'responses.jsonl');
  if(!fs.existsSync(handoff)||!fs.existsSync(responses))continue;
  const md=fs.readFileSync(handoff,'utf8');
  if(!md.includes('| Project | '+leaf+' |')||
     !md.includes('TASK_TOKEN: '+token))continue;
  const lines=fs.readFileSync(responses,'utf8').split(/\r?\n/).filter(Boolean);
  for(const line of lines){
   let v;try{v=JSON.parse(line)}catch{continue}
   if(v.conversation_id!==conv||!matchesDiagnosticReply(v.text,token)||
      !md.includes(v.generation_id)||Date.parse(v.timestamp)<Date.parse(j.submit_intent_at))continue;
   candidate.push({workspace:leaf,conversation_id:conv,generation_id:v.generation_id,
    response_timestamp:v.timestamp,handoff_sha256:crypto.createHash('sha256').update(md).digest('hex'),
    handoff_path:handoff});
  }
 }
}
if(candidate.length!==1)throw Error('HANDOFF_EVIDENCE_NOT_UNIQUE_'+candidate.length);
const result={schema_version:1,task_token:token,original_state:j.state,
 result:'CONFIRMED_BY_INDEPENDENT_HANDOFF',reviewed_at:new Date().toISOString(),
 original_journal:file,no_resubmission:true,evidence:candidate[0]};
const output=file+'.reconciliation.json';
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({ok:true,code:result.result,original_state:j.state,token,
 workspace:candidate[0].workspace,conversation_id:candidate[0].conversation_id,
 no_resubmission:true,output},null,2));
