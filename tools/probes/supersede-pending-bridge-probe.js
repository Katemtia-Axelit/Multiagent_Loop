#!/usr/bin/env node
'use strict';
// Retire an unclaimed diagnostic only. Never touch production events or an uncertain send.
const fs=require('fs'),path=require('path');
const {ROOT,atomicJson}=require('../../src/transport/focus-free-transport.js');
const target=process.argv[2];
const base=path.join(ROOT,'state','visible-extension');
const file=path.join(base,'diagnostic-probe.json');
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
try{
 if(!/^LIVE_BRIDGE_PROBE_[A-Za-z0-9_-]{12,64}$/.test(target||''))throw Error('INVALID_ID');
 const probe=read(file);
 if(!probe||probe.id!==target||probe.status!=='PENDING')throw Error('PROBE_NOT_PENDING');
 const journal=path.join(base,target+'.probe.json');
 if(fs.existsSync(journal))throw Error('JOURNAL_EXISTS_CANNOT_SUPERSEDE');
 const manifest=read(path.join(ROOT,'edge-visible-extension','manifest.json'));
 const heartbeat=read(path.join(base,'last-tab-observed.json'));
 if(!manifest?.version||heartbeat?.bridge_version===manifest.version)
   throw Error('REQUIRE_SAFE_EXTENSION_VERSION_MISMATCH');
 const destination=path.join(base,'resolved-probes',target+'.json');
 const receipt=path.join(base,'resolved-probes',target+'.resolution.json');
 if(fs.existsSync(destination)||fs.existsSync(receipt))throw Error('ALREADY_RESOLVED');
 const r={schema_version:1,id:target,
    resolution:'SUPERSEDED_BEFORE_CLAIM',automatic_delivery_accepted:false,
    original_status:'PENDING',journal_existed:false,recorded_at:new Date().toISOString(),
    reason:'New idle-gate implementation supersedes this never-claimed probe before expiry.'};
 atomicJson(receipt,r);fs.renameSync(file,destination);
 console.log(JSON.stringify({ok:true,code:'SUPERSEDED_UNCLAIMED',id:target,
    original_probe_archived:true,no_send_or_retry:true},null,2));
}catch(e){console.log(JSON.stringify({ok:false,code:e.message}));process.exitCode=1}
