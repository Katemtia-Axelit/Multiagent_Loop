'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  verifyPublicPlan,
  recoverAgyPublicPlan,
  readEffectiveAgyPlan,
  readEffectiveAgyDispatch,
  classifyAgyPublicOutput,
  retainAgyPartialHandoff,
  readAgyPartialHandoff,
  PARTIAL_HANDOFF_CLASSIFICATIONS,
  MAX_PARTIAL_EXCERPT_CHARS
} = require('../../src/core/agy-public-plan-recovery.js');
const { retainAgyPartialHandoffRecord, inspectAgyPartialHandoff } =
  require('../../src/dispatch/controller-dispatch-task.js');
const sha = s => crypto.createHash('sha256').update(s).digest('hex').toUpperCase();

test('dirty recovery requires the exact task-bound frozen content snapshot', t => {
  const { verifyAgyRecoveryWorkspace } = require('../../src/core/agy-public-plan-recovery.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-frozen-baseline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TEST_FROZEN_TASK_TOKEN';
  const frozen = { schema_version: 1, task_token: token, workspace: root, head: 'base',
    dirty: [{ path: '.cursor/hooks.json', sha256: sha('original hook') },
      { path: 'user.txt', sha256: sha('original user file') }] };
  const file = path.join(root, 'state', 'frozen-build-scopes', token + '.base.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = JSON.stringify(frozen);
  fs.writeFileSync(file, bytes);
  const binding = { expected_workspace: root, derived_scope_base: { head: 'base', sha256: sha(bytes) } };
  const current = { head: frozen.head, dirty: frozen.dirty.map(x => ({ ...x })) };
  assert.equal(verifyAgyRecoveryWorkspace(root, token, binding, current, 'base'), sha(bytes));
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, {}, current, 'base'));
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, binding,
    { ...current, dirty: [{ ...current.dirty[0], sha256: sha('changed') }, current.dirty[1]] }, 'base'));
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, binding, { ...current, dirty: [] }, 'base'));
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, binding,
    { ...current, dirty: [...current.dirty, { path: 'extra', sha256: sha('extra') }] }, 'base'));
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, binding, current, 'other'));
  fs.appendFileSync(file, ' ');
  assert.throws(() => verifyAgyRecoveryWorkspace(root, token, binding, current, 'base'));
});

test('recover only an exact public response, preserving the original failed journal', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-public-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'TEST_TASK_TOKEN', task = { task_id: 'TEST-TASK', task_token: token,
    plan_token: 'TEST_PLAN_TOKEN', executor: 'agy-cli', mode: 'Plan', workspace: root,
    prompt: 'test prompt', model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false } };
  const conv = '11111111-2222-4333-8444-555555555555', body = 'TEST-TASK TEST_TASK_TOKEN\n' +
    Array.from({ length: 50 }, (_, i) => 'visible-' + i + ' ').join('') +
    '\nPLAN_TOKEN: TEST_PLAN_TOKEN\n';
  const file = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const events = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: body.slice(0, 180),
      response_chars: body.length, response_sha256: sha(body) },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { tail: body.slice(80) } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(eventsFile, events);
  const journal = { task_id: task.task_id, task_token: token, plan_token: task.plan_token,
    status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_RESPONSE_TOKEN_MISMATCH',
    submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
    requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high', conversation_id: conv,
    workspace: root, local_invocation_id: 'agy_inv_11111111-2222-4333-8444-555555555555',
    visible_response_truncated: true, events_truncated: false, events_file: eventsFile,
    events_sha256: sha(events), baseline_head: 'base', canonical_prompt_sha256: sha(task.prompt) };
  const original = JSON.stringify(journal);
  fs.writeFileSync(file, original);
  const binding = { executor: 'agy-cli', state: 'ARMED', phase: 'PlanReady',
    task_id: task.task_id, task_token: token, plan_token: task.plan_token, expected_workspace: root };
  const baseline = () => ({ head: 'base', dirty: [] });
  assert.equal(verifyPublicPlan(root, token, task, journal).body, body);
  assert.throws(() => recoverAgyPublicPlan(root, token, task, binding, baseline, 'BAD'));
  assert.throws(() => recoverAgyPublicPlan(root, token, task, binding, () => ({ head: 'base', dirty: ['x'] }), sha(body)));
  recoverAgyPublicPlan(root, token, task, binding, baseline, sha(body));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(readEffectiveAgyPlan(root, token, task).plan_sha256, sha(body));
  const put = (parts, value) => {
    const target = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const envelopeSha = sha(JSON.stringify(task));
  put(['tasks', token + '.json'], task);
  put(['envelopes', token + '.json'], task);
  put(['state', 'dispatch-auto', token + '.json'], { task_id: task.task_id, task_token: token,
    executor: 'agy-cli', requested_mode: 'Plan', status: 'SEND_INTENT_NO_AUTO_RETRY', envelope_sha256: envelopeSha });
  const runtime = { task_id: task.task_id, task_token: token, envelope_sha256: envelopeSha,
    status: 'DECISION_REQUIRED', runner_exit_code: 2, no_retry: true, receipt_missing: true,
    runner_received_task_token: token, runner_receive_result: 'ACCEPTED', runner_exited_at: 'time' };
  put(['state', 'dispatch-auto-runtime', token + '.json'], runtime);
  assert.equal(readEffectiveAgyDispatch(root, token, task).status, 'AGY_PUBLIC_RESULT_VERIFIED');
  put(['state', 'dispatch-auto-runtime', token + '.json'], { ...runtime, no_retry: false });
  assert.throws(() => readEffectiveAgyDispatch(root, token, task));
  fs.appendFileSync(eventsFile, '{}\n');
  assert.throws(() => readEffectiveAgyPlan(root, token, task));
});

