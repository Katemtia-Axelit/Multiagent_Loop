'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { CODE_ROOT } = require('../../src/core/paths.js');
const bindings = require('../../src/core/cursor-wake-binding-store.js');
const poolStore = require('../../src/core/worker-pool-store.js');
const isolatedBinding = require('../../src/core/isolated-hook-binding.js');
const adapter = require('../../src/watchers/cursor-lifecycle-hook.js');

const conversation = 'a1111111-1111-4111-8111-111111111111';
const generation = 'b2222222-2222-4222-8222-222222222222';
const token = 'DOT_LIFECYCLE_HOOK_TEST_01';
const binding = { state: 'ARMED', no_retry: true, task_id: 'TASK-LIFECYCLE-TEST', task_token: token,
  plan_token: 'PLAN_LIFECYCLE_HOOK_TEST_01', phase: 'BuildComplete', expected_workspace: 'D:\\workspace\\repo',
  expected_model: 'claude-opus-5-5-xhigh-fast', conversation_id: conversation,
  task_started_utc: '2026-12-22T12:00:00.000Z', codex_thread_id: 'c3333333-3333-4333-8333-333333333333',
  codex_thread_title: 'test', plans_directory: 'D:\\workspace\\repo\\Plans' };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-lifecycle-hook-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  bindings.writeActiveBinding(root, binding);
  return root;
}
function event(hook, overrides = {}) {
  return { hook_event_name: hook, conversation_id: conversation, generation_id: generation,
    timestamp: '2026-12-22T12:01:00.000Z', status: 'completed', model: binding.expected_model,
    workspace_roots: ['D:/workspace/repo'], ...overrides };
}

test('production adapter sends terminal hooks to evidence only and fences late response before consumer', t => {
  const root = fixture(t);
  let consumerCalls = 0;
  const runConsumer = () => { consumerCalls++; return { status: 0, stdout: '{"status":"WAKE_CONFIRMED"}\n' }; };
  assert.equal(adapter.route(event('sessionEnd'), { dataRoot: root, runConsumer }).status,
    'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(adapter.route(event('sessionEnd'), { dataRoot: root, runConsumer }).status,
    'TERMINAL_EVIDENCE_DUPLICATE');
  assert.equal(adapter.route(event('afterAgentResponse'), { dataRoot: root, runConsumer }).status,
    'LATE_GENERATION_FENCED_NO_SEND');
  assert.equal(consumerCalls, 0);
});

test('non-terminal response delegates exactly once to existing consumer', t => {
  const root = fixture(t);
  let consumerCalls = 0;
  const response = adapter.route(event('afterAgentResponse', { generation_id:
    'd4444444-4444-4444-8444-444444444444' }), { dataRoot: root,
    runConsumer: (observed, options) => {
      consumerCalls++;
      assert.equal(observed.hook_event_name, 'afterAgentResponse');
      assert.equal(options.dataRoot, root);
      return { status: 0, stdout: '{"status":"VALIDATED_NO_SEND"}\n' };
    } });
  assert.equal(response.status, 'WAKE_CONSUMER_HANDLED');
  assert.equal(consumerCalls, 1);
});

test('actual hook executable writes only task-scoped terminal evidence in an isolated root', t => {
  const root = fixture(t);
  const file = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const result = cp.spawnSync(process.execPath, [file], { input: JSON.stringify(event('stop')),
    encoding: 'utf8', timeout: 15000, windowsHide: true,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: root } });
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, 'TERMINAL_EVIDENCE_RECORDED');
  assert.equal(receipt.no_wake, true);
  assert.equal(fs.readdirSync(path.join(root, 'state', 'cursor-terminal-evidence')).length, 1);
  assert.equal(fs.existsSync(path.join(root, 'state', 'cursor-wake-event-claims')), false);
});

