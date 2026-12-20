'use strict';

/**
 * Explicit, fail-closed integrity guard for the registered training workspace.
 *
 * `snapshot` and `verify` protect a bounded operation such as runtime cutover
 * by comparing the current tree with a private, point-in-time snapshot.
 * `historical-check` is a separate audit against the original frozen manifest;
 * it is intentionally not part of the general unit-test suite.
 *
 * Snapshot files contain only a path fingerprint, file count, aggregate hash,
 * and timestamp. They do not disclose file names or file contents.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const registry = require('../../src/core/workspace-registry.js');
const { CODE_ROOT } = require('../../src/core/paths.js');

const SCHEMA_VERSION = 1;
const HISTORICAL_MANIFEST = path.resolve(
  __dirname,
  '../../tests/fixtures-src/training-tmp-manifest.json'
);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function trainingTmpRoot() {
  const workspace = registry.workspacePath('training');
  if (!workspace) throw codedError('TRAINING_WORKSPACE_UNRESOLVED');

  const root = path.join(workspace, 'tmp');
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch (error) {
    throw codedError(error.code === 'ENOENT'
      ? 'TRAINING_TMP_MISSING'
      : 'TRAINING_TMP_UNAVAILABLE');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw codedError('TRAINING_TMP_NOT_REAL_DIRECTORY');
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync.native(root);
  } catch {
    throw codedError('TRAINING_TMP_UNAVAILABLE');
  }
  return realRoot;
}

function codedError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** Read a directory tree without exposing names or file content to callers. */
function readTree(root) {
  const entries = [];

  function walk(directory, prefix) {
    let children;
    try {
      children = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      throw codedError('TRAINING_TMP_READ_FAILED');
    }

    for (const child of children) {
      const fullPath = path.join(directory, child.name);
      const relative = prefix ? prefix + '/' + child.name : child.name;
      if (child.isSymbolicLink()) throw codedError('TRAINING_TMP_SYMLINK_UNSUPPORTED');
      if (child.isDirectory()) {
        walk(fullPath, relative);
        continue;
      }
      if (!child.isFile()) throw codedError('TRAINING_TMP_ENTRY_UNSUPPORTED');

      let contents;
      let size;
      try {
        contents = fs.readFileSync(fullPath);
        size = fs.statSync(fullPath).size;
      } catch {
        throw codedError('TRAINING_TMP_READ_FAILED');
      }
      entries.push({ path: relative.split(path.sep).join('/'), size, sha256: sha256(contents) });
    }
  }

  walk(root, '');
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return entries;
}

function snapshotFor(root, generatedAt = new Date().toISOString()) {
  const realRoot = fs.realpathSync.native(root);
  const entries = readTree(realRoot);
  const canonicalRoot = process.platform === 'win32'
    ? realRoot.toLowerCase()
    : realRoot;
  const digestInput = entries
    .map((entry) => `${entry.path}\0${entry.size}\0${entry.sha256}\n`)
    .join('');

  return {
    schema_version: SCHEMA_VERSION,
    generated_at: generatedAt,
    root_fingerprint: sha256(canonicalRoot),
    file_count: entries.length,
    tree_sha256: sha256(digestInput)
  };
}

function compareSnapshots(before, after) {
  if (!validSnapshot(before) || !validSnapshot(after)) {
    return { ok: false, code: 'SNAPSHOT_INVALID' };
  }
  if (before.root_fingerprint !== after.root_fingerprint) {
    return { ok: false, code: 'TRAINING_TMP_ROOT_CHANGED' };
  }
  if (before.file_count !== after.file_count || before.tree_sha256 !== after.tree_sha256) {
    return { ok: false, code: 'TRAINING_TMP_CHANGED' };
  }
  return { ok: true, code: 'TRAINING_TMP_UNCHANGED' };
}

function validSnapshot(value) {
  return !!value && value.schema_version === SCHEMA_VERSION &&
    typeof value.root_fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.root_fingerprint) &&
    Number.isInteger(value.file_count) && value.file_count >= 0 &&
    typeof value.tree_sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.tree_sha256);
}

