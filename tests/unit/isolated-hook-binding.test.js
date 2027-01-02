'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const { CODE_ROOT } = require('../../src/core/paths.js');
const poolStore = require('../../src/core/worker-pool-store.js');
const bindingStore = require('../../src/core/cursor-wake-binding-store.js');
const { verifyPinnedRuntime } = require('../../src/core/registered-hook-runtime.js');
const isolatedBinding = require('../../src/core/isolated-hook-binding.js');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

function makeNativeCodexProvisionScenario(t) {
  const sx = makeProvisionScenario(t);
  const adapter = path.join(os.tmpdir(), 'old-mal', 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const command = 'node "' + adapter + '"';
  const entry = { timeout: 900, command };
  const previous = Buffer.from(JSON.stringify({ hooks: {
    stop: [{ ...entry }], afterAgentResponse: [{ ...entry }], sessionEnd: [{ ...entry }]
  }, version: 1 }, null, 2) + '\n');
  fs.mkdirSync(path.dirname(sx.hooksFile), { recursive: true });
  fs.writeFileSync(sx.hooksFile, previous);
  const git = (...args) => cp.execFileSync('git', ['-C', sx.workspace, ...args], { windowsHide: true });
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  git('add', '-f', '.cursor/hooks.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'legacy');
  const manifest = { schema_version: 1, task_id: sx.taskId, task_token: sx.taskToken,
    plan_token: sx.planToken, mode: 'Plan', executor: 'cursor', workspace: sx.workspace,
    worker_id: sx.registration.worker_id, codex_thread_id: ORIGIN_SESSION,
    controller_identity: sx.origin, isolated_codex_callback: {
      schema_version: 1, previous_hooks_sha256: sha256(previous)
    } };
  const manifestPath = path.join(sx.dataRoot, 'dispatch-plans', sx.taskToken + '.json');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(manifestPath, bytes);
  sx.registration.controller_identity = sx.origin;
  delete sx.registration.isolated_deputy_dispatch;
  sx.registration.codex_native_callback = { schema_version: 1, mode: 'CODEX_NATIVE_CURSOR',
    manifest_sha256: sha256(bytes), previous_hooks_sha256: sha256(previous) };
  return { ...sx, previous, manifestPath };
}

test('native Codex provision binds the exact manifest and migrates only the pinned tracked hook', t => {
  const sx = makeNativeCodexProvisionScenario(t);
  const opts = { confirm: 'PROVISION_ISOLATED_HOOK_BINDING', dataRoot: sx.dataRoot,
    workspace: sx.workspace, registration: sx.registration, productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo };
  const result = isolatedBinding.provisionIsolatedHookBinding(opts);
  assert.equal(result.code, 'ISOLATED_HOOK_PROVISIONED');
  const tx = JSON.parse(fs.readFileSync(result.transaction_file, 'utf8'));
  assert.equal(tx.previous_hooks_mode, 'LEGACY_PINNED_LIFECYCLE');
  assert.equal(tx.previous_hooks_sha256, sha256(sx.previous));
  assert.deepEqual(Buffer.from(tx.previous_hooks_bytes_base64, 'base64'), sx.previous);
  assert.equal(result.callback_verified, false);
  assert.equal(isolatedBinding.provisionIsolatedHookBinding(opts).code, 'ISOLATED_HOOK_ALREADY_PROVISIONED');
  fs.appendFileSync(sx.manifestPath, ' ');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding(opts), /CODEX_HOOK_MANIFEST_MISMATCH_NO_SEND/);
});

test('native Codex provision rejects changed legacy bytes, dirty checkout and false identity', t => {
  const sx = makeNativeCodexProvisionScenario(t);
  const opts = { confirm: 'PROVISION_ISOLATED_HOOK_BINDING', dataRoot: sx.dataRoot,
    workspace: sx.workspace, registration: sx.registration, productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo };
  fs.appendFileSync(sx.hooksFile, ' ');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding(opts), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  fs.writeFileSync(sx.hooksFile, sx.previous);
  fs.writeFileSync(path.join(sx.workspace, 'unrelated.txt'), 'dirty');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding(opts), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  const wrong = { ...sx.registration, controller_identity: sx.deputy };
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({ ...opts, registration: wrong }),
    /ISOLATED_HOOK_REGISTRATION_INVALID_NO_SEND/);
  assert.deepEqual(fs.readFileSync(sx.hooksFile), sx.previous);
});

test('native Codex rejects even a pinned tracked hook with duplicate JSON keys', t => {
  const sx = makeNativeCodexProvisionScenario(t);
  const duplicate = Buffer.from(sx.previous.toString('utf8').replace('"version": 1',
    '"version": 1,\n  "version": 1'));
  fs.writeFileSync(sx.hooksFile, duplicate);
  const git = (...args) => cp.execFileSync('git', ['-C', sx.workspace, ...args], { windowsHide: true });
  git('add', '-f', '.cursor/hooks.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'duplicate');
  const manifest = JSON.parse(fs.readFileSync(sx.manifestPath, 'utf8'));
  manifest.isolated_codex_callback.previous_hooks_sha256 = sha256(duplicate);
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(sx.manifestPath, bytes);
  sx.registration.codex_native_callback.previous_hooks_sha256 = sha256(duplicate);
  sx.registration.codex_native_callback.manifest_sha256 = sha256(bytes);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING', dataRoot: sx.dataRoot, workspace: sx.workspace,
    registration: sx.registration, productionRoot: sx.prodRoot, trustedRepo: sx.runtime.repo
  }), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  assert.deepEqual(fs.readFileSync(sx.hooksFile), duplicate);
});

test('native Codex restore requires stopped ownership and exact installed bytes', t => {
  const sx = makeNativeCodexProvisionScenario(t);
  const result = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING', dataRoot: sx.dataRoot, workspace: sx.workspace,
    registration: sx.registration, productionRoot: sx.prodRoot, trustedRepo: sx.runtime.repo
  });
  const restore = () => isolatedBinding.restoreCodexNativeHook({
    dataRoot: sx.dataRoot, taskToken: sx.taskToken, productionRoot: sx.prodRoot,
    confirm: 'RESTORE_CODEX_NATIVE_HOOK'
  });
  assert.throws(restore, /CODEX_HOOK_RESTORE_WRITER_PRESENT_NO_SEND/);
  fs.unlinkSync(path.join(sx.dataRoot, 'state', 'worker-pool', 'leases', sx.registration.worker_id + '.json'));
  const installed = fs.readFileSync(sx.hooksFile);
  fs.appendFileSync(sx.hooksFile, ' ');
  assert.throws(restore, /CODEX_HOOK_RESTORE_CONFIG_CHANGED_NO_SEND/);
  fs.writeFileSync(sx.hooksFile, installed);
  const restored = restore();
  assert.equal(restored.code, 'CODEX_HOOK_RESTORED');
  assert.deepEqual(fs.readFileSync(sx.hooksFile), sx.previous);
  assert.equal(JSON.parse(fs.readFileSync(restored.receipt_file, 'utf8')).state, 'RESTORED');
  assert.equal(fs.existsSync(result.transaction_file), true);
});

