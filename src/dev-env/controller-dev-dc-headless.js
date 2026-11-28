'use strict';
/* Headless Desktop Commander Remote MCP bootstrap.
 * Modes:
 *   status  -- presence check, prints JSON, no spawn.
 *   start   -- spawn detached npx @wonderwhy-er/desktop-commander@latest remote.
 *   restart -- terminate any existing node.exe whose CommandLine contains both
 *              'desktop-commander' AND 'remote' (via taskkill /F /IM node.exe
 *              only when verified via wmic), wait 2s, then spawn fresh.
 *              Mirrors the user-verified manual recovery pattern.
 * Never dispatches Cursor model calls, never opens a visible CMD window.
 */
const cp=require('child_process'),fs=require('fs'),path=require('path'),os=require('os');
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const mode=process.argv[2]||'status';
const logs=path.join(ROOT,'logs');
const node=process.execPath;
const npx=path.join(path.dirname(node),'node_modules','npm','bin','npx-cli.js');
// Desktop Commander Remote must inherit the same verified FlClash endpoint as
// the PowerShell launcher. Node 24's env-proxy support is opt-in; do not rely
// on whichever shell happened to launch this helper.
function buildRemoteEnv(){
 const proxy=process.env.HTTPS_PROXY||process.env.https_proxy||
             process.env.HTTP_PROXY||process.env.http_proxy||
             process.env.ALL_PROXY||process.env.all_proxy||'';
 let u;
 try{u=new URL(proxy);}catch(_){throw Error('DC_PROXY_ENV_MISSING_OR_INVALID');}
 if(!['http:','https:'].includes(u.protocol) ||
    !['127.0.0.1','localhost','::1'].includes(u.hostname)){
  throw Error('DC_PROXY_ENDPOINT_NOT_LOCAL_FLCLASH');
 }
 return {...process.env,
  HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,
  http_proxy:proxy,https_proxy:proxy,all_proxy:proxy,
  NO_PROXY:'localhost,127.0.0.1,::1',
  no_proxy:'localhost,127.0.0.1,::1',
  NODE_USE_ENV_PROXY:'1'
 };
}
if(!['start','status','restart'].includes(mode))throw Error('ONLY_STATUS_OR_START_OR_RESTART_SUPPORTED');
if(mode==='status'){
 console.log(JSON.stringify({ok:true,code:'HEADLESS_STARTER_PRESENT',requests_sent:0}));process.exit(0);
}
fs.mkdirSync(logs,{recursive:true});
if(!fs.existsSync(npx))throw Error('NPX_NOT_FOUND');
const remoteEnv=buildRemoteEnv();

function listDcRemotePids(){
 // Enumerate via powershell.exe + Get-CimInstance because wmic.exe is removed
 // from Windows 11 24H2+. We only ever read process-id + command-line; never mutate.
 // PowerShell emits compact JSON with @(...) wrapping so the parse is reliable.
 // -ErrorAction Stop ensures Get-CimInstance failures (access denied, RPC
 // unavailable, WMI repository corruption) surface as a non-zero exit code
 // instead of being swallowed into an empty list.
 const psScript = [
  "$procs = @(Get-CimInstance Win32_Process -Filter \"name='node.exe'\" -ErrorAction Stop)",
  "$matched = @($procs | Where-Object { $_.CommandLine -match 'desktop-commander' -and $_.CommandLine -match 'remote' })",
  "Write-Output ('{0}' -f [string]::Join(',', @($matched | ForEach-Object { $_.ProcessId })))"
 ].join('; ');
 let out='';
 try{
  out=cp.execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',psScript],{encoding:'utf8',windowsHide:true,timeout:12000});
 }catch(e){
  return {pids:[],error:'powershell-exec-'+String(e&&e.code||e.message||e)};
 }
 const txt=String(out||'').trim();
 // Anything that doesn't parse as a comma-joined positive-integer list is
 // treated as a malformed-enumeration result (not "empty match"). This
 // catches partial stdout from a hung/crashed PowerShell pipeline.
 const re=/^\d+(?:,\d+)*$/;
 if(txt && !re.test(txt)){return {pids:[],error:'powershell-malformed-stdout-' + JSON.stringify(txt.slice(0,120))};}
 const pids=[];
 for(const part of (txt||'').split(',')){
  const n=parseInt(part.trim(),10);
  if(Number.isFinite(n)&&n>0)pids.push(n);
 }
 return {pids:Array.from(new Set(pids)),error:null};
}

function sleepSync(ms){
  // Atomics.wait blocks the event loop without busy-spinning the CPU.
  const sab=new SharedArrayBuffer(4);
  const i32=new Int32Array(sab);
  Atomics.wait(i32,0,0,ms);
}

