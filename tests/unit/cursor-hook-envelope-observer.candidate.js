#!/usr/bin/env node
'use strict';
// Candidate observer ONLY. NOT installed in .cursor/hooks.json.
// Preserve original hook stdout/verdict/exit, log metadata-only for denied Write.
const fs=require('fs'),path=require('path'),cp=require('child_process');
const guard='D:\\Axelit\\.工作\\trae\\超级自动化学习工具\\.cursor\\hooks\\redline-guard.js';
const root=__dirname,logDir=path.join(root,'logs');
const MAX=1024*1024;
const allowedTop=new Set(['tool_name','tool_input','tool_use_id','cwd']);
const allowedInner=new Set(['file_path','path','content','contents','old_string','new_string',
 'command','target','uri','notebook_path']);
const type=v=>v===null?'null':Array.isArray(v)?'array':typeof v;
const deny=()=>{process.stdout.write(JSON.stringify({permission:'deny',user_message:'Project redline guard could not validate this mutation request; blocked conservatively',agent_message:'Controller metadata wrapper fail-closed'})+'\n');process.exitCode=1};
let bytes;
try{
 bytes=fs.readFileSync(0);
 if(bytes.length>MAX){deny();return}
}catch{deny();return}
let schema=null;
try{
 const obj=JSON.parse(bytes.toString('utf8'));
 if(obj&&typeof obj==='object'&&!Array.isArray(obj)){
  const input=obj.tool_input;
  const keys=input&&typeof input==='object'&&!Array.isArray(input)?Object.keys(input):[];
  schema={
   version:1,
   at:new Date().toISOString(),
   tool_type:obj.tool_name==='Write'?'Write':obj.tool_name==='StrReplace'?'StrReplace':'OTHER',
   top_known:Object.fromEntries(Object.entries(obj)
      .filter(([k])=>allowedTop.has(k)).map(([k,v])=>[k,type(v)])),
   top_unknown_count:Object.keys(obj).filter(k=>!allowedTop.has(k)).length,
   tool_input_type:type(input),
   recognized_input_fields:Object.fromEntries(keys.filter(k=>allowedInner.has(k))
      .map(k=>[k,type(input[k])])),
   unrecognized_input_field_count:keys.filter(k=>!allowedInner.has(k)).length,
   raw_values_written:false
  };
 }
}catch{}
let result;
try{result=cp.spawnSync(process.execPath,[guard],{input:bytes,encoding:null,
  maxBuffer:2*1024*1024,timeout:5000,windowsHide:true});
}catch{deny();return}
if(result.error||result.signal||!Buffer.isBuffer(result.stdout)||result.stdout.length===0){deny();return}
try{process.stdout.write(result.stdout)}catch{process.exitCode=1;return}
if(Buffer.isBuffer(result.stderr)&&result.stderr.length)process.stderr.write(result.stderr);
process.exitCode=typeof result.status==='number'?result.status:1;
if(process.env.CURSOR_HOOK_OBSERVE_METADATA_ONLY==='1'&&schema&&schema.tool_type==='Write'){
 try{
  const verdict=JSON.parse(result.stdout.toString('utf8'));
  if(verdict.permission==='deny'){
   const requested=process.env.CURSOR_HOOK_META_LOG||path.join(logDir,'m4-write-deny-schema.jsonl');
   fs.mkdirSync(logDir,{recursive:true});
   if(!path.isAbsolute(requested)||path.dirname(requested).toLowerCase()!==logDir.toLowerCase())
     throw Error('UNSAFE_METADATA_LOG_PATH');
   schema.verdict='deny';
   fs.appendFileSync(requested,JSON.stringify(schema)+'\n',{encoding:'utf8'});
  }
 }catch{} // Observability must never make a denied mutation turn into an allow.
}
