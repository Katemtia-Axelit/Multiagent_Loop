#!/usr/bin/env node
'use strict';

const path = require('node:path');
const net = require('node:net');
const { DATA_ROOT } = require('../core/paths.js');
const defaultScope = require('./mihomo-dev-scope.js');

const USAGE = 'node src/dev-env/mihomo-dev-cli.js status|probe [--services npm,github]|heal [--services npm,github] [--apply]|refresh-candidates [--group-type fallback|selector]|stage [--group-type fallback|selector]|refresh-stage [--group-type fallback|selector] [--refresh-candidates]|read-stage; run -- PROGRAM [ARG ...]';

function parseOptionArgs(rest, allowedFlags) {
  let services;
  let groupType;
  let apply = false;
  let refreshCandidates = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--apply' && allowedFlags.includes('apply')) {
      apply = true;
    } else if (arg === '--refresh-candidates' && allowedFlags.includes('refresh-candidates')) {
      refreshCandidates = true;
    } else if (arg === '--services' && allowedFlags.includes('services')) {
      if (i + 1 >= rest.length || !rest[i + 1] || rest[i + 1].startsWith('--')) return { ok: false, code: 'USAGE' };
      services = rest[++i].split(',').map(item => item.trim()).filter(Boolean);
      if (!services.length) return { ok: false, code: 'DEV_SERVICE_TARGET_INVALID' };
    } else if (arg === '--group-type' && allowedFlags.includes('group-type')) {
      if (i + 1 >= rest.length || !rest[i + 1] || rest[i + 1].startsWith('--')) return { ok: false, code: 'USAGE' };
      groupType = rest[++i].trim().toLowerCase();
    } else {
      return { ok: false, code: 'USAGE' };
    }
  }
  return { ok: true, services, groupType, apply, refreshCandidates };
}