test('1955 truncated token-mismatch retains bounded unverified partial excerpt and preserves UNKNOWN/no-retry without PR302 promotion', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-partial-1955-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'DOT_INFRA_1955_PARTIAL_20261229';
  const conv = '22222222-3333-4444-8555-666666666666';
  const invId = 'agy_inv_22222222-3333-4444-8555-666666666666';
  const task = {
    task_id: 'DOT-INFRA-1955-PARTIAL',
    task_token: token,
    plan_token: 'DOT_INFRA_1955_PLAN_20261229',
    executor: 'agy-cli',
    mode: 'Plan',
    workspace: root,
    model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false }
  };
  const prefix = '## Bounded Public Prefix\n' + 'Analyze module A and B. '.repeat(200);
  const tail = '## Bounded Public Tail\nRemaining verification step without footer.';
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  const eventsRaw = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high', reasoning: 'SECRET_REASONING_NEVER_READ' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: prefix,
      response_chars: 18000, response_sha256: 'B'.repeat(64) },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { stream_ambiguous: true, reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { head: prefix.slice(0, 4000), tail, truncated: true, original_chars: 18000 } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(eventsFile, eventsRaw);
  const eventsSha = sha(eventsRaw);
  const journal = {
    executor: 'agy-cli', phase: 'plan', mode: 'Plan',
    task_id: task.task_id, task_token: token, plan_token: task.plan_token,
    status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_RESPONSE_TOKEN_MISMATCH',
    submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
    requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
    conversation_id: conv, local_invocation_id: invId, workspace: root,
    visible_response_truncated: true, events_truncated: false,
    events_file: eventsFile, events_sha256: eventsSha
  };
  const journalOrig = JSON.stringify(journal, null, 2) + '\n';
  fs.writeFileSync(journalFile, journalOrig);

  const inspected = inspectAgyPartialHandoff(task, { workspace: root }, { root });
  assert.equal(inspected.classification, PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE);
  assert.equal(inspected.usable_text, true);
  assert.equal(inspected.unverified_partial_context, true);
  assert.equal(inspected.reconstructed, false);
  assert.equal(inspected.original_status, 'FAILED_UNKNOWN_NO_RETRY');
  assert.equal(inspected.original_submission_state, 'UNKNOWN');
  assert.equal(inspected.no_retry, true);
  assert.ok(inspected.excerpt_chars > 0 && inspected.excerpt_chars <= MAX_PARTIAL_EXCERPT_CHARS);
  assert.equal(inspected.excerpt_text.includes('TRUNCATED_OMITTED_TEXT_NOT_RECONSTRUCTED'), true);
  assert.equal(inspected.excerpt_text.includes('SECRET_REASONING_NEVER_READ'), false);

  const retained = retainAgyPartialHandoffRecord(task, { workspace: root }, eventsSha, {
    root,
    occupancyProbe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true }),
    pidAliveProbe: () => false
  });
  assert.equal(retained.stage, 'AGY_PARTIAL_HANDOFF_RETAINED_NO_RETRY');
  assert.equal(retained.classification, PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE);
  assert.equal(fs.readFileSync(journalFile, 'utf8'), journalOrig);
  assert.equal(fs.readFileSync(eventsFile, 'utf8'), eventsRaw);
  assert.equal(fs.existsSync(path.join(root, 'state', 'agy-plans', token + '.plan.md')), false);
  assert.equal(fs.existsSync(path.join(root, 'state', 'agy-plan-recoveries', token + '.json')), false);
  assert.equal(readEffectiveAgyPlan(root, token, task).status, 'FAILED_UNKNOWN_NO_RETRY');
  assert.equal(readEffectiveAgyDispatch(root, token, task), null);

  const readBack = readAgyPartialHandoff(root, token, task);
  assert.equal(readBack.excerpt_sha256, inspected.excerpt_sha256);

  // Duplicate retention is forbidden (wx write-once).
  assert.throws(() => retainAgyPartialHandoff(root, token, task, eventsSha),
    /AGY_PARTIAL_HANDOFF_EXISTS_NO_OVERWRITE/);

  // Tampering with the companion excerpt or events fails closed on readback.
  const excerptPath = path.join(root, retained.excerpt_file);
  const origExcerpt = fs.readFileSync(excerptPath, 'utf8');
  fs.writeFileSync(excerptPath, origExcerpt + '\nextra');
  assert.throws(() => readAgyPartialHandoff(root, token, task), /AGY_PARTIAL_HANDOFF_EXCERPT_CHANGED/);
  fs.writeFileSync(excerptPath, origExcerpt);

  // Complete PR302 Plan must still classify as COMPLETE_VERIFIED_PLAN and refuse partial retention.
  const completeToken = 'DOT_INFRA_COMPLETE_302_20261229';
  const completeTask = { ...task, task_id: 'DOT-INFRA-COMPLETE-302', task_token: completeToken, plan_token: 'DOT_INFRA_COMPLETE_PLAN_20261229' };
  const completeBody = `${completeTask.task_id} ${completeToken}\n` +
    Array.from({ length: 40 }, (_, i) => `item-${i} `).join('') +
    `\nPLAN_TOKEN: ${completeTask.plan_token}\n`;
  const cEventsFile = path.join(root, 'state', 'agy-cli', completeToken + '.plan.events.jsonl');
  const cEventsRaw = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: completeBody.slice(0, 180),
      response_chars: completeBody.length, response_sha256: sha(completeBody) },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { tail: completeBody.slice(80) } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(cEventsFile, cEventsRaw);
  const cEventsSha = sha(cEventsRaw);
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', completeToken + '.plan.json'), JSON.stringify({
    ...journal, task_id: completeTask.task_id, task_token: completeToken, plan_token: completeTask.plan_token,
    events_file: cEventsFile, events_sha256: cEventsSha
  }));
  assert.equal(classifyAgyPublicOutput(root, completeToken, completeTask).classification,
    PARTIAL_HANDOFF_CLASSIFICATIONS.COMPLETE_VERIFIED_PLAN);
  assert.throws(() => retainAgyPartialHandoff(root, completeToken, completeTask, cEventsSha),
    /AGY_PARTIAL_HANDOFF_USE_PR302_RECOVERY/);
});

