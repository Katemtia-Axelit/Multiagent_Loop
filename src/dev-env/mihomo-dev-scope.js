'use strict';

// Read-only Mihomo named-pipe inspection plus deterministic, non-applying
// loopback development-listener planning. This module never writes proxy state.
const http = require('node:http');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');

const PIPE = /^\\\\\.\\pipe\\verge-mihomo-production-[a-f0-9]{32,80}$/i;
const DEV_NAME = /(?:^|[-_ ])(?:dev|develop|development|开发|工程)(?:$|[-_ ])/i;
const DEV_GROUP_NAME = 'MAL-DEV-PROXY';
const DEV_LISTENER_NAME = 'mal-dev-loopback';
const DEV_LISTENER_PORT = 17897;
const BUILT_IN_GLOBAL_NAME = 'GLOBAL';
const BLOCKED = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'COMPATIBLE', 'PASS', 'BLOCK', 'DROP']);
const PROBE_RELATIVE_PATH = path.join('health', 'dev-proxy-egress.json');
const RECOVERY_RELATIVE_PATH = path.join('health', 'dev-proxy-recovery.json');
const PROBE_MAX_AGE_MS = 5 * 60 * 1000;
const PROBE_COOLDOWN_MS = 60 * 1000;
const RECOVERY_DEBOUNCE_MS = 30 * 1000;
const RECOVERY_WINDOW_MS = 10 * 60 * 1000;
const MAX_RECOVERY_ATTEMPTS = 2;
const CANDIDATE_HEALTH_URL = 'https://www.gstatic.com/generate_204';
const CANDIDATE_DELAY_TIMEOUT_MS = 5000;
const MAX_CANDIDATE_REFRESH_COUNT = 20;
const MAX_CANDIDATE_REFRESH_CONCURRENCY = 4;

const DEV_SERVICE_TARGETS = Object.freeze({
  npm: Object.freeze({ id: 'npm', url: 'https://registry.npmjs.org/-/ping' }),
  github: Object.freeze({ id: 'github', url: 'https://api.github.com/zen' })
});

function sanitizeErrorCode(value, fallback = 'UNKNOWN') {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(text) ? text : fallback;
}

function shortHash(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex').slice(0, 12);
}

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

function putJson(pipePath, endpoint, body, timeoutMs = 4000) {
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return Promise.reject(Object.assign(new Error('MIHOMO_PRODUCTION_PIPE_ID_INVALID'), { code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' }));
  if (endpoint !== `/proxies/${DEV_GROUP_NAME}`)
    return Promise.reject(Object.assign(new Error('SCOPED_PUT_ENDPOINT_FORBIDDEN'), { code: 'SCOPED_PUT_ENDPOINT_FORBIDDEN' }));
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: pipePath,
      path: endpoint,
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length
      },
      timeout: timeoutMs
    }, res => {
      let responseBody = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        responseBody += chunk;
        if (responseBody.length > 65536) req.destroy(Object.assign(new Error('RESPONSE_TOO_LARGE'), { code: 'RESPONSE_TOO_LARGE' }));
      });
      res.on('end', () => {
        if (res.statusCode !== 200 && res.statusCode !== 204)
          return reject(Object.assign(new Error('HTTP_STATUS'), { code: `HTTP_${res.statusCode}` }));
        resolve({ status: res.statusCode, ok: true });
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'PIPE_TIMEOUT' })));
    req.on('error', reject);
    req.end(payload);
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

function planningData(proxies, providerResult, config, rules) {
  const members = providerMembers(providerResult);
  if (!members || !proxies || typeof proxies !== 'object' || Array.isArray(proxies)) return null;
  const proxyEntries = Object.entries(proxies);
  const groups = proxyEntries.filter(([, value]) => value && Array.isArray(value.all))
    .map(([key, group]) => ({ key, name: String(group.name || ''), type: String(group.type || 'UNKNOWN'),
      now: typeof group.now === 'string' ? group.now : '',
      members: group.all.filter(name => typeof name === 'string') }));
  const names = new Set(members);
  const leaves = Object.values(proxies).filter(value => value && typeof value.name === 'string' &&
    !Array.isArray(value.all) && names.has(value.name)).map(value => ({ name: value.name,
      type: String(value.type || 'UNKNOWN'), last_delay_ms: Array.isArray(value.history) && value.history.length
        ? Number(value.history.at(-1)?.delay) : null,
      last_delay_observed_at: Array.isArray(value.history) && value.history.length
        ? String(value.history.at(-1)?.time || '') : '' }));
  const listenersPresent = Array.isArray(config?.listeners);
  const listeners = listenersPresent ? config.listeners.map(listener => ({
    name: String(listener?.name || ''), port: Number(listener?.port), listen: String(listener?.listen || ''),
    proxy: String(listener?.proxy || ''),
    ...(listener?.type !== undefined ? { type: String(listener.type) } : {})
  })) : null;
  const devGroupKeyMismatch = proxyEntries.some(([key, value]) =>
    value && ((key === DEV_GROUP_NAME && value.name !== DEV_GROUP_NAME) ||
      (key !== DEV_GROUP_NAME && value.name === DEV_GROUP_NAME)));
  const globalKeyMismatch = proxyEntries.some(([key, value]) =>
    value && ((key === BUILT_IN_GLOBAL_NAME && value.name !== BUILT_IN_GLOBAL_NAME) ||
      (key !== BUILT_IN_GLOBAL_NAME && value.name === BUILT_IN_GLOBAL_NAME)));
  const devGroupRuleRefs = Array.isArray(rules) ? rules.filter(rule => rule && rule.proxy === DEV_GROUP_NAME).length : 0;
  const globalRuleRefs = Array.isArray(rules) ? rules.filter(rule => rule && rule.proxy === BUILT_IN_GLOBAL_NAME).length : null;
  return { provider_members: members, groups, provider_leaves: leaves, listeners,
    listeners_source: listenersPresent ? 'configs_api' : 'omitted',
    dev_group_key_mismatch: devGroupKeyMismatch, global_key_mismatch: globalKeyMismatch,
    dev_group_rule_refs: devGroupRuleRefs, global_rule_refs: globalRuleRefs };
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
      ...(options.includePlanningData === true ? { planning_data: planningData(proxies.proxies, providerResults[0], config, items) } : {}) };
  } catch (error) {
    return { ok: false, code: 'MIHOMO_READ_ONLY_QUERY_FAILED', error_code: error?.code || 'PIPE_READ_FAILED' };
  }
}

function discoverMihomoPipe(options = {}) {
  const run = options.execFileSync || cp.execFileSync;
  const script = "$ErrorActionPreference='Stop'; Get-ChildItem -LiteralPath '\\\\.\\pipe\\' | Where-Object { $_.Name -match '^verge-mihomo-production-[a-f0-9]{32,80}$' } | ForEach-Object { $_.Name }";
  let output;
  try {
    output = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 32768 });
  } catch (error) {
    return { ok: false, code: 'MIHOMO_PIPE_DISCOVERY_FAILED', error_code: error?.code || 'DISCOVERY_FAILED' };
  }
  const names = String(output || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (names.length !== 1) return { ok: false, code: names.length ? 'MIHOMO_PIPE_DISCOVERY_AMBIGUOUS' : 'MIHOMO_PIPE_NOT_FOUND',
    match_count: names.length };
  const pipePath = `\\\\.\\pipe\\${names[0]}`;
  if (!PIPE.test(pipePath)) return { ok: false, code: 'MIHOMO_PIPE_DISCOVERY_RESULT_INVALID' };
  return { ok: true, pipePath };
}

async function readMihomoPanelStatus(options = {}) {
  const discover = options.discoverPipe || discoverMihomoPipe;
  const found = discover();
  if (!found?.ok) return { state: 'UNKNOWN', reason: found?.code || 'MIHOMO_PIPE_DISCOVERY_FAILED',
    observed_at: (options.now || (() => new Date().toISOString()))(), source: 'Mihomo named-pipe discovery' };
  const snapshot = await inspectMihomo(found.pipePath, { ...options, includePlanningData: true });
  if (!snapshot.ok) return { state: 'UNKNOWN', reason: snapshot.code,
    error_code: snapshot.error_code || null, observed_at: (options.now || (() => new Date().toISOString()))(),
    source: 'Mihomo named-pipe read-only API' };
  const net = require('node:net');
  const connect = options.connect || ((host, port, done) => {
    const socket = new net.Socket();
    const finish = state => { try { socket.destroy(); } catch {} done(state); };
    socket.setTimeout(500);
    socket.once('connect', () => finish('LISTENING'));
    socket.once('timeout', () => finish('NOT_LISTENING'));
    socket.once('error', () => finish('NOT_LISTENING'));
    socket.connect(port, host);
  });
  const listener = await new Promise(resolve => {
    let settled = false;
    const finish = state => { if (!settled) { settled = true; resolve({ state, observed_at: snapshot.observed_at }); } };
    try { connect('127.0.0.1', DEV_LISTENER_PORT, finish); }
    catch { finish('UNKNOWN'); }
  });
  let listenerConfig = developmentListenerInfo(snapshot);
  if (listenerConfig.state === 'UNKNOWN' && listener.state === 'LISTENING')
    listenerConfig = await resolveListenerEvidence(found.pipePath, snapshot, options);
  const dataRoot = options.dataRoot || DATA_ROOT;
  const listenerDiagnostic = {
    port: DEV_LISTENER_PORT,
    ...listener,
    config_state: listenerConfig.state,
    process_identity: 'UNKNOWN',
    ...(listenerConfig.evidence_source && listenerConfig.evidence_source !== 'configs_api' ? {
      evidence_source: listenerConfig.evidence_source,
      other_listener_refs_verified: listenerConfig.other_listener_refs_verified === true,
      ...(listenerConfig.connection_proof ? { connection_proof: listenerConfig.connection_proof } : {}),
      ...(listenerConfig.reason ? { config_reason: listenerConfig.reason } : {})
    } : {})
  };
  return { state: 'OBSERVED', version: snapshot.version, mode: snapshot.mode,
    group_count: snapshot.group_summary.groups_total,
    provider_count: snapshot.proxy_providers.state === 'OBSERVED' ? snapshot.proxy_providers.count : null,
    provider_state: snapshot.proxy_providers.state,
    development_group_count: snapshot.group_summary.development_group_count,
    development_group_state: snapshot.group_summary.development_group_count > 0 ? 'CONFIGURED' : 'NOT_CONFIGURED',
    development_listener: listenerDiagnostic,
    external_connectivity: latestProbeStatus(dataRoot, snapshot.observed_at),
    development_recovery: latestRecoveryStatus(dataRoot, snapshot.observed_at),
    observed_at: snapshot.observed_at, source: 'Mihomo named-pipe read-only API + bounded loopback TCP connect' };
}

function isBuiltInNonRoutingGlobal(group, snapshot, groups) {
  if (!group || snapshot?.mode !== 'rule') return false;
  if (group.name !== BUILT_IN_GLOBAL_NAME) return false;
  if (group.key && group.key !== BUILT_IN_GLOBAL_NAME) return false;
  if (String(group.type || '').toLowerCase() !== 'selector') return false;
  if (snapshot?.planning_data?.global_key_mismatch === true) return false;
  const globalMatches = groups.filter(item =>
    item?.name === BUILT_IN_GLOBAL_NAME || item?.key === BUILT_IN_GLOBAL_NAME);
  if (globalMatches.length !== 1) return false;
  if (groups.some(item => item?.name !== BUILT_IN_GLOBAL_NAME && Array.isArray(item?.members) &&
      item.members.includes(BUILT_IN_GLOBAL_NAME))) return false;
  const globalRuleRefs = snapshot?.planning_data?.global_rule_refs;
  if (!Number.isInteger(globalRuleRefs) || globalRuleRefs !== 0) return false;
  return true;
}

function hasSharedGroupReference(snapshot, groups) {
  return groups.some(other =>
    other &&
    other.name !== DEV_GROUP_NAME &&
    Array.isArray(other.members) &&
    other.members.includes(DEV_GROUP_NAME) &&
    !isBuiltInNonRoutingGlobal(other, snapshot, groups));
}

