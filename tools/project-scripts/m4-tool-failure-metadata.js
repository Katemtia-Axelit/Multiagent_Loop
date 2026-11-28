'use strict';
const fs=require('fs'),path=require('path');
const base=path.join(process.env.USERPROFILE,'.cursor','projects','d-Axelit-trae',
'agent-transcripts','d33e63eb-44a7-4b6e-ad1f-a4a524e19507');
const file=path.join(base,'d33e63eb-44a7-4b6e-ad1f-a4a524e19507.jsonl');
const patterns=[
 ['FAIL_CLOSED_GENERIC',/Project redline guard could not validate this mutation request/i],
 ['MISSING_REQUIRED_INPUT',/mutation tool missing required input/i],
 ['MISSING_TOOL_NAME',/missing tool_name/i],
 ['SCHEMA_MISMATCH',/schema mismatch/i],
 ['STDIN_EMPTY',/empty stdin/i],
 ['UNKNOWN_TOOL',/unknown tool_name/i],
 ['REDLINE_VIOLATION',/Project redline violation/i],
 ['TOOL_REJECTED',/rejected|denied|blocked/i]
];
const rows=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean);
const findings=[];
rows.forEach((line,i)=>{
 let x;try{x=JSON.parse(line)}catch{return}
 const role=x.role||'',content=x.message?.content;
 if(!Array.isArray(content))return;
 const types=content.map(z=>z?.type);
 if(!(types.includes('tool_use')||types.includes('tool_result')))return;
 const rec={row:i,role,types,tool_use_names:content.filter(z=>z?.type==='tool_use').map(z=>z.name),
  result_count:content.filter(z=>z?.type==='tool_result').length};
 if(rec.result_count){
  const details=content.filter(z=>z?.type==='tool_result').map(z=>{
    const raw=typeof z.content==='string'?z.content:JSON.stringify(z.content||'');
    return {is_error:!!z.is_error,message_type:typeof z.content,length:raw.length,
     redline_patterns:patterns.filter(([n,re])=>re.test(raw)).map(([n])=>n)};
  });
  rec.results=details;
 }
 findings.push(rec);
});
console.log(JSON.stringify({ok:true,code:'SANITIZED_WRITE_FAILURE_TRANSCRIPT_PATTERNS',
total_records:rows.length,findings,raw_envelope_fields_proven:false,raw_message_contents_emitted:false},null,2));
