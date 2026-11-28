'use strict';
// Temporary OBSERVATION ONLY. Original deny/allow decision is always from unchanged guard.
// LOG NEVER includes raw stdin, path values, file contents, tool IDs or keys outside allowlist.
const fs=require('fs'),path=require('path'),cp=require('child_process');
const guard='D:\\Axelit\\.工作\\trae\\超级自动化学习工具\\.cursor\\hooks\\redline-guard.js';
const out=path.join(__dirname,'logs','m4-pretooluse-observation-20261010.jsonl');
const type=v=>v===null?'null':Array.isArray(v)?'array':typeof v;
const keys=['tool_name','tool_input','cwd','tool_use_id'];
const fields=['file_path','path','content','contents','old_string','new_string','command','uri','notebook_path'];
const errors={name:'unknown',parse:'none',stdin:'ok',tool_input:'missing',top_unknown:0,input_unknown:0,top:{},input:{}};
let original=Buffer.alloc(0);
try{original=fs.readFileSync(0);if(original.length>1024*1024)errors.stdin='over_limit';}
catch(e){errors.stdin='read_error';}
if(errors.stdin==='ok'){
 let parsed;
 try{parsed=JSON.parse(original.toString('utf8').replace(/^\uFEFF/,'').trim())}
 catch(e){errors.parse='invalid_json';}
 if(errors.parse==='none'){
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))errors.parse='not_object';
  else{
   for(const key of keys)if(Object.prototype.hasOwnProperty.call(parsed,key))errors.top[key]=type(parsed[key]);
   errors.top_unknown=Object.keys(parsed).filter(k=>!keys.includes(k)).length;
   const name=parsed.tool_name;
   errors.name=name==='Write'?'Write':name==='StrReplace'?'StrReplace':name==='Edit'?'Edit':name==='Shell'?'Shell':typeof name==='string'?'OTHER_STRING':'INVALID_OR_MISSING';
   const input=parsed.tool_input;
   errors.tool_input=type(input);
   if(input&&typeof input==='object'&&!Array.isArray(input)){
    for(const key of fields)if(Object.prototype.hasOwnProperty.call(input,key))errors.input[key]=type(input[key]);
    errors.input_unknown=Object.keys(input).filter(k=>!fields.includes(k)).length;
   }
  }
 }
}
let code='NOT_RUN',result;
if(errors.stdin==='ok'){
 try{
  result=cp.spawnSync(process.execPath,[guard],{input:original,encoding:null,
   windowsHide:true,timeout:3000,maxBuffer:1048576});
  code=result.error?'GUARD_PROCESS_ERROR':result.signal?'GUARD_SIGNAL':
   Number.isInteger(result.status)?'GUARD_EXIT_'+result.status:'GUARD_UNKNOWN_EXIT';
 }catch(e){code='GUARD_SPAWN_EXCEPTION';}
}
let success=false,raw;
if(code.startsWith('GUARD_EXIT_')&&result&&Buffer.isBuffer(result.stdout)){
 raw=result.stdout;
 try{const parsed=JSON.parse(raw.toString('utf8'));success=parsed&&['allow','deny'].includes(parsed.permission);}
 catch(e){}
}
if(!success){
 raw=Buffer.from(JSON.stringify({permission:'deny',
  user_message:'Project redline guard could not validate this mutation request; blocked conservatively',
  agent_message:'Observer failed closed; original guard verdict unavailable'}));
 code+='__WRAPPER_FAIL_CLOSED';
}
let verdict='invalid';
try{verdict=JSON.parse(raw.toString('utf8')).permission||'invalid'}catch(e){}
try{
 fs.mkdirSync(path.dirname(out),{recursive:true});
 fs.appendFileSync(out,JSON.stringify({
  schema_version:2,at:new Date().toISOString(),
  parse_class:errors.parse,stdin_class:errors.stdin,tool_class:errors.name,
  top_field_types:errors.top,tool_input_type:errors.tool_input,
  recognized_input_types:errors.input,unknown_top_count:errors.top_unknown,
  unknown_input_count:errors.input_unknown,guard_exit_class:code,
  decision:verdict,raw_request_recorded:false,values_recorded:false
 })+'\n','utf8');
}catch(e){} // no path content ever appears in log
try{process.stdout.write(raw)}catch(e){process.exitCode=1;process.exit();}
if(result&&Buffer.isBuffer(result.stderr)&&result.stderr.length)process.stderr.write(result.stderr);
process.exitCode=code.startsWith('GUARD_EXIT_')&&!code.includes('FAIL_CLOSED')?result.status:1;
