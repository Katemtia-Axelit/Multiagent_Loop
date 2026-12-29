'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  ingestIsolatedDeputyRequest,
  readIsolatedDeputyDispatch,
  beginIsolatedDeputyDispatch,
  recordIsolatedDeputyDispatchResult,
  recordIsolatedDeputyDispatchUnknown,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256
} = require('../../src/dispatcher/message-store.js');
const {
  assertIsolatedDataRoot,
  verifyIsolatedDeputyAdmission,
  dispatchIsolatedDeputyTask
} = require('../../src/dispatch/shadow-controller-worker-adapter.js');
const {
  assertControllerDispatchAuthorized,
  parseManifest,
  contract,
  main: dispatchTaskCliMain
} = require('../../src/dispatch/controller-dispatch-task.js');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();

const ORIGIN_SESSION = '01a2785c-625d-79a1-b728-68899efd09e7';
const DEPUTY_SESSION = '78fd4745-df10-4597-9ec6-b49e5490259d';
const CONV_UUID = '99aa1122-3344-4555-8666-777788889999';
const NOW_ISO = '2026-12-29T22:00:00.000Z';
const OBS_ISO = '2026-12-29T21:58:00.000Z';
const NOW_FN = () => new Date(NOW_ISO);

function makeControllers() {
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
  return { origin, deputy };
}

function makeSwitchEvidence({ origin, obsAt = OBS_ISO, weeklyPct = 72, fiveHourPct = 85 } = {}) {
  return {
    in_flight_checks: {
      active_send_intent: false,
      active_build_intent: false,
      active_turn: false,
      simultaneous_controllers: false
    },
    observations: [
      {
        source: 'AGY_CLI_USAGE_JSON',
        client_kind: 'agy-cli',
        group: 'gemini',
        window: 'weekly',
        observed_at: obsAt,
        remaining_pct: weeklyPct,
        exhausted: weeklyPct === 0
      },
      {
        source: 'AGY_CLI_USAGE_JSON',
        client_kind: 'agy-cli',
        group: 'gemini',
        window: '5h',
        observed_at: obsAt,
        remaining_pct: fiveHourPct,
        exhausted: fiveHourPct === 0
      }
    ],
    receiver_proof: {
      verified: true,
      source: 'CODEX_APP_READ_THREAD',
      logical_controller_id: origin.logical_controller_id,
      client_kind: 'codex',
      session_id: origin.session_id,
      observed_at: obsAt,
      idle: true,
      quiescent: true
    }
  };
}

function makeFixture(workspace, overrides = {}) {
  const { origin, deputy } = makeControllers();
  const taskToken = overrides.task_token || 'DOT_INFRA_311_ISO_UNIT_20261229_01';
  const taskId = overrides.task_id || 'DOT-INFRA-311-ISO-UNIT-20261229-01';
  const planToken = overrides.plan_token || 'DOT_INFRA_311_ISO_PLAN_20261229_01';
  const requestId = overrides.request_id || 'DOT_ISO_REQ_20261229_0001';
  const batchId = overrides.target_batch_id || 'BATCH_INFRA_311_ISO_20261229';
  const switchEvidence = overrides.switchEvidence || makeSwitchEvidence({ origin });
  const manifest = {
    schema_version: 1,
    workspace,
    task_token: taskToken,
    task_id: taskId,
    batch_id: batchId,
    purpose: 'Isolated AGY Gemini deputy dispatch unit test verification.',
    model_profile: { model: 'GPT-6.2 Astra', context: '272K', reasoning: 'High', fast: false },
    mutation: 'READ_ONLY',
    allowed_write_files: [],
    deliverables: ['Evidence-only Historical Handoff'],
    max_tool_calls: 10,
    max_debug_cycles: 1,
    codex_thread_id: origin.session_id,
    codex_thread_title: 'infra-codex-origin',
    controller_identity: deputy,
    controller_switch_evidence: switchEvidence,
    ...(overrides.manifestOverrides || {})
  };
  const body = overrides.body || (
    'TASK_ID: ' + taskId + '\n' +
    'Synthetic isolated AGY deputy prompt body for Cursor Runner unit verification. '.repeat(4)
  );
  const bodySha256 = sha256(body);
  const decisionSha256 = overrides.decision_sha256 || sha256(JSON.stringify({
    kind: 'ISOLATED_DEPUTY_DECISION',
    task_token: taskToken,
    request_id: requestId,
    deputy_session_id: deputy.session_id
  }));
  const runnerManifestSha256 = overrides.runner_manifest_sha256 || computeRunnerManifestSha256(manifest);
  const baseRequest = {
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
    decision_issued_at: overrides.decision_issued_at || OBS_ISO,
    decision_sha256: decisionSha256,
    runner_manifest_sha256: runnerManifestSha256,
    origin_controller: overrides.origin_controller || origin,
    deputy_controller: overrides.deputy_controller || deputy
  };
  const mergedRequest = { ...baseRequest, ...(overrides.requestOverrides || {}) };
  mergedRequest.request_sha256 = overrides.request_sha256 || computeIsolatedDeputyRequestSha256(mergedRequest);
  return {
    origin,
    deputy,
    switchEvidence,
    manifest,
    body,
    request: mergedRequest
  };
}