async function main(argv, deps = {}) {
  if (!Array.isArray(argv) || !argv.length) return { ok: false, code: 'USAGE', usage: USAGE };
  const scope = { ...defaultScope, ...(deps.scope || {}) };
  const dataRoot = deps.dataRoot || DATA_ROOT;
  const command = argv[0];
  const rest = argv.slice(1);

  if (command === 'run') {
    const separator = argv.indexOf('--');
    if (separator !== 1 || !argv[2]) return { ok: false, code: 'USAGE', usage: USAGE };
    const result = await scope.runDevelopmentCommand(argv[2], argv.slice(3), {
      dataRoot,
      ...(deps.runOptions || {})
    });
    return { ...result, command_output: 'inherited; not captured in diagnostics' };
  }

  if (command === 'status') {
    if (rest.length) return { ok: false, code: 'USAGE', usage: USAGE };
    return { ok: true, status: await scope.readMihomoPanelStatus({ dataRoot, ...(deps.statusOptions || {}) }) };
  }

  if (command === 'read-stage') {
    if (rest.length) return { ok: false, code: 'USAGE', usage: USAGE };
    const result = scope.readVergeScriptStage(dataRoot);
    const manifest = result.ok ? Object.fromEntries(Object.entries(result.manifest).filter(([key]) => key !== 'script')) : null;
    return result.ok ? { ok: true, code: result.code, manifest,
      staged_script_path: path.join(dataRoot, 'dev-proxy', 'verge-dev-listener.stage.json') } : result;
  }

  if (command === 'refresh-candidates') {
    const parsed = parseOptionArgs(rest, ['group-type']);
    if (!parsed.ok) return { ok: false, code: parsed.code, ...(parsed.code === 'USAGE' ? { usage: USAGE } : {}) };
    if (parsed.groupType !== undefined && parsed.groupType !== 'fallback' && parsed.groupType !== 'selector')
      return { ok: false, code: 'DEV_GROUP_TYPE_UNSUPPORTED' };
    const found = (deps.discoverPipe || scope.discoverMihomoPipe)();
    if (!found.ok) return found;
    const snapshot = await scope.inspectMihomo(found.pipePath, { includePlanningData: true, ...(deps.inspectOptions || {}) });
    if (!snapshot.ok) return snapshot;
    const refreshed = await scope.refreshCandidateDelays(found.pipePath, snapshot, deps.refreshOptions || {});
    if (!refreshed.ok)
      return { ok: false, code: refreshed.code, read_only: true, applies: false, installed: false,
        refresh: refreshed.summary };
    const portFree = typeof deps.portFree === 'boolean' ? deps.portFree : await new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(scope.DEV_LISTENER_PORT, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    const stageInput = { port: scope.DEV_LISTENER_PORT, occupied_tcp_ports: portFree ? [] : [scope.DEV_LISTENER_PORT],
      existing_listeners: refreshed.snapshot.planning_data?.listeners || [],
      ...(parsed.groupType ? { group_type: parsed.groupType } : {}) };
    const dryRun = scope.planDevListener(refreshed.snapshot, stageInput);
    return { ok: dryRun.ok === true, code: dryRun.code, read_only: true, applies: false, installed: false,
      refresh: refreshed.summary,
      dry_run: dryRun.ok ? { ok: true, code: dryRun.code, applies: false, scope: dryRun.scope }
        : { ok: false, code: dryRun.code, applies: false } };
  }

  if (command === 'stage' || command === 'refresh-stage') {
    const parsed = parseOptionArgs(rest, command === 'refresh-stage' ? ['group-type', 'refresh-candidates'] : ['group-type']);
    if (!parsed.ok) return { ok: false, code: parsed.code, ...(parsed.code === 'USAGE' ? { usage: USAGE } : {}) };
    if (parsed.groupType !== undefined && parsed.groupType !== 'fallback' && parsed.groupType !== 'selector')
      return { ok: false, code: 'DEV_GROUP_TYPE_UNSUPPORTED' };
    const found = (deps.discoverPipe || scope.discoverMihomoPipe)();
    if (!found.ok) return found;
    let snapshot = await scope.inspectMihomo(found.pipePath, { includePlanningData: true, ...(deps.inspectOptions || {}) });
    if (!snapshot.ok) return snapshot;
    let refresh;
    if (parsed.refreshCandidates) {
      refresh = await scope.refreshCandidateDelays(found.pipePath, snapshot, deps.refreshOptions || {});
      if (!refresh.ok) return { ok: false, code: refresh.code, staged: false, installed: false, refresh: refresh.summary };
      snapshot = refresh.snapshot;
    }
    const portFree = typeof deps.portFree === 'boolean' ? deps.portFree : await new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(scope.DEV_LISTENER_PORT, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    const stageInput = { port: scope.DEV_LISTENER_PORT, occupied_tcp_ports: portFree ? [] : [scope.DEV_LISTENER_PORT],
      existing_listeners: snapshot.planning_data?.listeners || [],
      ...(parsed.groupType ? { group_type: parsed.groupType } : {}) };
    const result = command === 'refresh-stage'
      ? scope.refreshVergeScriptStage(snapshot, stageInput, dataRoot)
      : scope.stageVergeScript(snapshot, stageInput, dataRoot);
    return result.ok ? { ok: true, code: result.code, manifest: result.manifest,
      ...(refresh ? { refresh: refresh.summary, installed: false } : {}) } : result;
  }

  if (command === 'probe') {
    const parsed = parseOptionArgs(rest, ['services']);
    if (!parsed.ok) return { ok: false, code: parsed.code, ...(parsed.code === 'USAGE' ? { usage: USAGE } : {}) };
    const result = await scope.probeDevelopmentEgress({
      dataRoot,
      ...(parsed.services ? { services: parsed.services } : {}),
      ...(deps.probeOptions || {})
    });
    return { ok: result.ok === true, result, latest: scope.latestProbeStatus(dataRoot) };
  }

  if (command === 'heal') {
    const parsed = parseOptionArgs(rest, ['services', 'apply']);
    if (!parsed.ok) return { ok: false, code: parsed.code, ...(parsed.code === 'USAGE' ? { usage: USAGE } : {}) };
    const result = await scope.recoverDevelopmentProxy({
      dataRoot,
      apply: parsed.apply === true,
      ...(parsed.services ? { services: parsed.services } : {}),
      ...(deps.healOptions || {})
    });
    return { ok: result.ok === true, result, latest: scope.latestRecoveryStatus(dataRoot) };
  }

  return { ok: false, code: 'USAGE', usage: USAGE };
}

if (require.main === module) {
  main(process.argv.slice(2)).then(value => {
    process.stdout.write(JSON.stringify(value) + '\n');
    if (value.ok === false) process.exitCode = 1;
    else if (value.code === 'DEV_CHILD_EXITED' && Number.isInteger(value.exit_code)) process.exitCode = value.exit_code;
  }).catch(() => {
    process.stdout.write(JSON.stringify({ ok: false, code: 'MIHOMO_DEV_CLI_FAILED' }) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { main };
