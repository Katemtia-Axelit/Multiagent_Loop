'use strict';
const fs=require('fs'),path=require('path');
const f=path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae','agent-transcripts',
'd33e63eb-44a7-4b6e-ad1f-a4a524e19507','d33e63eb-44a7-4b6e-ad1f-a4a524e19507.jsonl');
if(!fs.existsSync(f))throw Error('TRANSCRIPT_NOT_FOUND');
const records=fs.readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean);
const count={},findings=[];
function type(v){return Array.isArray(v)?'array':v===null?'null':typeof v}
function walk(v,label,idx,depth=0){
 if(depth>5||!v||typeof v!=='object')return;
 if(Array.isArray(v)){for(let i=0;i<Math.min(40,v.length);i++)walk(v[i],label+'['+i+']',idx,depth+1);return}
 const keys=Object.keys(v);
 for(const k of keys){
  const vv=v[k];
  if((/tool|function|call/i.test(k) && typeof vv==='string' && /^Write$|^mcp.*write/i.test(vv)) ||
       ((k==='name'||k==='tool_name')&&vv==='Write')){
   const obj=v.tool_input||v.arguments||v.input||v.args;
   findings.push({record:idx,node:label,record_fields:keys.slice(0,20),
     matched_key:k,input_carrier_fields:['tool_input','arguments','input','args'].filter(x=>Object.hasOwn(v,x)),
     input_type:type(obj),input_fields:obj&&typeof obj==='object'?Object.keys(obj).slice(0,30):[],
     input_field_types:obj&&typeof obj==='object'?Object.fromEntries(Object.entries(obj).slice(0,30).map(([key,val])=>[key,type(val)])):{}
   });
  }
  if(vv&&typeof vv==='object'&&depth<5)walk(vv,label+'.'+k,idx,depth+1);
 }
}
for(let i=0;i<records.length;i++){
 try{
  const obj=JSON.parse(records[i]);
  const key=Object.keys(obj).join(',');
  count[key]=(count[key]||0)+1;
  walk(obj,'record',i);
 }catch{}
}
console.log(JSON.stringify({ok:true,code:'READONLY_TRANSCRIPT_SCHEMA_METADATA',records:records.length,
 schema_groups:Object.entries(count).map(([k,n])=>({fields:k.slice(0,170),count:n})),
 matching_write_calls:findings.slice(0,20),
 raw_preToolUse_envelope_proven:false,redacted_content:true},null,2));
