#!/usr/bin/env node
'use strict';

// Thin stdio MCP adapter over the existing fixed-file dispatcher.
// The model supplies only an already-prepared task token; the task contract,
// model, mode, workspace, and prompt remain in the canonical task files.
const readline = require('node:readline');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DISPATCHER = path.resolve(__dirname, '..', '..', 'src', 'dispatch', 'controller-dispatch-task.js');
const TOKEN = /^[A-Z0-9_]{12,110}$/;
const ACTIONS = new Set(['plan', 'preflight', 'run', 'arm-build', 'invoke-build',
  'ack-manual-plan-ready', 'record-recipient-wake']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROTOCOL_VERSION = '2025-03-26';

const TOOLS = [
  {
    name: 'controller_dispatcher_observe_turn',
    description: 'Consume one actual authorized native read_thread snapshot for an L2-bound task. May record an active checkpoint and notify a verified missing closeout via the existing one-shot outbox. Does not poll, send Worker tasks or call native app tools.',
    inputSchema: { type: 'object', properties: {
      message_id: { type: 'string', pattern: UUID.source },
      observer_thread_id: { type: 'string', pattern: UUID.source },
      source_event_id: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,160}$' },
      native_snapshot: { type: 'object' },
      disposition: { type: 'string', enum: ['WORK_REMAINS','COMPLETED','WAITING_RUNNER','USER_PAUSED','UNKNOWN'] },
      publish_pr: { type: 'integer', minimum: 1 }
    }, required: ['message_id','observer_thread_id','source_event_id','native_snapshot'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_plan',
    description: 'Read-only review of one prepared task manifest. Does not create a claim or send work.',
    inputSchema: { type: 'object', properties: { task_token: { type: 'string', pattern: TOKEN.source } }, required: ['task_token'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_preflight',
    description: 'Run the existing task validation and live preflight for one prepared task. May create canonical preparation records; does not submit the prompt.',
    inputSchema: { type: 'object', properties: { task_token: { type: 'string', pattern: TOKEN.source } }, required: ['task_token'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_run',
    description: 'Run the existing one-shot dispatcher for one prepared task token. Persists no-retry intent before starting the worker. Never replay after an uncertain result.',
    inputSchema: { type: 'object', properties: { task_token: { type: 'string', pattern: TOKEN.source } }, required: ['task_token'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_arm_build',
    description: 'After reviewing the matching PlanReady event and task-marked Plan artifact, bind BuildComplete to the observed Cursor conversation and generation. Does not click Build; repeated matching calls are a no-op.',
    inputSchema: { type: 'object', properties: { task_token: { type: 'string', pattern: TOKEN.source } }, required: ['task_token'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_invoke_build',
    description: 'Once after arm-build and an independent Plan review, locate the exact bound conversation and task Plan in the existing Cursor CDP page, then issue one no-focus Build click. Persists no-retry intent first; never replay if delivery is uncertain.',
    inputSchema: { type: 'object', properties: { task_token: { type: 'string', pattern: TOKEN.source } }, required: ['task_token'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_ack_manual_plan_ready',
    description: 'Record an explicitly received PlanReady message in this Codex thread when the automatic receiver failed. Preserves the failed automatic claim and stores a separate, task/session/generation-bound manual receipt; never retries the automatic wake.',
    inputSchema: { type: 'object', properties: {
      task_token: { type: 'string', pattern: TOKEN.source },
      conversation_id: { type: 'string', pattern: UUID.source },
      generation_id: { type: 'string', pattern: UUID.source }
    }, required: ['task_token', 'conversation_id', 'generation_id'], additionalProperties: false }
  },
  {
    name: 'controller_dispatch_record_recipient_wake',
    description: 'Record a bound Codex app readback when the no-retry UIA sender claim is uncertain. Preserves the sender claim, records sender attribution as unknown, and does not replay or claim automatic sender success.',
    inputSchema: { type: 'object', properties: {
      task_token: { type: 'string', pattern: TOKEN.source },
      phase: { type: 'string', enum: ['PlanReady', 'BuildComplete'] },
      conversation_id: { type: 'string', pattern: UUID.source },
      generation_id: { type: 'string', pattern: UUID.source },
      codex_thread_id: { type: 'string', pattern: UUID.source },
      turn_id: { type: 'string', pattern: UUID.source },
      user_message_id: { type: 'string', pattern: UUID.source },
      turn_started_at: { type: 'string', format: 'date-time' },
      payload_variant: { type: 'string', enum: ['GENERATED_NEWLINES', 'LITERAL_BACKSLASH_LINES'] }
    }, required: ['task_token', 'phase', 'conversation_id', 'generation_id', 'codex_thread_id',
      'turn_id', 'user_message_id', 'turn_started_at', 'payload_variant'], additionalProperties: false }
  }
];

function execute(action, token, extra = {}) {
  if (!ACTIONS.has(action)) throw new Error('UNSUPPORTED_DISPATCH_ACTION');
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new Error('INVALID_TASK_TOKEN');
  const args = [DISPATCHER, action, token];
  if (action === 'ack-manual-plan-ready') {
    if (!UUID.test(extra.conversation_id || '') || !UUID.test(extra.generation_id || ''))
      throw new Error('INVALID_MANUAL_PLAN_READY_EVENT_ID');
    args.push(extra.conversation_id, extra.generation_id);
  }
  if (action === 'record-recipient-wake') {
    const uuids = ['conversation_id','generation_id','codex_thread_id','turn_id','user_message_id'];
    if (uuids.some(key => !UUID.test(extra[key] || '')) ||
        !['PlanReady','BuildComplete'].includes(extra.phase) ||
        !['GENERATED_NEWLINES','LITERAL_BACKSLASH_LINES'].includes(extra.payload_variant) ||
        typeof extra.turn_started_at !== 'string' || !Number.isFinite(Date.parse(extra.turn_started_at)) ||
        new Date(Date.parse(extra.turn_started_at)).toISOString() !== extra.turn_started_at)
      throw new Error('INVALID_RECIPIENT_WAKE_RECEIPT');
    args.push(extra.phase,extra.conversation_id,extra.generation_id,extra.codex_thread_id,
      extra.turn_id,extra.user_message_id,extra.turn_started_at,extra.payload_variant);
  }
  const result = spawnSync(process.execPath, args, {
    cwd: path.dirname(DISPATCHER), encoding: 'utf8', windowsHide: true,
    timeout: action === 'run' ? 120000 : 90000, maxBuffer: 2 * 1024 * 1024,
    env: process.env
  });
  if (result.error) throw new Error('DISPATCHER_EXEC_ERROR:' + String(result.error.message || result.error));
  let payload;
  try { payload = JSON.parse(result.stdout || result.stderr || ''); }
  catch { throw new Error('DISPATCHER_INVALID_JSON:' + String(result.stderr || '').slice(0, 300)); }
  return { exit_code: result.status, result: payload };
}

function response(id, result, error) {
  const message = error
    ? { jsonrpc: '2.0', id, error: { code: -32000, message: String(error.message || error) } }
    : { jsonrpc: '2.0', id, result };
  process.stdout.write(JSON.stringify(message) + '\n');
}

function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const id = message.id;
  try {
    if (message.method === 'initialize') {
      response(id, {
        protocolVersion: message.params?.protocolVersion === PROTOCOL_VERSION
          ? message.params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'multiagent-loop-fixed-dispatch', version: '0.1.0' }
      });
      return;
    }
    if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') return;
    if (message.method === 'ping') { response(id, {}); return; }
    if (message.method === 'tools/list') { response(id, { tools: TOOLS }); return; }
    if (message.method === 'tools/call') {
      const name = message.params?.name;
      const tool = TOOLS.find(item => item.name === name);
      if (!tool) throw new Error('UNKNOWN_TOOL');
      if (name === 'controller_dispatcher_observe_turn') {
        const output = require('../../src/dispatcher/turn-observer.js').observe(message.params?.arguments);
        response(id, { content: [{ type: 'text', text: JSON.stringify(output) }], isError: !output.ok });
        return;
      }
      const action = name.endsWith('_record_recipient_wake') ? 'record-recipient-wake'
        : name.endsWith('_ack_manual_plan_ready') ? 'ack-manual-plan-ready'
        : name.endsWith('_invoke_build') ? 'invoke-build'
        : name.endsWith('_arm_build') ? 'arm-build'
        : name.endsWith('_plan') ? 'plan' : name.endsWith('_preflight') ? 'preflight' : 'run';
      const output = execute(action, message.params?.arguments?.task_token, message.params?.arguments||{});
      response(id, { content: [{ type: 'text', text: JSON.stringify(output) }], isError: output.exit_code !== 0 });
      return;
    }
    if (id !== undefined) response(id, undefined, new Error('METHOD_NOT_FOUND'));
  } catch (error) {
    if (id !== undefined) response(id, undefined, error);
  }
}

function main(input = process.stdin) {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  lines.on('line', line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); }
    catch { return; }
    handle(message);
  });
}

if (require.main === module) main();
module.exports = { TOOLS, execute, handle, main };
