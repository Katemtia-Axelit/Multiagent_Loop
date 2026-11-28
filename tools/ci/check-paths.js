#!/usr/bin/env node
/**
 * check-paths.js
 * ---------------------------------------------------------------------------
 * Enforces the path discipline defined in AGENTS.md §2.
 *
 * Rejects hardcoded absolute machine paths in executable sources, because
 * they silently break the moment the repository is cloned elsewhere or the
 * runtime data root is relocated.
 *
 * Exit code 0 = clean, 1 = violations found.
 * ---------------------------------------------------------------------------
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'archive', 'docs']);

/**
 * Files allowed to contain absolute paths.
 *  - tools/ci/*      : the checker itself documents the pattern it detects.
 *  - tools/migration/*: must reference the source tree it migrates FROM.
 *  - tests/*         : test fixtures legitimately use hostile absolute paths
 *                       to prove that path validation REJECTS them.
 */
const ALLOW = [
  /(^|[\\/])tools[\\/]migration[\\/]/,
  /(^|[\\/])tools[\\/]ci[\\/]/,
  /(^|[\\/])tests[\\/]/,
];

const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ps1', '.cmd', '.vbs', '.py']);

/** Matches any Windows absolute user path, e.g. C:\Users\foo\... */
const ABS_USER = /[A-Za-z]:[\\/]Users[\\/][^\\/"'\s)]+/g;

/**
 * Strip comments so that documentation of an absolute path does not count
 * as a violation. Only executable code is inspected.
 */
function stripComments(text, ext) {
  if (ext === '.ps1') {
    return text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '$1')).join('\n');
  }
  if (ext === '.py') {
    return text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '$1')).join('\n');
  }
  // JS: remove /* */ blocks and // line comments.
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else if (CODE_EXT.has(path.extname(e.name).toLowerCase())) out.push(abs);
  }
  return out;
}

const violations = [];
const files = walk(ROOT);

for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (ALLOW.some((re) => re.test(rel))) continue;

  const text = stripComments(fs.readFileSync(file, 'utf8'), path.extname(file).toLowerCase());
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const hits = line.match(ABS_USER);
    if (hits) {
      for (const h of hits) {
        violations.push({ file: rel, line: i + 1, match: h, text: line.trim().slice(0, 120) });
      }
    }
  });
}

console.log(`scanned ${files.length} source files for hardcoded absolute paths`);
if (violations.length) {
  console.error(`\nHARDCODED ABSOLUTE PATHS (${violations.length}):`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  ${v.match}`);
    console.error(`      ${v.text}`);
  }
  console.error('\nFix: resolve paths via src/core/paths.js (CODE_ROOT / DATA_ROOT).');
  process.exit(1);
}
console.log('no hardcoded absolute paths');