function setupIsolatedHookScenario(t) {
  const crypto = require('node:crypto');
  const sha = v => crypto.createHash('sha256').update(v).digest('hex').toUpperCase();
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-repo-')));
  const dataRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-root-')));
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-ws-')));
  const prodRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-prod-')));
  t.after(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(prodRoot, { recursive: true, force: true });
  });

  const watchersDir = path.join(repo, 'src', 'watchers');
  fs.mkdirSync(watchersDir, { recursive: true });
  const repoAdapter = path.join(watchersDir, 'cursor-lifecycle-hook.js');
  const repoConsumer = path.join(watchersDir, 'cursor-hook-wake-consumer.js');
  fs.writeFileSync(repoAdapter, fs.readFileSync(path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js')));
  fs.writeFileSync(repoConsumer, fs.readFileSync(path.join(CODE_ROOT, 'src', 'watchers', 'cursor-hook-wake-consumer.js')));
  const git = (...args) => cp.execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'released');
  const commit = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/master', commit);

  const isoTaskToken = 'DOT_INFRA_311_HOOK_TEST_20261230_01';
  const isoPlanToken = 'DOT_INFRA_311_HOOK_PLAN_20261230_01';
  const isoTaskId = 'DOT-INFRA-311-HOOK-TEST-20261230-01';
  const originThread = 'c3333333-3333-4333-8333-333333333333';
  const deputySession = 'd4444444-4444-4444-8444-444444444444';
  const origin = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'codex',
    session_id: originThread,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL'
  };
  const deputy = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: deputySession,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-helium-high'
  };

  const priorWs = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = workspace;
  try {
    fs.mkdirSync(path.dirname(poolStore.configPath(dataRoot)), { recursive: true });
    fs.writeFileSync(poolStore.configPath(dataRoot), JSON.stringify({
      schema_version: 1,
      capacity: 1,
      resources: [{
        worker_id: 'main-cursor-1',
        project_id: 'Multiagent_Loop',
        workspace_id: 'main',
        workspace_path: workspace,
        controller_id: originThread,
        executor: 'cursor',
        browser_key: 'edge-main',
        target_key: 'cursor-main',
        slot_id: 'slot-1',
        cdp_host: '127.0.0.1',
        cdp_port: 9222,
        profile_path: path.join(dataRoot, 'profile')
      }]
    }, null, 2) + '\n', 'utf8');
    const leaseDir = path.join(dataRoot, 'state', 'worker-pool', 'leases');
    fs.mkdirSync(leaseDir, { recursive: true });
    const identitySha = sha(isoTaskToken + '|main-cursor-1');
    const lease = {
      schema_version: 1,
      state: 'ACTIVE',
      lease_epoch: 1,
      worker_id: 'main-cursor-1',
      project_id: 'Multiagent_Loop',
      workspace_id: 'main',
      workspace_path: workspace,
      controller_id: originThread,
      executor: 'cursor',
      task_id: isoTaskId,
      task_token: isoTaskToken,
      identity_sha256: identitySha,
      acquired_at: '2026-12-30T00:00:00.000Z'
    };
    fs.writeFileSync(path.join(leaseDir, 'main-cursor-1.json'), JSON.stringify(lease, null, 2) + '\n', 'utf8');

    const hooksDir = path.join(workspace, '.cursor');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hooksFile = path.join(hooksDir, 'hooks.json');
    fs.writeFileSync(hooksFile, JSON.stringify(
      isolatedBinding.buildIsolatedHookConfig(repoAdapter, {
        dataRoot,
        workspace,
        taskToken: isoTaskToken,
        productionRoot: prodRoot
      }),
      null,
      2
    ) + '\n', 'utf8');

    const adapterSha = isolatedBinding.sha256File(repoAdapter);
    const consumerSha = isolatedBinding.sha256File(repoConsumer);
    const regWrite = isolatedBinding.writeIsolatedHookRegistration(dataRoot, {
      schema_version: 1,
      mode: 'ISOLATED_CALLBACK',
      state: 'REGISTERED',
      no_retry: true,
      data_root: dataRoot,
      workspace,
      task_id: isoTaskId,
      task_token: isoTaskToken,
      plan_token: isoPlanToken,
      codex_thread_id: originThread,
      controller_identity: deputy,
      origin_controller: origin,
      isolated_deputy_dispatch: {
        schema_version: 1,
        mode: 'ISOLATED_DEPUTY_DISPATCH',
        message_id: '11111111-2222-4333-8444-555555555555',
        request_id: 'DOT_ISO_REQ_20261230_0001',
        task_id: isoTaskId,
        task_token: isoTaskToken,
        plan_token: isoPlanToken,
        decision_sha256: 'A'.repeat(64),
        production_handover_committed: false
      },
      worker_id: 'main-cursor-1',
      controller_id: originThread,
      identity_sha256: identitySha,
      lease_epoch: 1,
      hook_adapter: repoAdapter,
      adapter_sha256: adapterSha,
      hooks_file: hooksFile,
      consumer: repoConsumer,
      consumer_sha256: consumerSha,
      runtime_root: repo,
      runtime_commit: commit,
      runtime_consumer_sha256: consumerSha,
      registered_at: '2026-12-30T00:00:01.000Z'
    }, { productionRoot: prodRoot });

    bindings.writeTaskBinding(dataRoot, {
      schema_version: 1,
      state: 'ARMED',
      no_retry: true,
      task_id: isoTaskId,
      task_token: isoTaskToken,
      plan_token: isoPlanToken,
      phase: 'PlanReady',
      expected_workspace: workspace,
      expected_model: 'gpt-6.2-astra-high',
      codex_thread_id: originThread,
      codex_thread_title: 'infra-codex-origin',
      controller_identity: deputy,
      origin_controller: origin,
      plans_directory: path.join(dataRoot, 'plans'),
      conversation_id: conversation,
      task_started_utc: '2026-12-30T00:00:02.000Z',
      isolated_callback_registration_sha256: regWrite.registration_sha256,
      preflight: {
        hook_config: hooksFile,
        consumer: repoConsumer,
        consumer_sha256: consumerSha,
        runtime_root: repo,
        runtime_commit: commit,
        runtime_consumer_sha256: consumerSha,
        isolated_callback_registration_file: regWrite.file,
        isolated_callback_registration_sha256: regWrite.registration_sha256
      }
    }, { skipCompatPointer: true });

    return {
      repo,
      repoAdapter,
      repoConsumer,
      dataRoot,
      workspace,
      prodRoot,
      hooksFile,
      isoTaskToken,
      regWrite,
      lease,
      isolatedArgs: {
        mode: 'ISOLATED',
        dataRoot,
        workspace,
        taskToken: isoTaskToken,
        registrationSha256: regWrite.registration_sha256
      }
    };
  } finally {
    if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
  }
}