test('native Codex Plan preparation provisions and arms the real isolated callback contract', t => {
  const sx = makeNativeCodexProvisionScenario(t);
  const dispatch = require('../../src/dispatch/controller-dispatch-task.js');
  const m = { ...JSON.parse(fs.readFileSync(sx.manifestPath, 'utf8')),
    codex_thread_title: 'Litorbit controller',
    plan_model_profile: { model: 'GPT-6.2 Sol', context: '272K', reasoning: 'High', fast: false },
    build_model_profile: { model: 'GPT-6 Luna', context: '272K', reasoning: 'High', fast: false } };
  assert.equal(dispatch.hookFor(m, 'PlanReady', sx.dataRoot, true), 'gpt-6.2-sol-high');
  assert.equal(dispatch.hookFor(m, 'BuildComplete', sx.dataRoot, true), require('../../src/core/first-hook-profile.js').PENDING);
  const e = { mode: 'Plan', executor: 'cursor', workspace: sx.workspace,
    task_id: sx.taskId, task_token: sx.taskToken, worker_id: sx.registration.worker_id,
    controller_identity: sx.origin, origin_controller: sx.origin };
  const plans = path.join(sx.dataRoot, 'plans'); fs.mkdirSync(plans);
  const adapter = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const consumer = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-hook-wake-consumer.js');
  const verifyPinnedRuntimeFn = () => ({ consumer, consumer_sha256: isolatedBinding.sha256File(consumer),
    adapter_sha256: isolatedBinding.sha256File(adapter) });
  const result = dispatch.preparePlanWakeBinding(m, e, { root: sx.dataRoot, workspace: sx.workspace,
    codeRoot: CODE_ROOT, cursorPlansDirectory: plans, productionRoot: sx.prodRoot,
    trustedRepo: CODE_ROOT, verifyPinnedRuntimeFn, observeTargetFn: () => ({ identity_observed: true }) });
  assert.match(result.isolated_callback_registration_sha256, /^[A-F0-9]{64}$/);
  const ctx = isolatedBinding.validateIsolatedHookContext({ dataRoot: sx.dataRoot,
    workspace: sx.workspace, taskToken: sx.taskToken,
    registrationSha256: result.isolated_callback_registration_sha256,
    installedAdapter: adapter, consumerPath: consumer, trustedRepo: CODE_ROOT,
    verifyPinnedRuntimeFn, productionRoot: sx.prodRoot });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.binding.controller_identity.client_kind, 'codex');
  assert.equal(ctx.lease.worker_id, sx.registration.worker_id);
});

const ORIGIN_SESSION = '01a2785c-625d-79a1-b728-68899efd09e7';
const DEPUTY_SESSION = '78fd4745-df10-4597-9ec6-b49e5490259d';
const CONV_ID = 'a1111111-1111-4111-8111-111111111111';
const GEN_ID = 'b2222222-2222-4222-8222-222222222222';
const TASK_TOKEN = 'DOT_INFRA_311_ISO_BIND_20261230_01';
const PLAN_TOKEN = 'DOT_INFRA_311_ISO_BIND_PLAN_20261230';
const TASK_ID = 'DOT-INFRA-311-ISO-BIND-20261230-01';
const REQUEST_ID = 'DOT_ISO_REQ_20261230_0001';
const MSG_ID = '11111111-2222-4333-8444-555555555555';

function makeSyntheticRuntimeRepo(t) {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-rt-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const watchersDir = path.join(repo, 'src', 'watchers');
  const coreDir = path.join(repo, 'src', 'core');
  fs.mkdirSync(watchersDir, { recursive: true });
  fs.mkdirSync(coreDir, { recursive: true });
  const adapter = path.join(watchersDir, 'cursor-lifecycle-hook.js');
  const consumer = path.join(watchersDir, 'cursor-hook-wake-consumer.js');
  fs.writeFileSync(adapter, fs.readFileSync(path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js')));
  fs.writeFileSync(consumer, fs.readFileSync(path.join(CODE_ROOT, 'src', 'watchers', 'cursor-hook-wake-consumer.js')));
  const git = (...args) => cp.execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'released');
  const commit = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/master', commit);
  return { repo, commit, adapter, consumer };
}

function makeIsolatedFixture(t) {
  const runtime = makeSyntheticRuntimeRepo(t);
  const dataRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-data-')));
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-ws-')));
  const prodRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-hook-prod-')));
  t.after(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(prodRoot, { recursive: true, force: true });
  });

  const origin = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'codex',
    session_id: ORIGIN_SESSION,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL'
  };
  const deputy = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: DEPUTY_SESSION,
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
        controller_id: ORIGIN_SESSION,
        executor: 'cursor',
        browser_key: 'edge-main',
        target_key: 'cursor-main',
        slot_id: 'slot-1',
        cdp_host: '127.0.0.1',
        cdp_port: 9222
      }]
    }, null, 2) + '\n', 'utf8');

    const leaseDir = path.join(dataRoot, 'state', 'worker-pool', 'leases');
    fs.mkdirSync(leaseDir, { recursive: true });
    const identitySha = sha256(TASK_TOKEN + '|main-cursor-1');
    const lease = {
      schema_version: 1,
      state: 'ACTIVE',
      lease_epoch: 3,
      worker_id: 'main-cursor-1',
      project_id: 'Multiagent_Loop',
      workspace_id: 'main',
      workspace_path: workspace,
      controller_id: ORIGIN_SESSION,
      executor: 'cursor',
      browser_key: 'edge-main',
      target_key: 'cursor-main',
      window_id: 'win-100',
      cdp_page_id: 'page-200',
      task_id: TASK_ID,
      task_token: TASK_TOKEN,
      identity_sha256: identitySha,
      acquired_at: '2026-12-30T00:00:00.000Z'
    };
    fs.writeFileSync(path.join(leaseDir, 'main-cursor-1.json'), JSON.stringify(lease, null, 2) + '\n', 'utf8');

    const hooksDir = path.join(workspace, '.cursor');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hooksFile = path.join(hooksDir, 'hooks.json');
    fs.writeFileSync(hooksFile, JSON.stringify(
      isolatedBinding.buildIsolatedHookConfig(runtime.adapter, {
        dataRoot,
        workspace,
        taskToken: TASK_TOKEN,
        productionRoot: prodRoot
      }),
      null,
      2
    ) + '\n', 'utf8');

    const adapterSha = isolatedBinding.sha256File(runtime.adapter);
    const consumerSha = isolatedBinding.sha256File(runtime.consumer);
    const regWrite = isolatedBinding.writeIsolatedHookRegistration(dataRoot, {
      schema_version: 1,
      mode: 'ISOLATED_CALLBACK',
      state: 'REGISTERED',
      no_retry: true,
      data_root: dataRoot,
      workspace,
      task_id: TASK_ID,
      task_token: TASK_TOKEN,
      plan_token: PLAN_TOKEN,
      codex_thread_id: ORIGIN_SESSION,
      controller_identity: deputy,
      origin_controller: origin,
      isolated_deputy_dispatch: {
        schema_version: 1,
        mode: 'ISOLATED_DEPUTY_DISPATCH',
        message_id: MSG_ID,
        request_id: REQUEST_ID,
        task_id: TASK_ID,
        task_token: TASK_TOKEN,
        plan_token: PLAN_TOKEN,
        decision_sha256: 'A'.repeat(64),
        production_handover_committed: false
      },
      worker_id: 'main-cursor-1',
      controller_id: ORIGIN_SESSION,
      identity_sha256: identitySha,
      lease_epoch: 3,
      browser_key: 'edge-main',
      target_key: 'cursor-main',
      window_id: 'win-100',
      cdp_page_id: 'page-200',
      hook_adapter: runtime.adapter,
      adapter_sha256: adapterSha,
      hooks_file: hooksFile,
      consumer: runtime.consumer,
      consumer_sha256: consumerSha,
      runtime_root: runtime.repo,
      runtime_commit: runtime.commit,
      runtime_consumer_sha256: consumerSha,
      registered_at: '2026-12-30T00:00:01.000Z'
    }, { productionRoot: prodRoot });

    const binding = {
      schema_version: 1,
      state: 'ARMED',
      no_retry: true,
      task_id: TASK_ID,
      task_token: TASK_TOKEN,
      plan_token: PLAN_TOKEN,
      phase: 'PlanReady',
      expected_workspace: workspace,
      expected_model: 'gpt-6.2-astra-high',
      codex_thread_id: ORIGIN_SESSION,
      codex_thread_title: 'infra-codex-origin',
      controller_identity: deputy,
      origin_controller: origin,
      plans_directory: path.join(dataRoot, 'plans'),
      conversation_id: CONV_ID,
      task_started_utc: '2026-12-30T00:00:02.000Z',
      isolated_callback_registration_sha256: regWrite.registration_sha256,
      preflight: {
        hook_config: hooksFile,
        consumer: runtime.consumer,
        consumer_sha256: consumerSha,
        runtime_root: runtime.repo,
        runtime_commit: runtime.commit,
        runtime_consumer_sha256: consumerSha,
        isolated_callback_registration_file: regWrite.file,
        isolated_callback_registration_sha256: regWrite.registration_sha256
      }
    };
    bindingStore.writeTaskBinding(dataRoot, binding, { skipCompatPointer: true });

    const event = {
      hook_event_name: 'afterAgentResponse',
      conversation_id: CONV_ID,
      generation_id: GEN_ID,
      timestamp: '2026-12-30T00:01:00.000Z',
      model: 'gpt-6.2-astra-high',
      workspace_roots: [workspace]
    };

    return {
      runtime,
      dataRoot,
      workspace,
      prodRoot,
      hooksFile,
      regWrite,
      binding,
      lease,
      event
    };
  } finally {
    if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
  }
}