function withIsolatedRootAndWorkspace(fn) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-deputy-unit-')));
  const priorWs = process.env.CONTROLLER_LOOP_WS_MAIN;
  process.env.CONTROLLER_LOOP_WS_MAIN = root;
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => {
      if (priorWs === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN;
      else process.env.CONTROLLER_LOOP_WS_MAIN = priorWs;
      fs.rmSync(root, { recursive: true, force: true });
    });
}

test('positive isolated AGY Gemini deputy dispatch binds Runner transcript & DOM receipts without HANDOVER_COMMITTED', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root);
    const accepted = ingestIsolatedDeputyRequest(fx.request, { dataRoot: root, now: NOW_FN });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.code, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');
    assert.equal(accepted.production_handover_committed, false);
    assert.equal(accepted.no_retry, true);

    const replay = ingestIsolatedDeputyRequest(fx.request, { dataRoot: root, now: NOW_FN });
    assert.equal(replay.ok, true);
    assert.equal(replay.code, 'ISOLATED_DEPUTY_ALREADY_ACCEPTED_NO_SEND');
    assert.equal(replay.message_id, accepted.message_id);

    const seenActions = [];
    const res = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: ({ action, token, dataRoot, envelopeSha256 }) => {
        seenActions.push(action);
        if (action === 'preflight') {
          const mid = readIsolatedDeputyDispatch(accepted.message_id, { dataRoot });
          assert.equal(mid.record.delivery_state, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        const duringRun = readIsolatedDeputyDispatch(accepted.message_id, { dataRoot });
        assert.equal(duringRun.record.delivery_state, 'ISOLATED_DEPUTY_DISPATCH_INTENT');
        const receiptFile = path.join(dataRoot, 'dispatches', token + '.json');
        fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
        fs.writeFileSync(receiptFile, JSON.stringify({
          schema_version: 1,
          status: 'SUBMITTED',
          task_token: token,
          task_id: fx.request.task_id,
          workspace: root,
          envelope_sha256: envelopeSha256,
          submission_proof: 'CURSOR_USER_TRANSCRIPT_CONFIRMED',
          conversation_id: CONV_UUID,
          no_retry: true
        }, null, 2) + '\n', 'utf8');
        return { ok: true, stage: 'PRIMARY_DISPATCH_CONFIRMED', receipt_file: receiptFile };
      }
    });
    assert.deepEqual(seenActions, ['preflight', 'run']);
    assert.equal(res.ok, true);
    assert.equal(res.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(res.submission_proof, 'CURSOR_USER_TRANSCRIPT_CONFIRMED');
    assert.equal(res.conversation_id, CONV_UUID);
    assert.deepEqual(res.receipt_levels, {
      L0_TOOL_ACCEPTED: true,
      L1_NEW_TURN: true,
      L2_ANCHORED_ACK: false,
      L3_EXACT_READBACK: false
    });
    assert.equal(res.recipient_received, false);
    assert.equal(res.recipient_processed, false);
    assert.equal(res.production_handover_committed, false);
    assert.equal(fs.existsSync(path.join(root, 'dispatcher', 'controller-control')), false);

    // Second positive proof shape: CURSOR_DOM_SUBMISSION_ACK keeps L1_NEW_TURN=false
    const fxDom = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_DOM_20261229_02',
      task_id: 'DOT-INFRA-311-ISO-DOM-20261229-02',
      plan_token: 'DOT_INFRA_311_ISO_DOM_PLAN_20261229_02',
      request_id: 'DOT_ISO_REQ_20261229_0002'
    });
    const acceptedDom = ingestIsolatedDeputyRequest(fxDom.request, { dataRoot: root, now: NOW_FN });
    const resDom = await dispatchIsolatedDeputyTask({
      messageId: acceptedDom.message_id,
      dataRoot: root,
      manifest: fxDom.manifest,
      promptBody: fxDom.body,
      switchEvidence: fxDom.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: ({ action, token, dataRoot, envelopeSha256 }) => {
        if (action === 'preflight') {
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        const receiptFile = path.join(dataRoot, 'dispatches', token + '.json');
        fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
        fs.writeFileSync(receiptFile, JSON.stringify({
          schema_version: 1,
          status: 'SUBMITTED',
          task_token: token,
          task_id: fxDom.request.task_id,
          workspace: root,
          envelope_sha256: envelopeSha256,
          submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
          conversation_id: null,
          no_retry: true
        }, null, 2) + '\n', 'utf8');
        return { ok: true, stage: 'PRIMARY_DISPATCH_CONFIRMED', receipt_file: receiptFile };
      }
    });
    assert.equal(resDom.ok, true);
    assert.equal(resDom.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.deepEqual(resDom.receipt_levels, {
      L0_TOOL_ACCEPTED: true,
      L1_NEW_TURN: false,
      L2_ANCHORED_ACK: false,
      L3_EXACT_READBACK: false
    });
    assert.equal(resDom.conversation_binding_pending, true);
    assert.equal(resDom.recipient_processed, false);
    assert.equal(resDom.production_handover_committed, false);
  });
});

