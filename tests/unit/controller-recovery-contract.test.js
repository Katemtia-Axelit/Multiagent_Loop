'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const { CODE_ROOT, DATA_ROOT } = require('../../src/core/paths.js');

// The script under test is CODE, so it is located in the repository. The
// records it reads and writes are DATA, so they live in the fixture root.
// DATA_ROOT is therefore only the fallback default and must not be used to
// locate a script: doing so made this test depend on a legacy runtime copy
// existing at ~/.cursor/controller-loop, which is false on a clean machine.
const SCRIPT_ROOT = path.join(CODE_ROOT, 'src', 'collect');
const BATCH_ROOT = path.join(CODE_ROOT, 'src', 'batch');
const DEFAULT_DATA_ROOT = DATA_ROOT;

// Scripts live in the layered repository, not in the runtime data root.
const SCRIPT_DIRS = {
  'controller-loop.js': SCRIPT_ROOT,
  'batch-supervisor.js': BATCH_ROOT
};

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'controller-recovery-contract-'));
  return {
    home,
    root: path.join(home, '.cursor', 'controller-loop'),
    env: { ...process.env, USERPROFILE: home, HOME: home },
    cleanup() { fs.rmSync(home, { recursive: true, force: true }); }
  };
}
function put(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
  return file;
}
function registerTask(f, { token, taskId, batchId, status = 'OPEN', resolution = null,
  prompt = null, mode = 'Ask', subagentPolicy = 'ALLOW',
  workspace = 'D:\\Synthetic\\controller-recovery-contract' }) {
  const exactPrompt = prompt || 'TASK_TOKEN: ' + token + '\nTASK_ID: ' + taskId + '\nSynthetic contract test task.';
  put(f.root, 'tasks/' + token + '.json', {
    schema_version: 1, task_token: token, task_id: taskId, batch_id: batchId,
    workspace, mode, chat: 'NEW', mutation: 'READ_ONLY', write_scope: [],
    subagent_policy: subagentPolicy, prompt: exactPrompt
  });
  put(f.root, 'batch-ledgers/' + batchId + '.json', {
    schema_version: 1, batch_id: batchId, title: batchId, status,
    opened_at: '2026-10-25T00:00:00.000Z',
    closed_at: status === 'CLOSED' ? '2026-10-25T01:00:00.000Z' : null,
    tasks: [{
      sequence: 1, task_token: token, task_id: taskId, purpose: 'synthetic recovery contract',
      resolution, resolution_note: resolution ? 'already settled' : null
    }],
    actions: []
  });
  return { taskId, batchId, prompt: exactPrompt };
}
function run(f, script, args) {
  const scriptDir = SCRIPT_DIRS[script];
  assert.ok(scriptDir, 'unknown script under test: ' + script);
  const result = cp.spawnSync(process.execPath, [path.join(scriptDir, script), ...args], {
    encoding: 'utf8',
    env: { ...f.env, CONTROLLER_LOOP_ROOT: f.root, CONTROLLER_LOOP_DEFAULT_ROOT: DEFAULT_DATA_ROOT },
    timeout: 10000
  });
  let output;
  try { output = JSON.parse(result.stdout.trim()); }
  catch { throw new Error('INVALID_JSON_OUTPUT: ' + script + ' ' + args.join(' ') +
    '\nexit=' + result.status + '\nstdout=' + result.stdout + '\nstderr=' + result.stderr); }
  return { ...result, output };
}

