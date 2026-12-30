#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');
const { probe: probePlanArtifact } = require('../core/plan-artifact-proof.js');
const phasePaths = require('../core/phase-result-paths.js');
const agyContract = require('../core/agy-cli-contract.js');
const derivedScope = require('../transport/derived-build-scope-store.js');
const { readTaskBinding, forceArchivePath } = require('../core/cursor-wake-binding-store.js');
const runInheritance = require('../transport/run-artifact-inheritance.js');

const HOME = os.homedir();
const { DATA_ROOT: ROOT } = require('../core/paths.js');
const { readEffectiveAgyPlan, readEffectiveAgyDispatch } = require('../core/agy-public-plan-recovery.js');
const TASKS_DIR = path.join(ROOT, 'tasks');
const COLLECTIONS_DIR = path.join(ROOT, 'collections');
const STATE_DIR = path.join(ROOT, 'state');
const DISPATCHES_DIR = path.join(ROOT, 'dispatches');
const REVIEWS_DIR = path.join(ROOT, 'reviews');
const EVENTS_DIR = path.join(ROOT, 'events');
const { TRACE_ROOT: TRACE_ROOT } = require('../core/paths.js');
const { findTaskTranscript } = require('../core/cursor-task-transcript.js');
const {
  findCanonicalMembership, rowToken, withLedgerMutationLock, sha256File: canonicalSha256File
} = require('../core/batch-token-ownership.js');

const { TERMINAL_STATES, STATE_EDGES } = require('../core/task-state-machine.js');
const { createDispatchReceiptEvidence, verifyStoredDispatchReceiptEvidence } =
  require('../transport/dispatch-receipt-evidence.js');

for (const p of [ROOT, TASKS_DIR, COLLECTIONS_DIR, STATE_DIR, DISPATCHES_DIR, REVIEWS_DIR, EVENTS_DIR]) {
  fs.mkdirSync(p, { recursive: true });
}

function fail(code, message, extra) {
  const out = Object.assign({ ok: false, code, message }, extra || {});
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exitCode = 1;
}

function ok(payload) {
  process.stdout.write(JSON.stringify(Object.assign({ ok: true }, payload || {}), null, 2) + '\n');
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex').toUpperCase();
}

function atomicWriteJson(target, obj) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.' + process.pid + '.' + crypto.randomBytes(5).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
  fs.copyFileSync(tmp, target);
  fs.unlinkSync(tmp);
}

function emitEvent(type, token, detail) {
  const safeToken = token ? String(token).replace(/[^A-Za-z0-9_.:-]+/g, '_') : 'NO_TOKEN';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = stamp + '_' + process.pid + '_' + crypto.randomBytes(4).toString('hex');
  const target = path.join(EVENTS_DIR, id + '.json');
  atomicWriteJson(target, {
    schema_version: 1,
    event_id: id,
    event_type: type,
    task_token: token || null,
    emitted_at: nowIso(),
    detail: detail || null
  });
  return target;
}
function readJsonMaybe(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function findEventOnce(type,token,dedupeKey){
  for(const rel of ['events','events/inflight','events/sent','events/stale','events/failed']){
    const dir=path.join(ROOT,rel);if(!fs.existsSync(dir))continue;
    for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json'))){
      const file=path.join(dir,name),event=readJsonMaybe(file);
      if(event?.event_type===type&&event.task_token===token&&event.detail?.dedupe_key===dedupeKey)
        return file;
    }
  }
  return null;
}
function emitEventOnce(type,token,batchId,detail,dedupeKey){
  const existing=findEventOnce(type,token,dedupeKey);if(existing)return existing;
  const prefix=type==='TASK_DISPATCHED'?'00_':type==='TASK_CONTROLLER_READY'?'01_':'';
  const key=crypto.createHash('sha256').update(String(token)+'|'+String(dedupeKey)).digest('hex').slice(0,24);
  const id=prefix+type+'_'+key,target=path.join(EVENTS_DIR,id+'.json');
  const event={schema_version:1,event_id:id,event_type:type,task_token:token,batch_id:batchId||null,
    emitted_at:nowIso(),detail:Object.assign({},detail||{},{dedupe_key:dedupeKey})};
  if(fs.existsSync(target)){
    const prior=readJsonMaybe(target);
    if(prior?.event_id!==id||prior?.event_type!==type||prior?.task_token!==token)
      throw Error('EVENT_OUTBOX_ID_CONFLICT');
    return target;
  }
  atomicWriteJson(target,event);return target;
}
function ensureDispatchEvent(token){
  sanitizeToken(token);
  const env=readJsonMaybe(taskPath(token)),file=dispatchPath(token),receipt=readJsonMaybe(file);
  if(!env||env.task_token!==token||!receipt||receipt.task_token!==token||receipt.status!=='SUBMITTED')
    throw Error('DISPATCH_RECEIPT_REQUIRED');
  if(receipt.task_id!==env.task_id||receipt.requested_mode!==env.mode||receipt.verified_mode!==env.mode||
     receipt.envelope_sha256!==sha256File(taskPath(token)))
    throw Error('DISPATCH_RECEIPT_ENVELOPE_MISMATCH');
  const digest=sha256File(file);
  const detail={dispatch_receipt:file,dispatch_receipt_sha256:digest,
    recovered_after_timeout:receipt.recovered_after_timeout===true,
    submission_proof:receipt.submission_proof||null,requested_mode:receipt.requested_mode,
    verified_mode:receipt.verified_mode};
  const event=emitEventOnce('TASK_DISPATCHED',token,env.batch_id,detail,digest);
  return {path:event,dispatch_receipt:file,dispatch_receipt_sha256:digest,recovered_after_timeout:detail.recovered_after_timeout};
}
function canonicalBatchMembership(token){
  const matches=findCanonicalMembership(ROOT,token);
  if(matches.length>1)return {duplicate:true,matches};
  if(!matches.length)return null;
  return {ledger:matches[0].ledger,row:matches[0].row,batch_id:matches[0].batch_id,
    row_index:matches[0].row_index,legacy_token:matches[0].legacy_token};
}
function ensureReadyEvent(token,collectionFile,collection){
  const digest=sha256File(collectionFile),review=readJsonMaybe(reviewPath(token));
  if(review?.collection_sha256===digest)return {path:null,skipped:'CURRENT_REVIEW_EXISTS'};
  const membership=canonicalBatchMembership(token);
  if(membership?.duplicate)return {path:null,skipped:'DUPLICATE_BATCH_MEMBERSHIP'};
  if(membership&&(membership.ledger.status!=='OPEN'||membership.row.resolution))
    return {path:null,skipped:'BATCH_SETTLED'};
  const env=readJsonMaybe(taskPath(token)),dispatchFile=dispatchPath(token);
  let dispatch=readJsonMaybe(dispatchFile);
  if(fs.existsSync(dispatchFile)){
    if(!env||!dispatch||dispatch.task_token!==token||dispatch.status!=='SUBMITTED'||
       dispatch.task_id!==env.task_id||dispatch.requested_mode!==env.mode||dispatch.verified_mode!==env.mode||
       dispatch.envelope_sha256!==sha256File(taskPath(token)))
      throw Error('READY_EVENT_DISPATCH_RECEIPT_ENVELOPE_MISMATCH');
  }else dispatch=null;
  const detail={collection:collectionFile,collection_sha256:digest,
    conversation_id:collection?.identity?.conversation_id||null,
    generation_id:collection?.identity?.generation_id||null,
    dispatch_receipt:dispatch?dispatchFile:null,
    dispatch_receipt_sha256:dispatch?sha256File(dispatchFile):null,
    dispatch_receipt_recovered:dispatch?.recovered_after_timeout===true,
    dispatch_submission_proof:dispatch?.submission_proof||null};
  const event=emitEventOnce('TASK_CONTROLLER_READY',token,env?.batch_id||membership?.ledger?.batch_id||null,detail,digest);
  return {path:event,collection_sha256:digest};
}
function dispatchEventCommand(token){const event=ensureDispatchEvent(token);ok({code:'DISPATCH_EVENT_ENSURED',task_token:token,...event})}
function updateDispatchRuntime(token,patch){
  const file=path.join(ROOT,'state','dispatch-auto-runtime',sanitizeToken(token)+'.json');
  const prior=readJsonMaybe(file);if(!prior)return null;
  const next=Object.assign({},prior,patch||{},{updated_at:nowIso()});
  atomicWriteJson(file,next);return next;
}
function sanitizeToken(token) {
  if (!/^[A-Za-z0-9_.:-]{8,}$/.test(token || '')) {
    throw new Error('invalid task_token');
  }
  return token.replace(/[:]/g, '_');
}

function statePath(token) {
  return path.join(STATE_DIR, sanitizeToken(token) + '.json');
}

function taskPath(token) {
  return path.join(TASKS_DIR, sanitizeToken(token) + '.json');
}

function agyBuildPhase(token) {
  return fs.existsSync(path.join(STATE_DIR, 'agy-build-invocations', sanitizeToken(token) + '.json'));
}

function collectionPath(token) {
  if (agyBuildPhase(token)) return path.join(COLLECTIONS_DIR, sanitizeToken(token) + '.build.json');
  return phasePaths.resultPath(ROOT, 'collections', sanitizeToken(token));
}

function dispatchPath(token) {
  return path.join(DISPATCHES_DIR, sanitizeToken(token) + '.json');
}

function reviewPath(token) {
  if (agyBuildPhase(token)) return path.join(REVIEWS_DIR, sanitizeToken(token) + '.build.json');
  return phasePaths.resultPath(ROOT, 'reviews', sanitizeToken(token));
}
function derivedBuildPhase(token) {
  return phasePaths.isBuildPhase(ROOT, sanitizeToken(token));
}

function nowIso() {
  return new Date().toISOString();
}

function readStateIfExists(token) {
  const p = statePath(token);
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function atomicWriteJsonStrict(target, obj) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + '.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const fd = fs.openSync(temp, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  // Never fall back to copy-overwrite: a failed atomic rename must remain visible.
  fs.renameSync(temp, target);
}
function transitionAllowed(from, to, context = {}) {
  if (from === 'CONTROLLER_READY' && to === 'RUNNING' && ['DERIVED_BUILD_PHASE', 'AGY_BUILD_PHASE'].includes(context.kind)) return true;
  if (!from) return to === 'READY';
  if (from === to) return ['READY', 'DISPATCHED', 'RUNNING',
    'NEEDS_CONTROLLER_DECISION', 'HANDOFF_FOUND', 'CONTROLLER_READY',
    'DISPATCH_RECEIPT_CONFIRMED', 'RECIPIENT_RECEIPT_CONFIRMED'].includes(to);
  if (to === 'RUNNING' && ['TIMEOUT', 'NO_HANDOFF'].includes(from))
    return context.kind === 'LATE_HANDOFF_RECOVERY' && context.evidence_verified === true;
  if (from === 'DISPATCH_FAILED' && to === 'RUNNING')
    return context.kind === 'LATE_HANDOFF_RECOVERY' && context.dispatch_evidence_verified === true;
  if (from === 'NEEDS_CONTROLLER_DECISION' && to === 'RUNNING')
    return ['WATCH_RESUME', 'CONTROLLER_RESUME', 'LATE_HANDOFF_RECOVERY'].includes(context.kind);
  if (from === 'READY' && to === 'DISPATCHED')
    return (context.kind === 'CLI_MARK' || context.kind === 'RECOVERED_RECEIPT_CONFIRMED') &&
      context.receipt_verified === true;
  if (from === 'HANDOFF_FOUND' && to === 'CONTROLLER_READY')
    return ['COLLECTION_COMMIT_COMPLETE', 'COLLECTION_RECOVERY_COMPLETE'].includes(context.kind);
  return !!STATE_EDGES[from]?.has(to);
}
function writeStateUnlocked(token, state, detail, context = {}) {
  const p = statePath(token);
  const prior = readStateIfExists(token);
  const from = prior?.state || null;
  if (prior && prior.task_token !== token) throw new Error('TASK_STATE_TOKEN_MISMATCH');
  if (state === 'DISPATCH_RECEIPT_CONFIRMED' || state === 'RECIPIENT_RECEIPT_CONFIRMED') {
    const resolution = state === 'DISPATCH_RECEIPT_CONFIRMED'
      ? 'DISPATCH_RECEIPT_CONFIRMED' : 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN';
    verifyStoredDispatchReceiptEvidence(ROOT, token, { state, detail }, resolution);
  }
  if (state === 'DISPATCH_FAILED') {
    const failure = detail && typeof detail === 'object' ? detail : {};
    if (!(failure.reason || failure.code || failure.failure_code)) {
      throw new Error('DISPATCH_FAILED_REQUIRES_FAILURE_EVIDENCE');
    }
  }
  const memberships = findCanonicalMembership(ROOT, token);
  if (memberships.length !== 1) throw new Error(
    memberships.length ? 'TASK_TOKEN_CANONICAL_MEMBERSHIP_DUPLICATE' : 'TASK_TOKEN_CANONICAL_MEMBERSHIP_MISSING');
  const membership = memberships[0];
  if (from === state && !context.collection_commit &&
      !['COLLECTION_COMMIT_COMPLETE', 'COLLECTION_RECOVERY_COMPLETE'].includes(context.kind)) return prior;
  if ((membership.ledger.status !== 'OPEN' || membership.row.resolution) && from !== state) {
    throw new Error('BATCH_SETTLED_STATE_TRANSITION_BLOCKED');
  }
  if (!transitionAllowed(from, state, context)) {
    throw new Error('INVALID_STATE_TRANSITION:' + String(from || 'NONE') + '->' + state);
  }
  const priorMarker = prior?.collection_commit || null;
  if (priorMarker?.status === 'PREPARED' &&
      !['COLLECTION_COMMIT_COMPLETE', 'COLLECTION_RECOVERY_COMPLETE'].includes(context.kind)) {
    throw new Error('COLLECTION_COMMIT_PENDING');
  }
  const derivedTransition = ['DERIVED_BUILD_PHASE', 'AGY_BUILD_PHASE'].includes(context.kind) && from === 'CONTROLLER_READY' &&
    state === 'RUNNING' && priorMarker?.status === 'COMMITTED' &&
    context.verified_plan_collection_sha256 === priorMarker.collection_sha256;
  if (priorMarker?.status === 'COMMITTED' && state !== 'CONTROLLER_READY' && !derivedTransition) {
    throw new Error('COMMITTED_COLLECTION_STATE_IS_TERMINAL');
  }
  let marker = derivedTransition ? null : (context.collection_commit || priorMarker);
  if (context.kind === 'REVIEWED_REVISION_PREPARE') {
    const canonical = collectionPath(token);
    if (from !== 'CONTROLLER_READY' || state !== 'CONTROLLER_READY' ||
        priorMarker?.status !== 'COMMITTED' || marker?.status !== 'PREPARED' ||
        marker.task_token !== token || marker.revision_previous_collection_sha256 !== priorMarker.collection_sha256 ||
        sha256File(canonical) !== priorMarker.collection_sha256 ||
        sha256File(revisionHistoryPath(token, priorMarker.collection_sha256)) !== priorMarker.collection_sha256)
      throw new Error('REVISION_PREPARE_MARKER_INVALID');
  }
  if (context.kind === 'COLLECTION_PREPARE') {
    if (priorMarker || state !== 'HANDOFF_FOUND' || marker?.status !== 'PREPARED' ||
        marker.task_token !== token) throw new Error('COLLECTION_PREPARE_MARKER_INVALID');
  }
  if (['COLLECTION_COMMIT_COMPLETE', 'COLLECTION_RECOVERY_COMPLETE'].includes(context.kind)) {
    if (priorMarker?.status !== 'PREPARED' || state !== 'CONTROLLER_READY' ||
        marker?.transaction_id !== priorMarker.transaction_id ||
        marker?.collection_sha256 !== priorMarker.collection_sha256) {
      throw new Error('COLLECTION_COMMIT_TRANSACTION_MISMATCH');
    }
    const canonical = collectionPath(token);
    if (!fs.existsSync(canonical) || sha256File(canonical) !== priorMarker.collection_sha256) {
      throw new Error('COLLECTION_COMMIT_CANONICAL_SHA_MISMATCH');
    }
    marker = { ...priorMarker, status: 'COMMITTED', committed_at: nowIso() };
  }
  const obj = {
    schema_version: 1,
    task_token: token,
    state,
    updated_at: nowIso(),
    prior_state: from,
    transition_context: context.kind || 'INTERNAL',
    transition_reason: context.reason || null,
    detail: detail || null
  };
  if (marker) {
    obj.collection_commit = marker;
    if (marker.status === 'COMMITTED') obj.collection_sha256 = marker.collection_sha256;
  }
  atomicWriteJsonStrict(p, obj);
  return obj;
}
function writeState(token, state, detail, context = {}) {
  const membership = findCanonicalMembership(ROOT, token);
  const batchId = membership.length === 1 ? membership[0].batch_id : null;
  return withLedgerMutationLock(ROOT, {
    operation: 'TASK_STATE_TRANSITION', task_token: token, batch_id: batchId
  }, () => writeStateUnlocked(token, state, detail, context));
}

function validateEnvelope(e) {
  const errors = [];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['envelope must be an object'];
  if (e.schema_version !== 1) errors.push('schema_version must be 1');
  if (!e.task_id || typeof e.task_id !== 'string') errors.push('task_id required');
  try { sanitizeToken(e.task_token); } catch (_) { errors.push('task_token invalid'); }
  if (!e.workspace || typeof e.workspace !== 'string') errors.push('workspace required');
  if (!['Agent', 'Ask', 'Plan', 'Debug'].includes(e.mode)) errors.push('mode invalid');
  if (e.chat !== 'NEW') errors.push('chat must be NEW');
  if (!['ALLOW', 'READ_ONLY'].includes(e.mutation)) errors.push('mutation invalid');
  if (e.subagent_policy !== 'DENY_INTERNAL') errors.push('subagent_policy must be DENY_INTERNAL');
  if (e.handoff_policy !== 'HISTORICAL_BY_TASK_TOKEN') errors.push('handoff_policy must be HISTORICAL_BY_TASK_TOKEN');
  if (!e.prompt || typeof e.prompt !== 'string') errors.push('prompt required');
  if (typeof e.prompt === 'string' && e.task_token && !e.prompt.includes(e.task_token)) {
    errors.push('prompt must contain exact task_token');
  }
  return errors;
}

function registerEnvelope(filePath) {
  const absolute = path.resolve(filePath);
  const env = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  const errors = validateEnvelope(env);
  if (errors.length) return fail('INVALID_ENVELOPE', 'task envelope validation failed', { errors });
  try {
    const result = withLedgerMutationLock(ROOT, {
      operation: 'REGISTER_ENVELOPE', task_token: env.task_token, batch_id: env.batch_id
    }, () => {
      const memberships = findCanonicalMembership(ROOT, env.task_token);
      if (memberships.length !== 1) throw new Error(memberships.length
        ? 'TASK_TOKEN_CANONICAL_MEMBERSHIP_DUPLICATE' : 'TASK_TOKEN_NOT_REGISTERED_IN_CANONICAL_BATCH');
      const membership = memberships[0];
      if (membership.batch_id !== env.batch_id || membership.row.task_id !== env.task_id ||
          membership.ledger.status !== 'OPEN' || membership.row.resolution) {
        throw new Error('TASK_TOKEN_CANONICAL_BATCH_IDENTITY_NOT_OPEN_UNRESOLVED');
      }
      const target = taskPath(env.task_token);
      const normalized = Object.assign({}, env, { created_at: env.created_at || nowIso() });
      if (fs.existsSync(target)) {
        const prior = JSON.parse(fs.readFileSync(target, 'utf8'));
        const a = Object.assign({}, prior);
        const b = Object.assign({}, normalized);
        delete a.created_at;
        delete b.created_at;
        if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('TOKEN_COLLISION');
        const existingState = readStateIfExists(env.task_token);
        if (existingState && existingState.task_token !== env.task_token) {
          throw new Error('REGISTERED_STATE_TOKEN_MISMATCH');
        }
        if (existingState) return {
          code: 'ALREADY_REGISTERED', task_token: env.task_token, envelope: target, state: existingState,
          note: 'existing task state preserved; register is idempotent and never redispatches by resetting state'
        };
      } else {
        atomicWriteJson(target, normalized);
      }
      const state = writeStateUnlocked(env.task_token, 'READY', { envelope: target }, { kind: 'REGISTER' });
      return { code: 'REGISTERED', task_token: env.task_token, envelope: target, state };
    });
    ok(result);
  } catch (error) {
    fail(error.code || error.message || 'REGISTER_FAILED', 'task registration refused', {
      task_token: env.task_token, reason: String(error.message || error)
    });
  }
}

function walkHistoricalHandoffs(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(p);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
        const parentName = path.basename(path.dirname(p)).toLowerCase();
        const conversationDir = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
          .test(path.basename(path.dirname(p)));
        if (parentName === 'handoffs' ||
            (ent.name.toLowerCase() === 'latest_handoff.md' && conversationDir)) out.push(p);
      }
    }
  }
  return out;
}

function metadataField(md, field) {
  const escaped = field.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const re = new RegExp('^\\|\\s*' + escaped + '\\s*\\|\\s*(.*?)\\s*\\|\\s*$', 'mi');
  const m = md.match(re);
  return m ? m[1].trim() : null;
}

