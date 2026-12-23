'use strict';
/**
 * scope-policy.js
 * ---------------------------------------------------------------------------
 * Write-scope authorization and the post-hoc diff gate.
 *
 * Two tracks:
 *   scope.kind = "files"  - up to 32 concrete relative file paths. Exactly
 *                           the existing `boundedFile` semantics, unchanged.
 *   scope.kind = "module" - a directory root plus include/exclude globs.
 *                           This is what makes a module-level task
 *                           expressible at all; the existing runner rejects
 *                           directory roots and wildcards outright.
 *
 * The diff gate (`diffAgainstScope`) is READ-ONLY: it judges a set of
 * changed paths against a scope. It never merges, never writes, never
 * modifies git state.
 *
 * This module is `core`: pure functions plus read-only filesystem checks.
 * See PLAN_MULTIAGENT_LOOP.md §4.2.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Prefixes a task may never write, regardless of scope. */
const PROTECTED_PREFIXES = ['data', 'config', 'src/notes', '.cursor', '.git', 'static/vendor'];

/** Maximum concrete file paths in a formal task write scope. */
const MAX_WRITE_SCOPE_FILES = 32;
/** Deliverable summaries remain separately bounded. */
const MAX_DELIVERABLES = 8;

/**
 * Validate a concrete file path against the `files` scope rules.
 *
 * Rejects: empty, too long, backslashes, colons, wildcards, absolute paths,
 * trailing slashes, `.`/`..` segments, dot-prefixed segments, and any path
 * under a protected prefix.
 *
 * @param {string} value repo-relative path
 * @returns {string} the path when valid, otherwise an issue code
 */
function checkBoundedFile(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 190) {
    return 'INVALID_WRITE_SCOPE';
  }
  if (value.includes('\\') || value.includes(':') || value.includes('*') ||
      value.startsWith('/') || value.endsWith('/')) {
    return 'UNSAFE_SCOPE_SYNTAX';
  }
  const parts = value.split('/');
  if (!parts.every((x) => x !== '' && x !== '.' && x !== '..' && !x.startsWith('.'))) {
    return 'UNSAFE_SCOPE_TRAVERSAL';
  }
  if (matchesProtected(value)) return 'PROTECTED_SCOPE';
  return value;
}

/** Does this path fall under a protected prefix? */
function matchesProtected(value) {
  const lower = String(value).toLowerCase();
  return PROTECTED_PREFIXES.some((prefix) => {
    const p = prefix.toLowerCase();
    return lower === p || lower.startsWith(p + '/');
  });
}

/**
 * Validate a scope object.
 *
 * @param {object} scope  {kind, files, modules, protected_prefixes}
 * @param {object} options {mode: 'ALLOW' | 'READ_ONLY'}
 * @returns {string[]} issue codes; empty means the scope is valid
 */
function validateScope(scope, options = {}) {
  const issues = [];
  const mode = options.mode || 'READ_ONLY';

  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    return ['INVALID_SCOPE'];
  }
  const kind = scope.kind || 'files';
  if (kind !== 'files' && kind !== 'module') {
    issues.push('INVALID_SCOPE_KIND');
    return issues;
  }

  if (kind === 'files') {
    const files = scope.files;
    if (!Array.isArray(files)) {
      issues.push('WRITE_SCOPE_INVALID');
    } else {
      if (files.length > MAX_WRITE_SCOPE_FILES) issues.push('WRITE_SCOPE_TOO_MANY_FILES');
      if (mode === 'ALLOW' && files.length === 0) issues.push('MUTATION_SCOPE_EMPTY');
      if (mode === 'READ_ONLY' && files.length > 0) issues.push('READONLY_SCOPE_NOT_EMPTY');
      if (new Set(files).size !== files.length) issues.push('DUPLICATE_WRITE_SCOPE');
      for (const name of files) {
        const result = checkBoundedFile(name);
        if (result !== name) issues.push(result);
      }
    }
    return [...new Set(issues)];
  }

  // kind === 'module'
  const modules = scope.modules;
  if (!Array.isArray(modules) || modules.length === 0) {
    issues.push('MODULE_SCOPE_INVALID');
    return [...new Set(issues)];
  }
  if (mode === 'READ_ONLY' && modules.length > 0) {
    // A module scope still declares potential writes; READ_ONLY forbids it.
    issues.push('READONLY_SCOPE_NOT_EMPTY');
  }
  for (const entry of modules) {
    const result = checkModuleRoot(entry);
    if (result !== true) issues.push(result);
  }
  return [...new Set(issues)];
}

