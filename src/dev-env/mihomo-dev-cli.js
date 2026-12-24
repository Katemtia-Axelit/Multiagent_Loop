#!/usr/bin/env node
'use strict';

const { DATA_ROOT } = require('../core/paths.js');
const { DEV_LISTENER_PORT, discoverMihomoPipe, inspectMihomo, latestProbeStatus,
  planDevListener, probeDevelopmentEgress, readMihomoPanelStatus, readVergeScriptStage,
  refreshVergeScriptStage, runDevelopmentCommand, stageVergeScript } = require('./mihomo-dev-scope.js');

async function main(argv) {
  if (argv[0] === 'run') {
    const separator = argv.indexOf('--');
    if (separator !== 1 || !argv[2])
      return { ok: false, code: 'USAGE', usage: 'node src/dev-env/mihomo-dev-cli.js run -- PROGRAM [ARG ...]' };
    const result = await runDevelopmentCommand(argv[2], argv.slice(3));
    return { ...result, command_output: 'inherited; not captured in diagnostics' };
  }
  if (argv.length !== 1 || !['status', 'probe', 'stage', 'refresh-stage', 'read-stage'].includes(argv[0]))
    return { ok: false, code: 'USAGE', usage: 'node src/dev-env/mihomo-dev-cli.js status|probe|stage|refresh-stage|read-stage; run -- PROGRAM [ARG ...]' };
  if (argv[0] === 'status') return { ok: true, status: await readMihomoPanelStatus({ dataRoot: DATA_ROOT }) };
  if (argv[0] === 'read-stage') {
    const result = readVergeScriptStage(DATA_ROOT);
    const manifest = result.ok ? Object.fromEntries(Object.entries(result.manifest).filter(([key]) => key !== 'script')) : null;
    return result.ok ? { ok: true, code: result.code, manifest,
      staged_script_path: require('node:path').join(DATA_ROOT, 'dev-proxy', 'verge-dev-listener.stage.json') } : result;
  }
  if (argv[0] === 'stage' || argv[0] === 'refresh-stage') {
    const found = discoverMihomoPipe();
    if (!found.ok) return found;
    const snapshot = await inspectMihomo(found.pipePath, { includePlanningData: true });
    if (!snapshot.ok) return snapshot;
    const portFree = await new Promise(resolve => {
      const net = require('node:net');
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(DEV_LISTENER_PORT, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    const stageInput = { port: DEV_LISTENER_PORT, occupied_tcp_ports: portFree ? [] : [DEV_LISTENER_PORT],
      existing_listeners: snapshot.planning_data?.listeners || [] };
    const result = argv[0] === 'refresh-stage'
      ? refreshVergeScriptStage(snapshot, stageInput, DATA_ROOT)
      : stageVergeScript(snapshot, stageInput, DATA_ROOT);
    return result.ok ? { ok: true, code: result.code, manifest: result.manifest } : result;
  }
  const result = await probeDevelopmentEgress({ dataRoot: DATA_ROOT });
  return { ok: result.ok === true, result, latest: latestProbeStatus(DATA_ROOT) };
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