test('parseIsolatedHookArgs and formatIsolatedHookCommand enforce complete explicit launch contract', (t) => {
  const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-args-')));
  const prodRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-args-prod-')));
  const wsWithSpaces = path.join(tmpRoot, 'ws with spaces');
  const dataWithSpaces = path.join(tmpRoot, 'data root');
  fs.mkdirSync(wsWithSpaces, { recursive: true });
  fs.mkdirSync(dataWithSpaces, { recursive: true });
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(prodRoot, { recursive: true, force: true });
  });

  assert.deepEqual(isolatedBinding.parseIsolatedHookArgs([], {}), { mode: 'PRODUCTION' });
  assert.throws(
    () => isolatedBinding.parseIsolatedHookArgs([], { [isolatedBinding.ISOLATED_ENV_FLAG]: '1' }),
    /ISOLATED_HOOK_ARGS_MISSING_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.parseIsolatedHookArgs(['--isolated-data-root', dataWithSpaces], {}),
    /ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.parseIsolatedHookArgs([
      '--isolated-data-root', dataWithSpaces,
      '--isolated-data-root', dataWithSpaces,
      '--isolated-workspace', wsWithSpaces,
      '--isolated-task-token', TASK_TOKEN
    ], {}),
    /ISOLATED_HOOK_ARGS_INVALID_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.parseIsolatedHookArgs(['--isolated-unknown', 'x'], {}),
    /ISOLATED_HOOK_ARGS_INVALID_NO_SEND/
  );

  const adapter = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const regSha = 'B'.repeat(64);
  const cmd = isolatedBinding.formatIsolatedHookCommand(adapter, {
    dataRoot: dataWithSpaces,
    workspace: wsWithSpaces,
    taskToken: TASK_TOKEN,
    registrationSha256: regSha,
    productionRoot: prodRoot
  });
  const parsedCmd = isolatedBinding.parseHookCommand(cmd, wsWithSpaces);
  assert.equal(path.resolve(parsedCmd.targetPath).toLowerCase(), path.resolve(adapter).toLowerCase());
  const parsedArgs = isolatedBinding.parseIsolatedHookArgs(parsedCmd.restArgs, {});
  assert.deepEqual(parsedArgs, {
    mode: 'ISOLATED',
    dataRoot: path.resolve(dataWithSpaces),
    workspace: path.resolve(wsWithSpaces),
    taskToken: TASK_TOKEN,
    registrationSha256: regSha
  });
});

test('assertIsolatedHookDataRoot rejects production roots, nested roots, and symlinks', (t) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-root-chk-')));
  const prod = path.join(base, 'prod');
  const iso = path.join(base, 'iso');
  fs.mkdirSync(prod, { recursive: true });
  fs.mkdirSync(iso, { recursive: true });
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  assert.equal(isolatedBinding.assertIsolatedHookDataRoot(iso, { productionRoot: prod }), iso);
  assert.throws(
    () => isolatedBinding.assertIsolatedHookDataRoot(prod, { productionRoot: prod }),
    /ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.assertIsolatedHookDataRoot(path.join(prod, 'child'), { productionRoot: prod }),
    /ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.assertIsolatedHookDataRoot('relative/path', { productionRoot: prod }),
    /ISOLATED_HOOK_DATA_ROOT_INVALID_NO_SEND/
  );
  assert.throws(
    () => isolatedBinding.assertIsolatedHookDataRoot(path.join(base, 'missing'), { productionRoot: prod }),
    /ISOLATED_HOOK_DATA_ROOT_MISSING_NO_SEND/
  );

  const aliasToProd = path.join(base, 'alias-prod');
  const aliasToIso = path.join(base, 'alias-iso');
  let created = false;
  try {
    fs.symlinkSync(prod, aliasToProd, process.platform === 'win32' ? 'junction' : 'dir');
    fs.symlinkSync(iso, aliasToIso, process.platform === 'win32' ? 'junction' : 'dir');
    created = true;
  } catch (error) {
    t.skip('host does not permit symlink/junction creation: ' + (error?.code || error?.message));
  }
  if (created) {
    assert.throws(
      () => isolatedBinding.assertIsolatedHookDataRoot(aliasToProd, { productionRoot: prod }),
      /ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/
    );
    assert.throws(
      () => isolatedBinding.assertIsolatedHookDataRoot(aliasToIso, { productionRoot: prod }),
      /ISOLATED_HOOK_DATA_ROOT_SYMLINK_FORBIDDEN_NO_SEND/
    );
  }
});

