'use strict';
/* User-invoked, READ-ONLY desktop BAT doctor. Does not launch GUI or models. */
const path=require('path'),cp=require('child_process');
const root=__dirname;
function run(exe,args,timeout=25000){
 const p=cp.execFileSync(exe,args,{encoding:'utf8',windowsHide:true,timeout,maxBuffer:2*1024*1024});
 return JSON.parse(p.trim());
}
(async()=>{
 const checks={},issues=[],notes=[];
 let env,model,bridge;
 try{
  env=run('powershell.exe',['-NoProfile','-NonInteractive',
   '-ExecutionPolicy','Bypass','-File',path.join(root,'controller-dev-environment.ps1'),'-Status']);
 }catch(e){issues.push('ENVIRONMENT_STATUS_UNAVAILABLE');}
 try{bridge=run(process.execPath,[path.join(root,'visible-tab-status.js')]);}
 catch(e){issues.push('BRIDGE_STATUS_UNAVAILABLE');}
 try{model=run(process.execPath,[path.join(root,'cursor-primary-cdp-model-controls.js')]);}
 catch(e){issues.push('CURSOR_CDP_MODEL_INSPECTION_FAILED');}
 if(env){
  const val=env;
  checks.original_cursor_cdp=val.cursor?.ready===true&&val.cursor?.main_count===1&&val.cursor?.listener_count===1;
  checks.clash=val.clash_running===true;
  checks.edge=val.edge_running===true;
  checks.remote_process_with_tls=val.remote_desktop?.established_tls443===true;
  checks.headless_scheduler=val.scheduler?.valid===true;
 }
 if(bridge){
  checks.relay=bridge.relay_running===true;
  checks.watcher=bridge.watcher_running===true;
  checks.edge_extension_heartbeat=bridge.target_tab_heartbeat==='FRESH';
  checks.transport_is_visible_extension=bridge.mode==='visible-extension'&&bridge.legacy_running===false;
  checks.event_queue_clear=bridge.inflight_events===0&&bridge.pending_events===0;
  if(!checks.event_queue_clear)notes.push('EVENT_QUEUE_NOT_EMPTY__CHECK_CONTROLLER_EVENTS');
 }
 if(model){
  const names=(model.buttons||[]).filter(x=>x.visible===true).map(x=>x.trigger_text);
  checks.cursor_opus_model_selected=names.length>=1&&names.length<=3&&
    names.every(n=>n==='GPT-6 Astra Medium');
  checks.cursor_unique_composer=model.editorCount===1;
 }
 for(const [key,value] of Object.entries(checks)){
  if(!value&&key!=='event_queue_clear')issues.push(key.toUpperCase()+'_NOT_READY');
 }
 notes.push('REMOTE_TLS_SOCKET_DOES_NOT_PROVE_AUTHENTICATED_ONLINE__USE_CHATGPT_REMOTE_PING');
 const result={ok:issues.length===0,code:issues.length===0?'DOCTOR_CORE_READY':'DOCTOR_CORE_DEGRADED',
   checks,issues,notes,original_cursor_pid:env?.cursor?.process_id||null,
   no_processes_started:true,no_model_requests_sent:true,no_file_mutations:true};
 console.log(JSON.stringify(result,null,2));
 if(issues.length)process.exitCode=3;
})().catch(e=>{console.error(JSON.stringify({ok:false,code:'DOCTOR_UNEXPECTED_ERROR',error:String(e.message||e)}));process.exitCode=4});
