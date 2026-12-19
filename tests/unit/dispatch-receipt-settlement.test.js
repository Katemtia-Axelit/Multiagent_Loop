'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const supervisor = require('../../src/batch/batch-supervisor.js');

const markCli = path.resolve(__dirname, '../../src/collect/controller-loop.js');
const workspace = path.join(os.tmpdir(), 'receipt-settlement-workspace');
const taskId = 'TASK_RECEIPT_SETTLEMENT_001';
const conversationId = '24544af6-e59d-42d5-9da9-175bae6cb6ee';
const generationId = '8f84bad7-feda-4011-a165-b68f9f400aaf';
const codexThreadId = 'e9f00000-0000-4000-8000-00000000abcd';
const model = 'claude-opus-5-5-xhigh-fast';
const terminalStages = [
  'session_binding_verified', 'transcript_success_verified', 'plan_binding_verified',
  'target_thread_and_composer_verified', 'uia_send_button_invoke_returned',
  'message_marker_readback_verified'
];

function fixture(t, token) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-receipt-settlement-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['batch-ledgers', 'state', 'tasks', 'collections', 'reviews', 'events']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  const batchId = 'BATCH_' + token;
  supervisor.open(root, batchId, 'receipt settlement test');
  supervisor.add(root, batchId, token, taskId, 'receipt-only test', null);
  write(root, path.join('tasks', token + '.json'), {
    schema_version: 1, task_id: taskId, task_token: token, workspace,
    mode: 'Plan', mutation: 'READ_ONLY', model_profile: {
      model: 'Claude Opus 5.5', context: '1M', reasoning: 'Extra High', fast: true
    }
  });
  write(root, path.join('state', token + '.json'), {
    schema_version: 1, task_token: token, state: 'DISPATCHED', detail: { receipt: 'confirmed' }
  });
  return { root, batchId, token };
}

function write(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
  return file;
}

function claimFixture(token, phase = 'PlanReady', overrides = {}) {
  const binding = {
    task_id: taskId, task_token: token, expected_workspace: workspace,
    expected_model: model, codex_thread_id: codexThreadId,
    codex_thread_title: 'Receipt test conversation'
  };
  const event = {
    hook_event_name: 'afterAgentResponse', conversation_id: conversationId,
    generation_id: generationId, model, workspace_roots: [workspace.replace(/\\/g, '/')]
  };
  return {
    schema_version: 1, status: 'WAKE_CONFIRMED', task_id: taskId, task_token: token,
    phase, conversation_id: conversationId, generation_id: generationId,
    workspace, model, binding, event, claimed_at: '2026-12-19T05:10:42.902Z',
    completed_at: '2026-12-19T05:10:46.411Z', no_retry: true, receiver_exit_code: 0,
    receiver_status: 'UIA_WAKE_CONFIRMED', receiver_ok: true,
    receiver_send_method: 'UIA_INVOKE_NO_FOCUS', receiver_focus_was_changed: false,
    receiver_composer_empty_after_send: true, receiver_stages: terminalStages.slice(),
    ...overrides
  };
}

function writeClaim(root, claim, name = 'claim') {
  return write(root, path.join('state', 'cursor-wake-event-claims', name + '.json'), claim);
}

function mark(root, token, state, detail) {
  return cp.spawnSync(process.execPath, [markCli, 'mark', token, state, JSON.stringify(detail)], {
    cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root }
  });
}

