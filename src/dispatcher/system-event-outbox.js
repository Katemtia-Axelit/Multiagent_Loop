'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { readMessage, recordPath } = require('./message-store.js');
const { verifyPullRequestTarget, postIssueComment } = require('../transport/github-issue-comment.js');

function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex').toUpperCase(); }

function writeRecord(filePath, record) {
  const temp = filePath + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temp, filePath);
}

function eventBody(record, fingerprint, repo, issueNumber) {
  return [
    `[DOT-WAKE] #86 DOT-INFRA-86 SYSTEM_EVENT`,
    `source: dispatcher.queue-marker`,
    `event_id: ${record.message_id}:queue-outcome`,
    `message_id: ${record.message_id}`,
    `record_sha256: ${fingerprint}`,
    `outcome: ${record.delivery_state}`,
    `notification_target: ${repo}#${issueNumber}`,
    'recipient_received: UNVERIFIED',
    'recipient_processed: UNVERIFIED'
  ].join('\n');
}

function publishQueueOutcome(messageId, repo, issueNumber, options = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1)
    return { ok: false, code: 'SYSTEM_EVENT_TARGET_INVALID_NO_SEND' };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const loaded = readMessage(messageId, { dataRoot });
  if (!loaded.ok) return loaded;
  const filePath = recordPath(dataRoot, messageId);
  const current = loaded.record;
  if (current.kind !== 'system_event' || current.source?.role !== 'dot')
    return { ok: false, code: 'SYSTEM_EVENT_SOURCE_NOT_ELIGIBLE' };
  if (!['QUEUE_ACCEPTED_UNVERIFIED', 'SEND_OUTCOME_UNKNOWN_NO_RETRY'].includes(current.delivery_state))
    return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_NOT_TERMINAL' };
  if (current.system_event_delivery)
    return { ok: false, code: 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY',
      delivery_state: current.system_event_delivery.state };

  const lockPath = filePath + '.system-event.lock';
  let lockFd;
  try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) { return { ok: false, code: error?.code === 'EEXIST' ? 'SYSTEM_EVENT_LOCKED_NO_SEND' : 'SYSTEM_EVENT_LOCK_FAILED_NO_SEND' }; }
  let body;
  try {
    const latest = readMessage(messageId, { dataRoot });
    if (!latest.ok || latest.record.system_event_delivery || latest.record.identity_sha256 !== current.identity_sha256 ||
        latest.record.delivery_state !== current.delivery_state)
      return { ok: false, code: 'SYSTEM_EVENT_STATE_CHANGED_NO_SEND' };
    const target = (options.verifyTarget || verifyPullRequestTarget)(repo, issueNumber,
      options.transportOptions || {});
    if (!target?.ok) return { ok: false, code: target?.code || 'GITHUB_TARGET_READ_FAILED_NO_SEND' };
    const fingerprint = sha256(JSON.stringify({ message_id: current.message_id,
      identity_sha256: current.identity_sha256, original_body_sha256: current.original_body_sha256,
      final_body_sha256: current.final_body_sha256, delivery_state: current.delivery_state,
      send_finished_at: current.send_finished_at || null, send_exit_code: current.send_exit_code ?? null,
      send_error_code: current.send_error_code || null }));
    body = eventBody(current, fingerprint, repo, issueNumber);
    const eventDelivery = { state: 'SEND_INTENT', adapter: 'GITHUB_ISSUE_COMMENT', target_repo: repo,
      target_issue: issueNumber, event_id: current.message_id + ':queue-outcome', record_sha256: fingerprint,
      body_sha256: sha256(body), attempted_at: (options.now || (() => new Date().toISOString()))(),
      recipient_received: false, recipient_processed: false };
    const recordToWrite = { ...latest.record, system_event_delivery: eventDelivery };
    delete recordToWrite.identity_bound;
    writeRecord(filePath, recordToWrite);
  } catch (error) {
    return { ok: false, code: 'SYSTEM_EVENT_INTENT_WRITE_FAILED_NO_SEND', error_code: error?.code || 'WRITE_FAILED' };
  } finally { try { fs.closeSync(lockFd); } catch {} try { fs.unlinkSync(lockPath); } catch {} }

  let sent;
  try { sent = (options.postComment || postIssueComment)(repo, issueNumber, body, options.transportOptions || {}); }
  catch (error) { sent = { ok: false, code: 'GITHUB_COMMENT_OUTCOME_UNKNOWN', error_code: error?.code || 'POST_FAILED' }; }
  const updated = readMessage(messageId, { dataRoot });
  if (!updated.ok || updated.record.identity_sha256 !== current.identity_sha256 ||
      updated.record.system_event_delivery?.state !== 'SEND_INTENT')
    return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_UNKNOWN_NO_RETRY', message_id: messageId };
  const responseMatchesTarget = sent?.ok === true && Number.isSafeInteger(sent.comment_id) &&
    typeof sent.url === 'string' && sent.url.startsWith(
      `https://github.com/${repo}/pull/${issueNumber}#issuecomment-`);
  const delivery = { ...updated.record.system_event_delivery,
    state: responseMatchesTarget ? 'GITHUB_COMMENT_CREATED_UNREAD' : 'GITHUB_COMMENT_OUTCOME_UNKNOWN_NO_RETRY',
    finished_at: (options.now || (() => new Date().toISOString()))(),
    comment_id: Number.isSafeInteger(sent?.comment_id) ? sent.comment_id : null,
    comment_url: typeof sent?.url === 'string' ? sent.url : null,
    error_code: responseMatchesTarget ? null : String(sent?.code || 'GITHUB_COMMENT_RESPONSE_UNVERIFIED').slice(0, 80),
    recipient_received: false, recipient_processed: false };
  try {
    const recordToWrite = { ...updated.record, system_event_delivery: delivery };
    delete recordToWrite.identity_bound;
    writeRecord(filePath, recordToWrite);
  }
  catch (error) { return { ok: false, code: 'SYSTEM_EVENT_OUTCOME_UNKNOWN_NO_RETRY',
    error_code: error?.code || 'RECORD_UPDATE_FAILED', message_id: messageId }; }
  return { ok: responseMatchesTarget, code: delivery.state, message_id: messageId,
    comment_id: delivery.comment_id, comment_url: delivery.comment_url,
    recipient_received: false, recipient_processed: false };
}

module.exports = { publishQueueOutcome };
