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

function verifySourceHashes(root, token, archive) {
  const snapshot = archive.source_snapshot;
  const required = {
    task: path.join(root, 'tasks', token + '.json'),
    dispatch_intent: path.join(root, 'state', 'dispatch-auto', token + '.json'),
    runtime: path.join(root, 'state', 'dispatch-auto-runtime', token + '.json')
  };
  const optional = {
    worker_log: path.join(root, 'logs', 'dispatch-workers', token + '.log')
  };
  for (const [key, file] of Object.entries(required)) {
    const expected = snapshot?.sources?.[key];
    let bytes;
    try { bytes = readFile(file); } catch { return { ok: false, reason: 'HASH_MISMATCH' }; }
    if (expected?.present !== true || expected.size_bytes !== bytes.length ||
        typeof expected.sha256 !== 'string' || expected.sha256.toUpperCase() !== sha(bytes)) {
      return { ok: false, reason: 'HASH_MISMATCH' };
    }
  }
  for (const [key, file] of Object.entries(optional)) {
    const expected = snapshot?.sources?.[key];
    if (!expected) continue;
    if (expected.present === false) {
      if (fs.existsSync(file)) return { ok: false, reason: 'HASH_MISMATCH' };
      continue;
    }
    if (expected.present === true) {
      let bytes;
      try { bytes = readFile(file); } catch { return { ok: false, reason: 'HASH_MISMATCH' }; }
      if (expected.size_bytes !== bytes.length || typeof expected.sha256 !== 'string' ||
          expected.sha256.toUpperCase() !== sha(bytes)) {
        return { ok: false, reason: 'HASH_MISMATCH' };
      }
    }
  }
  if (snapshot?.sources?.dispatch_receipt?.present === false &&
      fs.existsSync(path.join(root, 'dispatches', token + '.json'))) {
    return { ok: false, reason: 'DISPATCH_RECEIPT_PRESENT' };
  }
  if (snapshot?.sources?.dispatch_receipt?.present === true) {
    return { ok: false, reason: 'DISPATCH_RECEIPT_PRESENT' };
  }
  return { ok: true, runtime_sha256: sha(readFile(required.runtime)) };
}

function hasLiveBindingForToken(root, token, archive) {
  const store = require('./cursor-wake-binding-store.js');
  try {
    const scoped = store.readTaskBinding(root, token);
    if (scoped) {
      if (scoped.state === 'ARMED' || scoped.state !== 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY' ||
          scoped.no_retry !== true || scoped.task_id !== archive.task_id ||
          scoped.task_token !== token || scoped.expected_workspace !== archive.workspace ||
          scoped.operator_archived_at !== archive.archived_at ||
          scoped.operator_archive_sha256 !== store.bindingDigest(archive)) {
        return true;
      }
    }
  } catch {
    return true;
  }
  try {
    const pointer = store.readCompatibilityPointer(root);
    if (pointer && pointer.task_token === token && pointer.state === 'ARMED') return true;
  } catch {
    return true;
  }
  try {
    const pool = require('./worker-pool-store.js');
    if (fs.existsSync(pool.configPath(root))) {
      const leases = pool.readLeases(root);
      if (leases.some((l) => l.task_token === token && ['ACTIVE', 'RESERVED'].includes(l.state))) return true;
    }
  } catch {
    return true;
  }
  return false;
}