test('0036 empty ambiguous tool-error classifies as metadata-only NO_USABLE_OUTPUT and rejects ambiguous nonempty/secret/active-writer cases', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-partial-0036-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'DOT_INFRA_0036_EMPTY_20261229';
  const conv = '33333333-4444-4555-8666-777777777777';
  const invId = 'agy_inv_33333333-4444-4555-8666-777777777777';
  const task = {
    task_id: 'DOT-INFRA-0036-EMPTY',
    task_token: token,
    plan_token: 'DOT_INFRA_0036_PLAN_20261229',
    executor: 'agy-cli',
    mode: 'Plan',
    workspace: root,
    plan_model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false }
  };
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });

  const emptyEvents = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'step_update', conversation_id: conv, step_index: 4, step_type: 'tool', tool_name: 'read_file', state: 'ERROR', is_error: true },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false, response_chars: 0 },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { stream_ambiguous: true, reason_codes: ['AGY_VISIBLE_STREAM_AMBIGUOUS', 'TOOL_STEP_ERROR_WITH_STREAM_DELTAS'] },
      visible_excerpt: { head: 'should-not-extract-when-empty', tail: null } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(eventsFile, emptyEvents);
  const emptyEventsSha = sha(emptyEvents);
  const baseJournal = {
    executor: 'agy-cli', phase: 'plan', mode: 'Plan',
    task_id: task.task_id, task_token: token, plan_token: task.plan_token,
    status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_EXIT_0', failure_category: 'UNKNOWN_OUTCOME',
    submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
    requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
    conversation_id: conv, local_invocation_id: invId, workspace: root,
    visible_response_truncated: false, events_truncated: false,
    sanitized_error: 'AGY_VISIBLE_STREAM_AMBIGUOUS Visible response stream could not be bound uniquely to the terminal result',
    events_file: eventsFile, events_sha256: emptyEventsSha
  };
  fs.writeFileSync(journalFile, JSON.stringify(baseJournal));

  // Active writer probe must fail closed before writing anything.
  assert.throws(() => retainAgyPartialHandoffRecord(task, { workspace: root }, emptyEventsSha, {
    root,
    occupancyProbe: () => ({ matching_task_process_count: 1, shared_ui_lease_available: true })
  }), /AGY_PARTIAL_HANDOFF_ACTIVE_WRITER/);
  assert.equal(fs.existsSync(path.join(root, 'state', 'agy-partial-handoffs', token + '.json')), false);

  const emptyRetained = retainAgyPartialHandoffRecord(task, { workspace: root }, emptyEventsSha, {
    root,
    occupancyProbe: () => ({ matching_task_process_count: 0, shared_ui_lease_available: true })
  });
  assert.equal(emptyRetained.stage, 'AGY_PARTIAL_HANDOFF_NO_USABLE_OUTPUT_RECORDED');
  assert.equal(emptyRetained.classification, PARTIAL_HANDOFF_CLASSIFICATIONS.NO_USABLE_OUTPUT);
  assert.equal(emptyRetained.excerpt_file, null);
  assert.equal(emptyRetained.record.excerpt_text, '');
  assert.equal(emptyRetained.record.tool_error_count, 1);
  assert.deepEqual(emptyRetained.record.tool_error_names, ['read_file']);
  assert.equal(fs.existsSync(path.join(root, 'state', 'agy-partial-handoffs', token + '.partial.md')), false);
  assert.equal(readAgyPartialHandoff(root, token, task).classification, PARTIAL_HANDOFF_CLASSIFICATIONS.NO_USABLE_OUTPUT);

  // Ambiguous nonempty stream must be rejected (never consumed as partial context).
  const ambToken = 'DOT_INFRA_AMBIG_NONEMPTY_20261229';
  const ambTask = { ...task, task_id: 'DOT-INFRA-AMBIG-NONEMPTY', task_token: ambToken };
  const ambEventsFile = path.join(root, 'state', 'agy-cli', ambToken + '.plan.events.jsonl');
  const ambEvents = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'step_update', conversation_id: conv, step_index: 1, step_type: 'tool', tool_name: 'read_file', state: 'ERROR', is_error: true },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_sanitized: 'ambiguous nonempty text', response_chars: 23, response_sha256: sha('ambiguous nonempty text') },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { stream_ambiguous: true, reason_codes: ['AGY_VISIBLE_STREAM_AMBIGUOUS'] } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(ambEventsFile, ambEvents);
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', ambToken + '.plan.json'), JSON.stringify({
    ...baseJournal, task_id: ambTask.task_id, task_token: ambToken,
    events_file: ambEventsFile, events_sha256: sha(ambEvents)
  }));
  assert.throws(() => classifyAgyPublicOutput(root, ambToken, ambTask), /AGY_PARTIAL_HANDOFF_AMBIGUOUS_NONEMPTY_STREAM/);

  // Secret-bearing visible excerpt must fail closed.
  const secToken = 'DOT_INFRA_SECRET_PARTIAL_20261229';
  const secTask = { ...task, task_id: 'DOT-INFRA-SECRET-PARTIAL', task_token: secToken };
  const secEventsFile = path.join(root, 'state', 'agy-cli', secToken + '.plan.events.jsonl');
  const secBody = 'Partial text with Bearer secretTokenValue12345 leaked';
  const secEvents = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: secBody,
      response_chars: 9000, response_sha256: 'C'.repeat(64) }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(secEventsFile, secEvents);
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', secToken + '.plan.json'), JSON.stringify({
    ...baseJournal, task_id: secTask.task_id, task_token: secToken,
    error_code: 'AGY_RESPONSE_TOKEN_MISMATCH', sanitized_error: null,
    visible_response_truncated: true, events_file: secEventsFile, events_sha256: sha(secEvents)
  }));
  assert.throws(() => classifyAgyPublicOutput(root, secToken, secTask), /AGY_PARTIAL_HANDOFF_SECRET_REJECTED/);

  // Wrong workspace / non-regular events path / mismatched events hash fail closed.
  assert.throws(() => classifyAgyPublicOutput(root, secToken, { ...secTask, workspace: path.join(root, 'other') }),
    /AGY_PARTIAL_HANDOFF_JOURNAL_IDENTITY_INVALID/);
  assert.throws(() => retainAgyPartialHandoff(root, token, task, 'D'.repeat(64)),
    /AGY_PARTIAL_HANDOFF_EVENTS_SHA_MISMATCH/);

  const dirToken = 'DOT_INFRA_UNSAFE_DIR_20261229';
  const dirTask = { ...task, task_id: 'DOT-INFRA-UNSAFE-DIR', task_token: dirToken };
  const dirEvents = path.join(root, 'state', 'agy-cli', dirToken + '.plan.events.jsonl');
  fs.mkdirSync(dirEvents, { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', dirToken + '.plan.json'), JSON.stringify({
    ...baseJournal, task_id: dirTask.task_id, task_token: dirToken, events_file: dirEvents, events_sha256: 'E'.repeat(64)
  }));
  assert.throws(() => classifyAgyPublicOutput(root, dirToken, dirTask), /AGY_PARTIAL_HANDOFF_EVENTS_UNSAFE/);
});

