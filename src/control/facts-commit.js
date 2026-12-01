'use strict';
/**
 * facts-commit.js
 * ---------------------------------------------------------------------------
 * Control layer: the SINGLE WRITER of the shared fact store.
 *
 * Only this module writes to `facts/`. Agents submit structured
 * proposals; this module validates them, resolves them against the store
 * and persists the outcome. Letting agents write there directly would
 * turn the shared knowledge base into a second junk drawer - which is
 * exactly what the store was created to prevent.
 *
 * The authority ladder is code > test > doc > agent_claim. An agent
 * claim never overrides the code. A conflict is never auto-resolved by
 * recency: it is marked DISPUTED and left for a human.
 *
 * This module is `control`. See PLAN_MULTIAGENT_LOOP.md §3.1 and §4.6.
 */

const fs = require('node:fs');
const path = require('node:path');

const facts = require('../core/facts.js');

/**
 * The facts directory of a data root.
 * @param {string} dataRoot
 * @returns {string}
 */
function factsDir(dataRoot) {
  return path.join(dataRoot, 'facts');
}

/**
 * Load every fact in a store.
 *
 * @param {string} dataRoot
 * @returns {{facts:Array<object>, issues:string[]}}
 */
function loadFacts(dataRoot) {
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
    const file = path.join(dir, name);
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      out.push(Object.assign({ _file: file }, record));
    } catch (error) {
      issues.push('FACT_FILE_UNREADABLE:' + name);
    }
  }
  return { facts: out, issues };
}

/**
 * Find the fact on record for a subject.
 *
 * @param {Array<object>} records
 * @param {string} subjectKey
 * @returns {object|null} the most authoritative VERIFIED fact for the subject
 */
function findBySubject(records, subjectKey) {
  const matches = records.filter((r) => r.subject_key === subjectKey && r.status === 'VERIFIED');
  if (!matches.length) return null;
  // The highest authority wins; ties go to the most recent.
  matches.sort((a, b) => {
    const rank = facts.authorityRank(b) - facts.authorityRank(a);
    if (rank !== 0) return rank;
    return String(b.raised_at || '').localeCompare(String(a.raised_at || ''));
  });
  return matches[0];
}

/**
 * Commit a fact proposal.
 *
 * This is the only function in the repository that writes to `facts/`.
 *
 * @param {object} params {
 *   dataRoot: string,
 *   proposal: object,     the candidate fact
 *   raisedBy: string,
 *   round: number,
 * }
 * @returns {{ok:boolean, reason:string, fact:object|null,
 *            conflict:object|null, event:object|null}}
 */
function commitFact(params) {
  const p = params || {};
  if (!p.dataRoot) throw new Error('FACTS_DATA_ROOT_REQUIRED');

  const draft = facts.buildFact(Object.assign({}, p.proposal, {
    raised_by: p.raisedBy || p.proposal?.raised_by || null,
    raised_at_round: Number.isInteger(p.round) ? p.round : null
  }));

  const admission = facts.isAdmissible(draft);
  if (!admission.admissible) {
    return { ok: false, reason: admission.reason, fact: null, conflict: null, event: null };
  }

  const loaded = loadFacts(p.dataRoot);
  const existing = findBySubject(loaded.facts, draft.subject_key);
  const verdict = facts.evaluateIncoming(draft, existing);

  const factId = draft.fact_id || ('FACT_' + hashId(draft.subject_key + '|' + draft.statement + '|' + draft.raised_at));

  if (verdict.action === 'DUPLICATE') {
    return {
      ok: true,
      reason: verdict.reason,
      fact: existing,
      conflict: null,
      event: null
    };
  }

  const record = Object.assign({}, draft, {
    fact_id: factId,
    status: verdict.status
  });

  // Enforce store file count and single-file size limits before writing
  // (FACTS_GOVERNANCE.md §7).
  const serialized = JSON.stringify(record, null, 2) + '\n';
  const projectedFileCount = verdict.action === 'REPLACE'
    ? loaded.facts.length
    : loaded.facts.length + 1;
  const limitCheck = facts.checkStoreLimits({
    fileCount: projectedFileCount,
    byteSize: Buffer.byteLength(serialized, 'utf8')
  });
  if (!limitCheck.ok) {
    return { ok: false, reason: limitCheck.reason, fact: null, conflict: null, event: null };
  }

  if (verdict.action === 'SUPERSEDE' && existing && existing.fact_id) {
    // The old fact is NOT deleted: it turns SUPERSEDED and keeps the audit
    // chain intact.
    const superseded = Object.assign({}, existing, {
      status: 'SUPERSEDED',
      superseded_by: factId
    });
    delete superseded._file;
    writeFact(p.dataRoot, superseded);
    record.supersedes = (record.supersedes || []).concat([existing.fact_id]);
  }

  writeFact(p.dataRoot, record);

  let conflict = null;
  let event = null;
  if (verdict.action === 'CONFLICT') {
    conflict = {
      subject_key: draft.subject_key,
      existing_fact_id: existing ? existing.fact_id : null,
      incoming_fact_id: factId,
      reason: verdict.reason
    };
    event = {
      event_type: 'FACT_CONFLICT',
      subject_key: draft.subject_key,
      fact_id: factId,
      at: record.raised_at
    };
  }

  return {
    ok: true,
    reason: verdict.reason,
    fact: record,
    conflict,
    event
  };
}

