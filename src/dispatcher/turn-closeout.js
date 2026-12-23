'use strict';

// Finite adapter for official read_thread snapshots and explicit controller checkpoints.
// It never polls, sends an agent message, or infers unfinished work from silence.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { readMessage, recordPath, ingestEnvelope } = require('./message-store.js');
const hash = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
const idPattern = /^[A-Za-z0-9._:-]{1,160}$/;
const dispositions = new Set(['WORK_REMAINS', 'COMPLETED', 'WAITING_RUNNER', 'USER_PAUSED', 'UNKNOWN']);

function write(file, record) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}

function checkpoint(messageId, input, options = {}) {
  const root = options.dataRoot || DATA_ROOT;
  const loaded = readMessage(messageId, { dataRoot: root });
  if (!loaded.ok) return loaded;
  const r = loaded.record;
  if (r.kind !== 'task_handoff' || r.receipt_levels?.L2_ANCHORED_ACK !== true ||
      r.handoff_ack?.turn_id !== input?.turn_id || input?.task_id !== r.task_id ||
      input.thread_id !== r.target.id || !dispositions.has(input.disposition) ||
      !idPattern.test(input.source_event_id || '') ||
      input.native_snapshot?.thread?.id !== r.target.id ||
      input.native_snapshot.thread.status?.type !== 'active' ||
      input.native_snapshot.turns?.filter(t => t.id === input.turn_id && t.status === 'inProgress').length !== 1)
    return { ok: false, code: 'CLOSEOUT_CHECKPOINT_IDENTITY_UNCONFIRMED' };
  const file = recordPath(root, messageId), lock = file + '.closeout.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch { return { ok: false, code: 'CLOSEOUT_LOCKED_NO_WRITE' }; }
  try {
    const current = readMessage(messageId, { dataRoot: root });
    if (!current.ok || current.record.identity_sha256 !== r.identity_sha256 || current.record.closeout_alert)
      return { ok: false, code: 'CLOSEOUT_STATE_CHANGED' };
    const value = { thread_id: input.thread_id, turn_id: input.turn_id, task_id: input.task_id,
      disposition: input.disposition, source_event_id: input.source_event_id,
      source: 'EXPLICIT_CONTROLLER_CHECKPOINT', recorded_at: new Date().toISOString() };
    write(file, { ...current.record, task_checkpoint: value });
    return { ok: true, code: 'CLOSEOUT_CHECKPOINT_RECORDED', message_id: messageId };
  } catch (error) { return { ok: false, code: 'CLOSEOUT_WRITE_FAILED', error_code: error.code }; }
  finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function inspect(messageId, snapshot, evidenceId, options = {}) {
  const root = options.dataRoot || DATA_ROOT;
  const loaded = readMessage(messageId, { dataRoot: root });
  if (!loaded.ok) return loaded;
  const r = loaded.record, cp = r.task_checkpoint;
  if (!idPattern.test(evidenceId || '') || r.kind !== 'task_handoff' ||
      !r.receipt_levels?.L2_ANCHORED_ACK || !cp || cp.thread_id !== r.target.id ||
      cp.turn_id !== r.handoff_ack?.turn_id || snapshot?.thread?.id !== r.target.id)
    return { ok: false, code: 'CLOSEOUT_EVIDENCE_UNCONFIRMED', event_created: false };
  const turns = snapshot.turns?.filter(t => t.id === cp.turn_id) || [];
  if (turns.length !== 1) return { ok: true, code: 'CLOSEOUT_TURN_UNKNOWN', event_created: false };
  const turn = turns[0];
  if (turn.status !== 'completed' || !Number.isFinite(turn.completedAt) ||
      !Number.isFinite(turn.startedAt) || turn.completedAt < turn.startedAt)
    return { ok: true, code: 'CLOSEOUT_NOT_COMPLETED', event_created: false };
  if (cp.disposition !== 'WORK_REMAINS')
    return { ok: true, code: 'CLOSEOUT_' + cp.disposition, event_created: false };
  // A newer active turn means a successor may already have taken over. Never alert on an old turn then.
  if (snapshot.thread.status?.type !== 'idle' || snapshot.turns.some(t =>
      t.id !== cp.turn_id && (t.status === 'inProgress' || t.startedAt > turn.startedAt)))
    return { ok: true, code: 'CLOSEOUT_SUCCESSOR_OR_STATE_UNKNOWN', event_created: false };
  const file = recordPath(root, messageId), lock = file + '.closeout.lock';
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch { return { ok: false, code: 'CLOSEOUT_LOCKED_NO_WRITE' }; }
  try {
    const current = readMessage(messageId, { dataRoot: root });
    if (!current.ok || JSON.stringify(current.record.task_checkpoint) !== JSON.stringify(cp))
      return { ok: false, code: 'CLOSEOUT_STATE_CHANGED' };
    if (current.record.closeout_alert) return { ok: true, code: 'CLOSEOUT_ALREADY_RECORDED',
      event_message_id: current.record.closeout_alert.event_message_id, event_created: false };
    const dir = path.dirname(file);
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const receipt = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (receipt.kind === 'task_receipt' && receipt.reply_to_message_id === messageId) {
        const verified = readMessage(receipt.message_id, { dataRoot: root });
        if (!verified.ok || receipt.task_id !== r.task_id || receipt.run_id !== r.run_id ||
            receipt.project_id !== r.project_id || receipt.source?.id !== r.target.id ||
            receipt.source?.role !== 'sub_controller' || receipt.target?.role !== 'dot' ||
            receipt.target?.id !== r.source.id)
          return { ok: false, code: 'CLOSEOUT_RECEIPT_CONFLICT', event_created: false };
        return { ok: true, code: 'CLOSEOUT_RECEIPT_PRESENT', event_created: false };
      }
    }
    const seed = hash(messageId + ':' + cp.turn_id);
    const eventId = seed.slice(0, 8) + '-' + seed.slice(8, 12) + '-5' + seed.slice(13, 16) +
      '-8' + seed.slice(17, 20) + '-' + seed.slice(20, 32);
    const proof = { source_message_id: messageId, task_id: r.task_id, turn_id: cp.turn_id,
      classification: 'ACKED_TURN_COMPLETED_WITHOUT_TASK_RECEIPT',
      controller_disposition: cp.disposition, handoff_ack_turn_id: r.handoff_ack.turn_id,
      task_receipt_present: false,
      source: 'CODEX_APP_READ_THREAD', source_event_id: evidenceId, checkpoint_sha256: hash(JSON.stringify(cp)),
      completed_at: turn.completedAt, observed_at: new Date().toISOString() };
    const result = ingestEnvelope({ schema_version: 1, message_id: eventId, kind: 'system_event',
      source: { role: 'dispatcher', id: 'turn-closeout' }, target: { role: 'dot', id: r.source.id },
      project_id: r.project_id, task_id: r.task_id, ...(r.run_id ? { run_id: r.run_id } : {}),
      body: JSON.stringify({ event_type: 'TURN_ENDED_WITHOUT_TASK_RECEIPT', ...proof }) }, { dataRoot: root });
    if (!result.ok) return result;
    write(file, { ...current.record, closeout_alert: { ...proof, event_message_id: eventId } });
    return { ok: true, code: 'CLOSEOUT_MISSING_RECEIPT_EVENT_RECORDED', event_created: true,
      event_message_id: eventId, source_message_id: messageId };
  } catch (error) { return { ok: false, code: 'CLOSEOUT_SCAN_OR_WRITE_FAILED', error_code: error.code }; }
  finally { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }
}

function eventEligible(record, root) {
  if (record.kind !== 'system_event' || record.source?.role !== 'dispatcher' || record.source.id !== 'turn-closeout') return false;
  try {
    const proof = JSON.parse(record.original_body);
    const source = readMessage(proof.source_message_id, { dataRoot: root });
    if (!source.ok) return false;
    // A receipt arriving after observation suppresses a stale notification before any send intent.
    for (const name of fs.readdirSync(path.dirname(recordPath(root, proof.source_message_id))).filter(n => n.endsWith('.json'))) {
      const receipt = JSON.parse(fs.readFileSync(path.join(path.dirname(recordPath(root, proof.source_message_id)), name), 'utf8'));
      if (receipt.kind === 'task_receipt' && receipt.reply_to_message_id === proof.source_message_id) return false;
    }
    return proof.event_type === 'TURN_ENDED_WITHOUT_TASK_RECEIPT' &&
      source.record.closeout_alert?.event_message_id === record.message_id &&
      source.record.closeout_alert.checkpoint_sha256 === proof.checkpoint_sha256;
  } catch { return false; }
}

module.exports = { checkpoint, inspect, eventEligible };