/**
 * Validate one module scope entry.
 * @returns {true|string} true, or an issue code
 */
function checkModuleRoot(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'MODULE_SCOPE_INVALID';
  const root = entry.root;
  if (typeof root !== 'string' || !root.trim()) return 'MODULE_SCOPE_ROOT_MISSING';
  if (root === '.' || root === './' || root.startsWith('/') || root.includes('\\')) {
    return 'MODULE_SCOPE_ROOT_INVALID';
  }
  if (root.split('/').some((x) => x === '..' || x === '.')) return 'MODULE_SCOPE_ROOT_INVALID';
  if (matchesProtected(root)) return 'PROTECTED_SCOPE';
  for (const list of [entry.include, entry.exclude]) {
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) return 'MODULE_SCOPE_GLOB_INVALID';
    for (const pattern of list) {
      if (typeof pattern !== 'string' || !pattern.trim()) return 'MODULE_SCOPE_GLOB_INVALID';
      if (pattern.includes('\\') || pattern.startsWith('/')) return 'MODULE_SCOPE_GLOB_INVALID';
      if (pattern.split('/').some((x) => x === '..')) return 'MODULE_SCOPE_GLOB_INVALID';
      const stripped = pattern.replace(/\*+$/, '').replace(/\/+$/, '');
      if (stripped && (matchesProtected(stripped) || matchesProtected(normalizeRepoPath(root) + '/' + stripped))) {
        return 'PROTECTED_SCOPE';
      }
    }
  }
  return true;
}

/**
 * Resolve a scope into the set of permitted paths and the roots that are
 * searched for module scopes.
 *
 * @param {object} scope    the scope object
 * @param {string} repoRoot absolute repository root
 * @returns {{allowed:Set<string>, roots:string[], kind:string}}
 */
function resolveScope(scope, repoRoot) {
  const kind = (scope && scope.kind) || 'files';
  const allowed = new Set();
  const roots = [];

  if (kind === 'files') {
    for (const name of (scope && scope.files) || []) {
      if (checkBoundedFile(name) === name) {
        allowed.add(normalizeRepoPath(name));
        roots.push(path.join(repoRoot, name));
      }
    }
    return { allowed, roots, kind };
  }

  for (const entry of (scope && scope.modules) || []) {
    if (checkModuleRoot(entry) !== true) continue;
    const root = normalizeRepoPath(entry.root);
    roots.push(path.join(repoRoot, root));
    for (const file of walkRepo(repoRoot, root)) {
      if (moduleAllows(entry, file)) allowed.add(file);
    }
  }
  return { allowed, roots, kind };
}

/** Normalize a repo-relative path to forward slashes, no leading `./`. */
function normalizeRepoPath(value) {
  return String(value).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/**
 * Walk the repository under `root`, returning repo-relative file paths.
 * Symlinked directories are not followed.
 */
function walkRepo(repoRoot, root) {
  const out = [];
  const base = path.join(repoRoot, root);
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        stack.push(abs);
        continue;
      }
      if (entry.isFile()) {
        out.push(normalizeRepoPath(path.relative(repoRoot, abs).split(path.sep).join('/')));
      }
    }
  }
  return out;
}

/**
 * Does the module entry permit this repo-relative file?
 * `exclude` always wins over `include`.
 */
function moduleAllows(entry, file) {
  const normalizedFile = normalizeRepoPath(file);
  if (matchesProtected(normalizedFile)) return false;
  const root = normalizeRepoPath(entry.root);
  if (normalizedFile !== root && !normalizedFile.startsWith(root + '/')) return false;
  const exclude = entry.exclude || [];
  if (exclude.some((pattern) => globMatch(pattern, normalizedFile, root))) return false;
  const include = entry.include;
  if (!include || include.length === 0) return true;
  return include.some((pattern) => globMatch(pattern, normalizedFile, root));
}

/**
 * Match a limited glob against a path relative to the module root.
 *
 * Supported forms:
 *   `*`          - one path segment
 *   `**`         - any number of path segments (as a whole segment)
 *   `a` + `**` + `/b`  - any depth between a and b
 *   `a` + `**`        - everything under a
 */
