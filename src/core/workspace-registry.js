'use strict';
/**
 * workspace-registry.js
 * ---------------------------------------------------------------------------
 * Single source of truth for machine-local paths (workspaces and external
 * tools). Nothing else in the repository may hardcode an absolute path.
 *
 * The manifest itself lives in `workspace-registry.json`, next to this file.
 * It is the ONLY file in the repository that names an absolute machine path,
 * and `tools/ci/check-paths.js` enforces that.
 *
 * Every entry may be overridden by an environment variable so the repository
 * stays portable:
 *   workspaces : CONTROLLER_LOOP_WS_<ID>
 *   tools      : CONTROLLER_LOOP_TOOL_<ID>
 *
 * This module is `core`: it may not require any other layer.
 *
 * Responsibilities:
 *   - resolve a workspace/tool path (manifest -> env override -> CODE_ROOT)
 *   - classify a workspace binding (allowlist / worktree / real directory)
 *   - validate a binding and return machine-readable issues
 */

const fs = require('node:fs');
const path = require('node:path');

const { CODE_ROOT } = require('./paths.js');

const MANIFEST_FILE = path.join(__dirname, 'workspace-registry.json');

/** Normalize a Windows path for comparison: lowercase, normalized separators. */
const normWin = (value) => path.win32.normalize(String(value || '')).toLowerCase();

let cachedManifest = null;

/**
 * Read the manifest. A missing or malformed manifest is a hard failure:
 * the registry is the only place allowed to name machine paths, so silently
 * degrading would reintroduce scattered hardcoding.
 */
function manifest() {
  if (cachedManifest) return cachedManifest;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  } catch (error) {
    throw new Error('WORKSPACE_REGISTRY_MANIFEST_UNREADABLE:' + String(error.message || error).slice(0, 160));
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.workspaces || !parsed.tools) {
    throw new Error('WORKSPACE_REGISTRY_MANIFEST_INVALID');
  }
  cachedManifest = parsed;
  return cachedManifest;
}

/**
 * Resolve one entry's absolute path.
 *
 * Resolution order:
 *   1. the entry's own `env_override` environment variable
 *   2. `path_source: "CODE_ROOT"` -> this repository
 *   3. the literal `path` in the manifest
 *
 * Returns null when the entry does not exist.
 */
function resolveEntry(kind, id) {
  const section = kind === 'tool' ? 'tools' : 'workspaces';
  const entry = manifest()[section] && manifest()[section][id];
  if (!entry) return null;

  let resolved = null;
  if (entry.env_override && process.env[entry.env_override]) {
    resolved = process.env[entry.env_override];
  } else if (entry.path_source === 'CODE_ROOT') {
    resolved = CODE_ROOT;
  } else if (entry.path) {
    resolved = entry.path;
  }
  if (!resolved) return null;
  return path.resolve(resolved);
}

/** Resolve a workspace path by id (e.g. 'main', 'ar03'). */
const workspacePath = (id) => resolveEntry('workspace', id);

/** Resolve an external tool path by id (e.g. 'edge', 'cursor'). */
const toolPath = (id) => resolveEntry('tool', id);

/** Every registered workspace id, in manifest order. */
function workspaceIds() {
  return Object.keys(manifest().workspaces);
}

/** Every registered tool id, in manifest order. */
function toolIds() {
  return Object.keys(manifest().tools);
}

/** The registered workspace id whose resolved path equals `value`, if any. */
function workspaceIdFor(value) {
  const wanted = normWin(value);
  for (const id of workspaceIds()) {
    const resolved = workspacePath(id);
    if (resolved && normWin(resolved) === wanted) return id;
  }
  return null;
}

/**
 * Describe a registered workspace by its manifest id.
 *
 * `kind` is one of:
 *   'repository'   - this repository (CODE_ROOT)
 *   'workspace'    - a plain allowlisted workspace directory
 *   'worktree'     - an allowlisted git worktree with an expected branch
 */
function describe(id) {
  const entry = manifest().workspaces && manifest().workspaces[id];
  if (!entry) return { id: null, kind: 'unknown', path: null, branch: null };
  return {
    id,
    kind: entry.kind || 'workspace',
    path: workspacePath(id),
    branch: entry.branch || null,
    purpose: entry.purpose || null
  };
}

/**
 * Describe a workspace binding without touching the filesystem.
 *
 * `kind` is one of:
 *   'repository'   - this repository (CODE_ROOT)
 *   'workspace'    - a plain allowlisted workspace directory
 *   'worktree'     - an allowlisted git worktree with an expected branch
 *   'unknown'      - not registered
 */
function describeWorkspace(value) {
  const id = workspaceIdFor(value);
  if (!id) return { id: null, kind: 'unknown', path: null, branch: null };
  return describe(id);
}

