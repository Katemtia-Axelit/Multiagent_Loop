'use strict';
/**
 * worktree.js
 * ---------------------------------------------------------------------------
 * Execution layer: per-task worktree isolation.
 *
 * Isolation is PER TASK, not per batch: tasks in one batch may have
 * overlapping write scopes, so batch-level isolation would let parallel
 * tasks tread on each other.
 *
 * The worktree lives at `DATA_ROOT/worktrees/<TASK_TOKEN>` - OUTSIDE the
 * repository. That is what keeps `check:artifacts` green: a worktree
 * inside the repository would mix machine-local state into version
 * control.
 *
 * The branch is `task/<TASK_TOKEN>`, based on the repository's HEAD at
 * dispatch time.
 *
 * This module is `execution`. See PLAN_MULTIAGENT_LOOP.md §3.3.2.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const paths = require('../core/paths.js');

/**
 * The worktree root.
 * @param {string} dataRoot
 * @returns {string}
 */
function worktreesRoot(dataRoot) {
  return path.join(dataRoot, 'worktrees');
}

/**
 * Sanitize a task token into a single safe path segment.
 *
 * A token is an identifier, not a path. Anything that could act as a
 * separator or a traversal is folded away, and no dot run survives -
 * `..` must never appear in a path segment.
 *
 * @param {string} taskToken
 * @returns {string}
 */
function safeSegment(taskToken) {
  const folded = String(taskToken || '')
    .replace(/[^A-Za-z0-9_.-]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._]+/, '')
    .replace(/[._]+$/, '');
  return folded || 'unnamed';
}

/**
 * The worktree path of a task.
 * @param {string} dataRoot
 * @param {string} taskToken
 * @returns {string}
 */
function worktreePath(dataRoot, taskToken) {
  return path.join(worktreesRoot(dataRoot), safeSegment(taskToken));
}

/**
 * The branch of a task.
 * @param {string} taskToken
 * @returns {string}
 */
function branchFor(taskToken) {
  return 'task/' + safeSegment(taskToken);
}

/**
 * Run a git command in a repository, returning its stdout.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  }).trim();
}

/**
 * The current HEAD SHA of a repository.
 * @param {string} repoRoot
 * @returns {string}
 */
function headSha(repoRoot) {
  return git(repoRoot, ['rev-parse', 'HEAD']);
}

/**
 * Is `target` inside (or equal to) `repoRoot`?
 * Normalized via `path.resolve` and case-insensitive on Windows.
 */
function isInsideRepository(target, repoRoot) {
  const normTarget = path.resolve(target);
  const normRepo = path.resolve(repoRoot);
  if (process.platform === 'win32') {
    const t = normTarget.toLowerCase();
    const r = normRepo.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return normTarget === normRepo || normTarget.startsWith(normRepo + path.sep);
}

/**
 * Create the isolation plan for a task.
 *
 * The plan is DATA, not an action: creating the worktree is a write, and
 * the caller decides when to make it.
 *
 * @param {object} params {dataRoot, taskToken, repoRoot}
 * @returns {object}
 */
function plan(params) {
  const p = params || {};
  const dataRoot = p.dataRoot || paths.DATA_ROOT;
  const repoRoot = p.repoRoot || paths.CODE_ROOT;
  const target = worktreePath(dataRoot, p.taskToken);
  const branch = branchFor(p.taskToken);
  return {
    task_token: p.taskToken,
    worktree_path: target,
    branch,
    base_sha: p.baseSha || null,
    repo_root: repoRoot,
    // The worktree MUST be outside the repository. If a caller ever asks
    // for one inside, the plan says so rather than silently doing it.
    outside_repository: !isInsideRepository(target, repoRoot),
    exists: fs.existsSync(target)
  };
}

/**
 * Create the worktree for a task.
 *
 * @param {object} params {dataRoot, taskToken, repoRoot, baseSha}
 * @returns {{ok:boolean, reason:string, worktree_path:string, branch:string, base_sha:string}}
 */
function create(params) {
  const p = params || {};
  const dataRoot = p.dataRoot || paths.DATA_ROOT;
  const repoRoot = p.repoRoot || paths.CODE_ROOT;
  const target = worktreePath(dataRoot, p.taskToken);
  const branch = branchFor(p.taskToken);

  if (isInsideRepository(target, repoRoot)) {
    return {
      ok: false,
      reason: 'WORKTREE_MUST_BE_OUTSIDE_THE_REPOSITORY',
      worktree_path: target,
      branch,
      base_sha: null
    };
  }

  if (fs.existsSync(target)) {
    return {
      ok: true,
      reason: 'WORKTREE_ALREADY_EXISTS',
      worktree_path: target,
      branch,
      base_sha: p.baseSha || headSha(repoRoot)
    };
  }

  fs.mkdirSync(worktreesRoot(dataRoot), { recursive: true });

  const base = p.baseSha || headSha(repoRoot);
  try {
    git(repoRoot, ['worktree', 'add', '-b', branch, target, base]);
  } catch (error) {
    // The branch may already exist from an earlier, abandoned run.
    try {
      git(repoRoot, ['worktree', 'add', target, branch]);
    } catch (second) {
      return {
        ok: false,
        reason: 'WORKTREE_CREATE_FAILED:' + (second && second.message ? second.message.split('\n')[0] : 'unknown'),
        worktree_path: target,
        branch,
        base_sha: base
      };
    }
  }
  return { ok: true, reason: 'WORKTREE_CREATED', worktree_path: target, branch, base_sha: base };
}

/**
 * The changed files of a worktree, relative to its base.
 *
 * READ-ONLY: it runs `git diff --name-only` and never modifies anything.
 *
 * @param {object} params {worktreePath, baseSha}
 * @returns {{ok:boolean, files:string[], reason:string}}
 */
function changedFiles(params) {
  const p = params || {};
  if (!p.worktreePath || !fs.existsSync(p.worktreePath)) {
    return { ok: false, files: [], reason: 'WORKTREE_MISSING' };
  }
  const base = p.baseSha || 'HEAD';
  try {
    const trackedOut = git(p.worktreePath, ['diff', '--name-only', base]);
    const untrackedOut = git(p.worktreePath, ['ls-files', '--others', '--exclude-standard']);
    const tracked = trackedOut ? trackedOut.split(/\r?\n/).filter(Boolean) : [];
    const untracked = untrackedOut ? untrackedOut.split(/\r?\n/).filter(Boolean) : [];
    const files = [...new Set([...tracked, ...untracked])];
    return { ok: true, files, reason: 'DIFF_READ' };
  } catch (error) {
    return { ok: false, files: [], reason: 'DIFF_FAILED' };
  }
}

/**
 * Remove a worktree. The caller must confirm; this is destructive.
 *
 * @param {object} params {dataRoot, taskToken, repoRoot}
 * @returns {{ok:boolean, reason:string}}
 */
function remove(params) {
  const p = params || {};
  const dataRoot = p.dataRoot || paths.DATA_ROOT;
  const repoRoot = p.repoRoot || paths.CODE_ROOT;
  const target = worktreePath(dataRoot, p.taskToken);
  if (!fs.existsSync(target)) return { ok: true, reason: 'WORKTREE_ABSENT' };
  try {
    git(repoRoot, ['worktree', 'remove', '--force', target]);
  } catch (error) {
    return { ok: false, reason: 'WORKTREE_REMOVE_FAILED' };
  }
  return { ok: true, reason: 'WORKTREE_REMOVED' };
}

module.exports = {
  worktreesRoot,
  safeSegment,
  worktreePath,
  branchFor,
  headSha,
  plan,
  create,
  changedFiles,
  remove
};
