'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { CODE_ROOT } = require('../../src/core/paths.js');
const agyContract = require('../../src/core/agy-cli-contract.js');
const isolatedBinding = require('../../src/core/isolated-hook-binding.js');
const {
  ingestIsolatedDeputyRequest,
  readIsolatedDeputyDispatch,
  beginIsolatedDeputyDispatch,
  recordIsolatedDeputyDispatchResult,
  recordIsolatedDeputyDispatchUnknown,
  commitControllerHandover,
  commitControllerReturn,
  computeRunnerManifestSha256,
  computeIsolatedDeputyRequestSha256,
  computeIsolatedDecisionSha256,
  computeIsolatedDecisionBindingSha256
} = require('../../src/dispatcher/message-store.js');
const {
  assertIsolatedDataRoot,
  verifyIsolatedTargetQuiescence,
  verifyIsolatedDeputyAdmission,
  dispatchIsolatedDeputyTask
} = require('../../src/dispatch/shadow-controller-worker-adapter.js');
const runtimeQuiescence = require('../../src/core/runtime-quiescence.js');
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

test('caller evidence cannot replace missing public AGY files', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root);
    assert.ok(fx.publicAgy.journal);
    fs.unlinkSync(path.join(root, 'state', 'agy-cli', fx.request.task_token + '.agent.json'));
    const journalResult = ingestIsolatedDeputyRequest(fx.request, {
      dataRoot: root, now: NOW_FN, publicAgyJournal: fx.publicAgy.journal
    });
    assert.equal(journalResult.ok, false);
    assert.equal(journalResult.no_send, true);
    fs.unlinkSync(path.join(root, 'state', 'agy-cli', fx.request.task_token + '.agent.events.jsonl'));
    const result = ingestFixtureRequest(fx, root);
    assert.equal(result.ok, false);
    assert.equal(result.no_send, true);
  });
});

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

function makeSwitchEvidence({
  origin,
  dataRoot = null,
  targetWorkspace = null,
  obsAt = OBS_ISO,
  weeklyPct = 72,
  fiveHourPct = 85,
  originStatus = 'ACTIVE',
  originIdle = false,
  originQuiescent = false,
  activeTurn = true,
  simultaneousControllers = true
} = {}) {
  return {
    in_flight_checks: {
      active_send_intent: false,
      active_build_intent: false,
      active_turn: activeTurn,
      simultaneous_controllers: simultaneousControllers
    },
    ...(dataRoot && targetWorkspace ? {
      isolated_quiescence: {
        data_root: dataRoot,
        target_workspace: targetWorkspace,
        quiescent: true,
        lease_quiescent: true,
        observed_at: obsAt
      }
    } : {}),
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
    origin_proof: {
      verified: true,
      source: 'CODEX_APP_READ_THREAD',
      logical_controller_id: origin.logical_controller_id,
      client_kind: 'codex',
      session_id: origin.session_id,
      status: originStatus,
      idle: originIdle,
      quiescent: originQuiescent,
      active_turn: activeTurn,
      observed_at: obsAt
    }
  };
}

function makeFixture(workspace, overrides = {}) {
  const { origin, deputy } = makeControllers();
  const effectiveOrigin = overrides.origin_controller || origin;
  const effectiveDeputy = overrides.deputy_controller || deputy;
  const taskToken = overrides.task_token || 'DOT_INFRA_311_ISO_UNIT_20261229_01';
  const taskId = overrides.task_id || 'DOT-INFRA-311-ISO-UNIT-20261229-01';
  const planToken = overrides.plan_token || 'DOT_INFRA_311_ISO_PLAN_20261229_01';
  const requestId = overrides.request_id || 'DOT_ISO_REQ_20261229_0001';
  const batchId = overrides.target_batch_id || 'BATCH_INFRA_311_ISO_20261229';
  const decisionIssuedAt = overrides.decision_issued_at || OBS_ISO;
  const switchEvidence = overrides.switchEvidence || makeSwitchEvidence({
    origin: effectiveOrigin,
    dataRoot: overrides.dataRoot || workspace,
    targetWorkspace: workspace
  });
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
    codex_thread_id: effectiveOrigin.session_id,
    codex_thread_title: 'infra-codex-origin',
    controller_identity: effectiveDeputy,
    controller_switch_evidence: switchEvidence,
    ...(overrides.manifestOverrides || {})
  };
  const body = overrides.body || (
    'TASK_ID: ' + taskId + '\n' +
    'Synthetic isolated AGY deputy prompt body for Cursor Runner unit verification. '.repeat(4)
  );
  const bodySha256 = sha256(body);
  const runnerManifestSha256 = overrides.runner_manifest_sha256 || computeRunnerManifestSha256(manifest);
  const structuredDecision = Object.prototype.hasOwnProperty.call(overrides, 'structured_decision')
    ? JSON.parse(JSON.stringify(overrides.structured_decision))
    : {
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
        origin_controller: effectiveOrigin,
        deputy_controller: effectiveDeputy,
        origin_session_id: effectiveOrigin.session_id,
        deputy_session_id: effectiveDeputy.session_id,
        issued_at: decisionIssuedAt,
        production_handover_committed: false,
        no_auto_send: true,
        no_retry: true,
        agy_session_proof: {
          verified: true,
          source: 'AGY_CLI_STREAM_JSON',
          client_kind: 'agy-cli',
          logical_controller_id: effectiveDeputy.logical_controller_id,
          session_id: effectiveDeputy.session_id,
          model: effectiveDeputy.model,
          conversation_id: CONV_UUID,
          local_invocation_id: 'agy_inv_78fd4745-df10-4597-9ec6-b49e5490259d',
          observed_at: decisionIssuedAt
        }
      };
  const agy = overrides.publicAgy === false
    ? null
    : (() => {
      const sp = structuredDecision?.agy_session_proof;
      if (!sp) return null;
      const subject = { ...structuredDecision, agy_session_proof: {
        ...sp,
        response_sha256: 'B'.repeat(64),
        events_sha256: 'A'.repeat(64)
      } };
      const built = makePublicAgyEvidence({ decision: subject, declaredDecisionSha256: computeIsolatedDecisionSha256(subject), dataRoot: workspace, mutation: overrides.publicAgyMutation });
      sp.response_sha256 = built.journal.response_sha256;
      sp.events_sha256 = built.journal.events_sha256;
      return { ...built, evidence: { ...built.evidence, visible_response: built.response }, publicAgyResponse: built.response, declaredDecisionSha256: computeIsolatedDecisionSha256(subject), responseSha: built.journal.response_sha256 };
    })();
  const decisionSha256 = overrides.decision_sha256 ||
    computeIsolatedDecisionSha256(structuredDecision) ||
    sha256(JSON.stringify({ kind: 'ISOLATED_DEPUTY_DECISION', task_token: taskToken }));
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
    decision_issued_at: decisionIssuedAt,
    decision_sha256: decisionSha256,
    structured_decision: structuredDecision,
    runner_manifest_sha256: runnerManifestSha256,
    origin_controller: effectiveOrigin,
    deputy_controller: effectiveDeputy
  };
  const mergedRequest = { ...baseRequest, ...(overrides.requestOverrides || {}) };
  mergedRequest.request_sha256 = overrides.request_sha256 || computeIsolatedDeputyRequestSha256(mergedRequest);
  return {
    origin: effectiveOrigin,
    deputy: effectiveDeputy,
    switchEvidence,
    structuredDecision,
    manifest,
    body,
    request: mergedRequest,
    publicAgy: agy
  };
}