function parseJsonl(filePath) {
  const rows = [];
  let text = '';
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (_) { return rows; }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line.replace(/^\uFEFF/, ''))); } catch (_) {}
  }
  return rows;
}

function transcriptToolUses(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const rows = parseJsonl(filePath);
  const out = [];
  for (const row of rows) {
    if (!row || row.role !== 'assistant' || !row.message || !Array.isArray(row.message.content)) continue;
    for (const item of row.message.content) {
      if (!item || item.type !== 'tool_use' || !item.name) continue;
      out.push({
        tool_name: item.name,
        tool_input: item.input || null
      });
    }
  }
  return out;
}

function detectPendingAskQuestion(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { status: 'UNAVAILABLE', pending: null };
  let text = '';
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (error) {
    return { status: 'UNAVAILABLE', pending: null,
      error_code: String(error.code || 'TRANSCRIPT_READ_FAILED').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48) };
  }
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line.replace(/^\uFEFF/, ''))); } catch (_) {}
  }

  let lastAsk = null;
  let lastAskIndex = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.role !== 'assistant' || !row.message || !Array.isArray(row.message.content)) continue;
    for (const item of row.message.content) {
      if (!item || item.type !== 'tool_use' || item.name !== 'AskQuestion') continue;
      lastAsk = item.input || {};
      lastAskIndex = i;
    }
  }
  // This source only observes the agent transcript. Cursor's native Questions
  // surface is not represented by AskQuestion tool_use rows, so absence here
  // must never be reported as proof that the UI is clear.
  if (!lastAsk) return { status: 'NO_TRANSCRIPT_ASKQUESTION', pending: null,
    evidence_source: 'CURSOR_AGENT_TRANSCRIPT', native_questions_surface: 'NOT_OBSERVED' };

  let progressedAfterAsk = false;
  for (let i = lastAskIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    if (row.role === 'assistant' || row.role === 'user') {
      progressedAfterAsk = true;
      break;
    }
  }

  return {
    status: progressedAfterAsk ? 'QUESTION_ANSWERED' : 'WAITING_FOR_ANSWER',
    pending: !progressedAfterAsk,
    input: lastAsk,
    transcript_path: filePath,
    transcript_mtime_ms: (() => {
      try { return fs.statSync(filePath).mtimeMs; } catch (_) { return null; }
    })()
  };
}

// Detect a completed Cursor turn whose response cannot be bound to its task token.
// Fail closed: never accept this response as a valid Handoff.
function diagnoseUnboundCompletedTurn(token, transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return null;
  const dispatchFile = path.join(DISPATCHES_DIR, sanitizeToken(token) + '.json');
  const dispatch = (() => { try { return JSON.parse(fs.readFileSync(dispatchFile, 'utf8')); } catch { return null; } })();
  if (!dispatch || dispatch.task_token !== token || dispatch.status !== 'SUBMITTED') return null;
  const rows = parseJsonl(transcriptPath);
  const end = rows[rows.length - 1];
  if (!end || end.type !== 'turn_ended' || end.status !== 'success') return null;
  const assistantRows = rows.filter(r => r && r.role === 'assistant' && Array.isArray(r.message?.content));
  const final = assistantRows[assistantRows.length - 1];
  const responseText = final?.message.content.filter(c => c?.type === 'text').map(c => c.text || '').join('') || '';
  if (!responseText || responseText.includes(token)) return null;
  const convId = path.basename(path.dirname(transcriptPath));
  const envelope = (() => { try { return JSON.parse(fs.readFileSync(taskPath(token), 'utf8')); } catch { return null; } })();
  const projectDir = envelope?.workspace ? path.win32.basename(envelope.workspace) : null;
  if (!projectDir) return null;
  const responses = parseJsonl(path.join(TRACE_ROOT, projectDir, convId, 'responses.jsonl'));
  const dispatchTime = Date.parse(dispatch.updated_at || '');
  const matchingResponse = responses.find(r =>
    r?.conversation_id === convId && r.text === responseText &&
    Number.isFinite(dispatchTime) && Date.parse(r.timestamp || '') >= dispatchTime);
  if (!matchingResponse) return null;
  return {
    reason: 'CURSOR_TURN_ENDED_BUT_FINAL_RESPONSE_MISSING_TASK_TOKEN',
    conversation_id: convId,
    generation_id: matchingResponse.generation_id || null,
    response_chars: responseText.length,
    transcript_path: transcriptPath,
    no_engineering_acceptance: true
  };
}

function conversationDirectoryForHandoff(handoffPath) {
  const parent = path.dirname(handoffPath);
  return path.basename(parent).toLowerCase() === 'handoffs' ? path.dirname(parent) : parent;
}
function sameWorkspacePath(left, right) {
  if (typeof left !== 'string' || !left || typeof right !== 'string' || !right) return false;
  const canonical = value => {
    const windowsDrivePath = value.trim().replace(/^[/\\](?=[a-z]:[/\\])/i, '');
    if (!path.win32.isAbsolute(windowsDrivePath)) return null;
    return path.win32.resolve(windowsDrivePath).replace(/[\\/]+$/g, '').toLowerCase();
  };
  const a = canonical(left), b = canonical(right);
  return !!a && !!b && a === b;
}
function completedTranscriptResponseProof(rows, response) {
  if (!response || response.hook_event_name !== 'afterAgentResponse' ||
      typeof response.text !== 'string' || !response.text.trim()) return null;
  const textOf = row => Array.isArray(row?.message?.content)
    ? row.message.content.filter(item => item?.type === 'text').map(item => item.text || '').join('') : '';
  const matches = [];
  for (let index = 0; index < rows.length; index++) {
    // Cursor can trim only the outer whitespace in its transcript projection.
    // Preserve exact interior bytes and reject multiple normalized matches.
    if (rows[index]?.role === 'assistant' && response.text.trim() &&
        textOf(rows[index]).trim() === response.text.trim()) matches.push(index);
  }
  if (matches.length !== 1) return null;
  const nextBoundary = rows.slice(matches[0] + 1).find(row =>
    row?.type === 'turn_ended' || row?.role === 'assistant' || row?.role === 'user');
  if (nextBoundary?.type !== 'turn_ended' || nextBoundary.status !== 'success') return null;
  const transcriptText = textOf(rows[matches[0]]);
  const digest = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
  return {
    match_kind: transcriptText === response.text ? 'EXACT' : 'OUTER_WHITESPACE_ONLY',
    response_text_sha256: digest(response.text),
    transcript_text_sha256: digest(transcriptText)
  };
}
function transcriptHasExactCompletedResponse(rows, response) {
  return !!completedTranscriptResponseProof(rows, response);
}
function buildHandoffHasExactInvocationProof(token, envelope, match, response, transcriptRows) {
  const invocationPath = path.join(STATE_DIR, 'cursor-build-invocations', sanitizeToken(token) + '.json');
  if (!fs.existsSync(invocationPath)) return null;
  const invocation = readJsonMaybe(invocationPath);
  if (!invocation || invocation.status !== 'BUILD_CLICK_SUBMITTED' || invocation.no_retry !== true ||
      invocation.task_token !== token || invocation.task_id !== envelope?.task_id ||
      invocation.conversation_id !== match.conversation_id ||
      !sameWorkspacePath(invocation.workspace, envelope?.workspace) ||
      !sameWorkspacePath(match.workspace, envelope?.workspace) ||
      response?.conversation_id !== match.conversation_id || response?.generation_id !== match.generation_id ||
      (response?.workspace_root && !sameWorkspacePath(response.workspace_root, envelope?.workspace)) ||
      !require('../core/first-hook-profile.js').matchesInvocationModel(invocation,response?.model,ROOT) ||
      typeof invocation.plan_sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(invocation.plan_sha256) ||
      !invocation.plan_file || !transcriptHasExactCompletedResponse(transcriptRows, response)) {
    return false;
  }
  const claimRoot = path.join(STATE_DIR, 'cursor-wake-event-claims');
  let files = [];
  try { files = fs.readdirSync(claimRoot).filter(name => name.endsWith('.json')); }
  catch { return false; }
  const claims = [];
  for (const name of files) {
    const claim = readJsonMaybe(path.join(claimRoot, name));
    if (claim?.task_token === token && claim.task_id === envelope.task_id && claim.phase === 'BuildComplete' &&
        claim.conversation_id === match.conversation_id && claim.generation_id === match.generation_id)
      claims.push(claim);
  }
  if (claims.length !== 1) return false;
  const claim = claims[0], binding = claim.binding || {}, event = claim.event || {};
  const noSend = ['COMPOSER_NOT_EMPTY', 'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND'].includes(claim.status) &&
    claim.receiver_exit_code === 4 && claim.receiver_send_attempted === false;
  const sent = claim.status === 'WAKE_CONFIRMED' && claim.receiver_exit_code === 0 && claim.receiver_ok === true;
  const uncertain = claim.status === 'SEND_UNCERTAIN_NO_RETRY' && claim.receiver_exit_code === 5 &&
    claim.receiver_send_attempted === true;
  const checks = {
    terminal_status: noSend || sent || uncertain,
    receiver_status: claim.receiver_status === claim.status,
    no_retry: claim.no_retry === true,
    model: claim.model === response.model,
    claim_workspace: sameWorkspacePath(claim.workspace, envelope.workspace),
    hook: event.hook_event_name === 'afterAgentResponse',
    event_conversation: event.conversation_id === match.conversation_id,
    event_generation: event.generation_id === match.generation_id,
    event_model: event.model === response.model,
    binding_task: binding.task_id === envelope.task_id && binding.task_token === token,
    binding_phase: binding.phase === 'BuildComplete',
    binding_conversation: binding.conversation_id === match.conversation_id,
    binding_workspace: sameWorkspacePath(binding.expected_workspace, envelope.workspace),
    binding_model: require('../core/first-hook-profile.js').matchesInvocationModel(invocation,binding.build_expected_model,ROOT),
    binding_plan_file: binding.build_plan_file === invocation.plan_file,
    binding_plan_sha: binding.build_plan_sha256 === invocation.plan_sha256,
    binding_plan_token: binding.plan_token === invocation.plan_token,
    confirmation: typeof invocation.plan_ready_confirmation === 'string' && invocation.plan_ready_confirmation.length > 0,
    click: invocation.click_evidence?.clicked === true && invocation.click_evidence.task_id === envelope.task_id &&
      invocation.click_evidence.conversation_id === match.conversation_id &&
      invocation.click_evidence.plan_tab_selected === true &&
      invocation.click_evidence.plan_name === path.basename(invocation.plan_file),
    receiver_stages: Array.isArray(claim.receiver_stages) &&
      ['session_binding_verified', 'transcript_success_verified', 'plan_binding_verified',
        'bound_generation_validated'].every(stage => claim.receiver_stages.includes(stage))
  };
  return Object.values(checks).every(value => value === true);
}
function handoffBindsTaskPrompt(match, token, envelope, submitIntentMs) {
  if (!match.conversation_id || !match.generation_id) return false;
  const convDir = conversationDirectoryForHandoff(match.path);
  const responses = parseJsonl(path.join(convDir, 'responses.jsonl'));
  const matchingResponses = responses.filter(r =>
    r && r.conversation_id === match.conversation_id &&
    r.generation_id === match.generation_id
  );
  if (matchingResponses.length !== 1) return false;
  const response = matchingResponses[0];
  if (!response || typeof response.text !== 'string' || !response.text.includes(token)) return false;
  if (match.final_response_time && response.timestamp !== match.final_response_time) return false;
  const responseTime = Date.parse(response.timestamp || '');
  if (Number.isFinite(submitIntentMs) &&
      (!Number.isFinite(responseTime) || responseTime < submitIntentMs)) return false;

  const transcriptPath = response.transcript_path;
  if (typeof transcriptPath !== 'string' || !fs.existsSync(transcriptPath)) return false;
  if (path.basename(path.dirname(transcriptPath)) !== match.conversation_id) return false;
  const rows = parseJsonl(transcriptPath);
  // A token quoted by a later audit/report is not proof that this conversation
  // was the task's Worker. Bind the Handoff to the original task prompt.
  const firstUser = rows.find(r => r && r.role === 'user');
  const promptText = firstUser?.message?.content
    ?.filter(item => item?.type === 'text')
    .map(item => item.text || '').join('') || '';
  const promptLines = promptText.split(/\r?\n/).map(line => line.trim());
  if (!promptLines.includes('TASK_TOKEN: ' + token)) return false;
  if (envelope?.task_id && !promptLines.includes('TASK_ID: ' + envelope.task_id)) return false;
  if (!transcriptHasExactPrompt(transcriptPath, envelope?.prompt)) return false;

  const invocationProof = buildHandoffHasExactInvocationProof(token, envelope, match, response, rows);
  if (invocationProof !== null) return invocationProof;
  // A later tokenless summary must not replace the task's completed response.
  // Bind this handoff to its exact native generation and successful turn boundary.
  // The later response and handoff remain in the historical trace.
  if (!transcriptHasExactCompletedResponse(rows, response)) return false;
  const tail = response.text.trimEnd().split(/\r?\n/).at(-1);
  return tail === token || tail === 'TASK_TOKEN: ' + token;
}
function transcriptHasExactPrompt(filePath, expectedPrompt) {
  if (typeof filePath !== 'string' || !filePath || typeof expectedPrompt !== 'string' ||
      !expectedPrompt.trim() || !fs.existsSync(filePath)) return false;
  const rows = parseJsonl(filePath);
  const firstUser = rows.find(row => row && row.role === 'user');
  const body = firstUser?.message?.content?.filter(item => item?.type === 'text')
    .map(item => item.text || '').join('') || '';
  const wrapped = body.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
  const actual = wrapped ? wrapped[1] : body;
  return String(actual).replace(/\s+/g, '') === String(expectedPrompt).replace(/\s+/g, '');
}

function findHandoffMatches(token) {
  const files = walkHistoricalHandoffs(TRACE_ROOT);
  const matches = [];
  let envelope = null;
  try { envelope = JSON.parse(fs.readFileSync(taskPath(token), 'utf8')); } catch (_) {}
  const journalPath = path.join(STATE_DIR, 'cursor-focus-free', sanitizeToken(token) + '.json');
  let journal = null;
  try { journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')); } catch (_) {}
  const submitIntentMs = Date.parse(journal?.submit_intent_at || '');
  for (const p of files) {
    let md = '';
    try { md = fs.readFileSync(p, 'utf8'); } catch (_) { continue; }
    if (!md.includes(token)) continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(p).mtimeMs; } catch (_) {}
    const match = {
      path: p,
      sha256: sha256File(p),
      conversation_id: metadataField(md, 'Conversation ID'),
      generation_id: metadataField(md, 'Generation ID'),
      project: metadataField(md, 'Project'),
      workspace: metadataField(md, 'Workspace'),
      final_response_time: metadataField(md, 'Final Response'),
      mtime_ms: mtimeMs
    };
    if (!handoffBindsTaskPrompt(match, token, envelope, submitIntentMs)) continue;
    matches.push(match);
  }
  return matches;
}

function resolveResponseAndTranscript(match, token) {
  const convDir = conversationDirectoryForHandoff(match.path);
  const responsesPath = path.join(convDir, 'responses.jsonl');
  const responses = parseJsonl(responsesPath);
  let response = null;
  if (match.generation_id) {
    response = responses.find(r => r && r.generation_id === match.generation_id) || null;
  }
  if (!response) {
    response = responses.find(r => r && typeof r.text === 'string' && r.text.includes(token)) || null;
  }

  const transcriptPath = response && response.transcript_path ? response.transcript_path : null;
  const transcriptExists = !!(transcriptPath && fs.existsSync(transcriptPath));
  const subagents = [];
  if (transcriptExists) {
    const subDir = path.join(path.dirname(transcriptPath), 'subagents');
    try {
      for (const ent of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.jsonl')) continue;
        const p = path.join(subDir, ent.name);
        subagents.push({ path: p, sha256: sha256File(p), bytes: fs.statSync(p).size });
      }
    } catch (_) {}
  }

  const transcriptTools = transcriptToolUses(transcriptPath);
  const toolsPath = path.join(convDir, 'tools.jsonl');
  const allTools = parseJsonl(toolsPath);
  const generationTools = allTools.filter(r =>
    r && (!match.generation_id || r.generation_id === match.generation_id)
  );
  const toolNames = [...new Set(generationTools.map(r => r.tool_name).filter(Boolean))];
  const toolRecords = generationTools.map(r => ({
    timestamp: r.timestamp || null,
    tool_use_id: r.tool_use_id || null,
    tool_name: r.tool_name || null,
    hook_event_name: r.hook_event_name || null,
    tool_input: r.tool_input || null,
    input_command: r.input_command || null
  }));

  const responseText = response && typeof response.text === 'string' ? response.text : null;
  const responseTextSha = responseText === null ? null :
    crypto.createHash('sha256').update(responseText, 'utf8').digest('hex').toUpperCase();

  return {
    conv_dir: convDir,
    responses_path: fs.existsSync(responsesPath) ? responsesPath : null,
    response: response ? {
      timestamp: response.timestamp || null,
      conversation_id: response.conversation_id || null,
      generation_id: response.generation_id || null,
      cursor_version: response.cursor_version || null,
      model: response.model || null,
      workspace_root: response.workspace_root || null,
      token_present: responseText !== null && responseText.includes(token),
      final_response_text: responseText,
      final_response_sha256: responseTextSha,
      transcript_response_proof: transcriptExists
        ? completedTranscriptResponseProof(parseJsonl(transcriptPath), response) : null,
      final_response_chars: responseText === null ? null : responseText.length
    } : null,
    tools: {
      path: fs.existsSync(toolsPath) ? toolsPath : null,
      sha256: fs.existsSync(toolsPath) ? sha256File(toolsPath) : null,
      count: generationTools.length,
      tool_names: toolNames,
      records: toolRecords,
      caveat: 'postToolUse-derived trace can omit blocked tools and may undercount successful/parallel tool calls'
    },
    transcript_tools: {
      count: transcriptTools.length,
      tool_names: [...new Set(transcriptTools.map(r => r.tool_name).filter(Boolean))],
      records: transcriptTools,
      source: 'raw parent transcript assistant tool_use blocks'
    },
    transcript: {
      path: transcriptPath,
      exists: transcriptExists,
      sha256: transcriptExists ? sha256File(transcriptPath) : null,
      bytes: transcriptExists ? fs.statSync(transcriptPath).size : null
    },
    subagents
  };
}

// Plan-mode completion is an artifact path, not necessarily response text.
// Require unique transcript, terminal success, actual CreatePlan call, its matching
// on-disk artifact after dispatch, and matching empty/text hook response.
function findCompletedPlanArtifact(token) {
  const envelope = (() => { try { return JSON.parse(fs.readFileSync(taskPath(token),'utf8')); } catch { return null; } })();
  const dispatchFile = dispatchPath(token);
  const dispatch = (() => { try { return JSON.parse(fs.readFileSync(dispatchFile,'utf8')); } catch { return null; } })();
  if (envelope?.mode !== 'Plan' || !dispatch ||
      dispatch.status !== 'SUBMITTED' || dispatch.task_token !== token ||
      dispatch.requested_mode !== 'Plan' || dispatch.verified_mode !== 'Plan') return null;
  const located = findTaskTranscript(token);
  // Later review chats can quote the token; require the original Plan producer.
  const proofs = located.matches.map(m => probePlanArtifact(token, m.path)).filter(Boolean);
  if (proofs.length !== 1) return null;
  // The artifact proof already binds the successful empty response,
  // generation handoff and exact on-disk Plan. Later nonempty sidebar
  // duplicate responses are not competing Plan artifacts.
  return { envelope, dispatch, dispatchFile, proof: proofs[0] };
}

function verifyAgyEventStreamBase(events, expectedJournal, {
  requireResponseSha = true,
  requireNoTruncation = true
} = {}) {
  const inits = events.filter((ev) => ev.type === 'init');
  const results = events.filter((ev) => ev.type === 'result');
  const hasMismatchConv = events.some((ev) => ev.conversation_id && ev.conversation_id !== expectedJournal.conversation_id);
  const hasAmbiguousSummary = events.some((ev) => {
    if (ev.type !== 'visible_diagnostic_summary' || ev.stream_anomaly?.stream_ambiguous !== true) return false;
    const reasons = ev.stream_anomaly.reason_codes;
    return requireNoTruncation || !Array.isArray(reasons) || reasons.length === 0 ||
      reasons.some((reason) => reason !== 'TRUNCATED_DISK_PROJECTION');
  });
  if (inits.length !== 1 || results.length !== 1) return { ok: false, hasAmbiguousSummary };
  if (inits[0].conversation_id !== expectedJournal.conversation_id) return { ok: false, hasAmbiguousSummary };
  if (inits[0].model !== expectedJournal.observed_model) return { ok: false, hasAmbiguousSummary };
  // Some CLI versions omit the repeated conversation ID on result. The unique
  // init and journal/event hashes bind it; an explicit conflicting ID still fails.
  if (results[0].conversation_id && results[0].conversation_id !== expectedJournal.conversation_id) return { ok: false, hasAmbiguousSummary };
  if (results[0].is_error !== false || !/^success$/i.test(results[0].status || '')) return { ok: false, hasAmbiguousSummary };
  if (requireResponseSha && results[0].response_sha256 !== expectedJournal.response_sha256) return { ok: false, hasAmbiguousSummary };
  if (requireNoTruncation && results[0].visible_response_truncated === true) return { ok: false, hasAmbiguousSummary };
  if (hasMismatchConv) return { ok: false, hasAmbiguousSummary };
  return { ok: true, hasAmbiguousSummary };
}

