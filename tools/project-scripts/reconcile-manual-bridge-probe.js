#!/usr/bin/env node
'use strict';
// Explicit operator resolution of one claimed, never-submitted diagnostic.
// Preserves evidence; does not mark a bridge confirmation or touch Batch files.
const fs=require('fs'),path=require('path');
const {ROOT,atomicJson}=require('../../src/transport/focus-free-transport.js');
const id=process.argv[2];
const allowed=/^LIVE_BRIDGE_PROBE_[A-Za-z0-9_-]{12,64}$/;
const root=path.join(ROOT,'state','visible-extension');
const probeFile=path.join(root,'diagnostic-probe.json');
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch{return null}};
function resolve(){
 if(!allowed.test(id||''))throw Error('INVALID_PROBE_ID');
 const journalPath=path.join(root,id+'.probe.json');
 const destination=path.join(root,'resolved-probes',id+'.json');
 const resolutionFile=path.join(root,'resolved-probes',id+'.resolution.json');
 const probe=read(probeFile),journal=read(journalPath);
 if(!probe||probe.id!==id||probe.status!=='CLAIMED'||
   !journal||journal.id!==id||journal.state!=='CLAIMED')
   throw Error('NOT_A_CLAIMED_UNSENT_PROBE');
 if(fs.existsSync(destination)||fs.existsSync(resolutionFile))
   throw Error('RESOLUTION_ALREADY_EXISTS');
 const record={schema_version:1,id,
   source_probe_status:'CLAIMED',source_journal_state:'CLAIMED',
   resolution:'MANUALLY_SENT_BY_USER_NOT_AUTOMATED',
   reason:'User explicitly reported that the bridge left the text as an unsent draft, then manually sent the diagnostic text in the conversation.',
   bridge_intent_seen:false,bridge_confirmation_seen:false,
   automatic_delivery_accepted:false,
   recorded_at:new Date().toISOString(),
   source_journal:journalPath,
   archived_probe:destination};
 atomicJson(resolutionFile,record);
 fs.mkdirSync(path.dirname(destination),{recursive:true});
 fs.renameSync(probeFile,destination);
 return {ok:true,code:'MANUAL_RESOLUTION_ARCHIVED',id,
   original_journal_untouched:true,auto_delivery_accepted:false,
   active_relay_restart_required:true};
}
try{console.log(JSON.stringify(resolve(),null,2))}
catch(e){console.log(JSON.stringify({ok:false,code:String(e.message||e)}));process.exitCode=1}
