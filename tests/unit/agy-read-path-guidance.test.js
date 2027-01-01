'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {inspectAgyReadPaths,renderAgyReadGuidance}=require('../../src/core/agy-read-path-guidance');

test('preflight distinguishes existing files and future additions without reading contents',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-read-path-'));
  try{
    fs.mkdirSync(path.join(dir,'src'));
    fs.writeFileSync(path.join(dir,'src','existing.js'),'synthetic');
    const files=[{path:'src/existing.js',intent:'MODIFY'},{path:'src/new.js',intent:'ADD'}];
    const evidence=inspectAgyReadPaths(dir,files);
    assert.deepEqual(evidence,{existing:['src/existing.js'],missing:['src/new.js']});
    const hint=renderAgyReadGuidance(evidence);
    assert.match(hint,/src\/new\.js/);
    assert.match(hint,/workspace-relative/);
    assert.match(hint,/permission/);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('preflight rejects traversal, absolute paths, duplicate paths and directories',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-read-path-'));
  try{
    fs.mkdirSync(path.join(dir,'src'));
    for(const name of ['../outside','C:/outside','src/../outside','.env','src'])
      assert.throws(()=>inspectAgyReadPaths(dir,[{path:name,intent:'MODIFY'}]));
    assert.throws(()=>inspectAgyReadPaths(dir,[{path:'src/a.js'},{path:'src/A.js'}]));
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
