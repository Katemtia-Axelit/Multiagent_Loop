'use strict';
/**
 * runtime-services.js
 * ---------------------------------------------------------------------------
 * The canonical registry of the runtime services.
 *
 * Before the cutover, the four resident services ran as loose copies in
 * the data root (`~/.cursor/controller-loop/*.js`). After the cutover
 * they run from this repository's `CODE_ROOT/src/...`.
 *
 * Both the start/stop scripts and the rollback script need to agree on
 * WHICH services exist, what their entry points are, which arguments they
 * take, where their pid files live and which port they own. If those
 * facts are written twice - once in a script and once in a test - the
 * two will drift, and the drift will be discovered during an incident.
 *
 * So they are written ONCE, here, in `core`, and everything else reads
 * them.
 *
 * The `expected_differences` of each service are the REVIEWED differences
 * between the legacy copy and the repository copy. A difference that is
 * not on the list is a difference nobody reviewed - and therefore a
 * difference nobody understands.
 *
 * This module is `core`: pure data, no I/O.
 */

/**
 * The four resident services.
 *
 * `source` is relative to CODE_ROOT.
 * `legacy` is relative to DATA_ROOT - it is the pre-cutover copy.
 */
const SERVICES = [
  {
    id: 'visible-tab-relay',
    source: 'src/relay/visible-tab-relay.js',
    legacy: 'visible-tab-relay.js',
    args: [],
    pid_file: 'visible-tab-relay.pid',
    port: 37951,
    health_component: 'relay',
    description: 'HTTP relay for the Edge visible-tab extension.',
    expected_differences: [
      {
        // The transport modules moved from the flat layout into src/transport/.
        legacy: /require\('focus-free-bridge\.js'\)/,
        current: /require\('transport\/focus-free-bridge\.js'\)/,
        reason: 'the transport modules moved into src/transport/'
      },
      {
        legacy: /require\('focus-free-transport\.js'\)/,
        current: /require\('transport\/focus-free-transport\.js'\)/,
        reason: 'the transport modules moved into src/transport/'
      }
    ]
  },
  {
    id: 'controller-activity-watchdog',
    source: 'src/watchers/controller-activity-watchdog.js',
    legacy: 'controller-activity-watchdog.js',
    args: ['serve'],
    pid_file: 'controller-activity-watchdog.pid',
    port: null,
    health_component: 'watchdog',
    description: 'The single resident poller. It only observes and emits.',
    expected_differences: [],
    reviewed_rewrites: [
      {
        id: 'WATCHDOG_PINNED_TRACE_SAMPLING_LATE_PLAN_AND_NATIVE_INTERACTION',
        covers: 'ALL',
        legacy_sha256: 'F5DA3FECB6BA3DEDBE54A5C9F40B1A60E934305DB5E60E5D6AE6C71B5E0EAFB1',
        current_sha256: '652A91FC35B51FFF106F41C584A9DFB34B017FCB2644C52177B4A7A906201358',
        reason:
          'The repository watchdog preserves legacy task/ledger behavior and adds receipt-pinned trace sampling, exact late transcript binding, bounded Plan reconciliation, and incremental structured error observations. It now launches a bounded read-only CDP observer only for the exact submitted task, registered workspace, and selected conversation, without requiring generation binding for Plan-stage interaction detection. The observer records only question/network/stopped-retrying categories and control counts, never question or message text. A matching interaction event is finite-deduplicated and revalidated against the current task binding by the bridge and inbox. One-shot network Resume is an explicit task-scoped command with a durable no-retry intent and follow-up trace sample; no watchdog path clicks Resume or resends a task. Source/legacy copy equivalence remains pinned to these exact hashes.',
        evidence: 'tests/unit/controller-activity-watchdog.test.js; tests/unit/cursor-hook-late-plan-evidence.test.js; tests/unit/cursor-primary-task-runner.test.js; #32 ML32-E2E-1219-2116'
      }
    ]
  },
  {
    id: 'late-handoff-reconciler',
    source: 'src/watchers/late-handoff-reconciler.js',
    legacy: 'late-handoff-reconciler.js',
    args: ['--serve'],
    pid_file: 'late-handoff-watch.pid',
    port: null,
    health_component: 'reconciler',
    description: 'Reconciles late handoffs against the dispatch records.',
    expected_differences: [
      {
        // The canonical-ownership helper moved into src/core/.
        legacy: /require\('batch-token-ownership\.js'\)/,
        current: /require\('core\/batch-token-ownership\.js'\)/,
        reason: 'the canonical-ownership helper moved into src/core/'
      }
    ]
  },
  {
    id: 'long-running-watch',
    source: 'src/watchers/long-running-watch.js',
    legacy: 'long-running-watch.js',
    args: [],
    pid_file: 'long-running-watch.pid',
    port: null,
    health_component: null,
    description: 'Flags dispatched tasks that run past their review threshold.',
    expected_differences: [
      {
        // The canonical-ownership helper moved into src/core/.
        legacy: /require\('batch-token-ownership\.js'\)/,
        current: /require\('core\/batch-token-ownership\.js'\)/,
        reason: 'the canonical-ownership helper moved into src/core/'
      }
    ],
    reviewed_rewrites: [
      {
        id: 'S0_CANONICAL_LEDGER',
        covers: 'ALL',
        legacy_sha256: 'AF011CEB05C7FE00B1BC94B2B293C1F38C45A25FA03E190D3BBAA380F70B8573',
        current_sha256: '673E04A5AB18E61089C790752E3CF47E3811D77C313E7EAF1B7FAFC5325934BF',
        reason:
          'S0 fixed a silent failure: the watcher read the legacy `batches/<ID>.json` ' +
          '(`workers[]` rows) while the canonical ledger is `batch-ledgers/<ID>.json` ' +
          '(`tasks[]` rows). Reading only the legacy layout produced a permanent ' +
          'pending=0 and made the watcher useless. The repository copy reads the ' +
          'canonical ledger first and falls back to the legacy layout only for ' +
          'ledgers that have not been migrated. It also emits review events only for ' +
          'task tokens present in the authoritative active-task scope, preventing ' +
          'isolated/archived legacy tasks from re-entering the relay.',
        evidence: 'docs/PLAN_MULTIAGENT_LOOP.md §1.1 D11; tests/unit/long-running-watch.test.js; tests/unit/runtime-legacy-task-isolation.test.js'
      }
    ]
  }
];

/**
 * The service that owns a given pid file name.
 * @param {string} pidFile
 * @returns {object|null}
 */
function byPidFile(pidFile) {
  return SERVICES.find((s) => s.pid_file === pidFile) || null;
}

/**
 * The service with a given id.
 * @param {string} id
 * @returns {object|null}
 */
function byId(id) {
  return SERVICES.find((s) => s.id === id) || null;
}

/**
 * The record directories whose population must never shrink across a
 * cutover. If a cutover reduces any of these, the canonical record
 * 口径 changed, and the cutover is a regression.
 */
const CANONICAL_RECORD_DIRS = [
  'batch-ledgers',
  'envelopes',
  'state',
  'events',
  'dispatches',
  'reviews',
  'collections',
  'tasks'
];

module.exports = {
  SERVICES,
  CANONICAL_RECORD_DIRS,
  byId,
  byPidFile
};
