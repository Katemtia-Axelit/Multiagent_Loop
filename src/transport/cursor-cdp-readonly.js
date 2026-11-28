'use strict';
// Read-only Cursor Electron CDP capabilities check.
// Does NOT relaunch Cursor, open a debug port, request model output or focus windows.
const cp=require('child_process'),http=require('http'),os=require('os'),path=require('path');
const {findPuppeteer}=require('./focus-free-transport.js');
function processes(){
 const command=`$x=Get-CimInstance Win32_Process|Where-Object{$_.Name -eq 'Cursor.exe'}|Select-Object ProcessId,CommandLine;$x|ConvertTo-Json -Compress`;
 const raw=cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
   {encoding:'utf8',timeout:12000}).trim();
 if(!raw)return [];
 const parsed=JSON.parse(raw);
 return Array.isArray(parsed)?parsed:[parsed];
}
function debugPorts(ps){
 const ports=[];
 for(const p of ps){
   const line=String(p.CommandLine||'');
   const match=line.match(/--remote-debugging-port=(\d{2,5})/i);
   if(match){const port=Number(match[1]);if(port>0&&port<65536)ports.push({pid:p.ProcessId,port});}
 }
 return ports;
}
function localVersion(port){
 return new Promise((resolve,reject)=>{
   const req=http.get({hostname:'127.0.0.1',port,path:'/json/version',timeout:1500},r=>{
     let buf='';r.setEncoding('utf8');
     r.on('data',part=>{if(buf.length<30000)buf+=part});
     r.on('end',()=>{try{const json=JSON.parse(buf);resolve({browser:json.Browser,websocket:json.webSocketDebuggerUrl})}catch(e){reject(e)}});
   });
   req.on('timeout',()=>req.destroy(new Error('LOCAL_CDP_TIMEOUT')));
   req.on('error',reject);
 });
}
async function inspect(){
 const ps=processes(),ports=debugPorts(ps);
 if(!ports.length)return {ok:true,code:'CURSOR_CDP_NOT_ENABLED',processes:ps.length,
   next_step:'Launch a dedicated Cursor instance with loopback CDP after active Worker finishes; do not restart it now'};
 const targets=[];
 for(const v of ports){
   try{const info=await localVersion(v.port);
     targets.push({pid:v.pid,port:v.port,local_endpoint:true,browser:info.browser})}
   catch(e){targets.push({pid:v.pid,port:v.port,code:'DEBUG_ENDPOINT_UNREACHABLE'})}
 }
 return {ok:true,code:'CURSOR_CDP_DISCOVERED',targets};
}
async function listTargets(){
 const status=await inspect();
 if(status.code!=='CURSOR_CDP_DISCOVERED')return status;
 const p=status.targets.find(p=>p.local_endpoint);
 if(!p)return {ok:false,code:'NO_REACHABLE_CDP'};
 const puppet=findPuppeteer();
 const browser=await puppet.connect({browserURL:'http://127.0.0.1:'+p.port});
 try{
   const pages=await browser.pages();
   return {ok:true,code:'CURSOR_CDP_READONLY',count:pages.length,
     views:await Promise.all(pages.map(async x=>({title:(await x.title()).slice(0,120),
       url:x.url().slice(0,160)})))};
 }finally{browser.disconnect()}
}
if(require.main===module){
 const command=process.argv[2]||'inspect';
 const promise=command==='inspect'?inspect():command==='views'?listTargets():Promise.reject(new Error('inspect|views'));
 promise.then(res=>console.log(JSON.stringify(res))).catch(e=>{console.error(JSON.stringify({ok:false,code:String(e.message)}));process.exitCode=1});
}
module.exports={inspect,processes,debugPorts,localVersion};
