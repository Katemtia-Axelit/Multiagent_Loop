'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {resolvePinnedPuppeteer}=require('../../src/transport/focus-free-transport.js');

test('an explicit CDP client must match the pinned manifest and never falls back',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'pinned-cdp-'));
 try{
  const cache=path.join(root,'cache'),candidate=path.join(cache,'one','node_modules','puppeteer-core');
  fs.mkdirSync(candidate,{recursive:true});
  fs.writeFileSync(path.join(candidate,'package.json'),JSON.stringify({name:'puppeteer-core',version:'25.17.0'}));
  assert.throws(()=>resolvePinnedPuppeteer(path.join(root,'missing'),cache),/PUPPETEER_PINNED_RESOLUTION_FAILED_25\.17\.0_0/);
  assert.throws(()=>resolvePinnedPuppeteer(candidate,cache),/PUPPETEER_PINNED_RESOLUTION_FAILED_25\.17\.0_0/);
  assert.throws(()=>resolvePinnedPuppeteer(null,cache),/PUPPETEER_PINNED_RESOLUTION_FAILED_25\.17\.0_0/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