test('pending reviews are limited to unresolved rows in canonical OPEN ledgers', () => {
  const f = fixture();
  try {
    const openToken = 'RECOVERY_OPEN_REVIEW_TOKEN_20261025';
    const closedToken = 'RECOVERY_CLOSED_REVIEW_TOKEN_20261025';
    const orphanToken = 'RECOVERY_UNBATCHED_REVIEW_TOKEN_20261025';
    const openBatch = 'RECOVERY_OPEN_BATCH_20261025';
    const closedBatch = 'RECOVERY_CLOSED_BATCH_20261025';

    put(f.root, 'batch-ledgers/' + openBatch + '.json', {
      schema_version: 1, batch_id: openBatch, status: 'OPEN',
      tasks: [{ task_token: openToken, resolution: null }]
    });
    put(f.root, 'batch-ledgers/' + closedBatch + '.json', {
      schema_version: 1, batch_id: closedBatch, status: 'CLOSED',
      tasks: [{ task_token: closedToken, resolution: null }]
    });
    put(f.root, 'batch-ledgers/' + closedBatch + '.before-close.bak.json', {
      schema_version: 1, batch_id: closedBatch, status: 'OPEN',
      tasks: [{ task_token: closedToken, resolution: null }]
    });

    for (const token of [openToken, closedToken, orphanToken]) {
      put(f.root, 'state/' + token + '.json', { task_token: token, state: 'CONTROLLER_READY' });
      put(f.root, 'collections/' + token + '.json', {
        task_token: token,
        identity: { conversation_id: 'synthetic-' + token, generation_id: 'generation-' + token },
        envelope: { mode: 'Ask' },
        response_evidence: { final_response_text: 'synthetic result' }
      });
    }

    const result = run(f, 'controller-loop.js', ['pending']);
    assert.equal(result.status, 0);
    assert.equal(result.output.code, 'PENDING_REVIEWS');
    assert.equal(result.output.count, 1);
    assert.deepEqual(result.output.pending.map(x => x.task_token), [openToken]);
    assert.equal(result.output.pending[0].batch_id, openBatch);
    assert.equal(result.output.non_actionable_reasons.CLOSED_BATCH_UNRESOLVED_ROW, 1);
    assert.equal(result.output.non_actionable_reasons.NO_CANONICAL_BATCH, 1);
    assert.deepEqual(result.output.canonical_open_batches, [openBatch]);
  } finally {
    f.cleanup();
  }
});

test('collect is idempotent after CONTROLLER_READY and preserves broken READY state for reconciliation', () => {
  const f = fixture();
  try {
    const token = 'RECOVERY_COLLECT_IDEMPOTENT_TOKEN_20261025';
    registerTask(f, { token, taskId: 'RECOVERY-COLLECT-IDEMPOTENT',
      batchId: 'RECOVERY_COLLECT_IDEMPOTENT_BATCH_20261025' });
    const statePath = path.join(f.root, 'state', token + '.json');
    const collectionPath = path.join(f.root, 'collections', token + '.json');
    const state = { task_token: token, state: 'CONTROLLER_READY', updated_at: 'fixed-time' };
    const collection = { task_token: token, collected_at: 'fixed-time', evidence: 'original' };
    const stateBytes = put(f.root, 'state/' + token + '.json', state) && fs.readFileSync(statePath, 'utf8');
    const collectionBytes = put(f.root, 'collections/' + token + '.json', collection) && fs.readFileSync(collectionPath, 'utf8');

    const repeated = run(f, 'controller-loop.js', ['collect', token]);
    assert.equal(repeated.status, 0);
    assert.equal(repeated.output.code, 'CONTROLLER_READY_ALREADY_COLLECTED');
    assert.equal(repeated.output.idempotent, true);
    assert.equal(fs.readFileSync(statePath, 'utf8'), stateBytes);
    assert.equal(fs.readFileSync(collectionPath, 'utf8'), collectionBytes);

    const missingToken = 'RECOVERY_READY_WITHOUT_COLLECTION_20261025';
    registerTask(f, { token: missingToken, taskId: 'RECOVERY-READY-MISSING-COLLECTION',
      batchId: 'RECOVERY_READY_MISSING_COLLECTION_BATCH_20261025' });
    const missingStatePath = put(f.root, 'state/' + missingToken + '.json', {
      task_token: missingToken, state: 'CONTROLLER_READY', updated_at: 'fixed-time'
    });
    const missingBytes = fs.readFileSync(missingStatePath, 'utf8');
    const missing = run(f, 'controller-loop.js', ['collect', missingToken]);
    assert.equal(missing.status, 1);
    assert.equal(missing.output.code, 'READY_STATE_COLLECTION_MISSING_NO_OVERWRITE');
    assert.equal(fs.readFileSync(missingStatePath, 'utf8'), missingBytes);
  } finally {
    f.cleanup();
  }
});

