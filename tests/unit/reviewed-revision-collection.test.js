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