function makePublicAgyEvidence({ decision, declaredDecisionSha256, dataRoot, mutation = null }) {
  const taskId = decision.task_id;
  const taskToken = decision.task_token;
  const sp = decision.agy_session_proof;
  const journalFile = path.join(dataRoot, 'state', 'agy-cli', taskToken + '.agent.json');
  const eventsFile = path.join(dataRoot, 'state', 'agy-cli', taskToken + '.agent.events.jsonl');
  const response = (
    'TASK_ID: ' + taskId + '\n' +
    'DECLARED_DECISION_SHA256: ' + declaredDecisionSha256 + '\n' +
    'DECLARED_BINDING_SHA256: ' + computeIsolatedDecisionBindingSha256(decision) + '\n' +
    'ISOLATED_DEPUTY_DECISION ' + JSON.stringify(decision) + '\n' +
    'TASK_TOKEN: ' + taskToken
  );
  const init = agyContract.parseStreamJsonLine(JSON.stringify({
    type: 'init',
    timestamp: OBS_ISO,
    conversation_id: sp.conversation_id,
    model: decision.deputy_controller.model,
    cli_version: '1.0'
  }), { seq: 1, nowIso: () => OBS_ISO });
  const result = agyContract.parseStreamJsonLine(JSON.stringify({
    type: 'result',
    timestamp: OBS_ISO,
    conversation_id: sp.conversation_id,
    status: 'SUCCESS',
    is_error: false,
    response,
    response_sha256: sha256(response),
    response_chars: response.length,
    visible_response_sanitized: response,
    visible_response_truncated: false
  }), { seq: 2, nowIso: () => OBS_ISO });
  const diskEvents = [init, result].map((event) => {
    const copy = { ...event };
    delete copy._visible_response;
    return copy;
  });
  const eventsText = diskEvents.map((event) => JSON.stringify(event)).join('\n') + '\n';
  const responseSha = sha256(response);
  const eventsSha = sha256(eventsText);
  const journal = {
    executor: 'agy-cli',
    phase: 'agent',
    mode: 'Agent',
    task_token: taskToken,
    task_id: taskId,
    status: 'COMPLETED',
    submission_state: 'SUBMITTED',
    no_retry: true,
    exit_code: 0,
    model_verified: true,
    requested_model: decision.deputy_controller.model,
    observed_model: decision.deputy_controller.model,
    local_invocation_id: sp.local_invocation_id,
    conversation_id: sp.conversation_id,
    events_truncated: false,
    events_dropped_count: 0,
    visible_response_truncated: false,
    visible_response_complete: true,
    response_sha256: responseSha,
    response_chars: response.length,
    events_sha256: eventsSha,
    events_file: eventsFile,
    schema_version: 1,
    started_at: OBS_ISO,
    journal_file: journalFile,
    runner_pid: null,
    completed_at: OBS_ISO
  };
  const journalText = JSON.stringify(journal, null, 2) + '\n';
  const evidence = {
    kind: 'PUBLIC_AGY_DECISION_EVIDENCE',
    schema_version: 1,
    terminal_verifiable: true,
    truncated: false,
    redacted: false,
    diagnostic_only: false,
    length_verified: true,
    sha256_verified: true,
    model_verified: true,
    visible_response_truncated: false,
    events_truncated: false,
    events_dropped_count: 0,
    exit_code: 0,
    status: 'COMPLETED',
    submission_state: 'SUBMITTED',
    no_retry: true,
    executor: 'agy-cli',
    phase: 'agent',
    mode: 'Agent',
    task_token: taskToken,
    task_id: taskId,
    conversation_id: sp.conversation_id,
    local_invocation_id: sp.local_invocation_id,
    requested_model: decision.deputy_controller.model,
    observed_model: decision.deputy_controller.model,
    response_sha256: responseSha,
    response_chars: response.length,
    events_sha256: eventsSha,
    events: mutation ? mutation({ diskEvents, journal }) || diskEvents : diskEvents,
    journal_file: journalFile,
    events_file: eventsFile,
    journal_sha256: sha256(journalText),
    visible_response: response,
    observed_at: OBS_ISO
  };
  const agyDir = path.join(dataRoot, 'state', 'agy-cli');
  fs.mkdirSync(agyDir, { recursive: true });
  const mutated = mutation ? mutation({ diskEvents, journal }) : null;
  fs.writeFileSync(journalFile, mutated?.journal ? JSON.stringify(mutated.journal, null, 2) + '\n' : journalText);
  fs.writeFileSync(eventsFile, eventsText);
  return { evidence, journal, response, eventsText, diskEvents };
}
function registerIsolatedHooks(workspace, taskToken, dataRoot = workspace, adapterPath = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js')) {
  const hooksDir = path.join(workspace, '.cursor');
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(
    path.join(hooksDir, 'hooks.json'),
    JSON.stringify(isolatedBinding.buildIsolatedHookConfig(adapterPath, {
      dataRoot,
      workspace,
      taskToken
    }), null, 2) + '\n',
    'utf8'
  );
}

