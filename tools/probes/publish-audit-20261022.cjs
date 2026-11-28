'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const root=path.join(__dirname,'publish','cursor-chatgpt-controller-v1');
const collect=(dir)=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(x=>x.isDirectory()?collect(path.join(dir,x.name)):[path.join(dir,x.name)]);
const files=collect(root).filter(f=>!path.relative(root,f).split(path.sep).includes('.git'));
const badPaths=[
  /[A-Z]:\\\\Users\\\\(?:wn|[^\\]+)\\/i,
  /D:\\\\Axelit/i,
  /d-Axelit-trae/i,
  /超级自动化学习工具/i,
  /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/i,
  /\bsk-[A-Za-z0-9]{20,}\b/i,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  /LT_RETENTION_FREE_TASK_/i,
  /LT_MODEL_AB_[A-Z]/i,
  /g-p-6ac12184ac748191/i,
  /ee469ca8-8bca-49a3/i,
];
const violations=[],external=new Set();
const builtins=new Set(require('module').builtinModules.map(x=>x.replace(/^node:/,'')));
for(const f of files){
 const rel=path.relative(root,f).replace(/\\/g,'/');
 const data=fs.readFileSync(f,'utf8');
 if(/\u0000/.test(data))violations.push(rel+':BINARY');
 for(let n=0;n<badPaths.length;n++)if(badPaths[n].test(data))violations.push(rel+':PATTERN_'+n);
 if(/\b(?:events|collections|dispatches|reviews|envelopes|state|handoff|batch-ledgers)\/[0-9]{4}-/.test(rel))violations.push(rel+':RUNTIME_RECORD');
 if(rel.endsWith('.js')){
  const check=cp.spawnSync(process.execPath,['--check',f],{encoding:'utf8',windowsHide:true});
  if(check.status!==0)violations.push(rel+':JS_SYNTAX');
  for(const m of data.matchAll(/require\(['"]([^'"]+)['"]\)/g)){
   const dep=m[1];
   if(dep.startsWith('.')){
    const p=path.resolve(path.dirname(f),dep);
    if(![p,p+'.js',p+'.json'].some(fs.existsSync))violations.push(rel+':MISSING_DEP:'+dep);
   } else if(!builtins.has(dep.replace(/^node:/,''))) external.add(dep);
  }
 }
}
let smoke=null;
const tests=cp.spawnSync(process.execPath,['--test',path.join(root,'tests','smoke.test.js')],{
 env:{...process.env,CONTROLLER_WORKSPACE:'C:\\synthetic-workspace'},
 encoding:'utf8',timeout:30000,windowsHide:true});
smoke={exit:tests.status,tail:tests.stdout.slice(-950),stderr:tests.stderr.slice(-400)};
if(tests.status!==0)violations.push('SMOKE_TEST_FAILED');
const report={ok:violations.length===0,file_count:files.length,bytes:files.reduce((n,f)=>n+fs.statSync(f).size,0),
 violations,external_dependencies:[...external],smoke,sha256_of_file_list:crypto.createHash('sha256').update(files.sort().map(f=>path.relative(root,f)+':'+crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')).join('\n')).digest('hex')};
console.log(JSON.stringify(report,null,2));if(!report.ok)process.exitCode=1;