test('validateIsolatedHookContext enforces exact workspace, task, session, lease, runtime pin, and consumer identity', (t) => {
  const fx = makeIsolatedFixture(t);
  const valid = isolatedBinding.validateIsolatedHookContext({
    dataRoot: fx.dataRoot,
    workspace: fx.workspace,
    taskToken: TASK_TOKEN,
    registrationSha256: fx.regWrite.registration_sha256,
    event: fx.event,
    consumerPath: fx.runtime.consumer,
    installedAdapter: fx.runtime.adapter,
    trustedRepo: fx.runtime.repo,
    productionRoot: fx.prodRoot
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.dataRoot, fx.dataRoot);
  assert.equal(valid.lease.lease_epoch, 3);

  const checkFails = (overrides, expectedPattern) => {
    assert.throws(() => isolatedBinding.validateIsolatedHookContext({
      dataRoot: fx.dataRoot,
      workspace: fx.workspace,
      taskToken: TASK_TOKEN,
      registrationSha256: fx.regWrite.registration_sha256,
      event: fx.event,
      consumerPath: fx.runtime.consumer,
      installedAdapter: fx.runtime.adapter,
      trustedRepo: fx.runtime.repo,
      productionRoot: fx.prodRoot,
      ...overrides
    }), expectedPattern);
  };

  // Wrong registration SHA
  checkFails({ registrationSha256: 'F'.repeat(64) }, /ISOLATED_HOOK_REGISTRATION_SHA_MISMATCH_NO_SEND/);
  // Wrong workspace on event
  checkFails({ event: { ...fx.event, workspace_roots: [fx.dataRoot] } }, /ISOLATED_HOOK_WORKSPACE_MISMATCH_NO_SEND/);
  // Wrong session / conversation on event
  checkFails({ event: { ...fx.event, conversation_id: 'c9999999-9999-4999-8999-999999999999' } }, /ISOLATED_HOOK_SESSION_MISMATCH_NO_SEND/);
  // Wrong window_id on event
  checkFails({ event: { ...fx.event, window_id: 'win-999' } }, /ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND/);
  // Wrong consumer path
  checkFails({ consumerPath: fx.runtime.adapter }, /ISOLATED_HOOK_CONSUMER_MISMATCH_NO_SEND/);

  // Stale hooks.json (production entry without isolated args) rejected
  const savedHooks = fs.readFileSync(fx.hooksFile, 'utf8');
  fs.writeFileSync(fx.hooksFile, JSON.stringify({
    version: 1,
    hooks: {
      afterAgentResponse: [{ command: `node "${fx.runtime.adapter}"`, timeout: 720 }],
      stop: [{ command: `node "${fx.runtime.adapter}"`, timeout: 720 }],
      sessionEnd: [{ command: `node "${fx.runtime.adapter}"`, timeout: 720 }]
    }
  }), 'utf8');
  checkFails({}, /ISOLATED_HOOK_LAUNCH_ARGS_REQUIRED_NO_SEND/);
  fs.writeFileSync(fx.hooksFile, savedHooks, 'utf8');

  // Settled / wrong lease rejected
  const leasePath = path.join(fx.dataRoot, 'state', 'worker-pool', 'leases', 'main-cursor-1.json');
  const savedLease = fs.readFileSync(leasePath, 'utf8');
  fs.writeFileSync(leasePath, JSON.stringify({ ...fx.lease, state: 'DRAINING' }), 'utf8');
  checkFails({}, /ISOLATED_HOOK_LEASE_MISSING_OR_AMBIGUOUS_NO_SEND/);
  fs.writeFileSync(leasePath, JSON.stringify({ ...fx.lease, lease_epoch: 4 }), 'utf8');
  checkFails({}, /ISOLATED_HOOK_LEASE_MISMATCH_NO_SEND/);
  fs.writeFileSync(leasePath, savedLease, 'utf8');

  // Tampered registration rejected
  const savedReg = fs.readFileSync(fx.regWrite.file, 'utf8');
  const regObj = JSON.parse(savedReg);
  fs.writeFileSync(fx.regWrite.file, JSON.stringify({ ...regObj, lease_epoch: 99 }), 'utf8');
  checkFails({}, /ISOLATED_HOOK_REGISTRATION_TAMPERED_NO_SEND/);
  fs.writeFileSync(fx.regWrite.file, savedReg, 'utf8');

  // Dirty runtime repo rejected by verifyPinnedRuntime
  fs.writeFileSync(path.join(fx.runtime.repo, 'untracked.txt'), 'dirty');
  checkFails({}, /HOOK_RUNTIME_VERSION_MISMATCH/);
});

test('verifyWorkspaceIsolatedHookConfig requireRegistrationSha256 rejects omitted sha while keeping default compatibility', (t) => {
  const fx = makeIsolatedFixture(t);
  // Default (backward compatible): hooks.json without --isolated-registration-sha256 passes
  assert.doesNotThrow(() => isolatedBinding.verifyWorkspaceIsolatedHookConfig(
    fx.workspace,
    fx.runtime.adapter,
    {
      dataRoot: fx.dataRoot,
      workspace: fx.workspace,
      taskToken: TASK_TOKEN,
      registrationSha256: fx.regWrite.registration_sha256
    },
    { productionRoot: fx.prodRoot }
  ));

  // Strict requireRegistrationSha256: omitted --isolated-registration-sha256 fails closed
  assert.throws(() => isolatedBinding.verifyWorkspaceIsolatedHookConfig(
    fx.workspace,
    fx.runtime.adapter,
    {
      dataRoot: fx.dataRoot,
      workspace: fx.workspace,
      taskToken: TASK_TOKEN,
      registrationSha256: fx.regWrite.registration_sha256
    },
    { productionRoot: fx.prodRoot, requireRegistrationSha256: true }
  ), /ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND/);

  // With --isolated-registration-sha256 embedded in hooks.json, strict verification passes
  fs.writeFileSync(fx.hooksFile, JSON.stringify(
    isolatedBinding.buildIsolatedHookConfig(fx.runtime.adapter, {
      dataRoot: fx.dataRoot,
      workspace: fx.workspace,
      taskToken: TASK_TOKEN,
      registrationSha256: fx.regWrite.registration_sha256,
      productionRoot: fx.prodRoot
    }),
    null,
    2
  ) + '\n', 'utf8');
  assert.doesNotThrow(() => isolatedBinding.verifyWorkspaceIsolatedHookConfig(
    fx.workspace,
    fx.runtime.adapter,
    {
      dataRoot: fx.dataRoot,
      workspace: fx.workspace,
      taskToken: TASK_TOKEN,
      registrationSha256: fx.regWrite.registration_sha256
    },
    { productionRoot: fx.prodRoot, requireRegistrationSha256: true }
  ));
});

function makeProvisionScenario(t, overrides = {}) {
  const runtime = makeSyntheticRuntimeRepo(t);
  const dataRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-prov-data-')));
  const workspace = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-prov-ws-')));
  const prodRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-prov-prod-')));
  t.after(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(prodRoot, { recursive: true, force: true });
  });

  const taskToken = overrides.taskToken || 'DOT_INFRA_311_PROV_UNIT_20261230_01';
  const taskId = overrides.taskId || 'DOT-INFRA-311-PROV-UNIT-20261230-01';
  const planToken = overrides.planToken || 'DOT_INFRA_311_PROV_PLAN_20261230_01';
  const requestId = overrides.requestId || 'DOT_ISO_PROV_REQ_20261230_0001';
  const workerId = overrides.workerId || 'main-cursor-1';
  const leaseEpoch = overrides.leaseEpoch || 3;
  const identitySha = sha256(taskToken + '|' + workerId);

  const origin = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'codex',
    session_id: ORIGIN_SESSION,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL'
  };
  const deputy = {
    logical_controller_id: 'ctrl:Multiagent_Loop:main',
    client_kind: 'agy-cli',
    session_id: DEPUTY_SESSION,
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'gemini-helium-high'
  };

  const priorWs = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = workspace;
  t.after(() => {
    if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
  });

  fs.mkdirSync(path.dirname(poolStore.configPath(dataRoot)), { recursive: true });
  fs.writeFileSync(poolStore.configPath(dataRoot), JSON.stringify({
    schema_version: 1,
    capacity: 1,
    resources: [{
      worker_id: workerId,
      project_id: 'Multiagent_Loop',
      workspace_id: 'main',
      workspace_path: workspace,
      controller_id: ORIGIN_SESSION,
      executor: 'cursor',
      browser_key: 'edge-main',
      target_key: 'cursor-main',
      slot_id: 'slot-1',
      cdp_host: '127.0.0.1',
      cdp_port: 9222
    }]
  }, null, 2) + '\n', 'utf8');

  const leaseDir = path.join(dataRoot, 'state', 'worker-pool', 'leases');
  fs.mkdirSync(leaseDir, { recursive: true });
  const lease = {
    schema_version: 1,
    state: 'ACTIVE',
    lease_epoch: leaseEpoch,
    worker_id: workerId,
    project_id: 'Multiagent_Loop',
    workspace_id: 'main',
    workspace_path: workspace,
    controller_id: ORIGIN_SESSION,
    executor: 'cursor',
    browser_key: 'edge-main',
    target_key: 'cursor-main',
    window_id: 'win-100',
    cdp_page_id: 'page-200',
    task_id: taskId,
    task_token: taskToken,
    identity_sha256: identitySha,
    acquired_at: '2026-12-30T00:00:00.000Z'
  };
  fs.writeFileSync(path.join(leaseDir, workerId + '.json'), JSON.stringify(lease, null, 2) + '\n', 'utf8');

  const hooksFile = path.join(workspace, '.cursor', 'hooks.json');
  const adapterSha = isolatedBinding.sha256File(runtime.adapter);
  const consumerSha = isolatedBinding.sha256File(runtime.consumer);
  const registration = {
    schema_version: 1,
    mode: 'ISOLATED_CALLBACK',
    state: 'REGISTERED',
    no_retry: true,
    data_root: dataRoot,
    workspace,
    task_id: taskId,
    task_token: taskToken,
    plan_token: planToken,
    codex_thread_id: ORIGIN_SESSION,
    controller_identity: deputy,
    origin_controller: origin,
    isolated_deputy_dispatch: {
      schema_version: 1,
      mode: 'ISOLATED_DEPUTY_DISPATCH',
      message_id: MSG_ID,
      request_id: requestId,
      task_id: taskId,
      task_token: taskToken,
      plan_token: planToken,
      decision_sha256: 'A'.repeat(64),
      production_handover_committed: false
    },
    worker_id: workerId,
    controller_id: ORIGIN_SESSION,
    identity_sha256: identitySha,
    lease_epoch: leaseEpoch,
    browser_key: 'edge-main',
    target_key: 'cursor-main',
    window_id: 'win-100',
    cdp_page_id: 'page-200',
    hook_adapter: runtime.adapter,
    adapter_sha256: adapterSha,
    hooks_file: hooksFile,
    consumer: runtime.consumer,
    consumer_sha256: consumerSha,
    runtime_root: runtime.repo,
    runtime_commit: runtime.commit,
    runtime_consumer_sha256: consumerSha,
    registered_at: '2026-12-30T00:00:01.000Z'
  };

  return {
    runtime,
    dataRoot,
    workspace,
    prodRoot,
    hooksFile,
    lease,
    registration,
    origin,
    deputy,
    taskToken,
    taskId,
    planToken,
    identitySha
  };
}

