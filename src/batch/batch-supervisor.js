#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {
  rowToken, findCanonicalMembership, withLedgerMutationLock, sha256File
} = require('../core/batch-token-ownership.js');

const { DATA_ROOT: ROOT } = require('../core/paths.js');
const DIR = path.join(ROOT, 'batch-ledgers');
const {
  RESOLUTIONS, RECEIPT_RESOLUTIONS, NO_COLLECTION_RESOLUTIONS, REVIEW_DECISIONS, TERMINAL_STATES
} = require('../core/task-state-machine.js');
const { verifyStoredDispatchReceiptEvidence } = require('../transport/dispatch-receipt-evidence.js');
const safe = value => String(value).replace(/[^A-Za-z0-9_.-]+/g, '_');
const now = () => new Date().toISOString();
const batchPath = (root, id) => path.join(root, 'batch-ledgers', safe(id) + '.json');
const statePath = (root, token) => path.join(root, 'state', safe(token) + '.json');
const phasePaths = require('../core/phase-result-paths.js');
const collectionPath = (root, token) => phasePaths.resultPath(root, 'collections', safe(token));
const reviewPath = (root, token) => phasePaths.resultPath(root, 'reviews', safe(token));

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function maybe(file) {
  try { return read(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function atomicWrite(file, object) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(object, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
}
function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').toUpperCase();
}
function load(root, id) {
  const file = batchPath(root, id);
  if (!fs.existsSync(file)) throw new Error('UNKNOWN_BATCH');
  const batch = read(file);
  if (batch.batch_id !== id || !Array.isArray(batch.tasks)) throw new Error('CANONICAL_BATCH_INVALID');
  return batch;
}
function save(root, batch) {
  batch.updated_at = now();
  atomicWrite(batchPath(root, batch.batch_id), batch);
}
function withLock(root, operation, batchId, token, fn) {
  return withLedgerMutationLock(root, {
    operation, batch_id: batchId || null, task_token: token || null
  }, fn);
}
function collectionEvidence(root, row, batch) {
  const token = rowToken(row);
  const stateFile = statePath(root, token);
  const collectionFile = collectionPath(root, token);
  const reviewFile = reviewPath(root, token);
  const state = maybe(stateFile);
  const collectionExists = fs.existsSync(collectionFile);
  const reviewExists = fs.existsSync(reviewFile);
  const collection = collectionExists ? read(collectionFile) : null;
  const review = reviewExists ? read(reviewFile) : null;
  const collectionSha = collectionExists ? sha256File(collectionFile) : null;
  const reviewSha = reviewExists ? sha256File(reviewFile) : null;
  const marker = state?.collection_commit || null;

  if (!state || !TERMINAL_STATES.has(state.state)) {
    throw new Error('TASK_NOT_TERMINAL:' + String(state?.state));
  }
  if (state.task_token !== token) throw new Error('TASK_STATE_TOKEN_MISMATCH');
  if (marker?.status === 'PREPARED') throw new Error('COLLECTION_COMMIT_PENDING');
  if (marker && marker.status !== 'COMMITTED') throw new Error('COLLECTION_COMMIT_MARKER_INVALID');
  if (marker?.status === 'COMMITTED') {
    if (state.state !== 'CONTROLLER_READY' || !collectionExists ||
        marker.task_token !== token || marker.task_id !== (row.task_id || null) ||
        marker.batch_id !== batch.batch_id ||
        path.resolve(root, marker.collection_path) !== path.resolve(collectionFile) ||
        marker.collection_sha256 !== collectionSha ||
        state.collection_sha256 !== collectionSha ||
        collection?.task_token !== token ||
        collection?.collection_commit_transaction_id !== marker.transaction_id) {
      throw new Error('COLLECTION_COMMIT_MISMATCH');
    }
  }
  if (collectionExists && (state.state !== 'CONTROLLER_READY' || collection?.task_token !== token ||
      (collection?.envelope?.task_id && collection.envelope.task_id !== (row.task_id || null)))) {
    throw new Error('COLLECTION_STATE_OR_IDENTITY_MISMATCH');
  }
  if (reviewExists && !collectionExists) throw new Error('REVIEW_WITHOUT_COLLECTION');
  if (reviewExists) {
    if (review.task_token !== token) throw new Error('REVIEW_TOKEN_MISMATCH');
    if (review.task_id && review.task_id !== (row.task_id || null)) throw new Error('REVIEW_TASK_ID_MISMATCH');
    if (review.batch_id && review.batch_id !== batch.batch_id) throw new Error('REVIEW_BATCH_ID_MISMATCH');
    if (!REVIEW_DECISIONS.has(review.decision)) throw new Error('REVIEW_DECISION_INVALID');
    if (path.resolve(review.collection_path || '') !== path.resolve(collectionFile)) {
      throw new Error('REVIEW_COLLECTION_PATH_MISMATCH');
    }
    if (!review.collection_sha256 || review.collection_sha256 !== collectionSha) {
      throw new Error('REVIEW_COLLECTION_SHA_MISMATCH');
    }
  }
  return {
    task_token: token,
    task_id: row.task_id || null,
    resolution: row.resolution || null,
    resolution_note: row.resolution_note || null,
    task_state: state.state,
    current_collection_sha256: collectionSha,
    review_decision: review?.decision || null,
    review_file_sha256: reviewSha,
    review_collection_sha256: review?.collection_sha256 || null,
    collection_path: collectionExists ? collectionFile : null,
    review_path: reviewExists ? reviewFile : null
  };
}
function hasVerifiedPreSubmitDispatchStop(root, batch, row, state) {
  const token = rowToken(row);
  if (!token || state?.detail?.reason !== 'PAUSED_NO_RETRY') return false;
  const taskFile = path.join(root, 'tasks', token + '.json');
  const intentFile = path.join(root, 'state', 'dispatch-auto', token + '.json');
  const runtimeFile = path.join(root, 'state', 'dispatch-auto-runtime', token + '.json');
  const journalFile = path.join(root, 'state', 'cursor-focus-free', token + '.json');
  const task = maybe(taskFile), intent = maybe(intentFile), runtime = maybe(runtimeFile);
  const journal = maybe(journalFile);
  if (!(task?.task_token === token && task.task_id === (row.task_id || token) &&
      task.batch_id === batch.batch_id && task.mode === 'Plan' &&
      intent?.task_token === token && intent.task_id === task.task_id &&
      intent.status === 'SEND_INTENT_NO_AUTO_RETRY' && intent.requested_mode === 'Plan' &&
      intent.envelope_sha256 === sha256File(taskFile) &&
      runtime?.task_token === token && runtime.task_id === task.task_id &&
      runtime.status === 'DECISION_REQUIRED' && runtime.no_retry === true &&
      runtime.runner_exit_code === 2 && runtime.envelope_sha256 === intent.envelope_sha256 &&
      typeof runtime.runner_exited_at === 'string' && runtime.runner_exited_at &&
      journal?.task_token === token && journal.task_id === task.task_id &&
      journal.state === 'PAUSED_NO_RETRY' && journal.failed_from === 'NEW_CHAT_INTENT' &&
      journal.requested_mode === 'Plan' && journal.verified_mode == null &&
      !journal.submit_intent_at &&
      require('../core/pre-submit-dispatch-stop.js').preSubmitStopCode(journal) !== null &&
      !fs.existsSync(path.join(root, 'dispatches', token + '.json')))) return false;
  const claimsDir = path.join(root, 'state', 'cursor-wake-event-claims');
  if (!fs.existsSync(claimsDir)) return true;
  return fs.readdirSync(claimsDir).filter(name => name.endsWith('.json')).every(name => {
    try {
      const file = path.join(claimsDir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return true;
      return JSON.parse(fs.readFileSync(file, 'utf8')).task_token !== token;
    } catch { return false; }
  });
}
function validateResolutionEvidence(root, batch, row, resolution, note) {
  if (!RESOLUTIONS.has(resolution)) throw new Error('INVALID_RESOLUTION:' + String(resolution));
  const token = rowToken(row);
  if (phasePaths.hasDerivedPlan(root, token) && !phasePaths.isBuildPhase(root, token) &&
      ['ACCEPTED', 'ACCEPTED_FINAL'].includes(resolution)) throw new Error('DERIVED_BUILD_NOT_COMPLETED');
  const state = maybe(statePath(root, token));
  const collectionFile = collectionPath(root, token);
  const reviewFile = reviewPath(root, token);
  const hasCollection = fs.existsSync(collectionFile);
  const hasReview = fs.existsSync(reviewFile);
  const noteText = String(note || '').trim();
  // A verified pre-registration rejection has no task-state record to mark
  // terminal. Preserve that absence and close only the exact matching batch.
  if (!state && resolution === 'INTERRUPTED_UNVERIFIED' && noteText && !hasCollection && !hasReview) {
    const binding = require('../core/cursor-wake-binding-store.js').scopedBinding(root, token)
      || require('../core/cursor-wake-binding-store.js').legacyActiveBinding(root, token);
    if (binding?.task_token !== token || binding.task_id !== row.task_id) throw new Error('PRE_REGISTRATION_BATCH_BINDING_MISMATCH');
    const evidence = require('../dispatch/controller-dispatch-task.js').preSubmitDispatchFailureEvidence(root, binding);
    if (evidence.proof.kind !== 'PRE_REGISTRATION_DISPATCH_FAILURE' || evidence.proof.batch_id !== batch.batch_id)
      throw new Error('PRE_REGISTRATION_BATCH_EVIDENCE_MISMATCH');
    return { task_token: token, task_id: row.task_id, resolution, resolution_note: noteText,
      task_state: 'PRE_REGISTRATION_NO_SEND', current_collection_sha256: null, review_decision: null,
      review_file_sha256: null, review_collection_sha256: null, collection_path: null, review_path: null };
  }

  // A Controller-decision task is normally still recoverable. Permit an
  // explicit INTERRUPTED_UNVERIFIED disposition to close its Batch, but do
  // not treat NEEDS_CONTROLLER_DECISION as a generally terminal state. Once
  // this durable Batch disposition is written, the normal state writer also
  // blocks later transitions because the Batch is closed.
  const explicitInterruptedDecision = resolution === 'INTERRUPTED_UNVERIFIED' &&
    state?.state === 'NEEDS_CONTROLLER_DECISION' &&
    hasVerifiedPreSubmitDispatchStop(root, batch, row, state);
  if (!state || (!TERMINAL_STATES.has(state.state) && !explicitInterruptedDecision)) {
    throw new Error('TASK_NOT_TERMINAL:' + String(state?.state));
  }
  if (state.task_token !== token) throw new Error('TASK_STATE_TOKEN_MISMATCH');
  if (state.collection_commit?.status === 'PREPARED') throw new Error('COLLECTION_COMMIT_PENDING');
  if (RECEIPT_RESOLUTIONS.has(resolution)) {
    if (hasCollection || hasReview) throw new Error('RECEIPT_SETTLEMENT_CANNOT_BYPASS_COLLECTION_REVIEW');
    const receiptState = resolution === 'DISPATCH_RECEIPT_CONFIRMED'
      ? 'DISPATCH_RECEIPT_CONFIRMED' : 'RECIPIENT_RECEIPT_CONFIRMED';
    if (state.state !== receiptState) throw new Error('RECEIPT_SETTLEMENT_STATE_MISMATCH');
    const receiptEvidence = verifyStoredDispatchReceiptEvidence(root, token, state, resolution);
    return {
      task_token: token, task_id: row.task_id || null, resolution,
      resolution_note: String(note || '').trim() || null,
      task_state: state.state, receipt_evidence: receiptEvidence,
      current_collection_sha256: null, review_decision: null,
      review_file_sha256: null, review_collection_sha256: null,
      collection_path: null, review_path: null
    };
  }
  if (state.state === 'DISPATCH_RECEIPT_CONFIRMED' || state.state === 'RECIPIENT_RECEIPT_CONFIRMED') {
    throw new Error('RECEIPT_STATE_REQUIRES_MATCHING_RECEIPT_RESOLUTION');
  }
  if (resolution === 'SUPERSEDED_INVALID_SCOPE' && !/(scope|范围)/i.test(noteText)) {
    throw new Error('INVALID_SCOPE_DISPOSITION_NOTE_REQUIRED');
  }
  if (hasCollection) {
    if (NO_COLLECTION_RESOLUTIONS.has(resolution)) {
      throw new Error('DISPATCH_OR_TRANSPORT_DISPOSITION_CANNOT_USE_COLLECTION');
    }
    const evidence = collectionEvidence(root, row, batch);
    if (!hasReview) throw new Error('REVIEW_REQUIRED_FOR_COLLECTION_BACKED_RESOLUTION');
    if (['ACCEPTED', 'ACCEPTED_FINAL'].includes(resolution) && evidence.review_decision !== 'ACCEPTED') {
      throw new Error('ACCEPTED_REQUIRES_CURRENT_ACCEPTED_REVIEW');
    }
    if (resolution === 'COMPLETED_WITH_FOLLOWUP' && evidence.review_decision !== 'NEEDS_FOLLOWUP') {
      throw new Error('FOLLOWUP_REQUIRES_CURRENT_NEEDS_FOLLOWUP_REVIEW');
    }
    return evidence;
  }
  if (hasReview) throw new Error('REVIEW_WITHOUT_COLLECTION');
  if (['ACCEPTED', 'ACCEPTED_FINAL', 'COMPLETED_WITH_FOLLOWUP'].includes(resolution)) {
    throw new Error('COLLECTION_AND_REVIEW_REQUIRED_FOR_ACCEPTANCE');
  }
  if (!noteText) throw new Error('CONTROLLER_DISPOSITION_NOTE_REQUIRED');
  const stateDetail = state.detail && typeof state.detail === 'object' ? state.detail : {};
  if (resolution === 'DISPATCH_FAILED' &&
      (state.state !== 'DISPATCH_FAILED' || !(stateDetail.reason || stateDetail.code || stateDetail.failure_code))) {
    throw new Error('DISPATCH_FAILED_REQUIRES_FAILURE_EVIDENCE');
  }
  if (resolution === 'REJECTED' && !['NO_HANDOFF', 'DISPATCH_FAILED'].includes(state.state)) {
    throw new Error('REJECTED_REQUIRES_NO_HANDOFF_OR_FAILURE_EVIDENCE');
  }
  if (resolution === 'DISPATCH_BLOCKED_INFRASTRUCTURE' &&
      (state.state !== 'DISPATCH_FAILED' || !(stateDetail.reason || stateDetail.code))) {
    throw new Error('INFRASTRUCTURE_BLOCK_REQUIRES_FAILURE_EVIDENCE');
  }
  if (resolution === 'INVALID_TRANSPORT' &&
      !['DISPATCH_EVIDENCE_MISMATCH', 'TOKEN_MISMATCH'].includes(state.state)) {
    throw new Error('INVALID_TRANSPORT_REQUIRES_TRANSPORT_EVIDENCE');
  }
  if (resolution === 'INTERRUPTED_UNVERIFIED' &&
      !['TIMEOUT', 'NEEDS_CONTROLLER_DECISION', 'DISPATCH_FAILED'].includes(state.state)) {
    throw new Error('INTERRUPTION_EVIDENCE_REQUIRED');
  }
  return {
    task_token: token, task_id: row.task_id || null, resolution,
    resolution_note: noteText, task_state: state.state,
    current_collection_sha256: null, review_decision: null,
    review_file_sha256: null, review_collection_sha256: null,
    collection_path: null, review_path: null
  };
}
function snapshot(root, batch) {
  return batch.tasks.map(row => {
    const token = rowToken(row);
    const state = token ? maybe(statePath(root, token)) : null;
    const review = token ? maybe(reviewPath(root, token)) : null;
    const collection = token ? collectionPath(root, token) : null;
    return {
      ...row,
      task_token: token,
      legacy_token: !!(row && !Object.prototype.hasOwnProperty.call(row, 'task_token') &&
        Object.prototype.hasOwnProperty.call(row, 'token')),
      state: state?.state || null,
      review: review?.decision || null,
      collection_sha256: collection && fs.existsSync(collection) ? sha256File(collection) : null
    };
  });
}
function open(root, id, title) {
  return withLock(root, 'BATCH_OPEN', id, null, () => {
    const file = batchPath(root, id);
    if (fs.existsSync(file)) throw new Error('BATCH_EXISTS');
    const batch = {
      schema_version: 1, batch_id: id, title: title || id,
      status: 'OPEN', opened_at: now(), updated_at: now(),
      tasks: [], actions: [], closed_at: null
    };
    save(root, batch);
    return batch;
  });
}
function add(root, id, token, task, purpose, parent) {
  return withLock(root, 'BATCH_ADD', id, token, () => {
    const batch = load(root, id);
    if (batch.status !== 'OPEN') throw new Error('BATCH_CLOSED');
    const membership = findCanonicalMembership(root, token);
    if (membership.length > 1) throw new Error('TASK_TOKEN_CANONICAL_MEMBERSHIP_DUPLICATE');
    if (membership.length === 1) {
      const existing = membership[0];
      if (existing.batch_id !== id) throw new Error('TASK_TOKEN_GLOBAL_COLLISION:' + existing.batch_id);
      const existingTaskId = existing.row.task_id || null;
      if (existing.legacy_token) throw new Error('TASK_TOKEN_LEGACY_ROW_NOT_REUSABLE');
      if (existingTaskId !== (task || token)) throw new Error('TASK_TOKEN_IDENTITY_CONFLICT');
      if (existing.row.resolution) throw new Error('TASK_TOKEN_ALREADY_RESOLVED');
      if ((existing.row.purpose || '') !== (purpose || '')) throw new Error('TASK_TOKEN_PURPOSE_CONFLICT');
      if ((existing.row.parent_token || null) !== (parent || null)) throw new Error('TASK_TOKEN_PARENT_CONFLICT');
      return { ...batch, idempotent_registration: true, existing_row_index: existing.row_index };
    }
    batch.tasks.push({
      sequence: batch.tasks.length + 1,
      task_token: token,
      task_id: task || token,
      purpose: purpose || '',
      parent_token: parent || null,
      resolution: null,
      resolution_note: null
    });
    save(root, batch);
    return batch;
  });
}
function resolve(root, id, token, resolution, note) {
  return withLock(root, 'BATCH_RESOLVE', id, token, () => {
    if (!RESOLUTIONS.has(resolution)) throw new Error('INVALID_RESOLUTION:' + String(resolution));
    const batch = load(root, id);
    const matches = findCanonicalMembership(root, token);
    if (matches.length !== 1) throw new Error(matches.length ? 'TASK_TOKEN_CANONICAL_MEMBERSHIP_DUPLICATE' : 'TASK_NOT_IN_BATCH');
    if (matches[0].batch_id !== id) throw new Error('TASK_NOT_IN_BATCH');
    // findCanonicalMembership reads the canonical ledger independently.
    // Mutate the row in this freshly loaded Batch object, otherwise save(root, batch)
    // would persist an unchanged ledger and silently lose the settlement.
    const row = batch.tasks[matches[0].row_index];
    if (!row || rowToken(row) !== token) throw new Error('TASK_TOKEN_CANONICAL_MEMBERSHIP_CHANGED');
    if (row.resolution) {
      if (row.resolution !== resolution) throw new Error('TASK_RESOLUTION_CONFLICT_NO_OVERWRITE:' + row.resolution);
      const evidence = validateResolutionEvidence(root, batch, row, resolution, row.resolution_note || note);
      return { ...batch, idempotent_resolution: true, settlement_evidence: evidence };
    }
    if (batch.status !== 'OPEN') throw new Error('BATCH_CLOSED_NO_MUTATION');
    const evidence = validateResolutionEvidence(root, batch, row, resolution, note);
    row.resolution = resolution;
    row.resolution_note = note || '';
    row.resolved_at = now();
    save(root, batch);
    return { ...batch, settlement_evidence: evidence };
  });
}
function action(root, id, label, note) {
  return withLock(root, 'BATCH_ACTION', id, null, () => {
    const batch = load(root, id);
    if (batch.status !== 'OPEN') throw new Error('BATCH_CLOSED_NO_MUTATION');
    batch.actions = Array.isArray(batch.actions) ? batch.actions : [];
    batch.actions.push({ sequence: batch.actions.length + 1, label, note: note || '', at: now() });
    save(root, batch);
    return batch;
  });
}
function check(root, id) {
  const batch = load(root, id);
  const rows = snapshot(root, batch);
  const unresolved = rows.filter(row => !row.resolution);
  const active = rows.filter(row => {
    if (!row.state && row.resolution === 'INTERRUPTED_UNVERIFIED') {
      try { validateResolutionEvidence(root, batch, row, row.resolution, row.resolution_note); return false; }
      catch { return true; }
    }
    if (TERMINAL_STATES.has(row.state)) return false;
    if (row.state === 'NEEDS_CONTROLLER_DECISION' && row.resolution === 'INTERRUPTED_UNVERIFIED') {
      return !hasVerifiedPreSubmitDispatchStop(root, batch, row, maybe(statePath(root, row.task_token)));
    }
    return true;
  });
  return {
    batch, rows, unresolved, active,
    closable: batch.status === 'OPEN' && unresolved.length === 0 && active.length === 0
  };
}
function close(root, id) {
  return withLock(root, 'BATCH_CLOSE', id, null, () => {
    const result = check(root, id);
    if (result.batch.status === 'CLOSED') {
      if (result.batch.tasks.some(row => RECEIPT_RESOLUTIONS.has(row.resolution))) {
        const currentEvidence = result.batch.tasks.map(row =>
          validateResolutionEvidence(root, result.batch, row, row.resolution, row.resolution_note));
        const currentDigest = digest(currentEvidence);
        if (!Array.isArray(result.batch.closure_snapshot) ||
            digest(result.batch.closure_snapshot) !== result.batch.closure_digest ||
            currentDigest !== result.batch.closure_digest) {
          throw new Error('CLOSED_RECEIPT_SETTLEMENT_EVIDENCE_DRIFT');
        }
      }
      return result;
    }
    if (!result.closable) return result;
    const evidenceRows = [];
    for (const row of result.batch.tasks) {
      if (!row.resolution) throw new Error('BATCH_HAS_UNRESOLVED_TASK');
      evidenceRows.push(validateResolutionEvidence(root, result.batch, row, row.resolution, row.resolution_note));
    }
    const batch = result.batch;
    batch.status = 'CLOSED';
    batch.closed_at = now();
    batch.closure_snapshot = evidenceRows;
    batch.closure_digest = digest(evidenceRows);
    save(root, batch);
    return check(root, id);
  });
}
function listOpen(root) {
  const batches = [];
  for (const item of require('../core/batch-token-ownership.js').canonicalBatchFiles(root)) {
    if (item.ledger.status !== 'OPEN') continue;
    const result = check(root, item.batch_id);
    batches.push({
      batch_id: item.batch_id, title: item.ledger.title,
      opened_at: item.ledger.opened_at, updated_at: item.ledger.updated_at,
      active: result.active.length, unresolved: result.unresolved.length
    });
  }
  return { batches };
}

const args = process.argv.slice(2);
if (require.main === module) {
  let out;
  try {
    if (args[0] === 'open') out = open(ROOT, args[1], args.slice(2).join(' '));
    else if (args[0] === 'add') out = add(ROOT, args[1], args[2], args[3], args[4], args[5]);
    else if (args[0] === 'resolve') out = resolve(ROOT, args[1], args[2], args[3], args.slice(4).join(' '));
    else if (args[0] === 'action') out = action(ROOT, args[1], args[2], args.slice(3).join(' '));
    else if (args[0] === 'check') out = check(ROOT, args[1]);
    else if (args[0] === 'close') out = close(ROOT, args[1]);
    else if (args[0] === 'list-open') out = listOpen(ROOT);
    else throw new Error('USAGE');
    console.log(JSON.stringify({ ok: true, ...out }, null, 2));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  }
}

module.exports = {
  RESOLUTIONS, TERMINAL_STATES, open, add, resolve, action, check, close, listOpen,
  validateResolutionEvidence, collectionEvidence, snapshot
};