function verifyAgyEventStream(eventsFile, expectedJournal, {
  requireResponseSha = true,
  requireNoTruncation = true,
  allowRecoveredIntermediateToolError = false,
  taskToken = null,
  phase = null
} = {}) {
  const events = parseJsonl(eventsFile);
  const base = verifyAgyEventStreamBase(events, expectedJournal, { requireResponseSha, requireNoTruncation });
  if (!base.ok) return false;
  if (allowRecoveredIntermediateToolError) {
    const verdict = agyContract.classifyRecoveredIntermediateToolError(events, null, {
      expectedConversationId: expectedJournal.conversation_id,
      expectedModel: expectedJournal.observed_model,
      phase: phase || 'build',
      taskToken: taskToken || expectedJournal.task_token,
      eventsTruncated: expectedJournal.events_truncated === true,
      eventsDroppedCount: expectedJournal.events_dropped_count || 0
    });
    if (!verdict.eligible) return false;
    if (requireResponseSha && verdict.response_sha256 !== expectedJournal.response_sha256) return false;
    return true;
  }
  const hasStepError = events.some((ev) => ev.type === 'step_update' && ev.is_error === true);
  if (hasStepError || base.hasAmbiguousSummary) return false;
  return true;
}

function verifyAgyEditRecoveryEventStream(eventsFile, expectedJournal, {
  taskToken = null,
  phase = null
} = {}) {
  const events = parseJsonl(eventsFile);
  const base = verifyAgyEventStreamBase(events, expectedJournal, {
    requireResponseSha: true,
    requireNoTruncation: true
  });
  if (!base.ok) return false;
  const verdict = agyContract.classifyRecoveredIntermediateEditToolError(events, null, {
    expectedConversationId: expectedJournal.conversation_id,
    expectedModel: expectedJournal.observed_model,
    phase: phase || 'build',
    taskToken: taskToken || expectedJournal.task_token,
    eventsTruncated: expectedJournal.events_truncated === true,
    eventsDroppedCount: expectedJournal.events_dropped_count || 0
  });
  if (!verdict.eligible) return false;
  if (verdict.response_sha256 !== expectedJournal.response_sha256) return false;
  return true;
}

function collectInheritanceEvidence(token, task, executionEvidence = null) {
  if (!task?.run_artifact_inheritance) return null;
  const spec = task.run_artifact_inheritance;
  if (executionEvidence) {
    const contract = runInheritance.validateInheritanceContract(spec);
    const snapshot = runInheritance.verifyInheritanceSnapshot({ root: ROOT, spec, taskToken: token });
    if (!contract.ok || executionEvidence.task_token !== token ||
        executionEvidence.inheritance_contract_sha256 !== contract.contract_sha256 ||
        executionEvidence.inheritance_snapshot_sha256 !== snapshot.sha256 ||
        executionEvidence.source_task_token !== spec.source_task_token) {
      throw Object.assign(new Error('INHERITANCE_EXECUTION_BINDING_MISMATCH'), {
        code: 'INHERITANCE_EXECUTION_BINDING_MISMATCH'
      });
    }
  }
  const preCheck = runInheritance.verifyInheritanceOnDisk({
    root: ROOT,
    spec,
    workspace: task.workspace,
    currentTaskToken: token,
    checkWriter: false,
    // The verified execution may have updated partial files. Their baseline
    // hashes were checked before submission and bound to the execution record.
    verifyPartialBaseline: !executionEvidence,
    baselineFn: derivedScope.baseline,
    safeFileFn: derivedScope.safeFile,
    taskContractContext: {
      mutation: task.mutation,
      writeScope: task.write_scope,
      buildAllowedWriteFiles: task.phase_write_profiles?.build?.write_scope
    }
  });
  if (!preCheck.ok) {
    throw Object.assign(new Error(preCheck.code || 'INHERITANCE_SOURCE_VERIFICATION_FAILED'), {
      code: preCheck.code || 'INHERITANCE_SOURCE_VERIFICATION_FAILED'
    });
  }
  const postCheck = runInheritance.verifyInheritedPostRun({
    root: ROOT,
    spec,
    workspace: task.workspace,
    safeFileFn: derivedScope.safeFile
  });
  if (!postCheck.ok) {
    throw Object.assign(new Error('INHERITANCE_POST_RUN_CONSTRAINT_VIOLATED'), {
      code: 'INHERITANCE_POST_RUN_CONSTRAINT_VIOLATED'
    });
  }
  return {
    schema_version: 1,
    contract_sha256: preCheck.contract_sha256,
    source_task_token: spec.source_task_token,
    source_executor: spec.source_executor,
    source_outcome: spec.source_outcome,
    status: preCheck.status,
    degradation_reason: preCheck.degradation_reason || null,
    source_evidence_immutable: postCheck.source_evidence_immutable,
    completed_items_preserved: postCheck.completed_items_preserved,
    preexisting_user_dirty_preserved: postCheck.preexisting_user_dirty_preserved,
    remaining_items: spec.remaining_items,
    violations: postCheck.violations
  };
}

function collectAgyPlan(token) {
  sanitizeToken(token);
  if (agyBuildPhase(token)) return fail('AGY_BUILD_PHASE_ALREADY_STARTED', 'Plan Collection remains preserved');
  const taskFile = taskPath(token);
  const dispatchFile = dispatchPath(token);
  const journalFile = path.join(STATE_DIR, 'agy-cli', sanitizeToken(token) + '.plan.json');
  const task = readJsonMaybe(taskFile);
  const dispatch = readEffectiveAgyDispatch(ROOT, token, task);
  const journal = readEffectiveAgyPlan(ROOT, token, task);
  if (!task || task.executor !== 'agy-cli' || task.mode !== 'Plan' ||
      !dispatch || !['SUBMITTED', 'AGY_PUBLIC_RESULT_VERIFIED'].includes(dispatch.status) || dispatch.executor !== 'agy-cli' ||
      dispatch.envelope_sha256 !== sha256File(taskFile) ||
      !journal || journal.status !== 'COMPLETED' || journal.submission_state !== 'SUBMITTED' ||
      journal.task_token !== token || journal.task_id !== task.task_id ||
      journal.model_verified !== true || !journal.conversation_id || !journal.local_invocation_id ||
      // A bounded event projection may be truncated while the separately
      // written Plan is complete. Require its exact full-response hash.
      journal.events_truncated === true ||
      (journal.visible_response_truncated === true && journal.plan_sha256 !== journal.response_sha256) ||
      !journal.plan_file || !fs.existsSync(journal.plan_file) || sha256File(journal.plan_file) !== journal.plan_sha256 ||
      !journal.events_file || !fs.existsSync(journal.events_file) || sha256File(journal.events_file) !== journal.events_sha256 ||
      !verifyAgyEventStream(journal.events_file, journal, {
        requireResponseSha: true, requireNoTruncation: journal.visible_response_truncated !== true
      })) {
    return fail('AGY_PLAN_EVIDENCE_INVALID', 'AGY Plan evidence could not be verified', { task_token: token });
  }
  let inheritanceEvidence = null;
  try {
    inheritanceEvidence = collectInheritanceEvidence(token, task);
  } catch (error) {
    return fail(error.code || error.message || 'INHERITANCE_EVIDENCE_INVALID',
      'Inherited artifact constraints could not be verified', { task_token: token });
  }
  const match = {
    path: journal.plan_file,
    sha256: journal.plan_sha256,
    conversation_id: journal.conversation_id,
    generation_id: journal.provider_generation_id ?? null,
    local_invocation_id: journal.local_invocation_id,
    workspace: task.workspace,
    final_response_time: journal.completed_at
  };
  let result;
  try {
    result = withLedgerMutationLock(ROOT, { operation: 'COLLECT_AGY_PLAN_COMMIT', task_token: token }, () => {
      const membership = collectorMembershipLocked(token, task);
      const prior = readStateIfExists(token);
      const output = collectionPath(token);
      if (prior?.state === 'CONTROLLER_READY' && fs.existsSync(output)) {
        const existing = readJsonMaybe(output);
        return { kind: 'READY', collection: existing, collection_path: output, collection_sha256: sha256File(output), state: prior, idempotent: true };
      }
      if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
        return { kind: 'FAIL', code: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION' };
      }
      if (prior?.state !== 'RUNNING') writeStateUnlocked(token, 'RUNNING',
        { operation: 'collect-plan', executor: 'agy-cli' },
        { kind: prior?.state === 'NEEDS_CONTROLLER_DECISION' && dispatch.status === 'AGY_PUBLIC_RESULT_VERIFIED'
          ? 'CONTROLLER_RESUME' : 'NORMAL' });
      let derivedProposal = null;
      if (task.derived_build_scope) {
        try {
          const scope = require('../transport/derived-build-scope-store.js');
          derivedProposal = scope.parseProposal(fs.readFileSync(journal.plan_file, 'utf8'), task.derived_build_scope);
        } catch (error) { return { kind: 'FAIL', code: error.message }; }
      }
      const collection = {
        schema_version: 1,
        executor: 'agy-cli',
        task_token: token,
        collected_at: nowIso(),
        identity: {
          workspace: task.workspace,
          conversation_id: journal.conversation_id,
          generation_id: journal.provider_generation_id ?? null,
          provider_generation_id: journal.provider_generation_id ?? null,
          local_invocation_id: journal.local_invocation_id
        },
        response_evidence: {
          timestamp: journal.completed_at,
          conversation_id: journal.conversation_id,
          generation_id: journal.provider_generation_id ?? null,
          requested_model: journal.requested_model,
          observed_model: journal.observed_model,
          model: journal.observed_model,
          model_verified: journal.model_verified === true,
          final_response_sha256: journal.response_sha256,
          final_response_chars: journal.response_chars,
          artifact_identity_source: 'AGY_CLI_PLAN_ARTIFACT',
          token_in_plan_artifact: true
        },
        usage_evidence: {
          usage_observed: journal.usage_observed === true,
          usage: journal.usage_observed ? journal.usage : null
        },
        plan_artifact: {
          path: journal.plan_file,
          sha256: journal.plan_sha256,
          bytes: fs.statSync(journal.plan_file).size,
          token_verified: true,
          mode: 'Plan'
        },
        tools_evidence: {
          events_path: journal.events_file,
          events_sha256: journal.events_sha256,
          step_count: journal.step_count || 0,
          steps: journal.step_updates || []
        },
        dispatch: { path: dispatch.evidence_file || dispatchFile, ...dispatch },
        envelope: {
          path: taskFile, task_id: task.task_id, mode: task.mode, workspace: task.workspace,
          mutation: task.mutation, subagent_policy: task.subagent_policy, executor: 'agy-cli'
        },
        ...(derivedProposal ? { derived_scope_proposal_sha256: require('../transport/derived-build-scope-store.js').hash(JSON.stringify(derivedProposal)) } : {}),
        ...(inheritanceEvidence ? { inheritance_evidence: inheritanceEvidence } : {}),
        collection_policy: 'PLAN_ARTIFACT_IDENTIFIED_NOT_ACCEPTED',
        review_required: true
      };
      const committed = commitCollectionLocked(token, membership, match, collection);
      return { kind: 'READY', ...committed, idempotent: false, plan_artifact: collection.plan_artifact };
    });
  } catch (error) {
    return fail(error.code || error.message || 'AGY_PLAN_COLLECTION_FAILED', 'AGY Plan Collection refused', { task_token: token });
  }
  if (result.kind === 'FAIL') return fail(result.code || 'AGY_PLAN_COLLECTION_FAILED', 'AGY Plan Collection refused', { task_token: token });
  const event = ensureReadyEvent(token, result.collection_path, result.collection);
  return ok({
    code: result.idempotent ? 'ALREADY_READY' : 'CONTROLLER_READY',
    executor: 'agy-cli',
    task_token: token,
    collection: result.collection_path,
    collection_sha256: result.collection_sha256,
    state: result.state,
    event: event.path,
    event_status: event.skipped || 'ENSURED',
    plan_artifact: result.plan_artifact || result.collection.plan_artifact
  });
}

function collectPlan(token) {
  const env = readJsonMaybe(taskPath(token));
  if (env?.executor === 'agy-cli') return collectAgyPlan(token);
  const info = findCompletedPlanArtifact(token);
  if (!info) return fail('PLAN_EVIDENCE_MISSING', 'No uniquely bound successful Plan artifact', { task_token:token });
  return collectPlanArtifact(token, info.proof);
}

function collectPlanArtifact(token, proposedProof, revision=null) {
  sanitizeToken(token);
  if (derivedBuildPhase(token)) return fail('DERIVED_BUILD_PHASE_ALREADY_STARTED', 'Plan Collection remains preserved');
  const located = revision ? null : findTaskTranscript(token);
  const proofs = revision
    ? [require('../core/reviewed-plan-revision.js').probeReviewedRevision(token,revision)]
    : located.matches.map(m => probePlanArtifact(token, m.path)).filter(Boolean);
  const proof = proofs.length === 1 ? proofs[0] : null;
  if (!proof || (proposedProof && proof.plan_sha256 !== proposedProof.plan_sha256)) {
    return fail('PLAN_ARTIFACT_UNVERIFIED', 'Plan file could not be uniquely bound to this completed Cursor turn', { task_token: token });
  }
  const match = {
    path: proof.handoff_path, sha256: proof.handoff_sha256,
    conversation_id: proof.conversation_id, generation_id: proof.generation_id,
    project: proof.project, workspace: proof.workspace, final_response_time: proof.response_time
  };
  let result;
  try {
    result = withLedgerMutationLock(ROOT, {
      operation: 'COLLECT_PLAN_COMMIT', task_token: token
    }, () => {
      const taskFile = taskPath(token), dispatchFile = dispatchPath(token);
      const task = readJsonMaybe(taskFile);
      const dispatch = readJsonMaybe(dispatchFile);
      if (!task || task.task_token !== token || task.mode !== 'Plan' ||
          !dispatch || dispatch.task_token !== token || dispatch.status !== 'SUBMITTED' ||
          dispatch.verified_mode !== 'Plan' || dispatch.requested_mode !== 'Plan' ||
          dispatch.task_id !== task.task_id || dispatch.envelope_sha256 !== sha256File(taskFile)) {
        return { kind: 'FAIL', code: 'DISPATCH_EVIDENCE_MISMATCH' };
      }
      const membership = collectorMembershipLocked(token, task);
      const prior = readStateIfExists(token);
      const output = collectionPath(token);
      if (prior?.collection_commit?.status === 'PREPARED') {
        try {
          const recovered = recoverPreparedCollectionLocked(token, membership, match);
          return { kind: 'READY', ...recovered, idempotent: false };
        } catch (error) {
          return { kind: 'FAIL', code: error.code || error.message, reason: String(error.message || error) };
        }
      }
      let revisionBase = null;
      if (prior?.state === 'CONTROLLER_READY') {
        const existing = readJsonMaybe(output);
        if (!existing || existing.task_token !== token) return { kind: 'FAIL', code: 'READY_STATE_COLLECTION_INVALID_NO_OVERWRITE' };
        const sameRevision = !revision || (existing.identity?.generation_id === proof.generation_id &&
          existing.plan_artifact?.sha256 === proof.plan_sha256 &&
          existing.revision_evidence?.marker === proof.revision_review?.marker &&
          (!revision.unboundTypo || existing.revision_evidence?.revision_kind === 'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO') &&
          (!revision.unboundMissingTaskId || existing.revision_evidence?.revision_kind === 'UNBOUND_MISSING_TASK_ID'));
        if (sameRevision) return { kind: 'READY', collection: existing, collection_path: output,
          collection_sha256: sha256File(output), state: prior, idempotent: true };
        if (revision?.unboundTypo || revision?.unboundMissingTaskId) return { kind: 'FAIL', code: 'UNBOUND_REVISION_DUPLICATE_REFUSED' };
        try { revisionBase = reviewedRevisionBase(token, membership, prior, existing, proof); }
        catch (error) { return { kind: 'FAIL', code: error.message }; }
      }
      if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
        return { kind: 'LATE', batch_id: membership.batch_id, match, detail: {
          reason: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION', no_retry: true,
          manual_review_required: true, collection_not_accepted: true,
          batch_id: membership.batch_id, batch_status: membership.ledger.status,
          batch_resolution: membership.row.resolution || null,
          conversation_id: match.conversation_id, generation_id: match.generation_id,
          handoff_path: match.path, handoff_sha256: match.sha256, plan_artifact: proof.plan_path
        }};
      }
      if (!revisionBase && (prior?.state === 'CONTROLLER_READY' || fs.existsSync(output))) {
        return { kind: 'FAIL', code: 'COLLECTION_EXISTS_WITHOUT_VERIFIED_COMMIT' };
      }
      if (revision?.unboundTypo && revision?.unboundMissingTaskId) {
        return { kind: 'FAIL', code: 'UNBOUND_REVISION_ORIGIN_CONFLICT' };
      }
      const isUnboundTypoRevision = Boolean(revision?.unboundTypo && !revision?.unboundMissingTaskId &&
        proof.revision_review?.revision_kind === 'UNBOUND_SINGLE_CHAR_TASK_TOKEN_TYPO' &&
        proof.revision_review?.original_collection_absent === true &&
        proof.revision_review?.original_collection_sha256 === null &&
        proof.revision_review?.original_accepted === false);
      const isUnboundMissingTaskIdRevision = Boolean(revision?.unboundMissingTaskId && !revision?.unboundTypo &&
        proof.revision_review?.revision_kind === 'UNBOUND_MISSING_TASK_ID' &&
        proof.revision_review?.original_collection_absent === true &&
        proof.revision_review?.original_collection_sha256 === null &&
        proof.revision_review?.original_accepted === false &&
        proof.revision_review?.original_token_verified === true &&
        proof.revision_review?.original_task_id_verified === false &&
        /^[A-F0-9]{64}$/.test(proof.revision_review?.original_claim_sha256 || ''));
      if (revision?.unboundTypo && !isUnboundTypoRevision) {
        return { kind: 'FAIL', code: 'UNBOUND_TYPO_REVISION_PROVENANCE_INVALID' };
      }
      if (revision?.unboundMissingTaskId && !isUnboundMissingTaskIdRevision) {
        return { kind: 'FAIL', code: 'UNBOUND_MISSING_TASK_ID_REVISION_PROVENANCE_INVALID' };
      }
      const isUnboundRevision = isUnboundTypoRevision || isUnboundMissingTaskIdRevision;
      const eligibleStates = isUnboundRevision
        ? ['READY', 'DISPATCHED', 'RUNNING', 'NO_HANDOFF']
        : ['READY', 'DISPATCHED', 'RUNNING'];
      if (!revisionBase && !eligibleStates.includes(prior?.state)) {
        return { kind: 'FAIL', code: 'PLAN_STATE_NOT_ELIGIBLE', state: prior?.state || null };
      }
      const evidence = resolveResponseAndTranscript(match, token);
      if (!evidence.response || (!revision && !proof.native_write_verified && evidence.response.final_response_text !== '') ||
          (proof.native_write_verified && (!evidence.response.final_response_text ||
           crypto.createHash('sha256').update(evidence.response.final_response_text).digest('hex').toUpperCase() !== proof.response_sha256)) ||
          evidence.response.conversation_id !== proof.conversation_id ||
          evidence.response.generation_id !== proof.generation_id || !evidence.transcript.exists ||
          !transcriptHasExactPrompt(evidence.transcript.path, task.prompt)) {
        return { kind: 'FAIL', code: 'PLAN_RESPONSE_EVIDENCE_MISMATCH' };
      }
      if (task.subagent_policy === 'DENY_INTERNAL' && evidence.subagents.length) {
        if (revisionBase) return { kind: 'FAIL', code: 'POLICY_VIOLATION_INTERNAL_SUBAGENT' };
        if (prior.state !== 'RUNNING') writeStateUnlocked(token, 'RUNNING', { operation: 'collect-plan' });
        const state = writeStateUnlocked(token, 'POLICY_VIOLATION_INTERNAL_SUBAGENT', { count: evidence.subagents.length });
        return { kind: 'FAIL', code: 'POLICY_VIOLATION_INTERNAL_SUBAGENT', state };
      }
      const transitionContext = isUnboundRevision && prior?.state === 'NO_HANDOFF'
        ? { kind: 'LATE_HANDOFF_RECOVERY', evidence_verified: true }
        : {};
      if (!revisionBase && prior.state !== 'RUNNING') {
        writeStateUnlocked(token, 'RUNNING', {
          operation: isUnboundMissingTaskIdRevision
            ? 'collect-unbound-missing-task-id-revision'
            : isUnboundTypoRevision ? 'collect-unbound-typo-revision' : 'collect-plan'
        }, transitionContext);
      }
      let derivedProposal = null;
      if (task.derived_build_scope) {
        try {
          const scope = require('../transport/derived-build-scope-store.js');
          derivedProposal = scope.parseProposal(fs.readFileSync(proof.plan_path, 'utf8'), task.derived_build_scope);
        } catch (error) { return { kind: 'FAIL', code: error.message }; }
      }
      let inheritanceEvidence = null;
      if (task.run_artifact_inheritance) {
        try {
          inheritanceEvidence = collectInheritanceEvidence(token, task);
        } catch (error) {
          return { kind: 'FAIL', code: error.code || error.message || 'INHERITANCE_EVIDENCE_INVALID' };
        }
      }
      const collection = {
        schema_version: 1, task_token: token, collected_at: nowIso(),
        identity: { project: proof.project, workspace: proof.workspace,
          conversation_id: proof.conversation_id, generation_id: proof.generation_id },
        historical_handoff: { path: proof.handoff_path, sha256: proof.handoff_sha256,
          final_response_time: proof.response_time, same_conversation_intermediate_handoffs: [] },
        response_evidence: { ...evidence.response, artifact_identity_source: 'CURSOR_PLAN_FILE', token_in_plan_artifact: true },
        plan_artifact: { path: proof.plan_path, sha256: proof.plan_sha256, bytes: proof.plan_bytes,
          token_verified: true, final_response_empty: proof.final_response_empty === true && !revision, mode: 'Plan',
          ...(proof.native_write_verified ? { native_write_verified: true } : {}) },
        ...(revision ? { revision_evidence: { ...proof.revision_review,
          ...(revisionBase ? { previous_collection_sha256: revisionBase.sha256 } : {}) } } : {}),
        tools_evidence: evidence.tools, transcript: evidence.transcript,
        internal_subagents_detected: evidence.subagents.length, internal_subagents: evidence.subagents,
        dispatch: { path: dispatchFile, ...dispatch },
        envelope: { path: taskFile, task_id: task.task_id, mode: task.mode, workspace: task.workspace,
          mutation: task.mutation, subagent_policy: task.subagent_policy },
        ...(derivedProposal ? { derived_scope_proposal_sha256: require('../transport/derived-build-scope-store.js').hash(JSON.stringify(derivedProposal)) } : {}),
        ...(inheritanceEvidence ? { inheritance_evidence: inheritanceEvidence } : {}),
        collection_policy: 'PLAN_ARTIFACT_IDENTIFIED_NOT_ACCEPTED', review_required: true
      };
      try {
        const committed = revisionBase
          ? commitReviewedRevisionLocked(token, membership, match, collection, revisionBase)
          : commitCollectionLocked(token, membership, match, collection);
        return { kind: 'READY', ...committed, idempotent: false, plan_artifact: collection.plan_artifact };
      } catch (error) {
        return { kind: 'FAIL', code: error.code || error.message, reason: String(error.message || error) };
      }
    });
  } catch (error) {
    return fail(error.code || error.message || 'PLAN_COLLECTION_LOCK_FAILED',
      'Plan Collection refused', { task_token: token, reason: String(error.message || error) });
  }
  if (result.kind === 'LATE') {
    let event = null;
    try { event = emitEventOnce('TASK_NEEDS_CONTROLLER_DECISION', token, result.batch_id, result.detail, match.sha256); }
    catch (error) { return fail('LATE_HANDOFF_DECISION_EVENT_FAILED', 'Plan Handoff was not collected', { reason: String(error.message || error) }); }
    return fail('LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
      'Batch is closed or task resolved; Plan Collection was not created', {
        task_token: token, collection_not_accepted: true, detail: result.detail, event
      });
  }
  if (result.kind === 'FAIL') return fail(result.code || 'PLAN_COLLECTION_FAILED',
    'Plan Collection refused', { task_token: token, state: result.state || null, reason: result.reason || null });
  const event = ensureReadyEvent(token, result.collection_path, result.collection);
  return ok({
    code: result.idempotent ? 'ALREADY_READY' : 'CONTROLLER_READY',
    task_token: token, collection: result.collection_path, collection_sha256: result.collection_sha256,
    state: result.state, event: event.path, event_status: event.skipped || 'ENSURED',
    recovered_collection_commit: result.recovered === true,
    plan_artifact: result.plan_artifact || result.collection.plan_artifact
  });
}

