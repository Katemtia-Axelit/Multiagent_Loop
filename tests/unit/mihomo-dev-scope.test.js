'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { inspectMihomo, planDevListener } = require('../../src/dev-env/mihomo-dev-scope.js');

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