function ingestFixtureRequest(fx, root, overrides = {}) {
  return ingestIsolatedDeputyRequest(fx.request, {
    dataRoot: root,
    now: NOW_FN,
    ...(fx.publicAgy ? {
      publicAgyResponse: fx.publicAgy.publicAgyResponse,
      publicAgyEvidence: fx.publicAgy.evidence
    } : {}),
    ...overrides
  });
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
    registerIsolatedHooks(root, fx.request.task_token);
    const accepted = ingestFixtureRequest(fx, root);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.code, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');
    assert.equal(accepted.production_handover_committed, false);
    assert.equal(accepted.no_retry, true);

    const replay = ingestFixtureRequest(fx, root);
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
    registerIsolatedHooks(root, fxDom.request.task_token);
    const acceptedDom = ingestFixtureRequest(fxDom, root);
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
    const publicFiles = [fx.publicAgy.evidence.journal_file, fx.publicAgy.evidence.events_file]
      .map(file => [file, fs.readFileSync(file)]);
    registerIsolatedHooks(root, fx.request.task_token);
    const accepted = ingestFixtureRequest(fx, root);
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
    const claudeFx = makeFixture(root, { deputy_controller: claudeDeputy, publicAgy: false });
    assert.equal(
      ingestIsolatedDeputyRequest(claudeFx.request, { dataRoot: root, now: NOW_FN }).code,
      'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: claudeFx.request,
        switchEvidence: fx.switchEvidence,
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
      }).code,
      'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL'
    );
    assert.throws(
      () => parseManifest(JSON.stringify({ ...fx.manifest, controller_identity: claudeDeputy }), fx.manifest.task_token),
      /AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL/
    );

    // 3. Mismatched origin/logical_id/session/hashes/structured_decision/manifest/body rejected
    const badRequests = [
      ['wrong logical id', makeFixture(root, {
        deputy_controller: { ...fx.deputy, logical_controller_id: 'ctrl:Other:main' }
      }).request, 'ISOLATED_DEPUTY_LOGICAL_ID_MISMATCH_NO_WRITE'],
      ['session collision', makeFixture(root, {
        deputy_controller: { ...fx.deputy, session_id: ORIGIN_SESSION }
      }).request, 'ISOLATED_DEPUTY_SESSION_COLLISION_NO_WRITE'],
      ['missing origin', { ...fx.request, origin_controller: null }, 'ISOLATED_DEPUTY_ORIGIN_CONTROLLER_INVALID_NO_WRITE'],
      ['missing structured_decision', makeFixture(root, {
        structured_decision: null,
        decision_sha256: sha256('missing-decision')
      }).request, 'ISOLATED_DEPUTY_DECISION_REQUIRED_NO_WRITE'],
      ['decision hash mismatch', makeFixture(root, {
        decision_sha256: sha256('tampered-decision-sha')
      }).request, 'ISOLATED_DEPUTY_DECISION_SHA256_MISMATCH_NO_WRITE'],
      ['decision wrong deputy session', makeFixture(root, {
        structured_decision: {
          ...fx.structuredDecision,
          deputy_session_id: '11111111-1111-4111-8111-111111111111'
        }
      }).request, 'ISOLATED_DEPUTY_DECISION_CONTROLLER_MISMATCH_NO_WRITE'],
      ['decision wrong agy session proof', makeFixture(root, {
        structured_decision: {
          ...fx.structuredDecision,
          agy_session_proof: {
            ...fx.structuredDecision.agy_session_proof,
            session_id: ORIGIN_SESSION
          }
        }
      }).request, 'ISOLATED_DEPUTY_AGY_SESSION_MISMATCH_NO_WRITE'],
      ['decision stale agy session proof', makeFixture(root, {
        structured_decision: {
          ...fx.structuredDecision,
          agy_session_proof: {
            ...fx.structuredDecision.agy_session_proof,
            observed_at: '2026-12-29T21:40:00.000Z'
          }
        }
      }).request, 'ISOLATED_DEPUTY_AGY_SESSION_STALE_NO_SEND'],
      ['decision wrong manifest sha', makeFixture(root, {
        structured_decision: {
          ...fx.structuredDecision,
          runner_manifest_sha256: 'E'.repeat(64)
        }
      }).request, 'ISOLATED_DEPUTY_DECISION_HASH_MISMATCH_NO_WRITE'],
      ['body sha mismatch', { ...fx.request, body_sha256: sha256('tampered') }, 'ISOLATED_DEPUTY_BODY_SHA256_MISMATCH_NO_WRITE'],
      ['request sha mismatch', { ...fx.request, request_sha256: sha256('tampered') }, 'ISOLATED_DEPUTY_REQUEST_SHA256_MISMATCH_NO_WRITE'],
      ['stale decision at ingest', makeFixture(root, {
        task_token: 'DOT_INFRA_311_ISO_STALE_20261230_01',
        task_id: 'DOT-INFRA-311-ISO-STALE-20261230-01',
        decision_issued_at: '2026-12-29T21:00:00.000Z'
      }).request, 'ISOLATED_DEPUTY_DECISION_STALE_NO_SEND'],
      ['future decision at ingest', makeFixture(root, {
        task_token: 'DOT_INFRA_311_ISO_FUTURE_20261230_01',
        task_id: 'DOT-INFRA-311-ISO-FUTURE-20261230-01',
        decision_issued_at: '2026-12-29T22:10:00.000Z'
      }).request, 'ISOLATED_DEPUTY_DECISION_FUTURE_NO_SEND']
    ];
    // The invalid fixtures reuse the token; restore the accepted fixture's disk evidence.
    for (const [file, bytes] of publicFiles) fs.writeFileSync(file, bytes);
    for (const [label, badReq, expectedCode] of badRequests) {
      const res = ingestIsolatedDeputyRequest(badReq, { dataRoot: root, now: NOW_FN, ...(fx.publicAgy ? { publicAgyResponse: fx.publicAgy.publicAgyResponse, publicAgyEvidence: fx.publicAgy.evidence } : {}) });
      assert.equal(res.ok, false, label);
      assert.equal(res.code, expectedCode, label);
    }

    // 4. Tampered manifest or prompt rejected before preflight
    const tamperedManifestRes = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: { ...fx.manifest, purpose: 'Tampered manifest purpose after ingest.' },
      publicAgyResponse: fx.publicAgy.publicAgyResponse,
      publicAgyEvidence: fx.publicAgy.evidence,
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
      publicAgyResponse: fx.publicAgy.publicAgyResponse,
      publicAgyEvidence: fx.publicAgy.evidence,
      publicAgyResponse: fx.publicAgy.publicAgyResponse,
      publicAgyEvidence: fx.publicAgy.evidence,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not call runner'); }
    });
    assert.equal(tamperedBodyRes.ok, false);
    assert.equal(tamperedBodyRes.code, 'ISOLATED_DEPUTY_BODY_HASH_MISMATCH_NO_SEND');

    // 5. Origin identity / contradictory false-idle / isolated quiescence / quota / controlState / late decision rejections in admission
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          origin_proof: {
            ...fx.switchEvidence.origin_proof,
            idle: true,
            quiescent: true,
            status: 'ACTIVE'
          }
        },
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DEPUTY_CONTRADICTORY_ORIGIN_STATE_NO_SEND'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          origin_proof: { ...fx.switchEvidence.origin_proof, observed_at: '2026-12-29T21:40:00.000Z' }
        },
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DEPUTY_ORIGIN_OBSERVATION_STALE_NO_SEND'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          origin_proof: { ...fx.switchEvidence.origin_proof, session_id: DEPUTY_SESSION }
        },
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DEPUTY_ORIGIN_IDENTITY_MISMATCH_NO_SEND'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: {
          ...fx.switchEvidence,
          origin_proof: null
        },
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DEPUTY_ORIGIN_PROOF_REQUIRED_NO_SEND'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: fx.switchEvidence,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DATA_ROOT_REQUIRED_NO_SEND'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: makeSwitchEvidence({ origin: fx.origin, dataRoot: root, targetWorkspace: root, weeklyPct: 45, fiveHourPct: 80 }),
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'AGY_GEMINI_WEEKLY_RESERVE_PROTECTED'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: makeSwitchEvidence({ origin: fx.origin, dataRoot: root, targetWorkspace: root, weeklyPct: 60, fiveHourPct: 0 }),
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'AGY_GEMINI_5H_QUOTA_EXHAUSTED'
    );
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: { ...fx.switchEvidence, observations: [] },
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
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
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_DEPUTY_CONTROL_STATE_CONFLICT_NO_SEND'
    );
    // Late send check (decision issued 10m ago)
    const lateNow = () => new Date('2026-12-29T22:10:00.000Z');
    const lateSwitch = makeSwitchEvidence({ origin: fx.origin, dataRoot: root, targetWorkspace: root, obsAt: '2026-12-29T22:09:00.000Z' });
    assert.equal(
      verifyIsolatedDeputyAdmission({
        request: fx.request,
        switchEvidence: lateSwitch,
        dataRoot: root,
        targetWorkspace: root,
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
    registerIsolatedHooks(root, fxPre.request.task_token);
    const accPre = ingestFixtureRequest(fxPre, root);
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
    registerIsolatedHooks(root, fxMis.request.task_token);
    const accMis = ingestFixtureRequest(fxMis, root);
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
    const accInt = ingestFixtureRequest(fxInt, root);
    const startedIntent = beginIsolatedDeputyDispatch(accInt.message_id, {
      dataRoot: root,
      now: NOW_FN,
      authSnapshot: {
        quota_decision_code: 'AGY_GEMINI_WORKER_DISPATCH_ALLOWED',
        origin_proof_sha256: sha256(JSON.stringify(fxInt.switchEvidence.origin_proof)),
        receiver_proof_sha256: sha256(JSON.stringify(fxInt.switchEvidence.origin_proof)),
        isolated_quiescence_verified: true,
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
      publicAgyResponse: fxInt.publicAgy.publicAgyResponse,
      publicAgyEvidence: fxInt.publicAgy.evidence,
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
    registerIsolatedHooks(root, fxMiss.request.task_token);
    const accMiss = ingestFixtureRequest(fxMiss, root);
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
    const accepted = ingestFixtureRequest(fx, root);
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
    registerIsolatedHooks(root, fx.request.task_token);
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

test('negative isolated target/lease quiescence checks reject active leases, workspace locks, maintenance drain, and active runtime sends', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_LEASE_20261229_07',
      task_id: 'DOT-INFRA-311-ISO-LEASE-20261229-07',
      plan_token: 'DOT_INFRA_311_ISO_LEASE_PLAN_20261229_07',
      request_id: 'DOT_ISO_REQ_20261229_0007'
    });
    const accepted = ingestFixtureRequest(fx, root);
    assert.equal(accepted.ok, true);

    // 1. Active pool lease on targetWorkspace blocks admission and dispatch before Runner
    const leaseFile = path.join(root, 'state', 'worker-pool', 'leases', 'main-cursor-1.json');
    fs.mkdirSync(path.dirname(leaseFile), { recursive: true });
    fs.writeFileSync(leaseFile, JSON.stringify({
      schema_version: 1,
      state: 'ACTIVE',
      lease_epoch: 1,
      worker_id: 'main-cursor-1',
      workspace_id: 'main',
      workspace_path: root,
      task_token: 'DOT_OTHER_ACTIVE_TASK_20261229_01',
      task_id: 'DOT-OTHER-ACTIVE-TASK-20261229-01'
    }), 'utf8');
    const activeLeaseRes = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      runRunnerFn: () => { throw new Error('must not call runner when isolated lease active'); }
    });
    assert.equal(activeLeaseRes.ok, false);
    assert.equal(activeLeaseRes.code, 'ISOLATED_TARGET_LEASE_NOT_QUIESCENT_NO_SEND');
    fs.rmSync(leaseFile, { force: true });

    // 2. Workspace lock on targetWorkspace blocks admission
    const lockFile = path.join(root, 'state', 'worker-pool', 'workspace-locks', 'main.json');
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({
      schema_version: 1,
      workspace_path: root,
      worker_id: 'main-cursor-1',
      task_token: 'DOT_OTHER_LOCKED_TASK_20261229_01',
      lease_epoch: 1
    }), 'utf8');
    assert.equal(
      verifyIsolatedTargetQuiescence({
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        publicAgyResponse: fx.publicAgy.publicAgyResponse,
        publicAgyEvidence: fx.publicAgy.evidence
      }).code,
      'ISOLATED_TARGET_WORKSPACE_LOCKED_NO_SEND'
    );
    fs.rmSync(lockFile, { force: true });

    // 3. Corrupt pool lease fails closed
    fs.writeFileSync(leaseFile, '{corrupt', 'utf8');
    assert.equal(
      verifyIsolatedTargetQuiescence({ dataRoot: root, targetWorkspace: root, now: NOW_FN }).code,
      'ISOLATED_POOL_STATE_UNREADABLE_NO_SEND'
    );
    fs.rmSync(leaseFile, { force: true });

    // 4. Active runtime send record in isolatedRoot blocks admission
    const rtFile = path.join(root, 'state', 'dispatch-auto-runtime', 'DOT_OTHER_RUNNING_20261229_01.json');
    fs.mkdirSync(path.dirname(rtFile), { recursive: true });
    fs.writeFileSync(rtFile, JSON.stringify({
      schema_version: 1,
      task_token: 'DOT_OTHER_RUNNING_20261229_01',
      task_id: 'DOT-OTHER-RUNNING-20261229-01',
      status: 'RUNNER_RUNNING',
      no_retry: true
    }), 'utf8');
    assert.equal(
      verifyIsolatedTargetQuiescence({ dataRoot: root, targetWorkspace: root, now: NOW_FN }).code,
      'ISOLATED_TARGET_ACTIVE_SEND_NO_SEND'
    );
    fs.rmSync(rtFile, { force: true });

    // 5. Maintenance draining state in isolatedRoot blocks admission
    const maint = runtimeQuiescence.begin(root, { reason: 'TEST_DRAIN', now: NOW_FN });
    assert.equal(
      verifyIsolatedTargetQuiescence({ dataRoot: root, targetWorkspace: root, now: NOW_FN }).code,
      'ISOLATED_RUNTIME_QUIESCING_NO_SEND'
    );
    runtimeQuiescence.resume(root, maint.maintenance_id, { now: NOW_FN });

    // 6. Held admission lock in isolatedRoot blocks admission
    const admLease = runtimeQuiescence.acquireAdmission(root, 'test-busy-op');
    try {
      assert.equal(
        verifyIsolatedTargetQuiescence({ dataRoot: root, targetWorkspace: root, now: NOW_FN }).code,
        'ISOLATED_ADMISSION_LOCK_BUSY_NO_SEND'
      );
    } finally {
      admLease.release();
    }

    // 7. Mismatched / stale switchEvidence.isolated_quiescence blocks admission
    assert.equal(
      verifyIsolatedTargetQuiescence({
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        isolatedQuiescenceEvidence: {
          data_root: path.join(root, 'other-root'),
          target_workspace: root,
          quiescent: true,
          observed_at: OBS_ISO
        }
      }).code,
      'ISOLATED_QUIESCENCE_DATA_ROOT_MISMATCH_NO_SEND'
    );
    assert.equal(
      verifyIsolatedTargetQuiescence({
        dataRoot: root,
        targetWorkspace: root,
        now: NOW_FN,
        isolatedQuiescenceEvidence: {
          data_root: root,
          target_workspace: root,
          quiescent: true,
          observed_at: '2026-12-29T21:40:00.000Z'
        }
      }).code,
      'ISOLATED_QUIESCENCE_STALE_NO_SEND'
    );
  });
});

