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
 * Which code root is each service running from?
 *
 * @returns {object}
 */
function processes() {
  const entries = [];
  for (const service of runtimeServices.SERVICES) {
    const proc = findProcess(service);
    entries.push({
      id: service.id,
      pid: proc ? proc.pid : null,
      running: !!proc,
      from_repo: proc ? proc.from_repo : null,
      command_line: proc ? proc.command_line : null
    });
  }
  return {
    generated_at: new Date().toISOString(),
    code_root: CODE_ROOT,
    services: entries,
    all_from_repo: entries.every((e) => e.running && e.from_repo)
  };
}

/**
 * Find a service's running process.
 * @param {object} service
 * @returns {object|null}
 */
function findProcess(service) {
  const pidFile = path.join(DATA_ROOT, service.pid_file);
  let pidValue = null;
  try {
    pidValue = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
  } catch {
    pidValue = null;
  }
  if (!Number.isInteger(pidValue) || pidValue <= 0) return null;
  const commandLine = commandLineOf(pidValue);
  if (!commandLine) return null;
  if (!commandLine.includes(service.id)) return null;
  const repoPath = path.join(CODE_ROOT, service.source);
  return {
    pid: pidValue,
    command_line: commandLine,
    from_repo: commandLine.includes(repoPath)
  };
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

module.exports = { main, precheck, snapshot, processes, findProcess };