test('isolated GUI callback route validates exact identity, reaches isolated consumer, and rejects bad/stale/production roots without fallback', t => {
  const fx = setupIsolatedHookScenario(t);
  let consumerCalls = 0;
  let capturedOpts = null;
  const runConsumer = (_ev, opts) => {
    consumerCalls++;
    capturedOpts = opts;
    return { status: 0, stdout: '{"status":"VALIDATED_NO_SEND"}\n' };
  };

  // Terminal hook writes only to isolated root and fences late response
  assert.equal(
    adapter.route(event('stop', {
      model: 'gpt-6.2-astra-high',
      timestamp: '2026-12-30T00:01:00.000Z',
      workspace_roots: [fx.workspace]
    }), {
      isolatedArgs: fx.isolatedArgs,
      installedAdapter: fx.repoAdapter,
      trustedRepo: fx.repo,
      productionRoot: fx.prodRoot,
      runConsumer
    }).status,
    'TERMINAL_EVIDENCE_RECORDED'
  );
  assert.equal(fs.readdirSync(path.join(fx.dataRoot, 'state', 'cursor-terminal-evidence')).length, 1);
  assert.equal(
    adapter.route(event('afterAgentResponse', {
      model: 'gpt-6.2-astra-high',
      workspace_roots: [fx.workspace]
    }), {
      isolatedArgs: fx.isolatedArgs,
      installedAdapter: fx.repoAdapter,
      trustedRepo: fx.repo,
      productionRoot: fx.prodRoot,
      runConsumer
    }).status,
    'LATE_GENERATION_FENCED_NO_SEND'
  );
  assert.equal(consumerCalls, 0);

  // Fresh non-fenced afterAgentResponse delegates with isolated dataRoot & consumerPath
  const okRes = adapter.route(event('afterAgentResponse', {
    generation_id: 'e5555555-5555-4555-8555-555555555555',
    model: 'gpt-6.2-astra-high',
    workspace_roots: [fx.workspace]
  }), {
    isolatedArgs: fx.isolatedArgs,
    installedAdapter: fx.repoAdapter,
    trustedRepo: fx.repo,
    productionRoot: fx.prodRoot,
    runConsumer
  });
  assert.equal(okRes.status, 'WAKE_CONSUMER_HANDLED');
  assert.equal(consumerCalls, 1);
  assert.equal(capturedOpts.dataRoot, fx.dataRoot);
  assert.equal(capturedOpts.consumerPath, fx.repoConsumer);
  assert.equal(capturedOpts.isolatedArgs.taskToken, fx.isoTaskToken);

  // Production root, wrong workspace, wrong task, wrong session, and missing args all fail closed with 0 consumer calls
  const beforeCalls = consumerCalls;
  for (const [badOpts, expectedCode] of [
    [{ isolated: true }, 'ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND'],
    [{ isolatedArgs: { ...fx.isolatedArgs, dataRoot: fx.prodRoot } }, 'ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND'],
    [{ isolatedArgs: { ...fx.isolatedArgs, dataRoot: path.join(fx.dataRoot, 'missing') } }, 'ISOLATED_HOOK_DATA_ROOT_MISSING_NO_SEND'],
    [{ isolatedArgs: { ...fx.isolatedArgs, workspace: fx.dataRoot } }, 'ISOLATED_HOOK_WORKSPACE_MISMATCH_NO_SEND'],
    [{ isolatedArgs: { ...fx.isolatedArgs, taskToken: 'DOT_OTHER_TASK_20261230_01' } }, 'ISOLATED_HOOK_REGISTRATION_MISSING_NO_SEND']
  ]) {
    const rej = adapter.route(event('afterAgentResponse', {
      generation_id: 'f6666666-6666-4666-8666-666666666666',
      model: 'gpt-6.2-astra-high',
      workspace_roots: [fx.workspace]
    }), {
      ...badOpts,
      installedAdapter: fx.repoAdapter,
      trustedRepo: fx.repo,
      productionRoot: fx.prodRoot,
      runConsumer
    });
    assert.equal(rej.no_retry, true);
    assert.equal(rej.status, expectedCode);
  }
  assert.equal(consumerCalls, beforeCalls);
});

