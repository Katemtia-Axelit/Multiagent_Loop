#!/usr/bin/env node
'use strict';

const { DATA_ROOT } = require('./paths.js');
const quiescence = require('./runtime-quiescence.js');

function migrationPlan(root, processProbe) {
  const status = quiescence.inspect(root);
  let processState;
  try { processState = processProbe(); }
  catch (error) {
    processState = { process_inventory_status: 'INCOMPLETE',
      probe_error_code: String(error.code || 'PROCESS_PROBE_FAILED').replace(/[^A-Z0-9_]/g, '').slice(0, 48) };
  }
  if (!processState || typeof processState !== 'object') processState = { process_inventory_status: 'INCOMPLETE' };
  const services = Array.isArray(processState.services) ? processState.services : [];
  const inventoryComplete = processState.process_inventory_status === 'COMPLETE';
  const serviceStopProven = inventoryComplete && services.length === require('./runtime-services.js').SERVICES.length &&
    services.every((entry) => entry.probe_status === 'PROVEN_ABSENT');
  const receiverDrainProven = status.running_receiver_claims === 0 && status.unreadable_receiver_claims === 0 &&
    status.active_send_records === 0 && status.unreadable_send_records === 0 && status.admission_lock === 'ABSENT';
  const blockers = [];
  if (status.state !== 'DRAINING') blockers.push('MAINTENANCE_LATCH_NOT_DRAINING');
  if (!serviceStopProven) blockers.push('LEGACY_SERVICE_STOP_NOT_PROVEN');
  if (!receiverDrainProven) blockers.push('SEND_OR_RECEIVER_DRAIN_NOT_PROVEN');
  if (status.shared_ui_lease !== 'ABSENT') blockers.push('SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
  if (status.cursor_writes !== 'PROVEN_STOPPED') blockers.push('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN');
  blockers.push('LATE_EVENT_FENCE_NOT_PROVEN');

  return {
    schema_version: 1,
    mode: 'READ_ONLY_DRY_PLAN',
    observed_at: new Date().toISOString(),
    maintenance_id: status.maintenance_id,
    ready_to_migrate: blockers.length === 0,
    blockers,
    evidence: {
      process_inventory: inventoryComplete ? 'COMPLETE' : 'INCOMPLETE_OR_UNAVAILABLE',
      process_probe_error_code: processState.probe_error_code || null,
      legacy_services: services.map((entry) => ({ id: entry.id,
        probe_status: ['IDENTIFIED_RUNNING','PROVEN_ABSENT','UNKNOWN','MULTIPLE_MATCHES'].includes(entry.probe_status)
          ? entry.probe_status : 'UNKNOWN' })),
      send_records: { active: status.active_send_records, unreadable: status.unreadable_send_records },
      receiver_claims: { running: status.running_receiver_claims, unreadable: status.unreadable_receiver_claims },
      shared_ui_lease: status.shared_ui_lease,
      cursor_writes: status.cursor_writes
    },
    legacy_intents: {
      total: status.send_intent_records,
      unmatched: status.unmatched_send_intents,
      unreadable: status.unreadable_send_intents,
      treatment: 'PRESERVE_UNCHANGED_UNKNOWN_NO_RETRY',
      per_record_mutation_required: false,
      migration_effect: status.unreadable_send_intents > 0
        ? 'BLOCKED_UNREADABLE_RECORDS_MUST_BE_PRESERVED_AND_REVIEWED'
        : 'NOT_PROOF_OF_LIVE_WRITER; DO_NOT_REPLAY, REWRITE, OR MARK TERMINAL; MIGRATION STILL REQUIRES INDEPENDENT WRITER_STOP_AND_LATE_EVENT_FENCE'
    },
    ordered_steps: [
      'Close admission using the existing maintenance latch; do not change task or intent records.',
      'Prove all registered legacy services absent from a complete process inventory and prove send/receiver drain.',
      'Obtain supported, identity-bound proof that old Cursor generations cannot write; verify the shared UI lease is absent.',
      'Preserve unresolved intent files byte-for-byte and establish that late events remain bound to their old task token and cannot claim a new run.',
      'Capture the existing record snapshot, then perform the normal reversible service cutover and verify loaded versions.',
      'Before the first new production write, rollback may restore the prior runtime. After it, preserve and reconcile new Run/receipt evidence before any rollback.'
    ],
    side_effects: []
  };
}

function main(argv, root = DATA_ROOT, processProbe = require('./cutover-cli.js').processes) {
  const [action, ...args] = argv;
  if (action === 'migration-plan' && args.length === 0) return migrationPlan(root, processProbe);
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
  throw Error('USAGE: runtime-quiescence-cli.js status | migration-plan | begin REASON_CODE | resume MAINTENANCE_ID');
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + '\n'); }
  catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error).slice(0, 220) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main, migrationPlan };