test('provisionIsolatedHookBinding provisions idempotently with transaction evidence and supports validateIsolatedHookContext', (t) => {
  const sx = makeProvisionScenario(t);
  const res1 = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo,
    now: () => new Date('2026-12-30T01:00:00.000Z')
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.code, 'ISOLATED_HOOK_PROVISIONED');
  assert.equal(res1.created, true);
  assert.equal(res1.idempotent, false);
  assert.equal(res1.registration_created, true);
  assert.equal(res1.hooks_created, true);
  assert.equal(res1.task_binding_state, 'PENDING_ARMED_BINDING');
  assert.equal(res1.callback_verified, false);
  assert.equal(res1.real_cursor_receipt_claimed, false);
  assert.equal(fs.existsSync(res1.registration_file), true);
  assert.equal(fs.existsSync(res1.hooks_file), true);
  assert.equal(fs.existsSync(res1.transaction_file), true);

  const tx1 = JSON.parse(fs.readFileSync(res1.transaction_file, 'utf8'));
  assert.equal(tx1.state, 'PROVISIONED');
  assert.equal(tx1.no_retry, true);
  assert.equal(tx1.callback_verified, false);
  assert.equal(tx1.real_cursor_receipt_claimed, false);
  assert.equal(tx1.registration_sha256, res1.registration_sha256);

  // Strict hooks verification with registrationSha256 passes
  isolatedBinding.verifyWorkspaceIsolatedHookConfig(sx.workspace, sx.runtime.adapter, {
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    taskToken: sx.taskToken,
    registrationSha256: res1.registration_sha256
  }, { productionRoot: sx.prodRoot, requireRegistrationSha256: true });

  // Second call is idempotent
  const res2 = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.code, 'ISOLATED_HOOK_ALREADY_PROVISIONED');
  assert.equal(res2.created, false);
  assert.equal(res2.idempotent, true);
  assert.equal(res2.registration_sha256, res1.registration_sha256);
  assert.equal(res2.callback_verified, false);
  assert.equal(res2.real_cursor_receipt_claimed, false);

  // Once ARMED task binding is written, full context validation & requireTaskBinding succeed
  bindingStore.writeTaskBinding(sx.dataRoot, {
    schema_version: 1,
    state: 'ARMED',
    no_retry: true,
    task_id: sx.taskId,
    task_token: sx.taskToken,
    plan_token: sx.planToken,
    phase: 'PlanReady',
    expected_workspace: sx.workspace,
    expected_model: 'gpt-6.2-astra-high',
    codex_thread_id: ORIGIN_SESSION,
    codex_thread_title: 'infra-codex-origin',
    controller_identity: sx.deputy,
    origin_controller: sx.origin,
    plans_directory: path.join(sx.dataRoot, 'plans'),
    conversation_id: CONV_ID,
    task_started_utc: '2026-12-30T00:00:02.000Z',
    isolated_callback_registration_sha256: res1.registration_sha256,
    preflight: {
      hook_config: sx.hooksFile,
      consumer: sx.runtime.consumer,
      consumer_sha256: sx.registration.consumer_sha256,
      runtime_root: sx.runtime.repo,
      runtime_commit: sx.runtime.commit,
      runtime_consumer_sha256: sx.registration.consumer_sha256,
      isolated_callback_registration_file: res1.registration_file,
      isolated_callback_registration_sha256: res1.registration_sha256
    }
  }, { skipCompatPointer: true });

  const ctx = isolatedBinding.validateIsolatedHookContext({
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    taskToken: sx.taskToken,
    registrationSha256: res1.registration_sha256,
    consumerPath: sx.runtime.consumer,
    installedAdapter: sx.runtime.adapter,
    trustedRepo: sx.runtime.repo,
    productionRoot: sx.prodRoot
  });
  assert.equal(ctx.ok, true);

  const res3 = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo,
    requireTaskBinding: true
  });
  assert.equal(res3.ok, true);
  assert.equal(res3.task_binding_state, 'ARMED_VERIFIED');
});