function syntheticFault(stage) {
  if (process.env.CIG_SYNTHETIC_FAULT_INJECTION !== '1' ||
      process.env.CIG_SYNTHETIC_CRASH_AT !== stage) return;
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(ROOT));
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return;
  process.exit(86);
}
function writeExclusiveFlushed(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function collectorMembershipLocked(token, envelope) {
  const matches = findCanonicalMembership(ROOT, token);
  if (matches.length > 1) throw new Error('COLLECTOR_CANONICAL_BATCH_MEMBERSHIP_DUPLICATE');
  if (!matches.length) throw new Error('COLLECTOR_CANONICAL_BATCH_MEMBERSHIP_MISSING');
  const membership = matches[0];
  if (membership.batch_id !== envelope.batch_id || membership.row.task_id !== envelope.task_id) {
    throw new Error('COLLECTOR_BATCH_TASK_IDENTITY_MISMATCH');
  }
  return membership;
}
function collectionMarker(token, membership, transactionId, stagingFile, digest, match) {
  return {
    schema_version: 1,
    status: 'PREPARED',
    transaction_id: transactionId,
    task_token: token,
    task_id: membership.row.task_id,
    batch_id: membership.batch_id,
    collection_path: path.relative(ROOT, collectionPath(token)).split(path.sep).join('/'),
    staging_path: path.relative(ROOT, stagingFile).split(path.sep).join('/'),
    collection_sha256: digest,
    conversation_id: match.conversation_id,
    generation_id: match.generation_id,
    handoff_path: match.path,
    handoff_sha256: match.sha256,
    prepared_at: nowIso()
  };
}
function verifyPreparedMatch(marker, match) {
  if (!match || match.conversation_id !== marker.conversation_id ||
      match.generation_id !== marker.generation_id ||
      match.path !== marker.handoff_path || match.sha256 !== marker.handoff_sha256) {
    throw new Error('COLLECTION_RECOVERY_HANDOFF_IDENTITY_MISMATCH');
  }
  if (!fs.existsSync(match.path) || sha256File(match.path) !== marker.handoff_sha256) {
    throw new Error('COLLECTION_RECOVERY_HANDOFF_SHA_MISMATCH');
  }
}
function revisionHistoryPath(token, digest) {
  if (!/^[A-F0-9]{64}$/.test(digest || '')) throw new Error('REVISION_BASE_HASH_INVALID');
  return path.join(COLLECTIONS_DIR, 'history', sanitizeToken(token) + '.' + digest + '.json');
}
function reviewedRevisionBase(token, membership, state, existing, proof) {
  const output = collectionPath(token), digest = sha256File(output), marker = state.collection_commit;
  const review = readJsonMaybe(reviewPath(token));
  if (membership.ledger.status !== 'OPEN' || membership.row.resolution ||
      marker?.status !== 'COMMITTED' || marker.task_token !== token ||
      marker.task_id !== membership.row.task_id || marker.batch_id !== membership.batch_id ||
      marker.collection_sha256 !== digest || state.collection_sha256 !== digest ||
      existing.collection_commit_transaction_id !== marker.transaction_id ||
      review?.task_token !== token || review.task_id !== membership.row.task_id ||
      review.batch_id !== membership.batch_id || review.decision !== 'NEEDS_FOLLOWUP' ||
      review.collection_sha256 !== digest || path.resolve(review.collection_path || '') !== path.resolve(output) ||
      proof.revision_review?.original_collection_sha256 !== digest ||
      proof.revision_review?.original_plan_sha256 !== existing.plan_artifact?.sha256 ||
      proof.conversation_id !== existing.identity?.conversation_id ||
      proof.generation_id === existing.identity?.generation_id || proof.plan_sha256 === existing.plan_artifact?.sha256)
    throw new Error('REVIEWED_REVISION_BASE_MISMATCH');
  return { sha256: digest, path: revisionHistoryPath(token, digest), review_sha256: sha256File(reviewPath(token)) };
}
function commitReviewedRevisionLocked(token, membership, match, collection, base) {
  const output = collectionPath(token);
  fs.mkdirSync(path.dirname(base.path), { recursive: true });
  if (!fs.existsSync(base.path)) writeExclusiveFlushed(base.path, fs.readFileSync(output));
  if (sha256File(base.path) !== base.sha256 || sha256File(output) !== base.sha256)
    throw new Error('REVISION_BASE_ARCHIVE_MISMATCH');
  const transactionId = crypto.randomBytes(16).toString('hex');
  const staging = path.join(COLLECTIONS_DIR, '.' + sanitizeToken(token) + '.' + transactionId + '.pending');
  const committedCollection = { ...collection, collection_commit_transaction_id: transactionId };
  const serialized = JSON.stringify(committedCollection, null, 2) + '\n';
  const digest = crypto.createHash('sha256').update(serialized).digest('hex').toUpperCase();
  writeExclusiveFlushed(staging, serialized);
  const marker = { ...collectionMarker(token, membership, transactionId, staging, digest, match),
    revision_previous_collection_sha256: base.sha256, revision_previous_review_sha256: base.review_sha256 };
  writeStateUnlocked(token, 'CONTROLLER_READY', { operation: 'reviewed-plan-revision' }, {
    kind: 'REVIEWED_REVISION_PREPARE', collection_commit: marker
  });
  fs.renameSync(staging, output);
  if (sha256File(output) !== digest) throw new Error('COLLECTION_POST_RENAME_SHA_MISMATCH');
  const state = writeStateUnlocked(token, 'CONTROLLER_READY', {
    collection: output, collection_sha256: digest, transaction_id: transactionId
  }, { kind: 'COLLECTION_COMMIT_COMPLETE' });
  return { collection: committedCollection, collection_path: output, collection_sha256: digest, state, recovered: false };
}
function recoverPreparedCollectionLocked(token, membership, match) {
  const state = readStateIfExists(token);
  const marker = state?.collection_commit;
  const revision = !!marker?.revision_previous_collection_sha256;
  if ((state?.state !== 'HANDOFF_FOUND' && !(revision && state?.state === 'CONTROLLER_READY')) || marker?.status !== 'PREPARED' ||
      marker.task_token !== token || marker.batch_id !== membership.batch_id ||
      marker.task_id !== membership.row.task_id) {
    throw new Error('COLLECTION_PREPARED_MARKER_IDENTITY_MISMATCH');
  }
  verifyPreparedMatch(marker, match);
  const canonical = collectionPath(token);
  const expectedCanonical = path.resolve(ROOT, marker.collection_path || '');
  if (expectedCanonical !== path.resolve(canonical)) throw new Error('COLLECTION_PREPARED_PATH_MISMATCH');
  const staging = path.resolve(ROOT, marker.staging_path || '');
  const collectionsRoot = path.resolve(COLLECTIONS_DIR) + path.sep;
  if (!staging.toLowerCase().startsWith(collectionsRoot.toLowerCase())) {
    throw new Error('COLLECTION_PREPARED_STAGING_PATH_UNSAFE');
  }
  if (revision && !fs.existsSync(canonical)) throw new Error('REVISION_RECOVERY_CANONICAL_MISSING');
  if (revision) {
    const previous = marker.revision_previous_collection_sha256;
    if (sha256File(revisionHistoryPath(token, previous)) !== previous ||
        sha256File(reviewPath(token)) !== marker.revision_previous_review_sha256)
      throw new Error('REVISION_RECOVERY_BASE_MISMATCH');
  }
  if (fs.existsSync(canonical)) {
    const current = sha256File(canonical);
    if (revision && current === marker.revision_previous_collection_sha256) {
      if (!fs.existsSync(staging) || sha256File(staging) !== marker.collection_sha256)
        throw new Error('COLLECTION_RECOVERY_STAGING_MISSING_OR_SHA_MISMATCH');
      fs.renameSync(staging, canonical);
    } else if (current !== marker.collection_sha256) {
      throw new Error('COLLECTION_RECOVERY_CANONICAL_SHA_MISMATCH');
    }
  } else {
    if (!fs.existsSync(staging) || sha256File(staging) !== marker.collection_sha256) {
      throw new Error('COLLECTION_RECOVERY_STAGING_MISSING_OR_SHA_MISMATCH');
    }
    const staged = JSON.parse(fs.readFileSync(staging, 'utf8'));
    if (staged.task_token !== token ||
        staged.collection_commit_transaction_id !== marker.transaction_id ||
        staged.identity?.conversation_id !== marker.conversation_id ||
        staged.identity?.generation_id !== marker.generation_id) {
      throw new Error('COLLECTION_RECOVERY_STAGING_IDENTITY_MISMATCH');
    }
    fs.renameSync(staging, canonical);
    if (sha256File(canonical) !== marker.collection_sha256) {
      throw new Error('COLLECTION_RECOVERY_RENAME_SHA_MISMATCH');
    }
  }
  const collection = JSON.parse(fs.readFileSync(canonical, 'utf8'));
  if (collection.task_token !== token ||
      collection.collection_commit_transaction_id !== marker.transaction_id ||
      collection.identity?.conversation_id !== marker.conversation_id ||
      collection.identity?.generation_id !== marker.generation_id) {
    throw new Error('COLLECTION_RECOVERY_CANONICAL_IDENTITY_MISMATCH');
  }
  const committed = writeStateUnlocked(token, 'CONTROLLER_READY', {
    collection: canonical, collection_sha256: marker.collection_sha256,
    recovered_collection_commit: true, transaction_id: marker.transaction_id
  }, { kind: 'COLLECTION_RECOVERY_COMPLETE' });
  return { collection, collection_path: canonical, collection_sha256: marker.collection_sha256, state: committed, recovered: true };
}
function commitCollectionLocked(token, membership, match, collection) {
  const output = collectionPath(token);
  if (fs.existsSync(output)) throw new Error('COLLECTION_EXISTS_WITHOUT_VERIFIED_COMMIT');
  const transactionId = crypto.randomBytes(16).toString('hex');
  const staging = path.join(COLLECTIONS_DIR,
    '.' + sanitizeToken(token) + '.' + transactionId + '.pending');
  const collectionWithCommitId = { ...collection, collection_commit_transaction_id: transactionId };
  const serialized = JSON.stringify(collectionWithCommitId, null, 2) + '\n';
  const digest = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex').toUpperCase();
  const detail = {
    conversation_id: match.conversation_id, generation_id: match.generation_id,
    handoff: match.path, handoff_sha256: match.sha256, batch_id: membership.batch_id
  };
  writeStateUnlocked(token, 'HANDOFF_FOUND', detail);
  writeExclusiveFlushed(staging, serialized);
  syntheticFault('BEFORE_PREPARED');
  const marker = collectionMarker(token, membership, transactionId, staging, digest, match);
  writeStateUnlocked(token, 'HANDOFF_FOUND', detail, {
    kind: 'COLLECTION_PREPARE', collection_commit: marker
  });
  syntheticFault('AFTER_PREPARED');
  fs.renameSync(staging, output);
  if (sha256File(output) !== digest) throw new Error('COLLECTION_POST_RENAME_SHA_MISMATCH');
  syntheticFault('AFTER_RENAME');
  const committed = writeStateUnlocked(token, 'CONTROLLER_READY', {
    collection: output, collection_sha256: digest, transaction_id: transactionId
  }, { kind: 'COLLECTION_COMMIT_COMPLETE' });
  syntheticFault('AFTER_COMMITTED');
  return { collection: collectionWithCommitId, collection_path: output,
    collection_sha256: digest, state: committed, recovered: false };
}
function dispatchFailureRecoveryEvidence(token, match = null) {
  const intentFile = path.join(STATE_DIR, 'dispatch-auto', sanitizeToken(token) + '.json');
  const journalFile = path.join(STATE_DIR, 'cursor-focus-free', sanitizeToken(token) + '.json');
  const taskFile = taskPath(token);
  const intent = readJsonMaybe(intentFile);
  const journal = readJsonMaybe(journalFile);
  const envelope = readJsonMaybe(taskFile);
  const controllerState = readStateIfExists(token);
  const detail = controllerState?.detail || {};
  const failureText = typeof detail === 'string' ? detail :
    [detail.reason, detail.code, detail.failure_code, detail.note].filter(Boolean).join(' ');
  const explicitPreSubmitFailure = controllerState?.state === 'DISPATCH_FAILED' &&
    /(SPAWN_FAILED|PREFLIGHT|VALIDATION_FAILED|UI_LOCK|SUBMISSION_NOT_STARTED)/i.test(failureText);
  const envelopeSha = fs.existsSync(taskFile) ? sha256File(taskFile) : null;
  const promptSha = typeof envelope?.prompt === 'string'
    ? crypto.createHash('sha256').update(envelope.prompt, 'utf8').digest('hex').toUpperCase() : null;
  const intentTime = Date.parse(intent?.created_at || '');
  const submitTime = Date.parse(journal?.submit_intent_at || '');
  const verified = !explicitPreSubmitFailure &&
    envelope?.task_token === token && intent?.task_token === token &&
    intent.task_id === envelope.task_id && intent.status === 'SEND_INTENT_NO_AUTO_RETRY' &&
    intent.requested_mode === envelope.mode && intent.envelope_sha256 === envelopeSha &&
    journal?.task_token === token && journal.task_id === envelope.task_id &&
    ['SUBMITTING', 'AMBIGUOUS_NO_RETRY', 'CONFIRMED'].includes(journal.state) &&
    journal.requested_mode === envelope.mode && journal.verified_mode === envelope.mode &&
    !!promptSha && String(journal.prompt_hash || '').toUpperCase() === promptSha &&
    Number.isFinite(intentTime) && Number.isFinite(submitTime) && submitTime >= intentTime &&
    (!match || !journal.evidence?.conversation_id || journal.evidence.conversation_id === match.conversation_id);
  return { verified, intent, journal, envelope, explicit_pre_submit_failure: explicitPreSubmitFailure };
}
function recoverDispatchReceiptLocked(token, envelope, match, evidence, priorState) {
  const taskFile = taskPath(token);
  const intentFile = path.join(STATE_DIR, 'dispatch-auto', sanitizeToken(token) + '.json');
  const journalFile = path.join(STATE_DIR, 'cursor-focus-free', sanitizeToken(token) + '.json');
  const receiptFile = dispatchPath(token);
  const proof = dispatchFailureRecoveryEvidence(token, match);
  if (!proof.verified) throw new Error('DISPATCH_RECEIPT_RECOVERY_EVIDENCE_INVALID');
  const { intent, journal } = proof;
  const envelopeSha = sha256File(taskFile);
  const promptSha = crypto.createHash('sha256').update(envelope.prompt, 'utf8').digest('hex').toUpperCase();
  const responseTime = Date.parse(evidence.response?.timestamp || '');
  const intentTime = Date.parse(intent.created_at || '');
  const submitTime = Date.parse(journal.submit_intent_at || '');
  if (!match?.conversation_id || !match?.generation_id || !match?.path ||
      !fs.existsSync(match.path) || sha256File(match.path) !== match.sha256 ||
      !evidence.response?.token_present ||
      evidence.response.conversation_id !== match.conversation_id ||
      evidence.response.generation_id !== match.generation_id ||
      (match.final_response_time && match.final_response_time !== evidence.response.timestamp) ||
      !Number.isFinite(responseTime) || responseTime < Math.max(intentTime, submitTime) ||
      !evidence.transcript?.exists || !evidence.transcript.path ||
      !fs.existsSync(evidence.transcript.path) ||
      sha256File(evidence.transcript.path) !== evidence.transcript.sha256 ||
      !transcriptHasExactPrompt(evidence.transcript.path, envelope.prompt)) {
    throw new Error('DISPATCH_RECEIPT_RECOVERY_HANDOFF_OR_TRANSCRIPT_MISMATCH');
  }
  const transcriptRows = parseJsonl(evidence.transcript.path);
  const transcriptEnd = transcriptRows[transcriptRows.length - 1];
  if (!transcriptEnd || transcriptEnd.type !== 'turn_ended' || transcriptEnd.status !== 'success') {
    throw new Error('DISPATCH_RECEIPT_RECOVERY_TRANSCRIPT_NOT_SUCCESSFUL');
  }
  if (journal.evidence?.conversation_id && journal.evidence.conversation_id !== match.conversation_id) {
    throw new Error('DISPATCH_RECEIPT_RECOVERY_CONVERSATION_MISMATCH');
  }
  const existing = readJsonMaybe(receiptFile);
  if (existing) {
    if (existing.task_token !== token || existing.task_id !== envelope.task_id ||
        existing.status !== 'SUBMITTED' || existing.envelope_sha256 !== envelopeSha ||
        existing.requested_mode !== envelope.mode || existing.verified_mode !== envelope.mode ||
        (existing.conversation_id && existing.conversation_id !== match.conversation_id) ||
        (existing.recovered_after_timeout === true &&
          existing.recovery?.handoff_sha256 !== match.sha256)) {
      throw new Error('EXISTING_DISPATCH_RECEIPT_CONFLICT');
    }
    const event = ensureDispatchEvent(token);
    return { receipt: existing, path: receiptFile, sha256: sha256File(receiptFile), event, created: false };
  }
  const now = nowIso();
  const receipt = {
    schema_version: 1, task_token: token, task_id: envelope.task_id, status: 'SUBMITTED',
    workspace: envelope.workspace, chat: envelope.chat,
    requested_mode: envelope.mode, verified_mode: journal.verified_mode,
    mutation: envelope.mutation, allowed_write_scope: envelope.write_scope,
    envelope_sha256: envelopeSha, conversation_id: match.conversation_id,
    transport_journal: journalFile, dispatch_intent: intentFile,
    submission_proof: 'CURSOR_FINAL_RESPONSE_AND_HANDOFF_RECOVERED',
    conversation_binding_pending: false, final_handoff_pending: false, no_retry: true,
    model_profile: envelope.model_profile || null, recovered_after_timeout: true,
    recovery: {
      kind: 'LATE_FINAL_RESPONSE_RECOVERY', original_journal_state: journal.state,
      dispatch_intent_status: intent.status, dispatch_intent_created_at: intent.created_at,
      dispatch_intent_sha256: sha256File(intentFile), submit_intent_at: journal.submit_intent_at,
      completed_at: evidence.response.timestamp, conversation_id: match.conversation_id,
      generation_id: match.generation_id, handoff_path: match.path, handoff_sha256: match.sha256,
      transcript_path: evidence.transcript.path, transcript_sha256: evidence.transcript.sha256,
      transcript_final_status: 'success', user_prompt_exact_match: true,
      prompt_sha256: promptSha, terminal_token_format: match.terminal_token_format || 'CANONICAL',
      verified_mode_source: 'CURSOR_FOCUS_FREE_PRE_SUBMIT_JOURNAL'
    },
    recovered_at: now, updated_at: now
  };
  try {
    writeExclusiveFlushed(receiptFile, JSON.stringify(receipt, null, 2) + '\n');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const raced = readJsonMaybe(receiptFile);
    if (!raced || raced.task_token !== token || raced.task_id !== envelope.task_id ||
        raced.status !== 'SUBMITTED' || raced.envelope_sha256 !== envelopeSha ||
        raced.recovery?.handoff_sha256 !== match.sha256) {
      throw new Error('RECOVERED_RECEIPT_CREATE_RACE_CONFLICT');
    }
    const event = ensureDispatchEvent(token);
    return { receipt: raced, path: receiptFile, sha256: sha256File(receiptFile), event, created: false };
  }
  const event = ensureDispatchEvent(token);
  if (priorState?.state === 'READY') {
    writeStateUnlocked(token, 'DISPATCHED', {
      receipt: receiptFile, recovered_after_timeout: true, no_retry: true,
      conversation_id: match.conversation_id, generation_id: match.generation_id
    }, { kind: 'RECOVERED_RECEIPT_CONFIRMED', receipt_verified: true });
  }
  return { receipt, path: receiptFile, sha256: sha256File(receiptFile), event, created: true };
}

function collectLocked(token, matches) {
  const envelopeFile = taskPath(token);
  const envelope = readJsonMaybe(envelopeFile);
  if (!envelope || envelope.task_token !== token) {
    return { kind: 'FAIL', code: 'COLLECTOR_ENVELOPE_MISSING_OR_INVALID', message: 'registered task envelope is required' };
  }
  const membership = collectorMembershipLocked(token, envelope);
  let priorState = readStateIfExists(token);
  if (priorState && priorState.task_token !== token) {
    return { kind: 'FAIL', code: 'COLLECTOR_STATE_TOKEN_MISMATCH' };
  }
  const output = collectionPath(token);
  let derivedEvidence = null;
  if (envelope.derived_build_scope && derivedBuildPhase(token)) {
    try {
      derivedEvidence = require('../transport/derived-build-scope-store.js').buildPhaseEvidence(ROOT, token, envelope);
      const candidates = matches.filter(m => m.conversation_id === derivedEvidence.binding.conversation_id &&
        m.generation_id && m.generation_id !== derivedEvidence.binding.build_armed_from_generation);
      if (candidates.length !== 1) return { kind: 'FAIL', code: 'DERIVED_BUILD_HANDOFF_NOT_UNIQUE' };
      matches = candidates;
      if (priorState?.state === 'CONTROLLER_READY' && priorState.collection_commit?.collection_path &&
          path.resolve(ROOT, priorState.collection_commit.collection_path) === path.resolve(COLLECTIONS_DIR, token + '.json')) {
        const proof = resolveResponseAndTranscript(candidates[0], token);
        if (!proof.response?.token_present || proof.response.generation_id !== candidates[0].generation_id ||
            !proof.transcript.exists || !transcriptHasExactPrompt(proof.transcript.path, envelope.prompt)) {
          return { kind: 'FAIL', code: 'DERIVED_BUILD_HANDOFF_UNVERIFIED' };
        }
        priorState = writeStateUnlocked(token, 'RUNNING', {
          operation: 'collect-build', plan_collection_sha256: priorState.collection_commit.collection_sha256,
          frozen_scope_sha256: derivedEvidence.intent.frozen_build_scope_sha256
        }, { kind: 'DERIVED_BUILD_PHASE', verified_plan_collection_sha256: priorState.collection_commit.collection_sha256 });
      }
    } catch (error) { return { kind: 'FAIL', code: error.message }; }
  }
  if (priorState?.state === 'CONTROLLER_READY') {
    if (!fs.existsSync(output)) return { kind: 'FAIL', code: 'READY_STATE_COLLECTION_MISSING_NO_OVERWRITE' };
    const existing = readJsonMaybe(output);
    if (!existing || existing.task_token !== token) return { kind: 'FAIL', code: 'READY_STATE_COLLECTION_INVALID_NO_OVERWRITE' };
    const digest = sha256File(output);
    if (priorState.collection_commit?.status === 'COMMITTED' &&
        (priorState.collection_commit.collection_sha256 !== digest ||
         priorState.collection_sha256 !== digest)) {
      return { kind: 'FAIL', code: 'COLLECTION_COMMIT_MISMATCH' };
    }
    return { kind: 'READY', collection: existing, collection_path: output,
      collection_sha256: digest, state: priorState, idempotent: true,
      prior_controller_state: priorState.state };
  }
  if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
    const match = matches.length ? matches[0] : null;
    return { kind: 'LATE', batch_id: membership.batch_id, match,
      detail: {
        reason: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
        no_retry: true, manual_review_required: true, collection_not_accepted: true,
        batch_id: membership.batch_id, batch_status: membership.ledger.status,
        batch_resolution: membership.row.resolution || null,
        task_state: priorState?.state || null,
        handoff_path: match?.path || null, handoff_sha256: match?.sha256 || null,
        conversation_id: match?.conversation_id || null, generation_id: match?.generation_id || null
      }
    };
  }
  if (priorState?.collection_commit?.status === 'PREPARED') {
    if (matches.length !== 1) return { kind: 'FAIL', code: 'COLLECTION_RECOVERY_REQUIRES_UNIQUE_HANDOFF' };
    try {
      const recovered = recoverPreparedCollectionLocked(token, membership, matches[0]);
      return { kind: 'READY', ...recovered, idempotent: false,
        prior_controller_state: priorState?.state || null };
    } catch (error) {
      return { kind: 'FAIL', code: error.code || error.message, message: 'prepared collection recovery failed closed',
        reason: String(error.message || error) };
    }
  }
  if (priorState?.collection_commit?.status === 'COMMITTED') {
    return { kind: 'FAIL', code: 'COMMITTED_COLLECTION_STATE_INVALID' };
  }
  if (fs.existsSync(output)) return { kind: 'FAIL', code: 'COLLECTION_EXISTS_WITHOUT_VERIFIED_COMMIT' };
  if (!['READY', 'DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION',
    'TIMEOUT', 'NO_HANDOFF', 'DISPATCH_FAILED', 'HANDOFF_FOUND'].includes(priorState?.state)) {
    return { kind: 'FAIL', code: 'STATE_NOT_ELIGIBLE_FOR_COLLECTION', state: priorState?.state || null };
  }
  if (!matches.length) return { kind: 'FAIL', code: 'NO_HANDOFF', message: 'no exact task-bound handoff found' };
  let match = null;
  let intermediateHandoffs = [];
  if (matches.length === 1) {
    match = matches[0];
  } else {
    const conversationIds = [...new Set(matches.map(m => m.conversation_id).filter(Boolean))];
    const hasMissingConversation = matches.some(m => !m.conversation_id);
    if (conversationIds.length === 1 && !hasMissingConversation) {
      const ordered = matches.slice().sort((a, b) => {
        const at = Date.parse(a.final_response_time || '');
        const bt = Date.parse(b.final_response_time || '');
        if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
        return (b.mtime_ms || 0) - (a.mtime_ms || 0);
      });
      match = ordered[0];
      intermediateHandoffs = ordered.slice(1).map(m => ({
        path: m.path, sha256: m.sha256, conversation_id: m.conversation_id,
        generation_id: m.generation_id, final_response_time: m.final_response_time,
        mtime_ms: m.mtime_ms
      }));
    } else {
      if (['READY', 'DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION'].includes(priorState?.state)) {
        if (priorState.state !== 'RUNNING') {
          writeStateUnlocked(token, 'RUNNING', { operation: 'collect', reason: 'multiple conversation identities' },
            { kind: priorState.state === 'NEEDS_CONTROLLER_DECISION' ? 'CONTROLLER_RESUME' : 'NORMAL' });
        }
        const state = writeStateUnlocked(token, 'DUPLICATE_HANDOFF', {
          historical_matches: matches.length, conversation_ids: conversationIds,
          paths: matches.map(m => m.path)
        });
        return { kind: 'FAIL', code: 'DUPLICATE_HANDOFF', state,
          matches: matches.map(m => ({ path: m.path, conversation_id: m.conversation_id, generation_id: m.generation_id })) };
      }
      return { kind: 'FAIL', code: 'LATE_HANDOFF_IDENTITY_AMBIGUOUS_NO_RECOVERY' };
    }
  }
  const evidence = resolveResponseAndTranscript(match, token);
  if (!match.conversation_id || !match.generation_id || !evidence.response ||
      !evidence.response.token_present ||
      evidence.response.conversation_id !== match.conversation_id ||
      evidence.response.generation_id !== match.generation_id ||
      !evidence.transcript.exists ||
      !transcriptHasExactPrompt(evidence.transcript.path, envelope.prompt)) {
    if (['READY', 'DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION'].includes(priorState?.state)) {
      if (priorState.state !== 'RUNNING') {
        writeStateUnlocked(token, 'RUNNING', { operation: 'collect', reason: 'identity evidence validation' },
          { kind: priorState.state === 'NEEDS_CONTROLLER_DECISION' ? 'CONTROLLER_RESUME' : 'NORMAL' });
      }
      const state = writeStateUnlocked(token, 'TOKEN_MISMATCH', {
        reason: 'handoff, response, conversation, generation, or transcript identity mismatch'
      });
      return { kind: 'FAIL', code: 'TOKEN_MISMATCH', state };
    }
    return { kind: 'FAIL', code: 'LATE_HANDOFF_EVIDENCE_INVALID_NO_RECOVERY' };
  }
  const dispatchFile = dispatchPath(token);
  const dispatchIntentFile = path.join(STATE_DIR, 'dispatch-auto', sanitizeToken(token) + '.json');
  const journalFile = path.join(STATE_DIR, 'cursor-focus-free', sanitizeToken(token) + '.json');
  const hasIntent = fs.existsSync(dispatchIntentFile);
  const hasJournal = fs.existsSync(journalFile);
  if (hasJournal && !hasIntent) {
    return { kind: 'FAIL', code: 'SEND_INTENT_MISSING_AUTOMATIC_RECOVERY_REFUSED' };
  }
  let dispatch = readJsonMaybe(dispatchFile);
  if (hasIntent && !dispatch) {
    try {
      const recovered = recoverDispatchReceiptLocked(token, envelope, match, evidence, priorState);
      dispatch = recovered.receipt;
    } catch (error) {
      return { kind: 'FAIL', code: error.code || error.message || 'DISPATCH_RECEIPT_RECOVERY_FAILED',
        reason: String(error.message || error) };
    }
  }
  if (priorState?.state === 'DISPATCHED' && !dispatch) {
    return { kind: 'FAIL', code: 'DISPATCHED_RECEIPT_MISSING' };
  }
  if (dispatch) {
    const problems = [];
    if (dispatch.task_token !== token) problems.push('dispatch task_token mismatch');
    if (dispatch.task_id !== envelope.task_id) problems.push('dispatch task_id mismatch');
    if (dispatch.status !== 'SUBMITTED') problems.push('dispatch status is not SUBMITTED');
    if (dispatch.requested_mode !== envelope.mode) problems.push('requested_mode differs from envelope mode');
    if (dispatch.verified_mode !== envelope.mode) problems.push('verified_mode differs from envelope mode');
    if (dispatch.envelope_sha256 !== sha256File(envelopeFile)) problems.push('envelope SHA differs');
    if (problems.length) {
      if (['READY', 'DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION'].includes(priorState?.state)) {
        if (priorState.state !== 'RUNNING') {
          writeStateUnlocked(token, 'RUNNING', { operation: 'collect', reason: 'dispatch evidence validation' },
            { kind: priorState.state === 'NEEDS_CONTROLLER_DECISION' ? 'CONTROLLER_RESUME' : 'NORMAL' });
        }
        const state = writeStateUnlocked(token, 'DISPATCH_EVIDENCE_MISMATCH', { problems, dispatch: dispatchFile });
        return { kind: 'FAIL', code: 'DISPATCH_EVIDENCE_MISMATCH', state, problems };
      }
      return { kind: 'FAIL', code: 'LATE_HANDOFF_DISPATCH_EVIDENCE_INVALID_NO_RECOVERY', problems };
    }
  }
  if (envelope.subagent_policy === 'DENY_INTERNAL' && evidence.subagents.length > 0) {
    if (['READY', 'DISPATCHED', 'RUNNING', 'NEEDS_CONTROLLER_DECISION'].includes(priorState?.state)) {
      if (priorState.state !== 'RUNNING') {
        writeStateUnlocked(token, 'RUNNING', { operation: 'collect', reason: 'subagent policy validation' },
          { kind: priorState.state === 'NEEDS_CONTROLLER_DECISION' ? 'CONTROLLER_RESUME' : 'NORMAL' });
      }
      const state = writeStateUnlocked(token, 'POLICY_VIOLATION_INTERNAL_SUBAGENT', {
        count: evidence.subagents.length, paths: evidence.subagents.map(x => x.path)
      });
      return { kind: 'FAIL', code: 'POLICY_VIOLATION_INTERNAL_SUBAGENT', state };
    }
    return { kind: 'FAIL', code: 'LATE_HANDOFF_POLICY_VIOLATION_NO_RECOVERY' };
  }
  const recovery = ['TIMEOUT', 'NO_HANDOFF', 'DISPATCH_FAILED'].includes(priorState?.state);
  let transitionContext = { kind: 'NORMAL' };
  if (priorState?.state === 'NEEDS_CONTROLLER_DECISION') transitionContext = { kind: 'CONTROLLER_RESUME' };
  if (recovery) {
    const dispatchProof = priorState.state === 'DISPATCH_FAILED'
      ? dispatchFailureRecoveryEvidence(token, match) : { verified: true };
    if (!dispatchProof.verified) return { kind: 'FAIL', code: 'DISPATCH_FAILED_NOT_PROVEN_AMBIGUOUS_SUBMISSION' };
    transitionContext = {
      kind: 'LATE_HANDOFF_RECOVERY', evidence_verified: true,
      dispatch_evidence_verified: priorState.state !== 'DISPATCH_FAILED' || dispatchProof.verified
    };
  }
  if (priorState.state !== 'RUNNING' && priorState.state !== 'HANDOFF_FOUND') {
    writeStateUnlocked(token, 'RUNNING', {
      operation: 'collect', late_handoff_recovery: recovery,
      prior_state: priorState.state
    }, transitionContext);
  }
  const handoffFile = match.path;
  if (!fs.existsSync(handoffFile) || sha256File(handoffFile) !== match.sha256) {
    return { kind: 'FAIL', code: 'HANDOFF_CHANGED_DURING_COLLECTION' };
  }
  let derivedScopeVerdict = null;
  if (derivedEvidence) {
    try {
      const scope = require('../transport/derived-build-scope-store.js');
      derivedScopeVerdict = scope.inspectBuildDiff(envelope.workspace,
        { ...scope.readBase(ROOT, token, derivedEvidence.binding),
          ...(derivedEvidence.record.execution_base_head ? {head:derivedEvidence.record.execution_base_head} : {}) },
        derivedEvidence.record.proposal.files);
    } catch (error) {
      derivedScopeVerdict = { status: 'UNKNOWN', code: String(error.message || 'SCOPE_INSPECTION_FAILED').slice(0, 80) };
    }
  }
  let inheritanceEvidence = null;
  if (envelope.run_artifact_inheritance) {
    try {
      inheritanceEvidence = collectInheritanceEvidence(token, envelope);
    } catch (error) {
      return { kind: 'FAIL', code: error.code || error.message || 'INHERITANCE_EVIDENCE_INVALID' };
    }
  }
  const collection = {
    schema_version: 1, task_token: token, collected_at: nowIso(),
    identity: {
      project: match.project, workspace: match.workspace,
      conversation_id: match.conversation_id, generation_id: match.generation_id
    },
    historical_handoff: {
      path: match.path, sha256: match.sha256, final_response_time: match.final_response_time,
      same_conversation_intermediate_handoffs: intermediateHandoffs
    },
    response_evidence: evidence.response, tools_evidence: evidence.tools,
    transcript: evidence.transcript,
    internal_subagents_detected: evidence.subagents.length,
    internal_subagents: evidence.subagents,
    dispatch: dispatch ? Object.assign({ path: dispatchFile }, dispatch) : null,
    ...(derivedScopeVerdict ? { derived_scope_verdict: derivedScopeVerdict,
      frozen_build_scope_sha256: derivedEvidence.intent.frozen_build_scope_sha256 } : {}),
    ...(inheritanceEvidence ? { inheritance_evidence: inheritanceEvidence } : {}),
    envelope: {
      path: envelopeFile, task_id: envelope.task_id, mode: envelope.mode,
      workspace: envelope.workspace, mutation: envelope.mutation,
      subagent_policy: envelope.subagent_policy
    }
  };
  try {
    const committed = commitCollectionLocked(token, membership, match, collection);
    return { kind: 'READY', ...committed, idempotent: false,
      prior_controller_state: priorState?.state || null };
  } catch (error) {
    return { kind: 'FAIL', code: error.code || error.message, message: 'collection commit failed closed',
      reason: String(error.message || error) };
  }
}
function writeLateCompletionReport(token, report) {
  const target = path.join(STATE_DIR, 'late-completions', sanitizeToken(token) + '.json');
  const prior = readJsonMaybe(target);
  if (prior) {
    if (prior.task_token === token &&
        prior.evidence?.handoff_sha256 === report.evidence?.handoff_sha256 &&
        prior.status === report.status) return target;
    throw new Error('LATE_COMPLETION_REPORT_CONFLICT');
  }
  try {
    writeExclusiveFlushed(target, JSON.stringify(report, null, 2) + '\n');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const raced = readJsonMaybe(target);
    if (!raced || raced.task_token !== token ||
        raced.evidence?.handoff_sha256 !== report.evidence?.handoff_sha256 ||
        raced.status !== report.status) throw new Error('LATE_COMPLETION_REPORT_CREATE_RACE_CONFLICT');
  }
  return target;
}
function assessObservedContinuation(root=ROOT,options={}){
 return typeof options.assessContinuationRequired==='function'
  ? options.assessContinuationRequired(root,options)
  : null;
}
function explicitBuildFilesAtBaseHead(workspace, base, paths) {
  const head = base?.head;
  const dirtySet = new Set((base?.dirty || []).map((d) => d?.path).filter(Boolean));
  return (paths || []).map((p) => {
    if (dirtySet.has(p)) return { path: p, intent: 'MODIFY' };
    if (typeof head === 'string' && /^[0-9a-f]{40}$/i.test(head)) {
      const r = cp.spawnSync('git', ['-C', workspace, 'cat-file', '-e', `${head}:${p}`], {
        stdio: 'ignore', windowsHide: true, timeout: 10000
      });
      return { path: p, intent: r.status === 0 ? 'MODIFY' : 'ADD' };
    }
    return { path: p, intent: fs.existsSync(path.join(workspace, p)) ? 'MODIFY' : 'ADD' };
  });
}

