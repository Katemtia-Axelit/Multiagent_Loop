'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CANDIDATE_DELAY_TIMEOUT_MS, CANDIDATE_HEALTH_URL, DEV_SERVICE_TARGETS,
  MAX_CANDIDATE_REFRESH_CONCURRENCY, MAX_CANDIDATE_REFRESH_COUNT, classifyDevProxyFault, developmentListenerInfo,
  discoverMihomoPipe, inspectMihomo, latestProbeStatus, latestRecoveryStatus, planDevListener, probeDevelopmentEgress,
  proveLoopbackListenerViaConnection, putJson, rankHealthyCandidates, readMihomoPanelStatus, readVergeScriptStage,
  recoverDevelopmentProxy, refreshCandidateDelays, refreshVergeScriptStage, resolveListenerEvidence,
  runDevelopmentCommand, stageVergeScript, verifyOwnConnectionProof } = require('../../src/dev-env/mihomo-dev-scope.js');
const { main: cliMain } = require('../../src/dev-env/mihomo-dev-cli.js');

test('read-only Mihomo status returns counts and never exposes proxy/group names', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const responses = {
    '/version': { version: 'v1.19.33' },
    '/configs': { mode: 'rule', secret: 'must-not-escape' },
    '/proxies': { proxies: {
      'PRIVATE-GROUP-NAME': { name: 'PRIVATE-GROUP-NAME', type: 'Fallback', all: ['secret node'] },
      'MAL-DEV-PROXY': { name: 'MAL-DEV-PROXY', type: 'Selector', all: [] },
      'current-node': { name: 'current-node', type: 'SS', all: undefined }
    } },
    '/rules': { rules: [{ type: 'DOMAIN-SUFFIX', proxy: 'MAL-DEV-PROXY' }] },
    '/providers/proxies': { providers: { p1: { type: 'Proxy', healthCheck: { enable: true },
      proxies: [{ name: 'private-node' }, { name: 'private-node-2' }] } } },
    '/providers/rules': { providers: { r1: { type: 'Rule' } } }
  };
  const result = await inspectMihomo(pipe, { getJson: async (_pipe, endpoint) => responses[endpoint],
    now: () => '2026-12-23T15:00:00.000Z' });
  assert.equal(result.ok, true);
  assert.equal(result.version, 'v1.19.33');
  assert.equal(result.group_summary.groups_total, 2);
  assert.equal(result.group_summary.development_group_count, 1);
  assert.equal(result.development_target_rule_count, 1);
  assert.deepEqual(result.proxy_providers, { state: 'OBSERVED', count: 1, member_count: 2,
    types: ['Proxy'], health_checks_enabled: 1 });
  assert.deepEqual(result.rule_providers, { state: 'OBSERVED', count: 1, member_count: 0,
    types: ['Rule'], health_checks_enabled: 0 });
  assert.equal(JSON.stringify(result).includes('PRIVATE-GROUP-NAME'), false);
  assert.equal(JSON.stringify(result).includes('private-node'), false);
  assert.equal(JSON.stringify(result).includes('must-not-escape'), false);
  const planning = await inspectMihomo(pipe, { includeGroupNames: true, includePlanningData: true,
    getJson: async (_pipe, endpoint) => responses[endpoint], now: () => '2026-12-23T15:00:00.000Z' });
  assert.deepEqual(planning.planning_groups, [
    { name: 'PRIVATE-GROUP-NAME', type: 'Fallback' }, { name: 'MAL-DEV-PROXY', type: 'Selector' }
  ]);
  assert.deepEqual(planning.planning_data.provider_members, ['private-node', 'private-node-2']);
});

test('provider query failures remain UNKNOWN without hiding the other read-only status', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const responses = { '/version': { version: 'v1.19.33' }, '/configs': { mode: 'rule' },
    '/proxies': { proxies: {} }, '/rules': { rules: [] }, '/providers/rules': { providers: {} } };
  const result = await inspectMihomo(pipe, { getJson: async (_pipe, endpoint) => {
    if (endpoint === '/providers/proxies') throw Object.assign(new Error(), { code: 'PIPE_TIMEOUT' });
    return responses[endpoint];
  } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.proxy_providers, { state: 'UNKNOWN', error_code: 'PIPE_TIMEOUT' });
  assert.deepEqual(result.rule_providers, { state: 'OBSERVED', count: 0, member_count: 0, types: [], health_checks_enabled: 0 });
});

test('invalid or missing production pipe and unreadable API fail closed', async () => {
  assert.equal((await inspectMihomo('\\\\.\\pipe\\other')).code, 'MIHOMO_PRODUCTION_PIPE_ID_INVALID');
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const failed = await inspectMihomo(pipe, { getJson: async () => { throw Object.assign(new Error(), { code: 'PIPE_TIMEOUT' }); } });
  assert.deepEqual({ ok: failed.ok, code: failed.code, error_code: failed.error_code },
    { ok: false, code: 'MIHOMO_READ_ONLY_QUERY_FAILED', error_code: 'PIPE_TIMEOUT' });
});

test('Mihomo pipe discovery accepts one exact service pipe and fails closed on zero, many, or errors', () => {
  const name = 'verge-mihomo-production-' + 'a'.repeat(40);
  assert.deepEqual(discoverMihomoPipe({ execFileSync: () => name + '\r\n' }),
    { ok: true, pipePath: '\\\\.\\pipe\\' + name });
  assert.deepEqual(discoverMihomoPipe({ execFileSync: () => '' }),
    { ok: false, code: 'MIHOMO_PIPE_NOT_FOUND', match_count: 0 });
  assert.equal(discoverMihomoPipe({ execFileSync: () => name + '\n' + name + 'b' }).code,
    'MIHOMO_PIPE_DISCOVERY_AMBIGUOUS');
  assert.equal(discoverMihomoPipe({ execFileSync: () => { throw Object.assign(Error(), { code: 'ETIMEDOUT' }); } }).error_code,
    'ETIMEDOUT');
});

test('MAL panel Mihomo status separates core/group observation from loopback and external egress', async () => {
  const pipeName = 'verge-mihomo-production-' + 'a'.repeat(40);
  const pipe = '\\\\.\\pipe\\' + pipeName;
  const responses = { '/version': { version: 'v1.19.33' }, '/configs': { mode: 'rule', listeners: [
    { name: 'mal-dev-loopback', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }] },
    '/proxies': { proxies: { 'MAL-DEV-PROXY': { name: 'MAL-DEV-PROXY', type: 'Fallback', all: ['node'] } } },
    '/rules': { rules: [] }, '/providers/proxies': { providers: { p: { type: 'Proxy', proxies: [] } } },
    '/providers/rules': { providers: {} } };
  const status = await readMihomoPanelStatus({ discoverPipe: () => ({ ok: true, pipePath: pipe }),
    getJson: async (_pipe, endpoint) => responses[endpoint], now: () => '2026-12-23T15:00:00.000Z',
    connect: (_host, _port, done) => done('LISTENING') });
  assert.equal(status.state, 'OBSERVED');
  assert.equal(status.development_group_state, 'CONFIGURED');
  assert.deepEqual(status.development_listener, { port: 17897, state: 'LISTENING',
    observed_at: '2026-12-23T15:00:00.000Z', config_state: 'CONFIGURED', process_identity: 'UNKNOWN' });
  assert.equal(status.external_connectivity.state, 'UNKNOWN');
});

function planningSnapshot() {
  const observedAt = '2026-12-23T15:00:00.000Z';
  const recent = '2026-12-23T14:59:00.000Z';
  return { ok: true, mode: 'rule', version: 'v1.19.33', observed_at: observedAt, planning_data: {
    provider_members: ['fast-node', 'slow-node', 'direct', 'group-node', 'unmeasured', 'unhealthy', 'other-node'],
    groups: [
      { name: 'EXISTING-AUTO', type: 'URLTest', members: ['fast-node', 'slow-node', 'direct', 'unhealthy'] },
      { name: 'EXISTING-SELECTOR', type: 'Selector', members: ['other-node'] },
    ],
    provider_leaves: [
      { name: 'fast-node', type: 'AnyTLS', last_delay_ms: 45, last_delay_observed_at: recent },
      { name: 'slow-node', type: 'AnyTLS', last_delay_ms: 200, last_delay_observed_at: recent },
      { name: 'direct', type: 'Direct', last_delay_ms: 1, last_delay_observed_at: recent },
      { name: 'group-node', type: 'URLTest', last_delay_ms: 10, last_delay_observed_at: recent },
      { name: 'unmeasured', type: 'AnyTLS', last_delay_ms: null, last_delay_observed_at: '' },
      { name: 'unhealthy', type: 'AnyTLS', last_delay_ms: 5000, last_delay_observed_at: recent },
      { name: 'other-node', type: 'AnyTLS', last_delay_ms: 60, last_delay_observed_at: recent }
    ]
  } };
}

test('dry-run creates a loopback listener and ranks measured provider leaves from existing Auto groups', () => {
  const result = planDevListener(planningSnapshot(), { port: 17897, occupied_tcp_ports: [7897, 41383] });
  assert.equal(result.code, 'DEV_LOOPBACK_LISTENER_DRY_RUN_ONLY');
  assert.equal(result.applies, false);
  assert.equal(result.scope.bind, '127.0.0.1');
  assert.equal(result.scope.port, 17897);
  assert.equal(result.scope.candidate_count, 2);
  assert.match(result.script, /"fast-node","slow-node"/);
  assert.match(result.script, /"listen":"127\.0\.0\.1"/);
  assert.match(result.script, /"proxy":"MAL-DEV-PROXY"/);
  assert.doesNotMatch(result.script, /DOMAIN-SUFFIX/);
  assert.doesNotMatch(result.script, /"direct"|"group-node"|"unmeasured"|"unhealthy"|"other-node"/);
  assert.match(result.script, /DEV_PROFILE_NAME_COLLISION/);
  assert.match(result.script, /DEV_PROFILE_PORT_COLLISION/);
  assert.match(result.script, /DEV_PROFILE_PROVIDER_MEMBERS_CHANGED/);
  const script = `${result.script}\nmain(config);`;
  const config = { proxies: [{ name: 'fast-node' }, { name: 'slow-node' }],
    'proxy-groups': [{ name: 'existing-default', type: 'select', proxies: ['DIRECT'] }],
    listeners: [{ name: 'existing-listener', type: 'mixed', listen: '127.0.0.1', port: 7897 }] };
  vm.runInNewContext(script, { config });
  assert.equal(config['proxy-groups'].length, 2);
  assert.equal(config['proxy-groups'][0].name, 'existing-default');
  assert.deepEqual(Array.from(config['proxy-groups'][1].proxies), ['fast-node', 'slow-node']);
  assert.equal(config.listeners.length, 2);
  assert.equal(config.listeners[1].listen, '127.0.0.1');
  assert.equal(config.listeners[1].port, 17897);
  assert.equal(config.listeners[1].proxy, 'MAL-DEV-PROXY');
  assert.equal(config['proxy-groups'][0].proxies[0], 'DIRECT');
  const portCollisionConfig = { proxies: [{ name: 'fast-node' }, { name: 'slow-node' }],
    'proxy-groups': [], listeners: [{ name: 'occupied', port: 17897 }] };
  assert.throws(() => vm.runInNewContext(script, { config: portCollisionConfig }), /DEV_PROFILE_PORT_COLLISION/);
});

