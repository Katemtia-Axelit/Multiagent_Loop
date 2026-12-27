'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {preClickMenuRecoveryEvidence:check}=require('../../src/dispatch/controller-dispatch-task');
test('missing pre-click evidence cannot authorize recovery',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'menu-recovery-'));
 try {assert.throws(()=>check(root,{task_token:'TEST_TOKEN',task_id:'TEST-TASK'}, {workspace:root}),
  /PRE_CLICK_MENU_RECOVERY_NOT_PROVEN_NO_RETRY/);} finally {fs.rmSync(root,{recursive:true,force:true});}
});