function inspectDevScopeDetails(snapshot) {
  const groups = snapshot?.planning_data?.groups;
  if (!Array.isArray(groups)) return { ok: false, state: 'UNKNOWN', reason: 'GROUP_DATA_UNAVAILABLE' };
  const matches = groups.filter(group => group?.name === DEV_GROUP_NAME || group?.key === DEV_GROUP_NAME);
  if (matches.length !== 1) return { ok: false, state: matches.length ? 'AMBIGUOUS' : 'NOT_CONFIGURED', member_count: 0 };
  const group = matches[0];
  if (snapshot?.planning_data?.dev_group_key_mismatch === true ||
      (group.key && group.key !== DEV_GROUP_NAME) || group.name !== DEV_GROUP_NAME)
    return { ok: false, state: 'AMBIGUOUS', member_count: 0 };
  const groupType = String(group.type || 'UNKNOWN').toLowerCase();
  const referencedByGroup = hasSharedGroupReference(snapshot, groups);
  const referencedByRule = Number(snapshot?.planning_data?.dev_group_rule_refs || 0) > 0;
  if (referencedByGroup || referencedByRule)
    return { ok: false, state: 'SHARED_REFERENCE', group_type: groupType, member_count: 0 };
  const members = Array.isArray(group.members) ? group.members.filter(name => typeof name === 'string') : [];
  const uniqueMembers = new Set(members);
  const providerMembers = new Set(snapshot.planning_data.provider_members || []);
  const providerLeaves = new Set((snapshot.planning_data.provider_leaves || []).map(item => item.name));
  const membersValid = members.length > 0 && uniqueMembers.size === members.length &&
    members.every(name => !BLOCKED.has(name.toUpperCase()) &&
      !groups.some(candidate => candidate.name === name) && providerMembers.has(name) && providerLeaves.has(name));
  if (!membersValid) return { ok: false, state: 'UNSAFE_OR_EMPTY', group_type: groupType, member_count: members.length };
  if (!['fallback', 'selector'].includes(groupType))
    return { ok: false, state: 'UNSUPPORTED_GROUP_TYPE', group_type: groupType, member_count: members.length };
  const candidateDigest = crypto.createHash('sha256').update([...members].sort().join('\n')).digest('hex');
  return {
    ok: true,
    state: 'CONFIGURED',
    group_type: groupType,
    supports_scoped_switch: groupType === 'selector',
    member_count: members.length,
    candidate_digest: candidateDigest,
    current_member_hash: group.now ? shortHash(group.now) : null,
    members,
    current_member: typeof group.now === 'string' ? group.now : ''
  };
}

function developmentGroupInfo(snapshot) {
  const details = inspectDevScopeDetails(snapshot);
  return {
    state: details.state,
    ...(details.reason ? { reason: details.reason } : {}),
    ...(details.group_type ? { group_type: details.group_type } : {}),
    ...(details.supports_scoped_switch !== undefined ? { supports_scoped_switch: details.supports_scoped_switch } : {}),
    ...(details.member_count !== undefined ? { member_count: details.member_count } : {}),
    ...(details.candidate_digest ? { candidate_digest: details.candidate_digest } : {}),
    ...(details.current_member_hash !== undefined ? { current_member_hash: details.current_member_hash } : {})
  };
}

function validateListenerList(listeners, evidenceSource) {
  if (!Array.isArray(listeners))
    return { state: 'UNKNOWN', reason: 'LISTENER_CONFIG_UNAVAILABLE', evidence_source: evidenceSource,
      other_listener_refs_verified: false };
  const matches = listeners.filter(item => item?.name === DEV_LISTENER_NAME);
  if (!matches.length)
    return { state: 'NOT_CONFIGURED', evidence_source: evidenceSource, other_listener_refs_verified: true };
  if (matches.length !== 1)
    return { state: 'AMBIGUOUS', evidence_source: evidenceSource, other_listener_refs_verified: false };
  const shared = listeners.some(item => item?.name !== DEV_LISTENER_NAME &&
    (Number(item?.port) === DEV_LISTENER_PORT || item?.proxy === DEV_GROUP_NAME));
  if (shared)
    return { state: 'SHARED_REFERENCE', evidence_source: evidenceSource, other_listener_refs_verified: false };
  const item = matches[0];
  const typeValue = item.type === undefined ? '' : String(item.type).toLowerCase();
  if (Number(item.port) !== DEV_LISTENER_PORT || String(item.listen || '') !== '127.0.0.1' ||
      item.proxy !== DEV_GROUP_NAME || (typeValue && typeValue !== 'mixed'))
    return { state: 'UNSAFE_CONFIGURATION', evidence_source: evidenceSource, other_listener_refs_verified: false };
  return { state: 'CONFIGURED', evidence_source: evidenceSource, other_listener_refs_verified: true };
}

function developmentListenerInfo(snapshot) {
  const listeners = snapshot?.planning_data?.listeners;
  return validateListenerList(listeners, 'configs_api');
}

function normalizeEffectiveListenerInput(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.listeners)) return input.listeners;
  return null;
}

function verifyOwnConnectionProof(connectionsPayload, identity) {
  const targetHost = new URL(CANDIDATE_HEALTH_URL).hostname.toLowerCase();
  const list = connectionsPayload?.connections;
  if (!Array.isArray(list))
    return { ok: false, reason: 'CONNECTION_PROOF_SHAPE_UNKNOWN' };
  const sourceIP = String(identity?.sourceIP || '');
  const sourcePort = Number(identity?.sourcePort);
  if (sourceIP !== '127.0.0.1' || !Number.isInteger(sourcePort) || sourcePort <= 0 || sourcePort > 65535)
    return { ok: false, reason: 'CONNECTION_PROOF_SOURCE_INVALID' };
  const matches = list.filter(conn =>
    conn && typeof conn === 'object' && conn.metadata &&
    String(conn.metadata.sourceIP || '') === sourceIP &&
    Number(conn.metadata.sourcePort) === sourcePort);
  if (matches.length !== 1)
    return { ok: false, reason: matches.length ? 'CONNECTION_PROOF_AMBIGUOUS' : 'CONNECTION_PROOF_NOT_FOUND' };
  const metadata = matches[0].metadata;
  const chains = matches[0].chains;
  if (String(metadata.inboundName || '') !== DEV_LISTENER_NAME)
    return { ok: false, reason: 'CONNECTION_PROOF_INBOUND_MISMATCH' };
  if (Number(metadata.inboundPort) !== DEV_LISTENER_PORT)
    return { ok: false, reason: 'CONNECTION_PROOF_PORT_MISMATCH' };
  if (String(metadata.host || '').toLowerCase() !== targetHost)
    return { ok: false, reason: 'CONNECTION_PROOF_TARGET_MISMATCH' };
  if (!Array.isArray(chains) || !chains.includes(DEV_GROUP_NAME))
    return { ok: false, reason: 'CONNECTION_PROOF_CHAIN_MISMATCH' };
  return {
    ok: true,
    state: 'VERIFIED',
    source: 'own_connection_proof',
    inbound_name: DEV_LISTENER_NAME,
    inbound_port: DEV_LISTENER_PORT,
    group_name: DEV_GROUP_NAME,
    status_code: Number.isInteger(identity?.statusCode) ? identity.statusCode : 200
  };
}

async function proveLoopbackListenerViaConnection(pipePath, options = {}) {
  const now = options.now || (() => new Date().toISOString());
  if (options.targetUrl !== undefined && options.targetUrl !== CANDIDATE_HEALTH_URL)
    return { ok: false, reason: 'CONNECTION_PROOF_TARGET_OVERRIDE_FORBIDDEN' };
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return { ok: false, reason: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' };
  if (typeof options.proveListenerConnection === 'function') {
    try {
      const injected = await options.proveListenerConnection({
        pipePath,
        host: '127.0.0.1',
        port: DEV_LISTENER_PORT,
        targetUrl: CANDIDATE_HEALTH_URL
      });
      if (!injected || injected.ok !== true)
        return { ok: false, reason: sanitizeErrorCode(injected?.reason, 'CONNECTION_PROOF_FAILED') };
      if (injected.connectionsPayload && injected.identity)
        return { ...verifyOwnConnectionProof(injected.connectionsPayload, injected.identity), observed_at: now() };
      return { ok: false, reason: 'CONNECTION_PROOF_EVIDENCE_INCOMPLETE' };
    } catch (error) {
      return { ok: false, reason: sanitizeErrorCode(error?.code, 'CONNECTION_PROOF_FAILED') };
    }
  }
  const target = new URL(CANDIDATE_HEALTH_URL);
  const targetPort = target.port ? Number(target.port) : 443;
  const connectHost = `${target.hostname}:${targetPort}`;
  const net = require('node:net');
  const get = options.getJson || getJson;
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;
    let headerBuf = '';
    const finish = result => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve({ ...result, observed_at: now() });
    };
    socket.setTimeout(6000);
    socket.once('timeout', () => finish({ ok: false, reason: 'CONNECTION_PROOF_TIMEOUT' }));
    socket.once('error', error => finish({ ok: false, reason: sanitizeErrorCode(error?.code, 'CONNECTION_PROOF_CONNECT_FAILED') }));
    socket.once('connect', () => {
      const sourceIP = socket.localAddress;
      const sourcePort = socket.localPort;
      if (sourceIP !== '127.0.0.1' || !Number.isInteger(sourcePort) || sourcePort <= 0 || sourcePort > 65535)
        return finish({ ok: false, reason: 'CONNECTION_PROOF_SOURCE_INVALID' });
      socket.write(`CONNECT ${connectHost} HTTP/1.1\r\nHost: ${connectHost}\r\n\r\n`);
      const onData = chunk => {
        headerBuf += chunk.toString('ascii');
        if (headerBuf.length > 8192) {
          socket.removeListener('data', onData);
          return finish({ ok: false, reason: 'CONNECTION_PROOF_HEADER_TOO_LARGE' });
        }
        const headerEnd = headerBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        socket.removeListener('data', onData);
        const statusLine = headerBuf.slice(0, headerEnd).split('\r\n')[0] || '';
        const match = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(statusLine);
        const statusCode = match ? Number(match[1]) : 0;
        if (statusCode !== 200)
          return finish({ ok: false, reason: statusCode ? `CONNECTION_PROOF_HTTP_${statusCode}` : 'CONNECTION_PROOF_HTTP_INVALID' });
        (async () => {
          for (let attempt = 0; attempt < 4; attempt++) {
            const payload = await get(pipePath, '/connections', 2500);
            const proof = verifyOwnConnectionProof(payload, { sourceIP, sourcePort, statusCode });
            if (proof.reason !== 'CONNECTION_PROOF_NOT_FOUND' || attempt === 3) return finish(proof);
            await new Promise(resolve => setTimeout(resolve, 150));
          }
        })().catch(error => finish({ ok: false, reason: sanitizeErrorCode(error?.code, 'CONNECTION_PROOF_QUERY_FAILED') }));
      };
      socket.on('data', onData);
    });
    socket.connect(DEV_LISTENER_PORT, '127.0.0.1');
  });
}

function parseEffectiveVergeListeners(text) {
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) return null;
  const lines = text.split(/\r?\n/);
  if (lines.filter(line => /^(?:listeners|["']listeners["']|<<)\s*:/.test(line)).length !== 1 ||
      lines.some(line => /^\s*---\s*$/.test(line))) return null;
  const start = lines.findIndex(line => line === 'listeners:');
  if (start < 0) return null;
  const result = [];
  let item = null;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^[A-Za-z][A-Za-z0-9_-]*:/.test(line)) break;
    const match = /^(- |  )([a-zA-Z][a-zA-Z0-9_-]*):\s*([A-Za-z0-9_.-]+)\s*$/.exec(line);
    if (!match || !['name', 'type', 'listen', 'port', 'udp', 'proxy'].includes(match[2])) return null;
    if (match[1] === '- ') { item = {}; result.push(item); }
    if (!item || Object.hasOwn(item, match[2])) return null;
    item[match[2]] = match[2] === 'port' ? Number(match[3]) : match[3];
  }
  return result;
}

