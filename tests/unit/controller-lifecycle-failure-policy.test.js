'use strict';
const assert=require('node:assert/strict');
const {classify}=require('../../src/core/controller-lifecycle-failure-policy.js');
const cases=[
 ['此工具调用被 OpenAI 的安全检查屏蔽。请仔细检查你发送的内容。','EXTERNAL_SAFETY_DENIAL'],
 ['Error: Command not allowed: Get-NetRoute','TOOL_COMMAND_POLICY_DENIAL'],
 ['Timeout - no response from device','REMOTE_DELIVERY_UNCONFIRMED'],
 ['Remote tool call xx failed: Timeout - no response from device','REMOTE_DELIVERY_UNCONFIRMED'],
 ['read_file is still running','ASYNC_TOOL_STILL_PENDING'],
 ['Remote tool call is still pending','ASYNC_TOOL_STILL_PENDING'],
 ['AMBIGUOUS_NO_RETRY','SUBMISSION_AMBIGUOUS_NO_REPLAY'],
 ['TOKEN_PREVIOUSLY_USED_NO_RETRY','TOKEN_REUSE_GUARD'],
 ['TASK_NOT_UNIQUELY_REGISTERED','LIFECYCLE_PREREQUISITE_MISSING'],
 ['BATCH_NOT_OPEN','LIFECYCLE_PREREQUISITE_MISSING'],
 ['PROMPT_TERMINAL_TOKEN_INVALID','TASK_CONTRACT_REJECTED'],
 ['Unexpected failure','UNCLASSIFIED']
];
for(const [message,expected] of cases){
 const result=classify(message);
 assert.equal(result.category,expected);
 assert.equal(result.automatic_retry_permitted,false);
 assert.ok(result.next);
}
console.log(JSON.stringify({ok:true,cases:cases.length,no_execution:true,no_writes:true}));
