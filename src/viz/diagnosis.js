'use strict';
/**
 * diagnosis.js
 * ---------------------------------------------------------------------------
 * Viz layer: the built-in diagnosis and the minimal-intervention
 * recommendation (V3, #17).
 *
 * TWO SEPARATE JOBS, deliberately kept apart:
 *
 *   1. The DIAGNOSIS ENTRY is a fixed 14-field structure. Every field
 *      names an existing fact source. Nothing is invented, and nothing
 *      that would leak a task payload (prompt text, full model profile,
 *      write scope) is included.
 *
 *   2. The RECOMMENDATION is the unique minimal intervention for a
 *      component's health state. It is derived from `core`'s
 *      `ALLOWED_ACTIONS`, never from a heuristic of this module's own.
 *
 * THE HARD RULE ON RECOMMENDATIONS: a channel-class failure
 * (TRANSPORT_UNREACHABLE, HEARTBEAT_EXPIRED) NEVER recommends a restart.
 * A temporarily unreachable transport is exactly the situation in which
 * restarting destroys a working session. The only action those states
 * authorize is PROBE, and PROBE is not an intervention - it is "go
 * look". So for those states the recommendation IS PROBE, and the text
 * says so.
 *
 * CROSS-LAYER: this module does NOT require `collect`. The lifecycle
 * findings and the health report are handed to it as data, produced by
 * the CLI JSON middleware. That keeps the layering one-directional.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §3.4-§3.5.
 */

const healthSemantics = require('../core/health-semantics.js');

/**
 * The closed list of diagnosis fields. Fourteen, exactly.
 *
 * The order is the rendering order.
 */
const DIAGNOSIS_FIELDS = [
  'component',
  'state',
  'dimension',
  'evidence',
  'observed_at',
  'allowed_actions',
  'last_event',
  'last_event_at',
  'related_state',
  'related_dispatch',
  'related_review',
  'related_batch',
  'lifecycle_findings',
  'repair_candidates'
];

/** The maximum number of diagnosis entries in one response. */
const MAX_ENTRIES = 64;

/** The maximum serialized size of a single entry, in bytes. */
const MAX_ENTRY_BYTES = 2 * 1024;

/** The maximum serialized size of a whole diagnosis response, in bytes. */
const MAX_RESPONSE_BYTES = 64 * 1024;

/** The maximum number of evidence items per component. */
const MAX_EVIDENCE = 8;

/** The maximum number of lifecycle findings per token. */
const MAX_FINDINGS = 16;

/**
 * The states whose recommendation is always PROBE.
 *
 * These are the five "channel / normal" states. A-19 requires their
 * recommendation action to be PROBE without exception.
 */
const PROBE_ONLY_STATES = [
  'HEALTHY',
  'UNKNOWN',
  'TRANSPORT_UNREACHABLE',
  'HEARTBEAT_EXPIRED',
  'TARGET_BUSY',
  'BACKLOG_ACCUMULATING'
];

/**
 * The candidates for STATE_INCONSISTENT, each with the independent
 * evidence that would justify it.
 *
 * The front end must NOT pick one of these on the operator's behalf:
 * an automatic choice would be an automatic repair, which the eight
 * state model exists to prevent.
 */
const INCONSISTENT_CANDIDATES = [
  {
    action: 'RESTART',
    precondition: '「进程确实已退出」被独立证据确认'
  },
  {
    action: 'RECONNECT',
    precondition: '「进程存活、通道不可达」被独立证据确认'
  },
  {
    action: 'CLEANUP',
    precondition: '「目标是过期/陈旧产物」被独立证据确认'
  }
];

/**
 * Build one diagnosis entry.
 *
 * @param {object} params {
 *   component, state, dimension, evidence, observed_at,
 *   last_event, related_state, related_dispatch, related_review,
 *   related_batch, lifecycle_findings, repair_candidates
 * }
 * @returns {object} a 14-field entry
 */
