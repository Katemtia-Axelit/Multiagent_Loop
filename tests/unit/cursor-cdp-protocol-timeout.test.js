'use strict';

const assert=require('node:assert/strict');
const {CDP_PROTOCOL_TIMEOUT_MS,cdpConnectionOptions}=require('../../src/driver/cursor-cdp-isolated-driver.js');

assert.equal(CDP_PROTOCOL_TIMEOUT_MS,30_000,'one stuck CDP request is bounded to 30 seconds');
assert.deepEqual(cdpConnectionOptions(41383),{
 browserURL:'http://127.0.0.1:41383',protocolTimeout:30_000
},'primary Cursor CDP remains loopback-only and passes the supported Puppeteer timeout');
console.log(JSON.stringify({ok:true,checks:2,protocol_timeout_ms:CDP_PROTOCOL_TIMEOUT_MS,
 loopback_only:true,synthetic_only:true}));
