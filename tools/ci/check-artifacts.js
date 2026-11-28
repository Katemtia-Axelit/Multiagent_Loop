'use strict';
/**
 * check-artifacts.js — reject stray runtime artifacts inside the repository.
 *
 * Why this exists:
 *   Browser-profile and scratch directories are created by tests and by
 *   CDP drivers. When they appear inside the repository they bloat the
 *   tree, leak machine-local state, and can be committed by accident.
 *   `git status` alone is not a guard: an ignored path still consumes disk
 *   and can hide real leftovers.
 *
 * Policy:
 *   - No directory may contain a browser profile shape.
 *   - No scratch/e2e temp directory may live in the tree.
 *   - Runtime record directories must never exist inside the repository.
 *
 * Exit code 0 = clean, 1 = violations found.
 */

const fs = require('node:fs');
const path = require('node:path');

const CODE_ROOT = path.resolve(__dirname, '..', '..');

// Directories that hold browser profiles. Their mere presence is a violation.
const BROWSER_PROFILE_MARKERS = [
  'Service Worker',
  'DawnWebGPUCache',
  'DawnGraphiteCache',
  'Extension Rules',
  'EdgeCoupons',
];

// Directory name patterns that indicate a scratch/temp/e2e workspace.
const SCRATCH_DIR_PATTERN =
  /^(lt-mv3-e2e|scratch-cursor-focusfree|cursor-cdp-isolated-profile|dedicated-chatgpt-profile|isolated-browser-probe-profile)/i;

// Runtime record directories that must never exist inside the code repository.
const RUNTIME_RECORD_DIRS = [
  'collections',
  'tasks',
  'state',
  'dispatches',
  'envelopes',
  'reviews',
  'events',
  'batch-ledgers',
  'batches',
  'batch-inputs',
  'dispatch-plans',
  'dispatch-prompts',
  'handoff',
];

// Paths that are exempt: snapshots of upstream material and docs are
// intentionally preserved and are not live runtime state.
const EXEMPT_PREFIXES = [
  path.join('archive', 'publish-snapshots'),
  'docs',
  '.git',
];

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist']);

function isExempt(relPath) {
  return EXEMPT_PREFIXES.some(
    (prefix) => relPath === prefix || relPath.startsWith(prefix + path.sep)
  );
}

function walk(dir, rel) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const abs = path.join(dir, entry.name);
    const relPath = rel ? path.join(rel, entry.name) : entry.name;
    if (SKIP_DIRS.has(entry.name)) continue;
    if (isExempt(relPath)) continue;
    out.push({ abs, rel: relPath, name: entry.name });
    out.push(...walk(abs, relPath));
  }
  return out;
}

const violations = [];
const emptyDirs = [];

for (const dir of walk(CODE_ROOT, '')) {
  // Rule 1: runtime record directories must not exist in the code repository.
  // Only a POPULATED directory is a violation. An empty directory is
  // scaffolding left behind by a test run and carries no records, so it is
  // reported separately as a cleanup hint rather than a hard failure.
  if (RUNTIME_RECORD_DIRS.includes(dir.name)) {
    let fileCount = 0;
    try {
      fileCount = fs
        .readdirSync(dir.abs, { withFileTypes: true })
        .filter((e) => e.isFile()).length;
    } catch {
      continue;
    }
    if (fileCount > 0) {
      violations.push({
        kind: 'RUNTIME_RECORD_DIR',
        path: dir.rel,
        detail:
          'runtime record directory "' +
          dir.name +
          '" holds ' +
          fileCount +
          ' record file(s); records must live in DATA_ROOT, not the repository',
      });
      continue; // do not descend into it
    }
    emptyDirs.push(dir.rel);
  }

  // Rule 2: scratch / e2e temp workspaces must not live in the tree.
  if (SCRATCH_DIR_PATTERN.test(dir.name)) {
    violations.push({
      kind: 'SCRATCH_DIR',
      path: dir.rel,
      detail:
        'scratch/e2e directory "' +
        dir.name +
        '" must be created outside the repository',
    });
    continue;
  }

  // Rule 3: browser profile shape.
  let markers = 0;
  try {
    markers = fs
      .readdirSync(dir.abs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && BROWSER_PROFILE_MARKERS.includes(e.name))
      .length;
  } catch {
    continue;
  }
  if (markers > 0) {
    violations.push({
      kind: 'BROWSER_PROFILE',
      path: dir.rel,
      detail:
        'directory contains ' +
        markers +
        ' browser-profile marker(s); it is a runtime browser profile',
    });
  }
}

if (violations.length === 0) {
  console.log('no stray runtime artifacts in the repository');
  if (emptyDirs.length > 0) {
    console.log(
      'note: ' +
        emptyDirs.length +
        ' empty runtime directory/directories left by a test run (harmless):'
    );
    for (const d of emptyDirs) console.log('  ' + d);
  }
  process.exit(0);
}

console.log('STRAY ARTIFACTS (' + violations.length + '):');
for (const v of violations) {
  console.log('  [' + v.kind + '] ' + v.path);
  console.log('      ' + v.detail);
}
console.log('');
console.log('Fix: move these to DATA_ROOT (see src/core/paths.js), or delete them.');
console.log('    Never commit them.');
process.exit(1);