test('a stale Collection cannot replace Review after its Batch row is closed/resolved', () => {
  const f = fixture();
  try {
    const token = 'RECOVERY_CLOSED_REVIEW_GUARD_TOKEN_20261025';
    const batchId = 'RECOVERY_CLOSED_REVIEW_GUARD_BATCH_20261025';
    const taskId = 'RECOVERY-CLOSED-REVIEW-GUARD';
    registerTask(f, { token, taskId, batchId, status: 'CLOSED', resolution: 'ACCEPTED' });
    const collectionPath = path.join(f.root, 'collections', token + '.json');
    const collectionBytes = JSON.stringify({
      task_token: token, envelope: { task_id: taskId }, version: 1, evidence: 'accepted'
    }, null, 2) + '\n';
    fs.mkdirSync(path.dirname(collectionPath), { recursive: true });
    fs.writeFileSync(collectionPath, collectionBytes, 'utf8');
    const collectionSha = crypto.createHash('sha256').update(fs.readFileSync(collectionPath)).digest('hex').toUpperCase();
    put(f.root, 'state/' + token + '.json', { task_token: token, state: 'CONTROLLER_READY' });
    const review = {
      schema_version: 1, task_token: token, task_id: taskId, batch_id: batchId,
      decision: 'ACCEPTED',
      reviewed_at: '2026-10-25T00:00:00.000Z', collection_path: collectionPath,
      collection_sha256: collectionSha, note: 'accepted evidence'
    };
    const reviewPath = put(f.root, 'reviews/' + token + '.json', review);
    const reviewBytes = fs.readFileSync(reviewPath, 'utf8');

    fs.writeFileSync(collectionPath, JSON.stringify({
      task_token: token, envelope: { task_id: taskId }, version: 2, evidence: 'changed'
    }, null, 2) + '\n', 'utf8');
    const result = run(f, 'controller-loop.js', ['review', token, 'NEEDS_FOLLOWUP', 'stale conflicting review']);
    assert.equal(result.status, 1);
    assert.equal(result.output.code, 'REVIEW_STALE_COLLECTION_AFTER_BATCH_RESOLUTION_NO_OVERWRITE');
    assert.equal(fs.readFileSync(reviewPath, 'utf8'), reviewBytes);
    assert.equal(fs.existsSync(path.join(f.root, 'reviews', 'history')), false);

    const noReviewToken = 'RECOVERY_SETTLED_BATCH_NO_REVIEW_TOKEN_20261025';
    const noReviewBatch = 'RECOVERY_SETTLED_BATCH_NO_REVIEW_BATCH_20261025';
    const noReviewTaskId = 'RECOVERY-SETTLED-BATCH-NO-REVIEW';
    registerTask(f, { token: noReviewToken, taskId: noReviewTaskId, batchId: noReviewBatch,
      status: 'CLOSED', resolution: 'NEEDS_FOLLOWUP' });
    put(f.root, 'state/' + noReviewToken + '.json', { task_token: noReviewToken, state: 'CONTROLLER_READY' });
    put(f.root, 'collections/' + noReviewToken + '.json', {
      task_token: noReviewToken, envelope: { task_id: noReviewTaskId }, evidence: 'legacy'
    });
    const noReview = run(f, 'controller-loop.js', ['review', noReviewToken, 'ACCEPTED', 'late review']);
    assert.equal(noReview.status, 1);
    assert.equal(noReview.output.code, 'REVIEW_FOR_SETTLED_BATCH_NO_OVERWRITE');
    assert.equal(fs.existsSync(path.join(f.root, 'reviews', noReviewToken + '.json')), false);
  } finally {
    f.cleanup();
  }
});