test('production HANDOVER_COMMITTED and RESET_VERIFIED_RETURN gates remain unchanged and strict', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_PROD_GATE_20261229_08',
      task_id: 'DOT-INFRA-311-PROD-GATE-20261229-08',
      plan_token: 'DOT_INFRA_311_PROD_PLAN_20261229_08',
      request_id: 'DOT_PROD_GATE_REQ_20261229_08'
    });

    // 1. Non-isolated agy-cli manifest still requires HANDOVER_COMMITTED control record
    const nonIsoManifest = parseManifest(JSON.stringify(fx.manifest), fx.manifest.task_token);
    const nonIsoEnv = contract(nonIsoManifest, fx.body, { root });
    assert.throws(
      () => assertControllerDispatchAuthorized(root, nonIsoManifest, nonIsoEnv, { now: NOW_FN }),
      /AGY_CONTROLLER_CONTROL_RECORD_REQUIRED_NO_SEND/
    );

    // 2. Commit a real HANDOVER_COMMITTED control record in isolated test root and verify
    //    production gate still rejects active (non-idle) Codex origin and non-quiescent boundary
    const handoverRecord = {
      schema_version: 1,
      project_id: 'Multiagent_Loop',
      logical_controller_id: fx.origin.logical_controller_id,
      handover_epoch: 1,
      boundary_kind: 'QUOTA_SAFE_PAUSE',
      origin_controller: fx.origin,
      from_controller: fx.origin,
      to_controller: fx.deputy,
      control_plane: {
        state: 'HANDOVER_COMMITTED',
        acting_epoch: 1,
        acting_controller: fx.deputy,
        active_controllers_count: 1,
        no_retry: true
      },
      task_refs: [],
      plan_refs: [],
      artifact_refs: [],
      unknown_states: [],
      in_flight_checks: {
        active_send_intent: false,
        active_build_intent: false,
        active_turn: false,
        simultaneous_controllers: false
      },
      receiver_verified: true,
      receiver_proof: {
        verified: true,
        source: 'AGY_CLI_SESSION_PROBE',
        logical_controller_id: fx.deputy.logical_controller_id,
        client_kind: 'agy-cli',
        session_id: fx.deputy.session_id,
        observed_at: OBS_ISO,
        idle: true,
        quiescent: true
      },
      quota_evidence_ref: 'CODEX_WEEKLY_EXHAUSTED',
      reset_verified: false,
      original_task_evidence_untouched: true,
      reason_code: 'CODEX_WEEKLY_QUOTA_TRIGGERED_HANDOVER',
      recorded_at: OBS_ISO
    };
    const handoverCommit = commitControllerHandover(handoverRecord, {
      dataRoot: root,
      now: NOW_FN,
      quotaInput: {
        action: 'EVALUATE_HANDOVER',
        observations: [
          {
            source: 'CODEX_USAGE_REPORT',
            client_kind: 'codex',
            window: 'weekly',
            observed_at: OBS_ISO,
            remaining_pct: 5,
            exhausted: false
          },
          ...fx.switchEvidence.observations
        ]
      }
    });
    assert.equal(handoverCommit.ok, true);
    assert.equal(handoverCommit.code, 'CONTROLLER_HANDOVER_COMMITTED');

    // Non-isolated AGY dispatch with active_turn: true still rejected by production SafeBoundary
    assert.throws(
      () => assertControllerDispatchAuthorized(root, nonIsoManifest, nonIsoEnv, { now: NOW_FN }),
      /SAFE_BOUNDARY_NOT_QUIESCENT_NO_HANDOVER/
    );

    // Non-isolated AGY dispatch with quiescent in_flight_checks but active (idle: false) origin still rejected
    const activeOriginProdManifest = parseManifest(JSON.stringify({
      ...fx.manifest,
      controller_switch_evidence: {
        ...fx.switchEvidence,
        in_flight_checks: {
          active_send_intent: false,
          active_build_intent: false,
          active_turn: false,
          simultaneous_controllers: false
        },
        receiver_proof: {
          verified: true,
          source: 'CODEX_APP_READ_THREAD',
          logical_controller_id: fx.origin.logical_controller_id,
          client_kind: 'codex',
          session_id: fx.origin.session_id,
          observed_at: OBS_ISO,
          idle: false,
          quiescent: false
        }
      }
    }), fx.manifest.task_token);
    const activeOriginProdEnv = contract(activeOriginProdManifest, fx.body, { root });
    assert.throws(
      () => assertControllerDispatchAuthorized(root, activeOriginProdManifest, activeOriginProdEnv, { now: NOW_FN }),
      /RECEIVER_NOT_QUIESCENT_NO_SWITCH/
    );

    // 3. Return gate remains unchanged: unverified reset (codex weekly <= 10%) is rejected
    const badReturn = commitControllerReturn({
      ...handoverRecord,
      handover_epoch: 2,
      boundary_kind: 'RESET_VERIFIED_RETURN',
      from_controller: fx.deputy,
      to_controller: fx.origin,
      control_plane: {
        state: 'RETURN_COMMITTED',
        acting_epoch: 2,
        acting_controller: fx.origin,
        active_controllers_count: 1,
        no_retry: true
      },
      receiver_proof: {
        verified: true,
        source: 'CODEX_APP_READ_THREAD',
        logical_controller_id: fx.origin.logical_controller_id,
        client_kind: 'codex',
        session_id: fx.origin.session_id,
        observed_at: NOW_ISO,
        idle: true,
        quiescent: true
      },
      reset_verified: true,
      reason_code: 'CODEX_RESET_VERIFIED',
      recorded_at: NOW_ISO
    }, {
      dataRoot: root,
      now: NOW_FN,
      quotaInput: {
        action: 'EVALUATE_RETURN_TO_ORIGIN',
        observations: [
          {
            source: 'CODEX_USAGE_REPORT',
            client_kind: 'codex',
            window: 'weekly',
            observed_at: '2026-12-29T21:59:00.000Z',
            remaining_pct: 5,
            exhausted: false
          }
        ]
      }
    });
    assert.equal(badReturn.ok, false);
    assert.equal(badReturn.code, 'CODEX_WEEKLY_QUOTA_NOT_RESET_NO_RETURN');
  });
});

