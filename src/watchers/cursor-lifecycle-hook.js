'use strict';

// Project hook adapter: lifecycle evidence/fencing runs before the unchanged
// afterAgentResponse consumer. It never sends a wake from stop/sessionEnd.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { DATA_ROOT, CODE_ROOT } = require('../core/paths.js');
const terminalEvidence = require('../core/cursor-terminal-evidence.js');
const { verifyPinnedRuntime } = require('../core/registered-hook-runtime.js');
const isolatedBinding = require('../core/isolated-hook-binding.js');

const SAFE_ERROR_CODE = (error, fallback) =>
  String(error?.code || error?.message || fallback).replace(/[^A-Z0-9_]/gi, '').slice(0, 64) || fallback;
const ISOLATED_SUCCESS_STATUSES = new Set([
  'WAKE_CONSUMER_HANDLED',
  'TERMINAL_EVIDENCE_RECORDED',
  'TERMINAL_EVIDENCE_DUPLICATE',
  'IGNORED_EVENT'
]);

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
  const verified = verifyPinnedRuntime(pin.runtime_root, pin.runtime_commit, __filename);
  if (pin.consumer !== verified.consumer || pin.runtime_consumer_sha256 !== verified.consumer_sha256)
    throw Error('HOOK_RUNTIME_CONSUMER_MISMATCH');
  return verified.consumer;
}

