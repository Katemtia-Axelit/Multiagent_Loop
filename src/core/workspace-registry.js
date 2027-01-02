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
 *   - read (never write) the versioned dynamic workspace sidecar
 *     `DATA_ROOT/state/worker-pool/dynamic-registry.v1.json`
 *
 * Dynamic workspaces
 * ------------------
 * The public resolvers (workspacePath / workspaceIds / workspaceIdFor /
 * describe / describeWorkspace / validateWorkspaceBinding / survey) resolve
 * static manifest entries first, exactly as before, and then the strictly
 * validated entries of the sidecar. A dynamic entry can never shadow a static
 * ID or path, and any invalid entry is excluded (fail closed) and reported
 * through `dynamicRegistryStatus()`. `forRoot(root)` returns the same API
 * bound to an explicit root (tests); `forRoot(null)` is the legacy
 * static-only view. Writing the sidecar belongs to worker-pool-store.js.
 */

const fs = require('node:fs');
const path = require('node:path');

const { CODE_ROOT, DATA_ROOT } = require('./paths.js');

const MANIFEST_FILE = path.join(__dirname, 'workspace-registry.json');
const DYNAMIC_SCHEMA_VERSION = 1;
const DYNAMIC_KIND = 'DYNAMIC_WORKSPACE_REGISTRY';
const DYNAMIC_MAX_BYTES = 64 * 1024;
const DYNAMIC_ID = /^[a-z0-9][a-z0-9-]{2,62}$/;
const DYNAMIC_WORKSPACE_STATES = new Set(['ACTIVE', 'RETIRED']);
const DYNAMIC_CAPABILITY_EXECUTORS = new Set(['cursor', 'agy-cli']);

function hasValidDynamicCapabilities(capabilities) {
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return false;
  const keys = Object.keys(capabilities);
  if (keys.length !== 1 || keys[0] !== 'executors') return false;
  const executors = capabilities.executors;
  if (!Array.isArray(executors) || !executors.length || executors.length > DYNAMIC_CAPABILITY_EXECUTORS.size) return false;
  const seen = new Set();
  for (const ex of executors) {
    if (!DYNAMIC_CAPABILITY_EXECUTORS.has(ex) || seen.has(ex)) return false;
    seen.add(ex);
  }
  return true;
}

/** Normalize a Windows path for comparison: lowercase, normalized separators. */
const normWin = (value) => path.win32.normalize(String(value || '')).toLowerCase();

/** A workspace cannot be nested in another workspace or contain one. */
function overlappingPaths(left, right) {
  const contains = (parent, child) => {
    const relative = path.win32.relative(normWin(parent), normWin(child));
    return relative === '' || (relative !== '..' && !relative.startsWith('..\\') && !path.win32.isAbsolute(relative));
  };
  return contains(left, right) || contains(right, left);
}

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

/** Static (manifest) resolution. Never consults the dynamic sidecar. */
const staticWorkspacePath = (id) => resolveEntry('workspace', id);

/** Resolve an external tool path by id (e.g. 'edge', 'cursor'). Static only. */
const toolPath = (id) => resolveEntry('tool', id);

/** Every static workspace id, in manifest order. */
function staticWorkspaceIds() {
  return Object.keys(manifest().workspaces);
}

/** Every registered tool id, in manifest order. */
function toolIds() {
  return Object.keys(manifest().tools);
}

/** The static workspace id whose resolved path equals `value`, if any. */
function staticWorkspaceIdFor(value) {
  const wanted = normWin(value);
  for (const id of staticWorkspaceIds()) {
    const resolved = staticWorkspacePath(id);
    if (resolved && normWin(resolved) === wanted) return id;
  }
  return null;
}

/** Describe a static workspace by its manifest id. */
function staticDescribe(id) {
  const entry = manifest().workspaces && manifest().workspaces[id];
  if (!entry) return null;
  return {
    id,
    kind: entry.kind || 'workspace',
    path: staticWorkspacePath(id),
    branch: entry.branch || null,
    purpose: entry.purpose || null
  };
}

