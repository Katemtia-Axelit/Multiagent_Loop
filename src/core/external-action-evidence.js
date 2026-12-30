'use strict';
// Pure external-action evidence contract (#361).
// Zero I/O, zero external dependencies. Classifies read-only external-action
// evidence projections and provides a pure advisory manual-first-submit
// evaluator. Never authorizes an actual send or write.
const crypto = require('node:crypto');
const path = require('node:path');

const EXTERNAL_ACTION_CONTRACT_ID = 'EXTERNAL_ACTION_EVIDENCE_V1';
const EXTERNAL_ACTION_STATES = Object.freeze({
  NO_DRAFT: 'NO_DRAFT',
  VERIFIED_MACHINE_DRAFT: 'VERIFIED_MACHINE_DRAFT',
  CLICK_INTENT_OR_UNKNOWN: 'CLICK_INTENT_OR_UNKNOWN',
  CONFIRMED_SEND: 'CONFIRMED_SEND',
  TERMINAL: 'TERMINAL',
  UNKNOWN: 'UNKNOWN'
});

const MANUAL_FIRST_SUBMIT_CONTRACT_ID = 'MANUAL_FIRST_SUBMIT_ADVISORY_V1';
const MANUAL_FIRST_SUBMIT_STATUSES = Object.freeze({
  ADVISORY_MATCH: 'ADVISORY_MATCH',
  NO_MATCH_INSUFFICIENT_EVIDENCE: 'NO_MATCH_INSUFFICIENT_EVIDENCE',
  NO_MATCH_IDENTITY_MISMATCH: 'NO_MATCH_IDENTITY_MISMATCH',
  NO_MATCH_NOT_UNIQUE: 'NO_MATCH_NOT_UNIQUE',
  NO_MATCH_CONFLICT_OR_PRIOR_ACTION: 'NO_MATCH_CONFLICT_OR_PRIOR_ACTION',
  NO_MATCH_TIME_OR_MODEL_INVALID: 'NO_MATCH_TIME_OR_MODEL_INVALID'
});

