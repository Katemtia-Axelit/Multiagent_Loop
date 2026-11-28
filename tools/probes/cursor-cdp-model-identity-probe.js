'use strict';
/* One-shot real isolated Cursor Ask model self-report. This does NOT prove transport identity. */
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {CursorIsolatedCDPDriver}=require('../../src/driver/cursor-cdp-isolated-driver.js');
const {OneShotDispatcher,atomicJson}=require('../../src/driver/cursor-focus-free-core.js');
const root=__dirname,token='CURSOR_FOCUSFREE_MODEL_IDENTITY_20261009_K';
const workspace=path.join(root,'scratch-cursor-focusfree-2');
const profilePath=path.join(root,'cursor-cdp-isolated-profile-B');
const output=path.join(root,'state','cursor-focus-free',token+'.self-report.json');
const prompt=[
 'TASK_ID: ISOLATED_CURSOR_MODEL_IDENTITY_PROBE',
 'TASK_TOKEN: '+token,
 'MODE: Ask. NEW CHAT. MUTATION: READ_ONLY.',
 '请回答以下问题：你正在使用什么底层AI模型？模型提供商是谁？你的主要作用和能力是什么？',
 '非常重要：如果你无法从运行时直接获知自己的实际底层模型，请明确回答 UNKNOWN，不要根据默认名称、系统提示或猜测冒充事实。',
 '不要调用工具、修改文件或启动子代理。此问题只关于模型身份。',
 '请使用以下格式回答，务必在最后保留精确任务令牌：',
 'MODEL_NAME: <名称或 UNKNOWN>',
 'MODEL_PROVIDER: <提供商或 UNKNOWN>',
 'IDENTITY_EVIDENCE: <运行时可验证 / 仅自我描述 / 无法确认>',
 'MODEL_ROLE: <简短说明作用>',
 'TASK_TOKEN: '+token
].join('\n');
const env={schema_version:1,task_id:'ISOLATED_CURSOR_MODEL_IDENTITY_PROBE',
 task_token:token,workspace,mode:'Ask',chat:'NEW',mutation:'READ_ONLY',
 subagent_policy:'DENY_INTERNAL',handoff_policy:'HISTORICAL_BY_TASK_TOKEN',prompt};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
class SelfReportDriver extends CursorIsolatedCDPDriver{
 async confirm(givenToken){
  if(givenToken!==token||!this.created)throw Error('WRONG_MODEL_PROBE_TOKEN_OR_CHAT');
  const jfile=path.join(root,'state','cursor-focus-free',token+'.json');
  const traceRoot=path.join(os.homedir(),'.cursor','agent-traces','scratch-cursor-focusfree-2');
  for(let n=0;n<64;n++){
   this.osGuard();
   const j=JSON.parse(fs.readFileSync(jfile,'utf8'));
   if(j.state!=='SUBMITTING'||!j.submit_intent_at)throw Error('SUBMIT_INTENT_NOT_DURABLE');
   const matches=[];
   if(fs.existsSync(traceRoot))for(const conv of fs.readdirSync(traceRoot)){
    if(!/^[a-f0-9-]{36}$/i.test(conv))continue;
    const dir=path.join(traceRoot,conv),hf=path.join(dir,'LATEST_HANDOFF.md'),rf=path.join(dir,'responses.jsonl');
    if(!fs.existsSync(hf)||!fs.existsSync(rf))continue;
    const handoff=fs.readFileSync(hf,'utf8');
    if(!handoff.includes('| Project | scratch-cursor-focusfree-2 |')||!handoff.includes('TASK_TOKEN: '+token))continue;
    for(const line of fs.readFileSync(rf,'utf8').split(/\r?\n/).filter(Boolean)){
     let v;try{v=JSON.parse(line)}catch{continue}
     const content=String(v.text||'');
     if(v.conversation_id!==conv||!handoff.includes(v.generation_id))continue;
     if(Date.parse(v.timestamp)<Date.parse(j.submit_intent_at))continue;
     if(!content.includes('TASK_TOKEN: '+token)||!content.includes('MODEL_NAME:')||!content.includes('MODEL_PROVIDER:'))continue;
     matches.push({conversation_id:conv,generation_id:v.generation_id,
       response_time:v.timestamp,text:content,handoff_sha256:crypto.createHash('sha256').update(handoff).digest('hex'),handoff_path:hf});
    }
   }
   if(matches.length>1)throw Error('MORE_THAN_ONE_SELFREPORT_RESULT');
   if(matches.length===1){
    const m=matches[0];
    atomicJson(output,{schema_version:1,kind:'MODEL_SELF_REPORT_NOT_REQUEST_ROUTE_PROOF',
       task_token:token,workspace:'scratch-cursor-focusfree-2',
       model_picker_options_observed:['Auto'],model_picker_premium_options_observed:false,
       self_report:m.text,conversation_id:m.conversation_id,generation_id:m.generation_id,
       response_at:m.response_time,handoff_sha256:m.handoff_sha256,
       route_verified:false,provider_verified:false,recorded_at:new Date().toISOString()});
    return {verified_handoff:true,new_chat:true,evidence:{
     conversation_id:m.conversation_id,generation_id:m.generation_id,
     response_timestamp:m.response_time,handoff_sha256:m.handoff_sha256,
     handoff_path:m.handoff_path}};
   }
   await sleep(1600);
  }
  throw Error('SELFREPORT_MISSING_OR_TOKEN_NOT_RETAINED_NO_RETRY');
 }
}
(async()=>{
 const driver=new SelfReportDriver({root,workspace,profilePath,port:41382});
 try{
  const result=await new OneShotDispatcher({root,driver}).dispatch(env);
  console.log(JSON.stringify({ok:result.ok,code:result.code,task_token:token,
    self_report_file:result.ok?output:null,route_verified:false,
    model_picker_only_auto:true,no_resubmission:true},null,2));
  if(!result.ok)process.exitCode=1;
 }finally{await driver.close()}
})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e.message||e),no_retry:true,task_token:token}));process.exitCode=1});