test('provisionIsolatedHookBinding rejects unsafe merges, conflicts, production/symlink paths, in-flight writers, and rolls back created files cleanly', (t) => {
  // 1. Missing opt-in & caller-claimed callback fields
  const sx1 = makeProvisionScenario(t);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_PROVISION_OPT_IN_REQUIRED_NO_SEND/);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    execute: false,
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_PROVISION_OPT_IN_REQUIRED_NO_SEND/);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: { ...sx1.registration, callback_verified: true },
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_CALLER_CLAIM_FORBIDDEN_NO_SEND/);
  assert.equal(fs.existsSync(sx1.hooksFile), false);

  // 2. Production root & unregistered / overlapping workspace
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.prodRoot,
    workspace: sx1.workspace,
    registration: { ...sx1.registration, data_root: sx1.prodRoot },
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/);

  const otherWs = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-prov-other-ws-')));
  t.after(() => fs.rmSync(otherWs, { recursive: true, force: true }));
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: otherWs,
    registration: { ...sx1.registration, workspace: otherWs, hooks_file: path.join(otherWs, '.cursor', 'hooks.json') },
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_WORKSPACE_NOT_REGISTERED_NO_SEND/);

  const overlappingView = {
    workspaceIdFor: () => 'main',
    workspaceIds: () => ['main', 'nested'],
    workspacePath: (id) => (id === 'main' ? sx1.workspace : path.join(sx1.workspace, 'nested')),
    describe: () => ({ id: 'main', kind: 'workspace', path: sx1.workspace }),
    validateWorkspaceBinding: () => []
  };
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo,
    registryView: overlappingView
  }), /ISOLATED_HOOK_WORKSPACE_NOT_UNIQUE_NO_SEND/);

  // 3. Existing user hooks in .cursor/hooks.json -> unsafe merge refused without modifying user file
  fs.mkdirSync(path.dirname(sx1.hooksFile), { recursive: true });
  const userHooksRaw = JSON.stringify({
    version: 1,
    hooks: {
      beforeShellExecution: [{ command: 'node "./user-guard.js"', timeout: 60 }],
      afterAgentResponse: [{ command: 'node "./user-after.js"', timeout: 60 }]
    }
  }, null, 2) + '\n';
  fs.writeFileSync(sx1.hooksFile, userHooksRaw, 'utf8');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/);
  assert.equal(fs.readFileSync(sx1.hooksFile, 'utf8'), userHooksRaw);

  // Existing mismatched isolated hook config -> refused without overwrite
  const staleHooksRaw = JSON.stringify(isolatedBinding.buildIsolatedHookConfig(sx1.runtime.adapter, {
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    taskToken: 'DOT_STALE_TASK_TOKEN_20261230_00',
    productionRoot: sx1.prodRoot
  }), null, 2) + '\n';
  fs.writeFileSync(sx1.hooksFile, staleHooksRaw, 'utf8');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  assert.equal(fs.readFileSync(sx1.hooksFile, 'utf8'), staleHooksRaw);
  fs.rmSync(sx1.hooksFile, { force: true });

  // 4. Identity mismatch, active writer lock, and dirty runtime
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: { ...sx1.registration, lease_epoch: 99 },
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_LEASE_CONFLICT_NO_SEND/);

  const poolLock = path.join(sx1.dataRoot, 'state', 'worker-pool', '.pool.lock');
  fs.writeFileSync(poolLock, '{"operation":"TEST"}\n', 'utf8');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /ISOLATED_HOOK_WRITER_BUSY_NO_SEND/);
  fs.rmSync(poolLock, { force: true });

  fs.writeFileSync(path.join(sx1.runtime.repo, 'dirty.txt'), 'unreleased', 'utf8');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx1.dataRoot,
    workspace: sx1.workspace,
    registration: sx1.registration,
    productionRoot: sx1.prodRoot,
    trustedRepo: sx1.runtime.repo
  }), /HOOK_RUNTIME_VERSION_MISMATCH/);

  // 5. Rollback on post-write verification failure (requireTaskBinding: true without ARMED binding)
  const sx2 = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_PROV_RB_20261230_02',
    taskId: 'DOT-INFRA-311-PROV-RB-20261230-02',
    planToken: 'DOT_INFRA_311_PROV_RB_PLAN_20261230_02',
    requestId: 'DOT_ISO_PROV_REQ_20261230_0002'
  });
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx2.dataRoot,
    workspace: sx2.workspace,
    registration: sx2.registration,
    productionRoot: sx2.prodRoot,
    trustedRepo: sx2.runtime.repo,
    requireTaskBinding: true
  }), /ISOLATED_HOOK_TASK_BINDING_MISMATCH_NO_SEND/);
  assert.equal(fs.existsSync(sx2.hooksFile), false);
  assert.equal(fs.existsSync(isolatedBinding.registrationPath(sx2.dataRoot, sx2.taskToken)), false);
  const rbTxFile = isolatedBinding.provisionTransactionPath(sx2.dataRoot, sx2.taskToken);
  const rbTx = JSON.parse(fs.readFileSync(rbTxFile, 'utf8'));
  assert.equal(rbTx.state, 'PROVISION_FAILED_ROLLED_BACK_NO_SEND');
  assert.equal(rbTx.no_retry, true);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx2.dataRoot,
    workspace: sx2.workspace,
    registration: sx2.registration,
    productionRoot: sx2.prodRoot,
    trustedRepo: sx2.runtime.repo,
    requireTaskBinding: false
  }), /ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND/);

  // 6. Symlinked workspace rejected
  const symBase = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-prov-sym-'));
  t.after(() => fs.rmSync(symBase, { recursive: true, force: true }));
  const wsAlias = path.join(symBase, 'ws-alias');
  let symOk = false;
  try {
    fs.symlinkSync(sx1.workspace, wsAlias, process.platform === 'win32' ? 'junction' : 'dir');
    symOk = true;
  } catch (error) {
    t.skip('host does not permit symlink/junction creation: ' + (error?.code || error?.message));
  }
  if (symOk) {
    assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
      confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
      dataRoot: sx1.dataRoot,
      workspace: wsAlias,
      registration: { ...sx1.registration, workspace: wsAlias, hooks_file: path.join(wsAlias, '.cursor', 'hooks.json') },
      productionRoot: sx1.prodRoot,
      trustedRepo: sx1.runtime.repo
    }), /ISOLATED_HOOK_WORKSPACE_INVALID_NO_SEND/);
  }
});

function makeStandardLifecycleHooksBytes({ eol = '\n', trailingNewline = true } = {}) {
  const canonical = JSON.stringify({
    version: 1,
    hooks: {
      afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }],
      stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }],
      sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }]
    }
  }, null, 2);
  const text = canonical.replace(/\n/g, eol) + (trailingNewline ? eol : '');
  return Buffer.from(text, 'utf8');
}

function installWorkspaceAdapter(sx, content = fs.readFileSync(sx.runtime.adapter)) {
  const adapterPath = path.join(sx.workspace, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  fs.mkdirSync(path.dirname(adapterPath), { recursive: true });
  fs.writeFileSync(adapterPath, content);
  return adapterPath;
}

function writeArmedBindingForScenario(sx, registrationSha256) {
  const regFile = isolatedBinding.registrationPath(sx.dataRoot, sx.taskToken);
  bindingStore.writeTaskBinding(sx.dataRoot, {
    schema_version: 1,
    state: 'ARMED',
    no_retry: true,
    task_id: sx.taskId,
    task_token: sx.taskToken,
    plan_token: sx.planToken,
    phase: 'PlanReady',
    expected_workspace: sx.workspace,
    expected_model: 'gpt-6.2-astra-high',
    codex_thread_id: ORIGIN_SESSION,
    codex_thread_title: 'infra-codex-origin',
    controller_identity: sx.deputy,
    origin_controller: sx.origin,
    plans_directory: path.join(sx.dataRoot, 'plans'),
    conversation_id: CONV_ID,
    task_started_utc: '2026-12-30T00:00:02.000Z',
    isolated_callback_registration_sha256: registrationSha256,
    preflight: {
      hook_config: sx.hooksFile,
      consumer: sx.runtime.consumer,
      consumer_sha256: sx.registration.consumer_sha256,
      runtime_root: sx.runtime.repo,
      runtime_commit: sx.runtime.commit,
      runtime_consumer_sha256: sx.registration.consumer_sha256,
      isolated_callback_registration_file: regFile,
      isolated_callback_registration_sha256: registrationSha256
    }
  }, { skipCompatPointer: true });
}

test('provisionIsolatedHookBinding migrates canonical standard hooks.json with exact byte evidence, idempotency, and revert rejection', (t) => {
  const sx = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_OK_20261230_01',
    taskId: 'DOT-INFRA-311-MIG-OK-20261230-01',
    planToken: 'DOT_INFRA_311_MIG_OK_PLAN_20261230_01',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0001'
  });
  const wsAdapter = installWorkspaceAdapter(sx);
  const origBytes = makeStandardLifecycleHooksBytes({ eol: '\r\n', trailingNewline: false });
  const origSha = sha256(origBytes);
  fs.mkdirSync(path.dirname(sx.hooksFile), { recursive: true });
  fs.writeFileSync(sx.hooksFile, origBytes);

  const res1 = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo,
    now: () => new Date('2026-12-30T02:00:00.000Z')
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.code, 'ISOLATED_HOOK_PROVISIONED');
  assert.equal(res1.created, true);
  assert.equal(res1.idempotent, false);
  assert.equal(res1.registration_created, true);
  assert.equal(res1.hooks_created, false);
  assert.equal(res1.hooks_migrated, true);
  assert.equal(res1.previous_hooks_sha256, origSha);
  assert.equal(res1.callback_verified, false);
  assert.equal(res1.real_cursor_receipt_claimed, false);

  const tx1 = JSON.parse(fs.readFileSync(res1.transaction_file, 'utf8'));
  assert.equal(tx1.state, 'PROVISIONED');
  assert.equal(tx1.no_retry, true);
  assert.equal(tx1.hooks_migration, true);
  assert.equal(tx1.hooks_migrated, true);
  assert.equal(tx1.previous_hooks_present, true);
  assert.equal(tx1.previous_hooks_mode, 'STANDARD_LIFECYCLE');
  assert.equal(tx1.previous_hooks_sha256, origSha);
  assert.equal(tx1.previous_hooks_size, origBytes.length);
  assert.equal(Buffer.from(tx1.previous_hooks_bytes_base64, 'base64').equals(origBytes), true);
  assert.equal(isolatedBinding.normPlatformPath(tx1.previous_hooks_adapter_path), isolatedBinding.normPlatformPath(wsAdapter));
  assert.equal(tx1.previous_hooks_adapter_sha256, sx.registration.adapter_sha256);

  isolatedBinding.verifyWorkspaceIsolatedHookConfig(sx.workspace, sx.runtime.adapter, {
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    taskToken: sx.taskToken,
    registrationSha256: res1.registration_sha256
  }, { productionRoot: sx.prodRoot, requireRegistrationSha256: true });

  // Idempotent re-entry succeeds without re-migrating
  const res2 = isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.code, 'ISOLATED_HOOK_ALREADY_PROVISIONED');
  assert.equal(res2.created, false);
  assert.equal(res2.idempotent, true);
  assert.equal(res2.hooks_created, false);
  assert.equal(res2.hooks_migrated, false);
  assert.equal(res2.previous_hooks_sha256, origSha);

  // Full context validation passes once ARMED binding is written
  writeArmedBindingForScenario(sx, res1.registration_sha256);
  const ctx = isolatedBinding.validateIsolatedHookContext({
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    taskToken: sx.taskToken,
    registrationSha256: res1.registration_sha256,
    consumerPath: sx.runtime.consumer,
    installedAdapter: sx.runtime.adapter,
    trustedRepo: sx.runtime.repo,
    productionRoot: sx.prodRoot
  });
  assert.equal(ctx.ok, true);

  // Reverting hooks.json back to standard config after PROVISIONED must fail closed (no silent re-migration)
  const isolatedBytes = fs.readFileSync(sx.hooksFile);
  fs.writeFileSync(sx.hooksFile, origBytes);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  }), /ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND/);
  assert.equal(fs.readFileSync(sx.hooksFile).equals(origBytes), true);

  // Tampered transaction backup bytes must fail idempotency check
  fs.writeFileSync(sx.hooksFile, isolatedBytes);
  fs.writeFileSync(
    res1.transaction_file,
    JSON.stringify({ ...tx1, previous_hooks_bytes_base64: Buffer.from('{}', 'utf8').toString('base64') }, null, 2) + '\n',
    'utf8'
  );
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  }), /ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND/);
});

