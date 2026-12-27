'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {directAgentTokenTail}=require('../../src/dispatch/controller-dispatch-task.js');

test('direct Agent settlement accepts only the exact terminal token line',()=>{
 const token='DOT_TEST_DIRECT_AGENT_20261228';
 assert.equal(directAgentTokenTail('done\n'+token,token),true);
 assert.equal(directAgentTokenTail('done\nTASK_TOKEN: '+token+'\n',token),true);
 assert.equal(directAgentTokenTail('TASK_TOKEN: '+token+'\nunfinished',token),false);
 assert.equal(directAgentTokenTail('TASK_TOKEN: '+token+'_OTHER',token),false);
});
