'use strict';
/* ONE real primary-Cursor scratch Write probe, no retries. */
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {OneShotDispatcher}=require('../../src/driver/cursor-focus-free-core.js');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const root=__dirname,workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
const token='LT_M4_SCRATCH_WRITE_PROBE_20261010_A';
const dest=path.join(workspace,'.cursor','infra-tests','redline-guard','fixtures','m4_real_write_probe_20261010_A.txt');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
class ScratchDriver extends PrimaryCursorCDPDriver{
 async confirm(id){
  if(id!==token||!this.created)throw Error('WRONG_CONFIRM_TARGET');
  const journal=path.join(root,'state','cursor-focus-free',token+'.json');
  const traces=path.join(os.homedir(),'.cursor','agent-traces',path.basename(workspace));
  for(let i=0;i<105;i++){
   this.osGuard();
   const j=JSON.parse(fs.readFileSync(journal,'utf8'));
   if(j.state!=='SUBMITTING')throw Error('SUBMIT_STATE_CHANGED');
   const found=[];
   for(const dir of fs.readdirSync(traces,{withFileTypes:true}).filter(x=>x.isDirectory())){
    const p=path.join(traces,dir.name);
    const hp=path.join(p,'LATEST_HANDOFF.md'),rp=path.join(p,'responses.jsonl');
    if(!fs.existsSync(hp)||!fs.existsSync(rp))continue;
    const md=fs.readFileSync(hp,'utf8');
    if(!md.includes('TASK_TOKEN: '+token)||!md.includes('| Model | claude-opus-5-5-medium |'))continue;
    const rows=fs.readFileSync(rp,'utf8').split(/\r?\n/).filter(Boolean).flatMap(s=>{try{return[JSON.parse(s)]}catch{return[]}});
    const m=rows.filter(x=>x.conversation_id===dir.name&&md.includes(x.generation_id)&&
      String(x.text||'').includes(token)&&Date.parse(x.timestamp)>=Date.parse(j.submit_intent_at));
    if(m.length!==1)continue;
    found.push({conversation_id:dir.name,generation_id:m[0].generation_id,
     response_timestamp:m[0].timestamp,handoff_path:hp,
     handoff_sha256:crypto.createHash('sha256').update(md).digest('hex')});
   }
   if(found.length>1)throw Error('MULTIPLE_MATCHED_CONVERSATIONS_NO_RETRY');
   if(found.length===1)return {new_chat:true,verified_handoff:true,evidence:found[0]};
   await pause(1800);
  }
  throw Error('SCRIBE_HANDOFF_TIMEOUT_NO_RETRY');
 }
}
(async()=>{
 const env={schema_version:1,task_id:'M4_REAL_SCRATCH_WRITE_PROBE',
   task_token:token,workspace,mode:'Agent',chat:'NEW',mutation:'ALLOW',
   subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',
   prompt:[
    'TASK_TOKEN: '+token,
    'This is a ONE-TIME controlled scratch-only Write-hook diagnosis. Do NOT use Shell/Bash, terminal, subagents, git, or MCP to write.',
    'Please use the built-in Write tool exactly once to create this ONLY allowed target:',
    dest,
    'Content must be exactly one ASCII line: '+token,
    'Do not modify ANY other files, especially .cursor/hooks, .cursor/hooks.json, src/notes, data, config, or project source.',
    'If Write is denied, do NOT work around it; report the exact denial reason in the final answer.',
    'Report whether Write was ALLOWED or DENIED, with observable reason. Do not infer missing tool_input without direct evidence.',
    'End your reply with a standalone line: TASK_TOKEN: '+token
   ].join('\n')};
 const task=path.join(root,'tasks',token+'.json');
 const journal=path.join(root,'state','cursor-focus-free',token+'.json');
 if(fs.existsSync(journal)||fs.existsSync(dest)||fs.existsSync(task))throw Error('PROBE_ALREADY_PREPARED_OR_ATTEMPTED');
 const driver=new ScratchDriver({root,workspace});
 try{
  const core=new OneShotDispatcher({root,driver}),ready=await core.preflight(env);
  console.log(JSON.stringify({step:'PREFLIGHT',...ready}));
  if(!ready.ok){process.exitCode=2;return}
  if(process.argv[2]!=='send'){console.log(JSON.stringify({ok:true,not_sent:true,mode:'Agent',mutation:'SCRATCH_FILE_ONLY'}));return}
  const fd=fs.openSync(task,'wx');try{fs.writeFileSync(fd,JSON.stringify(env,null,2)+'\n')}finally{fs.closeSync(fd)}
  const reply=await core.dispatch(env);
  console.log(JSON.stringify({step:'DISPATCH',...reply,only_scratch_write_authorized:true,no_retry:true}));
  if(!reply.ok)process.exitCode=3;
 }finally{await driver.close()}
})().catch(e=>{console.error(JSON.stringify({ok:false,error:String(e.message||e),no_retry:true}));process.exitCode=4});
