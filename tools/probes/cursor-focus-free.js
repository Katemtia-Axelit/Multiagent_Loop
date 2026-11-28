#!/usr/bin/env node
'use strict';
/**
 * Public *read-only* entry point for a future no-focus Cursor dispatcher.
 * No command here will create chats, send prompts, change modes or open Cursor.
 * Do NOT expose experimental core.dispatch to real Cursor until a proven driver exists.
 */
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const {validateEnvelope,read}=require('../../src/driver/cursor-focus-free-core.js');
const cdp=require('../../src/transport/cursor-cdp-readonly.js');
const { DATA_ROOT: ROOT } = require('../../src/core/paths.js');
const SCRIPT=path.join(__dirname, './cursor-focus-free-uia-probe.ps1');
const result=x=>process.stdout.write(JSON.stringify(x,null,2)+'\n');
function inspectUia(workspace=''){
 const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',SCRIPT];
 if(workspace)args.push('-Workspace',workspace);
 const output=cp.spawnSync('powershell.exe',args,{encoding:'utf8',timeout:20000,
  windowsHide:true,maxBuffer:256*1024});
 if(output.error||output.status!==0)throw Error('UIA_INSPECTION_FAILED');
 try{return JSON.parse(output.stdout.trim())}catch{throw Error('UIA_OUTPUT_NOT_JSON')}
}
async function run(args){
 const cmd=args[0]||'doctor';
 if(cmd==='doctor'){
  const workspace=args[1]||'';
  const probe=inspectUia(workspace),debug=await cdp.inspect();
  return {ok:true,code:'CURSOR_NOFOCUS_DISCOVERY_ONLY',
   workspace_checked:!!workspace,unique_workspace_match:workspace?probe.workspace_matches===1:null,
   uia:{window_count:probe.window_count,workspace_matches:probe.workspace_matches,
    windows:probe.windows.map(w=>({workspace_match:w.workspace_match,editor_count:w.editor_count,
      writable_value_pattern:w.editor_patterns?.[0]?.value===true&&w.editor_patterns?.[0]?.readonly===false,
      new_agent_invokable:w.new_agent_invokable,
      mode_dropdown_invokable:w.mode_dropdown_invokable,send_invokable_count:w.send_invokable_count}))},
   cursor_cdp:debug.code,foreground_input_used:false,real_send_enabled:false,
   next_gate:'PROVE_BACKGROUND_EDITOR_WRITE_AND_NONFOCUS_SUBMISSION_ON_AN_ISOLATED_CURSOR_WORKSPACE'};
 }
 if(cmd==='preflight'){
  if(!args[1])return {ok:false,code:'ENVELOPE_PATH_REQUIRED'};
  const file=path.resolve(args[1]),env=read(file);
  const errors=validateEnvelope(env);
  if(errors.length)return {ok:false,code:'INVALID_ENVELOPE',errors};
  const exists=fs.existsSync(env.workspace);
  const probe=exists?inspectUia(env.workspace):null;
  const registered=fs.existsSync(path.join(ROOT,'tasks',env.task_token.replace(/:/g,'_')+'.json'));
  const dispatched=fs.existsSync(path.join(ROOT,'dispatches',env.task_token.replace(/:/g,'_')+'.json'));
  const attempted=fs.existsSync(path.join(ROOT,'state','cursor-focus-free',
    env.task_token.replace(/:/g,'_')+'.json'));
  return {ok:true,code:'PREFLIGHT_READ_ONLY_NOT_DISPATCHED',task_token:env.task_token,
   workspace_exists:exists,workspace_matches:probe?.workspace_matches??0,
   editor_count:probe?.windows?.filter(w=>w.workspace_match).reduce((n,w)=>n+w.editor_count,0)||0,
   new_agent_invokable:probe?.windows?.some(w=>w.workspace_match&&w.new_agent_invokable)||false,
   mode_dropdown_invokable:probe?.windows?.some(w=>w.workspace_match&&w.mode_dropdown_invokable)||false,
   already_registered:registered,existing_dispatch_receipt:dispatched,prior_nofocus_attempt:attempted,
   real_send_enabled:false,record_written:false,foreground_untouched:true};
 }
 if(cmd==='status'){
  const token=args[1]||'';
  if(!/^[A-Za-z0-9_.:-]{8,}$/.test(token))return {ok:false,code:'INVALID_TASK_TOKEN'};
  const journal=read(path.join(ROOT,'state','cursor-focus-free',token.replace(/:/g,'_')+'.json'));
  return {ok:true,code:journal?'LOCAL_EXPERIMENT_JOURNAL':'NO_EXPERIMENT',journal:journal||null};
 }
 return {ok:false,code:'ONLY_DOCTOR_PREFLIGHT_STATUS_SUPPORTED',real_send_enabled:false};
}
if(require.main===module){
 run(process.argv.slice(2)).then(result).catch(err=>{
  result({ok:false,code:String(err.message||err).slice(0,100),real_send_enabled:false});
  process.exitCode=1;
 });
}
module.exports={run,inspectUia};
