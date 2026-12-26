'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver');

test('Build generation reads the configured agent-traces root, not a nested trace directory',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'build-trace-root-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const conversation='a1b2c3d4-1234-4234-8234-123456789abc';
 const plan='b1b2c3d4-1234-4234-8234-123456789abc';
 const generation='c1b2c3d4-1234-4234-8234-123456789abc';
 const workspace=path.join(root,'workspace'),dir=path.join(root,'workspace',conversation);
 fs.mkdirSync(dir,{recursive:true});
 const intent='2026-12-26T12:00:00.000Z';
 const rows=[
  {hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:plan,timestamp:intent},
  {hook_event_name:'afterAgentResponse',conversation_id:conversation,generation_id:generation,timestamp:'2026-12-26T12:00:01.000Z'}
 ];
 fs.writeFileSync(path.join(dir,'responses.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n'));
 const driver={traceRoot:root,workspace,getPage:async()=>({evaluate:async()=>({
  stop_generating_count:1,selected_conversation_ids:[conversation],observed_at:'2026-12-26T12:00:02.000Z'
 })})};
 const read=()=>PrimaryCursorCDPDriver.prototype.readBuildGenerationEvidence.call(driver,{
  conversationId:conversation,planGenerationId:plan,intentAt:intent});
 assert.equal((await read()).generation_id,generation);
 rows.push({...rows[1],generation_id:'d1b2c3d4-1234-4234-8234-123456789abc'});
 fs.writeFileSync(path.join(dir,'responses.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n'));
 assert.equal(await read(),null);
});
