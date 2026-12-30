'use strict';
// Append-only approval for explicitly scoped files already dirty at the original freeze.
const fs = require('node:fs');
const path = require('node:path');
const scope = require('./derived-build-scope-store.js');
const { checkBoundedFile } = require('../core/scope-policy.js');

function check(value, code) { if (!value) throw Error(code); }
function proofPath(root, token) {
  return scope.frozenPath(root, token).replace(/\.json$/, '.existing-scope-approval.json');
}
function describe(base, paths) {
  check(Array.isArray(paths) && paths.length > 0 && new Set(paths.map(p => String(p).toLowerCase())).size === paths.length &&
    paths.every(p => checkBoundedFile(p) === p), 'EXISTING_SCOPE_PATHS_INVALID');
  const dirty = new Map(base.dirty.map(x => [x.path, x.sha256]));
  const entries = paths.filter(p => dirty.has(p)).sort().map(p => ({ path: p, sha256: dirty.get(p) }));
  check(entries.length && entries.every(x => /^[A-F0-9]{64}$/.test(x.sha256)), 'EXISTING_SCOPE_NO_VERIFIABLE_FILES');
  return { entries, sha256: scope.hash(JSON.stringify(entries)) };
}
function expectedProof(base, paths, facts) {
  const selected = describe(base, paths);
  check(facts && typeof facts.task_id === 'string' && typeof facts.task_token === 'string' &&
    typeof facts.workspace === 'string' && typeof facts.plan_token === 'string' &&
    typeof facts.conversation_id === 'string' && typeof facts.local_invocation_id === 'string' &&
    /^[0-9a-f]{40}$/i.test(base.head) &&
    ['base_sha256','plan_sha256','review_sha256','collection_sha256'].every(k => /^[A-F0-9]{64}$/.test(facts[k] || '')),
  'EXISTING_SCOPE_BINDING_INVALID');
  return { schema_version: 1, authorization: 'CONTROLLER_REVIEWED_FROZEN_EXISTING_SCOPE',
    task_id: facts.task_id, task_token: facts.task_token, workspace: path.resolve(facts.workspace),
    plan_token: facts.plan_token, conversation_id: facts.conversation_id, local_invocation_id: facts.local_invocation_id,
    generation_id: facts.generation_id ?? null, base_head: base.head, base_sha256: facts.base_sha256, plan_sha256: facts.plan_sha256,
    review_sha256: facts.review_sha256, collection_sha256: facts.collection_sha256,
    allowed_scope_sha256: scope.hash(JSON.stringify(paths)), scope_sha256: selected.sha256, entries: selected.entries };
}
function verifyUnchanged(base, workspace) {
  const current = scope.baseline(workspace);
  check(current.head === base.head && JSON.stringify(current.dirty) === JSON.stringify(base.dirty),
    'EXISTING_SCOPE_BASE_CHANGED');
}
function readApproval(root, token, base, paths, facts) {
  const file = proofPath(root, token);
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 100000, 'EXISTING_SCOPE_APPROVAL_INVALID');
  const actual = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(JSON.stringify(actual) === JSON.stringify(expectedProof(base, paths, facts)), 'EXISTING_SCOPE_APPROVAL_MISMATCH');
  verifyUnchanged(base, facts.workspace);
  return actual;
}
function approve(root, token, base, paths, facts, scopeSha) {
  const proof = expectedProof(base, paths, facts);
  check(proof.task_token === token && proof.scope_sha256 === scopeSha, 'EXISTING_SCOPE_REVIEW_HASH_MISMATCH');
  verifyUnchanged(base, facts.workspace);
  scope.verifyBase(facts.workspace, base, paths.map(p => ({path:p, intent:fs.existsSync(scope.safeFile(facts.workspace,p)) ? 'MODIFY' : 'ADD'})), null,
    { inheritedArtifacts: proof.entries.map(x => ({...x, intent:'MODIFY'})) });
  const file = proofPath(root, token);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(proof, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return proof;
}
module.exports = { describe, readApproval, approve, proofPath, verifyUnchanged };