/** Resolve a path to its real form, falling back to the literal path. */
function realpathOf(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return target;
  }
}

// ---------------------------------------------------------------------------
// Dynamic sidecar (read + validate only)
// ---------------------------------------------------------------------------

/** Location of the versioned sidecar under a data root. */
function dynamicRegistryPath(root) {
  return path.join(root, 'state', 'worker-pool', 'dynamic-registry.v1.json');
}

/**
 * Validate one dynamic workspace entry. Returns issue codes; [] means valid.
 *
 * `options.taken` is a Set of normalized paths already claimed by other
 * dynamic entries (duplicate detection).
 */
function validateDynamicWorkspace(id, entry, options = {}) {
  if (typeof id !== 'string' || !DYNAMIC_ID.test(id)) return ['DYNAMIC_WORKSPACE_ID_INVALID'];
  const lower = id.toLowerCase();
  if (staticWorkspaceIds().some((s) => s.toLowerCase() === lower)) {
    return ['DYNAMIC_WORKSPACE_ID_SHADOWS_STATIC'];
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ['DYNAMIC_WORKSPACE_ENTRY_INVALID'];
  const retired = entry.workspace_state === 'RETIRED';
  if (options.allowRetired !== true && retired) return ['DYNAMIC_WORKSPACE_RETIRED'];
  if (entry.kind !== 'workspace') return ['DYNAMIC_WORKSPACE_KIND_INVALID'];
  if (!DYNAMIC_CAPABILITY_EXECUTORS.has(entry.executor)) return ['DYNAMIC_WORKSPACE_EXECUTOR_INVALID'];
  if (entry.capabilities !== undefined && !hasValidDynamicCapabilities(entry.capabilities)) {
    return ['DYNAMIC_WORKSPACE_CAPABILITIES_INVALID'];
  }
  if (entry.workspace_state !== undefined && !DYNAMIC_WORKSPACE_STATES.has(entry.workspace_state)) {
    return ['DYNAMIC_WORKSPACE_STATE_INVALID'];
  }
  if (retired && (
      typeof entry.retired_at !== 'string' || !Number.isFinite(Date.parse(entry.retired_at)) ||
      typeof entry.retirement_reason !== 'string' || !entry.retirement_reason.trim())) {
    return ['DYNAMIC_WORKSPACE_RETIREMENT_EVIDENCE_INVALID'];
  }

  const requested = entry.path;
  if (typeof requested !== 'string' || !requested.trim() || requested.length > 400 ||
      requested !== requested.trim() || !path.isAbsolute(requested) ||
      requested.split(/[\\/]/).includes('..')) {
    return ['DYNAMIC_WORKSPACE_PATH_NOT_ABSOLUTE'];
  }

  let stat;
  try {
    stat = fs.lstatSync(requested);
  } catch {
    return ['DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY'];
  }
  if (stat.isSymbolicLink()) return ['DYNAMIC_WORKSPACE_SYMLINK'];
  if (!stat.isDirectory()) return ['DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY'];
  let real;
  try {
    real = fs.realpathSync.native(requested);
  } catch {
    return ['DYNAMIC_WORKSPACE_NOT_REAL_DIRECTORY'];
  }
  if (normWin(real) !== normWin(requested)) return ['DYNAMIC_WORKSPACE_REALPATH_MISMATCH'];

  for (const staticId of staticWorkspaceIds()) {
    const resolved = staticWorkspacePath(staticId);
    if (!resolved) continue;
    if (overlappingPaths(resolved, requested) || overlappingPaths(realpathOf(resolved), real)) {
      return ['DYNAMIC_WORKSPACE_PATH_SHADOWED'];
    }
  }
  const taken = options.taken;
  if (taken && [...taken].some(other => overlappingPaths(other, requested) || overlappingPaths(other, real))) {
    return ['DYNAMIC_WORKSPACE_PATH_DUPLICATE'];
  }
  return [];
}

/**
 * Read and validate the sidecar under `root`. Never throws and never writes.
 *
 * Returns { present, revision, workspaces, retired, resources, issues }:
 *   workspaces - only ACTIVE entries that passed validation (null-prototype map)
 *   retired    - validated RETIRED entries retained for audit only (no resolution)
 *   resources  - raw resource records; worker-pool-store validates them
 *   issues     - file-level and per-entry problems (entries are excluded)
 * A file-level problem yields an empty dynamic set.
 */
function readDynamicRegistry(root) {
  const result = { present: false, revision: 0, workspaces: Object.create(null),
    retired: Object.create(null), resources: [], issues: [] };
  if (!root) return result;
  const file = dynamicRegistryPath(root);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return result;
    result.present = true;
    result.issues.push('DYNAMIC_REGISTRY_UNREADABLE');
    return result;
  }
  result.present = true;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > DYNAMIC_MAX_BYTES) {
    result.issues.push('DYNAMIC_REGISTRY_UNREADABLE');
    return result;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    result.issues.push('DYNAMIC_REGISTRY_UNREADABLE');
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      parsed.schema_version !== DYNAMIC_SCHEMA_VERSION || parsed.kind !== DYNAMIC_KIND ||
      !Number.isSafeInteger(parsed.revision) || parsed.revision < 1 ||
      !parsed.workspaces || typeof parsed.workspaces !== 'object' || Array.isArray(parsed.workspaces) ||
      !Array.isArray(parsed.resources)) {
    result.issues.push('DYNAMIC_REGISTRY_SCHEMA_UNSUPPORTED');
    return result;
  }
  result.revision = parsed.revision;
  result.resources = parsed.resources;
  result.retired = Object.create(null);
  for (const [id, entry] of Object.entries(parsed.workspaces)) {
    if (entry && entry.workspace_state === 'RETIRED' &&
        validateDynamicWorkspace(id, entry, { allowRetired: true }).length === 0) {
      result.retired[id] = entry;
    }
  }
  const taken = new Set();
  for (const id of Object.keys(parsed.workspaces)) {
    const entry = parsed.workspaces[id];
    if (entry && entry.workspace_state === 'RETIRED') continue;
    const issues = validateDynamicWorkspace(id, entry, { taken });
    if (issues.length) {
      for (const code of issues) result.issues.push(code + ':' + String(id).slice(0, 63));
      continue;
    }
    taken.add(normWin(entry.path));
    taken.add(normWin(realpathOf(entry.path)));
    result.workspaces[id] = entry;
  }
  return result;
}

