'use strict';
const cp=require('child_process'),path=require('path');
const ROOT=__dirname,exe=process.execPath;
const checks=[
 ['syntax','controller-dispatch-task.js','--check'],
 ['syntax','controller-dispatch-worker.js','--check'],
 ['syntax','controller-loop.js','--check'],
 ['syntax','late-handoff-reconciler.js','--check'],
 ['syntax','focus-free-bridge.js','--check'],
 ['syntax','focus-free-transport.js','--check']
];
const tests=[
 'controller-dispatch-task.test.js',
 'controller-dispatch-real-integration.test.js',
 'controller-loop-dispatch-state.test.js',
 'controller-dispatch-worker.test.js',
 'late-handoff-reconciler.test.js',
 'late-dispatch-receipt-recovery.test.js',
 'dispatch-event-outbox.test.js',
 'focus-free-bridge.test.js',
 'focus-free-transport.test.js'
];
const results=[];
for(const [kind,file,flag] of checks){
 const args=flag==='--check'?[flag,path.join(ROOT,file)]:[path.join(ROOT,file)];
 const r=cp.spawnSync(exe,args,{cwd: require('../../src/core/paths.js').CODE_ROOT,encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 results.push({kind,file,ok:r.status===0,status:r.status,stdout:r.stdout||'',stderr:r.stderr||''});
 if(r.status!==0)break;
}
if(results.every(x=>x.ok)){
 for(const file of tests){
  const r=cp.spawnSync(exe,[path.join(ROOT,file)],{cwd: require('../../src/core/paths.js').CODE_ROOT,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024});
  results.push({kind:'test',file,ok:r.status===0,status:r.status,stdout:r.stdout||'',stderr:r.stderr||''});
  if(r.status!==0)break;
 }
}
const failed=results.filter(x=>!x.ok);
for(const r of results){
 process.stdout.write((r.ok?'PASS ':'FAIL ')+r.kind+' '+r.file+'\n');
 if(r.stdout)process.stdout.write(r.stdout.trim()+'\n');
 if(r.stderr)process.stderr.write(r.stderr.trim()+'\n');
}
process.stdout.write(JSON.stringify({ok:failed.length===0,passed:results.length-failed.length,failed:failed.map(x=>x.file)},null,2)+'\n');
if(failed.length)process.exitCode=1;