test('dry-run fails closed for version, provider, name, and occupied-port uncertainty', () => {
  const input = { port: 17897, occupied_tcp_ports: [] };
  assert.equal(planDevListener({ ...planningSnapshot(), version: 'UNKNOWN' }, input).code, 'MIHOMO_VERSION_NOT_VERIFIED');
  assert.equal(planDevListener({ ...planningSnapshot(), planning_data: null }, input).code,
    'DEV_LISTENER_PROVIDER_DATA_UNAVAILABLE');
  assert.equal(planDevListener(planningSnapshot(), { ...input, occupied_tcp_ports: [17897] }).code,
    'DEV_LISTENER_PORT_IN_USE');
  assert.equal(planDevListener(planningSnapshot(), { ...input, existing_listeners: [{ port: 17897 }] }).code,
    'DEV_LISTENER_CONFIG_PORT_IN_USE');
  const stale = planningSnapshot();
  stale.planning_data.provider_leaves[0].last_delay_observed_at = '2026-12-23T14:50:00.000Z';
  assert.equal(planDevListener(stale, input).scope.candidate_count, 1);
  const unknownTime = { ...planningSnapshot(), observed_at: 'UNKNOWN' };
  assert.equal(planDevListener(unknownTime, input).code, 'DEV_HEALTH_OBSERVATION_TIME_UNKNOWN');
  const collision = planningSnapshot();
  collision.planning_data.groups.push({ name: 'MAL-DEV-PROXY', type: 'Selector', members: [] });
  assert.equal(planDevListener(collision, input).code, 'DEV_GROUP_ALREADY_EXISTS');
  assert.equal(planDevListener({ ok: true, mode: 'global', version: 'v1.19.33', planning_data: {} }, input).code,
    'DEV_LISTENER_REQUIRES_VERIFIED_RULE_MODE');
});

function probeResponses({ group = false } = {}) {
  const proxyObject = { 'remote-leaf': { name: 'remote-leaf', type: 'AnyTLS', history: [] } };
  if (group) proxyObject['MAL-DEV-PROXY'] = { name: 'MAL-DEV-PROXY', type: 'Fallback', all: ['remote-leaf'] };
  return { '/version': { version: 'v1.19.33' }, '/configs': { mode: 'rule', listeners: group ? [
    { name: 'mal-dev-loopback', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }] : [] },
    '/proxies': { proxies: proxyObject }, '/rules': { rules: [] },
    '/providers/proxies': { providers: { p: { type: 'Proxy', proxies: [{ name: 'remote-leaf' }] } } },
    '/providers/rules': { providers: {} } };
}