/** Summarize the dynamic sidecar for diagnostics. */
function dynamicRegistryStatus(root = DATA_ROOT) {
  const reg = readDynamicRegistry(root);
  return {
    present: reg.present,
    revision: reg.revision,
    workspace_ids: Object.keys(reg.workspaces),
    retired_workspace_ids: Object.keys(reg.retired),
    resources: reg.resources.length,
    issues: reg.issues.slice()
  };
}

// ---------------------------------------------------------------------------
// Views: the public API bound to one source of dynamic entries
// ---------------------------------------------------------------------------

const EMPTY_DYNAMIC = Object.freeze({
  present: false, revision: 0, workspaces: Object.freeze(Object.create(null)),
  retired: Object.freeze(Object.create(null)), resources: [], issues: []
});

/** `source` returns a readDynamicRegistry()-shaped record on every call. */
function makeView(source) {
  const dyn = () => source() || EMPTY_DYNAMIC;
  const dynamicEntry = (id) => {
    const workspaces = dyn().workspaces;
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(workspaces, id) ? workspaces[id] : null;
  };

  const workspacePath = (id) => {
    const resolved = staticWorkspacePath(id);
    if (resolved) return resolved;
    if (manifest().workspaces[id]) return null; // static id that does not resolve: never fall through
    const entry = dynamicEntry(id);
    return entry ? path.resolve(entry.path) : null;
  };

  const workspaceIds = () => staticWorkspaceIds().concat(Object.keys(dyn().workspaces));

  const workspaceIdFor = (value) => {
    const staticId = staticWorkspaceIdFor(value);
    if (staticId) return staticId;
    const wanted = normWin(value);
    for (const id of Object.keys(dyn().workspaces)) {
      if (normWin(path.resolve(dyn().workspaces[id].path)) === wanted) return id;
    }
    return null;
  };

  /** Describe a registered workspace by id (static first, then dynamic). */
  const describe = (id) => {
    const staticEntry = staticDescribe(id);
    if (staticEntry) return staticEntry;
    const entry = dynamicEntry(id);
    if (!entry) return { id: null, kind: 'unknown', path: null, branch: null };
    return {
      id,
      kind: 'workspace',
      path: path.resolve(entry.path),
      branch: null,
      purpose: entry.purpose || null,
      dynamic: true
    };
  };

  /** Describe a workspace binding by path without touching the filesystem. */
  const describeWorkspace = (value) => {
    const id = workspaceIdFor(value);
    if (!id) return { id: null, kind: 'unknown', path: null, branch: null };
    return describe(id);
  };

  const validateWorkspaceBinding = (value, options = {}) =>
    validateBindingWith(describeWorkspace, value, options);

  const survey = () => {
    const workspaces = workspaceIds().map((id) => {
      const isDynamic = !staticDescribe(id);
      const descriptor = describe(id);
      const issues = validateWorkspaceBinding(descriptor.path);
      return {
        id,
        kind: descriptor.kind,
        purpose: descriptor.purpose,
        path: descriptor.path,
        exists: !!descriptor.path && fs.existsSync(descriptor.path),
        issues,
        ...(isDynamic ? { dynamic: true } : {})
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
    return { workspaces, tools, dynamic_registry_issues: dyn().issues.slice() };
  };

  return Object.freeze({
    manifest, workspacePath, toolPath, workspaceIds, toolIds, workspaceIdFor,
    describe, describeWorkspace, validateWorkspaceBinding, survey
  });
}

/** Legacy static-only view when `root` is falsy; otherwise bound to `root`. */
function forRoot(root) {
  return makeView(root ? () => readDynamicRegistry(root) : () => EMPTY_DYNAMIC);
}

/** View over an already-read (or candidate) registry record. Pure. */
function forRegistry(record) {
  return makeView(() => record);
}

// ---------------------------------------------------------------------------
// Binding validation
// ---------------------------------------------------------------------------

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
function validateBindingWith(describeWorkspace, value, options = {}) {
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
 * `worktree_base`, resolved to that workspace's path. Worktrees are static only.
 */
function worktreeBase(id) {
  const entry = manifest().workspaces[id];
  const baseId = entry && entry.worktree_base;
  if (!baseId) return path.dirname(realpathOf(staticWorkspacePath(id)));
  const base = staticWorkspacePath(baseId);
  return base || path.dirname(realpathOf(staticWorkspacePath(id)));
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

// The default view resolves the DATA_ROOT sidecar, so the public exports are
// what the dispatcher and AGY callers already use.
const defaultView = forRoot(DATA_ROOT);

module.exports = {
  MANIFEST_FILE,
  normWin,
  manifest,
  workspacePath: defaultView.workspacePath,
  toolPath,
  workspaceIds: defaultView.workspaceIds,
  toolIds,
  workspaceIdFor: defaultView.workspaceIdFor,
  describe: defaultView.describe,
  describeWorkspace: defaultView.describeWorkspace,
  validateWorkspaceBinding: defaultView.validateWorkspaceBinding,
  survey: defaultView.survey,
  forRoot,
  forRegistry,
  dynamicRegistryPath,
  readDynamicRegistry,
  validateDynamicWorkspace,
  dynamicRegistryStatus,
  DYNAMIC_SCHEMA_VERSION,
  DYNAMIC_KIND,
  DYNAMIC_WORKSPACE_STATES
};