test('sender-confirmed receipt settles and closes without a code Collection', t => {
  const f = fixture(t, 'TOKEN_RECEIPT_CONFIRMED');
  writeClaim(f.root, claimFixture(f.token));

  const marked = mark(f.root, f.token, 'DISPATCH_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
  assert.equal(marked.status, 0, marked.stdout + marked.stderr);
  const markedJson = JSON.parse(marked.stdout);
  assert.equal(markedJson.state.state, 'DISPATCH_RECEIPT_CONFIRMED');
  assert.equal(markedJson.state.detail.receipt_evidence.codex_thread_id, codexThreadId);
  assert.match(markedJson.state.detail.receipt_evidence.claim_sha256, /^[A-F0-9]{64}$/);

  const resolved = supervisor.resolve(f.root, f.batchId, f.token, 'DISPATCH_RECEIPT_CONFIRMED', 'receipt probe complete');
  assert.equal(resolved.tasks[0].resolution, 'DISPATCH_RECEIPT_CONFIRMED');
  const closed = supervisor.close(f.root, f.batchId);
  assert.equal(closed.batch.status, 'CLOSED');
  assert.equal(closed.batch.closure_snapshot[0].receipt_evidence.claim_sha256,
    markedJson.state.detail.receipt_evidence.claim_sha256);
  assert.equal(fs.existsSync(path.join(f.root, 'collections', f.token + '.json')), false);
});

test('recipient-confirmed uncertain sender remains explicitly unattributed and no-retry', t => {
  const f = fixture(t, 'TOKEN_RECIPIENT_ONLY');
  const claim = claimFixture(f.token, 'PlanReady', {
    status: 'SEND_UNCERTAIN_NO_RETRY', receiver_exit_code: 5,
    receiver_status: 'SEND_UNCERTAIN_NO_RETRY'
  });
  const claimFile = writeClaim(f.root, claim);
  const claimSha = crypto.createHash('sha256').update(fs.readFileSync(claimFile)).digest('hex').toUpperCase();
  write(f.root, path.join('state', 'cursor-wake-recipient-receipts', f.token + '.PlanReady.json'), {
    schema_version: 1, task_id: taskId, task_token: f.token, phase: 'PlanReady',
    status: 'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN', no_retry: true,
    source: 'CODEX_APP_READ_THREAD', sender_attribution: 'UNKNOWN',
    conversation_id: conversationId, generation_id: generationId, codex_thread_id: codexThreadId,
    turn_id: '7b02e7a2-251e-4488-b425-68e6b58f211e',
    user_message_id: '7b02e7a2-251e-4488-b425-68e6b58f211f',
    turn_started_at: '2026-12-19T05:10:44.000Z', workspace, model,
    receiver_status: claim.status, receiver_exit_code: claim.receiver_exit_code,
    receiver_send_method: claim.receiver_send_method, receiver_focus_was_changed: false
  });

  const marked = mark(f.root, f.token, 'RECIPIENT_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
  assert.equal(marked.status, 0, marked.stdout + marked.stderr);
  const evidence = JSON.parse(marked.stdout).state.detail.receipt_evidence;
  assert.equal(evidence.sender_attribution, 'UNKNOWN');
  assert.equal(evidence.no_retry, true);
  assert.equal(evidence.claim_sha256, claimSha);
  const resolved = supervisor.resolve(f.root, f.batchId, f.token,
    'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN', 'recipient readback only');
  assert.equal(resolved.tasks[0].resolution, 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN');
  assert.equal(supervisor.close(f.root, f.batchId).batch.status, 'CLOSED');
});

test('missing, wrong-task, wrong-workspace, and duplicate claims cannot mark success', t => {
  const missing = fixture(t, 'TOKEN_RECEIPT_MISSING');
  const missingResult = mark(missing.root, missing.token, 'DISPATCH_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
  assert.notEqual(missingResult.status, 0);
  assert.match(JSON.parse(missingResult.stdout).message, /RECEIPT_CLAIM_NOT_FOUND/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(missing.root, 'state', missing.token + '.json'))).state, 'DISPATCHED');

  for (const [token, overrides, error] of [
    ['TOKEN_RECEIPT_WRONG_TASK', { task_id: 'OTHER_TASK' }, 'RECEIPT_TASK_IDENTITY_MISMATCH'],
    ['TOKEN_RECEIPT_WRONG_WORKSPACE', { workspace: path.join(os.tmpdir(), 'other-workspace') }, 'RECEIPT_WORKSPACE_MISMATCH']
  ]) {
    const f = fixture(t, token);
    writeClaim(f.root, claimFixture(token, 'PlanReady', overrides));
    const result = mark(f.root, token, 'DISPATCH_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
    assert.notEqual(result.status, 0);
    assert.match(JSON.parse(result.stdout).message, new RegExp(error));
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'state', token + '.json'))).state, 'DISPATCHED');
  }

  const duplicate = fixture(t, 'TOKEN_RECEIPT_DUPLICATE');
  const duplicateClaim = claimFixture(duplicate.token);
  writeClaim(duplicate.root, duplicateClaim, 'claim-a');
  writeClaim(duplicate.root, duplicateClaim, 'claim-b');
  const duplicateResult = mark(duplicate.root, duplicate.token,
    'DISPATCH_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
  assert.notEqual(duplicateResult.status, 0);
  assert.match(JSON.parse(duplicateResult.stdout).message, /RECEIPT_CLAIM_NOT_UNIQUE/);
});

