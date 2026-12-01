'use strict';
/**
 * renderer.js
 * ---------------------------------------------------------------------------
 * The Electron RENDERER of the M3 visualization front end (V3).
 *
 * This file has NO Node API. It gets its data from `window.viz`, which
 * the preload bridge exposes, and it renders it.
 *
 * TWO RULES SHAPE THIS FILE:
 *
 *   1. The health vocabulary is NOT copied here. The eight states come
 *      from the snapshot, which took them from
 *      `core/health-semantics.js`. A renderer that keeps its own copy
 *      is a renderer that can drift from the truth, so there is no
 *      literal state list in this file (A-27).
 *
 *   2. A missing fact is rendered as the snapshot's missing placeholder
 *      plus a reason label. The placeholder itself is taken from the
 *      snapshot, not written here, so there is exactly one place that
 *      decides what "nothing here" looks like (A-10).
 *
 * This module is `viz`. See PLAN_M3_VISUALIZATION_20261129.md §3.1.
 */

/** The refresh interval, in milliseconds. */
const REFRESH_MS = 3000;

/** The current view. */
let currentView = 'V-COMP';

/** The last snapshot received. */
let snapshot = null;

/**
 * The placeholder for a missing fact.
 *
 * It comes from the snapshot, which took it from
 * `status-source-map.js`'s missing placeholder. Before the first
 * snapshot arrives there is nothing to render anyway.
 *
 * @returns {string}
 */
function placeholder() {
  if (!snapshot || !snapshot.vocabulary) return '';
  return snapshot.vocabulary.missing_placeholder || '';
}

/**
 * The health vocabulary, taken from the snapshot.
 * @returns {string[]}
 */
function healthStates() {
  if (!snapshot || !snapshot.vocabulary) return [];
  return snapshot.vocabulary.health_states || [];
}

/**
 * Is this string one of the eight health states?
 * @param {string} value
 * @returns {boolean}
 */
function isHealthState(value) {
  return healthStates().includes(value);
}

/**
 * Render a cell that may be missing.
 *
 * @param {*} value
 * @param {string} reasonLabel
 * @returns {string}
 */
function cell(value, reasonLabel) {
  if (value === null || value === undefined || value === '') {
    return placeholder() + (reasonLabel ? '（' + reasonLabel + '）' : '');
  }
  return String(value);
}

/**
 * Create an element.
 * @param {string} tag
 * @param {string} className
 * @param {string} text
 * @returns {HTMLElement}
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/**
 * Build a table.
 *
 * @param {string[]} headers
 * @param {Array<Array<*>>} rows
 * @returns {HTMLElement}
 */
function table(headers, rows) {
  const t = el('table');
  const head = el('thead');
  const headRow = el('tr');
  for (const h of headers) headRow.appendChild(el('th', null, h));
  head.appendChild(headRow);
  t.appendChild(head);

  const body = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    for (const value of row) {
      tr.appendChild(el('td', null, value === null || value === undefined ? placeholder() : String(value)));
    }
    body.appendChild(tr);
  }
  t.appendChild(body);
  return t;
}

/**
 * Render the V-COMP view: the component health table, by dimension.
 * @param {HTMLElement} root
 */
function renderComponents(root) {
  const comp = snapshot.comp;

  const subtitle = el('p', 'subtitle');
  // The overall verdict is a SUBTITLE. It is never the headline, and
  // there is no aggregate OK/FAIL control.
  subtitle.textContent = '整体判定（副标题）：' + cell(comp.overall, '未观测');
  root.appendChild(subtitle);

  root.appendChild(table(
    ['component', 'state', 'dimension', 'evidence', 'observed_at', 'allowed_actions'],
    comp.components.map((c) => [
      c.component,
      c.state,
      c.dimension,
      c.evidence && c.evidence.length ? c.evidence.join('；') : placeholder(),
      cell(c.observed_at, '未观测'),
      c.allowed_actions.join(', ')
    ])
  ));

  const dims = el('div', 'dimensions');
  dims.appendChild(el('h2', null, '维度分列'));
  for (const dimension of comp.dimensions) {
    const column = el('div', 'dimension');
    column.appendChild(el('h3', null, dimension));
    const rows = comp.by_dimension[dimension] || [];
    column.appendChild(table(
      ['component', 'state'],
      rows.map((r) => [r.component, r.state])
    ));
    dims.appendChild(column);
  }
  root.appendChild(dims);
}