test('review is idempotent for the same Collection and preserves superseded Review history', () => {
  const f = fixture();
  try {
    const token = 'RECOVERY_REVIEW_IDEMPOTENT_TOKEN_20261025';
    const taskId = 'RECOVERY-REVIEW-IDEMPOTENT';
    const batchId = 'RECOVERY_REVIEW_IDEMPOTENT_BATCH_20261025';
    registerTask(f, { token, taskId, batchId });
    put(f.root, 'state/' + token + '.json', { task_token: token, state: 'CONTROLLER_READY' });
    const collection = path.join(f.root, 'collections', token + '.json');
    fs.mkdirSync(path.dirname(collection), { recursive: true });
    fs.writeFileSync(collection, JSON.stringify({
      task_token: token, envelope: { task_id: taskId }, version: 1, evidence: 'original'
    }) + '\n', 'utf8');

    const first = run(f, 'controller-loop.js', ['review', token, 'ACCEPTED', 'original evidence']);
    assert.equal(first.status, 0);
    assert.equal(first.output.code, 'TASK_REVIEWED');
    const reviewPath = path.join(f.root, 'reviews', token + '.json');
    const firstBytes = fs.readFileSync(reviewPath, 'utf8');
    const firstReview = JSON.parse(firstBytes);

    const duplicate = run(f, 'controller-loop.js', ['review', token, 'ACCEPTED', 'different duplicate note']);
    assert.equal(duplicate.status, 0);
    assert.equal(duplicate.output.code, 'TASK_REVIEW_ALREADY_RECORDED');
    assert.equal(duplicate.output.idempotent, true);
    assert.equal(fs.readFileSync(reviewPath, 'utf8'), firstBytes);

    const conflict = run(f, 'controller-loop.js', ['review', token, 'NEEDS_FOLLOWUP', 'conflicting decision']);
    assert.equal(conflict.status, 1);
    assert.equal(conflict.output.code, 'REVIEW_CONFLICT_SAME_COLLECTION_NO_OVERWRITE');
    assert.equal(fs.readFileSync(reviewPath, 'utf8'), firstBytes);

    fs.writeFileSync(collection, JSON.stringify({
      task_token: token, envelope: { task_id: taskId }, version: 2, evidence: 'updated'
    }) + '\n', 'utf8');
    const revised = run(f, 'controller-loop.js', ['review', token, 'NEEDS_FOLLOWUP', 'new Collection evidence']);
    assert.equal(revised.status, 0);
    assert.equal(revised.output.code, 'TASK_REVIEWED');
    const currentReview = JSON.parse(fs.readFileSync(reviewPath, 'utf8'));
    assert.equal(currentReview.decision, 'NEEDS_FOLLOWUP');
    assert.ok(currentReview.supersedes_review_path);
    const archivedPath = path.join(f.root, currentReview.supersedes_review_path);
    assert.equal(JSON.parse(fs.readFileSync(archivedPath, 'utf8')).decision, 'ACCEPTED');
    assert.equal(JSON.parse(fs.readFileSync(archivedPath, 'utf8')).collection_sha256, firstReview.collection_sha256);

    const repeatedRevision = run(f, 'controller-loop.js', ['review', token, 'NEEDS_FOLLOWUP', 'repeat']);
    assert.equal(repeatedRevision.output.code, 'TASK_REVIEW_ALREADY_RECORDED');
    assert.equal(fs.readFileSync(reviewPath, 'utf8'), JSON.stringify(currentReview, null, 2) + '\n');
  } finally {
    f.cleanup();
  }
});

