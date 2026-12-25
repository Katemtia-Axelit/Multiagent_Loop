'use strict';

// Read-only system monitoring projection for the MAL desktop console.
// It composes existing whitelisted status evidence and local machine counters
// through injectable providers. It never enumerates processes, never probes
// non-loopback or external hosts, never starts services, and never claims
// current process liveness from entry availability or start attestations.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FRESH_MS = 120000;
const DEFAULT_OS_PROVIDER = {
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  cpus: () => os.cpus(),
  uptime: () => os.uptime(),
  loadavg: () => os.loadavg()
};

function iso(now) {
  return new Date(now).toISOString();
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function ms(value) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

function timed(state, at, source, reason) {
  const t = ms(at);
  return { state, observed_at: Number.isFinite(t) ? new Date(t).toISOString() : null,
    source: source || 'UNKNOWN', reason: reason || null };
}

function freshEvidence(at, now) {
  const t = ms(at);
  return Number.isFinite(t) && t <= now && now - t <= FRESH_MS;
}

function safeLabel(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,96}$/.test(value) ? value : null;
}

function networkView(proxy, now) {
  const p = proxy || {};
  const config = p.configuration || {};
  const listener = p.local_listener || {};
  const mihomo = p.mihomo || {};
  const egress = p.external_connectivity || {};
  return {
    observed_at: iso(now),
    proxy_configuration: timed(config.state || 'UNKNOWN', null, config.source || 'process environment',
      config.state ? config.reason || null : config.reason || 'PROXY_CONFIGURATION_NOT_EXPOSED'),
    local_listener: timed(listener.state || 'UNKNOWN', listener.observed_at,
      'bounded loopback TCP connect', listener.state ? listener.reason || null : 'NO_LOOPBACK_OBSERVATION'),
    mihomo: timed(mihomo.state || 'UNKNOWN', mihomo.observed_at, mihomo.source || 'UNKNOWN',
      mihomo.reason || null),
    external_connectivity: timed(egress.state || 'UNKNOWN', egress.observed_at,
      egress.source || 'no proxy-specific egress record', egress.reason || 'NO_FRESH_PROXY_SPECIFIC_EGRESS_OBSERVATION')
  };
}

function connectivityView(status, now) {
  const runner = status.runner || {};
  const dispatcher = status.dispatcher || {};
  const consumed = status.policy_consumption || {};
  const projects = Array.isArray(status.run_summaries?.projects) ? status.run_summaries.projects : [];
  const events = Array.isArray(status.recent_events?.items) ? status.recent_events.items : [];

  const runnerState = runner.entry_state === 'ENTRY_AVAILABLE' ? 'ENTRY_AVAILABLE' : 'UNKNOWN';
  const codexHandoff = consumed.state === 'EXACT_READBACK_CONFIRMED' &&
    freshEvidence(consumed.confirmed_at, now) ? {
      at: consumed.confirmed_at, source: consumed.source || 'dispatcher/policy-consumption' } :
    projects.find((p) => p.agents?.codex === 'HANDOFF_ACK_OBSERVED' && freshEvidence(p.observed_at, now)) ?
      { at: null, source: 'run-summaries' } : null;
  const dotHandoff = projects.find((p) => p.agents?.dot && p.agents.dot !== 'UNKNOWN' &&
    freshEvidence(p.observed_at, now)) || events.find((e) => e.source === 'runner-phase-terminal' &&
    freshEvidence(e.at, now));

  return {
    observed_at: iso(now),
    runner: {
      ...timed(runnerState, runner.entry_observed_at, runner.entry_source || 'UNKNOWN',
        runnerState === 'ENTRY_AVAILABLE'
          ? 'ENTRY_AVAILABILITY_DOES_NOT_PROVE_PROCESS_LIVENESS' : 'NO_ENTRY_EVIDENCE'),
      current_execution: safeLabel(runner.current_execution) || 'UNKNOWN',
      watchdog_health: timed(runner.watchdog_health?.state || 'UNKNOWN',
        runner.watchdog_health?.observed_at, runner.watchdog_health?.source || 'health/watchdog.json',
        runner.watchdog_health?.reason || null)
    },
    dispatcher: {
      ...timed(dispatcher.state || 'UNKNOWN', dispatcher.observed_at,
        dispatcher.source || 'UNKNOWN', dispatcher.state === 'ENTRY_AVAILABLE'
          ? 'ON_DEMAND_ENTRY_NOT_A_RESIDENT_SERVICE' : 'NO_ENTRY_EVIDENCE'),
      mode: safeLabel(dispatcher.mode) || 'UNKNOWN',
      recipient_processing: safeLabel(dispatcher.recipient_processing) || 'UNKNOWN',
      latest_local_record_mtime: timed('OBSERVED', dispatcher.latest_local_record_mtime || null,
        dispatcher.source || 'UNKNOWN', null)
    },
    codex: codexHandoff
      ? timed('HANDOFF_RECORDED', codexHandoff.at, codexHandoff.source,
        'START_OR_LIVE_CONNECTIVITY_NOT_OBSERVED')
      : timed('UNKNOWN', null, 'no fresh handoff or receipt evidence', 'NO_FRESH_CODEX_CONNECTIVITY_EVIDENCE'),
    dot: dotHandoff
      ? timed('HANDOFF_RECORDED', dotHandoff.observed_at || dotHandoff.at || null,
        dotHandoff.source || 'run-summaries', 'START_OR_LIVE_CONNECTIVITY_NOT_OBSERVED')
      : timed('UNKNOWN', null, 'no fresh dot evidence', 'NO_FRESH_DOT_CONNECTIVITY_EVIDENCE')
  };
}