test('production DATA_ROOT and nested paths are rejected across store, adapter, and controller gate', async () => {
  const prodRoot = path.join(os.homedir(), '.cursor', 'controller-loop');
  const nestedProd = path.join(prodRoot, 'isolated-sneak');
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root);
    for (const candidate of [prodRoot, nestedProd, '', null, undefined]) {
      assert.throws(() => assertIsolatedDataRoot(candidate), /ISOLATED_/);
      const ing = ingestIsolatedDeputyRequest(fx.request, { dataRoot: candidate, now: NOW_FN });
      assert.equal(ing.ok, false);
      assert.match(ing.code, /^ISOLATED_/);
      const rd = readIsolatedDeputyDispatch('11111111-1111-4111-8111-111111111111', { dataRoot: candidate });
      assert.equal(rd.ok, false);
      const disp = await dispatchIsolatedDeputyTask({
        messageId: '11111111-1111-4111-8111-111111111111',
        dataRoot: candidate,
        manifest: fx.manifest,
        promptBody: fx.body,
        switchEvidence: fx.switchEvidence,
        execute: true,
        now: NOW_FN,
        runRunnerFn: () => { throw new Error('must never invoke runner on production root'); }
      });
      assert.equal(disp.ok, false);
      assert.match(disp.code, /^ISOLATED_/);
    }

    const parsedM = parseManifest(JSON.stringify({
      ...fx.manifest,
      isolated_deputy_dispatch: {
        schema_version: 1,
        mode: 'ISOLATED_DEPUTY_DISPATCH',
        message_id: '11111111-1111-4111-8111-111111111111',
        request_id: fx.request.request_id,
        task_id: fx.request.task_id,
        task_token: fx.request.task_token,
        plan_token: fx.request.plan_token,
        decision_sha256: fx.request.decision_sha256
      }
    }), fx.request.task_token);
    const env = contract(parsedM, fx.body, { root });
    assert.throws(
      () => assertControllerDispatchAuthorized(prodRoot, parsedM, env, { now: NOW_FN }),
      /ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/
    );
  });
});