test('dispatchIsolatedDeputyTask fails closed before preflight/INTENT when isolated GUI hook registration is missing, stale, production, or unpinned', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_HOOK_PRE_20261230_09',
      task_id: 'DOT-INFRA-311-HOOK-PRE-20261230-09',
      plan_token: 'DOT_INFRA_311_HOOK_PRE_PLAN_20261230_09',
      request_id: 'DOT_ISO_REQ_20261230_0009'
    });
    const accepted = ingestFixtureRequest(fx, root);
    assert.equal(accepted.ok, true);

    const assertBlockedBeforePreflight = async (expectedCode, extraOpts = {}) => {
      const res = await dispatchIsolatedDeputyTask({
        messageId: accepted.message_id,
        dataRoot: root,
        manifest: fx.manifest,
        promptBody: fx.body,
        switchEvidence: fx.switchEvidence,
        execute: true,
        now: NOW_FN,
        runRunnerFn: () => { throw new Error('must not run preflight or dispatch when hook registration is invalid'); },
        ...extraOpts
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, expectedCode);
      assert.equal(res.stage, 'HOOK_REGISTRATION_INVALID_NO_SEND');
      assert.equal(res.no_retry, true);
      assert.equal(
        readIsolatedDeputyDispatch(accepted.message_id, { dataRoot: root }).record.delivery_state,
        'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT'
      );
    };

    // 1. Missing .cursor/hooks.json
    await assertBlockedBeforePreflight('WAKE_HOOK_CONFIG_UNAVAILABLE');

    // 2. Un-isolated production hook command
    const adapterPath = path.join(CODE_ROOT, 'src', 'watchers', 'cursor-lifecycle-hook.js');
    fs.mkdirSync(path.join(root, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cursor', 'hooks.json'), JSON.stringify({
      version: 1,
      hooks: {
        afterAgentResponse: [{ command: `node "${adapterPath}"`, timeout: 720 }],
        stop: [{ command: `node "${adapterPath}"`, timeout: 720 }],
        sessionEnd: [{ command: `node "${adapterPath}"`, timeout: 720 }]
      }
    }), 'utf8');
    await assertBlockedBeforePreflight('ISOLATED_HOOK_LAUNCH_ARGS_REQUIRED_NO_SEND');

    // 3. Production DATA_ROOT in isolated hook command
    const prodRoot = path.join(os.homedir(), '.cursor', 'controller-loop');
    const prodCmd = `node "${adapterPath}" --isolated-data-root "${prodRoot}" --isolated-workspace "${root}" --isolated-task-token "${fx.request.task_token}"`;
    fs.writeFileSync(path.join(root, '.cursor', 'hooks.json'), JSON.stringify({
      version: 1,
      hooks: {
        afterAgentResponse: [{ command: prodCmd, timeout: 720 }],
        stop: [{ command: prodCmd, timeout: 720 }],
        sessionEnd: [{ command: prodCmd, timeout: 720 }]
      }
    }), 'utf8');
    await assertBlockedBeforePreflight('ISOLATED_HOOK_PRODUCTION_ROOT_FORBIDDEN_NO_SEND');

    // 4. Stale task_token in isolated hook command
    registerIsolatedHooks(root, 'DOT_STALE_TASK_TOKEN_20261230_00');
    await assertBlockedBeforePreflight('ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');

    // 5. Pinned runtime failure when requirePinnedRuntime is true
    registerIsolatedHooks(root, fx.request.task_token);
    await assertBlockedBeforePreflight('HOOK_RUNTIME_NOT_RELEASED', {
      requirePinnedRuntime: true,
      verifyPinnedRuntimeFn: () => { throw Error('HOOK_RUNTIME_NOT_RELEASED'); }
    });
  });
});