function readEffectiveVergeListeners() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return null;
  const file = path.join(process.env.APPDATA, 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return null;
    return parseEffectiveVergeListeners(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}
async function resolveListenerEvidence(pipePath, snapshot, options = {}) {
  const configsInfo = developmentListenerInfo(snapshot);
  if (configsInfo.state !== 'UNKNOWN') return configsInfo;
  const effectiveList = normalizeEffectiveListenerInput(
    options.effectiveListenerConfig ?? snapshot?.planning_data?.effective_listeners ??
      ((!options.getJson && !options.proveListenerConnection) ? readEffectiveVergeListeners() : null)
  );
  const effectiveInfo = effectiveList ? validateListenerList(effectiveList, 'effective_runtime_config') : null;
  if (effectiveInfo && effectiveInfo.state !== 'CONFIGURED')
    return effectiveInfo;
  const proof = await proveLoopbackListenerViaConnection(pipePath, options);
  if (!proof.ok)
    return {
      state: 'UNKNOWN',
      reason: proof.reason || 'LISTENER_OWNERSHIP_UNPROVEN',
      evidence_source: effectiveInfo ? 'effective_runtime_config' : 'configs_omitted',
      other_listener_refs_verified: false,
      connection_proof: 'FAILED'
    };
  if (effectiveInfo && effectiveInfo.state === 'CONFIGURED')
    return {
      state: 'CONFIGURED',
      evidence_source: 'effective_config_and_connection_proof',
      other_listener_refs_verified: true,
      connection_proof: 'VERIFIED'
    };
  return {
    state: 'UNKNOWN',
    reason: 'LISTENER_OTHER_REFS_UNVERIFIED',
    evidence_source: 'own_connection_proof',
    other_listener_refs_verified: false,
    connection_proof: 'VERIFIED'
  };
}

function isDevListenerProvenForProbe(listenerConfig) {
  return listenerConfig?.state === 'CONFIGURED' || listenerConfig?.connection_proof === 'VERIFIED';
}

function isDevListenerProvenForMutation(listenerConfig) {
  return listenerConfig?.state === 'CONFIGURED' && listenerConfig?.other_listener_refs_verified !== false;
}

function connectLoopbackListener(options = {}) {
  const connect = options.connect || ((host, port, done) => {
    const net = require('node:net');
    const socket = new net.Socket();
    let settled = false;
    const finish = value => { if (!settled) { settled = true; socket.destroy(); done(value); } };
    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
  return new Promise(resolve => {
    try { connect('127.0.0.1', DEV_LISTENER_PORT, resolve); }
    catch { resolve(false); }
  });
}

const DEFAULT_RUN_MONITOR_INTERVAL_MS = 60 * 1000;

function isFatalPreflightRecovery(result) {
  if (!result || typeof result !== 'object') return false;
  if (result.mutation_state === 'UNKNOWN' || result.mutation_state === 'PENDING' || result.no_retry === true)
    return true;
  const code = String(result.code || '');
  return code === 'SCOPED_SWITCH_OUTCOME_UNKNOWN' ||
    code === 'RECOVERY_EXECUTION_FAILED' ||
    code === 'DEV_PROXY_SCOPE_CHANGED_NO_SWITCH' ||
    code === 'MIHOMO_PIPE_NOT_FOUND' ||
    code === 'MIHOMO_READ_ONLY_QUERY_FAILED' ||
    code === 'DEV_LISTENER_NOT_LISTENING' ||
    code.startsWith('DEV_GROUP_') ||
    code.startsWith('DEV_LISTENER_CONFIG_');
}

function shouldStopMonitoringAfterRecovery(result) {
  if (isFatalPreflightRecovery(result)) return true;
  const code = String(result?.code || '');
  return code === 'DEV_SERVICE_ACCESS_DENIED_NO_SWITCH' ||
    code === 'RECOVERY_BUDGET_EXHAUSTED' ||
    code === 'DEV_FALLBACK_PINNING_REFUSED' ||
    code === 'DEV_HEALTHY_CANDIDATES_EXHAUSTED' ||
    code === 'RECOVERY_EXECUTION_FAILED';
}

function recordRecoverySummary(summary, result) {
  summary.checks++;
  summary.last_state = result?.state || 'UNKNOWN';
  summary.last_code = result?.code || 'UNKNOWN';
  summary.last_reason = result?.listener_reason || null;
  summary.consecutive_unproven = result?.code === 'DEV_LISTENER_CONFIG_UNKNOWN' &&
    String(result?.listener_reason || '').startsWith('CONNECTION_PROOF_')
    ? (summary.consecutive_unproven || 0) + 1 : 0;
  if (result?.mutated === true) summary.mutated = true;
  else if (result?.mutated === null && summary.mutated !== true) summary.mutated = null;
  if (result?.ok === true && result?.state === 'RECOVERED') summary.recovered_count++;
}

async function runDevelopmentCommand(command, args = [], options = {}) {
  if (typeof command !== 'string' || !command.trim() || !Array.isArray(args) || args.some(arg => typeof arg !== 'string'))
    return { ok: false, code: 'DEV_COMMAND_ARGUMENTS_INVALID' };
  const found = (options.discoverPipe || discoverMihomoPipe)();
  if (!found?.ok) return { ok: false, code: found?.code || 'MIHOMO_PIPE_NOT_FOUND' };
  const now = options.now || (() => new Date().toISOString());
  const snapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson,
    now, includePlanningData: true });
  const group = developmentGroupInfo(snapshot);
  const listenerConfig = snapshot.ok
    ? await resolveListenerEvidence(found.pipePath, snapshot, options)
    : { state: 'UNKNOWN', reason: snapshot.code };
  if (!snapshot.ok || group.state !== 'CONFIGURED' || !isDevListenerProvenForMutation(listenerConfig))
    return { ok: false, code: !snapshot.ok ? snapshot.code : group.state !== 'CONFIGURED'
      ? `DEV_GROUP_${group.state}` : `DEV_LISTENER_CONFIG_${listenerConfig.state}` };
  const listening = await connectLoopbackListener(options);
  if (listening !== true) return { ok: false, code: 'DEV_LISTENER_NOT_LISTENING' };

  const autoRecover = options.autoRecover !== false;
  const recoveryFn = options.recoverProxy || recoverDevelopmentProxy;
  const recoveryOptions = {
    dataRoot: options.dataRoot || DATA_ROOT,
    apply: true,
    transportOnly: true,
    ...(options.services !== undefined ? { services: options.services } : {}),
    now,
    discoverPipe: () => found,
    ...(options.getJson ? { getJson: options.getJson } : {}),
    ...(options.putJson ? { putJson: options.putJson } : {}),
    ...(options.connect ? { connect: options.connect } : {}),
    ...(options.probeSpawnSync ? { spawnSync: options.probeSpawnSync } : {}),
    ...(options.effectiveListenerConfig !== undefined ? { effectiveListenerConfig: options.effectiveListenerConfig } : {}),
    ...(options.proveListenerConnection ? { proveListenerConnection: options.proveListenerConnection } : {})
  };
  const recoverySummary = {
    enabled: autoRecover,
    checks: 0,
    recovered_count: 0,
    mutated: false,
    last_state: null,
    last_code: null,
    last_reason: null,
    consecutive_unproven: 0,
    monitor_active: false,
    stopped_reason: autoRecover ? null : 'AUTO_RECOVER_DISABLED'
  };

  if (autoRecover) {
    let preflight;
    try {
      preflight = await recoveryFn(recoveryOptions);
    } catch {
      preflight = { ok: false, code: 'RECOVERY_EXECUTION_FAILED', state: 'BLOCKED', mutated: false };
    }
    recordRecoverySummary(recoverySummary, preflight);
    if (isFatalPreflightRecovery(preflight)) {
      recoverySummary.stopped_reason = preflight.code || 'PREFLIGHT_RECOVERY_BLOCKED';
      return {
        ok: false,
        code: preflight.code || 'PREFLIGHT_RECOVERY_BLOCKED',
        ...(preflight.mutation_state ? { mutation_state: preflight.mutation_state } : {}),
        ...(preflight.no_retry === true ? { no_retry: true } : {}),
        recovery: recoverySummary
      };
    }
    if (shouldStopMonitoringAfterRecovery(preflight))
      recoverySummary.stopped_reason = preflight.code || 'RECOVERY_MONITOR_STOPPED';
  }

  const env = { ...process.env, HTTP_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    HTTPS_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`, ALL_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    http_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, https_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    all_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1', NODE_USE_ENV_PROXY: '1' };
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : 30 * 60 * 1000;

  if (typeof options.spawnSync === 'function' && typeof options.spawn !== 'function') {
    const child = options.spawnSync(command, args, { env, windowsHide: true,
      stdio: 'inherit', encoding: 'utf8', timeout: timeoutMs });
    if (child.error) return { ok: false, code: 'DEV_CHILD_LAUNCH_FAILED',
      error_code: child.error.code || 'SPAWN_FAILED', recovery: recoverySummary };
    return { ok: true, code: 'DEV_CHILD_EXITED',
      exit_code: Number.isInteger(child.status) ? child.status : null,
      signal: child.signal || null, recovery: recoverySummary };
  }

  const spawnFn = options.spawn || cp.spawn;
  const intervalMs = options.monitorIntervalMs === undefined
    ? DEFAULT_RUN_MONITOR_INTERVAL_MS : Number(options.monitorIntervalMs);
  const shouldMonitor = autoRecover && options.monitor !== false &&
    recoverySummary.stopped_reason === null &&
    Number.isFinite(intervalMs) && intervalMs > 0;

  return new Promise(resolve => {
    let settled = false;
    let checkInFlight = null;
    let monitorStopped = false;
    let monitorTimer = null;
    let timeoutTimer = null;

    const stopMonitor = (reason) => {
      if (monitorStopped) return;
      monitorStopped = true;
      recoverySummary.monitor_active = false;
      if (monitorTimer !== null) {
        clearInterval(monitorTimer);
        monitorTimer = null;
      }
      if (reason && recoverySummary.stopped_reason === null)
        recoverySummary.stopped_reason = reason;
    };

    const clearAllTimers = (reason) => {
      stopMonitor(reason);
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
    };

    const finish = async (result) => {
      if (settled) return;
      settled = true;
      clearAllTimers('CHILD_EXITED');
      // A switch already issued must finish its verification or rollback.
      // Do not let a recovery outlive the command without observing its result.
      if (checkInFlight) await checkInFlight;
      resolve({ ...result, recovery: recoverySummary });
    };

    const runMonitorCheck = () => {
      if (settled || monitorStopped || checkInFlight) return;
      checkInFlight = Promise.resolve().then(() => recoveryFn({
        ...recoveryOptions, isCancelled: () => settled || monitorStopped
      })).then(result => {
        recordRecoverySummary(recoverySummary, result);
        if (settled) return;
        // An incomplete read-only connection proof never permits a switch.
        // Retry observation on the normal interval, but stop after three misses.
        if (recoverySummary.consecutive_unproven > 0 && recoverySummary.consecutive_unproven < 3) return;
        if (shouldStopMonitoringAfterRecovery(result))
          stopMonitor(result?.code || 'RECOVERY_MONITOR_STOPPED');
      }).catch(() => {
        recordRecoverySummary(recoverySummary, { ok: false, state: 'BLOCKED', code: 'RECOVERY_EXECUTION_FAILED', mutated: false });
        if (settled) return;
        stopMonitor('RECOVERY_EXECUTION_FAILED');
      }).finally(() => {
        checkInFlight = null;
      });
    };

    let child;
    try {
      child = spawnFn(command, args, { env, windowsHide: true, stdio: 'inherit' });
    } catch (error) {
      finish({ ok: false, code: 'DEV_CHILD_LAUNCH_FAILED', error_code: error?.code || 'SPAWN_FAILED' });
      return;
    }

    if (shouldMonitor) {
      recoverySummary.monitor_active = true;
      monitorTimer = setInterval(runMonitorCheck, intervalMs);
      if (typeof monitorTimer.unref === 'function') monitorTimer.unref();
    }

    timeoutTimer = setTimeout(() => {
      try { if (child && typeof child.kill === 'function') child.kill(); } catch {}
    }, timeoutMs);
    if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();

    child.once('error', error => {
      finish({ ok: false, code: 'DEV_CHILD_LAUNCH_FAILED', error_code: error?.code || 'SPAWN_FAILED' });
    });
    child.once('close', (exitCode, signal) => {
      finish({ ok: true, code: 'DEV_CHILD_EXITED',
        exit_code: Number.isInteger(exitCode) ? exitCode : null,
        signal: signal || null });
    });
  });
}

function normalizeServiceList(services) {
  if (services === undefined) return { ok: true, services: ['npm'], explicit: false };
  if (!Array.isArray(services) || !services.length) return { ok: false, code: 'DEV_SERVICE_TARGET_INVALID' };
  const unique = [];
  const seen = new Set();
  for (const serviceId of services) {
    if (typeof serviceId !== 'string' || !Object.hasOwn(DEV_SERVICE_TARGETS, serviceId))
      return { ok: false, code: 'DEV_SERVICE_TARGET_INVALID' };
    if (!seen.has(serviceId)) { seen.add(serviceId); unique.push(serviceId); }
  }
  return { ok: true, services: unique, explicit: true };
}

function acquireFileLock(lockPath, busyCode, failedCode) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  try {
    return { ok: true, fd: fs.openSync(lockPath, 'wx', 0o600) };
  } catch (error) {
    return { ok: false, code: error.code === 'EEXIST' ? busyCode : failedCode };
  }
}

function releaseFileLock(lockPath, fd) {
  try { fs.closeSync(fd); } catch {}
  try { fs.unlinkSync(lockPath); } catch {}
}

function readJsonEvents(filePath, unreadableCode) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { ok: true, events: Array.isArray(parsed?.events) ? parsed.events : [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, events: [] };
    return { ok: false, code: unreadableCode };
  }
}

function writeJsonEventsAtomic(filePath, nextObject) {
  const temp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(nextObject) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, filePath);
  } finally {
    try { fs.unlinkSync(temp); } catch {}
  }
}

function latestProbeStatus(dataRoot = DATA_ROOT, nowIso = new Date().toISOString()) {
  const file = path.join(dataRoot, PROBE_RELATIVE_PATH);
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    const record = Array.isArray(stored.events) ? stored.events.at(-1) : stored;
    if (!record || typeof record !== 'object') return { state: 'UNKNOWN', reason: 'PROBE_RECORD_EMPTY' };
    const observedAt = Date.parse(record.observed_at || '');
    const now = Date.parse(nowIso);
    if (!Number.isFinite(observedAt) || !Number.isFinite(now) || now < observedAt || now - observedAt > PROBE_MAX_AGE_MS)
      return { state: 'UNKNOWN', reason: 'NO_FRESH_DEVELOPMENT_EGRESS_PROBE', observed_at: record.observed_at || null };
    if (!['REACHABLE', 'UNREACHABLE', 'NOT_PROBED'].includes(record.state))
      return { state: 'UNKNOWN', reason: 'PROBE_RECORD_STATE_INVALID', observed_at: record.observed_at };
    return { state: record.state, reason: record.reason, observed_at: record.observed_at,
      probe_target: record.probe_target || DEV_SERVICE_TARGETS.npm.url, source: record.source || 'local development egress probe',
      ...(Array.isArray(record.requested_services) ? { requested_services: record.requested_services } : {}),
      ...(record.services && typeof record.services === 'object' ? { services: record.services } : {}) };
  } catch (error) {
    return { state: 'UNKNOWN', reason: error.code === 'ENOENT' ? 'NO_DEVELOPMENT_EGRESS_PROBE_RECORDED' : 'PROBE_RECORD_UNREADABLE' };
  }
}

function recordProbeObservation(dataRoot, observation, options = {}) {
  const now = options.now || (() => new Date().toISOString());
  const file = path.join(dataRoot, PROBE_RELATIVE_PATH);
  const lockPath = `${file}.lock`;
  const lock = acquireFileLock(lockPath, 'PROBE_RECORD_LOCKED', 'PROBE_RECORD_LOCK_FAILED');
  if (!lock.ok) return lock;
  try {
    const existing = readJsonEvents(file, 'PROBE_RECORD_UNREADABLE');
    if (!existing.ok) return existing;
    const events = existing.events;
    const last = events.at(-1);
    const observedAt = now();
    const event = {
      state: observation.state,
      reason: sanitizeErrorCode(observation.reason, 'PROBE_FAILED'),
      observed_at: observedAt,
      probe_target: observation.probe_target || DEV_SERVICE_TARGETS.npm.url,
      source: 'on-demand child using explicit dev-listener proxy',
      candidate_digest: observation.candidate_digest || null,
      ...(Array.isArray(observation.requested_services) ? { requested_services: observation.requested_services } : {}),
      ...(observation.services && typeof observation.services === 'object' ? { services: observation.services } : {})
    };
    const sameServices = JSON.stringify(last?.services || null) === JSON.stringify(event.services || null);
    if (options.forceFresh !== true && last && last.state === event.state && last.reason === event.reason &&
        last.candidate_digest === event.candidate_digest && sameServices &&
        Date.parse(event.observed_at) - Date.parse(last.observed_at) < PROBE_COOLDOWN_MS)
      return { ok: true, code: 'PROBE_EVENT_DEDUPLICATED', event: last };
    const next = { schema_version: 1, events: [...events, event].slice(-100) };
    writeJsonEventsAtomic(file, next);
    return { ok: true, code: 'PROBE_EVENT_RECORDED', event };
  } catch {
    return { ok: false, code: 'PROBE_RECORD_WRITE_FAILED' };
  } finally {
    releaseFileLock(lockPath, lock.fd);
  }
}

function lastProbeRecord(dataRoot = DATA_ROOT) {
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(dataRoot, PROBE_RELATIVE_PATH), 'utf8'));
    return Array.isArray(stored.events) ? stored.events.at(-1) || null : stored;
  } catch { return null; }
}

function stageVergeScript(snapshot, input, dataRoot = DATA_ROOT) {
  const planned = planDevListener(snapshot, input);
  if (!planned.ok) return { ok: false, code: planned.code, state: 'NOT_STAGED' };
  const directory = path.join(dataRoot, 'dev-proxy');
  const manifestPath = path.join(directory, 'verge-dev-listener.stage.json');
  if (fs.existsSync(manifestPath + '.refresh.lock'))
    return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_BUSY_NO_WRITE', state: 'NOT_STAGED' };
  const hash = crypto.createHash('sha256').update(planned.script, 'utf8').digest('hex');
  const manifest = { schema_version: 1, state: 'STAGED_NOT_INSTALLED', script_sha256: hash,
    observed_at: snapshot.observed_at, mihomo_version: snapshot.version, port: input.port,
    group_type: planned.scope.group_type, candidate_count: planned.scope.candidate_count,
    persistence: 'Clash Verge Rev profile Script editor',
    rollback: 'remove only this staged profile Script through Verge UI; restore the pre-edit Script snapshot if replacing existing content',
    installed: false, script: planned.script };
  const publicManifest = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'script'));
  try {
    fs.mkdirSync(directory, { recursive: true });
    try {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') return { ok: false, code: 'DEV_SCRIPT_STAGE_WRITE_FAILED', error_code: error.code || 'WRITE_FAILED' };
      const existing = readVergeScriptStage(dataRoot);
      if (existing.ok && existing.manifest.script_sha256 === hash)
        return { ok: true, code: 'DEV_SCRIPT_STAGE_ALREADY_PRESENT', manifest: publicManifest(existing.manifest) };
      return { ok: false, code: 'DEV_SCRIPT_STAGE_CONFLICT', state: 'NOT_OVERWRITTEN' };
    }
    return { ok: true, code: 'DEV_SCRIPT_STAGED_NOT_INSTALLED', manifest: publicManifest(manifest) };
  } catch (error) { return { ok: false, code: 'DEV_SCRIPT_STAGE_WRITE_FAILED', error_code: error.code || 'WRITE_FAILED' }; }
}

function readVergeScriptStage(dataRoot = DATA_ROOT) {
  const directory = path.join(dataRoot, 'dev-proxy');
  const manifestPath = path.join(directory, 'verge-dev-listener.stage.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const script = manifest.script;
    if (typeof script !== 'string') return { ok: false, code: 'DEV_SCRIPT_STAGE_INVALID' };
    const actual = crypto.createHash('sha256').update(script, 'utf8').digest('hex');
    if (manifest.schema_version !== 1 || manifest.script_sha256 !== actual)
      return { ok: false, code: 'DEV_SCRIPT_STAGE_HASH_MISMATCH' };
    return { ok: true, code: 'DEV_SCRIPT_STAGE_READBACK_OK', manifest, script };
  } catch (error) { return { ok: false, code: error.code === 'ENOENT' ? 'DEV_SCRIPT_STAGE_NOT_FOUND' : 'DEV_SCRIPT_STAGE_UNREADABLE' }; }
}

function refreshVergeScriptStage(snapshot, input, dataRoot = DATA_ROOT) {
  const directory = path.join(dataRoot, 'dev-proxy');
  const manifestPath = path.join(directory, 'verge-dev-listener.stage.json');
  const lockPath = manifestPath + '.refresh.lock';
  let lockFd;
  try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error.code === 'EEXIST'
    ? 'DEV_SCRIPT_STAGE_REFRESH_BUSY_NO_WRITE' : 'DEV_SCRIPT_STAGE_REFRESH_LOCK_FAILED_NO_WRITE' }; }
  let tempPath = null;
  try {
    const current = readVergeScriptStage(dataRoot);
    if (!current.ok) return { ok: false, code: current.code === 'DEV_SCRIPT_STAGE_NOT_FOUND'
      ? 'DEV_SCRIPT_STAGE_NOT_FOUND' : 'DEV_SCRIPT_STAGE_INVALID_NO_WRITE' };
    if (current.manifest.state !== 'STAGED_NOT_INSTALLED' || current.manifest.installed !== false)
      return { ok: false, code: 'DEV_SCRIPT_STAGE_NOT_PROVEN_UNINSTALLED_NO_WRITE' };
    const planned = planDevListener(snapshot, input);
    if (!planned.ok) return { ok: false, code: planned.code, state: 'NOT_REFRESHED' };
    const scriptHash = crypto.createHash('sha256').update(planned.script, 'utf8').digest('hex');
    if (current.manifest.script_sha256 === scriptHash)
      return { ok: true, code: 'DEV_SCRIPT_STAGE_ALREADY_CURRENT', manifest: {
        state: current.manifest.state, script_sha256: scriptHash, installed: false } };
    const originalBytes = fs.readFileSync(manifestPath);
    const originalRecordHash = crypto.createHash('sha256').update(originalBytes).digest('hex');
    const manifest = { schema_version: 1, state: 'STAGED_NOT_INSTALLED', script_sha256: scriptHash,
      observed_at: snapshot.observed_at, mihomo_version: snapshot.version, port: input.port,
      group_type: planned.scope.group_type, candidate_count: planned.scope.candidate_count,
      persistence: 'Clash Verge Rev profile Script editor',
      rollback: 'remove only this staged profile Script through Verge UI; restore the archived prior staged manifest if needed',
      installed: false, script: planned.script };
    const nonce = crypto.randomBytes(6).toString('hex');
    const archiveName = `verge-dev-listener.stage.${current.manifest.script_sha256}.${nonce}.archive.json`;
    const archivePath = path.join(directory, archiveName);
    tempPath = path.join(directory, `verge-dev-listener.stage.${nonce}.tmp`);
    const tempFd = fs.openSync(tempPath, 'wx', 0o600);
    try { fs.writeFileSync(tempFd, JSON.stringify(manifest, null, 2) + '\n', 'utf8'); fs.fsyncSync(tempFd); }
    finally { fs.closeSync(tempFd); }
    const beforeMove = readVergeScriptStage(dataRoot);
    if (!beforeMove.ok || beforeMove.manifest.script_sha256 !== current.manifest.script_sha256 ||
        crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex') !== originalRecordHash)
      return { ok: false, code: 'DEV_SCRIPT_STAGE_CHANGED_DURING_REFRESH_NO_WRITE' };
    fs.renameSync(manifestPath, archivePath);
    try { fs.renameSync(tempPath, manifestPath); tempPath = null; }
    catch (error) {
      try { fs.renameSync(archivePath, manifestPath); }
      catch { return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_RESTORE_FAILED', archive: archiveName }; }
      return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_RENAME_FAILED', error_code: error.code || 'RENAME_FAILED' };
    }
    const readback = readVergeScriptStage(dataRoot);
    if (!readback.ok || readback.manifest.script_sha256 !== scriptHash) {
      const failedPath = path.join(directory, `verge-dev-listener.stage.${nonce}.failed.json`);
      try {
        if (fs.existsSync(manifestPath)) fs.renameSync(manifestPath, failedPath);
        fs.renameSync(archivePath, manifestPath);
      } catch { return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_RESTORE_FAILED', archive: archiveName }; }
      return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_READBACK_FAILED_RESTORED', failed_candidate: path.basename(failedPath) };
    }
    return { ok: true, code: 'DEV_SCRIPT_STAGE_REFRESHED_NOT_INSTALLED', manifest: {
      state: readback.manifest.state, script_sha256: scriptHash, observed_at: readback.manifest.observed_at,
      mihomo_version: readback.manifest.mihomo_version, port: readback.manifest.port,
      group_type: readback.manifest.group_type || planned.scope.group_type,
      candidate_count: readback.manifest.candidate_count, installed: false }, archive: archiveName };
  } catch (error) {
    return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_FAILED', error_code: error.code || 'REFRESH_FAILED' };
  } finally {
    if (tempPath) { try { fs.unlinkSync(tempPath); } catch {} }
    try { fs.closeSync(lockFd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

function runSingleServiceProbe(serviceId, options = {}) {
  const target = DEV_SERVICE_TARGETS[serviceId];
  const spawnSync = options.spawnSync || cp.spawnSync;
  const node = options.node || process.execPath;
  const now = options.now || (() => new Date().toISOString());
  const script = `fetch(${JSON.stringify(target.url)},{signal:AbortSignal.timeout(15000)}).then(r=>process.stdout.write(JSON.stringify({status:r.status,ok:r.ok}))).catch(e=>process.stdout.write(JSON.stringify({error_code:e.name==='TimeoutError'?'PROBE_TIMEOUT':e.cause?.code||e.code||'FETCH_FAILED'})));`;
  const childEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'])
    if (typeof process.env[key] === 'string') childEnv[key] = process.env[key];
  Object.assign(childEnv, {
    HTTP_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`, HTTPS_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    http_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, https_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    NO_PROXY: '', no_proxy: ''
  });
  const startedMs = Date.now();
  const child = spawnSync(node, ['--use-env-proxy', '-e', script], { encoding: 'utf8', timeout: 18000,
    windowsHide: true, maxBuffer: 4096, env: childEnv });
  const latencyMs = Math.max(0, Date.now() - startedMs);
  let response = null;
  try { response = JSON.parse(String(child.stdout || '')); } catch {}
  const reachable = child.status === 0 && response?.ok === true && response?.status >= 200 && response?.status < 300;
  const reason = reachable ? 'HTTPS_PROBE_OK' : sanitizeErrorCode(response?.error_code || (child.error?.code ||
    (child.status === null ? 'PROBE_TIMEOUT_OR_SIGNAL' : `HTTP_STATUS_${response?.status || 'UNKNOWN'}`)), 'PROBE_FAILED');
  return {
    state: reachable ? 'REACHABLE' : 'UNREACHABLE',
    reason,
    status_code: Number.isInteger(response?.status) ? response.status : null,
    latency_ms: latencyMs,
    observed_at: now(),
    probe_target: target.url
  };
}

