'use strict';
/**
 * run-artifact-inheritance.test.js
 *
 * Synthetic isolated tests for opt-in cross-run intermediate artifact
 * inheritance (#39/#32):
 *   - New session inherits verified completed/partial files from a stopped
 *     AGY `FAILED_UNKNOWN_NO_RETRY` or Cursor disconnect/quota Run without
 *     resuming the original session or mutating source evidence/leases.
 *   - Refuses bad hashes, active writers/leases, unknown-delivery token
 *     replay, and post-run modifications to locked items or user dirty files.
 *   - Emits explicit degradation reasons when source evidence is truncated or
 *     insufficient; never fabricates VERIFIED/PASS.
 *   - Preserves backward compatibility for legacy tasks without opt-in.
 */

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
const runInheritance = require('../../src/transport/run-artifact-inheritance.js');
const derivedScope = require('../../src/transport/derived-build-scope-store.js');

const shaBuf = (b) => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const shaFile = (f) => shaBuf(fs.readFileSync(f));
const realTmpDir = () => (fs.realpathSync.native ? fs.realpathSync.native(os.tmpdir()) : fs.realpathSync(os.tmpdir()));

function git(cwd, ...args) {
  const r = cp.spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ' failed: ' + r.stderr);
  return r.stdout.trim();
}

function makeRepo(base, name = 'ws-inherit') {
  const repo = path.join(base, name);
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(repo, 'init');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(repo, 'src', 'part1.js'), 'exports.one = 0;\n');
  fs.writeFileSync(path.join(repo, 'src', 'part2.js'), 'exports.two = 0;\n');
  fs.writeFileSync(path.join(repo, 'user-dirty.txt'), 'committed\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  // Preexisting unrelated user dirty edit.
  fs.writeFileSync(path.join(repo, 'user-dirty.txt'), 'preexisting-user-edit\n');
  return fs.realpathSync.native ? fs.realpathSync.native(repo) : fs.realpathSync(repo);
}

