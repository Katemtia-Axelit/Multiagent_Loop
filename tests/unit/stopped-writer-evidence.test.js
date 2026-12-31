'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const { digest } = require('../../src/core/stopped-writer-recovery.js');
const evidence = require('../../src/core/stopped-writer-evidence.js');
const bindings = require('../../src/core/cursor-wake-binding-store.js');
const scope = require('../../src/transport/derived-build-scope-store.js');
const token = 'SYNTHETIC_STOPPED_TASK_0001', taskId = 'SYNTHETIC-TASK-0001';
const uuid = '12345678-1234-4123-8123-123456789abc';
const inventory = () => ({ complete: true, matching_writers: 0, ui_send_active: false });
function fixture(kind, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-evidence-'));
  const root = path.join(dir, 'data'), workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace);
  const git = (...args) => cp.execFileSync('git', args, { cwd: workspace, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
    return digest(fs.readFileSync(file));
  };
  const file = d => path.join(root, d, token + '.json');
  const lease = { task_id: taskId, task_token: token, worker_id: 'worker-one', controller_id: 'controller-one',
    workspace_id: 'workspace-one', workspace_path: workspace, lease_epoch: 1, identity_sha256: 'A'.repeat(64),
    workspace_write_owner: 'worker-one', state: 'ACTIVE', no_retry: true,
    executor: kind === 'archive' ? 'cursor' : 'agy-cli' };
  const lock = { task_token: token, worker_id: lease.worker_id, workspace_path: workspace, lease_epoch: 1, owner: 'unit-test' };
  try {
    git('init', '-q'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      'commit', '--allow-empty', '-qm', 'base');
    const baseline = scope.baseline(workspace);
    const env = { task_id: taskId, task_token: token, workspace, mode: kind === 'agent' ? 'Agent' : 'Plan',
      mutation: kind === 'agent' ? 'ALLOW' : 'READ_ONLY', executor: lease.executor,
      model_profile: { model: 'Gemini Hydrogen', reasoning: 'High', fast: false, context: 'default' },
      write_scope: kind === 'agent' ? ['artifact.txt'] : [] };
    const envSha = put(file('envelopes'), env); put(file('tasks'), env);
    const intent = { task_id: taskId, task_token: token, worker_id: lease.worker_id,
      controller_id: lease.controller_id, workspace_id: lease.workspace_id,
      status: 'SEND_INTENT_NO_AUTO_RETRY', envelope_sha256: envSha };
    const dispatch = { task_id: taskId, task_token: token, workspace, executor: lease.executor, status: 'SUBMITTED', no_retry: true,
      pool_identity: { worker_id: lease.worker_id, controller_id: lease.controller_id,
        identity_sha256: lease.identity_sha256 } };
    const dispatchSha = put(file('dispatches'), dispatch);
    put(file('state/dispatch-auto'), intent);
    put(file('state/dispatch-auto-runtime'), { task_id: taskId, task_token: token, no_retry: true,
      runner_pid: 123, supervisor_pid: 456, runner_exited_at: '2026-12-31T00:00:00Z',
      runner_exit_code: kind === 'agent' ? 1 : 0, status: 'RECEIPT_CONFIRMED',
      envelope_sha256: envSha, receipt_sha256: dispatchSha });
    const log = path.join(root, 'logs', 'dispatch-workers', token + '.log');
    put(log, 'INVALID_STATE_TRANSITION:RUNNING->DISPATCHED');
    if (kind === 'agent') {
      fs.writeFileSync(path.join(workspace, 'artifact.txt'), 'retained');
      const eventsFile = path.join(root, 'state', 'agy-cli', token + '.agent.events.jsonl');
      const model = 'gemini-4-hydrogen-high';
      const events = [{ type: 'init', model, conversation_id: uuid },
        { type: 'result', status: 'SUCCESS', is_error: false, conversation_id: uuid }]
        .map(x => JSON.stringify(x)).join('\n') + '\n';
      const eventsSha = put(eventsFile, events);
      put(path.join(root, 'state', 'agy-cli', token + '.agent.json'), {
        schema_version: 1, executor: 'agy-cli', phase: 'agent', submission_state: 'SUBMITTED',
        completed_at: '2026-12-31T00:00:01Z',
        task_id: taskId, task_token: token, worker_id: lease.worker_id, pool_identity_sha256: lease.identity_sha256,
        workspace, runner_pid: 123, status: 'COMPLETED', no_retry: true, model_verified: true, requested_model: model,
        observed_model: model, local_invocation_id: 'agy_inv_' + uuid, conversation_id: uuid,
        events_file: eventsFile, events_sha256: eventsSha, baseline, baseline_sha256: digest(JSON.stringify(baseline)),
        post_baseline_verified: true, approved_write_scope_sha256: digest(JSON.stringify(env.write_scope)),
        scope_diff_verdict: { status: 'WITHIN_FROZEN_SCOPE', changed_paths: ['artifact.txt'] }
      });
      put(file('state'), { task_token: token, state: 'TIMEOUT', prior_state: 'RUNNING' });
    } else if (kind === 'archive') {
      put(file('state'), { task_token: token, state: 'DISPATCHED' });
      const planToken = 'SYNTHETIC_PLAN_TOKEN_0001', plans = path.join(dir, 'plans');
      const plan = path.join(plans, 'plan.md');
      const planSha = put(plan, taskId + '\n' + token + '\nPLAN_TOKEN: ' + planToken);
      put(file('collections'), { task_token: token, identity: { conversation_id: uuid, generation_id: uuid },
        plan_artifact: { mode: 'Plan', token_verified: true, final_response_empty: true, path: plan, sha256: planSha } });
      const b = { task_id: taskId, task_token: token, state: 'ARMED', no_retry: true,
        phase: 'PlanReady', expected_workspace: workspace, conversation_id: uuid, generation_id: uuid,
        plans_directory: plans, plan_token: planToken };
      bindings.writeActiveBinding(root, b);
      const files = { task: file('tasks'), dispatch_intent: file('state/dispatch-auto'),
        runtime: file('state/dispatch-auto-runtime'), dispatch_receipt: file('dispatches'), worker_log: log };
      const sources = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, {
        present: true, size_bytes: fs.statSync(f).size, sha256: digest(fs.readFileSync(f))
      }]));
      const bindingSha = bindings.bindingDigest(bindings.readTaskBinding(root, token));
      const archive = { schema_version: 1, kind: 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY', task_id: taskId,
        task_token: token, workspace, phase: 'PlanReady', delivery_outcome: 'UNKNOWN', no_retry: true,
        authorization: { source: 'USER_DIRECT', confirmation: 'USER_CONFIRMED_STOPPED_UNKNOWN_NO_RETRY' },
        binding_sha256: bindingSha, archived_at: '2026-12-31T00:00:00Z',
        source_snapshot: { binding_sha256: bindingSha, sources } };
      bindings.archiveActiveBinding(root, { taskId, taskToken: token, expectedWorkspace: workspace,
        expectedActiveSha256: bindingSha, archiveRecord: archive });
    } else {
      const collectionSha = put(file('collections'), { task_token: token });
      const reviewSha = put(file('reviews'), { task_id: taskId, task_token: token,
        decision: 'ACCEPTED', collection_sha256: collectionSha });
      put(file('state'), { task_token: token, state: 'CONTROLLER_READY', collection_sha256: collectionSha,
        collection_commit: { status: 'COMMITTED' } });
      const plan = path.join(root, 'state', 'agy-plans', token + '.plan.md'), planSha = put(plan, 'approved plan');
      const b = { task_id: taskId, task_token: token, executor: 'agy-cli', state: 'ARMED', no_retry: true,
        phase: 'BuildComplete', expected_workspace: workspace, build_plan_file: plan,
        build_plan_sha256: planSha, plan_review_sha256: reviewSha };
      bindings.writeTaskBinding(root, b, { skipCompatPointer: true });
      put(path.join(root, 'state', 'agy-build-preflight', token + '.json'), {
        kind: 'LOCAL_BUILD_PREFLIGHT_REJECTED', no_retry: true, task_id: taskId, task_token: token,
        worker_id: lease.worker_id, lease_epoch: 1, identity_sha256: lease.identity_sha256,
        binding_sha256: bindings.bindingDigest(bindings.readTaskBinding(root, token)), plan_sha256: planSha,
        review_sha256: reviewSha, prompt_sha256: 'B'.repeat(64), prompt_chars: 28001, limit: 28000,
        error_code: 'AGY_PROMPT_EXCEEDS_BOUND'
      });
    }
    run({ root, workspace, lease, lock, file, put });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
