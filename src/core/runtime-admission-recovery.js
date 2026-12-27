'use strict';

// Recover only an abandoned read-only observation admission lease. The original
// lease is moved intact to a unique evidence path; task records are untouched.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const quiescence = require('./runtime-quiescence.js');
const OWNER = 'cursor-primary-task-runner:observe-interaction';
const PENDING_OWNER = 'cursor-primary-task-runner:observe-pending-conversation';
const SEND_OWNER = 'cursor-primary-task-runner:send';
const SEND_CONFIRM = 'QUARANTINE_PROVEN_DEAD_SEND_LEASE_NO_RETRY';
const CONFIRM = 'QUARANTINE_PROVEN_DEAD_OBSERVE_LEASE_NO_RETRY';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
function readLease(root) {
  const file = quiescence.lockPath(root), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('ADMISSION_LOCK_UNSAFE');
  const bytes = fs.readFileSync(file), value = JSON.parse(bytes.toString('utf8'));
  if (![OWNER, PENDING_OWNER, SEND_OWNER].includes(value.owner) || !Number.isSafeInteger(value.pid) || value.pid < 1 ||
      !Number.isFinite(Date.parse(value.acquired_at))) throw Error('ADMISSION_LOCK_OWNER_NOT_SUPPORTED');
  return { file, bytes, sha256:digest(bytes), owner:value.owner, pid:value.pid, acquired_at:value.acquired_at };
}
function inventory(pid) {
  if (process.platform !== 'win32') throw Error('ADMISSION_PROCESS_INVENTORY_UNSUPPORTED');
  const script = "$ErrorActionPreference='Stop';$all=@(Get-CimInstance Win32_Process);" +
    "$self=@($all|Where-Object ProcessId -eq $PID);$hit=@($all|Where-Object ProcessId -eq " + pid + ");" +
    "[pscustomobject]@{complete=($self.Count -eq 1 -and $all.Count -gt 1);count=$all.Count;" +
    "matches=$hit.Count;created=if($hit.Count -eq 1){$hit[0].CreationDate.ToUniversalTime().ToString('o')}else{$null}}|ConvertTo-Json -Compress";
  const value = JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    {encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:4096}));
  if (!value.complete || !Number.isInteger(value.matches)) throw Error('ADMISSION_PROCESS_INVENTORY_INCOMPLETE');
  return value;
}
function signalAbsent(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; throw Error('ADMISSION_PROCESS_IDENTITY_UNKNOWN'); }
}
function inspect(root, {processProbe=inventory, signalProbe=signalAbsent,bindingStore=null}={}) {
  const lease = readLease(root), observed = processProbe(lease.pid);
  const absent = observed.complete === true && observed.matches === 0 &&
    lease.pid !== process.pid && signalProbe(lease.pid) === true;
  return {ok:true, code:absent?(lease.owner===SEND_OWNER?'DEAD_SEND_LEASE_PROVEN':'DEAD_OBSERVE_LEASE_PROVEN'):'ADMISSION_OWNER_LIVE_OR_UNKNOWN',
    owner:lease.owner,pid:lease.pid,acquired_at:lease.acquired_at,sha256:lease.sha256,
    process_inventory:observed, dead_owner_proven:absent,
    ...(bindingStore?{pool_bindings:bindingStore.activePoolBindings(root)}:{})};
}
function durableNew(file, value) {
  const fd=fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function quarantine(root, expected, confirmation, options={}) {
  if (!/^[A-F0-9]{64}$/.test(expected || '') || ![CONFIRM,SEND_CONFIRM].includes(confirmation))
    throw Error('ADMISSION_RECOVERY_EXACT_CONFIRMATION_REQUIRED');
  // Serialize recovery and maintenance control operations. A live owner is
  // never displaced; normal acquisition cannot occur until the rename.
  const control=quiescence.acquireMaintenanceControl(root,'recover-dead-observe-admission');
  try {
    const first=inspect(root,options);
    if (confirmation !== (first.owner===SEND_OWNER?SEND_CONFIRM:CONFIRM)) throw Error('ADMISSION_RECOVERY_EXACT_CONFIRMATION_REQUIRED');
    if (!first.dead_owner_proven || first.sha256 !== expected) throw Error('ADMISSION_RECOVERY_IDENTITY_NOT_PROVEN');
    const dir=path.join(root,'state','runtime-admission-lock-evidence');
    fs.mkdirSync(dir,{recursive:true});
    const id=crypto.randomUUID(), archived=path.join(dir,expected+'.'+id+'.lock');
    const prepared=path.join(dir,expected+'.'+id+'.prepared.json');
    durableNew(prepared,{schema_version:1,action:first.owner===SEND_OWNER?'QUARANTINE_DEAD_SEND_LEASE':'QUARANTINE_DEAD_OBSERVE_LEASE',
      at:new Date().toISOString(),expected_sha256:expected,archive:archived,evidence:first});
    const second=inspect(root,options), current=readLease(root);
    if (!second.dead_owner_proven || second.sha256 !== expected ||
        current.sha256 !== expected || current.pid !== first.pid || current.acquired_at !== first.acquired_at)
      throw Error('ADMISSION_RECOVERY_SOURCE_CHANGED_NO_WRITE');
    if (fs.existsSync(archived)) throw Error('ADMISSION_RECOVERY_ARCHIVE_EXISTS');
    fs.renameSync(current.file,archived);
    if (digest(fs.readFileSync(archived)) !== expected) throw Error('ADMISSION_RECOVERY_ARCHIVE_HASH_MISMATCH');
    const receipt=path.join(dir,expected+'.'+id+'.receipt.json');
    durableNew(receipt,{schema_version:1,code:first.owner===SEND_OWNER?'DEAD_SEND_LEASE_QUARANTINED':'DEAD_OBSERVE_LEASE_QUARANTINED',
      at:new Date().toISOString(),archive:archived,sha256:expected,evidence:second,
      task_records_changed:false,task_settled:false,no_retry:true});
    return {ok:true,code:first.owner===SEND_OWNER?'DEAD_SEND_LEASE_QUARANTINED':'DEAD_OBSERVE_LEASE_QUARANTINED',sha256:expected,archive:archived,
      receipt,task_settled:false,no_retry:true};
  } finally {control.release();}
}
module.exports={inspect,quarantine,CONFIRM,SEND_CONFIRM,inventory,signalAbsent};