test('wrong phase, late recipient evidence, Collection bypass, and post-close mutation fail closed', t => {
  const f = fixture(t, 'TOKEN_RECEIPT_GUARDS');
  const claimFile = writeClaim(f.root, claimFixture(f.token));
  const wrongPhase = mark(f.root, f.token, 'DISPATCH_RECEIPT_CONFIRMED', { phase: 'BuildComplete' });
  assert.notEqual(wrongPhase.status, 0);
  assert.match(JSON.parse(wrongPhase.stdout).message, /RECEIPT_CLAIM_NOT_FOUND/);

  const marked = mark(f.root, f.token, 'DISPATCH_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
  assert.equal(marked.status, 0, marked.stdout + marked.stderr);
  write(f.root, path.join('collections', f.token + '.json'), { task_token: f.token });
  assert.throws(() => supervisor.resolve(f.root, f.batchId, f.token,
    'DISPATCH_RECEIPT_CONFIRMED', 'must not bypass Review'), /RECEIPT_SETTLEMENT_CANNOT_BYPASS_COLLECTION_REVIEW/);
  fs.rmSync(path.join(f.root, 'collections', f.token + '.json'));
  supervisor.resolve(f.root, f.batchId, f.token, 'DISPATCH_RECEIPT_CONFIRMED', 'probe');
  supervisor.close(f.root, f.batchId);
  const altered = claimFixture(f.token);
  altered.receiver_stages = altered.receiver_stages.filter(stage => stage !== 'message_marker_readback_verified');
  write(f.root, path.relative(f.root, claimFile), altered);
  assert.throws(() => supervisor.close(f.root, f.batchId), /SENDER_RECEIPT_EVIDENCE_INCOMPLETE|CLOSED_RECEIPT_SETTLEMENT_EVIDENCE_DRIFT/);
});

test('recipient settlement rejects wrong session and out-of-window turns', t => {
  for (const [token, receiptPatch, expectedError] of [
    ['TOKEN_RECIPIENT_WRONG_THREAD', { codex_thread_id: '11111111-1111-4111-8111-111111111111' }, 'RECIPIENT_RECEIPT_IDENTITY_MISMATCH'],
    ['TOKEN_RECIPIENT_LATE', { turn_started_at: '2026-12-19T05:11:00.000Z' }, 'RECIPIENT_RECEIPT_OUTSIDE_SENDER_WINDOW']
  ]) {
    const f = fixture(t, token);
    const claim = claimFixture(token, 'PlanReady', {
      status: 'SEND_UNCERTAIN_NO_RETRY', receiver_exit_code: 5,
      receiver_status: 'SEND_UNCERTAIN_NO_RETRY'
    });
    writeClaim(f.root, claim);
    write(f.root, path.join('state', 'cursor-wake-recipient-receipts', token + '.PlanReady.json'), {
      schema_version: 1, task_id: taskId, task_token: token, phase: 'PlanReady',
      status: 'RECIPIENT_TURN_CONFIRMED_SENDER_UNCERTAIN', no_retry: true,
      source: 'CODEX_APP_READ_THREAD', sender_attribution: 'UNKNOWN',
      conversation_id: conversationId, generation_id: generationId, codex_thread_id: codexThreadId,
      turn_id: '7b02e7a2-251e-4488-b425-68e6b58f211e',
      user_message_id: '7b02e7a2-251e-4488-b425-68e6b58f211f',
      turn_started_at: '2026-12-19T05:10:44.000Z', workspace, model,
      receiver_status: claim.status, receiver_exit_code: claim.receiver_exit_code,
      receiver_send_method: claim.receiver_send_method, receiver_focus_was_changed: false,
      ...receiptPatch
    });
    const result = mark(f.root, token, 'RECIPIENT_RECEIPT_CONFIRMED', { phase: 'PlanReady' });
    assert.notEqual(result.status, 0);
    assert.match(JSON.parse(result.stdout).message, new RegExp(expectedError));
  }
});
