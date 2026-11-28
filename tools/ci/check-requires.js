#!/usr/bin/env node
/**
 * check-requires.js
 * ---------------------------------------------------------------------------
 * Verifies that every relative `require()` in this repository resolves to a
 * real file. Catches the most common breakage introduced by a folder
 * restructure: an import that still points at its old sibling.
 *
 * Exit code 0 = all resolved, 1 = at least one broken import.
 * ---------------------------------------------------------------------------
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'archive']);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else if (/\.(js|cjs|mjs)$/.test(e.name)) out.push(abs);
  }
  return out;
}

const files = walk(ROOT);
const broken = [];
let checked = 0;

/** Strip comments so that a documented example import is not treated as code. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

for (const file of files) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  for (const m of text.matchAll(/require\(\s*'([^']+)'\s*\)/g)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue; // node: builtins and package names
    checked++;
    const base = path.resolve(path.dirname(file), spec);
    const candidates = [base, `${base}.js`, `${base}.cjs`, path.join(base, 'index.js')];
    if (!candidates.some((c) => fs.existsSync(c))) {
      broken.push({
        file: path.relative(ROOT, file).split(path.sep).join('/'),
        spec,
      });
    }
  }
}

console.log(`checked ${checked} relative require() statements across ${files.length} files`);
if (broken.length) {
  console.error(`\nBROKEN IMPORTS (${broken.length}):`);
  for (const b of broken) console.error(`  ${b.file} -> ${b.spec}`);
  process.exit(1);
}
console.log('all relative imports resolve');