test('public AGY decision binding: valid disk journal accepted without verified flag; missing, truncated, or non-public evidence fails closed', async () => {
  await withIsolatedRootAndWorkspace(async (root) => {
    const missingVerifiedFx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_PUB_20261230_01',
      task_id: 'DOT-INFRA-311-ISO-PUB-20261230-01',
      request_id: 'DOT_ISO_REQ_20261230_0101'
    });
    delete missingVerifiedFx.structuredDecision.agy_session_proof.verified;
    missingVerifiedFx.request.decision_sha256 = computeIsolatedDecisionSha256(missingVerifiedFx.structuredDecision);
    missingVerifiedFx.request.request_sha256 = computeIsolatedDeputyRequestSha256(missingVerifiedFx.request);
    const accepted = ingestIsolatedDeputyRequest(missingVerifiedFx.request, { dataRoot: root, now: NOW_FN });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.code, 'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT');

    const assertFailClosed = (result) => {
      assert.equal(result.ok, false);
      assert.equal(result.no_send, true);
    };

    const missingFx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_PUB_20261230_02',
      task_id: 'DOT-INFRA-311-ISO-PUB-20261230-02',
      request_id: 'DOT_ISO_REQ_20261230_0102'
    });
    fs.unlinkSync(path.join(root, 'state', 'agy-cli', missingFx.request.task_token + '.agent.json'));
    assertFailClosed(ingestIsolatedDeputyRequest(missingFx.request, { dataRoot: root, now: NOW_FN }));

    const truncatedFx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_PUB_20261230_03',
      task_id: 'DOT-INFRA-311-ISO-PUB-20261230-03',
      request_id: 'DOT_ISO_REQ_20261230_0103'
    });
    const truncatedEventsFile = path.join(root, 'state', 'agy-cli', truncatedFx.request.task_token + '.agent.events.jsonl');
    const truncatedLines = fs.readFileSync(truncatedEventsFile, 'utf8').split(/\r?\n/).filter((line) => line.trim().length > 0);
    fs.writeFileSync(truncatedEventsFile, truncatedLines[0] + '\n', 'utf8');
    assertFailClosed(ingestIsolatedDeputyRequest(truncatedFx.request, { dataRoot: root, now: NOW_FN }));

    const nonPublicFx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_ISO_PUB_20261230_04',
      task_id: 'DOT-INFRA-311-ISO-PUB-20261230-04',
      request_id: 'DOT_ISO_REQ_20261230_0104'
    });
    const nonPublicJournalFile = path.join(root, 'state', 'agy-cli', nonPublicFx.request.task_token + '.agent.json');
    const nonPublicJournal = JSON.parse(fs.readFileSync(nonPublicJournalFile, 'utf8'));
    nonPublicJournal.redacted = true;
    fs.writeFileSync(nonPublicJournalFile, JSON.stringify(nonPublicJournal, null, 2) + '\n', 'utf8');
    assertFailClosed(ingestIsolatedDeputyRequest(nonPublicFx.request, { dataRoot: root, now: NOW_FN }));
  });
});

