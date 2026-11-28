'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const token='CURSOR_FOCUSFREE_CDP_PROBE_20261009_A';
const journal=path.join(__dirname,'state','cursor-focus-free','cdp-'+token+'.json');
const dir=path.join(process.env.USERPROFILE,'.cursor','agent-traces','scratch-cursor-focusfree');
const read=p=>fs.readFileSync(p,'utf8');
const j=JSON.parse(read(journal));
if(!['SUBMITTING','AMBIGUOUS_NO_RETRY'].includes(j.state)||![true,'POSSIBLE'].includes(j.submit_performed))throw Error('JOURNAL_NOT_RECONCILABLE');
const matches=[];
for(const name of fs.readdirSync(dir)){
 const d=path.join(dir,name);
 if(!fs.statSync(d).isDirectory())continue;
 const handoff=path.join(d,'LATEST_HANDOFF.md'),response=path.join(d,'responses.jsonl');
 if(!fs.existsSync(handoff)||!fs.existsSync(response))continue;
 const md=read(handoff);
 const rows=read(response).split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
 const qualified=rows.filter(x=>x.text?.trim()==='RESULT: OK\nTASK_TOKEN: '+token);
 if(qualified.length!==1||!md.includes('TASK_TOKEN: '+token))continue;
 const responseRow=qualified[0];
 const started=Date.parse(j.submit_intent_at||j.prepared_at),finished=Date.parse(responseRow.timestamp);
 if(!Number.isFinite(started)||!Number.isFinite(finished)||finished<started)throw Error('RESPONSE_PREDATES_SUBMIT');
 const conv=String(responseRow.conversation_id),gen=String(responseRow.generation_id);
 if(conv!==name||!md.includes(conv)||!md.includes(gen))throw Error('HANDOFF_IDENTITY_MISMATCH');
 if(!md.includes('| Project | scratch-cursor-focusfree |'))throw Error('WRONG_PROJECT');
 matches.push({conversation_id:conv,generation_id:gen,response_time:responseRow.timestamp,
   handoff_sha256:crypto.createHash('sha256').update(md).digest('hex'),handoff_path:handoff});
}
if(matches.length!==1)throw Error('HANDOFF_AMBIGUOUS_OR_MISSING_'+matches.length);
const current=JSON.parse(read(journal));
if(!['SUBMITTING','AMBIGUOUS_NO_RETRY'].includes(current.state))throw Error('JOURNAL_CHANGED');
const next={schema_version:1,token,original_state:current.state,
  result:'CONFIRMED_BY_INDEPENDENT_HANDOFF',reviewed_at:new Date().toISOString(),
  confirmation:'MATCHING_EXACT_RESPONSE_AND_HISTORICAL_HANDOFF',
  evidence:matches[0],no_retry:true};
const target=journal+'.reconciliation.json';
fs.writeFileSync(target,JSON.stringify(next,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({ok:true,code:'REAL_CURSOR_BACKGROUND_CDP_HANDOFF_CONFIRMED',token,
 journal_state:current.state,reconciliation:next.result,exact_handoff:true,unique_conversation:true,
 generation_id:matches[0].generation_id,model_response_after_submit:true},null,2));
