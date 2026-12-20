'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { consume, inspectPhaseOutcome } = require('../../src/watchers/cursor-hook-wake-consumer.js');

const uuidA = 'e9f00000-0000-4000-8000-000000000001';
const uuidB = 'e9f00000-0000-4000-8000-000000000002';
const uuidC = 'e9f00000-0000-4000-8000-000000000003';
const token = 'DOT_INFRA_38_HOOK_AUDIT_TEST_20261220';
const privatePath = 'D:\\private\\customer\\repo';
const privateText = 'private prompt and response must never be stored';

const binding = {
  schema_version: 1,
  state: 'ARMED',
  no_retry: true,
  task_id: 'TEST-38',
  task_token: token,
  plan_token: 'PLAN_INFRA_38_HOOK_AUDIT_TEST_20261220',
  phase: 'PlanReady',
  expected_workspace: 'D:\\workspace\\project',
  expected_model: 'claude-opus-5-5-xhigh-fast',
  codex_thread_id: 'e9f00000-0000-4000-8000-000000000009',
  codex_thread_title: 'test',
  plans_directory: 'C:\\temp\\plans',
  conversation_id: uuidA,
};

function event(overrides = {}) {
  return {
    hook_event_name: 'afterAgentResponse',
    conversation_id: uuidA,
    generation_id: uuidB,
    model: 'claude-opus-5-5-xhigh-fast',
    workspace_roots: ['/d:/workspace/project'],
    text: privateText,
    ...overrides,
  };
}

const roots = [];

function setup(testBinding = binding) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ml38-hook-audit-fixture-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'state', 'cursor-wake-binding.json'),
    JSON.stringify(testBinding),
  );
  return root;
}

function records(root) {
  const directory = path.join(root, 'state', 'cursor-wake-event-rejections');
  return fs.existsSync(directory)
    ? fs.readdirSync(directory).filter((name) => name.endsWith('.json'))
        .map((name) => path.join(directory, name))
    : [];
}

function claims(root) {
  const directory = path.join(root, 'state', 'cursor-wake-event-claims');
  return fs.existsSync(directory)
    ? fs.readdirSync(directory).filter((name) => name.endsWith('.json'))
    : [];
}

function fakeReceiver() {
  let count = 0;
  return {
    get count() { return count; },
    run(file) {
      count += 1;
      const claim = JSON.parse(fs.readFileSync(file, 'utf8'));
      const receipt = {
        ...claim,
        status: 'WAKE_CONFIRMED',
        receiver_status: 'UIA_WAKE_CONFIRMED',
        receiver_ok: true,
        receiver_exit_code: 0,
      };
      fs.writeFileSync(file, JSON.stringify(receipt));
      return receipt;
    },
  };
}

test.after(() => {
  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    const resolvedTemp = path.resolve(os.tmpdir());
    if (!resolvedRoot.startsWith(resolvedTemp + path.sep)) {
      throw Error('refuse temp cleanup');
    }
    fs.rmSync(resolvedRoot, { recursive: true, force: true });
  }
});

test('no records are observation-only absence, not proof of no event', () => {
  const result = inspectPhaseOutcome(setup(), token, 'PlanReady');
  assert.equal(result.status, 'NO_EVENT_OBSERVED');
  assert.equal(result.certainty, 'NOT_PROOF_OF_ABSENCE');
});

test('untrusted wrong-model text is redacted without a claim or wake', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const result = consume(event({ model: privatePath + ' ' + privateText }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'EVENT_MODEL_MISMATCH');
  assert.equal(result.rejection_recorded, true);
  assert.equal(records(root).length, 1);
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);

  const raw = fs.readFileSync(records(root)[0], 'utf8');
  assert.ok(!raw.includes(privateText));
  assert.ok(!raw.includes(privatePath));
  assert.ok(!raw.includes(binding.expected_workspace));
  assert.equal(JSON.parse(raw).observed_model, undefined);
  const outcome = inspectPhaseOutcome(root, token, 'PlanReady');
  assert.equal(outcome.status, 'EXPLICIT_REJECTION');
  assert.deepEqual(outcome.reason_codes, ['EVENT_MODEL_MISMATCH']);
});

test('wrong conversation is recorded without a claim or wake', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const result = consume(event({ conversation_id: uuidC }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'EVENT_CONVERSATION_MISMATCH');
  assert.equal(records(root).length, 1);
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
});

test('wrong workspace is recorded without persisting its path or waking', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const result = consume(event({ workspace_roots: [privatePath] }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'EVENT_WORKSPACE_MISMATCH');
  assert.equal(records(root).length, 1);
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
  const raw = fs.readFileSync(records(root)[0], 'utf8');
  assert.ok(!raw.includes(privatePath));
});