function makeSyntheticProvisionRuntimeRepo(t) {
  const cp = require('node:child_process');
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'iso-deputy-rt-')));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const watchersDir = path.join(repo, 'src', 'watchers');
  fs.mkdirSync(watchersDir, { recursive: true });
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

function setupPoolAndLeaseForProvision(root, { taskToken, taskId, workerId = 'main-cursor-1', leaseEpoch = 3 }) {
  const poolStore = require('../../src/core/worker-pool-store.js');
  const identitySha = sha256(taskToken + '|' + workerId);
  fs.mkdirSync(path.dirname(poolStore.configPath(root)), { recursive: true });
  fs.writeFileSync(poolStore.configPath(root), JSON.stringify({
    schema_version: 1,
    capacity: 1,
    resources: [{
      worker_id: workerId,
      project_id: 'Multiagent_Loop',
      workspace_id: 'main',
      workspace_path: root,
      controller_id: ORIGIN_SESSION,
      executor: 'cursor',
      browser_key: 'edge-main',
      target_key: 'cursor-main',
      slot_id: 'slot-1',
      cdp_host: '127.0.0.1',
      cdp_port: 9222
    }]
  }, null, 2) + '\n', 'utf8');
  const leaseFile = path.join(root, 'state', 'worker-pool', 'leases', workerId + '.json');
  fs.mkdirSync(path.dirname(leaseFile), { recursive: true });
  const lease = {
    schema_version: 1,
    state: 'ACTIVE',
    lease_epoch: leaseEpoch,
    worker_id: workerId,
    project_id: 'Multiagent_Loop',
    workspace_id: 'main',
    workspace_path: root,
    controller_id: ORIGIN_SESSION,
    executor: 'cursor',
    browser_key: 'edge-main',
    target_key: 'cursor-main',
    window_id: 'win-100',
    cdp_page_id: 'page-200',
    task_id: taskId,
    task_token: taskToken,
    identity_sha256: identitySha,
    acquired_at: OBS_ISO
  };
  fs.writeFileSync(leaseFile, JSON.stringify(lease, null, 2) + '\n', 'utf8');
  return { workerId, leaseEpoch, identitySha, leaseFile, lease };
}

test('provisionIsolatedDeputyHookBinding provisions idempotently without Runner writes and dispatchIsolatedDeputyTask enforces registration SHA cross-check', async (t) => {
  const { provisionIsolatedDeputyHookBinding } = require('../../src/dispatch/shadow-controller-worker-adapter.js');
  const rt = makeSyntheticProvisionRuntimeRepo(t);
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_PROV_ADP_20261230_01',
      task_id: 'DOT-INFRA-311-PROV-ADP-20261230-01',
      plan_token: 'DOT_INFRA_311_PROV_ADP_PLAN_20261230_01',
      request_id: 'DOT_ISO_REQ_20261230_0201',
      manifestOverrides: { worker_id: 'main-cursor-1' }
    });
    const pool = setupPoolAndLeaseForProvision(root, {
      taskToken: fx.request.task_token,
      taskId: fx.request.task_id
    });
    const accepted = ingestFixtureRequest(fx, root);
    assert.equal(accepted.ok, true);

    const provRes = provisionIsolatedDeputyHookBinding({
      provision: true,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: pool.identitySha,
      leaseEpoch: pool.leaseEpoch,
      browserKey: 'edge-main',
      targetKey: 'cursor-main',
      windowId: 'win-100',
      cdpPageId: 'page-200',
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(provRes.ok, true);
    assert.equal(provRes.code, 'ISOLATED_HOOK_PROVISIONED');
    assert.equal(provRes.created, true);
    assert.equal(provRes.callback_verified, false);
    assert.equal(provRes.real_cursor_receipt_claimed, false);
    assert.equal(
      readIsolatedDeputyDispatch(accepted.message_id, { dataRoot: root }).record.delivery_state,
      'ISOLATED_DEPUTY_ACCEPTED_NOT_SENT'
    );
    assert.equal(fs.existsSync(path.join(root, 'dispatch-plans', fx.request.task_token + '.json')), false);
    assert.equal(fs.existsSync(path.join(root, 'dispatch-prompts', fx.request.task_token + '.md')), false);

    // Idempotent second provision
    const provReplay = provisionIsolatedDeputyHookBinding({
      provision: true,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: pool.identitySha,
      leaseEpoch: pool.leaseEpoch,
      browserKey: 'edge-main',
      targetKey: 'cursor-main',
      windowId: 'win-100',
      cdpPageId: 'page-200',
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(provReplay.ok, true);
    assert.equal(provReplay.code, 'ISOLATED_HOOK_ALREADY_PROVISIONED');
    assert.equal(provReplay.idempotent, true);
    assert.equal(provReplay.callback_verified, false);
    assert.equal(provReplay.real_cursor_receipt_claimed, false);

    // Settle lease before Runner dispatch quiescence check
    // The supported pool release removes the lease; SETTLED is not a pool lease state.
    fs.unlinkSync(pool.leaseFile);

    // Removing --isolated-registration-sha256 from hooks.json fails closed when requireHookRegistration is true
    const hooksFile = path.join(root, '.cursor', 'hooks.json');
    const savedHooks = fs.readFileSync(hooksFile, 'utf8');
    fs.writeFileSync(hooksFile, JSON.stringify(
      isolatedBinding.buildIsolatedHookConfig(rt.adapter, {
        dataRoot: root,
        workspace: root,
        taskToken: fx.request.task_token
      }),
      null,
      2
    ) + '\n', 'utf8');
    const missingShaDispatch = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      requireHookRegistration: true,
      runRunnerFn: () => { throw new Error('must not run preflight when hooks.json omits registrationSha256'); }
    });
    assert.equal(missingShaDispatch.ok, false);
    assert.equal(missingShaDispatch.code, 'ISOLATED_HOOK_CONFIG_MISMATCH_NO_SEND');
    assert.equal(missingShaDispatch.stage, 'HOOK_REGISTRATION_INVALID_NO_SEND');
    fs.writeFileSync(hooksFile, savedHooks, 'utf8');

    // Normal read-only preflight failure never writes or alters hook registration
    const preFail = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      requireHookRegistration: true,
      runRunnerFn: ({ action }) => {
        assert.equal(action, 'preflight');
        return { ok: false, stage: 'PREFLIGHT', code: 'PRIMARY_CDP_UNAVAILABLE' };
      }
    });
    assert.equal(preFail.ok, false);
    assert.equal(preFail.stage, 'PREFLIGHT_FAILED_NO_SEND');
    assert.equal(fs.readFileSync(hooksFile, 'utf8'), savedHooks);

    // Full dispatch with provisioned hook & requireHookRegistration: true succeeds cleanly
    const dispOk = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      requireHookRegistration: true,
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
    assert.equal(dispOk.ok, true);
    assert.equal(dispOk.code, 'ISOLATED_DEPUTY_DISPATCHED_RECEIPT_BOUND');
    assert.equal(dispOk.recipient_received, false);
    assert.equal(dispOk.production_handover_committed, false);
  });
});