function verifyRecoveredAgyBuildCommon(token, task, invFile, inv, {
  recoveryFile,
  recoveryKind = null,
  shapeCheckFn,
  streamCheckFn,
  requireEditEvidence = false
}) {
  if (!fs.existsSync(recoveryFile)) return null;
  let stat;
  try { stat = fs.lstatSync(recoveryFile); } catch { return null; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) return { ok: false };
  const recovery = readJsonMaybe(recoveryFile);
  const bindingFile = path.join(STATE_DIR, 'cursor-wake-bindings', sanitizeToken(token) + '.json');
  let binding;
  try { binding = readTaskBinding(ROOT, token); } catch { return { ok: false }; }
  if (!shapeCheckFn(recovery, inv, binding, task)) return { ok: false };

  let expectedModel = null;
  try {
    expectedModel = agyContract.resolveAgyProfile(task.phase_model_profiles?.build || task.model_profile).model;
  } catch { return { ok: false }; }
  if (inv.model_verified !== true || inv.requested_model !== expectedModel || inv.observed_model !== expectedModel ||
      recovery.requested_model !== expectedModel || recovery.observed_model !== expectedModel) {
    return { ok: false };
  }
  if (!sameWorkspacePath(binding.expected_workspace, task.workspace) ||
      !sameWorkspacePath(inv.workspace, task.workspace) ||
      !sameWorkspacePath(recovery.workspace, task.workspace)) {
    return { ok: false };
  }
  if (recovery.invocation_sha256 !== sha256File(invFile) ||
      recovery.binding_file_sha256 !== sha256File(bindingFile)) {
    return { ok: false };
  }
  if (requireEditEvidence) {
    const planReviewFile = path.join(REVIEWS_DIR, sanitizeToken(token) + '.json');
    if (!binding.build_plan_file || !fs.existsSync(binding.build_plan_file) ||
        sha256File(binding.build_plan_file) !== recovery.plan_sha256 ||
        !fs.existsSync(planReviewFile) ||
        sha256File(planReviewFile) !== recovery.plan_review_sha256) {
      return { ok: false };
    }
  }
  if (!inv.events_file || !fs.existsSync(inv.events_file)) return { ok: false };
  if (requireEditEvidence) {
    try {
      const est = fs.lstatSync(inv.events_file);
      if (!est.isFile() || est.isSymbolicLink() || est.size <= 0 || est.size > 8 * 1024 * 1024) {
        return { ok: false };
      }
    } catch { return { ok: false }; }
  }
  if (sha256File(inv.events_file) !== inv.events_sha256 ||
      inv.events_truncated === true || (inv.events_dropped_count || 0) !== 0 ||
      inv.visible_response_truncated === true) {
    return { ok: false };
  }
  if (binding.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY') {
    const archiveFile = forceArchivePath(ROOT, token);
    const archive = readJsonMaybe(archiveFile);
    if (!archive || archive.kind !== 'OPERATOR_FORCE_ARCHIVE_UNKNOWN_NO_RETRY' ||
        archive.task_token !== token || archive.task_id !== task.task_id ||
        archive.delivery_outcome !== 'UNKNOWN' || archive.no_retry !== true ||
        archive.archived_at !== binding.operator_archived_at ||
        recovery.previously_archived_unknown !== true ||
        recovery.operator_archive_sha256 !== binding.operator_archive_sha256) {
      return { ok: false };
    }
  }
  if (!streamCheckFn(inv.events_file, { ...inv, response_sha256: recovery.response_sha256 }, {
    taskToken: token,
    phase: 'build'
  })) {
    return { ok: false };
  }
  if (inv.scope_diff_verdict?.status !== 'WITHIN_FROZEN_SCOPE' ||
      (inv.scope_diff_verdict.violations || []).length > 0 ||
      (inv.scope_diff_verdict.intent_violations || []).length > 0 ||
      !Array.isArray(inv.scope_diff_verdict.changed_paths) ||
      inv.scope_diff_verdict.changed_paths.length === 0) {
    return { ok: false };
  }
  const bindingForScope = binding.state === 'OPERATOR_ARCHIVED_UNKNOWN_NO_RETRY'
    ? { ...binding, state: 'ARMED' }
    : binding;
  let approvedFiles = [];
  let base = null;
  try {
    if (task.derived_build_scope) {
      const frozen = derivedScope.verifyFrozen(ROOT, token, bindingForScope, task.derived_build_scope, {
        conversation: binding.conversation_id,
        generation: binding.plan_provider_generation_id ?? null,
        planFile: binding.build_plan_file,
        planSha: binding.build_plan_sha256
      });
      if (sha256File(derivedScope.frozenPath(ROOT, token)) !== binding.frozen_build_scope_sha256) {
        return { ok: false };
      }
      approvedFiles = frozen.proposal.files;
      base = derivedScope.readBase(ROOT, token, bindingForScope);
      if (frozen.execution_base_head) base = { ...base, head: frozen.execution_base_head };
    } else if (Array.isArray(inv.approved_write_scope) && inv.approved_write_scope.length > 0) {
      const scopeSha = crypto.createHash('sha256')
        .update(JSON.stringify(inv.approved_write_scope))
        .digest('hex').toUpperCase();
      if (scopeSha !== inv.approved_write_scope_sha256 ||
          scopeSha !== binding.approved_write_scope_sha256) {
        return { ok: false };
      }
      base = binding.derived_scope_base ? derivedScope.readBase(ROOT, token, bindingForScope) : null;
      approvedFiles = explicitBuildFilesAtBaseHead(task.workspace, base, inv.approved_write_scope);
    } else {
      return { ok: false };
    }
    if (!base || (inv.base_head && base.head !== inv.base_head)) return { ok: false };
    if (requireEditEvidence) {
      const approvedPathSet = new Set(approvedFiles.map((f) => f.path));
      for (const err of recovery.recovered_tool_errors || []) {
        if (err.target_path_rel !== null && !approvedPathSet.has(err.target_path_rel)) {
          return { ok: false };
        }
      }
    }
    const lockedPaths = task.run_artifact_inheritance
      ? [
          ...(task.run_artifact_inheritance.completed_artifacts || []).map((a) => a.path),
          ...(task.run_artifact_inheritance.preexisting_user_dirty || []).map((d) => d.path)
        ]
      : undefined;
    const liveDiff = derivedScope.inspectBuildDiff(
      task.workspace, base, approvedFiles, lockedPaths ? { lockedPaths } : {}
    );
    if (liveDiff.status !== 'WITHIN_FROZEN_SCOPE' ||
        (liveDiff.violations || []).length > 0 ||
        (liveDiff.intent_violations || []).length > 0 ||
        !Array.isArray(liveDiff.changed_paths) ||
        liveDiff.changed_paths.length === 0) {
      return { ok: false };
    }
    const sortedLive = JSON.stringify([...liveDiff.changed_paths].sort());
    const sortedInv = JSON.stringify([...inv.scope_diff_verdict.changed_paths].sort());
    const sortedRec = JSON.stringify([...(recovery.scope_diff_verdict?.changed_paths || [])].sort());
    if (sortedLive !== sortedInv || sortedLive !== sortedRec) return { ok: false };
    const artifactPaths = new Set(liveDiff.changed_paths);
    const fileByPath = new Map(approvedFiles.map((f) => [f.path, f]));
    for (const rel of artifactPaths) {
      derivedScope.safeFile(task.workspace, rel);
      if (requireEditEvidence) {
        const full = path.resolve(task.workspace, rel);
        if (!sameWorkspacePath(full, task.workspace) &&
            !full.toLowerCase().startsWith(path.resolve(task.workspace).toLowerCase() + path.sep)) {
          return { ok: false };
        }
        if (fileByPath.get(rel)?.intent === 'DELETE') {
          if (fs.existsSync(full)) return { ok: false };
        } else {
          const ast = fs.lstatSync(full);
          if (!ast.isFile() || ast.isSymbolicLink()) return { ok: false };
        }
      }
    }
    const rawFingerprints = derivedScope.dirtySnapshot(task.workspace).filter((item) => artifactPaths.has(item.path));
    if (requireEditEvidence) {
      const fingerprints = agyContract.canonicalizeArtifactFingerprints(rawFingerprints);
      const liveSha = agyContract.artifactFingerprintsSha256(fingerprints);
      if (!fingerprints || fingerprints.length !== artifactPaths.size ||
          !liveSha || liveSha !== recovery.approved_artifact_fingerprints_sha256 ||
          JSON.stringify(fingerprints) !== JSON.stringify(recovery.artifact_fingerprints)) {
        return { ok: false };
      }
      if (task.run_artifact_inheritance) {
        const inh = runInheritance.verifyInheritedPostRun({
          root: ROOT, spec: task.run_artifact_inheritance, workspace: task.workspace, safeFileFn: derivedScope.safeFile
        });
        if (!inh || inh.ok !== true) return { ok: false };
      }
    } else if (rawFingerprints.length !== artifactPaths.size ||
        rawFingerprints.some((item) => !/^[A-F0-9]{64}$|^ABSENT$/.test(item.sha256)) ||
        JSON.stringify(rawFingerprints) !== JSON.stringify(recovery.artifact_fingerprints)) {
      return { ok: false };
    }
  } catch {
    return { ok: false };
  }
  const resultEvent = parseJsonl(inv.events_file).find((ev) => ev && ev.type === 'result');
  if (!resultEvent || typeof resultEvent.visible_response_sanitized !== 'string') return { ok: false };
  return {
    ok: true,
    recoveryKind,
    recoveryFile,
    recoverySha256: sha256File(recoveryFile),
    recovery,
    visibleResponse: resultEvent.visible_response_sanitized,
    completedAt: inv.failed_at || resultEvent.timestamp || recovery.recorded_at
  };
}

