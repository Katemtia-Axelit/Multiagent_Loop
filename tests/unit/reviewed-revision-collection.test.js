'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

test('reviewed revision preserves the committed base and rejects unrelated evidence', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewed-revision-unit-'));
  const oldRoot = process.env.CONTROLLER_LOOP_ROOT;
  process.env.CONTROLLER_LOOP_ROOT = root;
  t.after(() => {
    if (oldRoot === undefined) delete process.env.CONTROLLER_LOOP_ROOT;
    else process.env.CONTROLLER_LOOP_ROOT = oldRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const api = require('../../src/collect/controller-loop.js');
  const token = 'REVISION_TEST_TASK_20261226', batch = 'REVISION_TEST_BATCH_20261226';
  const taskId = 'REVISION-TEST-TASK', conv = 'original-conversation';
  const put = (relative, value) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
    return file;
  };
  const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
  const row = { task_token: token, task_id: taskId, resolution: null };
  const ledger = { batch_id: batch, status: 'OPEN', tasks: [row] };
  put('batch-ledgers/' + batch + '.json', ledger);
  const existing = { task_token: token, identity: { conversation_id: conv, generation_id: 'old' },
    plan_artifact: { sha256: 'OLD_PLAN' }, collection_commit_transaction_id: 'old-tx' };
  const collectionFile = put('collections/' + token + '.json', existing);
  const oldSha = hash(collectionFile);
  const state = { task_token: token, state: 'CONTROLLER_READY', collection_sha256: oldSha,
    collection_commit: { status: 'COMMITTED', task_token: token, task_id: taskId, batch_id: batch,
      transaction_id: 'old-tx', collection_sha256: oldSha } };
  put('state/' + token + '.json', state);
  const reviewFile = put('reviews/' + token + '.json', { task_token: token, task_id: taskId,
    batch_id: batch, decision: 'NEEDS_FOLLOWUP', collection_path: collectionFile, collection_sha256: oldSha });
  const reviewSha = hash(reviewFile);
  const membership = { batch_id: batch, ledger, row };
  const proof = { conversation_id: conv, generation_id: 'new', plan_sha256: 'NEW_PLAN',
    revision_review: { original_collection_sha256: oldSha, original_plan_sha256: 'OLD_PLAN' } };
  assert.throws(() => api.reviewedRevisionBase(token, membership, state, existing,
    { ...proof, conversation_id: 'other' }), /REVIEWED_REVISION_BASE_MISMATCH/);
  assert.throws(() => api.reviewedRevisionBase(token, membership, state, existing,
    { ...proof, revision_review: { ...proof.revision_review, original_collection_sha256: 'BAD' } }),
    /REVIEWED_REVISION_BASE_MISMATCH/);
  const base = api.reviewedRevisionBase(token, membership, state, existing, proof);
  const match = { conversation_id: conv, generation_id: 'new', path: 'handoff', sha256: 'handoff-sha' };
  const next = { task_token: token, identity: { conversation_id: conv, generation_id: 'new' },
    plan_artifact: { sha256: 'NEW_PLAN' }, revision_evidence: { previous_collection_sha256: oldSha } };
  const committed = api.commitReviewedRevisionLocked(token, membership, match, next, base);
  assert.equal(hash(base.path), oldSha);
  assert.equal(hash(reviewFile), reviewSha);
  assert.equal(hash(collectionFile), committed.collection_sha256);
  assert.equal(committed.state.collection_commit.status, 'COMMITTED');
  assert.equal(committed.state.collection_commit.generation_id, 'new');
  assert.equal(committed.state.collection_commit.revision_previous_collection_sha256, oldSha);
  assert.throws(() => api.reviewedRevisionBase(token, membership, committed.state, next, proof),
    /REVIEWED_REVISION_BASE_MISMATCH/);
});