function resourcesView(dataRoot, now, osProvider, statfsProvider) {
  const observedAt = iso(now);
  const memory = (() => {
    try {
      const total = osProvider.totalmem();
      const available = osProvider.freemem();
      if (!isCount(total) || !isCount(available) || available > total)
        return timed('UNKNOWN', observedAt, 'node:os', 'INVALID_MEMORY_COUNTERS');
      return { ...timed('OBSERVED', observedAt, 'node:os', null),
        total_bytes: total, available_bytes: available, used_bytes: total - available };
    } catch { return timed('UNKNOWN', observedAt, 'node:os', 'MEMORY_COUNTER_UNAVAILABLE'); }
  })();

  const cpu = (() => {
    let logicalCount = null;
    try {
      const cpus = osProvider.cpus();
      if (Array.isArray(cpus) && cpus.length > 0) logicalCount = cpus.length;
    } catch { /* fall through to UNKNOWN */ }
    let load = null;
    try {
      const values = osProvider.loadavg();
      if (Array.isArray(values) && values.length >= 1 && Number.isFinite(values[0]) && values[0] > 0)
        load = values[0];
    } catch { /* unsupported platform */ }
    return {
      logical_count: isCount(logicalCount) && logicalCount > 0
        ? { ...timed('OBSERVED', observedAt, 'node:os', null), count: logicalCount }
        : timed('UNKNOWN', observedAt, 'node:os', 'CPU_COUNT_UNAVAILABLE'),
      load_average_1m: load !== null
        ? { ...timed('OBSERVED', observedAt, 'node:os', null), value: load }
        : timed('UNKNOWN', observedAt, 'node:os', 'LOADAVG_NOT_AVAILABLE_ON_PLATFORM')
    };
  })();

  const uptime = (() => {
    try {
      const seconds = osProvider.uptime();
      if (Number.isFinite(seconds) && seconds >= 0)
        return { ...timed('OBSERVED', observedAt, 'node:os', null), seconds };
      return timed('UNKNOWN', observedAt, 'node:os', 'INVALID_UPTIME_COUNTER');
    } catch { return timed('UNKNOWN', observedAt, 'node:os', 'UPTIME_UNAVAILABLE'); }
  })();

  const dataVolume = (() => {
    try {
      const stats = statfsProvider(path.dirname(dataRoot));
      if (!stats || !isCount(stats.bsize) || !isCount(stats.blocks) || !isCount(stats.bavail) ||
          stats.bsize <= 0 || stats.bavail > stats.blocks)
        return timed('UNKNOWN', observedAt, 'fs.statfsSync(DATA_ROOT)', 'INVALID_VOLUME_COUNTERS');
      const total = stats.bsize * stats.blocks;
      const available = stats.bsize * stats.bavail;
      return { ...timed('OBSERVED', observedAt, 'fs.statfsSync(DATA_ROOT)', null),
        total_bytes: total, available_bytes: available, used_bytes: total - available };
    } catch { return timed('UNKNOWN', observedAt, 'fs.statfsSync(DATA_ROOT)', 'STATFS_UNAVAILABLE_ON_PLATFORM'); }
  })();

  return { observed_at: observedAt, memory, cpu, uptime, data_volume: dataVolume };
}

function readControlSystem(options = {}) {
  const dataRoot = options.dataRoot;
  if (typeof dataRoot !== 'string' || !dataRoot) throw new TypeError('CONTROL_SYSTEM_DATA_ROOT_REQUIRED');
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const status = options.controlStatus || options.status || {};
  const osProvider = options.osProvider || DEFAULT_OS_PROVIDER;
  const statfsProvider = options.statfsProvider || fs.statfsSync;

  return {
    observed_at: iso(now),
    basis: 'READ_ONLY_METADATA_AND_LOCAL_COUNTERS_NOT_LIVENESS_OR_CONTINUOUS_TIME',
    network: networkView(status.proxy, now),
    connectivity: connectivityView(status, now),
    resources: resourcesView(dataRoot, now, osProvider, statfsProvider)
  };
}

module.exports = { FRESH_MS, readControlSystem };
