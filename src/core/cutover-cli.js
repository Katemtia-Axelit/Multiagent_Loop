#!/usr/bin/env node
'use strict';
/**
 * cutover-cli.js
 * ---------------------------------------------------------------------------
 * The cutover verification CLI.
 *
 * It answers three questions, each of which must be answered BEFORE a
 * cutover and again AFTER it:
 *
 *   1. Are the repository's service modules logically equivalent to the
 *      legacy copies? (line-by-line report, unexplained differences fail)
 *   2. Did any canonical record count SHRINK? (a shrink is a regression)
 *   3. Are the four services running from CODE_ROOT?
 *
 * Usage:
 *   node src/core/cutover-cli.js precheck          # equivalence report
 *   node src/core/cutover-cli.js snapshot           # record counts as JSON
 *   node src/core/cutover-cli.js snapshot --out F   # ...written to a file
 *   node src/core/cutover-cli.js verify --before F  # compare against a snapshot
 *   node src/core/cutover-cli.js processes          # who is running, and from where
 *
 * This module is `core`: it reads and reports, it never starts or stops.
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const { CODE_ROOT, DATA_ROOT } = require('./paths.js');
const runtimeServices = require('./runtime-services.js');
const serviceAttestation = require('./runtime-service-attestation.js');
const observerOwnership = require('./runtime-observer-ownership.js');
const runtimeEquivalence = require('./runtime-equivalence.js');
const runtimeRecords = require('./runtime-records.js');
const runtimePathScope = require('./runtime-path-scope.js');

/**
 * The equivalence report.
 * @returns {object}
 */
function precheck() {
  return runtimeEquivalence.report({
    codeRoot: CODE_ROOT,
    dataRoot: DATA_ROOT,
    services: runtimeServices.SERVICES
  });
}

/**
 * The record-count snapshot.
 * @returns {object}
 */
function snapshot() {
  const counts = runtimeRecords.countRecords(DATA_ROOT, runtimeServices.CANONICAL_RECORD_DIRS);
  return {
    generated_at: new Date().toISOString(),
    data_root: DATA_ROOT,
    counts
  };
}

/**
 * Which code root is each service running from? This scans the process table
 * as well as PID files: a missing or stale PID file is not proof that the
 * resident service is absent.
 *
 * @returns {object}
 */
function processes() {
  const inventory = enumerateNodeProcesses();
  const entries = [];
  for (const service of runtimeServices.SERVICES) {
    entries.push(classifyServiceProcesses(service, inventory, CODE_ROOT, DATA_ROOT));
  }
  return {
    generated_at: new Date().toISOString(),
    code_root: CODE_ROOT,
    services: entries,
    process_inventory_status: inventory.complete ? 'COMPLETE' : 'INCOMPLETE',
    all_from_repo: allServicesFromRepo(entries, inventory.complete)
  };
}

function allServicesFromRepo(entries, inventoryComplete) {
  return inventoryComplete && entries.every((entry) =>
    entry.probe_status === 'IDENTIFIED_RUNNING' && entry.from_repo === true &&
    entry.from_other_root !== true && entry.matching_processes === 1);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchServiceEntrypoint(commandLine, service, codeRoot, dataRoot) {
  const command = normalizePathForMatch(commandLine || '');
  if (!command.trim()) return { matched: false, scope: 'NONE', from_repo: false };
  const repoEntry = normalizePathForMatch(path.join(codeRoot, service.source));
  const legacyEntry = normalizePathForMatch(path.join(dataRoot, service.legacy));
  const sourceSuffix = normalizePathForMatch(service.source);
  const legacySuffix = normalizePathForMatch(service.legacy);
  const exactMatch = (needle) => new RegExp(`(?:^|[\\s"'])${escapeRegex(needle)}(?=$|[\\s"'])`).test(command);
  const suffixMatch = (suffix) => new RegExp(`(?:^|[\\s"'/])${escapeRegex(suffix)}(?=$|[\\s"'])`).test(command);
  if (exactMatch(repoEntry)) return { matched: true, scope: 'REPO', from_repo: true };
  if (exactMatch(legacyEntry)) return { matched: true, scope: 'LEGACY', from_repo: false };
  if (suffixMatch(sourceSuffix) || suffixMatch(legacySuffix)) {
    return { matched: true, scope: 'OTHER_ROOT', from_repo: false };
  }
  return { matched: false, scope: 'NONE', from_repo: false };
}

function classifyServiceProcesses(service, inventory, codeRoot, dataRoot) {
  const repoEntry = path.join(codeRoot, service.source);
  const rows = Array.isArray(inventory?.processes) ? inventory.processes : [];
  const hasBlankCommand = rows.some((proc) => typeof proc?.command_line !== 'string' || !proc.command_line.trim());
  const inventoryComplete = inventory?.complete === true && !hasBlankCommand;
  const matches = [];
  for (const proc of rows) {
    const match = matchServiceEntrypoint(proc?.command_line || '', service, codeRoot, dataRoot);
    if (match.matched) matches.push({ proc, match });
  }
  const primary = matches[0] || null;
  const proc = primary ? primary.proc : null;
  const fromRepo = matches.length === 1 && primary.match.scope === 'REPO';
  const fromOtherRoot = matches.some((item) => item.match.scope === 'OTHER_ROOT');
  const matchScope = matches.length > 1 ? 'MULTIPLE'
    : primary ? primary.match.scope
    : inventoryComplete ? 'NONE' : 'UNKNOWN';
  const probeStatus = matches.length > 1 ? 'MULTIPLE_MATCHES'
    : proc ? 'IDENTIFIED_RUNNING'
    : inventoryComplete ? 'PROVEN_ABSENT' : 'UNKNOWN';
  const absoluteService = { ...service, absolute_source: repoEntry };
  const version = proc ? serviceAttestation.observe(dataRoot, absoluteService, proc) :
    { status: 'NOT_RUNNING', instance_id: null, source_sha256: null, current_source_sha256: null };
  const cooperativeStopSupported = observerOwnership.IDS.has(service.id);
  const observer = !cooperativeStopSupported
    ? { status: 'EXCLUDED_RELAY_NO_COOPERATIVE_STOP' }
    : proc
      ? observerOwnership.observe(dataRoot, service.id, proc)
      : { status: 'NOT_RUNNING' };
  return {
    id: service.id,
    pid: proc ? proc.pid : null,
    running: matches.length > 0,
    from_repo: proc ? fromRepo : null,
    from_other_root: proc ? fromOtherRoot : false,
    match_scope: matchScope,
    probe_status: probeStatus,
    matching_processes: matches.length,
    started_at: proc?.started_at || null,
    runtime_version: version,
    cooperative_stop_supported: cooperativeStopSupported,
    observer_ownership: observer
  };
}

function normalizePathForMatch(value) {
  return String(value || '').replace(/\\/g, '/').toLowerCase();
}

function enumerateNodeProcesses() {
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop'; $utf8=[System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=$utf8; $OutputEncoding=$utf8; $rows=@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine,@{Name='StartedAt';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}); ConvertTo-Json -InputObject $rows -Compress";
    const output = cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024
    });
    const raw = String(output || '').trim();
    const values = raw ? JSON.parse(raw) : [];
    const rows = Array.isArray(values) ? values : [values];
    return { complete: rows.every((row) => Number.isInteger(Number(row.ProcessId)) && typeof row.CommandLine === 'string'),
      processes: rows.filter((row) => Number.isInteger(Number(row.ProcessId))).map((row) => ({
        pid: Number(row.ProcessId), command_line: typeof row.CommandLine === 'string' ? row.CommandLine : '',
        started_at: typeof row.StartedAt === 'string' ? row.StartedAt : null
      })) };
  }
  const output = cp.execFileSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  const processes = [];
  let complete = true;
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match || !/^(?:node|nodejs)(?:\.exe)?$/i.test(match[2])) continue;
    if (!match[3]) { complete = false; continue; }
    processes.push({ pid: Number(match[1]), command_line: match[3] });
  }
  return { complete, processes };
}

