'use strict';

// Read-only Mihomo named-pipe inspection plus deterministic, non-applying
// development-group overlay planning. This module never writes proxy state.
const http = require('node:http');

const PIPE = /^\\\\\.\\pipe\\verge-mihomo-production-[a-f0-9]{32,80}$/i;
const DEV_NAME = /(?:^|[-_ ])(?:dev|develop|development|开发|工程)(?:$|[-_ ])/i;
const BLOCKED = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'COMPATIBLE']);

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

async function inspectMihomo(pipePath, options = {}) {
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return { ok: false, code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' };
  const request = options.getJson || getJson;
  try {
    const [version, config, proxies, rules] = await Promise.all([
      request(pipePath, '/version'), request(pipePath, '/configs'),
      request(pipePath, '/proxies'), request(pipePath, '/rules')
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
      development_target_rule_count: items.filter(rule => DEV_NAME.test(String(rule.proxy || ''))).length };
  } catch (error) {
    return { ok: false, code: 'MIHOMO_READ_ONLY_QUERY_FAILED', error_code: error?.code || 'PIPE_READ_FAILED' };
  }
}

function planDevOverlay(snapshot, input) {
  if (!snapshot || snapshot.ok !== true || snapshot.mode !== 'rule')
    return { ok: false, code: 'DEV_OVERLAY_REQUIRES_VERIFIED_RULE_MODE' };
  const groupName = input?.group_name;
  if (groupName !== 'MAL-DEV-PROXY') return { ok: false, code: 'DEV_GROUP_NAME_NOT_AUTHORIZED' };
  const domains = input?.domain_suffixes;
  if (!Array.isArray(domains) || domains.length === 0) return { ok: false, code: 'DEV_DOMAIN_SCOPE_REQUIRED' };
  const normalized = domains.map(value => typeof value === 'string' ? value.trim().toLowerCase() : '');
  if (normalized.some(value => !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value) ||
      value.includes('..') || value.includes('*')) || new Set(normalized).size !== normalized.length)
    return { ok: false, code: 'DEV_DOMAIN_SCOPE_INVALID_OR_DUPLICATE' };
  const available = new Map((input.available_groups || []).map(group => [group.name, group.type]));
  if (available.has(groupName)) return { ok: false, code: 'DEV_GROUP_ALREADY_EXISTS' };
  const candidates = input.fallback_candidates;
  if (!Array.isArray(candidates) || candidates.length === 0)
    return { ok: false, code: 'DEV_FALLBACK_CANDIDATES_REQUIRED' };
  if (new Set(candidates).size !== candidates.length || candidates.some(name =>
      typeof name !== 'string' || !available.has(name) || BLOCKED.has(name.toUpperCase())))
    return { ok: false, code: 'DEV_FALLBACK_CANDIDATE_INVALID' };
  const sources = candidates.map(name => available.get(name));
  if (sources.some(type => !['Selector', 'URLTest', 'Fallback'].includes(type)))
    return { ok: false, code: 'DEV_FALLBACK_CANDIDATE_TYPE_UNSUPPORTED' };
  const overlay = [
    'prepend-proxy-groups:',
    `  - name: ${groupName}`,
    '    type: fallback',
    '    proxies:',
    ...candidates.map(name => `      - ${JSON.stringify(name)}`),
    '    url: https://www.gstatic.com/generate_204',
    '    interval: 60',
    '    max-failed-times: 2',
    'prepend-rules:',
    ...normalized.map(domain => `  - DOMAIN-SUFFIX,${domain},${groupName}`),
    ''
  ].join('\n');
  return { ok: true, code: 'DEV_OVERLAY_DRY_RUN_ONLY', applies: false,
    scope: { group_name: groupName, domain_suffix_count: normalized.length,
      fallback_candidate_count: candidates.length, candidate_group_types: sources },
    overlay };
}

module.exports = { inspectMihomo, planDevOverlay };
