'use strict';

// Read-only projection. Sample windows describe evidence, never continuous
// execution. No prompts, responses, workspace paths or free-form errors escape.
const fs = require('node:fs');
const path = require('node:path');

const FRESH_MS = 120000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const token = x => typeof x === 'string' && /^[A-Z0-9][A-Z0-9_-]{2,127}$/.test(x) ? x : null;
const uuid = x => typeof x === 'string' && UUID.test(x) ? x.toLowerCase() : null;
const code = x => typeof x === 'string' && /^[A-Za-z0-9_:-]{1,96}$/.test(x) ? x : null;
const model = x => typeof x === 'string' && /^[A-Za-z0-9 ._-]{1,80}$/.test(x) ? x : null;
const ms = x => { const n = typeof x === 'string' ? Date.parse(x) : NaN; return Number.isFinite(n) ? n : null; };
const iso = x => ms(x) === null ? null : new Date(ms(x)).toISOString();

function recentFiles(dir, limit = 200) {
  try {
    return fs.readdirSync(dir).filter(n => /\.jsonl?$/.test(n)).map(n => {
      try {
        const file = path.join(dir, n), st = fs.lstatSync(file);
        return st.isFile() && !st.isSymbolicLink() ? { file, name: n, time: st.mtimeMs } : null;
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.time - a.time).slice(0, limit);
  } catch { return []; }
}

function json(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 256 * 1024) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function traceRows(file) {
  let fd;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink()) return [];
    const length = Math.min(st.size, 1024 * 1024), buffer = Buffer.alloc(length);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buffer, 0, length, st.size - length);
    return buffer.toString('utf8').split(/\r?\n/).slice(length < st.size ? 1 : 0)
      .flatMap(line => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
  } catch { return []; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

function age(at, now) {
  const t = ms(at);
  return t === null || t > now ? 'UNKNOWN' : now - t > FRESH_MS ? 'STALE' : 'FRESH';
}

// Count only non-overlapping sampled windows with the same proven identity.
// A positive byte delta proves activity somewhere in a window, not its length.
function activityWindows(rows, identity) {
  const groups = { activity: [], question: [], network: [], handoff: [] };
  let first = null, last = null, previous = null;
  for (const r of [...rows].sort((a, b) => (ms(a.sampled_at) || 0) - (ms(b.sampled_at) || 0))) {
    const end = ms(r.sampled_at), start = ms(r.observation_window_start_at);
    if (end === null || !identity.conversation || uuid(r.conversation_id) !== identity.conversation) continue;
    first = first === null ? end : Math.min(first, end); last = last === null ? end : Math.max(last, end);
    const sameGeneration = identity.generation && r.generation_bound === true &&
      uuid(r.generation_id) === identity.generation;
    const interval = Number.isSafeInteger(r.sample_interval_ms) ? r.sample_interval_ms : 0;
    if (sameGeneration && start !== null && end > start && interval > 0 && end - start <= interval * 2) {
      let category = null;
      if (r.active_activity_observed === true && (r.delta_bytes > 0 || r.native_interaction_status === 'GENERATING'))
        category = 'activity';
      else if (previous && uuid(previous.generation_id) === identity.generation &&
          previous.native_interaction_status === r.native_interaction_status && ms(previous.sampled_at) === start) {
        if (r.native_interaction_status === 'WAITING_FOR_ANSWER') category = 'question';
        if (['NETWORK_FAILURE_VISIBLE', 'AGENT_STOPPED_RETRYING'].includes(r.native_interaction_status)) category = 'network';
      }
      if (category) {
        groups[category].push([start, end]);
        first = Math.min(first, start);
      }
    }
    previous = r;
  }
  // Union across categories; overlapping observations remain unclassified.
  const windows = Object.entries(groups).flatMap(([kind, entries]) => entries.map(([a,b]) => ({kind,a,b})))
    .sort((a,b) => a.a - b.a || a.b - b.b);
  const counts = { activity: 0, question: 0, network: 0, handoff: 0 };
  let end = -Infinity, overlap = 0;
  for (const w of windows) {
    const start = Math.max(w.a, end);
    if (w.a < end) overlap += Math.min(w.b, end) - w.a;
    if (w.b > start) counts[w.kind] += w.b - start;
    end = Math.max(end, w.b);
  }
  const span = first === null || last === null ? null : last - first;
  const classified = counts.activity + counts.question + counts.network;
  return { observed_from: first === null ? null : new Date(first).toISOString(),
    observed_to: last === null ? null : new Date(last).toISOString(),
    observed_span_ms: span, activity_window_ms: counts.activity, question_window_ms: counts.question,
    network_window_ms: counts.network, overlap_ms: overlap,
    unclassified_ms: span === null ? null : Math.max(0, span - classified),
    proven_continuous_activity_lower_ms: 0, possible_activity_upper_ms: span,
    basis: 'SAMPLED_WINDOWS_NOT_CONTINUOUS_DURATION' };
}

function readRunSummaries(options) {
  const root = options.dataRoot, now = options.now ?? Date.now();
  if (!root) throw Error('CONTROL_RUN_DATA_ROOT_REQUIRED');
  const at = (...parts) => path.join(root, ...parts);
  const messages = recentFiles(at('dispatcher','messages')).map(x => json(x.file)).filter(Boolean);
  const dispatches = recentFiles(at('dispatches')).map(x => json(x.file)).filter(Boolean);
  const infra = messages.filter(m => m.kind === 'task_handoff' && m.project_id === 'Multiagent_Loop' &&
    m.source?.role === 'dot' && m.source?.id === 'main-controller' && m.target?.role === 'sub_controller' &&
    /^DOT-INFRA-/.test(m.task_id || '')).sort((a,b) => (ms(b.received_at || b.created_at)||0)-(ms(a.received_at || a.created_at)||0))[0];
  const learning = dispatches.filter(d => /^DOT-LEARN-/.test(d.task_id || '') && token(d.task_token))
    .sort((a,b) => (ms(b.updated_at)||0)-(ms(a.updated_at)||0))[0];
  const summaries = [];
  if (infra) {
    const receipt = messages.find(m => m.kind === 'task_receipt' && m.reply_to_message_id === infra.message_id &&
      m.task_id === infra.task_id && m.project_id === infra.project_id && m.source?.id === infra.target?.id &&
      m.target?.role === 'dot' && m.target?.id === 'main-controller');
    const ack = infra.receipt_levels?.L2_ANCHORED_ACK === true ? infra.handoff_ack : null;
    summaries.push({ project: 'Multiagent_Loop', task_id: token(infra.task_id), task_token: null,
      run_id: code(infra.run_id), phase: receipt ? 'RECEIPT_RECORDED' : ack ? 'HANDOFF_ACKED' : 'HANDOFF_UNKNOWN',
      latest_action: receipt ? 'TASK_RECEIPT_RECORDED' : ack ? 'ANCHORED_HANDOFF_ACK' : 'HANDOFF_RECORDED',
      observed_at: iso(receipt?.received_at || receipt?.created_at || ack?.recorded_at || infra.received_at || infra.created_at),
      source: 'dispatcher/messages', freshness: age(receipt?.received_at || receipt?.created_at || ack?.recorded_at || infra.received_at || infra.created_at, now),
      agents: { dot: 'HANDOFF_RECORDED', codex: ack ? 'HANDOFF_ACK_OBSERVED' : 'UNKNOWN', worker: 'UNKNOWN' },
      expected_models: null, actual_models: null, timing: null });
  }
  if (learning) {
    const t = learning.task_token;
    const invocation = json(at('state','cursor-build-invocations',t + '.json'));
    const claims = recentFiles(at('state','cursor-wake-event-claims'), 500).map(x => json(x.file))
      .filter(c => c?.task_token === t && c.task_id === learning.task_id);
    const inv = invocation?.task_token === t && invocation.task_id === learning.task_id ? invocation : null;
    const conversation = uuid(inv?.conversation_id) || uuid(learning.conversation_id) ||
      (claims.length === 1 ? uuid(claims[0].conversation_id) : null);
    const boundClaims = claims.filter(c => uuid(c.conversation_id) === conversation && conversation);
    const plan = boundClaims.filter(c => c.phase === 'PlanReady');
    const build = boundClaims.filter(c => c.phase === 'BuildComplete');
    const rows = recentFiles(at('state','controller-watchdog','trace-samples'), 200)
      .filter(x => x.name.startsWith(t + '.')).slice(0, 8).flatMap(x => traceRows(x.file))
      .filter(r => r.task_token === t && r.task_id === learning.task_id &&
        conversation && uuid(r.conversation_id) === conversation)
      .sort((a,b) => (ms(a.sampled_at)||0)-(ms(b.sampled_at)||0));
    const latest = rows.at(-1), lastAction = [...rows].reverse().find(r =>
      r.active_activity_observed === true || r.delta_bytes > 0 ||
      ['WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(r.native_interaction_status));
    const submitted = ms(inv?.submitted_at);
    const recent = latest && age(latest.sampled_at, now) === 'FRESH' &&
      (submitted === null || ms(latest.sampled_at) >= submitted);
    const interaction = recent ? code(latest.native_interaction_status) : null;
    const worker = interaction && ['GENERATING','WAITING_FOR_ANSWER','NETWORK_FAILURE_VISIBLE','AGENT_STOPPED_RETRYING'].includes(interaction)
      ? interaction : recent && latest.delta_bytes > 0 ? 'TRACE_GROWTH_OBSERVED' : 'UNKNOWN';
    const phase = build.length ? 'BUILD_RESPONSE_OBSERVED' : inv?.status === 'BUILD_CLICK_SUBMITTED'
      ? 'BUILD_SUBMITTED' : plan.length ? 'PLAN_RESPONSE_OBSERVED' : 'PLAN_SUBMITTED';
    const expected = learning.phase_model_profiles || {};
    const profile = p => p && model([p.model, p.reasoning, p.fast === true ? 'Fast' : null].filter(Boolean).join(' '));
    const planEnd = plan.length === 1 ? ms(plan[0].claimed_at) : null;
    const phaseWindows = [];
    if (planEnd !== null) phaseWindows.push({ phase: 'PLAN', ...activityWindows(
      rows.filter(r => ms(r.sampled_at) !== null && ms(r.sampled_at) <= planEnd),
      { conversation, generation: uuid(plan[0].generation_id) }) });
    if (submitted !== null) phaseWindows.push({ phase: 'BUILD', ...activityWindows(
      rows.filter(r => ms(r.sampled_at) !== null && ms(r.sampled_at) >= submitted),
      { conversation, generation: latest?.generation_bound === true && ms(latest.sampled_at) >= submitted
        ? uuid(latest.generation_id) : null }) });
    summaries.push({ project: 'Learning tool', task_id: token(learning.task_id), task_token: token(t),
      run_id: code(learning.run_id), phase, latest_action: lastAction ?
        (code(lastAction.native_interaction_status) && lastAction.native_interaction_status !== 'UNKNOWN'
          ? code(lastAction.native_interaction_status) : 'TRACE_ACTIVITY_OBSERVED') : phase,
      observed_at: iso(lastAction?.sampled_at || inv?.submitted_at || learning.updated_at),
      sample_observed_at: iso(latest?.sampled_at), source: 'dispatches / build-invocations / wake-claims / trace-samples',
      freshness: age(latest?.sampled_at || inv?.submitted_at || learning.updated_at, now),
      agents: { dot: 'UNKNOWN', codex: 'UNKNOWN', worker },
      expected_models: { plan: profile(expected.plan), build: profile(expected.build) },
      actual_models: { plan: plan.length === 1 ? model(plan[0].model) : null,
        build: build.length === 1 ? model(build[0].model) : null,
        build_selected_before_submit: model(inv?.target_check?.build_model) },
      timing: { ...activityWindows(rows, { conversation, generation: uuid(latest?.generation_id) }),
        phase_windows: phaseWindows,
        handoff_observations: boundClaims.flatMap(c => {
          const start = ms(c.claimed_at), end = ms(c.completed_at);
          return start !== null && end !== null && end >= start ?
            [{ phase: code(c.phase), elapsed_ms: end - start, source: 'WAKE_CLAIM', at: iso(c.completed_at) }] : [];
        }).slice(-8) } });
  }
  return { observed_at: new Date(now).toISOString(), projects: summaries };
}

module.exports = { readRunSummaries, activityWindows };
