'use strict';
/**
 * agy-cli-driver.js
 * ---------------------------------------------------------------------------
 * Thin process adapter (`driver` -> `core`) for the Antigravity CLI executor.
 *
 * - Resolves the `agy` executable via `src/core/workspace-registry.js`
 *   (`tools.agy`, overridable with `CONTROLLER_LOOP_TOOL_AGY`).
 * - Never uses `shell: true`, never mutates global settings, never enables
 *   paid overage, and never persists private reasoning/thinking blocks.
 * - Streams `stream-json` stdout through `src/core/agy-cli-contract.js` into
 *   a bounded sanitized JSONL file under `DATA_ROOT/state/agy-cli/`.
 */

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const registry = require('../core/workspace-registry.js');
const agyContract = require('../core/agy-cli-contract.js');

const DEFAULT_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const DEFAULT_PROBE_TIMEOUT_MS = 15 * 1000;
const MAX_STDERR_BYTES = 32 * 1024;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function resolveAgyExecutable(overrideExe = null) {
  const exe = overrideExe || registry.toolPath('agy');
  if (!exe || typeof exe !== 'string') throw new Error('AGY_TOOL_PATH_UNRESOLVED');
  return path.resolve(exe);
}

function spawnSpec(exe, args) {
  const lower = exe.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs')) {
    return { command: process.execPath, args: [exe, ...args] };
  }
  if (process.platform === 'win32' && (lower.endsWith('.cmd') || lower.endsWith('.bat'))) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return { command: comspec, args: ['/d', '/c', exe, ...args] };
  }
  return { command: exe, args };
}

/**
 * Read-only CLI version probe. Makes zero model calls and consumes zero quota.
 */
function probeVersion({ agyExe = null, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  const exe = resolveAgyExecutable(agyExe);
  if (!fs.existsSync(exe)) {
    return { ok: false, code: 'AGY_BINARY_NOT_FOUND', exe_path: exe, version: null };
  }
  const spec = spawnSpec(exe, ['--version']);
  const result = cp.spawnSync(spec.command, spec.args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    shell: false
  });
  if (result.error) {
    return {
      ok: false,
      code: String(result.error.code || 'AGY_PROBE_SPAWN_FAILED'),
      exe_path: exe,
      version: null
    };
  }
  if (result.status !== 0) {
    return {
      ok: false,
      code: 'AGY_PROBE_NONZERO_' + String(result.status),
      exe_path: exe,
      version: null
    };
  }
  const version = agyContract.redactSecrets((result.stdout || '').split(/\r?\n/).find(Boolean) || '', 80) || null;
  return { ok: true, code: 'AGY_CLI_READY', exe_path: exe, version };
}

/**
 * Execute one Antigravity CLI turn (`plan`, `build`, or `agent`) and capture
 * sanitized `stream-json` events into `DATA_ROOT/state/agy-cli/<TOKEN>.<phase>.events.jsonl`.
 */
