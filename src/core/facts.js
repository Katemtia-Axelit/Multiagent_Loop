'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * facts.js
 * ---------------------------------------------------------------------------
 * The shared-fact record model and its conflict rules.
 *
 * Facts are the mechanism by which knowledge survives across tasks. Two
 * properties keep them from degenerating into a second junk drawer:
 *
 *   1. ADMISSION: only facts that are reusable across tasks are admitted.
 *      Module boundaries, ownership, invariants, settled decisions.
 *   2. SINGLE WRITER: only the control layer writes `facts/`. Agents
 *      submit structured proposals; the control layer validates them.
 *
 * Conflicts are NOT auto-resolved by recency. They are resolved by
 * AUTHORITY: code beats test beats doc beats agent_claim. An agent claim
 * can never override what the code says.
 *
 * This module is `core`: pure functions over fact records.
 * See PLAN_MULTIAGENT_LOOP.md §3.2.4 and §4.6.
 */

/** The lifecycle status of a fact. */
const STATUSES = ['VERIFIED', 'DISPUTED', 'REJECTED', 'SUPERSEDED'];

/**
 * The authority ladder. Highest first: `code` beats `test` beats `doc`
 * beats `agent_claim`. An agent claim can never override what the code
 * says. The rank of a fact is the distance from the END of this list.
 */
const AUTHORITIES = ['code', 'test', 'doc', 'agent_claim'];

/** Facts whose source references must resolve to something real. */
const SOURCE_TYPES = ['file', 'task', 'collection', 'review', 'decision'];

/** Admission limits. */
const MAX_FACT_FILES = 500;
const MAX_FACT_FILE_BYTES = 16 * 1024;

/**
 * The facts directory of a data root.
 *
 * The path lives here so that the reader, the writer and every consumer
 * resolve it the same way. The directory is EXTERNAL to the repository.
 *
 * @param {string} dataRoot
 * @returns {string}
 */
function factsDir(dataRoot) {
  return path.join(dataRoot, 'facts');
}

/**
 * Read every fact in a store. READ-ONLY.
 *
 * @param {string} dataRoot
 * @returns {{facts:Array<object>, issues:string[]}}
 */
function readStore(dataRoot) {
  const dir = factsDir(dataRoot);
  const out = [];
  const issues = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return { facts: [], issues: [] };
    throw error;
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      issues.push('FACT_FILE_UNREADABLE:' + name);
    }
  }
  return { facts: out, issues };
}

/**
 * A fact is admissible only when it is reusable across tasks.
 * The admitted subjects are module boundaries, ownership, invariants and
 * settled decisions. Everything else is task-local and belongs in the
 * task record, not in the shared fact store.
 */
const ADMISSIBLE_SUBJECT_PATTERNS = [
  /^module:/,
  /^ownership:/,
  /^invariant:/,
  /^decision:/
];

/**
 * Is this proposal admissible into the shared fact store?
 *
 * @param {object} fact a candidate fact
 * @returns {{admissible:boolean, reason:string}}
 */
function isAdmissible(fact) {
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) {
    return { admissible: false, reason: 'FACT_NOT_AN_OBJECT' };
  }
  if (!fact.subject_key || typeof fact.subject_key !== 'string') {
    return { admissible: false, reason: 'FACT_SUBJECT_KEY_REQUIRED' };
  }
  if (!ADMISSIBLE_SUBJECT_PATTERNS.some((re) => re.test(fact.subject_key))) {
    return { admissible: false, reason: 'FACT_SUBJECT_NOT_CROSS_TASK' };
  }
  if (typeof fact.statement !== 'string' || fact.statement.trim().length < 8) {
    return { admissible: false, reason: 'FACT_STATEMENT_TOO_SHORT' };
  }
  if (!AUTHORITIES.includes(fact.authority)) {
    return { admissible: false, reason: 'FACT_AUTHORITY_INVALID' };
  }
  if (!Array.isArray(fact.source_refs) || fact.source_refs.length === 0) {
    return { admissible: false, reason: 'FACT_SOURCE_REFS_REQUIRED' };
  }
  for (const ref of fact.source_refs) {
    if (!ref || typeof ref !== 'object') return { admissible: false, reason: 'FACT_SOURCE_REF_INVALID' };
    if (!SOURCE_TYPES.includes(ref.type)) return { admissible: false, reason: 'FACT_SOURCE_TYPE_INVALID' };
    if (ref.type === 'file' && (typeof ref.path !== 'string' || !ref.path.trim())) {
      return { admissible: false, reason: 'FACT_SOURCE_REF_PATH_REQUIRED' };
    }
  }
  return { admissible: true, reason: 'FACT_ADMISSIBLE' };
}

