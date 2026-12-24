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
const DEV_LISTENER_PORT = 17897;
const BLOCKED = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'COMPATIBLE', 'PASS', 'BLOCK', 'DROP']);
const PROBE_RELATIVE_PATH = path.join('health', 'dev-proxy-egress.json');
const PROBE_MAX_AGE_MS = 5 * 60 * 1000;
const PROBE_COOLDOWN_MS = 60 * 1000;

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

function planningData(proxies, providerResult, config) {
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
  const listeners = Array.isArray(config?.listeners) ? config.listeners.map(listener => ({
    name: String(listener?.name || ''), port: Number(listener?.port), listen: String(listener?.listen || ''),
    proxy: String(listener?.proxy || '')
  })) : [];
  return { provider_members: members, groups, provider_leaves: leaves, listeners };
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
      ...(options.includePlanningData === true ? { planning_data: planningData(proxies.proxies, providerResults[0], config) } : {}) };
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
  const listenerConfig = developmentListenerInfo(snapshot);
  const dataRoot = options.dataRoot || DATA_ROOT;
  return { state: 'OBSERVED', version: snapshot.version, mode: snapshot.mode,
    group_count: snapshot.group_summary.groups_total,
    provider_count: snapshot.proxy_providers.state === 'OBSERVED' ? snapshot.proxy_providers.count : null,
    provider_state: snapshot.proxy_providers.state,
    development_group_count: snapshot.group_summary.development_group_count,
    development_group_state: snapshot.group_summary.development_group_count > 0 ? 'CONFIGURED' : 'NOT_CONFIGURED',
    development_listener: { port: DEV_LISTENER_PORT, ...listener, config_state: listenerConfig.state,
      process_identity: 'UNKNOWN' },
    external_connectivity: latestProbeStatus(dataRoot, snapshot.observed_at),
    observed_at: snapshot.observed_at, source: 'Mihomo named-pipe read-only API + bounded loopback TCP connect' };
}

function developmentGroupInfo(snapshot) {
  const groups = snapshot?.planning_data?.groups;
  if (!Array.isArray(groups)) return { state: 'UNKNOWN', reason: 'GROUP_DATA_UNAVAILABLE' };
  const matches = groups.filter(group => group?.name === 'MAL-DEV-PROXY');
  if (matches.length !== 1) return { state: matches.length ? 'AMBIGUOUS' : 'NOT_CONFIGURED', member_count: 0 };
  const group = matches[0];
  const members = Array.isArray(group.members) ? group.members.filter(name => typeof name === 'string') : [];
  const providerMembers = new Set(snapshot.planning_data.provider_members || []);
  const providerLeaves = new Set((snapshot.planning_data.provider_leaves || []).map(item => item.name));
  const safe = members.length > 0 && members.every(name => !BLOCKED.has(name.toUpperCase()) &&
    !groups.some(candidate => candidate.name === name) && providerMembers.has(name) && providerLeaves.has(name)) &&
    String(group.type).toLowerCase() === 'fallback';
  return { state: safe ? 'CONFIGURED' : 'UNSAFE_OR_EMPTY', member_count: members.length,
    candidate_digest: crypto.createHash('sha256').update([...members].sort().join('\n')).digest('hex') };
}

function developmentListenerInfo(snapshot) {
  const listeners = snapshot?.planning_data?.listeners;
  if (!Array.isArray(listeners)) return { state: 'UNKNOWN', reason: 'LISTENER_CONFIG_UNAVAILABLE' };
  const matches = listeners.filter(item => item?.name === 'mal-dev-loopback');
  if (!matches.length) return { state: 'NOT_CONFIGURED' };
  if (matches.length !== 1) return { state: 'AMBIGUOUS' };
  const item = matches[0];
  if (item.port !== DEV_LISTENER_PORT || item.listen !== '127.0.0.1' || item.proxy !== 'MAL-DEV-PROXY')
    return { state: 'UNSAFE_CONFIGURATION' };
  return { state: 'CONFIGURED' };
}