test('symlink/junction alias to production DATA_ROOT and non-production junctions fail closed with distinct codes', (t) => {
  const prodRoot = path.join(os.homedir(), '.cursor', 'controller-loop');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-alias-'));
  const prodAlias = path.join(tmpDir, 'prod-alias');
  const nonProdTarget = path.join(tmpDir, 'non-prod-target');
  const nonProdAlias = path.join(tmpDir, 'non-prod-alias');
  fs.mkdirSync(nonProdTarget, { recursive: true });
  try {
    try {
      fs.symlinkSync(nonProdTarget, nonProdAlias, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      t.skip('host does not permit symlink/junction creation: ' + (error?.code || error?.message));
      return;
    }
    assert.throws(() => assertIsolatedDataRoot(nonProdAlias), /ISOLATED_DATA_ROOT_SYMLINK_FORBIDDEN_NO_SEND/);

    if (!fs.existsSync(prodRoot)) {
      t.skip('production DATA_ROOT does not exist on host for production alias classification test');
      return;
    }
    fs.symlinkSync(prodRoot, prodAlias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => assertIsolatedDataRoot(prodAlias), /ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/);
    assert.throws(
      () => assertIsolatedDataRoot(path.join(prodAlias, 'nested')),
      /ISOLATED_DEPUTY_PRODUCTION_ROOT_FORBIDDEN_NO_SEND/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('negative admission, identity, hash, quota, boundary, stale decision, and store-only receipt checks', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root);
    const accepted = ingestIsolatedDeputyRequest(fx.request, { dataRoot: root, now: NOW_FN });
    assert.equal(accepted.ok, true);

    // 1. execute !== true refused
    const optOut = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: false,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not execute'); }
    });
    assert.equal(optOut.ok, false);
    assert.equal(optOut.code, 'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND');

    // 2. AGY Claude rejected at ingest, admission, and manifest parsing
    const claudeDeputy = {
      logical_controller_id: fx.origin.logical_controller_id,
      client_kind: 'agy-cli',
      session_id: DEPUTY_SESSION,
      role_mode: 'EXECUTION_CONTROL',
      model: 'claude-opus-5-5-medium'
    };
    const claudeFx = makeFixture(root, { deputy_controller: claudeDeputy });
    assert.equal(
      ingestIsolatedDeputyRequest(claudeFx.request, { dataRoot: root, now: NOW_FN }).code,
      'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: claudeFx.request,
        switchEvidence: fx.switchEvidence,
        now: NOW_FN
      }).code,
      'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL'
    );
    assert.throws(
      () => parseManifest(JSON.stringify({ ...fx.manifest, controller_identity: claudeDeputy }), fx.manifest.task_token),
      /AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL/
    );

    // 3. Mismatched origin/logical_id/session/hashes/manifest/body rejected
    const badRequests = [
      ['wrong logical id', makeFixture(root, {
        deputy_controller: { ...fx.deputy, logical_controller_id: 'ctrl:Other:main' }
      }).request, 'ISOLATED_DEPUTY_LOGICAL_ID_MISMATCH_NO_WRITE'],
      ['session collision', makeFixture(root, {
        deputy_controller: { ...fx.deputy, session_id: ORIGIN_SESSION }
      }).request, 'ISOLATED_DEPUTY_SESSION_COLLISION_NO_WRITE'],
      ['missing origin', { ...fx.request, origin_controller: null }, 'ISOLATED_DEPUTY_ORIGIN_CONTROLLER_INVALID_NO_WRITE'],
      ['body sha mismatch', { ...fx.request, body_sha256: sha256('tampered') }, 'ISOLATED_DEPUTY_BODY_SHA256_MISMATCH_NO_WRITE'],
      ['request sha mismatch', { ...fx.request, request_sha256: sha256('tampered') }, 'ISOLATED_DEPUTY_REQUEST_SHA256_MISMATCH_NO_WRITE'],
      ['stale decision at ingest', makeFixture(root, {
        decision_issued_at: '2026-12-29T21:00:00.000Z'
      }).request, 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND'],
      ['future decision at ingest', makeFixture(root, {
        decision_issued_at: '2026-12-29T22:10:00.000Z'
      }).request, 'ISOLATED_DEPUTY_DECISION_FUTURE_NO_SEND']
    ];
    for (const [label, badReq, expectedCode] of badRequests) {
      const res = ingestIsolatedDeputyRequest(badReq, { dataRoot: root, now: NOW_FN });
      assert.equal(res.ok, false, label);
      assert.equal(res.code, expectedCode, label);
    }

    // 4. Tampered manifest or prompt rejected before preflight
    const tamperedManifestRes = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: { ...fx.manifest, purpose: 'Tampered manifest purpose after ingest.' },
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not call runner'); }
    });
    assert.equal(tamperedManifestRes.ok, false);
    assert.equal(tamperedManifestRes.code, 'ISOLATED_DEPUTY_MANIFEST_HASH_MISMATCH_NO_SEND');

    const tamperedBodyRes = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body + ' TAMPERED',
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not call runner'); }
    });
    assert.equal(tamperedBodyRes.ok, false);
    assert.equal(tamperedBodyRes.code, 'ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND');

    // 5. Boundary / receiver / quota / controlState / late decision rejections in admission
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          in_flight_checks: { active_send_intent: true, active_build_intent: false, active_turn: false }
        },
        now: NOW_FN
      }).code,
      'SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          receiver_proof: { ...fx.switchEvidence.receiver_proof, observed_at: '2026-12-29T21:40:00.000Z' }
        },
        now: NOW_FN
      }).code,
      'RECEIVER_OBSERVATION_STALE_NO_SWITCH'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          receiver_proof: { ...fx.switchEvidence.receiver_proof, session_id: DEPUTY_SESSION }
        },
        now: NOW_FN
      }).code,
      'RECEIVER_IDENTITY_MISMATCH_NO_SWITCH'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: makeSwitchEvidence({ origin: fx.origin, weeklyPct: 0, fiveHourPct: 80 }),
        now: NOW_FN
      }).code,
      'AGY_GEMINI_WEEKLY_EXHAUSTED'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: makeSwitchEvidence({ origin: fx.origin, weeklyPct: 60, fiveHourPct: 0 }),
        now: NOW_FN
      }).code,
      'AGY_GEMINI_5H_QUOTA_EXHAUSTED'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: { ...fx.switchEvidence, observations: [] },
        now: NOW_FN
      }).code,
      'AGY_GEMINI_WEEKLY_QUOTA_UNKNOWN_OR_STALE'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        controlState: {
          logical_controller_id: fx.origin.logical_controller_id,
          boundary_kind: 'RESET_VERIFIED_RETURN',
          reset_verified: true,
          control_plane: { state: 'RETURN_COMMITTED' }
        },
        switchEvidence: fx.switchEvidence,
        now: NOW_FN
      }).code,
      'ISOLATED_DEPUTY_CONTROL_STATE_CONFLICT_NO_SEND'
    );
    // Late send check (decision issued 10m ago)
    const lateNow = () => new Date('2026-12-29T22:10:00.000Z');
    const lateSwitch = makeSwitchEvidence({ origin: fx.origin, obsAt: '2026-12-29T22:09:00.000Z' });
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: lateSwitch,
        now: lateNow
      }).code,
      'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND'
    );

    // 6. Store-only SHADOW_RECEIPT_CONFIRMED cannot be recorded as Runner dispatch receipt
    const shadowFake = recordIsolatedDeputyDispatchResult(accepted.message_id, {
      status: 'SHADOW_RECEIPT_CONFIRMED',
      source: 'SHADOW_DEPUTY_ACK',
      task_token: fx.request.task_token,
      task_id: fx.request.task_id,
      workspace: root,
      envelope_sha256: 'A'.repeat(64),
      decision_sha256: fx.request.decision_sha256,
      submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
      no_retry: true
    }, { dataRoot: root, now: NOW_FN });
    assert.equal(shadowFake.ok, false);
    assert.equal(shadowFake.code, 'ISOLATED_DEPUTY_STORE_ONLY_RECEIPT_FORBIDDEN_NO_WRITE');
  });
});

