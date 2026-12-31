'use strict';
// Read-only Git and file observations shared by scope and recovery contracts.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { checkBoundedFile } = require('./scope-policy.js');
const { hash, check } = require('./derived-build-scope.js');
function git(workspace, args) {
  const result = cp.spawnSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true,
    timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
  check(!result.error && result.status === 0, 'DERIVED_SCOPE_GIT_UNVERIFIED');
  return result.stdout;
}
function safeFile(workspace, relative) {
  check(checkBoundedFile(relative) === relative, 'DERIVED_SCOPE_FILE_INVALID');
  let current = path.resolve(workspace);
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try { check(!fs.lstatSync(current).isSymbolicLink(), 'DERIVED_SCOPE_SYMLINK'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return current;
}
function dirtySnapshot(workspace) {
  const tracked = git(workspace, ['diff', '--name-only', '--no-renames', '-z', 'HEAD']);
  const untracked = git(workspace, ['ls-files', '--others', '--exclude-standard', '-z']);
  const names = [...new Set((tracked + untracked).split('\0').filter(Boolean))].sort();
  check(names.length <= 10000, 'DERIVED_SCOPE_DIRTY_LIMIT');
  return names.map(name => {
    // Existing user files can have paths outside the permitted write syntax. Preserve them as opaque hashes.
    const absolute = path.resolve(workspace, name);
    check(absolute.startsWith(path.resolve(workspace) + path.sep), 'DERIVED_SCOPE_GIT_PATH_INVALID');
    let digest = 'ABSENT';
    try {
      const stat = fs.lstatSync(absolute);
      digest = stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024
        ? hash(fs.readFileSync(absolute)) : 'UNREADABLE';
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { path: name, sha256: digest };
  });
}
function baseline(workspace) {
  const top = git(workspace, ['rev-parse', '--show-toplevel']).trim();
  // Git can expand Windows short paths differently from Node's temporary directory.
  // Resolve both through the filesystem before comparing their identities.
  const physical = value => fs.realpathSync.native(path.resolve(value)).toLowerCase();
  check(physical(top) === physical(workspace), 'DERIVED_SCOPE_GIT_ROOT_MISMATCH');
  const head = git(workspace, ['rev-parse', 'HEAD']).trim();
  check(/^[0-9a-f]{40}$/i.test(head), 'DERIVED_SCOPE_BASE_INVALID');
  return { head, dirty: dirtySnapshot(workspace) };
}
module.exports = { git, safeFile, dirtySnapshot, baseline };
