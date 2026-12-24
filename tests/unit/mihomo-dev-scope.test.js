'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverMihomoPipe, inspectMihomo, latestProbeStatus, planDevListener,
  probeDevelopmentEgress, readMihomoPanelStatus, readVergeScriptStage, refreshVergeScriptStage,
  runDevelopmentCommand, stageVergeScript } = require('../../src/dev-env/mihomo-dev-scope.js');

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
    assert.equal(childCall.config.timeout, 5000);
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
  const pipe = String.raw`\\.\pipe\verge-mihomo-production-0123456789abcdef0123456789abcdef`;
  let spawnCount = 0;
  const base = { discoverPipe: () => ({ ok: true, pipePath: pipe }),
    getJson: async (_pipe, endpoint) => probeResponses({ group: true })[endpoint],
    connect: (_host, _port, done) => done(true),
    spawnSync: (command, args, options) => { spawnCount++; assert.equal(command, 'git');
      assert.deepEqual(args, ['status']); assert.equal(options.env.HTTPS_PROXY, 'http://127.0.0.1:17897');
      assert.equal(options.env.NODE_USE_ENV_PROXY, '1'); assert.equal(options.stdio, 'inherit');
      return { status: 0, signal: null }; } };
  const allowed = await runDevelopmentCommand('git', ['status'], base);
  assert.deepEqual(allowed, { ok: true, code: 'DEV_CHILD_EXITED', exit_code: 0, signal: null });
  assert.equal(spawnCount, 1);
  const mismatch = await runDevelopmentCommand('git', ['status'], { ...base,
    getJson: async (_pipe, endpoint) => ({ ...probeResponses({ group: true })[endpoint],
      ...(endpoint === '/configs' ? { listeners: [{ name: 'different', listen: '127.0.0.1', port: 17897, proxy: 'MAL-DEV-PROXY' }] } : {}) }) });
  assert.equal(mismatch.code, 'DEV_LISTENER_CONFIG_NOT_CONFIGURED');
  assert.equal(spawnCount, 1);
});