const TOKEN_RE = /^[A-Z0-9][A-Z0-9_-]{2,127}$/;
const TASK_ID_RE = /^[A-Z0-9][A-Z0-9_.-]{2,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{1,127}$/;
const CLICK_INCOMPLETE_RE = /^BUILD_CLICK_(INTENT|RETURNED)(?:_|$)/i;
const TASK_TOKEN_LINE_RE = /(?:^|\r?\n)TASK_TOKEN:\s*([A-Z0-9][A-Z0-9_-]{2,127})(?=\r?\n|$)/g;
const TASK_ID_LINE_RE = /(?:^|\r?\n)TASK_ID:\s*([A-Z0-9][A-Z0-9_.-]{2,128})(?=\r?\n|$)/g;
const PRIOR_SEND_JOURNAL_STATES = new Set([
  'SUBMITTING', 'AMBIGUOUS_NO_RETRY', 'CONFIRMED'
]);
const PRIOR_SEND_INVOCATION_STATES = new Set([
  'BUILD_CLICK_INTENT_NO_RETRY', 'BUILD_CLICK_RETURNED_NO_RETRY',
  'BUILD_CLICK_SUBMITTED', 'BUILD_CLICK_SUBMITTED_NO_RETRY',
  'BUILD_CLICK_UNCERTAIN_NO_RETRY'
]);

const safeToken = v => typeof v === 'string' && TOKEN_RE.test(v) ? v : null;
const safeTaskId = v => typeof v === 'string' && TASK_ID_RE.test(v) ? v : null;
const safeUuid = v => typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null;
const safeSha = v => typeof v === 'string' && SHA256_RE.test(v) ? v.toUpperCase() : null;
const safeModel = v => typeof v === 'string' && MODEL_RE.test(v) ? v : null;
const normWs = v => typeof v === 'string' && v.trim()
  ? v.trim().replace(/^\/([a-z]):\//i, '$1:/').replace(/\//g, '\\').replace(/[\\/]+$/, '').toLowerCase()
  : null;
const sha256Upper = v => crypto.createHash('sha256').update(String(v)).digest('hex').toUpperCase();

function pushUnique(list, code) {
  if (typeof code === 'string' && code && !list.includes(code)) list.push(code);
}

function parseMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

function extractUserText(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (Array.isArray(entry.message?.content)) {
    const parts = entry.message.content.filter(x => x && x.type === 'text' && typeof x.text === 'string');
    if (parts.length > 0) return parts.map(x => x.text).join('');
  }
  if (typeof entry.message?.content === 'string') return entry.message.content;
  if (typeof entry.text === 'string') return entry.text;
  if (typeof entry.content === 'string') return entry.content;
  return null;
}

function unwrapUserQuery(text) {
  if (typeof text !== 'string') return null;
  const wrapped = text.match(/^\s*<user_query>([\s\S]*)<\/user_query>\s*$/);
  return wrapped ? wrapped[1] : text;
}

function promptMatchKind(body, expectedPrompt) {
  if (typeof body !== 'string' || typeof expectedPrompt !== 'string' || !expectedPrompt.trim()) return null;
  const candidate = unwrapUserQuery(body);
  if (candidate === expectedPrompt) return 'EXACT';
  if (candidate.trim() === expectedPrompt.trim()) return 'OUTER_WHITESPACE_ONLY';
  return null;
}

function findInlineConflicts(text, expectedTaskToken, expectedTaskId) {
  const conflicts = [];
  if (typeof text !== 'string') return conflicts;
  for (const m of text.matchAll(TASK_TOKEN_LINE_RE)) {
    if (m[1] !== expectedTaskToken) pushUnique(conflicts, 'PROMPT_TASK_TOKEN_CONFLICT');
  }
  for (const m of text.matchAll(TASK_ID_LINE_RE)) {
    if (m[1] !== expectedTaskId) pushUnique(conflicts, 'PROMPT_TASK_ID_CONFLICT');
  }
  return conflicts;
}

function summarizeExternalAction(projection = {}) {
  const src = projection && typeof projection === 'object' ? projection : {};
  const state = typeof src.state === 'string' ? src.state : 'UNKNOWN';
  const subStatus = typeof src.sub_status === 'string' ? src.sub_status : null;
  const winnerKind = typeof src.winner_kind === 'string' ? src.winner_kind : null;
  const winnerSubStatus = typeof src.winner_sub_status === 'string' ? src.winner_sub_status : subStatus;
  const deliveryOutcome = typeof src.delivery_outcome === 'string' ? src.delivery_outcome : 'UNKNOWN';
  const sendAttempted = typeof src.send_attempted === 'boolean' ? src.send_attempted : null;
  const conflict = src.ordering?.sequence_status === 'CONFLICT';
  const identityConflict = src.target_identity?.identity_conflict === true;
  const independentReceipt = src.independent_receipt === true && !conflict && !identityConflict;
  const draft = src.draft_protection && typeof src.draft_protection === 'object' ? src.draft_protection : {};
  const draftWritten = typeof draft.draft_written === 'boolean' ? draft.draft_written : null;
  const draftSha = safeSha(draft.machine_draft_sha256);
  const draftMatch = typeof draft.expected_draft_sha256_match === 'boolean'
    ? draft.expected_draft_sha256_match : null;
  const composerOwnership = typeof draft.composer_ownership === 'string' ? draft.composer_ownership : 'UNKNOWN';

  const provenanceGaps = [];
  if (src.ui_bubble_present === true) pushUnique(provenanceGaps, 'UI_BUBBLE_NOT_AUTHORITATIVE');
  if (src.caller_confirmed === true) pushUnique(provenanceGaps, 'CALLER_BOOLEAN_NOT_AUTHORITATIVE');

  let actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
  let confirmedDelivery = false;
  let exactDraftVerified = false;
  let reasonCode = 'INSUFFICIENT_OR_UNKNOWN_EVIDENCE';

  const isClickIncomplete = winnerKind === 'BUILD_INVOCATION' &&
    CLICK_INCOMPLETE_RE.test(winnerSubStatus || '');

  if (conflict) {
    actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
    reasonCode = 'SEQUENCE_CONFLICT';
    pushUnique(provenanceGaps, 'SEQUENCE_CONFLICT_DETECTED');
  } else if (identityConflict) {
    actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
    reasonCode = 'IDENTITY_CONFLICT';
    pushUnique(provenanceGaps, 'TARGET_IDENTITY_CONFLICT');
  } else if (isClickIncomplete || state === 'SEND_ATTEMPT_UNKNOWN') {
    actionState = EXTERNAL_ACTION_STATES.CLICK_INTENT_OR_UNKNOWN;
    confirmedDelivery = false;
    reasonCode = isClickIncomplete ? 'BUILD_CLICK_INCOMPLETE_NO_RETRY' : 'SEND_ATTEMPT_OUTCOME_UNKNOWN';
    pushUnique(provenanceGaps, 'INDEPENDENT_SEND_RECEIPT_MISSING');
  } else if (state === 'TERMINAL') {
    actionState = EXTERNAL_ACTION_STATES.TERMINAL;
    confirmedDelivery = deliveryOutcome === 'CONFIRMED' && independentReceipt;
    reasonCode = confirmedDelivery ? 'TERMINAL_WITH_INDEPENDENT_RECEIPT' : 'TERMINAL_DELIVERY_UNKNOWN';
    if (!confirmedDelivery) pushUnique(provenanceGaps, 'TERMINAL_WITHOUT_SEND_RECEIPT');
  } else if (state === 'SENT_OR_RUNNING') {
    if (independentReceipt && deliveryOutcome === 'CONFIRMED') {
      actionState = EXTERNAL_ACTION_STATES.CONFIRMED_SEND;
      confirmedDelivery = true;
      reasonCode = 'INDEPENDENT_SEND_RECEIPT_CONFIRMED';
    } else {
      actionState = EXTERNAL_ACTION_STATES.CLICK_INTENT_OR_UNKNOWN;
      confirmedDelivery = false;
      reasonCode = 'INDEPENDENT_SEND_RECEIPT_MISSING';
      pushUnique(provenanceGaps, 'INDEPENDENT_SEND_RECEIPT_MISSING');
    }
  } else if (state === 'PROVEN_MACHINE_DRAFT_NOT_SENT') {
    if (sendAttempted === false && draftWritten === true && draftSha && draftMatch === true &&
        (composerOwnership === 'PROVEN_MACHINE_DRAFT' || composerOwnership === 'CLEARED_BY_EXACT_MATCH')) {
      actionState = EXTERNAL_ACTION_STATES.VERIFIED_MACHINE_DRAFT;
      exactDraftVerified = draftMatch === true;
      reasonCode = composerOwnership === 'CLEARED_BY_EXACT_MATCH'
        ? 'MACHINE_DRAFT_CLEARED_BY_EXACT_MATCH'
        : (exactDraftVerified ? 'EXACT_MACHINE_DRAFT_NOT_SENT' : 'MACHINE_DRAFT_HASH_UNPROVEN');
      if (!exactDraftVerified) pushUnique(provenanceGaps, 'EXPECTED_DRAFT_HASH_NOT_SUPPLIED');
    } else {
      actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
      exactDraftVerified = false;
      reasonCode = draftMatch === false
        ? 'DRAFT_HASH_MISMATCH_USER_DRAFT_PROTECTED'
        : (!draftSha ? 'ORIGINAL_DRAFT_HASH_MISSING' : 'USER_DRAFT_PROTECTED_OR_OWNERSHIP_UNKNOWN');
      pushUnique(provenanceGaps, reasonCode);
    }
  } else if (state === 'PROVEN_PRE_SEND_REFUSAL') {
    if (sendAttempted === false && draftWritten === false) {
      actionState = EXTERNAL_ACTION_STATES.NO_DRAFT;
      reasonCode = 'PRE_SEND_REFUSAL_NO_DRAFT';
    } else {
      actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
      reasonCode = 'PRE_SEND_STATE_INCOMPLETE';
      pushUnique(provenanceGaps, 'PRE_SEND_STATE_INCOMPLETE');
    }
  } else {
    actionState = EXTERNAL_ACTION_STATES.UNKNOWN;
    reasonCode = 'INSUFFICIENT_OR_UNKNOWN_EVIDENCE';
    if (sendAttempted === null) pushUnique(provenanceGaps, 'SEND_ATTEMPT_STATE_UNKNOWN');
  }

  const outOutcome = confirmedDelivery
    ? 'CONFIRMED'
    : (deliveryOutcome === 'NOT_SENT' && sendAttempted === false &&
       (actionState === EXTERNAL_ACTION_STATES.NO_DRAFT ||
        actionState === EXTERNAL_ACTION_STATES.VERIFIED_MACHINE_DRAFT))
      ? 'NOT_SENT'
      : 'UNKNOWN';

  return Object.freeze({
    schema_version: 1,
    contract_id: EXTERNAL_ACTION_CONTRACT_ID,
    read_only: true,
    no_retry: true,
    action_state: actionState,
    confirmed_delivery: confirmedDelivery,
    send_attempted: sendAttempted,
    draft_present: draftWritten,
    exact_draft_verified: exactDraftVerified,
    user_draft_protected: true,
    independent_receipt: independentReceipt,
    composer_ownership: composerOwnership,
    delivery_outcome: outOutcome,
    source_kind: winnerKind,
    source_sub_status: winnerSubStatus,
    authorizes_send: false,
    authorizes_write: false,
    reason_code: reasonCode,
    provenance_gaps: Object.freeze(provenanceGaps)
  });
}

function recordMatchesIdentity(rec, { expectedTaskToken, expectedTaskId, expectedConv, expectedGen }) {
  if (!rec || typeof rec !== 'object') return false;
  const rTok = rec.task_token || rec.evidence?.task_token;
  const rId = rec.task_id || rec.evidence?.task_id;
  const rConv = safeUuid(rec.event?.conversation_id || rec.evidence?.conversation_id || rec.conversation_id);
  const rGen = safeUuid(rec.event?.generation_id || rec.evidence?.generation_id || rec.generation_id);
  if (expectedTaskToken && rTok === expectedTaskToken) return true;
  if (expectedTaskId && rId === expectedTaskId) return true;
  if (expectedConv && rConv === expectedConv) return true;
  if (expectedGen && rGen === expectedGen) return true;
  return false;
}

function hasPriorSendRecord(input, id) {
  const claims = Array.isArray(input.wakeClaims) ? input.wakeClaims : [];
  for (const c of claims) {
    if (recordMatchesIdentity(c, id)) return 'PRIOR_WAKE_CLAIM_EXISTS';
  }
  const settlements = Array.isArray(input.settlements) ? input.settlements : [];
  for (const s of settlements) {
    if (recordMatchesIdentity(s, id)) return 'PRIOR_SETTLEMENT_EXISTS';
  }
  const priorSends = Array.isArray(input.priorSends) ? input.priorSends : [];
  for (const p of priorSends) {
    if (recordMatchesIdentity(p, id)) return 'PRIOR_SEND_EVIDENCE_EXISTS';
  }
  const invocations = Array.isArray(input.buildInvocations) ? input.buildInvocations : [];
  for (const inv of invocations) {
    if (!recordMatchesIdentity(inv, id)) continue;
    if (PRIOR_SEND_INVOCATION_STATES.has(inv.status) ||
        inv.click_evidence?.clicked === true ||
        inv.send_attempted === true ||
        Boolean(inv.submit_intent_at) || Boolean(inv.submitted_at)) {
      return 'PRIOR_SEND_EVIDENCE_EXISTS';
    }
  }
  const journals = Array.isArray(input.focusFreeJournals) ? input.focusFreeJournals : [];
  for (const j of journals) {
    if (!recordMatchesIdentity(j, id)) continue;
    if (PRIOR_SEND_JOURNAL_STATES.has(j.state) ||
        j.send_attempted === true ||
        Boolean(j.submit_intent_at) || Boolean(j.confirmed_at)) {
      return 'PRIOR_SEND_EVIDENCE_EXISTS';
    }
  }
  return null;
}

function verifyTranscriptPath(txPath, expectedConv) {
  if (typeof txPath !== 'string' || !txPath.trim()) return false;
  const base = path.win32.basename(txPath).toLowerCase();
  const parent = path.win32.basename(path.win32.dirname(txPath)).toLowerCase();
  return base === `${expectedConv}.jsonl` && parent === expectedConv;
}

function evaluateManualFirstSubmit(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const binding = src.binding && typeof src.binding === 'object' ? src.binding : {};
  const expectedTaskId = safeTaskId(src.expected_task_id || src.task_id || binding.task_id);
  const expectedTaskToken = safeToken(src.expected_task_token || src.task_token || binding.task_token);
  const expectedWs = normWs(src.expected_workspace || binding.expected_workspace);
  const expectedConv = safeUuid(src.expected_conversation_id || src.conversation_id || binding.conversation_id);
  const expectedGen = safeUuid(src.expected_generation_id || src.generation_id || binding.generation_id);
  const expectedPrompt = typeof src.expected_prompt === 'string' && src.expected_prompt.trim()
    ? src.expected_prompt : null;
  const hasExpectedModel = src.expected_model !== undefined && src.expected_model !== null && src.expected_model !== '';
  const expectedModel = hasExpectedModel ? safeModel(src.expected_model) : null;
  const nowMs = parseMs(src.now);
  const notBeforeMs = parseMs(src.not_before);
  const notAfterMs = parseMs(src.not_after);

  const reasonCodes = [];
  let status = null;
  let observedModel = null;
  let promptKind = null;
  let exactResponses = [];
  let userMatches = [];
  let transcriptPathVerified = false;
  let workspaceVerified = false;
  let timingVerified = false;
  let modelVerified = false;
  let priorActionFree = false;
  let evidenceSha = null;

  const finish = (finalStatus) => Object.freeze({
    schema_version: 1,
    contract_id: MANUAL_FIRST_SUBMIT_CONTRACT_ID,
    read_only: true,
    advisory_only: true,
    no_retry: true,
    authorizes_send: false,
    authorizes_write: false,
    matched: finalStatus === MANUAL_FIRST_SUBMIT_STATUSES.ADVISORY_MATCH,
    status: finalStatus,
    reason_codes: Object.freeze(reasonCodes),
    evidence_sha256: finalStatus === MANUAL_FIRST_SUBMIT_STATUSES.ADVISORY_MATCH ? evidenceSha : null,
    prompt_match_kind: promptKind,
    identity: Object.freeze({
      task_id: expectedTaskId,
      task_token: expectedTaskToken,
      workspace_sha256: expectedWs ? sha256Upper(expectedWs) : null,
      conversation_id: expectedConv,
      generation_id: expectedGen,
      model: observedModel
    }),
    provenance: Object.freeze({
      native_after_agent_response_count: exactResponses.length,
      native_user_transcript_match_count: userMatches.length,
      transcript_path_verified: transcriptPathVerified,
      workspace_verified: workspaceVerified,
      timing_verified: timingVerified,
      model_verified: modelVerified,
      prior_action_free: priorActionFree
    })
  });

  if (src.ui_bubble_present === true) pushUnique(reasonCodes, 'UI_BUBBLE_IGNORED');
  if (src.caller_confirmed === true) pushUnique(reasonCodes, 'CALLER_BOOLEAN_IGNORED');

  if (!expectedTaskId) pushUnique(reasonCodes, 'EXPECTED_TASK_ID_MISSING_OR_INVALID');
  if (!expectedTaskToken) pushUnique(reasonCodes, 'EXPECTED_TASK_TOKEN_MISSING_OR_INVALID');
  if (!expectedWs) pushUnique(reasonCodes, 'EXPECTED_WORKSPACE_MISSING_OR_INVALID');
  if (!expectedConv) pushUnique(reasonCodes, 'EXPECTED_CONVERSATION_ID_MISSING_OR_INVALID');
  if (!expectedGen) pushUnique(reasonCodes, 'EXPECTED_GENERATION_ID_MISSING_OR_INVALID');
  if (!expectedPrompt) pushUnique(reasonCodes, 'EXPECTED_PROMPT_MISSING');
  if (!expectedTaskId || !expectedTaskToken || !expectedWs || !expectedConv || !expectedGen || !expectedPrompt) {
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE);
  }
  const rawWorkspace = src.expected_workspace || binding.expected_workspace;
  if ((!path.win32.isAbsolute(rawWorkspace) && !path.posix.isAbsolute(rawWorkspace)) ||
      String(rawWorkspace).split(/[\\/]/).includes('..')) {
    pushUnique(reasonCodes, 'EXPECTED_WORKSPACE_NOT_ABSOLUTE_OR_CANONICAL');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }
  const promptLines = expectedPrompt.split(/\r?\n/).map(line => line.trim());
  if (!promptLines.includes('TASK_ID: ' + expectedTaskId) ||
      !promptLines.includes('TASK_TOKEN: ' + expectedTaskToken)) {
    pushUnique(reasonCodes, 'EXPECTED_PROMPT_TASK_BINDING_MISSING');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }

  for (const c of findInlineConflicts(expectedPrompt, expectedTaskToken, expectedTaskId)) {
    pushUnique(reasonCodes, c);
  }
  if (reasonCodes.some(c => c.startsWith('PROMPT_TASK_'))) {
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }

  if (hasExpectedModel && !expectedModel) {
    pushUnique(reasonCodes, 'EXPECTED_MODEL_INVALID');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }

  if (src.identity_conflict === true) {
    pushUnique(reasonCodes, 'IDENTITY_CONFLICT');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  }
  if (Array.isArray(src.conflicts) && src.conflicts.length > 0) {
    pushUnique(reasonCodes, 'CONFLICTS_PRESENT');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  }
  if (src.pool_ambiguous === true) {
    pushUnique(reasonCodes, 'POOL_TARGET_AMBIGUOUS');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  }

  // Any supplied registration evidence must agree with the expected identity.
  // An absent field supplies no proof; this remains an advisory result only.
  for (const [label, record] of [['BINDING', src.binding], ['LEASE', src.lease], ['DISPATCH', src.dispatch]]) {
    if (record == null) continue;
    if (typeof record !== 'object' || Array.isArray(record) ||
        (record.task_id != null && record.task_id !== expectedTaskId) ||
        (record.task_token != null && record.task_token !== expectedTaskToken) ||
        (record.conversation_id != null && safeUuid(record.conversation_id) !== expectedConv) ||
        (record.generation_id != null && safeUuid(record.generation_id) !== expectedGen) ||
        (record.workspace != null && normWs(record.workspace) !== expectedWs) ||
        (record.expected_workspace != null && normWs(record.expected_workspace) !== expectedWs) ||
        (record.workspace_path != null && normWs(record.workspace_path) !== expectedWs)) {
      pushUnique(reasonCodes, label + '_IDENTITY_MISMATCH');
      return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
    }
  }
  if (!Number.isFinite(nowMs) || !Number.isFinite(notBeforeMs) || notBeforeMs > nowMs ||
      (src.not_after != null && (!Number.isFinite(notAfterMs) || notAfterMs < notBeforeMs))) {
    pushUnique(reasonCodes, 'OBSERVATION_WINDOW_INVALID');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }

  const priorCode = hasPriorSendRecord(src, {
    expectedTaskToken, expectedTaskId, expectedConv, expectedGen
  });
  if (priorCode) {
    pushUnique(reasonCodes, priorCode);
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_CONFLICT_OR_PRIOR_ACTION);
  }
  priorActionFree = true;

  const responses = Array.isArray(src.responses) ? src.responses : [];
  const hookResponses = responses.filter(r => r && r.hook_event_name === 'afterAgentResponse');
  const convResponses = hookResponses.filter(r => safeUuid(r.conversation_id) === expectedConv);
  exactResponses = convResponses.filter(r => safeUuid(r.generation_id) === expectedGen);

  if (exactResponses.length === 0) {
    pushUnique(reasonCodes, 'NATIVE_AFTER_AGENT_RESPONSE_MISSING');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE);
  }
  if (exactResponses.length > 1) {
    pushUnique(reasonCodes, 'NATIVE_AFTER_AGENT_RESPONSE_NOT_UNIQUE');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  }
  const otherGens = new Set(convResponses.map(r => safeUuid(r.generation_id)).filter(Boolean));
  if (otherGens.size > 1) {
    pushUnique(reasonCodes, 'MULTIPLE_GENERATIONS_IN_CONVERSATION');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  }

  const response = exactResponses[0];
  if (response.task_token !== undefined && response.task_token !== expectedTaskToken) {
    pushUnique(reasonCodes, 'RESPONSE_TASK_TOKEN_MISMATCH');
    status = MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH;
  }
  if (response.task_id !== undefined && response.task_id !== expectedTaskId) {
    pushUnique(reasonCodes, 'RESPONSE_TASK_ID_MISMATCH');
    status = MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH;
  }

  if (Array.isArray(response.workspace_roots)) {
    if (response.workspace_roots.length !== 1 || normWs(response.workspace_roots[0]) !== expectedWs) {
      pushUnique(reasonCodes, 'RESPONSE_WORKSPACE_MISMATCH');
      status = MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH;
    } else {
      workspaceVerified = true;
    }
  } else if (typeof response.workspace === 'string') {
    if (normWs(response.workspace) !== expectedWs) {
      pushUnique(reasonCodes, 'RESPONSE_WORKSPACE_MISMATCH');
      status = MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH;
    } else {
      workspaceVerified = true;
    }
  } else {
    pushUnique(reasonCodes, 'RESPONSE_WORKSPACE_MISSING');
    status = status || MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE;
  }

  if (status) return finish(status);

  if (!verifyTranscriptPath(response.transcript_path, expectedConv)) {
    pushUnique(reasonCodes, 'NATIVE_TRANSCRIPT_PATH_INVALID_OR_MISMATCH');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }
  transcriptPathVerified = true;

  const responseMs = parseMs(response.timestamp);
  if (!Number.isFinite(responseMs)) {
    pushUnique(reasonCodes, 'RESPONSE_TIMESTAMP_INVALID');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }
  if (Number.isFinite(nowMs) && responseMs > nowMs) {
    pushUnique(reasonCodes, 'RESPONSE_TIMESTAMP_IN_FUTURE');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }
  if (Number.isFinite(notBeforeMs) && responseMs < notBeforeMs) {
    pushUnique(reasonCodes, 'RESPONSE_BEFORE_ALLOWED_WINDOW');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }
  if (Number.isFinite(notAfterMs) && responseMs > notAfterMs) {
    pushUnique(reasonCodes, 'RESPONSE_AFTER_ALLOWED_WINDOW');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
  }

  if (hasExpectedModel) {
    observedModel = safeModel(response.model);
    if (!observedModel || observedModel !== expectedModel) {
      pushUnique(reasonCodes, 'MODEL_MISMATCH_OR_MISSING');
      return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
    }
    modelVerified = true;
  } else if (response.model !== undefined && response.model !== null && response.model !== '') {
    observedModel = safeModel(response.model);
    if (!observedModel) {
      pushUnique(reasonCodes, 'RESPONSE_MODEL_INVALID');
      return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
    }
    modelVerified = true;
  }

  const transcript = Array.isArray(src.transcript) ? src.transcript : [];
  for (let i = 0; i < transcript.length; i++) {
    const entry = transcript[i];
    if (!entry || entry.role !== 'user') continue;
    const text = extractUserText(entry);
    const kind = promptMatchKind(text, expectedPrompt);
    if (kind) userMatches.push({ index: i, entry, text, kind });
  }

  if (userMatches.length === 0) {
    pushUnique(reasonCodes, 'NATIVE_USER_TRANSCRIPT_PROMPT_MISSING');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_INSUFFICIENT_EVIDENCE);
  }
  if (userMatches.length > 1) {
    pushUnique(reasonCodes, 'NATIVE_USER_TRANSCRIPT_PROMPT_NOT_UNIQUE');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_NOT_UNIQUE);
  }

  const matchedUser = userMatches[0];
  promptKind = matchedUser.kind;

  if (matchedUser.entry.conversation_id !== undefined &&
      safeUuid(matchedUser.entry.conversation_id) !== expectedConv) {
    pushUnique(reasonCodes, 'USER_TRANSCRIPT_CONVERSATION_MISMATCH');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }
  if (matchedUser.entry.generation_id !== undefined &&
      safeUuid(matchedUser.entry.generation_id) !== expectedGen) {
    pushUnique(reasonCodes, 'USER_TRANSCRIPT_GENERATION_MISMATCH');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }
  if (matchedUser.entry.workspace !== undefined &&
      normWs(matchedUser.entry.workspace) !== expectedWs) {
    pushUnique(reasonCodes, 'USER_TRANSCRIPT_WORKSPACE_MISMATCH');
    return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_IDENTITY_MISMATCH);
  }

  if (matchedUser.entry.timestamp !== undefined && matchedUser.entry.timestamp !== null &&
      matchedUser.entry.timestamp !== '') {
    const userMs = parseMs(matchedUser.entry.timestamp);
    if (!Number.isFinite(userMs) || userMs > responseMs ||
        (Number.isFinite(nowMs) && userMs > nowMs) ||
        (Number.isFinite(notBeforeMs) && userMs < notBeforeMs)) {
      pushUnique(reasonCodes, 'USER_TRANSCRIPT_TIMESTAMP_INVALID');
      return finish(MANUAL_FIRST_SUBMIT_STATUSES.NO_MATCH_TIME_OR_MODEL_INVALID);
    }
  }
  timingVerified = true;

  evidenceSha = sha256Upper(JSON.stringify({
    task_id: expectedTaskId,
    task_token: expectedTaskToken,
    workspace_sha256: sha256Upper(expectedWs),
    conversation_id: expectedConv,
    generation_id: expectedGen,
    response_timestamp: new Date(responseMs).toISOString(),
    response_model: observedModel,
    transcript_path: response.transcript_path,
    prompt_match_kind: promptKind,
    prompt_sha256: sha256Upper(expectedPrompt)
  }));
  pushUnique(reasonCodes, 'ADVISORY_NATIVE_MATCH_NO_AUTHORITY');
  return finish(MANUAL_FIRST_SUBMIT_STATUSES.ADVISORY_MATCH);
}

module.exports = {
  EXTERNAL_ACTION_CONTRACT_ID,
  EXTERNAL_ACTION_STATES,
  MANUAL_FIRST_SUBMIT_CONTRACT_ID,
  MANUAL_FIRST_SUBMIT_STATUSES,
  summarizeExternalAction,
  evaluateManualFirstSubmit
};