function verifyDeadProcessPids(root, token, runtime, archive, checks) {
  const stopped = archive.stopped_unbound_send_evidence;
  if (stopped && ((stopped.runner_pid !== undefined && stopped.runner_pid !== runtime.runner_pid) ||
      (stopped.supervisor_pid !== undefined && stopped.supervisor_pid !== runtime.supervisor_pid))) {
    return { ok: false, reason: 'IDENTITY_MISMATCH' };
  }
  const rawPids = [
    runtime.runner_pid,
    runtime.supervisor_pid,
    runtime.child_pid,
    stopped?.runner_pid,
    stopped?.supervisor_pid
  ].filter((value) => value !== undefined && value !== null);
  if (!rawPids.length) return { ok: false, reason: 'DEAD_PROCESS_EVIDENCE_MISSING' };
  if (rawPids.some((pid) => !Number.isSafeInteger(pid) || pid < 1)) {
    return { ok: false, reason: 'PROCESS_IDENTITY_INVALID' };
  }
  const uniquePids = [...new Set(rawPids)];
  for (const pid of uniquePids) {
    let inv;
    try { inv = checks.inventory(pid); } catch { return { ok: false, reason: 'PROCESS_LIVE_OR_UNKNOWN' }; }
    if (!inv || inv.complete !== true || inv.matches !== 0 || checks.signalAbsent(pid) !== true) {
      return { ok: false, reason: 'PROCESS_LIVE_OR_UNKNOWN' };
    }
  }
  let taskAbsent = false;
  try { taskAbsent = checks.taskProcessAbsent(token) === true; } catch { taskAbsent = false; }
  if (!taskAbsent) return { ok: false, reason: 'TASK_PROCESS_PRESENT' };
  if (stopped) {
    if (stopped.kind !== 'STOPPED_UNBOUND_SEND_UNKNOWN') return { ok: false, reason: 'QUARANTINE_MISMATCH' };
    if (stopped.quarantine_receipt_sha256) {
      const dir = path.join(root, 'state', 'runtime-admission-lock-evidence');
      let matched = false;
      try {
        for (const name of fs.readdirSync(dir).filter((n) => /^[A-F0-9]{64}\.[0-9a-f-]+\.receipt\.json$/i.test(n))) {
          const bytes = readFile(path.join(dir, name));
          if (sha(bytes) !== stopped.quarantine_receipt_sha256.toUpperCase()) continue;
          const receipt = JSON.parse(bytes.toString('utf8'));
          const lockBytes = readFile(path.join(dir, name.replace(/\.receipt\.json$/, '.lock')));
          const lock = JSON.parse(lockBytes.toString('utf8'));
          if (receipt.code === 'DEAD_SEND_LEASE_QUARANTINED' && receipt.no_retry === true &&
              receipt.task_settled === false && receipt.sha256 === stopped.quarantined_lock_sha256 &&
              sha(lockBytes) === receipt.sha256 && lock.pid === (stopped.runner_pid ?? runtime.runner_pid) &&
              lock.acquired_at === receipt.evidence?.acquired_at) {
            matched = true;
            break;
          }
        }
      } catch { matched = false; }
      if (!matched) return { ok: false, reason: 'QUARANTINE_MISMATCH' };
    }
  }
  return { ok: true };
}

