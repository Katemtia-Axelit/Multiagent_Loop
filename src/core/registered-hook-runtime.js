'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

// Only a clean, released runtime with the identical installed adapter may
// supply the consumer for a registered workspace hook.
function verifyPinnedRuntime(root, commit, installedAdapter,
  trustedRepo = require('./workspace-registry.js').workspacePath('multiagent-loop')) {
  if (typeof root !== 'string' || !path.isAbsolute(root) ||
      !/^[a-f0-9]{40}$/i.test(commit || '') ||
      typeof installedAdapter !== 'string' || !path.isAbsolute(installedAdapter) ||
      typeof trustedRepo !== 'string' || !path.isAbsolute(trustedRepo)) {
    throw Error('HOOK_RUNTIME_IDENTITY_INVALID');
  }
  let rootReal, trustedReal;
  try {
    const rootStat = fs.lstatSync(root);
    const trustedStat = fs.lstatSync(trustedRepo);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() ||
        !trustedStat.isDirectory() || trustedStat.isSymbolicLink()) {
      throw Error('HOOK_RUNTIME_IDENTITY_INVALID');
    }
    rootReal = fs.realpathSync(root);
    trustedReal = fs.realpathSync(trustedRepo);
  } catch {
    throw Error('HOOK_RUNTIME_IDENTITY_INVALID');
  }
  if (path.resolve(root).toLowerCase() !== rootReal.toLowerCase() ||
      path.resolve(trustedRepo).toLowerCase() !== trustedReal.toLowerCase()) {
    throw Error('HOOK_RUNTIME_IDENTITY_INVALID');
  }
  const git = args => cp.execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10000
  }).trim();
  if (path.resolve(git(['rev-parse', '--show-toplevel'])).toLowerCase() !== path.resolve(root).toLowerCase() ||
      git(['rev-parse', 'HEAD']).toLowerCase() !== commit.toLowerCase() ||
      git(['status', '--porcelain', '--untracked-files=normal'])) throw Error('HOOK_RUNTIME_VERSION_MISMATCH');
  try {
    cp.execFileSync('git', ['-C', trustedRepo, 'merge-base', '--is-ancestor', commit,
      'refs/remotes/origin/master'], { windowsHide: true, timeout: 10000, stdio: 'ignore' });
  } catch { throw Error('HOOK_RUNTIME_NOT_RELEASED'); }
  const adapter = path.join(root, 'src', 'watchers', 'cursor-lifecycle-hook.js');
  const consumer = path.join(root, 'src', 'watchers', 'cursor-hook-wake-consumer.js');
  const digest = file => {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('HOOK_RUNTIME_FILE_INVALID');
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
  };
  const installedDigest = digest(installedAdapter);
  if (digest(adapter) !== installedDigest) throw Error('HOOK_RUNTIME_ADAPTER_MISMATCH');
  return { consumer, consumer_sha256: digest(consumer), adapter_sha256: installedDigest };
}
module.exports = { verifyPinnedRuntime };
