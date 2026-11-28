#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const { DATA_ROOT: ROOT } = require('../../src/core/paths.js');
const LOOP=path.join(require('../../src/core/paths.js').CODE_ROOT, 'src', 'collect', 'controller-loop.js');
const INBOX=path.join(ROOT,'controller-inbox.js');
const SUP=path.join(ROOT,'batch-supervisor.js');
const probeRoot=path.join(os.homedir(),'.cursor','projects','controller-loop-reliability-probe','agent-transcripts','probe-conv');
const transcript=path.join(probeRoot,'probe-conv.jsonl');
const token='CONTROLLER_LOOP_SYNTH_ASK_PROBE_'+Date.now();
const statePath=path.join(ROOT,'state',token+'.json');
const reviewPath=path.join(ROOT,'reviews',token+'.json');
const batchId='CONTROLLER_LOOP_SYNTH_BATCH_'+Date.now();
const batchPath=path.join(ROOT,'batch-ledgers',batchId+'.json');
function sleep(ms){return new Promise(r=>setTimeout(r,ms))}
function readJson(p){return JSON.parse(fs.readFileSync(p,'utf8'))}
function run(cmd,args){return cp.spawnSync(cmd,args,{encoding:'utf8',windowsHide:true})}
function assert(x,msg){if(!x)throw new Error(msg)}
function line(o){return JSON.stringify(o)+'\n'}
async function main(){
 fs.mkdirSync(probeRoot,{recursive:true});
 fs.writeFileSync(transcript,
   line({role:'user',message:{content:[{type:'text',text:'TASK_TOKEN: '+token}]}})+
   line({role:'assistant',message:{content:[{type:'tool_use',name:'AskQuestion',id:'ask1',input:{question:'Synthetic controller decision?'}}]}}),
   'utf8');
 const watcher=cp.spawn(process.execPath,[LOOP,'watch',token,'2','1'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 await sleep(1300);
 const s1=readJson(statePath);
 assert(s1.state==='NEEDS_CONTROLLER_DECISION','watcher did not enter NEEDS_CONTROLLER_DECISION: '+s1.state);
 const inbox1=JSON.parse(run(process.execPath,[INBOX,'--token',token]).stdout);
 assert(inbox1.count===1&&inbox1.items[0].action==='ANSWER_CURSOR_QUESTION','inbox did not surface pending question');
 fs.appendFileSync(transcript,line({role:'user',message:{content:[{type:'text',text:'Controller answer: continue'}]}}),'utf8');
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>{try{watcher.kill()}catch{};reject(new Error('watcher did not exit after resume'))},7000);watcher.on('exit',()=>{clearTimeout(t);resolve()})});
 const s2=readJson(statePath);
 assert(s2.state==='TIMEOUT','watcher did not resume then consume active timeout: '+s2.state);

 let r=run(process.execPath,[SUP,'open',batchId,'synthetic reliability batch']); assert(r.status===0,'batch open failed '+r.stdout+r.stderr);
 r=run(process.execPath,[SUP,'add',batchId,token,'SYNTH-ASK','question/watch/inbox integration']); assert(r.status===0,'batch add failed');
 r=run(process.execPath,[SUP,'resolve',batchId,token,'EXPECTED_TIMEOUT','synthetic probe completed after controller-decision resume']); assert(r.status===0,'batch resolve failed '+r.stdout+r.stderr);
 r=run(process.execPath,[SUP,'close',batchId]); assert(r.status===0,'batch close failed '+r.stdout+r.stderr);
 const b=readJson(batchPath); assert(b.status==='CLOSED'&&b.closure_digest,'closed batch missing durable closure snapshot/digest');

 const events=fs.readdirSync(path.join(ROOT,'events')).filter(f=>f.endsWith('.json')).map(f=>readJson(path.join(ROOT,'events',f))).filter(e=>e.task_token===token);
 assert(events.some(e=>e.event_type==='TASK_NEEDS_CONTROLLER_DECISION'),'missing NEEDS_CONTROLLER_DECISION event');
 assert(events.some(e=>e.event_type==='TASK_RESUMED_AFTER_DECISION'),'missing RESUMED event');

 console.log(JSON.stringify({ok:true,token,batch_id:batchId,states:[s1.state,s2.state],events:events.map(e=>e.event_type),batch_status:b.status,closure_digest:b.closure_digest},null,2));
 fs.rmSync(path.join(os.homedir(),'.cursor','projects','controller-loop-reliability-probe'),{recursive:true,force:true});
 fs.rmSync(statePath,{force:true}); fs.rmSync(batchPath,{force:true}); fs.rmSync(reviewPath,{force:true});
 for(const f of fs.readdirSync(path.join(ROOT,'events')).filter(f=>f.endsWith('.json'))){const p=path.join(ROOT,'events',f);try{if(readJson(p).task_token===token)fs.rmSync(p,{force:true})}catch{}}
}
main().catch(e=>{console.error(e.stack||String(e));process.exitCode=1});
