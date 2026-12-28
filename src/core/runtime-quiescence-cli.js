#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { CODE_ROOT, DATA_ROOT } = require('./paths.js');
const poolStore = require('./worker-pool-store.js');
const runtimeServices = require('./runtime-services.js');
const quiescence = require('./runtime-quiescence.js');
const maintenanceTransaction = require('./runtime-maintenance-transaction.js');
const runtimePathScope = require('./runtime-path-scope.js');
const terminalEvidence = require('./cursor-terminal-evidence.js');
const legacyTaskIsolation = require('./runtime-legacy-task-isolation.js');
const cursorProcessInventory = require('./cursor-process-inventory.js');
const archivedStoppedSend = require('./archived-stopped-send.js');
const observerOwnership = require('./runtime-observer-ownership.js');

function migrationPlan(root, processProbe, cursorProcessProbe = require('./cursor-process-inventory.js').inspect,
  inspectOptions = {}) {
  const pidProbe = typeof inspectOptions.isPidAlive === 'function'
    ? inspectOptions.isPidAlive : maintenanceTransaction.createAgyPidAliveProbe();
  const status = quiescence.inspect(root, { isPidAlive: pidProbe });
  let processState;
  try { processState = processProbe(); }
  catch (error) {
    processState = { process_inventory_status: 'INCOMPLETE',
      probe_error_code: String(error.code || 'PROCESS_PROBE_FAILED').replace(/[^A-Z0-9_]/g, '').slice(0, 48) };
  }
  if (!processState || typeof processState !== 'object') processState = { process_inventory_status: 'INCOMPLETE' };
  const services = Array.isArray(processState.services) ? processState.services : [];
  const inventoryComplete = processState.process_inventory_status === 'COMPLETE';
  const expectedServiceIds = require('./runtime-services.js').SERVICES.map((service) => service.id).sort();
  const observedServiceIds = services.map((entry) => entry.id).sort();
  const serviceRegistryMatches = expectedServiceIds.length === observedServiceIds.length &&
    expectedServiceIds.every((id, index) => id === observedServiceIds[index]);
  const serviceStopProven = inventoryComplete && serviceRegistryMatches &&
    services.every((entry) => entry.probe_status === 'PROVEN_ABSENT');
  let cursorProcessState;
  try { cursorProcessState = cursorProcessProbe(); }
  catch (error) {
    cursorProcessState = { status: 'INCOMPLETE', process_count: null, root_count: null,
      error_code: String(error?.code || 'CURSOR_PROCESS_INVENTORY_FAILED').replace(/[^A-Z0-9_]/gi, '_').toUpperCase().slice(0, 64) };
  }
  if (!cursorProcessState || typeof cursorProcessState !== 'object') cursorProcessState = { status: 'INCOMPLETE' };
  const cursorProcessInventoryComplete = cursorProcessState.status === 'COMPLETE' &&
    Number.isInteger(cursorProcessState.process_count) && cursorProcessState.process_count >= 0 &&
    Number.isInteger(cursorProcessState.root_count) && cursorProcessState.root_count >= 0;
  const cursorProcessTreeAbsent = cursorProcessInventory.isQuiescent(cursorProcessState);
  const serviceProcessPresent = services.some((entry) =>
    entry.probe_status === 'IDENTIFIED_RUNNING' || entry.probe_status === 'MULTIPLE_MATCHES');
  const receiverDrainProven = status.running_receiver_claims === 0 && status.unreadable_receiver_claims === 0 &&
    status.active_send_records === 0 && status.unreadable_send_records === 0 &&
    (status.active_agy_executions || 0) === 0 && (status.unreadable_agy_executions || 0) === 0 &&
    status.admission_lock === 'ABSENT';
  let transaction = null;
  try { if (status.maintenance_id) transaction = maintenanceTransaction.readTransaction(root, status.maintenance_id); }
  catch {}
  let activeTasks;
  try {
    activeTasks = runtimePathScope.inspectActiveTasks(root, {
      transaction, isPidAlive: pidProbe, archivedSendChecks: inspectOptions.archivedSendChecks
    });
  } catch { activeTasks = { count: 0, by_state: {}, tasks: [], errors: ['ACTIVE_TASK_SCAN_FAILED'] }; }
  const supplemental = legacyTaskIsolation.collectSupplementalEvidence(root, activeTasks, {
    isPidAlive: pidProbe, archivedSendChecks: inspectOptions.archivedSendChecks
  });
  const childExits = archivedStoppedSend.inspectArchivedChildExits(root, inspectOptions.archivedSendChecks || {});
  const activeTaskSessionEnds = terminalEvidence.inspectActiveTaskProofs(root, activeTasks);
  const lateEventFenceConfigured = maintenanceTransaction.hookFenceConfigured();
  const legacyIsolation = legacyTaskIsolation.read(root);
  let manifestMatches = false;
  try {
    const manifest = maintenanceTransaction.recordManifest(root);
    manifestMatches = !!transaction && manifest.unreadable === 0 && manifest.digest === transaction.record_manifest_digest;
  } catch {}
  const isolationBound = !!transaction && legacyTaskIsolation.isBoundForTransaction(root, transaction);
  const taskStopProven = (activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent) ||
    (cursorProcessTreeAbsent && isolationBound && activeTasks.count === 0 &&
      activeTaskSessionEnds.tasks.length === 0);
  const blockers = [];
  if (status.state !== 'DRAINING') blockers.push('MAINTENANCE_LATCH_NOT_DRAINING');
  if (!serviceStopProven) blockers.push('LEGACY_SERVICE_STOP_NOT_PROVEN');
  if (!transaction) blockers.push('MAINTENANCE_TRANSACTION_NOT_PREPARED');
  if (transaction && !manifestMatches) blockers.push('MAINTENANCE_RECORD_SNAPSHOT_CHANGED');
  if (legacyIsolation.status === 'INVALID') blockers.push('LEGACY_TASK_ISOLATION_RECORD_INVALID');
  if (!isolationBound) blockers.push('EXACT_LEGACY_TASK_ISOLATION_NOT_PROVEN');
  if (!cursorProcessInventoryComplete) blockers.push('CURSOR_PROCESS_INVENTORY_NOT_COMPLETE');
  else if (!cursorProcessTreeAbsent && !taskStopProven) blockers.push('CURSOR_PROCESS_TREE_PRESENT');
  if (!cursorProcessTreeAbsent && !taskStopProven) blockers.push('CURSOR_PROCESS_TREE_WRITE_STOP_NOT_PROVEN');
  if (serviceProcessPresent) blockers.push('LEGACY_GRACEFUL_STOP_PATH_UNAVAILABLE');
  if (!receiverDrainProven) blockers.push('SEND_OR_RECEIVER_DRAIN_NOT_PROVEN');
  if ((status.active_agy_executions || 0) > 0 || (status.unreadable_agy_executions || 0) > 0) {
    blockers.push('AGY_EXECUTION_DRAIN_NOT_PROVEN');
  }
  if (childExits.unproven > 0) blockers.push('ARCHIVED_CHILD_EXITS_NOT_PROVEN');
  const observerStopFences = maintenanceTransaction.listActiveObserverStopFences(root);
  if (observerStopFences.length > 0) blockers.push('OBSERVER_STOP_FENCE_ACTIVE');
  if (activeTasks.count > 0) blockers.push('ACTIVE_TASKS_PRESENT');
  for (const item of supplemental.blocked) {
    blockers.push(`SUPPLEMENTAL_TASK_EVIDENCE_BLOCKED:${item.task_token}:${item.reason_code}`);
  }
  if (activeTasks.errors?.length) blockers.push('ACTIVE_TASK_SCAN_NOT_CLEAR');
  if (status.unreadable_send_intents > 0) blockers.push('LEGACY_INTENT_SCAN_NOT_CLEAR');
  if (status.shared_ui_lease !== 'ABSENT') blockers.push('SHARED_UI_LEASE_NOT_PROVEN_ABSENT');
  if (!taskStopProven) {
    blockers.push('CURSOR_GENERATION_WRITE_STOP_NOT_PROVEN');
  }
  if (!lateEventFenceConfigured || !taskStopProven) {
    blockers.push('LATE_EVENT_FENCE_NOT_PROVEN');
  }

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
      maintenance_transaction: transaction ? {
        status: transaction.authorization_reference_status || 'PREPARED',
        record_snapshot_matches: manifestMatches,
        exact_legacy_isolation_bound: isolationBound
      } : { status: 'NOT_PREPARED', record_snapshot_matches: false, exact_legacy_isolation_bound: false },
      legacy_task_isolation: legacyIsolation.status,
      relay_cooperative_stop_excluded: true,
      supplemental_task_evidence: {
        inspected_count: supplemental.inspected_count,
        provable_tokens: supplemental.provable_tokens,
        blocked: supplemental.blocked,
        bound_tokens: Array.isArray(transaction?.supplemental_task_proofs)
          ? transaction.supplemental_task_proofs.map((item) => item.task_token) : []
      },
      archived_child_exits: {
        proven: childExits.proven,
        unproven: childExits.unproven,
        items: childExits.items
      },
      cursor_process_tree: {
        status: cursorProcessInventoryComplete ? 'COMPLETE' : 'INCOMPLETE',
        process_count: cursorProcessInventoryComplete ? cursorProcessState.process_count : null,
        root_count: cursorProcessInventoryComplete ? cursorProcessState.root_count : null,
        descendant_process_count: cursorProcessInventoryComplete ? cursorProcessState.descendant_process_count : null,
        known_hook_process_count: cursorProcessInventoryComplete ? cursorProcessState.known_hook_process_count : null,
        relevant_process_count: cursorProcessInventoryComplete ? cursorProcessState.relevant_process_count : null,
        error_code: cursorProcessInventoryComplete ? null : (cursorProcessState.error_code || 'CURSOR_PROCESS_INVENTORY_UNAVAILABLE'),
        meaning: cursorProcessTreeAbsent ? 'NO_CURSOR_PROCESS_OBSERVED_AT_THIS_INSTANT' :
          'PROCESS_ABSENCE_NOT_PROVEN; THIS_IS_NOT_TASK_COMPLETION_EVIDENCE'
      },
      service_registry_matches: serviceRegistryMatches,
      legacy_services: services.map((entry) => ({ id: entry.id,
        from_repo: entry.from_repo === true,
        from_other_root: entry.from_other_root === true,
        match_scope: typeof entry.match_scope === 'string' ? entry.match_scope : null,
        cooperative_stop_supported: observerOwnership.IDS.has(String(entry.id || '')),
        observer_ownership: entry.observer_ownership || null,
        probe_status: ['IDENTIFIED_RUNNING','PROVEN_ABSENT','UNKNOWN','MULTIPLE_MATCHES'].includes(entry.probe_status)
          ? entry.probe_status : 'UNKNOWN' })),
      send_records: { active: status.active_send_records, unreadable: status.unreadable_send_records },
      receiver_claims: { running: status.running_receiver_claims, unreadable: status.unreadable_receiver_claims },
      agy_executions: { active: status.active_agy_executions || 0, unreadable: status.unreadable_agy_executions || 0,
        summary: status.agy_execution_summary || null },
      observer_stop_fence: { active: observerStopFences.length > 0, count: observerStopFences.length },
      active_tasks: activeTasks,
      active_task_session_end_evidence: activeTaskSessionEnds,
      late_event_fence: !lateEventFenceConfigured ? 'HOOK_REGISTRATION_UNVERIFIED' :
        activeTaskSessionEnds.all_active_sessions_ended
          ? 'ACTIVE_TASK_GENERATIONS_FENCED_BY_VERIFIED_SESSION_END_EVIDENCE'
          : activeTaskSessionEnds.all_active_generations_quiescent
            ? 'ACTIVE_TASK_GENERATIONS_FENCED_BY_VERIFIED_BUILD_COMPLETE_RESPONSE'
          : taskStopProven ? 'GLOBAL_CURSOR_PROCESS_ABSENCE_AND_EXACT_LEGACY_TASK_ISOLATION'
            : 'HOOK_ADAPTER_CONFIGURED_BUT_ACTIVE_TASK_GENERATION_FENCE_UNVERIFIED',
      cursor_write_stop_proven: taskStopProven,
      shared_ui_lease: status.shared_ui_lease,
      cursor_writes: taskStopProven ? 'REGISTERED_TASK_GENERATIONS_QUIESCENT' : status.cursor_writes
    },
    controls: {
      registered_service_stop: serviceProcessPresent
        ? 'EXISTING_STOP_HELPER_USES_FORCE; NO_COOPERATIVE_SHUTDOWN_PROTOCOL'
        : serviceStopProven ? 'NO_STOP_REQUIRED; ALL_REGISTERED_SERVICES_PROVEN_ABSENT' :
          'NO_COOPERATIVE_SHUTDOWN_PROTOCOL; PROCESS_STOP_STATUS_UNKNOWN',
      cursor_save_and_stop: activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent
        ? 'NO_CLOSE_ACTION_REQUIRED; ALL_REGISTERED_TASK_GENERATIONS_HAVE_MATCHED_TERMINAL_EVIDENCE'
        : 'NO_SUPPORTED_IDENTITY_BOUND_PROVIDER',
      authorization: 'NOT_ACCEPTED_OR_INFERRED_BY_DRY_PLAN'
    },
    manual_actions_required: [
      'Obtain an approved maintenance window outside this CLI; no latch or service action is performed here.',
      ...(!serviceStopProven ? ['Do not use the current force-stop helper as graceful shutdown; add a cooperative service stop or obtain separately authorized exact-process stop.'] : []),
      ...(activeTasks.count === 0 && activeTaskSessionEnds.all_active_generations_quiescent ? [] :
        ['For Cursor, identify the exact bound workspace/session, save normally, close only that target through the normal UI, and verify generation stop independently.'])
    ],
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

