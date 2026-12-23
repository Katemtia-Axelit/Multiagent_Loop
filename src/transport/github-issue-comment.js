'use strict';

// Transport adapter for bounded, non-sensitive Dispatcher system events.
const { spawnSync } = require('node:child_process');

function verifyPullRequestTarget(repo, issueNumber, options = {}) {
  if (repo !== 'Katemtia-Axelit/Multiagent_Loop')
    return { ok: false, code: 'GITHUB_COMMENT_REPOSITORY_NOT_AUTHORIZED_NO_SEND' };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    return { ok: false, code: 'GITHUB_COMMENT_ARGUMENT_INVALID' };
  const run = options.run || spawnSync;
  let result;
  try {
    result = run(options.ghPath || 'gh', ['api', `repos/${repo}/pulls/${issueNumber}`],
      { encoding: 'utf8', timeout: 30000, windowsHide: true });
  } catch (error) {
    return { ok: false, code: 'GITHUB_TARGET_READ_FAILED', error_code: error?.code || 'SPAWN_FAILED' };
  }
  if (result?.status !== 0 || result?.error)
    return { ok: false, code: 'GITHUB_TARGET_READ_FAILED', error_code: result?.error?.code || 'API_NONZERO' };
  let pull;
  try { pull = JSON.parse(result.stdout || ''); } catch {}
  const openOrMerged = pull?.state === 'open' || (pull?.state === 'closed' && pull?.merged === true);
  if (!openOrMerged || pull?.base?.ref !== 'master' ||
      typeof pull?.title !== 'string' || !pull.title.includes('DOT-INFRA-86'))
    return { ok: false, code: 'GITHUB_TARGET_NOT_SUBSCRIBED_NO_SEND' };
  return { ok: true, code: 'GITHUB_TARGET_VERIFIED' };
}

function postIssueComment(repo, issueNumber, body, options = {}) {
  if (repo !== 'Katemtia-Axelit/Multiagent_Loop')
    return { ok: false, code: 'GITHUB_COMMENT_REPOSITORY_NOT_AUTHORIZED_NO_SEND' };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1 || typeof body !== 'string' || !body)
    return { ok: false, code: 'GITHUB_COMMENT_ARGUMENT_INVALID' };
  const run = options.run || spawnSync;
  let result;
  try {
    result = run(options.ghPath || 'gh', ['api',
      `repos/${repo}/issues/${issueNumber}/comments`, '--method', 'POST', '--input', '-'],
    { encoding: 'utf8', input: JSON.stringify({ body }), timeout: 30000, windowsHide: true });
  } catch (error) {
    return { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN', error_code: error?.code || 'SPAWN_FAILED' };
  }
  if (result?.status !== 0 || result?.error)
    return { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN',
      exit_code: Number.isInteger(result?.status) ? result.status : null,
      error_code: result?.error?.code || null };
  let response;
  try { response = JSON.parse(result.stdout || ''); } catch {}
  if (!Number.isSafeInteger(response?.id) || typeof response?.html_url !== 'string' ||
      !response.html_url.startsWith(`https://github.com/${repo}/pull/${issueNumber}#issuecomment-`))
    return { ok: false, code: 'GITHUB_COMMENT_RESPONSE_UNVERIFIED' };
  return { ok: true, code: 'GITHUB_COMMENT_CREATED_UNREAD', comment_id: response.id,
    url: response.html_url };
}

module.exports = { verifyPullRequestTarget, postIssueComment };
