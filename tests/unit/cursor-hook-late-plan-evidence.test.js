'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test, after } = require('node:test');

const repo = path.resolve(__dirname, '../..');
const consumer = path.join(repo, 'src/watchers/cursor-hook-wake-consumer.js');
const watchdog = path.join(repo, 'src/watchers/controller-activity-watchdog.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-hook-late-plan-'));
const dataRoot = path.join(root, 'data');
const fixture = path.join(root, 'receiver-fixture.js');
const callsFile = path.join(root, 'receiver-calls.json');
const capturesFile = path.join(root, 'receiver-captures.json');
const conversation = 'e9f00000-0000-4000-8000-000000000004';
const generation = 'e9f00000-0000-4000-8000-000000000006';
const oldGeneration = 'e9f00000-0000-4000-8000-000000000007';
const token = 'DOT_INFRA_LATE_PLAN_20261220_01';
const planToken = 'PLAN_INFRA_LATE_PLAN_20261220_01';
const workspace = 'D:\\Axelit\\.工作\\Multiagent_Loop';
const traceRoot = path.join(root, 'traces');
const traceDirectory = path.join(traceRoot, 'Multiagent_Loop', conversation);
const transcriptPath = path.join(traceDirectory, 'transcript.jsonl');
after(() => fs.rmSync(root, { recursive: true, force: true }));

fs.mkdirSync(path.join(dataRoot, 'state'), { recursive: true });
fs.mkdirSync(path.join(root, 'plans'), { recursive: true });
fs.mkdirSync(traceDirectory, { recursive: true });
fs.writeFileSync(path.join(dataRoot, 'state', 'cursor-wake-binding.json'), JSON.stringify({
  schema_version: 1,
  state: 'ARMED',
  no_retry: true,
  task_id: 'DOT-INFRA-LATE-PLAN-20261220-01',
  task_token: token,
  plan_token: planToken,
  phase: 'PlanReady',
  expected_workspace: workspace,
  expected_model: 'claude-opus-5-5-xhigh-fast',
  codex_thread_id: 'e9f00000-0000-4000-8000-000000000001',
  codex_thread_title: 'Multiagent Loop infrastructure Codex',
  plans_directory: path.join(root, 'plans'),
  conversation_id: null,
  task_started_utc: '2026-12-20T00:00:00.000Z'
}));
fs.writeFileSync(path.join(traceDirectory, 'session.jsonl'), JSON.stringify({
  conversation_id: conversation,
  hook_event_name: 'sessionStart',
  workspace_root: workspace,
  model: 'claude-opus-5-5-xhigh-fast',
  timestamp: '2026-12-20T00:00:01.000Z'
}) + '\n');
fs.writeFileSync(path.join(traceDirectory, 'responses.jsonl'), [JSON.stringify({
  conversation_id: conversation,
  hook_event_name: 'afterAgentResponse',
  generation_id: oldGeneration,
  workspace_root: workspace,
  model: 'claude-opus-5-5-xhigh-fast',
  timestamp: '2026-12-20T00:00:01.500Z',
  transcript_path: transcriptPath
}), JSON.stringify({
  conversation_id: conversation,
  hook_event_name: 'afterAgentResponse',
  generation_id: generation,
  workspace_root: workspace,
  model: 'claude-opus-5-5-xhigh-fast',
  timestamp: '2026-12-20T00:00:02.000Z',
  transcript_path: transcriptPath
})].join('\n') + '\n');
fs.writeFileSync(transcriptPath, JSON.stringify({ type: 'turn_ended', status: 'success' }) + '\n');