test('duplicate rejection is idempotent', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const rejected = event({ model: 'gemini-4-neon-high' });
  consume(rejected, { dataRoot: root, wakerPath: __filename, runClaimFn: receiver.run });
  consume(rejected, { dataRoot: root, wakerPath: __filename, runClaimFn: receiver.run });

  assert.equal(records(root).length, 1);
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
});

test('matching event wakes once and duplicate is blocked by the existing claim', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const matched = event();
  const first = consume(matched, { dataRoot: root, wakerPath: __filename, runClaimFn: receiver.run });
  const second = consume(matched, { dataRoot: root, wakerPath: __filename, runClaimFn: receiver.run });

  assert.equal(first.status, 'WAKE_CONFIRMED');
  assert.equal(second.status, 'DUPLICATE_EVENT_NO_RETRY');
  assert.equal(receiver.count, 1);
  assert.equal(claims(root).length, 1);
  assert.equal(records(root).length, 0);
  assert.equal(inspectPhaseOutcome(root, token, 'PlanReady').status, 'MATCHED');
});

test('audit persistence failure fails closed', () => {
  const root = setup();
  const receiver = fakeReceiver();
  fs.writeFileSync(path.join(root, 'state', 'cursor-wake-event-rejections'), 'block mkdir');
  const result = consume(event({ model: 'gemini-4-neon-high' }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'REJECTION_AUDIT_WRITE_FAILED_NO_SEND');
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
});

test('busy audit lock fails closed and reads as unknown', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const directory = path.join(root, 'state', 'cursor-wake-event-rejections');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, token + '.PlanReady.audit.lock'), 'busy');
  const result = consume(event({ model: 'gemini-4-neon-high' }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'REJECTION_AUDIT_BUSY_NO_SEND');
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
  assert.equal(inspectPhaseOutcome(root, token, 'PlanReady').status, 'UNKNOWN');
});

test('malformed confirmed claim remains unknown', () => {
  const root = setup();
  const directory = path.join(root, 'state', 'cursor-wake-event-claims');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'stale.json'), JSON.stringify({
    task_token: token,
    phase: 'PlanReady',
    status: 'WAKE_CONFIRMED',
  }));

  assert.deepEqual(inspectPhaseOutcome(root, token, 'PlanReady'), {
    status: 'UNKNOWN',
    reason_code: 'WAKE_CLAIM_IDENTITY_INVALID',
  });
});

test('unconfirmed wake claim remains unknown, not a rejection', () => {
  const root = setup();
  const directory = path.join(root, 'state', 'cursor-wake-event-claims');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'pending.json'), JSON.stringify({
    task_token: token,
    phase: 'PlanReady',
    status: 'RECEIVER_LAUNCH_FAILED_NO_RETRY',
  }));

  assert.deepEqual(inspectPhaseOutcome(root, token, 'PlanReady'), {
    status: 'UNKNOWN',
    reason_code: 'MATCHED_EVENT_WAKE_UNCONFIRMED',
  });
});

test('audit cap is bounded and leaves an unknown marker', () => {
  const root = setup();
  const receiver = fakeReceiver();
  const directory = path.join(root, 'state', 'cursor-wake-event-rejections');
  fs.mkdirSync(directory, { recursive: true });
  for (let i = 0; i < 32; i += 1) {
    fs.writeFileSync(path.join(directory, `${token}.PlanReady.seed${i}.json`), JSON.stringify({
      schema_version: 1,
      task_token: token,
      phase: 'PlanReady',
      outcome: 'EXPLICIT_REJECTION',
      reason_code: 'EVENT_MODEL_MISMATCH',
    }));
  }
  const result = consume(event({ model: 'gemini-4-neon-high', generation_id: uuidC }), {
    dataRoot: root,
    wakerPath: __filename,
    runClaimFn: receiver.run,
  });

  assert.equal(result.status, 'REJECTION_AUDIT_CAP_REACHED_NO_SEND');
  assert.equal(claims(root).length, 0);
  assert.equal(receiver.count, 0);
  assert.equal(inspectPhaseOutcome(root, token, 'PlanReady').status, 'UNKNOWN');
  assert.ok(records(root).length <= 33);
});

test('production stdin entry records rejection without launching receiver', () => {
  const root = setup();
  const consumer = path.resolve(__dirname, '../../src/watchers/cursor-hook-wake-consumer.js');
  const result = spawnSync(process.execPath, [consumer], {
    input: JSON.stringify(event({ model: 'gemini-4-neon-high' })),
    encoding: 'utf8',
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root },
  });

  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout.trim());
  assert.equal(receipt.status, 'EVENT_MODEL_MISMATCH');
  assert.equal(receipt.rejection_recorded, true);
  assert.equal(claims(root).length, 0);
  assert.equal(records(root).length, 1);
});
