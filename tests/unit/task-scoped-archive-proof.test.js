'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),
 path=require('node:path'),crypto=require('node:crypto');
const store=require('../../src/core/cursor-wake-binding-store');
const {archiveSettledBinding}=require('../../src/dispatch/controller-dispatch-task');
test('archive uses exact task scope despite a different compatibility pointer',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'scoped-archive-'));
 try{
  const prior={task_token:'DOT_TEST_PRIOR_20261226',task_id:'DOT-TEST-PRIOR-20261226',
   expected_workspace:'D:\\workspace',phase:'BuildComplete',state:'ARMED',no_retry:true};
  const scoped=store.writeTaskBinding(root,prior).binding;
  const file=path.join(root,'state','cursor-wake-binding-history',prior.task_token+'.json');
  archiveSettledBinding(root,scoped);
  const bytes=fs.readFileSync(file),record=JSON.parse(bytes);
  assert.equal(record.binding_sha256,crypto.createHash('sha256').update(JSON.stringify(scoped,null,2)+'\n').digest('hex').toUpperCase());
  store.writeTaskBinding(root,{...prior,task_token:'DOT_TEST_OTHER_20261226',task_id:'DOT-TEST-OTHER-20261226'});
  archiveSettledBinding(root,scoped);
  assert.deepEqual(fs.readFileSync(file),bytes);
  assert.throws(()=>archiveSettledBinding(root,{...scoped,phase:'PlanReady'}),/PRIOR_BINDING_ARCHIVE_CONFLICT/);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});