/**
 * The authority rank of a fact. Higher wins.
 *
 * `AUTHORITIES` is ordered weakest-first for readability, so the rank is
 * the distance from the END of the list: `code` ranks highest and
 * `agent_claim` ranks lowest.
 *
 * @param {object} fact
 * @returns {number}
 */
function authorityRank(fact) {
  const index = AUTHORITIES.indexOf(fact && fact.authority);
  return index === -1 ? -1 : AUTHORITIES.length - index;
}

/**
 * Does one fact override another?
 *
 * Authority decides. Within the same authority, the newer statement wins
 * only when the older one explicitly supersedes it.
 *
 * @param {object} candidate the incoming fact
 * @param {object} existing  the fact already on record
 * @returns {{overrides:boolean, reason:string}}
 */
function overrides(candidate, existing) {
  if (!existing) return { overrides: true, reason: 'NO_EXISTING_FACT' };
  const a = authorityRank(candidate);
  const b = authorityRank(existing);
  if (a > b) return { overrides: true, reason: 'HIGHER_AUTHORITY' };
  if (a < b) return { overrides: false, reason: 'LOWER_AUTHORITY' };
  if (Array.isArray(candidate.supersedes) && candidate.supersedes.includes(existing.fact_id)) {
    return { overrides: true, reason: 'EXPLICIT_SUPERSEDE' };
  }
  return { overrides: false, reason: 'EQUAL_AUTHORITY_NO_SUPERSEDE' };
}

/**
 * Decide what happens when a new fact arrives for a subject that already
 * has one.
 *
 * The rule: two mutually exclusive statements that are BOTH VERIFIED is a
 * CONFLICT. The new fact is marked DISPUTED and the old fact is left
 * untouched. Nothing is auto-adjudicated.
 *
 * @param {object} candidate the incoming fact
 * @param {object} existing  the fact on record for the same subject
 * @returns {{action:string, status:string, event:string|null, reason:string}}
 */
function evaluateIncoming(candidate, existing) {
  if (!existing) {
    return { action: 'INSERT', status: 'VERIFIED', event: null, reason: 'FIRST_FACT_FOR_SUBJECT' };
  }
  if (existing.status === 'SUPERSEDED') {
    return { action: 'INSERT', status: 'VERIFIED', event: null, reason: 'PREVIOUS_FACT_SUPERSEDED' };
  }
  if (existing.status === 'REJECTED') {
    return { action: 'INSERT', status: 'VERIFIED', event: null, reason: 'PREVIOUS_FACT_REJECTED' };
  }
  if (normalizeStatement(candidate.statement) === normalizeStatement(existing.statement)) {
    // Same statement: the higher-authority record wins, otherwise keep the
    // existing one and treat this as a duplicate.
    const verdict = overrides(candidate, existing);
    if (verdict.overrides) {
      return { action: 'REPLACE', status: 'VERIFIED', event: null, reason: verdict.reason };
    }
    return { action: 'DUPLICATE', status: existing.status, event: null, reason: verdict.reason };
  }

  // Mutually exclusive statements.
  const verdict = overrides(candidate, existing);
  if (verdict.overrides) {
    return {
      action: 'SUPERSEDE',
      status: 'VERIFIED',
      event: 'FACT_SUPERSEDED',
      reason: verdict.reason
    };
  }
  return {
    action: 'CONFLICT',
    status: 'DISPUTED',
    event: 'FACT_CONFLICT',
    reason: verdict.reason
  };
}

