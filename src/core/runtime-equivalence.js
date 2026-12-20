'use strict';
/**
 * runtime-equivalence.js
 * ---------------------------------------------------------------------------
 * Compare the repository's service modules with the legacy copies in the
 * data root, and report the differences LINE BY LINE.
 *
 * Why this exists: the cutover replaces a running system's code. If the
 * repository's copy of a service differs from the copy that is actually
 * running, the cutover changes behaviour - and the difference is
 * invisible unless it is written down.
 *
 * HOW THE COMPARISON WORKS:
 *
 *   1. NORMALIZE both sides: strip comments, drop blank lines, rewrite
 *      the require specifiers to their canonical module names, and drop
 *      the data-root declaration. What remains is the code that actually
 *      executes.
 *   2. DIFF the normalized lines with a longest-common-subsequence
 *      alignment, so that a single inserted line produces ONE difference
 *      rather than shifting every following line.
 *   3. CLASSIFY each difference against the service's reviewed list of
 *      expected differences. A difference that matches none of them is
 *      UNEXPLAINED.
 *
 * Step 3 is the point. The repository's copies differ from the legacy
 * copies BY CONSTRUCTION - they resolve `DATA_ROOT` through
 * `core/paths.js`, they live at a different path, and the long-running
 * watcher reads the canonical ledger instead of the legacy layout. Those
 * differences are reviewed and recorded in `runtime-services.js`. A
 * difference that nobody reviewed is a difference nobody understands.
 *
 * This module is `core`: pure functions over file contents.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * The canonical module name of a require specifier.
 *
 * The legacy copies live flat in the data root; the repository copies
 * live under `src/<layer>/`. The same module has two specifiers, so the
 * comparison must see them as one.
 *
 * The canonical name is the module's BASENAME. Which layer a module
 * lives in is a layout decision, not a behavioural one: the module that
 * is required is the same module either way, and the layout is recorded
 * in `runtime-services.js` rather than rediscovered by the diff.
 *
 * @param {string} specifier
 * @returns {string}
 */