test('Batch resolution is idempotent, conflicting resolutions are rejected, and backups are not OPEN batches', () => {
  const f = fixture();
  try {
    const batchId = 'RECOVERY_RESOLUTION_BATCH_20261025';
    const token = 'RECOVERY_RESOLUTION_TASK_20261025';
    const taskId = 'RECOVERY-RESOLUTION-TASK';
    registerTask(f, { token, taskId, batchId });
    put(f.root, 'state/' + token + '.json', { task_token: token, state: 'CONTROLLER_READY' });
    const collectionPath = put(f.root, 'collections/' + token + '.json', {
      task_token: token, envelope: { task_id: taskId }, evidence: 'accepted'
    });
    const collectionSha = crypto.createHash('sha256').update(fs.readFileSync(collectionPath)).digest('hex').toUpperCase();
    put(f.root, 'reviews/' + token + '.json', {
      schema_version: 1, task_token: token, task_id: taskId, batch_id: batchId,
      decision: 'ACCEPTED', collection_path: collectionPath, collection_sha256: collectionSha
    });

    const first = run(f, 'batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'first resolution']);
    assert.equal(first.status, 0);
    assert.equal(first.output.tasks[0].resolution, 'ACCEPTED');
    assert.equal(first.output.tasks[0].resolution_note, 'first resolution');

    const duplicate = run(f, 'batch-supervisor.js', ['resolve', batchId, token, 'ACCEPTED', 'duplicate note must not overwrite']);
    assert.equal(duplicate.status, 0);
    assert.equal(duplicate.output.idempotent_resolution, true);
    assert.equal(duplicate.output.tasks[0].resolution_note, 'first resolution');

    const conflict = run(f, 'batch-supervisor.js', ['resolve', batchId, token, 'NEEDS_FOLLOWUP', 'conflict']);
    assert.equal(conflict.status, 1);
    assert.match(conflict.output.error, /TASK_RESOLUTION_CONFLICT_NO_OVERWRITE/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'batch-ledgers', batchId + '.json'), 'utf8')).tasks[0].resolution, 'ACCEPTED');

    run(f, 'batch-supervisor.js', ['close', batchId]);
    put(f.root, 'batch-ledgers/' + batchId + '.before-close.bak.json', {
      schema_version: 1, batch_id: batchId, status: 'OPEN', tasks: []
    });
    const liveOpen = 'RECOVERY_REAL_OPEN_BATCH_20261025';
    put(f.root, 'batch-ledgers/' + liveOpen + '.json', {
      schema_version: 1, batch_id: liveOpen, title: 'real open synthetic batch',
      status: 'OPEN', tasks: [], actions: []
    });
    const listed = run(f, 'batch-supervisor.js', ['list-open']);
    assert.equal(listed.status, 0);
    assert.deepEqual(listed.output.batches.map(x => x.batch_id), [liveOpen]);
  } finally {
    f.cleanup();
  }
});


