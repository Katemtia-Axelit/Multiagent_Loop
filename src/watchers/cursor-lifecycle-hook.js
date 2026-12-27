'use strict';

// Project hook adapter: lifecycle evidence/fencing runs before the unchanged
// afterAgentResponse consumer. It never sends a wake from stop/sessionEnd.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { DATA_ROOT, CODE_ROOT } = require('../core/paths.js');
const terminalEvidence = require('../core/cursor-terminal-evidence.js');
const crypto = require('node:crypto');

// A registered workspace can load this adapter from the canonical checkout
// while the controller runs from an immutable release checkout. Only a clean,
// exact commit with the identical adapter may supply the wake consumer.
function verifyPinnedRuntime(root, commit, installedAdapter = __filename,
  trustedRepo = require('../core/workspace-registry.js').workspacePath('multiagent-loop')) {
  if (typeof root !== 'string' || !path.isAbsolute(root) ||
      !/^[a-f0-9]{40}$/i.test(commit || '') ||
      path.resolve(root).toLowerCase() !== fs.realpathSync(root).toLowerCase()) throw Error('HOOK_RUNTIME_IDENTITY_INVALID');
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
  if (digest(adapter) !== digest(installedAdapter)) throw Error('HOOK_RUNTIME_ADAPTER_MISMATCH');
  return { consumer, consumer_sha256: digest(consumer) };
}

function boundConsumer(event, root) {
  const pool = require('../core/worker-pool-store.js');
  const store = require('../core/cursor-wake-binding-store.js');
  const roots = event.workspace_roots;
  const norm = value => typeof value === 'string' ? path.resolve(value).toLowerCase() : '';
  if (!Array.isArray(roots) || roots.length !== 1) return null;
  const leases = pool.readLeases(root).filter(l => norm(l.workspace_path) === norm(roots[0]) &&
    ['RESERVED', 'ACTIVE', 'UNKNOWN'].includes(l.state));
  if (leases.length !== 1) return null;
  const lease = leases[0], binding = store.readTaskBinding(root, lease.task_token);
  if (!binding || binding.task_id !== lease.task_id || binding.task_token !== lease.task_token ||
      norm(binding.expected_workspace) !== norm(roots[0]) ||
      (binding.conversation_id && binding.conversation_id !== event.conversation_id)) return null;
  const pin = binding.preflight;
  if (!pin?.runtime_root && !pin?.runtime_commit) return null;
  const verified = verifyPinnedRuntime(pin.runtime_root, pin.runtime_commit);
  if (pin.consumer !== verified.consumer || pin.runtime_consumer_sha256 !== verified.consumer_sha256)
    throw Error('HOOK_RUNTIME_CONSUMER_MISMATCH');
  return verified.consumer;
}

function emit(value, output = process.stdout) {
  output.write(JSON.stringify(value) + '\n');
}
function runConsumer(raw, { dataRoot = DATA_ROOT, consumerPath = path.join(CODE_ROOT,
  'src', 'watchers', 'cursor-hook-wake-consumer.js'), registeredWorkspaceRoot, spawnSync = cp.spawnSync } = {}) {
  const stat = fs.lstatSync(consumerPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('WAKE_CONSUMER_UNAVAILABLE');
  const result = spawnSync(process.execPath, [consumerPath], { input: JSON.stringify(raw), encoding: 'utf8',
    windowsHide: true, timeout: 620000, maxBuffer: 1024 * 1024,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: dataRoot,
      ...(registeredWorkspaceRoot ? { CONTROLLER_LOOP_WS_MULTIAGENT_LOOP: registeredWorkspaceRoot } : {}) } });
  return result;
}
function route(raw, options = {}) {
  let event;
  try { event = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { return { status: 'HOOK_EVENT_INVALID_NO_SEND', no_retry: true }; }
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { status: 'HOOK_EVENT_INVALID_NO_SEND', no_retry: true };
  }
  const root = options.dataRoot || DATA_ROOT;
  if (event.hook_event_name === 'stop' || event.hook_event_name === 'sessionEnd') {
    return terminalEvidence.recordTerminal(root, event, { now: options.now });
  }
  if (event.hook_event_name !== 'afterAgentResponse') return { status: 'IGNORED_EVENT' };
  if (terminalEvidence.isFenced(root, event)) return { status: 'LATE_GENERATION_FENCED_NO_SEND',
    conversation_id: event.conversation_id || null, generation_id: event.generation_id || null, no_retry: true };
  try {
    const consumer = options.runConsumer ? null : boundConsumer(event, root);
    const result = (options.runConsumer || runConsumer)(event,
      consumer ? { ...options, consumerPath: consumer,
        registeredWorkspaceRoot: require('../core/workspace-registry.js').workspacePath('multiagent-loop') } : options);
    if (result.error) return { status: 'WAKE_CONSUMER_LAUNCH_FAILED_NO_RETRY',
      error_code: String(result.error.code || 'CONSUMER_LAUNCH_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48) };
    if (result.status !== 0) return { status: 'WAKE_CONSUMER_EXITED_NO_RETRY',
      exit_code: Number.isInteger(result.status) ? result.status : null };
    return { status: 'WAKE_CONSUMER_HANDLED', stdout: result.stdout || '' };
  } catch (error) {
    return { status: 'WAKE_CONSUMER_LAUNCH_FAILED_NO_RETRY',
      error_code: String(error.code || error.message || 'CONSUMER_LAUNCH_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48) };
  }
}

if (require.main === module) {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    const event = JSON.parse(raw);
    const result = route(event);
    if (event?.hook_event_name === 'afterAgentResponse' && result.status === 'WAKE_CONSUMER_HANDLED' &&
        typeof result.stdout === 'string') process.stdout.write(result.stdout);
    else emit(result);
  }
  catch (error) { emit({ status: 'LIFECYCLE_HOOK_ERROR_NO_SEND',
    error_code: String(error.code || error.message || 'HOOK_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48) }); process.exitCode = 1; }
}

module.exports = { route, runConsumer, verifyPinnedRuntime, boundConsumer };