/**
 * Render the V-FLOW view: batches, tasks, the queue and the four
 * status columns.
 * @param {HTMLElement} root
 */
function renderFlow(root) {
  const flow = snapshot.flow;

  root.appendChild(el('h2', null, '批次'));
  root.appendChild(table(
    ['batch_id', 'status', 'total', 'unresolved', 'anomalies'],
    flow.batches.map((b) => [b.batch_id, b.status, b.total, b.unresolved, b.anomalies])
  ));

  root.appendChild(el('h2', null, '队列状态（读 state/）'));
  const queueRows = Object.keys(flow.queue).sort().map((state) => [state, flow.queue[state]]);
  root.appendChild(queueRows.length
    ? table(['state', 'count'], queueRows)
    : el('p', 'subtitle', cell(null, '未观测')));

  root.appendChild(el('h2', null, '四状态分列（互不替代）'));
  const four = flow.four_status;
  root.appendChild(table(
    ['传输完成', '工程验收', '批次关闭', '里程碑完成'],
    [[four.transport_complete, four.engineering_accepted, four.batch_closed, four.milestone_complete]]
  ));

  root.appendChild(el('h2', null, '任务'));
  root.appendChild(table(
    ['task_token', 'state', 'updated_at', 'mode', 'mutation', 'model_profile', 'batch_id', 'workspace'],
    flow.tasks.map((t) => [
      t.task_token,
      t.state,
      cell(t.updated_at, '未持久化'),
      cell(t.mode, '未持久化'),
      cell(t.mutation, '未持久化'),
      t.model_profile ? t.model_profile.model : placeholder(),
      cell(t.batch_id, '未持久化'),
      cell(t.workspace, '未持久化')
    ])
  ));
}

/**
 * Render the V-ABS view: the abstraction layer.
 * @param {HTMLElement} root
 */
function renderAbstraction(root) {
  const abs = snapshot.abs;

  root.appendChild(el('h2', null, '抽象层要素'));
  root.appendChild(table(
    ['要素', '呈现', '缺失原因', '事实源', '取值域契约', '依赖里程碑'],
    abs.elements.map((e) => [
      e.label,
      e.rendered,
      // A reason is only shown when there IS a missing fact. An element
      // that carries a real value has no missing reason, and saying
      // "unknown" there would suggest a gap where there is none.
      e.reason ? (abs.missing_labels[e.reason] || e.reason) : '（有真值）',
      e.source || placeholder(),
      e.vocabulary,
      // A truth element depends on no milestone: it is already
      // available. That is not a missing fact, so it does not get the
      // missing placeholder.
      e.milestone || '（无依赖）'
    ])
  ));

  root.appendChild(el('h2', null, '圆桌会议（接口位）'));
  root.appendChild(table(
    ['字段', '值'],
    Object.keys(abs.roundtable).map((k) => [k, cell(abs.roundtable[k], '未持久化')])
  ));

  root.appendChild(el('h2', null, '多模型调用（接口位）'));
  root.appendChild(table(
    ['字段', '值'],
    Object.keys(abs.model_invocation).map((k) => [
      k,
      abs.model_invocation[k] && typeof abs.model_invocation[k] === 'object'
        ? JSON.stringify(abs.model_invocation[k])
        : cell(abs.model_invocation[k], '未持久化')
    ])
  ));
}

/**
 * Render the V-DIAG view: diagnosis, recommendations, the forbidden
 * list and the repair history.
 * @param {HTMLElement} root
 */
