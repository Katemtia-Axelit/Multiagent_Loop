'use strict';
/** One-time formal MAIN-profile M4 read-only diagnosis. Never replay this task token. */
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),cp=require('child_process');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {OneShotDispatcher,atomicJson,validateEnvelope}=require('../../src/driver/cursor-focus-free-core.js');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const token='LT_M4_WRITE_ENVELOPE_DIAG_ASK_TOKEN_20261008';
const source=path.join(root,'tasks',token+'.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const parseLines=file=>fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).flatMap(t=>{try{return[JSON.parse(t)]}catch{return[]}});
const getController=(...args)=>{
 const p=cp.spawnSync('node.exe',[path.join(root,'controller-loop.js'),...args],{
  encoding:'utf8',timeout:90000,windowsHide:true,maxBuffer:512*1024});
 if(p.status!==0||p.error)throw Error('CONTROLLER_COMMAND_FAILED_'+args[0]+'_'+(p.stderr||'').slice(0,180));
 const d=JSON.parse(p.stdout||'{}');if(!d.ok)throw Error('CONTROLLER_REFUSED_'+d.code);
 return d;
};
class MainM4DiagnosticDriver extends PrimaryCursorCDPDriver{
 async confirm(taskToken){
  if(taskToken!==token||!this.created)throw Error('INVALID_M4_CONFIRMATION_REQUEST');
  const stateFile=path.join(root,'state','cursor-focus-free',token+'.json');
  const leaf=path.basename(this.workspace);
  const traceRoot=path.join(os.homedir(),'.cursor','agent-traces',leaf);
  for(let attempt=0;attempt<115;attempt++){
   this.osGuard();
   const j=JSON.parse(fs.readFileSync(stateFile,'utf8'));
   if(j.state!=='SUBMITTING'||!j.submit_intent_at)throw Error('SUBMIT_INTENT_NOT_DURABLE');
   const start=Date.parse(j.submit_intent_at),matches=[];
   if(fs.existsSync(traceRoot)){
    for(const name of fs.readdirSync(traceRoot)){
     if(!/^[0-9a-f-]{36}$/i.test(name))continue;
     const dir=path.join(traceRoot,name),handoff=path.join(dir,'LATEST_HANDOFF.md'),
       response=path.join(dir,'responses.jsonl');
     if(!fs.existsSync(handoff)||!fs.existsSync(response))continue;
     const md=fs.readFileSync(handoff,'utf8');
     if(!md.includes('TASK_TOKEN: '+token)||!md.includes('| Project | '+leaf+' |'))continue;
     if(!md.toLowerCase().replace(/\\/g,'/').includes(this.workspace.toLowerCase().replace(/\\/g,'/')))continue;
     const rows=parseLines(response).filter(x=>x.conversation_id===name&&
       typeof x.text==='string'&&x.text.includes('TASK_TOKEN: '+token)&&
       md.includes(x.generation_id)&&Date.parse(x.timestamp)>=start&&
       x.text.length<14000);
     if(rows.length!==1)continue;
     const answer=rows[0].text.trim();
     const first=answer.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
     if(first.filter(x=>x==='TASK_TOKEN: '+token).length<1)continue;
     const sha=crypto.createHash('sha256').update(md).digest('hex');
     matches.push({conversation_id:name,generation_id:rows[0].generation_id,
       response_timestamp:rows[0].timestamp,handoff_sha256:sha,handoff_path:handoff,
       response_length:answer.length,diagnosis_has_observation:/OBSERVED|已观测|实际观察|观察到|直接证据|证据/i.test(answer),
       diagnosis_has_uncertainty:/NOT OBSERVED|无法确定|未知|未观测|未证实|假设|推断|不确定|BLOCKED/i.test(answer)});
    }
   }
   if(matches.length>1)throw Error('MULTIPLE_M4_HANDOFF_MATCHES_NO_RETRY');
   if(matches.length===1)return {new_chat:true,verified_handoff:true,evidence:matches[0]};
   await sleep(1550);
  }
  throw Error('M4_DIAG_HANDOFF_NOT_CONFIRMED_NO_RETRY');
 }
}
(async()=>{
 const env=JSON.parse(fs.readFileSync(source,'utf8'));
 if(env.task_token!==token||env.mutation!=='READ_ONLY'||env.mode!=='Ask'||env.chat!=='NEW'||
    env.subagent_policy!=='DENY_INTERNAL'||validateEnvelope(env).length)throw Error('M4_CONTRACT_INVALID');
 for(const sub of ['state/'+token+'.json','dispatches/'+token+'.json','state/cursor-focus-free/'+token+'.json']){
  if(fs.existsSync(path.join(root,sub)))throw Error('M4_TOKEN_ALREADY_USED_NO_RETRY');
 }
 const driver=new MainM4DiagnosticDriver({root,workspace:env.workspace});
 try{
  const dispatcher=new OneShotDispatcher({root,driver});
  const preflight=await dispatcher.preflight(env);
  console.log(JSON.stringify({step:'PREFLIGHT',...preflight}));
  if(!preflight.ok)throw Error('M4_PREFLIGHT_REFUSED_'+preflight.code);
  if(process.argv[2]==='preflight')return;
  if(process.argv[2]!=='send')throw Error('EXPLICIT_SEND_ARG_REQUIRED');
  getController('register',source);
  const result=await dispatcher.dispatch(env);
  console.log(JSON.stringify({step:'DISPATCH',...result}));
  if(!result.ok){
   const uncertain=result.code==='AMBIGUOUS_NO_RETRY';
   getController('mark',token,uncertain?'NEEDS_CONTROLLER_DECISION':'DISPATCH_FAILED',
    JSON.stringify({transport:'PRIMARY_CURSOR_CDP_READ_ONLY',code:result.code,no_retry:true}));
   process.exitCode=1;return;
  }
  const j=JSON.parse(fs.readFileSync(result.journal,'utf8'));
  if(j.state!=='CONFIRMED'||!j.evidence?.conversation_id)throw Error('FORMAL_EVIDENCE_MISSING');
  const receipt=path.join(root,'dispatches',token+'.json');
  const output={schema_version:1,task_id:env.task_id,task_token:token,status:'SUBMITTED',
   updated_at:new Date().toISOString(),cursor_pid:driver.pid,workspace:env.workspace,
   chat:'NEW',requested_mode:env.mode,verified_mode:env.mode,mutation:'READ_ONLY',
   ui_transport:'ORIGINAL_MAIN_CURSOR_ELECTRON_CDP_NO_FOCUS',
   transport_journal:result.journal,conversation_id:j.evidence.conversation_id,
   generation_id:j.evidence.generation_id,handoff_sha256:j.evidence.handoff_sha256,
   handoff_path:j.evidence.handoff_path,no_os_keys_or_clipboard:true};
  const fd=fs.openSync(receipt,'wx');
  try{fs.writeFileSync(fd,JSON.stringify(output,null,2)+'\n')}finally{fs.closeSync(fd)}
  getController('mark',token,'DISPATCHED',JSON.stringify({dispatch_receipt:receipt,
   ui_transport:'ORIGINAL_MAIN_CURSOR_ELECTRON_CDP_NO_FOCUS',
   conversation_id:j.evidence.conversation_id,verified_mode:env.mode}));
  console.log(JSON.stringify({ok:true,code:'FORMAL_MAIN_M4_READONLY_DIAG_SUBMITTED',
   task_token:token,conversation_id:j.evidence.conversation_id,
   generation_id:j.evidence.generation_id,receipt,model_check_enforced:true,
   no_production_mutations:true},null,2));
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e),task_token:token,no_retry:true}));
 process.exitCode=1});