test('provisionIsolatedDeputyHookBinding and dispatchIsolatedDeputyTask fail closed on opt-out, caller claims, unsupported Cursor Luna model, unsafe hook merge, and missing registration', async (t) => {
  const { provisionIsolatedDeputyHookBinding } = require('../../src/dispatch/shadow-controller-worker-adapter.js');
  const rt = makeSyntheticProvisionRuntimeRepo(t);
  await withIsolatedRootAndWorkspace(async (root) => {
    const fx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_PROV_NEG_20261230_02',
      task_id: 'DOT-INFRA-311-PROV-NEG-20261230-02',
      plan_token: 'DOT_INFRA_311_PROV_NEG_PLAN_20261230_02',
      request_id: 'DOT_ISO_REQ_20261230_0202',
      manifestOverrides: { worker_id: 'main-cursor-1' }
    });
    const pool = setupPoolAndLeaseForProvision(root, {
      taskToken: fx.request.task_token,
      taskId: fx.request.task_id
    });
    const accepted = ingestFixtureRequest(fx, root);
    assert.equal(accepted.ok, true);

    // 1. provision !== true rejected
    const noOpt = provisionIsolatedDeputyHookBinding({
      provision: false,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: pool.identitySha,
      leaseEpoch: pool.leaseEpoch,
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(noOpt.ok, false);
    assert.equal(noOpt.code, 'ISOLATED_HOOK_PROVISION_OPT_IN_REQUIRED_NO_SEND');
    assert.equal(fs.existsSync(path.join(root, '.cursor', 'hooks.json')), false);

    // 2. Caller-claimed callback fields rejected
    const claimAttempt = provisionIsolatedDeputyHookBinding({
      provision: true,
      callback_verified: true,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: pool.identitySha,
      leaseEpoch: pool.leaseEpoch,
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(claimAttempt.ok, false);
    assert.equal(claimAttempt.code, 'ISOLATED_HOOK_CALLER_CLAIM_FORBIDDEN_NO_SEND');

    // 3. Unsupported GPT-6 Luna High stays rejected (no Sol/Max/XHigh substitution or slug guessing)
    const lunaFx = makeFixture(root, {
      task_token: 'DOT_INFRA_311_LUNA_REJ_20261230_03',
      task_id: 'DOT-INFRA-311-LUNA-REJ-20261230-03',
      plan_token: 'DOT_INFRA_311_LUNA_REJ_PLAN_20261230_03',
      request_id: 'DOT_ISO_REQ_20261230_0203',
      manifestOverrides: {
        worker_id: 'main-cursor-1',
        model_profile: { model: 'GPT-6 Luna', context: '272K', reasoning: 'High', fast: false }
      }
    });
    const acceptedLuna = ingestFixtureRequest(lunaFx, root);
    assert.equal(acceptedLuna.ok, true);
    const lunaRes = provisionIsolatedDeputyHookBinding({
      provision: true,
      messageId: acceptedLuna.message_id,
      dataRoot: root,
      manifest: lunaFx.manifest,
      promptBody: lunaFx.body,
      switchEvidence: lunaFx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: sha256(lunaFx.request.task_token + '|' + pool.workerId),
      leaseEpoch: pool.leaseEpoch,
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(lunaRes.ok, false);
    assert.equal(lunaRes.code, 'MODEL_PROFILE_UNSUPPORTED');
    assert.equal(fs.existsSync(path.join(root, '.cursor', 'hooks.json')), false);

    // 4. Existing user hooks in .cursor/hooks.json rejected with zero overwrite
    const hooksFile = path.join(root, '.cursor', 'hooks.json');
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
    const userHooks = JSON.stringify({
      version: 1,
      hooks: { beforeShellExecution: [{ command: 'node "./keep-me.js"', timeout: 60 }] }
    }, null, 2) + '\n';
    fs.writeFileSync(hooksFile, userHooks, 'utf8');
    const mergeRej = provisionIsolatedDeputyHookBinding({
      provision: true,
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      workerId: pool.workerId,
      identitySha256: pool.identitySha,
      leaseEpoch: pool.leaseEpoch,
      browserKey: 'edge-main',
      targetKey: 'cursor-main',
      windowId: 'win-100',
      cdpPageId: 'page-200',
      runtimeRoot: rt.repo,
      runtimeCommit: rt.commit,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      now: NOW_FN
    });
    assert.equal(mergeRej.ok, false);
    assert.equal(mergeRej.code, 'ISOLATED_HOOK_CONFIG_UNSAFE_MERGE_NO_SEND');
    assert.equal(fs.readFileSync(hooksFile, 'utf8'), userHooks);
    assert.equal(fs.existsSync(isolatedBinding.registrationPath(root, fx.request.task_token)), false);

    // 5. dispatchIsolatedDeputyTask with requireHookRegistration: true fails closed when registration is missing
    fs.unlinkSync(pool.leaseFile);
    fs.writeFileSync(hooksFile, JSON.stringify(
      isolatedBinding.buildIsolatedHookConfig(rt.adapter, {
        dataRoot: root,
        workspace: root,
        taskToken: fx.request.task_token
      }),
      null,
      2
    ) + '\n', 'utf8');
    const noRegDisp = await dispatchIsolatedDeputyTask({
      messageId: accepted.message_id,
      dataRoot: root,
      manifest: fx.manifest,
      promptBody: fx.body,
      switchEvidence: fx.switchEvidence,
      execute: true,
      now: NOW_FN,
      hookAdapter: rt.adapter,
      trustedRepo: rt.repo,
      requireHookRegistration: true,
      runRunnerFn: () => { throw new Error('must not run without registration when requireHookRegistration is true'); }
    });
    assert.equal(noRegDisp.ok, false);
    assert.equal(noRegDisp.code, 'ISOLATED_HOOK_REGISTRATION_MISSING_NO_SEND');
    assert.equal(noRegDisp.stage, 'HOOK_REGISTRATION_INVALID_NO_SEND');
    assert.equal(fs.existsSync(isolatedBinding.registrationPath(root, fx.request.task_token)), false);
  });
});
