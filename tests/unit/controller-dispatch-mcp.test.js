'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { TOOLS, handle, execute } = require('../../tools/mcp/controller-dispatch-server.js');

test('Codex MCP tools expose fixed task-token operations and explicit event receipt identities', () => {
  assert.deepEqual(TOOLS.map(tool => tool.name), [
    'controller_dispatcher_observe_turn',
    'controller_dispatch_plan', 'controller_dispatch_preflight', 'controller_dispatch_run',
    'controller_dispatch_arm_build', 'controller_dispatch_invoke_build',
    'controller_dispatch_ack_manual_plan_ready', 'controller_dispatch_record_recipient_wake'
  ]);
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    if (tool.name === 'controller_dispatcher_observe_turn') {
      assert.deepEqual(tool.inputSchema.required, ['message_id','observer_thread_id','source_event_id','native_snapshot']);
    } else if (tool.name === 'controller_dispatch_ack_manual_plan_ready') {
      assert.deepEqual(tool.inputSchema.required, ['task_token', 'conversation_id', 'generation_id']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties), ['task_token', 'conversation_id', 'generation_id']);
    } else if (tool.name === 'controller_dispatch_record_recipient_wake') {
      assert.deepEqual(tool.inputSchema.required, ['task_token', 'phase', 'conversation_id', 'generation_id',
        'codex_thread_id', 'turn_id', 'user_message_id', 'turn_started_at', 'payload_variant']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties), tool.inputSchema.required);
    } else {
      assert.deepEqual(tool.inputSchema.required, ['task_token']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties), ['task_token']);
    }
  }
});

test('MCP initialize and tool listing use JSON-RPC stdio responses', () => {
  const original = process.stdout.write;
  const output = [];
  process.stdout.write = chunk => { output.push(String(chunk)); return true; };
  try {
    handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  } finally { process.stdout.write = original; }
  const initialize = JSON.parse(output[0]);
  const listing = JSON.parse(output[1]);
  assert.equal(initialize.result.serverInfo.name, 'multiagent-loop-fixed-dispatch');
  assert.equal(listing.result.tools.length, 8);
});

test('manual PlanReady receipt requires valid conversation and generation UUIDs', () => {
  assert.throws(() => execute('ack-manual-plan-ready', 'VALID_TASK_TOKEN_123', {
    conversation_id: 'bad', generation_id: 'bad'
  }), /INVALID_MANUAL_PLAN_READY_EVENT_ID/);
});

test('recipient wake receipt rejects incomplete or noncanonical native event evidence', () => {
  assert.throws(() => execute('record-recipient-wake', 'VALID_TASK_TOKEN_123', {
    phase: 'BuildComplete', conversation_id: 'bad', generation_id: 'bad', codex_thread_id: 'bad',
    turn_id: 'bad', user_message_id: 'bad', turn_started_at: '2026-12-19T12:00:00.000Z',
    payload_variant: 'LITERAL_BACKSLASH_LINES'
  }), /INVALID_RECIPIENT_WAKE_RECEIPT/);
  assert.throws(() => execute('record-recipient-wake', 'VALID_TASK_TOKEN_123', {
    phase: 'BuildComplete', conversation_id: 'a1b2c3d4-1234-4234-8234-123456789abc',
    generation_id: 'a1b2c3d4-1234-4234-8234-123456789abc',
    codex_thread_id: 'a1b2c3d4-1234-4234-8234-123456789abc',
    turn_id: 'a1b2c3d4-1234-4234-8234-123456789abc',
    user_message_id: 'a1b2c3d4-1234-4234-8234-123456789abc',
    turn_started_at: '2026-12-19T12:00:00Z', payload_variant: 'LITERAL_BACKSLASH_LINES'
  }), /INVALID_RECIPIENT_WAKE_RECEIPT/);
});

test('invalid task token is rejected before the dispatcher is invoked', () => {
  const original = process.stdout.write;
  const output = [];
  process.stdout.write = chunk => { output.push(String(chunk)); return true; };
  try {
    handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'controller_dispatch_run', arguments: { task_token: 'BAD' }
    } });
  } finally { process.stdout.write = original; }
  const result = JSON.parse(output[0]);
  assert.equal(result.error.message, 'INVALID_TASK_TOKEN');
});