test('provisionIsolatedHookBinding rejects non-standard, custom, duplicate-key, and drifted hooks.json without mutating files', (t) => {
  const sx = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_REJ_20261230_02',
    taskId: 'DOT-INFRA-311-MIG-REJ-20261230-02',
    planToken: 'DOT_INFRA_311_MIG_REJ_PLAN_20261230_02',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0002'
  });
  const wsAdapter = installWorkspaceAdapter(sx);
  fs.mkdirSync(path.dirname(sx.hooksFile), { recursive: true });
  const txFile = isolatedBinding.provisionTransactionPath(sx.dataRoot, sx.taskToken);
  const regFile = isolatedBinding.registrationPath(sx.dataRoot, sx.taskToken);

  const stdObj = () => ({
    version: 1,
    hooks: {
      afterAgentResponse: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }],
      stop: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }],
      sessionEnd: [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }]
    }
  });

  const extraEvent = stdObj();
  extraEvent.hooks.beforeShellExecution = [{ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 }];
  const extraEntryField = stdObj();
  extraEntryField.hooks.stop[0].env = { FOO: '1' };
  const extraTopKey = { ...stdObj(), extra: true };
  const wrongVersion = { ...stdObj(), version: 2 };
  const dupEntry = stdObj();
  dupEntry.hooks.stop.push({ command: 'node src/watchers/cursor-lifecycle-hook.js', timeout: 900 });
  const missingEvent = stdObj();
  delete missingEvent.hooks.sessionEnd;
  const extraArg = stdObj();
  extraArg.hooks.afterAgentResponse[0].command = 'node src/watchers/cursor-lifecycle-hook.js --foo';
  const wrongTimeout = stdObj();
  wrongTimeout.hooks.stop[0].timeout = 720;

  const cases = [
    ['extra event key', JSON.stringify(extraEvent, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/],
    ['extra entry field', JSON.stringify(extraEntryField, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/],
    ['extra top-level key', JSON.stringify(extraTopKey, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/],
    ['wrong version', JSON.stringify(wrongVersion, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/],
    ['duplicate event entry', JSON.stringify(dupEntry, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND/],
    ['missing sessionEnd', JSON.stringify(missingEvent, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/],
    ['extra command arg', JSON.stringify(extraArg, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/],
    ['non-900 timeout', JSON.stringify(wrongTimeout, null, 2) + '\n', /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/],
    ['duplicate stop key', '{"version":1,"hooks":{"afterAgentResponse":[{"command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}],"stop":[{"command":"node ./evil.js","timeout":1}],"stop":[{"command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}],"sessionEnd":[{"command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}]}}', /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/],
    ['duplicate command key', '{"version":1,"hooks":{"afterAgentResponse":[{"command":"node ./evil.js","command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}],"stop":[{"command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}],"sessionEnd":[{"command":"node src/watchers/cursor-lifecycle-hook.js","timeout":900}]}}', /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/],
    ['non-canonical compact json', JSON.stringify(stdObj()), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/]
  ];

  for (const [, rawText, pattern] of cases) {
    const rawBytes = Buffer.from(rawText, 'utf8');
    fs.writeFileSync(sx.hooksFile, rawBytes);
    assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
      confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
      dataRoot: sx.dataRoot,
      workspace: sx.workspace,
      registration: sx.registration,
      productionRoot: sx.prodRoot,
      trustedRepo: sx.runtime.repo
    }), pattern);
    assert.equal(fs.readFileSync(sx.hooksFile).equals(rawBytes), true);
    assert.equal(fs.existsSync(txFile), false);
    assert.equal(fs.existsSync(regFile), false);
  }

  // Canonical standard hooks.json with drifted workspace adapter SHA -> rejected
  const canonicalBytes = makeStandardLifecycleHooksBytes();
  fs.writeFileSync(sx.hooksFile, canonicalBytes);
  fs.writeFileSync(wsAdapter, Buffer.concat([fs.readFileSync(sx.runtime.adapter), Buffer.from('\n// drifted\n')]));
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  }), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  assert.equal(fs.readFileSync(sx.hooksFile).equals(canonicalBytes), true);
  assert.equal(fs.existsSync(txFile), false);

  // Missing workspace adapter -> rejected
  fs.rmSync(wsAdapter, { force: true });
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sx.dataRoot,
    workspace: sx.workspace,
    registration: sx.registration,
    productionRoot: sx.prodRoot,
    trustedRepo: sx.runtime.repo
  }), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  assert.equal(fs.readFileSync(sx.hooksFile).equals(canonicalBytes), true);
  assert.equal(fs.existsSync(txFile), false);
});

test('provisionIsolatedHookBinding rejects symlinked hooks.json during migration', (t) => {
  const sx = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_SYM_20261230_03',
    taskId: 'DOT-INFRA-311-MIG-SYM-20261230-03',
    planToken: 'DOT_INFRA_311_MIG_SYM_PLAN_20261230_03',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0003'
  });
  installWorkspaceAdapter(sx);
  const symTarget = path.join(sx.workspace, 'real-hooks.json');
  fs.writeFileSync(symTarget, makeStandardLifecycleHooksBytes());
  fs.mkdirSync(path.dirname(sx.hooksFile), { recursive: true });
  let symOk = false;
  try {
    fs.symlinkSync(symTarget, sx.hooksFile, 'file');
    symOk = true;
  } catch (error) {
    t.skip('host does not permit file symlink creation: ' + (error?.code || error?.message));
    return;
  }
  if (symOk) {
    assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
      confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
      dataRoot: sx.dataRoot,
      workspace: sx.workspace,
      registration: sx.registration,
      productionRoot: sx.prodRoot,
      trustedRepo: sx.runtime.repo
    }), /ISOLATED_HOOK_CONFIG_UNSAFE_NO_SEND/);
  }
});

