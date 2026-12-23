'use strict';

// One authorized observation through the existing CLI/MCP seam; never a polling worker.
const { readMessage } = require('./message-store.js');
const closeout = require('./turn-closeout.js');
const { publishSystemEvent } = require('./system-event-outbox.js');

function observe(input, options = {}) {
  if (!input || typeof input !== 'object' || !input.native_snapshot ||
      typeof input.source_event_id !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(input.observer_thread_id || '') ||
      (input.publish_pr !== undefined && (!Number.isSafeInteger(input.publish_pr) || input.publish_pr < 1)))
    return { ok: false, code: 'TURN_OBSERVATION_INPUT_INVALID' };
  const source = readMessage(input.message_id, options);
  if (!source.ok) return source;
  let result;
  if (input.disposition !== undefined) {
    result = closeout.checkpoint(input.message_id, {
      thread_id: input.native_snapshot.thread?.id,
      turn_id: source.record.handoff_ack?.turn_id, task_id: source.record.task_id,
      disposition: input.disposition, source_event_id: input.source_event_id,
      native_snapshot: input.native_snapshot
    }, options);
    if (!result.ok) return result;
  }
  result = closeout.inspect(input.message_id, input.native_snapshot, input.source_event_id, options);
  const selfObservation = input.observer_thread_id === source.record.target.id;
  const next = result.code === 'CLOSEOUT_NOT_COMPLETED' && selfObservation ? {
    owner: 'DIFFERENT_AUTHORIZED_NATIVE_TOOL_CALLER', tool: null,
    code: 'NATIVE_WAIT_SELF_UNSUPPORTED',
    next_action: 'Another authorized controller must observe this target, or use the existing fallback after turn completion.'
  } : result.code === 'CLOSEOUT_NOT_COMPLETED' ? {
    owner: 'AUTHORIZED_NATIVE_TOOL_CALLER', tool: 'codex_app.wait_threads',
    arguments: { targets: [{ threadId: source.record.target.id }], timeoutMs: 60000 },
    after_event: 'Read this exact thread with codex_app.read_thread, then submit its actual snapshot once.',
    on_timeout: 'Stop this finite observation. Resume on an existing event or scheduled fallback; never resend.'
  } : null;
  if (result.ok && result.event_message_id && input.publish_pr !== undefined) {
    // Existing one-shot outbox refuses replay or uncertain outcomes. Re-observation does not retry send.
    const published = publishSystemEvent(result.event_message_id, 'Katemtia-Axelit/Multiagent_Loop',
      input.publish_pr, options);
    return { ...result, publication: published, next_observation: null };
  }
  return { ...result, next_observation: next };
}

module.exports = { observe };
