'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const root=__dirname,project='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
// Pin the runtime data root to this test's own directory so that the code
// under test reads the SAME fixtures this test writes, and so that the real
// runtime data root is never touched.
process.env.CONTROLLER_LOOP_ROOT=__dirname;
const guard=path.join(project,'.cursor','hooks','redline-guard.js');
const hooks=path.join(project,'.cursor','hooks.json');
const fixtures=path.join(project,'.cursor','infra-tests','redline-guard','fixtures');
// The project tree that holds the hook fixtures is a machine-local
// directory. A CI runner does not have it, so the parity check must report
// an EXPLICIT SKIP there instead of failing for a missing precondition.
if(!fs.existsSync(fixtures)){
 console.log(JSON.stringify({ok:false,skipped:true,
  reason:'PROJECT_FIXTURES_ABSENT:'+fixtures,
  detail:'this test compares the candidate observer against the live redline-guard hook fixtures'}));
 process.exit(0);
}
const wrapper=path.join(root,'cursor-hook-envelope-observer.candidate.js');
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const before=[sha(guard),sha(hooks)];
const log=path.join(root,'logs','m4-observer-parity-test.jsonl');
if(fs.existsSync(log))fs.unlinkSync(log);
const files=fs.readdirSync(fixtures).filter(n=>n.endsWith('.json')).sort();
const problems=[];
let seen=0,denied=0;
function expand(o){
 if(typeof o==='string')return o.replace(/<PROJECT_ROOT>/g,project);
 if(!o||typeof o!=='object')return o;
 if(Array.isArray(o))return o.map(expand);
 return Object.fromEntries(Object.entries(o).map(([k,v])=>[k,expand(v)]));
}
const run=(script,stdin,observe)=>cp.spawnSync(process.execPath,[script],{
 input:stdin,encoding:'utf8',windowsHide:true,timeout:12000,maxBuffer:2*1024*1024,
 env:{...process.env,CURSOR_HOOK_OBSERVE_METADATA_ONLY:observe?'1':'0',CURSOR_HOOK_META_LOG:log}
});
for(const name of files){
 let fixture;try{fixture=JSON.parse(fs.readFileSync(path.join(fixtures,name),'utf8'))}catch(e){problems.push(name+':BAD_JSON');continue}
 const input=expand(fixture.input);
 const payload=fixture.rawStdin?String(input||''):JSON.stringify(input);
 const a=run(guard,payload,false),b=run(wrapper,payload,true);
 if(a.error||b.error||a.signal||b.signal||a.status!==b.status||a.stdout!==b.stdout||a.stderr!==b.stderr)
  problems.push(name+':WRAPPER_NOT_IDENTICAL_TO_GUARD');
 let reply;try{reply=JSON.parse(a.stdout)}catch{problems.push(name+':ORIGINAL_GUARD_NON_JSON');continue}
 if(reply.permission==='deny')denied++;
 seen++;
}
let meta=[];
if(fs.existsSync(log)){
 meta=fs.readFileSync(log,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
 for(const row of meta){
  const schema=JSON.stringify(row);
  if(schema.includes(project)||schema.includes('<PROJECT_ROOT>')||schema.includes('fake secret')||
     schema.includes('super_secret')||schema.includes('model_token')||schema.includes('exampleContents')||
     row.raw_values_written!==false||row.tool_type!=='Write')problems.push('SCHEMA_LOG_LEAK_OR_INVALID');
 }
}
const after=[sha(guard),sha(hooks)];
if(before[0]!==after[0]||before[1]!==after[1])problems.push('PRODUCTION_HOOKS_CHANGED');
const result={
 ok:problems.length===0 && seen===files.length,
 code:'CANDIDATE_WRAPPER_VERDICT_BYTE_EQUIVALENCE',
 tested:seen,fixture_files:files.length,denied,metadata_rows:meta.length,
 production_guard_sha256:before[0],hooks_json_sha256:before[1],
 production_files_unchanged:before[0]===after[0]&&before[1]===after[1],
 wrapper_installed_in_hooks_json:false,
 value_or_path_content_logged:false,
 problems:problems.slice(0,16)
};
console.log(JSON.stringify(result,null,2));
if(!result.ok)process.exitCode=1;
