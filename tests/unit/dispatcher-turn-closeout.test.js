'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ingestEnvelope, readMessage, recordPath } = require('../../src/dispatcher/message-store.js');
const { checkpoint, inspect } = require('../../src/dispatcher/turn-closeout.js');
const { publishSystemEvent } = require('../../src/dispatcher/system-event-outbox.js');

function fixture(t, disposition = 'WORK_REMAINS') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatcher-closeout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const message = crypto.randomUUID(), thread = crypto.randomUUID(), turn = crypto.randomUUID();
  const options = { dataRoot: root };
  ingestEnvelope({ schema_version: 1, message_id: message, kind: 'task_handoff',
    source: { role: 'dot', id: 'main-controller' }, target: { role: 'sub_controller', id: thread },
    task_id: 'TASK-CLOSEOUT', project_id: 'Multiagent_Loop', body: 'Complete the assigned fix and report.' }, options);
  const record = readMessage(message, options).record;
  // Persist the independently-established L2 precondition in this isolated fixture only.
  fs.writeFileSync(recordPath(root, message), JSON.stringify({ ...record,
    receipt_levels: { ...record.receipt_levels, L2_ANCHORED_ACK: true }, handoff_ack: { turn_id: turn } }));
  const active = { thread: { id: thread, status: { type: 'active' } },
    turns: [{ id: turn, status: 'inProgress', startedAt: 100 }] };
  const cp = { thread_id: thread, turn_id: turn, task_id: 'TASK-CLOSEOUT', disposition,
    source_event_id: 'controller-observation-1', native_snapshot: active };
  assert.equal(checkpoint(message, cp, options).code, 'CLOSEOUT_CHECKPOINT_RECORDED');
  const done = { thread: { id: thread, status: { type: 'idle' } },
    turns: [{ id: turn, status: 'completed', startedAt: 100, completedAt: 200 }] };
  return { root, message, thread, turn, options, active, done, cp };
}