test('reviewedPlan validates UNBOUND_MISSING_TASK_ID provenance strictly and rejects spoofed or incomplete evidence', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewed-missing-id-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { reviewedPlan } = require('../../src/core/reviewed-plan-evidence.js');
  const sha = x => crypto.createHash('sha256').update(x).digest('hex').toUpperCase();
  const put = (rel, val) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof val === 'string' ? val : JSON.stringify(val, null, 2) + '\n');
    return file;
  };
  const token = 'MISSING_ID_EV_TASK_20261230_1440';
  const taskId = 'MISSING-ID-EV-TASK-20261230-1440';
  const planToken = 'MISSING_ID_EV_PLAN_20261230_1440';
  const conv = '11111111-1111-4111-8111-111111111111';
  const origGen = '22222222-2222-4222-8222-222222222222';
  const revGen = '33333333-3333-4333-8333-333333333333';
  const thread = '44444444-4444-4444-8444-444444444444';
  const marker = 'PLAN_REVISION_REQUEST_55555555-5555-4555-8555-555555555555';
  const workspace = path.join(root, 'ws');
  const plansDir = path.join(root, 'plans');
  const model = 'gemini-helium-high';
  const planFile = put('plans/rev.plan.md', `---\nname: Rev\nisProject: false\n---\n\n# Plan\nTASK_ID: ${taskId}\nTASK_TOKEN: ${token}\nPLAN_TOKEN: ${planToken}\n`);
  const planSha = sha(fs.readFileSync(planFile));
  const txFile = put('tx.jsonl', JSON.stringify({ type: 'turn_ended', status: 'success' }) + '\n');
  const txSha = sha(fs.readFileSync(txFile));
  const envFile = put(`envelopes/${token}.json`, { task_id: taskId, task_token: token, mode: 'Plan' });
  const envSha = sha(fs.readFileSync(envFile));
  put(`dispatches/${token}.json`, { status: 'SUBMITTED', task_id: taskId, task_token: token,
    conversation_id: conv, verified_mode: 'Plan', envelope_sha256: envSha });
  const baseRev = {
    source: 'CONTROLLER_CONFIRMED_SAME_CONVERSATION_REVISION',
    revision_kind: 'UNBOUND_MISSING_TASK_ID',
    original_collection_absent: true,
    original_collection_sha256: null,
    original_accepted: false,
    original_token_verified: true,
    original_task_id_verified: false,
    original_generation_id: origGen,
    original_plan_sha256: 'A'.repeat(64),
    original_handoff_sha256: 'B'.repeat(64),
    original_response_sha256: 'C'.repeat(64),
    original_transcript_sha256: 'D'.repeat(64),
    original_claim_sha256: 'E'.repeat(64),
    review_message_id: thread,
    marker,
    response_sha256: 'F'.repeat(64)
  };
  const writeCollection = (revOverride) => {
    const colFile = put(`collections/${token}.json`, {
      task_token: token,
      collection_commit_transaction_id: 'tx-1',
      envelope: { task_id: taskId, mode: 'Plan' },
      identity: { workspace, conversation_id: conv, generation_id: revGen },
      response_evidence: { conversation_id: conv, generation_id: revGen, model },
      plan_artifact: { path: planFile, sha256: planSha, token_verified: true, mode: 'Plan' },
      transcript: { path: txFile, sha256: txSha },
      dispatch: { envelope_sha256: envSha },
      revision_evidence: revOverride
    });
    const colSha = sha(fs.readFileSync(colFile));
    put(`state/${token}.json`, {
      task_token: token, state: 'CONTROLLER_READY', collection_sha256: colSha,
      collection_commit: { status: 'COMMITTED', task_id: taskId, task_token: token,
        collection_sha256: colSha, transaction_id: 'tx-1', conversation_id: conv, generation_id: revGen }
    });
    put(`reviews/${token}.json`, {
      task_id: taskId, task_token: token, decision: 'ACCEPTED',
      collection_sha256: colSha, collection_path: colFile
    });
  };
  const args = { root, m: { task_id: taskId, task_token: token, plan_token: planToken }, e: { workspace },
    binding: { task_id: taskId, task_token: token, plan_token: planToken, codex_thread_id: thread,
      expected_workspace: workspace, plans_directory: plansDir, conversation_id: conv },
    expectedModel: model };
  writeCollection(baseRev);
  assert.equal(reviewedPlan(args).generation_id, revGen);
  for (const bad of [
    { ...baseRev, original_token_verified: false },
    { ...baseRev, original_task_id_verified: true },
    { ...baseRev, original_claim_sha256: null },
    { ...baseRev, original_accepted: true },
    { ...baseRev, original_generation_id: revGen },
    { ...baseRev, original_plan_sha256: planSha },
    { ...baseRev, revision_kind: 'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO', original_token_verified: true },
    { ...baseRev, revision_kind: 'UNKNOWN_KIND' }
  ]) {
    writeCollection(bad);
    assert.throws(() => reviewedPlan(args), /REVIEWED_PLAN_REVISION_IDENTITY_INVALID/);
  }
});