/**
 * Validate a workspace binding.
 *
 * Returns an array of issue codes; an empty array means the binding is
 * accepted. Issue codes are stable identifiers, not sentences:
 *
 *   WORKSPACE_NOT_ALLOWLISTED        the path is not a registered workspace
 *   WORKSPACE_NOT_REAL_DIRECTORY     the path is missing, or not a directory
 *   WORKSPACE_SYMLINK                the path is a symbolic link
 *   WORKSPACE_REALPATH_MISMATCH      realpath() disagrees with the request
 *   WORKSPACE_BINDING_UNVERIFIED     the filesystem could not be inspected
 *   WORKTREE_TOPLEVEL_MISMATCH       git top level is not the requested path
 *   WORKTREE_BRANCH_MISMATCH         git branch is not the expected branch
 *   WORKTREE_NOT_REGISTERED          git does not list this worktree
 */
function validateWorkspaceBinding(value, options = {}) {
  const requested = normWin(value);
  if (!requested) return ['WORKSPACE_NOT_ALLOWLISTED'];

  const descriptor = describeWorkspace(value);
  if (!descriptor.id) return ['WORKSPACE_NOT_ALLOWLISTED'];

  const target = descriptor.path;
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    return ['WORKSPACE_BINDING_UNVERIFIED:' + String(error.message || error).slice(0, 140)];
  }
  if (stat.isSymbolicLink()) return ['WORKSPACE_SYMLINK'];
  if (!stat.isDirectory()) return ['WORKSPACE_NOT_REAL_DIRECTORY'];

  let real;
  try {
    real = fs.realpathSync.native(target);
  } catch (error) {
    return ['WORKSPACE_BINDING_UNVERIFIED:' + String(error.message || error).slice(0, 140)];
  }
  if (normWin(real) !== requested) return ['WORKSPACE_REALPATH_MISMATCH'];

  if (descriptor.kind !== 'worktree') return [];

  return validateWorktree(target, real, descriptor.branch, {
    worktreeBase: options.worktreeBase || worktreeBase(descriptor.id)
  });
}

/**
 * The repository a worktree belongs to. Declared in the manifest as
 * `worktree_base`, resolved to that workspace's path.
 */
function worktreeBase(id) {
  const entry = manifest().workspaces[id];
  const baseId = entry && entry.worktree_base;
  if (!baseId) return path.dirname(realpathOf(workspacePath(id)));
  const base = workspacePath(baseId);
  return base || path.dirname(realpathOf(workspacePath(id)));
}

/** Resolve a path to its real form, falling back to the literal path. */
function realpathOf(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return target;
  }
}

/**
 * Validate a git worktree binding: the directory must be a git worktree,
 * checked out on the expected branch, and registered with the repository.
 */
function validateWorktree(target, real, expectedBranch, options = {}) {
  const git = options.git || defaultGit;
  if (!expectedBranch) return [];
  try {
    const top = git(['rev-parse', '--show-toplevel'], real);
    if (normWin(top) !== normWin(real)) return ['WORKTREE_TOPLEVEL_MISMATCH'];

    const branch = git(['branch', '--show-current'], real);
    if (branch !== expectedBranch) return ['WORKTREE_BRANCH_MISMATCH'];

    const base = options.worktreeBase || path.dirname(real);
    const registry = git(['worktree', 'list', '--porcelain'], base);
    const registered = registry.split(/\r?\n\r?\n/).some((block) => {
      const lines = block.split(/\r?\n/);
      const p = lines.find((x) => x.startsWith('worktree '))?.slice(9);
      const b = lines.find((x) => x.startsWith('branch '))?.slice(7);
      return !!p && normWin(p) === normWin(real) && b === 'refs/heads/' + expectedBranch;
    });
    if (!registered) return ['WORKTREE_NOT_REGISTERED'];
    return [];
  } catch (error) {
    return ['WORKSPACE_BINDING_UNVERIFIED:' + String(error.message || error).slice(0, 140)];
  }
}

/** Run a git subcommand inside `cwd` and return trimmed stdout. */
function defaultGit(args, cwd) {
  const cp = require('node:child_process');
  return cp
    .execFileSync('git.exe', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    })
    .trim();
}

/**
 * Report every registered workspace and tool with its resolution status.
 * Used by the diagnostics CLI and by the cutover runbook.
 */
function survey() {
  const workspaces = workspaceIds().map((id) => {
    const descriptor = describeWorkspace(id);
    const issues = validateWorkspaceBinding(descriptor.path);
    return {
      id,
      kind: descriptor.kind,
      purpose: descriptor.purpose,
      path: descriptor.path,
      exists: fs.existsSync(descriptor.path),
      issues
    };
  });
  const tools = toolIds().map((id) => {
    const resolved = toolPath(id);
    return {
      id,
      purpose: manifest().tools[id].purpose,
      path: resolved,
      exists: !!resolved && fs.existsSync(resolved)
    };
  });
  return { workspaces, tools };
}

module.exports = {
  MANIFEST_FILE,
  normWin,
  manifest,
  workspacePath,
  toolPath,
  workspaceIds,
  toolIds,
  workspaceIdFor,
  describe,
  describeWorkspace,
  validateWorkspaceBinding,
  survey
};