function verifyRecoveredAgyBuildEvidence(token, task, invFile, inv) {
  return verifyRecoveredAgyBuildCommon(token, task, invFile, inv, {
    recoveryFile: path.join(STATE_DIR, 'agy-build-recoveries', sanitizeToken(token) + '.json'),
    recoveryKind: null,
    shapeCheckFn: agyContract.verifyRecoveredAgyBuildSidecarShape,
    streamCheckFn: (eventsFile, expectedJournal, opts) => verifyAgyEventStream(eventsFile, expectedJournal, {
      requireResponseSha: true,
      requireNoTruncation: true,
      allowRecoveredIntermediateToolError: true,
      ...opts
    }),
    requireEditEvidence: false
  });
}

function verifyRecoveredAgyBuildEditEvidence(token, task, invFile, inv) {
  return verifyRecoveredAgyBuildCommon(token, task, invFile, inv, {
    recoveryFile: path.join(STATE_DIR, 'agy-build-edit-recoveries', sanitizeToken(token) + '.json'),
    recoveryKind: agyContract.EDIT_RECOVERY_KIND,
    shapeCheckFn: agyContract.verifyRecoveredAgyBuildEditSidecarShape,
    streamCheckFn: (eventsFile, expectedJournal, opts) =>
      verifyAgyEditRecoveryEventStream(eventsFile, expectedJournal, opts),
    requireEditEvidence: true
  });
}

function collectAgyBuild(token) {
  sanitizeToken(token);
  const taskFile = taskPath(token);
  const dispatchFile = dispatchPath(token);
  const invFile = path.join(STATE_DIR, 'agy-build-invocations', sanitizeToken(token) + '.json');
  const task = readJsonMaybe(taskFile);
  const dispatch = readJsonMaybe(dispatchFile);
  const inv = readJsonMaybe(invFile);
  const uncertainAgyBuild = Boolean(task && task.executor === 'agy-cli' && inv && inv.status === 'BUILD_EXEC_UNCERTAIN_NO_RETRY');
  const readOnlyRecovered = uncertainAgyBuild ? verifyRecoveredAgyBuildEvidence(token, task, invFile, inv) : null;
  const editRecovered = uncertainAgyBuild ? verifyRecoveredAgyBuildEditEvidence(token, task, invFile, inv) : null;
  if (readOnlyRecovered && editRecovered) {
    return fail('AGY_BUILD_RECOVERY_SIDECAR_CONFLICT', 'Conflicting AGY Build recovery sidecars detected', { task_token: token });
  }
  const recovered = readOnlyRecovered || editRecovered;
  if (recovered && !recovered.ok) {
    return fail('AGY_BUILD_RECOVERY_EVIDENCE_INVALID', 'AGY Build recovery evidence could not be verified', { task_token: token });
  }
  const completedValid = Boolean(
    task && task.executor === 'agy-cli' && inv && inv.status === 'BUILD_EXEC_COMPLETED' &&
    inv.no_retry === true && inv.task_token === token && inv.task_id === task.task_id &&
    inv.observed_conversation_id !== undefined && inv.observed_conversation_id === inv.conversation_id &&
    inv.model_verified === true && inv.events_truncated !== true && inv.visible_response_truncated !== true &&
    inv.local_invocation_id && inv.events_file && fs.existsSync(inv.events_file) &&
    sha256File(inv.events_file) === inv.events_sha256 &&
    verifyAgyEventStream(inv.events_file, inv, { requireResponseSha: true, requireNoTruncation: true })
  );
  if (!completedValid && !recovered?.ok) {
    return fail('AGY_BUILD_EVIDENCE_INVALID', 'AGY Build evidence could not be verified', { task_token: token });
  }
  let inheritanceEvidence = null;
  try {
    inheritanceEvidence = collectInheritanceEvidence(token, task, inv);
  } catch (error) {
    return fail(error.code || error.message || 'INHERITANCE_EVIDENCE_INVALID',
      'Inherited artifact constraints could not be verified', { task_token: token });
  }
  const match = {
    path: inv.events_file,
    sha256: inv.events_sha256,
    conversation_id: inv.conversation_id,
    generation_id: inv.provider_generation_id ?? null,
    local_invocation_id: inv.local_invocation_id,
    workspace: task.workspace,
    final_response_time: recovered ? recovered.completedAt : inv.completed_at
  };
  let result;
  try {
    result = withLedgerMutationLock(ROOT, { operation: 'COLLECT_AGY_BUILD_COMMIT', task_token: token }, () => {
      const membership = collectorMembershipLocked(token, task);
      let prior = readStateIfExists(token);
      const output = collectionPath(token);
      if (prior?.state === 'CONTROLLER_READY' && fs.existsSync(output)) {
        const existing = readJsonMaybe(output);
        return { kind: 'READY', collection: existing, collection_path: output, collection_sha256: sha256File(output), state: prior, idempotent: true };
      }
      if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
        return { kind: 'FAIL', code: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION' };
      }
      if (prior?.state === 'CONTROLLER_READY' && prior.collection_commit?.collection_path &&
          path.resolve(ROOT, prior.collection_commit.collection_path) === path.resolve(COLLECTIONS_DIR, token + '.json')) {
        prior = writeStateUnlocked(token, 'RUNNING', {
          operation: 'collect-build',
          executor: 'agy-cli',
          plan_collection_sha256: prior.collection_commit.collection_sha256,
          build_local_invocation_id: inv.local_invocation_id
        }, { kind: 'AGY_BUILD_PHASE', verified_plan_collection_sha256: prior.collection_commit.collection_sha256 });
      } else if (prior?.state !== 'RUNNING') {
        prior = writeStateUnlocked(token, 'RUNNING', { operation: 'collect-build', executor: 'agy-cli' },
          prior?.state === 'NEEDS_CONTROLLER_DECISION' ? { kind: 'CONTROLLER_RESUME' } : {});
      }
      const verdict = inv.scope_diff_verdict || { status: 'SCOPE_UNVERIFIED' };
      const collection = {
        schema_version: 1,
        executor: 'agy-cli',
        phase: 'BuildComplete',
        task_token: token,
        collected_at: nowIso(),
        identity: {
          workspace: task.workspace,
          conversation_id: inv.conversation_id,
          generation_id: inv.provider_generation_id ?? null,
          provider_generation_id: inv.provider_generation_id ?? null,
          local_invocation_id: inv.local_invocation_id,
          plan_local_invocation_id: inv.plan_local_invocation_id
        },
        response_evidence: {
          timestamp: recovered ? recovered.completedAt : inv.completed_at,
          conversation_id: inv.conversation_id,
          generation_id: inv.provider_generation_id ?? null,
          requested_model: inv.requested_model,
          observed_model: inv.observed_model,
          model: inv.observed_model,
          model_verified: inv.model_verified === true,
          final_response_text: recovered ? recovered.visibleResponse : (inv.visible_response || null),
          final_response_sha256: recovered ? recovered.recovery.response_sha256 : inv.response_sha256,
          final_response_chars: recovered ? recovered.recovery.response_chars : inv.response_chars,
          token_present: true
        },
        usage_evidence: {
          usage_observed: inv.usage_observed === true,
          usage: inv.usage_observed ? inv.usage : null
        },
        tools_evidence: {
          events_path: inv.events_file,
          events_sha256: inv.events_sha256,
          step_count: inv.step_count || 0,
          steps: inv.step_updates || []
        },
        ...(inv.frozen_build_scope_sha256 ? { frozen_build_scope_sha256: inv.frozen_build_scope_sha256, derived_scope_verdict: verdict } : {}),
        ...(inheritanceEvidence ? { inheritance_evidence: inheritanceEvidence } : {}),
        ...(recovered ? {
          original_build_status: 'BUILD_EXEC_UNCERTAIN_NO_RETRY',
          original_submission_state: 'UNKNOWN',
          collection_policy: recovered.recoveryKind === agyContract.EDIT_RECOVERY_KIND
            ? 'RECOVERED_INTERMEDIATE_EDIT_TOOL_ERROR_REQUIRES_REVIEW'
            : 'RECOVERED_INTERMEDIATE_TOOL_ERROR_REQUIRES_REVIEW',
          recovery_evidence: recovered.recoveryKind === agyContract.EDIT_RECOVERY_KIND ? {
            kind: agyContract.EDIT_RECOVERY_KIND,
            status: agyContract.EDIT_RECOVERY_STATUS,
            path: recovered.recoveryFile,
            sha256: recovered.recoverySha256,
            events_sha256: inv.events_sha256,
            response_sha256: recovered.recovery.response_sha256,
            approved_artifact_fingerprints_sha256: recovered.recovery.approved_artifact_fingerprints_sha256,
            artifact_fingerprints: recovered.recovery.artifact_fingerprints,
            recovered_tool_errors: recovered.recovery.recovered_tool_errors,
            previously_archived_unknown: recovered.recovery.previously_archived_unknown === true
          } : {
            path: recovered.recoveryFile,
            sha256: recovered.recoverySha256,
            recovered_tool_errors: recovered.recovery.recovered_tool_errors,
            previously_archived_unknown: recovered.recovery.previously_archived_unknown === true
          }
        } : {}),
        approved_build_scope_sha256: inv.approved_write_scope_sha256,
        scope_diff_verdict: verdict,
        dispatch: dispatch ? { path: dispatchFile, ...dispatch } : null,
        envelope: {
          path: taskFile, task_id: task.task_id, mode: task.mode, workspace: task.workspace,
          mutation: task.mutation, subagent_policy: task.subagent_policy, executor: 'agy-cli'
        },
        review_required: true
      };
      const committed = commitCollectionLocked(token, membership, match, collection);
      return { kind: 'READY', ...committed, idempotent: false };
    });
  } catch (error) {
    return fail(error.code || error.message || 'AGY_BUILD_COLLECTION_FAILED', 'AGY Build Collection refused', { task_token: token });
  }
  if (result.kind === 'FAIL') return fail(result.code || 'AGY_BUILD_COLLECTION_FAILED', 'AGY Build Collection refused', { task_token: token });
  const event = ensureReadyEvent(token, result.collection_path, result.collection);
  return ok({
    code: result.idempotent ? 'CONTROLLER_READY_ALREADY_COLLECTED' : 'CONTROLLER_READY',
    executor: 'agy-cli',
    idempotent: !!result.idempotent,
    task_token: token,
    collection: result.collection_path,
    collection_sha256: result.collection_sha256,
    state: result.state,
    event: event.path,
    event_status: event.skipped || 'ENSURED',
    evidence: result.collection
  });
}

