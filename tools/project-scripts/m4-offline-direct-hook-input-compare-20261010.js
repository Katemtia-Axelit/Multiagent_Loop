'use strict';
/* Controlled offline simulation of stdin to the unmodified redline guard. */
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const root='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const guard=path.join(root,'.cursor','hooks','redline-guard.js');
const hooks=path.join(root,'.cursor','hooks.json');
const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const original=[digest(guard),digest(hooks)];
const target=path.join(root,'tests','characterize','test_m4_agent_prompts_contract.py');
const fixtures=[
 ['CURRENT_TOOL_SHAPE',{tool_name:'Write',tool_input:{file_path:target,content:'synthetic-not-written'},cwd:root},'allow'],
 ['LEGACY_TOOL_SHAPE',{tool_name:'Write',tool_input:{path:target,contents:'synthetic-not-written'},cwd:root},'allow'],
 ['MISSING_INPUT',{tool_name:'Write',tool_input:{},cwd:root},'deny'],
 ['STRING_INPUT',{tool_name:'Write',tool_input:'not-object',cwd:root},'deny'],
 ['PATH_ONLY_AT_TOP',{tool_name:'Write',path:target,contents:'synthetic-not-written',cwd:root},'deny'],
 ['NO_TOOL_NAME',{tool_input:{path:target,contents:'synthetic-not-written'},cwd:root},'deny']
];
const result=fixtures.map(([id,stdin,want])=>{
 const start=Date.now();
 const proc=cp.spawnSync(process.execPath,[guard],{cwd:root,input:JSON.stringify(stdin),
  encoding:'utf8',windowsHide:true,timeout:4800,maxBuffer:131072});
 let permission='invalid',reason='unknown';
 try{const reply=JSON.parse(proc.stdout||'{}');permission=reply.permission||'invalid';reason=
 (reply.agent_message||reply.user_message||'').includes('missing required input')?
 'MISSING_REQUIRED_INPUT':permission==='allow'?'ALLOWED':'OTHER_DENY';}catch{}
 return {case:id,expect:want,actual:permission,match:permission===want,
  duration_ms:Date.now()-start,exit:proc.status,error:proc.error?.code||null,
  reason_class:reason};
});
const hashesUnchanged=original[0]===digest(guard)&&original[1]===digest(hooks);
const fileStillAbsent=!fs.existsSync(target);
const ok=result.every(x=>x.match&&!x.error)&&hashesUnchanged&&fileStillAbsent;
console.log(JSON.stringify({ok,code:'M4_OFFLINE_DIRECT_HOOK_INPUT_COMPARISON',
 result,guard_unchanged:hashesUnchanged,deliverable_not_created:fileStillAbsent,
 raw_real_pretooluse_input_not_observed:true,no_production_changes:true},null,2));
if(!ok)process.exitCode=1;