test('isolated hook CLI subprocess fails closed on incomplete args or production root when CONTROLLER_LOOP_ROOT is unset', t => {
  const fx = setupIsolatedHookScenario(t);
  const file = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const unsetEnv = { ...process.env };
  delete unsetEnv.CONTROLLER_LOOP_ROOT;

  const partial = cp.spawnSync(process.execPath, [file, '--isolated-data-root', fx.dataRoot], {
    input: JSON.stringify(event('stop', { workspace_roots: [fx.workspace] })),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: unsetEnv
  });
  assert.notEqual(partial.status, 0);
  const partialJson = JSON.parse(partial.stdout);
  assert.equal(partialJson.status, 'ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND');
  assert.equal(partialJson.no_retry, true);

  const prodPath = path.join(os.homedir(), '.cursor', 'controller-loop');
  const prodSub = cp.spawnSync(process.execPath, [
    file,
    '--isolated-data-root', prodPath,
    '--isolated-workspace', fx.workspace,
    '--isolated-task-token', fx.isoTaskToken
  ], {
    input: JSON.stringify(event('stop', { workspace_roots: [fx.workspace] })),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: unsetEnv
  });
  assert.notEqual(prodSub.status, 0);
  const prodJson = JSON.parse(prodSub.stdout);
  assert.equal(prodJson.status, 'ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
  assert.equal(prodJson.no_retry, true);
});