function collectAgyDirectAgent(token) {
  sanitizeToken(token);
  const taskFile = taskPath(token);
  const dispatchFile = dispatchPath(token);
  const journalFile = path.join(STATE_DIR, 'agy-cli', sanitizeToken(token) + '.agent.json');
  const task = readJsonMaybe(taskFile);
  const dispatch = readJsonMaybe(dispatchFile);
  const journal = readJsonMaybe(journalFile);
  const expectedModel = (() => {
    try { return agyContract.resolveAgyProfile(task?.model_profile).model; } catch { return null; }
  })();
  const scopeSha = Array.isArray(task?.write_scope)
    ? crypto.createHash('sha256').update(JSON.stringify(task.write_scope)).digest('hex').toUpperCase()
    : null;
  const validBase = Boolean(
    task && task.executor === 'agy-cli' && task.mode === 'Agent' && task.mutation === 'ALLOW' &&
    Array.isArray(task.write_scope) && task.write_scope.length > 0 &&
    dispatch && dispatch.status === 'SUBMITTED' && dispatch.executor === 'agy-cli' &&
    dispatch.task_token === token && dispatch.task_id === task.task_id &&
    dispatch.requested_mode === 'Agent' && dispatch.verified_mode === 'Agent' &&
    dispatch.no_retry === true && dispatch.envelope_sha256 === sha256File(taskFile) &&
    journal && journal.executor === 'agy-cli' && journal.phase === 'agent' && journal.mode === 'Agent' &&
    journal.status === 'COMPLETED' && journal.submission_state === 'SUBMITTED' && journal.no_retry === true &&
    journal.task_token === token && journal.task_id === task.task_id &&
    sameWorkspacePath(journal.workspace, task.workspace) &&
    agyContract.isValidUuid(journal.conversation_id) && dispatch.conversation_id === journal.conversation_id &&
    agyContract.isValidLocalInvocationId(journal.local_invocation_id) &&
    dispatch.local_invocation_id === journal.local_invocation_id &&
    expectedModel && journal.model_verified === true &&
    journal.observed_model === expectedModel && journal.requested_model === expectedModel &&
    journal.events_truncated !== true && journal.visible_response_truncated !== true &&
    typeof journal.visible_response === 'string' && journal.visible_response.length > 0 &&
    journal.visible_response.trimEnd().split(/\r?\n/).at(-1) === 'TASK_TOKEN: ' + token &&
    crypto.createHash('sha256').update(journal.visible_response, 'utf8').digest('hex').toUpperCase() === journal.response_sha256 &&
    scopeSha && journal.approved_write_scope_sha256 === scopeSha &&
    journal.scope_diff_verdict?.status === 'WITHIN_FROZEN_SCOPE' &&
    journal.events_file && fs.existsSync(journal.events_file) && sha256File(journal.events_file) === journal.events_sha256
  );
  if (!validBase) {
    return fail('AGY_DIRECT_AGENT_EVIDENCE_INVALID', 'AGY Direct Agent evidence could not be verified', { task_token: token });
  }
  // Cross-check the persisted sanitized event stream to ensure unique init/result and no tool errors.
  if (!verifyAgyEventStream(journal.events_file, journal, { requireResponseSha: true, requireNoTruncation: true })) {
    return fail('AGY_DIRECT_AGENT_STREAM_INVALID', 'AGY Direct Agent event stream failed verification', { task_token: token });
  }
  let inheritanceEvidence = null;
  try {
    inheritanceEvidence = collectInheritanceEvidence(token, task, journal);
  } catch (error) {
    return fail(error.code || error.message || 'INHERITANCE_EVIDENCE_INVALID',
      'Inherited artifact constraints could not be verified', { task_token: token });
  }
  const match = {
    path: journal.events_file,
    sha256: journal.events_sha256,
    conversation_id: journal.conversation_id,
    generation_id: journal.provider_generation_id ?? null,
    local_invocation_id: journal.local_invocation_id,
    workspace: task.workspace,
    final_response_time: journal.completed_at
  };
  let result;
  try {
    result = withLedgerMutationLock(ROOT, { operation: 'COLLECT_AGY_AGENT_COMMIT', task_token: token }, () => {
      const membership = collectorMembershipLocked(token, task);
      let prior = readStateIfExists(token);
      const output = collectionPath(token);
      if (prior?.state === 'CONTROLLER_READY' && fs.existsSync(output)) {
        const existing = readJsonMaybe(output);
        if (!existing || existing.task_token !== token) {
          return { kind: 'FAIL', code: 'READY_STATE_COLLECTION_INVALID_NO_OVERWRITE' };
        }
        const digest = sha256File(output);
        if (prior.collection_commit?.status === 'COMMITTED' &&
            (prior.collection_commit.collection_sha256 !== digest || prior.collection_sha256 !== digest)) {
          return { kind: 'FAIL', code: 'COLLECTION_COMMIT_MISMATCH' };
        }
        return { kind: 'READY', collection: existing, collection_path: output, collection_sha256: digest, state: prior, idempotent: true };
      }
      if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
        return { kind: 'FAIL', code: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION' };
      }
      if (!['READY', 'DISPATCHED', 'RUNNING'].includes(prior?.state)) {
        return { kind: 'FAIL', code: 'STATE_NOT_ELIGIBLE_FOR_COLLECTION', state: prior?.state || null };
      }
      if (prior.state !== 'RUNNING') {
        prior = writeStateUnlocked(token, 'RUNNING', {
          operation: 'collect',
          executor: 'agy-cli',
          execution_kind: 'DIRECT_AGENT',
          local_invocation_id: journal.local_invocation_id
        });
      }
      const collection = {
        schema_version: 1,
        executor: 'agy-cli',
        phase: 'AgentComplete',
        execution_kind: 'DIRECT_AGENT',
        task_token: token,
        collected_at: nowIso(),
        identity: {
          workspace: task.workspace,
          conversation_id: journal.conversation_id,
          generation_id: journal.provider_generation_id ?? null,
          provider_generation_id: journal.provider_generation_id ?? null,
          local_invocation_id: journal.local_invocation_id
        },
        response_evidence: {
          timestamp: journal.completed_at,
          conversation_id: journal.conversation_id,
          generation_id: journal.provider_generation_id ?? null,
          requested_model: journal.requested_model,
          observed_model: journal.observed_model,
          model: journal.observed_model,
          model_verified: true,
          final_response_text: journal.visible_response,
          final_response_sha256: journal.response_sha256,
          final_response_chars: journal.response_chars,
          token_present: true,
          token_last_line_verified: true
        },
        usage_evidence: {
          usage_observed: journal.usage_observed === true,
          usage: journal.usage_observed ? journal.usage : null
        },
        tools_evidence: {
          events_path: journal.events_file,
          events_sha256: journal.events_sha256,
          step_count: journal.step_count || 0,
          steps: journal.step_updates || []
        },
        agent_journal: {
          path: journalFile,
          sha256: sha256File(journalFile)
        },
        ...(inheritanceEvidence ? { inheritance_evidence: inheritanceEvidence } : {}),
        approved_build_scope_sha256: journal.approved_write_scope_sha256,
        scope_diff_verdict: journal.scope_diff_verdict,
        dispatch: { path: dispatchFile, ...dispatch },
        envelope: {
          path: taskFile, task_id: task.task_id, mode: task.mode, workspace: task.workspace,
          mutation: task.mutation, write_scope: task.write_scope,
          subagent_policy: task.subagent_policy, executor: 'agy-cli'
        },
        review_required: true
      };
      const committed = commitCollectionLocked(token, membership, match, collection);
      return { kind: 'READY', ...committed, idempotent: false };
    });
  } catch (error) {
    return fail(error.code || error.message || 'AGY_DIRECT_AGENT_COLLECTION_FAILED', 'AGY Direct Agent Collection refused', { task_token: token });
  }
  if (result.kind === 'FAIL') {
    return fail(result.code || 'AGY_DIRECT_AGENT_COLLECTION_FAILED', 'AGY Direct Agent Collection refused', { task_token: token, state: result.state || null });
  }
  const event = ensureReadyEvent(token, result.collection_path, result.collection);
  return ok({
    code: result.idempotent ? 'CONTROLLER_READY_ALREADY_COLLECTED' : 'CONTROLLER_READY',
    executor: 'agy-cli',
    execution_kind: 'DIRECT_AGENT',
    idempotent: !!result.idempotent,
    task_token: token,
    collection: result.collection_path,
    collection_sha256: result.collection_sha256,
    state: result.state,
    event: event.path,
    event_status: event.skipped || 'ENSURED',
    evidence: result.collection
  });
}

function collect(token,options={}){
 sanitizeToken(token);
 const env = readJsonMaybe(taskPath(token));
 if (env?.executor === 'agy-cli' && agyBuildPhase(token)) return collectAgyBuild(token);
 if (env?.executor === 'agy-cli' && env?.mode === 'Agent') return collectAgyDirectAgent(token);
 const matches = findHandoffMatches(token);
  let result;
  try {
    result = withLedgerMutationLock(ROOT, {
      operation: 'COLLECTOR_COMMIT', task_token: token
    }, () => collectLocked(token, matches));
  } catch (error) {
    return fail(error.code || error.message || 'COLLECTOR_LOCK_OR_COMMIT_FAILED',
      'Collector refused to mutate lifecycle state', { task_token: token, reason: String(error.message || error) });
  }
  if (result.kind === 'LATE') {
    let event = null, reportPath = null, reportError = null;
    if (result.match?.sha256) {
      try {
        event = emitEventOnce('TASK_NEEDS_CONTROLLER_DECISION', token, result.batch_id,
          result.detail, result.match.sha256);
        const eventRecord = readJsonMaybe(event);
        reportPath = writeLateCompletionReport(token, {
          schema_version: 1, task_token: token, status: 'LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
          execution_outcome: 'CURSOR_FINAL_RESPONSE_CONFIRMED',
          delivery_outcome: 'CONTROLLER_DECISION_EVENT_EMITTED',
          review_outcome: 'NOT_COLLECTED_TERMINAL_BATCH_RESOLUTION',
          collection_not_accepted: true,
          previous_controller_state: result.detail.task_state || null,
          batch_id: result.batch_id, batch_status: result.detail.batch_status,
          batch_resolution: result.detail.batch_resolution,
          evidence: {
            conversation_id: result.detail.conversation_id,
            generation_id: result.detail.generation_id,
            completed_at: result.match.final_response_time || null,
            handoff_path: result.detail.handoff_path,
            handoff_sha256: result.detail.handoff_sha256,
            terminal_token_format: result.match.terminal_token_format || 'CANONICAL'
          },
          controller_event_id: eventRecord?.event_id || null,
          controller_event_path: event,
          original_transport_journal_preserved: true, no_token_replay: true, recorded_at: nowIso()
        });
      } catch (error) {
        reportError = String(error.message || error);
      }
    }
    return fail('LATE_HANDOFF_AFTER_TERMINAL_RESOLUTION',
      'Batch is closed or the task is already resolved; no Collection or Task State resurrection was performed',
      { task_token: token, collection_not_accepted: true, detail: result.detail, event,
        late_completion_report: reportPath, late_completion_report_error: reportError });
  }
  if (result.kind === 'FAIL') return fail(result.code || 'COLLECTION_FAILED',
    result.message || 'Collection was refused', {
      task_token: token, state: result.state || null, reason: result.reason || null,
      matches: result.matches || null, problems: result.problems || null
    });
  const event = ensureReadyEvent(token, result.collection_path, result.collection);
  let lateCompletionReport = null, lateCompletionReportError = null;
  if (!result.idempotent && result.collection?.historical_handoff?.sha256) {
    const journalFile = path.join(STATE_DIR, 'cursor-focus-free', sanitizeToken(token) + '.json');
    const journal = readJsonMaybe(journalFile);
    const wasTimedOut = journal?.state === 'AMBIGUOUS_NO_RETRY' ||
      result.prior_controller_state === 'TIMEOUT';
    const submitMs = Date.parse(journal?.submit_intent_at || '');
    const timeoutMs = Date.parse(journal?.updated_at || '');
    const completedMs = Date.parse(result.collection.response_evidence?.timestamp || '');
    const timeoutInvestigation = wasTimedOut && Number.isFinite(submitMs) &&
      Number.isFinite(timeoutMs) && Number.isFinite(completedMs) ? {
        reason: 'CONFIRM_WINDOW_EXPIRED_BEFORE_CURSOR_FINAL_RESPONSE',
        dispatch_intent_at: journal.submit_intent_at,
        transport_timed_out_at: journal.updated_at,
        cursor_completed_at: result.collection.response_evidence.timestamp,
        dispatch_to_timeout_seconds: Math.round((timeoutMs - submitMs) / 1000),
        timeout_to_completion_seconds: Math.round((completedMs - timeoutMs) / 1000),
        root_cause: 'Synchronous dispatcher waited for final Handoff instead of recording submission and monitoring execution independently'
      } : null;
    const report = {
      schema_version: 1, task_token: token,
      status: wasTimedOut ? 'TIMED_OUT_THEN_COMPLETED_INVESTIGATE' : 'COMPLETED_AFTER_SUBMISSION',
      execution_outcome: 'CURSOR_FINAL_RESPONSE_CONFIRMED',
      delivery_outcome: 'COLLECTED',
      timeout_investigation: timeoutInvestigation,
      evidence: {
        conversation_id: result.collection.identity?.conversation_id || null,
        generation_id: result.collection.identity?.generation_id || null,
        handoff_path: result.collection.historical_handoff.path,
        handoff_sha256: result.collection.historical_handoff.sha256,
        terminal_token_format: result.collection.response_evidence?.terminal_token_format || 'CANONICAL'
      },
      previous_controller_state: result.prior_controller_state || null,
      dispatch_receipt: result.collection.dispatch?.path ? {
        path: result.collection.dispatch.path,
        sha256: result.collection.dispatch.recovered_after_timeout === true
          ? result.collection.dispatch.recovery?.handoff_sha256 || null
          : null,
        recovered: result.collection.dispatch.recovered_after_timeout === true
      } : null,
      collection_sha256: result.collection_sha256,
      review_outcome: readJsonMaybe(reviewPath(token))?.decision || 'PENDING_INDEPENDENT_REVIEW',
      original_transport_journal_preserved: true, no_token_replay: true, recorded_at: nowIso()
    };
    try { lateCompletionReport = writeLateCompletionReport(token, report); }
    catch (error) { lateCompletionReportError = String(error.message || error); }
  }
  return ok({
    code: result.idempotent ? 'CONTROLLER_READY_ALREADY_COLLECTED' : 'CONTROLLER_READY',
    idempotent: !!result.idempotent, task_token: token, collection: result.collection_path,
    collection_sha256: result.collection_sha256, state: result.state,
    event: event.path, event_status: event.skipped || 'ENSURED',
    recovered_collection_commit: result.recovered === true,
    late_completion_report: lateCompletionReport,
    late_completion_report_error: lateCompletionReportError,
    continuation_assessment: matches.length === 0 && options.assessContinuationRequired !== false
      ? assessObservedContinuation(ROOT, options) : null,
    evidence: result.collection
  });
}

function showStatus(token) {
  sanitizeToken(token);
  const p = statePath(token);
  if (!fs.existsSync(p)) return fail('UNKNOWN_TASK', 'no state exists for task token', { task_token: token });
  const state = JSON.parse(fs.readFileSync(p, 'utf8'));
  let collection = null;
  const cp = collectionPath(token);
  if (fs.existsSync(cp)) collection = JSON.parse(fs.readFileSync(cp, 'utf8'));
  const lateFile = path.join(STATE_DIR, 'late-completions', sanitizeToken(token) + '.json');
  const lateCompletion = fs.existsSync(lateFile) ? JSON.parse(fs.readFileSync(lateFile, 'utf8')) : null;
  const reviewFile=reviewPath(token);
  const review=fs.existsSync(reviewFile)?JSON.parse(fs.readFileSync(reviewFile,'utf8')):null;
  const reviewCurrent=!!(review&&fs.existsSync(cp)&&review.collection_sha256===sha256File(cp));
  const dispatchFile=dispatchPath(token);
  const dispatch=fs.existsSync(dispatchFile)?JSON.parse(fs.readFileSync(dispatchFile,'utf8')):null;
  const runtimeFile=path.join(ROOT,'state','dispatch-auto-runtime',sanitizeToken(token)+'.json');
  const dispatchRuntime=fs.existsSync(runtimeFile)?JSON.parse(fs.readFileSync(runtimeFile,'utf8')):null;
  const dispatchSha=dispatch?sha256File(dispatchFile):null;
  const dispatchEvent=dispatch?findEventOnce('TASK_DISPATCHED',token,dispatchSha):null;
  ok({ code: 'STATUS', state, collection, late_completion: lateCompletion,
    dispatch_receipt:dispatch?{path:dispatchFile,sha256:dispatchSha,status:dispatch.status,
      recovered_after_timeout:dispatch.recovered_after_timeout===true,submission_proof:dispatch.submission_proof}:null,
    dispatch_runtime:dispatchRuntime,dispatch_event:dispatchEvent,
    latest_review: reviewCurrent?{decision:review.decision,reviewed_at:review.reviewed_at}:null });
}