function emit(value, output = process.stdout) {
  output.write(JSON.stringify(value) + '\n');
}
function runConsumer(raw, { dataRoot = DATA_ROOT, consumerPath = path.join(CODE_ROOT,
  'src', 'watchers', 'cursor-hook-wake-consumer.js'), registeredWorkspaceRoot,
  isolatedArgs = null, spawnSync = cp.spawnSync } = {}) {
  const stat = fs.lstatSync(consumerPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('WAKE_CONSUMER_UNAVAILABLE');
  const args = [consumerPath];
  if (isolatedArgs && isolatedArgs.mode === 'ISOLATED') {
    args.push(
      isolatedBinding.ISOLATED_FLAGS.DATA_ROOT, isolatedArgs.dataRoot,
      isolatedBinding.ISOLATED_FLAGS.WORKSPACE, isolatedArgs.workspace,
      isolatedBinding.ISOLATED_FLAGS.TASK_TOKEN, isolatedArgs.taskToken
    );
    if (isolatedArgs.registrationSha256) {
      args.push(isolatedBinding.ISOLATED_FLAGS.REGISTRATION_SHA256, isolatedArgs.registrationSha256);
    }
  }
  const result = spawnSync(process.execPath, args, { input: JSON.stringify(raw), encoding: 'utf8',
    windowsHide: true, timeout: 620000, maxBuffer: 1024 * 1024,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: dataRoot,
      ...(isolatedArgs && isolatedArgs.mode === 'ISOLATED'
        ? { [isolatedBinding.ISOLATED_ENV_FLAG]: '1' } : {}),
      ...(registeredWorkspaceRoot ? { CONTROLLER_LOOP_WS_MULTIAGENT_LOOP: registeredWorkspaceRoot } : {}) } });
  return result;
}
function routeIsolated(event, options = {}) {
  const iso = options.isolatedArgs;
  if (!iso || iso.mode !== 'ISOLATED') {
    return { status: 'ISOLATED_HOOK_ARGS_INCOMPLETE_NO_SEND', no_retry: true };
  }
  let validated;
  try {
    validated = isolatedBinding.validateIsolatedHookContext({
      dataRoot: iso.dataRoot,
      workspace: iso.workspace,
      taskToken: iso.taskToken,
      registrationSha256: iso.registrationSha256 || null,
      event,
      installedAdapter: options.installedAdapter || __filename,
      trustedRepo: options.trustedRepo,
      verifyPinnedRuntimeFn: options.verifyPinnedRuntimeFn,
      productionRoot: options.productionRoot,
      requireHooksConfig: options.requireHooksConfig !== false
    });
  } catch (error) {
    const code = SAFE_ERROR_CODE(error, 'ISOLATED_HOOK_IDENTITY_REJECTED_NO_SEND');
    return { status: code, error_code: code, no_retry: true };
  }
  const root = validated.dataRoot;
  if (event.hook_event_name === 'stop' || event.hook_event_name === 'sessionEnd') {
    return terminalEvidence.recordTerminal(root, event, { now: options.now, binding: validated.binding });
  }
  if (event.hook_event_name !== 'afterAgentResponse') return { status: 'IGNORED_EVENT', no_retry: true };
  if (terminalEvidence.isFenced(root, event)) {
    return {
      status: 'LATE_GENERATION_FENCED_NO_SEND',
      conversation_id: event.conversation_id || null,
      generation_id: event.generation_id || null,
      no_retry: true
    };
  }
  try {
    const consumer = validated.verifiedRuntime.consumer;
    const result = (options.runConsumer || runConsumer)(event, {
      ...options,
      dataRoot: root,
      consumerPath: consumer,
      registeredWorkspaceRoot: validated.registration.runtime_root,
      isolatedArgs: {
        mode: 'ISOLATED',
        dataRoot: root,
        workspace: validated.workspace,
        taskToken: validated.registration.task_token,
        registrationSha256: validated.registration.registration_sha256
      }
    });
    if (result.error) {
      return {
        status: 'WAKE_CONSUMER_LAUNCH_FAILED_NO_RETRY',
        error_code: String(result.error.code || 'CONSUMER_LAUNCH_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48),
        no_retry: true
      };
    }
    if (result.status !== 0) {
      return {
        status: 'WAKE_CONSUMER_EXITED_NO_RETRY',
        exit_code: Number.isInteger(result.status) ? result.status : null,
        no_retry: true
      };
    }
    return { status: 'WAKE_CONSUMER_HANDLED', stdout: result.stdout || '' };
  } catch (error) {
    return {
      status: 'WAKE_CONSUMER_LAUNCH_FAILED_NO_RETRY',
      error_code: SAFE_ERROR_CODE(error, 'CONSUMER_LAUNCH_FAILED').slice(0, 48),
      no_retry: true
    };
  }
}
function route(raw, options = {}) {
  let event;
  try { event = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { return { status: 'HOOK_EVENT_INVALID_NO_SEND', no_retry: true }; }
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { status: 'HOOK_EVENT_INVALID_NO_SEND', no_retry: true };
  }
  if (options.isolatedArgs || options.isolated === true) {
    return routeIsolated(event, options);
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
  let isolatedArgs = null;
  try {
    isolatedArgs = isolatedBinding.parseIsolatedHookArgs(process.argv.slice(2), process.env);
  } catch (error) {
    const code = SAFE_ERROR_CODE(error, 'ISOLATED_HOOK_ARGS_INVALID_NO_SEND');
    emit({ status: code, error_code: code, no_retry: true });
    process.exitCode = 1;
  }
  if (isolatedArgs) {
    try {
      const raw = fs.readFileSync(0, 'utf8');
      const event = JSON.parse(raw);
      const result = route(event, isolatedArgs.mode === 'ISOLATED' ? { isolatedArgs } : {});
      if (event?.hook_event_name === 'afterAgentResponse' && result.status === 'WAKE_CONSUMER_HANDLED' &&
          typeof result.stdout === 'string') {
        process.stdout.write(result.stdout);
      } else {
        emit(result);
        if (isolatedArgs.mode === 'ISOLATED' && !ISOLATED_SUCCESS_STATUSES.has(result.status)) {
          process.exitCode = 1;
        }
      }
    } catch (error) {
      emit({ status: 'LIFECYCLE_HOOK_ERROR_NO_SEND',
        error_code: String(error.code || error.message || 'HOOK_FAILED').replace(/[^A-Z0-9_]/gi, '').slice(0, 48),
        no_retry: true });
      process.exitCode = 1;
    }
  }
}

module.exports = { route, runConsumer, verifyPinnedRuntime, boundConsumer };