async function probeDevelopmentEgress(options = {}) {
  const normalized = normalizeServiceList(options.services);
  if (!normalized.ok) return { ok: false, code: normalized.code };
  const requestedServices = normalized.services;
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || (() => new Date().toISOString());
  const found = (options.discoverPipe || discoverMihomoPipe)();
  if (!found?.ok) {
    const reason = found?.code || 'MIHOMO_PIPE_NOT_FOUND';
    const services = normalized.explicit ? Object.fromEntries(requestedServices.map(id => [id,
      { state: 'NOT_PROBED', reason, status_code: null, latency_ms: null, observed_at: now(), probe_target: DEV_SERVICE_TARGETS[id].url }])) : undefined;
    return recordProbeObservation(dataRoot, { state: 'NOT_PROBED', reason,
      ...(normalized.explicit ? { requested_services: requestedServices, services } : {}) }, { now, forceFresh: options.forceFresh });
  }
  const snapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson, now, includePlanningData: true });
  const group = developmentGroupInfo(snapshot);
  const listenerConfig = snapshot.ok
    ? await resolveListenerEvidence(found.pipePath, snapshot, options)
    : { state: 'UNKNOWN', reason: snapshot.code };
  const listener = await connectLoopbackListener(options);
  if (!snapshot.ok || group.state !== 'CONFIGURED' || !isDevListenerProvenForProbe(listenerConfig) || listener !== true) {
    const reason = !snapshot.ok ? snapshot.code :
      group.state !== 'CONFIGURED' ? `DEV_GROUP_${group.state}` :
      !isDevListenerProvenForProbe(listenerConfig) ? `DEV_LISTENER_CONFIG_${listenerConfig.state}` : 'DEV_LISTENER_NOT_LISTENING';
    const services = normalized.explicit ? Object.fromEntries(requestedServices.map(id => [id,
      { state: 'NOT_PROBED', reason, status_code: null, latency_ms: null, observed_at: now(), probe_target: DEV_SERVICE_TARGETS[id].url }])) : undefined;
    return recordProbeObservation(dataRoot, { state: 'NOT_PROBED', reason, candidate_digest: group.candidate_digest,
      ...(normalized.explicit ? { requested_services: requestedServices, services } : {}) }, { now, forceFresh: options.forceFresh });
  }
  const previous = lastProbeRecord(dataRoot);
  const ageMs = Date.parse(now()) - Date.parse(previous?.observed_at || '');
  const coversRequested = requestedServices.every(id =>
    (previous?.services && Object.hasOwn(previous.services, id)) ||
    (!normalized.explicit && previous?.probe_target === DEV_SERVICE_TARGETS.npm.url));
  if (options.forceFresh !== true && previous?.candidate_digest === group.candidate_digest &&
      coversRequested && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < PROBE_COOLDOWN_MS)
    return { ok: true, code: 'PROBE_COOLDOWN_ACTIVE', event: previous };
  const serviceResults = {};
  for (const serviceId of requestedServices)
    serviceResults[serviceId] = runSingleServiceProbe(serviceId, options);
  const allReachable = requestedServices.every(id => serviceResults[id].state === 'REACHABLE');
  const firstFailure = requestedServices.map(id => serviceResults[id]).find(item => item.state !== 'REACHABLE');
  const aggregateReason = allReachable ? 'HTTPS_PROBE_OK' : (firstFailure?.reason || 'SERVICE_PROBE_FAILED');
  return recordProbeObservation(dataRoot, {
    state: allReachable ? 'REACHABLE' : 'UNREACHABLE',
    reason: aggregateReason,
    probe_target: DEV_SERVICE_TARGETS[requestedServices[0]].url,
    candidate_digest: group.candidate_digest,
    requested_services: requestedServices,
    services: serviceResults
  }, { now, forceFresh: options.forceFresh });
}