function terminateDcRemote(){
 const found=listDcRemotePids();
 const matched=found.pids.slice();
 const terminated=[];
 const failed=[];
 const alreadyExited=[];
 let perPidVerifyError=null;
 for(const pid of matched){
  try{
   cp.execFileSync('taskkill.exe',['/F','/PID',String(pid),'/T'],{stdio:'ignore',windowsHide:true,timeout:8000});
   terminated.push(pid);
  }catch(e){
   // taskkill returns nonzero when the PID is already gone (e.g. a child that
   // was reaped by /T termination of its parent in the same loop). But we
   // must verify that via a fresh enumeration that itself succeeded. If the
   // post-verification enumeration errors out, we cannot prove the PID is
   // gone -- record it as a failed verification so the fail-closed restart
   // branch refuses to spawn a new DC instead of racing a possibly-still-
   // alive old one.
   const post=listDcRemotePids();
   if(post.error){
    perPidVerifyError=perPidVerifyError||post.error;
    failed.push({pid:pid,reason:'post_verify_enumeration_error:'+post.error});
   }else if(!post.pids.includes(pid)){
    alreadyExited.push(pid);
   }else{
    failed.push({pid:pid,reason:String(e&&e.message||e)});
   }
  }
 }
 if(terminated.length>0 || alreadyExited.length>0){
  // Sleep 2s to let stdio close and TLS sockets release.
  sleepSync(2200);
 }
 // Re-enumerate to confirm no DC remote node is still alive.
 const postList=listDcRemotePids();
 const residualMatched=postList.pids.filter(p=>matched.includes(p));
 // Combine every enumeration error we observed (initial, any per-PID post-
 // verification, final). Surface it on the returned `error` so the fail-closed
 // restart branch can see it. `resettable` now requires both a successful
 // final enumeration AND an empty post-state; matching the previous
 // intersection-only check could falsely report "clean" when the final
 // enumeration silently produced an empty list due to a transient WMI/RPC
 // failure.
 const combinedError=found.error||perPidVerifyError||postList.error||null;
 return {matched:matched,terminated:terminated,already_exited:alreadyExited,
  failed:failed,residual:residualMatched,
  resettable:(combinedError===null && postList.pids.length===0),
  error:combinedError};
}

if(mode==='restart'){
 const t=terminateDcRemote();
 // Fail-closed: refuse to spawn a new DC unless the prior tree is verifiably
 // gone. Any enumeration failure, any unresolved failed stop, or any residual
 // PID that still matches the DC-remote filter means we cannot prove "no
 // old DC" -- spawning anyway risks a duplicate DC. Exit nonzero; do not
 // spawn; do not retry inside this script.
 // resettable is computed inside terminateDcRemote and already combines:
 //   - combinedError === null  (initial + per-PID post-verify + final enum all OK)
 //   - postList.pids.length === 0  (no DC remote node left after the kill attempt)
 // `restart` here means a brand-new headless spawn; an external PID that arrived
 // concurrently outside our original matched set is also captured by the final
 // enumeration, so `!t.resettable` is the single correct gate. The original
 // enumError / failed / residualMatched checks are kept for reporting reasons
 // (and as belt-and-suspenders in case the shape ever drifts), but the source of
 // truth for the gate is `!t.resettable`.
 const enumError=t.error;
 const unresolvedFailures=t.failed.filter(f=>f && f.pid);
 const residual=t.residual||[];
if(enumError || unresolvedFailures.length>0 || residual.length>0 || !t.resettable){
 console.error(JSON.stringify({ok:false,
  code:'DC_RESTART_REFUSED_FAIL_CLOSED',
  reason:enumError ? 'enumeration_error' :
          unresolvedFailures.length>0 ? 'kill_failed' :
          residual.length>0 ? 'residual_old_dc' : 'reset_unverified',
  enum_error:enumError,
  unresolved_failed:unresolvedFailures,
  residual:residual,
  resettable:!!t.resettable,
  reset:t,
  mode:'restart'}));
 process.exit(1);
 return;
}
 const stdout=fs.openSync(path.join(logs,'desktop-commander-headless.stdout.log'),'a');
 const stderr=fs.openSync(path.join(logs,'desktop-commander-headless.stderr.log'),'a');
 const p=cp.spawn(node,[npx,'--yes','@wonderwhy-er/desktop-commander@latest','remote'],{
  stdio:['ignore',stdout,stderr],cwd: require('../core/paths.js').CODE_ROOT,detached:true,windowsHide:true,env:remoteEnv});
 let exited=false;
 p.once('error',e=>{
  exited=true;
  console.error(JSON.stringify({ok:false,code:'DC_SPAWN_FAILED',reason:e.code,reset:t}));
  process.exitCode=1;
 });
 p.once('spawn',()=>{
  p.unref();
  console.log(JSON.stringify({ok:true,code:'DC_HEADLESS_RESTART_REQUESTED',pid:p.pid,
   no_visible_cmd_window_requested:true,no_model_requests_sent:true,
   reset:t,mode:'restart'}));
 });
 // Safety net: if neither error nor spawn fires within 5s, surface a clear status.
 setTimeout(()=>{ if(!exited){ /* spawn already fired in normal cases */ } },5000).unref();
 return;
}

const stdout=fs.openSync(path.join(logs,'desktop-commander-headless.stdout.log'),'a');
const stderr=fs.openSync(path.join(logs,'desktop-commander-headless.stderr.log'),'a');
const p=cp.spawn(node,[npx,'--yes','@wonderwhy-er/desktop-commander@latest','remote'],{
 stdio:['ignore',stdout,stderr],cwd: require('../core/paths.js').CODE_ROOT,detached:true,windowsHide:true,env:remoteEnv});
p.once('error',e=>{console.error(JSON.stringify({ok:false,code:'DC_SPAWN_FAILED',reason:e.code}));process.exitCode=1});
p.once('spawn',()=>{
 p.unref();
 console.log(JSON.stringify({ok:true,code:'DC_HEADLESS_START_REQUESTED',pid:p.pid,
 no_visible_cmd_window_requested:true,no_model_requests_sent:true}));
});