'use strict';
/**
 * mal-lifecycle-replay.test.js
 * ---------------------------------------------------------------------------
 * Pure synthetic replay tests for Issue #359 (MAL lifecycle baseline).
 *
 * IMPORTANT: Every case in `tests/fixtures/mal-lifecycle-cases.json` is a
 * sanitized synthetic fixture (`synthetic: true`, `live_reproduced: false`).
 * These tests do NOT touch DATA_ROOT, TRACE_ROOT, PROJECTS_ROOT, shared
 * services, or real historical records, and MUST NOT be reported as live
 * historical replays.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tsm = require('../../src/core/task-state-machine.js');
const agyContract = require('../../src/core/agy-cli-contract.js');
const agyRecovery = require('../../src/core/agy-public-plan-recovery.js');
const preSubmit = require('../../src/core/pre-submit-dispatch-stop.js');
const planProof = require('../../src/core/plan-artifact-proof.js');
const firstHook = require('../../src/core/first-hook-profile.js');
const reviewedPlan = require('../../src/core/reviewed-plan-evidence.js');
const pool = require('../../src/core/worker-resource-pool.js');
const ctrlIdentity = require('../../src/core/controller-client-identity.js');
const scopePolicy = require('../../src/core/scope-policy.js');

const FIXTURE_PATH = path.resolve(__dirname, '..', 'fixtures', 'mal-lifecycle-cases.json');
const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

function findCase(id) {
  return [...fixture.cases, ...fixture.manual_takeover_cases].find((c) => c.case_id === id);
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

test('[synthetic-replay] fixture schema enforces synthetic-only honesty and >= 12 cases with separate manual takeover', () => {
  assert.equal(fixture.schema_version, 1);
  assert.equal(fixture.issue_ref, '#359');
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.live_replay_claim, false);
  assert.ok(Array.isArray(fixture.cases));
  assert.ok(Array.isArray(fixture.manual_takeover_cases));
  assert.ok(fixture.manual_takeover_cases.length >= 1, 'manual takeover cases must be listed separately');
  const all = [...fixture.cases, ...fixture.manual_takeover_cases];
  assert.ok(all.length >= 12, 'fixture must contain at least 12 cases');
  const required = [
    'case_id', 'short_ref', 'category', 'synthetic', 'live_reproduced',
    'stage', 'expected_behavior', 'actual_behavior', 'evidence_level',
    'source_refs', 'fixed_in_code', 'reproduced_in_replay', 'module_refs',
    'synthetic_input', 'expected_verdict'
  ];
  for (const entry of all) {
    for (const key of required) {
      assert.ok(Object.hasOwn(entry, key), `missing field ${key} in ${entry.case_id}`);
    }
    assert.equal(entry.synthetic, true, `${entry.case_id} must be marked synthetic`);
    assert.equal(entry.live_reproduced, false, `${entry.case_id} must not claim live reproduction`);
    assert.ok(Array.isArray(entry.source_refs) && entry.source_refs.length > 0);
  }
  assert.ok(fixture.manual_takeover_cases.every((c) => c.category === 'MANUAL_TAKEOVER'));
});

test('[synthetic-replay] CASE-01 (0610): AGY read_file denied with exit 0 stays TOOL_ERROR and non-recoverable', () => {
  const c = findCase('CASE-01-0610-AGY-READ-FILE-DENIED-EXIT0');
  const conv = '11111111-1111-4111-8111-111111111111';
  const parsed = [
    agyContract.parseStreamJsonLine(JSON.stringify({
      type: 'init',
      conversation_id: conv,
      model: c.synthetic_input.model
    }), { seq: 1 }),
    agyContract.parseStreamJsonLine(JSON.stringify({
      type: 'step_update',
      conversation_id: conv,
      step_index: 0,
      step_type: 'tool',
      tool_name: c.synthetic_input.tool_name,
      state: 'ERROR',
      is_error: true,
      tool_info: { error: { type: 'PERMISSION_DENIED', code: c.synthetic_input.tool_error_code } }
    }), { seq: 2 }),
    agyContract.parseStreamJsonLine(JSON.stringify({
      type: 'result',
      conversation_id: conv,
      status: 'SUCCESS',
      is_error: false,
      response: c.synthetic_input.response_text
    }), { seq: 3 })
  ].filter(Boolean);
  const reduced = agyContract.reduceStreamEvents(parsed, {
    requestedModel: c.synthetic_input.model,
    taskToken: 'SYNTH_TASK_TOKEN_0610_TEST',
    planToken: 'SYNTH_PLAN_TOKEN_0610_TEST',
    phase: 'plan'
  });
  const anomaly = agyContract.summarizeStreamAnomaly(parsed, reduced, { eventsTruncated: false });
  assert.equal(anomaly.outcome_classification, c.expected_verdict.outcome_classification);
  assert.equal(anomaly.stream_ambiguous, c.expected_verdict.stream_ambiguous);
  assert.equal(anomaly.recoverable_from_local_evidence, c.expected_verdict.recoverable_from_local_evidence);
  assert.equal(anomaly.tool_error_count, 1);
  assert.equal(anomaly.first_tool_error.tool_name, 'read_file');
  const verdict = agyContract.planTerminalProtocolVerdict(reduced, {
    model: c.synthetic_input.model,
    phase: 'plan',
    planToken: 'SYNTH_PLAN_TOKEN_0610_TEST',
    taskToken: 'SYNTH_TASK_TOKEN_0610_TEST'
  });
  assert.equal(verdict.no_retry, c.expected_verdict.no_retry);
  assert.equal(verdict.recoverable_from_local_evidence, false);
});

test('[synthetic-replay] CASE-02 (0125): contract boundary distinguishes outer whitespace vs interior diff', () => {
  const c = findCase('CASE-02-0125-CURSOR-OUTER-WHITESPACE');
  const classify = (responseText, transcriptText) => {
    if (transcriptText === responseText) return 'EXACT';
    if (transcriptText.trim() === responseText.trim()) return 'OUTER_WHITESPACE_ONLY';
    return 'MISMATCH';
  };
  assert.equal(classify(c.synthetic_input.response_text, c.synthetic_input.transcript_exact), c.expected_verdict.exact_match_kind);
  assert.equal(classify(c.synthetic_input.response_text, c.synthetic_input.transcript_outer_trimmed), c.expected_verdict.outer_trim_match_kind);
  assert.equal(classify(c.synthetic_input.response_text, c.synthetic_input.transcript_interior_mutated), 'MISMATCH');
});

test('[synthetic-replay] CASE-03 (1520): terminal FSM blocks re-admission loop and missing-binding claim stays no-send', () => {
  const c = findCase('CASE-03-1520-REVIEWED-PLAN-MISSING-BINDING');
  assert.equal(tsm.transitionAllowed(c.synthetic_input.from_state, c.synthetic_input.to_state), c.expected_verdict.transition_allowed);
  const explained = tsm.explainTransition(c.synthetic_input.from_state, c.synthetic_input.to_state);
  assert.equal(explained.allowed, false);
  assert.ok(explained.reason.startsWith(c.expected_verdict.explain_reason_prefix));
  const conv = '22222222-2222-4222-8222-222222222222';
  const gen = '33333333-3333-4333-8333-333333333333';
  const ws = path.join(os.tmpdir(), 'synth-ws-1520');
  const m = { task_id: 'DOT-INFRA-SYNTH-1520', task_token: 'SYNTH_TASK_TOKEN_1520_BIND', plan_token: 'SYNTH_PLAN_TOKEN_1520_BIND' };
  const binding = { ...m, expected_workspace: ws, codex_thread_id: '44444444-4444-4444-8444-444444444444', conversation_id: conv };
  const claim = {
    phase: 'PlanReady',
    task_id: m.task_id,
    task_token: m.task_token,
    no_retry: true,
    conversation_id: conv,
    generation_id: gen,
    model: 'gemini-4-neon-high',
    workspace: ws,
    status: 'EXPECTED_GENERATION_PLAN_BINDING_MISSING',
    receiver_status: 'EXPECTED_GENERATION_PLAN_BINDING_MISSING',
    receiver_exit_code: 3,
    receiver_ok: false,
    receiver_send_attempted: false,
    receiver_send_method: null,
    receiver_stages: [
      'script_started', 'trace_root_verified', 'plans_root_verified', 'session_binding_verified',
      'response_journal_read', 'expected_generation_found', 'transcript_success_verified'
    ],
    event: {
      hook_event_name: 'afterAgentResponse',
      conversation_id: conv,
      generation_id: gen,
      model: 'gemini-4-neon-high',
      workspace_roots: [ws]
    },
    binding: {
      task_id: m.task_id,
      task_token: m.task_token,
      plan_token: m.plan_token,
      expected_model: 'gemini-4-neon-high',
      expected_workspace: ws,
      codex_thread_id: binding.codex_thread_id,
      conversation_id: conv
    }
  };
  assert.equal(reviewedPlan.isNoSendMissingBindingClaim(claim, {
    m, e: { workspace: ws }, binding, expectedModel: 'gemini-4-neon-high', conversationId: conv, generationId: gen
  }), true);
  assert.equal(reviewedPlan.isNoSendMissingBindingClaim({ ...claim, receiver_send_attempted: true }, {
    m, e: { workspace: ws }, binding, expectedModel: 'gemini-4-neon-high', conversationId: conv, generationId: gen
  }), false);
});

test('[synthetic-replay] CASE-04 (1345-Plan): missing formal task_id detected while conflicting ID is rejected', () => {
  const c = findCase('CASE-04-1345-PLAN-MISSING-TASK-ID');
  const input = c.synthetic_input;
  assert.equal(
    planProof.hasExactTokenAndMissingTaskId(input.plan_markdown_missing_id, input.task_token, input.task_id, input.plan_token),
    c.expected_verdict.missing_id_detected
  );
  assert.equal(
    planProof.hasExactTokenAndMissingTaskId(input.plan_markdown_conflicting_id, input.task_token, input.task_id, input.plan_token),
    !c.expected_verdict.conflicting_id_rejected
  );
});

test('[synthetic-replay] CASE-05 (1345-Build): missing Hook preserves non-acceptance resolution boundary', () => {
  const c = findCase('CASE-05-1345-BUILD-COMPLETE-MISSING-HOOK');
  assert.equal(tsm.NO_COLLECTION_RESOLUTIONS.has(c.synthetic_input.resolution_candidate), c.expected_verdict.no_collection_resolution);
  assert.equal(tsm.RECEIPT_RESOLUTIONS.has('ACCEPTED'), false);
  assert.equal(tsm.NO_COLLECTION_RESOLUTIONS.has('ACCEPTED'), false);
  assert.equal(tsm.isTerminal('CONTROLLER_READY'), true);
});

test('[synthetic-replay] CASE-06 (1730-Proj): 8000-char truncated projection vs complete response verdict', () => {
  const c = findCase('CASE-06-1730-AGY-PROJECTION-TRUNCATED');
  assert.equal(agyContract.MAX_VISIBLE_RESPONSE_EVENT_CHARS, 8000);
  const baseReduced = {
    requested_model: c.synthetic_input.requested_model,
    observed_model: c.synthetic_input.observed_model,
    model_verified: true,
    conversation_mismatch: false,
    result_status: c.synthetic_input.result_status,
    result_is_error: false,
    response_chars: c.synthetic_input.response_chars,
    visible_response: 'x'.repeat(8000),
    visible_response_truncated: true,
    terminal_token_present: false,
    plan_token_last_line: false
  };
  const truncatedVerdict = agyContract.planTerminalProtocolVerdict(baseReduced, {
    model: c.synthetic_input.requested_model,
    phase: 'plan',
    planToken: c.synthetic_input.plan_token
  });
  assert.equal(truncatedVerdict.code, c.expected_verdict.truncated_code);
  assert.equal(truncatedVerdict.recoverable_from_local_evidence, c.expected_verdict.truncated_recoverable);

  const completeText = 'SYNTHETIC_COMPLETE_PLAN\nPLAN_TOKEN: ' + c.synthetic_input.plan_token;
  const completeVerdict = agyContract.planTerminalProtocolVerdict({
    ...baseReduced,
    response_chars: completeText.length,
    visible_response: completeText,
    visible_response_truncated: false,
    plan_token_last_line: true
  }, {
    model: c.synthetic_input.requested_model,
    phase: 'plan',
    planToken: c.synthetic_input.plan_token
  });
  assert.equal(completeVerdict.code, c.expected_verdict.complete_code);
  assert.equal(completeVerdict.recoverable_from_local_evidence, c.expected_verdict.complete_recoverable);
});

test('[synthetic-replay] CASE-07 (1730-Base): protected prefix and read-only scope reject dirty baseline writes', (t) => {
  const tmp = makeTempDir('mal-lifecycle-1730-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const c = findCase('CASE-07-1730-DIRTY-BASELINE-INHERITANCE');
  const diff = scopePolicy.diffAgainstScope({
    scope: c.synthetic_input.scope,
    changedFiles: c.synthetic_input.changed_files,
    repoRoot: tmp
  });
  assert.equal(diff.ok, c.expected_verdict.scope_diff_ok);
  assert.ok(diff.violations.some((v) => v.file === c.expected_verdict.violation_file));
  const readOnlyIssues = scopePolicy.validateScope(c.synthetic_input.scope, { mode: 'READ_ONLY' });
  assert.equal(readOnlyIssues.includes('READONLY_SCOPE_NOT_EMPTY'), c.expected_verdict.read_only_nonempty_rejected);
});

test('[synthetic-replay] CASE-08 (1820): GPT-6 Luna High family matching rejects wrong effort, fast, and PENDING', () => {
  const c = findCase('CASE-08-1820-CURSOR-WHITESPACE-LUNA-HIGH');
  const { profile, valid_hook_model, wrong_effort_model, fast_model } = c.synthetic_input;
  assert.equal(firstHook.matchesProfileFamily(profile, valid_hook_model), c.expected_verdict.valid_matches);
  assert.equal(firstHook.matchesProfileFamily(profile, wrong_effort_model), c.expected_verdict.wrong_effort_matches);
  assert.equal(firstHook.matchesProfileFamily(profile, fast_model), c.expected_verdict.fast_matches);
  assert.equal(firstHook.matchesProfileFamily(profile, firstHook.PENDING), c.expected_verdict.pending_matches);
});

test('[synthetic-replay] CASE-09 (1935): classifyAgyPublicOutput returns NO_USABLE_OUTPUT on empty tool-denied exit 0', (t) => {
  const root = makeTempDir('mal-lifecycle-1935-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const c = findCase('CASE-09-1935-AGY-TOOL-DENIED-ZERO-EXIT-EMPTY');
  const token = c.synthetic_input.task_token;
  const ws = path.join(root, 'workspace');
  fs.mkdirSync(ws, { recursive: true });
  const conv = '55555555-5555-4555-8555-555555555555';
  const localInv = 'agy_inv_66666666-6666-4666-8666-666666666666';
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  writeJsonl(eventsFile, [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    {
      type: 'step_update',
      seq: 1,
      step_index: 0,
      step_type: 'tool',
      tool_name: c.synthetic_input.tool_name,
      state: 'ERROR',
      is_error: true,
      error_stage: 'TOOL_EXECUTION',
      error_type: 'PERMISSION_DENIED',
      error_code: c.synthetic_input.error_code,
      error_classification: 'AUTH_ERROR',
      provider_reason_present: true
    },
    {
      type: 'result',
      conversation_id: conv,
      status: 'SUCCESS',
      is_error: false,
      response_chars: 0,
      response_sha256: null,
      visible_response_sanitized: '',
      visible_response_truncated: false
    },
    {
      type: 'visible_diagnostic_summary',
      conversation_id: conv,
      stream_anomaly: { reason_codes: ['TOOL_STEP_ERROR'] },
      visible_excerpt: { head: '', tail: '' }
    }
  ]);
  const eventsSha = agyContract.sha256(fs.readFileSync(eventsFile));
  writeJson(journalFile, {
    schema_version: 1,
    executor: 'agy-cli',
    phase: 'plan',
    mode: 'Plan',
    task_id: c.synthetic_input.task_id,
    task_token: token,
    workspace: ws,
    status: 'FAILED_UNKNOWN_NO_RETRY',
    submission_state: 'UNKNOWN',
    no_retry: true,
    exit_code: 0,
    model_verified: true,
    requested_model: 'gemini-helium-high',
    observed_model: 'gemini-helium-high',
    conversation_id: conv,
    local_invocation_id: localInv,
    events_file: eventsFile,
    events_sha256: eventsSha,
    events_truncated: false,
    events_dropped_count: 0,
    error_code: 'AGY_RESPONSE_TOKEN_MISMATCH'
  });
  const task = {
    task_id: c.synthetic_input.task_id,
    task_token: token,
    executor: 'agy-cli',
    mode: 'Plan',
    workspace: ws,
    model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false }
  };
  const classified = agyRecovery.classifyAgyPublicOutput(root, token, task);
  assert.equal(classified.classification, c.expected_verdict.classification);
  assert.equal(classified.usable_text, c.expected_verdict.usable_text);
  assert.equal(classified.original_status, c.expected_verdict.original_status);
  assert.equal(classified.original_submission_state, c.expected_verdict.original_submission_state);
  assert.equal(classified.no_retry, c.expected_verdict.no_retry);
  assert.equal(classified.tool_error_count, c.expected_verdict.tool_error_count);
});

test('[synthetic-replay] CASE-10 & CASE-11: pre-click unclicked draft and post-click UNKNOWN remain strictly separated', () => {
  const pre = findCase('CASE-10-PRECLICK-DRAFT-UNCLICKED');
  const post = findCase('CASE-11-POSTCLICK-UNKNOWN-NO-RETRY');
  assert.equal(preSubmit.preSubmitStopCode(pre.synthetic_input), pre.expected_verdict.pre_submit_stop_code);
  assert.equal(preSubmit.preSubmitStopCode(post.synthetic_input), post.expected_verdict.pre_submit_stop_code);
});

test('[synthetic-replay] CASE-12 (empty-diff): UNKNOWN lease blocks new admission and requires no_retry=true', () => {
  const c = findCase('CASE-12-STOPPED-UNKNOWN-EMPTY-DIFF-HOLDS-SLOT');
  const ws = path.join(os.tmpdir(), 'synth-pool-ws');
  const config = {
    schema_version: 1,
    capacity: 1,
    resources: [{
      worker_id: 'worker-synth-1',
      project_id: 'proj-synth',
      workspace_id: 'ws-synth',
      workspace_path: ws,
      controller_id: 'ctrl-synth',
      executor: 'agy-cli',
      status: 'REGISTERED'
    }]
  };
  const unknownLease = {
    schema_version: 1,
    worker_id: 'worker-synth-1',
    project_id: 'proj-synth',
    workspace_id: 'ws-synth',
    workspace_path: ws,
    controller_id: 'ctrl-synth',
    task_id: 'DOT-INFRA-SYNTH-EMPTY-DIFF',
    task_token: 'SYNTH_TASK_TOKEN_EMPTY_DIFF',
    state: 'UNKNOWN',
    lease_epoch: 1,
    no_retry: true
  };
  const admission = pool.canAdmit(config, [unknownLease], [], {
    worker_id: 'worker-synth-1',
    workspace_path: ws,
    executor: 'agy-cli'
  }, { registeredWorkspaces: ['ws-synth'] });
  assert.equal(admission.ok, c.expected_verdict.admission_ok);
  assert.equal(admission.code, c.expected_verdict.admission_code);
  assert.throws(
    () => pool.validateLease({ ...unknownLease, no_retry: false }),
    new RegExp(c.expected_verdict.unknown_without_no_retry_throws)
  );
});

test('[synthetic-replay] MANUAL-01 (1940): manual real first-shot Plan without binding blocks handover and rejects fake control identity', () => {
  const c = findCase('MANUAL-01-1940-REAL-FIRST-PLAN-NO-BINDING');
  const boundary = ctrlIdentity.validateSafeBoundary({
    active_send_intent: false,
    active_build_intent: false,
    active_turn: c.synthetic_input.active_turn,
    simultaneous_controllers: false
  });
  assert.equal(boundary.ok, c.expected_verdict.safe_boundary_ok);
  assert.equal(boundary.code, c.expected_verdict.safe_boundary_code);
  const claudeControl = ctrlIdentity.validateControllerIdentity({
    logical_controller_id: 'ctrl:synth-mal',
    client_kind: 'agy-cli',
    session_id: '77777777-7777-4777-8777-777777777777',
    controller_class: 'PROJECT_CONTROLLER',
    role_mode: 'EXECUTION_CONTROL',
    model: 'claude-opus-5-5-medium'
  }, { requireExecutionControl: true, requireSessionId: true });
  assert.equal(claudeControl.ok, false);
  assert.equal(claudeControl.code, 'AGY_CLAUDE_CONSULTATION_ONLY_NO_CONTROL');
  assert.equal(c.expected_verdict.ui_bubble_is_generation, false);
  assert.equal(c.expected_verdict.counted_in_automated_success, false);
});

test('[synthetic-replay] frozen dirty baseline requires exact inherited hash', (t) => {
  const git = require('node:child_process').execFileSync;
  const frozen = require('../../src/transport/derived-build-scope-store.js');
  const root = makeTempDir('mal-lifecycle-baseline-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (...args) => git('git', args, { cwd: root, stdio: 'pipe' });
  run('init', '-q');
  fs.writeFileSync(path.join(root, 'base.txt'), 'base');
  run('add', 'base.txt');
  run('-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'baseline');
  const rel = 'src/core/example.js';
  fs.mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, rel), 'original');
  const base = frozen.baseline(root);
  const files = [{ path: rel, intent: 'MODIFY' }];
  assert.throws(() => frozen.verifyBase(root, base, files), /DERIVED_SCOPE_EXISTING_CHANGE/);
  const inheritedArtifacts = [{ ...base.dirty.find(x => x.path === rel), intent: 'MODIFY' }];
  assert.doesNotThrow(() => frozen.verifyBase(root, base, files, null, { inheritedArtifacts }));
  fs.writeFileSync(path.join(root, rel), 'changed');
  assert.throws(() => frozen.verifyBase(root, base, files, null, { inheritedArtifacts }), /DERIVED_SCOPE_BASE_CHANGED/);
});
