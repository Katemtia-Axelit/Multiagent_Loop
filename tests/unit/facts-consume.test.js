'use strict';
/**
 * facts-consume.test.js
 *
 * Covers the READ-ONLY consumption of the shared fact store by the
 * routing layer.
 *
 * The acceptance criterion the plan names: before routing, a DISPUTED fact
 * must produce a clarification question.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const factsConsume = require('../../src/routing/facts-consume.js');
const factsReport = require('../../src/collect/facts-report.js');
const factsCommit = require('../../src/control/facts-commit.js');
const facts = require('../../src/core/facts.js');

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'facts_consume_test_'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function proposal(overrides) {
  return Object.assign({
    subject_key: 'module:core/paths',
    statement: 'src/core/paths.js is the only source of truth for paths.',
    authority: 'code',
    source_refs: [{ type: 'file', path: 'src/core/paths.js' }]
  }, overrides || {});
}

test('a DISPUTED fact produces a clarification question', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  factsCommit.commitFact({
    dataRoot: root,
    proposal: proposal({ statement: 'A contradicting claim about where paths live.' }),
    raisedBy: 'agent'
  });

  const result = factsConsume.clarificationQuestions({
    dataRoot: root,
    subjectKeys: ['module:core/paths']
  });
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].reason, 'FACT_DISPUTED');
  assert.match(result.questions[0].question, /disputed/);
});

test('a VERIFIED fact produces no clarification question', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  const result = factsConsume.clarificationQuestions({
    dataRoot: root,
    subjectKeys: ['module:core/paths']
  });
  assert.equal(result.questions.length, 0);
});

test('a dispute about another subject does not block this task', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  factsCommit.commitFact({
    dataRoot: root,
    proposal: proposal({ statement: 'A contradicting claim about something else entirely.' }),
    raisedBy: 'agent'
  });
  const result = factsConsume.clarificationQuestions({
    dataRoot: root,
    subjectKeys: ['module:core/other']
  });
  assert.equal(result.questions.length, 0);
});

test('the VERIFIED constraints of a scope are visible to the router', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  const result = factsConsume.constraintsFor({
    dataRoot: root,
    subjectKeys: ['module:core/paths']
  });
  assert.equal(result.constraints.length, 1);
  assert.equal(result.constraints[0].authority, 'code');
});

test('a DISPUTED fact is not offered as a constraint', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  factsCommit.commitFact({
    dataRoot: root,
    proposal: proposal({ statement: 'A contradicting claim about where paths live.' }),
    raisedBy: 'agent'
  });
  const result = factsConsume.constraintsFor({
    dataRoot: root,
    subjectKeys: ['module:core/paths']
  });
  assert.equal(result.constraints.length, 1);
});

test('the scope subjects are derived from the scope', () => {
  assert.deepEqual(
    factsConsume.scopeSubjects({ kind: 'files', files: ['src/core/paths.js'] }),
    ['module:src/core']
  );
});

test('a module scope yields its module subjects', () => {
  assert.deepEqual(
    factsConsume.scopeSubjects({ kind: 'module', modules: [{ root: 'src/core' }] }),
    ['module:src/core']
  );
});

test('the store health reports its size', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  const health = factsConsume.storeHealth(root);
  assert.equal(health.fileCount, 1);
  assert.equal(health.ok, true);
});

test('the store size limits are enforced', () => {
  const verdict = facts.checkStoreLimits({ fileCount: facts.MAX_FACT_FILES + 1 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'FACT_STORE_FILE_LIMIT_EXCEEDED');
});

test('the single-file size limit is enforced', () => {
  const verdict = facts.checkStoreLimits({ byteSize: facts.MAX_FACT_FILE_BYTES + 1 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'FACT_FILE_SIZE_LIMIT_EXCEEDED');
});

test('the read-only report lists the store by status', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  factsCommit.commitFact({
    dataRoot: root,
    proposal: proposal({ statement: 'A contradicting claim about where paths live.' }),
    raisedBy: 'agent'
  });
  const report = factsReport.report({ dataRoot: root });
  assert.equal(report.total, 2);
  assert.equal(report.by_status.VERIFIED, 1);
  assert.equal(report.by_status.DISPUTED, 1);
  assert.deepEqual(report.disputed_subjects, ['module:core/paths']);
});

test('the report writes nothing', (t) => {
  const root = makeRoot(t);
  factsCommit.commitFact({ dataRoot: root, proposal: proposal(), raisedBy: 'controller' });
  const before = fs.readdirSync(path.join(root, 'facts')).sort();
  factsReport.report({ dataRoot: root });
  const after = fs.readdirSync(path.join(root, 'facts')).sort();
  assert.deepEqual(after, before);
});

test('the collect layer does not depend on the routing layer', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'collect', 'facts-report.js'), 'utf8');
  assert.ok(!/require\([^)]*routing/.test(source));
});
