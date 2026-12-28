'use strict';
/**
 * agy-cli-executor.test.js
 *
 * Synthetic end-to-end tests for the thin Antigravity CLI executor:
 * - Single-slot Plan -> collect-plan -> review ACCEPTED -> freeze-build-scope
 *   -> arm-build -> same-conversation Build -> collect -> review ACCEPTED
 *   -> batch close -> settle-task-slot (with provider_generation_id === null,
 *   usage_observed === false, preexisting dirty file preserved, Cursor compat
 *   pointer untouched).
 * - Negative cases: Build refused without ACCEPTED review, Plan mutation
 *   violation marks pool slot UNKNOWN, Build scope violation blocks ACCEPTED,
 *   quota exhaustion (NOT_SUBMITTED) enables opt-in next-task Cursor fallback
 *   while network errors do not.
 * - Multi-slot pool isolation: capacity 2 (2 agy-cli) and capacity 3
 *   (2 agy-cli + 1 cursor) + executor mismatch / workspace conflict rejection.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const { CODE_ROOT } = require('../../src/core/paths.js');
const pool = require('../../src/core/worker-resource-pool.js');
const poolStore = require('../../src/core/worker-pool-store.js');
const targetContract = require('../../src/core/worker-resource-target.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
const agyContract = require('../../src/core/agy-cli-contract.js');
const runtimeQuiescence = require('../../src/core/runtime-quiescence.js');
const runtimePathScope = require('../../src/core/runtime-path-scope.js');
const runtimeQuiescenceCli = require('../../src/core/runtime-quiescence-cli.js');
const agyRunner = require('../../src/driver/agy-primary-task-runner.js');

const shaFile = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase();
const realTmpDir = () => (fs.realpathSync.native ? fs.realpathSync.native(os.tmpdir()) : fs.realpathSync(os.tmpdir()));

function git(cwd, ...args) {
  const r = cp.spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ' failed: ' + r.stderr);
  return r.stdout.trim();
}

function makeFakeAgyStub(dir) {
  const stub = path.join(dir, 'fake-agy.js');
  const script = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('antigravity-cli 0.0.1-synthetic\\n');
  process.exit(0);
}
if (args[0] === 'usage' && args.includes('--json')) {
  const nowMs = Date.now();
  process.stdout.write(JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                window: 'weekly',
                remaining_fraction: 0.8,
                exhausted: false,
                reset_time: new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString()
              },
              {
                id: 'gemini-5h',
                window: '5h',
                remaining_fraction: 0.9,
                exhausted: false,
                reset_time: new Date(nowMs + 5 * 60 * 60 * 1000).toISOString()
              }
            ]
          }
        ]
      }
    }
  }) + '\\n');
  process.exit(0);
}
const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const mode = get('--mode');
const model = get('--model');
const conv = get('--conversation') || '11111111-2222-4333-8444-555555555555';
const prompt = args[args.length - 1] || '';
const token = (prompt.match(/TASK_TOKEN:\\s*([A-Z0-9_]+)/) || [])[1] || '';
const planToken = (prompt.match(/PLAN_TOKEN:\\s*([A-Z0-9_]+)/) || [])[1] || '';
const scenario = process.env.FAKE_AGY_SCENARIO || 'happy';
const delayMs = Number(process.env.FAKE_AGY_DELAY_MS || '0');
const taskId = (prompt.match(/TASK_ID:\\s*([A-Za-z0-9_.-]+)/) || [])[1] || 'DOT-AGY-SYNTH-001';
const run = () => {

if (scenario === 'quota') {
  process.stderr.write('HTTP 429 RESOURCE_EXHAUSTED: quota exceeded\\n');
  process.exit(1);
}
if (scenario === 'helium-short') {
  process.stdout.write(JSON.stringify({
    type: 'init', conversation_id: conv, model: model,
    thinking: 'DO_NOT_LEAK_REASONING'
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'result', status: 'success', conversation_id: conv,
    response: 'I will inspect the repository structure and existing contracts read-only.'
  }) + '\\n');
  process.exit(0);
}
if (scenario === 'helium-truncated') {
  process.stdout.write(JSON.stringify({
    type: 'init', conversation_id: conv, model: model
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'result', status: 'success', conversation_id: conv,
    response: '# Plan\\n' + 'A'.repeat(9000)
  }) + '\\n');
  process.exit(0);
}
if (scenario === 'ar05-ambiguous-exit0') {
  process.stdout.write(JSON.stringify({
    type: 'init', conversation_id: conv, model: model, thinking: 'PRIVATE_AR05_THOUGHT'
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'step_update', step_index: 1, step_type: 'tool', tool_name: 'read_file', state: 'ERROR', is_error: true, path: 'src/app.js'
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'step_update', step_index: 2, step_type: 'agent_response', state: 'DONE', text_delta: 'partial'
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'result', status: 'success', conversation_id: conv,
    response: 'HEAD_START ' + 'B'.repeat(8500) + ' TAIL_END_MARKER'
  }) + '\\n');
  process.exit(0);
}
if (scenario === 'network') {
  process.stderr.write('connect ECONNRESET\\n');
  process.exit(1);
}

process.stdout.write(JSON.stringify({
  type: 'init',
  conversation_id: conv,
  model: scenario === 'wrong-model' ? 'other-model' : model,
  thinking: 'DO_NOT_LEAK_REASONING'
}) + '\\n');

if (mode === 'plan') {
  if (!prompt.startsWith('TASK_TOKEN: ' + token + '\\n') || prompt.trimEnd().split(/\\r?\\n/).at(-1) !== 'PLAN_TOKEN: ' + planToken) {
    process.stderr.write('AGY_STUB_PLAN_PROMPT_FOOTER_MISMATCH\\n');
    process.exit(3);
  }
  if (scenario === 'plan-mutate') {
    fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'mutated-in-plan\\n');
  }
  process.stdout.write(JSON.stringify({
    type: 'step_update', tool_name: 'read_file', state: 'completed', path: 'src/app.js'
  }) + '\\n');
  const proposal = {
    schema_version: 1,
    files: [{ path: 'src/app.js', intent: 'MODIFY', owner: 'app', reason: 'Update greeting' }],
    interfaces: ['exports greeting string'],
    invariants: ['preexisting dirty file untouched']
  };
  const planText = [
    'TASK_ID: ' + taskId,
    'TASK_TOKEN: ' + token,
    ...(process.env.FAKE_AGY_SUPPLEMENT || process.env.FAKE_AGY_LONG_PLAN ? ['x'.repeat(9000), 'PLAN_END_SENTINEL'] : []),
    '\`\`\`build-scope-proposal-v1',
    JSON.stringify(proposal, null, 2),
    '\`\`\`',
    'PLAN_TOKEN: ' + planToken
  ].join('\\n');
  process.stdout.write(JSON.stringify({ type: 'result', status: 'success', response: planText }) + '\\n');
  process.exit(0);
}

if (mode === 'accept-edits') {
  if (process.env.FAKE_AGY_LONG_PLAN && !prompt.includes('PLAN_END_SENTINEL')) {
    process.stderr.write('AGY_STUB_FULL_PLAN_MISSING\\n');
    process.exit(4);
  }
  if (scenario === 'agent-permission-denied') {
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 0, step_type: 'TOOL_CALL',
      tool_name: 'run_command', state: 'ERROR', is_error: true, path: 'src/app.js'
    }) + '\\n');
    process.stderr.write('tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', is_error: false, response: ''
    }) + '\\n');
    process.exit(0);
  }
  if (scenario === 'agent-missing-token') {
    fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated-no-token";\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 0, step_type: 'TOOL_CALL',
      tool_name: 'edit_file', state: 'COMPLETED', path: 'src/app.js'
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', response: 'Applied change without footer.'
    }) + '\\n');
    process.exit(0);
  }
  if (scenario === 'agent-dirty-tamper') {
    fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated";\\n');
    fs.writeFileSync(path.join(process.cwd(), 'dirty.txt'), 'clobbered-user-edit\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 0, step_type: 'TOOL_CALL',
      tool_name: 'edit_file', state: 'COMPLETED', path: 'src/app.js'
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', response: 'Tampered dirty file.\\nTASK_TOKEN: ' + token
    }) + '\\n');
    process.exit(0);
  }
  if (scenario === 'agent-truncated') {
    fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated";\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', response: 'X'.repeat(9000) + '\\nTASK_TOKEN: ' + token
    }) + '\\n');
    process.exit(0);
  }
  if (scenario === 'build-read-err-recovered' || scenario === 'build-read-err-delta-conflict' ||
      scenario === 'build-read-err-edit' || scenario === 'build-read-err-no-changes') {
    const body = 'Build verified after read_file recovery.\\n' + 'H'.repeat(5116) + '\\nTASK_TOKEN: ' + token;
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 23, step_type: 'tool_call',
      tool_name: scenario === 'build-read-err-edit' ? 'edit_file' : 'read_file',
      state: 'ERROR', is_error: true, path: 'src/missing.js'
    }) + '\\n');
    if (scenario !== 'build-read-err-no-changes') {
      fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated-1921";\\n');
    }
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 24, step_type: 'tool_call',
      tool_name: 'edit_file', state: 'COMPLETED', path: 'src/app.js'
    }) + '\\n');
    const deltaText = scenario === 'build-read-err-delta-conflict'
      ? 'CONFLICTING_DELTA\\nTASK_TOKEN: ' + token
      : body;
    process.stdout.write(JSON.stringify({
      type: 'step_update', conversation_id: conv, step_index: 25, step_type: 'agent_response',
      state: 'ACTIVE', text_delta: deltaText.slice(0, 1200)
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', conversation_id: conv, step_index: 25, step_type: 'agent_response',
      state: 'DONE', text_delta: deltaText.slice(1200)
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', is_error: false, response: body
    }) + '\\n');
    process.exit(0);
  }
  if (scenario.startsWith('build-edit-err-')) {
    const body = 'Build verified after edit_file recovery.\\n' + 'E'.repeat(1600) + '\\nTASK_TOKEN: ' + token;
    const errStep = {
      type: 'step_update', step_index: 23, step_type: 'tool_call',
      tool_name: 'edit_file', state: 'ERROR', is_error: true
    };
    if (scenario === 'build-edit-err-escaping-target') errStep.path = '../outside.js';
    else if (scenario !== 'build-edit-err-null-target') errStep.path = 'src/app.js';
    process.stdout.write(JSON.stringify(errStep) + '\\n');
    if (scenario === 'build-edit-err-unknown-tool') {
      process.stdout.write(JSON.stringify({
        type: 'step_update', step_index: 24, step_type: 'tool_call',
        tool_name: 'unknown_tool', state: 'COMPLETED'
      }) + '\\n');
    }
    fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated-edit-rec";\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', step_index: 25, step_type: 'tool_call',
      tool_name: scenario === 'build-edit-err-no-later-edit' ? 'read_file' : 'edit_file',
      state: 'COMPLETED', path: 'src/app.js'
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', conversation_id: conv, step_index: 26, step_type: 'agent_response',
      state: 'ACTIVE', text_delta: body.slice(0, 700)
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'step_update', conversation_id: conv, step_index: 26, step_type: 'agent_response',
      state: 'DONE', text_delta: body.slice(700)
    }) + '\\n');
    process.stdout.write(JSON.stringify({
      type: 'result', status: 'SUCCESS', is_error: false, response: body
    }) + '\\n');
    process.exit(scenario === 'build-edit-err-nonzero-exit' ? 1 : 0);
  }
  if (process.env.FAKE_AGY_DIRECT_AGENT === '1') {
    if (args.includes('--conversation')) {
      process.stderr.write('AGY_STUB_DIRECT_AGENT_MUST_NOT_PASS_CONVERSATION\\n');
      process.exit(5);
    }
  }
  if (process.env.FAKE_AGY_SUPPLEMENT &&
      (!prompt.includes('PLAN_END_SENTINEL') || !prompt.includes('CONTROLLER REVIEW SUPPLEMENT') ||
       !prompt.includes('Keep the service default false'))) {
    process.stderr.write('AGY_STUB_SUPPLEMENT_MISSING\\n');
    process.exit(4);
  }
  if (!prompt.includes('Do NOT call run_command or any shell tool') ||
      !prompt.includes('defer all command/test execution to the Controller') ||
      !prompt.includes('If any tool call is denied or unavailable, stop immediately and emit a visible final response') ||
      prompt.trimEnd().split(/\\r?\\n/).at(-1) !== 'TASK_TOKEN: ' + token) {
    process.stderr.write('AGY_STUB_BUILD_PROMPT_CONTRACT_MISMATCH\\n');
    process.exit(4);
  }
  fs.writeFileSync(path.join(process.cwd(), 'src', 'app.js'), 'module.exports = "updated";\\n');
  if (scenario === 'build-out-of-scope') {
    fs.writeFileSync(path.join(process.cwd(), 'outside.txt'), 'out of scope\\n');
  }
  process.stdout.write(JSON.stringify({
    type: 'step_update', tool_name: 'edit_file', state: 'completed', path: 'src/app.js'
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'result',
    status: 'success',
    ...(process.env.FAKE_AGY_DIRECT_AGENT === '1' ? { conversation_id: conv } : {}),
    response: 'Build complete.\\nTASK_TOKEN: ' + token
  }) + '\\n');
  process.exit(0);
}
process.exit(2);
};
if (delayMs > 0) setTimeout(run, delayMs);
else run();
`;
  fs.writeFileSync(stub, script, 'utf8');
  return stub;
}

function makeSyntheticRepo(base, name) {
  const repo = path.join(base, name);
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(repo, 'init');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(repo, 'src', 'app.js'), 'module.exports = "original";\n');
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'committed\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  // Preexisting dirty edit that must be preserved untouched.
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'preexisting-user-edit\n');
  return fs.realpathSync.native ? fs.realpathSync.native(repo) : fs.realpathSync(repo);
}

function runNode(scriptRel, args, env) {
  const r = cp.spawnSync(process.execPath, [path.join(CODE_ROOT, scriptRel), ...args], {
    cwd: CODE_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
    env: { ...process.env, ...env }
  });
  let parsed = null;
  try { parsed = JSON.parse((r.stdout || r.stderr || '').trim()); } catch {}
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: parsed };
}

for (const supplemental of [false, true]) test(supplemental
  ? 'AGY follow-up review -> immutable scoped supplement -> full Plan Build -> release'
  : 'single-slot AGY CLI Plan -> Review -> Freeze -> Same-Conversation Build -> Collect -> Review -> Release', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-exec-single-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_INFRA_86_AGY_SINGLE_TEST_20261227';
  const planToken = 'PLAN_AGY_SINGLE_TEST_20261227';
   const batchId = 'BATCH_AGY_SINGLE_20261227';
   const env = {
     CONTROLLER_LOOP_ROOT: root,
     CONTROLLER_LOOP_WS_MAIN: repo,
     CONTROLLER_LOOP_TOOL_AGY: stub,
     CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1',
     CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
     CONTROLLER_LOOP_WAKE_OFFLINE: '1',
     FAKE_AGY_SCENARIO: 'happy'
     ,FAKE_AGY_LONG_PLAN: '1'
     ,...(supplemental ? { FAKE_AGY_SUPPLEMENT: '1' } : {})
   };

  try {
    // Configure pool with 1 agy-cli slot.
    const saved = {
      ws: process.env.CONTROLLER_LOOP_WS_MAIN,
      agy: process.env.CONTROLLER_LOOP_TOOL_AGY
    };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1,
        capacity: 1,
        resources: [{
          worker_id: 'agy-slot-1',
          project_id: 'Multiagent_Loop',
          workspace_id: 'main',
          workspace_path: repo,
          controller_id: '01a2785c-625d-79a1-b728-68899efd09e7',
          executor: 'agy-cli',
          status: 'REGISTERED'
        }]
      });
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    // Write manifest + prompt.
    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_token: token,
      task_id: 'DOT-INFRA-86-AGY-SINGLE-TEST-20261227',
      batch_id: batchId,
      batch_title: 'Synthetic AGY CLI Single Slot Test',
      create_batch_if_missing: true,
      purpose: 'Verify thin AGY CLI Plan and same-conversation Build lifecycle',
      mode: 'Plan',
      mutation: 'READ_ONLY',
      allowed_write_files: [],
      plan_token: planToken,
      ...(supplemental
        ? { build_mutation: 'ALLOW', build_allowed_write_files: ['src/app.js'] }
        : { build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] } }),
      model_profile: { model: 'Gemini 4 Neon', context: 'default', reasoning: 'Low', fast: false },
      deliverables: ['src/app.js'],
      max_tool_calls: 10,
      max_debug_cycles: 1,
      workspace: repo
    }, null, 2));
    fs.writeFileSync(
      path.join(root, 'dispatch-prompts', token + '.md'),
      'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3)
    );

    // 1. Plan & Preflight & Prepare
    const planOut = runNode('src/dispatch/controller-dispatch-task.js', ['plan', token], env);
    assert.equal(planOut.status, 0, planOut.stderr);
    assert.equal(planOut.json.executor, 'agy-cli');

    // Open batch via batch-supervisor in CODE_ROOT
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic AGY CLI Single Slot Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, 'DOT-INFRA-86-AGY-SINGLE-TEST-20261227', 'Verify thin AGY CLI Plan and same-conversation Build lifecycle'], env).status, 0);

    const prep = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env);
    assert.equal(prep.status, 0, prep.stderr);
    // Verify AGY Plan prompt contract: TASK_TOKEN in header, PLAN_TOKEN required as exact final response line,
    // and no contradictory generic "最后一行严格写原始 TASK_TOKEN" instruction.
    const agyEnvJson = JSON.parse(fs.readFileSync(path.join(root, 'envelopes', token + '.json'), 'utf8'));
    assert.equal(agyEnvJson.prompt.startsWith('TASK_TOKEN: ' + token + '\nTASK_ID: DOT-INFRA-86-AGY-SINGLE-TEST-20261227\nPLAN_TOKEN: ' + planToken + '\n'), true);
    assert.equal(agyEnvJson.prompt.includes('PLAN_TOKEN: ' + planToken), true);
    assert.equal(agyEnvJson.prompt.includes('最后一行严格写原始 TASK_TOKEN'), false);
    const pre = runNode('src/dispatch/controller-dispatch-task.js', ['preflight', token], env);
    assert.equal(pre.status, 0, pre.stderr);

    // Acquire lease + prepare binding + run agy-primary-task-runner send directly (synchronous in test)
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      const leaseRes = poolStore.acquireSlotLease(root, {
        worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7', executor: 'agy-cli',
        task_id: 'DOT-INFRA-86-AGY-SINGLE-TEST-20261227', task_token: token, owner: 'test-run'
      });
      assert.equal(leaseRes.ok, true);
    } finally {
      delete process.env.CONTROLLER_LOOP_WS_MAIN;
      delete process.env.CONTROLLER_LOOP_TOOL_AGY;
    }

    // Create task-scoped binding in an isolated subprocess with explicit temp CONTROLLER_LOOP_ROOT
    // so module-level DATA_ROOT never resolves to production ~/.cursor/controller-loop.
    const bindScript = [
      'const d = require("./src/dispatch/controller-dispatch-task.js");',
      'const { m, e } = d.load(process.argv[1]);',
      'd.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });'
    ].join(' ');
    const bindRes = cp.spawnSync(process.execPath, ['-e', bindScript, token], {
      cwd: CODE_ROOT,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: { ...process.env, ...env }
    });
    assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);

    // Verify Cursor legacy compat pointer was NOT created/touched.
    assert.equal(fs.existsSync(bindingStore.activeBindingPath(root)), false);

    // Execute Plan turn via agy-primary-task-runner
    const sendOut = runNode('src/driver/agy-primary-task-runner.js', ['send', token], { ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-slot-1' });
    assert.equal(sendOut.status, 0, sendOut.stdout + sendOut.stderr);
    assert.equal(sendOut.json.ok, true);
    assert.equal(sendOut.json.provider_generation_id, null);
    assert.equal(agyContract.isValidLocalInvocationId(sendOut.json.local_invocation_id), true);
    // Only the original-controller route is selected. Offline transport cannot send.
    assert.equal(sendOut.json.terminal_wake.code, 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND');
    assert.equal(sendOut.json.terminal_wake.no_retry, true);
    const planContinuation = sendOut.json.controller_continuation;
    assert.equal(planContinuation.code, 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
    assert.equal(planContinuation.phase, 'PlanReady');
    assert.equal(planContinuation.conversation_id, sendOut.json.conversation_id);
    assert.equal(planContinuation.local_invocation_id, sendOut.json.local_invocation_id);
    assert.equal(planContinuation.recipient_received, false);
    const planWake = JSON.parse(fs.readFileSync(
      path.join(root, 'dispatcher', 'messages', planContinuation.event_message_id + '.json'), 'utf8'));
    assert.equal(planWake.kind, 'system_event');
    assert.equal(JSON.parse(planWake.original_body).executor, 'agy-cli');
    assert.equal(planWake.transport_observations.at(-1).code, 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
    assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);

    // Verify sanitized events.jsonl has zero private reasoning and persists sanitized visible result text.
    const eventsRaw = fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl'), 'utf8');
    assert.equal(eventsRaw.includes('DO_NOT_LEAK_REASONING'), false);
    assert.equal(eventsRaw.includes('"visible_response_sanitized"'), true);

    // Verify arm-build is REFUSED before Plan collection & review ACCEPTED.
    const armBeforeReview = runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env);
    assert.notEqual(armBeforeReview.status, 0);

    // Collect Plan & Review ACCEPTED
    const colPlan = runNode('src/collect/controller-loop.js', ['collect-plan', token], env);
    assert.equal(colPlan.status, 0, colPlan.stdout + colPlan.stderr);
    const planColJson = JSON.parse(fs.readFileSync(path.join(root, 'collections', token + '.json'), 'utf8'));
    assert.equal(planColJson.identity.provider_generation_id, null);
    assert.equal(planColJson.identity.generation_id, null);
    assert.equal(planColJson.usage_evidence.usage_observed, false);
    assert.equal(planColJson.usage_evidence.usage, null);

    const revPlan = runNode('src/collect/controller-loop.js',
      ['review', token, supplemental ? 'NEEDS_FOLLOWUP' : 'ACCEPTED', 'Plan reviewed'], env);
    assert.equal(revPlan.status, 0, revPlan.stdout + revPlan.stderr);
    const reviewSha = shaFile(path.join(root, 'reviews', token + '.json'));

    // Freeze scope, arm-build, invoke-build (same conversation)
    if (supplemental) {
      const dispatchScript = 'src/dispatch/controller-dispatch-task.js';
      const planSha = planColJson.plan_artifact.sha256;
      const collectionSha = shaFile(path.join(root, 'collections', token + '.json'));
      const specFile = path.join(base, 'correction.json');
      const spec = { corrections: [{ path: 'src/app.js', instruction: 'Keep the service default false; pass the HTTP value explicitly.' }] };
      fs.writeFileSync(specFile, JSON.stringify(spec));
      const args = ['review-agy-plan-supplement', token, planSha, collectionSha, reviewSha, specFile, shaFile(specFile), 'CONTROLLER_CONFIRMED'];
      const refused = runNode(dispatchScript, ['arm-build', token], env);
      assert.notEqual(refused.status, 0);
      const badHash = runNode(dispatchScript, args.map((v, i) => i === 4 ? 'A'.repeat(64) : v), env);
      assert.notEqual(badHash.status, 0);
      fs.writeFileSync(specFile, JSON.stringify({ corrections: [{ path: 'outside.js', instruction: 'Change an unauthorized file.' }] }));
      const badScope = runNode(dispatchScript, [...args.slice(0, 6), shaFile(specFile), args[7]], env);
      assert.notEqual(badScope.status, 0);
      fs.writeFileSync(specFile, JSON.stringify(spec));
      const approved = runNode(dispatchScript, args, env);
      assert.equal(approved.status, 0, approved.stdout + approved.stderr);
      assert.notEqual(runNode(dispatchScript, args, env).status, 0);
      assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'reviews', token + '.json'))).decision, 'NEEDS_FOLLOWUP');
    } else {
      const frozen = runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', token, reviewSha], env);
      assert.equal(frozen.status, 0, frozen.stdout + frozen.stderr);
    }

    const armed = runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env);
    assert.equal(armed.status, 0, armed.stdout + armed.stderr);
    if (supplemental) {
      const record = path.join(root, 'state', 'agy-plan-supplements', token + '.json');
      const original = fs.readFileSync(record);
      const changed = JSON.parse(original);
      changed.spec.corrections[0].instruction = 'A conflicting replacement instruction.';
      fs.writeFileSync(record, JSON.stringify(changed));
      const rejected = runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], env);
      assert.notEqual(rejected.status, 0);
      assert.equal(fs.existsSync(path.join(root, 'state', 'agy-build-invocations', token + '.json')), false);
      fs.writeFileSync(record, original);
    }

    const built = runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], env);
    assert.equal(built.status, 0, built.stdout + built.stderr);
    assert.equal(built.json.conversation_id, sendOut.json.conversation_id);
    assert.equal(built.json.scope_diff_verdict.status, 'WITHIN_FROZEN_SCOPE');
    assert.equal(built.json.terminal_wake.code, 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND');
    assert.equal(built.json.terminal_wake.no_retry, true);
    const buildContinuation = built.json.controller_continuation;
    // The offline Plan was not queued, so the Build cannot claim a prior wake.
    assert.equal(buildContinuation.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
    assert.equal(buildContinuation.no_retry, true);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-terminal-wake-events')), false);
    assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);

    // Verify preexisting dirty file is byte-identical and scoped file updated.
    assert.equal(fs.readFileSync(path.join(repo, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    assert.equal(fs.readFileSync(path.join(repo, 'src', 'app.js'), 'utf8'), 'module.exports = "updated";\n');

    // Collect Build (.build.json), Review ACCEPTED, close batch, settle slot
    const colBuild = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.equal(colBuild.status, 0, colBuild.stdout + colBuild.stderr);
    assert.equal(fs.existsSync(path.join(root, 'collections', token + '.build.json')), true);

    const revBuild = runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Build approved'], env);
    assert.equal(revBuild.status, 0, revBuild.stdout + revBuild.stderr);
    assert.equal(fs.existsSync(path.join(root, 'reviews', token + '.build.json')), true);

    assert.equal(runNode('src/batch/batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'Done'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['close', batchId], env).status, 0);

    const settled = runNode('src/dispatch/controller-dispatch-task.js', ['settle-task-slot', token], env);
    assert.equal(settled.status, 0, settled.stdout + settled.stderr);
    assert.equal(poolStore.readLease(root, 'agy-slot-1'), null);
    assert.equal(poolStore.readWorkspaceLock(root, repo), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('multi-slot pool supports capacity 2 agy-cli and capacity 3 mixed agy-cli + cursor with executor isolation', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-pool-multi-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const ws1 = fs.mkdtempSync(path.join(base, 'ws1-'));
  const ws2 = fs.mkdtempSync(path.join(base, 'ws2-'));
  const ws3 = fs.mkdtempSync(path.join(base, 'ws3-'));
  const stub = makeFakeAgyStub(base);

  const saved = {
    main: process.env.CONTROLLER_LOOP_WS_MAIN,
    training: process.env.CONTROLLER_LOOP_WS_TRAINING,
    ar03: process.env.CONTROLLER_LOOP_WS_AR03,
    agy: process.env.CONTROLLER_LOOP_TOOL_AGY
  };
  process.env.CONTROLLER_LOOP_WS_MAIN = ws1;
  process.env.CONTROLLER_LOOP_WS_TRAINING = ws2;
  process.env.CONTROLLER_LOOP_WS_AR03 = ws3;
  process.env.CONTROLLER_LOOP_TOOL_AGY = stub;

  try {
    const resources = [
      { worker_id: 'agy-1', project_id: 'proj-1', workspace_id: 'main', workspace_path: ws1, controller_id: 'ctrl-1', executor: 'agy-cli', status: 'REGISTERED' },
      { worker_id: 'agy-2', project_id: 'proj-2', workspace_id: 'training', workspace_path: ws2, controller_id: 'ctrl-2', executor: 'agy-cli', status: 'REGISTERED' },
      { worker_id: 'cur-3', project_id: 'proj-3', workspace_id: 'ar03', workspace_path: ws3, controller_id: 'ctrl-3', executor: 'cursor', status: 'REGISTERED' }
    ];
    poolStore.writeConfig(root, { schema_version: 1, capacity: 3, resources });

    const a1 = poolStore.acquireSlotLease(root, {
      worker_id: 'agy-1', project_id: 'proj-1', workspace_id: 'main', workspace_path: ws1,
      controller_id: 'ctrl-1', executor: 'agy-cli', task_id: 'DOT-MULTI-1',
      task_token: 'DOT_MULTI_TOKEN_00000001', owner: 'test'
    });
    const a2 = poolStore.acquireSlotLease(root, {
      worker_id: 'agy-2', project_id: 'proj-2', workspace_id: 'training', workspace_path: ws2,
      controller_id: 'ctrl-2', executor: 'agy-cli', task_id: 'DOT-MULTI-2',
      task_token: 'DOT_MULTI_TOKEN_00000002', owner: 'test'
    });
    assert.equal(a1.ok, true);
    assert.equal(a2.ok, true);

    // Executor mismatch is rejected fail-closed.
    const mismatch = poolStore.acquireSlotLease(root, {
      worker_id: 'cur-3', project_id: 'proj-3', workspace_id: 'ar03', workspace_path: ws3,
      controller_id: 'ctrl-3', executor: 'agy-cli', task_id: 'DOT-MULTI-3',
      task_token: 'DOT_MULTI_TOKEN_00000003', owner: 'test'
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.code, 'POOL_EXECUTOR_MISMATCH');

    // Mark agy-1 UNKNOWN: blocks auto-release, leaves agy-2 releasable.
    assert.equal(poolStore.markSlotUnknown(root, {
      worker_id: 'agy-1', task_id: 'DOT-MULTI-1', task_token: 'DOT_MULTI_TOKEN_00000001', workspace_path: ws1
    }, { reason_code: 'AGY_STREAM_TRUNCATED' }).ok, true);
    assert.equal(poolStore.releaseSlotLease(root, {
      worker_id: 'agy-1', task_id: 'DOT-MULTI-1', task_token: 'DOT_MULTI_TOKEN_00000001', workspace_path: ws1
    }).code, 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE');
    assert.equal(poolStore.releaseSlotLease(root, {
      worker_id: 'agy-2', task_id: 'DOT-MULTI-2', task_token: 'DOT_MULTI_TOKEN_00000002', workspace_path: ws2
    }).ok, true);

    // Pure target contract validates agy-cli-only pool without Cursor browser dependency.
    const agyOnly = targetContract.validateTargets(
      { resources: resources.slice(0, 2) },
      { workspacePath: (id) => (id === 'main' ? ws1 : ws2), toolPath: (id) => (id === 'agy' ? stub : null) }
    );
    assert.equal(agyOnly.resources.length, 2);
    assert.equal(agyOnly.browser.executor, 'agy-cli');
  } finally {
    for (const [k, v] of Object.entries({
      CONTROLLER_LOOP_WS_MAIN: saved.main,
      CONTROLLER_LOOP_WS_TRAINING: saved.training,
      CONTROLLER_LOOP_WS_AR03: saved.ar03,
      CONTROLLER_LOOP_TOOL_AGY: saved.agy
    })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('concurrent dual-slot AGY Plan and Build overlap without RUNTIME_ADMISSION_BUSY', async () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-concurrent-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repoA = makeSyntheticRepo(base, 'ws-main');
  const repoB = makeSyntheticRepo(base, 'ws-training');
  const stub = makeFakeAgyStub(base);
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repoA,
    CONTROLLER_LOOP_WS_TRAINING: repoB,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1',
    CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_AGY_SCENARIO: 'happy',
    FAKE_AGY_DELAY_MS: '250'
  };

  const spawnNodeAsync = (scriptRel, args, extraEnv = {}) => new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [path.join(CODE_ROOT, scriptRel), ...args], {
      cwd: CODE_ROOT,
      windowsHide: true,
      env: { ...process.env, ...env, ...extraEnv }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });

  try {
    const saved = {
      main: process.env.CONTROLLER_LOOP_WS_MAIN,
      training: process.env.CONTROLLER_LOOP_WS_TRAINING,
      agy: process.env.CONTROLLER_LOOP_TOOL_AGY
    };
    process.env.CONTROLLER_LOOP_WS_MAIN = repoA;
    process.env.CONTROLLER_LOOP_WS_TRAINING = repoB;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1,
        capacity: 2,
        resources: [
          {
            worker_id: 'agy-slot-1',
            project_id: 'proj-conc-a',
            workspace_id: 'main',
            workspace_path: repoA,
            controller_id: 'e9f00000-0000-4000-8000-000000000001',
            executor: 'agy-cli',
            status: 'REGISTERED'
          },
          {
            worker_id: 'agy-slot-2',
            project_id: 'proj-conc-b',
            workspace_id: 'training',
            workspace_path: repoB,
            controller_id: 'e9f00000-0000-4000-8000-000000000002',
            executor: 'agy-cli',
            status: 'REGISTERED'
          }
        ]
      });
    } finally {
      if (saved.main === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.main;
      if (saved.training === undefined) delete process.env.CONTROLLER_LOOP_WS_TRAINING; else process.env.CONTROLLER_LOOP_WS_TRAINING = saved.training;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    const tasks = [
      {
        taskId: 'DOT-AGY-CONC-001',
        token: 'DOT_AGY_CONC_001',
        planToken: 'PLAN_AGY_CONC_001',
        batchId: 'BATCH_AGY_CONC_001',
        repo: repoA,
        workerId: 'agy-slot-1',
        projectId: 'proj-conc-a',
        workspaceId: 'main',
        controllerId: 'e9f00000-0000-4000-8000-000000000001'
      },
      {
        taskId: 'DOT-AGY-CONC-002',
        token: 'DOT_AGY_CONC_002',
        planToken: 'PLAN_AGY_CONC_002',
        batchId: 'BATCH_AGY_CONC_002',
        repo: repoB,
        workerId: 'agy-slot-2',
        projectId: 'proj-conc-b',
        workspaceId: 'training',
        controllerId: 'e9f00000-0000-4000-8000-000000000002'
      }
    ];

    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });

    const bindScript = [
      'const d = require("./src/dispatch/controller-dispatch-task.js");',
      'const { m, e } = d.load(process.argv[1]);',
      'd.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });'
    ].join(' ');

    for (const t of tasks) {
      fs.writeFileSync(path.join(root, 'dispatch-plans', t.token + '.json'), JSON.stringify({
        schema_version: 1,
        executor: 'agy-cli',
        task_token: t.token,
        task_id: t.taskId,
        batch_id: t.batchId,
        batch_title: 'Concurrent AGY Slot Test ' + t.taskId,
        create_batch_if_missing: true,
        purpose: 'Verify concurrent AGY CLI Plan and Build overlap',
        mode: 'Plan',
        mutation: 'READ_ONLY',
        allowed_write_files: [],
        plan_token: t.planToken,
        build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] },
        model_profile: { model: 'Gemini 4 Neon', context: 'default', reasoning: 'Low', fast: false },
        deliverables: ['src/app.js'],
        max_tool_calls: 10,
        max_debug_cycles: 1,
        workspace: t.repo
      }, null, 2) + '\n');
      fs.writeFileSync(
        path.join(root, 'dispatch-prompts', t.token + '.md'),
        'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3)
      );

      const plan = runNode('src/dispatch/controller-dispatch-task.js', ['plan', t.token], env);
      assert.equal(plan.status, 0, plan.stdout + plan.stderr);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['open', t.batchId, 'Concurrent AGY Slot Test ' + t.taskId], env).status, 0);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['add', t.batchId, t.token, t.taskId, 'Verify concurrent AGY CLI Plan and Build overlap'], env).status, 0);
      const prep = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', t.token], env);
      assert.equal(prep.status, 0, prep.stdout + prep.stderr);
      const pre = runNode('src/dispatch/controller-dispatch-task.js', ['preflight', t.token], env);
      assert.equal(pre.status, 0, pre.stdout + pre.stderr);

      process.env.CONTROLLER_LOOP_WS_MAIN = repoA;
      process.env.CONTROLLER_LOOP_WS_TRAINING = repoB;
      process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
      try {
        const leaseRes = poolStore.acquireSlotLease(root, {
          worker_id: t.workerId,
          project_id: t.projectId,
          workspace_id: t.workspaceId,
          workspace_path: t.repo,
          controller_id: t.controllerId,
          executor: 'agy-cli',
          task_id: t.taskId,
          task_token: t.token,
          owner: 'test-concurrent'
        });
        assert.equal(leaseRes.ok, true);
      } finally {
        if (saved.main === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.main;
        if (saved.training === undefined) delete process.env.CONTROLLER_LOOP_WS_TRAINING; else process.env.CONTROLLER_LOOP_WS_TRAINING = saved.training;
        if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
      }

      const bindRes = cp.spawnSync(process.execPath, ['-e', bindScript, t.token], {
        cwd: CODE_ROOT,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
        env: { ...process.env, ...env }
      });
      assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);
    }

    // Run both AGY Plan executions concurrently in separate processes with 250ms stub delay.
    const [planA, planB] = await Promise.all(
      tasks.map((t) => spawnNodeAsync('src/driver/agy-primary-task-runner.js', ['send', t.token], { CONTROLLER_LOOP_WORKER_ID: t.workerId }))
    );
    assert.equal(planA.status, 0, planA.stdout + planA.stderr);
    assert.equal(planB.status, 0, planB.stdout + planB.stderr);
    for (const result of [planA, planB]) {
      const parsed = JSON.parse(result.stdout.trim());
      assert.equal(parsed.ok, true);
      assert.equal(parsed.terminal_wake.code, 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND');
      assert.equal(parsed.terminal_wake.no_retry, true);
    }
    assert.equal(runtimeQuiescence.inspect(root).active_agy_executions, 0);

    for (const t of tasks) {
      const colPlan = runNode('src/collect/controller-loop.js', ['collect-plan', t.token], env);
      assert.equal(colPlan.status, 0, colPlan.stdout + colPlan.stderr);
      const revPlan = runNode('src/collect/controller-loop.js', ['review', t.token, 'ACCEPTED', 'Concurrent plan approved'], env);
      assert.equal(revPlan.status, 0, revPlan.stdout + revPlan.stderr);
      const reviewSha = shaFile(path.join(root, 'reviews', t.token + '.json'));
      const frozen = runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', t.token, reviewSha], env);
      assert.equal(frozen.status, 0, frozen.stdout + frozen.stderr);
      const armed = runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', t.token], env);
      assert.equal(armed.status, 0, armed.stdout + armed.stderr);
    }

    // Run both AGY Build executions concurrently in separate processes with 250ms stub delay.
    const [buildA, buildB] = await Promise.all(
      tasks.map((t) => spawnNodeAsync('src/dispatch/controller-dispatch-task.js', ['invoke-build', t.token]))
    );
    assert.equal(buildA.status, 0, buildA.stdout + buildA.stderr);
    assert.equal(buildB.status, 0, buildB.stdout + buildB.stderr);
    for (const result of [buildA, buildB]) {
      const parsed = JSON.parse(result.stdout.trim());
      assert.equal(parsed.terminal_wake.code, 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND');
      assert.equal(parsed.controller_continuation.code, 'AGY_WAKE_SEQUENCE_MISMATCH_NO_SEND');
    }
    assert.equal(runtimeQuiescence.inspect(root).active_agy_executions, 0);

    assert.equal(fs.readFileSync(path.join(repoA, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    assert.equal(fs.readFileSync(path.join(repoB, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    assert.equal(fs.readFileSync(path.join(repoA, 'src', 'app.js'), 'utf8'), 'module.exports = "updated";\n');
    assert.equal(fs.readFileSync(path.join(repoB, 'src', 'app.js'), 'utf8'), 'module.exports = "updated";\n');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('maintenance quiescence fails closed on active or unreadable AGY execution records', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quiescence-'));
  const root = path.join(base, 'runtime');
  fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'agy-build-invocations'), { recursive: true });

  try {
    const planFile = path.join(root, 'state', 'agy-cli', 'DOT_AGY_Q_PLAN.plan.json');
    fs.writeFileSync(planFile, JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      phase: 'plan',
      task_id: 'DOT-AGY-Q-PLAN',
      task_token: 'DOT_AGY_Q_PLAN',
      status: 'SPAWNING_NO_RETRY',
      no_retry: true
    }, null, 2) + '\n');

    const statusBeforeDrain = runtimeQuiescence.inspect(root);
    assert.equal(statusBeforeDrain.admission_lock, 'ABSENT');
    assert.equal(statusBeforeDrain.active_agy_executions, 1);
    assert.equal(statusBeforeDrain.unreadable_agy_executions, 0);

    const scopeWithPlan = runtimePathScope.inspectRuntimePathScope({
      dataRoot: root,
      allowConfiguredRootOverrides: true
    });
    assert.ok(scopeWithPlan.errors.includes('RUNTIME_WORK_IN_FLIGHT'));

    runtimeQuiescence.begin(root, { reason: 'UNIT_TEST_DRAIN' });
    assert.throws(
      () => runtimeQuiescence.acquireAdmission(root, 'test-blocked-during-drain'),
      /RUNTIME_QUIESCING_NO_SEND/
    );

    const statusDuringDrain = runtimeQuiescence.inspect(root);
    assert.equal(statusDuringDrain.active_agy_executions, 1);
    assert.equal(statusDuringDrain.updated_source_admission_drained, false);

    const migPlanActive = runtimeQuiescenceCli.migrationPlan(
      root,
      () => ({ process_inventory_status: 'COMPLETE', services: [] }),
      () => ({
        status: 'COMPLETE',
        process_count: 0,
        root_count: 0,
        descendant_process_count: 0,
        known_hook_process_count: 0,
        relevant_process_count: 0
      })
    );
    assert.equal(migPlanActive.ready_to_migrate, false);
    assert.ok(migPlanActive.blockers.includes('AGY_EXECUTION_DRAIN_NOT_PROVEN'));
    assert.equal(migPlanActive.evidence.agy_executions.active, 1);

    const buildFile = path.join(root, 'state', 'agy-build-invocations', 'DOT_AGY_Q_BUILD.json');
    fs.writeFileSync(buildFile, JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_id: 'DOT-AGY-Q-BUILD',
      task_token: 'DOT_AGY_Q_BUILD',
      status: 'BUILD_EXEC_INTENT_NO_RETRY',
      no_retry: true
    }, null, 2) + '\n');
    assert.equal(runtimeQuiescence.inspect(root).active_agy_executions, 2);

    const corruptFile = path.join(root, 'state', 'agy-build-invocations', 'CORRUPT_AGY.json');
    fs.writeFileSync(corruptFile, '{not-valid-json');
    const statusCorrupt = runtimeQuiescence.inspect(root);
    assert.equal(statusCorrupt.unreadable_agy_executions, 1);
    const scopeCorrupt = runtimePathScope.inspectRuntimePathScope({
      dataRoot: root,
      allowConfiguredRootOverrides: true
    });
    assert.ok(scopeCorrupt.errors.includes('RUNTIME_WORK_STATE_UNKNOWN'));

    fs.rmSync(corruptFile);
    fs.writeFileSync(planFile, JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      phase: 'plan',
      task_id: 'DOT-AGY-Q-PLAN',
      task_token: 'DOT_AGY_Q_PLAN',
      status: 'COMPLETED',
      no_retry: true, submission_state: 'SUBMITTED', model_verified: true,
      conversation_id: '11111111-2222-4333-8444-555555555555',
      local_invocation_id: 'agy_inv_11111111-2222-4333-8444-555555555555',
      runner_pid: null, completed_at: '2026-12-28T00:00:00.000Z'
    }, null, 2) + '\n');
    fs.writeFileSync(buildFile, JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_id: 'DOT-AGY-Q-BUILD',
      task_token: 'DOT_AGY_Q_BUILD',
      status: 'BUILD_EXEC_COMPLETED',
      no_retry: true, submission_state: 'SUBMITTED', outcome: 'AGY_BUILD_STREAM_COMPLETED',
      model_verified: true, conversation_id: '11111111-2222-4333-8444-555555555555',
      observed_conversation_id: '11111111-2222-4333-8444-555555555555',
      local_invocation_id: 'agy_inv_11111111-2222-4333-8444-555555555555',
      runner_pid: null, completed_at: '2026-12-28T00:00:00.000Z'
    }, null, 2) + '\n');

    const statusCleared = runtimeQuiescence.inspect(root);
    assert.equal(statusCleared.active_agy_executions, 0);
    assert.equal(statusCleared.unreadable_agy_executions, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('withAdmissionAsync bounds BUSY contention timeout and never replays callback', async () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-admission-async-'));
  const root = path.join(base, 'runtime');
  fs.mkdirSync(root, { recursive: true });

  try {
    // 1. Held lock causes bounded RUNTIME_ADMISSION_BUSY timeout without invoking callback.
    const held = runtimeQuiescence.acquireAdmission(root, 'test-holder');
    let callsDuringBusy = 0;
    try {
      await assert.rejects(
        () => runtimeQuiescence.withAdmissionAsync(root, 'test-waiter', () => {
          callsDuringBusy += 1;
          return 'should-not-run';
        }, { maxWaitMs: 60, retryDelayMs: 15 }),
        /RUNTIME_ADMISSION_BUSY/
      );
      assert.equal(callsDuringBusy, 0);
    } finally {
      held.release();
    }

    // 2. Callback failure is never replayed and lock is released in finally.
    let callbackCalls = 0;
    await assert.rejects(
      () => runtimeQuiescence.withAdmissionAsync(root, 'test-no-replay', () => {
        callbackCalls += 1;
        throw new Error('CALLBACK_FAILED_ONCE');
      }, { maxWaitMs: 100, retryDelayMs: 15 }),
      /CALLBACK_FAILED_ONCE/
    );
    assert.equal(callbackCalls, 1);
    assert.equal(runtimeQuiescence.inspect(root).admission_lock, 'ABSENT');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('provider-group quota gating blocks Claude and shared/unknown scopes while allowing an evidenced Gemini group', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-scope-'));
  const root = path.join(base, 'data');
  const repo = makeSyntheticRepo(base, 'ws-quota-scope');
  fs.mkdirSync(path.join(root, 'envelopes'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_QUOTA_SCOPE_TEST_01';
  const planToken = 'PLAN_AGY_QUOTA_SCOPE_TEST_01';
  const batchId = 'BATCH_AGY_QUOTA_SCOPE_01';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1'
  };
  const shaHex = (v) => crypto.createHash('sha256').update(v).digest('hex');
  const mkEnvelope = (profile) => ({
    schema_version: 1,
    contract_version: 3,
    executor: 'agy-cli',
    task_token: token,
    task_id: 'DOT-AGY-QUOTA-SCOPE-001',
    batch_id: batchId,
    mode: 'Plan',
    mutation: 'READ_ONLY',
    chat: 'NEW',
    subagent_policy: 'DENY_INTERNAL',
    handoff_policy: 'HISTORICAL_BY_TASK_TOKEN',
    write_scope: [],
    deliverables: ['docs/synthetic.md'],
    purpose: 'Synthetic provider-group quota isolation test for AGY CLI runner',
    execution_budget: { max_tool_calls: 10, max_debug_cycles: 0 },
    workspace: repo,
    model_profile: profile,
    prompt: 'TASK_TOKEN: ' + token + '\nTASK_ID: DOT-AGY-QUOTA-SCOPE-001\nPLAN_TOKEN: ' + planToken + '\n' +
      'Read-only synthetic plan for provider-group quota isolation. '.repeat(7) + '\n' +
      'PLAN_TOKEN: ' + planToken + '\nTASK_TOKEN: ' + token
  });
  const writeEnvelope = (profile) => {
    fs.writeFileSync(path.join(root, 'envelopes', token + '.json'), JSON.stringify(mkEnvelope(profile)));
  };
  const envFor = () => ({ ...env, CONTROLLER_LOOP_WS_MAIN: repo });
  const claudeProfile = { model: 'Claude Opus 5.5', context: 'default', reasoning: 'Medium', fast: false };
  const geminiProfile = { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false };
  const claudeQuota = {
    schema_version: 1, executor: 'agy-cli', status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED', overage_policy: 'DENY_PAID_OVERAGE',
    source_task_token: 'DOT_INFRA_AGY_CLAUDE_FAILURE_GUIDE_20261228_0210',
    source_submission_state: 'UNKNOWN', model: 'claude-opus-5-5-medium',
    model_group: 'claude-third-party', scope: 'PROVIDER_GROUP',
    error_code: 'AGY_QUOTA_EXHAUSTED',
    sanitized_message: '5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset.'
  };
  const openBatch = (root, batchId, token, taskId, batchEnv = env) => {
    const out = runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic provider-group quota test'], batchEnv);
    assert.equal(out.status, 0, out.stderr + out.stdout);
    const add = runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId,
      'Synthetic provider-group quota isolation test'], batchEnv);
    assert.equal(add.status, 0, add.stderr + add.stdout);
  };
  const writeQuota = (value) => fs.writeFileSync(agyRunner.quotaStatusPath(root), JSON.stringify(value));

  try {
    const savedWs = process.env.CONTROLLER_LOOP_WS_MAIN;
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1, capacity: 1,
        resources: [{ worker_id: 'agy-quota-slot', project_id: 'proj-synth',
          workspace_id: 'main', workspace_path: repo,
          controller_id: 'e9f00000-0000-4000-8000-000000000002',
          executor: 'agy-cli', status: 'REGISTERED' }]
      });
    } finally {
      if (savedWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = savedWs;
    }
    openBatch(root, batchId, token, 'DOT-AGY-QUOTA-SCOPE-001', envFor());
    writeEnvelope(claudeProfile);
    writeQuota(claudeQuota);
    const preClaude = runNode('src/driver/agy-primary-task-runner.js', ['preflight', token], envFor());
    assert.equal(preClaude.json.code, 'AGY_QUOTA_EXHAUSTED_PREFLIGHT_BLOCKED', preClaude.stderr + preClaude.stdout);
    assert.equal(preClaude.json.quota_scope_decision.allow, false);
    const sendClaude = runNode('src/driver/agy-primary-task-runner.js', ['send', token], envFor());
    assert.equal(sendClaude.json.code, 'AGY_QUOTA_EXHAUSTED_NO_RETRY', sendClaude.stderr + sendClaude.stdout);
    assert.equal(sendClaude.json.failure_category, 'QUOTA_EXHAUSTED');
    assert.equal(sendClaude.json.submission_state, 'NOT_SUBMITTED');
    assert.equal(fs.existsSync(path.join(root, 'tasks', token + '.json')), false);

    // Shared/unknown scope (missing model) blocks Gemini too.
    writeEnvelope(geminiProfile);
    writeQuota({ ...claudeQuota, model: null, scope: 'SHARED_OR_UNKNOWN' });
    const preUnknown = runNode('src/driver/agy-primary-task-runner.js', ['preflight', token], envFor());
    assert.equal(preUnknown.json.quota_scope_decision.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    assert.equal(preUnknown.json.ok, false);

    // Evidenced Claude-only group allows a fresh Gemini preflight.
    writeQuota(claudeQuota);
    const preGemini = runNode('src/driver/agy-primary-task-runner.js', ['preflight', token], envFor());
    assert.equal(preGemini.status, 0, preGemini.stdout + preGemini.stderr);
    assert.equal(preGemini.json.ok, true);
    assert.equal(preGemini.json.quota_scope_decision.code, 'QUOTA_GROUP_INDEPENDENT_NOT_PROVEN_EXHAUSTED');

    // New quota records persist the provider group and scope.
    const recorded = agyRunner.recordQuotaExhausted(root, {
      taskToken: 'DOT_AGY_QUOTA_RECORD_TEST_01',
      model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED',
      submissionState: 'UNKNOWN',
      sanitizedMessage: 'RESOURCE_EXHAUSTED (code 429)'
    });
    assert.equal(recorded.model_group, 'claude-third-party');
    assert.equal(recorded.scope, 'PROVIDER_GROUP');
    assert.equal(recorded.source_submission_state, 'UNKNOWN');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('independent provider-group quota exhaustion persists in both orders, respects expiry, and preserves unknown/shared restrictions', async () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-groups-'));
  const root = path.join(base, 'data');
  const fixed = new Date('2026-12-28T05:00:00.000Z');
  const future = '2026-12-28T09:00:00.000Z';
  const later = '2026-12-28T10:00:00.000Z';
  const past = '2026-12-28T04:00:00.000Z';
  const now = () => fixed;
  try {
    // Claude -> Gemini order.
    agyRunner.recordQuotaExhausted(root, {
      taskToken: 'DOT_QUOTA_CLAUDE_01', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: '5-hour third-party usage limit reached', expiresAt: future, now
    });
    const afterClaude = agyRunner.readQuotaStatus(root);
    assert.equal(afterClaude.groups.length, 1);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', afterClaude, { now }).allow, true);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', afterClaude, { now }).allow, false);

    agyRunner.recordQuotaExhausted(root, {
      taskToken: 'DOT_QUOTA_GEMINI_01', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'HTTP 429 RESOURCE_EXHAUSTED', expiresAt: later, now
    });
    const both = agyRunner.readQuotaStatus(root);
    assert.equal(both.groups.length, 2);
    assert.equal(both.groups.find((g) => g.model_group === 'claude-third-party').expires_at, future);
    assert.equal(both.groups.find((g) => g.model_group === 'gemini').expires_at, later);
    for (const model of ['claude-sonnet-5-5-medium', 'gemini-4-neon-low']) {
      assert.equal(agyContract.quotaScopeAllows(model, both, { now }).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
    }
    // Expiry is honored without inventing any reset time: no expires_at means no expiry inference.
    const noExpiry = agyRunner.recordQuotaExhausted(path.join(base, 'none'), {
      taskToken: 'DOT_QUOTA_NONE_01', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'RESOURCE_EXHAUSTED', now
    });
    assert.equal(noExpiry.expires_at, undefined);
    assert.equal(noExpiry.groups[0].expires_at, undefined);
    // An expired incoming record never overwrites an unexpired group.
    const expiredReplay = agyRunner.recordQuotaExhausted(root, {
      taskToken: 'DOT_QUOTA_CLAUDE_02', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'old evidence', expiresAt: past, now
    });
    assert.equal(expiredReplay.groups.find((g) => g.model_group === 'claude-third-party').expires_at, future);
    // Unknown/shared evidence never enables paid overage or pretends a scoped group.
    const shared = agyRunner.recordQuotaExhausted(path.join(base, 'shared'), {
      taskToken: 'DOT_QUOTA_SHARED_01', model: 'some-unlisted-model',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'RESOURCE_EXHAUSTED', now
    });
    assert.equal(shared.scope, 'SHARED_OR_UNKNOWN');
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', shared, { now }).allow, false);
    assert.equal(agyRunner.recordQuotaExhausted(path.join(base, 'shared'), {
      taskToken: 'DOT_QUOTA_SHARED_02', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'RESOURCE_EXHAUSTED', expiresAt: future, now
    }).scope, 'SHARED_OR_UNKNOWN');
    // Legacy single-record read compatibility: upgrading to multi-group keeps the legacy group.
    const legacyRoot = path.join(base, 'legacy');
    fs.mkdirSync(path.join(legacyRoot, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(legacyRoot), JSON.stringify({
      status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
      overage_policy: 'DENY_PAID_OVERAGE', model: 'claude-opus-5-5-medium',
      source_task_token: 'DOT_QUOTA_LEGACY_01', source_submission_state: 'UNKNOWN'
    }));
    const upgraded = agyRunner.recordQuotaExhausted(legacyRoot, {
      taskToken: 'DOT_QUOTA_GEMINI_02', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'HTTP 429', expiresAt: future, now
    });
    assert.equal(upgraded.groups.length, 2);
    assert.equal(agyContract.quotaScopeAllows('claude-opus-5-5-medium', upgraded, { now }).allow, false);
    assert.equal(agyContract.quotaScopeAllows('gemini-4-neon-low', upgraded, { now }).allow, false);

    // Reverse order in a fresh root: Gemini -> Claude.
    const revRoot = path.join(base, 'reverse');
    agyRunner.recordQuotaExhausted(revRoot, {
      taskToken: 'DOT_QUOTA_GEMINI_03', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: '429', expiresAt: future, now
    });
    agyRunner.recordQuotaExhausted(revRoot, {
      taskToken: 'DOT_QUOTA_CLAUDE_03', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: '429', expiresAt: later, now
    });
    const reversed = agyRunner.readQuotaStatus(revRoot);
    assert.equal(reversed.groups.length, 2);
    assert.equal(reversed.groups.find((g) => g.model_group === 'gemini').expires_at, future);
    assert.equal(reversed.groups.find((g) => g.model_group === 'claude-third-party').expires_at, later);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', reversed, { now }).allow, false);
    assert.equal(agyContract.quotaScopeAllows('gemini-4-neon-low', reversed, { now }).allow, false);

    // Concurrent writes in separate processes must not lose either group restriction.
    const concurrentRoot = path.join(base, 'concurrent');
    const script = [
      'const r = require("./src/driver/agy-primary-task-runner.js");',
      'const c = require("./src/core/agy-cli-contract.js");',
      'const now = () => new Date("2026-12-28T05:00:00.000Z");',
      'const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
      'const args = process.argv.slice(1);',
      'let out = null;',
      'for (let i = 0; i < 40; i++) {',
      '  try { out = r.recordQuotaExhausted(process.env.CONTROLLER_LOOP_ROOT, {',
      '    taskToken: "DOT_CONC_" + args[0] + "_" + i, model: args[1], scope: "PROVIDER_GROUP", modelGroup: args[1].startsWith("claude-") ? "claude-third-party" : "gemini",',
      '    errorCode: "AGY_QUOTA_EXHAUSTED", submissionState: "UNKNOWN",',
      '    sanitizedMessage: "HTTP 429", expiresAt: "2026-12-28T09:00:00.000Z", now }); break;',
      '  } catch (e) { if (e.code !== "AGY_QUOTA_STATUS_LOCK_BUSY" || i === 39) throw e; wait(15); }',
      '}',
      'process.stdout.write(JSON.stringify(out.groups.map(g => g.model_group)));'
    ].join('\n');
    const children = [
      ['a', 'claude-opus-5-5-medium'],
      ['b', 'gemini-helium-high']
    ].map(([tag, model]) => cp.spawn(process.execPath, ['-e', script, tag, model], {
      cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, CONTROLLER_LOOP_ROOT: concurrentRoot }
    }));
    const results = await Promise.all(children.map((child) => new Promise((resolve, reject) => {
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || 'exit ' + code)));
    })));
    assert.equal(results.length, 2);
    const concurrent = agyRunner.readQuotaStatus(concurrentRoot);
    assert.deepEqual(concurrent.groups.map((g) => g.model_group).sort(), ['claude-third-party', 'gemini']);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', concurrent, { now }).allow, false);
    assert.equal(agyContract.quotaScopeAllows('gemini-4-neon-low', concurrent, { now }).allow, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('recording a group exhaustion preserves unexpired legacy unknown/global restrictions and discards only positively expired ones', () => {  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-legacy-'));
  const fixed = new Date('2026-12-28T05:00:00.000Z');
  const future = '2026-12-28T09:00:00.000Z';
  const past = '2026-12-28T04:00:00.000Z';
  const now = () => fixed;
  const legacy = (extra = {}) => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'SHARED_OR_UNKNOWN',
    model_group: 'SHARED_OR_UNKNOWN', model: null,
    source_task_token: 'DOT_QUOTA_LEGACY_SHARED_01',
    source_submission_state: 'UNKNOWN', ...extra
  });
  const recordClaude = (root) => agyRunner.recordQuotaExhausted(root, {
    taskToken: 'DOT_QUOTA_CLAUDE_SHARED', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
    errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
    sanitizedMessage: '5-hour third-party usage limit reached', expiresAt: future, now
  });
  try {
    // Legacy unknown record followed by Claude must not allow Gemini.
    const legacyRoot = path.join(base, 'legacy-unknown');
    fs.mkdirSync(path.join(legacyRoot, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(legacyRoot), JSON.stringify(legacy()));
    const afterClaude = recordClaude(legacyRoot);
    assert.equal(afterClaude.scope, 'SHARED_OR_UNKNOWN');
    assert.ok(afterClaude.groups.some((g) => g.scope === 'SHARED_OR_UNKNOWN'));
    assert.ok(afterClaude.groups.some((g) => g.model_group === 'claude-third-party'));
    for (const model of ['claude-sonnet-5-5-medium', 'gemini-helium-high', 'unlisted-model']) {
      assert.equal(agyContract.quotaScopeAllows(model, afterClaude, { now }).code,
        'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    }
    assert.equal(agyRunner.readQuotaStatus(legacyRoot).scope, 'SHARED_OR_UNKNOWN');

    // Reverse order: Claude group first, then legacy unknown arrives concurrently.
    const reverseRoot = path.join(base, 'reverse-unknown');
    const afterFirst = recordClaude(reverseRoot);
    const merged = agyRunner.mergeQuotaExhaustionRecord(afterFirst,
      legacy({ observed_at: '2026-12-28T04:30:00.000Z' }), fixed);
    assert.equal(merged.scope, 'SHARED_OR_UNKNOWN');
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', merged, { now }).allow, false);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', merged, { now }).allow, false);

    // Positively expired legacy unknown restriction may be discarded.
    const expiredRoot = path.join(base, 'expired-unknown');
    fs.mkdirSync(path.join(expiredRoot, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(expiredRoot), JSON.stringify(legacy({ expires_at: past, reset_at: past })));
    const refreshed = recordClaude(expiredRoot);
    assert.equal(refreshed.scope, 'PROVIDER_GROUP');
    assert.equal(refreshed.groups.some((g) => g.scope === 'SHARED_OR_UNKNOWN'), false);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', refreshed, { now }).allow, true);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', refreshed, { now }).code,
      'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');

    // Legacy evidence without a proven expiry is never discarded.
    const noExpiryRoot = path.join(base, 'no-expiry-unknown');
    fs.mkdirSync(path.join(noExpiryRoot, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(noExpiryRoot),
      JSON.stringify(legacy({ scope: undefined, model: 'claude-opus-5-5-medium' })));
    const noExpiry = recordClaude(noExpiryRoot);
    assert.equal(noExpiry.scope, 'SHARED_OR_UNKNOWN');
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', noExpiry, { now }).allow, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('concurrent independent group writers survive a busy status lock and fail conservatively when the lock cannot be acquired', async () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-lock-'));
  const fixed = new Date('2026-12-28T05:00:00.000Z');
  const now = () => fixed;
  const expiresAt = '2026-12-28T09:00:00.000Z';
  try {
    // Deterministic busy-lock recovery: a held lock is released after two
    // bounded retries, and a permanently held lock fails closed with LOCK_BUSY.
    const heldRoot = path.join(base, 'held');
    const lockPath = agyRunner.quotaStatusLockPath(heldRoot);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const holder = { nonce: null };
    const sleepCalls = [];
    let releaseAfter = 2;
    const acquireWithRetry = () => agyRunner.recordQuotaExhausted(heldRoot, {
      taskToken: 'DOT_QUOTA_BUSY_01', model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'HTTP 429', expiresAt, now,
      lockRetries: 2, lockRetryDelayMs: 0, lockSleep: () => {
        sleepCalls.push(1);
        if (--releaseAfter === 0) fs.unlinkSync(lockPath);
      }
    });
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, nonce: 'external-holder' }));
    const recovered = acquireWithRetry();
    assert.deepEqual(sleepCalls, [1, 1]);
    assert.equal(recovered.scope, 'PROVIDER_GROUP');
    assert.ok(recovered.groups.some((g) => g.model_group === 'claude-third-party'));
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', recovered, { now }).allow, true);

    // Permanent lock contention must throw conservatively without overwriting state.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, nonce: 'external-holder' }));
    assert.throws(() => agyRunner.recordQuotaExhausted(heldRoot, {
      taskToken: 'DOT_QUOTA_BUSY_02', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
      errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
      sanitizedMessage: 'HTTP 429', expiresAt, now,
      lockRetries: 1, lockRetryDelayMs: 0, lockSleep: () => {}
    }), (error) => error.code === 'AGY_QUOTA_STATUS_LOCK_BUSY');
    const unchanged = agyRunner.readQuotaStatus(heldRoot);
    assert.equal(unchanged.groups.length, 1);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', unchanged, { now }).allow, true);
    fs.unlinkSync(lockPath);

    // Lost lock ownership (external deletion/replacement) must fail conservatively.
    const stolenRoot = path.join(base, 'stolen');
    fs.mkdirSync(path.dirname(agyRunner.quotaStatusLockPath(stolenRoot)), { recursive: true });
    assert.throws(() => agyRunner.withQuotaStatusLock(stolenRoot, () => {
      fs.writeFileSync(agyRunner.quotaStatusLockPath(stolenRoot), JSON.stringify({ nonce: 'other' }));
      return 'inner';
    }), /AGY_QUOTA_STATUS_LOCK_OWNERSHIP_LOST/);
    assert.equal(fs.existsSync(agyRunner.quotaStatusPath(stolenRoot)), false);

    // Real concurrent child processes with independent scope evidence.
    const concurrentRoot = path.join(base, 'concurrent-processes');
    const script = [
      'const r = require("./src/driver/agy-primary-task-runner.js");',
      'const now = () => new Date("2026-12-28T05:00:00.000Z");',
      'const args = process.argv.slice(1);',
      'r.recordQuotaExhausted(process.env.CONTROLLER_LOOP_ROOT, {',
      '  taskToken: "DOT_CONC_LOCK_" + args[0], model: args[1], scope: "PROVIDER_GROUP", modelGroup: args[1].startsWith("claude-") ? "claude-third-party" : "gemini",',
      '  errorCode: "AGY_QUOTA_EXHAUSTED", submissionState: "UNKNOWN",',
      '  sanitizedMessage: "HTTP 429", expiresAt: "2026-12-28T09:00:00.000Z", now });'
    ].join('\n');
    const children = [
      ['a', 'claude-opus-5-5-medium'],
      ['b', 'gemini-helium-high']
    ].map(([tag, model]) => cp.spawn(process.execPath, ['-e', script, tag, model], {
      cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, CONTROLLER_LOOP_ROOT: concurrentRoot }
    }));
    const childResults = await Promise.all(children.map((child) => new Promise((resolve, reject) => {
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || 'exit ' + code)));
    })));
    assert.equal(childResults.length, 2);
    const concurrent = agyRunner.readQuotaStatus(concurrentRoot);
    assert.deepEqual(concurrent.groups.map((g) => g.model_group).sort(), ['claude-third-party', 'gemini']);
    assert.equal(fs.existsSync(agyRunner.quotaStatusLockPath(concurrentRoot)), false);
    for (const model of ['claude-sonnet-5-5-medium', 'gemini-4-neon-low']) {
      assert.equal(agyContract.quotaScopeAllows(model, concurrent, { now }).code,
        'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('monotone quota state survives global/unknown interleaving in both directions and out-of-order expiry evidence', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-monotone-'));
  const t5 = new Date('2026-12-28T05:00:00.000Z');
  const t7 = new Date('2026-12-28T07:00:00.000Z');
  const t9 = new Date('2026-12-28T09:00:00.000Z');
  const t10 = new Date('2026-12-28T10:00:00.000Z');
  const claude = (token, expires_at, observed_at) => ({
    taskToken: token, model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
    errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
    sanitized_message: '5-hour third-party usage limit reached',
    ...(expires_at ? { expiresAt: expires_at } : {}), observed_at
  });
  const globalStatus = (observed_at, expires_at) => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'SHARED_OR_UNKNOWN',
    model_group: 'SHARED_OR_UNKNOWN', model: null,
    source_task_token: 'DOT_QUOTA_GLOBAL', source_submission_state: 'UNKNOWN',
    sanitized_message: 'global quota restriction', observed_at,
    ...(expires_at ? { expires_at } : {})
  });
  const allows = (status, model, now) =>
    agyContract.quotaScopeAllows(model, status, { now });
  try {
    // Direction 1: Claude -> unknown/global -> Claude.
    const root1 = path.join(base, 'claude-global-claude');
    fs.mkdirSync(path.join(root1, 'state', 'agy-cli'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(root1), JSON.stringify(
      agyRunner.mergeQuotaExhaustionRecord(null, claude('DOT_C1', '2026-12-28T09:00:00.000Z', t5.toISOString()), t5)));
    const afterGlobal = agyRunner.mergeQuotaExhaustionRecord(
      agyRunner.readQuotaStatus(root1),
      globalStatus('2026-12-28T05:30:00.000Z', '2026-12-28T06:00:00.000Z'), t5);
    const afterClaude2 = agyRunner.mergeQuotaExhaustionRecord(afterGlobal,
      claude('DOT_C2', '2026-12-28T09:30:00.000Z', '2026-12-28T04:45:00.000Z'), t5);
    assert.equal(afterClaude2.scope, 'SHARED_OR_UNKNOWN');
    // Both Gemini and Claude are blocked until the global entry is positively expired.
    for (const model of ['gemini-helium-high', 'claude-sonnet-5-5-medium']) {
      assert.equal(allows(afterClaude2, model, t5).code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    }
    const expiredGlobal = agyRunner.mergeQuotaExhaustionRecord(afterClaude2,
      claude('DOT_C3', '2026-12-28T10:00:00.000Z', t7.toISOString()), t7);
    assert.equal(expiredGlobal.groups.some((g) => g.model_group === 'SHARED_OR_UNKNOWN'), false);
    assert.equal(allows(expiredGlobal, 'gemini-helium-high', t7).allow, true);
    assert.equal(allows(expiredGlobal, 'claude-sonnet-5-5-medium', t7).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
    const afterClaudeExpiry = agyRunner.mergeQuotaExhaustionRecord(expiredGlobal,
      claude('DOT_C4', '2026-12-28T04:00:00.000Z', '2026-12-28T08:00:00.000Z'), t10);
    assert.equal(allows(afterClaudeExpiry, 'gemini-helium-high', t10).allow, true);
    assert.equal(allows(afterClaudeExpiry, 'claude-sonnet-5-5-medium', t10).allow, true);

    // Direction 2: unknown/global -> Claude -> unknown/global (unbounded global).
    const root2 = path.join(base, 'global-claude-global');
    const unboundedGlobal = globalStatus('2026-12-28T04:00:00.000Z', undefined);
    const g1 = agyRunner.mergeQuotaExhaustionRecord(null, unboundedGlobal, t5);
    const g2 = agyRunner.mergeQuotaExhaustionRecord(g1,
      claude('DOT_C5', '2026-12-28T09:00:00.000Z', '2026-12-28T05:00:00.000Z'), t5);
    const g3 = agyRunner.mergeQuotaExhaustionRecord(g2, unboundedGlobal, t7);
    assert.equal(g3.groups.find((g) => g.model_group === 'SHARED_OR_UNKNOWN').expires_at, undefined);
    assert.equal(allows(g3, 'gemini-helium-high', t10).code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    // A later finite expiry can never shorten an unknown/unbounded global entry.
    const g4 = agyRunner.mergeQuotaExhaustionRecord(g3,
      globalStatus('2026-12-28T08:00:00.000Z', '2026-12-28T06:00:00.000Z'), t7);
    assert.equal(g4.groups.find((g) => g.model_group === 'SHARED_OR_UNKNOWN').expires_at, undefined);
    assert.equal(allows(g4, 'claude-sonnet-5-5-medium', t10).code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    // An unknown/unbounded same-group entry never erases a longer finite expiry.
    const finiteClaude = agyRunner.mergeQuotaExhaustionRecord(null,
      claude('DOT_C6', '2026-12-28T10:00:00.000Z', '2026-12-28T04:00:00.000Z'), t5);
    const unknownClaude = agyRunner.mergeQuotaExhaustionRecord(finiteClaude,
      claude('DOT_C7', undefined, '2026-12-28T06:00:00.000Z'), t7);
    assert.equal(unknownClaude.groups.find((g) => g.model_group === 'claude-third-party').expires_at, undefined);
    const shorterFinite = agyRunner.mergeQuotaExhaustionRecord(unknownClaude,
      claude('DOT_C8', '2026-12-28T06:00:00.000Z', '2026-12-28T07:00:00.000Z'), t7);
    assert.equal(shorterFinite.groups.find((g) => g.model_group === 'claude-third-party').expires_at, undefined);

    // Out-of-order same-group max: observed_at reversed relative to expires_at.
    const maxRoot = path.join(base, 'out-of-order-max');
    const lateObservationEarlyExpiry = claude('DOT_OLD_EARLY', '2026-12-28T06:00:00.000Z', '2026-12-28T07:00:00.000Z');
    const earlyObservationLateExpiry = claude('DOT_OLD_LATE', '2026-12-28T10:00:00.000Z', '2026-12-28T04:00:00.000Z');
    const max12 = agyRunner.mergeQuotaExhaustionRecord(
      agyRunner.mergeQuotaExhaustionRecord(null, lateObservationEarlyExpiry, t5),
      earlyObservationLateExpiry, t5);
    const max21 = agyRunner.mergeQuotaExhaustionRecord(
      agyRunner.mergeQuotaExhaustionRecord(null, earlyObservationLateExpiry, t5),
      lateObservationEarlyExpiry, t5);
    assert.equal(max12.groups[0].expires_at, '2026-12-28T10:00:00.000Z');
    assert.equal(max21.groups[0].expires_at, '2026-12-28T10:00:00.000Z');
    assert.equal(allows(max12, 'claude-sonnet-5-5-medium', t7).code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');

    // Invalid/contradictory expiry markers remain fail-closed and are never cleared.
    const invalidRoot = path.join(base, 'invalid-expiry');
    const invalid = agyRunner.mergeQuotaExhaustionRecord(null,
      { ...claude('DOT_INVALID', undefined, t5.toISOString()), expiresAt: 'not-a-date' }, t5);
    assert.equal(invalid.groups[0].expires_at_invalid, true);
    assert.equal(allows(invalid, 'claude-sonnet-5-5-medium', t10).code,
      'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    const afterValid = agyRunner.mergeQuotaExhaustionRecord(invalid,
      claude('DOT_VALID_AFTER', '2026-12-28T06:00:00.000Z', t7.toISOString()), t7);
    assert.equal(afterValid.groups[0].expires_at_invalid, true);
    assert.equal(allows(afterValid, 'claude-sonnet-5-5-medium', t10).code,
      'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');

    // Fail-closed on malformed legacy scope/model_group during migration.
    for (const malformed of [
      { ...globalStatus('2026-12-28T04:00:00.000Z'), scope: 'BOGUS' },
      { ...globalStatus('2026-12-28T04:00:00.000Z'), model_group: 'gemini' },
      { ...globalStatus('2026-12-28T04:00:00.000Z'), model: 'claude-opus-5-5-medium', model_group: 'gemini' }
    ]) {
      const migrated = agyRunner.mergeQuotaExhaustionRecord(malformed,
        claude('DOT_GEMINI', '2026-12-28T09:00:00.000Z', t5.toISOString()), t5);
      assert.equal(allows(migrated, 'gemini-helium-high', t5).code,
        'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
      assert.equal(allows(migrated, 'claude-sonnet-5-5-medium', t5).code,
        'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('bounded legacy explicit countdown migrates at exact expiry and rejects ambiguous reset evidence', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-legacy-countdown-'));
  const exact = new Date('2026-12-27T22:38:15.373Z');
  const before = new Date('2026-12-27T22:38:15.372Z');
  const after = new Date('2026-12-27T22:38:15.373Z');
  const legacy = (extra = {}) => ({
    status: 'EXHAUSTED', failure_category: 'QUOTA_EXHAUSTED',
    overage_policy: 'DENY_PAID_OVERAGE', scope: 'PROVIDER_GROUP',
    model: 'claude-opus-5-5-medium', model_group: 'claude-third-party',
    source_task_token: 'DOT_INFRA_AGY_CLAUDE_FAILURE_GUIDE_20261228_0210',
    source_submission_state: 'UNKNOWN',
    observed_at: '2026-12-27T18:11:32.373Z',
    sanitized_message: '5-hour third-party usage limit reached. Resets in 4h26m43s. Switch to Gemini models or wait for your limit to reset.',
    ...extra
  });
  const writeLegacy = (root, value) => {
    fs.mkdirSync(path.join(agyRunner.quotaStatusPath(root), '..'), { recursive: true });
    fs.writeFileSync(agyRunner.quotaStatusPath(root), JSON.stringify(value));
  };
  const geminiRecord = () => ({
    taskToken: 'DOT_QUOTA_GEMINI_AFTER_LEGACY', model: 'gemini-helium-high', scope: 'PROVIDER_GROUP', modelGroup: 'gemini',
    errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
    sanitizedMessage: 'HTTP 429', expiresAt: '2026-12-27T23:30:00.000Z'
  });
  try {
    const positiveRoot = path.join(base, 'positive');
    writeLegacy(positiveRoot, legacy());
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium',
      agyRunner.readQuotaStatus(positiveRoot), { now: before }).code,
      'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high',
      agyRunner.readQuotaStatus(positiveRoot), { now: before }).allow, true);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium',
      agyRunner.readQuotaStatus(positiveRoot), { now: exact }).code,
      'QUOTA_EVIDENCE_EXPIRED_NO_ACTIVE_EXHAUSTION');

    // At exact expiry, migration prunes the legacy Claude restriction while
    // preserving the newer independent Gemini evidence.
    const pruned = agyRunner.recordQuotaExhausted(positiveRoot, { ...geminiRecord(), now: () => exact });
    assert.equal(pruned.schema_version, agyContract.QUOTA_EVIDENCE_SCHEMA);
    assert.deepEqual(pruned.groups.map((g) => g.model_group), ['gemini']);
    assert.equal(pruned.groups[0].expires_at, '2026-12-27T23:30:00.000Z');
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', pruned, { now: after }).allow, true);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', pruned, { now: after }).code,
      'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');

    // Just before expiry, the derived expiry is persisted as an ordinary fact
    // and obeys monotone maximum (a later finite expiry cannot shorten it).
    const preservedRoot = path.join(base, 'preserved');
    writeLegacy(preservedRoot, legacy());
    const preserved = agyRunner.recordQuotaExhausted(preservedRoot, { ...geminiRecord(), now: () => before });
    assert.equal(preserved.groups.find((g) => g.model_group === 'claude-third-party').expires_at,
      '2026-12-27T22:38:15.373Z');
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', preserved, { now: before }).code,
      'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');
    const shortened = agyRunner.mergeQuotaExhaustionRecord(preserved, {
      ...geminiRecord(), model: 'claude-opus-5-5-medium', modelGroup: 'claude-third-party', scope: 'PROVIDER_GROUP', taskToken: 'DOT_QUOTA_CLAUDE_SHORT',
      expiresAt: '2026-12-27T22:00:00.000Z', observed_at: before.toISOString()
    }, before);
    assert.equal(shortened.groups.find((g) => g.model_group === 'claude-third-party').expires_at,
      '2026-12-27T22:38:15.373Z');

    // Negative evidence stays blocked and never shortens or clears a surviving
    // restriction. Generic quota text with no explicit countdown never yields a
    // derived expiry; malformed/ambiguous/conflicting countdown evidence fails
    // closed under SHARED_OR_UNKNOWN.
    const explicit = 'Resets in 4h26m43s';
    const negatives = [
      legacy({ sanitized_message: '5-hour third-party usage limit reached. Switch to Gemini models.' }),
      legacy({ sanitized_message: explicit, observed_at: undefined }),
      legacy({ sanitized_message: explicit, observed_at: 'invalid-time' }),
      legacy({ sanitized_message: 'Resets in 4h60m43s' }),
      legacy({ sanitized_message: 'Resets in 4h26m60s' }),
      legacy({ sanitized_message: 'Resets in 4h26m43s. Resets in 4h26m44s' }),
      legacy({ sanitized_message: explicit, expires_at: '2026-12-27T23:00:00.000Z' }),
      legacy({ sanitized_message: explicit, reset_at: '2026-12-27T23:00:00.000Z' })
    ];
    for (const [i, bad] of negatives.entries()) {
      const badRoot = path.join(base, 'negative-' + i);
      writeLegacy(badRoot, bad);
      const merged = agyRunner.recordQuotaExhausted(badRoot, { ...geminiRecord(), now: () => after });
      const claudeDecision = agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', merged, { now: after });
      assert.equal(claudeDecision.allow, false, JSON.stringify(bad));
      assert.equal(claudeDecision.expires_at ?? null, null, JSON.stringify(bad));
      if (i > 0) {
        // Ambiguous or malformed explicit countdown evidence fails closed globally.
        assert.equal(claudeDecision.code, 'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', JSON.stringify(bad));
        assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', merged, { now: after }).code,
          'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE', JSON.stringify(bad));
      } else {
        // Generic quota text without an explicit countdown stays blocked in its
        // proven group, with no derived expiry and no expiry-based reset.
        assert.equal(claudeDecision.code, 'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP', JSON.stringify(bad));
        assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', merged, { now: after }).code,
          'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP', JSON.stringify(bad));
      }
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('quota writes require explicit consistent scope and group even for a known model', () => {
  const now = new Date('2026-12-28T05:00:00.000Z');
  const record = { taskToken: 'DOT_QUOTA_SCOPE_TEST', model: 'claude-opus-5-5-medium',
    errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
    sanitizedMessage: 'HTTP 429', observed_at: now.toISOString() };
  for (const corrupt of [{ status: 'BROKEN' }, { status: 'EXHAUSTED',
    failure_category: 'QUOTA_EXHAUSTED', overage_policy: 'DENY_PAID_OVERAGE', groups: [null] }]) {
    assert.throws(() => agyRunner.mergeQuotaExhaustionRecord(corrupt, record, now),
      /AGY_QUOTA_(?:STATUS|EVIDENCE)_INVALID/);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', corrupt, { now }).allow, false);
  }
  for (const extra of [{}, { scope: 'BOGUS', modelGroup: 'claude-third-party' },
    { scope: 'PROVIDER_GROUP' }, { scope: 'PROVIDER_GROUP', modelGroup: 'gemini' }]) {
    const status = agyRunner.mergeQuotaExhaustionRecord(null, { ...record, ...extra }, now);
    for (const model of ['claude-sonnet-5-5-medium', 'gemini-helium-high']) {
      assert.equal(agyContract.quotaScopeAllows(model, status, { now }).code,
        'QUOTA_EXHAUSTED_SHARED_OR_UNKNOWN_SCOPE');
    }
  }
});

test('quota persistence leaves prior state intact on write failure and recovers deterministically on retry', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-quota-write-failure-'));
  const fixed = new Date('2026-12-28T05:00:00.000Z');
  const now = () => fixed;
  const claudeRecord = (token) => ({
    taskToken: token, model: 'claude-opus-5-5-medium', scope: 'PROVIDER_GROUP', modelGroup: 'claude-third-party',
    errorCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'UNKNOWN',
    sanitizedMessage: '429', expiresAt: '2026-12-28T09:00:00.000Z', now
  });
  try {
    const root = path.join(base, 'atomic-write');
    const prior = agyRunner.recordQuotaExhausted(root, claudeRecord('DOT_QUOTA_PRIOR'));
    const statusFile = agyRunner.quotaStatusPath(root);
    const lockFile = agyRunner.quotaStatusLockPath(root);
    assert.equal(fs.existsSync(lockFile), false);
    const priorBytes = fs.readFileSync(statusFile, 'utf8');
    // Inject a writeAtomic failure by holding the lock with an unreadable
    // directory state is unreliable across platforms; instead assert that a
    // stale/non-owned lock and a busy lock never mutate prior state.
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, nonce: 'external-holder' }));
    assert.throws(() => agyRunner.recordQuotaExhausted(root, claudeRecord('DOT_QUOTA_BUSY'), {
      ...claudeRecord('DOT_QUOTA_BUSY'), lockRetries: 1, lockRetryDelayMs: 0, lockSleep: () => {}
    }), (error) => error.code === 'AGY_QUOTA_STATUS_LOCK_BUSY');
    assert.equal(fs.readFileSync(statusFile, 'utf8'), priorBytes);
    assert.equal(agyRunner.readQuotaStatus(root).groups.length, prior.groups.length);
    fs.unlinkSync(lockFile);
    // Retry with the same evidence succeeds safely.
    const retried = agyRunner.recordQuotaExhausted(root, claudeRecord('DOT_QUOTA_PRIOR'));
    assert.equal(retried.groups[0].expires_at, '2026-12-28T09:00:00.000Z');
    assert.equal(fs.existsSync(lockFile), false);
    assert.equal(agyContract.quotaScopeAllows('gemini-helium-high', retried, { now }).allow, true);
    assert.equal(agyContract.quotaScopeAllows('claude-sonnet-5-5-medium', retried, { now }).code,
      'QUOTA_EXHAUSTED_SAME_PROVIDER_GROUP');

    // Inject a failure only at the atomic replacement of this test's status
    // file. Permission bits do not reliably deny writes on Windows.
    const renameSync = fs.renameSync;
    try {
      fs.renameSync = (source, destination) => {
        if (destination === statusFile) throw Object.assign(new Error('injected rename failure'), { code: 'EACCES' });
        return renameSync(source, destination);
      };
      assert.throws(() => agyRunner.recordQuotaExhausted(root, {
        ...claudeRecord('DOT_QUOTA_WRITE_FAIL'), lockRetries: 0, lockRetryDelayMs: 0
      }), (error) => error.code === 'EACCES');
      assert.equal(fs.readFileSync(statusFile, 'utf8'), priorBytes);
      assert.equal(fs.existsSync(lockFile), false);
    } finally {
      fs.renameSync = renameSync;
    }
    const recovered = agyRunner.recordQuotaExhausted(root, {
      ...claudeRecord('DOT_QUOTA_RECOVER'), lockRetries: 0, lockRetryDelayMs: 0
    });
    assert.equal(recovered.groups[0].expires_at, '2026-12-28T09:00:00.000Z');
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Helium terminal protocol failures record structured verdicts without retry or fake success', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-helium-verdict-'));
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_HELIUM_VERDICT_01';
  const planToken = 'PLAN_AGY_HELIUM_VERDICT_01';
  const batchId = 'BATCH_AGY_HELIUM_VERDICT';
  const repo = makeSyntheticRepo(base, 'ws-helium-verdict');
  const env = {
    CONTROLLER_LOOP_ROOT: null,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1',
    CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1'
  };
  const prompt = 'TASK_TOKEN: ' + token + '\nTASK_ID: DOT-AGY-HELIUM-001\nPLAN_TOKEN: ' + planToken + '\n' +
    'Read-only synthetic plan for terminal protocol verdict. '.repeat(8) + '\n' +
    'PLAN_TOKEN: ' + planToken + '\nTASK_TOKEN: ' + token;
  try {
    for (const [scenario, expectedCode] of [
      ['helium-short', 'TERMINAL_FOOTER_MISSING'],
      ['helium-truncated', 'TRUNCATED_PROJECTION']
    ]) {
      const runRoot = path.join(base, scenario);
      fs.mkdirSync(path.join(runRoot, 'envelopes'), { recursive: true });
      fs.mkdirSync(path.join(runRoot, 'state', 'agy-cli'), { recursive: true });
      fs.writeFileSync(path.join(runRoot, 'envelopes', token + '.json'), JSON.stringify({
        schema_version: 1, contract_version: 3, executor: 'agy-cli',
        mode: 'Plan', mutation: 'READ_ONLY', chat: 'NEW',
        subagent_policy: 'DENY_INTERNAL', handoff_policy: 'HISTORICAL_BY_TASK_TOKEN',
        write_scope: [], deliverables: ['docs/synthetic.md'],
        execution_budget: { max_tool_calls: 10, max_debug_cycles: 0 },
        purpose: 'Synthetic Helium terminal protocol verdict test',
        task_token: token, task_id: 'DOT-AGY-HELIUM-001', batch_id: batchId,
        workspace: repo, prompt,
        model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false }
      }));
      const scenarioEnv = { ...env, CONTROLLER_LOOP_ROOT: runRoot, FAKE_AGY_SCENARIO: scenario };
      const open = runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic Helium verdict test'], scenarioEnv);
      assert.equal(open.status, 0, open.stderr + open.stdout);
      const add = runNode('src/batch/batch-supervisor.js', ['add', batchId, token,
        'DOT-AGY-HELIUM-001', 'Synthetic Helium terminal protocol verdict test'], scenarioEnv);
      assert.equal(add.status, 0, add.stderr + add.stdout);
      const manifestPath = path.join(runRoot, 'dispatch-plans', token + '.json');
      fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
      fs.writeFileSync(manifestPath, JSON.stringify({ plan_token: planToken, executor: 'agy-cli', task_token: token }));
      const out = runNode('src/driver/agy-primary-task-runner.js', ['send', token], scenarioEnv);
      assert.equal(out.json.ok, false, out.stderr + out.stdout);
      assert.equal(out.json.code, 'AGY_RESPONSE_TOKEN_MISMATCH', out.stderr + out.stdout);
      assert.equal(out.json.submission_state, 'UNKNOWN');
      assert.equal(out.json.no_retry, true);
      const journal = JSON.parse(fs.readFileSync(path.join(runRoot, 'state', 'agy-cli', token + '.plan.json'), 'utf8'));
      assert.equal(journal.protocol_verdict.code, expectedCode);
      assert.equal(journal.protocol_verdict.recoverable_from_local_evidence, false);
      assert.equal(journal.protocol_verdict.no_retry, true);
      assert.equal(fs.existsSync(path.join(runRoot, 'state', 'agy-plans', token + '.plan.md')), false);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('AGY driver defaults to 4-hour timeout, honors explicit timeoutMs override, and fails UNKNOWN/no-retry on timeout', async () => {
  const agyDriver = require('../../src/driver/agy-cli-driver.js');
  assert.equal(agyDriver.DEFAULT_TIMEOUT_MS, 4 * 60 * 60 * 1000);

  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-timeout-'));
  const root = path.join(base, 'runtime');
  const repo = makeSyntheticRepo(base, 'ws-timeout');
  const stub = makeFakeAgyStub(base);
  fs.mkdirSync(root, { recursive: true });

  const prevDelay = process.env.FAKE_AGY_DELAY_MS;
  process.env.FAKE_AGY_DELAY_MS = '1500';
  try {
    const token = 'DOT_AGY_TIMEOUT_TEST_20261227';
    const planToken = 'PLAN_AGY_TIMEOUT_TEST_20261227';
    const res = await agyDriver.executeAgyRun({
      root,
      taskToken: token,
      phase: 'plan',
      workspace: repo,
      model: 'gemini-4-neon-low',
      effort: 'low',
      conversationId: null,
      prompt: 'TASK_TOKEN: ' + token + '\nTASK_ID: DOT-AGY-TIMEOUT-001\nPLAN_TOKEN: ' + planToken,
      planToken,
      localInvocationId: agyContract.newLocalInvocationId(),
      timeoutMs: 120,
      agyExe: stub
    });
    assert.equal(res.timed_out, true);
    const failure = agyContract.classifyAgyFailure({
      exitCode: res.exit_code,
      signal: res.signal,
      timedOut: res.timed_out,
      spawnError: res.spawn_error,
      stderr: res.stderr,
      errors: res.reduced.errors,
      stepCount: res.reduced.step_count,
      hasVisibleOutput: res.reduced.response_chars > 0,
      workspaceChanged: false
    });
    assert.equal(failure.submission_state, 'UNKNOWN');
    assert.equal(failure.failure_category, 'UNKNOWN_OUTCOME');
    assert.equal(failure.quota_exhausted, false);
  } finally {
    if (prevDelay === undefined) delete process.env.FAKE_AGY_DELAY_MS;
    else process.env.FAKE_AGY_DELAY_MS = prevDelay;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('direct AGY Agent executes accept-edits new session, enforces scope/baseline/model, collects, reviews, and releases slot', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-direct-agent-ok-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_DIRECT_AGENT_OK_20261228';
  const batchId = 'BATCH_AGY_DIRECT_AGENT_OK';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1',
    CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_AGY_SCENARIO: 'happy',
    FAKE_AGY_DIRECT_AGENT: '1'
  };

  try {
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1,
        capacity: 1,
        resources: [{
          worker_id: 'agy-direct-1',
          project_id: 'proj-synth',
          workspace_id: 'main',
          workspace_path: repo,
          controller_id: 'e9f00000-0000-4000-8000-000000000011',
          executor: 'agy-cli',
          status: 'REGISTERED'
        }]
      });
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_token: token,
      task_id: 'DOT-AGY-DIRECT-001',
      batch_id: batchId,
      batch_title: 'Synthetic AGY Direct Agent Test',
      create_batch_if_missing: true,
      purpose: 'Verify direct AGY Agent accept-edits new session lifecycle',
      mode: 'Agent',
      mutation: 'ALLOW',
      allowed_write_files: ['src/app.js'],
      model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/app.js'],
      max_tool_calls: 10,
      max_debug_cycles: 1,
      workspace: repo
    }, null, 2));
    fs.writeFileSync(
      path.join(root, 'dispatch-prompts', token + '.md'),
      'Directly update src/app.js in accept-edits mode while preserving dirty.txt untouched. '.repeat(3)
    );

    const planOut = runNode('src/dispatch/controller-dispatch-task.js', ['plan', token], env);
    assert.equal(planOut.status, 0, planOut.stderr + planOut.stdout);
    assert.equal(planOut.json.executor, 'agy-cli');

    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic AGY Direct Agent Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, 'DOT-AGY-DIRECT-001',
      'Verify direct AGY Agent accept-edits new session lifecycle'], env).status, 0);

    const prep = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env);
    assert.equal(prep.status, 0, prep.stderr + prep.stdout);
    const pre = runNode('src/dispatch/controller-dispatch-task.js', ['preflight', token], env);
    assert.equal(pre.status, 0, pre.stderr + pre.stdout);

    // Verify controller-dispatch-task.js#run writes direct agent intent without fabricating a Plan binding.
    const runStubScript = [
      'const d = require("./src/dispatch/controller-dispatch-task.js");',
      'const { m, e } = d.load(process.argv[1]);',
      'const out = d.run(m, e, { root: process.env.CONTROLLER_LOOP_ROOT, startWorkerFn: (mm, ready) => ({ stage: "SUBMISSION_STARTED", sha256: ready.sha256 }) });',
      'process.stdout.write(JSON.stringify(out));'
    ].join(' ');
    const runRes = cp.spawnSync(process.execPath, ['-e', runStubScript, token], {
      cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env }
    });
    assert.equal(runRes.status, 0, runRes.stdout + runRes.stderr);
    const intentJson = JSON.parse(fs.readFileSync(path.join(root, 'state', 'dispatch-auto', token + '.json'), 'utf8'));
    assert.equal(intentJson.execution_kind, 'DIRECT_AGENT');
    assert.equal(intentJson.requested_mode, 'Agent');
    assert.equal(fs.existsSync(bindingStore.taskBindingPath(root, token)), false);
    assert.equal(fs.existsSync(bindingStore.activeBindingPath(root)), false);

    // Execute direct Agent turn via agy-primary-task-runner.
    const sendOut = runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-direct-1'
    });
    assert.equal(sendOut.status, 0, sendOut.stdout + sendOut.stderr);
    assert.equal(sendOut.json.ok, true);
    assert.equal(sendOut.json.phase, 'agent');
    assert.equal(sendOut.json.execution_kind, 'DIRECT_AGENT');
    assert.equal(sendOut.json.requested_model, 'gemini-helium-high');
    assert.equal(sendOut.json.observed_model, 'gemini-helium-high');
    assert.equal(sendOut.json.model_verified, true);
    assert.equal(sendOut.json.provider_generation_id, null);
    assert.equal(sendOut.json.usage_observed, false);
    assert.equal(sendOut.json.scope_diff_verdict.status, 'WITHIN_FROZEN_SCOPE');
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.agent.json')), true);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.agent.events.jsonl')), true);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-cli', token + '.plan.json')), false);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-plans', token + '.plan.md')), false);
    assert.equal(fs.existsSync(bindingStore.taskBindingPath(root, token)), false);

    // Duplicate send must fail closed (no-retry).
    const replay = runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-direct-1'
    });
    assert.notEqual(replay.status, 0);

    // Verify preexisting dirty file preserved and scoped edit applied.
    assert.equal(fs.readFileSync(path.join(repo, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    assert.equal(fs.readFileSync(path.join(repo, 'src', 'app.js'), 'utf8'), 'module.exports = "updated";\n');

    // Collect -> Review ACCEPTED -> Close Batch -> Settle Slot.
    const colOut = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.equal(colOut.status, 0, colOut.stdout + colOut.stderr);
    assert.equal(colOut.json.execution_kind, 'DIRECT_AGENT');
    const colJson = JSON.parse(fs.readFileSync(path.join(root, 'collections', token + '.json'), 'utf8'));
    assert.equal(colJson.identity.provider_generation_id, null);
    assert.equal(colJson.usage_evidence.usage_observed, false);
    assert.equal(colJson.scope_diff_verdict.status, 'WITHIN_FROZEN_SCOPE');

    // Settle before review/batch close must fail closed.
    const earlySettle = runNode('src/dispatch/controller-dispatch-task.js', ['settle-task-slot', token], env);
    assert.notEqual(earlySettle.status, 0);

    const revOut = runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Direct agent verified'], env);
    assert.equal(revOut.status, 0, revOut.stdout + revOut.stderr);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'Done'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['close', batchId], env).status, 0);

    const settled = runNode('src/dispatch/controller-dispatch-task.js', ['settle-task-slot', token], env);
    assert.equal(settled.status, 0, settled.stdout + settled.stderr);
    assert.equal(settled.json.code, 'REVIEWED_DIRECT_AGENT_SLOT_RELEASED');
    assert.equal(poolStore.readLease(root, 'agy-direct-1'), null);
    assert.equal(poolStore.readWorkspaceLock(root, repo), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('direct AGY Agent negative cases classify refused vs unknown cleanly without collecting or releasing', () => {
  const scenarios = [
    { name: 'build-out-of-scope', expectedCode: 'AGY_DIRECT_AGENT_SCOPE_VIOLATION', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'agent-dirty-tamper', expectedCode: 'AGY_DIRECT_AGENT_SCOPE_VIOLATION', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'agent-permission-denied', expectedCode: 'AGY_DIRECT_AGENT_PERMISSION_DENIED', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'agent-missing-token', expectedCode: 'AGY_RESPONSE_TOKEN_MISMATCH', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'wrong-model', expectedCode: 'AGY_MODEL_BINDING_MISMATCH', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'agent-truncated', expectedCode: 'AGY_DIRECT_AGENT_STREAM_TRUNCATED', submissionState: 'UNKNOWN', unknownSlot: true },
    { name: 'network', expectedCode: 'AGY_NETWORK_ERROR', submissionState: 'NOT_SUBMITTED', unknownSlot: false },
    { name: 'quota', expectedCode: 'AGY_QUOTA_EXHAUSTED', submissionState: 'NOT_SUBMITTED', unknownSlot: false }
  ];

  for (const [idx, s] of scenarios.entries()) {
    const base = fs.mkdtempSync(path.join(realTmpDir(), `agy-direct-neg-${idx}-`));
    const root = path.join(base, 'data-root');
    fs.mkdirSync(root, { recursive: true });
    const repo = makeSyntheticRepo(base, 'ws-main');
    const stub = makeFakeAgyStub(base);
    const token = `DOT_AGY_DIRECT_NEG_${idx}_20261228`;
    const batchId = `BATCH_AGY_NEG_${idx}_20261228`;
    const env = {
      CONTROLLER_LOOP_ROOT: root,
      CONTROLLER_LOOP_WS_MAIN: repo,
      CONTROLLER_LOOP_TOOL_AGY: stub,
      CONTROLLER_LOOP_WAKE_OFFLINE: '1',
      FAKE_AGY_SCENARIO: s.name,
      FAKE_AGY_DIRECT_AGENT: '1'
    };

    try {
      const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
      process.env.CONTROLLER_LOOP_WS_MAIN = repo;
      process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
      try {
        poolStore.writeConfig(root, {
          schema_version: 1,
          capacity: 1,
          resources: [{
            worker_id: 'agy-neg-1',
            project_id: 'proj-synth',
            workspace_id: 'main',
            workspace_path: repo,
            controller_id: 'e9f00000-0000-4000-8000-000000000012',
            executor: 'agy-cli',
            status: 'REGISTERED'
          }]
        });
        assert.equal(poolStore.acquireSlotLease(root, {
          worker_id: 'agy-neg-1', project_id: 'proj-synth', workspace_id: 'main',
          workspace_path: repo, controller_id: 'e9f00000-0000-4000-8000-000000000012',
          executor: 'agy-cli', task_id: `DOT-AGY-NEG-${idx}`, task_token: token, owner: 'test-neg'
        }).ok, true);
      } finally {
        if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
        if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
      }

      fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
        schema_version: 1,
        executor: 'agy-cli',
        task_token: token,
        task_id: `DOT-AGY-NEG-${idx}`,
        batch_id: batchId,
        batch_title: `Synthetic AGY Direct Neg ${idx}`,
        create_batch_if_missing: true,
        purpose: 'Verify direct AGY Agent failure classification and fail-closed gating',
        mode: 'Agent',
        mutation: 'ALLOW',
        allowed_write_files: ['src/app.js'],
        model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
        deliverables: ['src/app.js'],
        max_tool_calls: 10,
        max_debug_cycles: 1,
        workspace: repo
      }, null, 2));
      fs.writeFileSync(
        path.join(root, 'dispatch-prompts', token + '.md'),
        'Update src/app.js in accept-edits mode while preserving dirty.txt untouched. '.repeat(3)
      );

      assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, `Synthetic AGY Direct Neg ${idx}`], env).status, 0);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, `DOT-AGY-NEG-${idx}`,
        'Verify direct AGY Agent failure classification and fail-closed gating'], env).status, 0);
      assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env).status, 0);

      const sendOut = runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
        ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-neg-1'
      });
      assert.notEqual(sendOut.status, 0, s.name);
      assert.equal(sendOut.json.ok, false, s.name);
      assert.equal(sendOut.json.code, s.expectedCode, s.name + ': ' + JSON.stringify(sendOut.json));
      assert.equal(sendOut.json.submission_state, s.submissionState, s.name);
      assert.equal(sendOut.json.no_retry, true, s.name);
      assert.equal(fs.existsSync(path.join(root, 'dispatches', token + '.json')), false, s.name);
      assert.equal(fs.existsSync(bindingStore.taskBindingPath(root, token)), false, s.name);

      const journal = JSON.parse(fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.agent.json'), 'utf8'));
      assert.equal(journal.protocol_verdict, undefined, s.name);
      assert.equal(journal.submission_state, s.submissionState, s.name);

      const lease = poolStore.readLease(root, 'agy-neg-1');
      assert.equal(lease.state, s.unknownSlot ? 'UNKNOWN' : 'ACTIVE', s.name);

      const colOut = runNode('src/collect/controller-loop.js', ['collect', token], env);
      assert.notEqual(colOut.status, 0, s.name);
      assert.equal(fs.existsSync(path.join(root, 'collections', token + '.json')), false, s.name);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test('AGY executeSend and executeBuild emit original-controller continuation with offline block and injected runQueue', async () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-runner-cont-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_INFRA_86_RUNNER_CONT_20261228';
  const taskId = 'DOT-INFRA-86-RUNNER-CONT-20261228';
  const batchId = 'BATCH_AGY_RUNNER_CONT';
  const threadId = 'e9f00000-0000-4000-8000-000000000041';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_AGY_SCENARIO: 'happy',
    FAKE_AGY_DIRECT_AGENT: '1'
  };

  try {
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1, capacity: 1,
        resources: [{
          worker_id: 'agy-cont-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
          workspace_path: repo, controller_id: threadId, executor: 'agy-cli', status: 'REGISTERED'
        }]
      });
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-cont-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: threadId, executor: 'agy-cli',
        task_id: taskId, task_token: token, owner: 'test-cont'
      }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      schema_version: 1, executor: 'agy-cli', task_token: token, task_id: taskId,
      batch_id: batchId, batch_title: 'Synthetic AGY Runner Continuation',
      create_batch_if_missing: true, purpose: 'Verify direct agent continuation to original controller',
      mode: 'Agent', mutation: 'ALLOW', allowed_write_files: ['src/app.js'],
      model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/app.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
    }, null, 2));
    fs.writeFileSync(path.join(root, 'dispatch-prompts', token + '.md'),
      'Directly update src/app.js in accept-edits mode while preserving dirty.txt untouched. '.repeat(3));

    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic AGY Runner Continuation'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId,
      'Verify direct agent continuation to original controller'], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env).status, 0);

    // 1. Offline mode blocks external codex queue while keeping phase='DirectAgent' and no Plan binding
    const offlineSend = runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-cont-1'
    });
    assert.equal(offlineSend.status, 0, offlineSend.stdout + offlineSend.stderr);
    assert.equal(offlineSend.json.terminal_wake.code, 'AGY_LEGACY_WAKE_NOT_SELECTED_NO_SEND');
    assert.equal(offlineSend.json.terminal_wake.no_retry, true);
    assert.equal(offlineSend.json.controller_continuation.code, 'SYNTHETIC_TRANSPORT_BLOCKED_NO_SEND');
    assert.equal(offlineSend.json.controller_continuation.phase, 'DirectAgent');
    assert.equal(offlineSend.json.controller_continuation.target_thread_id, threadId);
    assert.equal(offlineSend.json.controller_continuation.recipient_received, false);
    assert.equal(offlineSend.json.controller_continuation.recipient_processed, false);
    assert.equal(fs.existsSync(bindingStore.taskBindingPath(root, token)), false);

    // 2. Programmatic executeSend with injected runQueue stub delivers to exact original controller thread
    const token2 = 'DOT_INFRA_86_RUNNER_CONT2_20261228';
    const taskId2 = 'DOT-INFRA-86-RUNNER-CONT2-20261228';
    const batchId2 = 'BATCH_AGY_RUNNER_CONT2';
    fs.writeFileSync(path.join(root, 'dispatch-plans', token2 + '.json'), JSON.stringify({
      schema_version: 1, executor: 'agy-cli', task_token: token2, task_id: taskId2,
      batch_id: batchId2, batch_title: 'Synthetic AGY Runner Continuation 2',
      purpose: 'Verify direct agent continuation with runQueue stub',
      mode: 'Agent', mutation: 'ALLOW', allowed_write_files: ['src/app.js'],
      model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/app.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
    }, null, 2));
    fs.writeFileSync(path.join(root, 'dispatch-prompts', token2 + '.md'),
      'Directly update src/app.js in accept-edits mode while preserving dirty.txt untouched. '.repeat(3));
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId2, 'Synthetic AGY Runner Continuation 2'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId2, token2, taskId2,
      'Verify direct agent continuation with runQueue stub'], env).status, 0);
    const prepareSecond = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token2], env);
    assert.equal(prepareSecond.status, 0, prepareSecond.stdout + prepareSecond.stderr);
    poolStore.releaseSlotLease(root, {
      worker_id: 'agy-cont-1', task_id: taskId, task_token: token, workspace_path: repo
    });
    const previousWorkspace = process.env.CONTROLLER_LOOP_WS_MAIN;
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    try {
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-cont-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: threadId, executor: 'agy-cli',
        task_id: taskId2, task_token: token2, owner: 'test-cont2'
      }).ok, true);
    } finally {
      if (previousWorkspace === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
      else process.env.CONTROLLER_LOOP_WS_MAIN = previousWorkspace;
    }

    // The runner's root is resolved at module load. Start a fresh process with
    // the synthetic root and an injected queue stub, never the external CLI.
    const script = `
      const assert = require('node:assert/strict');
      const runner = require('./src/driver/agy-primary-task-runner.js');
      let calls = 0;
      runner.executeSend(process.env.CONTROLLER_LOOP_ROOT, ${JSON.stringify(token2)}, {
        agyExe: process.env.CONTROLLER_LOOP_TOOL_AGY,
        continuationOfflineBlock: false,
        runQueue: (_file, argv) => {
          calls++; assert.equal(argv[2], ${JSON.stringify(threadId)});
          return { status: 0, stdout: 'ok', stderr: '' };
        }
      }).then(out => {
        assert.equal(out.ok, true);
        assert.equal(out.controller_continuation.ok, true);
        assert.equal(out.controller_continuation.code, 'QUEUE_ACCEPTED_UNVERIFIED');
        assert.equal(out.controller_continuation.phase, 'DirectAgent');
        assert.equal(out.controller_continuation.target_thread_id, ${JSON.stringify(threadId)});
        assert.equal(out.controller_continuation.recipient_received, false);
        assert.equal(out.controller_continuation.recipient_processed, false);
        assert.equal(calls, 1);
      }).catch(error => { console.error(error); process.exitCode = 1; });`;
    const child = cp.spawnSync(process.execPath, ['-e', script], {
      cwd: CODE_ROOT, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ...env, CONTROLLER_LOOP_WAKE_OFFLINE: '1', CONTROLLER_LOOP_WORKER_ID: 'agy-cont-1' }
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.equal(fs.existsSync(bindingStore.taskBindingPath(root, token2)), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('AR05-like exit-0 ambiguous truncated Plan stream preserves FAILED_UNKNOWN_NO_RETRY, records diagnostic summary without reasoning, and refuses collection', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-ar05-anomaly-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_AR05_ANOMALY_20261228';
  const planToken = 'PLAN_AGY_AR05_ANOMALY_20261228';
  const batchId = 'BATCH_AGY_AR05_ANOMALY';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_AGY_SCENARIO: 'ar05-ambiguous-exit0'
  };

  try {
    fs.mkdirSync(path.join(root, 'envelopes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    const prompt = 'TASK_TOKEN: ' + token + '\nTASK_ID: DOT-AGY-AR05-001\nPLAN_TOKEN: ' + planToken + '\n' +
      'Inspect src/app.js in read-only plan mode. '.repeat(8) + '\nPLAN_TOKEN: ' + planToken + '\nTASK_TOKEN: ' + token;
    fs.writeFileSync(path.join(root, 'envelopes', token + '.json'), JSON.stringify({
      schema_version: 1, contract_version: 3, executor: 'agy-cli',
      mode: 'Plan', mutation: 'READ_ONLY', chat: 'NEW',
      subagent_policy: 'DENY_INTERNAL', handoff_policy: 'HISTORICAL_BY_TASK_TOKEN',
      write_scope: [], deliverables: ['src/app.js'],
      execution_budget: { max_tool_calls: 10, max_debug_cycles: 0 },
      purpose: 'Verify AR05 exit-0 ambiguous truncated Plan preservation',
      task_token: token, task_id: 'DOT-AGY-AR05-001', batch_id: batchId,
      workspace: repo, prompt,
      model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false }
    }));
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      plan_token: planToken, executor: 'agy-cli', task_token: token
    }));
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'AR05 Anomaly Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, 'DOT-AGY-AR05-001', 'Verify AR05 anomaly'], env).status, 0);

    const out = runNode('src/driver/agy-primary-task-runner.js', ['send', token], env);
    assert.notEqual(out.status, 0);
    assert.equal(out.json.ok, false);
    assert.equal(out.json.submission_state, 'UNKNOWN');
    assert.equal(out.json.no_retry, true);

    const journal = JSON.parse(fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.json'), 'utf8'));
    assert.equal(journal.status, 'FAILED_UNKNOWN_NO_RETRY');
    assert.equal(journal.exit_code, 0);
    assert.equal(journal.model_verified, true);
    assert.equal(journal.visible_response_truncated, true);
    assert.equal(journal.stream_anomaly.stream_ambiguous, true);
    assert.equal(journal.stream_anomaly.tool_error_count, 1);
    assert.equal(journal.protocol_verdict.code, 'UNKNOWN_PROTOCOL_OUTCOME');
    assert.equal(journal.protocol_verdict.recoverable_from_local_evidence, false);

    const eventsRaw = fs.readFileSync(path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl'), 'utf8');
    assert.equal(eventsRaw.includes('PRIVATE_AR05_THOUGHT'), false);
    assert.equal(eventsRaw.includes('"visible_diagnostic_summary"'), true);
    assert.equal(eventsRaw.includes('TAIL_END_MARKER'), true);
    assert.equal(fs.existsSync(path.join(root, 'state', 'agy-plans', token + '.plan.md')), false);

    const col = runNode('src/collect/controller-loop.js', ['collect-plan', token], env);
    assert.notEqual(col.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'collections', token + '.json')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

for (const archivedUnknown of [false, true]) test(archivedUnknown
  ? 'AGY Build 1921-like recovered intermediate read_file error recovers from formally archived UNKNOWN without editing history or releasing another lease'
  : 'AGY Build 1921-like recovered intermediate read_file error stays UNKNOWN until write-once recovery, then collects and requires review', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), archivedUnknown ? 'agy-1921-arch-' : 'agy-1921-arm-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = archivedUnknown ? 'DOT_AGY_1921_ARCHIVED_20261228' : 'DOT_AGY_1921_ARMED_20261228';
  const planToken = archivedUnknown ? 'PLAN_AGY_1921_ARCHIVED_20261228' : 'PLAN_AGY_1921_ARMED_20261228';
  const taskId = archivedUnknown ? 'DOT-AGY-1921-ARCH-001' : 'DOT-AGY-1921-ARM-001';
  const batchId = archivedUnknown ? 'BATCH_AGY_1921_ARCH_01' : 'BATCH_AGY_1921_ARM_01';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1',
    CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_AGY_SCENARIO: 'happy'
  };

  try {
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1,
        capacity: 1,
        resources: [{
          worker_id: 'agy-slot-1',
          project_id: 'Multiagent_Loop',
          workspace_id: 'main',
          workspace_path: repo,
          controller_id: '01a2785c-625d-79a1-b728-68899efd09e7',
          executor: 'agy-cli',
          status: 'REGISTERED'
        }]
      });
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_token: token,
      task_id: taskId,
      batch_id: batchId,
      batch_title: 'Synthetic AGY 1921 Recovery Test',
      create_batch_if_missing: true,
      purpose: 'Verify Build recovery from intermediate read_file error without mutation or replay',
      mode: 'Plan',
      mutation: 'READ_ONLY',
      allowed_write_files: [],
      plan_token: planToken,
      build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] },
      plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/app.js'],
      max_tool_calls: 10,
      max_debug_cycles: 1,
      workspace: repo
    }, null, 2));
    fs.writeFileSync(
      path.join(root, 'dispatch-prompts', token + '.md'),
      'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3)
    );

    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic AGY 1921 Recovery Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId,
      'Verify Build recovery from intermediate read_file error without mutation or replay'], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['preflight', token], env).status, 0);

    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7', executor: 'agy-cli',
        task_id: taskId, task_token: token, owner: 'test-1921'
      }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    const bindRes = cp.spawnSync(process.execPath, [
      '-e',
      'const d = require("./src/dispatch/controller-dispatch-task.js"); const { m, e } = d.load(process.argv[1]); d.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });',
      token
    ], { cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env } });
    assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);

    // Persist dispatch-auto + dispatch-auto-runtime for formal archive path if archivedUnknown is true.
    const envSha = shaFile(path.join(root, 'envelopes', token + '.json'));
    fs.mkdirSync(path.join(root, 'state', 'dispatch-auto'), { recursive: true });
    fs.mkdirSync(path.join(root, 'state', 'dispatch-auto-runtime'), { recursive: true });
    fs.writeFileSync(path.join(root, 'state', 'dispatch-auto', token + '.json'), JSON.stringify({
      schema_version: 1, task_token: token, task_id: taskId, executor: 'agy-cli',
      envelope_sha256: envSha, requested_mode: 'Plan', status: 'SEND_INTENT_NO_AUTO_RETRY',
      created_at: new Date().toISOString()
    }, null, 2));
    fs.writeFileSync(path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'), JSON.stringify({
      schema_version: 1, task_token: token, task_id: taskId, status: 'STARTING',
      envelope_sha256: envSha, no_retry: true, runner_exit_code: 0,
      runner_exited_at: new Date().toISOString(), started_at: new Date().toISOString()
    }, null, 2));

    assert.equal(runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-slot-1'
    }).status, 0);
    assert.equal(runNode('src/collect/controller-loop.js', ['collect-plan', token], env).status, 0);
    assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Plan approved'], env).status, 0);
    const reviewSha = shaFile(path.join(root, 'reviews', token + '.json'));
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', token, reviewSha], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env).status, 0);

    // Invoke Build with 1921-shaped intermediate read_file error: MUST fail closed to BUILD_EXEC_UNCERTAIN_NO_RETRY + UNKNOWN.
    const buildRes = runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], {
      ...env, FAKE_AGY_SCENARIO: 'build-read-err-recovered'
    });
    assert.notEqual(buildRes.status, 0);
    const invFile = path.join(root, 'state', 'agy-build-invocations', token + '.json');
    const eventsFile = path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl');
    const inv = JSON.parse(fs.readFileSync(invFile, 'utf8'));
    assert.equal(inv.status, 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
    assert.equal(inv.submission_state, 'UNKNOWN');
    assert.equal(inv.no_retry, true);
    assert.equal(inv.model_verified, true);
    assert.equal(inv.observed_model, 'gemini-4-hydrogen-high');
    assert.equal(inv.events_truncated, false);
    assert.equal(inv.visible_response_truncated, false);
    assert.equal(inv.scope_diff_verdict.status, 'WITHIN_FROZEN_SCOPE');
    assert.equal(inv.intermediate_tool_error_verdict.eligible, true, JSON.stringify(inv.intermediate_tool_error_verdict));
    assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');

    // Collect before recovery sidecar MUST fail closed.
    const earlyCollect = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.notEqual(earlyCollect.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'collections', token + '.build.json')), false);

    // Second invoke-build replay MUST be refused.
    const replayBuild = runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], env);
    assert.notEqual(replayBuild.status, 0);

    let archiveFile = null;
    let archiveShaBefore = null;
    if (archivedUnknown) {
      const archScript = [
        'const d = require("./src/dispatch/controller-dispatch-task.js");',
        'const { m, e } = d.load(process.argv[1]);',
        'const probe = () => ({ matching_task_process_count: 0, shared_ui_lease_available: true, sampled_at: new Date().toISOString() });',
        'd.forceArchiveStoppedUnknownBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT, workspaceId: "main", confirmation: "USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY", occupancyProbe: probe });'
      ].join(' ');
      const archRun = cp.spawnSync(process.execPath, ['-e', archScript, token], {
        cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env }
      });
      assert.equal(archRun.status, 0, archRun.stdout + archRun.stderr);
      assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');
      archiveFile = path.join(root, 'state', 'cursor-wake-binding-archives', token + '.json');
      archiveShaBefore = shaFile(archiveFile);
    }

    const bindingFile = bindingStore.taskBindingPath(root, token);
    const invShaBefore = shaFile(invFile);
    const eventsShaBefore = shaFile(eventsFile);
    const bindingShaBefore = shaFile(bindingFile);

    // Recover write-once sidecar without modifying historical records or touching leases.
    const rec = runNode('src/dispatch/controller-dispatch-task.js', [
      'recover-agy-build-tool-error', token, eventsShaBefore, 'CONTROLLER_CONFIRMED'
    ], env);
    assert.equal(rec.status, 0, rec.stdout + rec.stderr);
    assert.equal(rec.json.stage, 'AGY_BUILD_TOOL_ERROR_RECOVERY_RECORDED_NO_RETRY');
    assert.equal(rec.json.original_build_status, 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
    assert.equal(rec.json.original_submission_state, 'UNKNOWN');
    assert.equal(rec.json.previously_archived_unknown, archivedUnknown);
    assert.equal(rec.json.review_required, true);
    assert.equal(rec.json.no_retry, true);

    // Verify zero mutation of original files, no replay, no external claims.
    assert.equal(shaFile(invFile), invShaBefore);
    assert.equal(shaFile(eventsFile), eventsShaBefore);
    assert.equal(shaFile(bindingFile), bindingShaBefore);
    if (archivedUnknown) {
      assert.equal(shaFile(archiveFile), archiveShaBefore);
      assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');
    } else {
      assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');
    }
    assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);

    // Duplicate recovery write MUST be refused (wx).
    const dupRec = runNode('src/dispatch/controller-dispatch-task.js', [
      'recover-agy-build-tool-error', token, eventsShaBefore, 'CONTROLLER_CONFIRMED'
    ], env);
    assert.notEqual(dupRec.status, 0);

    // Collect Build -> review ACCEPTED -> resolve -> close batch.
    const colBuild = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.equal(colBuild.status, 0, colBuild.stdout + colBuild.stderr);
    const buildCol = JSON.parse(fs.readFileSync(path.join(root, 'collections', token + '.build.json'), 'utf8'));
    assert.equal(buildCol.original_build_status, 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
    assert.equal(buildCol.original_submission_state, 'UNKNOWN');
    assert.equal(buildCol.collection_policy, 'RECOVERED_INTERMEDIATE_TOOL_ERROR_REQUIRES_REVIEW');
    assert.equal(buildCol.review_required, true);
    assert.equal(buildCol.response_evidence.final_response_chars > 5100, true);
    assert.equal(buildCol.recovery_evidence.previously_archived_unknown, archivedUnknown);

    assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Recovered Build reviewed'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'Done'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['close', batchId], env).status, 0);
    if (!archivedUnknown) {
      const settled = runNode('src/dispatch/controller-dispatch-task.js', ['settle-task-slot', token], env);
      assert.notEqual(settled.status, 0);
      assert.equal(settled.json.error, 'POOL_UNKNOWN_LEASE_NO_AUTO_RELEASE');
      assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');
    }
    assert.equal(fs.readFileSync(path.join(repo, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    assert.equal(fs.readFileSync(path.join(repo, 'src', 'app.js'), 'utf8'), 'module.exports = "updated-1921";\n');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('AGY Build collection refuses if events or workspace artifacts drift after recovery sidecar creation', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-1921-tamper-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_1921_TAMPER_20261228';
  const planToken = 'PLAN_AGY_1921_TAMPER_20261228';
  const taskId = 'DOT-AGY-1921-TAMPER-001';
  const batchId = 'BATCH_AGY_1921_TAMPER_01';
  const env = {
    CONTROLLER_LOOP_ROOT: root, CONTROLLER_LOOP_WS_MAIN: repo, CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1', CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1', FAKE_AGY_SCENARIO: 'happy'
  };
  try {
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1, capacity: 1,
        resources: [{
          worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
          workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7',
          executor: 'agy-cli', status: 'REGISTERED'
        }]
      });
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }
    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
      schema_version: 1, executor: 'agy-cli', task_token: token, task_id: taskId,
      batch_id: batchId, batch_title: 'Tamper Guard Test', create_batch_if_missing: true,
      purpose: 'Verify collection rejects post-recovery stream or artifact drift',
      mode: 'Plan', mutation: 'READ_ONLY', allowed_write_files: [], plan_token: planToken,
      build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] },
      plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
      build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/app.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
    }, null, 2));
    fs.writeFileSync(path.join(root, 'dispatch-prompts', token + '.md'),
      'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3));
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Tamper Guard Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId, 'Verify collection rejects post-recovery stream or artifact drift'], env).status, 0);
    const prepareResult = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env);
    assert.equal(prepareResult.status, 0, prepareResult.stdout + prepareResult.stderr);
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7', executor: 'agy-cli',
        task_id: taskId, task_token: token, owner: 'test-tamper'
      }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }
    const bindRes = cp.spawnSync(process.execPath, [
      '-e',
      'const d = require("./src/dispatch/controller-dispatch-task.js"); const { m, e } = d.load(process.argv[1]); d.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });',
      token
    ], { cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env } });
    assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);
    assert.equal(runNode('src/driver/agy-primary-task-runner.js', ['send', token], { ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-slot-1' }).status, 0);
    assert.equal(runNode('src/collect/controller-loop.js', ['collect-plan', token], env).status, 0);
    assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Plan approved'], env).status, 0);
    const reviewSha = shaFile(path.join(root, 'reviews', token + '.json'));
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', token, reviewSha], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env).status, 0);
    assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], {
      ...env, FAKE_AGY_SCENARIO: 'build-read-err-recovered'
    }).status, 0);
    const eventsFile = path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl');
    const eventsSha = shaFile(eventsFile);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', [
      'recover-agy-build-tool-error', token, eventsSha, 'CONTROLLER_CONFIRMED'
    ], env).status, 0);
    const artifact = path.join(repo, 'src', 'app.js');
    const originalArtifact = fs.readFileSync(artifact);
    fs.writeFileSync(artifact, 'unexpected-same-path-drift\n');
    assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', token], env).status, 0);
    fs.writeFileSync(artifact, originalArtifact);
    fs.writeFileSync(path.join(repo, 'outside.txt'), 'unexpected-post-recovery-drift\n');
    const colOut = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.notEqual(colOut.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'collections', token + '.build.json')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('AGY Build intermediate tool-error recovery rejects delta conflicts, permission denials, edit errors, empty diffs, and post-recovery tampering', () => {
  for (const [idx, scenario] of [
    'build-read-err-delta-conflict',
    'build-read-err-edit',
    'agent-permission-denied',
    'build-read-err-no-changes',
    'agent-truncated'
  ].entries()) {
    const base = fs.mkdtempSync(path.join(realTmpDir(), `agy-1921-neg-${idx}-`));
    const root = path.join(base, 'data-root');
    fs.mkdirSync(root, { recursive: true });
    const repo = makeSyntheticRepo(base, 'ws-main');
    const stub = makeFakeAgyStub(base);
    const token = `DOT_AGY_1921_NEG_${idx}_20261228`;
    const planToken = `PLAN_AGY_1921_NEG_${idx}_20261228`;
    const taskId = `DOT-AGY-1921-NEG-${idx}`;
    const batchId = `BATCH_AGY_1921_NEG_${idx}`;
    const env = {
      CONTROLLER_LOOP_ROOT: root, CONTROLLER_LOOP_WS_MAIN: repo, CONTROLLER_LOOP_TOOL_AGY: stub,
      CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1', CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
      CONTROLLER_LOOP_WAKE_OFFLINE: '1', FAKE_AGY_SCENARIO: 'happy'
    };
    try {
      const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
      process.env.CONTROLLER_LOOP_WS_MAIN = repo;
      process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
      try {
        poolStore.writeConfig(root, {
          schema_version: 1, capacity: 1,
          resources: [{
            worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
            workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7',
            executor: 'agy-cli', status: 'REGISTERED'
          }]
        });
      } finally {
        if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
        if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
      }
      fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
      fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
        schema_version: 1, executor: 'agy-cli', task_token: token, task_id: taskId,
        batch_id: batchId, batch_title: `Synthetic 1921 Neg ${idx}`, create_batch_if_missing: true,
        purpose: 'Verify negative intermediate tool-error recovery evidence', mode: 'Plan', mutation: 'READ_ONLY',
        allowed_write_files: [], plan_token: planToken,
        build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] },
        plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
        build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
        deliverables: ['src/app.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
      }, null, 2));
      fs.writeFileSync(path.join(root, 'dispatch-prompts', token + '.md'),
        'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3));
      assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, `Synthetic 1921 Neg ${idx}`], env).status, 0);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId, 'Verify negative intermediate tool-error recovery evidence'], env).status, 0);
      const prepareResult = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env);
      assert.equal(prepareResult.status, 0, prepareResult.stdout + prepareResult.stderr);
      process.env.CONTROLLER_LOOP_WS_MAIN = repo;
      process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
      try {
        assert.equal(poolStore.acquireSlotLease(root, {
          worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
          workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7', executor: 'agy-cli',
          task_id: taskId, task_token: token, owner: 'test-1921-neg'
        }).ok, true);
      } finally {
        if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
        if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
      }
      const bindRes = cp.spawnSync(process.execPath, [
        '-e',
        'const d = require("./src/dispatch/controller-dispatch-task.js"); const { m, e } = d.load(process.argv[1]); d.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });',
        token
      ], { cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env } });
      assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);
      assert.equal(runNode('src/driver/agy-primary-task-runner.js', ['send', token], { ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-slot-1' }).status, 0);
      assert.equal(runNode('src/collect/controller-loop.js', ['collect-plan', token], env).status, 0);
      assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Plan approved'], env).status, 0);
      const reviewSha = shaFile(path.join(root, 'reviews', token + '.json'));
      assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', token, reviewSha], env).status, 0);
      assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env).status, 0);

      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], {
        ...env, FAKE_AGY_SCENARIO: scenario
      }).status, 0);
      const eventsSha = shaFile(path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl'));
      const rec = runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-tool-error', token, eventsSha, 'CONTROLLER_CONFIRMED'
      ], env);
      assert.notEqual(rec.status, 0, scenario);
      assert.equal(fs.existsSync(path.join(root, 'state', 'agy-build-recoveries', token + '.json')), false, scenario);
      assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', token], env).status, 0, scenario);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

function setupAgyBuildUncertainFixture({ base, root, repo, stub, token, planToken, taskId, batchId, scenario, archivedUnknown = false }) {
  const env = {
    CONTROLLER_LOOP_ROOT: root, CONTROLLER_LOOP_WS_MAIN: repo, CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_VERIFY_TARGET: '1', CONTROLLER_LOOP_WAKE_POST_COMMENT: '1',
    CONTROLLER_LOOP_WAKE_OFFLINE: '1', FAKE_AGY_SCENARIO: 'happy'
  };
  const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
  process.env.CONTROLLER_LOOP_WS_MAIN = repo;
  process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
  try {
    poolStore.writeConfig(root, {
      schema_version: 1, capacity: 1,
      resources: [{
        worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
        workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7',
        executor: 'agy-cli', status: 'REGISTERED'
      }]
    });
  } finally {
    if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
    if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
  }
  fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dispatch-plans', token + '.json'), JSON.stringify({
    schema_version: 1, executor: 'agy-cli', task_token: token, task_id: taskId,
    batch_id: batchId, batch_title: 'Synthetic AGY Edit Recovery Test', create_batch_if_missing: true,
    purpose: 'Verify Build recovery from intermediate edit_file error with controller digest',
    mode: 'Plan', mutation: 'READ_ONLY', allowed_write_files: [], plan_token: planToken,
    build_scope_policy: { kind: 'DERIVED_PLAN_V1', modules: ['src'], forbidden_paths: [] },
    plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
    build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
    deliverables: ['src/app.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
  }, null, 2));
  fs.writeFileSync(path.join(root, 'dispatch-prompts', token + '.md'),
    'Inspect src/app.js in read-only plan mode and propose a 1-file modification to update the greeting while preserving dirty.txt. '.repeat(3));
  assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Synthetic AGY Edit Recovery Test'], env).status, 0);
  assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, token, taskId,
    'Verify Build recovery from intermediate edit_file error with controller digest'], env).status, 0);
  assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['prepare', token], env).status, 0);
  assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['preflight', token], env).status, 0);

  process.env.CONTROLLER_LOOP_WS_MAIN = repo;
  process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
  try {
    assert.equal(poolStore.acquireSlotLease(root, {
      worker_id: 'agy-slot-1', project_id: 'Multiagent_Loop', workspace_id: 'main',
      workspace_path: repo, controller_id: '01a2785c-625d-79a1-b728-68899efd09e7', executor: 'agy-cli',
      task_id: taskId, task_token: token, owner: 'test-edit-rec'
    }).ok, true);
  } finally {
    if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
    if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
  }
  const bindRes = cp.spawnSync(process.execPath, [
    '-e',
    'const d = require("./src/dispatch/controller-dispatch-task.js"); const { m, e } = d.load(process.argv[1]); d.prepareAgyPlanBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT });',
    token
  ], { cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env } });
  assert.equal(bindRes.status, 0, bindRes.stdout + bindRes.stderr);

  const envSha = shaFile(path.join(root, 'envelopes', token + '.json'));
  fs.mkdirSync(path.join(root, 'state', 'dispatch-auto'), { recursive: true });
  fs.mkdirSync(path.join(root, 'state', 'dispatch-auto-runtime'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'dispatch-auto', token + '.json'), JSON.stringify({
    schema_version: 1, task_token: token, task_id: taskId, executor: 'agy-cli',
    envelope_sha256: envSha, requested_mode: 'Plan', status: 'SEND_INTENT_NO_AUTO_RETRY',
    created_at: new Date().toISOString()
  }, null, 2));
  fs.writeFileSync(path.join(root, 'state', 'dispatch-auto-runtime', token + '.json'), JSON.stringify({
    schema_version: 1, task_token: token, task_id: taskId, status: 'STARTING',
    envelope_sha256: envSha, no_retry: true, runner_exit_code: 0,
    runner_exited_at: new Date().toISOString(), started_at: new Date().toISOString()
  }, null, 2));

  assert.equal(runNode('src/driver/agy-primary-task-runner.js', ['send', token], {
    ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-slot-1'
  }).status, 0);
  assert.equal(runNode('src/collect/controller-loop.js', ['collect-plan', token], env).status, 0);
  assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Plan approved'], env).status, 0);
  const reviewSha = shaFile(path.join(root, 'reviews', token + '.json'));
  assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['freeze-build-scope', token, reviewSha], env).status, 0);
  assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['arm-build', token], env).status, 0);
  assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], {
    ...env, FAKE_AGY_SCENARIO: scenario
  }).status, 0);

  let archiveFile = null;
  if (archivedUnknown) {
    const archScript = [
      'const d = require("./src/dispatch/controller-dispatch-task.js");',
      'const { m, e } = d.load(process.argv[1]);',
      'const probe = () => ({ matching_task_process_count: 0, shared_ui_lease_available: true, sampled_at: new Date().toISOString() });',
      'd.forceArchiveStoppedUnknownBinding(m, e, { root: process.env.CONTROLLER_LOOP_ROOT, workspaceId: "main", confirmation: "USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY", occupancyProbe: probe });'
    ].join(' ');
    const archRun = cp.spawnSync(process.execPath, ['-e', archScript, token], {
      cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env }
    });
    assert.equal(archRun.status, 0, archRun.stdout + archRun.stderr);
    archiveFile = path.join(root, 'state', 'cursor-wake-binding-archives', token + '.json');
  }
  return { env, archiveFile };
}

for (const cfg of [
  { label: 'armed-explicit', scenario: 'build-edit-err-recovered', archivedUnknown: false, expectedTarget: 'src/app.js' },
  { label: 'archived-null-target', scenario: 'build-edit-err-null-target', archivedUnknown: true, expectedTarget: null }
]) {
  test(`AGY Build intermediate edit_file error recovers with controller-approved artifact digest (${cfg.label})`, () => {
    const base = fs.mkdtempSync(path.join(realTmpDir(), `agy-edit-rec-${cfg.label}-`));
    const root = path.join(base, 'data-root');
    fs.mkdirSync(root, { recursive: true });
    const repo = makeSyntheticRepo(base, 'ws-main');
    const stub = makeFakeAgyStub(base);
    const token = cfg.archivedUnknown ? 'DOT_AGY_EDIT_REC_ARCH_20261228' : 'DOT_AGY_EDIT_REC_ARM_20261228';
    const planToken = cfg.archivedUnknown ? 'PLAN_AGY_EDIT_REC_ARCH_20261228' : 'PLAN_AGY_EDIT_REC_ARM_20261228';
    const taskId = cfg.archivedUnknown ? 'DOT-AGY-EDIT-REC-ARCH-001' : 'DOT-AGY-EDIT-REC-ARM-001';
    const batchId = cfg.archivedUnknown ? 'BATCH_AGY_EDIT_ARCH_01' : 'BATCH_AGY_EDIT_ARM_01';

    try {
      const { env, archiveFile } = setupAgyBuildUncertainFixture({
        base, root, repo, stub, token, planToken, taskId, batchId,
        scenario: cfg.scenario, archivedUnknown: cfg.archivedUnknown
      });
      const invFile = path.join(root, 'state', 'agy-build-invocations', token + '.json');
      const eventsFile = path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl');
      const bindingFile = bindingStore.taskBindingPath(root, token);
      const invShaBefore = shaFile(invFile);
      const eventsShaBefore = shaFile(eventsFile);
      const bindingShaBefore = shaFile(bindingFile);
      const archiveShaBefore = archiveFile ? shaFile(archiveFile) : null;

      // Read-only recovery MUST still reject edit_file error; early collect and replay MUST fail.
      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-tool-error', token, eventsShaBefore, 'CONTROLLER_CONFIRMED'
      ], env).status, 0);
      assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', token], env).status, 0);
      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', ['invoke-build', token], env).status, 0);

      // Compute externally supplied controller-approved artifact fingerprints SHA-256.
      const appFile = path.join(repo, 'src', 'app.js');
      const artifactsSha = agyContract.artifactFingerprintsSha256([
        { path: 'src/app.js', sha256: shaFile(appFile) }
      ]);
      assert.match(artifactsSha, /^[A-F0-9]{64}$/);

      // Missing or wrong ARTIFACTS_SHA MUST be rejected with no sidecar written.
      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-edit-tool-error', token, eventsShaBefore, 'CONTROLLER_CONFIRMED'
      ], env).status, 0);
      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-edit-tool-error', token, eventsShaBefore, '0'.repeat(64), 'CONTROLLER_CONFIRMED'
      ], env).status, 0);
      const sidecarFile = path.join(root, 'state', 'agy-build-edit-recoveries', token + '.json');
      assert.equal(fs.existsSync(sidecarFile), false);

      // Execute explicit edit recovery CLI with controller-approved fingerprints SHA.
      const rec = runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-edit-tool-error', token, eventsShaBefore, artifactsSha, 'CONTROLLER_CONFIRMED'
      ], env);
      assert.equal(rec.status, 0, rec.stdout + rec.stderr);
      assert.equal(rec.json.stage, 'AGY_BUILD_EDIT_TOOL_ERROR_RECOVERY_RECORDED_NO_RETRY');
      assert.equal(rec.json.recovery_kind, agyContract.EDIT_RECOVERY_KIND);
      assert.equal(rec.json.recovery_status, agyContract.EDIT_RECOVERY_STATUS);
      assert.equal(rec.json.original_build_status, 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
      assert.equal(rec.json.original_submission_state, 'UNKNOWN');
      assert.equal(rec.json.approved_artifact_fingerprints_sha256, artifactsSha);
      assert.equal(rec.json.recovered_tool_errors[0].target_path_rel, cfg.expectedTarget);
      assert.equal(rec.json.review_required, true);
      assert.equal(rec.json.no_retry, true);

      // Original records & UNKNOWN pool lease remain byte-identical; duplicate recovery refused.
      assert.equal(shaFile(invFile), invShaBefore);
      assert.equal(shaFile(eventsFile), eventsShaBefore);
      assert.equal(shaFile(bindingFile), bindingShaBefore);
      if (archiveFile) assert.equal(shaFile(archiveFile), archiveShaBefore);
      assert.equal(poolStore.readLease(root, 'agy-slot-1').state, 'UNKNOWN');
      assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-edit-tool-error', token, eventsShaBefore, artifactsSha, 'CONTROLLER_CONFIRMED'
      ], env).status, 0);

      // Offline collection binds to edit sidecar + live hashes, preserves UNKNOWN/no-retry, and requires review.
      const col = runNode('src/collect/controller-loop.js', ['collect', token], env);
      assert.equal(col.status, 0, col.stdout + col.stderr);
      const buildColFile = path.join(root, 'collections', token + '.build.json');
      const buildCol = JSON.parse(fs.readFileSync(buildColFile, 'utf8'));
      assert.equal(buildCol.original_build_status, 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
      assert.equal(buildCol.original_submission_state, 'UNKNOWN');
      assert.equal(buildCol.collection_policy, 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR_REQUIRES_REVIEW');
      assert.equal(buildCol.review_required, true);
      assert.equal(buildCol.recovery_evidence.kind, agyContract.EDIT_RECOVERY_KIND);
      assert.equal(buildCol.recovery_evidence.status, agyContract.EDIT_RECOVERY_STATUS);
      assert.equal(buildCol.recovery_evidence.sha256, shaFile(sidecarFile));
      assert.equal(buildCol.recovery_evidence.events_sha256, eventsShaBefore);
      assert.equal(buildCol.recovery_evidence.approved_artifact_fingerprints_sha256, artifactsSha);
      assert.equal(buildCol.recovery_evidence.recovered_tool_errors[0].target_path_rel, cfg.expectedTarget);
      assert.equal(fs.existsSync(path.join(root, 'reviews', token + '.build.json')), false);

      assert.equal(runNode('src/collect/controller-loop.js', ['review', token, 'ACCEPTED', 'Edit recovery reviewed'], env).status, 0);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'Done'], env).status, 0);
      assert.equal(runNode('src/batch/batch-supervisor.js', ['close', batchId], env).status, 0);
      assert.equal(fs.readFileSync(path.join(repo, 'dirty.txt'), 'utf8'), 'preexisting-user-edit\n');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

test('AGY Build edit recovery and collector reject changed artifacts, active writers, invalid streams, and sidecar conflicts without mutating originals', () => {
  const scenarios = [
    { name: 'build-edit-err-no-later-edit' },
    { name: 'build-edit-err-unknown-tool' },
    { name: 'build-edit-err-escaping-target' },
    { name: 'build-edit-err-nonzero-exit' }
  ];
  for (const [idx, s] of scenarios.entries()) {
    const base = fs.mkdtempSync(path.join(realTmpDir(), `agy-edit-neg-${idx}-`));
    const root = path.join(base, 'data-root');
    fs.mkdirSync(root, { recursive: true });
    const repo = makeSyntheticRepo(base, 'ws-main');
    const stub = makeFakeAgyStub(base);
    const token = `DOT_AGY_EDIT_NEG_${idx}_20261228`;
    const planToken = `PLAN_AGY_EDIT_NEG_${idx}_20261228`;
    const taskId = `DOT-AGY-EDIT-NEG-${idx}`;
    const batchId = `BATCH_AGY_EDIT_NEG_${idx}`;
    try {
      const { env } = setupAgyBuildUncertainFixture({
        base, root, repo, stub, token, planToken, taskId, batchId, scenario: s.name
      });
      const eventsSha = shaFile(path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl'));
      const artifactsSha = agyContract.artifactFingerprintsSha256([
        { path: 'src/app.js', sha256: shaFile(path.join(repo, 'src', 'app.js')) }
      ]);
      const rec = runNode('src/dispatch/controller-dispatch-task.js', [
        'recover-agy-build-edit-tool-error', token, eventsSha, artifactsSha, 'CONTROLLER_CONFIRMED'
      ], env);
      assert.notEqual(rec.status, 0, s.name);
      assert.equal(fs.existsSync(path.join(root, 'state', 'agy-build-edit-recoveries', token + '.json')), false, s.name);
      assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', token], env).status, 0, s.name);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }

  // Active writer, changed artifacts before/after recovery, and dual sidecar conflict.
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-edit-conflict-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeSyntheticRepo(base, 'ws-main');
  const stub = makeFakeAgyStub(base);
  const token = 'DOT_AGY_EDIT_CONFLICT_20261228';
  const planToken = 'PLAN_AGY_EDIT_CONFLICT_20261228';
  const taskId = 'DOT-AGY-EDIT-CONFLICT-001';
  const batchId = 'BATCH_AGY_EDIT_CONFLICT';
  try {
    const { env } = setupAgyBuildUncertainFixture({
      base, root, repo, stub, token, planToken, taskId, batchId, scenario: 'build-edit-err-recovered'
    });
    const invFile = path.join(root, 'state', 'agy-build-invocations', token + '.json');
    const eventsFile = path.join(root, 'state', 'agy-cli', token + '.build.events.jsonl');
    const bindingFile = bindingStore.taskBindingPath(root, token);
    const invShaBefore = shaFile(invFile);
    const eventsShaBefore = shaFile(eventsFile);
    const bindingShaBefore = shaFile(bindingFile);
    const appPath = path.join(repo, 'src', 'app.js');
    const originalApp = fs.readFileSync(appPath);
    const approvedSha = agyContract.artifactFingerprintsSha256([
      { path: 'src/app.js', sha256: shaFile(appPath) }
    ]);

    // 1. Active writer (occupancyProbe / pidAliveProbe) MUST block edit recovery without creating sidecar.
    const activeScript = [
      'const assert = require("node:assert/strict");',
      'const d = require("./src/dispatch/controller-dispatch-task.js");',
      'const { m, e } = d.load(process.argv[1]);',
      'assert.throws(() => d.recoverAgyBuildEditToolError(m, e, process.argv[2], process.argv[3], {',
      '  root: process.env.CONTROLLER_LOOP_ROOT,',
      '  occupancyProbe: () => ({ matching_task_process_count: 1, shared_ui_lease_available: true })',
      '}), /AGY_BUILD_EDIT_RECOVERY_ACTIVE_WRITER/);',
      'assert.throws(() => d.recoverAgyBuildEditToolError(m, e, process.argv[2], process.argv[3], {',
      '  root: process.env.CONTROLLER_LOOP_ROOT,',
      '  occupancyProbe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true }),',
      '  pidAliveProbe: () => true',
      '}), /AGY_BUILD_EDIT_RECOVERY_WRITER_ALIVE_OR_UNVERIFIED/);'
    ].join('\n');
    const activeRes = cp.spawnSync(process.execPath, ['-e', activeScript, token, eventsShaBefore, approvedSha], {
      cwd: CODE_ROOT, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, ...env }
    });
    assert.equal(activeRes.status, 0, activeRes.stdout + activeRes.stderr);
    const editSidecar = path.join(root, 'state', 'agy-build-edit-recoveries', token + '.json');
    assert.equal(fs.existsSync(editSidecar), false);

    // 2. Changed artifact BEFORE recovery fails against approved digest.
    fs.writeFileSync(appPath, 'module.exports = "pre-recovery-drift";\n');
    assert.notEqual(runNode('src/dispatch/controller-dispatch-task.js', [
      'recover-agy-build-edit-tool-error', token, eventsShaBefore, approvedSha, 'CONTROLLER_CONFIRMED'
    ], env).status, 0);
    assert.equal(fs.existsSync(editSidecar), false);
    fs.writeFileSync(appPath, originalApp);

    // Record valid edit sidecar now.
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', [
      'recover-agy-build-edit-tool-error', token, eventsShaBefore, approvedSha, 'CONTROLLER_CONFIRMED'
    ], env).status, 0);

    // 3. Changed artifact AFTER recovery MUST fail collection.
    fs.writeFileSync(appPath, 'module.exports = "post-recovery-drift";\n');
    assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', token], env).status, 0);
    fs.writeFileSync(appPath, originalApp);

    // 4. Conflicting read-only + edit recovery sidecars MUST fail collection fail-closed.
    const readOnlySidecar = path.join(root, 'state', 'agy-build-recoveries', token + '.json');
    fs.mkdirSync(path.dirname(readOnlySidecar), { recursive: true });
    fs.writeFileSync(readOnlySidecar, JSON.stringify({
      schema_version: 1, status: 'RECOVERED_INTERMEDIATE_TOOL_ERROR_NO_RETRY', no_retry: true
    }));
    const conflictCollect = runNode('src/collect/controller-loop.js', ['collect', token], env);
    assert.notEqual(conflictCollect.status, 0);
    assert.equal(conflictCollect.json?.code, 'AGY_BUILD_RECOVERY_SIDECAR_CONFLICT');
    assert.equal(fs.existsSync(path.join(root, 'collections', token + '.build.json')), false);

    // Original evidence remains intact throughout.
    assert.equal(shaFile(invFile), invShaBefore);
    assert.equal(shaFile(eventsFile), eventsShaBefore);
    assert.equal(shaFile(bindingFile), bindingShaBefore);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('AGY driver retains bounded 25134-char projection, safe seq32 UNKNOWN first_tool_error, redaction, >65536 bound, and MAX_EVENTS_FILE_BYTES truncation offline', async () => {
  const agyDriver = require('../../src/driver/agy-cli-driver.js');
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'agy-stream-0200-'));
  const repo = makeSyntheticRepo(base, 'ws-0200');
  const conv = '55555555-6666-4777-8888-999999999999';

  const writeScenarioStub = (fileName, scriptBody) => {
    const p = path.join(base, fileName);
    fs.writeFileSync(p, `'use strict';\n${scriptBody}\n`, 'utf8');
    return p;
  };

  try {
    // 1. 0200-shaped run: 1844 events, 28 read_file/ERROR starting at seq 32, 25134-char response with no terminal token.
    const root0200 = path.join(base, 'root-0200');
    const token0200 = 'DOT_AGY_SYNTH_0200_20261229';
    const plan0200 = 'PLAN_AGY_SYNTH_0200_20261229';
    const stub0200 = writeScenarioStub('stub-0200.js', `
const conv = ${JSON.stringify(conv)};
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: 'gemini-helium-high', thinking: 'PRIVATE_0200_INIT' } }) + '\\n');
const errIndices = new Set([30]);
while (errIndices.size < 28) errIndices.add(30 + errIndices.size * 50);
for (let i = 0; i < 1842; i++) {
  const isErr = errIndices.has(i);
  process.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: conv, step_index: i + 1, step_type: 'tool',
      tool_name: 'read_file', state: isErr ? 'ERROR' : 'COMPLETED', is_error: isErr,
      args: { path: 'SECRET_TOOL_ARG' }, thinking: 'PRIVATE_0200_STEP'
    }
  }) + '\\n');
}
const body = 'Public 0200 analysis.\\n' + 'A'.repeat(25112);
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: body } }) + '\\n');
`);
    const res0200 = await agyDriver.executeAgyRun({
      root: root0200, taskToken: token0200, phase: 'plan', workspace: repo,
      model: 'gemini-helium-high', effort: 'high',
      prompt: `TASK_TOKEN: ${token0200}\nPLAN_TOKEN: ${plan0200}`, planToken: plan0200,
      localInvocationId: agyContract.newLocalInvocationId(), agyExe: stub0200
    });
    assert.equal(res0200.exit_code, 0);
    assert.equal(res0200.events_truncated, false);
    assert.equal(res0200.reduced.response_chars, 25134);
    assert.equal(res0200.stream_anomaly.tool_error_count, 28);
    assert.equal(res0200.stream_anomaly.outcome_classification, 'TOOL_ERROR');
    assert.equal(res0200.stream_anomaly.recoverable_from_local_evidence, false);
    assert.equal(res0200.stream_anomaly.first_tool_error.seq, 32);
    assert.equal(res0200.stream_anomaly.first_tool_error.tool_name, 'read_file');
    assert.equal(res0200.stream_anomaly.first_tool_error.error_stage, 'TOOL_EXECUTION');
    assert.equal(res0200.stream_anomaly.first_tool_error.error_classification, 'UNKNOWN');
    assert.equal(res0200.stream_anomaly.first_tool_error.provider_reason_present, false);
    assert.deepEqual(res0200.stream_anomaly.tool_error_summary.repeated_tool_counts, { read_file: 28 });

    const lines0200 = fs.readFileSync(res0200.events_file, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert.equal(fs.readFileSync(res0200.events_file, 'utf8').includes('SECRET_TOOL_ARG'), false);
    assert.equal(fs.readFileSync(res0200.events_file, 'utf8').includes('PRIVATE_0200'), false);
    const proj0200 = lines0200.find((l) => l.type === 'visible_stream_projection');
    assert.ok(proj0200);
    assert.equal(proj0200.projection_chars, 25134);
    assert.equal(proj0200.visible_response_truncated, false);
    assert.equal(proj0200.redacted, false);
    assert.equal(proj0200.length_verified, true);
    assert.equal(proj0200.sha256_verified, true);
    assert.equal(proj0200.diagnostic_only, true);
    assert.equal(proj0200.terminal_verifiable, false);

    // 2. Clean 25134-char Plan with valid PLAN_TOKEN last line sets terminal_verifiable=true.
    const rootClean = path.join(base, 'root-clean');
    const tokenClean = 'DOT_AGY_SYNTH_CLEAN25K_20261229';
    const planClean = 'PLAN_AGY_SYNTH_CLEAN25K_20261229';
    const stubClean = writeScenarioStub('stub-clean.js', `
const conv = ${JSON.stringify(conv)};
const planTok = ${JSON.stringify(planClean)};
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: 'gemini-helium-high' } }) + '\\n');
const body = 'Clean Plan\\n' + 'C'.repeat(25123 - ('\\nPLAN_TOKEN: ' + planTok).length) + '\\nPLAN_TOKEN: ' + planTok;
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: body } }) + '\\n');
`);
    const resClean = await agyDriver.executeAgyRun({
      root: rootClean, taskToken: tokenClean, phase: 'plan', workspace: repo,
      model: 'gemini-helium-high', effort: 'high',
      prompt: `TASK_TOKEN: ${tokenClean}\nPLAN_TOKEN: ${planClean}`, planToken: planClean,
      localInvocationId: agyContract.newLocalInvocationId(), agyExe: stubClean
    });
    const projClean = fs.readFileSync(resClean.events_file, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
      .find((l) => l.type === 'visible_stream_projection');
    assert.ok(projClean);
    assert.equal(projClean.terminal_verifiable, true);
    assert.equal(projClean.diagnostic_only, false);
    assert.equal(projClean.length_verified, true);
    assert.equal(projClean.sha256_verified, true);

    // 3. Secret-bearing and >65536 responses fail verification honestly without secret leakage.
    const rootRedacted = path.join(base, 'root-redacted');
    const tokenRedacted = 'DOT_AGY_SYNTH_REDACT_20261229';
    const stubRedacted = writeScenarioStub('stub-redact.js', `
const conv = ${JSON.stringify(conv)};
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: 'gemini-helium-high' } }) + '\\n');
const body = 'Secret: Bearer sk-secret1234567890abcdef\\n' + 'R'.repeat(9000) + '\\nPLAN_TOKEN: ${planClean}';
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: body } }) + '\\n');
`);
    const resRedacted = await agyDriver.executeAgyRun({
      root: rootRedacted, taskToken: tokenRedacted, phase: 'plan', workspace: repo,
      model: 'gemini-helium-high', effort: 'high',
      prompt: `TASK_TOKEN: ${tokenRedacted}\nPLAN_TOKEN: ${planClean}`, planToken: planClean,
      localInvocationId: agyContract.newLocalInvocationId(), agyExe: stubRedacted
    });
    assert.equal(fs.readFileSync(resRedacted.events_file, 'utf8').includes('sk-secret1234567890abcdef'), false);
    const projRedacted = fs.readFileSync(resRedacted.events_file, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
      .find((l) => l.type === 'visible_stream_projection');
    assert.equal(projRedacted.redacted, true);
    assert.equal(projRedacted.sha256_verified, false);
    assert.equal(projRedacted.terminal_verifiable, false);
    assert.equal(projRedacted.diagnostic_only, true);

    const rootOver = path.join(base, 'root-over64k');
    const tokenOver = 'DOT_AGY_SYNTH_OVER64K_20261229';
    const stubOver = writeScenarioStub('stub-over.js', `
const conv = ${JSON.stringify(conv)};
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: 'gemini-helium-high' } }) + '\\n');
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'O'.repeat(70000) + '\\nPLAN_TOKEN: ${planClean}' } }) + '\\n');
`);
    const resOver = await agyDriver.executeAgyRun({
      root: rootOver, taskToken: tokenOver, phase: 'plan', workspace: repo,
      model: 'gemini-helium-high', effort: 'high',
      prompt: `TASK_TOKEN: ${tokenOver}\nPLAN_TOKEN: ${planClean}`, planToken: planClean,
      localInvocationId: agyContract.newLocalInvocationId(), agyExe: stubOver
    });
    const projOver = fs.readFileSync(resOver.events_file, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
      .find((l) => l.type === 'visible_stream_projection');
    assert.equal(projOver.visible_response_truncated, true);
    assert.equal(projOver.projection_chars, agyContract.MAX_VISIBLE_STREAM_CHARS);
    assert.equal(projOver.terminal_verifiable, false);
    assert.equal(projOver.diagnostic_only, true);

    // 4. MAX_EVENTS_FILE_BYTES (4 MB) truncation boundary marks events_truncated without exceeding file cap.
    const rootCap = path.join(base, 'root-cap');
    const tokenCap = 'DOT_AGY_SYNTH_CAP_20261229';
    const stubCap = writeScenarioStub('stub-cap.js', `
const conv = ${JSON.stringify(conv)};
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model: 'gemini-helium-high' } }) + '\\n');
for (let i = 0; i < 19000; i++) {
  process.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: {
      conversation_id: conv, step_index: i + 1, step_type: 'tool',
      tool_name: 'read_file', state: 'COMPLETED', path: 'src/' + 'x'.repeat(100) + '.js'
    }
  }) + '\\n');
}
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'Done\\nPLAN_TOKEN: ${planClean}' } }) + '\\n');
`);
    const resCap = await agyDriver.executeAgyRun({
      root: rootCap, taskToken: tokenCap, phase: 'plan', workspace: repo,
      model: 'gemini-helium-high', effort: 'high',
      prompt: `TASK_TOKEN: ${tokenCap}\nPLAN_TOKEN: ${planClean}`, planToken: planClean,
      localInvocationId: agyContract.newLocalInvocationId(), agyExe: stubCap
    });
    assert.equal(resCap.events_truncated, true);
    assert.ok(resCap.events_dropped_count >= 1);
    assert.ok(Number.isInteger(resCap.first_truncated_seq));
    assert.equal(resCap.stream_anomaly.events_truncated, true);
    assert.equal(resCap.stream_anomaly.outcome_classification, 'EVENTS_TRUNCATED');
    assert.ok(fs.statSync(resCap.events_file).size <= agyContract.MAX_EVENTS_FILE_BYTES);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
