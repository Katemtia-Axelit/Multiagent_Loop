'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),http=require('http');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const maybe=p=>{try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{return null}};
const isAlive=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}};
const pidState=name=>{
 const p=path.join(ROOT,name+'.pid');
 const pid=fs.existsSync(p)?Number(fs.readFileSync(p,'utf8').trim()):0;
 return {running:Number.isSafeInteger(pid)&&pid>0&&isAlive(pid)};
};
const evtDir=path.join(ROOT,'events');
const countFiles=folder=>{
 try{return fs.readdirSync(path.join(evtDir,folder),{withFileTypes:true})
  .filter(e=>e.isFile()&&e.name.endsWith('.json')).length}catch{return 0};
};
const relayHealth=()=>new Promise(resolve=>{
 const secret=maybe(path.join(ROOT,'visible-tab-secret.json'))?.key;
 if(typeof secret!=='string'||!secret){resolve(null);return;}
 let settled=false;
 const finish=value=>{if(!settled){settled=true;resolve(value)}};
 const req=http.request({hostname:'127.0.0.1',port:37951,path:'/v1/health',method:'POST',
  headers:{'content-type':'application/json','x-controller-key':secret}},res=>{
   let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);
   res.on('end',()=>{try{finish(JSON.parse(body))}catch{finish(null)}});
  });
 req.on('error',()=>finish(null));req.setTimeout(1500,()=>{req.destroy();finish(null)});req.end('{}');
});
const actionableCount=()=>{
 try{
  const {actionability}=require('../transport/focus-free-bridge.js');let count=0;
  for(const entry of fs.readdirSync(evtDir,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.json'))){
   const event=maybe(path.join(evtDir,entry.name));
   if(event&&actionability(event,ROOT).code==='ACTIONABLE')count++;
  }
  return count;
 }catch{return null}
};
async function main(){
 const config=maybe(path.join(ROOT,'transport-mode.json'))||{mode:'unknown'};
 const bridge=maybe(path.join(ROOT,'bridge-config.json'))||{};
 const heartbeat=maybe(path.join(ROOT,'state','visible-extension','last-tab-observed.json'));
 const since=heartbeat?.observed_at?Date.now()-Date.parse(heartbeat.observed_at):null;
 const extensionFresh=Number.isFinite(since)&&since>=0&&since<120000;
 const activeLegacy=pidState('chatgpt-bridge').running;
 const relayActive=pidState('visible-tab-relay').running;
 const health=relayActive?await relayHealth():null;
 const inflight=countFiles('inflight');
 const actualBlockers=[];
 if(config.mode!=='visible-extension')actualBlockers.push('WRONG_TRANSPORT_MODE');
 if(!relayActive)actualBlockers.push('RELAY_NOT_RUNNING');
 if(!health)actualBlockers.push('RELAY_HEALTH_UNAVAILABLE');
 if(health?.active===true)actualBlockers.push('RELAY_ACTIVE_EVENT_REQUIRES_RECONCILIATION');
 if(inflight>0)actualBlockers.push('INFLIGHT_REQUIRES_RECONCILIATION');
 if(!extensionFresh)actualBlockers.push('TARGET_HEARTBEAT_NOT_FRESH');
 if(heartbeat?.target_matched!==true)actualBlockers.push('TARGET_NOT_MATCHED');
 if(heartbeat?.editor_present!==true)actualBlockers.push('EDITOR_NOT_FOUND');
 if(heartbeat?.editor_empty!==true)actualBlockers.push('EDITOR_NOT_EMPTY');
 if(heartbeat?.assistant_busy===true)actualBlockers.push('ASSISTANT_BUSY');
 if(heartbeat?.assistant_stable!==true)actualBlockers.push('ASSISTANT_NOT_STABLY_IDLE');
 const extManifest=maybe(path.join(ROOT,'edge-visible-extension','manifest.json'));
 const watchdogSettings=maybe(path.join(ROOT,'state','controller-watchdog','settings.json'))||{};
 const watchdogLast=maybe(path.join(ROOT,'state','controller-watchdog','last-inspection.json'))||{};
 if(heartbeat?.bridge_version!==extManifest?.version)actualBlockers.push('EXTENSION_VERSION_MISMATCH');
 if(health?.target_chat_url&&bridge.chat_url&&health.target_chat_url!==bridge.chat_url)actualBlockers.push('RELAY_TARGET_MISMATCH');
 const status={
  ok:true,mode:config.mode,legacy_running:activeLegacy,relay_running:relayActive,
  relay_active_event:health?.active??null,relay_health_code:health?.code??null,
  target_chat_url:bridge.chat_url||health?.target_chat_url||null,
  watcher_running:pidState('long-running-watch').running,
  late_handoff_watcher_running:pidState('late-handoff-watch').running,
  controller_watchdog_running:pidState('controller-activity-watchdog').running,
  controller_watchdog_paused:watchdogSettings.paused===true,
  controller_watchdog_last_checked_at:watchdogLast.checked_at||null,
  controller_watchdog_active_tasks:watchdogLast.active_tasks||0,
  controller_watchdog_historical_unresolved:(watchdogLast.historical_unresolved||[]).length,
  target_tab_heartbeat:extensionFresh?'FRESH':heartbeat?'STALE':'NOT_SEEN',
  heartbeat_age_seconds:Number.isFinite(since)?Math.max(0,Math.round(since/1000)):null,
  safe_to_cutover:!!(relayActive&&extensionFresh&&inflight===0&&config.mode==='legacy'),
  inflight_events:inflight,pending_events:countFiles('.'),actionable_events:actionableCount(),
  delivery_ready:actualBlockers.length===0,delivery_blockers:actualBlockers,
  extension_folder:path.join(ROOT,'edge-visible-extension'),
  next_step:actualBlockers.length?
   (heartbeat?.assistant_busy===true?
     'Configured project subcontroller is working; keep the target unchanged and let Relay wait for stable idle':
     (!extensionFresh?
       'Open the configured project subcontroller conversation; do not rebind to the infrastructure-repair conversation':
       'Resolve delivery blockers without changing Controller ownership')):
   'Transport and target are ready; verify the next event reaches CONFIRMED'
 };
 console.log(JSON.stringify(status,null,2));
}
main().catch(e=>{console.error(String(e.stack||e));process.exitCode=1});
