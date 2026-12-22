'use strict';

// Project hook adapter: lifecycle evidence/fencing runs before the unchanged
// afterAgentResponse consumer. It never sends a wake from stop/sessionEnd.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { DATA_ROOT, CODE_ROOT } = require('../core/paths.js');
const terminalEvidence = require('../core/cursor-terminal-evidence.js');

function emit(value, output = process.stdout) {
  output.write(JSON.stringify(value) + '\n');
}
function runConsumer(raw, { dataRoot = DATA_ROOT, consumerPath = path.join(CODE_ROOT,
  'src', 'watchers', 'cursor-hook-wake-consumer.js'), spawnSync = cp.spawnSync } = {}) {
  const stat = fs.lstatSync(consumerPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('WAKE_CONSUMER_UNAVAILABLE');
  const result = spawnSync(process.execPath, [consumerPath], { input: JSON.stringify(raw), encoding: 'utf8',
    windowsHide: true, timeout: 620000, maxBuffer: 1024 * 1024,
    env: { ...process.env, CONTROLLER_LOOP_ROOT: dataRoot } });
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
    const result = (options.runConsumer || runConsumer)(event, options);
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

module.exports = { route, runConsumer };