test('preflight failure stops before INTENT; duplicate send, Runner error, receipt mismatch, and UNKNOWN remain no-retry', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    // 1. Preflight failure leaves record in ISOLATED_DEPUTY_ACCEPTED_NOT_SENT and never calls run
    const fxPre = makeFixture(root);
    const accPre = ingestIsolatedDeputyRequest(fxPre.request, { dataRoot: root, now: NOW_FN });
    const actionsPre = [];
    const preFail = await dispatchIsolatedDeputyTask({
      messageId: accPre.message_id,
      dataRoot: root,
      manifest: fxPre.manifest,
      promptBody: fxPre.body,
      switchEvidence: fxPre.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: ({ action }) => {
        actionsPre.push(action);
        return { ok: false, stage: 'PREFLIGHT', code: 'PRIMARY_CDP_UNAVAILABLE' };
      }
    });
    assert.equal(preFail.ok, false);
    assert.equal(preFail.stage, 'PREFLIGHT_FAILED_NO_SEND');
    assert.deepEqual(actionsPre, ['preflight']);
    assert.equal(
      readIsolatedDeputyDispatch(accPre.message_id, { dataRoot: root }).record.delivery_state,
      'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT'
    );

    // 2. Runner throw -> terminal UNKNOWN; cannot be flipped to DISPATCHED or retried
    let runCalls = 0;
    const unknownThrow = await dispatchIsolatedDeputyTask({
      messageId: accPre.message_id,
      dataRoot: root,
      manifest: fxPre.manifest,
      promptBody: fxPre.body,
      switchEvidence: fxPre.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: ({ action, envelopeSha256 }) => {
        if (action === 'preflight') {
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        runCalls++;
        throw Object.assign(new Error('ETIMEDOUT while waiting on Runner'), { code: 'ETIMEDOUT' });
      }
    });
    assert.equal(unknownThrow.ok, false);
    assert.equal(unknownThrow.code, 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(unknownThrow.no_retry, true);
    assert.equal(runCalls, 1);
    assert.equal(
      readIsolatedDeputyDispatch(accPre.message_id, { dataRoot: root }).record.delivery_state,
      'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY'
    );

    const flipAttempt = recordIsolatedDeputyDispatchResult(accPre.message_id, {
      status: 'SUBMITTED',
      task_token: fxPre.request.task_token,
      task_id: fxPre.request.task_id,
      workspace: root,
      envelope_sha256: 'A'.repeat(64),
      decision_sha256: fxPre.request.decision_sha256,
      submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
      no_retry: true
    }, { dataRoot: root, now: NOW_FN });
    assert.equal(flipAttempt.ok, false);
    assert.equal(flipAttempt.code, 'ISOLATED_DEPUTY_OUTCOME_ALREADY_FINAL_NO_WRITE');

    const dupAfterUnknown = await dispatchIsolatedDeputyTask({
      messageId: accPre.message_id,
      dataRoot: root,
      manifest: fxPre.manifest,
      promptBody: fxPre.body,
      switchEvidence: fxPre.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not call runner on duplicate'); }
    });
    assert.equal(dupAfterUnknown.ok, false);
    assert.equal(dupAfterUnknown.code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');

    // 3. Receipt envelope_sha256 mismatch -> terminal UNKNOWN
    const fxMis = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_MISMATCH_20261229_03',
      task_id: 'DOT-INFRA-311-ISO-MISMATCH-20261229-03',
      plan_token: 'DOT_INFRA_311_ISO_MISMATCH_PLAN_20261229',
      request_id: 'DOT_ISO_REQ_20261229_0003'
    });
    const accMis = ingestIsolatedDeputyRequest(fxMis.request, { dataRoot: root, now: NOW_FN });
    const misRes = await dispatchIsolatedDeputyTask({
      messageId: accMis.message_id,
      dataRoot: root,
      manifest: fxMis.manifest,
      promptBody: fxMis.body,
      switchEvidence: fxMis.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: ({ action, token, dataRoot, envelopeSha256 }) => {
        if (action === 'preflight') {
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        const receiptFile = path.join(dataRoot, 'dispatches', token + '.json');
        fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
        fs.writeFileSync(receiptFile, JSON.stringify({
          schema_version: 1,
          status: 'SUBMITTED',
          task_token: token,
          task_id: fxMis.request.task_id,
          workspace: root,
          envelope_sha256: 'F'.repeat(64),
          submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
          no_retry: true
        }, null, 2) + '\n', 'utf8');
        return { ok: true, stage: 'PRIMARY_DISPATCH_CONFIRMED', receipt_file: receiptFile };
      }
    });
    assert.equal(misRes.ok, false);
    assert.equal(misRes.code, 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY');
    assert.equal(misRes.error_code, 'ISOLATED_DEPUTY_RECEIPT_MISMATCH_UNKNOWN');
    assert.equal(
      readIsolatedDeputyDispatch(accMis.message_id, { dataRoot: root }).record.delivery_state,
      'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY'
    );

    // 4. Duplicate after INTENT rejected with 0 Runner calls
    const fxInt = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_INTENT_20261229_04',
      task_id: 'DOT-INFRA-311-ISO-INTENT-20261229-04',
      plan_token: 'DOT_INFRA_311_ISO_INTENT_PLAN_20261229_04',
      request_id: 'DOT_ISO_REQ_20261229_0004'
    });
    const accInt = ingestIsolatedDeputyRequest(fxInt.request, { dataRoot: root, now: NOW_FN });
    const startedIntent = beginIsolatedDeputyDispatch(accInt.message_id, {
      dataRoot: root,
      now: NOW_FN,
      authSnapshot: {
        quota_decision_code: 'AGY_CONTROLLER_WORKER_REQUEST_ALLOWED',
        receiver_proof_sha256: sha256(JSON.stringify(fxInt.switchEvidence.receiver_proof)),
        boundary_ok: true,
        production_handover_committed: false
      }
    });
    assert.equal(startedIntent.ok, true);
    const dupAfterIntent = await dispatchIsolatedDeputyTask({
      messageId: accInt.message_id,
      dataRoot: root,
      manifest: fxInt.manifest,
      promptBody: fxInt.body,
      switchEvidence: fxInt.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not run after intent'); }
    });
    assert.equal(dupAfterIntent.ok, false);
    assert.equal(dupAfterIntent.code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');

    // 5. Missing receipt on SUBMISSION_STARTED with timeout 0 -> UNKNOWN
    const fxMiss = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_MISSING_20261229_05',
      task_id: 'DOT-INFRA-311-ISO-MISSING-20261229-05',
      plan_token: 'DOT_INFRA_311_ISO_MISSING_PLAN_20261229',
      request_id: 'DOT_ISO_REQ_20261229_0005'
    });
    const accMiss = ingestIsolatedDeputyRequest(fxMiss.request, { dataRoot: root, now: NOW_FN });
    const missRes = await dispatchIsolatedDeputyTask({
      messageId: accMiss.message_id,
      dataRoot: root,
      manifest: fxMiss.manifest,
      promptBody: fxMiss.body,
      switchEvidence: fxMiss.switchEvidence,
      execute: true,
      now: NOW_FN,
      receiptWaitTimeoutMs: 0,
      runRunnerFn: ({ action, envelopeSha256 }) => {
        if (action === 'preflight') {
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        return { ok: true, stage: 'SUBMISSION_STARTED' };
      }
    });
    assert.equal(missRes.ok, false);
    assert.equal(missRes.code, 'ISOLATED_DEPUTY_OUTCOME_UNKNOWN_NO_RETRY');
  });
});