function rankHealthyCandidates(snapshot, options = {}) {
  const data = snapshot?.planning_data;
  if (!data || !Array.isArray(data.provider_members) || !Array.isArray(data.groups) || !Array.isArray(data.provider_leaves))
    return { ok: false, code: 'DEV_LISTENER_PROVIDER_DATA_UNAVAILABLE', candidates: [] };
  const observedAt = Date.parse(snapshot?.observed_at);
  if (!Number.isFinite(observedAt))
    return { ok: false, code: 'DEV_HEALTH_OBSERVATION_TIME_UNKNOWN', candidates: [] };
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : PROBE_MAX_AGE_MS;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) ? options.maxDelayMs : 5000;
  const source = options.source || 'urltest_or_fallback';
  const existingGroups = new Map(data.groups.map(group => [group.name, group]));
  const providerMembers = new Set(data.provider_members);
  let allowedPool;
  if (source === 'dev_group') {
    const devGroup = existingGroups.get(DEV_GROUP_NAME);
    allowedPool = new Set(Array.isArray(devGroup?.members) ? devGroup.members : []);
  } else {
    allowedPool = new Set(data.groups.filter(group => ['URLTest', 'Fallback'].includes(group.type))
      .flatMap(group => group.members));
  }
  const excludeNames = new Set(Array.isArray(options.excludeNames) ? options.excludeNames : []);
  const excludeHashes = new Set(Array.isArray(options.excludeHashes) ? options.excludeHashes : []);
  const leaves = new Map(data.provider_leaves.map(proxy => [proxy.name, proxy]));
  const candidates = [...providerMembers]
    .map(name => leaves.get(name))
    .filter(proxy => proxy &&
      !BLOCKED.has(proxy.name.toUpperCase()) &&
      !existingGroups.has(proxy.name) &&
      allowedPool.has(proxy.name) &&
      !excludeNames.has(proxy.name) &&
      !excludeHashes.has(shortHash(proxy.name)) &&
      Number.isFinite(proxy.last_delay_ms) && proxy.last_delay_ms > 0 && proxy.last_delay_ms < maxDelayMs &&
      Number.isFinite(Date.parse(proxy.last_delay_observed_at)) &&
      observedAt - Date.parse(proxy.last_delay_observed_at) >= 0 &&
      observedAt - Date.parse(proxy.last_delay_observed_at) <= maxAgeMs)
    .sort((a, b) => a.last_delay_ms - b.last_delay_ms || a.name.localeCompare(b.name));
  return { ok: true, candidates };
}

function isAccessDenialOrRateLimit(error) {
  const code = sanitizeErrorCode(error?.code, '');
  return code === 'HTTP_401' || code === 'HTTP_403' || code === 'HTTP_429';
}