function main(argv, root = DATA_ROOT, processProbe = require('./cutover-cli.js').processes,
  cursorProcessProbe = require('./cursor-process-inventory.js').inspect) {
  const [action, ...args] = argv;
  if (action === 'inspect-stale-admission-lock' && args.length === 0)
    return require('./runtime-admission-recovery.js').inspect(root);
  if (action === 'quarantine-stale-admission-lock' && args.length === 2)
    return require('./runtime-admission-recovery.js').quarantine(root,args[0],args[1]);
  if (action === 'migration-plan' && args.length === 0) return migrationPlan(root, processProbe, cursorProcessProbe);
  if (action === 'transaction-prepare' && args.length === 2) return maintenanceTransaction.prepare(root, {
    maintenanceId: args[0], authorizationReference: args[1], processProbe
  });
  if (action === 'transaction-refresh-telemetry' && args.length === 2) return maintenanceTransaction.refreshTelemetrySnapshot(root, {
    maintenanceId: args[0], confirmation: args[1], processProbe, cursorProcessProbe
  });
  if (action === 'transaction-reconcile-review-events' && args.length === 2) return maintenanceTransaction.reconcileObservedReviewEvents(root, {
    maintenanceId: args[0], confirmation: args[1], processProbe, cursorProcessProbe
  });
  if (action === 'ensure-preflight' && args.length === 1) return maintenanceTransaction.ensureRuntimePreflight(root, {
    maintenanceId: args[0], processProbe
  });
  if (action === 'transaction-inspect' && args.length === 1) return maintenanceTransaction.inspect(root, {
    maintenanceId: args[0], processProbe, cursorProcessProbe
  });
  if (action === 'transaction-start-preflight' && args.length === 1) return maintenanceTransaction.startPreflight(root, {
    maintenanceId: args[0], processProbe, cursorProcessProbe
  });
  if (action === 'transaction-bind-supplemental-proof' && args.length === 4) {
    return maintenanceTransaction.recordSupplementalProof(root, {
      maintenanceId: args[0], authorizationReference: args[1], taskToken: args[2], confirmation: args[3]
    });
  }
  if (action === 'inherit-prior-legacy-isolation' && args.length === 3) {
    const transaction = maintenanceTransaction.readTransaction(root, args[0]);
    return legacyTaskIsolation.inheritPrior(root, {
      maintenanceId: args[0], authorizationReference: args[1], confirmation: args[2], transaction,
      processProbe, cursorProcessProbe, activeTaskInspector: runtimePathScope.inspectActiveTasks,
      activeTaskProofInspector: terminalEvidence.inspectActiveTaskProofs,
      recordManifest: maintenanceTransaction.recordManifest,
      isPidAlive: maintenanceTransaction.createAgyPidAliveProbe()
    });
  }
  if (action === 'isolate-approved-legacy' && args.length === 3) {
    const transaction = maintenanceTransaction.readTransaction(root, args[0]);
    return legacyTaskIsolation.apply(root, {
      maintenanceId: args[0], authorizationReference: args[1], transaction,
      confirmation: args[2],
      processProbe, cursorProcessProbe, activeTaskInspector: runtimePathScope.inspectActiveTasks,
      recordManifest: maintenanceTransaction.recordManifest,
      isPidAlive: maintenanceTransaction.createAgyPidAliveProbe()
    });
  }
  if (action === 'pre-stop' && args.length === 1) {
    return maintenanceTransaction.preStop(root, { maintenanceId: args[0], processProbe, cursorProcessProbe });
  }
  if (action === 'status' && args.length === 0) {
    let processes;
    try { processes = processProbe(); }
    catch (error) { processes = { probe_error_code: String(error.code || 'PROCESS_PROBE_FAILED').replace(/[^A-Z0-9_]/g, '').slice(0, 48) }; }
    const entries = processes.services;
    const pidProbe = maintenanceTransaction.createAgyPidAliveProbe();
    const childExits = archivedStoppedSend.inspectArchivedChildExits(root);
    return { ...quiescence.inspect(root, { isPidAlive: pidProbe }),
      observed_at: new Date().toISOString(),
      relay_cooperative_stop_excluded: true,
      archived_child_exits: {
        proven: childExits.proven, unproven: childExits.unproven, items: childExits.items
      },
      legacy_services: Array.isArray(entries) ? entries.map((entry) => ({
        id: entry.id, pid: Number.isInteger(entry.pid) ? entry.pid : null,
        running: entry.running === true, from_repo: entry.from_repo === true,
        from_other_root: entry.from_other_root === true,
        match_scope: typeof entry.match_scope === 'string' ? entry.match_scope : null,
        cooperative_stop_supported: observerOwnership.IDS.has(String(entry.id || '')),
        observer_ownership: entry.observer_ownership || null,
        runtime_version: entry.runtime_version || { status: 'UNKNOWN' },
        probe_status: ['IDENTIFIED_RUNNING','PROVEN_ABSENT','UNKNOWN','MULTIPLE_MATCHES'].includes(entry.probe_status)
          ? entry.probe_status : 'UNKNOWN',
        matching_processes: Number.isInteger(entry.matching_processes) ? entry.matching_processes : null
      })) : null,
      legacy_services_stopped: Array.isArray(entries) &&
        entries.length === require('./runtime-services.js').SERVICES.length &&
        entries.every((entry) => entry.running === false && entry.probe_status === 'PROVEN_ABSENT' &&
          entry.from_other_root !== true),
      service_probe_status: Array.isArray(entries)
        ? (processes.process_inventory_status === 'INCOMPLETE' ||
          entries.some((entry) => entry.probe_status === 'UNKNOWN') ? 'INCOMPLETE' : 'OBSERVED')
        : 'UNKNOWN',
      process_inventory_status: ['COMPLETE','INCOMPLETE'].includes(processes.process_inventory_status)
        ? processes.process_inventory_status : 'UNKNOWN',
      service_probe_error_code: processes.probe_error_code || null };
  }
  if (action === 'first-start-admission') {
    const requested = args.filter((id) => id !== '--');
    const leases = poolStore.configPath(root) && fs.existsSync(poolStore.configPath(root))
      ? poolStore.readLeases(root).filter(l => ['ACTIVE', 'RESERVED'].includes(l.state)) : [];
    const activeBindings = leases.map(l => {
      const binding = require('./cursor-wake-binding-store.js').readActiveBindingForTask(root, l.task_token);
      if (!binding) throw Error('FIRST_START_ACTIVE_BINDING_UNREADABLE');
      return binding;
    });
    let probedProcesses;
    try { probedProcesses = processProbe(); }
    catch {
      return { ok: false, mode: 'SCOPED_FIRST_START_ADMISSION', read_only: true,
        cutover_performed: false, errors: ['PROCESS_INVENTORY_INCOMPLETE'], side_effects: [] };
    }
    return quiescence.inspectFirstStart(root, {
      codeRoot: CODE_ROOT,
      services: runtimeServices.SERVICES,
      serviceIds: requested.length ? requested : undefined,
      processes: probedProcesses,
      activeTasks: runtimePathScope.inspectActiveTasks(root),
      activeBindings,
      pidRead: (file) => {
        try {
          const text = String(fs.readFileSync(file, 'utf8')).trim();
          if (!/^\d+$/.test(text)) throw Error('FIRST_START_PID_FILE_INVALID');
          return Number(text);
        } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      },
      isPidAlive: maintenanceTransaction.createAgyPidAliveProbe()
    });
  }
  if (action === 'begin' && args.length >= 1) return quiescence.begin(root, { reason: args.join(' ') });
  if (action === 'resume' && args.length === 1) {
    const transaction = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args[0])
      ? maintenanceTransaction.readTransaction(root, args[0]) : null;
    if (transaction) {
      maintenanceTransaction.verifyStarted(root, { maintenanceId: args[0], processProbe, cursorProcessProbe });
    }
    return quiescence.resume(root, args[0]);
  }
  throw Error('USAGE: runtime-quiescence-cli.js status | migration-plan | first-start-admission | begin REASON_CODE | pre-stop MAINTENANCE_ID | resume MAINTENANCE_ID | transaction-prepare MAINTENANCE_ID AUTHORIZATION_REF | transaction-refresh-telemetry MAINTENANCE_ID REFRESH_KNOWN_RUNTIME_TELEMETRY | transaction-reconcile-review-events MAINTENANCE_ID RECONCILE_STALE_REVIEW_EVENTS_NO_REDISPATCH | transaction-bind-supplemental-proof MAINTENANCE_ID AUTHORIZATION_REF TASK_TOKEN RECORD_VERIFIED_SUPPLEMENTAL_TASK_PROOF_NO_RECORD_CHANGES | transaction-start-preflight MAINTENANCE_ID | ensure-preflight MAINTENANCE_ID | transaction-inspect MAINTENANCE_ID | inherit-prior-legacy-isolation MAINTENANCE_ID AUTHORIZATION_REF INHERIT_PRIOR_EXACT_TEN_SCOPE_NO_RECORD_CHANGES | isolate-approved-legacy MAINTENANCE_ID AUTHORIZATION_REF USER_CONFIRMED_EXACT_TEN_STOPPED_UNKNOWN_NO_RETRY');
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + '\n'); }
  catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error).slice(0, 220) }) + '\n');
    process.exitCode = 1;
  }
}

module.exports = { main, migrationPlan };
