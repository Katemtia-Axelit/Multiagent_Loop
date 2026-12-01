'use strict';
/**
 * status-source-map.js
 * ---------------------------------------------------------------------------
 * Viz layer: the status source mapping table (V3, #12).
 *
 * This module is the SINGLE, MACHINE-READABLE answer to the question
 * "where does every field the GUI shows come from, and what does the GUI
 * show when that source has nothing to say?"
 *
 * THE RULE THIS TABLE ENCODES: a missing fact is rendered as `UNKNOWN`
 * plus a reason label. It is NEVER rendered as `HEALTHY`, never as
 * `FAIL`, and never as a blank placeholder (`—`, `-`, `N/A`, `null`, `?`).
 * The reason labels are exactly three, and they mean different things:
 *
 *   NOT_PERSISTED  the field has no on-disk record at all
 *   NOT_OBSERVED   the field exists but nobody has observed it yet
 *   NOT_PROBED     the field requires an active probe that has not run
 *
 * Every element's value domain, when it is rendered as a truth, comes
 * from a `core` contract constant. This table names that constant with
 * its file, so the claim can be checked by reading the file - it is not
 * a promise, it is a pointer.
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §3.2.
 */

/** The three reasons a fact may be missing. */
const MISSING_REASONS = ['NOT_PERSISTED', 'NOT_OBSERVED', 'NOT_PROBED'];

/** The human-readable suffix for each missing reason. */
const MISSING_LABELS = {
  NOT_PERSISTED: '未持久化',
  NOT_OBSERVED: '未观测',
  NOT_PROBED: '未探测'
};

/** The only placeholder a missing fact may use. */
const UNKNOWN = 'UNKNOWN';

/**
 * The mapping table.
 *
 * Each element:
 *   id          - the stable key the renderer uses
 *   label       - the Chinese label shown to the operator
 *   source      - the fact source, as a path relative to DATA_ROOT
 *   truth       - true when a real value can be rendered
 *   missing     - the MISSING_REASONS entry when `truth` is false
 *   vocabulary  - the `core` contract constant that bounds the value
 *   milestone   - the milestone that will make the value available
 */
const ELEMENTS = [
  {
    id: 'tier',
    label: '分层级别',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/routing-decision.js (L0-L5)',
    milestone: 'M2 #24'
  },
  {
    id: 'tier_source',
    label: '分层依据',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/routing-decision.js (L0-L5)',
    milestone: 'M2 #24'
  },
  {
    id: 'topology.kind',
    label: '拓扑种类',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/envelope-v4.js (TOPOLOGY_KINDS)',
    milestone: 'M2 #24'
  },
  {
    id: 'topology.rounds',
    label: '轮次数',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/envelope-v4.js (TOPOLOGY_KINDS)',
    milestone: 'M2 #24'
  },
  {
    id: 'topology.seats',
    label: '席位数',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/envelope-v4.js (TOPOLOGY_KINDS)',
    milestone: 'M2 #24'
  },
  {
    id: 'carrier',
    label: '承载通道',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/routing-decision.js (L0-L5)',
    milestone: 'M2 #24'
  },
  {
    id: 'coordination_budget',
    label: '协调预算（15%）',
    source: null,
    truth: false,
    missing: 'NOT_PERSISTED',
    vocabulary: 'src/core/routing-decision.js (协调预算门禁)',
    milestone: 'M2 #24'
  },
  {
    id: 'model_profile.model',
    label: '模型',
    source: 'tasks/<token>.json#model_profile.model',
    truth: true,
    missing: null,
    vocabulary: 'src/core/cursor-model-profile.js (MODELS)',
    milestone: null
  },
  {
    id: 'model_profile.context',
    label: '上下文窗口',
    source: 'tasks/<token>.json#model_profile.context',
    truth: true,
    missing: null,
    vocabulary: 'src/core/cursor-model-profile.js (MODELS)',
    milestone: null
  },
  {
    id: 'model_profile.reasoning',
    label: '推理强度',
    source: 'tasks/<token>.json#model_profile.reasoning',
    truth: true,
    missing: null,
    vocabulary: 'src/core/cursor-model-profile.js (MODELS)',
    milestone: null
  },
  {
    id: 'model_profile.fast',
    label: '快速模式',
    source: 'tasks/<token>.json#model_profile.fast',
    truth: true,
    missing: null,
    vocabulary: 'src/core/cursor-model-profile.js (MODELS)',
    milestone: null
  },
  {
    id: 'mode',
    label: '会话模式',
    source: 'tasks/<token>.json#mode',
    truth: true,
    missing: null,
    vocabulary: 'src/core/envelope-v4.js (信封契约)',
    milestone: null
  },
  {
    id: 'mutation',
    label: '变更授权',
    source: 'tasks/<token>.json#mutation',
    truth: true,
    missing: null,
    vocabulary: 'src/core/envelope-v4.js (信封契约)',
    milestone: null
  },
  {
    id: 'workspace',
    label: '工作区',
    source: 'tasks/<token>.json#workspace',
    truth: true,
    missing: null,
    vocabulary: 'src/core/workspace-registry.json (注册表 id)',
    milestone: null,
    note: '展示时必须经 workspace-registry.js 的 describe() 归一为注册表 id，不得显示绝对路径。'
  },
  {
    id: 'batch_id',
    label: '批次',
    source: 'tasks/<token>.json#batch_id + batch-ledgers/<id>.json',
    truth: true,
    missing: null,
    vocabulary: 'src/core/task-state-machine.js (RESOLUTIONS)',
    milestone: null
  },
  {
    id: 'task_state',
    label: '任务状态',
    source: 'state/<token>.json#state',
    truth: true,
    missing: null,
    vocabulary: 'src/core/task-state-machine.js (STATE_EDGES 键集)',
    milestone: null
  },
  {
    id: 'batch_resolution',
    label: '批次结论',
    source: 'batch-ledgers/<id>.json#tasks[].resolution',
    truth: true,
    missing: null,
    vocabulary: 'src/core/task-state-machine.js (RESOLUTIONS)',
    milestone: null
  },
  {
    id: 'review_decision',
    label: '评审结论',
    source: 'reviews/<token>.json#decision',
    truth: true,
    missing: null,
    vocabulary: 'src/core/task-state-machine.js (REVIEW_DECISIONS)',
    milestone: null
  },
  {
    id: 'health_state',
    label: '组件健康八态',
    source: 'health/<component>.json#state',
    truth: false,
    missing: 'NOT_OBSERVED',
    vocabulary: 'src/core/health-semantics.js (HEALTH_STATES)',
    milestone: '运行一次 src/watchers/health-probe-cli.js'
  },
  {
    id: 'adapter_availability',
    label: '适配器可用性',
    source: null,
    truth: false,
    missing: 'NOT_PROBED',
    vocabulary: 'src/core/adapter-registry.js (适配器能力声明)',
    milestone: '可选：前端触发一次探测'
  }
];