function entry(params) {
  const p = params || {};
  const state = healthSemantics.HEALTH_STATES.includes(p.state) ? p.state : 'UNKNOWN';
  const dimension = healthSemantics.DIMENSIONS.includes(p.dimension) ? p.dimension : 'none';
  const evidence = Array.isArray(p.evidence) ? p.evidence.slice(0, MAX_EVIDENCE) : [];
  const findings = Array.isArray(p.lifecycle_findings)
    ? p.lifecycle_findings.slice(0, MAX_FINDINGS)
    : [];

  const lastEvent = p.last_event && typeof p.last_event === 'object' ? p.last_event : null;

  return {
    component: typeof p.component === 'string' ? p.component : 'UNKNOWN',
    state,
    dimension,
    evidence,
    observed_at: typeof p.observed_at === 'string' ? p.observed_at : null,
    allowed_actions: healthSemantics.allowedActions(state),
    last_event: lastEvent,
    last_event_at: lastEvent && typeof lastEvent.created_at === 'string' ? lastEvent.created_at : null,
    related_state: p.related_state && typeof p.related_state === 'object' ? p.related_state : null,
    related_dispatch: p.related_dispatch && typeof p.related_dispatch === 'object' ? p.related_dispatch : null,
    related_review: p.related_review && typeof p.related_review === 'object' ? p.related_review : null,
    related_batch: p.related_batch && typeof p.related_batch === 'object' ? p.related_batch : null,
    lifecycle_findings: findings,
    repair_candidates: Array.isArray(p.repair_candidates) ? p.repair_candidates.slice() : []
  };
}

/**
 * Build the whole diagnosis.
 *
 * @param {object} params {entries: Array<object>}
 * @returns {{entries:Array<object>, truncated:boolean, total:number,
 *            bytes:number, recommendations:Array<object>}}
 */
function diagnose(params) {
  const p = params || {};
  const all = Array.isArray(p.entries) ? p.entries : [];
  const truncated = all.length > MAX_ENTRIES;
  const sliced = all.slice(0, MAX_ENTRIES);
  const entries = sliced.map((e) => entry(e));
  const recommendations = entries.map((e) => recommend(e));
  const bytes = Buffer.byteLength(JSON.stringify(entries), 'utf8');
  return {
    entries,
    truncated,
    total: all.length,
    bytes,
    recommendations
  };
}

/**
 * The unique minimal intervention recommendation for a diagnosis entry.
 *
 * Exactly one recommendation per entry. The action always comes from
 * `core`'s `ACTIONS`. For the six PROBE-only states the action is
 * PROBE. For PROCESS_EXITED it is RESTART. For STATE_INCONSISTENT it
 * is REPAIR_REQUEST with the three candidates listed and NO default
 * action.
 *
 * @param {object} e a diagnosis entry
 * @returns {{component:string, state:string, action:string, needs_authorization:boolean,
 *            text:string, candidates:Array<object>}}
 */
function recommend(e) {
  const state = e && e.state ? e.state : 'UNKNOWN';
  const component = e && e.component ? e.component : 'UNKNOWN';

  if (PROBE_ONLY_STATES.includes(state)) {
    return {
      component,
      state,
      action: 'PROBE',
      needs_authorization: false,
      text: PROBE_TEXT[state],
      candidates: []
    };
  }

  if (state === 'PROCESS_EXITED') {
    return {
      component,
      state,
      action: 'RESTART',
      needs_authorization: true,
      text: '进程确实已退出；可申请受控重启（需显式、限时、单次授权令牌）。',
      candidates: []
    };
  }

  if (state === 'STATE_INCONSISTENT') {
    // No default action: the operator picks, after confirming the
    // precondition. Choosing for them would be an automatic repair.
    return {
      component,
      state,
      action: 'REPAIR_REQUEST',
      needs_authorization: true,
      text: '记录彼此矛盾；需人工裁决或受控清理。本状态不预设默认动作。',
      candidates: INCONSISTENT_CANDIDATES.map((c) => ({
        action: c.action,
        precondition: c.precondition
      }))
    };
  }

  // Unreachable in practice (the eight states are covered above), but
  // an unknown state must never become an intervention.
  return {
    component,
    state,
    action: 'PROBE',
    needs_authorization: false,
    text: '未观测到足够证据；先探测，不做变更。',
    candidates: []
  };
}

/** The recommendation text for the PROBE-only states. */
const PROBE_TEXT = {
  HEALTHY: '无需处置；如需确认可重新探测。',
  UNKNOWN: '未观测到足够证据；先探测，不做变更。',
  TRANSPORT_UNREACHABLE: '通道暂时不应答；不得重启；重新探测。',
  HEARTBEAT_EXPIRED: '心跳过期；不得重启；重新探测。',
  TARGET_BUSY: '目标正忙；等待并重新探测。',
  BACKLOG_ACCUMULATING: '事件积压超阈值；重新探测并转人工排查。'
};

module.exports = {
  DIAGNOSIS_FIELDS,
  MAX_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_RESPONSE_BYTES,
  MAX_EVIDENCE,
  MAX_FINDINGS,
  PROBE_ONLY_STATES,
  INCONSISTENT_CANDIDATES,
  entry,
  diagnose,
  recommend
};
