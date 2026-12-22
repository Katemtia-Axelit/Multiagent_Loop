'use strict';

// Read-only point-in-time inventory of Cursor.exe, descendants, and known
// detached hook/receiver commands. It does not identify a task or generation.
const cp = require('node:child_process');

function normalizeRows(value, knownHookProcessCount = 0) {
  const rows = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  if (rows.some((row) => !Number.isInteger(Number(row.ProcessId)) ||
      !Number.isInteger(Number(row.ParentProcessId)) || typeof row.CreationDate !== 'string' ||
      typeof row.Name !== 'string')) {
    throw Error('CURSOR_PROCESS_INVENTORY_ROW_INVALID');
  }
  if (!Number.isInteger(knownHookProcessCount) || knownHookProcessCount < 0) {
    throw Error('CURSOR_HOOK_PROCESS_COUNT_INVALID');
  }
  const cursor = rows.filter((row) => /^Cursor(?:\.exe)?$/i.test(row.Name));
  const cursorIds = new Set(cursor.map((row) => Number(row.ProcessId)));
  const descendants = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      const pid = Number(row.ProcessId);
      if (!cursorIds.has(pid) && (cursorIds.has(Number(row.ParentProcessId)) || descendants.has(Number(row.ParentProcessId))) && !descendants.has(pid)) {
        descendants.add(pid); changed = true;
      }
    }
  }
  const roots = new Set(cursor.filter((row) => !rows.some((candidate) =>
    Number(candidate.ProcessId) === Number(row.ParentProcessId))).map((row) => Number(row.ProcessId)));
  return { status: 'COMPLETE', process_count: cursor.length, root_count: roots.size,
    descendant_process_count: descendants.size, known_hook_process_count: knownHookProcessCount,
    relevant_process_count: cursor.length + descendants.size + knownHookProcessCount };
}

function inspect({ platform = process.platform, execFileSync = cp.execFileSync } = {}) {
  try {
    let rows;
    if (platform === 'win32') {
      const script = "$ErrorActionPreference='Stop'; $rows=@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,Name,CommandLine); $cursor=@($rows | Where-Object { $_.Name -match '^Cursor(\\.exe)?$' }); $ids=@{}; foreach($p in $cursor){$ids[[string]$p.ProcessId]=$true}; $desc=@{}; $changed=$true; while($changed){$changed=$false; foreach($p in $rows){$id=[string]$p.ProcessId; $parent=[string]$p.ParentProcessId; if(!$ids.ContainsKey($id) -and ($ids.ContainsKey($parent) -or $desc.ContainsKey($parent)) -and !$desc.ContainsKey($id)){$desc[$id]=$true;$changed=$true}}}; $hooks=@($rows | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '(?i)(cursor-lifecycle-hook\\.js|cursor-uia-event-waker-once\\.ps1|codex-uia-event-waker-once\\.ps1|cursor-wake-receiver)' }).Count; $root=@($cursor | Where-Object { !$ids.ContainsKey([string]$_.ParentProcessId) }).Count; [pscustomobject]@{status='COMPLETE';process_count=$cursor.Count;root_count=$root;descendant_process_count=$desc.Count;known_hook_process_count=$hooks;relevant_process_count=($cursor.Count+$desc.Count+$hooks)} | ConvertTo-Json -Compress";
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024
      });
      const raw = String(output || '').trim();
      const result = raw ? JSON.parse(raw) : null;
      if (!result || result.status !== 'COMPLETE' || !Number.isInteger(result.process_count) ||
          !Number.isInteger(result.root_count) || !Number.isInteger(result.descendant_process_count) ||
          !Number.isInteger(result.known_hook_process_count) || !Number.isInteger(result.relevant_process_count)) {
        throw Error('CURSOR_PROCESS_INVENTORY_SUMMARY_INVALID');
      }
      return result;
    } else if (platform === 'linux' || platform === 'darwin') {
      const output = execFileSync('ps', ['-eo', 'pid=,ppid=,comm=,lstart=,args='], {
        encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024
      });
      rows = String(output || '').split(/\r?\n/).flatMap((line) => {
        const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
        if (!match) return [];
        return [{ ProcessId: Number(match[1]), ParentProcessId: Number(match[2]), Name: match[3], CreationDate: match[4] }];
      });
      const known = String(output || '').split(/\r?\n/).filter((line) =>
        /(?:cursor-lifecycle-hook\.js|cursor-uia-event-waker-once\.ps1|codex-uia-event-waker-once\.ps1|cursor-wake-receiver)/i.test(line)).length;
      return normalizeRows(rows, known);
    } else return { status: 'UNAVAILABLE', process_count: null, root_count: null,
      descendant_process_count: null, known_hook_process_count: null, relevant_process_count: null,
      error_code: 'PLATFORM_UNSUPPORTED' };
    return normalizeRows(rows);
  } catch (error) {
    return { status: 'INCOMPLETE', process_count: null, root_count: null,
      error_code: String(error?.code || error?.message || 'CURSOR_PROCESS_INVENTORY_FAILED')
        .replace(/[^A-Z0-9_]/gi, '_').toUpperCase().slice(0, 64) };
  }
}

function isQuiescent(value) {
  return value?.status === 'COMPLETE' &&
    ['process_count','root_count','descendant_process_count','known_hook_process_count','relevant_process_count']
      .every((key) => Number.isInteger(value[key]) && value[key] === 0);
}

module.exports = { inspect, normalizeRows, isQuiescent };
