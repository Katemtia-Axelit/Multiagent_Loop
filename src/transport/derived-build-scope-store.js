'use strict';
// Filesystem evidence and Git observations for the reviewed Build scope.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { checkBoundedFile, MAX_WRITE_SCOPE_FILES } = require('../core/scope-policy.js');
const { validatePolicy, parseProposal, hash, check } = require('../core/derived-build-scope.js');
function fail(code) { throw Error(code); }

function frozenPath(root, token) {
  check(/^[A-Z0-9_]{12,110}$/.test(token || ''), 'DERIVED_SCOPE_TOKEN_INVALID');
  return path.join(root, 'state', 'frozen-build-scopes', token + '.json');
}

function readFrozen(root, token) {
  const file = frozenPath(root, token);
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 100000, 'DERIVED_SCOPE_RECORD_INVALID');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function git(workspace, args) {
  const result = cp.spawnSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true,
    timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
  check(!result.error && result.status === 0, 'DERIVED_SCOPE_GIT_UNVERIFIED');
  return result.stdout;
}
function safeFile(workspace, relative) {
  check(checkBoundedFile(relative) === relative, 'DERIVED_SCOPE_FILE_INVALID');
  let current = path.resolve(workspace);
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try { check(!fs.lstatSync(current).isSymbolicLink(), 'DERIVED_SCOPE_SYMLINK'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return current;
}
function dirtySnapshot(workspace) {
  const tracked = git(workspace, ['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
  const untracked = git(workspace, ['ls-files', '--others', '--exclude-standard', '-z']);
  const names = [...new Set((tracked + untracked).split('\0').filter(Boolean))].sort();
  check(names.length <= 10000, 'DERIVED_SCOPE_DIRTY_LIMIT');
  return names.map(name => {
    // Existing user files can have paths outside the permitted write syntax. Preserve them as opaque hashes.
    const absolute = path.resolve(workspace, name);
    check(absolute.startsWith(path.resolve(workspace) + path.sep), 'DERIVED_SCOPE_GIT_PATH_INVALID');
    let digest = 'ABSENT';
    try {
      const stat = fs.lstatSync(absolute);
      digest = stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024
        ? hash(fs.readFileSync(absolute)) : 'UNREADABLE';
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { path: name, sha256: digest };
  });
}
function baseline(workspace) {
  const top = git(workspace, ['rev-parse', '--show-toplevel']).trim();
  // Git can expand Windows short paths differently from Node's temporary directory.
  // Resolve both through the filesystem before comparing their identities.
  const physical = value => fs.realpathSync.native(path.resolve(value)).toLowerCase();
  check(physical(top) === physical(workspace), 'DERIVED_SCOPE_GIT_ROOT_MISMATCH');
  const head = git(workspace, ['rev-parse', 'HEAD']).trim();
  check(/^[0-9a-f]{40}$/i.test(head), 'DERIVED_SCOPE_BASE_INVALID');
  return { head, dirty: dirtySnapshot(workspace) };
}
function verifyCommittedScope(workspace, from, to, files, bootstrapHead = null, bootstrapPath = "src/dispatch/controller-dispatch-task.js") {
  check(/^[0-9a-f]{40}$/i.test(from || '') && /^[0-9a-f]{40}$/i.test(to || ''),
    'DERIVED_SCOPE_BASE_CHANGED');
  if (from === to) return;
  check(git(workspace, ['merge-base', from, to]).trim() === from, 'DERIVED_SCOPE_BASE_CHANGED');
  const paths = files.map(file => checkBoundedFile(file.path));
  const changes = git(workspace, ['diff', '--name-only', '--no-renames', '-z', from, to, '--', ...paths])
    .split('\0').filter(Boolean);
  // An explicitly reviewed controller bootstrap may precede the first freeze.
  // The original baseline remains immutable and no other scoped file may change.
  check(!changes.length || (bootstrapHead === to &&
    changes.every(p => (Array.isArray(bootstrapPath) ? bootstrapPath : [bootstrapPath]).includes(p))),
    'DERIVED_SCOPE_BASE_CHANGED');
}
function inheritedHashMap(inheritedArtifacts) {
  if (!inheritedArtifacts) return null;
  check(Array.isArray(inheritedArtifacts) && inheritedArtifacts.length <= MAX_WRITE_SCOPE_FILES * 2,
    'DERIVED_SCOPE_INHERITED_LIST_INVALID');
  const map = new Map();
  for (const item of inheritedArtifacts) {
    check(item && typeof item === 'object' && !Array.isArray(item), 'DERIVED_SCOPE_INHERITED_ENTRY_INVALID');
    check(checkBoundedFile(item.path) === item.path, 'DERIVED_SCOPE_FILE_INVALID');
    check(/^[A-F0-9]{64}$/.test(item.sha256 || ''), 'DERIVED_SCOPE_INHERITED_HASH_INVALID');
    check(['ADD', 'MODIFY'].includes(item.intent), 'DERIVED_SCOPE_INHERITED_INTENT_INVALID');
    const key = item.path.toLowerCase();
    check(!map.has(key), 'DERIVED_SCOPE_INHERITED_DUPLICATE');
    map.set(key, { path: item.path, sha256: item.sha256, intent: item.intent });
  }
  return map;
}

function verifyBase(workspace, base, files, bootstrapHead = null, options = {}) {
  const current = baseline(workspace);
  check(base, 'DERIVED_SCOPE_BASE_CHANGED');
  verifyCommittedScope(workspace, base.head, current.head, files, bootstrapHead);
  const currentDirty = new Map(current.dirty.map(x => [x.path, x.sha256]));
  check(base.dirty.every(x => currentDirty.get(x.path) === x.sha256), 'DERIVED_SCOPE_BASE_CHANGED');
  const inherited = inheritedHashMap(options?.inheritedArtifacts);
  const dirty = new Set([...base.dirty, ...current.dirty].map(x => x.path.toLowerCase()));
  for (const file of files) {
    const key = file.path.toLowerCase();
    const absolute = safeFile(workspace, file.path);
    let stat = null;
    try { stat = fs.lstatSync(absolute); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const expectedInherited = inherited ? inherited.get(key) : null;
    if (expectedInherited) {
      check(file.intent !== 'DELETE', 'DERIVED_SCOPE_FILE_INTENT_MISMATCH');
      check(stat?.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024,
        'DERIVED_SCOPE_INHERITED_HASH_MISMATCH');
      check(hash(fs.readFileSync(absolute)) === expectedInherited.sha256,
        'DERIVED_SCOPE_INHERITED_HASH_MISMATCH');
      continue;
    }
    check(!dirty.has(key), 'DERIVED_SCOPE_EXISTING_CHANGE');
    check(file.intent === 'ADD' ? !stat : stat?.isFile(), 'DERIVED_SCOPE_FILE_INTENT_MISMATCH');
  }
}
function writeFrozen(root, token, record) {
  const file = frozenPath(root, token);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  return file;
}

function basePath(root, token) { return frozenPath(root, token).replace(/\.json$/, '.base.json'); }
function saveBase(root, token, workspace) {
  const file = basePath(root, token);
  const value = { schema_version: 1, task_token: token, workspace: path.resolve(workspace), ...baseline(workspace) };
  const bytes = JSON.stringify(value, null, 2) + '\n';
  check(Buffer.byteLength(bytes) <= 2 * 1024 * 1024, 'DERIVED_SCOPE_BASE_TOO_LARGE');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(file, 'wx');
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    check(fs.readFileSync(file, 'utf8') === bytes, 'DERIVED_SCOPE_BASE_CONFLICT');
  }
  return { head: value.head, sha256: hash(bytes) };
}
function readBase(root, token, binding) {
  const file = basePath(root, token), stat = fs.lstatSync(file);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2 * 1024 * 1024, 'DERIVED_SCOPE_BASE_INVALID');
  const bytes = fs.readFileSync(file), value = JSON.parse(bytes);
  check(binding?.derived_scope_base?.sha256 === hash(bytes) && binding.derived_scope_base.head === value.head &&
    value.task_token === token && path.resolve(value.workspace).toLowerCase() ===
    path.resolve(binding.expected_workspace).toLowerCase(), 'DERIVED_SCOPE_BASE_BINDING_MISMATCH');
  return value;
}
// Append-only approval for a narrowly scoped driver repair after the original freeze.
function driverBootstrapPath(root, token) { return frozenPath(root, token).replace(/\.json$/, '.driver-bootstrap.json'); }
const DRIVER_BOOTSTRAP_PATHS = ['src/driver/cursor-primary-cdp-driver.js',
  'src/dispatch/controller-dispatch-task.js','src/driver/cursor-primary-cdp-cutover.ps1',
  'src/driver/cursor-primary-existing-window-proof.js'];
function readDriverBootstrap(root, token, record, workspace) {
  const file = driverBootstrapPath(root, token);
  if (!fs.existsSync(file)) return null;
  const st = fs.lstatSync(file);
  check(st.isFile() && !st.isSymbolicLink() && st.size < 4096, 'DERIVED_SCOPE_BOOTSTRAP_INVALID');
  const proof = JSON.parse(fs.readFileSync(file, 'utf8'));
  check(proof.task_token === token && proof.frozen_sha256 === hash(fs.readFileSync(frozenPath(root, token))) &&
    proof.from_head === record.execution_base_head && /^[0-9a-f]{40}$/.test(proof.head || '') &&
    proof.confirmation === 'CONTROLLER_REVIEWED_DRIVER_BOOTSTRAP', 'DERIVED_SCOPE_BOOTSTRAP_INVALID');
  verifyCommittedScope(workspace, proof.from_head, proof.head, record.proposal.files, proof.head,
    DRIVER_BOOTSTRAP_PATHS);
  return proof.head;
}
function approveDriverBootstrap(root, token, binding, head, frozenSha) {
  const record = readFrozen(root, token), workspace = binding.expected_workspace;
  check(record && record.task_id === binding.task_id && record.task_token === token &&
    frozenSha === hash(fs.readFileSync(frozenPath(root, token))) && baseline(workspace).head === head &&
    !fs.existsSync(path.join(root, 'state', 'cursor-build-invocations', token + '.json')),
    'DERIVED_SCOPE_BOOTSTRAP_INVALID');
  verifyCommittedScope(workspace, record.execution_base_head, head, record.proposal.files, head,
    DRIVER_BOOTSTRAP_PATHS);
  const proof = { task_token: token, frozen_sha256: frozenSha, from_head: record.execution_base_head,
    head, confirmation: 'CONTROLLER_REVIEWED_DRIVER_BOOTSTRAP', approved_at: new Date().toISOString() };
  const fd = fs.openSync(driverBootstrapPath(root, token), 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(proof, null, 2) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  return proof;
}
function verifyFrozen(root, token, binding, policy, expected) {
  const record = readFrozen(root, token);
  check(record && record.schema_version === 1 && record.task_token === token &&
    record.task_id === binding.task_id && record.plan_token === binding.plan_token &&
    record.conversation_id === expected.conversation && record.generation_id === expected.generation &&
    record.plan_sha256 === expected.planSha && record.plan_file === expected.planFile &&
    record.base_sha256 === binding.derived_scope_base?.sha256 &&
    record.policy_sha256 === hash(JSON.stringify(validatePolicy(policy))), 'DERIVED_SCOPE_FROZEN_BINDING_MISMATCH');
  const originalBase = readBase(root, token, binding);
  verifyCommittedScope(binding.expected_workspace, originalBase.head, record.execution_base_head || originalBase.head,
    record.proposal.files, record.reviewed_bootstrap_head || null);
  // A reviewed infrastructure fix may land after freezing. Allow only a
  // descendant with no changes to any frozen write path.
  const driverHead = readDriverBootstrap(root, token, record, binding.expected_workspace);
  if(record.execution_base_head)verifyCommittedScope(binding.expected_workspace,driverHead || record.execution_base_head,
    baseline(binding.expected_workspace).head,record.proposal.files);
  const review = path.join(root, 'reviews', token + '.json');
  const collection = path.join(root, 'collections', token + '.json');
  const reviewBytes = fs.readFileSync(review), collectionBytes = fs.readFileSync(collection);
  const reviewed = JSON.parse(reviewBytes), collected = JSON.parse(collectionBytes);
  check(hash(reviewBytes) === record.review_sha256 && hash(collectionBytes) === record.collection_sha256 &&
    reviewed.task_token === token && reviewed.task_id === binding.task_id && reviewed.decision === 'ACCEPTED' &&
    reviewed.collection_sha256 === record.collection_sha256 && collected.task_token === token &&
    collected.identity?.conversation_id === expected.conversation && collected.identity?.generation_id === expected.generation &&
    collected.plan_artifact?.sha256 === expected.planSha, 'DERIVED_SCOPE_REVIEW_CHANGED');
  const planBytes = require('../core/reviewed-plan-evidence.js').verifiedPlanBytes(
    fs.readFileSync(expected.planFile), expected.planSha, expected.completedBuild === true);
  check(planBytes, 'DERIVED_SCOPE_PLAN_CHANGED');
  const proposal = parseProposal(planBytes.toString('utf8'), policy);
  check(proposal.files.length <= MAX_WRITE_SCOPE_FILES, 'DERIVED_SCOPE_BUILD_FILE_LIMIT');
  check(JSON.stringify(proposal) === JSON.stringify(record.proposal), 'DERIVED_SCOPE_PROPOSAL_CHANGED');
  return driverHead ? { ...record, execution_base_head: driverHead } : record;
}
function freeze(root, binding, policy, expected, reviewSha, bootstrapHead = null) {
  check(/^[0-9a-f]{64}$/i.test(reviewSha || ''), 'DERIVED_SCOPE_REVIEW_HASH_REQUIRED');
  const token = binding.task_token, base = readBase(root, token, binding);
  const reviewBytes = fs.readFileSync(path.join(root, 'reviews', token + '.json'));
  const collectionBytes = fs.readFileSync(path.join(root, 'collections', token + '.json'));
  const review = JSON.parse(reviewBytes), collection = JSON.parse(collectionBytes);
  const state = JSON.parse(fs.readFileSync(path.join(root, 'state', token + '.json'), 'utf8'));
  check(state.collection_commit?.status === 'COMMITTED' && state.collection_sha256 === hash(collectionBytes) &&
    state.collection_commit.collection_sha256 === hash(collectionBytes) &&
    typeof collection.collection_commit_transaction_id === 'string' &&
    state.collection_commit.transaction_id === collection.collection_commit_transaction_id,
  'DERIVED_SCOPE_COLLECTION_NOT_COMMITTED');
  const memberships = require('../core/batch-token-ownership.js').findCanonicalMembership(root, token);
  check(memberships.length === 1 && memberships[0].ledger.status === 'OPEN' && !memberships[0].row.resolution &&
    memberships[0].row.task_id === binding.task_id && review.batch_id === memberships[0].batch_id &&
    state.collection_commit.task_id === binding.task_id && state.collection_commit.task_token === token &&
    path.resolve(review.collection_path || '') === path.resolve(root, 'collections', token + '.json'),
  'DERIVED_SCOPE_REVIEW_BATCH_MISMATCH');
  check(hash(reviewBytes) === reviewSha.toUpperCase() && review.task_token === token && review.task_id === binding.task_id &&
    review.decision === 'ACCEPTED' && review.collection_sha256 === hash(collectionBytes) &&
    collection.task_token === token && collection.envelope?.task_id === binding.task_id &&
    collection.identity?.conversation_id === expected.conversation && collection.identity?.generation_id === expected.generation &&
    path.resolve(collection.identity?.workspace || '') === path.resolve(binding.expected_workspace) &&
    collection.plan_artifact?.sha256 === expected.planSha && path.resolve(collection.plan_artifact?.path || '').toLowerCase() === path.resolve(expected.planFile).toLowerCase(),
  'DERIVED_SCOPE_REVIEW_NOT_PROVEN');
  const proposal = parseProposal(fs.readFileSync(expected.planFile, 'utf8'), policy);
  check(proposal.files.length <= MAX_WRITE_SCOPE_FILES, 'DERIVED_SCOPE_BUILD_FILE_LIMIT');
  check(collection.derived_scope_proposal_sha256 === hash(JSON.stringify(proposal)),
    'DERIVED_SCOPE_COLLECTION_PROPOSAL_MISMATCH');
  if (bootstrapHead) check(/^[0-9a-f]{40}$/i.test(bootstrapHead) &&
    baseline(binding.expected_workspace).head === bootstrapHead, 'DERIVED_SCOPE_BOOTSTRAP_HEAD_MISMATCH');
  verifyBase(binding.expected_workspace, base, proposal.files, bootstrapHead);
  const record = { schema_version: 1, task_id: binding.task_id, task_token: token, plan_token: binding.plan_token,
    conversation_id: expected.conversation, generation_id: expected.generation, plan_file: expected.planFile,
    plan_sha256: expected.planSha, base_sha256: binding.derived_scope_base.sha256,
    policy_sha256: hash(JSON.stringify(policy)), review_sha256: hash(reviewBytes), collection_sha256: hash(collectionBytes),
    proposal, ...(bootstrapHead ? { reviewed_bootstrap_head: bootstrapHead } : {}), execution_base_head: baseline(binding.expected_workspace).head,
    frozen_at: new Date().toISOString(), authorization: 'EXISTING_CONTROLLER_REVIEW_ACCEPTED' };
  const prior = readFrozen(root, token);
  if (prior) {
    check(JSON.stringify({ ...prior, frozen_at: null }) === JSON.stringify({ ...record, frozen_at: null }),
      'DERIVED_SCOPE_ALREADY_FROZEN_CONFLICT');
    return prior;
  }
  writeFrozen(root, token, record);
  return record;
}

function buildPhaseEvidence(root, token, envelope) {
  if (!envelope?.derived_build_scope) return null;
  const intentFile = path.join(root, 'state', 'cursor-build-invocations', token + '.json');
  let intent;
  try { intent = JSON.parse(fs.readFileSync(intentFile, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const binding = require('../core/cursor-wake-binding-store.js').readTaskBinding(root, token);
  check(binding?.phase === 'BuildComplete' && binding.task_id === envelope.task_id &&
    ['BUILD_CLICK_SUBMITTED', 'BUILD_CLICK_UNCERTAIN_NO_RETRY'].includes(intent.status) && intent.no_retry === true &&
    intent.task_token === token && intent.task_id === binding.task_id && intent.conversation_id === binding.conversation_id &&
    intent.plan_generation_id === binding.build_armed_from_generation && intent.plan_sha256 === binding.build_plan_sha256 &&
    intent.frozen_build_scope_sha256 === binding.frozen_build_scope_sha256, 'DERIVED_SCOPE_BUILD_INTENT_INVALID');
  const record = verifyFrozen(root, token, binding, envelope.derived_build_scope, {
    conversation: binding.conversation_id, generation: binding.build_armed_from_generation,
    planFile: binding.build_plan_file, planSha: binding.build_plan_sha256, completedBuild: true });
  check(hash(fs.readFileSync(frozenPath(root, token))) === intent.frozen_build_scope_sha256 &&
    JSON.stringify(intent.build_write_scope) === JSON.stringify(record.proposal.files.map(x => x.path)),
  'DERIVED_SCOPE_BUILD_INTENT_MISMATCH');
  return { intent, record, binding };
}
function inspectBuildDiff(workspace, base, files, options = {}) {
  const current = baseline(workspace);
  const changedNames = git(workspace, ['diff', '--name-only', '--no-renames', '-z', base.head]).split('\0').filter(Boolean);
  const currentDirty = new Map(current.dirty.map(x => [x.path, x.sha256]));
  const initial = new Map(base.dirty.map(x => [x.path, x.sha256]));
  const names = new Set([...changedNames, ...currentDirty.keys(), ...initial.keys()]);
  const changed = [...names].filter(name => (currentDirty.get(name) || 'CLEAN') !== (initial.get(name) || 'CLEAN') ||
    (current.head !== base.head && changedNames.includes(name)));
  const lockedList = Array.isArray(options?.lockedPaths) ? options.lockedPaths : [];
  const lockedSet = new Set(lockedList.map(x => String(x).toLowerCase()));
  const lockedViolations = changed.filter(name => lockedSet.has(name.toLowerCase()));
  const allowed = new Set(files.map(x => x.path.toLowerCase()));
  const violations = changed.filter(name => !allowed.has(name.toLowerCase()) || lockedSet.has(name.toLowerCase()));
  const changedSet = new Set(changed.map(x => x.toLowerCase()));
  const intentViolations = files.filter(file => {
    if (!changedSet.has(file.path.toLowerCase())) return false;
    try {
      const absolute = safeFile(workspace, file.path);
      let stat = null;
      try { stat = fs.lstatSync(absolute); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      return file.intent === 'DELETE' ? !!stat : !stat?.isFile();
    } catch { return true; }
  }).map(file => file.path);
  return { status: violations.length || intentViolations.length || lockedViolations.length ? 'SCOPE_VIOLATION' : 'WITHIN_FROZEN_SCOPE',
    changed_paths: changed.sort(), violations: [...new Set(violations)].sort(), intent_violations: intentViolations.sort(),
    ...(options?.lockedPaths !== undefined ? { locked_violations: lockedViolations.sort() } : {}),
    base_head: base.head, current_head: current.head };
}

module.exports = { validatePolicy, parseProposal, frozenPath, readFrozen, writeFrozen, hash, check,
  baseline, verifyBase, safeFile, dirtySnapshot, saveBase, readBase, verifyFrozen, freeze,
  buildPhaseEvidence, inspectBuildDiff, approveDriverBootstrap, readDriverBootstrap };