test('collect binds historical Handoffs to the original task prompt before duplicate detection', () => {
  const f = fixture();
  try {
    const token = 'RECOVERY_HANDOFF_IDENTITY_TOKEN_20261031';
    const taskId = 'RECOVERY-HANDOFF-IDENTITY';
    const workspace = 'D:\\\\Axelit\\\\.工作\\\\trae\\\\超级自动化学习工具';
    const promptText = 'TASK_TOKEN: ' + token + '\nTASK_ID: ' + taskId + '\nImplement the bounded task.';
    registerTask(f, { token, taskId, batchId: 'RECOVERY_HANDOFF_IDENTITY_BATCH_20261031',
      mode: 'Agent', subagentPolicy: 'DENY_INTERNAL', workspace, prompt: promptText });
    put(f.root, 'state/' + token + '.json', {
      task_token: token, state: 'READY'
    });

    const projectTrace = path.join(f.home, '.cursor', 'agent-traces', '超级自动化学习工具');
    const transcriptRoot = path.join(f.home, '.cursor', 'projects', 'd-Axelit-trae', 'agent-transcripts');
    const validConversation = 'valid-worker-conversation';
    const unrelatedConversation = 'unrelated-audit-conversation';
    const finalText = 'Task complete.\n\nTASK_TOKEN: ' + token;

    function writeCandidate(conversation, generation, timestamp, userText, responseText, filename, transcriptText = responseText) {
      const traceDir = path.join(projectTrace, conversation);
      const handoffDir = path.join(traceDir, 'handoffs');
      const transcriptDir = path.join(transcriptRoot, conversation);
      fs.mkdirSync(handoffDir, { recursive: true });
      fs.mkdirSync(transcriptDir, { recursive: true });
      const transcriptPath = path.join(transcriptDir, conversation + '.jsonl');
      const transcriptRows = [
        { role: 'user', message: { content: [{ type: 'text', text: userText }] } },
        { role: 'assistant', message: { content: [{ type: 'text', text: transcriptText }] } },
        { type: 'turn_ended', status: 'success' }
      ];
      if (fs.existsSync(transcriptPath)) {
        fs.appendFileSync(transcriptPath, transcriptRows.slice(1).map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
      } else {
        fs.writeFileSync(transcriptPath, transcriptRows.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
      }
      const responsePath = path.join(traceDir, 'responses.jsonl');
      const response = {
        timestamp, conversation_id: conversation, generation_id: generation,
        model: 'claude-opus-5-5-medium', hook_event_name: 'afterAgentResponse', transcript_path: transcriptPath,
        text: responseText
      };
      fs.appendFileSync(responsePath, JSON.stringify(response) + '\n', 'utf8');
      const handoff = [
        '# CURSOR AGENT HANDOFF', '',
        '| Project | 超级自动化学习工具 |',
        '| Workspace | /D:/Axelit/.工作/trae/超级自动化学习工具 |',
        '| Conversation ID | ' + conversation + ' |',
        '| Generation ID | ' + generation + ' |',
        '| Model | claude-opus-5-5-medium |',
        '| Cursor Version | 3.27.12 |',
        '| Started | 2026-10-31T00:00:00.000Z |',
        '| Final Response | ' + timestamp + ' |',
        '| Generated | ' + timestamp + ' |',
        '', responseText, ''
      ].join('\n');
      const handoffPath = path.join(handoffDir, filename);
      fs.writeFileSync(handoffPath, handoff, 'utf8');
      fs.utimesSync(handoffPath, new Date(timestamp), new Date(timestamp));
    }

    writeCandidate(validConversation, 'valid-generation-1', '2026-10-31T00:10:00.000Z',
      promptText, 'Intermediate completion.\nTASK_TOKEN: ' + token, '01-intermediate.md');
    writeCandidate(validConversation, 'valid-generation-2', '2026-10-31T00:11:00.000Z',
      promptText, '\n' + finalText + ' \n', '02-final.md', finalText);
    writeCandidate(validConversation, 'valid-generation-3', '2026-10-31T00:11:30.000Z',
      promptText, 'A later summary without the task token.', '03-summary.md');
    writeCandidate(unrelatedConversation, 'quoted-generation', '2026-10-31T00:12:00.000Z',
      'READ-ONLY Infrastructure Baseline V1; no W02 task was assigned.',
      'Audit report quotes historical token TASK_TOKEN: ' + token,
      'quoted-history.md');
    writeCandidate('changed-content-conversation', 'changed-generation', '2026-10-31T00:13:00.000Z',
      promptText, finalText, 'changed.md', finalText.replace('Task complete.', 'Task incomplete.'));

    const collected = run(f, 'controller-loop.js', ['collect', token]);
    assert.equal(collected.status, 0, collected.stderr);
    assert.equal(collected.output.code, 'CONTROLLER_READY');
    assert.equal(collected.output.evidence.identity.conversation_id, validConversation);
    assert.equal(collected.output.evidence.identity.generation_id, 'valid-generation-2');
    assert.equal(collected.output.evidence.historical_handoff.same_conversation_intermediate_handoffs.length, 1);
    assert.equal(collected.output.evidence.historical_handoff.same_conversation_intermediate_handoffs[0].generation_id, 'valid-generation-1');
    assert.equal(collected.output.evidence.response_evidence.token_present, true);
    const proof = collected.output.evidence.response_evidence.transcript_response_proof;
    assert.equal(proof.match_kind, 'OUTER_WHITESPACE_ONLY');
    assert.notEqual(proof.response_text_sha256, proof.transcript_text_sha256);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'state', token + '.json'), 'utf8')).state, 'CONTROLLER_READY');
  } finally {
    f.cleanup();
  }
});

