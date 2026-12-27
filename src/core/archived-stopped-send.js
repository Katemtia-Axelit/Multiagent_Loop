'use strict';

// First-start only. Never changes the send, archive, task, or normal
// maintenance state. A stale RUNNER_RUNNING label alone proves nothing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function readFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024)
    throw Error('UNSAFE_EVIDENCE');
  return fs.readFileSync(file);
}
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
function json(file) { return JSON.parse(readFile(file).toString('utf8')); }

function taskProcessAbsent(token) {
  if (process.platform !== 'win32') return false;
  // Exclude only the probe and its own ancestors, as in operator archive.
  const script = "$ErrorActionPreference='Stop';$all=@(Get-CimInstance Win32_Process);" +
    "$excluded=@([int]$PID,[int]" + process.pid + ");$cur=[int]" + process.pid + ";" +
    "for($i=0;$i -lt 16;$i++){$p=$all|Where-Object {[int]$_.ProcessId -eq $cur}|Select-Object -First 1;" +
    "if(!$p){break};$parent=[int]$p.ParentProcessId;if($parent -le 0 -or $excluded -contains $parent){break};" +
    "$excluded+=$parent;$cur=$parent};" +
    "$hits=@($all|Where-Object {$excluded -notcontains [int]$_.ProcessId -and $_.CommandLine -and $_.CommandLine.Contains('" + token + "')});" +
    "[pscustomobject]@{complete=($all.Count -gt 1);count=$hits.Count}|ConvertTo-Json -Compress";
  const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    { encoding:'utf8', windowsHide:true, timeout:15000, maxBuffer:4096 }));
  return result.complete === true && result.count === 0;
}

function proven(root, token, runtime, checks) {
  if (!/^[A-Z0-9_]{1,160}$/.test(token) || runtime.task_token !== token ||
      runtime.status !== 'RUNNER_RUNNING' || runtime.no_retry !== true) return false;
  const archive = json(path.join(root,'state','cursor-wake-binding-archives',token+'.json'));
  const snapshot = archive.source_snapshot;
  const stopped = archive.stopped_unbound_send_evidence;
  if (archive.schema_version !== 1 || archive.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' ||
      archive.task_token !== token || archive.task_id !== runtime.task_id ||
      archive.delivery_outcome !== 'UNKNOWN' || archive.no_retry !== true ||
      archive.authorization?.source !== 'USER_DIRECT' ||
      archive.authorization?.confirmation !== 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' ||
      archive.operator_observation?.status !== 'USER_CONFIRMED_STOPPED' ||
      snapshot?.conversation_bound !== false || snapshot?.generation_bound !== false ||
      snapshot?.occupancy?.matching_task_process_count !== 0 ||
      snapshot?.occupancy?.shared_ui_lease_available !== true ||
      stopped?.kind !== 'STOPPED_UNBOUND_SEND_UNKNOWN' ||
      stopped.runner_pid !== runtime.runner_pid || stopped.supervisor_pid !== runtime.supervisor_pid ||
      !Number.isSafeInteger(runtime.runner_pid) || !Number.isSafeInteger(runtime.supervisor_pid)) return false;
  const sources = {
    task:path.join(root,'tasks',token+'.json'),
    dispatch_intent:path.join(root,'state','dispatch-auto',token+'.json'),
    runtime:path.join(root,'state','dispatch-auto-runtime',token+'.json'),
    worker_log:path.join(root,'logs','dispatch-workers',token+'.log')
  };
  for (const [key,file] of Object.entries(sources)) {
    const expected=snapshot.sources?.[key], bytes=readFile(file);
    if (expected?.present !== true || expected.size_bytes !== bytes.length || expected.sha256 !== sha(bytes)) return false;
  }
  if (snapshot.sources?.dispatch_receipt?.present !== false ||
      fs.existsSync(path.join(root,'dispatches',token+'.json'))) return false;
  const intent=json(sources.dispatch_intent);
  if (intent.task_token !== token || intent.task_id !== runtime.task_id ||
      intent.status !== 'SEND_INTENT_NO_AUTO_RETRY') return false;
  const dir=path.join(root,'state','runtime-admission-lock-evidence');
  let quarantine=false;
  for (const name of fs.readdirSync(dir).filter(n=>/^[A-F0-9]{64}\.[0-9a-f-]+\.receipt\.json$/.test(n))) {
    const bytes=readFile(path.join(dir,name));
    if (sha(bytes)!==stopped.quarantine_receipt_sha256) continue;
    const receipt=JSON.parse(bytes);
    const lock=readFile(path.join(dir,name.replace(/\.receipt\.json$/,'.lock')));
    const original=JSON.parse(lock);
    quarantine=receipt.code==='DEAD_SEND_LEASE_QUARANTINED' && receipt.no_retry===true &&
      receipt.task_settled===false && receipt.sha256===stopped.quarantined_lock_sha256 &&
      sha(lock)===receipt.sha256 && original.owner==='cursor-primary-task-runner:send' &&
      original.pid===runtime.runner_pid && original.acquired_at===receipt.evidence?.acquired_at;
    if(quarantine) break;
  }
  if (!quarantine) return false;
  for(const pid of [runtime.runner_pid,runtime.supervisor_pid]) {
    const inventory=checks.inventory(pid);
    if(inventory.complete!==true || inventory.matches!==0 || checks.signalAbsent(pid)!==true) return false;
  }
  return checks.taskProcessAbsent(token)===true;
}

function inspectArchivedStoppedSends(root, overrides={}) {
  const recovery = require('./runtime-admission-recovery.js');
  const checks={inventory:recovery.inventory,signalAbsent:recovery.signalAbsent,taskProcessAbsent,...overrides};
  let names;
  try { names=fs.readdirSync(path.join(root,'state','dispatch-auto-runtime')).filter(n=>n.endsWith('.json')); }
  catch(error) { return {proven:0,unproven:error.code==='ENOENT'?0:1}; }
  let provenCount=0,unproven=0;
  for(const name of names) {
    try {
      const runtime=json(path.join(root,'state','dispatch-auto-runtime',name));
      if(!['STARTING','RUNNER_STARTING','RUNNER_RUNNING','RECEIPT_RECONCILIATION_FAILED',
        'DECIDED_NO_RETRY_SEND_UNCERTAIN'].includes(runtime.status)) continue;
      if(proven(root,path.basename(name,'.json'),runtime,checks)) provenCount++; else unproven++;
    } catch { unproven++; }
  }
  return {proven:provenCount,unproven};
}
function verifyArchivedCompatibilityPointer(root) {
  try {
    const store=require('./cursor-wake-binding-store.js');
    const pointer=store.readActiveBinding(root);
    if(!pointer || pointer.state!=='OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' || pointer.no_retry!==true) return false;
    const scoped=store.readTaskBinding(root,pointer.task_token);
    if(!scoped || store.bindingDigest(scoped)!==store.bindingDigest(pointer)) return false;
    const archive=json(store.forceArchivePath(root,pointer.task_token));
    const {observed_build,...original}=archive;
    return archive.schema_version===1 && archive.kind==='OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' &&
      archive.task_id===pointer.task_id && archive.task_token===pointer.task_token &&
      archive.workspace===pointer.expected_workspace && archive.delivery_outcome==='UNKNOWN' &&
      archive.no_retry===true && archive.archived_at===pointer.operator_archived_at &&
      store.bindingDigest(original)===pointer.operator_archive_sha256;
  } catch { return false; }
}
module.exports={inspectArchivedStoppedSends,verifyArchivedCompatibilityPointer};