function resolveEligibleRefreshLeaves(snapshot) {
  if (!snapshot || snapshot.ok !== true || snapshot.mode !== 'rule')
    return { ok: false, code: 'DEV_LISTENER_REQUIRES_VERIFIED_RULE_MODE' };
  const data = snapshot.planning_data;
  if (!data || !Array.isArray(data.provider_members) || !Array.isArray(data.groups) || !Array.isArray(data.provider_leaves))
    return { ok: false, code: 'DEV_LISTENER_PROVIDER_DATA_UNAVAILABLE' };

  const devMatches = data.groups.filter(group => group?.name === DEV_GROUP_NAME || group?.key === DEV_GROUP_NAME);
  if (devMatches.length > 0) {
    const details = inspectDevScopeDetails(snapshot);
    if (!details.ok) return { ok: false, code: `DEV_GROUP_${details.state}` };
    const listenerInfo = developmentListenerInfo(snapshot);
    if (listenerInfo.state === 'SHARED_REFERENCE')
      return { ok: false, code: 'DEV_LISTENER_CONFIG_SHARED_REFERENCE' };
    const leafCounts = new Map();
    for (const leaf of data.provider_leaves) {
      if (leaf && typeof leaf.name === 'string')
        leafCounts.set(leaf.name, (leafCounts.get(leaf.name) || 0) + 1);
    }
    const eligible = [...new Set(details.members)]
      .filter(name => leafCounts.get(name) === 1)
      .sort((a, b) => a.localeCompare(b));
    if (!eligible.length) return { ok: false, code: 'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE' };
    return { ok: true, source: 'dev_group', eligible_leaves: eligible };
  }

  if (data.dev_group_key_mismatch === true)
    return { ok: false, code: 'DEV_GROUP_AMBIGUOUS' };
  const referencedByGroup = hasSharedGroupReference(snapshot, data.groups);
  const referencedByRule = Number(data.dev_group_rule_refs || 0) > 0;
  if (referencedByGroup || referencedByRule)
    return { ok: false, code: 'DEV_GROUP_SHARED_REFERENCE' };
  const listenerInfo = developmentListenerInfo(snapshot);
  if (listenerInfo.state === 'SHARED_REFERENCE')
    return { ok: false, code: 'DEV_LISTENER_CONFIG_SHARED_REFERENCE' };

  const existingGroups = new Set(data.groups.map(group => group?.name).filter(name => typeof name === 'string'));
  const providerMembers = new Set(data.provider_members.filter(name => typeof name === 'string'));
  const leafCounts = new Map();
  for (const leaf of data.provider_leaves) {
    if (leaf && typeof leaf.name === 'string')
      leafCounts.set(leaf.name, (leafCounts.get(leaf.name) || 0) + 1);
  }
  const allowedPool = new Set(data.groups
    .filter(group => ['URLTest', 'Fallback'].includes(group?.type) && Array.isArray(group?.members))
    .flatMap(group => group.members)
    .filter(name => typeof name === 'string'));
  const eligible = [...allowedPool]
    .filter(name =>
      !BLOCKED.has(name.toUpperCase()) &&
      !existingGroups.has(name) &&
      providerMembers.has(name) &&
      leafCounts.get(name) === 1)
    .sort((a, b) => a.localeCompare(b));
  if (!eligible.length) return { ok: false, code: 'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE' };
  return { ok: true, source: 'urltest_or_fallback', eligible_leaves: eligible };
}