function globMatch(pattern, file, root) {
  const relative = file.startsWith(root + '/') ? file.slice(root.length + 1) : file;
  const regex = globToRegExp(pattern);
  return regex.test(relative) || regex.test(file);
}

/** Translate a limited glob into an anchored regular expression. */
function globToRegExp(pattern) {
  const normalized = String(pattern).replace(/\\/g, '/').replace(/^\.\//, '');
  let source = '';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        // `**` consumes any depth, including the separator.
        if (normalized[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 3;
          continue;
        }
        source += '.*';
        i += 2;
        continue;
      }
      source += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      source += '[^/]';
      i += 1;
      continue;
    }
    source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i += 1;
  }
  return new RegExp('^' + source + '$');
}

/**
 * The post-hoc diff gate: judge a set of changed files against a scope.
 *
 * This function is READ-ONLY. It does not merge, does not write, does not
 * touch git.
 *
 * @param {object} params {scope, changedFiles, repoRoot}
 * @returns {{ok:boolean, violations:Array, changedCount:number, authorizedCount:number,
 *            ratio:number, overBudget:boolean}}
 */
function diffAgainstScope(params) {
  const scope = params && params.scope;
  const changedFiles = (params && params.changedFiles) || [];
  const repoRoot = params && params.repoRoot;
  const resolved = resolveScope(scope, repoRoot);
  const authorizedCount = resolved.allowed.size;

  const violations = [];
  const isModuleScope = (scope && scope.kind) === 'module';
  const validModules = isModuleScope
    ? ((scope && scope.modules) || []).filter((entry) => checkModuleRoot(entry) === true)
    : [];

  for (const raw of changedFiles) {
    const file = normalizeRepoPath(raw);
    if (matchesProtected(file)) {
      violations.push({ file, code: 'SCOPE_VIOLATION' });
      continue;
    }
    if (isModuleScope) {
      if (validModules.some((entry) => moduleAllows(entry, file))) continue;
    } else if (resolved.allowed.has(file)) {
      continue;
    }
    violations.push({ file, code: 'SCOPE_VIOLATION' });
  }

  const changedCount = changedFiles.length;
  // The 150% criterion: a task that changed substantially more files than
  // it was authorized for is a signal to escalate, not merely to fail.
  const ratio = authorizedCount > 0 ? changedCount / authorizedCount : (changedCount > 0 ? Infinity : 0);
  const overBudget = authorizedCount > 0 && changedCount > authorizedCount * 1.5;

  return {
    ok: violations.length === 0,
    violations,
    changedCount,
    authorizedCount,
    ratio,
    overBudget
  };
}

/**
 * Are the deliverables of a task inside its scope?
 * @returns {string[]} issue codes
 */
function checkDeliverables(scope, deliverables) {
  const issues = [];
  if (!Array.isArray(deliverables) || deliverables.length === 0) {
    issues.push('DELIVERABLES_REQUIRED');
    return issues;
  }
  if (deliverables.length > MAX_DELIVERABLES) issues.push('DELIVERABLES_TOO_MANY');
  if ((scope && scope.kind) === 'files') {
    const files = (scope && scope.files) || [];
    for (const item of deliverables) {
      if (!files.includes(item)) issues.push('DELIVERABLE_NOT_IN_SCOPE');
    }
    return [...new Set(issues)];
  }
  if ((scope && scope.kind) === 'module') {
    const validModules = ((scope && scope.modules) || []).filter((entry) => checkModuleRoot(entry) === true);
    for (const item of deliverables) {
      const normalized = normalizeRepoPath(item);
      if (!validModules.some((entry) => moduleAllows(entry, normalized))) {
        issues.push('DELIVERABLE_NOT_IN_SCOPE');
      }
    }
    return [...new Set(issues)];
  }
  return [...new Set(issues)];
}

module.exports = {
  PROTECTED_PREFIXES,
  MAX_FILES: MAX_WRITE_SCOPE_FILES,
  MAX_WRITE_SCOPE_FILES,
  MAX_DELIVERABLES,
  checkBoundedFile,
  matchesProtected,
  validateScope,
  checkModuleRoot,
  resolveScope,
  moduleAllows,
  globMatch,
  globToRegExp,
  diffAgainstScope,
  checkDeliverables,
  normalizeRepoPath
};
