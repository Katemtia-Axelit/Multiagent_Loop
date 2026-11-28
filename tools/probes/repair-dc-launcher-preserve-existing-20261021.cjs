#!/usr/bin/env node
'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=__dirname, p=path.join(root,'controller-dev-environment.ps1');
const old=fs.readFileSync(p,'utf8');
const start=old.indexOf(' # Remote Desktop Commander: a GUI-less detached process, not a permanent CMD window.');
const end=old.indexOf(' $cursorState=LaunchPrimary', start);
if(start<0||end<0)throw Error('MAIN_ANCHORS_MISSING');
const block=[
 ' # Desktop Commander: preserve any existing remote process; do not destroy a live ChatGPT connection.',
 ' $dc=RemoteDcState',
 ' if($dc.running){',
 "  $result.remote_desktop='EXISTING_REMOTE_PRESERVED__EXTERNAL_AUTH_PING_REQUIRED'",
 ' }else{',
 "  if($result.clash -eq 'STARTED'){Start-Sleep -Seconds 5}",
 "  $out=(& $node (Join-Path $root 'controller-dev-dc-headless.js') 'start' | Out-String)|ConvertFrom-Json",
 "  if(!$out.ok){throw ('REMOTE_DESKTOP_START_FAILED__'+$out.code)}",
 "  $result.remote_desktop='HEADLESS_START_REQUESTED__EXTERNAL_AUTH_PING_REQUIRED'",
 ' }',
 ''].join('\n');
let s=old.slice(0,start)+block+old.slice(end);
const a=s.indexOf(' if(!$dcAfter.established_tls443){\n  # User-verified recovery pattern:');
const b=s.indexOf(" if(!$dcAfter.established_tls443){$result.warning+='REMOTE_DESKTOP_TLS_NOT_ESTABLISHED__CHECK_CLASH_NETWORK'}",a);
if(a<0||b<0)throw Error('FORCE_RETRY_ANCHORS_MISSING');
const replacement=[
 ' if(!$dcAfter.established_tls443){',
 "  $result.warning+='DC_NOT_READY__FOREGROUND_REMOTE_DEBUG_REQUIRED'",
 ' }',
 ''].join('\n');
s=s.slice(0,a)+replacement+s.slice(b);
s=s.replace("dc_reset_scope='node.exe_with_cmdline_desktop-commander_AND_remote_ONLY__no_cursor_edge_clash_relay_or_watcher_termination'",
 "dc_start_scope='preserve_existing_remote__start_only_if_missing__never_kill_cursor_edge_or_watcher'");
if(s===old || s.includes(' $reset=ResetDcRemoteRemote'))throw Error('PATCH_INCOMPLETE');
const backup=path.join(root,'handoff','controller-dev-environment.before-dc-preserve-20261021.ps1');
if(fs.existsSync(backup))throw Error('BACKUP_ALREADY_EXISTS');
fs.copyFileSync(p,backup,fs.constants.COPYFILE_EXCL);
fs.writeFileSync(p,s,'utf8');
const sha=x=>crypto.createHash('sha256').update(fs.readFileSync(x)).digest('hex');
console.log(JSON.stringify({ok:true,backup,backup_sha256:sha(backup),modified:p,modified_sha256:sha(p),change:'Never kill/restart running DC when dev launcher invoked; report remote-auth unverified'},null,2));