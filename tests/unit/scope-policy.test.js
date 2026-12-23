'use strict';
/**
 * scope-policy.test.js
 *
 * Locks the write-scope authorization model and the post-hoc diff gate.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const scope=require('../../src/core/scope-policy.js');

function makeRepo(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'scope-policy-'));
 fs.mkdirSync(path.join(root,'src','core'),{recursive:true});
 fs.mkdirSync(path.join(root,'src','web'),{recursive:true});
 fs.mkdirSync(path.join(root,'src','core','legacy'),{recursive:true});
 fs.writeFileSync(path.join(root,'src','core','a.js'),'a');
 fs.writeFileSync(path.join(root,'src','core','b.js'),'b');
 fs.writeFileSync(path.join(root,'src','core','legacy','old.js'),'old');
 fs.writeFileSync(path.join(root,'src','web','page.js'),'page');
 return root;
}

test('a concrete file path is accepted',()=>{
 assert.equal(scope.checkBoundedFile('src/core/a.js'),'src/core/a.js');
});

test('hostile file paths are rejected',()=>{
 for(const bad of ['../escape.js','/etc/passwd','src//a.js','src/./a.js',
   'src\\core\\a.js','C:/x','src/core/*.js','.hidden/a.js','src/core/','data/db.json',
   'config/c.json','.git/config','src/notes/n.md','']){
  assert.notEqual(scope.checkBoundedFile(bad),bad,'rejected: '+bad);
 }
});

test('a file scope accepts up to the bounded 32-file limit',()=>{
 const files=Array.from({length:scope.MAX_WRITE_SCOPE_FILES},(_,i)=>'file'+i+'.js');
 assert.deepEqual(scope.validateScope({kind:'files',files},{mode:'ALLOW'}),[]);
});

test('a file scope above the bounded 32-file limit is rejected',()=>{
 const files=Array.from({length:scope.MAX_WRITE_SCOPE_FILES+1},(_,i)=>'file'+i+'.js');
 const issues=scope.validateScope({kind:'files',files},{mode:'ALLOW'});
 assert.ok(issues.includes('WRITE_SCOPE_TOO_MANY_FILES'));
});

test('deliverables remain independently capped at eight',()=>{
 const files=Array.from({length:scope.MAX_DELIVERABLES+1},(_,i)=>'file'+i+'.js');
 assert.ok(scope.checkDeliverables({kind:'files',files},files).includes('DELIVERABLES_TOO_MANY'));
});

test('a mutating task may not have an empty scope',()=>{
 const issues=scope.validateScope({kind:'files',files:[]},{mode:'ALLOW'});
 assert.ok(issues.includes('MUTATION_SCOPE_EMPTY'));
});

test('a read-only task may not carry a write scope',()=>{
 const issues=scope.validateScope({kind:'files',files:['a.js']},{mode:'READ_ONLY'});
 assert.ok(issues.includes('READONLY_SCOPE_NOT_EMPTY'));
});

test('a duplicate file is rejected',()=>{
 const issues=scope.validateScope({kind:'files',files:['a.js','a.js']},{mode:'ALLOW'});
 assert.ok(issues.includes('DUPLICATE_WRITE_SCOPE'));
});

test('an unknown scope kind is rejected',()=>{
 assert.deepEqual(scope.validateScope({kind:'galaxy'},{mode:'ALLOW'}),['INVALID_SCOPE_KIND']);
});

test('a module scope must name a real relative root',()=>{
 assert.ok(scope.validateScope({kind:'module',modules:[{root:'.'}]},{mode:'ALLOW'}).includes('MODULE_SCOPE_ROOT_INVALID'));
 assert.ok(scope.validateScope({kind:'module',modules:[{root:'../x'}]},{mode:'ALLOW'}).includes('MODULE_SCOPE_ROOT_INVALID'));
 assert.ok(scope.validateScope({kind:'module',modules:[{root:'/abs'}]},{mode:'ALLOW'}).includes('MODULE_SCOPE_ROOT_INVALID'));
 assert.ok(scope.validateScope({kind:'module',modules:[{root:'data'}]},{mode:'ALLOW'}).includes('PROTECTED_SCOPE'));
});

test('a module scope with a valid root is accepted',()=>{
 assert.deepEqual(scope.validateScope({kind:'module',modules:[{root:'src/core'}]},{mode:'ALLOW'}),[]);
});

test('resolveScope of a file scope yields exactly those files',()=>{
 const root=makeRepo();
 try{
  const r=scope.resolveScope({kind:'files',files:['src/core/a.js']},root);
  assert.equal(r.allowed.size,1);
  assert.ok(r.allowed.has('src/core/a.js'));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('resolveScope of a module scope yields the files under the root',()=>{
 const root=makeRepo();
 try{
  const r=scope.resolveScope({kind:'module',modules:[{root:'src/core'}]},root);
  assert.ok(r.allowed.has('src/core/a.js'));
  assert.ok(r.allowed.has('src/core/b.js'));
  assert.ok(!r.allowed.has('src/web/page.js'));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('exclude wins over include',()=>{
 const root=makeRepo();
 try{
  const r=scope.resolveScope({kind:'module',modules:[{root:'src/core',exclude:['legacy/**']}]},root);
  assert.ok(r.allowed.has('src/core/a.js'));
  assert.ok(!r.allowed.has('src/core/legacy/old.js'));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('include narrows the module scope',()=>{
 const root=makeRepo();
 try{
  const r=scope.resolveScope({kind:'module',modules:[{root:'src/core',include:['a.js']}]},root);
  assert.ok(r.allowed.has('src/core/a.js'));
  assert.ok(!r.allowed.has('src/core/b.js'));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('the diff gate reports a violation for an out-of-scope change',()=>{
 const root=makeRepo();
 try{
  const result=scope.diffAgainstScope({
   scope:{kind:'files',files:['src/core/a.js']},
   changedFiles:['src/core/a.js','src/web/page.js'],
   repoRoot:root
  });
  assert.equal(result.ok,false);
  assert.equal(result.violations.length,1);
  assert.equal(result.violations[0].file,'src/web/page.js');
  assert.equal(result.violations[0].code,'SCOPE_VIOLATION');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('the diff gate passes an in-scope change',()=>{
 const root=makeRepo();
 try{
  const result=scope.diffAgainstScope({
   scope:{kind:'files',files:['src/core/a.js','src/core/b.js']},
   changedFiles:['src/core/a.js'],
   repoRoot:root
  });
  assert.equal(result.ok,true);
  assert.equal(result.violations.length,0);
  assert.equal(result.changedCount,1);
  assert.equal(result.authorizedCount,2);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('the diff gate flags the 150% over-budget signal',()=>{
 const root=makeRepo();
 try{
  const result=scope.diffAgainstScope({
   scope:{kind:'files',files:['src/core/a.js','src/core/b.js']},
   changedFiles:['src/core/a.js','src/core/b.js','src/web/page.js','src/core/legacy/old.js'],
   repoRoot:root
  });
  assert.equal(result.overBudget,true,'four changes against two authorized files');
  assert.equal(result.ratio,2);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('deliverables must be inside a file scope',()=>{
 const issues=scope.checkDeliverables({kind:'files',files:['a.js']},['b.js']);
 assert.ok(issues.includes('DELIVERABLE_NOT_IN_SCOPE'));
 assert.deepEqual(scope.checkDeliverables({kind:'files',files:['a.js']},['a.js']),[]);
});

test('a module scope does not constrain deliverables to concrete files',()=>{
 const issues=scope.checkDeliverables({kind:'module',modules:[{root:'src'}]},['src/core/a.js']);
 assert.deepEqual(issues,[]);
});

test('glob matching honours the supported forms',()=>{
 assert.equal(scope.globMatch('*.js','a.js','src'),true);
 assert.equal(scope.globMatch('*.js','a.js/b.js','src'),false);
 assert.equal(scope.globMatch('**','a/b/c.js','src'),true);
 assert.equal(scope.globMatch('legacy/**','legacy/old.js','src/core'),true);
});

test('a module scope never permits writes under a protected prefix',()=>{
 const issues=scope.validateScope({kind:'module',modules:[{root:'src',include:['notes/**']}]},{mode:'ALLOW'});
 assert.ok(issues.includes('PROTECTED_SCOPE'));
 assert.equal(scope.moduleAllows({root:'src',include:['**']},'src/notes/secret.md'),false);
 const root=makeRepo();
 try{
  const result=scope.diffAgainstScope({
   scope:{kind:'module',modules:[{root:'src',include:['**']}]},
   changedFiles:['src/notes/secret.md'],
   repoRoot:root
  });
  assert.equal(result.ok,false);
  assert.equal(result.violations[0].file,'src/notes/secret.md');
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('a module diff gate accepts deleted or newly created files within the module',()=>{
 const root=makeRepo();
 try{
  const result=scope.diffAgainstScope({
   scope:{kind:'module',modules:[{root:'src/core'}]},
   changedFiles:['src/core/deleted-or-new.js'],
   repoRoot:root
  });
  assert.equal(result.ok,true);
  assert.equal(result.violations.length,0);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('module deliverables outside the module or under protected prefixes are rejected',()=>{
 const out=scope.checkDeliverables({kind:'module',modules:[{root:'src/core'}]},['src/web/page.js']);
 assert.ok(out.includes('DELIVERABLE_NOT_IN_SCOPE'));
 const prot=scope.checkDeliverables({kind:'module',modules:[{root:'src'}]},['src/notes/x.md']);
 assert.ok(prot.includes('DELIVERABLE_NOT_IN_SCOPE'));
});
