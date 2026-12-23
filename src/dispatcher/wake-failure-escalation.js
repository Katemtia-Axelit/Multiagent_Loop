'use strict';

const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { ingestEnvelope } = require('./message-store.js');
const { publishSystemEvent } = require('./system-event-outbox.js');

function uuidFrom(seed) {
  const bytes = crypto.createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeToken(value, max = 160) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value) ? value.slice(0, max) : null;
}

function escalateWakeFailure(claim, claimFile, options = {}) {
  if (!claim || claim.no_retry !== true || typeof claim.task_id !== 'string' ||
      typeof claim.task_token !== 'string' || !['PlanReady', 'BuildComplete'].includes(claim.phase) ||
      ['WAKE_CONFIRMED', 'VALIDATED_NO_SEND', 'WAKE_RECEIVER_RUNNING_NO_RETRY'].includes(claim.status))
    return { ok: false, code: 'WAKE_FAILURE_EVENT_NOT_ELIGIBLE_NO_SEND' };
  const claimId = require('node:path').basename(claimFile, '.json');
  if (!/^[a-f0-9]{64}$/i.test(claimId)) return { ok: false, code: 'WAKE_FAILURE_CLAIM_ID_INVALID_NO_SEND' };
  const sendState = claim.receiver_send_attempted === false ? 'NOT_SENT' :
    claim.receiver_send_attempted === true ? 'SEND_ATTEMPTED' : 'UNKNOWN';
  const details = {
    schema_version: 1, event_type: 'runner-wake-failure', task_id: claim.task_id,
    phase: claim.phase, run_id: safeToken(claim.run_id || claim.binding?.run_id),
    conversation_id: safeToken(claim.event?.conversation_id || claim.conversation_id),
    generation_id: safeToken(claim.event?.generation_id || claim.generation_id),
    claim_id: claimId, receiver_status: safeToken(claim.receiver_status || claim.status),
    receiver_exit_code: Number.isInteger(claim.receiver_exit_code) ? claim.receiver_exit_code : null,
    send_state: sendState
  };
  const lastStage = Array.isArray(claim.receiver_stages) ? claim.receiver_stages.at(-1) : null;
  if (typeof lastStage === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(lastStage))
    details.receiver_stage = lastStage;
  if (claim.receiver_status === 'COMPOSER_NOT_EMPTY' && claim.receiver_diagnostics &&
      typeof claim.receiver_diagnostics === 'object' && !Array.isArray(claim.receiver_diagnostics)) {
    const source = claim.receiver_diagnostics;
    const composer = {};
    for (const key of ['composer_count', 'composer_value_length'])
      if (Number.isInteger(source[key]) && source[key] >= 0) composer[key] = source[key];
    for (const key of ['composer_unique', 'value_pattern_available', 'composer_visible',
      'composer_enabled', 'composer_read_only'])
      if (typeof source[key] === 'boolean') composer[key] = source[key];
    for (const key of ['composer_value_read_state', 'composer_value_state'])
      if (['READABLE', 'READ_FAILED', 'EMPTY', 'WHITESPACE_ONLY', 'NONEMPTY'].includes(source[key]))
        composer[key] = source[key];
    if (typeof source.observed_at_utc === 'string' && Number.isFinite(Date.parse(source.observed_at_utc)))
      composer.observed_at_utc = new Date(source.observed_at_utc).toISOString();
    if (Object.keys(composer).length) details.composer_diagnostics = composer;
  }
  if (!details.conversation_id || !details.generation_id || !details.receiver_status)
    return { ok: false, code: 'WAKE_FAILURE_IDENTITY_INCOMPLETE_NO_SEND', task_id: claim.task_id,
      claim_id: claimId, send_state: sendState };
  const messageId = uuidFrom(`wake-failure:${claim.task_id}:${claim.phase}:${claimId}`);
  const envelope = { schema_version: 1, message_id: messageId, kind: 'system_event',
    source: { role: 'runner', id: 'cursor-hook-wake-consumer' },
    target: { role: 'dot', id: 'main-controller' }, project_id: 'Multiagent_Loop',
    task_id: claim.task_id, ...(details.run_id ? { run_id: details.run_id } : {}),
    body: JSON.stringify(details) };
  const dataRoot = options.dataRoot || DATA_ROOT;
  const accepted = ingestEnvelope(envelope, { dataRoot, now: options.now });
  if (!accepted.ok) return { ok: false, code: 'WAKE_FAILURE_EVENT_PERSIST_FAILED', event_message_id: messageId,
    error_code: accepted.code };
  const sent = (options.publishSystemEvent || publishSystemEvent)(messageId,
    'Katemtia-Axelit/Multiagent_Loop', options.issueNumber || 118, {
      dataRoot, ...(options.transportOptions ? { transportOptions: options.transportOptions } : {}),
      ...(options.verifyTarget ? { verifyTarget: options.verifyTarget } : {}),
      ...(options.postComment ? { postComment: options.postComment } : {}),
      ...(options.now ? { now: options.now } : {})
    });
  return { ok: sent.ok === true, code: sent.code, event_message_id: messageId,
    system_event_message_id: sent.system_event_message_id || null,
    comment_id: sent.comment_id || null, comment_url: sent.comment_url || null,
    task_id: claim.task_id, claim_id: claimId, phase: claim.phase, send_state: sendState };
}

module.exports = { escalateWakeFailure };