function verifyArchivedChildExit(root, token, runtime, overrides = {}) {
  const recovery = require('./runtime-admission-recovery.js');
  const checks = { inventory: recovery.inventory, signalAbsent: recovery.signalAbsent, taskProcessAbsent, ...overrides };
  if (!/^[A-Z0-9_]{1,160}$/.test(token) || runtime?.task_token !== token ||
      runtime?.status !== 'CHILD_EXITED_WITHOUT_RECEIPT' || runtime?.no_retry !== true ||
      typeof runtime?.task_id !== 'string' || !runtime.task_id) {
    return { ok: false, reason: 'IDENTITY_MISMATCH' };
  }
  const archiveFile = path.join(root, 'state', 'cursor-wake-binding-archives', token + '.json');
  let archive;
  let archiveBytes;
  try {
    archiveBytes = readFile(archiveFile);
    archive = JSON.parse(archiveBytes.toString('utf8'));
  } catch (error) {
    return { ok: false, reason: error?.code === 'ENOENT' ? 'MISSING_ARCHIVE' : 'ARCHIVE_UNREADABLE' };
  }
  if (archive?.schema_version !== 1 || archive.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' ||
      archive.task_token !== token || archive.task_id !== runtime.task_id) {
    return { ok: false, reason: 'IDENTITY_MISMATCH' };
  }
  if (archive.delivery_outcome !== 'UNKNOWN' || archive.no_retry !== true ||
      archive.authorization?.source !== 'USER_DIRECT' ||
      archive.authorization?.confirmation !== 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' ||
      archive.operator_observation?.status !== 'USER_CONFIRMED_STOPPED' ||
      typeof archive.archived_at !== 'string' || !Number.isFinite(Date.parse(archive.archived_at))) {
    return { ok: false, reason: 'UNAUTHORIZED_ARCHIVE' };
  }
  if (archive.source_snapshot?.conversation_bound === true || archive.source_snapshot?.generation_bound === true ||
      (archive.source_snapshot?.occupancy && archive.source_snapshot.occupancy.matching_task_process_count !== 0)) {
    return { ok: false, reason: 'ARCHIVE_BOUND_OR_OCCUPIED' };
  }
  const hashCheck = verifySourceHashes(root, token, archive);
  if (!hashCheck.ok) return hashCheck;
  let intent;
  try { intent = json(path.join(root, 'state', 'dispatch-auto', token + '.json')); }
  catch { return { ok: false, reason: 'IDENTITY_MISMATCH' }; }
  if (intent?.task_token !== token || intent.task_id !== runtime.task_id ||
      intent.status !== 'SEND_INTENT_NO_AUTO_RETRY') {
    return { ok: false, reason: 'IDENTITY_MISMATCH' };
  }
  if (hasLiveBindingForToken(root, token, archive)) {
    return { ok: false, reason: 'LIVE_BINDING_PRESENT' };
  }
  const deadCheck = verifyDeadProcessPids(root, token, runtime, archive, checks);
  if (!deadCheck.ok) return deadCheck;
  return { ok: true, archive_sha256: sha(archiveBytes), runtime_sha256: hashCheck.runtime_sha256 };
}

function inspectArchivedChildExits(root, overrides = {}) {
  const recovery = require('./runtime-admission-recovery.js');
  const checks = { inventory: recovery.inventory, signalAbsent: recovery.signalAbsent, taskProcessAbsent, ...overrides };
  const dir = path.join(root, 'state', 'dispatch-auto-runtime');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); }
  catch (error) {
    return { proven: 0, unproven: error.code === 'ENOENT' ? 0 : 1, items: [], proven_tokens: new Set() };
  }
  let provenCount = 0;
  let unproven = 0;
  const items = [];
  const provenTokens = new Set();
  for (const name of names) {
    const token = path.basename(name, '.json');
    let runtime;
    try { runtime = json(path.join(dir, name)); }
    catch {
      unproven++;
      items.push({ task_token: token, task_id: null, status: 'BLOCKED', reason: 'RUNTIME_RECORD_UNREADABLE' });
      continue;
    }
    if (runtime?.status !== 'CHILD_EXITED_WITHOUT_RECEIPT') continue;
    const result = verifyArchivedChildExit(root, token, runtime, checks);
    if (result.ok) {
      provenCount++;
      provenTokens.add(token);
      items.push({ task_token: token, task_id: runtime.task_id, status: 'PROVEN', reason: null,
        archive_sha256: result.archive_sha256, runtime_sha256: result.runtime_sha256 });
    } else {
      unproven++;
      items.push({ task_token: token, task_id: runtime.task_id || null, status: 'BLOCKED', reason: result.reason });
    }
  }
  return { proven: provenCount, unproven, items, proven_tokens: provenTokens };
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
function verifyArchivedStoppedRuntime(root, token, runtime, overrides = {}) {
  const recovery = require('./runtime-admission-recovery.js');
  const checks = { inventory: recovery.inventory, signalAbsent: recovery.signalAbsent, taskProcessAbsent, ...overrides };
  return proven(root, token, runtime, checks);
}
module.exports={inspectArchivedStoppedSends,inspectArchivedChildExits,verifyArchivedChildExit,verifyArchivedStoppedRuntime,verifyArchivedCompatibilityPointer};