fs.writeFileSync(fixture, String.raw`
const fs = require('node:fs');
const cp = require('node:child_process');
const realSpawnSync = cp.spawnSync.bind(cp);
const callsFile = process.env.FIXTURE_CALLS_FILE;
const capturesFile = process.env.FIXTURE_CAPTURES_FILE;
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
cp.spawnSync = (command, args, options) => {
  if (command !== 'powershell.exe') throw new Error('UNEXPECTED_CHILD_PROCESS');
  const calls = read(callsFile);
  calls.push({ command, generation_id: args[args.indexOf('-ExpectedGenerationId') + 1] });
  fs.writeFileSync(callsFile, JSON.stringify(calls));
  if (process.env.FIXTURE_RESULT === 'SEND_UNCERTAIN') return {
    status: 5, signal: null,
    stdout: JSON.stringify({ code: 'SEND_UNCERTAIN_NO_RETRY', ok: false }) + '\n',
    stderr: 'UIA_WAKE_STAGE:uia_send_button_invoke_start\n'
  };
  const validateOnly = args.some(value => String(value).toLowerCase() === '-validateonly');
  if (process.env.FIXTURE_RESULT === 'BUSY_TIMEOUT' && !validateOnly) return {
    status: 5, signal: null,
    stdout: JSON.stringify({ code: 'TARGET_BUSY_IDLE_TIMEOUT', ok: false, send_attempted: false }) + '\n',
    stderr: 'UIA_WAKE_STAGE:expected_generation_found\nUIA_WAKE_STAGE:transcript_success_verified\n'+
      'UIA_WAKE_STAGE:target_selection_readback_complete\nUIA_WAKE_STAGE:target_thread_busy_waiting\n'
  };
  const result = realSpawnSync('pwsh.exe', validateOnly ? args : [...args, '-ValidateOnly'], options);
  if (result.status === 0) {
    const rows = String(result.stdout || '').split(/\r?\n/).filter(Boolean);
    const terminal = rows.map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean).at(-1);
    if (terminal?.code === 'VALIDATED_NO_SEND' && !validateOnly) {
      const value = flag => args[args.indexOf(flag) + 1];
      const captures = read(capturesFile);
      captures.push({ task_id: value('-TaskId'), task_token: value('-TaskToken'),
        plan_token: value('-PlanToken'), phase: value('-Phase'),
        conversation_id: value('-ConversationId'), generation_id: terminal.generation_id,
        workspace: value('-ExpectedWorkspace'), model: value('-ExpectedModel'),
        mode: 'TEST_RECEIVER_CAPTURE_NO_SEND' });
      fs.writeFileSync(capturesFile, JSON.stringify(captures));
    }
  }
  return result;
};
`);

function invoke(event, result, selectedRoot = dataRoot) {
  const env = {
    ...process.env,
    CONTROLLER_LOOP_ROOT: selectedRoot,
    FIXTURE_CALLS_FILE: callsFile,
    FIXTURE_CAPTURES_FILE: capturesFile,
    FIXTURE_RESULT: result,
    CONTROLLER_LOOP_TRACE_ROOT: traceRoot,
    CONTROLLER_LOOP_PROJECTS_ROOT: path.join(root, 'projects'),
    FIXTURE_TASK_TOKEN: token,
    NODE_OPTIONS: `--require=${fixture}`
  };
  const stdout = execFileSync(process.execPath, [consumer], {
    cwd: repo,
    env,
    input: JSON.stringify(event),
    encoding: 'utf8',
    windowsHide: true
  });
  return JSON.parse(stdout.trim());
}

function runExistingWatchdogOnce(result = 'NORMAL', command = 'once', selectedRoot = dataRoot) {
  const env = {
    ...process.env,
    CONTROLLER_LOOP_ROOT: selectedRoot,
    CONTROLLER_LOOP_TRACE_ROOT: traceRoot,
    FIXTURE_CALLS_FILE: callsFile,
    FIXTURE_CAPTURES_FILE: capturesFile,
    FIXTURE_RESULT: result,
    NODE_OPTIONS: `--require=${fixture}`
  };
  const stdout = execFileSync(process.execPath, [watchdog, command], {
    cwd: repo, env, encoding: 'utf8', windowsHide: true
  });
  return JSON.parse(stdout.trim());
}

function hookEvent(id = generation) {
  return {
    hook_event_name: 'afterAgentResponse',
    conversation_id: conversation,
    generation_id: id,
    model: 'claude-opus-5-5-xhigh-fast',
    workspace_roots: ['/d:/Axelit/.工作/Multiagent_Loop'],
    text: 'must not enter claim or fixture output'
  };
}

