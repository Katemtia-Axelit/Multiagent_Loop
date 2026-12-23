'use strict';

// Read-only Mihomo named-pipe inspection plus deterministic, non-applying
// loopback development-listener planning. This module never writes proxy state.
const http = require('node:http');

const PIPE = /^\\\\\.\\pipe\\verge-mihomo-production-[a-f0-9]{32,80}$/i;
const DEV_NAME = /(?:^|[-_ ])(?:dev|develop|development|开发|工程)(?:$|[-_ ])/i;
const BLOCKED = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'COMPATIBLE', 'PASS', 'BLOCK', 'DROP']);

function getJson(pipePath, endpoint, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath: pipePath, path: endpoint, timeout: timeoutMs }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        body += chunk;
        if (body.length > 2_000_000) req.destroy(Object.assign(new Error('RESPONSE_TOO_LARGE'), { code: 'RESPONSE_TOO_LARGE' }));
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(Object.assign(new Error('HTTP_STATUS'), { code: `HTTP_${res.statusCode}` }));
        try { resolve(JSON.parse(body)); }
        catch { reject(Object.assign(new Error('JSON_INVALID'), { code: 'JSON_INVALID' })); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'PIPE_TIMEOUT' })));
    req.on('error', reject);
  });
}

function countGroupInfo(proxies) {
  if (!proxies || typeof proxies !== 'object' || Array.isArray(proxies))
    throw Object.assign(new Error('PROXY_OBJECT_INVALID'), { code: 'PROXY_OBJECT_INVALID' });
  const groups = Object.values(proxies).filter(value => value && Array.isArray(value.all));
  return {
    groups,
    summary: {
      groups_total: groups.length,
      group_types: [...new Set(groups.map(group => String(group.type || 'UNKNOWN')))].sort(),
      development_group_count: groups.filter(group => DEV_NAME.test(String(group.name || ''))).length
    }
  };
}

function summarizeProviders(result) {
  if (result.status !== 'fulfilled') return { state: 'UNKNOWN', error_code: result.reason?.code || 'IPC_READ_FAILED' };
  const object = result.value?.providers;
  if (!object || typeof object !== 'object' || Array.isArray(object))
    return { state: 'UNKNOWN', error_code: 'PROVIDER_SHAPE_UNKNOWN' };
  const providers = Object.values(object);
  const members = [...new Set(providers.flatMap(provider => Array.isArray(provider.proxies)
    ? provider.proxies.map(proxy => typeof proxy === 'string' ? proxy : proxy?.name).filter(name => typeof name === 'string')
    : []))];
  return { state: 'OBSERVED', count: providers.length, member_count: members.length,
    types: [...new Set(providers.map(provider => String(provider.type || 'UNKNOWN')))].sort(),
    health_checks_enabled: providers.filter(provider =>
      provider.healthCheck?.enable === true || provider.healthCheck?.enabled === true).length };
}

function providerMembers(result) {
  if (result.status !== 'fulfilled') return null;
  const object = result.value?.providers;
  if (!object || typeof object !== 'object' || Array.isArray(object)) return null;
  return [...new Set(Object.values(object).flatMap(provider => Array.isArray(provider?.proxies)
    ? provider.proxies.map(proxy => typeof proxy === 'string' ? proxy : proxy?.name).filter(name => typeof name === 'string')
    : []))];
}

function planningData(proxies, providerResult) {
  const members = providerMembers(providerResult);
  if (!members || !proxies || typeof proxies !== 'object' || Array.isArray(proxies)) return null;
  const groups = Object.values(proxies).filter(value => value && Array.isArray(value.all))
    .map(group => ({ name: String(group.name || ''), type: String(group.type || 'UNKNOWN'),
      members: group.all.filter(name => typeof name === 'string') }));
  const names = new Set(members);
  const leaves = Object.values(proxies).filter(value => value && typeof value.name === 'string' &&
    !Array.isArray(value.all) && names.has(value.name)).map(value => ({ name: value.name,
      type: String(value.type || 'UNKNOWN'), last_delay_ms: Array.isArray(value.history) && value.history.length
        ? Number(value.history.at(-1)?.delay) : null,
      last_delay_observed_at: Array.isArray(value.history) && value.history.length
        ? String(value.history.at(-1)?.time || '') : '' }));
  return { provider_members: members, groups, provider_leaves: leaves };
}