/** Normalize a statement for comparison: whitespace and case folded. */
function normalizeStatement(statement) {
  return String(statement || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Adjudicate a conflict, explicitly. A human or the control layer does
 * this, and the decision is recorded.
 *
 * @param {object} params {subject_key, winnerFactId, loserFactIds, adjudicatedBy, reason}
 * @returns {{adjudications:Array}}
 */
function adjudicate(params) {
  const p = params || {};
  if (!p.subject_key) throw new Error('FACT_ADJUDICATION_SUBJECT_REQUIRED');
  if (!p.winnerFactId) throw new Error('FACT_ADJUDICATION_WINNER_REQUIRED');
  if (!p.adjudicatedBy) throw new Error('FACT_ADJUDICATION_ACTOR_REQUIRED');
  const at = new Date().toISOString();
  const loserFactIds = Array.isArray(p.loserFactIds) ? p.loserFactIds : [];
  return {
    subject_key: p.subject_key,
    adjudicated_by: p.adjudicatedBy,
    adjudicated_at: at,
    reason: p.reason || '',
    winner: { fact_id: p.winnerFactId, status: 'VERIFIED' },
    losers: loserFactIds.map((id) => ({ fact_id: id, status: 'REJECTED' }))
  };
}

/**
 * Build a fact record with its defaults filled in.
 * @param {object} draft
 * @returns {object}
 */
function buildFact(draft) {
  const d = draft || {};
  return {
    schema_version: 1,
    fact_id: d.fact_id || null,
    subject_key: d.subject_key || null,
    statement: d.statement || '',
    status: d.status || 'VERIFIED',
    authority: d.authority || 'agent_claim',
    source_refs: Array.isArray(d.source_refs) ? d.source_refs.slice() : [],
    raised_by: d.raised_by || null,
    raised_at_round: Number.isInteger(d.raised_at_round) ? d.raised_at_round : null,
    raised_at: d.raised_at || new Date().toISOString(),
    supersedes: Array.isArray(d.supersedes) ? d.supersedes.slice() : [],
    adjudicated_by: d.adjudicated_by || null,
    adjudicated_at: d.adjudicated_at || null
  };
}

/**
 * The file name a fact is stored under.
 * @param {string} subjectKey
 * @param {string} factId
 * @returns {string}
 */
function factFileName(subjectKey, factId) {
  const slug = String(subjectKey || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const id = String(factId || '').replace(/[^A-Za-z0-9_-]/g, '');
  return slug + '__' + id + '.json';
}

/**
 * The admission gate for the whole store.
 * @param {object} params {fileCount, byteSize}
 * @returns {{ok:boolean, reason:string}}
 */
function checkStoreLimits(params) {
  const p = params || {};
  if (Number.isInteger(p.fileCount) && p.fileCount > MAX_FACT_FILES) {
    return { ok: false, reason: 'FACT_STORE_FILE_LIMIT_EXCEEDED' };
  }
  if (Number.isInteger(p.byteSize) && p.byteSize > MAX_FACT_FILE_BYTES) {
    return { ok: false, reason: 'FACT_FILE_SIZE_LIMIT_EXCEEDED' };
  }
  return { ok: true, reason: 'WITHIN_LIMITS' };
}

module.exports = {
  STATUSES,
  AUTHORITIES,
  SOURCE_TYPES,
  ADMISSIBLE_SUBJECT_PATTERNS,
  MAX_FACT_FILES,
  MAX_FACT_FILE_BYTES,
  isAdmissible,
  authorityRank,
  overrides,
  evaluateIncoming,
  normalizeStatement,
  adjudicate,
  buildFact,
  factFileName,
  checkStoreLimits,
  readStore,
  factsDir
};
