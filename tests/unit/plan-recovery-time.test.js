'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {submissionTime}=require('../../src/core/plan-artifact-proof.js');
test('recovered Plan time requires the unchanged confirmed original journal',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'plan-time-')),file=path.join(dir,'journal.json');
 try{
  const j={state:'CONFIRMED',confirmation:'UNIQUE_CHAT_TOKEN_VISIBLE',task_token:'DOT_TEST_TOKEN',
   task_id:'DOT-TEST-TASK',requested_mode:'Plan',verified_mode:'Plan',confirmed_at:'2026-12-24T12:00:00Z'};
  const bytes=JSON.stringify(j);fs.writeFileSync(file,bytes);
  const digest=crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
  const d={updated_at:'2026-12-24T13:00:00Z',transport_journal:file,
   recovery:{kind:'CONFIRMED_UI_JOURNAL_AND_TERMINAL_PLAN',journal_sha256:digest}};
  assert.equal(submissionTime(d,j.task_token,j),j.confirmed_at);
  assert.equal(submissionTime(d,'OTHER_TOKEN',j),null);
  fs.appendFileSync(file,' ');assert.equal(submissionTime(d,j.task_token,j),null);
  assert.equal(submissionTime({updated_at:d.updated_at},j.task_token,j),d.updated_at);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