function canonicalSpecifier(specifier) {
  const normalized = specifier
    .replace(/^\.\.\//, '')       // ../core/paths.js -> core/paths.js
    .replace(/^\.\//, '');        // ./focus-free-bridge.js -> focus-free-bridge.js
  const base = normalized.split('/').pop();
  return base || normalized;
}

/**
 * Normalize a source text into its executable lines.
 *
 * @param {string} text
 * @returns {string[]}
 */
function normalize(text) {
  return stripBlockComments(String(text))
    .split(/\r?\n/)
    .map((line) => stripComment(line))
    .map((line) => canonicalizeLine(line))
    .filter((line) => line.trim().length > 0);
}

/**
 * Remove block comments from a source text.
 *
 * The repository's copies carry a header comment block explaining their
 * responsibility; the legacy copies do not. Those comments are
 * documentation, not behaviour, so they are removed before comparing.
 *
 * @param {string} text
 * @returns {string}
 */
function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Strip a trailing line comment, respecting string literals.
 * @param {string} line
 * @returns {string}
 */
function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '/' && !inSingle && !inDouble) {
      if (line[i + 1] === '/') return line.slice(0, i);
      if (line[i + 1] === '*') return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Canonicalize a single executable line.
 *
 * The data-root declaration is ENVIRONMENT, not behaviour: both sides
 * resolve the same directory, one by hardcoding it and one by asking
 * core. The line is removed from both sides so that the comparison
 * measures the code and not the way the code finds its home.
 *
 * @param {string} line
 * @returns {string}
 */
function canonicalizeLine(line) {
  let out = line;
  // The require specifier becomes its canonical module name.
  out = out.replace(/require\((['"])(\.[^'"]+)\1\)/g, (m, q, spec) =>
    'require(' + q + canonicalSpecifier(spec) + q + ')');
  // The data-root declaration, in either of its two shapes.
  if (/^\s*(const|let|var)\s+[^=]*\bROOT\s*=/.test(out)) return '';
  if (/require\(['"]paths\.js['"]\)/.test(out) && /\bROOT\b/.test(out)) return '';
  return out.trim();
}

/**
 * The difference between two normalized lines.
 * @param {string|null} legacy
 * @param {string|null} current
 * @returns {object}
 */
function difference(legacy, current) {
  return {
    legacy: legacy === null ? null : legacy,
    current: current === null ? null : current,
    kind: legacy === null ? 'ADDED' : current === null ? 'REMOVED' : 'CHANGED'
  };
}

/**
 * The longest common subsequence table of two line sequences.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {number[][]}
 */
function lcsTable(a, b) {
  const table = [];
  for (let i = 0; i <= a.length; i++) table.push(new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

/**
 * Compare two normalized line sequences with an LCS alignment.
 *
 * A single inserted line produces ONE difference, not a cascade that
 * shifts every following line. A single MODIFIED line also produces ONE
 * difference: the alignment reports it as the old line REMOVED plus the
 * new line ADDED, and those two are paired back into a single CHANGED
 * difference. Without that pairing a modified line reads as two unrelated
 * edits, and a rule of the form "this line became that line" cannot be
 * expressed.
 *
 * @param {string[]} legacyLines
 * @param {string[]} currentLines
 * @returns {Array<object>}
 */
function diffLines(legacyLines, currentLines) {
  const a = legacyLines || [];
  const b = currentLines || [];
  const table = lcsTable(a, b);
  const differences = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (table[i + 1][j] >= table[i][j + 1]) {
      differences.push(difference(a[i], null));
      i++;
    } else {
      differences.push(difference(null, b[j]));
      j++;
    }
  }
  while (i < a.length) {
    differences.push(difference(a[i], null));
    i++;
  }
  while (j < b.length) {
    differences.push(difference(null, b[j]));
    j++;
  }
  // The alignment reports a modified line as REMOVED plus ADDED. Pair those
  // back into one CHANGED difference so that the result reads as the edit it
  // is, and so that a rule can say "this line became that line".
  return pairChanges(differences);
}

/**
 * Pair adjacent REMOVED / ADDED differences into a single CHANGED one.
 *
 * The LCS alignment reports a modified line as two entries: the old
 * line is REMOVED and the new line is ADDED. Pairing them back into one
 * CHANGED difference is what makes the report readable - and what makes
 * an expected-difference rule expressible as "this line became that
 * line".
 *
 * @param {Array<object>} differences
 * @returns {Array<object>}
 */
function pairChanges(differences) {
  const paired = [];
  let i = 0;
  while (i < differences.length) {
    const current = differences[i];
    const next = differences[i + 1];
    if (current && next && current.kind === 'REMOVED' && next.kind === 'ADDED') {
      paired.push(difference(current.legacy, next.current));
      i += 2;
      continue;
    }
    paired.push(current);
    i++;
  }
  return paired;
}

/**
 * Compare two source texts.
 *
 * @param {string} legacyText
 * @param {string} currentText
 * @param {Array<object>} expected the service's reviewed expected differences
 * @param {Array<object>} rewrites the service's reviewed whole-region rewrites
 * @returns {{differences:Array<object>, unexplained:Array<object>, identical:boolean}}
 */
function compare(legacyText, currentText, expected, rewrites) {
  const differences = pairChanges(diffLines(normalize(legacyText), normalize(currentText)));
  const rules = Array.isArray(expected) ? expected : [];
  const reviewed = Array.isArray(rewrites) ? rewrites : [];
  const hash = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
  const legacyHash = hash(legacyText);
  const currentHash = hash(currentText);
  const unexplained = [];
  for (const d of differences) {
    if (rules.some((rule) => matches(d, rule))) continue;
    // A reviewed rewrite covers a whole region. It must name the change
    // that caused it, so the report can be audited rather than trusted.
    const covering = reviewed.find((rw) => rw && rw.covers === 'ALL' &&
      (!rw.legacy_sha256 || rw.legacy_sha256 === legacyHash) &&
      (!rw.current_sha256 || rw.current_sha256 === currentHash));
    if (covering) {
      d.explained_by = covering.id;
      continue;
    }
    unexplained.push(d);
  }
  return {
      differences,
    unexplained,
    identical: differences.length === 0
  };
}

/**
 * Does a difference match an expected-difference rule?
 *
 * A rule is `{legacy: RegExp|string|null, current: RegExp|string|null}`.
 * A null side matches anything on that side.
 *
 * @param {object} d
 * @param {object} rule
 * @returns {boolean}
 */
function matches(d, rule) {
  return sideMatches(d.legacy, rule.legacy) && sideMatches(d.current, rule.current);
}

/**
 * Does one side of a difference match a rule side?
 * @param {string|null} value
 * @param {RegExp|string|null} pattern
 * @returns {boolean}
 */
function sideMatches(value, pattern) {
  if (pattern === null || pattern === undefined) return true;
  if (value === null) return false;
  if (pattern instanceof RegExp) return pattern.test(value);
  return value === pattern;
}

/**
 * Compare the repository's service modules with the legacy copies.
 *
 * @param {object} params {codeRoot, dataRoot, services}
 * @returns {object} the report
 */
function report(params) {
  const p = params || {};
  const codeRoot = p.codeRoot;
  const dataRoot = p.dataRoot;
  const services = Array.isArray(p.services) ? p.services : [];

  const entries = [];
  for (const service of services) {
    const legacyFile = path.join(dataRoot, service.legacy);
    const currentFile = path.join(codeRoot, service.source);
    let legacyText = null;
    let currentText = null;
    let legacyPresent = false;
    let currentPresent = false;
    try {
      legacyText = fs.readFileSync(legacyFile, 'utf8');
      legacyPresent = true;
    } catch {
      legacyText = null;
    }
    try {
      currentText = fs.readFileSync(currentFile, 'utf8');
      currentPresent = true;
    } catch {
      currentText = null;
    }
    if (!legacyPresent || !currentPresent) {
      entries.push({
        id: service.id,
        legacy_present: legacyPresent,
        current_present: currentPresent,
        identical: false,
        difference_count: 0,
        unexplained_count: 1,
        differences: [],
        unexplained: [
          {
            legacy: legacyPresent ? '<file>' : null,
            current: currentPresent ? '<file>' : null,
            kind: legacyPresent ? 'REMOVED' : 'ADDED',
            reason: legacyPresent
              ? 'the legacy copy is missing from DATA_ROOT'
              : 'the repository copy is missing'
          }
        ]
      });
      continue;
    }
    const compared = compare(
      legacyText,
      currentText,
      service.expected_differences,
      service.reviewed_rewrites
    );
    entries.push({
      id: service.id,
      legacy_present: true,
      current_present: true,
      identical: compared.identical,
      difference_count: compared.differences.length,
      unexplained_count: compared.unexplained.length,
      differences: compared.differences,
      unexplained: compared.unexplained
    });
  }

  const unexplainedTotal = entries.reduce((sum, e) => sum + e.unexplained.length, 0);
  return {
    generated_at: new Date().toISOString(),
    code_root: codeRoot,
    data_root: dataRoot,
    entries,
    unexplained_total: unexplainedTotal,
    // The cutover is only safe when every difference is explained.
    equivalent: unexplainedTotal === 0
  };
}

module.exports = {
  canonicalSpecifier,
  normalize,
  stripBlockComments,
  stripComment,
  canonicalizeLine,
  diffLines,
  pairChanges,
  lcsTable,
  compare,
  difference,
  matches,
  report
};
