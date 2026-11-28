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
 * Detection covers ANY absolute drive-root path (`X:\...` or `X:/...`), not
 * just `C:\Users\...`. A machine path on another drive letter is exactly as
 * non-portable as one under the user profile, and the previous rule let
 * `D:\...` escape unchecked.
 *
 * Exempt:
 *   - `src/core/workspace-registry.json` — the single manifest allowed to
 *     name machine paths (see AGENTS.md §2.4).
 *   - `tools/ci/*` — the checker itself documents the pattern it detects.
 *   - `tools/migration/*` — must reference the source tree it migrates FROM.
 *   - `tests/*` — test fixtures legitimately use hostile absolute paths
 *     to prove that path validation REJECTS them.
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
 *  - src/core/workspace-registry.json: the machine-path manifest.
 *  - tools/ci/*      : the checker itself documents the pattern it detects.
 *  - tools/migration/*: must reference the source tree it migrates FROM.
 *  - tools/probes/*  : one-off probes bound to a specific machine-local
 *                       target by construction (they are not part of any
 *                       production run path; see AGENTS.md §1).
 *  - tools/project-scripts/*: historical dispatch scripts whose whole
 *                       purpose is to dispatch into a named project.
 *  - tests/*         : test fixtures legitimately use hostile absolute paths
 *                       to prove that path validation REJECTS them.
 *
 * Everything else - src/, scripts/, extension/, and the root - is fully
 * covered. Production code has no exemption: it must go through
 * src/core/workspace-registry.json.
 */
const ALLOW = [
  /(^|[\\/])src[\\/]core[\\/]workspace-registry\.json$/,
  /(^|[\\/])tools[\\/]migration[\\/]/,
  /(^|[\\/])tools[\\/]ci[\\/]/,
  /(^|[\\/])tools[\\/]probes[\\/]/,
  /(^|[\\/])tools[\\/]project-scripts[\\/]/,
  /(^|[\\/])tests[\\/]/,
];

const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ps1', '.cmd', '.vbs', '.py']);

/**
 * Matches any absolute drive-root path, e.g. C:\Users\foo\... or D:\work\...
 *
 * The path must start at a word boundary so that a Windows-style literal
 * inside a longer identifier is not a false positive. Path segments may
 * contain spaces (`C:\Program Files (x86)\...`), so a segment is "a run of
 * non-separator characters" and the whole path stops at the first quote,
 * closing parenthesis or end of line.
 */
const ABS_MACHINE = /(?:^|[^A-Za-z0-9_])[A-Za-z]:[\\/][^\\/"'\s)]*(?:[ \t][^\\/"'\s)]*)*/g;

/**
 * Matches a POSIX-style absolute path, e.g. /etc/passwd or /usr/local/bin.
 * Only meaningful for scripts that could run on POSIX hosts; on Windows
 * these are still non-portable literals worth flagging.
 */
const ABS_POSIX = /(?:^|[^A-Za-z0-9_])\/(?:etc|usr|opt|var|home|root|bin|sbin)\/[^\s"'`)]*/g;

/**
 * Strip comments so that documentation of an absolute path does not count
 * as a violation. Only executable code is inspected.
 *
 * A leading shebang is also stripped: `#!/usr/bin/env node` is a POSIX
 * interpreter directive, not a machine path.
 */
function stripComments(text, ext) {
  if (ext === '.ps1') {
    return text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '$1')).join('\n');
  }
  if (ext === '.py') {
    return text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '$1')).join('\n');
  }
  // JS: remove /* */ blocks and // line comments.
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*#!.*$/, '').replace(/\/\/.*$/, ''))
    .join('\n');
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
    for (const pattern of [ABS_MACHINE, ABS_POSIX]) {
      const hits = line.match(pattern);
      if (!hits) continue;
      for (const h of hits) {
        const match = h.replace(/^[^A-Za-z0-9_]/, '');
        if (!match) continue;
        violations.push({ file: rel, line: i + 1, match, text: line.trim().slice(0, 120) });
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
  console.error(
    '\nFix: resolve paths via src/core/paths.js (CODE_ROOT / DATA_ROOT) or\n' +
    '    src/core/workspace-registry.json (machine-local workspaces and tools).'
  );
  process.exit(1);
}
console.log('no hardcoded absolute paths');
