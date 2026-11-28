'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const token='LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008';
const root=__dirname,conv='1022898d-150f-4c30-b6ea-4c42da70e3ff',
 gen='2a595a7e-2630-44c2-9dcf-536a9903e108';
const trace=path.join(os.homedir(),'.cursor','agent-traces','超级自动化学习工具',conv);
const response=fs.readFileSync(path.join(trace,'responses.jsonl'),'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const rows=response.filter(x=>x.conversation_id===conv&&x.generation_id===gen);
if(rows.length!==1)throw Error('CONV_GENERATION_NOT_UNIQUE');
const final=rows[0],md=fs.readFileSync(path.join(trace,'LATEST_HANDOFF.md'),'utf8');
const sha=crypto.createHash('sha256').update(md).digest('hex');
if(!md.includes(conv)||!md.includes(gen)||!md.includes('TASK_TOKEN: '+token)||!md.includes('claude-opus-5-5-medium'))
 throw Error('HANDOFF_METADATA_MISMATCH');
const state=JSON.parse(fs.readFileSync(path.join(root,'state','cursor-focus-free',token+'.json'),'utf8'));
if(Date.parse(final.timestamp)<Date.parse(state.submit_intent_at))throw Error('STALE_RESPONSE');
const toolLines=fs.readFileSync(path.join(trace,'tools.jsonl'),'utf8').split(/\r?\n/).filter(Boolean).flatMap(s=>{try{return[JSON.parse(s)]}catch{return[]}});
const summarizeTool=v=>{
 let name=v.tool_name||v.name||v.tool||v.toolName||'UNKNOWN';
 return typeof name==='string'?name:'UNKNOWN';
};
const text=final.text||'',fullToken='TASK_TOKEN: '+token;
const lines=text.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
const originalContent=fs.readFileSync(path.join(root,'M4_WRITE_ENVELOPE_SAFE_REVIEW_20261009.md'),'utf8');
const out={
 schema_version:1,status:'INDEPENDENT_HANDOFF_IDENTIFIED_NOT_AUTOMATICALLY_ACCEPTED',
 task_token:token,conversation_id:conv,generation_id:gen,
 handoff_path:path.join(trace,'LATEST_HANDOFF.md'),handoff_sha256:sha,
 model:final.model,run_timestamp:final.timestamp,
 process_main_original_gui:true,reply_contains_exact_token:text.includes(fullToken),
 reply_token_is_standalone_line:lines.includes(fullToken),
 reply_last_line_is_token:lines[lines.length-1]===fullToken,
 total_tool_events:toolLines.length,tool_name_set:[...new Set(toolLines.map(summarizeTool))],
 no_write_tool_name_observed:!toolLines.some(t=>/^(write|strreplace|edit|delete|shell|bash)$/i.test(summarizeTool(t))),
 reply_claims_missing_tool_input:/tool_input.{0,30}整体缺失|tool_input.{0,30}缺失/i.test(text),
 prior_controller_report_proves_tool_call_path_string:originalContent.includes('contents:string')&&originalContent.includes('path:string'),
 root_cause_confirmed:false,dispatch_journal_state_at_review:state.state,
 review_recommendation:'NEEDS_FOLLOWUP__DIAG_REPORTED_UNVERIFIED_MISSING_ENVELOPE_HYPOTHESIS',
 timestamp:new Date().toISOString()
};
const target=path.join(root,'state','cursor-focus-free',token+'.reconciliation.json');
if(fs.existsSync(target))throw Error('RECONCILIATION_ALREADY_EXISTS');
fs.writeFileSync(target,JSON.stringify(out,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({ok:true,code:out.status,...out},null,2));
