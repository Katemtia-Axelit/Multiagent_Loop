'use strict';
const assert=require('assert');
const {matchesDiagnosticReply:m}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const tok='CURSOR_FOCUSFREE_STRICT_RESULT_123';
const good=[
 'RESULT: OK\nTASK_TOKEN: '+tok,
 'TASK_TOKEN: '+tok+'\nRESULT: OK',
 '\nTASK_TOKEN: '+tok+'\nTASK_TOKEN: '+tok+'\nRESULT: OK\n',
 'RESULT: OK\nTASK_TOKEN: '+tok+'\nTASK_TOKEN: '+tok
];
const bad=[
 'RESULT: OK','TASK_TOKEN: '+tok,'RESULT: OK\nTASK_TOKEN: DIFFERENT',
 'RESULT: OK\nTASK_TOKEN: '+tok+'\nother',
 'RESULT: OK\nRESULT: OK\nTASK_TOKEN: '+tok,
 'RESULT: OK\nTASK_TOKEN: '+tok+'\nTASK_TOKEN: '+tok+'\nTASK_TOKEN: '+tok
];
for(const x of good)assert.strictEqual(m(x,tok),true);
for(const x of bad)assert.strictEqual(m(x,tok),false);
console.log(JSON.stringify({ok:true,code:'STRICT_HANDOFF_REPLY_PARSER',checks:good.length+bad.length}));
