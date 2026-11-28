#!/usr/bin/env node
/**
 * check-requires.js
 * ---------------------------------------------------------------------------
 * Verifies that every relative `require()` in this repository resolves to a
 * real file. Catches the most common breakage introduced by a folder
 * restructure: an import that still points at its old sibling.
 *
 * It ALSO enforces the layering rules of AGENTS.md §0:
 *
 *   1. `src/core` may not require anything outside `src/core`.
 *      Core is the contract layer; a contract that depends on an
 *      implementation is not a contract.
 *
 *   2. A responsibility-axis layer (control / routing / execution) may
 *      not require a sibling responsibility-axis layer. They collaborate
 *      through `core`'s public interface, not through each other.
 *
 *   3. A responsibility-axis layer may not require an engine-axis layer
 *      below it. The engine does not know about the responsibility axis.
 *
 * Exit code 0 = all resolved and all layering rules hold, 1 = otherwise.
 * ---------------------------------------------------------------------------
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');
const SKIP_DIRS = new Set(['node_modules', '.git', 'archive']);

/** The responsibility axis (AGENTS.md §0). */
const RESPONSIBILITY_LAYERS = ['control', 'routing', 'execution'];

/**
 * The engine axis, in dependency order. A layer may require a layer that
 * appears EARLIER in this list, plus `core`.
 */
const ENGINE_LAYERS = [
  'core', 'transport', 'driver', 'dispatch', 'batch', 'collect', 'relay', 'watchers', 'bridge', 'dev-env', 'viz'
];

/**
 * The engine-axis layers that may be required by the responsibility axis.
 *
 * The responsibility axis orchestrates; it may ask the engine to do
 * something, but it must not reach into the engine's internals below
 * `core` without going through that layer's public entry point.
 */
const RESPONSIBILITY_MAY_REQUIRE = new Set(['core']);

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
const violations = [];
let checked = 0;

/** Strip comments so that a documented example import is not treated as code. */
function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

/**
 * The layer a file belongs to, or null when it is outside `src/`.
 * @param {string} file
 * @returns {string|null}
 */
function layerOf(file) {
  const relative = path.relative(SRC, file);
  if (relative.startsWith('..')) return null;
  const parts = relative.split(path.sep);
  return parts.length > 1 ? parts[0] : null;
}

/**
 * The layer a relative require specifier points into.
 * @param {string} file the requiring file
 * @param {string} spec the specifier
 * @returns {string|null}
 */
function targetLayer(file, spec) {
  const base = path.resolve(path.dirname(file), spec);
  const candidates = [base, base + '.js', base + '.cjs', path.join(base, 'index.js')];
  const resolved = candidates.find((c) => {
    try {
      return fs.existsSync(c) && fs.statSync(c).isFile();
    } catch {
      return false;
    }
  });
  if (!resolved) return null;
  return layerOf(resolved);
}

/**
 * Report a layering violation.
 * @param {string} file
 * @param {string} spec
 * @param {string} reason
 */
function violate(file, spec, reason) {
  violations.push({
    file: path.relative(ROOT, file).split(path.sep).join('/'),
    spec,
    reason
  });
}

for (const file of files) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  const fromLayer = layerOf(file);
  for (const m of text.matchAll(/require\(\s*'([^']+)'\s*\)/g)) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue; // node: builtins and package names
    checked++;
    const base = path.resolve(path.dirname(file), spec);
    const candidates = [base, base + '.js', base + '.cjs', path.join(base, 'index.js')];
    if (!candidates.some((c) => fs.existsSync(c))) {
      broken.push({
        file: path.relative(ROOT, file).split(path.sep).join('/'),
        spec,
      });
      continue;
    }
    if (!fromLayer) continue;

    const toLayer = targetLayer(file, spec);
    if (!toLayer) continue;

    // Rule 1: core is the bottom of the world.
    if (fromLayer === 'core' && toLayer !== 'core') {
      violate(file, spec, 'CORE_MUST_NOT_REQUIRE_UPPER_LAYER');
      continue;
    }

    // Rule 2: the responsibility axis may not require a sibling.
    if (RESPONSIBILITY_LAYERS.includes(fromLayer) && toLayer !== fromLayer) {
      if (RESPONSIBILITY_LAYERS.includes(toLayer)) {
        violate(file, spec, 'RESPONSIBILITY_LAYERS_MUST_NOT_REQUIRE_EACH_OTHER');
        continue;
      }
      // Rule 3: the responsibility axis reaches the engine only through
      // core's public interface.
      if (!RESPONSIBILITY_MAY_REQUIRE.has(toLayer)) {
        violate(file, spec, 'RESPONSIBILITY_LAYER_MAY_NOT_REQUIRE_ENGINE_LAYER');
        continue;
      }
    }

    // Rule 4: the engine axis flows in one direction only.
    if (!RESPONSIBILITY_LAYERS.includes(fromLayer) && fromLayer !== 'core') {
      const fromIndex = ENGINE_LAYERS.indexOf(fromLayer);
      const toIndex = ENGINE_LAYERS.indexOf(toLayer);
      if (fromIndex >= 0 && toIndex >= 0 && toIndex > fromIndex) {
        violate(file, spec, 'ENGINE_LAYER_MAY_NOT_REQUIRE_UPPER_LAYER');
      }
    }
  }
}

console.log(`checked ${checked} relative require() statements across ${files.length} files`);
if (broken.length) {
  console.error('\nBROKEN IMPORTS (' + broken.length + '):');
  for (const b of broken) console.error('  ' + b.file + ' -> ' + b.spec);
  process.exit(1);
}
console.log('all relative imports resolve');

if (violations.length) {
  console.error('\nLAYERING VIOLATIONS (' + violations.length + '):');
  for (const v of violations) console.error('  ' + v.file + ' -> ' + v.spec + '  [' + v.reason + ']');
  process.exit(1);
}
console.log('layering rules hold (core is bottom; responsibility layers do not require each other)');