async function refreshCandidateDelays(pipePath, snapshot, options = {}) {
  const now = options.now || (() => new Date().toISOString());
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return { ok: false, code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID', snapshot: null,
      summary: { state: 'BLOCKED', code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID', applies: false, mutated: false, installed: false } };
  if (options.url !== undefined && options.url !== CANDIDATE_HEALTH_URL)
    return { ok: false, code: 'CANDIDATE_REFRESH_URL_OVERRIDE_FORBIDDEN', snapshot: null,
      summary: { state: 'BLOCKED', code: 'CANDIDATE_REFRESH_URL_OVERRIDE_FORBIDDEN', applies: false, mutated: false, installed: false } };

  const eligibility = resolveEligibleRefreshLeaves(snapshot);
  if (!eligibility.ok)
    return { ok: false, code: eligibility.code, snapshot: null,
      summary: { state: 'BLOCKED', code: eligibility.code, applies: false, mutated: false, installed: false } };

  const maxCandidates = Number.isFinite(options.maxCandidates)
    ? Math.min(MAX_CANDIDATE_REFRESH_COUNT, Math.max(1, Math.floor(options.maxCandidates)))
    : MAX_CANDIDATE_REFRESH_COUNT;
  const maxConcurrency = Number.isFinite(options.concurrency)
    ? Math.min(MAX_CANDIDATE_REFRESH_CONCURRENCY, Math.max(1, Math.floor(options.concurrency)))
    : MAX_CANDIDATE_REFRESH_CONCURRENCY;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) && options.maxDelayMs > 0
    ? Math.min(CANDIDATE_DELAY_TIMEOUT_MS, options.maxDelayMs)
    : CANDIDATE_DELAY_TIMEOUT_MS;
  const requestTimeoutMs = CANDIDATE_DELAY_TIMEOUT_MS + 1000;
  const request = options.getJson || getJson;

  const selected = eligibility.eligible_leaves.slice(0, maxCandidates);
  const truncatedCount = Math.max(0, eligibility.eligible_leaves.length - selected.length);
  const workerCount = Math.min(maxConcurrency, selected.length);

  const freshByName = new Map();
  let nextIndex = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let stoppedReason = null;
  let accessDeniedErrorCode = null;
  let latestMeasuredMs = Date.parse(snapshot.observed_at);
  if (!Number.isFinite(latestMeasuredMs)) latestMeasuredMs = -Infinity;

  const runWorker = async () => {
    while (true) {
      if (stoppedReason !== null) return;
      const index = nextIndex++;
      if (index >= selected.length) return;
      const leafName = selected[index];
      const endpoint = `/proxies/${encodeURIComponent(leafName)}/delay?url=${encodeURIComponent(CANDIDATE_HEALTH_URL)}&timeout=${CANDIDATE_DELAY_TIMEOUT_MS}`;
      try {
        const response = await request(pipePath, endpoint, requestTimeoutMs);
        const delay = response && typeof response === 'object' && !Array.isArray(response) ? response.delay : NaN;
        const measuredAt = now();
        const measuredMs = Date.parse(measuredAt);
        if (typeof delay === 'number' && Number.isFinite(delay) && delay > 0 && delay < maxDelayMs && Number.isFinite(measuredMs)) {
          freshByName.set(leafName, { last_delay_ms: delay, last_delay_observed_at: measuredAt });
          if (measuredMs > latestMeasuredMs) latestMeasuredMs = measuredMs;
        } else {
          failedCount++;
        }
      } catch (error) {
        failedCount++;
        if (isAccessDenialOrRateLimit(error)) {
          stoppedReason = 'HTTP_ACCESS_DENIED_OR_RATE_LIMITED';
          accessDeniedErrorCode = sanitizeErrorCode(error?.code, 'HTTP_ACCESS_DENIED');
          return;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  skippedCount = Math.max(0, selected.length - freshByName.size - failedCount);

  const completedAt = now();
  const completedMs = Date.parse(completedAt);
  const snapshotObservedAt = Number.isFinite(completedMs) && completedMs >= latestMeasuredMs
    ? completedAt
    : (Number.isFinite(latestMeasuredMs) ? new Date(latestMeasuredMs).toISOString() : snapshot.observed_at);

  const refreshedLeaves = snapshot.planning_data.provider_leaves.map(leaf => {
    const fresh = freshByName.get(leaf.name);
    if (fresh) return { ...leaf, last_delay_ms: fresh.last_delay_ms, last_delay_observed_at: fresh.last_delay_observed_at };
    return { ...leaf, last_delay_ms: null, last_delay_observed_at: '' };
  });
  const refreshedSnapshot = {
    ...snapshot,
    observed_at: snapshotObservedAt,
    planning_data: {
      ...snapshot.planning_data,
      provider_leaves: refreshedLeaves
    }
  };

  const summary = {
    state: stoppedReason ? 'BLOCKED' : (freshByName.size > 0 ? 'REFRESHED' : 'NO_FRESH_CANDIDATES'),
    source: eligibility.source,
    health_url: CANDIDATE_HEALTH_URL,
    timeout_ms: CANDIDATE_DELAY_TIMEOUT_MS,
    max_candidates: maxCandidates,
    concurrency: workerCount,
    eligible_count: eligibility.eligible_leaves.length,
    probed_count: freshByName.size + failedCount,
    fresh_count: freshByName.size,
    failed_count: failedCount,
    skipped_count: skippedCount,
    truncated_count: truncatedCount,
    observed_at: snapshotObservedAt,
    applies: false,
    mutated: false,
    installed: false,
    ...(stoppedReason ? { stopped_reason: stoppedReason, error_code: accessDeniedErrorCode } : {})
  };

  if (stoppedReason)
    return { ok: false, code: 'CANDIDATE_REFRESH_ACCESS_DENIED_OR_RATE_LIMITED', snapshot: refreshedSnapshot, summary };
  if (!freshByName.size)
    return { ok: false, code: 'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE', snapshot: refreshedSnapshot, summary };
  return { ok: true, code: 'CANDIDATE_REFRESH_VERIFIED', snapshot: refreshedSnapshot, summary };
}

function planDevListener(snapshot, input) {
  if (!snapshot || snapshot.ok !== true || snapshot.mode !== 'rule')
    return { ok: false, code: 'DEV_LISTENER_REQUIRES_VERIFIED_RULE_MODE' };
  if (snapshot.version !== 'v1.19.33') return { ok: false, code: 'MIHOMO_VERSION_NOT_VERIFIED' };
  const requestedGroupType = input?.group_type === undefined ? 'fallback' : String(input.group_type).toLowerCase();
  if (requestedGroupType !== 'fallback' && requestedGroupType !== 'selector')
    return { ok: false, code: 'DEV_GROUP_TYPE_UNSUPPORTED' };
  const groupName = DEV_GROUP_NAME;
  const listenerName = DEV_LISTENER_NAME;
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
  const ranked = rankHealthyCandidates(snapshot, { source: 'urltest_or_fallback' });
  if (!ranked.ok) return { ok: false, code: ranked.code };
  const candidates = ranked.candidates;
  if (!candidates.length) return { ok: false, code: 'DEV_HEALTHY_PROVIDER_CANDIDATES_UNAVAILABLE' };
  const names = candidates.map(proxy => proxy.name);
  const group = requestedGroupType === 'selector'
    ? { name: groupName, type: 'select', proxies: names }
    : { name: groupName, type: 'fallback', proxies: names,
      url: CANDIDATE_HEALTH_URL, interval: 60, 'max-failed-times': 2 };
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
      group_name: groupName, group_type: requestedGroupType, candidate_count: candidates.length,
      measured_delay_min_ms: candidates[0].last_delay_ms, measured_delay_max_ms: candidates.at(-1).last_delay_ms,
      excludes_direct_reject_global_and_unhealthy: true, profile_collision_guard: true },
    script };
}

function classifyDevProxyFault(context = {}) {
  if (context.pipeOk === false) return 'PIPE_UNAVAILABLE';
  if (context.snapshotOk === false) return 'API_QUERY_FAILED';
  if (context.groupState === 'NOT_CONFIGURED') return 'DEV_GROUP_MISSING';
  if (['AMBIGUOUS', 'SHARED_REFERENCE', 'UNSAFE_OR_EMPTY', 'UNSUPPORTED_GROUP_TYPE'].includes(context.groupState))
    return 'DEV_GROUP_UNSAFE';
  if (context.listenerState === 'NOT_CONFIGURED') return 'DEV_LISTENER_MISSING';
  if (['AMBIGUOUS', 'SHARED_REFERENCE', 'UNSAFE_CONFIGURATION'].includes(context.listenerState))
    return 'DEV_LISTENER_UNSAFE';
  if (context.listening === false) return 'DEV_LISTENER_NOT_LISTENING';
  if (context.postVerifyOk === false) return 'POST_SWITCH_VERIFICATION_FAILED';
  if (context.candidatesExhausted === true) return 'CANDIDATES_EXHAUSTED';
  if (context.scopedMutationUnavailable === true) return 'SCOPED_MUTATION_UNAVAILABLE';
  if (context.egressState === 'REACHABLE') return 'HEALTHY';
  if (context.egressState === 'UNREACHABLE') {
    const reasons = Object.values(context.serviceResults || {}).map(item => String(item?.reason || ''));
    if (reasons.some(r => r.includes('TIMEOUT') || r === 'AbortError')) return 'SERVICE_UNREACHABLE:TIMEOUT';
    if (reasons.some(r => /^HTTP_STATUS_/.test(r))) return 'SERVICE_UNREACHABLE:HTTP_ERROR';
    if (reasons.some(r => /ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|FETCH_FAILED/.test(r))) return 'SERVICE_UNREACHABLE:DNS_OR_CONNECT';
    return 'SERVICE_UNREACHABLE:UNKNOWN';
  }
  return 'UNKNOWN';
}

function sanitizeRecoveryEvent(event) {
  return {
    schema_version: 1,
    event_type: 'dev_proxy_recovery',
    state: event.state,
    code: event.code,
    mode: event.mode || 'UNKNOWN',
    fault_attribution: event.fault_attribution || 'UNKNOWN',
    observed_at: event.observed_at,
    mutated: event.mutated === null ? null : event.mutated === true,
    ...(event.mutation_state ? { mutation_state: event.mutation_state } : {}),
    ...(event.no_retry === true ? { no_retry: true } : {}),
    verified: event.verified === true,
    attempt: Number.isInteger(event.attempt) ? event.attempt : 0,
    max_attempts: MAX_RECOVERY_ATTEMPTS,
    ...(event.next_retry_at ? { next_retry_at: event.next_retry_at } : {}),
    ...(event.rollback_state ? { rollback_state: event.rollback_state } : {}),
    ...(event.candidate_digest ? { candidate_digest: event.candidate_digest } : {}),
    ...(event.candidate_hash ? { candidate_hash: event.candidate_hash } : {}),
    ...(event.previous_member_hash ? { previous_member_hash: event.previous_member_hash } : {}),
    ...(Number.isInteger(event.candidate_count) ? { candidate_count: event.candidate_count } : {}),
    ...(event.stage_state ? { stage_state: event.stage_state } : {}),
    ...(event.stage_sha256 ? { stage_sha256: event.stage_sha256 } : {}),
    ...(event.services && typeof event.services === 'object' ? { services: event.services } : {})
  };
}

function summarizeRecoveryWindow(events, nowMs) {
  let resetIndex = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.state === 'HEALTHY') { resetIndex = i; break; }
  }
  const activeEvents = events.slice(resetIndex + 1).filter(event => {
    const ts = Date.parse(event?.observed_at || '');
    return Number.isFinite(ts) && nowMs >= ts && nowMs - ts <= RECOVERY_WINDOW_MS;
  });
  const attempts = activeEvents.filter(event => event?.mutated === true || event?.code === 'SCOPED_SWITCH_FAILED');
  const lastAttempt = attempts.at(-1) || null;
  const failedCandidateHashes = [...new Set(attempts
    .filter(event => event?.verified !== true && typeof event?.candidate_hash === 'string')
    .map(event => event.candidate_hash))];
  return { attempts_in_window: attempts.length, last_attempt: lastAttempt, failed_candidate_hashes: failedCandidateHashes };
}

function latestRecoveryStatus(dataRoot = DATA_ROOT, nowIso = new Date().toISOString()) {
  const file = path.join(dataRoot, RECOVERY_RELATIVE_PATH);
  const existing = readJsonEvents(file, 'RECOVERY_RECORD_UNREADABLE');
  if (!existing.ok) return { state: 'UNKNOWN', reason: existing.code };
  if (!existing.events.length) return { state: 'UNKNOWN', reason: 'NO_RECOVERY_EVENT_RECORDED', attempts_in_window: 0, max_attempts: MAX_RECOVERY_ATTEMPTS };
  const last = existing.events.at(-1);
  const nowMs = Date.parse(nowIso);
  const observedMs = Date.parse(last?.observed_at || '');
  if (!Number.isFinite(nowMs) || !Number.isFinite(observedMs) || nowMs < observedMs)
    return { state: 'UNKNOWN', reason: 'RECOVERY_OBSERVATION_TIME_INVALID', observed_at: last?.observed_at || null };
  const windowSummary = summarizeRecoveryWindow(existing.events, nowMs);
  return {
    state: last.state,
    code: last.code,
    mode: last.mode || 'UNKNOWN',
    fault_attribution: last.fault_attribution || 'UNKNOWN',
    observed_at: last.observed_at,
    mutated: last.mutated === true,
    verified: last.verified === true,
    attempts_in_window: windowSummary.attempts_in_window,
    max_attempts: MAX_RECOVERY_ATTEMPTS,
    ...(last.rollback_state ? { rollback_state: last.rollback_state } : {}),
    ...(last.stage_state ? { stage_state: last.stage_state } : {})
  };
}

async function switchDevGroupSelector(pipePath, targetCandidate, options = {}) {
  if (typeof pipePath !== 'string' || !PIPE.test(pipePath))
    return { ok: false, code: 'MIHOMO_PRODUCTION_PIPE_ID_INVALID' };
  const endpoint = `/proxies/${DEV_GROUP_NAME}`;
  const put = options.putJson || putJson;
  const get = options.getJson || getJson;
  try {
    await put(pipePath, endpoint, { name: targetCandidate });
  } catch (error) {
    return { ok: false, code: 'SCOPED_PUT_FAILED', error_code: sanitizeErrorCode(error?.code, 'PUT_FAILED') };
  }
  let readback;
  try {
    readback = await get(pipePath, endpoint);
  } catch (error) {
    return { ok: false, code: 'SCOPED_READBACK_FAILED', error_code: sanitizeErrorCode(error?.code, 'READBACK_FAILED') };
  }
  const valid = readback && typeof readback === 'object' &&
    readback.name === DEV_GROUP_NAME &&
    String(readback.type || '').toLowerCase() === 'selector' &&
    Array.isArray(readback.all) && readback.all.includes(targetCandidate) &&
    readback.now === targetCandidate;
  if (!valid) return { ok: false, code: 'SCOPED_READBACK_MISMATCH' };
  return { ok: true, code: 'SCOPED_SWITCH_VERIFIED' };
}

function readStagedMetadata(dataRoot) {
  const stage = readVergeScriptStage(dataRoot);
  if (!stage.ok) return {};
  return {
    stage_state: stage.manifest.state,
    stage_sha256: stage.manifest.script_sha256,
    stage_installed: stage.manifest.installed === true,
    stage_group_type: stage.manifest.group_type || 'fallback'
  };
}

async function recoverDevelopmentProxy(options = {}) {
  const normalized = normalizeServiceList(options.services === undefined ? ['npm', 'github'] : options.services);
  if (!normalized.ok) return { ok: false, code: normalized.code, state: 'BLOCKED', mutated: false };
  const requestedServices = normalized.services;
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || (() => new Date().toISOString());
  const apply = options.apply === true;
  const stageMeta = readStagedMetadata(dataRoot);

  const recordRecovery = (eventPayload) => {
    const file = path.join(dataRoot, RECOVERY_RELATIVE_PATH);
    const lockPath = `${file}.lock`;
    const lock = acquireFileLock(lockPath, 'RECOVERY_RECORD_LOCKED', 'RECOVERY_RECORD_LOCK_FAILED');
    if (!lock.ok) return lock;
    try {
      const existing = readJsonEvents(file, 'RECOVERY_RECORD_UNREADABLE');
      if (!existing.ok) return existing;
      const sanitized = sanitizeRecoveryEvent(eventPayload);
      writeJsonEventsAtomic(file, { schema_version: 1, events: [...existing.events, sanitized].slice(-100) });
      return { ok: true, event: sanitized };
    } catch {
      return { ok: false, code: 'RECOVERY_RECORD_WRITE_FAILED' };
    } finally {
      releaseFileLock(lockPath, lock.fd);
    }
  };

  const found = (options.discoverPipe || discoverMihomoPipe)();
  if (!found?.ok) {
    const fault = classifyDevProxyFault({ pipeOk: false });
    const result = {
      ok: false, code: found?.code || 'MIHOMO_PIPE_NOT_FOUND', state: 'BLOCKED', mode: 'UNAVAILABLE',
      fault_attribution: fault, observed_at: now(), mutated: false, verified: false, ...stageMeta
    };
    if (apply) recordRecovery(result);
    return result;
  }

  const snapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson, now, includePlanningData: true });
  if (!snapshot.ok) {
    const fault = classifyDevProxyFault({ pipeOk: true, snapshotOk: false });
    const result = {
      ok: false, code: snapshot.code, state: 'BLOCKED', mode: 'UNAVAILABLE',
      fault_attribution: fault, observed_at: now(), mutated: false, verified: false, ...stageMeta
    };
    if (apply) recordRecovery(result);
    return result;
  }

  const scopeDetails = inspectDevScopeDetails(snapshot);
  const listenerConfig = await resolveListenerEvidence(found.pipePath, snapshot, options);
  const listening = await connectLoopbackListener(options);

  const listenerAllowsProbe = isDevListenerProvenForProbe(listenerConfig);
  const listenerAllowsMutation = isDevListenerProvenForMutation(listenerConfig);
  const listenerReady = apply ? listenerAllowsMutation : listenerAllowsProbe;

  if (!scopeDetails.ok || !listenerReady || listening !== true) {
    const code = !scopeDetails.ok ? `DEV_GROUP_${scopeDetails.state}` :
      !listenerReady ? `DEV_LISTENER_CONFIG_${listenerConfig.state}` : 'DEV_LISTENER_NOT_LISTENING';
    const fault = classifyDevProxyFault({
      pipeOk: true, snapshotOk: true,
      groupState: scopeDetails.state,
      listenerState: listenerConfig.state,
      listening
    });
    const result = {
      ok: false, code, state: 'BLOCKED',
      mode: scopeDetails.group_type === 'selector' ? 'SELECTOR_RECOVERY' :
        scopeDetails.group_type === 'fallback' ? 'NATIVE_FALLBACK_ONLY' : 'UNCONFIGURED',
      fault_attribution: fault, observed_at: now(), mutated: false, verified: false,
      ...(listenerConfig.reason ? { listener_reason: listenerConfig.reason } : {}),
      ...(listenerConfig.evidence_source ? { listener_evidence_source: listenerConfig.evidence_source } : {}),
      ...(listenerConfig.connection_proof ? { listener_connection_proof: listenerConfig.connection_proof } : {}),
      ...stageMeta
    };
    if (apply) recordRecovery(result);
    return result;
  }

  const mode = scopeDetails.group_type === 'selector' ? 'SELECTOR_RECOVERY' : 'NATIVE_FALLBACK_ONLY';
  if (apply) {
    const prior = readJsonEvents(path.join(dataRoot, RECOVERY_RELATIVE_PATH), 'RECOVERY_RECORD_UNREADABLE');
    if (!prior.ok) return { ok: false, code: prior.code, state: 'BLOCKED', mode, mutated: false, verified: false };
    const lastHealthy = prior.events.findLastIndex(event => event?.state === 'HEALTHY');
    if (prior.events.slice(lastHealthy + 1).some(event => ['UNKNOWN', 'PENDING'].includes(event?.mutation_state)))
      return { ok: false, code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN', state: 'BLOCKED', mode,
        mutated: null, mutation_state: 'UNKNOWN', no_retry: true, verified: false };
  }
  const probeResult = await probeDevelopmentEgress({
    ...options, dataRoot, services: requestedServices, forceFresh: true
  });
  if (!probeResult.ok) {
    return {
      ok: false, code: probeResult.code, state: 'BLOCKED', mode,
      fault_attribution: 'UNKNOWN', observed_at: now(), mutated: false, verified: false
    };
  }
  const serviceResults = probeResult.event?.services || null;
  if (probeResult.event?.state === 'REACHABLE') {
    const healthyEvent = {
      ok: true, code: 'DEV_PROXY_HEALTHY', state: 'HEALTHY', mode,
      fault_attribution: 'HEALTHY', observed_at: now(), mutated: false, verified: true,
      attempt: 0, candidate_digest: scopeDetails.candidate_digest,
      candidate_count: scopeDetails.member_count, services: serviceResults
    };
    if (apply) recordRecovery(healthyEvent);
    return healthyEvent;
  }

  // Access denials and rate limits must never trigger proxy rotation.
  if (serviceResults && Object.values(serviceResults).some(result =>
    Number.isInteger(result?.status_code) && result.status_code >= 400 && result.status_code < 500)) {
    const denied = { ok: false, code: 'DEV_SERVICE_ACCESS_DENIED_NO_SWITCH', state: 'BLOCKED',
      mode, fault_attribution: 'SERVICE_ACCESS_DENIED', observed_at: now(),
      mutated: false, verified: false, services: serviceResults };
    if (apply) recordRecovery(denied);
    return denied;
  }

  const egressFault = classifyDevProxyFault({
    pipeOk: true, snapshotOk: true, groupState: scopeDetails.state,
    listenerState: listenerConfig.state, listening: true,
    egressState: probeResult.event?.state || 'UNKNOWN', serviceResults
  });

  if (options.transportOnly === true &&
      (!['SERVICE_UNREACHABLE:TIMEOUT', 'SERVICE_UNREACHABLE:DNS_OR_CONNECT'].includes(egressFault) ||
       Object.values(serviceResults || {}).some(item =>
         item?.state !== 'REACHABLE' && !/^(?:PROBE_TIMEOUT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/.test(item?.reason || ''))))
    return { ok: false, code: 'DEV_SERVICE_FAILURE_NOT_TRANSPORT_NO_SWITCH', state: 'BLOCKED', mode,
      fault_attribution: egressFault, observed_at: now(), mutated: false, verified: false, services: serviceResults };

  if (scopeDetails.group_type === 'fallback') {
    const rankedFallback = rankHealthyCandidates(snapshot, { source: 'dev_group' });
    const result = {
      ok: false, code: 'DEV_FALLBACK_PINNING_REFUSED', state: 'NATIVE_FALLBACK_ONLY',
      mode: 'NATIVE_FALLBACK_ONLY', fault_attribution: egressFault,
      observed_at: now(), mutated: false, verified: false,
      candidate_digest: scopeDetails.candidate_digest,
      candidate_count: rankedFallback.candidates.length,
      services: serviceResults
    };
    if (apply) recordRecovery(result);
    return result;
  }

  if (scopeDetails.group_type !== 'selector') {
    return {
      ok: false, code: 'DEV_GROUP_TYPE_UNSUPPORTED', state: 'BLOCKED', mode: 'UNSUPPORTED',
      fault_attribution: 'DEV_GROUP_UNSAFE', observed_at: now(), mutated: false, verified: false,
      services: serviceResults
    };
  }

  if (!apply) {
    const rankedDryRun = rankHealthyCandidates(snapshot, {
      source: 'dev_group',
      excludeNames: scopeDetails.current_member ? [scopeDetails.current_member] : []
    });
    return {
      ok: false, code: 'SCOPED_MUTATION_OPT_IN_REQUIRED', state: 'BLOCKED', mode: 'SELECTOR_DRY_RUN',
      fault_attribution: egressFault, observed_at: now(), mutated: false, verified: false,
      candidate_digest: scopeDetails.candidate_digest,
      candidate_count: rankedDryRun.candidates.length,
      previous_member_hash: scopeDetails.current_member_hash,
      ...(rankedDryRun.candidates[0] ? { candidate_hash: shortHash(rankedDryRun.candidates[0].name) } : {}),
      services: serviceResults
    };
  }

  const recoveryFile = path.join(dataRoot, RECOVERY_RELATIVE_PATH);
  const recoveryLockPath = `${recoveryFile}.lock`;
  const lock = acquireFileLock(recoveryLockPath, 'RECOVERY_RECORD_LOCKED', 'RECOVERY_RECORD_LOCK_FAILED');
  if (!lock.ok) return { ok: false, code: lock.code, state: 'BLOCKED', mode, mutated: false, verified: false };

  let switchStarted = false;
  try {
    const existing = readJsonEvents(recoveryFile, 'RECOVERY_RECORD_UNREADABLE');
    if (!existing.ok) return { ok: false, code: existing.code, state: 'BLOCKED', mode, mutated: false, verified: false };
    const nowIso = now();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs))
      return { ok: false, code: 'RECOVERY_OBSERVATION_TIME_INVALID', state: 'BLOCKED', mode, mutated: false, verified: false };

    const lastHealthyIndex = existing.events.findLastIndex(event => event?.state === 'HEALTHY');
    if (existing.events.slice(lastHealthyIndex + 1).some(event => ['UNKNOWN', 'PENDING'].includes(event?.mutation_state)))
      return { ok: false, code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN', state: 'BLOCKED', mode,
        mutated: null, mutation_state: 'UNKNOWN', no_retry: true, verified: false };
    const windowSummary = summarizeRecoveryWindow(existing.events, nowMs);
    if (windowSummary.last_attempt) {
      const lastAttemptMs = Date.parse(windowSummary.last_attempt.observed_at || '');
      if (Number.isFinite(lastAttemptMs) && nowMs >= lastAttemptMs && nowMs - lastAttemptMs < RECOVERY_DEBOUNCE_MS) {
        return {
          ok: false, code: 'RECOVERY_DEBOUNCED', state: 'DEBOUNCED', mode,
          fault_attribution: egressFault, observed_at: nowIso, mutated: false, verified: false,
          attempt: windowSummary.attempts_in_window, max_attempts: MAX_RECOVERY_ATTEMPTS,
          next_retry_at: new Date(lastAttemptMs + RECOVERY_DEBOUNCE_MS).toISOString(),
          services: serviceResults
        };
      }
    }

    if (windowSummary.attempts_in_window >= MAX_RECOVERY_ATTEMPTS) {
      const exhausted = sanitizeRecoveryEvent({
        state: 'BLOCKED', code: 'RECOVERY_BUDGET_EXHAUSTED', mode,
        fault_attribution: egressFault, observed_at: nowIso, mutated: false, verified: false,
        attempt: windowSummary.attempts_in_window, candidate_digest: scopeDetails.candidate_digest,
        services: serviceResults
      });
      writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, exhausted].slice(-100) });
      return { ok: false, ...exhausted };
    }

    const ranked = rankHealthyCandidates(snapshot, {
      source: 'dev_group',
      excludeNames: scopeDetails.current_member ? [scopeDetails.current_member] : [],
      excludeHashes: windowSummary.failed_candidate_hashes
    });
    if (!ranked.ok || !ranked.candidates.length) {
      const exhaustedCandidates = sanitizeRecoveryEvent({
        state: 'BLOCKED', code: 'DEV_HEALTHY_CANDIDATES_EXHAUSTED', mode,
        fault_attribution: classifyDevProxyFault({ pipeOk: true, snapshotOk: true, groupState: scopeDetails.state,
          listenerState: listenerConfig.state, listening: true, candidatesExhausted: true }),
        observed_at: nowIso, mutated: false, verified: false,
        attempt: windowSummary.attempts_in_window, candidate_digest: scopeDetails.candidate_digest,
        candidate_count: 0, services: serviceResults
      });
      writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, exhaustedCandidates].slice(-100) });
      return { ok: false, ...exhaustedCandidates };
    }

    const targetCandidate = ranked.candidates[0].name;
    const targetHash = shortHash(targetCandidate);
    const previousMember = scopeDetails.current_member;
    const validMemberSet = new Set(scopeDetails.members);
    const attemptNumber = windowSummary.attempts_in_window + 1;

    const freshSnapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson, now, includePlanningData: true });
    const freshScope = inspectDevScopeDetails(freshSnapshot);
    const freshListener = freshSnapshot.ok
      ? await resolveListenerEvidence(found.pipePath, freshSnapshot, options)
      : { state: 'UNKNOWN', other_listener_refs_verified: false };
    if (!freshSnapshot.ok || !freshScope.ok || freshScope.group_type !== 'selector' ||
        freshScope.candidate_digest !== scopeDetails.candidate_digest ||
        freshScope.current_member !== previousMember || !freshScope.members.includes(targetCandidate) ||
        !isDevListenerProvenForMutation(freshListener))
      return { ok: false, code: 'DEV_PROXY_SCOPE_CHANGED_NO_SWITCH', state: 'BLOCKED', mode,
        mutated: false, verified: false };

    if (typeof options.isCancelled === 'function' && options.isCancelled())
      return { ok: false, code: 'DEV_COMMAND_ENDED_NO_SWITCH', state: 'CANCELLED', mode,
        mutated: false, verified: false };

    // Persist intent before a write. A crash or failed readback must not trigger another switch.
    const pending = sanitizeRecoveryEvent({
      state: 'BLOCKED', code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN', mode,
      fault_attribution: egressFault, observed_at: now(), mutated: null,
      mutation_state: 'PENDING', no_retry: true, verified: false,
      attempt: attemptNumber, candidate_digest: scopeDetails.candidate_digest,
      candidate_hash: targetHash, previous_member_hash: scopeDetails.current_member_hash
    });
    writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, pending].slice(-100) });
    switchStarted = true;
    const switched = await switchDevGroupSelector(found.pipePath, targetCandidate, options);
    if (!switched.ok) {
      const failedSwitch = sanitizeRecoveryEvent({
        state: 'BLOCKED', code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN', mode,
        fault_attribution: egressFault, observed_at: now(), mutated: null,
        mutation_state: 'UNKNOWN', no_retry: true, verified: false,
        attempt: attemptNumber, candidate_digest: scopeDetails.candidate_digest,
        candidate_hash: targetHash, previous_member_hash: scopeDetails.current_member_hash,
        candidate_count: ranked.candidates.length, services: serviceResults
      });
      writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, failedSwitch].slice(-100) });
      return { ok: false, ...failedSwitch };
    }

    const postProbe = await probeDevelopmentEgress({
      ...options, dataRoot, services: requestedServices, forceFresh: true
    });
    const postServices = postProbe.event?.services || null;
    if (postProbe.ok && postProbe.event?.state === 'REACHABLE') {
      const recovered = sanitizeRecoveryEvent({
        state: 'RECOVERED', code: 'DEV_PROXY_RECOVERED_VERIFIED', mode,
        fault_attribution: 'HEALTHY', observed_at: now(), mutated: true, verified: true,
        attempt: attemptNumber, rollback_state: 'NOT_NEEDED',
        candidate_digest: scopeDetails.candidate_digest, candidate_hash: targetHash,
        previous_member_hash: scopeDetails.current_member_hash,
        candidate_count: ranked.candidates.length, services: postServices
      });
      writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, recovered].slice(-100) });
      return { ok: true, ...recovered };
    }

    let rollbackState = 'NOT_AVAILABLE';
    if (previousMember && previousMember !== targetCandidate && validMemberSet.has(previousMember)) {
      const rolledBack = await switchDevGroupSelector(found.pipePath, previousMember, options);
      rollbackState = rolledBack.ok ? 'ATTEMPTED_OK' : 'ATTEMPTED_FAILED';
    }
    const failedVerify = sanitizeRecoveryEvent({
      state: 'BLOCKED', code: 'POST_SWITCH_VERIFICATION_FAILED', mode,
      fault_attribution: 'POST_SWITCH_VERIFICATION_FAILED', observed_at: now(),
      mutated: true, verified: false, attempt: attemptNumber, rollback_state: rollbackState,
      candidate_digest: scopeDetails.candidate_digest, candidate_hash: targetHash,
      previous_member_hash: scopeDetails.current_member_hash,
      candidate_count: ranked.candidates.length, services: postServices
    });
    writeJsonEventsAtomic(recoveryFile, { schema_version: 1, events: [...existing.events, failedVerify].slice(-100) });
    return { ok: false, ...failedVerify };
  } catch {
    if (switchStarted) return { ok: false, code: 'SCOPED_SWITCH_OUTCOME_UNKNOWN', state: 'BLOCKED', mode,
      mutated: null, mutation_state: 'UNKNOWN', no_retry: true, verified: false };
    return { ok: false, code: 'RECOVERY_EXECUTION_FAILED', state: 'BLOCKED', mode, mutated: false, verified: false };
  } finally {
    releaseFileLock(recoveryLockPath, lock.fd);
  }
}

module.exports = { CANDIDATE_DELAY_TIMEOUT_MS, CANDIDATE_HEALTH_URL, DEFAULT_RUN_MONITOR_INTERVAL_MS,
  DEV_LISTENER_PORT, DEV_SERVICE_TARGETS,
  MAX_CANDIDATE_REFRESH_CONCURRENCY, MAX_CANDIDATE_REFRESH_COUNT, classifyDevProxyFault, developmentListenerInfo,
  discoverMihomoPipe, inspectMihomo, latestProbeStatus, latestRecoveryStatus, planDevListener, probeDevelopmentEgress,
  parseEffectiveVergeListeners, proveLoopbackListenerViaConnection, putJson, rankHealthyCandidates, readMihomoPanelStatus, readVergeScriptStage,
  recordProbeObservation, recoverDevelopmentProxy, refreshCandidateDelays, refreshVergeScriptStage,
  resolveListenerEvidence, runDevelopmentCommand, stageVergeScript, verifyOwnConnectionProof };
