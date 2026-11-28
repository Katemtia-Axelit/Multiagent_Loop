#!/usr/bin/env node
'use strict';
// One-shot operator-owned delivery diagnostic; never writes official Batch/events ledger.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {ROOT,atomicJson}=require('../../src/transport/focus-free-transport.js');
const {Relay}=require('../../src/relay/visible-tab-relay.js');
const file=path.join(ROOT,'state','visible-extension','diagnostic-probe.json');
const read=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const out=d=>process.stdout.write(JSON.stringify(d,null,2)+'\n');
function assertReady({deferred=false}={}){
 const mode=read(path.join(ROOT,'transport-mode.json'))?.mode;
 if(mode!=='visible-extension')throw Error('VISIBLE_EXTENSION_NOT_ACTIVE');
 const relay=new Relay({root:ROOT});
 const state=relay.enabled();
 if(!state.ok)throw Error(state.code);
 const config=read(path.join(ROOT,'bridge-config.json'));
 if(!config?.chat_url)throw Error('NO_TARGET');
 const hb=read(path.join(ROOT,'state','visible-extension','last-tab-observed.json'));
 const age=Date.now()-Date.parse(hb?.observed_at);
 if(!hb||hb.signal!=='verified_extension_origin'||hb.target_matched!==true||
   !hb.editor_present||!hb.editor_empty||(!deferred&&hb.assistant_busy)||
   !Number.isFinite(age)||age<0||age>120000)throw Error('TARGET_HEARTBEAT_NOT_READY');
 for(const dir of ['events',path.join('events','inflight')]){
   const full=path.join(ROOT,dir);
   if(fs.existsSync(full)&&fs.readdirSync(full).some(s=>s.endsWith('.json')))
     throw Error('PRODUCTION_QUEUE_NOT_EMPTY');
 }
 if(fs.existsSync(file))throw Error('DIAGNOSTIC_PROBE_ALREADY_EXISTS_NO_RETRY');
 return Math.floor(age/1000);
}
const command=process.argv[2]||'status';
try{
 if(command==='create'||command==='arm-after-reply'||command==='arm-hidden-after-reply'){
   const hiddenOnly=command==='arm-hidden-after-reply';
   const deferred=command!=='create';
   const heartbeat_age_seconds=assertReady({deferred});
   const id='LIVE_BRIDGE_PROBE_'+crypto.randomBytes(10).toString('hex').toUpperCase();
   const p={schema_version:1,id,created_at:new Date().toISOString(),status:'PENDING',
     defer_until_assistant_idle:deferred,require_hidden_tab:hiddenOnly,
     require_edge_minimized:hiddenOnly,
     purpose:hiddenOnly?'one-shot hidden-tab focus-free delivery acceptance; no production event':
       'one-shot visible ChatGPT editor delivery acceptance; no production event'};
   atomicJson(file,p);
   out({ok:true,code:hiddenOnly?'HIDDEN_PROBE_ARMED':(deferred?'PROBE_ARMED_AFTER_REPLY':'PROBE_CREATED'),
     id,heartbeat_age_seconds,requires_hidden_tab:hiddenOnly,
     requires_new_extension_reload:false,automatic_send_not_yet_proven:true});
 }else if(command==='status'){
   const p=read(file);
   if(!p){out({ok:true,code:'NO_PROBE'});process.exit(0)}
   const journal=read(path.join(ROOT,'state','visible-extension',p.id+'.probe.json'));
   out({ok:true,code:'PROBE_STATUS',id:p.id,status:p.status,
     created_at:p.created_at,confirmed_at:p.confirmed_at||null,
     journal_state:journal?.state||null,
     accepted:p.status==='CONFIRMED'&&journal?.state==='CONFIRMED'});
 }else throw Error('USAGE: create|arm-after-reply|arm-hidden-after-reply|status');
}catch(e){out({ok:false,code:String(e.message||e)});process.exitCode=1}