test('existing watchdog consumes late Plan evidence without a second Hook event', t => {
  const first = invoke(hookEvent(), 'PLAN_MISSING');
  assert.equal(first.status, 'EXPECTED_GENERATION_PLAN_BINDING_MISSING');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);
  assert.equal(fs.existsSync(capturesFile), false);
  const firstClaim = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  assert.equal(firstClaim.receiver_send_attempted, false);
  assert.equal(firstClaim.safe_no_send_retry_count, 0);

  runExistingWatchdogOnce('NORMAL', 'dry-run');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);

  const stillMissing = runExistingWatchdogOnce();
  assert.equal(stillMissing.late_plan_reconciliation.plan_pending, 1);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 2);
  assert.equal(fs.existsSync(capturesFile), false);
  assert.equal(JSON.parse(fs.readFileSync(first.claim_file, 'utf8')).safe_no_send_retry_count, 0);

  fs.writeFileSync(path.join(root, 'plans', 'late.plan.md'), [
    'TASK_ID: DOT-INFRA-LATE-PLAN-20261220-01',
    `TASK_TOKEN: ${token}`,
    `PLAN_TOKEN: ${planToken}`,
    ''
  ].join('\n'));

  const lateEvidence = runExistingWatchdogOnce();
  assert.equal(lateEvidence.late_plan_reconciliation.validated_no_send, 1);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(capturesFile, 'utf8')), [{
    task_id: 'DOT-INFRA-LATE-PLAN-20261220-01',
    task_token: token,
    plan_token: planToken,
    phase: 'PlanReady',
    conversation_id: conversation,
    generation_id: generation,
    workspace,
    model: 'claude-opus-5-5-xhigh-fast',
    mode: 'TEST_RECEIVER_CAPTURE_NO_SEND'
  }]);
  const retriedClaim = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  assert.equal(retriedClaim.safe_no_send_retry_count, 1);

  assert.equal(runExistingWatchdogOnce().late_plan_reconciliation.validated_no_send, 0);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 4);
  assert.equal(invoke(hookEvent(), 'PLAN_READY').status, 'DUPLICATE_EVENT_NO_RETRY');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 4);

  const stale = invoke(hookEvent(oldGeneration), 'PLAN_READY');
  assert.equal(stale.status, 'EXPECTED_GENERATION_SUPERSEDED');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 5);
  assert.equal(JSON.parse(fs.readFileSync(capturesFile, 'utf8')).length, 1);
  assert.equal(invoke(hookEvent(oldGeneration), 'PLAN_READY').status, 'DUPLICATE_EVENT_NO_RETRY');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 5);
});

test('ambiguous send outcome never retries the receiver', t => {
  fs.writeFileSync(callsFile, '[]');
  if (fs.existsSync(capturesFile)) fs.unlinkSync(capturesFile);
  const ambiguousRoot = path.join(root, 'ambiguous-data');
  fs.mkdirSync(path.join(ambiguousRoot, 'state'), { recursive: true });
  fs.copyFileSync(path.join(dataRoot, 'state', 'cursor-wake-binding.json'),
    path.join(ambiguousRoot, 'state', 'cursor-wake-binding.json'));

  const env = {
    ...process.env,
    CONTROLLER_LOOP_ROOT: ambiguousRoot,
    FIXTURE_CALLS_FILE: callsFile,
    FIXTURE_CAPTURES_FILE: capturesFile,
    FIXTURE_RESULT: 'SEND_UNCERTAIN',
    CONTROLLER_LOOP_TRACE_ROOT: traceRoot,
    CONTROLLER_LOOP_PROJECTS_ROOT: path.join(root, 'projects'),
    FIXTURE_TASK_TOKEN: token,
    NODE_OPTIONS: `--require=${fixture}`
  };
  const run = () => JSON.parse(execFileSync(process.execPath, [consumer], {
    cwd: repo, env, input: JSON.stringify(hookEvent()), encoding: 'utf8', windowsHide: true
  }).trim());
  assert.equal(run().status, 'SEND_UNCERTAIN_NO_RETRY');
  assert.equal(run().status, 'DUPLICATE_EVENT_NO_RETRY');
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);
  assert.equal(fs.existsSync(capturesFile), false);
});