/**
 * Find a service's running process.
 * @param {object} service
 * @returns {object|null}
 */
function findProcess(service, inventory = enumerateNodeProcesses(), codeRoot = CODE_ROOT, dataRoot = DATA_ROOT) {
  const classified = classifyServiceProcesses(service, inventory, codeRoot, dataRoot);
  if (classified.probe_status === 'PROVEN_ABSENT') return null;
  if (classified.probe_status === 'UNKNOWN') return { ...classified, command_line: null };
  const rows = Array.isArray(inventory?.processes) ? inventory.processes : [];
  const proc = rows.find((entry) => matchServiceEntrypoint(entry?.command_line || '', service, codeRoot, dataRoot).matched);
  return { ...classified, command_line: proc?.command_line || null };
}

/**
 * The command line of a process, or null.
 * @param {number} pid
 * @returns {string|null}
 */
function commandLineOf(pid) {
  try {
    if (process.platform === 'win32') {
      const out = cp.execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 }
      );
      const text = String(out || '').trim();
      return text.length ? text : null;
    }
    const out = cp.execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 5000
    });
    const text = String(out || '').trim();
    return text.length ? text : null;
  } catch {
    return null;
  }
}

/**
 * The CLI's main.
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const command = args[0];

  if (command === 'precheck') {
    const report = precheck();
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.equivalent ? 0 : 1;
  }

  if (command === 'snapshot') {
    const doc = snapshot();
    const outIndex = args.indexOf('--out');
    if (outIndex >= 0 && args[outIndex + 1]) {
      fs.writeFileSync(args[outIndex + 1], JSON.stringify(doc, null, 2) + '\n');
      process.stdout.write(JSON.stringify({ ok: true, written: args[outIndex + 1], counts: doc.counts }) + '\n');
      return 0;
    }
    process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
    return 0;
  }

  if (command === 'verify') {
    const beforeIndex = args.indexOf('--before');
    if (beforeIndex < 0 || !args[beforeIndex + 1]) {
      process.stdout.write(JSON.stringify({ ok: false, error: 'USAGE: cutover-cli.js verify --before <file>' }) + '\n');
      return 2;
    }
    let before = null;
    try {
      before = JSON.parse(fs.readFileSync(args[beforeIndex + 1], 'utf8'));
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: 'SNAPSHOT_UNREADABLE:' + String((err && err.message) || err) }) + '\n');
      return 2;
    }
    const after = snapshot();
    const comparison = runtimeRecords.compareCounts(before.counts || {}, after.counts);
    process.stdout.write(JSON.stringify({
      ok: comparison.ok,
      before: before.counts,
      after: after.counts,
      shrinks: comparison.shrinks,
      changes: comparison.changes
    }, null, 2) + '\n');
    return comparison.ok ? 0 : 1;
  }

  if (command === 'processes') {
    const doc = processes();
    process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
    return doc.all_from_repo ? 0 : 1;
  }

  if (command === 'scope') {
    const report = runtimePathScope.inspectRuntimePathScope();
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.ok ? 0 : 1;
  }

  process.stdout.write(JSON.stringify({
    ok: false,
    error: 'USAGE: cutover-cli.js precheck|snapshot|verify|processes|scope'
  }) + '\n');
  return 2;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(JSON.stringify({ ok: false, error: String((err && err.message) || err) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main, precheck, snapshot, processes, findProcess, enumerateNodeProcesses, classifyServiceProcesses, allServicesFromRepo, matchServiceEntrypoint };
