'use strict';
/**
 * facts-report.js
 * ---------------------------------------------------------------------------
 * Collect layer: a READ-ONLY view of the shared fact store.
 *
 * The report answers "what does this system currently believe, and what
 * is still disputed?". It writes nothing.
 *
 * This module is `collect`. See PLAN_MULTIAGENT_LOOP.md §3.2.4.
 */

const facts = require('../core/facts.js');

/**
 * Build the fact report.
 *
 * @param {object} params {dataRoot, subjectKeys}
 * @returns {object}
 */
function report(params) {
  const p = params || {};
  const loaded = facts.readStore(p.dataRoot);
  const subjects = new Set(Array.isArray(p.subjectKeys) ? p.subjectKeys : []);

  const records = loaded.facts
    .filter((f) => !subjects.size || subjects.has(f.subject_key))
    .map((f) => ({
      fact_id: f.fact_id,
      subject_key: f.subject_key,
      statement: f.statement,
      status: f.status,
      authority: f.authority,
      raised_by: f.raised_by || null,
      raised_at: f.raised_at || null
    }));

  const byStatus = {};
  for (const fact of records) {
    byStatus[fact.status] = (byStatus[fact.status] || 0) + 1;
  }

  const disputedSubjects = Array.from(new Set(
    records.filter((f) => f.status === 'DISPUTED').map((f) => f.subject_key)
  ));

  return {
    total: records.length,
    by_status: byStatus,
    disputed_subjects: disputedSubjects,
    facts: records,
    issues: loaded.issues
  };
}

/**
 * The disputed subjects of a store.
 * @param {string} dataRoot
 * @returns {string[]}
 */
function disputedSubjects(dataRoot) {
  return facts.readStore(dataRoot).facts
    .filter((f) => f.status === 'DISPUTED')
    .map((f) => f.subject_key);
}

module.exports = {
  report,
  disputedSubjects
};