test('watchdog retries an explicitly no-send busy timeout once for the same event after exact Plan validation', t => {
  const busyRoot = path.join(root, 'busy-data');
  fs.mkdirSync(path.join(busyRoot, 'state'), { recursive: true });
  fs.mkdirSync(path.join(busyRoot, 'plans'), { recursive: true });
  const busyBinding=JSON.parse(fs.readFileSync(path.join(dataRoot, 'state', 'cursor-wake-binding.json'),'utf8'));
  busyBinding.plans_directory=path.join(busyRoot,'plans');
  fs.writeFileSync(path.join(busyRoot, 'state', 'cursor-wake-binding.json'),JSON.stringify(busyBinding));
  fs.writeFileSync(path.join(busyRoot, 'plans', 'busy.plan.md'), [
    'TASK_ID: DOT-INFRA-LATE-PLAN-20261220-01', `TASK_TOKEN: ${token}`, `PLAN_TOKEN: ${planToken}`, ''
  ].join('\n'));
  fs.writeFileSync(callsFile, '[]');
  if (fs.existsSync(capturesFile)) fs.unlinkSync(capturesFile);

  const first = invoke(hookEvent(), 'BUSY_TIMEOUT', busyRoot);
  assert.equal(first.status, 'TARGET_BUSY_IDLE_TIMEOUT');
  const claim = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  assert.equal(claim.receiver_send_attempted, false);
  assert.equal(claim.receiver_exit_code, 5);
  assert.equal(claim.receiver_stages.includes('target_thread_busy_waiting'), true);
  assert.equal(claim.receiver_stages.includes('uia_send_button_invoke_start'), false);
  assert.equal(claim.receiver_failure_details.component_sha256.length, 64);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);

  const retried = runExistingWatchdogOnce('NORMAL', 'once', busyRoot);
  assert.equal(retried.late_plan_reconciliation.busy_timeout_retry, 1,
    JSON.stringify({summary:retried.late_plan_reconciliation,claim:JSON.parse(fs.readFileSync(first.claim_file,'utf8'))}));
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 3,
    'exact Plan validation and one receiver invocation');
  const retriedClaim = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  assert.equal(retriedClaim.safe_no_send_retry_count, 1);
  assert.equal(retriedClaim.safe_no_send_retry_reason, 'TARGET_BUSY_IDLE_TIMEOUT');
  assert.deepEqual(JSON.parse(fs.readFileSync(capturesFile, 'utf8')).map(row => row.generation_id), [generation]);

  runExistingWatchdogOnce('NORMAL', 'once', busyRoot);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 3,
    'a second reconciliation pass must not invoke the same event again');
});

test('old null send evidence and send-start evidence are never upgraded into retry eligibility', t => {
  const unknownRoot = path.join(root, 'unknown-send-data');
  fs.mkdirSync(path.join(unknownRoot, 'state'), { recursive: true });
  fs.copyFileSync(path.join(dataRoot, 'state', 'cursor-wake-binding.json'),
    path.join(unknownRoot, 'state', 'cursor-wake-binding.json'));
  fs.writeFileSync(callsFile, '[]');
  const first = invoke(hookEvent(), 'BUSY_TIMEOUT', unknownRoot);
  const claim = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  claim.receiver_send_attempted = null;
  fs.writeFileSync(first.claim_file, JSON.stringify(claim));
  runExistingWatchdogOnce('NORMAL', 'once', unknownRoot);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);
  const unchanged = JSON.parse(fs.readFileSync(first.claim_file, 'utf8'));
  assert.equal(unchanged.receiver_send_attempted, null);
  assert.equal(unchanged.safe_no_send_retry_count, 0);

  const sendRoot = path.join(root, 'send-start-data');
  fs.mkdirSync(path.join(sendRoot, 'state'), { recursive: true });
  fs.copyFileSync(path.join(dataRoot, 'state', 'cursor-wake-binding.json'),
    path.join(sendRoot, 'state', 'cursor-wake-binding.json'));
  fs.writeFileSync(callsFile, '[]');
  const uncertain = invoke(hookEvent(), 'SEND_UNCERTAIN', sendRoot);
  runExistingWatchdogOnce('NORMAL', 'once', sendRoot);
  assert.equal(JSON.parse(fs.readFileSync(callsFile, 'utf8')).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(uncertain.claim_file, 'utf8')).receiver_send_attempted, true);
});