function renderDiagnosis(root) {
  const diag = snapshot.diag;

  root.appendChild(el('h2', null, '诊断条目'));
  root.appendChild(table(
    ['component', 'state', 'dimension', 'evidence', 'observed_at', 'allowed_actions'],
    diag.entries.map((e) => [
      e.component,
      e.state,
      e.dimension,
      e.evidence && e.evidence.length ? e.evidence.join('；') : placeholder(),
      cell(e.observed_at, '未观测'),
      e.allowed_actions.join(', ')
    ])
  ));
  if (diag.truncated) {
    root.appendChild(el('p', 'warning', '条目已截断：共 ' + diag.total + ' 条，仅显示前 ' + diag.entries.length + ' 条。'));
  }

  root.appendChild(el('h2', null, '修复建议（唯一最小干预）'));
  root.appendChild(table(
    ['component', 'state', 'action', '需要授权', '建议'],
    diag.recommendations.map((r) => [
      r.component,
      r.state,
      r.action,
      r.needs_authorization ? '是' : '否',
      r.candidates && r.candidates.length
        ? r.text + ' 候选：' + r.candidates.map((c) => c.action + '（' + c.precondition + '）').join('；')
        : r.text
    ])
  ));

  root.appendChild(el('h2', null, '可申请的修复动作（按状态）'));
  const repairableRows = Object.keys(diag.repairable_by_state).map((state) => [
    state,
    diag.repairable_by_state[state].length
      ? diag.repairable_by_state[state].join(', ')
      : '（无入口）'
  ]);
  root.appendChild(table(['state', '可申请动作'], repairableRows));

  root.appendChild(el('h2', null, '拒绝原因码（12 个，全部可达）'));
  root.appendChild(table(
    ['原因码', '含义'],
    diag.reason_codes.map((r) => [r.code, r.meaning])
  ));

  root.appendChild(el('h2', null, '禁止动作（UI 不提供入口）'));
  root.appendChild(table(
    ['动作', '说明', '为什么不是修复'],
    diag.forbidden.map((f) => [f.action, f.label, f.why])
  ));

  root.appendChild(el('h2', null, '恢复脚本矩阵'));
  root.appendChild(table(
    ['action', '允许状态', '目标', '幂等前置', '幂等结果', '有执行器'],
    diag.recovery_matrix.map((m) => [
      m.action,
      m.states.join(', '),
      m.targets.join(', '),
      m.idempotence,
      m.already,
      m.executable ? '是' : '否'
    ])
  ));

  root.appendChild(el('h2', null, '历史（BKL7_* 事件）'));
  root.appendChild(table(
    ['event_type', 'component', 'state', 'action', 'result', 'reason', 'created_at'],
    diag.history.map((h) => [
      h.event_type,
      h.component,
      h.state,
      h.action,
      cell(h.result, '未持久化'),
      cell(h.reason, '未持久化'),
      h.created_at
    ])
  ));
}

/**
 * Render the current view.
 */
function render() {
  const root = document.getElementById('view');
  root.textContent = '';
  if (!snapshot) {
    root.appendChild(el('p', 'subtitle', '尚无快照。'));
    return;
  }
  const stamp = document.getElementById('stamp');
  if (stamp) stamp.textContent = '数据根：' + snapshot.data_root + ' · 生成于 ' + snapshot.generated_at;

  if (currentView === 'V-COMP') renderComponents(root);
  else if (currentView === 'V-FLOW') renderFlow(root);
  else if (currentView === 'V-ABS') renderAbstraction(root);
  else if (currentView === 'V-DIAG') renderDiagnosis(root);
}

/**
 * Refresh the snapshot.
 */
async function refresh() {
  try {
    snapshot = await window.viz.getSnapshot();
  } catch (err) {
    snapshot = null;
    const root = document.getElementById('view');
    root.textContent = '';
    root.appendChild(el('p', 'warning', '快照读取失败：' + String((err && err.message) || err)));
    return;
  }
  render();
}

/**
 * Wire the view switcher.
 */
function wireTabs() {
  for (const button of document.querySelectorAll('.tab')) {
    button.addEventListener('click', () => {
      currentView = button.getAttribute('data-view');
      for (const other of document.querySelectorAll('.tab')) {
        other.classList.toggle('active', other === button);
      }
      render();
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  wireTabs();
  refresh();
  setInterval(refresh, REFRESH_MS);
});