/**
 * Adjudicate a conflict explicitly.
 *
 * @param {object} params {dataRoot, subject_key, winnerFactId, loserFactIds, adjudicatedBy, reason}
 * @returns {object} the adjudication record
 */
function adjudicateConflict(params) {
  const p = params || {};
  const adjudication = facts.adjudicate(p);
  const loaded = loadFacts(p.dataRoot);
  const adjudicatedAt = adjudication.adjudicated_at || new Date().toISOString();
  for (const loser of adjudication.losers) {
    const record = loaded.facts.find((r) => r.fact_id === loser.fact_id);
    if (!record) continue;
    const copy = Object.assign({}, record, {
      status: 'REJECTED',
      adjudicated_by: adjudication.adjudicated_by,
      adjudicated_at: adjudicatedAt
    });
    delete copy._file;
    writeFact(p.dataRoot, copy);
  }
  const winner = loaded.facts.find((r) => r.fact_id === adjudication.winner.fact_id);
  if (winner) {
    const copy = Object.assign({}, winner, {
      status: 'VERIFIED',
      adjudicated_by: adjudication.adjudicated_by,
      adjudicated_at: adjudicatedAt
    });
    delete copy._file;
    writeFact(p.dataRoot, copy);
  }
  return adjudication;
}

/**
 * Write one fact record to the store.
 * @private
 */
function writeFact(dataRoot, record) {
  const dir = factsDir(dataRoot);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, facts.factFileName(record.subject_key, record.fact_id));
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
}

/** A short stable id from a string. */
function hashId(value) {
  return require('node:crypto').createHash('sha256').update(value).digest('hex').slice(0, 12).toUpperCase();
}

/**
 * The store's health: file count and worst file size.
 * @param {string} dataRoot
 * @returns {{fileCount:number, maxBytes:number, ok:boolean, reason:string}}
 */
function storeStatus(dataRoot) {
  const loaded = loadFacts(dataRoot);
  let maxBytes = 0;
  for (const record of loaded.facts) {
    try {
      const size = fs.statSync(record._file).size;
      if (size > maxBytes) maxBytes = size;
    } catch {
      // A file that vanished between read and stat simply does not count.
    }
  }
  const verdict = facts.checkStoreLimits({ fileCount: loaded.facts.length, byteSize: maxBytes });
  return {
    fileCount: loaded.facts.length,
    maxBytes,
    ok: verdict.ok,
    reason: verdict.reason
  };
}

module.exports = {
  factsDir,
  loadFacts,
  findBySubject,
  commitFact,
  adjudicateConflict,
  storeStatus
};
