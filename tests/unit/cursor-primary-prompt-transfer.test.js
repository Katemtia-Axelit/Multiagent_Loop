'use strict';
// Cursor prompt transfer regression. Fake CDP only; never opens GUI or sends Agent messages.
const assert=require('node:assert/strict');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const prompt='安全第一\nTASK_TOKEN: LT_FAKE_PROMPT_20261024\n第二行：保留换行和 空 格';
function mockDriver(opts={}){
 const calls=[];let reads=0;
 const page={
  evaluate:async fn=>{calls.push('evaluate');return calls.filter(x=>x==='evaluate').length===1
   ?{count:1,empty:!opts.dirty,busy:!!opts.busy}:undefined},
  target:()=>({createCDPSession:async()=>({
    send:async(cmd,arg)=>{calls.push('send');assert.equal(cmd,'Input.insertText');assert.equal(arg.text,prompt)},
    detach:async()=>{calls.push('detach')}
  })})
 };
 const d=Object.create(PrimaryCursorCDPDriver.prototype);
 d.assertStealthWindow=()=>{calls.push('identity_guard')};
 d.guardModel=async()=>{calls.push('model_guard')};
 d.osGuard=()=>{calls.push('os_guard')};
 d.getPage=async()=>page;
 d.readPrompt=async()=>{
  calls.push('read');
  reads++;
  return opts.mismatch?'BAD':(reads===1?'':prompt);
 };
 return {driver:d,calls};
}
(async()=>{
 const success=mockDriver();
 await success.driver.writePrompt(prompt);
 assert.equal(success.calls.filter(x=>x==='send').length,1);
 assert.equal(success.calls.filter(x=>x==='read').length,3);
 assert.equal(success.calls.filter(x=>x==='detach').length,1);
 assert(!success.calls.includes('submit'));
 for(const key of ['dirty','busy']){
  const obj=mockDriver({[key]:true});
  await assert.rejects(obj.driver.writePrompt(prompt),/COMPOSER_NOT_UNIQUELY_EMPTY/);
  assert(!obj.calls.includes('send'));
 }
 console.log(JSON.stringify({ok:true,tests:3,synthetic_only:true,no_cursor_message:true,validated:'CDP exact multiline write and async settlement'}));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
