'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const { CODE_ROOT } = require('../../src/core/paths.js');
const {
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256,
  computeIsolatedDecisionSha256,
  readIsolatedDeputyDispatch
} = require('../../src/dispatcher/message-store.js');
const { main: dispatcherCliMain } = require('../../src/dispatcher/dispatcher-cli.js');
const {
  dispatchIsolatedDeputyTask
} = require('../../src/dispatch/shadow-controller-worker-adapter.js');
const {
  parseManifest,
  contract,
  preflight,
  run,
  assertControllerDispatchAuthorized,
  main: dispatchTaskCliMain
} = require('../../src/dispatch/controller-dispatch-task.js');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

const ORIGIN_SESSION = '11a2785c-625d-79a1-b728-68899efd09e7';
const DEPUTY_SESSION = '88fd4745-df10-4597-9ec6-b49e5490259d';
const CONV_UUID = '77bb1122-3344-4555-8666-777788889999';

function freshTimestamps() {
  const nowMs = Date.now();
  return {
    nowIso: new Date(nowMs).toISOString(),
    obsIso: new Date(nowMs - 2 * 60 * 1000).toISOString()
  };
}

function buildScenario(workspace, overrides = {}) {
  const { nowIso, obsIso } = freshTimestamps();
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
  const switchEvidence = {
    in_flight_checks: {
      active_send_intent: false,
      active_build_intent: false,
      active_turn: true,
      simultaneous_controllers: true
    },
    isolated_quiescence: {
      data_root: workspace,
      target_workspace: workspace,
      quiescent: true,
      lease_quiescent: true,
      observed_at: obsIso
    },
    observations: [
      {
        source: 'AGY_CLI_USAGE_JSON',
        client_kind: 'agy-cli',
        group: 'gemini',
        window: 'weekly',
        observed_at: obsIso,
        remaining_pct: 68,
        exhausted: false
      },
      {
        source: 'AGY_CLI_USAGE_JSON',
        client_kind: 'agy-cli',
        group: 'gemini',
        window: '5h',
        observed_at: obsIso,
        remaining_pct: 90,
        exhausted: false
      }
    ],
    origin_proof: {
      verified: true,
      source: 'CODEX_APP_READ_THREAD',
      logical_controller_id: origin.logical_controller_id,
      client_kind: 'codex',
      session_id: origin.session_id,
      status: 'ACTIVE',
      idle: false,
      quiescent: false,
      active_turn: true,
      observed_at: obsIso
    }
  };

  const taskToken = overrides.task_token || 'DOT_INFRA_311_ISO_INTG_20261229_01';
  const taskId = overrides.task_id || 'DOT-INFRA-311-ISO-INTG-20261229-01';
  const planToken = overrides.plan_token || 'DOT_INFRA_311_ISO_INTG_PLAN_20261229';
  const requestId = overrides.request_id || 'DOT_ISO_INTG_REQ_20261229_01';
  const batchId = overrides.batch_id || 'BATCH_INFRA_311_INTG_20261229';

  const manifest = {
    schema_version: 1,
    workspace,
    task_token: taskToken,
    task_id: taskId,
    batch_id: batchId,
    batch_title: 'Isolated AGY deputy integration verification batch',
    create_batch_if_missing: true,
    purpose: 'Verify end-to-end isolated AGY deputy dispatch through CLI, store, adapter, and controller-dispatch-task.',
    model_profile: { model: 'GPT-6.2 Astra', context: '272K', reasoning: 'High', fast: false },
    mutation: 'READ_ONLY',
    allowed_write_files: [],
    deliverables: ['Evidence-only Historical Handoff'],
    max_tool_calls: 10,
    max_debug_cycles: 1,
    codex_thread_id: origin.session_id,
    codex_thread_title: 'infra-codex-origin',
    controller_identity: deputy,
    controller_switch_evidence: switchEvidence
  };
  const body = (
    'TASK_ID: ' + taskId + '\n' +
    'End-to-end isolated AGY Gemini deputy integration prompt body for Cursor Runner. '.repeat(4)
  );
  const bodySha256 = sha256(body);
  const runnerManifestSha256 = computeRunnerManifestSha256(manifest);
  const structuredDecision = {
    schema_version: 1,
    kind: 'ISOLATED_DEPUTY_DECISION',
    mode: 'ISOLATED_DEPUTY_DISPATCH',
    task_id: taskId,
    task_token: taskToken,
    plan_token: planToken,
    request_id: requestId,
    target_workspace: workspace,
    target_batch_id: batchId,
    body_sha256: bodySha256,
    runner_manifest_sha256: runnerManifestSha256,
    origin_controller: origin,
    deputy_controller: deputy,
    origin_session_id: origin.session_id,
    deputy_session_id: deputy.session_id,
    issued_at: obsIso,
    production_handover_committed: false,
    no_auto_send: true,
    no_retry: true,
    agy_session_proof: {
      verified: true,
      source: 'AGY_CLI_STREAM_JSON',
      client_kind: 'agy-cli',
      logical_controller_id: deputy.logical_controller_id,
      session_id: deputy.session_id,
      model: deputy.model,
      local_invocation_id: 'agy_inv_88fd4745-df10-4597-9ec6-b49e5490259d',
      observed_at: obsIso
    }
  };
  const decisionSha256 = computeIsolatedDecisionSha256(structuredDecision);
  const request = {
    schema_version: 1,
    mode: 'ISOLATED_DEPUTY_DISPATCH',
    task_id: taskId,
    task_token: taskToken,
    plan_token: planToken,
    request_id: requestId,
    target_workspace: workspace,
    target_batch_id: batchId,
    body,
    body_sha256: bodySha256,
    decision_issued_at: obsIso,
    decision_sha256: decisionSha256,
    structured_decision: structuredDecision,
    runner_manifest_sha256: runnerManifestSha256,
    origin_controller: origin,
    deputy_controller: deputy
  };
  request.request_sha256 = computeIsolatedDeputyRequestSha256(request);
  return { nowIso, obsIso, origin, deputy, switchEvidence, manifest, body, request };
}