async function inspectMihomo(pipePath, options = {}) {
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return { ok: false, code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' };
  const request = options.getJson || getJson;
  try {
    const [version, config, proxies, rules] = await Promise.all([
      request(pipePath, '/version'), request(pipePath, '/configs'),
      request(pipePath, '/proxies'), request(pipePath, '/rules')
    ]);
    const providerResults = await Promise.allSettled([
      request(pipePath, '/providers/proxies'), request(pipePath, '/providers/rules')
    ]);
    const groupInfo = countGroupInfo(proxies.proxies);
    const items = Array.isArray(rules.rules) ? rules.rules : null;
    if (!items) return { ok: false, code: 'MIHOMO_RULES_SHAPE_UNKNOWN' };
    return { ok: true, code: 'MIHOMO_READ_ONLY_STATUS', observed_at: (options.now || (() => new Date().toISOString()))(),
      version: typeof version.version === 'string' ? version.version : 'UNKNOWN',
      mode: typeof config.mode === 'string' ? config.mode : 'UNKNOWN',
      group_summary: groupInfo.summary,
      ...(options.includeGroupNames === true ? { planning_groups: groupInfo.groups.map(group =>
        ({ name: String(group.name || ''), type: String(group.type || 'UNKNOWN') })) } : {}),
      rules_total: items.length,
      development_target_rule_count: items.filter(rule => DEV_NAME.test(String(rule.proxy || ''))).length,
      proxy_providers: summarizeProviders(providerResults[0]),
      rule_providers: summarizeProviders(providerResults[1]),
      ...(options.includePlanningData === true ? { planning_data: planningData(proxies.proxies, providerResults[0]) } : {}) };
  } catch (error) {
    return { ok: false, code: 'MIHOMO_READ_ONLY_QUERY_FAILED', error_code: error?.code || 'PIPE_READ_FAILED' };
  }
}

function planDevListener(snapshot, input) {
  if (!snapshot || snapshot.ok !== true || snapshot.mode !== 'rule')
    return { ok: false, code: 'DEV_LISTENER_REQUIRES_VERIFIED_RULE_MODE' };
  if (snapshot.version !== 'v1.19.33') return { ok: false, code: 'MIHOMO_VERSION_NOT_VERIFIED' };
  const groupName = 'MAL-DEV-PROXY';
  const listenerName = 'mal-dev-loopback';
  const data = snapshot.planning_data;
  if (!data || !Array.isArray(data.provider_members) || !Array.isArray(data.groups) || !Array.isArray(data.provider_leaves))
    return { ok: false, code: 'DEV_LISTENER_PROVIDER_DATA_UNAVAILABLE' };
  const existingGroups = new Map(data.groups.map(group => [group.name, group]));
  if (existingGroups.has(groupName)) return { ok: false, code: 'DEV_GROUP_ALREADY_EXISTS' };
  if ((input?.existing_listeners || []).some(listener => listener?.name === listenerName))
    return { ok: false, code: 'DEV_LISTENER_ALREADY_EXISTS' };
  const occupied = new Set((input?.occupied_tcp_ports || []).map(Number));
  const port = Number(input?.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    return { ok: false, code: 'DEV_LISTENER_PORT_INVALID' };
  if (occupied.has(port)) return { ok: false, code: 'DEV_LISTENER_PORT_IN_USE' };
  if ((input?.existing_listeners || []).some(listener => Number(listener?.port) === port))
    return { ok: false, code: 'DEV_LISTENER_CONFIG_PORT_IN_USE' };
  const providerMembers = new Set(data.provider_members);
  const groupMembers = new Set(data.groups.filter(group => ['URLTest', 'Fallback'].includes(group.type))
    .flatMap(group => group.members));
  const leaves = new Map(data.provider_leaves.map(proxy => [proxy.name, proxy]));
  const observedAt = Date.parse(snapshot.observed_at);
  if (!Number.isFinite(observedAt)) return { ok: false, code: 'DEV_HEALTH_OBSERVATION_TIME_UNKNOWN' };
  const candidates = [...providerMembers].map(name => leaves.get(name)).filter(proxy => proxy &&
    !BLOCKED.has(proxy.name.toUpperCase()) && !existingGroups.has(proxy.name) && groupMembers.has(proxy.name) &&
    Number.isFinite(proxy.last_delay_ms) && proxy.last_delay_ms > 0 && proxy.last_delay_ms < 5000 &&
    Number.isFinite(Date.parse(proxy.last_delay_observed_at)) &&
    observedAt - Date.parse(proxy.last_delay_observed_at) >= 0 &&
    observedAt - Date.parse(proxy.last_delay_observed_at) <= 5 * 60 * 1000)
    .sort((a, b) => a.last_delay_ms - b.last_delay_ms || a.name.localeCompare(b.name));
  if (!candidates.length) return { ok: false, code: 'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE' };
  const names = candidates.map(proxy => proxy.name);
  const group = { name: groupName, type: 'fallback', proxies: names,
    url: 'https://www.gstatic.com/generate_204', interval: 60, 'max-failed-times': 2 };
  const listener = { name: listenerName, type: 'mixed', listen: '127.0.0.1', port, udp: false, proxy: groupName };
  const script = [
    'function main(config) {',
    '  const groupName = "MAL-DEV-PROXY";',
    '  const listenerName = "mal-dev-loopback";',
    `  const port = ${port};`,
    `  const candidates = ${JSON.stringify(names)};`,
    '  const groups = config["proxy-groups"] || [];',
    '  const listeners = config.listeners || [];',
    '  const proxies = config.proxies || [];',
    '  if (!Array.isArray(groups) || !Array.isArray(listeners) || !Array.isArray(proxies)) throw new Error("DEV_PROFILE_SHAPE_UNSUPPORTED");',
    '  if (groups.some(item => item.name === groupName) || listeners.some(item => item.name === listenerName)) throw new Error("DEV_PROFILE_NAME_COLLISION");',
    '  if (listeners.some(item => Number(item.port) === port)) throw new Error("DEV_PROFILE_PORT_COLLISION");',
    '  const actual = new Set(proxies.map(item => item && item.name).filter(Boolean));',
    '  if (candidates.some(name => !actual.has(name))) throw new Error("DEV_PROFILE_PROVIDER_MEMBERS_CHANGED");',
    `  groups.push(${JSON.stringify(group)});`,
    `  listeners.push(${JSON.stringify(listener)});`,
    '  config["proxy-groups"] = groups;',
    '  config.listeners = listeners;',
    '  return config;',
    '}',
    ''
  ].join('\n');
  return { ok: true, code: 'DEV_LOOPBACK_LISTENER_DRY_RUN_ONLY', applies: false,
    scope: { bind: '127.0.0.1', port, process_scoped_environment_only: true,
      group_name: groupName, candidate_count: candidates.length,
      measured_delay_min_ms: candidates[0].last_delay_ms, measured_delay_max_ms: candidates.at(-1).last_delay_ms,
      excludes_direct_reject_global_and_unhealthy: true, profile_collision_guard: true },
    script };
}

module.exports = { inspectMihomo, planDevListener };