test('verifyPublicPlan supports digest-verified 25134-char visible_stream_projection while rejecting 0200-like tool-error/diagnostic projections', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-public-plan-25k-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = 'DOT_INFRA_LONG_PLAN_25K_20261229';
  const planToken = 'PLAN_LONG_25K_20261229';
  const conv = '44444444-5555-4666-8777-888888888888';
  const task = {
    task_id: 'DOT-INFRA-LONG-25K',
    task_token: token,
    plan_token: planToken,
    executor: 'agy-cli',
    mode: 'Plan',
    workspace: root,
    prompt: 'test prompt',
    model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false }
  };
  const body = `TASK_ID: ${task.task_id}\nTASK_TOKEN: ${token}\n` +
    'M'.repeat(25040) +
    `\nPLAN_TOKEN: ${planToken}`;
  const eventsFile = path.join(root, 'state', 'agy-cli', token + '.plan.events.jsonl');
  const journalFile = path.join(root, 'state', 'agy-cli', token + '.plan.json');
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  const eventsRaw = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: body.slice(0, 8000),
      response_chars: body.length, response_sha256: sha(body) },
    { type: 'visible_stream_projection', conversation_id: conv,
      projection_source: 'result', response_chars: body.length, response_sha256: sha(body),
      redacted: false, length_verified: true, sha256_verified: true,
      diagnostic_only: false, terminal_verifiable: true,
      visible_response_sanitized: body, visible_response_truncated: false },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { head: body.slice(0, 4000), tail: body.slice(-4000), truncated: true, original_chars: body.length } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(eventsFile, eventsRaw);
  const journal = {
    task_id: task.task_id, task_token: token, plan_token: planToken,
    status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_RESPONSE_TOKEN_MISMATCH',
    submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
    requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
    conversation_id: conv, workspace: root,
    local_invocation_id: 'agy_inv_44444444-5555-4666-8777-888888888888',
    visible_response_truncated: true, events_truncated: false,
    events_file: eventsFile, events_sha256: sha(eventsRaw)
  };
  fs.writeFileSync(journalFile, JSON.stringify(journal));

  const verified = verifyPublicPlan(root, token, task, journal);
  assert.equal(verified.body.length, body.length);
  assert.equal(verified.sha256, sha(body));

  // Diagnostic-only / redacted / tool-error streams must still fail verifyPublicPlan and classifyAgyPublicOutput.
  const diagToken = 'DOT_INFRA_0200_SHAPE_20261229';
  const diagTask = { ...task, task_id: 'DOT-INFRA-0200-SHAPE', task_token: diagToken };
  const diagEventsFile = path.join(root, 'state', 'agy-cli', diagToken + '.plan.events.jsonl');
  const diagBody = 'No token body\n' + 'D'.repeat(25120);
  const diagEventsRaw = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'step_update', seq: 32, conversation_id: conv, step_index: 31, step_type: 'tool',
      tool_name: 'read_file', state: 'ERROR', is_error: true, error_stage: 'TOOL_EXECUTION',
      error_classification: 'UNKNOWN', provider_reason_present: false },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
      visible_response_truncated: true, visible_response_sanitized: diagBody.slice(0, 8000),
      response_chars: diagBody.length, response_sha256: sha(diagBody) },
    { type: 'visible_stream_projection', conversation_id: conv,
      projection_source: 'result', response_chars: diagBody.length, response_sha256: sha(diagBody),
      redacted: false, diagnostic_only: true, terminal_verifiable: false,
      visible_response_sanitized: diagBody, visible_response_truncated: false },
    { type: 'visible_diagnostic_summary', conversation_id: conv,
      stream_anomaly: { stream_ambiguous: true, reason_codes: ['TOOL_STEP_ERROR', 'TRUNCATED_DISK_PROJECTION'] },
      visible_excerpt: { head: diagBody.slice(0, 4000), tail: diagBody.slice(-4000), truncated: true } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(diagEventsFile, diagEventsRaw);
  const diagJournal = {
    ...journal, executor: 'agy-cli', phase: 'plan', mode: 'Plan',
    task_id: diagTask.task_id, task_token: diagToken,
    events_file: diagEventsFile, events_sha256: sha(diagEventsRaw)
  };
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', diagToken + '.plan.json'), JSON.stringify(diagJournal));
  assert.throws(() => verifyPublicPlan(root, diagToken, diagTask, diagJournal), /AGY_PUBLIC_PLAN_STREAM_INVALID/);
  assert.throws(() => classifyAgyPublicOutput(root, diagToken, diagTask), /AGY_PARTIAL_HANDOFF_AMBIGUOUS_NONEMPTY_STREAM/);

  // Empty stream with tool error preserves first_tool_error safely in NO_USABLE_OUTPUT.
  const emptyErrToken = 'DOT_INFRA_EMPTY_ERR_20261229';
  const emptyErrTask = { ...task, task_id: 'DOT-INFRA-EMPTY-ERR', task_token: emptyErrToken };
  const emptyErrEventsFile = path.join(root, 'state', 'agy-cli', emptyErrToken + '.plan.events.jsonl');
  const emptyErrRaw = [
    { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
    { type: 'step_update', seq: 32, conversation_id: conv, step_index: 31, step_type: 'tool',
      tool_name: 'read_file', state: 'ERROR', is_error: true, error_stage: 'TOOL_EXECUTION',
      error_classification: 'UNKNOWN', provider_reason_present: false },
    { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false, response_chars: 0 }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(emptyErrEventsFile, emptyErrRaw);
  fs.writeFileSync(path.join(root, 'state', 'agy-cli', emptyErrToken + '.plan.json'), JSON.stringify({
    ...diagJournal, task_id: emptyErrTask.task_id, task_token: emptyErrToken,
    visible_response_truncated: false, events_file: emptyErrEventsFile, events_sha256: sha(emptyErrRaw)
  }));
  const emptyClassified = classifyAgyPublicOutput(root, emptyErrToken, emptyErrTask);
  assert.equal(emptyClassified.classification, PARTIAL_HANDOFF_CLASSIFICATIONS.NO_USABLE_OUTPUT);
  assert.equal(emptyClassified.first_tool_error.seq, 32);
  assert.equal(emptyClassified.first_tool_error.error_classification, 'UNKNOWN');
  assert.deepEqual(emptyClassified.repeated_tool_counts, { read_file: 1 });
});