async function runDevelopmentCommand(command, args = [], options = {}) {
  if (typeof command !== 'string' || !command.trim() || !Array.isArray(args) || args.some(arg => typeof arg !== 'string'))
    return { ok: false, code: 'DEV_COMMAND_ARGUMENTS_INVALID' };
  const found = (options.discoverPipe || discoverMihomoPipe)();
  if (!found?.ok) return { ok: false, code: found?.code || 'MIHOMO_PIPE_NOT_FOUND' };
  const snapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson,
    now: options.now || (() => new Date().toISOString()), includePlanningData: true });
  const group = developmentGroupInfo(snapshot);
  const listenerConfig = developmentListenerInfo(snapshot);
  if (!snapshot.ok || group.state !== 'CONFIGURED' || listenerConfig.state !== 'CONFIGURED')
    return { ok: false, code: !snapshot.ok ? snapshot.code : group.state !== 'CONFIGURED'
      ? `DEV_GROUP_${group.state}` : `DEV_LISTENER_CONFIG_${listenerConfig.state}` };
  const connect = options.connect || ((host, port, done) => {
    const net = require('node:net');
    const socket = new net.Socket();
    let settled = false;
    const finish = value => { if (!settled) { settled = true; socket.destroy(); done(value); } };
    socket.setTimeout(500); socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false)); socket.once('error', () => finish(false)); socket.connect(port, host);
  });
  const listening = await new Promise(resolve => { try { connect('127.0.0.1', DEV_LISTENER_PORT, resolve); } catch { resolve(false); } });
  if (listening !== true) return { ok: false, code: 'DEV_LISTENER_NOT_LISTENING' };
  const env = { ...process.env, HTTP_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    HTTPS_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`, ALL_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    http_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, https_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
    all_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'localhost,127.0.0.1,::1', NODE_USE_ENV_PROXY: '1' };
  const child = (options.spawnSync || cp.spawnSync)(command, args, { env, windowsHide: true,
    stdio: 'inherit', encoding: 'utf8', timeout: options.timeoutMs || 30 * 60 * 1000 });
  if (child.error) return { ok: false, code: 'DEV_CHILD_LAUNCH_FAILED', error_code: child.error.code || 'SPAWN_FAILED' };
  return { ok: true, code: 'DEV_CHILD_EXITED', exit_code: Number.isInteger(child.status) ? child.status : null,
    signal: child.signal || null };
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
      probe_target: record.probe_target || 'https://registry.npmjs.org/-/ping', source: record.source || 'local development egress probe' };
  } catch (error) {
    return { state: 'UNKNOWN', reason: error.code === 'ENOENT' ? 'NO_DEVELOPMENT_EGRESS_PROBE_RECORDED' : 'PROBE_RECORD_UNREADABLE' };
  }
}

function recordProbeObservation(dataRoot, observation, options = {}) {
  const now = options.now || (() => new Date().toISOString());
  const file = path.join(dataRoot, PROBE_RELATIVE_PATH);
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error.code === 'EEXIST' ? 'PROBE_RECORD_LOCKED' : 'PROBE_RECORD_LOCK_FAILED' }; }
  try {
    let previous = { events: [] };
    try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') return { ok: false, code: 'PROBE_RECORD_UNREADABLE' }; }
    const events = Array.isArray(previous.events) ? previous.events : [];
    const last = events.at(-1);
    const event = { state: observation.state, reason: observation.reason, observed_at: now(),
      probe_target: 'https://registry.npmjs.org/-/ping', source: 'on-demand child using explicit dev-listener proxy',
      candidate_digest: observation.candidate_digest || null };
    if (last && last.state === event.state && last.reason === event.reason &&
        last.candidate_digest === event.candidate_digest && Date.parse(event.observed_at) - Date.parse(last.observed_at) < PROBE_COOLDOWN_MS)
      return { ok: true, code: 'PROBE_EVENT_DEDUPLICATED', event: last };
    const next = { schema_version: 1, events: [...events, event].slice(-100) };
    const temp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } finally { try { fs.unlinkSync(temp); } catch {} }
    return { ok: true, code: 'PROBE_EVENT_RECORDED', event };
  } catch { return { ok: false, code: 'PROBE_RECORD_WRITE_FAILED' }; }
  finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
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
    candidate_count: planned.scope.candidate_count, persistence: 'Clash Verge Rev profile Script editor',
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
      candidate_count: planned.scope.candidate_count, persistence: 'Clash Verge Rev profile Script editor',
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
      candidate_count: readback.manifest.candidate_count, installed: false }, archive: archiveName };
  } catch (error) {
    return { ok: false, code: 'DEV_SCRIPT_STAGE_REFRESH_FAILED', error_code: error.code || 'REFRESH_FAILED' };
  } finally {
    if (tempPath) { try { fs.unlinkSync(tempPath); } catch {} }
    try { fs.closeSync(lockFd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

async function probeDevelopmentEgress(options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const now = options.now || (() => new Date().toISOString());
  const found = (options.discoverPipe || discoverMihomoPipe)();
  if (!found?.ok) return recordProbeObservation(dataRoot, { state: 'NOT_PROBED', reason: found?.code || 'MIHOMO_PIPE_NOT_FOUND' }, { now });
  const snapshot = await inspectMihomo(found.pipePath, { getJson: options.getJson, now, includePlanningData: true });
  const group = developmentGroupInfo(snapshot);
  const listenerConfig = developmentListenerInfo(snapshot);
  const listener = await new Promise(resolve => {
    const connect = options.connect || ((host, port, done) => {
      const net = require('node:net');
      const socket = new net.Socket();
      let settled = false;
      const finish = value => { if (!settled) { settled = true; socket.destroy(); done(value); } };
      socket.setTimeout(500); socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false)); socket.once('error', () => finish(false)); socket.connect(port, host);
    });
    try { connect('127.0.0.1', DEV_LISTENER_PORT, resolve); } catch { resolve(false); }
  });
  if (!snapshot.ok || group.state !== 'CONFIGURED' || listenerConfig.state !== 'CONFIGURED' || listener !== true)
    return recordProbeObservation(dataRoot, { state: 'NOT_PROBED', reason: !snapshot.ok ? snapshot.code :
      group.state !== 'CONFIGURED' ? `DEV_GROUP_${group.state}` : listenerConfig.state !== 'CONFIGURED'
        ? `DEV_LISTENER_CONFIG_${listenerConfig.state}` : 'DEV_LISTENER_NOT_LISTENING', candidate_digest: group.candidate_digest }, { now });
  const previous = lastProbeRecord(dataRoot);
  const ageMs = Date.parse(now()) - Date.parse(previous?.observed_at || '');
  if (previous?.candidate_digest === group.candidate_digest && Number.isFinite(ageMs) &&
      ageMs >= 0 && ageMs < PROBE_COOLDOWN_MS)
    return { ok: true, code: 'PROBE_COOLDOWN_ACTIVE', event: previous };
  const spawnSync = options.spawnSync || cp.spawnSync;
  const node = options.node || process.execPath;
  const script = "fetch('https://registry.npmjs.org/-/ping',{signal:AbortSignal.timeout(4500)}).then(r=>process.stdout.write(JSON.stringify({status:r.status,ok:r.ok}))).catch(e=>process.stdout.write(JSON.stringify({error_code:e.cause?.code||e.code||'FETCH_FAILED'})));";
  const childEnv = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'])
    if (typeof process.env[key] === 'string') childEnv[key] = process.env[key];
  Object.assign(childEnv, {
      HTTP_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`, HTTPS_PROXY: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
      http_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`, https_proxy: `http://127.0.0.1:${DEV_LISTENER_PORT}`,
      NO_PROXY: '', no_proxy: '' });
  const child = spawnSync(node, ['--use-env-proxy', '-e', script], { encoding: 'utf8', timeout: 5000,
    windowsHide: true, maxBuffer: 4096, env: childEnv });
  let response = null;
  try { response = JSON.parse(String(child.stdout || '')); } catch {}
  const reachable = child.status === 0 && response?.ok === true && response?.status >= 200 && response?.status < 300;
  const reason = reachable ? 'HTTPS_PROBE_OK' : response?.error_code || (child.error?.code ||
    (child.status === null ? 'PROBE_TIMEOUT_OR_SIGNAL' : `HTTP_STATUS_${response?.status || 'UNKNOWN'}`));
  return recordProbeObservation(dataRoot, { state: reachable ? 'REACHABLE' : 'UNREACHABLE', reason,
    candidate_digest: group.candidate_digest }, { now });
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

module.exports = { DEV_LISTENER_PORT, discoverMihomoPipe, inspectMihomo, latestProbeStatus,
  planDevListener, probeDevelopmentEgress, readMihomoPanelStatus, readVergeScriptStage,
  recordProbeObservation, refreshVergeScriptStage, runDevelopmentCommand, stageVergeScript };
