'use strict';
/**
 * check-paths.test.js
 *
 * Locks the path-compliance gate. The regression this covers: the gate only
 * matched `C:\Users\...`, so `D:\Axelit\...` machine paths escaped
 * unnoticed. See PLAN_MULTIAGENT_LOOP.md §1.1 D9.
 *
 * The gate is exercised against synthetic fixtures in a temp directory, not
 * against the real repository tree.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const cp=require('child_process');

const CHECKER=path.resolve(__dirname,'..','..','tools','ci','check-paths.js');

/** Run the gate against a synthetic tree; return {code, stdout, stderr}. */
function runGate(files){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'check-paths-test-'));
 try{
  fs.mkdirSync(path.join(root,'src','core'),{recursive:true});
  fs.mkdirSync(path.join(root,'tools','ci'),{recursive:true});
  // The gate resolves ROOT from its own location, so a copy must live in
  // the synthetic tree.
  fs.copyFileSync(CHECKER,path.join(root,'tools','ci','check-paths.js'));
  for(const [rel,content] of Object.entries(files)){
   const file=path.join(root,rel);
   fs.mkdirSync(path.dirname(file),{recursive:true});
   fs.writeFileSync(file,content);
  }
  const result=cp.spawnSync(process.execPath,[path.join(root,'tools','ci','check-paths.js')],
   {encoding:'utf8',windowsHide:true});
  return {code:result.status,stdout:result.stdout||'',stderr:result.stderr||''};
 }finally{fs.rmSync(root,{recursive:true,force:true})}
}

test('a D-drive machine path is detected',()=>{
 const r=runGate({'src/core/example.js':"const p='D:\\\\Axelit\\\\.work\\\\project';\n"});
 assert.equal(r.code,1,'gate fails');
 assert.match(r.stderr,/HARDCODED ABSOLUTE PATHS/);
 assert.match(r.stderr,/D:/);
});

test('a C-drive user path is detected',()=>{
 const r=runGate({'src/core/example.js':"const p='C:\\\\Users\\\\someone\\\\project';\n"});
 assert.equal(r.code,1,'gate fails');
 assert.match(r.stderr,/HARDCODED ABSOLUTE PATHS/);
});

test('a Program Files path is detected',()=>{
 const r=runGate({'src/core/example.js':"const p='C:\\\\Program Files (x86)\\\\App\\\\x.exe';\n"});
 assert.equal(r.code,1,'gate fails');
 assert.match(r.stderr,/HARDCODED ABSOLUTE PATHS/);
});

test('the registry manifest is exempt',()=>{
 const r=runGate({'src/core/workspace-registry.json':
  JSON.stringify({workspaces:{a:{path:'D:\\\\Axelit\\\\x'}},tools:{}}),'src/core/example.js':'const x=1;\n'});
 assert.equal(r.code,0,'gate passes');
 assert.match(r.stdout,/no hardcoded absolute paths/);
});

test('a POSIX absolute path is detected',()=>{
 const r=runGate({'src/core/example.js':"const p='/etc/passwd';\n"});
 assert.equal(r.code,1,'gate fails');
 assert.match(r.stderr,/HARDCODED ABSOLUTE PATHS/);
});

test('a shebang is not a violation',()=>{
 const r=runGate({'src/core/example.js':'#!/usr/bin/env node\nconst x=1;\n'});
 assert.equal(r.code,0,'gate passes');
 assert.match(r.stdout,/no hardcoded absolute paths/);
});

test('a path inside a comment is not a violation',()=>{
 const r=runGate({'src/core/example.js':
  "// see D:\\\\Axelit\\\\.work\\\\project for details\nconst x=1;\n"});
 assert.equal(r.code,0,'gate passes');
});

test('a URL is not a violation',()=>{
 const r=runGate({'src/core/example.js':"const u='https://example.com/path';\n"});
 assert.equal(r.code,0,'gate passes');
});

test('a relative path is not a violation',()=>{
 const r=runGate({'src/core/example.js':"const p=path.join('src','core','x.js');\n"});
 assert.equal(r.code,0,'gate passes');
});

test('the real repository tree passes the gate',()=>{
 const result=cp.spawnSync(process.execPath,[CHECKER],{encoding:'utf8',windowsHide:true});
 assert.equal(result.status,0,'the repository passes its own path gate');
});
