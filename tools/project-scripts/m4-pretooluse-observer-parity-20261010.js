'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const root=__dirname,base='D:\\Axelit\\.工作\\trae\\超级自动化学习工具',
 hook=path.join(base,'.cursor','hooks','redline-guard.js'),
 conf=path.join(base,'.cursor','hooks.json'),
 wrapper=path.join(root,'m4-pretooluse-observer-temp-20261010.js'),
 fixtures=path.join(base,'.cursor','infra-tests','redline-guard','fixtures'),
 log=path.join(root,'logs','m4-pretooluse-observation-20261010.jsonl');
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const h=[sha(hook),sha(conf)];
if(fs.existsSync(log))throw Error('OBSERVATION_LOG_ALREADY_EXISTS_REFUSE_OVERWRITE');
const out=[];
const replacer=x=>typeof x==='string'?x.replace(/<PROJECT_ROOT>/g,base):
 Array.isArray(x)?x.map(replacer):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,replacer(v)])):x;
function run(script,content){
 return cp.spawnSync(process.execPath,[script],{input:content,encoding:null,
 windowsHide:true,timeout:8000,maxBuffer:1048576});
}
const files=fs.readdirSync(fixtures).filter(n=>n.endsWith('.json')).sort();
const malformed=[
 ['PARSE_ERROR','not-a-json','deny'],
 ['MISSING_NAME',JSON.stringify({tool_input:{path:'synthetic-only'}}),'deny'],
 ['INPUT_EMPTY',JSON.stringify({tool_name:'Write',tool_input:{}}),'deny'],
 ['NON_OBJECT_INPUT',JSON.stringify({tool_name:'Write',tool_input:'string'}),'deny']
];
for(const file of files){
 const entry=JSON.parse(fs.readFileSync(path.join(fixtures,file),'utf8'));
 const data=entry.rawStdin?String(replacer(entry.input)||''):JSON.stringify(replacer(entry.input));
 const a=run(hook,data),b=run(wrapper,data);
 out.push({case:file,matched:a.status===b.status&&Buffer.compare(a.stdout||Buffer.alloc(0),b.stdout||Buffer.alloc(0))===0&&
  Buffer.compare(a.stderr||Buffer.alloc(0),b.stderr||Buffer.alloc(0))===0&&!b.error});
}
for(const [label,body]of malformed){
 const a=run(hook,body),b=run(wrapper,body);
 out.push({case:label,matched:a.status===b.status&&Buffer.compare(a.stdout||Buffer.alloc(0),b.stdout||Buffer.alloc(0))===0&&!b.error});
}
const raw=fs.existsSync(log)?fs.readFileSync(log,'utf8'):'';
const entries=raw.split(/\r?\n/).filter(Boolean).map(JSON.parse);
const known=new Set(['schema_version','at','parse_class','stdin_class','tool_class','top_field_types','tool_input_type','recognized_input_types','unknown_top_count','unknown_input_count','guard_exit_class','decision','raw_request_recorded','values_recorded']);
const bad=entries.filter(x=>Object.keys(x).some(k=>!known.has(k))||x.raw_request_recorded!==false||
 x.values_recorded!==false||Object.keys(x.top_field_types).some(k=>!['tool_name','tool_input','cwd','tool_use_id'].includes(k))||
 Object.keys(x.recognized_input_types).some(k=>!['file_path','path','content','contents','old_string','new_string','command','uri','notebook_path'].includes(k)));
const ok=out.every(x=>x.matched)&&entries.length===out.length&&bad.length===0&&h[0]===sha(hook)&&h[1]===sha(conf);
console.log(JSON.stringify({ok,code:'TEMP_OBSERVER_BYTE_PARITY_AND_METADATA_SAFETY',
 cases:out.length,pass:out.filter(x=>x.matched).length,log_rows:entries.length,
 malformed_logged:malformed.length,unsafe_rows:bad.length,
 production_hooks_unchanged:h[0]===sha(hook)&&h[1]===sha(conf),
 observer_uninstalled:fs.readFileSync(conf,'utf8').includes('node .cursor/hooks/redline-guard.js'),
 failures:out.filter(x=>!x.matched).slice(0,8).map(x=>x.case)},null,2));
if(!ok)process.exitCode=1;