function makeAgyInheritanceStub(dir) {
  const stub = path.join(dir, 'fake-agy-inherit.js');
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
const model = get('--model');
const prompt = args[args.length - 1] || '';
const token = (prompt.match(/TASK_TOKEN:\\s*([A-Z0-9_]+)/) || [])[1] || '';
const scenario = process.env.FAKE_INHERIT_SCENARIO || 'complete-remaining';
const conv = '22222222-3333-4444-8555-666666666666';

if (args.includes('--conversation')) {
  process.stderr.write('MUST_NOT_RESUME_PRIOR_CONVERSATION\\n');
  process.exit(9);
}
if (!prompt.includes('RUN ARTIFACT INHERITANCE') || !prompt.includes('Locked Completed Artifacts') ||
    !prompt.includes('Remaining Items to Complete:')) {
  process.stderr.write('INHERITANCE_PROMPT_CONTRACT_MISSING\\n');
  process.exit(8);
}

process.stdout.write(JSON.stringify({ type: 'init', conversation_id: conv, model }) + '\\n');
fs.writeFileSync(path.join(process.cwd(), 'src', 'part2.js'), 'exports.two = 2;\\n');
if (scenario === 'tamper-completed') {
  fs.writeFileSync(path.join(process.cwd(), 'src', 'part1.js'), 'exports.one = 999;\\n');
}
if (scenario === 'tamper-user-dirty') {
  fs.writeFileSync(path.join(process.cwd(), 'user-dirty.txt'), 'clobbered-by-worker\\n');
}
process.stdout.write(JSON.stringify({
  type: 'step_update', step_index: 0, step_type: 'tool', tool_name: 'edit_file', state: 'COMPLETED', path: 'src/part2.js'
}) + '\\n');
process.stdout.write(JSON.stringify({
  type: 'result', status: 'SUCCESS', conversation_id: conv,
  response: 'Completed remaining item only.\\nTASK_TOKEN: ' + token
}) + '\\n');
process.exit(0);
`;
  fs.writeFileSync(stub, script, 'utf8');
  return stub;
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

function seedAgyFailedSource(root, repo, sourceToken, sourceTaskId, { truncated = false } = {}) {
  fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
  // Simulate reliable partial outputs left on disk by the failed Run.
  fs.writeFileSync(path.join(repo, 'src', 'part1.js'), 'exports.one = 1;\n');
  fs.writeFileSync(path.join(repo, 'src', 'part2.js'), 'exports.two = 1; // partial\n');

  const eventsRel = `state/agy-cli/${sourceToken}.plan.events.jsonl`;
  const journalRel = `state/agy-cli/${sourceToken}.plan.json`;
  const eventsPath = path.join(root, eventsRel);
  const journalPath = path.join(root, journalRel);
  fs.writeFileSync(eventsPath, [
    JSON.stringify({ type: 'init', conversation_id: 'aaaa1111-2222-4333-8444-555555555555', model: 'gemini-helium-high' }),
    JSON.stringify({ type: 'step_update', step_index: 1, step_type: 'tool', tool_name: 'edit_file', state: 'COMPLETED', target_path_rel: 'src/part1.js', is_error: false }),
    JSON.stringify({ type: 'result', conversation_id: 'aaaa1111-2222-4333-8444-555555555555', status: 'SUCCESS', is_error: false, visible_response_truncated: truncated, response_chars: truncated ? 12000 : 120 })
  ].join('\n') + '\n');
  const eventsSha = shaFile(eventsPath);
  fs.writeFileSync(journalPath, JSON.stringify({
    schema_version: 1,
    executor: 'agy-cli',
    phase: 'plan',
    mode: 'Plan',
    task_id: sourceTaskId,
    task_token: sourceToken,
    status: 'FAILED_UNKNOWN_NO_RETRY',
    submission_state: 'UNKNOWN',
    no_retry: true,
    model_verified: true,
    exit_code: 0,
    step_count: 2,
    response_chars: truncated ? 12000 : 120,
    visible_response_truncated: truncated,
    events_truncated: false,
    events_file: eventsPath,
    events_sha256: eventsSha
  }, null, 2) + '\n');
  const journalSha = shaFile(journalPath);
  const planRel = `state/agy-cli/${sourceToken}.public-plan.md`;
  fs.writeFileSync(path.join(root, planRel), '# Public source plan\nComplete part2 only.\n');

  return {
    schema_version: 1,
    opt_in: true,
    require_new_session: true,
    source_task_token: sourceToken,
    source_task_id: sourceTaskId,
    source_executor: 'agy-cli',
    source_outcome: 'FAILED_UNKNOWN_NO_RETRY',
    source_workspace: repo,
    source_delivery_policy: 'NO_RETRY_PRESERVE_UNKNOWN',
    source_evidence: [
      { kind: 'journal', rel_path: journalRel, sha256: journalSha },
      { kind: 'events', rel_path: eventsRel, sha256: eventsSha },
      { kind: 'plan', rel_path: planRel, sha256: shaFile(path.join(root, planRel)) }
    ],
    preexisting_user_dirty: [
      { path: 'user-dirty.txt', sha256: shaFile(path.join(repo, 'user-dirty.txt')) }
    ],
    completed_artifacts: [
      {
        path: 'src/part1.js',
        intent: 'MODIFY',
        sha256: shaFile(path.join(repo, 'src', 'part1.js')),
        item_id: 'ITEM-1',
        summary: 'Completed part1 implementation'
      }
    ],
    partial_artifacts: [
      {
        path: 'src/part2.js',
        intent: 'MODIFY',
        sha256: shaFile(path.join(repo, 'src', 'part2.js')),
        item_id: 'ITEM-2',
        summary: 'Partial stub for part2 awaiting completion'
      }
    ],
    remaining_items: [
      { item_id: 'ITEM-2', description: 'Finish exports.two = 2 in src/part2.js', paths: ['src/part2.js'] }
    ],
    remaining_write_scope: ['src/part2.js'],
    degradation_policy: 'EXPLICIT_DEGRADE_NO_FAKE_PASS'
  };
}

test('cross-session new Run inherits verified AGY FAILED_UNKNOWN_NO_RETRY artifacts, executes only remaining items, and leaves source evidence & user dirty untouched', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'inherit-e2e-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeRepo(base);
  const stub = makeAgyInheritanceStub(base);
  const srcToken = 'DOT_SOURCE_AGY_FAIL_20261228_01';
  const srcTaskId = 'DOT-SOURCE-AGY-FAIL-20261228-01';
  const succToken = 'DOT_SUCCESSOR_INHERIT_20261228_01';
  const succTaskId = 'DOT-SUCCESSOR-INHERIT-20261228-01';
  const batchId = 'BATCH_INHERIT_E2E_20261228';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1',
    FAKE_INHERIT_SCENARIO: 'complete-remaining'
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
          worker_id: 'agy-inh-1',
          project_id: 'proj-inh',
          workspace_id: 'main',
          workspace_path: repo,
          controller_id: 'e9f00000-0000-4000-8000-000000000091',
          executor: 'agy-cli',
          status: 'REGISTERED'
        }]
      });
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    // Source Run is truncated (AR05-like), original session unavailable -> explicit degradation recorded.
    const inheritance = seedAgyFailedSource(root, repo, srcToken, srcTaskId, { truncated: true });
    const srcJournalBefore = shaFile(path.join(root, 'state', 'agy-cli', srcToken + '.plan.json'));
    const srcEventsBefore = shaFile(path.join(root, 'state', 'agy-cli', srcToken + '.plan.events.jsonl'));
    const completedBefore = shaFile(path.join(repo, 'src', 'part1.js'));
    const userDirtyBefore = shaFile(path.join(repo, 'user-dirty.txt'));

    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', succToken + '.json'), JSON.stringify({
      schema_version: 1,
      executor: 'agy-cli',
      task_token: succToken,
      task_id: succTaskId,
      batch_id: batchId,
      batch_title: 'Cross-Run Inheritance Synthetic Test',
      create_batch_if_missing: true,
      purpose: 'Complete only remaining item using verified cross-run artifacts',
      mode: 'Agent',
      mutation: 'ALLOW',
      allowed_write_files: ['src/part2.js'],
      model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/part2.js'],
      max_tool_calls: 10,
      max_debug_cycles: 1,
      workspace: repo,
      run_artifact_inheritance: inheritance
    }, null, 2));
    fs.writeFileSync(
      path.join(root, 'dispatch-prompts', succToken + '.md'),
      'Complete only ITEM-2 in src/part2.js without modifying locked src/part1.js or user-dirty.txt. '.repeat(3)
    );

    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Cross-Run Inheritance Synthetic Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, succToken, succTaskId, 'Complete only remaining item using verified cross-run artifacts'], env).status, 0);

    const prep = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', succToken], env);
    assert.equal(prep.status, 0, prep.stdout + prep.stderr);
    assert.equal(prep.json.inheritance_verification.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');
    assert.equal(prep.json.inheritance_verification.degradation_reason, 'SOURCE_STREAM_TRUNCATED_OR_AMBIGUOUS_DISK_HASHES_VERIFIED');

    const pre = runNode('src/dispatch/controller-dispatch-task.js', ['preflight', succToken], env);
    assert.equal(pre.status, 0, pre.stdout + pre.stderr);

    const snapshot = runInheritance.verifyInheritanceSnapshot({ root, spec: inheritance, taskToken: succToken });
    const snapshotRecord = JSON.parse(fs.readFileSync(snapshot.path, 'utf8'));
    const partialBlob = path.join(root, 'state', 'run-artifact-inheritance', 'blobs', inheritance.partial_artifacts[0].sha256 + '.bin');
    assert.equal(snapshotRecord.source_task_token, srcToken);
    assert.equal(shaFile(partialBlob), inheritance.partial_artifacts[0].sha256);

    const envelope = JSON.parse(fs.readFileSync(path.join(root, 'envelopes', succToken + '.json'), 'utf8'));
    assert.equal(envelope.prompt.includes('RUN ARTIFACT INHERITANCE'), true);
    assert.equal(envelope.prompt.includes('src/part1.js'), true);
    assert.equal(envelope.prompt.includes('ITEM-2'), true);
    assert.equal(envelope.prompt.includes(inheritance.source_evidence[0].rel_path), true);
    assert.equal(envelope.prompt.includes(inheritance.source_evidence[0].sha256), true);
    assert.equal(envelope.prompt.includes('> Complete part2 only.'), true);

    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-inh-1',
        project_id: 'proj-inh',
        workspace_id: 'main',
        workspace_path: repo,
        controller_id: 'e9f00000-0000-4000-8000-000000000091',
        executor: 'agy-cli',
        task_id: succTaskId,
        task_token: succToken,
        owner: 'test-inherit'
      }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    const sendOut = runNode('src/driver/agy-primary-task-runner.js', ['send', succToken], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-inh-1'
    });
    assert.equal(sendOut.status, 0, sendOut.stdout + sendOut.stderr);
    assert.equal(sendOut.json.ok, true);

    // Source evidence, locked completed item, and user dirty file are untouched.
    assert.equal(shaFile(path.join(root, 'state', 'agy-cli', srcToken + '.plan.json')), srcJournalBefore);
    assert.equal(shaFile(path.join(root, 'state', 'agy-cli', srcToken + '.plan.events.jsonl')), srcEventsBefore);
    assert.equal(shaFile(path.join(repo, 'src', 'part1.js')), completedBefore);
    assert.equal(shaFile(path.join(repo, 'user-dirty.txt')), userDirtyBefore);
    assert.equal(shaFile(partialBlob), inheritance.partial_artifacts[0].sha256);
    assert.equal(fs.readFileSync(path.join(repo, 'src', 'part2.js'), 'utf8'), 'exports.two = 2;\n');

    const colOut = runNode('src/collect/controller-loop.js', ['collect', succToken], env);
    assert.equal(colOut.status, 0, colOut.stdout + colOut.stderr);
    const colJson = JSON.parse(fs.readFileSync(path.join(root, 'collections', succToken + '.json'), 'utf8'));
    assert.equal(colJson.inheritance_evidence.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');
    assert.equal(colJson.inheritance_evidence.source_evidence_immutable, true);
    assert.equal(colJson.inheritance_evidence.completed_items_preserved, true);
    assert.equal(colJson.inheritance_evidence.preexisting_user_dirty_preserved, true);

    const revOut = runNode('src/collect/controller-loop.js', ['review', succToken, 'ACCEPTED', 'Remaining item verified'], env);
    assert.equal(revOut.status, 0, revOut.stdout + revOut.stderr);
    fs.writeFileSync(partialBlob, 'tampered synthetic snapshot');
    assert.throws(() => runInheritance.verifyInheritanceSnapshot({ root, spec: inheritance, taskToken: succToken }),
      /INHERITANCE_SNAPSHOT_HASH_MISMATCH/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('inheritance rejects bad hashes, conflicting active/unknown writers, same-token replay, and locked-item tampering', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'inherit-neg-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeRepo(base);
  const stub = makeAgyInheritanceStub(base);
  const srcToken = 'DOT_SOURCE_NEG_20261228_01';
  const srcTaskId = 'DOT-SOURCE-NEG-20261228-01';
  const succToken = 'DOT_SUCC_NEG_20261228_01';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1'
  };

  try {
    const valid = seedAgyFailedSource(root, repo, srcToken, srcTaskId, { truncated: false });

    // 1. Same-token replay is forbidden.
    const sameTok = runInheritance.validateInheritanceContract(valid, {
      currentTaskToken: srcToken,
      currentWorkspace: repo,
      mutation: 'ALLOW',
      writeScope: ['src/part2.js']
    });
    assert.equal(sameTok.ok, false);
    assert.ok(sameTok.issues.includes('INHERITANCE_SAME_TOKEN_REPLAY_FORBIDDEN'));

    // 2. Bad source evidence hash fails closed before any send.
    const badEvidence = {
      ...valid,
      source_evidence: [{ ...valid.source_evidence[0], sha256: 'F'.repeat(64) }, valid.source_evidence[1]]
    };
    const badEvCheck = runInheritance.verifyInheritanceOnDisk({
      root, spec: badEvidence, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(badEvCheck.ok, false);
    assert.equal(badEvCheck.code, 'INHERITANCE_SOURCE_EVIDENCE_HASH_MISMATCH');

    const wrongSource = runInheritance.verifyInheritanceOnDisk({
      root, spec: { ...valid, source_task_id: 'DOT-OTHER-SOURCE-20261228' },
      workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(wrongSource.ok, false);
    assert.equal(wrongSource.code, 'INHERITANCE_SOURCE_EVIDENCE_IDENTITY_MISMATCH');

    // 3. Bad artifact hash fails closed.
    const badArt = {
      ...valid,
      completed_artifacts: [{ ...valid.completed_artifacts[0], sha256: 'A'.repeat(64) }]
    };
    const badArtCheck = runInheritance.verifyInheritanceOnDisk({
      root, spec: badArt, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(badArtCheck.ok, false);
    assert.equal(badArtCheck.code, 'INHERITANCE_COMPLETED_ARTIFACT_HASH_MISMATCH');

    // 4. Conflicting active writer / UNKNOWN source lease fails closed and never touches source lease.
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY };
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      poolStore.writeConfig(root, {
        schema_version: 1, capacity: 1,
        resources: [{
          worker_id: 'agy-neg-inh', project_id: 'proj-inh', workspace_id: 'main',
          workspace_path: repo, controller_id: 'e9f00000-0000-4000-8000-000000000092',
          executor: 'agy-cli', status: 'REGISTERED'
        }]
      });
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-neg-inh', project_id: 'proj-inh', workspace_id: 'main',
        workspace_path: repo, controller_id: 'e9f00000-0000-4000-8000-000000000092',
        executor: 'agy-cli', task_id: srcTaskId, task_token: srcToken, owner: 'src-active'
      }).ok, true);
      assert.equal(poolStore.markSlotUnknown(root, {
        worker_id: 'agy-neg-inh', task_id: srcTaskId, task_token: srcToken, workspace_path: repo
      }, { reason_code: 'AR05_UNKNOWN' }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }
    const leaseCheck = runInheritance.verifyInheritanceOnDisk({
      root, spec: valid, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(leaseCheck.ok, false);
    assert.equal(leaseCheck.code, 'INHERITANCE_SOURCE_UNKNOWN_LEASE_NOT_ISOLATED');
    // Confirm source UNKNOWN lease was never altered or released.
    assert.equal(poolStore.readLease(root, 'agy-neg-inh').state, 'UNKNOWN');

    // Release lease in test setup to test post-run tamper refusal cleanly.
    fs.unlinkSync(path.join(root, 'state', 'worker-pool', 'leases', 'agy-neg-inh.json'));
    fs.rmSync(path.join(root, 'state', 'worker-pool', 'workspace-locks'), { recursive: true, force: true });

    // 5. Strict FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE rejects degraded evidence.
    const degradedSpec = {
      ...seedAgyFailedSource(root, repo, 'DOT_SOURCE_DEGR_20261228_01', 'DOT-SOURCE-DEGR-20261228-01', { truncated: true }),
      degradation_policy: 'FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE'
    };
    const failClosed = runInheritance.verifyInheritanceOnDisk({
      root, spec: degradedSpec, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(failClosed.ok, false);
    assert.equal(failClosed.code, 'INHERITANCE_INSUFFICIENT_EVIDENCE_REJECTED');

    // 6. Locked completed artifact tampering during execution fails send & blocks collect.
    const tamperToken = 'DOT_SUCC_TAMPER_20261228_01';
    const tamperTaskId = 'DOT-SUCC-TAMPER-20261228-01';
    const batchId = 'BATCH_INHERIT_TAMPER_20261228';
    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', tamperToken + '.json'), JSON.stringify({
      schema_version: 1, executor: 'agy-cli', task_token: tamperToken, task_id: tamperTaskId,
      batch_id: batchId, batch_title: 'Tamper Check Batch', create_batch_if_missing: true,
      purpose: 'Verify locked completed artifact tamper causes FAILED_UNKNOWN_NO_RETRY',
      mode: 'Agent', mutation: 'ALLOW', allowed_write_files: ['src/part2.js'],
      model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/part2.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo,
      run_artifact_inheritance: valid
    }, null, 2));
    fs.writeFileSync(path.join(root, 'dispatch-prompts', tamperToken + '.md'),
      'Complete ITEM-2 in src/part2.js only. '.repeat(5));
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Tamper Check Batch'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, tamperToken, tamperTaskId, 'Verify locked completed artifact tamper causes FAILED_UNKNOWN_NO_RETRY'], env).status, 0);
    assert.equal(runNode('src/dispatch/controller-dispatch-task.js', ['prepare', tamperToken], env).status, 0);

    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = stub;
    try {
      assert.equal(poolStore.acquireSlotLease(root, {
        worker_id: 'agy-neg-inh', project_id: 'proj-inh', workspace_id: 'main',
        workspace_path: repo, controller_id: 'e9f00000-0000-4000-8000-000000000092',
        executor: 'agy-cli', task_id: tamperTaskId, task_token: tamperToken, owner: 'tamper-test'
      }).ok, true);
    } finally {
      if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
      if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
    }

    const tamperOut = runNode('src/driver/agy-primary-task-runner.js', ['send', tamperToken], {
      ...env, CONTROLLER_LOOP_WORKER_ID: 'agy-neg-inh', FAKE_INHERIT_SCENARIO: 'tamper-completed'
    });
    assert.notEqual(tamperOut.status, 0);
    assert.equal(tamperOut.json.code, 'AGY_INHERITANCE_CONSTRAINT_VIOLATION');
    assert.equal(tamperOut.json.submission_state, 'UNKNOWN');
    assert.equal(tamperOut.json.no_retry, true);
    assert.equal(fs.existsSync(path.join(root, 'dispatches', tamperToken + '.json')), false);
    assert.notEqual(runNode('src/collect/controller-loop.js', ['collect', tamperToken], env).status, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Cursor historical disconnect/quota failure uses the same inheritance contract and legacy tasks remain unchanged', () => {
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'inherit-cursor-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeRepo(base, 'ws-cursor');
  const stub = makeAgyInheritanceStub(base);
  const srcToken = 'DOT_CURSOR_DISCONNECT_20261228';
  const srcTaskId = 'DOT-CURSOR-DISCONNECT-20261228';
  const succToken = 'DOT_SUCC_FROM_CURSOR_20261228';
  const succTaskId = 'DOT-SUCC-FROM-CURSOR-20261228';
  const batchId = 'BATCH_FROM_CURSOR_20261228';
  const env = {
    CONTROLLER_LOOP_ROOT: root,
    CONTROLLER_LOOP_WS_MAIN: repo,
    CONTROLLER_LOOP_TOOL_AGY: stub,
    CONTROLLER_LOOP_WAKE_OFFLINE: '1'
  };

  try {
    fs.mkdirSync(path.join(root, 'dispatches'), { recursive: true });
    fs.mkdirSync(path.join(root, 'state', 'dispatch-auto-runtime'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'part1.js'), 'exports.one = 1;\n');
    const receiptRel = `dispatches/${srcToken}.json`;
    const runtimeRel = `state/dispatch-auto-runtime/${srcToken}.json`;
    fs.writeFileSync(path.join(root, receiptRel), JSON.stringify({
      schema_version: 1, task_token: srcToken, task_id: srcTaskId, status: 'SUBMITTED', no_retry: true
    }));
    fs.writeFileSync(path.join(root, runtimeRel), JSON.stringify({
      schema_version: 1, task_token: srcToken, task_id: srcTaskId, status: 'DECISION_REQUIRED', no_retry: true
    }));

    const cursorSpec = {
      schema_version: 1,
      opt_in: true,
      require_new_session: true,
      source_task_token: srcToken,
      source_task_id: srcTaskId,
      source_executor: 'cursor',
      source_outcome: 'DISCONNECTED_UNKNOWN_NO_RETRY',
      source_workspace: repo,
      source_delivery_policy: 'NO_RETRY_PRESERVE_UNKNOWN',
      source_evidence: [
        { kind: 'receipt', rel_path: receiptRel, sha256: shaFile(path.join(root, receiptRel)) },
        { kind: 'runtime', rel_path: runtimeRel, sha256: shaFile(path.join(root, runtimeRel)) }
      ],
      preexisting_user_dirty: [
        { path: 'user-dirty.txt', sha256: shaFile(path.join(repo, 'user-dirty.txt')) }
      ],
      completed_artifacts: [
        { path: 'src/part1.js', intent: 'MODIFY', sha256: shaFile(path.join(repo, 'src', 'part1.js')), item_id: 'C-1', summary: 'Completed before Cursor disconnect' }
      ],
      partial_artifacts: [],
      remaining_items: [
        { item_id: 'C-2', description: 'Complete src/part2.js', paths: ['src/part2.js'] }
      ],
      remaining_write_scope: ['src/part2.js']
    };

    const verified = runInheritance.verifyInheritanceOnDisk({
      root, spec: cursorSpec, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');
    assert.equal(verified.degradation_reason, 'SOURCE_EVIDENCE_PARTIAL_MISSING_COMPANION_RECORD');

    // Legacy task without run_artifact_inheritance validates and prepares identically.
    const legacyToken = 'DOT_LEGACY_NO_INHERIT_20261228';
    const legacyTaskId = 'DOT-LEGACY-NO-INHERIT-20261228';
    fs.mkdirSync(path.join(root, 'dispatch-plans'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dispatch-prompts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dispatch-plans', legacyToken + '.json'), JSON.stringify({
      schema_version: 1, executor: 'agy-cli', task_token: legacyToken, task_id: legacyTaskId,
      batch_id: batchId, batch_title: 'Legacy No Inheritance Test', create_batch_if_missing: true,
      purpose: 'Confirm legacy manifest without run_artifact_inheritance stays valid',
      mode: 'Agent', mutation: 'ALLOW', allowed_write_files: ['src/part2.js'],
      model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/part2.js'], max_tool_calls: 10, max_debug_cycles: 1, workspace: repo
    }, null, 2));
    fs.writeFileSync(path.join(root, 'dispatch-prompts', legacyToken + '.md'),
      'Legacy task prompt without run_artifact_inheritance field. '.repeat(4));
    assert.equal(runNode('src/batch/batch-supervisor.js', ['open', batchId, 'Legacy No Inheritance Test'], env).status, 0);
    assert.equal(runNode('src/batch/batch-supervisor.js', ['add', batchId, legacyToken, legacyTaskId, 'Confirm legacy manifest without run_artifact_inheritance stays valid'], env).status, 0);
    const legacyPrep = runNode('src/dispatch/controller-dispatch-task.js', ['prepare', legacyToken], env);
    assert.equal(legacyPrep.status, 0, legacyPrep.stdout + legacyPrep.stderr);
    assert.equal(legacyPrep.json.inheritance_verification, undefined);

    // Ensure bindingStore import is clean and unused active pointer untouched.
    assert.equal(fs.existsSync(bindingStore.activeBindingPath(root)), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('1435 18,059-char public Plan inheritance preserves SHA-256, full plan boundaries, remaining items, and reports AGY 9500-char prompt bound', () => {
  const agyContract = require('../../src/core/agy-cli-contract.js');
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'inherit-1435-plan-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeRepo(base, 'ws-1435');
  const srcToken = 'DOT_INFRA_86_1435_SOURCE_20261228';
  const srcTaskId = 'DOT-INFRA-86-1435-SOURCE-20261228';
  const succToken = 'DOT_INFRA_86_1435_SUCC_20261228';

  try {
    const baseSpec = seedAgyFailedSource(root, repo, srcToken, srcTaskId, { truncated: true });
    const planRel = `state/agy-cli/${srcToken}.public-plan.md`;
    const planPath = path.join(root, planRel);

    // Construct an exact 18,059-character public Plan matching 1435's preserved Plan length
    const head = `# Plan 1435 Public Projection\nTASK_ID: ${srcTaskId}\nTASK_TOKEN: ${srcToken}\n`;
    const mid = '## Middle Architectural Section\n- Preserve completed part1.\n';
    const tail = '\n## Remaining Items Tail Boundary: ITEM-2 src/part2.js\nPLAN_TOKEN: DOT_INFRA_86_1435_PLAN\n';
    const padLen = 18059 - (head.length + mid.length + tail.length);
    assert.ok(padLen > 0);
    const fillerLine = 'Line padding for synthetic 1435 long public plan projection verification.\n';
    const repeats = Math.floor(padLen / fillerLine.length);
    const rem = padLen - repeats * fillerLine.length;
    const halfRepeats = Math.floor(repeats / 2);
    const planContent = head + fillerLine.repeat(halfRepeats) + mid +
      fillerLine.repeat(repeats - halfRepeats) + 'x'.repeat(rem) + tail;
    assert.equal(planContent.length, 18059);
    fs.writeFileSync(planPath, planContent, 'utf8');
    const planSha = shaFile(planPath);

    const spec = {
      ...baseSpec,
      source_evidence: baseSpec.source_evidence.map((ev) =>
        ev.kind === 'plan' ? { ...ev, sha256: planSha } : ev
      )
    };

    const verified = runInheritance.verifyInheritanceOnDisk({
      root,
      spec,
      workspace: repo,
      currentTaskToken: succToken,
      baselineFn: derivedScope.baseline,
      safeFileFn: derivedScope.safeFile
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');
    assert.equal(verified.degradation_reason, 'SOURCE_STREAM_TRUNCATED_OR_AMBIGUOUS_DISK_HASHES_VERIFIED');

    const snapshot = runInheritance.persistInheritanceSnapshot({
      root,
      spec,
      workspace: repo,
      taskToken: succToken
    });
    verified.snapshot_sha256 = snapshot.sha256;
    assert.equal(runInheritance.verifyInheritanceSnapshot({ root, spec, taskToken: succToken }).sha256, snapshot.sha256);
    assert.equal(shaFile(planPath), planSha);
    assert.equal(shaFile(path.join(root, 'state', 'run-artifact-inheritance', 'blobs', planSha + '.bin')), planSha);

    const section = runInheritance.renderInheritancePromptSection(spec, verified, { root, taskToken: succToken });
    assert.equal(section.includes('> # Plan 1435 Public Projection'), true);
    assert.equal(section.includes('> ## Middle Architectural Section'), true);
    assert.equal(section.includes('> ## Remaining Items Tail Boundary: ITEM-2 src/part2.js'), true);
    assert.equal(section.includes('Remaining Write Scope ONLY: ["src/part2.js"]'), true);
    assert.equal(section.includes('- [ITEM-2] Finish exports.two = 2 in src/part2.js -> ["src/part2.js"]'), true);
    assert.equal(section.includes('Degradation Notice: SOURCE_STREAM_TRUNCATED_OR_AMBIGUOUS_DISK_HASHES_VERIFIED'), true);

    // Confirm existing AGY direct-Agent contract bound (MAX_PROMPT_CHARS = 9500) rejects oversized rendered prompts fail-closed
    const agyIssues = agyContract.validateAgyTaskContract(
      { executor: 'agy-cli' },
      {
        executor: 'agy-cli',
        mode: 'Agent',
        mutation: 'ALLOW',
        write_scope: ['src/part2.js'],
        model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
        prompt: section + '\n\nTASK_TOKEN: ' + succToken
      }
    );
    assert.deepEqual(agyIssues, ['AGY_PROMPT_EXCEEDS_BOUND']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('18059 and 14231 char public sources pass initial Plan/Agent contract & buildAgyArgs, avoid duplication in same-conversation Build, and fail before intent on oversize or unverified delivery', async () => {
  const agyContract = require('../../src/core/agy-cli-contract.js');
  const dispatchTask = require('../../src/dispatch/controller-dispatch-task.js');
  const probeUsageFn = () => {
    const observed_at = new Date().toISOString();
    const observations = ['weekly', '5h'].map(window => ({
      source: 'AGY_CLI_USAGE_JSON', client_kind: 'agy-cli', group: 'gemini',
      window, observed_at, remaining_pct: 95, exhausted: false
    }));
    return { ok: true, status: 'OBSERVED', source: 'AGY_CLI_USAGE_JSON', observed_at, observations };
  };

  const makeLongPlanText = (targetLength, label, taskId, taskToken, planToken) => {
    const head = `# ${label} Full Public Plan\nTASK_ID: ${taskId}\nTASK_TOKEN: ${taskToken}\n`;
    const mid = '## Middle Architectural Requirement\n- Preserve completed src/part1.js and finish src/part2.js.\n';
    const tail = `\n## Tail Boundary Requirement\n- Must finish ITEM-2 in src/part2.js.\nPLAN_TOKEN: ${planToken}\n`;
    const padLen = targetLength - (head.length + mid.length + tail.length);
    assert.ok(padLen > 0);
    const line = 'Synthetic public plan requirement line for length-grounded inheritance validation.\n';
    const reps = Math.floor(padLen / line.length);
    const rem = padLen - reps * line.length;
    const half = Math.floor(reps / 2);
    const text = head + line.repeat(half) + mid + line.repeat(reps - half) + 'z'.repeat(rem) + tail;
    assert.equal(text.length, targetLength);
    return text;
  };

  for (const [label, planChars] of [['PR297', 18059], ['1546', 14231]]) {
    const base = fs.mkdtempSync(path.join(realTmpDir(), `inherit-${label.toLowerCase()}-`));
    const root = path.join(base, 'data-root');
    fs.mkdirSync(root, { recursive: true });
    const repo = makeRepo(base, `ws-${label.toLowerCase()}`);
    const previousWorkspace = process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP;
    process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP = repo;
    const stub = path.join(base, 'fake-agy-build.js');
    fs.writeFileSync(stub, `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const prompt = args[args.length - 1] || '';
if (process.env.CAPTURE_BUILD_PROMPT_PATH) {
  fs.writeFileSync(process.env.CAPTURE_BUILD_PROMPT_PATH, prompt, 'utf8');
}
const conv = args[args.indexOf('--conversation') + 1];
const model = args[args.indexOf('--model') + 1];
const token = (prompt.match(/TASK_TOKEN:\\s*([A-Z0-9_]+)/) || [])[1] || '';
fs.writeFileSync(path.join(process.cwd(), 'src', 'part2.js'), 'exports.two = 2;\\n');
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: conv, init: { model } }) + '\\n');
process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: 'Build complete.\\nTASK_TOKEN: ' + token } }) + '\\n');
`, 'utf8');

    const srcToken = `DOT_INFRA_86_${label}_SRC_20261228`;
    const srcTaskId = `DOT-INFRA-86-${label}-SRC-20261228`;
    const succToken = `DOT_INFRA_86_${label}_SUCC_20261228`;
    const succTaskId = `DOT-INFRA-86-${label}-SUCC-20261228`;
    const succPlanToken = `DOT_INFRA_86_${label}_PLAN_20261228`;
    const batchId = `BATCH_INFRA_${label}_20261228`;

    try {
      const baseSpec = seedAgyFailedSource(root, repo, srcToken, srcTaskId, { truncated: true });
      const srcPlanRel = `state/agy-cli/${srcToken}.public-plan.md`;
      const srcPlanPath = path.join(root, srcPlanRel);
      const srcPlanText = makeLongPlanText(planChars, label, srcTaskId, srcToken, `${srcToken}_PLAN`);
      fs.writeFileSync(srcPlanPath, srcPlanText, 'utf8');
      const srcPlanSha = shaFile(srcPlanPath);

      const inheritance = {
        ...baseSpec,
        source_evidence: baseSpec.source_evidence.map((ev) =>
          ev.kind === 'plan' ? { ...ev, sha256: srcPlanSha } : ev
        )
      };

      const verified = runInheritance.verifyInheritanceOnDisk({
        root, spec: inheritance, workspace: repo, currentTaskToken: succToken,
        baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
      });
      assert.equal(verified.ok, true);
      const snapshot = runInheritance.persistInheritanceSnapshot({
        root, spec: inheritance, workspace: repo, taskToken: succToken
      });
      verified.snapshot_sha256 = snapshot.sha256;

      // 1. Direct contract() & buildAgyArgs for Plan phase preserve full 18059 / 14231 source
      const manifest = {
        schema_version: 1,
        executor: 'agy-cli',
        task_token: succToken,
        task_id: succTaskId,
        plan_token: succPlanToken,
        batch_id: batchId,
        batch_title: `Real length ${label} inheritance verification`,
        create_batch_if_missing: true,
        purpose: `Verify ${planChars} char public plan inheritance through Plan and same-conversation Build`,
        mode: 'Plan',
        mutation: 'READ_ONLY',
        allowed_write_files: [],
        build_mutation: 'ALLOW',
        build_allowed_write_files: ['src/part2.js'],
        plan_model_profile: { model: 'Gemini Helium', context: 'default', reasoning: 'High', fast: false },
        build_model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
        deliverables: ['src/part2.js'],
        max_tool_calls: 10,
        max_debug_cycles: 1,
        workspace: repo,
        codex_thread_id: '01a2785c-625d-79a1-b728-68899efd09e7',
        codex_thread_title: 'Multiagent Loop',
        run_artifact_inheritance: inheritance
      };

      const savedOffline = process.env.CONTROLLER_LOOP_WAKE_OFFLINE;
      let envelope;
      process.env.CONTROLLER_LOOP_WAKE_OFFLINE = '1';
      try {
        envelope = dispatchTask.contract(
          manifest,
          'Produce and execute the continuation plan using the inherited verified public plan and remaining items only. '.repeat(2),
          { root }
        );
      } finally {
        if (savedOffline === undefined) delete process.env.CONTROLLER_LOOP_WAKE_OFFLINE; else process.env.CONTROLLER_LOOP_WAKE_OFFLINE = savedOffline;
      }

      // Negative: a secret inside the long inherited public plan fails closed during contract construction
      const leakyPlanText = srcPlanText.replace('## Middle Architectural Requirement', '## Middle Architectural Requirement\nBearer secretLeakInsideLongPlan12345');
      const leakyPlanRel = `state/agy-cli/${srcToken}.leaky-plan.md`;
      fs.writeFileSync(path.join(root, leakyPlanRel), leakyPlanText, 'utf8');
      const leakySha = shaFile(path.join(root, leakyPlanRel));
      const leakyManifest = {
        ...manifest,
        run_artifact_inheritance: {
          ...inheritance,
          source_evidence: inheritance.source_evidence.map((ev) =>
            ev.kind === 'plan' ? { ...ev, rel_path: leakyPlanRel, sha256: leakySha } : ev
          )
        }
      };
      assert.throws(
        () => dispatchTask.contract(
          leakyManifest,
          'Produce and execute the continuation plan using the inherited verified public plan and remaining items only. '.repeat(2),
          { root }
        ),
        /AGY_PROMPT_SECRET_REJECTED_NO_SEND/
      );

      assert.equal(envelope.prompt.includes(`> # ${label} Full Public Plan`), true);
      assert.equal(envelope.prompt.includes('> ## Middle Architectural Requirement'), true);
      assert.equal(envelope.prompt.includes('> ## Tail Boundary Requirement'), true);
      assert.equal(envelope.prompt.includes(srcPlanSha), true);
      assert.equal(envelope.prompt.includes('Remaining Write Scope ONLY: ["src/part2.js"]'), true);
      assert.equal(envelope.prompt.includes('- [ITEM-2] Finish exports.two = 2 in src/part2.js -> ["src/part2.js"]'), true);
      assert.deepEqual(agyContract.validateAgyTaskContract(manifest, envelope), []);

      const planCliPrompt = envelope.prompt.slice(0, -(`\nTASK_TOKEN: ${succToken}`).length) + `\nPLAN_TOKEN: ${succPlanToken}`;
      const planArgs = agyContract.buildAgyArgs({
        phase: 'plan',
        model: 'gemini-helium-high',
        effort: 'high',
        prompt: planCliPrompt
      });
      assert.equal(planArgs.args.at(-1), planCliPrompt);
      assert.ok(planArgs.prompt_chars > 9500 && planArgs.prompt_chars <= agyContract.MAX_INHERITED_PROMPT_CHARS);

      // 2. Same-conversation Build retains full reviewed Plan, constraints, and remaining items WITHOUT duplicating source plan
      const convId = '33333333-4444-4555-8666-777777778888';
      const planInvId = 'agy_inv_33333333-4444-4555-8666-777777778888';
      const reviewedPlanFile = path.join(root, 'state', 'agy-plans', `${succToken}.plan.md`);
      fs.mkdirSync(path.dirname(reviewedPlanFile), { recursive: true });
      const reviewedPlanText = makeLongPlanText(planChars, `${label}-REVIEWED`, succTaskId, succToken, succPlanToken);
      fs.writeFileSync(reviewedPlanFile, reviewedPlanText, 'utf8');
      const reviewedPlanSha = shaFile(reviewedPlanFile);

      const planJournalPath = path.join(root, 'state', 'agy-cli', `${succToken}.plan.json`);
      fs.writeFileSync(planJournalPath, JSON.stringify({
        schema_version: 1,
        executor: 'agy-cli',
        phase: 'plan',
        mode: 'Plan',
        task_id: succTaskId,
        task_token: succToken,
        status: 'COMPLETED',
        submission_state: 'SUBMITTED',
        no_retry: true,
        conversation_id: convId,
        local_invocation_id: planInvId,
        canonical_prompt_sha256: agyContract.sha256(envelope.prompt),
        inheritance_contract_sha256: verified.contract_sha256,
        inheritance_snapshot_sha256: snapshot.sha256,
        source_task_token: srcToken,
        plan_token: succPlanToken,
        plan_file: reviewedPlanFile,
        plan_sha256: reviewedPlanSha,
        workspace: repo
      }, null, 2));

      const reviewFile = path.join(root, 'reviews', `${succToken}.json`);
      fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
      fs.writeFileSync(reviewFile, JSON.stringify({
        schema_version: 1,
        task_id: succTaskId,
        task_token: succToken,
        decision: 'ACCEPTED'
      }, null, 2));
      const reviewSha = shaFile(reviewFile);

      bindingStore.writeTaskBinding(root, {
        schema_version: 1,
        state: 'ARMED',
        no_retry: true,
        executor: 'agy-cli',
        task_id: succTaskId,
        task_token: succToken,
        phase: 'BuildComplete',
        plan_token: succPlanToken,
        expected_workspace: repo,
        expected_model: 'gemini-4-hydrogen-high',
        codex_thread_id: '01a2785c-625d-79a1-b728-68899efd09e7',
        codex_thread_title: 'Multiagent Loop',
        plans_directory: path.dirname(reviewedPlanFile),
        conversation_id: convId,
        plan_local_invocation_id: planInvId,
        plan_provider_generation_id: null,
        build_plan_file: reviewedPlanFile,
        build_plan_sha256: reviewedPlanSha,
        plan_review_sha256: reviewSha
      });

      const partialPath = path.join(repo, 'src', 'part2.js');
      const partialBeforeBuild = fs.readFileSync(partialPath);
      const captureFile = path.join(base, 'captured-build-prompt.txt');
      process.env.CAPTURE_BUILD_PROMPT_PATH = captureFile;
      process.env.CONTROLLER_LOOP_WAKE_OFFLINE = '1';
      try {
        const buildOut = await dispatchTask.invokeBuildOnce(manifest, envelope, {
          root,
          workspace: repo,
          agyExe: stub, probeUsageFn
        });
        assert.equal(buildOut.stage, 'AGY_BUILD_COMPLETED_NO_RETRY');
      } finally {
        delete process.env.CAPTURE_BUILD_PROMPT_PATH;
        if (savedOffline === undefined) delete process.env.CONTROLLER_LOOP_WAKE_OFFLINE; else process.env.CONTROLLER_LOOP_WAKE_OFFLINE = savedOffline;
      }

      const capturedBuildPrompt = fs.readFileSync(captureFile, 'utf8');
      assert.ok(capturedBuildPrompt.length <= agyContract.MAX_BUILD_PROMPT_CHARS);
      assert.equal(capturedBuildPrompt.includes(`# ${label}-REVIEWED Full Public Plan`), true);
      assert.equal(capturedBuildPrompt.includes('## Tail Boundary Requirement'), true);
      assert.equal(capturedBuildPrompt.includes('already delivered in full in same-conversation Plan turn'), true);
      assert.equal(capturedBuildPrompt.includes(`plan_local_invocation_id=${planInvId}`), true);
      assert.equal(capturedBuildPrompt.includes(`canonical_prompt_sha256=${agyContract.sha256(envelope.prompt)}`), true);
      assert.equal(capturedBuildPrompt.includes(`> # ${label} Full Public Plan`), false);
      assert.equal(capturedBuildPrompt.includes('Remaining Write Scope ONLY: ["src/part2.js"]'), true);
      assert.equal(capturedBuildPrompt.includes('- [ITEM-2] Finish exports.two = 2 in src/part2.js -> ["src/part2.js"]'), true);

      // Restore the original partial fixture so independent negative checks reach their intended guard.
      fs.writeFileSync(partialPath, partialBeforeBuild);

      // 3. Negative: unverified same-conversation Plan delivery or oversize reviewed Plan fails BEFORE intent exists
      const intentFile = path.join(root, 'state', 'agy-build-invocations', `${succToken}.json`);
      fs.unlinkSync(intentFile);
      const eventsFile = path.join(root, 'state', 'agy-cli', `${succToken}.build.events.jsonl`);
      if (fs.existsSync(eventsFile)) fs.unlinkSync(eventsFile);

      const tamperedPlanJournal = JSON.parse(fs.readFileSync(planJournalPath, 'utf8'));
      fs.writeFileSync(planJournalPath, JSON.stringify({
        ...tamperedPlanJournal,
        canonical_prompt_sha256: 'F'.repeat(64)
      }, null, 2));
      process.env.CONTROLLER_LOOP_WAKE_OFFLINE = '1';
      try {
        await assert.rejects(
          () => dispatchTask.invokeBuildOnce(manifest, envelope, { root, workspace: repo, agyExe: stub, probeUsageFn }),
          /AGY_BUILD_INHERITED_PLAN_DELIVERY_UNVERIFIED_NO_RETRY/
        );
      } finally {
        if (savedOffline === undefined) delete process.env.CONTROLLER_LOOP_WAKE_OFFLINE; else process.env.CONTROLLER_LOOP_WAKE_OFFLINE = savedOffline;
      }
      assert.equal(fs.existsSync(intentFile), false);

      // Restore verified journal, then exceed the Build bound only after adding the wrapper.
      fs.writeFileSync(planJournalPath, JSON.stringify(tamperedPlanJournal, null, 2));
      const oversizedPlan = reviewedPlanText + '\n' + 'x'.repeat(agyContract.MAX_BUILD_PROMPT_CHARS - 100 - reviewedPlanText.length);
      assert.ok(oversizedPlan.length < agyContract.MAX_BUILD_PROMPT_CHARS);
      fs.writeFileSync(reviewedPlanFile, oversizedPlan, 'utf8');
      const oversizedSha = shaFile(reviewedPlanFile);
      const existingBinding = bindingStore.readTaskBinding(root, succToken);
      bindingStore.writeTaskBinding(root, {
        ...existingBinding,
        build_plan_sha256: oversizedSha
      }, { expectedTaskSha256: bindingStore.bindingDigest(existingBinding) });

      process.env.CONTROLLER_LOOP_WAKE_OFFLINE = '1';
      try {
        await assert.rejects(
          () => dispatchTask.invokeBuildOnce(manifest, envelope, { root, workspace: repo, agyExe: stub, probeUsageFn }),
          /AGY_PROMPT_EXCEEDS_BOUND/
        );
      } finally {
        if (savedOffline === undefined) delete process.env.CONTROLLER_LOOP_WAKE_OFFLINE; else process.env.CONTROLLER_LOOP_WAKE_OFFLINE = savedOffline;
      }
      assert.equal(fs.existsSync(intentFile), false);
    } finally {
      if (previousWorkspace === undefined) delete process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP; else process.env.CONTROLLER_LOOP_WS_MULTIAGENT_LOOP = previousWorkspace;
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test('retained 1955 public partial excerpt is consumed explicitly as unverified context in a new independent Run, with source revalidation, exclusive ownership, and 0036/scope/identity negative guards', () => {
  const agyPublicRecovery = require('../../src/core/agy-public-plan-recovery.js');
  const dispatchTask = require('../../src/dispatch/controller-dispatch-task.js');
  const base = fs.mkdtempSync(path.join(realTmpDir(), 'inherit-partial-handoff-'));
  const root = path.join(base, 'data-root');
  fs.mkdirSync(root, { recursive: true });
  const repo = makeRepo(base, 'ws-partial');
  const srcToken = 'DOT_INFRA_SRC_1955_20261229';
  const srcTaskId = 'DOT-INFRA-SRC-1955-20261229';
  const emptyToken = 'DOT_INFRA_SRC_0036_20261229';
  const emptyTaskId = 'DOT-INFRA-SRC-0036-20261229';
  const succToken = 'DOT_INFRA_SUCC_1955_20261229';
  const succTaskId = 'DOT-INFRA-SUCC-1955-20261229';
  const batchId = 'BATCH_PARTIAL_INHERIT_20261229';
  const conv = '44444444-5555-4666-8777-888888888888';
  const invId = 'agy_inv_44444444-5555-4666-8777-888888888888';

  try {
    const saved = { ws: process.env.CONTROLLER_LOOP_WS_MAIN, agy: process.env.CONTROLLER_LOOP_TOOL_AGY, rootEnv: process.env.CONTROLLER_LOOP_ROOT };
    process.env.CONTROLLER_LOOP_ROOT = root;
    process.env.CONTROLLER_LOOP_WS_MAIN = repo;
    process.env.CONTROLLER_LOOP_TOOL_AGY = path.join(base, 'unused-agy.js');

    poolStore.writeConfig(root, {
      schema_version: 1,
      capacity: 1,
      resources: [{
        worker_id: 'agy-part-1',
        project_id: 'proj-part',
        workspace_id: 'main',
        workspace_path: repo,
        controller_id: 'e9f00000-0000-4000-8000-000000000093',
        executor: 'agy-cli',
        status: 'REGISTERED'
      }]
    });

    // Seed stopped 1955 source Plan run (different model from successor to prove revalidation uses source identity, not successor identity).
    fs.mkdirSync(path.join(root, 'state', 'agy-cli'), { recursive: true });
    fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
    fs.mkdirSync(path.join(root, 'state', 'dispatch-auto-runtime'), { recursive: true });
    const srcTask = {
      task_id: srcTaskId,
      task_token: srcToken,
      plan_token: 'DOT_INFRA_SRC_1955_PLAN_20261229',
      executor: 'agy-cli',
      mode: 'Plan',
      workspace: repo,
      model_profile: { model: 'Gemini Helium', reasoning: 'High', context: 'default', fast: false }
    };
    fs.writeFileSync(path.join(root, 'tasks', srcToken + '.json'), JSON.stringify(srcTask, null, 2));
    fs.writeFileSync(path.join(root, 'state', 'dispatch-auto-runtime', srcToken + '.json'), JSON.stringify({
      schema_version: 1, task_id: srcTaskId, task_token: srcToken,
      status: 'DECISION_REQUIRED', runner_exit_code: 2, no_retry: true,
      runner_exited_at: '2026-12-29T01:00:00Z'
    }, null, 2));

    const prefix = '## Source 1955 Partial Finding\n- Check src/part2.js exports only.\n';
    const tail = '\n## Truncated Tail\n- Missing footer.';
    const eventsRel = `state/agy-cli/${srcToken}.plan.events.jsonl`;
    const journalRel = `state/agy-cli/${srcToken}.plan.json`;
    const eventsPath = path.join(root, eventsRel);
    const journalPath = path.join(root, journalRel);
    const eventsRaw = [
      { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
      { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false,
        visible_response_truncated: true, visible_response_sanitized: prefix,
        response_chars: 14000, response_sha256: 'A'.repeat(64) },
      { type: 'visible_diagnostic_summary', conversation_id: conv,
        stream_anomaly: { stream_ambiguous: true, reason_codes: ['TRUNCATED_DISK_PROJECTION'] },
        visible_excerpt: { head: prefix, tail, truncated: true, original_chars: 14000 } }
    ].map(x => JSON.stringify(x)).join('\n') + '\n';
    fs.writeFileSync(eventsPath, eventsRaw);
    const eventsSha = shaFile(eventsPath);
    fs.writeFileSync(journalPath, JSON.stringify({
      schema_version: 1, executor: 'agy-cli', phase: 'plan', mode: 'Plan',
      task_id: srcTaskId, task_token: srcToken, plan_token: srcTask.plan_token,
      status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_RESPONSE_TOKEN_MISMATCH',
      submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
      requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
      conversation_id: conv, local_invocation_id: invId, workspace: repo,
      visible_response_truncated: true, events_truncated: false,
      events_file: eventsPath, events_sha256: eventsSha
    }, null, 2));
    const journalSha = shaFile(journalPath);

    const retained = agyPublicRecovery.retainAgyPartialHandoff(root, srcToken, srcTask, eventsSha);
    assert.equal(retained.classification, agyPublicRecovery.PARTIAL_HANDOFF_CLASSIFICATIONS.BOUNDED_PARTIAL_VISIBLE);
    const partialRel = retained.manifest_rel;
    const partialSha = shaFile(path.join(root, partialRel));

    const inheritanceSpec = {
      schema_version: 1,
      opt_in: true,
      require_new_session: true,
      source_task_token: srcToken,
      source_task_id: srcTaskId,
      source_executor: 'agy-cli',
      source_outcome: 'FAILED_UNKNOWN_NO_RETRY',
      source_workspace: repo,
      source_delivery_policy: 'NO_RETRY_PRESERVE_UNKNOWN',
      source_evidence: [
        { kind: 'journal', rel_path: journalRel, sha256: journalSha },
        { kind: 'events', rel_path: eventsRel, sha256: eventsSha },
        { kind: 'partial_response', rel_path: partialRel, sha256: partialSha }
      ],
      preexisting_user_dirty: [
        { path: 'user-dirty.txt', sha256: shaFile(path.join(repo, 'user-dirty.txt')) }
      ],
      completed_artifacts: [],
      partial_artifacts: [],
      remaining_items: [
        { item_id: 'ITEM-2', description: 'Complete src/part2.js with unverified 1955 excerpt as context only', paths: ['src/part2.js'] }
      ],
      remaining_write_scope: ['src/part2.js'],
      degradation_policy: 'EXPLICIT_DEGRADE_NO_FAKE_PASS'
    };

    // Successor uses a DIFFERENT model (Gemini Hydrogen) and fresh task token; source revalidation still succeeds against source task identity.
    const succManifest = {
      schema_version: 1,
      executor: 'agy-cli',
      task_token: succToken,
      task_id: succTaskId,
      batch_id: batchId,
      batch_title: 'Partial Handoff Inheritance Test',
      create_batch_if_missing: true,
      purpose: 'Consume bounded partial excerpt in a new independent Run',
      mode: 'Agent',
      mutation: 'ALLOW',
      allowed_write_files: ['src/part2.js'],
      model_profile: { model: 'Gemini Hydrogen', context: 'default', reasoning: 'High', fast: false },
      deliverables: ['src/part2.js'],
      max_tool_calls: 8,
      max_debug_cycles: 1,
      workspace: repo,
      run_artifact_inheritance: inheritanceSpec
    };

    const envelope = dispatchTask.contract(
      succManifest,
      'Complete ITEM-2 in src/part2.js while treating the retained 1955 partial response strictly as unverified context. '.repeat(2),
      { root }
    );
    assert.equal(envelope.prompt.includes('--- UNVERIFIED PARTIAL RESPONSE FROM STOPPED UNKNOWN RUN ---'), true);
    assert.equal(envelope.prompt.includes('NOT a valid Plan or Build completion'), true);
    assert.equal(envelope.prompt.includes('> ## Source 1955 Partial Finding'), true);
    assert.equal(envelope.prompt.includes('TRUNCATED_OMITTED_TEXT_NOT_RECONSTRUCTED'), true);
    assert.equal(envelope.prompt.includes(`journal_sha256=${journalSha}`), true);

    const verifiedDegraded = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile,
      taskContractContext: { mutation: 'ALLOW', writeScope: ['src/part2.js'] }
    });
    assert.equal(verifiedDegraded.ok, true);
    assert.equal(verifiedDegraded.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');
    assert.equal(verifiedDegraded.degradation_reason, 'SOURCE_PARTIAL_UNVERIFIED_CONTEXT_ONLY');

    // Requiring exclusive successor write ownership rejects when successor has no pool lease/lock yet, and passes once acquired.
    const missingOwnership = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      requireSuccessorOwnership: true,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile,
      taskContractContext: { mutation: 'ALLOW', writeScope: ['src/part2.js'] }
    });
    assert.equal(missingOwnership.ok, false);
    assert.equal(missingOwnership.code, 'INHERITANCE_SUCCESSOR_WRITE_OWNERSHIP_REQUIRED');

    assert.equal(poolStore.acquireSlotLease(root, {
      worker_id: 'agy-part-1', project_id: 'proj-part', workspace_id: 'main',
      workspace_path: repo, controller_id: 'e9f00000-0000-4000-8000-000000000093',
      executor: 'agy-cli', task_id: succTaskId, task_token: succToken, owner: 'succ-run'
    }).ok, true);
    const ownedCheck = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      requireSuccessorOwnership: true,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile,
      taskContractContext: { mutation: 'ALLOW', writeScope: ['src/part2.js'] }
    });
    assert.equal(ownedCheck.ok, true);
    assert.equal(ownedCheck.status, 'DEGRADED_INSUFFICIENT_EVIDENCE');

    const snap = runInheritance.persistInheritanceSnapshot({ root, spec: inheritanceSpec, workspace: repo, taskToken: succToken });
    assert.equal(runInheritance.verifyInheritanceSnapshot({ root, spec: inheritanceSpec, taskToken: succToken }).sha256, snap.sha256);

    // Negative 1: FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE rejects partial unverified context.
    const failClosed = runInheritance.verifyInheritanceOnDisk({
      root,
      spec: { ...inheritanceSpec, degradation_policy: 'FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE' },
      workspace: repo, currentTaskToken: succToken,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(failClosed.ok, false);
    assert.equal(failClosed.code, 'INHERITANCE_INSUFFICIENT_EVIDENCE_REJECTED');

    // Negative 2: Scope expansion (including READ_ONLY successor with non-empty remaining_write_scope) fails closed.
    const readOnlyExpanded = runInheritance.validateInheritanceContract(inheritanceSpec, {
      currentTaskToken: succToken,
      currentWorkspace: repo,
      mutation: 'READ_ONLY',
      writeScope: [],
      hasDerivedScopePolicy: false
    });
    assert.equal(readOnlyExpanded.ok, false);
    assert.ok(readOnlyExpanded.issues.includes('INHERITANCE_REMAINING_SCOPE_EXCEEDS_TASK_SCOPE'));

    // Negative 3: Mixing kind='plan' and kind='partial_response' is forbidden.
    const planRel = `state/agy-cli/${srcToken}.public-plan.md`;
    fs.writeFileSync(path.join(root, planRel), '# fake\n');
    const mixedCheck = runInheritance.validateInheritanceContract({
      ...inheritanceSpec,
      source_evidence: [...inheritanceSpec.source_evidence, { kind: 'plan', rel_path: planRel, sha256: shaFile(path.join(root, planRel)) }]
    }, { currentTaskToken: succToken, currentWorkspace: repo });
    assert.equal(mixedCheck.ok, false);
    assert.ok(mixedCheck.issues.includes('INHERITANCE_PARTIAL_AND_PLAN_CONFLICT'));

    // Negative 4: 0036 NO_USABLE_OUTPUT manifest cannot be consumed as partial_response.
    const emptyEventsRel = `state/agy-cli/${emptyToken}.plan.events.jsonl`;
    const emptyJournalRel = `state/agy-cli/${emptyToken}.plan.json`;
    const emptyEventsPath = path.join(root, emptyEventsRel);
    const emptyJournalPath = path.join(root, emptyJournalRel);
    const emptyEventsRaw = [
      { type: 'init', conversation_id: conv, model: 'gemini-helium-high' },
      { type: 'step_update', conversation_id: conv, step_index: 1, step_type: 'tool', tool_name: 'read_file', state: 'ERROR', is_error: true },
      { type: 'result', conversation_id: conv, status: 'SUCCESS', is_error: false, response_chars: 0 }
    ].map(x => JSON.stringify(x)).join('\n') + '\n';
    fs.writeFileSync(emptyEventsPath, emptyEventsRaw);
    const emptyEventsSha = shaFile(emptyEventsPath);
    const emptyTask = { ...srcTask, task_id: emptyTaskId, task_token: emptyToken, plan_token: 'DOT_INFRA_SRC_0036_PLAN_20261229' };
    fs.writeFileSync(emptyJournalPath, JSON.stringify({
      schema_version: 1, executor: 'agy-cli', phase: 'plan', mode: 'Plan',
      task_id: emptyTaskId, task_token: emptyToken, plan_token: emptyTask.plan_token,
      status: 'FAILED_UNKNOWN_NO_RETRY', error_code: 'AGY_EXIT_0', failure_category: 'UNKNOWN_OUTCOME',
      submission_state: 'UNKNOWN', no_retry: true, exit_code: 0, model_verified: true,
      requested_model: 'gemini-helium-high', observed_model: 'gemini-helium-high',
      conversation_id: conv, local_invocation_id: invId, workspace: repo,
      visible_response_truncated: false, events_truncated: false,
      events_file: emptyEventsPath, events_sha256: emptyEventsSha
    }, null, 2));
    const emptyRetained = agyPublicRecovery.retainAgyPartialHandoff(root, emptyToken, emptyTask, emptyEventsSha);
    assert.equal(emptyRetained.classification, agyPublicRecovery.PARTIAL_HANDOFF_CLASSIFICATIONS.NO_USABLE_OUTPUT);
    const consumeEmpty = runInheritance.verifyInheritanceOnDisk({
      root,
      spec: {
        ...inheritanceSpec,
        source_task_token: emptyToken,
        source_task_id: emptyTaskId,
        source_evidence: [
          { kind: 'journal', rel_path: emptyJournalRel, sha256: shaFile(emptyJournalPath) },
          { kind: 'events', rel_path: emptyEventsRel, sha256: emptyEventsSha },
          { kind: 'partial_response', rel_path: emptyRetained.manifest_rel, sha256: shaFile(path.join(root, emptyRetained.manifest_rel)) }
        ]
      },
      workspace: repo,
      currentTaskToken: succToken,
      baselineFn: derivedScope.baseline,
      safeFileFn: derivedScope.safeFile
    });
    assert.equal(consumeEmpty.ok, false);
    assert.equal(consumeEmpty.code, 'INHERITANCE_PARTIAL_RESPONSE_NOT_USABLE');

    // Negative 5: Live source PID or tampered source task identity fails closed.
    const liveSource = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      pidAliveProbe: () => true,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    // Source runtime had no runner_pid yet; set one to verify live-PID refusal.
    fs.writeFileSync(path.join(root, 'state', 'dispatch-auto-runtime', srcToken + '.json'), JSON.stringify({
      schema_version: 1, task_id: srcTaskId, task_token: srcToken,
      status: 'DECISION_REQUIRED', runner_exit_code: 2, no_retry: true,
      runner_pid: 424242, runner_exited_at: '2026-12-29T01:00:00Z'
    }, null, 2));
    assert.equal(liveSource.ok, true);
    const livePidReject = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      pidAliveProbe: () => true,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(livePidReject.ok, false);
    assert.equal(livePidReject.code, 'INHERITANCE_SOURCE_WRITER_ALIVE');

    fs.writeFileSync(path.join(root, 'tasks', srcToken + '.json'), JSON.stringify({ ...srcTask, task_id: 'WRONG-SOURCE-ID' }));
    const wrongSourceTask = runInheritance.verifyInheritanceOnDisk({
      root, spec: inheritanceSpec, workspace: repo, currentTaskToken: succToken,
      pidAliveProbe: () => false,
      baselineFn: derivedScope.baseline, safeFileFn: derivedScope.safeFile
    });
    assert.equal(wrongSourceTask.ok, false);
    assert.equal(wrongSourceTask.code, 'INHERITANCE_SOURCE_TASK_IDENTITY_MISMATCH');

    if (saved.rootEnv === undefined) delete process.env.CONTROLLER_LOOP_ROOT; else process.env.CONTROLLER_LOOP_ROOT = saved.rootEnv;
    if (saved.ws === undefined) delete process.env.CONTROLLER_LOOP_WS_MAIN; else process.env.CONTROLLER_LOOP_WS_MAIN = saved.ws;
    if (saved.agy === undefined) delete process.env.CONTROLLER_LOOP_TOOL_AGY; else process.env.CONTROLLER_LOOP_TOOL_AGY = saved.agy;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