test('provisionIsolatedHookBinding restores exact original bytes on rollback, keeps UNKNOWN on rollback hash conflict, and rejects concurrent writers', (t) => {
  // 1. Exact byte rollback when current hash still matches written isolated config
  const sxRb = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_RB_20261230_04',
    taskId: 'DOT-INFRA-311-MIG-RB-20261230-04',
    planToken: 'DOT_INFRA_311_MIG_RB_PLAN_20261230_04',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0004'
  });
  installWorkspaceAdapter(sxRb);
  const rbOrigBytes = makeStandardLifecycleHooksBytes({ eol: '\r\n', trailingNewline: false });
  const rbOrigSha = sha256(rbOrigBytes);
  fs.mkdirSync(path.dirname(sxRb.hooksFile), { recursive: true });
  fs.writeFileSync(sxRb.hooksFile, rbOrigBytes);

  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxRb.dataRoot,
    workspace: sxRb.workspace,
    registration: sxRb.registration,
    productionRoot: sxRb.prodRoot,
    trustedRepo: sxRb.runtime.repo,
    requireTaskBinding: true
  }), /ISOLATED_HOOK_TASK_BINDING_MISMATCH_NO_SEND/);
  assert.equal(fs.readFileSync(sxRb.hooksFile).equals(rbOrigBytes), true);
  assert.equal(fs.existsSync(isolatedBinding.registrationPath(sxRb.dataRoot, sxRb.taskToken)), false);
  const rbTx = JSON.parse(fs.readFileSync(isolatedBinding.provisionTransactionPath(sxRb.dataRoot, sxRb.taskToken), 'utf8'));
  assert.equal(rbTx.state, 'PROVISION_FAILED_ROLLED_BACK_NO_SEND');
  assert.equal(rbTx.no_retry, true);
  assert.equal(rbTx.hooks_migrated, true);
  assert.equal(rbTx.hooks_restored, true);
  assert.equal(rbTx.previous_hooks_sha256, rbOrigSha);
  assert.equal(Buffer.from(rbTx.previous_hooks_bytes_base64, 'base64').equals(rbOrigBytes), true);
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxRb.dataRoot,
    workspace: sxRb.workspace,
    registration: sxRb.registration,
    productionRoot: sxRb.prodRoot,
    trustedRepo: sxRb.runtime.repo,
    requireTaskBinding: false
  }), /ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND/);

  // 2. Rollback hash conflict keeps PROVISION_OUTCOME_UNKNOWN_NO_RETRY without overwriting concurrent bytes
  const sxUnk = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_UNK_20261230_05',
    taskId: 'DOT-INFRA-311-MIG-UNK-20261230-05',
    planToken: 'DOT_INFRA_311_MIG_UNK_PLAN_20261230_05',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0005'
  });
  installWorkspaceAdapter(sxUnk);
  fs.mkdirSync(path.dirname(sxUnk.hooksFile), { recursive: true });
  fs.writeFileSync(sxUnk.hooksFile, makeStandardLifecycleHooksBytes());
  const expectedRegSha = isolatedBinding.computeRegistrationSha256(sxUnk.registration);
  writeArmedBindingForScenario(sxUnk, expectedRegSha);
  const concurrentBytes = Buffer.from('{"version":1,"hooks":{"stop":[{"command":"node ./external.js","timeout":10}]}}\n', 'utf8');
  let verifyCalls = 0;
  const conflictingVerify = (...args) => {
    verifyCalls++;
    if (verifyCalls === 1) return verifyPinnedRuntime(...args);
    fs.writeFileSync(sxUnk.hooksFile, concurrentBytes);
    throw new Error('CONCURRENT_RUNTIME_ABORT');
  };
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxUnk.dataRoot,
    workspace: sxUnk.workspace,
    registration: sxUnk.registration,
    productionRoot: sxUnk.prodRoot,
    trustedRepo: sxUnk.runtime.repo,
    verifyPinnedRuntimeFn: conflictingVerify,
    requireTaskBinding: true
  }), /CONCURRENT_RUNTIME_ABORT/);
  assert.equal(verifyCalls, 2);
  assert.equal(fs.readFileSync(sxUnk.hooksFile).equals(concurrentBytes), true);
  const unkTx = JSON.parse(fs.readFileSync(isolatedBinding.provisionTransactionPath(sxUnk.dataRoot, sxUnk.taskToken), 'utf8'));
  assert.equal(unkTx.state, 'PROVISION_OUTCOME_UNKNOWN_NO_RETRY');
  assert.equal(unkTx.no_retry, true);
  assert.equal(unkTx.hooks_migrated, true);
  assert.equal(unkTx.hooks_restored, false);
  assert.equal(unkTx.rollback_error, 'HOOKS_ROLLBACK_HASH_MISMATCH');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxUnk.dataRoot,
    workspace: sxUnk.workspace,
    registration: sxUnk.registration,
    productionRoot: sxUnk.prodRoot,
    trustedRepo: sxUnk.runtime.repo
  }), /ISOLATED_HOOK_PROVISION_CONFLICT_NO_SEND/);
  assert.equal(fs.readFileSync(sxUnk.hooksFile).equals(concurrentBytes), true);

  // 3. Existing hooks.json.lock rejects migration without mutating standard config
  const sxLock = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_LCK_20261230_06',
    taskId: 'DOT-INFRA-311-MIG-LCK-20261230-06',
    planToken: 'DOT_INFRA_311_MIG_LCK_PLAN_20261230_06',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0006'
  });
  installWorkspaceAdapter(sxLock);
  const lockOrigBytes = makeStandardLifecycleHooksBytes();
  fs.mkdirSync(path.dirname(sxLock.hooksFile), { recursive: true });
  fs.writeFileSync(sxLock.hooksFile, lockOrigBytes);
  const hooksLockPath = path.join(path.dirname(sxLock.hooksFile), 'hooks.json.lock');
  fs.writeFileSync(hooksLockPath, '{"operation":"OTHER_WRITER"}\n', 'utf8');
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxLock.dataRoot,
    workspace: sxLock.workspace,
    registration: sxLock.registration,
    productionRoot: sxLock.prodRoot,
    trustedRepo: sxLock.runtime.repo
  }), /ISOLATED_HOOK_WRITER_BUSY_NO_SEND/);
  assert.equal(fs.readFileSync(sxLock.hooksFile).equals(lockOrigBytes), true);
  assert.equal(fs.existsSync(isolatedBinding.provisionTransactionPath(sxLock.dataRoot, sxLock.taskToken)), false);
  assert.equal(fs.existsSync(isolatedBinding.registrationPath(sxLock.dataRoot, sxLock.taskToken)), false);

  // 4. Concurrent rewrite between initial read and lock-acquired recheck fails closed without intent/write
  const sxRace = makeProvisionScenario(t, {
    taskToken: 'DOT_INFRA_311_MIG_RAC_20261230_07',
    taskId: 'DOT-INFRA-311-MIG-RAC-20261230-07',
    planToken: 'DOT_INFRA_311_MIG_RAC_PLAN_20261230_07',
    requestId: 'DOT_ISO_MIG_REQ_20261230_0007'
  });
  installWorkspaceAdapter(sxRace);
  fs.mkdirSync(path.dirname(sxRace.hooksFile), { recursive: true });
  fs.writeFileSync(sxRace.hooksFile, makeStandardLifecycleHooksBytes());
  const racedBytes = Buffer.from('{"version":1,"hooks":{"stop":[{"command":"node ./raced.js","timeout":5}]}}\n', 'utf8');
  let nowCalls = 0;
  assert.throws(() => isolatedBinding.provisionIsolatedHookBinding({
    confirm: 'PROVISION_ISOLATED_HOOK_BINDING',
    dataRoot: sxRace.dataRoot,
    workspace: sxRace.workspace,
    registration: sxRace.registration,
    productionRoot: sxRace.prodRoot,
    trustedRepo: sxRace.runtime.repo,
    now: () => {
      nowCalls++;
      if (nowCalls === 1) fs.writeFileSync(sxRace.hooksFile, racedBytes);
      return new Date('2026-12-30T03:00:00.000Z');
    }
  }), /ISOLATED_HOOK_CONFIG_CONFLICT_NO_SEND/);
  assert.equal(nowCalls, 1);
  assert.equal(fs.readFileSync(sxRace.hooksFile).equals(racedBytes), true);
  assert.equal(fs.existsSync(isolatedBinding.provisionTransactionPath(sxRace.dataRoot, sxRace.taskToken)), false);
  assert.equal(fs.existsSync(isolatedBinding.registrationPath(sxRace.dataRoot, sxRace.taskToken)), false);
});