test('egress probe does not send external traffic until the exact dev group and loopback listener are observed', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-probe-'));
  try {
    let spawned = false;
    const result = await probeDevelopmentEgress({ dataRoot, now: () => '2026-12-23T15:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => probeResponses()[endpoint], connect: (_host, _port, done) => done(false),
      spawnSync: () => { spawned = true; throw new Error('probe should not run'); } });
    assert.equal(result.code, 'PROBE_EVENT_RECORDED');
    assert.equal(result.event.state, 'NOT_PROBED');
    assert.equal(result.event.reason, 'DEV_GROUP_NOT_CONFIGURED');
    assert.equal(spawned, false);
    assert.equal(latestProbeStatus(dataRoot, '2026-12-23T15:00:01.000Z').state, 'NOT_PROBED');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('configured egress probe uses only a child-scoped loopback proxy and stores bounded, deduplicated metadata', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-probe-'));
  try {
    let childCall;
    const options = { dataRoot, now: () => '2026-12-23T15:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => probeResponses({ group: true })[endpoint],
      connect: (_host, _port, done) => done(true),
      spawnSync: (node, args, config) => { childCall = { node, args, config }; return { status: 0, stdout: '{"status":204,"ok":true}' }; } };
    const result = await probeDevelopmentEgress(options);
    assert.equal(result.code, 'PROBE_EVENT_RECORDED');
    assert.equal(result.event.state, 'REACHABLE');
    assert.equal(childCall.args[0], '--use-env-proxy');
    assert.match(childCall.args[2], /registry\.npmjs\.org\/-\/ping/);
    assert.equal(childCall.config.env.HTTPS_PROXY, 'http://127.0.0.1:17897');
    assert.equal(childCall.config.env.NO_PROXY, '');
    assert.equal(Object.hasOwn(childCall.config.env, 'GITHUB_TOKEN'), false);
    assert.equal(childCall.config.timeout, 18000);
    assert.equal(latestProbeStatus(dataRoot, '2026-12-23T15:00:01.000Z').state, 'REACHABLE');
    assert.equal(latestProbeStatus(dataRoot, '2026-12-23T15:06:00.000Z').state, 'UNKNOWN');
    const repeated = await probeDevelopmentEgress(options);
    assert.equal(repeated.code, 'PROBE_COOLDOWN_ACTIVE');
    assert.equal(childCall.node, process.execPath);
    const stored = JSON.parse(fs.readFileSync(path.join(dataRoot, 'health', 'dev-proxy-egress.json'), 'utf8'));
    assert.equal(stored.events.length, 1);
    assert.equal(JSON.stringify(stored).includes('private'), false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('Verge script staging is one-file, hash-checked, non-installing, and never overwrites a different stage', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-stage-'));
  try {
    const snapshot = planningSnapshot();
    const input = { port: 17897, occupied_tcp_ports: [], existing_listeners: [] };
    const staged = stageVergeScript(snapshot, input, dataRoot);
    assert.equal(staged.code, 'DEV_SCRIPT_STAGED_NOT_INSTALLED');
    assert.equal(staged.manifest.installed, false);
    assert.equal(staged.manifest.persistence, 'Clash Verge Rev profile Script editor');
    const readback = readVergeScriptStage(dataRoot);
    assert.equal(readback.code, 'DEV_SCRIPT_STAGE_READBACK_OK');
    assert.equal(readback.manifest.script_sha256, staged.manifest.script_sha256);
    assert.match(readback.script, /127\.0\.0\.1/);
    assert.equal(stageVergeScript(snapshot, { ...input, port: 17898 }, dataRoot).code, 'DEV_SCRIPT_STAGE_CONFLICT');
    assert.equal(readVergeScriptStage(dataRoot).manifest.port, 17897);
    const manifestFile = path.join(dataRoot, 'dev-proxy', 'verge-dev-listener.stage.json');
    const record = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    record.script += '// tampered\n';
    fs.writeFileSync(manifestFile, JSON.stringify(record));
    assert.equal(readVergeScriptStage(dataRoot).code, 'DEV_SCRIPT_STAGE_HASH_MISMATCH');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('explicit stage refresh archives an uninstalled owned candidate and refuses installed or corrupt state', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-refresh-'));
  try {
    const snapshot = planningSnapshot();
    const firstInput = { port: 17897, occupied_tcp_ports: [], existing_listeners: [] };
    const first = stageVergeScript(snapshot, firstInput, dataRoot);
    assert.equal(first.code, 'DEV_SCRIPT_STAGED_NOT_INSTALLED');
    const refreshed = refreshVergeScriptStage(snapshot, { ...firstInput, port: 17898 }, dataRoot);
    assert.equal(refreshed.code, 'DEV_SCRIPT_STAGE_REFRESHED_NOT_INSTALLED');
    assert.equal(refreshed.manifest.installed, false);
    assert.notEqual(refreshed.manifest.script_sha256, first.manifest.script_sha256);
    assert.match(refreshed.archive, new RegExp(first.manifest.script_sha256));
    assert.equal(readVergeScriptStage(dataRoot).manifest.port, 17898);
    const archivePath = path.join(dataRoot, 'dev-proxy', refreshed.archive);
    assert.equal(JSON.parse(fs.readFileSync(archivePath, 'utf8')).script_sha256, first.manifest.script_sha256);

    const currentPath = path.join(dataRoot, 'dev-proxy', 'verge-dev-listener.stage.json');
    const current = JSON.parse(fs.readFileSync(currentPath, 'utf8'));
    current.installed = true;
    fs.writeFileSync(currentPath, JSON.stringify(current));
    assert.equal(refreshVergeScriptStage(snapshot, { ...firstInput, port: 17899 }, dataRoot).code,
      'DEV_SCRIPT_STAGE_NOT_PROVEN_UNINSTALLED_NO_WRITE');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('explicit development command is refused unless the exact routed listener is present, then env is child-scoped', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    let spawnCount = 0;
    const base = { dataRoot,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => probeResponses({ group: true })[endpoint],
      connect: (_host, _port, done) => done(true),
      probeSpawnSync: () => ({ status: 0, stdout: '{"status":200,"ok":true}' }),
      spawnSync: (command, args, options) => { spawnCount++; assert.equal(command, 'git');
        assert.deepEqual(args, ['status']); assert.equal(options.env.HTTPS_PROXY, 'http://127.0.0.1:17897');
        assert.equal(options.env.NODE_USE_ENV_PROXY, '1'); assert.equal(options.stdio, 'inherit');
        return { status: 0, signal: null }; } };
    const allowed = await runDevelopmentCommand('git', ['status'], base);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.code, 'DEV_CHILD_EXITED');
    assert.equal(allowed.exit_code, 0);
    assert.equal(allowed.signal, null);
    assert.equal(allowed.recovery.enabled, true);
    assert.equal(allowed.recovery.checks, 1);
    assert.equal(allowed.recovery.last_state, 'HEALTHY');
    assert.equal(allowed.recovery.last_code, 'DEV_PROXY_HEALTHY');
    assert.equal(allowed.recovery.mutated, false);
    assert.equal(spawnCount, 1);
    const mismatch = await runDevelopmentCommand('git', ['status'], { ...base,
      getJson: async (_pipe, endpoint) => ({ ...probeResponses({ group: true })[endpoint],
        ...(endpoint === '/configs' ? { listeners: [{ name: 'different', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }] } : {}) }) });
    assert.equal(mismatch.code, 'DEV_LISTENER_CONFIG_NOT_CONFIGURED');
    assert.equal(spawnCount, 1);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

function selectorResponses({
  groupType = 'Selector',
  nowMember = 'node-orig',
  members = ['node-orig', 'node-fast', 'node-backup'],
  extraGroup = null,
  extraListener = null,
  rules = [],
  providerExtra = []
} = {}) {
  const recent = '2026-12-28T09:59:30.000Z';
  const proxies = {
    'node-orig': { name: 'node-orig', type: 'AnyTLS', history: [{ delay: 300, time: recent }] },
    'node-fast': { name: 'node-fast', type: 'AnyTLS', history: [{ delay: 45, time: recent }] },
    'node-backup': { name: 'node-backup', type: 'AnyTLS', history: [{ delay: 95, time: recent }] },
    'PRIVATE-DEFAULT': { name: 'PRIVATE-DEFAULT', type: 'Selector', all: ['node-orig'], now: 'node-orig' },
    'STEAM-GAME': { name: 'STEAM-GAME', type: 'URLTest', all: ['node-backup'], now: 'node-backup' },
    'MAL-DEV-PROXY': { name: 'MAL-DEV-PROXY', type: groupType, all: members, now: nowMember }
  };
  if (extraGroup) proxies[extraGroup.name] = extraGroup;
  const listeners = [{ name: 'mal-dev-loopback', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }];
  if (extraListener) listeners.push(extraListener);
  const providerProxies = [
    { name: 'node-orig' }, { name: 'node-fast' }, { name: 'node-backup' },
    ...providerExtra.map(name => ({ name }))
  ];
  return {
    '/version': { version: 'v1.19.33' },
    '/configs': { mode: 'rule', secret: 'super-secret-token', listeners },
    '/proxies': { proxies },
    '/rules': { rules },
    '/providers/proxies': { providers: { p: { type: 'Proxy', proxies: providerProxies } } },
    '/providers/rules': { providers: {} }
  };
}

test('per-service egress probe checks allowlisted services, rejects unknown targets, and preserves partial failure visibility', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-services-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const invalid = await probeDevelopmentEgress({ dataRoot, services: ['invalid-svc'] });
    assert.deepEqual(invalid, { ok: false, code: 'DEV_SERVICE_TARGET_INVALID' });

    const seenTargets = [];
    const result = await probeDevelopmentEgress({
      dataRoot,
      services: ['npm', 'github'],
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => selectorResponses({ groupType: 'Fallback' })[endpoint],
      connect: (_host, _port, done) => done(true),
      spawnSync: (_node, args) => {
        const script = args[2];
        seenTargets.push(script);
        if (script.includes(DEV_SERVICE_TARGETS.npm.url)) return { status: 0, stdout: '{"status":200,"ok":true}' };
        return { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' };
      }
    });
    assert.equal(seenTargets.length, 2);
    assert.equal(result.code, 'PROBE_EVENT_RECORDED');
    assert.equal(result.event.state, 'UNREACHABLE');
    assert.equal(result.event.reason, 'ETIMEDOUT');
    assert.equal(result.event.services.npm.state, 'REACHABLE');
    assert.equal(result.event.services.github.state, 'UNREACHABLE');
    assert.equal(result.event.services.github.reason, 'ETIMEDOUT');
    const fresh = latestProbeStatus(dataRoot, '2026-12-28T10:01:00.000Z');
    assert.equal(fresh.state, 'UNREACHABLE');
    assert.equal(fresh.services.npm.state, 'REACHABLE');
    assert.equal(latestProbeStatus(dataRoot, '2026-12-28T10:06:00.000Z').state, 'UNKNOWN');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('rankHealthyCandidates and explicit selector staging enforce low-latency ordering and remain uninstalled', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-selector-stage-'));
  try {
    const snapshot = planningSnapshot();
    const ranked = rankHealthyCandidates(snapshot, { excludeNames: ['fast-node'] });
    assert.equal(ranked.ok, true);
    assert.deepEqual(ranked.candidates.map(item => item.name), ['slow-node']);

    const selectorPlan = planDevListener(snapshot, { port: 17897, occupied_tcp_ports: [], group_type: 'selector' });
    assert.equal(selectorPlan.ok, true);
    assert.equal(selectorPlan.scope.group_type, 'selector');
    const config = { proxies: [{ name: 'fast-node' }, { name: 'slow-node' }], 'proxy-groups': [], listeners: [] };
    vm.runInNewContext(`${selectorPlan.script}\nmain(config);`, { config });
    assert.equal(config['proxy-groups'][0].type, 'select');
    assert.deepEqual(Array.from(config['proxy-groups'][0].proxies), ['fast-node', 'slow-node']);

    const staged = stageVergeScript(snapshot, { port: 17897, occupied_tcp_ports: [], group_type: 'selector' }, dataRoot);
    assert.equal(staged.ok, true);
    assert.equal(staged.manifest.state, 'STAGED_NOT_INSTALLED');
    assert.equal(staged.manifest.installed, false);
    assert.equal(staged.manifest.group_type, 'selector');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('recoverDevelopmentProxy reports non-mutating BLOCKED with staged metadata when MAL-DEV-PROXY is absent', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-missing-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const staged = stageVergeScript(planningSnapshot(), { port: 17897, occupied_tcp_ports: [] }, dataRoot);
    assert.equal(staged.ok, true);
    let spawned = false;
    let putCalled = false;
    const result = await recoverDevelopmentProxy({
      dataRoot,
      apply: false,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => probeResponses({ group: false })[endpoint],
      putJson: async () => { putCalled = true; },
      connect: (_host, _port, done) => done(false),
      spawnSync: () => { spawned = true; return { status: 0 }; }
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'DEV_GROUP_NOT_CONFIGURED');
    assert.equal(result.state, 'BLOCKED');
    assert.equal(result.mutated, false);
    assert.equal(result.fault_attribution, 'DEV_GROUP_MISSING');
    assert.equal(result.stage_state, 'STAGED_NOT_INSTALLED');
    assert.equal(result.stage_sha256, staged.manifest.script_sha256);
    assert.equal(Object.hasOwn(result, 'script'), false);
    assert.equal(spawned, false);
    assert.equal(putCalled, false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('recoverDevelopmentProxy distinguishes native fallback from selector recovery and refuses fallback pinning', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-modes-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    let putCalled = false;
    const common = {
      dataRoot,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      putJson: async () => { putCalled = true; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"error_code":"ECONNRESET"}' })
    };

    const fallbackRes = await recoverDevelopmentProxy({
      ...common,
      apply: true,
      getJson: async (_pipe, endpoint) => selectorResponses({ groupType: 'Fallback' })[endpoint]
    });
    assert.equal(fallbackRes.ok, false);
    assert.equal(fallbackRes.code, 'DEV_FALLBACK_PINNING_REFUSED');
    assert.equal(fallbackRes.state, 'NATIVE_FALLBACK_ONLY');
    assert.equal(fallbackRes.mode, 'NATIVE_FALLBACK_ONLY');
    assert.equal(fallbackRes.mutated, false);
    assert.equal(putCalled, false);

    const drySelector = await recoverDevelopmentProxy({
      ...common,
      apply: false,
      getJson: async (_pipe, endpoint) => selectorResponses({ groupType: 'Selector' })[endpoint]
    });
    assert.equal(drySelector.ok, false);
    assert.equal(drySelector.code, 'SCOPED_MUTATION_OPT_IN_REQUIRED');
    assert.equal(drySelector.mode, 'SELECTOR_DRY_RUN');
    assert.equal(drySelector.mutated, false);
    assert.equal(putCalled, false);

    const urlTestRes = await recoverDevelopmentProxy({
      ...common,
      apply: true,
      getJson: async (_pipe, endpoint) => selectorResponses({ groupType: 'URLTest' })[endpoint]
    });
    assert.equal(urlTestRes.ok, false);
    assert.equal(urlTestRes.code, 'DEV_GROUP_UNSUPPORTED_GROUP_TYPE');
    assert.equal(urlTestRes.fault_attribution, 'DEV_GROUP_UNSAFE');
    assert.equal(putCalled, false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('scoped PUT guard and recoverDevelopmentProxy refuse shared references, wrong endpoints, and unsafe members', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-guards-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    await assert.rejects(() => putJson('\\\\.\\pipe\\other', '/proxies/MAL-DEV-PROXY', { name: 'x' }),
      { code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' });
    await assert.rejects(() => putJson(pipe, '/proxies/GLOBAL', { name: 'x' }),
      { code: 'SCOPED_PUT_ENDPOINT_FORBIDDEN' });
    await assert.rejects(() => putJson(pipe, '/configs', { mode: 'global' }),
      { code: 'SCOPED_PUT_ENDPOINT_FORBIDDEN' });

    let putCalled = false;
    const base = {
      dataRoot,
      apply: true,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      putJson: async () => { putCalled = true; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"status":200,"ok":true}' })
    };

    const sharedGroup = await recoverDevelopmentProxy({
      ...base,
      getJson: async (_pipe, endpoint) => selectorResponses({
        extraGroup: { name: 'OTHER-GROUP', type: 'Selector', all: ['MAL-DEV-PROXY'] }
      })[endpoint]
    });
    assert.equal(sharedGroup.code, 'DEV_GROUP_SHARED_REFERENCE');
    assert.equal(sharedGroup.fault_attribution, 'DEV_GROUP_UNSAFE');

    const sharedRule = await recoverDevelopmentProxy({
      ...base,
      getJson: async (_pipe, endpoint) => selectorResponses({
        rules: [{ type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'MAL-DEV-PROXY' }]
      })[endpoint]
    });
    assert.equal(sharedRule.code, 'DEV_GROUP_SHARED_REFERENCE');

    const sharedListener = await recoverDevelopmentProxy({
      ...base,
      getJson: async (_pipe, endpoint) => selectorResponses({
        extraListener: { name: 'other-listener', listen: '127.0.0.1', port: 7897, proxy: 'MAL-DEV-PROXY' }
      })[endpoint]
    });
    assert.equal(sharedListener.code, 'DEV_LISTENER_CONFIG_SHARED_REFERENCE');
    assert.equal(sharedListener.fault_attribution, 'DEV_LISTENER_UNSAFE');

    const unsafeMember = await recoverDevelopmentProxy({
      ...base,
      getJson: async (_pipe, endpoint) => selectorResponses({
        members: ['node-orig', 'DIRECT']
      })[endpoint]
    });
    assert.equal(unsafeMember.code, 'DEV_GROUP_UNSAFE_OR_EMPTY');
    assert.equal(putCalled, false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('opt-in selector recovery uses exact PUT/readback, verifies post-switch egress, and sanitizes logs', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-recover-ok-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    const puts = [];
    const result = await recoverDevelopmentProxy({
      dataRoot,
      apply: true,
      services: ['npm', 'github'],
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => {
        if (endpoint === '/proxies/MAL-DEV-PROXY') return responses['/proxies'].proxies['MAL-DEV-PROXY'];
        return responses[endpoint];
      },
      putJson: async (_pipe, endpoint, body) => {
        puts.push({ endpoint, body });
        responses['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
      },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => {
        const current = responses['/proxies'].proxies['MAL-DEV-PROXY'].now;
        if (current === 'node-fast') return { status: 0, stdout: '{"status":200,"ok":true}' };
        return { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' };
      }
    });
    assert.deepEqual(puts, [{ endpoint: '/proxies/MAL-DEV-PROXY', body: { name: 'node-fast' } }]);
    assert.equal(result.ok, true);
    assert.equal(result.code, 'DEV_PROXY_RECOVERED_VERIFIED');
    assert.equal(result.state, 'RECOVERED');
    assert.equal(result.mode, 'SELECTOR_RECOVERY');
    assert.equal(result.mutated, true);
    assert.equal(result.verified, true);
    assert.equal(result.services.npm.state, 'REACHABLE');
    assert.equal(result.services.github.state, 'REACHABLE');
    assert.equal(responses['/proxies'].proxies['PRIVATE-DEFAULT'].now, 'node-orig');
    assert.equal(responses['/proxies'].proxies['STEAM-GAME'].now, 'node-backup');

    const stored = fs.readFileSync(path.join(dataRoot, 'health', 'dev-proxy-recovery.json'), 'utf8');
    const serialized = JSON.stringify(result) + stored;
    for (const secret of ['node-orig', 'node-fast', 'node-backup', 'PRIVATE-DEFAULT', 'STEAM-GAME', 'super-secret-token', '0123456789abcdef'])
      assert.equal(serialized.includes(secret), false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('post-switch verification failure rolls back prior member and enforces bounded retry/debounce', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-rollback-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let clockMs = Date.parse('2026-12-28T10:00:00.000Z');
    const puts = [];
    let allowHealthy = false;
    const opts = {
      dataRoot,
      apply: true,
      services: ['npm', 'github'],
      now: () => new Date(clockMs).toISOString(),
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => {
        if (endpoint === '/proxies/MAL-DEV-PROXY') return responses['/proxies'].proxies['MAL-DEV-PROXY'];
        return responses[endpoint];
      },
      putJson: async (_pipe, endpoint, body) => {
        puts.push({ endpoint, body });
        responses['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
      },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => allowHealthy
        ? { status: 0, stdout: '{"status":200,"ok":true}' }
        : { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' }
    };

    const attempt1 = await recoverDevelopmentProxy(opts);
    assert.equal(attempt1.ok, false);
    assert.equal(attempt1.code, 'POST_SWITCH_VERIFICATION_FAILED');
    assert.equal(attempt1.mutated, true);
    assert.equal(attempt1.verified, false);
    assert.equal(attempt1.rollback_state, 'ATTEMPTED_OK');
    assert.equal(attempt1.attempt, 1);
    assert.equal(responses['/proxies'].proxies['MAL-DEV-PROXY'].now, 'node-orig');
    assert.deepEqual(puts.map(p => p.body.name), ['node-fast', 'node-orig']);

    clockMs += 10_000;
    const debounced = await recoverDevelopmentProxy(opts);
    assert.equal(debounced.ok, false);
    assert.equal(debounced.code, 'RECOVERY_DEBOUNCED');
    assert.equal(puts.length, 2);

    clockMs += 30_000;
    const attempt2 = await recoverDevelopmentProxy(opts);
    assert.equal(attempt2.ok, false);
    assert.equal(attempt2.code, 'POST_SWITCH_VERIFICATION_FAILED');
    assert.equal(attempt2.attempt, 2);
    assert.equal(attempt2.rollback_state, 'ATTEMPTED_OK');
    assert.deepEqual(puts.slice(2).map(p => p.body.name), ['node-backup', 'node-orig']);

    clockMs += 40_000;
    const exhausted = await recoverDevelopmentProxy(opts);
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.code, 'RECOVERY_BUDGET_EXHAUSTED');
    assert.equal(exhausted.mutated, false);
    assert.equal(puts.length, 4);
    assert.equal(latestRecoveryStatus(dataRoot, new Date(clockMs).toISOString()).attempts_in_window, 2);

    clockMs += 11 * 60_000;
    allowHealthy = true;
    const recoveredHealthy = await recoverDevelopmentProxy(opts);
    assert.equal(recoveredHealthy.ok, true);
    assert.equal(recoveredHealthy.code, 'DEV_PROXY_HEALTHY');
    assert.equal(latestRecoveryStatus(dataRoot, new Date(clockMs).toISOString()).attempts_in_window, 0);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('CLI heal defaults to read-only, exposes explicit --apply opt-in, and rejects invalid flags', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-cli-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let putCount = 0;
    const sharedDeps = {
      dataRoot,
      healOptions: {
        now: () => '2026-12-28T10:00:00.000Z',
        discoverPipe: () => ({ ok: true, pipePath: pipe }),
        getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
          ? responses['/proxies'].proxies['MAL-DEV-PROXY']
          : responses[endpoint],
        putJson: async (_pipe, _endpoint, body) => {
          putCount++;
          responses['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
        },
        connect: (_host, _port, done) => done(true),
        spawnSync: () => responses['/proxies'].proxies['MAL-DEV-PROXY'].now === 'node-fast'
          ? { status: 0, stdout: '{"status":200,"ok":true}' }
          : { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' }
      }
    };

    const readOnly = await cliMain(['heal'], sharedDeps);
    assert.equal(readOnly.ok, false);
    assert.equal(readOnly.result.code, 'SCOPED_MUTATION_OPT_IN_REQUIRED');
    assert.equal(putCount, 0);

    const applied = await cliMain(['heal', '--services', 'npm,github', '--apply'], sharedDeps);
    assert.equal(applied.ok, true);
    assert.equal(applied.result.code, 'DEV_PROXY_RECOVERED_VERIFIED');
    assert.equal(putCount, 1);

    assert.equal((await cliMain(['heal', '--bogus'], sharedDeps)).code, 'USAGE');
    assert.equal((await cliMain(['probe', '--services', 'invalid'], sharedDeps)).result.code, 'DEV_SERVICE_TARGET_INVALID');
    assert.equal(classifyDevProxyFault({ pipeOk: false }), 'PIPE_UNAVAILABLE');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('access denial never rotates and uncertain scoped writes cannot be retried', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-denial-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let puts = 0;
    let denied = true;
    let healthy = false;
    const opts = {
      dataRoot, apply: true, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
        ? responses['/proxies'].proxies['MAL-DEV-PROXY'] : responses[endpoint],
      putJson: async () => { puts++; throw new Error('synthetic timeout'); },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: JSON.stringify({ status: healthy ? 200 : denied ? 403 : 503, ok: healthy }) })
    };
    const access = await recoverDevelopmentProxy(opts);
    assert.equal(access.code, 'DEV_SERVICE_ACCESS_DENIED_NO_SWITCH');
    assert.equal(puts, 0);
    denied = false;
    const uncertain = await recoverDevelopmentProxy(opts);
    assert.equal(uncertain.mutation_state, 'UNKNOWN');
    assert.equal(uncertain.mutated, null);
    assert.equal(uncertain.no_retry, true);
    const blocked = await recoverDevelopmentProxy(opts);
    assert.equal(blocked.code, 'SCOPED_SWITCH_OUTCOME_UNKNOWN');
    assert.equal(puts, 1);
    healthy = true;
    assert.equal((await recoverDevelopmentProxy(opts)).code, 'SCOPED_SWITCH_OUTCOME_UNKNOWN');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('rechecks exclusive developer scope immediately before switching', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-scope-change-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const normal = selectorResponses();
    const changed = selectorResponses({ extraGroup: {
      name: 'SHARED', type: 'Selector', all: ['MAL-DEV-PROXY'], now: 'MAL-DEV-PROXY'
    } });
    let reads = 0;
    let puts = 0;
    const result = await recoverDevelopmentProxy({
      dataRoot, apply: true, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => {
        if (endpoint === '/proxies') reads++;
        return (reads >= 3 ? changed : normal)[endpoint];
      },
      putJson: async () => { puts++; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: JSON.stringify({ status: 503, ok: false }) })
    });
    assert.equal(result.code, 'DEV_PROXY_SCOPE_CHANGED_NO_SWITCH');
    assert.equal(puts, 0);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('refreshCandidateDelays bounds count and concurrency, uses encoded leaf delay endpoint, and preserves only fresh results', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const staleTime = '2026-12-28T09:00:00.000Z';
  const leafNames = Array.from({ length: 25 }, (_, i) => `leaf ${String(i).padStart(2, '0')}/x`);
  const snapshot = {
    ok: true, mode: 'rule', version: 'v1.19.33', observed_at: '2026-12-28T10:00:00.000Z',
    planning_data: {
      provider_members: [...leafNames, 'DIRECT', 'REJECT', 'GLOBAL', 'GROUP-LEAF', 'unknown-leaf'],
      groups: [
        { name: 'AUTO', type: 'URLTest', members: [...leafNames, 'DIRECT', 'REJECT', 'GLOBAL', 'GROUP-LEAF', 'unknown-leaf'] },
        { name: 'GROUP-LEAF', type: 'Selector', members: [] }
      ],
      provider_leaves: [
        ...leafNames.map(name => ({ name, type: 'AnyTLS', last_delay_ms: 120, last_delay_observed_at: staleTime })),
        { name: 'DIRECT', type: 'Direct', last_delay_ms: 1, last_delay_observed_at: staleTime },
        { name: 'GROUP-LEAF', type: 'Selector', last_delay_ms: 10, last_delay_observed_at: staleTime }
      ],
      listeners: [],
      dev_group_key_mismatch: false,
      dev_group_rule_refs: 0
    }
  };
  assert.equal(planDevListener(snapshot, { port: 17897, occupied_tcp_ports: [] }).code,
    'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE');

  const seenEndpoints = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let clockMs = Date.parse('2026-12-28T10:00:01.000Z');
  const expectedQuery = `url=${encodeURIComponent(CANDIDATE_HEALTH_URL)}&timeout=${CANDIDATE_DELAY_TIMEOUT_MS}`;
  const refreshed = await refreshCandidateDelays(pipe, snapshot, {
    maxCandidates: 999,
    concurrency: 99,
    now: () => new Date(clockMs++).toISOString(),
    getJson: async (_pipe, endpoint, timeoutMs) => {
      seenEndpoints.push({ endpoint, timeoutMs });
      assert.doesNotMatch(endpoint, /^\/group\//);
      assert.equal(endpoint.includes(expectedQuery), true);
      assert.equal(timeoutMs, CANDIDATE_DELAY_TIMEOUT_MS + 1000);
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(resolve => setImmediate(resolve));
      inFlight--;
      if (endpoint.includes(encodeURIComponent('leaf 00/x'))) return { delay: 55 };
      if (endpoint.includes(encodeURIComponent('leaf 01/x'))) return { delay: 0 };
      if (endpoint.includes(encodeURIComponent('leaf 02/x'))) return { delay: CANDIDATE_DELAY_TIMEOUT_MS };
      if (endpoint.includes(encodeURIComponent('leaf 03/x'))) return { message: 'timeout' };
      if (endpoint.includes(encodeURIComponent('leaf 04/x'))) throw Object.assign(new Error('TIMEOUT'), { code: 'PIPE_TIMEOUT' });
      return { delay: 180 };
    }
  });

  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.code, 'CANDIDATE_REFRESH_VERIFIED');
  assert.equal(seenEndpoints.length, MAX_CANDIDATE_REFRESH_COUNT);
  assert.equal(maxInFlight <= MAX_CANDIDATE_REFRESH_CONCURRENCY, true);
  assert.equal(refreshed.summary.eligible_count, 25);
  assert.equal(refreshed.summary.truncated_count, 5);
  assert.equal(refreshed.summary.failed_count, 4);
  assert.equal(refreshed.summary.fresh_count, MAX_CANDIDATE_REFRESH_COUNT - 4);
  assert.equal(refreshed.summary.applies, false);
  assert.equal(refreshed.summary.mutated, false);
  assert.equal(refreshed.summary.installed, false);
  // Original snapshot must remain untouched.
  assert.equal(snapshot.planning_data.provider_leaves[0].last_delay_observed_at, staleTime);
  // Unrefreshed and failed leaves must not preserve stale latency.
  const leafByName = new Map(refreshed.snapshot.planning_data.provider_leaves.map(item => [item.name, item]));
  assert.equal(leafByName.get('leaf 00/x').last_delay_ms, 55);
  assert.equal(leafByName.get('leaf 01/x').last_delay_ms, null);
  assert.equal(leafByName.get('leaf 02/x').last_delay_ms, null);
  assert.equal(leafByName.get('leaf 03/x').last_delay_ms, null);
  assert.equal(leafByName.get('leaf 04/x').last_delay_ms, null);
  assert.equal(leafByName.get('leaf 24/x').last_delay_ms, null);

  const dryRun = planDevListener(refreshed.snapshot, { port: 17897, occupied_tcp_ports: [] });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.code, 'DEV_LOOPBACK_LISTENER_DRY_RUN_ONLY');
  assert.equal(dryRun.applies, false);
  assert.equal(dryRun.scope.candidate_count, MAX_CANDIDATE_REFRESH_COUNT - 4);
  assert.equal(dryRun.scope.measured_delay_min_ms, 55);
});

test('refreshCandidateDelays rejects URL overrides, wrong/shared scopes, ambiguous leaves, and stops on 403/429', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const stale = '2026-12-28T09:00:00.000Z';
  const base = {
    ok: true, mode: 'rule', version: 'v1.19.33', observed_at: '2026-12-28T10:00:00.000Z',
    planning_data: {
      provider_members: ['dev-leaf', 'other-leaf', 'dup-leaf'],
      groups: [
        { name: 'AUTO', type: 'URLTest', members: ['dev-leaf', 'other-leaf', 'dup-leaf'] }
      ],
      provider_leaves: [
        { name: 'dev-leaf', type: 'AnyTLS', last_delay_ms: 90, last_delay_observed_at: stale },
        { name: 'other-leaf', type: 'AnyTLS', last_delay_ms: 90, last_delay_observed_at: stale },
        { name: 'dup-leaf', type: 'AnyTLS', last_delay_ms: 90, last_delay_observed_at: stale },
        { name: 'dup-leaf', type: 'AnyTLS', last_delay_ms: 95, last_delay_observed_at: stale }
      ],
      listeners: [], dev_group_key_mismatch: false, dev_group_rule_refs: 0
    }
  };

  assert.equal((await refreshCandidateDelays(pipe, base, { url: 'https://evil.example/' })).code,
    'CANDIDATE_REFRESH_URL_OVERRIDE_FORBIDDEN');
  assert.equal((await refreshCandidateDelays('\\\\.\\pipe\\other', base)).code,
    'MIHOMO_PRODUCTION_PIPE_ID_INVALID');

  const sharedRef = structuredClone(base);
  sharedRef.planning_data.dev_group_rule_refs = 1;
  assert.equal((await refreshCandidateDelays(pipe, sharedRef)).code, 'DEV_GROUP_SHARED_REFERENCE');

  const keyMismatch = structuredClone(base);
  keyMismatch.planning_data.dev_group_key_mismatch = true;
  assert.equal((await refreshCandidateDelays(pipe, keyMismatch)).code, 'DEV_GROUP_AMBIGUOUS');

  // Installed MAL-DEV-PROXY restricts refresh strictly to its own members.
  const withDevGroup = structuredClone(base);
  withDevGroup.planning_data.groups.push({ key: 'MAL-DEV-PROXY', name: 'MAL-DEV-PROXY', type: 'Selector', members: ['dev-leaf'] });
  const devEndpoints = [];
  const devRes = await refreshCandidateDelays(pipe, withDevGroup, {
    now: () => '2026-12-28T10:00:05.000Z',
    getJson: async (_pipe, endpoint) => { devEndpoints.push(endpoint); return { delay: 40 }; }
  });
  assert.equal(devRes.ok, true);
  assert.equal(devRes.summary.source, 'dev_group');
  assert.equal(devEndpoints.length, 1);
  assert.match(devEndpoints[0], /^\/proxies\/dev-leaf\/delay\?/);

  // Access denial / rate limit stops further probing and returns non-ok.
  let rateLimitCalls = 0;
  const denied = await refreshCandidateDelays(pipe, base, {
    concurrency: 1,
    now: () => '2026-12-28T10:00:05.000Z',
    getJson: async () => {
      rateLimitCalls++;
      throw Object.assign(new Error('HTTP_STATUS'), { code: 'HTTP_429' });
    }
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'CANDIDATE_REFRESH_ACCESS_DENIED_OR_RATE_LIMITED');
  assert.equal(denied.summary.stopped_reason, 'HTTP_ACCESS_DENIED_OR_RATE_LIMITED');
  assert.equal(denied.summary.error_code, 'HTTP_429');
  assert.equal(rateLimitCalls, 1);
});

test('CLI refresh-candidates runs read-only, feeds dry-run staging without writing, and rejects --apply', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-refresh-cand-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const stale = '2026-12-28T09:00:00.000Z';
    const responses = {
      '/version': { version: 'v1.19.33' },
      '/configs': { mode: 'rule', listeners: [] },
      '/proxies': { proxies: {
        'private-leaf': { name: 'private-leaf', type: 'AnyTLS', history: [{ delay: 50, time: stale }] },
        'AUTO': { name: 'AUTO', type: 'URLTest', all: ['private-leaf'] }
      } },
      '/rules': { rules: [] },
      '/providers/proxies': { providers: { p: { type: 'Proxy', proxies: [{ name: 'private-leaf' }] } } },
      '/providers/rules': { providers: {} }
    };
    const requested = [];
    const deps = {
      dataRoot,
      portFree: true,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      inspectOptions: {
        now: () => '2026-12-28T10:00:00.000Z',
        getJson: async (_pipe, endpoint) => responses[endpoint]
      },
      refreshOptions: {
        now: () => '2026-12-28T10:00:05.000Z',
        getJson: async (_pipe, endpoint) => { requested.push(endpoint); return { delay: 65 }; }
      }
    };

    assert.equal((await cliMain(['refresh-candidates', '--apply'], deps)).code, 'USAGE');
    assert.equal((await cliMain(['refresh-candidates', '--group-type', 'urltest'], deps)).code,
      'DEV_GROUP_TYPE_UNSUPPORTED');

    const res = await cliMain(['refresh-candidates', '--group-type', 'selector'], deps);
    assert.equal(res.ok, true);
    assert.equal(res.code, 'DEV_LOOPBACK_LISTENER_DRY_RUN_ONLY');
    assert.equal(res.read_only, true);
    assert.equal(res.applies, false);
    assert.equal(res.installed, false);
    assert.equal(res.dry_run.ok, true);
    assert.equal(res.dry_run.scope.group_type, 'selector');
    assert.equal(res.dry_run.scope.candidate_count, 1);
    assert.equal(res.dry_run.scope.measured_delay_min_ms, 65);
    assert.equal(requested.length, 1);
    assert.match(requested[0], /^\/proxies\/private-leaf\/delay\?/);
    assert.equal(JSON.stringify(res).includes('private-leaf'), false);
    assert.equal(fs.existsSync(path.join(dataRoot, 'dev-proxy', 'verge-dev-listener.stage.json')), false);
    let stagedSnapshot;
    const staged = await cliMain(['refresh-stage', '--group-type', 'selector', '--refresh-candidates'], {
      ...deps,
      scope: { refreshVergeScriptStage(snapshot, input, root) {
        stagedSnapshot = snapshot;
        assert.equal(input.group_type, 'selector');
        assert.equal(root, dataRoot);
        return { ok: true, code: 'DEV_SCRIPT_STAGE_REFRESHED_NOT_INSTALLED', manifest: { installed: false } };
      } }
    });
    assert.equal(staged.ok, true);
    assert.equal(staged.installed, false);
    assert.equal(staged.refresh.fresh_count, 1);
    assert.equal(stagedSnapshot.planning_data.provider_leaves[0].last_delay_ms, 65);
    assert.equal((await cliMain(['stage', '--refresh-candidates'], deps)).code, 'USAGE');
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('built-in GLOBAL Selector is non-routing only in strict rule mode with no GLOBAL rules or mismatches', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const makeLiveLike = ({ mode = 'rule', globalType = 'Selector', globalKey = 'GLOBAL', globalName = 'GLOBAL',
    rules = [], extraGroup = null, omitGlobalRuleRefs = false } = {}) => {
    const res = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig', rules, extraGroup });
    res['/configs'] = { mode, listeners: res['/configs'].listeners };
    res['/proxies'].proxies[globalKey] = {
      name: globalName, type: globalType, all: ['DIRECT', 'MAL-DEV-PROXY', 'node-orig'], now: 'DIRECT'
    };
    return res;
  };
  const makeDataRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-global-'));

  // Positive: mode rule, built-in GLOBAL Selector contains MAL-DEV-PROXY, no rules target GLOBAL or MAL-DEV-PROXY.
  const dr1 = makeDataRoot();
  try {
    const okRes = makeLiveLike();
    const dryRun = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => okRes[endpoint],
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"status":200,"ok":true}' })
    });
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.code, 'DEV_PROXY_HEALTHY');

    // Negative: mode global.
    const globalMode = makeLiveLike({ mode: 'global' });
    const gRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => globalMode[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(gRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // A nested reference can also route traffic through GLOBAL in rule mode.
    const nested = makeLiveLike();
    nested['/proxies'].proxies['Other'] = {
      name: 'Other', type: 'Selector', all: ['GLOBAL'], now: 'GLOBAL'
    };
    const nestedResult = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => nested[endpoint], connect: (_host, _port, done) => done(true)
    });
    assert.equal(nestedResult.code, 'DEV_GROUP_SHARED_REFERENCE');
    // Negative: rule references GLOBAL.
    const ruleGlobal = makeLiveLike({ rules: [{ type: 'MATCH', proxy: 'GLOBAL' }] });
    const rgRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => ruleGlobal[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(rgRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // Negative: rule references MAL-DEV-PROXY.
    const ruleDev = makeLiveLike({ rules: [{ type: 'DOMAIN', payload: 'x.test', proxy: 'MAL-DEV-PROXY' }] });
    const rdRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => ruleDev[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(rdRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // Negative: another group references MAL-DEV-PROXY even when GLOBAL also does.
    const otherRef = makeLiveLike({
      extraGroup: { name: 'OTHER-GROUP', type: 'Selector', all: ['MAL-DEV-PROXY'], now: 'MAL-DEV-PROXY' }
    });
    const orRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => otherRef[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(orRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // Negative: GLOBAL is non-Selector type.
    const wrongType = makeLiveLike({ globalType: 'Fallback' });
    const wtRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => wrongType[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(wtRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // Negative: GLOBAL key/name mismatch.
    const mismatch = makeLiveLike({ globalKey: 'FAKE-GLOBAL', globalName: 'GLOBAL' });
    const mmRes = await recoverDevelopmentProxy({
      dataRoot: dr1, apply: false, now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => mismatch[endpoint],
      connect: (_host, _port, done) => done(true)
    });
    assert.equal(mmRes.code, 'DEV_GROUP_SHARED_REFERENCE');

    // Negative: missing global_rule_refs evidence in refreshCandidateDelays path.
    const missingRefs = {
      ok: true, mode: 'rule', version: 'v1.19.33', observed_at: '2026-12-28T10:00:00.000Z',
      planning_data: {
        provider_members: ['node-orig'],
        groups: [
          { key: 'MAL-DEV-PROXY', name: 'MAL-DEV-PROXY', type: 'Selector', members: ['node-orig'] },
          { key: 'GLOBAL', name: 'GLOBAL', type: 'Selector', members: ['MAL-DEV-PROXY'] }
        ],
        provider_leaves: [{ name: 'node-orig', type: 'AnyTLS', last_delay_ms: 50, last_delay_observed_at: '2026-12-28T09:59:30.000Z' }],
        listeners: [], dev_group_key_mismatch: false, global_key_mismatch: false, dev_group_rule_refs: 0
      }
    };
    assert.equal((await refreshCandidateDelays(pipe, missingRefs)).code, 'DEV_GROUP_SHARED_REFERENCE');
  } finally { fs.rmSync(dr1, { recursive: true, force: true }); }
});

test('verifyOwnConnectionProof validates exact ephemeral identity, inbound, port, target host, and chain', () => {
  const identity = { sourceIP: '127.0.0.1', sourcePort: 54321, statusCode: 200 };
  const validConn = {
    metadata: {
      sourceIP: '127.0.0.1',
      sourcePort: '54321',
      inboundName: 'mal-dev-loopback',
      inboundPort: '17897',
      host: 'www.gstatic.com'
    },
    chains: ['node-fast', 'MAL-DEV-PROXY']
  };
  const ok = verifyOwnConnectionProof({ connections: [validConn] }, identity);
  assert.equal(ok.ok, true);
  assert.equal(ok.state, 'VERIFIED');
  assert.equal(ok.inbound_name, 'mal-dev-loopback');
  assert.equal(ok.inbound_port, 17897);

  assert.equal(verifyOwnConnectionProof({ connections: [] }, identity).reason, 'CONNECTION_PROOF_NOT_FOUND');
  assert.equal(verifyOwnConnectionProof({ connections: [validConn, validConn] }, identity).reason, 'CONNECTION_PROOF_AMBIGUOUS');
  assert.equal(verifyOwnConnectionProof({}, identity).reason, 'CONNECTION_PROOF_SHAPE_UNKNOWN');
  assert.equal(verifyOwnConnectionProof({ connections: [validConn] }, { ...identity, sourceIP: '10.0.0.1' }).reason,
    'CONNECTION_PROOF_SOURCE_INVALID');

  const wrongInbound = structuredClone(validConn);
  wrongInbound.metadata.inboundName = 'default-mixed';
  assert.equal(verifyOwnConnectionProof({ connections: [wrongInbound] }, identity).reason,
    'CONNECTION_PROOF_INBOUND_MISMATCH');

  const wrongPort = structuredClone(validConn);
  wrongPort.metadata.inboundPort = '7897';
  assert.equal(verifyOwnConnectionProof({ connections: [wrongPort] }, identity).reason,
    'CONNECTION_PROOF_PORT_MISMATCH');

  const wrongChain = structuredClone(validConn);
  wrongChain.chains = ['node-fast', 'OTHER-GROUP'];
  assert.equal(verifyOwnConnectionProof({ connections: [wrongChain] }, identity).reason,
    'CONNECTION_PROOF_CHAIN_MISMATCH');

  const wrongHost = structuredClone(validConn);
  wrongHost.metadata.host = 'evil.example';
  assert.equal(verifyOwnConnectionProof({ connections: [wrongHost] }, identity).reason,
    'CONNECTION_PROOF_TARGET_MISMATCH');
});

test('omitted /configs listeners use fail-closed effective config + own-connection proof and never infer from open port', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const omittedResponses = () => {
    const res = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    delete res['/configs'].listeners;
    res['/proxies'].proxies['GLOBAL'] = {
      name: 'GLOBAL', type: 'Selector', all: ['DIRECT', 'MAL-DEV-PROXY', 'node-orig'], now: 'DIRECT'
    };
    return res;
  };
  const validProof = async () => ({
    ok: true,
    identity: { sourceIP: '127.0.0.1', sourcePort: 51234, statusCode: 200 },
    connectionsPayload: {
      connections: [{
        metadata: {
          sourceIP: '127.0.0.1', sourcePort: '51234', inboundName: 'mal-dev-loopback',
          inboundPort: 17897, host: 'www.gstatic.com'
        },
        chains: ['node-orig', 'MAL-DEV-PROXY']
      }]
    }
  });
  const validEffective = [{ name: 'mal-dev-loopback', type: 'mixed', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }];

  // Explicitly empty /configs.listeners MUST stay NOT_CONFIGURED and must not use connection proof.
  const emptySnapshot = { planning_data: { listeners: [], listeners_source: 'configs_api' } };
  let proofCalled = false;
  const fromEmpty = await resolveListenerEvidence(pipe, emptySnapshot, {
    proveListenerConnection: async () => { proofCalled = true; return validProof(); }
  });
  assert.equal(fromEmpty.state, 'NOT_CONFIGURED');
  assert.equal(proofCalled, false);
  assert.equal(developmentListenerInfo(emptySnapshot).state, 'NOT_CONFIGURED');

  // Target URL override in proof is rejected.
  assert.equal((await proveLoopbackListenerViaConnection(pipe, { targetUrl: 'https://evil.example/' })).reason,
    'CONNECTION_PROOF_TARGET_OVERRIDE_FORBIDDEN');

  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-omitted-'));
  try {
    const res = omittedResponses();
    let putCount = 0;

    // Open port + failed proof -> UNKNOWN; probe refused; mutation refused.
    const failedProofStatus = await readMihomoPanelStatus({
      dataRoot,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      connect: (_host, _port, done) => done('LISTENING'),
      proveListenerConnection: async () => ({ ok: false, reason: 'CONNECTION_PROOF_NOT_FOUND' }),
      now: () => '2026-12-28T10:00:00.000Z'
    });
    assert.equal(failedProofStatus.development_listener.config_state, 'UNKNOWN');
    assert.equal(failedProofStatus.development_listener.connection_proof, 'FAILED');
    assert.equal(failedProofStatus.development_listener.config_reason, 'CONNECTION_PROOF_NOT_FOUND');

    const refusedProbe = await probeDevelopmentEgress({
      dataRoot,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: async () => ({ ok: false, reason: 'CONNECTION_PROOF_NOT_FOUND' }),
      now: () => '2026-12-28T10:00:00.000Z',
      spawnSync: () => { throw new Error('probe must not execute'); }
    });
    assert.equal(refusedProbe.event.state, 'NOT_PROBED');
    assert.equal(refusedProbe.event.reason, 'DEV_LISTENER_CONFIG_UNKNOWN');

    // Own-connection proof WITHOUT effectiveListenerConfig: read-only probe allowed, mutation REFUSED as UNKNOWN.
    const connOnlyStatus = await readMihomoPanelStatus({
      dataRoot,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      connect: (_host, _port, done) => done('LISTENING'),
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z'
    });
    assert.equal(connOnlyStatus.development_listener.config_state, 'UNKNOWN');
    assert.equal(connOnlyStatus.development_listener.evidence_source, 'own_connection_proof');
    assert.equal(connOnlyStatus.development_listener.connection_proof, 'VERIFIED');
    assert.equal(connOnlyStatus.development_listener.other_listener_refs_verified, false);
    assert.equal(connOnlyStatus.development_listener.config_reason, 'LISTENER_OTHER_REFS_UNVERIFIED');

    const allowedProbe = await probeDevelopmentEgress({
      dataRoot, services: ['npm'], forceFresh: true,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z',
      spawnSync: () => ({ status: 0, stdout: '{"status":200,"ok":true}' })
    });
    assert.equal(allowedProbe.event.state, 'REACHABLE');

    const refusedApply = await recoverDevelopmentProxy({
      dataRoot, apply: true, services: ['npm', 'github'],
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      putJson: async () => { putCount++; },
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z',
      spawnSync: () => ({ status: 0, stdout: '{"error_code":"ETIMEDOUT"}' })
    });
    assert.equal(refusedApply.ok, false);
    assert.equal(refusedApply.code, 'DEV_LISTENER_CONFIG_UNKNOWN');
    assert.equal(refusedApply.listener_reason, 'LISTENER_OTHER_REFS_UNVERIFIED');
    assert.equal(refusedApply.mutated, false);
    assert.equal(putCount, 0);

    // Effective config with shared listener or unsafe bind/type refuses mutation.
    const sharedEffective = [
      ...validEffective,
      { name: 'other', type: 'mixed', listen: '127.0.0.1', port: 7897, proxy: 'MAL-DEV-PROXY' }
    ];
    const refusedShared = await recoverDevelopmentProxy({
      dataRoot, apply: true, services: ['npm'],
      effectiveListenerConfig: sharedEffective,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      putJson: async () => { putCount++; },
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z'
    });
    assert.equal(refusedShared.code, 'DEV_LISTENER_CONFIG_SHARED_REFERENCE');
    assert.equal(putCount, 0);

    const unsafeEffective = [{ name: 'mal-dev-loopback', type: 'socks', listen: '0.0.0.0', port: 17897, proxy: 'MAL-DEV-PROXY' }];
    const refusedUnsafe = await recoverDevelopmentProxy({
      dataRoot, apply: true, services: ['npm'],
      effectiveListenerConfig: unsafeEffective,
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => res[endpoint],
      putJson: async () => { putCount++; },
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z'
    });
    assert.equal(refusedUnsafe.code, 'DEV_LISTENER_CONFIG_UNSAFE_CONFIGURATION');
    assert.equal(putCount, 0);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('simulated live-shaped omitted-listener recovery switches MAL-DEV-PROXY, verifies health, and rolls back on failure', async () => {
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const effectiveListenerConfig = [
    { name: 'mal-dev-loopback', type: 'mixed', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }
  ];
  const makeEnv = () => {
    const res = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    delete res['/configs'].listeners;
    res['/proxies'].proxies['GLOBAL'] = {
      name: 'GLOBAL', type: 'Selector', all: ['DIRECT', 'MAL-DEV-PROXY', 'node-orig', 'node-fast'], now: 'DIRECT'
    };
    return res;
  };
  const validProof = async () => ({
    ok: true,
    identity: { sourceIP: '127.0.0.1', sourcePort: 52345, statusCode: 200 },
    connectionsPayload: {
      connections: [{
        metadata: {
          sourceIP: '127.0.0.1', sourcePort: '52345', inboundName: 'mal-dev-loopback',
          inboundPort: '17897', host: 'www.gstatic.com'
        },
        chains: ['node-orig', 'MAL-DEV-PROXY']
      }]
    }
  });

  // 1) Failed business probe -> scoped switch -> verified healthy recovery.
  const drRecover = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-live-recover-'));
  try {
    const res = makeEnv();
    const puts = [];
    const recovered = await recoverDevelopmentProxy({
      dataRoot: drRecover, apply: true, services: ['npm', 'github'],
      effectiveListenerConfig,
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
        ? res['/proxies'].proxies['MAL-DEV-PROXY'] : res[endpoint],
      putJson: async (_pipe, endpoint, body) => {
        assert.notEqual(endpoint, '/proxies/GLOBAL');
        puts.push({ endpoint, body });
        res['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
      },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => res['/proxies'].proxies['MAL-DEV-PROXY'].now === 'node-fast'
        ? { status: 0, stdout: '{"status":200,"ok":true}' }
        : { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' }
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.code, 'DEV_PROXY_RECOVERED_VERIFIED');
    assert.equal(recovered.verified, true);
    assert.deepEqual(puts, [{ endpoint: '/proxies/MAL-DEV-PROXY', body: { name: 'node-fast' } }]);
    assert.equal(res['/proxies'].proxies['GLOBAL'].now, 'DIRECT');
  } finally { fs.rmSync(drRecover, { recursive: true, force: true }); }

  // 2) Failed business probe -> scoped switch -> failed post-switch probe -> rollback to prior member.
  const drRollback = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-live-rollback-'));
  try {
    const res = makeEnv();
    const puts = [];
    const rolledBack = await recoverDevelopmentProxy({
      dataRoot: drRollback, apply: true, services: ['npm', 'github'],
      effectiveListenerConfig,
      proveListenerConnection: validProof,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
        ? res['/proxies'].proxies['MAL-DEV-PROXY'] : res[endpoint],
      putJson: async (_pipe, endpoint, body) => {
        assert.notEqual(endpoint, '/proxies/GLOBAL');
        puts.push({ endpoint, body });
        res['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
      },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"error_code":"ETIMEDOUT"}' })
    });
    assert.equal(rolledBack.ok, false);
    assert.equal(rolledBack.code, 'POST_SWITCH_VERIFICATION_FAILED');
    assert.equal(rolledBack.rollback_state, 'ATTEMPTED_OK');
    assert.deepEqual(puts.map(p => p.body.name), ['node-fast', 'node-orig']);
    assert.equal(res['/proxies'].proxies['MAL-DEV-PROXY'].now, 'node-orig');
    assert.equal(res['/proxies'].proxies['GLOBAL'].now, 'DIRECT');
  } finally { fs.rmSync(drRollback, { recursive: true, force: true }); }
});

test('effective Verge listener extraction accepts only a unique simple listener section', () => {
  const { parseEffectiveVergeListeners } = require('../../src/dev-env/mihomo-dev-scope.js');
  const config = 'mode: rule\nlisteners:\n- name: mal-dev-loopback\n  type: mixed\n  listen: 127.0.0.1\n  port: 17897\n  udp: true\n  proxy: MAL-DEV-PROXY\nrules:\n- MATCH,DIRECT\n';
  assert.deepEqual(parseEffectiveVergeListeners(config), [{
    name: 'mal-dev-loopback', type: 'mixed', listen: '127.0.0.1', port: 17897,
    udp: 'true', proxy: 'MAL-DEV-PROXY'
  }]);
  assert.equal(parseEffectiveVergeListeners(config + 'listeners: []\n'), null);
  assert.equal(parseEffectiveVergeListeners(config.replace('  proxy: MAL-DEV-PROXY', '  proxy: *alias')), null);
  assert.equal(parseEffectiveVergeListeners(config.replace('  udp: true', '  proxy: DIRECT')), null);
  assert.equal(parseEffectiveVergeListeners(config.replace('listeners:', '<<: *defaults\nlisteners:')), null);
});

test('CLI run triggers automatic bounded recovery for healthy and recoverable transport faults while preserving exit code', async () => {
  const { EventEmitter } = require('node:events');
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  const makeFakeSpawn = (exitCode = 0, capturedEnv = []) => () => {
    const child = new EventEmitter();
    child.kill = () => {};
    capturedEnv.push(exitCode);
    setImmediate(() => child.emit('close', exitCode, null));
    return child;
  };

  // 1) Healthy preflight: no switch, child runs and exit code 0 is preserved.
  const drHealthy = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-healthy-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    const puts = [];
    const envSeen = [];
    const res = await cliMain(['run', '--', 'node', '-v'], {
      dataRoot: drHealthy,
      runOptions: {
        now: () => '2026-12-28T10:00:00.000Z',
        discoverPipe: () => ({ ok: true, pipePath: pipe }),
        getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
          ? responses['/proxies'].proxies['MAL-DEV-PROXY'] : responses[endpoint],
        putJson: async (_pipe, endpoint, body) => { puts.push({ endpoint, body }); },
        connect: (_host, _port, done) => done(true),
        probeSpawnSync: () => ({ status: 0, stdout: '{"status":200,"ok":true}' }),
        spawn: (_cmd, _args, opts) => {
          envSeen.push(opts.env);
          const child = new EventEmitter();
          child.kill = () => {};
          setImmediate(() => child.emit('close', 0, null));
          return child;
        },
        monitorIntervalMs: 5000
      }
    });
    assert.equal(res.ok, true);
    assert.equal(res.code, 'DEV_CHILD_EXITED');
    assert.equal(res.exit_code, 0);
    assert.equal(res.recovery.last_state, 'HEALTHY');
    assert.equal(res.recovery.last_code, 'DEV_PROXY_HEALTHY');
    assert.equal(res.recovery.mutated, false);
    assert.equal(res.recovery.monitor_active, false);
    assert.equal(res.recovery.stopped_reason, 'CHILD_EXITED');
    assert.equal(puts.length, 0);
    assert.equal(envSeen[0].HTTPS_PROXY, 'http://127.0.0.1:17897');
    assert.equal(envSeen[0].NODE_USE_ENV_PROXY, '1');
  } finally { fs.rmSync(drHealthy, { recursive: true, force: true }); }

  // 2) Recoverable transport fault: switches ONLY MAL-DEV-PROXY, verifies health, preserves non-zero child exit code.
  const drRecover = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-recover-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    const puts = [];
    const res = await cliMain(['run', '--', 'npm', 'test'], {
      dataRoot: drRecover,
      runOptions: {
        now: () => '2026-12-28T10:00:00.000Z',
        discoverPipe: () => ({ ok: true, pipePath: pipe }),
        getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
          ? responses['/proxies'].proxies['MAL-DEV-PROXY'] : responses[endpoint],
        putJson: async (_pipe, endpoint, body) => {
          puts.push({ endpoint, body });
          responses['/proxies'].proxies['MAL-DEV-PROXY'].now = body.name;
        },
        connect: (_host, _port, done) => done(true),
        probeSpawnSync: () => responses['/proxies'].proxies['MAL-DEV-PROXY'].now === 'node-fast'
          ? { status: 0, stdout: '{"status":200,"ok":true}' }
          : { status: 0, stdout: '{"error_code":"ETIMEDOUT"}' },
        spawn: makeFakeSpawn(7),
        monitorIntervalMs: 5000
      }
    });
    assert.equal(res.ok, true);
    assert.equal(res.code, 'DEV_CHILD_EXITED');
    assert.equal(res.exit_code, 7);
    assert.equal(res.recovery.last_state, 'RECOVERED');
    assert.equal(res.recovery.last_code, 'DEV_PROXY_RECOVERED_VERIFIED');
    assert.equal(res.recovery.recovered_count, 1);
    assert.equal(res.recovery.mutated, true);
    assert.deepEqual(puts, [{ endpoint: '/proxies/MAL-DEV-PROXY', body: { name: 'node-fast' } }]);
    assert.equal(responses['/proxies'].proxies['PRIVATE-DEFAULT'].now, 'node-orig');
    assert.equal(responses['/proxies'].proxies['STEAM-GAME'].now, 'node-backup');
  } finally { fs.rmSync(drRecover, { recursive: true, force: true }); }
});

test('runDevelopmentCommand prevents overlapping monitor checks and stops monitoring on exit', async () => {
  const { EventEmitter } = require('node:events');
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-monitor-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let callCount = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let childRef;
    let releaseSlowCheck;

    const runPromise = runDevelopmentCommand('node', ['long-task.js'], {
      dataRoot,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      connect: (_host, _port, done) => done(true),
      monitorIntervalMs: 15,
      recoverProxy: async () => {
        callCount++;
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        try {
          if (callCount === 1) return { ok: true, state: 'HEALTHY', code: 'DEV_PROXY_HEALTHY', mutated: false };
          await new Promise(resolve => { releaseSlowCheck = resolve; });
          return { ok: true, state: 'RECOVERED', code: 'DEV_PROXY_RECOVERED_VERIFIED', mutated: true };
        } finally {
          inFlight--;
        }
      },
      spawn: () => {
        childRef = new EventEmitter();
        childRef.kill = () => {};
        return childRef;
      }
    });

    // Wait long enough for several 15ms intervals while the 2nd check is blocked.
    await new Promise(resolve => setTimeout(resolve, 90));
    assert.equal(callCount, 2);
    assert.equal(maxInFlight, 1);

    // Release slow check and close child; confirm no further checks fire after exit.
    releaseSlowCheck();
    childRef.emit('close', 0, null);
    const result = await runPromise;
    assert.equal(result.ok, true);
    assert.equal(result.recovery.monitor_active, false);
    assert.equal(result.recovery.stopped_reason, 'CHILD_EXITED');
    const checksAtExit = callCount;
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(callCount, checksAtExit);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('runDevelopmentCommand stops on unknown write or unsafe scope and does not switch on access denial', async () => {
  const { EventEmitter } = require('node:events');
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;

  // 1) Unknown write blocks launch and never retries.
  const drUnknown = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-unknown-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let puts = 0;
    let spawns = 0;
    const opts = {
      dataRoot: drUnknown,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
        ? responses['/proxies'].proxies['MAL-DEV-PROXY'] : responses[endpoint],
      putJson: async () => { puts++; throw new Error('synthetic timeout'); },
      connect: (_host, _port, done) => done(true),
      probeSpawnSync: () => ({ status: 0, stdout: '{"error_code":"ETIMEDOUT"}' }),
      spawn: () => { spawns++; const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.emit('close', 0, null)); return c; },
      monitorIntervalMs: 5000
    };
    const first = await runDevelopmentCommand('git', ['status'], opts);
    assert.equal(first.ok, false);
    assert.equal(first.code, 'SCOPED_SWITCH_OUTCOME_UNKNOWN');
    assert.equal(first.mutation_state, 'UNKNOWN');
    assert.equal(first.no_retry, true);
    assert.equal(spawns, 0);
    assert.equal(puts, 1);

    const second = await runDevelopmentCommand('git', ['status'], opts);
    assert.equal(second.ok, false);
    assert.equal(second.code, 'SCOPED_SWITCH_OUTCOME_UNKNOWN');
    assert.equal(spawns, 0);
    assert.equal(puts, 1);
  } finally { fs.rmSync(drUnknown, { recursive: true, force: true }); }

  // 2) Access denial never rotates and disables monitoring while letting the command run.
  const drDenied = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-denied-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let puts = 0;
    let spawns = 0;
    const res = await runDevelopmentCommand('git', ['status'], {
      dataRoot: drDenied,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      putJson: async () => { puts++; },
      connect: (_host, _port, done) => done(true),
      probeSpawnSync: () => ({ status: 0, stdout: '{"status":403,"ok":false}' }),
      spawn: () => { spawns++; const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.emit('close', 0, null)); return c; },
      monitorIntervalMs: 15
    });
    assert.equal(res.ok, true);
    assert.equal(res.exit_code, 0);
    assert.equal(spawns, 1);
    assert.equal(puts, 0);
    assert.equal(res.recovery.last_code, 'DEV_SERVICE_ACCESS_DENIED_NO_SWITCH');
    assert.equal(res.recovery.stopped_reason, 'DEV_SERVICE_ACCESS_DENIED_NO_SWITCH');
    assert.equal(res.recovery.monitor_active, false);
  } finally { fs.rmSync(drDenied, { recursive: true, force: true }); }

  // 3) Omitted /configs.listeners without effective config refuses launch (unsafe / unproven scope).
  const drUnsafe = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-unsafe-'));
  try {
    const omitted = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    delete omitted['/configs'].listeners;
    let spawns = 0;
    const res = await runDevelopmentCommand('git', ['status'], {
      dataRoot: drUnsafe,
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => omitted[endpoint],
      connect: (_host, _port, done) => done(true),
      proveListenerConnection: async () => ({
        ok: true,
        identity: { sourceIP: '127.0.0.1', sourcePort: 51234, statusCode: 200 },
        connectionsPayload: {
          connections: [{
            metadata: {
              sourceIP: '127.0.0.1', sourcePort: '51234', inboundName: 'mal-dev-loopback',
              inboundPort: 17897, host: 'www.gstatic.com'
            },
            chains: ['node-orig', 'MAL-DEV-PROXY']
          }]
        }
      }),
      spawn: () => { spawns++; const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.emit('close', 0, null)); return c; }
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DEV_LISTENER_CONFIG_UNKNOWN');
    assert.equal(spawns, 0);
  } finally { fs.rmSync(drUnsafe, { recursive: true, force: true }); }
});

test('a command ending during a monitor check waits for its outcome and cancels new switching', async () => {
  const { EventEmitter } = require('node:events');
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-run-close-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let child, release, cancelled, calls = 0, finished = false;
    const run = runDevelopmentCommand('git', ['status'], {
      dataRoot,
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      connect: (_host, _port, done) => done(true),
      monitorIntervalMs: 10,
      recoverProxy: async options => {
        if (++calls === 1) return { ok: true, state: 'HEALTHY', code: 'DEV_PROXY_HEALTHY' };
        await new Promise(resolve => { release = resolve; });
        cancelled = options.isCancelled();
        return { ok: false, state: 'CANCELLED', code: 'DEV_COMMAND_ENDED_NO_SWITCH', mutated: false };
      },
      spawn: () => (child = new EventEmitter())
    }).then(result => { finished = true; return result; });
    for (let i = 0; i < 100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(release);
    child.emit('close', 0, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    release();
    const result = await run;
    assert.equal(cancelled, true);
    assert.equal(result.recovery.last_code, 'DEV_COMMAND_ENDED_NO_SWITCH');
    assert.equal(result.recovery.monitor_active, false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('a cancelled recovery cannot issue a selector write', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-cancel-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    let writes = 0;
    const result = await recoverDevelopmentProxy({
      dataRoot, apply: true, services: ['npm'],
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => endpoint === '/proxies/MAL-DEV-PROXY'
        ? responses['/proxies'].proxies['MAL-DEV-PROXY'] : responses[endpoint],
      putJson: async () => { writes++; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"error_code":"ETIMEDOUT"}' }),
      isCancelled: () => true
    });
    assert.equal(result.code, 'DEV_COMMAND_ENDED_NO_SWITCH');
    assert.equal(writes, 0);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('monitor retries only bounded read-only connection proof failures', async () => {
  const { EventEmitter } = require('node:events');
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-proof-retry-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector' });
    let child, calls = 0;
    const run = runDevelopmentCommand('git', ['status'], {
      dataRoot,
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      connect: (_host, _port, done) => done(true),
      monitorIntervalMs: 10,
      recoverProxy: async () => ++calls === 1
        ? { ok: true, state: 'HEALTHY', code: 'DEV_PROXY_HEALTHY' }
        : { ok: false, state: 'BLOCKED', code: 'DEV_LISTENER_CONFIG_UNKNOWN',
          listener_reason: 'CONNECTION_PROOF_NOT_FOUND', mutated: false },
      spawn: () => (child = new EventEmitter())
    });
    for (let i = 0; i < 100 && calls < 4; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 4);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(calls, 4);
    child.emit('close', 0, null);
    const result = await run;
    assert.equal(result.recovery.stopped_reason, 'DEV_LISTENER_CONFIG_UNKNOWN');
    assert.equal(result.recovery.mutated, false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('automatic recovery does not rotate for service errors without transport evidence', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-service-error-'));
  try {
    const responses = selectorResponses({ groupType: 'Selector' });
    let writes = 0;
    const result = await recoverDevelopmentProxy({
      dataRoot, apply: true, transportOnly: true, services: ['npm'],
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef` }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      putJson: async () => { writes++; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => ({ status: 0, stdout: '{"status":503,"ok":false}' })
    });
    assert.equal(result.code, 'DEV_SERVICE_FAILURE_NOT_TRANSPORT_NO_SWITCH');
    assert.equal(writes, 0);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test('apply recovery stops on persisted UNKNOWN mutation before issuing any egress probe and package scripts expose bounded CLI', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mal-dev-unknown-precheck-'));
  try {
    const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
    const responses = selectorResponses({ groupType: 'Selector', nowMember: 'node-orig' });
    const recoveryDir = path.join(dataRoot, 'health');
    fs.mkdirSync(recoveryDir, { recursive: true });
    fs.writeFileSync(path.join(recoveryDir, 'dev-proxy-recovery.json'), JSON.stringify({
      schema_version: 1,
      events: [{
        schema_version: 1,
        event_type: 'dev_proxy_recovery',
        state: 'BLOCKED',
        code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN',
        mode: 'SELECTOR_RECOVERY',
        fault_attribution: 'SERVICE_UNREACHABLE:TIMEOUT',
        observed_at: '2026-12-28T09:59:00.000Z',
        mutated: null,
        mutation_state: 'UNKNOWN',
        no_retry: true,
        verified: false,
        attempt: 1,
        max_attempts: 2
      }]
    }) + '\n', 'utf8');

    let probes = 0;
    let puts = 0;
    const blocked = await recoverDevelopmentProxy({
      dataRoot,
      apply: true,
      services: ['npm'],
      now: () => '2026-12-28T10:00:00.000Z',
      discoverPipe: () => ({ ok: true, pipePath: pipe }),
      getJson: async (_pipe, endpoint) => responses[endpoint],
      putJson: async () => { puts++; },
      connect: (_host, _port, done) => done(true),
      spawnSync: () => { probes++; return { status: 0, stdout: '{"status":200,"ok":true}' }; }
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SCOPED_SWITCH_OUTCOME_UNKNOWN');
    assert.equal(blocked.mutation_state, 'UNKNOWN');
    assert.equal(blocked.no_retry, true);
    assert.equal(probes, 0);
    assert.equal(puts, 0);

    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['dev-proxy:status'], 'node src/dev-env/mihomo-dev-cli.js status');
    assert.equal(pkg.scripts['dev-proxy:probe'], 'node src/dev-env/mihomo-dev-cli.js probe');
    assert.equal(pkg.scripts['dev-proxy:heal'], 'node src/dev-env/mihomo-dev-cli.js heal');
    assert.equal(pkg.scripts['dev-proxy:run'], 'node src/dev-env/mihomo-dev-cli.js run --');
    assert.equal(pkg.scripts['dev-proxy:heal'].includes('--apply'), false);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});