function executeAgyRun({
  root,
  taskToken,
  phase,
  workspace,
  model,
  effort,
  conversationId = null,
  prompt,
  planToken = null,
  localInvocationId,
  promptDelivery = agyContract.DEFAULT_PROMPT_DELIVERY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  agyExe = null
} = {}) {
  if (!root || !agyContract.TOKEN.test(taskToken || '')) {
    return Promise.reject(new Error('AGY_DRIVER_IDENTITY_INVALID'));
  }
  if (!agyContract.isValidLocalInvocationId(localInvocationId)) {
    return Promise.reject(new Error('AGY_LOCAL_INVOCATION_ID_INVALID'));
  }

  const exe = resolveAgyExecutable(agyExe);
  const built = agyContract.buildAgyArgs({
    phase,
    model,
    effort,
    conversationId,
    prompt,
    promptDelivery
  });

  const eventsDir = path.join(root, 'state', 'agy-cli');
  const eventsFile = path.join(eventsDir, `${taskToken}.${phase}.events.jsonl`);
  fs.mkdirSync(eventsDir, { recursive: true });

  // Exclusive create prevents silently overwriting an existing phase stream.
  let eventsFd;
  try {
    eventsFd = fs.openSync(eventsFile, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') {
      return Promise.reject(new Error('AGY_EVENTS_FILE_ALREADY_EXISTS_NO_RETRY'));
    }
    return Promise.reject(error);
  }

  let eventsBytes = 0;
  let eventsTruncated = false;
  let eventsDroppedCount = 0;
  let firstTruncatedSeq = null;
  let seq = 0;
  let visibleDeltaChars = 0;
  const parsedEvents = [];
  let stdoutRemainder = '';
  let stderrText = '';
  let timedOut = false;
  let spawnError = null;
  let settled = false;

  function persistSanitizedEvent(ev) {
    if (!ev || eventsFd === null) return;
    const diskRecord = { ...ev };
    delete diskRecord._visible_response;
    delete diskRecord._visible_delta;
    const line = JSON.stringify(diskRecord) + '\n';
    const bytes = Buffer.byteLength(line, 'utf8');
    if (eventsBytes + bytes > agyContract.MAX_EVENTS_FILE_BYTES) {
      eventsTruncated = true;
      eventsDroppedCount++;
      if (firstTruncatedSeq === null && Number.isInteger(ev.seq)) {
        firstTruncatedSeq = ev.seq;
      }
      return;
    }
    fs.writeSync(eventsFd, line, null, 'utf8');
    eventsBytes += bytes;
  }

  function processLine(rawLine) {
    const ev = agyContract.parseStreamJsonLine(rawLine, { workspace, seq: ++seq });
    if (!ev) return;
    if (typeof ev._visible_delta === 'string') {
      visibleDeltaChars += ev._visible_delta.length;
      if (visibleDeltaChars > agyContract.MAX_VISIBLE_STREAM_CHARS) {
        ev._visible_delta = null;
        ev.visible_delta_truncated = true;
      }
    }
    parsedEvents.push(ev);
    persistSanitizedEvent(ev);
  }

  function closeEventsFd() {
    if (eventsFd !== null) {
      try { fs.fsyncSync(eventsFd); } catch {}
      try { fs.closeSync(eventsFd); } catch {}
      eventsFd = null;
    }
  }

  return new Promise((resolve) => {
    const spec = spawnSpec(exe, built.args);
    let child;
    try {
      child = cp.spawn(spec.command, spec.args, {
        cwd: workspace,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env }
      });
    } catch (error) {
      spawnError = error;
      const reduced = agyContract.reduceStreamEvents(parsedEvents, {
        requestedModel: built.model,
        taskToken,
        planToken,
        phase
      });
      const streamAnomaly = agyContract.summarizeStreamAnomaly(parsedEvents, reduced, {
        eventsTruncated,
        eventsDroppedCount,
        firstTruncatedSeq
      });
      closeEventsFd();
      resolve({
        local_invocation_id: localInvocationId,
        prompt_delivery: built.prompt_delivery,
        prompt_sha256: built.prompt_sha256,
        prompt_chars: built.prompt_chars,
        requested_model: built.model,
        requested_effort: built.effort,
        exit_code: null,
        signal: null,
        timed_out: false,
        spawn_error: error,
        stderr: '',
        events_file: eventsFile,
        events_sha256: sha256File(eventsFile),
        events_truncated: eventsTruncated,
        events_dropped_count: eventsDroppedCount,
        first_truncated_seq: firstTruncatedSeq,
        stream_anomaly: streamAnomaly,
        visible_excerpt: null,
        reduced
      });
      return;
    }

    if (built.stdin_payload !== null) {
      child.stdin.write(built.stdin_payload, 'utf8');
    }
    child.stdin.end();

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdoutRemainder += chunk.toString('utf8');
      let idx;
      while ((idx = stdoutRemainder.indexOf('\n')) >= 0) {
        const line = stdoutRemainder.slice(0, idx);
        stdoutRemainder = stdoutRemainder.slice(idx + 1);
        processLine(line);
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderrText.length < MAX_STDERR_BYTES) {
        stderrText += chunk.toString('utf8').slice(0, MAX_STDERR_BYTES - stderrText.length);
      }
    });

    const finalize = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdoutRemainder.trim()) {
        processLine(stdoutRemainder);
        stdoutRemainder = '';
      }
      const reduced = agyContract.reduceStreamEvents(parsedEvents, {
        requestedModel: built.model,
        taskToken,
        planToken,
        phase
      });
      const streamAnomaly = agyContract.summarizeStreamAnomaly(parsedEvents, reduced, {
        eventsTruncated,
        eventsDroppedCount,
        firstTruncatedSeq
      });
      const visibleExcerpt = (reduced.visible_response_truncated === true || reduced.result_is_error === true || eventsTruncated) &&
        typeof reduced.visible_response === 'string' && reduced.visible_response.length > 0
        ? agyContract.sanitizeVisibleExcerpt(reduced.visible_response)
        : null;
      if (reduced.visible_response_source === 'agent_response' && !reduced.result_is_error) {
        const projection = agyContract.sanitizeVisibleResponse(reduced.visible_response, agyContract.MAX_VISIBLE_STREAM_CHARS);
        persistSanitizedEvent({
          type: 'visible_stream_projection',
          conversation_id: reduced.conversation_id,
          response_sha256: reduced.response_sha256,
          response_chars: reduced.response_chars,
          visible_response_sanitized: projection.text,
          visible_response_truncated: projection.truncated
        });
      } else if (streamAnomaly.stream_ambiguous && !eventsTruncated) {
        persistSanitizedEvent({
          type: 'visible_diagnostic_summary',
          conversation_id: reduced.conversation_id,
          stream_anomaly: streamAnomaly,
          visible_excerpt: visibleExcerpt
        });
      }
      closeEventsFd();
      resolve({
        local_invocation_id: localInvocationId,
        prompt_delivery: built.prompt_delivery,
        prompt_sha256: built.prompt_sha256,
        prompt_chars: built.prompt_chars,
        requested_model: built.model,
        requested_effort: built.effort,
        exit_code: code,
        signal: signal || null,
        timed_out: timedOut,
        spawn_error: spawnError,
        stderr: agyContract.redactSecrets(stderrText, 2000),
        events_file: eventsFile,
        events_sha256: sha256File(eventsFile),
        events_truncated: eventsTruncated,
        events_dropped_count: eventsDroppedCount,
        first_truncated_seq: firstTruncatedSeq,
        stream_anomaly: streamAnomaly,
        visible_excerpt: visibleExcerpt,
        reduced
      });
    };

    child.once('error', (error) => {
      spawnError = error;
      finalize(null, null);
    });

    child.once('close', (code, signal) => {
      finalize(code, signal);
    });
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  resolveAgyExecutable,
  probeVersion,
  executeAgyRun
};
