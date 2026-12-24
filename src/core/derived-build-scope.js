'use strict';

// Plan proposals are untrusted. Only a reviewed, frozen proposal can authorize Build.
const crypto = require('node:crypto');
const { checkBoundedFile, moduleAllows, MAX_WRITE_SCOPE_FILES } = require('./scope-policy.js');

const hash = value => crypto.createHash('sha256').update(value).digest('hex').toUpperCase();
const fail = code => { throw Error(code); };
const check = (condition, code) => { if (!condition) fail(code); };
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === expected.slice().sort().join(',');
const boundedText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 600;
const denyPath = value => typeof value === 'string' && value.length > 0 && value.length <= 190 &&
  !/[\\:*?]/.test(value) && value.split('/').every(x => x && x !== '.' && x !== '..');

function validatePolicy(policy) {
  check(keys(policy, ['kind', 'modules', 'forbidden_paths']) && policy.kind === 'DERIVED_PLAN_V1', 'DERIVED_SCOPE_POLICY_INVALID');
  check(Array.isArray(policy.modules) && policy.modules.length > 0 && policy.modules.length <= 16 &&
    policy.modules.every(root => checkBoundedFile(root) === root), 'DERIVED_SCOPE_MODULE_INVALID');
  check(Array.isArray(policy.forbidden_paths) && policy.forbidden_paths.length <= 32 &&
    policy.forbidden_paths.every(denyPath), 'DERIVED_SCOPE_FORBIDDEN_INVALID');
  check(new Set(policy.modules.map(x => x.toLowerCase())).size === policy.modules.length &&
    new Set(policy.forbidden_paths.map(x => x.toLowerCase())).size === policy.forbidden_paths.length,
  'DERIVED_SCOPE_POLICY_DUPLICATE');
  return policy;
}

function parseProposal(text, policy) {
  validatePolicy(policy);
  // Exactly one fenced block is required. It is part of the immutable Plan artifact.
  const blocks = [...text.matchAll(/^```build-scope-proposal-v1\r?\n([\s\S]*?)^```\s*$/gm)];
  check(blocks.length === 1 && blocks[0][1].length <= 50000, 'DERIVED_SCOPE_PROPOSAL_NOT_UNIQUE');
  let p;
  try { p = JSON.parse(blocks[0][1]); } catch { fail('DERIVED_SCOPE_PROPOSAL_JSON_INVALID'); }
  check(keys(p, ['schema_version', 'files', 'interfaces', 'invariants']) && p.schema_version === 1,
  'DERIVED_SCOPE_PROPOSAL_INVALID');
  check(Array.isArray(p.files) && p.files.length > 0 && p.files.length <= 256,
  'DERIVED_SCOPE_FILE_COUNT_INVALID');
  const seen = new Set();
  for (const file of p.files) {
    check(keys(file, ['path', 'intent', 'owner', 'reason']) && checkBoundedFile(file.path) === file.path &&
      ['ADD', 'MODIFY', 'DELETE'].includes(file.intent) && boundedText(file.owner) && boundedText(file.reason),
    'DERIVED_SCOPE_FILE_INVALID');
    const name = file.path.toLowerCase();
    check(!seen.has(name), 'DERIVED_SCOPE_FILE_DUPLICATE');
    seen.add(name);
    check(policy.modules.some(root => moduleAllows({ root }, file.path)) &&
      !policy.forbidden_paths.some(root => name === root.toLowerCase() || name.startsWith(root.toLowerCase() + '/')),
    'DERIVED_SCOPE_FILE_OUTSIDE_AUTHORIZATION');
  }
  for (const field of ['interfaces', 'invariants']) check(Array.isArray(p[field]) && p[field].length > 0 &&
    p[field].length <= 32 && p[field].every(boundedText), 'DERIVED_SCOPE_BEHAVIOR_INVALID');
  return p;
}


module.exports = { validatePolicy, parseProposal, hash, check };