test('controller-dispatch-task isolated-deputy-dispatch CLI entry enforces opt-in, structured input, no-send, and duplicate rejection', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_CLI_UNIT_20261229_06',
      task_id: 'DOT-INFRA-311-ISO-CLI-UNIT-20261229-06',
      plan_token: 'DOT_INFRA_311_ISO_CLI_PLAN_20261229_06',
      request_id: 'DOT_ISO_REQ_20261229_0006'
    });
    const accepted = ingestIsolatedDeputyRequest(fx.request, { dataRoot: root, now: NOW_FN });
    assert.equal(accepted.ok, true);

    const inputFile = path.join(root, 'cli-dispatch-input.json');
    const basePayload = {
      schema_version: 1,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence
    };

    // 1. Missing opt-in -> no-send
    fs.writeFileSync(inputFile, JSON.stringify(basePayload), 'utf8');
    const noOptIn = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile], {
      dataRoot: root,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not run without opt-in'); }
    });
    assert.equal(noOptIn.ok, false);
    assert.equal(noOptIn.code, 'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND');
    assert.equal(noOptIn.no_retry, true);

    // 2. Explicit execute: false overrides --execute flag -> no-send
    fs.writeFileSync(inputFile, JSON.stringify({ ...basePayload, execute: false }), 'utf8');
    const explicitFalse = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile, '--execute'], {
      dataRoot: root,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not run when execute is false'); }
    });
    assert.equal(explicitFalse.ok, false);
    assert.equal(explicitFalse.code, 'ISOLATED_ADAPTER_OPT_IN_REQUIRED_NO_SEND');

    // 3. Unknown key rejected fail-closed
    fs.writeFileSync(inputFile, JSON.stringify({ ...basePayload, execute: true, maxDecisionAgeMs: 999999999 }), 'utf8');
    const badKey = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile], {
      dataRoot: root,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not run with unknown key'); }
    });
    assert.equal(badKey.ok, false);
    assert.equal(badKey.code, 'ISOLATED_DEPUTY_INPUT_KEY_INVALID_NO_SEND');

    // 4. Positive opt-in via --execute (with execute omitted) binds receipt
    fs.writeFileSync(inputFile, JSON.stringify(basePayload), 'utf8');
    let runnerCalls = 0;
    const okRes = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile, '--execute'], {
      dataRoot: root,
      now: NOW_FN,
      runRunnerFn: ({ action, token, dataRoot, envelopeSha256 }) => {
        runnerCalls++;
        if (action === 'preflight') {
          return { ok: true, stage: 'PREFLIGHT', code: 'READY_FOR_FOCUS_FREE_DISPATCH', sha256: envelopeSha256 };
        }
        const receiptFile = path.join(dataRoot, 'dispatches', token + '.json');
        fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
        fs.writeFileSync(receiptFile, JSON.stringify({
          schema_version: 1,
          status: 'SUBMITTED',
          task_token: token,
          task_id: fx.request.task_id,
          workspace: root,
          envelope_sha256: envelopeSha256,
          submission_proof: 'CURSOR_DOM_SUBMISSION_ACK',
          conversation_id: null,
          no_retry: true
        }, null, 2) + '\n', 'utf8');
        return { ok: true, stage: 'PRIMARY_DISPATCH_CONFIRMED', receipt_file: receiptFile };
      }
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(runnerCalls, 2);

    // 5. Duplicate invocation rejected with zero Runner calls
    fs.writeFileSync(inputFile, JSON.stringify({ ...basePayload, execute: true }), 'utf8');
    const dupRes = await dispatchTaskCliMain(['isolated-deputy-dispatch', inputFile], {
      dataRoot: root,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not run duplicate'); }
    });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.code, 'MESSAGE_ALREADY_ATTEMPTED_NO_RETRY');
    assert.equal(dupRes.no_retry, true);
    assert.equal(runnerCalls, 2);
  });
});