test('end-to-end isolated CLI + store + adapter + controller-dispatch-task preserves HANDOVER_COMMITTED gate', async () => {
  const isoRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-deputy-intg-')));
  const priorWs = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = isoRoot;
  try {
    const sc = buildScenario(isoRoot);
    const cliPath = path.join(CODE_ROOT, 'src', 'dispatcher', 'dispatcher-cli.js');
    const runCli = (...args) => {
      const argv = [cliPath, ...args];
      const out = cp.spawnSync(process.execPath, argv, {
        cwd: CODE_ROOT,
        encoding: 'utf8',
        env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
      });
      return { ...out, argv, json: JSON.parse(out.stdout) };
    };

    // 1. CLI ingest via JSON file (no body/hashes/decisions in argv)
    const reqFile = path.join(isoRoot, 'iso-request.json');
    fs.writeFileSync(reqFile, JSON.stringify(sc.request, null, 2), 'utf8');
    const ingestCli = runCli('isolated-deputy-request', reqFile);
    assert.equal(ingestCli.status, 0);
    assert.equal(ingestCli.json.ok, true);
    assert.equal(ingestCli.json.code, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');
    assert.equal(ingestCli.argv.includes(sc.body), false);
    assert.equal(ingestCli.argv.includes(sc.request.body_sha256), false);
    assert.equal(ingestCli.argv.includes(sc.request.decision_sha256), false);

    const readCli = runCli('isolated-deputy-read', ingestCli.json.message_id);
    assert.equal(readCli.status, 0);
    assert.equal(readCli.json.record.delivery_state, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');

    // Open isolated batch in isoRoot using batch-supervisor.js so controller-dispatch-task plan/prepare sees it
    const batchSup = path.join(CODE_ROOT, 'src', 'batch', 'batch-supervisor.js');
    assert.equal(
      cp.spawnSync(process.execPath, [batchSup, 'open', sc.manifest.batch_id, sc.manifest.batch_title], {
        cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
      }).status,
      0
    );
    assert.equal(
      cp.spawnSync(process.execPath, [batchSup, 'add', sc.manifest.batch_id, sc.manifest.task_token, sc.manifest.task_id, sc.manifest.purpose], {
        cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
      }).status,
      0
    );

    // 2. Non-isolated agy-cli controller still requires production HANDOVER_COMMITTED!
    const nonIsolatedM = parseManifest(JSON.stringify(sc.manifest), sc.manifest.task_token);
    const nonIsolatedE = contract(nonIsolatedM, sc.body, { root: isoRoot });
    assert.throws(
      () => assertControllerDispatchAuthorized(isoRoot, nonIsolatedM, nonIsolatedE, { now: () => new Date(sc.nowIso) }),
      /AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND/
    );

    // 2b. Direct assertControllerDispatchAuthorized on isolated manifest rejects tampered prompt body and active isolated lease
    const nowFn = () => new Date(sc.nowIso);
    const isoBoundM = parseManifest(JSON.stringify({
      ...sc.manifest,
      isolated_deputy_dispatch: {
        schema_version: 1,
        mode: 'ISOLATED_DEPUTY_DISPATCH',
        message_id: ingestCli.json.message_id,
        request_id: sc.request.request_id,
        task_id: sc.request.task_id,
        task_token: sc.request.task_token,
        plan_token: sc.request.plan_token,
        decision_sha256: sc.request.decision_sha256
      }
    }), sc.manifest.task_token);
    const isoTamperedEnv = contract(isoBoundM, sc.body + ' TAMPERED', { root: isoRoot });
    assert.throws(
      () => assertControllerDispatchAuthorized(isoRoot, isoBoundM, isoTamperedEnv, { now: nowFn }),
      /ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND/
    );

    const isoValidEnv = contract(isoBoundM, sc.body, { root: isoRoot });
    const activeLeaseFile = path.join(isoRoot, 'state', 'worker-pool', 'leases', 'main-cursor-1.json');
    fs.mkdirSync(path.dirname(activeLeaseFile), { recursive: true });
    fs.writeFileSync(activeLeaseFile, JSON.stringify({
      schema_version: 1,
      state: 'ACTIVE',
      lease_epoch: 1,
      worker_id: 'main-cursor-1',
      workspace_id: 'main',
      workspace_path: isoRoot,
      task_token: 'DOT_OTHER_INTG_ACTIVE_20261229_01',
      task_id: 'DOT-OTHER-INTG-ACTIVE-20261229-01'
    }), 'utf8');
    assert.throws(
      () => assertControllerDispatchAuthorized(isoRoot, isoBoundM, isoValidEnv, { now: nowFn }),
      /ISOLATED_TARGET_LEASE_NOT_QUIESCENT_NO_SEND/
    );
    fs.rmSync(activeLeaseFile, { force: true });

    // 3. Adapter orchestrates preflight -> intent -> controller-dispatch-task run (with stubbed Runner CDP send)
    const result = await dispatchIsolatedDeputyTask({
      messageId: ingestCli.json.message_id,
      dataRoot: isoRoot,
      manifest: sc.manifest,
      promptBody: sc.body,
      switchEvidence: sc.switchEvidence,
      execute: true,
      now: nowFn,
      runRunnerFn: ({ action, token, dataRoot, manifest, envelopeSha256 }) => {
        const parsedM = parseManifest(JSON.stringify(manifest), token);
        const generatedE = contract(parsedM, sc.body, { root: dataRoot });
        assert.equal(generatedE.contract_version, 3);
        assert.equal(Object.hasOwn(generatedE, 'isolated_deputy_dispatch'), false);
        assert.equal(generatedE.controller_identity.client_kind, 'agy-cli');
        assert.equal(generatedE.origin_controller.session_id, ORIGIN_SESSION);

        if (action === 'preflight') {
          return Object.assign({ ok: true }, preflight(parsedM, generatedE, {
            root: dataRoot,
            now: nowFn,
            prepareFn: (_m, _e, opts) => {
              const envFile = path.join(opts.root, 'envelopes', token + '.json');
              fs.mkdirSync(path.dirname(envFile), { recursive: true });
              fs.writeFileSync(envFile, JSON.stringify(generatedE, null, 2) + '\n', 'utf8');
              return { stage: 'VALIDATED', envelope: envFile, sha256: envelopeSha256 };
            },
            invokeFn: () => ({
              stage: 'PREFLIGHT',
              code: 'READY_FOR_FOCUS_FREE_DISPATCH',
              sha256: envelopeSha256,
              report: { no_focus_capability: true }
            })
          }));
        }

        return run(parsedM, generatedE, {
          root: dataRoot,
          now: nowFn,
          preflightFn: () => ({ stage: 'PREFLIGHT', sha256: envelopeSha256, report: {} }),
          startWorkerFn: (mm, ready) => {
            const receiptFile = path.join(dataRoot, 'dispatches', mm.task_token + '.json');
            fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
            fs.writeFileSync(receiptFile, JSON.stringify({
              schema_version: 1,
              status: 'SUBMITTED',
              task_token: mm.task_token,
              task_id: mm.task_id,
              workspace: dataRoot,
              envelope_sha256: ready.sha256,
              submission_proof: 'CURSOR_USER_TRANSCRIPT_CONFIRMED',
              conversation_id: CONV_UUID,
              no_retry: true
            }, null, 2) + '\n', 'utf8');
            return {
              ok: true,
              stage: 'PRIMARY_DISPATCH_CONFIRMED',
              task_token: mm.task_token,
              receipt_file: receiptFile
            };
          }
        });
      }
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(result.production_handover_committed, false);
    assert.equal(result.recipient_processed, false);
    assert.equal(fs.existsSync(path.join(isoRoot, 'dispatcher', 'controller-control')), false);

    // 4. Verify controller-dispatch-task.js `plan` CLI works as a real subprocess on isolated dataRoot
    const taskCli = cp.spawnSync(
      process.execPath,
      [path.join(CODE_ROOT, 'src', 'dispatch', 'controller-dispatch-task.js'), 'plan', sc.manifest.task_token],
      { cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot } }
    );
    assert.equal(taskCli.status, 0);
    const planJson = JSON.parse(taskCli.stdout);
    assert.equal(planJson.ok, true);
    assert.equal(planJson.stage, 'PLAN_ONLY_NO_MUTATIONS');
    assert.equal(planJson.controller_identity.session_id, DEPUTY_SESSION);
    assert.equal(planJson.origin_controller.session_id, ORIGIN_SESSION);

    // 5. CLI isolated-deputy-request rejects production root when CONTROLLER_LOOP_ROOT is unset
    const unsetEnv = { ...process.env };
    delete unsetEnv.CONTROLLER_LOOP_ROOT;
    const prodRejected = cp.spawnSync(process.execPath, [cliPath, 'isolated-deputy-request', reqFile], {
      cwd: CODE_ROOT, encoding: 'utf8', env: unsetEnv
    });
    assert.notEqual(prodRejected.status, 0);
    assert.equal(JSON.parse(prodRejected.stdout).code, 'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
  } finally {
    if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
});

test('concurrent isolated-deputy-intent CLI invocations allow exactly 1 intent and reject all others', async () => {
  const isoRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-deputy-race-')));
  try {
    const sc = buildScenario(isoRoot);
    const ingested = dispatcherCliMain(['isolated-deputy-request', (() => {
      const f = path.join(isoRoot, 'req.json');
      fs.writeFileSync(f, JSON.stringify(sc.request), 'utf8');
      return f;
    })()], { dataRoot: isoRoot, now: () => sc.nowIso });
    assert.equal(ingested.ok, true);

    const authFile = path.join(isoRoot, 'auth.json');
    fs.writeFileSync(authFile, JSON.stringify({
      quota_decision_code: 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED',
      origin_proof_sha256: sha256(JSON.stringify(sc.switchEvidence.origin_proof)),
      receiver_proof_sha256: sha256(JSON.stringify(sc.switchEvidence.origin_proof)),
      isolated_quiescence_verified: true,
      boundary_ok: true,
      production_handover_committed: false,
      decision_sha256: sc.request.decision_sha256,
      runner_manifest_sha256: sc.request.runner_manifest_sha256
    }), 'utf8');

    const cliPath = path.join(CODE_ROOT, 'src', 'dispatcher', 'dispatcher-cli.js');
    const execFile = require('node:util').promisify(cp.execFile);
    const results = await Promise.all(Array.from({ length: 6 }, async () => {
      try {
        const { stdout } = await execFile(
          process.execPath,
          [cliPath, 'isolated-deputy-intent', ingested.message_id, authFile],
          { cwd: CODE_ROOT, env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot } }
        );
        return JSON.parse(stdout);
      } catch (err) {
        return JSON.parse(err.stdout);
      }
    }));

    assert.equal(results.filter((r) => r.ok === true && r.code === 'ISOLATED_DEPUTY_DISPATCH_INTENT').length, 1);
    assert.equal(results.filter((r) => r.ok === false).length, 5);
    assert.equal(
      readIsolatedDeputyDispatch(ingested.message_id, { dataRoot: isoRoot }).record.delivery_state,
      'ISOLATED_DEPUTY_DISPATCH_INTENT'
    );

    // CLI isolated-deputy-unknown transitions INTENT -> terminal UNKNOWN and blocks subsequent isolated-deputy-result
    const unk = dispatcherCliMain(
      ['isolated-deputy-unknown', ingested.message_id, 'RUNNER_TIMEOUT_UNKNOWN'],
      { dataRoot: isoRoot, now: () => sc.nowIso }
    );
    assert.equal(unk.ok, false);
    assert.equal(unk.code, 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY');

    const resFile = path.join(isoRoot, 'res.json');
    fs.writeFileSync(resFile, JSON.stringify({
      status: 'SUBMITTED',
      task_token: sc.request.task_token,
      task_id: sc.request.task_id,
      workspace: isoRoot,
      envelope_sha256: 'A'.repeat(64),
      decision_sha256: sc.request.decision_sha256,
      submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
      no_retry: true
    }), 'utf8');
    const afterUnk = dispatcherCliMain(
      ['isolated-deputy-result', ingested.message_id, resFile],
      { dataRoot: isoRoot, now: () => sc.nowIso }
    );
    assert.equal(afterUnk.ok, false);
    assert.equal(afterUnk.code, 'ISOLATED_DEPUTY_OUTCOME_ALREADY_FINAL_NO_WRITE');
  } finally {
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
});

test('controller-dispatch-task isolated-deputy-dispatch CLI subprocess enforces no-send, production gate, wall-time entry, and duplicate rejection', async (t) => {
  const isoRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-deputy-entry-')));
  const priorWs = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = isoRoot;
  try {
    const sc = buildScenario(isoRoot, {
      task_token: 'DOT_INFRA_311_ISO_ENTRY_20261229_02',
      task_id: 'DOT-INFRA-311-ISO-ENTRY-20261229-02',
      plan_token: 'DOT_INFRA_311_ISO_ENTRY_PLAN_20261229',
      request_id: 'DOT_ISO_ENTRY_REQ_20261229_02',
      batch_id: 'BATCH_INFRA_311_ENTRY_20261229'
    });
    const dispatcherCli = path.join(CODE_ROOT, 'src', 'dispatcher', 'dispatcher-cli.js');
    const taskCli = path.join(CODE_ROOT, 'src', 'dispatch', 'controller-dispatch-task.js');
    const reqFile = path.join(isoRoot, 'entry-req.json');
    fs.writeFileSync(reqFile, JSON.stringify(sc.request, null, 2), 'utf8');

    // Ingest via real dispatcher-cli subprocess using wall time
    const ingestSub = cp.spawnSync(process.execPath, [dispatcherCli, 'isolated-deputy-request', reqFile], {
      cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
    });
    assert.equal(ingestSub.status, 0);
    const ingested = JSON.parse(ingestSub.stdout);
    assert.equal(ingested.ok, true);

    const runTaskSub = (args, envOverride = { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }) => {
      const res = cp.spawnSync(process.execPath, [taskCli, ...args], {
        cwd: CODE_ROOT, encoding: 'utf8', env: envOverride
      });
      return { ...res, json: JSON.parse(res.stdout) };
    };

    // 1. No opt-in via real subprocess -> fail closed, no files written
    const inputFile = path.join(isoRoot, 'entry-dispatch.json');
    const payload = {
      schema_version: 1,
      messageId: ingested.message_id,
      dataRoot: isoRoot,
      manifest: sc.manifest,
      promptBody: sc.body,
      switchEvidence: sc.switchEvidence
    };
    fs.writeFileSync(inputFile, JSON.stringify(payload, null, 2), 'utf8');
    const noOptIn = runTaskSub(['isolated-deputy-dispatch', inputFile]);
    assert.notEqual(noOptIn.status, 0);
    assert.equal(noOptIn.json.ok, false);
    assert.equal(noOptIn.json.code, 'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND');
    assert.equal(noOptIn.json.no_retry, true);
    assert.equal(fs.existsSync(path.join(isoRoot, 'dispatch-plans', sc.manifest.task_token + '.json')), false);

    // 2. Production root rejected when CONTROLLER_LOOP_ROOT is unset and dataRoot omitted
    const unsetEnv = { ...process.env };
    delete unsetEnv.CONTROLLER_LOOP_ROOT;
    const noRootFile = path.join(isoRoot, 'entry-dispatch-noroot.json');
    fs.writeFileSync(noRootFile, JSON.stringify({ ...payload, dataRoot: undefined, execute: true }, null, 2), 'utf8');
    const prodRejected = runTaskSub(['isolated-deputy-dispatch', noRootFile], unsetEnv);
    assert.notEqual(prodRejected.status, 0);
    assert.equal(prodRejected.json.ok, false);
    assert.equal(prodRejected.json.code, 'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');

    // 3. Production junction alias rejected via real subprocess if host supports link creation
    const prodRoot = path.join(os.homedir(), '.cursor', 'controller-loop');
    if (fs.existsSync(prodRoot)) {
      const aliasDir = path.join(isoRoot, 'prod-junction');
      let aliasCreated = false;
      try {
        fs.symlinkSync(prodRoot, aliasDir, process.platform === 'win32' ? 'junction' : 'dir');
        aliasCreated = true;
      } catch {}
      if (aliasCreated) {
        const aliasInputFile = path.join(isoRoot, 'entry-dispatch-alias.json');
        fs.writeFileSync(aliasInputFile, JSON.stringify({ ...payload, dataRoot: aliasDir, execute: true }, null, 2), 'utf8');
        const aliasRejected = runTaskSub(['isolated-deputy-dispatch', aliasInputFile], unsetEnv);
        assert.notEqual(aliasRejected.status, 0);
        assert.equal(aliasRejected.json.ok, false);
        assert.equal(aliasRejected.json.code, 'ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');
      }
    }

    // 4. Open isolated batch & run isolated-deputy-dispatch entry using wall time (no `now` override)
    const batchSup = path.join(CODE_ROOT, 'src', 'batch', 'batch-supervisor.js');
    assert.equal(
      cp.spawnSync(process.execPath, [batchSup, 'open', sc.manifest.batch_id, sc.manifest.batch_title], {
        cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
      }).status,
      0
    );
    assert.equal(
      cp.spawnSync(process.execPath, [batchSup, 'add', sc.manifest.batch_id, sc.manifest.task_token, sc.manifest.task_id, sc.manifest.purpose], {
        cwd: CODE_ROOT, encoding: 'utf8', env: { ...process.env, CONTROLLER_LOOP_ROOT: isoRoot }
      }).status,
      0
    );

    fs.writeFileSync(inputFile, JSON.stringify({ ...payload, execute: true }, null, 2), 'utf8');
    const entryRes = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile], {
      dataRoot: isoRoot,
      runRunnerFn: ({ action, token, dataRoot, manifest, envelopeSha256 }) => {
        const parsedM = parseManifest(JSON.stringify(manifest), token);
        const generatedE = contract(parsedM, sc.body, { root: dataRoot });
        if (action === 'preflight') {
          return Object.assign({ ok: true }, preflight(parsedM, generatedE, {
            root: dataRoot,
            prepareFn: (_m, _e, opts) => {
              const envFile = path.join(opts.root, 'envelopes', token + '.json');
              fs.mkdirSync(path.dirname(envFile), { recursive: true });
              fs.writeFileSync(envFile, JSON.stringify(generatedE, null, 2) + '\n', 'utf8');
              return { stage: 'VALIDATED', envelope: envFile, sha256: envelopeSha256 };
            },
            invokeFn: () => ({
              stage: 'PREFLIGHT',
              code: 'READY_FOR_FOCUS_FREE_DISPATCH',
              sha256: envelopeSha256,
              report: { no_focus_capability: true }
            })
          }));
        }
        return run(parsedM, generatedE, {
          root: dataRoot,
          preflightFn: () => ({ stage: 'PREFLIGHT', sha256: envelopeSha256, report: {} }),
          startWorkerFn: (mm, ready) => {
            const receiptFile = path.join(dataRoot, 'dispatches', mm.task_token + '.json');
            fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
            fs.writeFileSync(receiptFile, JSON.stringify({
              schema_version: 1,
              status: 'SUBMITTED',
              task_token: mm.task_token,
              task_id: mm.task_id,
              workspace: dataRoot,
              envelope_sha256: ready.sha256,
              submission_proof: 'CURSOR_USER_TRANSCRIPT_CONFIRMED',
              conversation_id: CONV_UUID,
              no_retry: true
            }, null, 2) + '\n', 'utf8');
            return { ok: true, stage: 'PRIMARY_DISPATCH_CONFIRMED', receipt_file: receiptFile };
          }
        });
      }
    });
    assert.equal(entryRes.ok, true, JSON.stringify(entryRes));
    assert.equal(entryRes.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(entryRes.production_handover_committed, false);

    // 5. Duplicate invocation via real subprocess is rejected with zero Runner execution
    const dupSub = runTaskSub(['isolated-deputy-dispatch', inputFile]);
    assert.notEqual(dupSub.status, 0);
    assert.equal(dupSub.json.ok, false);
    assert.equal(dupSub.json.code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(dupSub.json.delivery_state, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(dupSub.json.no_retry, true);
  } finally {
    if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
    else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
});

test('legacy shadow-deputy-* store-only commands remain backward-compatible and isolated', () => {
  const isoRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-legacy-shadow-')));
  try {
    const { nowIso } = freshTimestamps();
    const body = 'Legacy #1900 shadow store-only compatibility check.';
    const legacyReq = {
      schema_version: 1,
      task_id: 'DOT-INFRA-311-SHADOW-DISPATCH-20261229-1900',
      task_token: 'DOT_INFRA_311_SHADOW_DISPATCH_20261229_1900',
      plan_token: 'DOT_INFRA_311_SHADOW_PLAN_20261229_1900',
      request_id: 'DOT_SHADOW_REQ_20261229_9999',
      session_id: ORIGIN_SESSION,
      body,
      body_sha256: sha256(body),
      observed_controller: {
        logical_controller_id: 'ctrl:Multiagent_Loop:origin',
        client_kind: 'codex',
        session_id: ORIGIN_SESSION,
        controller_class: 'PROJECT_CONTROLLER',
        role_mode: 'EXECUTION_CONTROL'
      }
    };
    legacyReq.request_sha256 = sha256(JSON.stringify([
      legacyReq.task_token,
      legacyReq.task_id,
      legacyReq.request_id,
      legacyReq.session_id,
      legacyReq.body_sha256,
      JSON.stringify(legacyReq.observed_controller)
    ]));
    const reqFile = path.join(isoRoot, 'legacy-req.json');
    fs.writeFileSync(reqFile, JSON.stringify(legacyReq), 'utf8');
    const ing = dispatcherCliMain(['shadow-deputy-request', reqFile], { dataRoot: isoRoot, now: () => nowIso });
    assert.equal(ing.ok, true);
    assert.equal(ing.code, 'SHADOW_ACCEPTED_LOCAL_NOT_SENT');
    const stored = JSON.parse(fs.readFileSync(
      path.join(isoRoot, 'dispatcher', 'messages', ing.message_id + '.json'),
      'utf8'
    ));
    const ackFile = path.join(isoRoot, 'legacy-ack.json');
    fs.writeFileSync(ackFile, JSON.stringify({
      session_id: ORIGIN_SESSION,
      body_sha256: legacyReq.body_sha256,
      anchored_ack: stored.shadow_route.anchored_ack,
      decision_sha256: stored.shadow_route.decision_sha256,
      structured_decision: stored.shadow_route.structured_decision,
      decision_line: stored.shadow_route.anchored_ack,
      source_event_id: 'legacy-evt-1',
      turn_id: DEPUTY_SESSION
    }), 'utf8');
    const rec = dispatcherCliMain(['shadow-deputy-receipt', ing.message_id, ackFile], { dataRoot: isoRoot, now: () => nowIso });
    assert.equal(rec.ok, true);
    assert.equal(rec.code, 'SHADOW_RECEIPT_CONFIRMED');
  } finally {
    fs.rmSync(isoRoot, { recursive: true, force: true });
  }
});