test('collect binds a Build Handoff to its exact afterAgentResponse generation and invocation', () => {
  const f = fixture();
  try {
    const token = 'RECOVERY_BUILD_GENERATION_TOKEN_20261224';
    const taskId = 'RECOVERY-BUILD-GENERATION-TASK-20261224';
    const batchId = 'RECOVERY_BUILD_GENERATION_BATCH_20261224';
    const conversation = 'build-generation-conversation';
    const generation = 'build-generation-with-token';
    const laterGeneration = 'later-generation-without-token';
    const timestamp = '2026-12-23T22:47:03.864Z';
    const laterTimestamp = '2026-12-23T22:47:16.044Z';
    const finalText = 'Verified Build result.\nTASK_TOKEN: ' + token;
    const laterText = 'A later successful response without the task token.';
    const promptText = 'TASK_TOKEN: ' + token + '\nTASK_ID: ' + taskId + '\nBuild generation recovery fixture.';
    const workspace = 'D:\\Synthetic\\controller-recovery-build';
    const traceWorkspace = '/' + workspace.replace(/\\/g, '/');
    const planToken = 'RECOVERY_BUILD_GENERATION_PLAN_20261224';
    const planFile = path.join(f.home, '.cursor', 'plans', 'recovery-build.plan.md');
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    fs.writeFileSync(planFile, 'Exact reviewed Plan fixture.\\n');
    const planSha = crypto.createHash('sha256').update(fs.readFileSync(planFile)).digest('hex').toUpperCase();
    registerTask(f, { token, taskId, batchId, prompt: promptText, workspace });
    const taskPath = path.join(f.root, 'tasks', token + '.json');
    const task = JSON.parse(fs.readFileSync(taskPath, 'utf8'));
    task.plan_token = planToken;
    fs.writeFileSync(taskPath, JSON.stringify(task, null, 2) + '\n');
    put(f.root, 'state/' + token + '.json', { task_token: token, state: 'DISPATCHED' });
    put(f.root, 'dispatches/' + token + '.json', {
      task_id: taskId, task_token: token, status: 'SUBMITTED', requested_mode: task.mode,
      verified_mode: task.mode, envelope_sha256: crypto.createHash('sha256')
        .update(fs.readFileSync(taskPath)).digest('hex').toUpperCase()
    });
    put(f.root, 'state/cursor-build-invocations/' + token + '.json', {
      task_id: taskId, task_token: token, plan_token: planToken, status: 'BUILD_CLICK_SUBMITTED',
      no_retry: true, workspace, conversation_id: conversation, expected_model: 'gemini-4-neon-high',
      plan_file: planFile, plan_sha256: planSha, plan_ready_confirmation: 'MANUAL_USER_MESSAGE',
      click_evidence: { clicked: true, task_id: taskId, conversation_id: conversation,
        plan_tab_selected: true, plan_name: path.basename(planFile) }
    });
    const traceRoot = path.join(f.home, '.cursor', 'agent-traces', '超级自动化学习工具');
    const conversationTrace = path.join(traceRoot, conversation);
    const transcriptRoot = path.join(f.home, '.cursor', 'projects', 'd-Axelit-trae', 'agent-transcripts');
    const transcriptDir = path.join(transcriptRoot, conversation);
    fs.mkdirSync(path.join(conversationTrace, 'handoffs'), { recursive: true });
    fs.mkdirSync(transcriptDir, { recursive: true });
    const transcriptPath = path.join(transcriptDir, conversation + '.jsonl');
    const transcriptRows = [
      { role: 'user', message: { content: [{ type: 'text', text: promptText }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'Plan result.' }] } },
      { type: 'turn_ended', status: 'success' },
      { role: 'assistant', message: { content: [{ type: 'text', text: finalText }] } },
      { type: 'turn_ended', status: 'success' },
      { role: 'assistant', message: { content: [{ type: 'text', text: laterText }] } },
      { type: 'turn_ended', status: 'success' }
    ];
    fs.writeFileSync(transcriptPath, transcriptRows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const responsePath = path.join(conversationTrace, 'responses.jsonl');
    const responses = [
      { timestamp, conversation_id: conversation, generation_id: generation,
        hook_event_name: 'afterAgentResponse', transcript_path: transcriptPath,
        workspace_root: traceWorkspace, model: 'gemini-4-neon-high', text: finalText },
      { timestamp: laterTimestamp, conversation_id: conversation, generation_id: laterGeneration,
        hook_event_name: 'afterAgentResponse', transcript_path: transcriptPath,
        workspace_root: traceWorkspace, model: 'gemini-4-neon-high', text: laterText }
    ];
    fs.writeFileSync(responsePath, responses.map(row => JSON.stringify(row)).join('\n') + '\n');
    function writeHandoff(gen, time, text, fileName) {
      const content = [
        '# CURSOR AGENT HANDOFF', '',
        '| Project | Learning tool |',
        '| Workspace | ' + traceWorkspace + ' |',
        '| Conversation ID | ' + conversation + ' |',
        '| Generation ID | ' + gen + ' |',
        '| Model | gemini-4-neon-high |',
        '| Final Response | ' + time + ' |', '', text, ''
      ].join('\n');
      fs.writeFileSync(path.join(conversationTrace, 'handoffs', fileName), content);
    }
    writeHandoff(generation, timestamp, finalText, 'build-generation.md');
    // This later Handoff quotes the task marker, but its own response record does not.
    writeHandoff(laterGeneration, laterTimestamp, 'Quoted task token: ' + token, 'later-generation.md');
    const binding = {
      task_id: taskId, task_token: token, phase: 'BuildComplete', conversation_id: conversation,
      expected_workspace: workspace, build_expected_model: 'gemini-4-neon-high',
      build_plan_file: planFile, build_plan_sha256: planSha, plan_token: planToken
    };
    put(f.root, 'state/cursor-wake-event-claims/exact-build-claim.json', {
      task_id: taskId, task_token: token, phase: 'BuildComplete', conversation_id: conversation,
      generation_id: generation, workspace, model: 'gemini-4-neon-high', status: 'COMPOSER_NOT_EMPTY',
      receiver_status: 'COMPOSER_NOT_EMPTY', receiver_exit_code: 4, receiver_ok: false,
      receiver_send_attempted: false, no_retry: true,
      receiver_stages: ['session_binding_verified', 'transcript_success_verified',
        'plan_binding_verified', 'bound_generation_validated'],
      binding, event: { hook_event_name: 'afterAgentResponse', conversation_id: conversation,
        generation_id: generation, model: 'gemini-4-neon-high' }
    });
    put(f.root, 'state/cursor-wake-event-claims/later-generation-claim.json', {
      task_id: taskId, task_token: token, phase: 'BuildComplete', conversation_id: conversation,
      generation_id: laterGeneration, workspace, model: 'gemini-4-neon-high', status: 'COMPOSER_NOT_EMPTY',
      receiver_status: 'COMPOSER_NOT_EMPTY', receiver_exit_code: 4, receiver_ok: false,
      receiver_send_attempted: false, no_retry: true, binding,
      event: { hook_event_name: 'afterAgentResponse', conversation_id: conversation,
        generation_id: laterGeneration, model: 'gemini-4-neon-high' }
    });

    const collected = run(f, 'controller-loop.js', ['collect', token]);
    assert.equal(collected.status, 0, collected.stderr + JSON.stringify(collected.output));
    assert.equal(collected.output.code, 'CONTROLLER_READY');
    assert.equal(collected.output.evidence.identity.generation_id, generation);
    assert.equal(collected.output.evidence.response_evidence.token_present, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'state', token + '.json'), 'utf8')).state,
      'CONTROLLER_READY');
  } finally {
    f.cleanup();
  }
});
