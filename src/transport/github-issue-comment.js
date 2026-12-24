'use strict';

// Transport adapter for bounded, non-sensitive Dispatcher system events.
const { spawnSync } = require('node:child_process');
const { INFRA, LEARNING, targetAllowed } = require('../core/dispatcher-notification-route.js');

function proxyContext() {
  return Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'].map(key => [key, !!process.env[key]]));
}

// Never persist stderr, URLs, credentials or proxy values.
function classifyFailure(result, thrown) {
  const error = thrown || result?.error;
  const stderr = String(result?.stderr || '');
  const status = Number.isInteger(result?.status) ? result.status : null;
  const code = String(error?.code || '');
  let category = 'API_NONZERO';
  if (code === 'ETIMEDOUT' || /timed?\s*out|timeout|deadline exceeded/i.test(stderr)) category = 'TIMEOUT';
  else if (code === 'ENOENT') category = 'CLI_NOT_FOUND';
  else if (/rate.limit|HTTP 429|secondary rate/i.test(stderr)) category = 'RATE_LIMITED';
  else if (/HTTP 401|not logged|authentication|bad credentials/i.test(stderr)) category = 'AUTHENTICATION';
  else if (/HTTP 403|resource not accessible|forbidden/i.test(stderr)) category = 'PERMISSION';
  else if (/HTTP 404|not found/i.test(stderr)) category = 'NOT_FOUND_OR_INACCESSIBLE';
  else if (/HTTP 5\d\d/i.test(stderr)) category = 'SERVER_TRANSIENT';
  else if (/proxyconnect|proxy connection/i.test(stderr)) category = 'PROXY_CONNECTION';
  else if (/no such host|could not resolve|ENOTFOUND|EAI_AGAIN/i.test(stderr)) category = 'DNS';
  else if (/TLS|certificate|handshake/i.test(stderr)) category = 'TLS';
  else if (/connection reset|connection refused|network is unreachable|EOF/i.test(stderr)) category = 'NETWORK_CONNECTION';
  else if (error) category = 'SPAWN_FAILED';
  return { category, exit_code: status, spawn_code: /^[A-Z0-9_]{1,32}$/.test(code) ? code : null };
}

// Only idempotent reads are retried. Each attempt is bounded and observable.
function readApi(endpoint, options = {}) {
  const run = options.run || spawnSync;
  const attempts = [];
  const transient = new Set(['TIMEOUT', 'SERVER_TRANSIENT', 'PROXY_CONNECTION', 'DNS', 'TLS', 'NETWORK_CONNECTION']);
  for (let n = 0; n < 2; n++) {
    const start = Date.now();
    let result, thrown;
    try { result = run(options.ghPath || 'gh', ['api', endpoint],
      { encoding: 'utf8', timeout: 12000, windowsHide: true }); }
    catch (error) { thrown = error; }
    const elapsed_ms = Date.now() - start;
    if (!thrown && !result?.error && result?.status === 0) {
      try {
        const data = JSON.parse(result.stdout || '');
        attempts.push({ category: 'OK', exit_code: 0, elapsed_ms });
        return { ok: true, data, diagnostic: { stage: 'GET', attempts, proxy_env_present: proxyContext() } };
      } catch {
        attempts.push({ category: 'INVALID_JSON', exit_code: 0, elapsed_ms });
        break;
      }
    }
    const failure = classifyFailure(result, thrown);
    attempts.push({ ...failure, elapsed_ms });
    if (!transient.has(failure.category)) break;
  }
  return { ok: false, diagnostic: { stage: 'GET', attempts, proxy_env_present: proxyContext() } };
}

function verifyPullRequestTarget(repo, issueNumber, options = {}) {
  if (![INFRA, LEARNING].includes(repo))
    return { ok: false, code: 'GITHUB_COMMENT_REPOSITORY_NOT_AUTHORIZED_NO_SEND' };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    return { ok: false, code: 'GITHUB_COMMENT_ARGUMENT_INVALID' };
  const read = readApi(`repos/${repo}/pulls/${issueNumber}`, options);
  if (!read.ok) return { ok: false, code: 'GITHUB_TARGET_READ_FAILED', diagnostic: read.diagnostic };
  const pull = read.data;
  if (!targetAllowed(repo, issueNumber, pull, options.requiredTitleMarker || null))
    return { ok: false, code: 'GITHUB_TARGET_NOT_SUBSCRIBED_NO_SEND' };
  return { ok: true, code: 'GITHUB_TARGET_VERIFIED', diagnostic: read.diagnostic };
}

function postIssueComment(repo, issueNumber, body, options = {}) {
  if (![INFRA, LEARNING].includes(repo))
    return { ok: false, code: 'GITHUB_COMMENT_REPOSITORY_NOT_AUTHORIZED_NO_SEND' };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1 || typeof body !== 'string' || !body)
    return { ok: false, code: 'GITHUB_COMMENT_ARGUMENT_INVALID' };
  const run = options.run || spawnSync;
  const started = Date.now();
  let result;
  try {
    result = run(options.ghPath || 'gh', ['api',
      `repos/${repo}/issues/${issueNumber}/comments`, '--method', 'POST', '--input', '-'],
    { encoding: 'utf8', input: JSON.stringify({ body }), timeout: 30000, windowsHide: true });
  } catch (error) {
    return { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN',
      diagnostic: { stage: 'POST', ...classifyFailure(null, error), elapsed_ms: Date.now() - started,
        proxy_env_present: proxyContext() } };
  }
  if (result?.status !== 0 || result?.error)
    return { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN',
      exit_code: Number.isInteger(result?.status) ? result.status : null,
      diagnostic: { stage: 'POST', ...classifyFailure(result), elapsed_ms: Date.now() - started,
        proxy_env_present: proxyContext() } };
  let response;
  try { response = JSON.parse(result.stdout || ''); } catch {}
  if (!Number.isSafeInteger(response?.id) || typeof response?.html_url !== 'string' ||
      !response.html_url.startsWith(`https://github.com/${repo}/pull/${issueNumber}#issuecomment-`))
    return { ok: false, code: 'GITHUB_COMMENT_RESPONSE_UNVERIFIED',
      diagnostic: { stage: 'POST', category: 'RESPONSE_UNVERIFIED', elapsed_ms: Date.now() - started,
        proxy_env_present: proxyContext() } };
  return { ok: true, code: 'GITHUB_COMMENT_CREATED_UNREAD', comment_id: response.id,
    url: response.html_url, diagnostic: { stage: 'POST', elapsed_ms: Date.now() - started, category: 'OK' } };
}

module.exports = { verifyPullRequestTarget, postIssueComment, readApi, classifyFailure };