function historicalCheck(root, manifest) {
  if (!manifest || !manifest.files || typeof manifest.files !== 'object') {
    return { ok: false, code: 'HISTORICAL_MANIFEST_INVALID' };
  }
  const current = readTree(fs.realpathSync.native(root));
  const recorded = manifest.files;
  const currentByPath = new Map(current.map((entry) => [entry.path, entry]));
  let changedCount = 0;
  let addedCount = 0;
  let removedCount = 0;

  for (const entry of current) {
    const expected = recorded[entry.path];
    if (!expected) addedCount += 1;
    else if (expected.bytes !== entry.size || expected.sha256 !== entry.sha256) changedCount += 1;
  }
  for (const name of Object.keys(recorded)) {
    if (!currentByPath.has(name)) removedCount += 1;
  }

  return {
    ok: changedCount === 0 && addedCount === 0 && removedCount === 0,
    code: changedCount || addedCount || removedCount
      ? 'HISTORICAL_BASELINE_MISMATCH'
      : 'HISTORICAL_BASELINE_MATCH',
    changed_count: changedCount,
    added_count: addedCount,
    removed_count: removedCount
  };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const values = {};
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];
    if (!['--out', '--before'].includes(key) || !rest[index + 1]) {
      throw codedError('ARGUMENTS_INVALID');
    }
    values[key.slice(2)] = rest[index + 1];
    index += 1;
  }
  return { command, values };
}

function writeSnapshotFile(file, value) {
  const output = path.resolve(file);
  const relative = path.relative(CODE_ROOT, output);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw codedError('SNAPSHOT_MUST_BE_OUTSIDE_REPOSITORY');
  }
  let parent;
  try {
    parent = fs.statSync(path.dirname(output));
  } catch {
    throw codedError('SNAPSHOT_PARENT_UNAVAILABLE');
  }
  if (!parent.isDirectory()) throw codedError('SNAPSHOT_PARENT_UNAVAILABLE');
  try {
    fs.writeFileSync(output, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  } catch (error) {
    throw codedError(error.code === 'EEXIST' ? 'SNAPSHOT_ALREADY_EXISTS' : 'SNAPSHOT_WRITE_FAILED');
  }
}

function readSnapshotFile(file) {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  } catch {
    throw codedError('SNAPSHOT_READ_FAILED');
  }
}

function run(argv = process.argv.slice(2)) {
  const { command, values } = parseArgs(argv);
  const root = trainingTmpRoot();

  if (command === 'snapshot' && values.out) {
    const value = snapshotFor(root);
    writeSnapshotFile(values.out, value);
    console.log(`result=SNAPSHOT_WRITTEN files=${value.file_count}`);
    return 0;
  }

  if (command === 'verify' && values.before) {
    const before = readSnapshotFile(values.before);
    const result = compareSnapshots(before, snapshotFor(root));
    console.log(`result=${result.code}`);
    return result.ok ? 0 : 1;
  }

  if (command === 'historical-check' && Object.keys(values).length === 0) {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(HISTORICAL_MANIFEST, 'utf8'));
    } catch {
      throw codedError('HISTORICAL_MANIFEST_UNAVAILABLE');
    }
    const result = historicalCheck(root, manifest);
    console.log(`result=${result.code} changed=${result.changed_count} added=${result.added_count} removed=${result.removed_count}`);
    return result.ok ? 0 : 1;
  }

  throw codedError('USAGE: snapshot --out <new-file> | verify --before <snapshot> | historical-check');
}

if (require.main === module) {
  try {
    process.exitCode = run();
  } catch (error) {
    console.error(`result=${error.code || 'TRAINING_TMP_GUARD_FAILED'}`);
    process.exitCode = 2;
  }
}

module.exports = {
  compareSnapshots,
  historicalCheck,
  readTree,
  run,
  snapshotFor,
  trainingTmpRoot,
  validSnapshot
};
