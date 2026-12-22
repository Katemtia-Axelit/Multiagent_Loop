#!/usr/bin/env node
'use strict';

const { DATA_ROOT } = require('./paths.js');
const quiescence = require('./runtime-quiescence.js');

function main(argv, root = DATA_ROOT, processProbe = require('./cutover-cli.js').processes) {
  const [action, ...args] = argv;
  if (action === 'status' && args.length === 0) {
    let processes;
    try { processes = processProbe(); }
    catch (error) { processes = { probe_error_code: String(error.code || 'PROCESS_PROBE_FAILED').replace(/[^A-Z0-9_]/g, '').slice(0, 48) }; }
    const entries = processes.services;
    return { ...quiescence.inspect(root), observed_at: new Date().toISOString(),
      legacy_services: Array.isArray(entries) ? entries.map((entry) => ({
        id: entry.id, pid: Number.isInteger(entry.pid) ? entry.pid : null,
        running: entry.running === true, from_repo: entry.from_repo === true,
        probe_status: ['IDENTIFIED_RUNNING','PROVEN_ABSENT','UNKNOWN','MULTIPLE_MATCHES'].includes(entry.probe_status)
          ? entry.probe_status : 'UNKNOWN',
        matching_processes: Number.isInteger(entry.matching_processes) ? entry.matching_processes : null
      })) : null,
      legacy_services_stopped: Array.isArray(entries) &&
        entries.length === require('./runtime-services.js').SERVICES.length &&
        entries.every((entry) => entry.running === false && entry.probe_status === 'PROVEN_ABSENT'),
      service_probe_status: Array.isArray(entries)
        ? (processes.process_inventory_status === 'INCOMPLETE' ||
          entries.some((entry) => entry.probe_status === 'UNKNOWN') ? 'INCOMPLETE' : 'OBSERVED')
        : 'UNKNOWN',
      process_inventory_status: ['COMPLETE','INCOMPLETE'].includes(processes.process_inventory_status)
        ? processes.process_inventory_status : 'UNKNOWN',
      service_probe_error_code: processes.probe_error_code || null };
  }
  if (action === 'begin' && args.length >= 1) return quiescence.begin(root, { reason: args.join(' ') });
  if (action === 'resume' && args.length === 1) return quiescence.resume(root, args[0]);
  throw Error('USAGE: runtime-quiescence-cli.js status | begin REASON_CODE | resume MAINTENANCE_ID');
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + '\n'); }
  catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error).slice(0, 220) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main };