test('real-shaped completed turn and unfinished checkpoint create one outbox event without resending task', t => {
  const f = fixture(t);
  assert.equal(inspect(f.message, f.active, 'active-read', f.options).event_created, false);
  const result = inspect(f.message, f.done, 'terminal-read', f.options);
  assert.equal(result.code, 'CLOSEOUT_MISSING_RECEIPT_EVENT_RECORDED');
  const event = readMessage(result.event_message_id, f.options).record;
  const proof = JSON.parse(event.original_body);
  assert.equal(proof.classification, 'ACKED_TURN_COMPLETED_WITHOUT_TASK_RECEIPT');
  assert.equal(proof.controller_disposition, 'WORK_REMAINS');
  assert.equal(proof.handoff_ack_turn_id, f.turn);
  assert.equal(proof.task_receipt_present, false);
  assert.equal(inspect(f.message, f.done, 'another-read', f.options).code, 'CLOSEOUT_ALREADY_RECORDED');
  let sends = 0;
  const sent = publishSystemEvent(result.event_message_id, 'Katemtia-Axelit/Multiagent_Loop', 100,
    { ...f.options, verifyTarget: () => ({ ok: true }), postComment: () => {
      sends++; return { ok: true, comment_id: 99,
        url: 'https://github.com/Katemtia-Axelit/Multiagent_Loop/pull/100#issuecomment-99' };
    } });
  assert.equal(sent.code, 'GITHUB_COMMENT_CREATED_UNREAD');
  assert.equal(publishSystemEvent(result.event_message_id, 'Katemtia-Axelit/Multiagent_Loop', 100,
    f.options).code, 'SYSTEM_EVENT_ALREADY_ATTEMPTED_NO_RETRY');
  assert.equal(sends, 1);
  assert.equal(readMessage(f.message, f.options).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
});

test('completion, Runner wait, user pause, unknown and successor activity do not alert', t => {
  for (const disposition of ['COMPLETED', 'WAITING_RUNNER', 'USER_PAUSED', 'UNKNOWN']) {
    const f = fixture(t, disposition);
    assert.equal(inspect(f.message, f.done, 'terminal-read', f.options).event_created, false);
  }
  const f = fixture(t);
  f.done.thread.status.type = 'active';
  assert.equal(inspect(f.message, f.done, 'terminal-read', f.options).event_created, false);
  f.done.thread.status.type = 'idle';
  f.done.turns.push({ id: crypto.randomUUID(), startedAt: 300, status: 'completed', completedAt: 400 });
  assert.equal(inspect(f.message, f.done, 'terminal-read', f.options).event_created, false);
});

test('precisely correlated task receipt suppresses alert and reply identity is immutable', t => {
  const f = fixture(t), id = crypto.randomUUID();
  const envelope = { schema_version: 1, message_id: id, kind: 'task_receipt',
    source: { role: 'sub_controller', id: f.thread }, target: { role: 'dot', id: 'main-controller' },
    task_id: 'TASK-CLOSEOUT', project_id: 'Multiagent_Loop', reply_to_message_id: f.message, body: 'Task result recorded.' };
  assert.equal(ingestEnvelope(envelope, f.options).ok, true);
  assert.equal(inspect(f.message, f.done, 'terminal-read', f.options).code, 'CLOSEOUT_RECEIPT_PRESENT');
  assert.equal(ingestEnvelope({ ...envelope, reply_to_message_id: crypto.randomUUID() }, f.options).code,
    'MESSAGE_ID_CONFLICT_NO_RETRY');
});

test('wrong thread, missing L2 and retrospective checkpoint cannot create an event', t => {
  const f = fixture(t);
  assert.equal(checkpoint(f.message, { ...f.cp, native_snapshot: f.done }, f.options).ok, false);
  assert.equal(inspect(f.message, { ...f.done, thread: { id: crypto.randomUUID() } },
    'wrong-read', f.options).ok, false);
  const r = readMessage(f.message, f.options).record;
  r.receipt_levels.L2_ANCHORED_ACK = false;
  fs.writeFileSync(recordPath(f.root, f.message), JSON.stringify(r));
  assert.equal(inspect(f.message, f.done, 'terminal-read', f.options).ok, false);
});


test('a receipt appearing after detection suppresses publication before send intent', t => {
  const f = fixture(t);
  const event = inspect(f.message, f.done, 'terminal-read', f.options);
  ingestEnvelope({ schema_version: 1, message_id: crypto.randomUUID(), kind: 'task_receipt',
    source: { role: 'sub_controller', id: f.thread }, target: { role: 'dot', id: 'main-controller' },
    project_id: 'Multiagent_Loop', task_id: 'TASK-CLOSEOUT', reply_to_message_id: f.message, body: 'Late closeout.' }, f.options);
  let calls = 0;
  assert.equal(publishSystemEvent(event.event_message_id, 'Katemtia-Axelit/Multiagent_Loop', 100,
    { ...f.options, verifyTarget: () => { calls++; return { ok: true }; } }).code,
  'SYSTEM_EVENT_OUTCOME_NOT_TERMINAL');
  assert.equal(calls, 0);
});

test('new handoff template makes ACK an intermediate receipt and requires work to continue in the same turn', t => {
  const f = fixture(t);
  const record = readMessage(f.message, f.options).record;
  const line = record.final_body.split('\n').find(line => line.startsWith('DISPATCHER_ACK '));
  assert.equal(line, `DISPATCHER_ACK message_id=${f.message} task_id=TASK-CLOSEOUT rule_version=dispatcher-handoff-v1`);
  assert.match(record.final_body, /In the first response, include the following exact standalone line without punctuation, then immediately continue the assigned work in this same turn/);
  assert.match(record.final_body, /never end the turn after emitting it/);
});


test('existing MCP stdio and file CLI execute a finite terminal observation without an agent resend', t => {
  const f = fixture(t);
  const cp = require('node:child_process');
  const args = { message_id: f.message, observer_thread_id: crypto.randomUUID(), native_snapshot: f.done, source_event_id: 'official-terminal-observation' };
  const request = { jsonrpc: '2.0', id: 77, method: 'tools/call', params: {
    name: 'controller_dispatcher_observe_turn', arguments: args } };
  const stdout = cp.execFileSync(process.execPath, [path.resolve(__dirname, '../../tools/mcp/controller-dispatch-server.js')],
    { input: JSON.stringify(request) + '\n', env: { ...process.env, CONTROLLER_LOOP_ROOT: f.root }, encoding: 'utf8' });
  const response = JSON.parse(stdout);
  assert.equal(response.result.isError, false);
  const result = JSON.parse(response.result.content[0].text);
  assert.equal(result.code, 'CLOSEOUT_MISSING_RECEIPT_EVENT_RECORDED');
  assert.equal(result.next_observation, null);
  const file = path.join(f.root, 'observation.json');
  fs.writeFileSync(file, JSON.stringify(args));
  const cli = cp.execFileSync(process.execPath, [path.resolve(__dirname, '../../src/dispatcher/dispatcher-cli.js'),
    'observe-turn', file], { env: { ...process.env, CONTROLLER_LOOP_ROOT: f.root }, encoding: 'utf8' });
  assert.equal(JSON.parse(cli).code, 'CLOSEOUT_ALREADY_RECORDED');
  assert.equal(readMessage(f.message, f.options).record.delivery_state, 'ACCEPTED_LOCAL_NOT_SENT');
});

test('active observation returns bounded official-tool next step, not a background loop', t => {
  const f = fixture(t);
  const { observe } = require('../../src/dispatcher/turn-observer.js');
  const result = observe({ message_id: f.message, observer_thread_id: crypto.randomUUID(), native_snapshot: f.active,
    source_event_id: 'active-read' }, f.options);
  assert.equal(result.code, 'CLOSEOUT_NOT_COMPLETED');
  assert.equal(result.next_observation.arguments.timeoutMs, 60000);
  assert.equal(result.next_observation.arguments.targets[0].threadId, f.thread);
});


test('the current controller cannot be instructed to wait for itself', t => {
  const f = fixture(t);
  const result = require('../../src/dispatcher/turn-observer.js').observe({ message_id: f.message,
    observer_thread_id: f.thread, native_snapshot: f.active, source_event_id: 'self-read' }, f.options);
  assert.equal(result.next_observation.tool, null);
  assert.equal(result.next_observation.code, 'NATIVE_WAIT_SELF_UNSUPPORTED');
});