/**
 * The fact-source directories the overview reads.
 *
 * The plan's §0.4.2 audit found the on-disk facts to be exactly these
 * five directories plus `health/`.
 */
const FACT_SOURCE_DIRS = ['events', 'state', 'dispatches', 'reviews', 'batch-ledgers', 'health'];

/**
 * Look up one element by id.
 * @param {string} id
 * @returns {object|null}
 */
function element(id) {
  return ELEMENTS.find((e) => e.id === id) || null;
}

/**
 * The rendering of one element for a given runtime value.
 *
 * A truth element with a real value renders the value. A truth element
 * with no value renders `UNKNOWN` plus the reason. A non-truth element
 * ALWAYS renders `UNKNOWN` plus its reason, no matter what is passed in:
 * that is what makes "this capability does not exist yet" visible
 * instead of silently hidden.
 *
 * @param {object} params {id, value}
 * @returns {{id:string, label:string, rendered:string, value:string|null,
 *            reason:string|null, truth:boolean, source:string|null,
 *            vocabulary:string, milestone:string|null}}
 */
function render(params) {
  const p = params || {};
  const def = element(p.id);
  if (!def) {
    return {
      id: String(p.id || ''),
      label: UNKNOWN,
      rendered: UNKNOWN,
      value: null,
      reason: 'NOT_PERSISTED',
      truth: false,
      source: null,
      vocabulary: 'src/core/ (无契约常量)',
      milestone: null
    };
  }
  const hasValue = p.value !== undefined && p.value !== null && p.value !== '';
  const reason = def.truth ? (hasValue ? null : 'NOT_PERSISTED') : def.missing;
  return {
    id: def.id,
    label: def.label,
    rendered: reason ? UNKNOWN : String(p.value),
    value: reason ? null : p.value,
    reason,
    truth: def.truth,
    source: def.source,
    vocabulary: def.vocabulary,
    milestone: def.milestone
  };
}

/**
 * The whole table, with each element's runtime rendering.
 *
 * @param {object} values a map of element id -> runtime value
 * @returns {Array<object>}
 */
function renderAll(values) {
  const v = values || {};
  return ELEMENTS.map((def) => render({ id: def.id, value: v[def.id] }));
}

/**
 * The elements that are always `UNKNOWN`, with their reason.
 *
 * The GUI uses this to render the abstraction layer honestly: these
 * capabilities do not exist yet, and hiding them would read as "this
 * product has no such feature" rather than "this feature is not
 * implemented".
 *
 * @returns {Array<{id:string, label:string, reason:string}>}
 */
function alwaysUnknown() {
  return ELEMENTS.filter((e) => !e.truth).map((e) => ({
    id: e.id,
    label: e.label,
    reason: e.missing,
    reason_label: MISSING_LABELS[e.missing]
  }));
}

module.exports = {
  MISSING_REASONS,
  MISSING_LABELS,
  UNKNOWN,
  ELEMENTS,
  FACT_SOURCE_DIRS,
  element,
  render,
  renderAll,
  alwaysUnknown
};