module.exports = { fixture };
if (require.main === module) {
for (const kind of ['archive', 'preflight']) {
  test(kind + ' refuses live dirty files without an independent retained snapshot', () => fixture(kind, ({ root, workspace, lease, lock }) => {
    fs.writeFileSync(path.join(workspace, 'unretained.txt'), 'not independently preserved');
    assert.throws(() => evidence.inspectStoppedWriter(root, lease, lock, { processInventory: inventory, workspaceScope: scope }),
      /UNPRESERVED_WORKSPACE_ARTIFACTS/);
  }));
}
for (const [kind, expected] of [['agent', 'AGY_SUCCESS_RUNNER_TIMEOUT'],
  ['archive', 'ARCHIVED_PLAN_UNKNOWN'], ['preflight', 'LOCAL_BUILD_PREFLIGHT_REJECTED']]) {
  test('native evidence: ' + kind + ' is bounded and rejects source changes', () => fixture(kind, ({ root, lease, lock, file, put }) => {
    const result = evidence.inspectStoppedWriter(root, lease, lock, { processInventory: inventory, workspaceScope: scope });
    assert.equal(result.evidence_kind, expected);
    assert.equal(result.outcome, 'UNKNOWN');
    assert.equal(result.workspace_snapshot.artifacts.length, kind === 'agent' ? 1 : 0);
    put(file('state/dispatch-auto'), { task_id: 'wrong' });
    assert.throws(() => evidence.inspectStoppedWriter(root, lease, lock, { processInventory: inventory, workspaceScope: scope }));
  }));
}
}
