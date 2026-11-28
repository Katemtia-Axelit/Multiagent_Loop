'use strict';
/**
 * facts-consume.js
 * ---------------------------------------------------------------------------
 * Routing layer: READING the shared fact store to pre-empt conflicts.
 *
 * The routing layer CONSUMES facts; it never writes them. Reading a
 * DISPUTED fact before dispatching is what turns "two agents disagreed
 * last time" into "the third agent is asked to clarify" instead of
 * "the third agent repeats the disagreement".
 *
 * The consumption is READ-ONLY. The store is opened for reading only; the
 * single writer remains `control/facts-commit.js`.
 *
 * This module is `routing`. See PLAN_MULTIAGENT_LOOP.md §3.2.4.
 */

const facts = require('../core/facts.js');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Read every fact from a store.
 *
 * The store reader lives in `core` so that the routing layer and the
 * collect layer can both read it without one depending on the other.
 *
 * @param {string} dataRoot
 * @returns {{facts:Array<object>, issues:string[]}}
 */
function readStore(dataRoot) {
  return facts.readStore(dataRoot);
}

/**
 * The facts that touch a subject key.
 *
 * @param {Array<object>} store
 * @param {string} subjectKey
 * @returns {Array<object>}
 */
function bySubject(store, subjectKey) {
  return store.filter((f) => f.subject_key === subjectKey);
}

/**
 * The facts that are currently DISPUTED.
 *
 * @param {Array<object>} store
 * @returns {Array<object>}
 */
function disputed(store) {
  return store.filter((f) => f.status === 'DISPUTED');
}

/**
 * The clarification questions a routing decision must carry.
 *
 * A DISPUTED fact is an unresolved disagreement about a subject. If the
 * task touches that subject, the routing decision must surface the
 * question - not silently pick a side.
 *
 * @param {object} params {dataRoot, subjectKeys}
 * @returns {{questions:Array<object>, disputed_count:number, issues:string[]}}
 */
function clarificationQuestions(params) {
  const p = params || {};
  const loaded = readStore(p.dataRoot);
  const subjects = new Set(Array.isArray(p.subjectKeys) ? p.subjectKeys : []);
  const questions = [];

  for (const fact of disputed(loaded.facts)) {
    if (subjects.size && !subjects.has(fact.subject_key)) continue;
    questions.push({
      subject_key: fact.subject_key,
      question: 'The shared fact "' + fact.subject_key + '" is disputed: ' + fact.statement,
      fact_id: fact.fact_id,
      status: fact.status,
      reason: 'FACT_DISPUTED'
    });
  }
  return { questions, disputed_count: disputed(loaded.facts).length, issues: loaded.issues };
}

/**
 * The facts that constrain a scope.
 *
 * A VERIFIED fact about a module boundary is a constraint the routing
 * layer must not contradict.
 *
 * @param {object} params {dataRoot, subjectKeys}
 * @returns {{constraints:Array<object>, issues:string[]}}
 */
function constraintsFor(params) {
  const p = params || {};
  const loaded = readStore(p.dataRoot);
  const subjects = new Set(Array.isArray(p.subjectKeys) ? p.subjectKeys : []);
  const constraints = [];
  for (const fact of loaded.facts) {
    if (fact.status !== 'VERIFIED') continue;
    if (subjects.size && !subjects.has(fact.subject_key)) continue;
    constraints.push({
      subject_key: fact.subject_key,
      statement: fact.statement,
      authority: fact.authority,
      fact_id: fact.fact_id
    });
  }
  return { constraints, issues: loaded.issues };
}

/**
 * The store's size verdict.
 *
 * @param {string} dataRoot
 * @returns {{ok:boolean, reason:string, fileCount:number, maxBytes:number}}
 */
function storeHealth(dataRoot) {
  const dir = path.join(dataRoot, 'facts');
  let entries = [];
  try {
    entries = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, reason: 'WITHIN_LIMITS', fileCount: 0, maxBytes: 0 };
    throw error;
  }
  let maxBytes = 0;
  for (const name of entries) {
    try {
      const size = fs.statSync(path.join(dir, name)).size;
      if (size > maxBytes) maxBytes = size;
    } catch {
      // A file that vanished between read and stat does not count.
    }
  }
  const verdict = facts.checkStoreLimits({ fileCount: entries.length, byteSize: maxBytes });
  return { ok: verdict.ok, reason: verdict.reason, fileCount: entries.length, maxBytes };
}

/**
 * The subject keys of a scope.
 *
 * The scope is the set of files the task may touch; the subject keys are
 * the modules they live in.
 *
 * @param {object} scope
 * @returns {string[]}
 */
function scopeSubjects(scope) {
  const out = new Set();
  if (!scope) return [];
  if (scope.kind === 'module') {
    for (const entry of scope.modules || []) {
      if (entry && entry.root) out.add('module:' + entry.root);
    }
    return Array.from(out);
  }
  for (const file of scope.files || []) {
    const parts = String(file).split('/');
    if (parts.length >= 2) out.add('module:' + parts.slice(0, 2).join('/'));
    else if (parts.length === 1) out.add('module:' + parts[0]);
  }
  return Array.from(out);
}

module.exports = {
  readStore,
  bySubject,
  disputed,
  clarificationQuestions,
  constraintsFor,
  storeHealth,
  scopeSubjects
};