function reviewTask(token, decision, noteText) {
  sanitizeToken(token);
  const membership = canonicalBatchMembership(token);
  try {
    return withLedgerMutationLock(ROOT, {
      operation: 'REVIEW_WRITE', task_token: token, batch_id: membership?.ledger?.batch_id || null
    }, () => reviewTaskLocked(token, decision, noteText));
  } catch (error) {
    return fail(error.code || error.message || 'REVIEW_LOCK_FAILED',
      'Review write refused by lifecycle guard', { task_token: token, reason: String(error.message || error) });
  }
}
function reviewTaskLocked(token, decision, noteText) {
  sanitizeToken(token);
  const allowed = new Set(['ACCEPTED', 'REJECTED', 'NEEDS_FOLLOWUP']);
  if (!allowed.has(decision)) {
    return fail('INVALID_REVIEW_DECISION', 'review decision must be ACCEPTED, REJECTED, or NEEDS_FOLLOWUP', { decision });
  }

  const sp = statePath(token);
  if (!fs.existsSync(sp)) return fail('UNKNOWN_TASK', 'no state exists for task token', { task_token: token });
  const state = JSON.parse(fs.readFileSync(sp, 'utf8'));
  if (state.task_token !== token) return fail('REVIEW_STATE_TOKEN_MISMATCH', 'Task State token identity mismatch', { task_token: token });
  if (state.state !== 'CONTROLLER_READY') {
    return fail('REVIEW_NOT_READY', 'task must be CONTROLLER_READY before review', { task_token: token, state: state.state });
  }

  const memberships = findCanonicalMembership(ROOT, token);
  if (memberships.length !== 1) {
    return fail('REVIEW_BATCH_MEMBERSHIP_AMBIGUOUS',
      'exactly one canonical Batch row is required; preserve the existing Review and reconcile membership',
      { task_token: token, batch_ids: memberships.map(x => x.batch_id) });
  }
  const membership = memberships[0];
  const task = readJsonMaybe(taskPath(token));
  if (!task || task.task_token !== token || task.task_id !== membership.row.task_id ||
      task.batch_id !== membership.batch_id) {
    return fail('REVIEW_TASK_BATCH_IDENTITY_MISMATCH', 'registered task identity does not match canonical Batch membership',
      { task_token: token, batch_id: membership.batch_id });
  }
  const cp = collectionPath(token);
  if (!fs.existsSync(cp)) return fail('COLLECTION_MISSING', 'CONTROLLER_READY task has no collection file', { task_token: token });
  const collection = readJsonMaybe(cp);
  if (!collection || collection.task_token !== token ||
      (collection.envelope?.task_id && collection.envelope.task_id !== membership.row.task_id)) {
    return fail('REVIEW_COLLECTION_IDENTITY_MISMATCH', 'Collection identity does not match the canonical task',
      { task_token: token, batch_id: membership.batch_id });
  }
  if (decision === 'ACCEPTED' && collection.frozen_build_scope_sha256 &&
      collection.derived_scope_verdict?.status !== 'WITHIN_FROZEN_SCOPE') {
    return fail('DERIVED_BUILD_SCOPE_NOT_VERIFIED', 'Build changes require scope review', { task_token: token });
  }
  if (decision === 'ACCEPTED' &&
      ((collection.approved_build_scope_sha256 &&
        collection.scope_diff_verdict?.status !== 'WITHIN_FROZEN_SCOPE') ||
       (collection.executor === 'agy-cli' && collection.envelope?.mode === 'Agent' &&
        (!collection.approved_build_scope_sha256 ||
         collection.scope_diff_verdict?.status !== 'WITHIN_FROZEN_SCOPE')))) {
    return fail('AGY_BUILD_SCOPE_NOT_VERIFIED', 'Build changes exceeded approved scope or modified preexisting dirty files', { task_token: token });
  }
  if (decision === 'ACCEPTED' && collection.inheritance_evidence) {
    const inh = collection.inheritance_evidence;
    if (inh.source_evidence_immutable !== true ||
        inh.completed_items_preserved !== true ||
        inh.preexisting_user_dirty_preserved !== true ||
        inh.status === 'REJECTED' ||
        (inh.status === 'DEGRADED_INSUFFICIENT_EVIDENCE' &&
         task.run_artifact_inheritance?.degradation_policy === 'FAIL_CLOSED_ON_INSUFFICIENT_EVIDENCE')) {
      return fail('INHERITANCE_EVIDENCE_NOT_ACCEPTED',
        'Inherited artifact constraints or source immutability were not preserved', {
          task_token: token,
          inheritance_status: inh.status,
          degradation_reason: inh.degradation_reason || null
        });
    }
  }
  const marker = state.collection_commit || null;
  if (marker?.status === 'PREPARED') return fail('COLLECTION_COMMIT_PENDING', 'Collection commit is not complete', { task_token: token });
  if (marker && marker.status !== 'COMMITTED') return fail('COLLECTION_COMMIT_MARKER_INVALID', 'Collection commit marker is invalid', { task_token: token });
  const collectionSha = sha256File(cp);
  if (marker?.status === 'COMMITTED' &&
      (marker.task_token !== token || marker.task_id !== membership.row.task_id ||
       marker.batch_id !== membership.batch_id ||
       path.resolve(ROOT, marker.collection_path || '') !== path.resolve(cp) ||
       marker.collection_sha256 !== collectionSha || state.collection_sha256 !== collectionSha ||
       collection.collection_commit_transaction_id !== marker.transaction_id)) {
    return fail('COLLECTION_COMMIT_MISMATCH', 'Collection commit fingerprint does not match', { task_token: token });
  }
  const rp = reviewPath(token);
  let prior = null;
  try { prior = JSON.parse(fs.readFileSync(rp, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }

  if (prior && (prior.task_token !== token ||
      (prior.task_id && prior.task_id !== membership.row.task_id) ||
      (prior.batch_id && prior.batch_id !== membership.batch_id) ||
      (prior.collection_path && path.resolve(prior.collection_path) !== path.resolve(cp)))) {
    return fail('REVIEW_IDENTITY_MISMATCH', 'existing Review does not belong to this exact task and Collection path', { task_token: token });
  }
  // A repeated event/review for the same evidence is a read-only no-op.
  // A different decision on unchanged evidence must not silently overwrite the first Review.
  if (prior && prior.collection_sha256 === collectionSha) {
    if (prior.decision === decision) {
      return ok({ code: 'TASK_REVIEW_ALREADY_RECORDED', idempotent: true, review: Object.assign({ path: rp }, prior) });
    }
    return fail('REVIEW_CONFLICT_SAME_COLLECTION_NO_OVERWRITE',
      'a current Review already exists for this exact Collection; preserve it and use a linked follow-up task if new work is needed',
      { task_token: token, existing_decision: prior.decision, requested_decision: decision, collection_sha256: collectionSha });
  }

  {
    if (membership.ledger.status !== 'OPEN' || membership.row.resolution) {
      const code = prior
        ? 'REVIEW_STALE_COLLECTION_AFTER_BATCH_RESOLUTION_NO_OVERWRITE'
        : 'REVIEW_FOR_SETTLED_BATCH_NO_OVERWRITE';
      const message = prior
        ? 'Collection changed after Review but the canonical Batch row is already closed or resolved; preserve the existing decision'
        : 'task belongs to a closed/resolved Batch; do not create a new Review after settlement';
      return fail(code, message,
        { task_token: token, batch_id: membership.batch_id,
          batch_status: membership.ledger.status, resolution: membership.row.resolution || null });
    }
  }

  let supersedesReviewPath = null;
  if (prior) {
    const historyDir = path.join(REVIEWS_DIR, 'history');
    fs.mkdirSync(historyDir, { recursive: true });
    const stamp = String(prior.reviewed_at || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_');
    const tokenKey = sanitizeToken(token).slice(0, 48) + '.' +
      crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
    const reviewKey = String(prior.collection_sha256 || 'unknown').slice(0, 16);
    const historyFile = path.join(historyDir, tokenKey + '.' + stamp + '.' + reviewKey + '.json');
    if (fs.existsSync(historyFile)) {
      let archived = null;
      try { archived = JSON.parse(fs.readFileSync(historyFile, 'utf8')); } catch (_) {}
      if (!archived || JSON.stringify(archived) !== JSON.stringify(prior)) {
        return fail('REVIEW_HISTORY_CONFLICT', 'existing historical Review differs; current Review was not overwritten', { task_token: token, history_file: historyFile });
      }
    } else {
      atomicWriteJson(historyFile, prior);
    }
    supersedesReviewPath = path.relative(ROOT, historyFile).split(path.sep).join('/');
  }

  const receipt = {
    schema_version: 1,
    task_token: token,
    task_id: membership.row.task_id,
    batch_id: membership.batch_id,
    decision,
    reviewed_at: nowIso(),
    collection_path: cp,
    collection_sha256: collectionSha,
    supersedes_review_path: supersedesReviewPath,
    note: noteText || null
  };
  atomicWriteJson(rp, receipt);
  ok({ code: 'TASK_REVIEWED', review: Object.assign({ path: rp }, receipt) });
}

function reviewStatus(token) {
  sanitizeToken(token);
  const rp = reviewPath(token);
  if (!fs.existsSync(rp)) return ok({ code: 'REVIEW_STATUS', task_token: token, review: null, current: false });
  const review = JSON.parse(fs.readFileSync(rp, 'utf8'));
  const cp = collectionPath(token);
  const current = fs.existsSync(cp) && review.collection_sha256 === sha256File(cp);
  ok({ code: 'REVIEW_STATUS', task_token: token, review, current });
}

function pendingReviews() {
  const pending = [];
  const nonActionable = [];
  const memberships = new Map();
  const batchDir = path.join(ROOT, 'batch-ledgers');
  const openBatchIds = new Set();
  let ledgerFiles = [];
  try { ledgerFiles = fs.readdirSync(batchDir).filter(name => name.toLowerCase().endsWith('.json')); } catch (_) {}
  for (const name of ledgerFiles) {
    const file = path.join(batchDir, name);
    let batch = null;
    try { batch = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
    // Only the canonical <batch_id>.json is live state. Backup snapshots are history.
    if (!batch || !batch.batch_id ||
        path.basename(file).toLowerCase() !== (batch.batch_id + '.json').toLowerCase()) continue;
    if (batch.status === 'OPEN') openBatchIds.add(batch.batch_id);
    for (const row of batch.tasks || []) {
      if (!row || !row.task_token) continue;
      const rows = memberships.get(row.task_token) || [];
      rows.push({ batch_id: batch.batch_id, status: batch.status, resolution: row.resolution || null });
      memberships.set(row.task_token, rows);
    }
  }

  function inactiveReason(token) {
    const rows = memberships.get(token) || [];
    if (!rows.length) return { reason: 'NO_CANONICAL_BATCH' };
    if (rows.length !== 1) return {
      reason: 'DUPLICATE_CANONICAL_BATCH_MEMBERSHIP',
      batch_ids: rows.map(row => row.batch_id)
    };
    const row = rows[0];
    if (row.status !== 'OPEN') {
      return row.resolution
        ? { reason: 'BATCH_NOT_OPEN', batch_id: row.batch_id, resolution: row.resolution }
        : { reason: 'CLOSED_BATCH_UNRESOLVED_ROW', batch_id: row.batch_id };
    }
    if (row.resolution) return { reason: 'TASK_ALREADY_RESOLVED', batch_id: row.batch_id, resolution: row.resolution };
    return null;
  }

  let entries = [];
  try { entries = fs.readdirSync(STATE_DIR, { withFileTypes: true }); } catch (_) {}
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.json')) continue;
    const sp = path.join(STATE_DIR, ent.name);
    let state = null;
    try { state = JSON.parse(fs.readFileSync(sp, 'utf8')); } catch (_) { continue; }
    if (!state || state.state !== 'CONTROLLER_READY' || !state.task_token) continue;

    const token = state.task_token;
    const cp = collectionPath(token);
    let collectionSha = null;
    let review = null;
    if (fs.existsSync(cp)) {
      collectionSha = sha256File(cp);
      try { review = JSON.parse(fs.readFileSync(reviewPath(token), 'utf8')); } catch (_) {}
      if (review && review.collection_sha256 === collectionSha) continue;
    }

    const inactive = inactiveReason(token);
    if (inactive) {
      nonActionable.push({
        task_token: token,
        ...inactive,
        current_collection_sha256: collectionSha,
        existing_review_decision: review && review.decision || null
      });
      continue;
    }

    if (!fs.existsSync(cp)) {
      pending.push({ task_token: token, batch_id: memberships.get(token)[0].batch_id,
        reason: 'COLLECTION_MISSING', state_path: sp });
      continue;
    }

    let collection = null;
    try { collection = JSON.parse(fs.readFileSync(cp, 'utf8')); } catch (_) {}
    const finalText = collection && collection.response_evidence && typeof collection.response_evidence.final_response_text === 'string'
      ? collection.response_evidence.final_response_text
      : null;

    pending.push({
      task_token: token,
      batch_id: memberships.get(token)[0].batch_id,
      reason: review ? 'COLLECTION_CHANGED_AFTER_REVIEW' : 'UNREVIEWED',
      collection: cp,
      collection_sha256: collectionSha,
      conversation_id: collection && collection.identity ? collection.identity.conversation_id : null,
      generation_id: collection && collection.identity ? collection.identity.generation_id : null,
      mode: collection && collection.envelope ? collection.envelope.mode : null,
      final_response_excerpt: finalText ? finalText.slice(0, 800) : null
    });
  }

  const reasonCounts = {};
  for (const item of nonActionable) reasonCounts[item.reason] = (reasonCounts[item.reason] || 0) + 1;
  ok({
    code: 'PENDING_REVIEWS',
    count: pending.length,
    pending,
    non_actionable_count: nonActionable.length,
    non_actionable_reasons: reasonCounts,
    non_actionable_sample: nonActionable.slice(0, 10),
    canonical_open_batches: [...openBatchIds].sort()
  });
}

function markState(token, state, detailText) {
  sanitizeToken(token);
  const allowed = new Set([
    'DISPATCHED',
    'DISPATCH_FAILED',
    'RUNNING',
    'NEEDS_CONTROLLER_DECISION',
    'TIMEOUT',
    'DISPATCH_RECEIPT_CONFIRMED',
    'RECIPIENT_RECEIPT_CONFIRMED'
  ]);
  if (!allowed.has(state)) return fail('INVALID_STATE', 'mark only accepts dispatcher/runtime states', { state });
  let detail = null;
  if (detailText) {
    try { detail = JSON.parse(detailText); } catch (_) { detail = { note: detailText }; }
  }
  if (state === 'DISPATCH_RECEIPT_CONFIRMED' || state === 'RECIPIENT_RECEIPT_CONFIRMED') {
    const resolution = state === 'DISPATCH_RECEIPT_CONFIRMED'
      ? 'DISPATCH_RECEIPT_CONFIRMED' : 'RECIPIENT_CONFIRMED_SENDER_UNCERTAIN';
    const phase = detail?.phase;
    if (typeof phase !== 'string') return fail('RECEIPT_PHASE_REQUIRED', 'receipt settlement needs phase=PlanReady or BuildComplete');
    let receiptEvidence;
    try { receiptEvidence = createDispatchReceiptEvidence(ROOT, token, resolution, phase); }
    catch (error) { return fail('RECEIPT_EVIDENCE_REJECTED', String(error.message || error)); }
    if (detail?.receipt_evidence && JSON.stringify(detail.receipt_evidence) !== JSON.stringify(receiptEvidence)) {
      return fail('RECEIPT_EVIDENCE_INPUT_MISMATCH', 'supplied receipt proof differs from the canonical evidence');
    }
    detail = Object.assign({}, detail || {}, { receipt_evidence: receiptEvidence });
  }
  let dispatchEvent=null;
  let receiptEvent=null;
  if(state==='DISPATCHED'){
    try{dispatchEvent=ensureDispatchEvent(token)}
    catch(e){return fail('DISPATCH_EVENT_ENSURE_FAILED','valid receipt is required before DISPATCHED',{reason:String(e.message||e)})}
  }
  const written = writeState(token, state, detail, { kind: 'CLI_MARK', receipt_verified: state === 'DISPATCHED' && !!dispatchEvent });
  if(state==='DISPATCHED'){
    updateDispatchRuntime(token,{status:'RECEIPT_CONFIRMED',dispatch_receipt:dispatchEvent.dispatch_receipt,
      dispatch_receipt_sha256:dispatchEvent.dispatch_receipt_sha256,confirmed_at:nowIso()});
  }
  if (state === 'NEEDS_CONTROLLER_DECISION') {
    emitEvent('TASK_NEEDS_CONTROLLER_DECISION', token, detail || {});
    updateDispatchRuntime(token,{status:'DECISION_REQUIRED',decision_detail:detail||null});
  }
  if(state==='DISPATCH_FAILED')updateDispatchRuntime(token,{status:'DISPATCH_FAILED',failure_detail:detail||null});
  if(state==='TIMEOUT')updateDispatchRuntime(token,{status:'TIMEOUT',timeout_detail:detail||null});
  if(state==='DISPATCH_RECEIPT_CONFIRMED'||state==='RECIPIENT_RECEIPT_CONFIRMED'){
    const eventType=state==='DISPATCH_RECEIPT_CONFIRMED'
      ?'TASK_DISPATCH_RECEIPT_CONFIRMED':'TASK_RECIPIENT_RECEIPT_CONFIRMED';
    const membership=canonicalBatchMembership(token);
    const evidence=detail.receipt_evidence;
    receiptEvent=emitEventOnce(eventType,token,membership?.batch_id||null,{receipt_evidence:evidence},evidence.claim_sha256);
    updateDispatchRuntime(token,{status:state,receipt_evidence:evidence,receipt_event:receiptEvent});
  }
  ok({ code: 'STATE_UPDATED', state: written, event:dispatchEvent?.path||receiptEvent||null });
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function watch(token, timeoutSecText, intervalSecText) {
  sanitizeToken(token);
  const timeoutSec = Math.max(1, Number(timeoutSecText || 7200));
  const intervalSec = Math.max(1, Number(intervalSecText || 5));
  const settleMs = Math.max(3000, intervalSec * 2000);
  let activeRemainingMs = timeoutSec * 1000;
  let lastTick = Date.now();
  let wasBlocked = false;
  let transcriptPath = null;
  let handoffStableSince = null;
  let planStableSince = null;
  let unboundStableSince = null;
  let lastTranscriptMtime = null;

  const terminalStates = TERMINAL_STATES;
  const initialState = readStateIfExists(token);
  if (initialState && terminalStates.has(initialState.state)) {
    return fail('WATCH_STOPPED_TERMINAL', 'task is already terminal; watcher will not restart it', {
      task_token: token,
      state: initialState
    });
  }
  if (initialState?.state === 'HANDOFF_FOUND') return collect(token);
  if (initialState?.state === 'NEEDS_CONTROLLER_DECISION') {
    // Resume only after the transcript no longer shows an unanswered question.
    wasBlocked = true;
  } else {
    writeState(token, 'RUNNING', {
      operation: 'watch',
      timeout_sec: timeoutSec,
      interval_sec: intervalSec,
      handoff_settle_ms: settleMs
    });
  }

  while (activeRemainingMs > 0) {
    const now = Date.now();
    const elapsed = now - lastTick;
    lastTick = now;
    if (!wasBlocked) activeRemainingMs -= elapsed;

    const currentState = readStateIfExists(token);
    if (currentState && terminalStates.has(currentState.state)) {
      return fail('WATCH_STOPPED_TERMINAL', 'task became terminal; watcher stopped', {
        task_token: token,
        state: currentState
      });
    }
    if (currentState?.state === 'HANDOFF_FOUND') return collect(token);

    if (!transcriptPath || !fs.existsSync(transcriptPath)) {
      const located = findTaskTranscript(token);
      transcriptPath = located.path;
    }

    let transcriptMtime = null;
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      try { transcriptMtime = fs.statSync(transcriptPath).mtimeMs; } catch (_) {}
    }

    const question = transcriptPath ? detectPendingAskQuestion(transcriptPath) : null;
    const blocked = !!(question && question.pending);

    if (blocked) {
      const detail = {
        reason: 'CURSOR_ASK_QUESTION',
        transcript_path: transcriptPath,
        question: question.input || null,
        active_timeout_remaining_sec: Math.max(0, Math.ceil(activeRemainingMs / 1000))
      };
      if (!currentState || currentState.state !== 'NEEDS_CONTROLLER_DECISION') {
        writeState(token, 'NEEDS_CONTROLLER_DECISION', detail);
        emitEvent('TASK_NEEDS_CONTROLLER_DECISION', token, detail);
      }
      wasBlocked = true;
      handoffStableSince = null;
      sleepMs(intervalSec * 1000);
      continue;
    }

    if (wasBlocked) {
      writeState(token, 'RUNNING', {
        operation: 'watch',
        resumed_after_controller_decision: true,
        transcript_path: transcriptPath,
        active_timeout_remaining_sec: Math.max(0, Math.ceil(activeRemainingMs / 1000))
      }, { kind: 'WATCH_RESUME' });
      emitEvent('TASK_RESUMED_AFTER_DECISION', token, { transcript_path: transcriptPath });
      wasBlocked = false;
      lastTick = Date.now();
    }

    const matches = findHandoffMatches(token);
    if (matches.length > 0) {
      if (lastTranscriptMtime !== null && transcriptMtime !== null && transcriptMtime !== lastTranscriptMtime) {
        handoffStableSince = Date.now();
      } else if (handoffStableSince === null) {
        handoffStableSince = Date.now();
      }

      if (Date.now() - handoffStableSince >= settleMs) {
        return collect(token);
      }
    } else {
      handoffStableSince = null;
      const planEvidence = findCompletedPlanArtifact(token);
      if (planEvidence && transcriptMtime !== null &&
          (lastTranscriptMtime === null || transcriptMtime === lastTranscriptMtime)) {
        if (planStableSince === null) planStableSince = Date.now();
        if (Date.now() - planStableSince >= settleMs) return collectPlan(token);
      } else {
        planStableSince = null;
      }
      // A successful Cursor turn with no exact TASK_TOKEN is a failed transport,
      // not an indefinitely running worker. Require a unique bound transcript,
      // matching afterAgentResponse, and a settled transcript before failing.
      const located = transcriptPath ? findTaskTranscript(token) : null;
      const unbound = located?.count === 1
        ? diagnoseUnboundCompletedTurn(token, transcriptPath)
        : null;
      if (unbound && transcriptMtime !== null &&
          (lastTranscriptMtime === null || transcriptMtime === lastTranscriptMtime)) {
        if (unboundStableSince === null) unboundStableSince = Date.now();
        if (Date.now() - unboundStableSince >= settleMs) {
          const state = writeState(token, 'NO_HANDOFF', unbound);
          return fail('NO_HANDOFF', 'Cursor completed, but final response lacks the exact task token', {
            task_token: token, state
          });
        }
      } else {
        unboundStableSince = null;
      }
    }

    lastTranscriptMtime = transcriptMtime;
    sleepMs(intervalSec * 1000);
  }

  const state = writeState(token, 'TIMEOUT', {
    timeout_sec: timeoutSec,
    note: 'active execution timeout excludes periods waiting for Controller decision'
  });
  emitEvent('TASK_TIMEOUT', token, state.detail);
  return fail('TIMEOUT', 'watch active-execution timeout elapsed before stable completion', { task_token: token, state });
}

function usage() {
  process.stdout.write([
    'Cursor Controller Loop v0',
    '',
    'Usage:',
    '  node controller-loop.js register <task-envelope.json>',
    '  node controller-loop.js collect <TASK_TOKEN>',
    '  node controller-loop.js watch <TASK_TOKEN> [timeoutSec] [intervalSec]',
    '  node controller-loop.js mark <TASK_TOKEN> <STATE> [detail-json]',
    '  node controller-loop.js dispatch-event <TASK_TOKEN>',
    '  node controller-loop.js status <TASK_TOKEN>',
    '  node controller-loop.js review <TASK_TOKEN> <ACCEPTED|REJECTED|NEEDS_FOLLOWUP> [note]',
    '  node controller-loop.js review-status <TASK_TOKEN>',
    '  node controller-loop.js pending',
    ''
  ].join('\n'));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const command = args[0];
  try {
    if (command === 'register' && args[1]) registerEnvelope(args[1]);
    else if (command === 'collect' && args[1]) collect(args[1]);
    else if (command === 'collect-reviewed-revision' && args.length === 8 && args[7] === 'CONTROLLER_CONFIRMED') {
      const [,token,conversation,generation,marker,planSha,reviewId]=args;
      collectPlanArtifact(token,null,{conversation,generation,marker,planSha,reviewId,confirmed:true});
    }
    else if (command === 'collect-reviewed-revision' && args.length === 9 && args[7] === 'UNBOUND_SINGLE_CHAR_TYPO' && args[8] === 'CONTROLLER_CONFIRMED') {
      const [,token,conversation,generation,marker,planSha,reviewId]=args;
      collectPlanArtifact(token,null,{conversation,generation,marker,planSha,reviewId,confirmed:true,unboundTypo:true});
    }
    else if (command === 'collect-reviewed-revision' && args.length === 9 && args[7] === 'UNBOUND_MISSING_TASK_ID' && args[8] === 'CONTROLLER_CONFIRMED') {
      const [,token,conversation,generation,marker,planSha,reviewId]=args;
      collectPlanArtifact(token,null,{conversation,generation,marker,planSha,reviewId,confirmed:true,unboundMissingTaskId:true});
    }
    else if (command === 'collect-plan' && args[1]) collectPlan(args[1]);
    else if (command === 'watch' && args[1]) watch(args[1], args[2], args[3]);
    else if (command === 'mark' && args[1] && args[2]) markState(args[1], args[2], args[3]);
    else if (command === 'dispatch-event' && args[1]) dispatchEventCommand(args[1]);
    else if (command === 'status' && args[1]) showStatus(args[1]);
    else if (command === 'diagnose-unbound' && args[1]) {
      const located = findTaskTranscript(args[1]);
      ok({
        code: 'UNBOUND_TURN_DIAGNOSIS',
        task_token: args[1],
        transcript_matches: located.count,
        diagnosis: located.count === 1 ? diagnoseUnboundCompletedTurn(args[1], located.path) : null
      });
    }
    else if (command === 'review' && args[1] && args[2]) reviewTask(args[1], args[2], args.slice(3).join(' ') || null);
    else if (command === 'review-status' && args[1]) reviewStatus(args[1]);
    else if (command === 'pending') pendingReviews();
    else usage();
  } catch (e) {
    fail('UNCAUGHT', e && e.stack ? e.stack : String(e));
  }
}
module.exports = {
  TERMINAL_STATES, transitionAllowed, writeState, writeStateUnlocked,
  findCompletedPlanArtifact, collectPlanArtifact, collect, collectLocked, commitCollectionLocked, recoverPreparedCollectionLocked,
  reviewedRevisionBase, commitReviewedRevisionLocked, findTaskTranscript,
  markState, watch, findHandoffMatches, resolveResponseAndTranscript, detectPendingAskQuestion,
  dispatchFailureRecoveryEvidence, recoverDispatchReceiptLocked,
  reviewTask, writeLateCompletionReport
};
