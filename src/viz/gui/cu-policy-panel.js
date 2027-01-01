'use strict';

(function () {
  const byId = (id) => document.getElementById(id);
  const slider = byId('policy');
  const statusEl = byId('status');
  const refresh = byId('refresh');
  const consumptionStatus = byId('consumption-status');
  const observedAt = byId('observed-at');
  const eventCount = byId('event-count');
  const eventList = byId('event-list');
  const runSummaries = byId('run-summaries');
  const dynamicSlots = byId('dynamic-slots');
  const dynamicSlotCount = byId('dynamic-slot-count');
  const queueList = byId('queue-list');
  const queueCount = byId('queue-count');
  const taskLogList = byId('task-log-list');
  const taskCount = byId('task-count');
  const globalEventCount = byId('global-event-count');
  const globalEventList = byId('global-event-list');
  const systemView = byId('system-view');
  const systemObserved = byId('system-observed');
  const openTaskLog = byId('open-task-log');
  const filters = {
    task: byId('filter-task'),
    phase: byId('filter-phase'),
    status: byId('filter-status'),
    source: byId('filter-source'),
    timeFrom: byId('filter-time-from'),
    timeTo: byId('filter-time-to'),
    run: byId('filter-run')
  };

  let recentEvents = [];
  let taskLogSnapshot = { state: 'UNKNOWN', count: 0, observed_at: null, tasks: [] };
  let selectedRunId = '';
  let selectedTaskIdentity = '';
  let preference = null;
  let busy = false;
  let currentPage = 'overview';
  const ISSUE_LINK = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+$/;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function line(parent, text, className) {
    const p = el('p', className || null, text);
    parent.appendChild(p);
    return p;
  }

  function badge(text, kind) {
    return el('span', 'badge' + (kind ? ' ' + kind : ''), text);
  }

  function issueLink(url) {
    const p = el('p', 'queue-link');
    if (typeof url === 'string' && ISSUE_LINK.test(url)) {
      const anchor = el('a', null, url);
      anchor.href = url;
      anchor.setAttribute('rel', 'noopener noreferrer');
      p.appendChild(anchor);
    } else {
      p.textContent = 'Issue 链接：UNKNOWN（没有结构化证据）';
    }
    return p;
  }

  function show(message, kind) {
    statusEl.textContent = message;
    statusEl.dataset.kind = kind || 'normal';
  }

  function indexFor(mode) {
    const index = preference.options.findIndex((item) => item.value === mode);
    return index < 0 ? 0 : index;
  }

  function render(value) {
    preference = value;
    const usable = value.status === 'UNSET' || value.status === 'READY';
    slider.disabled = !usable || busy;
    slider.value = String(indexFor(value.mode));
    const label = value.options[Number(slider.value)]?.label || '绝不';
    slider.setAttribute('aria-valuetext', value.mode ? label : '未选择，按绝不处理');
    if (value.status === 'UNSET') {
      show('未选择；当前按“绝不”处理。尚未写入或发送给 Agent。', 'warning');
    } else if (value.status === 'READY') {
      show('已保存本机版本 v' + value.revision + '（' + label + '）；后续 Dispatcher 交接读取此版。');
    } else {
      show('策略文件不可读或无效；当前按“绝不”处理。修复前不会保存新值。', 'warning');
    }
  }

  async function load() {
    try {
      render(await window.cuPolicy.read());
    } catch {
      slider.disabled = true;
      show('读取失败；当前按“绝不”处理。没有 Agent 生效回执。', 'warning');
    }
  }

  function time(value) {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '无可用时间';
    return new Date(value).toLocaleString();
  }

  function matchesFilter(value, needle) {
    return !needle || String(value || '').toLocaleLowerCase().includes(needle.toLocaleLowerCase());
  }

  function duration(value) {
    if (!Number.isFinite(value) || value < 0) return 'UNKNOWN';
    const seconds = Math.floor(value / 1000);
    return Math.floor(seconds / 60) + '分' + (seconds % 60) + '秒';
  }

  function stateText(value, reason) {
    return (value || 'UNKNOWN') + (reason ? '（' + reason + '）' : '');
  }

  function appendEvent(parent, item) {
    const entry = el('li');
    const primary = el('div', 'event-primary');
    primary.append(el('span', null, time(item.at)), el('strong', null,
      item.task_id || item.task_token || '无任务标识'), el('span', null, item.status || 'UNKNOWN'));
    const metadata = el('div', 'event-meta');
    const parts = [item.phase || 'UNKNOWN', item.source || 'UNKNOWN', item.event_type || null,
      item.error_code ? '错误码 ' + item.error_code : null,
      item.sample_interval_ms ? '采样间隔 ' + Math.round(item.sample_interval_ms / 1000) + ' 秒' : null,
      item.receiver_stage ? '接收阶段 ' + item.receiver_stage : null,
      item.composer_diagnostics?.composer_value_state
        ? '输入框状态 ' + item.composer_diagnostics.composer_value_state : null,
      Number.isInteger(item.composer_diagnostics?.composer_value_length)
        ? '输入框字符数 ' + item.composer_diagnostics.composer_value_length : null,
      item.conversation_id ? '会话 ' + item.conversation_id.slice(0, 8) : null,
      item.generation_id ? '代次 ' + item.generation_id.slice(0, 8) : null,
      item.transport_diagnostics ? '传输 ' + item.transport_diagnostics.stage + ' ' +
        item.transport_diagnostics.attempts.map(a => a.category +
          (Number.isInteger(a.exit_code) ? ' exit=' + a.exit_code : '') +
          (Number.isInteger(a.elapsed_ms) ? ' ' + a.elapsed_ms + 'ms' : '')).join(' → ') : null,
      item.run_id ? 'Run ' + item.run_id : null,
      item.freshness ? '时效 ' + item.freshness : null,
      item.evidence_kind ? '证据 ' + item.evidence_kind : null,
      item.issue_ref?.url ? 'Issue ' + item.issue_ref.url : null,
      item.reference ? '记录 ' + item.reference : null].filter(Boolean);
    metadata.textContent = parts.join(' · ');
    entry.append(primary, metadata);
    parent.appendChild(entry);
  }

  function renderEvents(snapshot, targetList, countEl, limited, emptyText) {
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    if (targetList === eventList) recentEvents = items;
    const task = filters.task.value.trim();
    const phase = filters.phase.value.trim();
    const state = filters.status.value.trim();
    const source = filters.source.value.trim();
    const run = selectedRunId || filters.run.value.trim();
    const timeFrom = filters.timeFrom.value ? Date.parse(filters.timeFrom.value) : null;
    const timeTo = filters.timeTo.value ? Date.parse(filters.timeTo.value) : null;
    const shown = items.filter((item) =>
      (!selectedTaskIdentity || matchesIdentity(item, selectedTaskIdentity, '')) &&
      matchesFilter(item.task_id + ' ' + item.task_token, task) &&
      (!run || item.run_id === run) &&
      matchesFilter(item.phase, phase) &&
      matchesFilter(item.status + ' ' + item.error_code + ' ' + item.event_type, state) &&
      matchesFilter(item.source, source) &&
      (timeFrom === null || (Number.isFinite(Date.parse(item.at || '')) && Date.parse(item.at) >= timeFrom)) &&
      (timeTo === null || (Number.isFinite(Date.parse(item.at || '')) && Date.parse(item.at) <= timeTo)));
    const display = limited ? shown.slice(0, 8) : shown;
    countEl.textContent = snapshot?.state === 'OBSERVED'
      ? (limited && shown.length > display.length ? '最新 ' + display.length + ' / ' + snapshot.count + ' 条'
        : '显示 ' + shown.length + ' / ' + snapshot.count + ' 条') + '；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有可用结构化记录') + ')';
    targetList.replaceChildren();
    if (!display.length) {
      const empty = el('li', null, items.length ? '没有符合筛选条件的记录。' : (emptyText || 'UNKNOWN：没有可用结构化记录。'));
      targetList.appendChild(empty);
      return;
    }
    for (const item of display) appendEvent(targetList, item);
  }

  function renderRuns(snapshot) {
    runSummaries.replaceChildren();
    if (!Array.isArray(snapshot?.projects) || !snapshot.projects.length) {
      line(runSummaries, 'UNKNOWN：没有可绑定的项目记录。');
      return;
    }
    for (const run of snapshot.projects) {
      const card = el('article');
      const head = el('div', 'run-card-head');
      const title = el('h3', null, run.project || 'UNKNOWN');
      const badges = el('div');
      badges.append(badge(run.freshness || 'UNKNOWN',
        run.freshness === 'FRESH' ? 'fresh' : run.freshness === 'STALE' ? 'warning' : null),
        badge(run.phase || 'UNKNOWN', 'fresh'));
      head.append(title, badges);
      card.appendChild(head);
      card.appendChild(issueLink(run.issue_ref?.url));
      line(card, '任务 ' + (run.task_id || 'UNKNOWN') + '；Run ' + (run.run_id || '未记录') +
        (run.task_token ? '；token ' + run.task_token : ''));
      line(card, 'Worker ' + (run.worker_id || 'UNKNOWN') + '；租约 ' + (run.lease_state || 'UNKNOWN'));
      line(card, '阶段 ' + (run.phase || 'UNKNOWN') + '；最近动作 ' + (run.latest_action || 'UNKNOWN') +
        ' / ' + time(run.observed_at) + '；' + (run.freshness || 'UNKNOWN'));
      line(card, 'Agent 证据：Dot ' + (run.agents?.dot || 'UNKNOWN') + '；Codex ' +
        (run.agents?.codex || 'UNKNOWN') + '；Worker ' + (run.agents?.worker || 'UNKNOWN') +
        '。历史回执不证明当前活跃。');
      if (run.expected_models || run.actual_models) {
        const metrics = el('div', 'run-metrics');
        const plan = el('div');
        plan.append(el('strong', null, 'Plan 模型'), el('span', null,
          '预期 ' + (run.expected_models?.plan || 'UNKNOWN') + '；实际回调 ' + (run.actual_models?.plan || 'UNKNOWN')));
        const build = el('div');
        build.append(el('strong', null, 'Build 模型'), el('span', null,
          '预期 ' + (run.expected_models?.build || 'UNKNOWN') + '；提交前选择 ' +
          (run.actual_models?.build_selected_before_submit || 'UNKNOWN') +
          '；实际回调 ' + (run.actual_models?.build || 'UNKNOWN')));
        metrics.append(plan, build);
        card.appendChild(metrics);
      }
      if (run.timing) {
        const t = run.timing;
        line(card, '证据型耗时：采样跨度 ' + duration(t.observed_span_ms) +
          '；连续活动可证下限 0秒，可能上限 ' + duration(t.possible_activity_upper_ms) +
          '（仅观测跨度，采样窗口不等于连续执行时长）');
        line(card, '采样窗口：活动 ' + duration(t.activity_window_ms) + '；问题 ' +
          duration(t.question_window_ms) + '；网络 ' + duration(t.network_window_ms) +
          '；未分类 ' + duration(t.unclassified_ms) + '。窗口不代表持续时长。');
        for (const phase of t.phase_windows || [])
          line(card, (phase.phase || 'UNKNOWN') + ' 采样：' + duration(phase.observed_span_ms) +
            '；活动窗口 ' + duration(phase.activity_window_ms) + '；问题窗口 ' +
            duration(phase.question_window_ms) + '；网络窗口 ' + duration(phase.network_window_ms) +
            '；未分类 ' + duration(phase.unclassified_ms));
        for (const h of t.handoff_observations || [])
          line(card, '交接 ' + (h.phase || 'UNKNOWN') + '：' + duration(h.elapsed_ms) + ' / ' + time(h.at));
      }
      line(card, '来源 ' + (run.source || 'UNKNOWN') + '；采样 ' + time(run.sample_observed_at || run.observed_at));
      runSummaries.appendChild(card);
    }
  }

  function showPage(page) {
    currentPage = page;
    const tabs = document.querySelectorAll ? document.querySelectorAll('.page-tab') : [];
    for (const tab of tabs) {
      const active = tab.getAttribute('data-page') === page;
      if (tab.classList) tab.classList.toggle('active', active);
    }
    const pages = document.querySelectorAll ? document.querySelectorAll('.page') : [];
    for (const section of pages) {
      const active = section.getAttribute('data-page') === page;
      if (section.classList) section.classList.toggle('active', active);
    }
  }

  function matchesIdentity(item, taskIdentity, runId) {
    if (taskIdentity) {
      const candidate = String(item.task_token || '') + ' ' + String(item.task_id || '');
      if (!candidate.split(/\s+/).includes(taskIdentity)) return false;
    }
    if (runId && item.run_id !== runId && runId !== 'UNKNOWN') return false;
    return true;
  }

  function filterToTask(item) {
    selectedTaskIdentity = item.task_token || item.task_id || '';
    selectedRunId = item.run_id === 'UNKNOWN' ? '' : (item.run_id || '');
    filters.task.value = selectedTaskIdentity;
    if (filters.run) filters.run.value = selectedRunId;
    showPage('task-log');
    const eventSnapshot = {
      state: recentEvents.length ? 'OBSERVED' : 'UNKNOWN', count: recentEvents.length,
      observed_at: null, items: recentEvents
    };
    renderEvents(eventSnapshot, eventList, eventCount, true);
    renderEvents(eventSnapshot, globalEventList, globalEventCount, false);
    const tasks = Array.isArray(taskLogSnapshot?.tasks) ? taskLogSnapshot.tasks : [];
    const isolatedTasks = tasks.filter((task) => matchesIdentity(task, selectedTaskIdentity, selectedRunId));
    renderTaskLogs({ ...taskLogSnapshot, tasks: isolatedTasks });
  }

  function filterToQueueRow(item) {
    filterToTask(item);
  }

  function renderDynamicSlots(snapshot) {
    if (!dynamicSlots || !dynamicSlotCount) return;
    dynamicSlots.replaceChildren();
    const slots = Array.isArray(snapshot?.slots) ? snapshot.slots : [];
    dynamicSlotCount.textContent = snapshot?.state === 'OBSERVED'
      ? '显示 ' + slots.length + ' 条；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有注册动态槽') + ')';
    if (!slots.length) {
      line(dynamicSlots, 'UNKNOWN：没有可绑定的注册动态槽。');
      return;
    }
    for (const slot of slots) {
      const card = el('article');
      const button = el('button', 'slot-row');
      button.type = 'button';
      if (slot.domain_id) button.disabled = true;
      else button.addEventListener('click', () => filterToTask(slot));
      const head = el('div', 'run-card-head');
      head.append(el('h3', null, (slot.task_id || slot.task_token || '任务 UNKNOWN') +
        ' · ' + (slot.queue_bucket || 'SLOT UNKNOWN')),
        badge(slot.freshness || 'UNKNOWN',
          slot.freshness === 'FRESH' ? 'fresh' : slot.freshness === 'STALE' ? 'warning' : 'unknown'),
        badge(slot.evidence_kind || 'UNKNOWN',
          slot.evidence_kind === 'LIVE_EVIDENCE' ? 'fresh'
            : slot.evidence_kind === 'SAVED_HISTORY' ? 'warning' : 'unknown'));
      button.appendChild(head);
      line(button, '项目 ' + (slot.project || 'UNKNOWN') + '；token ' + (slot.task_token || 'UNKNOWN') +
        '；Run ' + (slot.run_id || 'UNKNOWN') + '；Worker ' + (slot.worker_id || 'UNKNOWN'));
      line(button, '阶段 ' + (slot.phase || 'UNKNOWN') + '；最近动作 ' + (slot.latest_action || 'UNKNOWN') +
        '；来源 ' + (slot.source || 'UNKNOWN') + '；来源时间 ' + time(slot.source_at) +
        '；时效 ' + (slot.freshness || 'UNKNOWN'));
      line(button, '模型 预期 Plan ' + (slot.expected_models?.plan || 'UNKNOWN') +
        ' / Build ' + (slot.expected_models?.build || 'UNKNOWN') +
        '；实际回调 Plan ' + (slot.actual_models?.plan || 'UNKNOWN') +
        ' / Build ' + (slot.actual_models?.build || 'UNKNOWN'));
      line(button, '绑定 ' + (slot.binding_scope || 'UNKNOWN') +
        '；路由 ' + (slot.route_source || 'UNKNOWN') + '；历史回执不证明当前活跃。');
      if (slot.domain_id) {
        const e = slot.native_evidence || {};
        line(button, '授权域 ' + slot.domain_id + '；原生投递记录 ' + (e.delivery || 'UNKNOWN') +
          '；执行记录 ' + (e.execution || 'UNKNOWN') + '，时间 ' + time(e.execution_at) +
          '；审查 ' + (e.review || 'UNKNOWN') + '，时间 ' + time(e.review_at));
        line(button, '租约 ' + (e.lease || 'UNKNOWN') + '；回执 ' + (e.receipt?.state || 'UNKNOWN') +
          '；历史记录不证明当前活跃。');
        if (e.receipt?.verified_count) line(button, '窗口内已核回执 ' + e.receipt.verified_count + ' 条' +
          (e.receipt.truncated || e.receipt.window_truncated ? '，结果范围有限' : ''));
        for (const r of e.receipt?.receipts || [])
          line(button, '回执 ' + r.message_id + '，' + r.state + '，时间 ' + time(r.at));
      }
      card.appendChild(button);
      card.appendChild(issueLink(slot.issue_ref?.url));
      dynamicSlots.appendChild(card);
    }
  }

  function renderQueue(snapshot) {
    if (!queueList || !queueCount) return;
    queueList.replaceChildren();
    const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
    queueCount.textContent = snapshot?.state === 'OBSERVED'
      ? '显示 ' + items.length + ' 条；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有可用结构化记录') + ')';
    if (!items.length) {
      line(queueList, 'UNKNOWN：没有可用队列记录。');
      return;
    }
    for (const item of items) {
      const card = el('article');
      const button = el('button', 'queue-row');
      button.type = 'button';
      button.addEventListener('click', () => filterToQueueRow(item));
      const title = el('h3', null, (item.task_id || item.task_token || '任务 UNKNOWN') +
        ' · ' + (item.queue_bucket || 'UNKNOWN') + ' · ' + (item.evidence_kind || 'UNKNOWN'));
      button.appendChild(title);
      line(button, '项目 ' + (item.project || 'UNKNOWN') + '；token ' + (item.task_token || 'UNKNOWN') +
        '；Run ' + (item.run_id || 'UNKNOWN') + '；Worker ' + (item.worker_id || 'UNKNOWN'));
      line(button, '状态 ' + (item.status || 'UNKNOWN') + '（阶段 ' + (item.phase || 'UNKNOWN') + '）' +
        '；来源时间 ' + time(item.source_at) + '；时效 ' + (item.freshness || 'UNKNOWN') +
        '；来源 ' + (item.source || 'UNKNOWN'));
      line(button, '下一次触发 ' + (item.next_run?.state === 'EVIDENCED'
        ? time(item.next_run.at) + '（' + item.next_run.source + '）'
        : 'UNKNOWN (' + (item.next_run?.reason || '无证据') + ')'));
      line(button, '最近协作事件 ' + (item.latest_event_ref
        ? time(item.latest_event_ref.at) + ' · ' + item.latest_event_ref.status +
          ' · ' + item.latest_event_ref.reference
        : 'UNKNOWN（没有可关联事件）'));
      card.appendChild(button);
      card.appendChild(issueLink(item.issue_ref?.url));
      queueList.appendChild(card);
    }
  }

  function renderTaskLogs(snapshot) {
    if (!taskLogList || !taskCount) return;
    taskLogList.replaceChildren();
    const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : [];
    taskCount.textContent = snapshot?.state === 'OBSERVED'
      ? '显示 ' + tasks.length + ' 条任务流；读取 ' + time(snapshot.observed_at)
      : 'UNKNOWN (' + (snapshot?.reason || '没有可用任务记录') + ')';
    if (!tasks.length) {
      line(taskLogList, 'UNKNOWN：没有可用任务流记录。');
      return;
    }
    for (const task of tasks) {
      const card = el('article', 'task-card');
      const head = el('div', 'run-card-head');
      head.append(el('h3', null, (task.task_id || task.task_token || '任务 UNKNOWN') +
        ' · ' + (task.run_id || 'Run UNKNOWN')),
        badge(task.freshness || 'UNKNOWN', task.freshness === 'FRESH' ? 'fresh' : null));
      card.appendChild(head);
      card.appendChild(issueLink(task.issue_ref?.url));
      line(card, '项目 ' + (task.project || 'UNKNOWN') + '；token ' + (task.task_token || 'UNKNOWN') +
        '；Worker ' + (task.worker_id || 'UNKNOWN') + '；证据 ' + (task.evidence_kind || 'UNKNOWN') +
        '；最近观测 ' + time(task.observed_at));
      line(card, '任务流（按来源时间排序）');
      const flow = el('ol', 'flow-list');
      for (const step of task.flow || [])
        line(flow, (step.stage || 'UNKNOWN') + ' · ' + (step.status || 'UNKNOWN') +
          ' · ' + time(step.at) + ' · ' + (step.source || 'UNKNOWN') + ' · ' + (step.freshness || 'UNKNOWN'));
      card.appendChild(flow);
      line(card, '该任务事件（' + (task.events || []).length + ' 条）');
      const events = el('ol', 'event-list');
      for (const item of task.events || []) appendEvent(events, item);
      card.appendChild(events);
      line(card, '每分钟最后 trace 摘要（安全 activity label，不代表连续执行时长）');
      const minutes = el('div', 'minute-list');
      for (const m of task.minute_summaries || []) {
        const row = el('div', 'minute-row');
        row.textContent = '分钟 ' + (m.minute || 'UNKNOWN') + ' · activity ' + (m.activity_label || 'UNKNOWN') +
          ' · 阶段 ' + (m.phase || 'UNKNOWN') + ' · 最后采样 ' + time(m.last_sample_at) +
          (m.sample_interval_ms ? ' · 间隔 ' + Math.round(m.sample_interval_ms / 1000) + '秒' : '') +
          (m.reason_code ? ' · 原因码 ' + m.reason_code : '') +
          ' · 来源 ' + (m.source || 'UNKNOWN') + ' · ' + (m.freshness || 'UNKNOWN') +
          ' · ' + (m.evidence_kind || 'UNKNOWN');
        minutes.appendChild(row);
      }
      card.appendChild(minutes);
      taskLogList.appendChild(card);
    }
  }

  function systemRow(label, value, observed, source, reason) {
    const li = el('li');
    li.textContent = label + '：' + stateText(value, reason) +
      '；来源 ' + (source || 'UNKNOWN') + '；观测 ' + time(observed);
    return li;
  }

  function renderSystem(system) {
    if (!systemView) return;
    systemView.replaceChildren();
    if (systemObserved) systemObserved.textContent = '观测时间：' + time(system?.observed_at);
    const net = system?.network || {};
    const conn = system?.connectivity || {};
    const res = system?.resources || {};

    const networkCard = el('article', 'system-card');
    networkCard.appendChild(el('h3', null, '网络与代理'));
    const netList = el('ul');
    netList.append(
      systemRow('代理配置', net.proxy_configuration?.state, net.observed_at,
        net.proxy_configuration?.source, net.proxy_configuration?.reason),
      systemRow('本机监听', net.local_listener?.state, net.local_listener?.observed_at,
        net.local_listener?.source, net.local_listener?.reason),
      systemRow('Mihomo', net.mihomo?.state, net.mihomo?.observed_at, net.mihomo?.source, net.mihomo?.reason),
      systemRow('外网连通', net.external_connectivity?.state, net.external_connectivity?.observed_at,
        net.external_connectivity?.source, net.external_connectivity?.reason));
    networkCard.appendChild(netList);
    systemView.appendChild(networkCard);

    const connCard = el('article', 'system-card');
    connCard.appendChild(el('h3', null, 'Runner / Dispatcher / Codex / Dot 连通性'));
    const connList = el('ul');
    connList.append(
      systemRow('Runner', conn.runner?.state, conn.runner?.observed_at,
        conn.runner?.source, conn.runner?.reason || '当前执行 ' + (conn.runner?.current_execution || 'UNKNOWN')),
      systemRow('Watchdog', conn.runner?.watchdog_health?.state, conn.runner?.watchdog_health?.observed_at,
        conn.runner?.watchdog_health?.source, conn.runner?.watchdog_health?.reason),
      systemRow('Dispatcher', conn.dispatcher?.state, conn.dispatcher?.observed_at,
        conn.dispatcher?.source, conn.dispatcher?.reason || '模式 ' + (conn.dispatcher?.mode || 'UNKNOWN')),
      systemRow('Codex', conn.codex?.state, conn.codex?.observed_at, conn.codex?.source, conn.codex?.reason),
      systemRow('Dot', conn.dot?.state, conn.dot?.observed_at, conn.dot?.source, conn.dot?.reason));
    connCard.appendChild(connList);
    systemView.appendChild(connCard);

    const bytes = (v) => Number.isSafeInteger(v) && v >= 0 ? Math.round(v / (1024 * 1024)) + ' MiB' : 'UNKNOWN';
    const resourceCard = el('article', 'system-card');
    resourceCard.appendChild(el('h3', null, '本机资源用量（只读计数）'));
    const resList = el('ul');
    resList.append(
      systemRow('内存总量 / 可用', res.memory?.state === 'OBSERVED'
        ? bytes(res.memory.total_bytes) + ' / ' + bytes(res.memory.available_bytes) : 'UNKNOWN',
        res.memory?.observed_at, res.memory?.source, res.memory?.reason),
      systemRow('CPU 逻辑核', res.cpu?.logical_count?.state === 'OBSERVED'
        ? res.cpu.logical_count.count : 'UNKNOWN',
        res.cpu?.logical_count?.observed_at, res.cpu?.logical_count?.source, res.cpu?.logical_count?.reason),
      systemRow('1 分钟负载', res.cpu?.load_average_1m?.state === 'OBSERVED'
        ? res.cpu.load_average_1m.value : 'UNKNOWN',
        res.cpu?.load_average_1m?.observed_at, res.cpu?.load_average_1m?.source,
        res.cpu?.load_average_1m?.reason),
      systemRow('系统运行时间', res.uptime?.state === 'OBSERVED'
        ? duration(res.uptime.seconds * 1000) : 'UNKNOWN',
        res.uptime?.observed_at, res.uptime?.source, res.uptime?.reason),
      systemRow('数据卷空间总量 / 可用', res.data_volume?.state === 'OBSERVED'
        ? bytes(res.data_volume.total_bytes) + ' / ' + bytes(res.data_volume.available_bytes) : 'UNKNOWN',
        res.data_volume?.observed_at, res.data_volume?.source, res.data_volume?.reason));
    resourceCard.appendChild(resList);
    systemView.appendChild(resourceCard);
  }

  async function loadStatus() {
    if (refresh) refresh.disabled = true;
    try {
      const value = await window.cuPolicy.status();
      const consumed = value.policy_consumption || {};
      consumptionStatus.textContent = consumed.state === 'EXACT_READBACK_CONFIRMED'
        ? '最近策略消费：精确正文读回 v' + consumed.policy_revision + ' (' +
          (consumed.mode || consumed.effective_mode) + ')，接收角色 ' + consumed.recipient_role + '，' +
          time(consumed.confirmed_at) + '；来源：' + consumed.source
        : '最近策略消费：UNKNOWN (' + (consumed.reason || '尚无精确正文读回记录') + ')';
      observedAt.textContent = '观测时间：' + time(value.observed_at) +
        '；所有在线状态只代表列出的证据，不会启停后台。';
      renderDynamicSlots(value.dynamic_slots);
      renderQueue(value.queue);
      renderEvents(value.recent_events, eventList, eventCount, true, 'UNKNOWN：没有可用结构化记录。');
      renderEvents(value.recent_events, globalEventList, globalEventCount, false);
      renderRuns(value.run_summaries);
      taskLogSnapshot = value.task_log;
      renderTaskLogs(value.task_log);
      renderSystem(value.system);
    } catch {
      consumptionStatus.textContent = '最近策略消费：UNKNOWN (读取失败)';
      observedAt.textContent = '观测时间：UNKNOWN';
      renderDynamicSlots({ state: 'UNKNOWN', reason: '读取失败', slots: [] });
      renderQueue({ state: 'UNKNOWN', reason: '读取失败', items: [] });
      renderEvents({ state: 'UNKNOWN', reason: '读取失败', items: [] }, eventList, eventCount, false);
      renderEvents({ state: 'UNKNOWN', reason: '读取失败', items: [] }, globalEventList, globalEventCount, false);
      renderRuns(null);
      taskLogSnapshot = null;
      renderTaskLogs(null);
      renderSystem(null);
    } finally { if (refresh) refresh.disabled = false; }
  }

  if (refresh) refresh.addEventListener('click', loadStatus);
  if (openTaskLog) openTaskLog.addEventListener('click', () => showPage('task-log'));
  for (const button of (document.querySelectorAll ? document.querySelectorAll('.page-tab') : [])) {
    button.addEventListener('click', () => showPage(button.getAttribute('data-page')));
  }
  for (const input of Object.values(filters)) if (input) input.addEventListener('input', () => {
    if (input !== filters.task && input !== filters.run) {
      selectedRunId = '';
      selectedTaskIdentity = '';
    }
    if (input === filters.run) selectedRunId = filters.run.value.trim();
    if (input === filters.task) selectedTaskIdentity = filters.task.value.trim();
    const eventSnapshot = {
      state: recentEvents.length ? 'OBSERVED' : 'UNKNOWN', count: recentEvents.length,
      observed_at: null, items: recentEvents
    };
    renderEvents(eventSnapshot, eventList, eventCount, currentPage === 'overview');
    renderEvents(eventSnapshot, globalEventList, globalEventCount, false);
    const tasks = Array.isArray(taskLogSnapshot?.tasks) ? taskLogSnapshot.tasks : [];
    const isolatedTasks = (!selectedTaskIdentity && !selectedRunId) ? tasks
      : tasks.filter((task) => matchesIdentity(task, selectedTaskIdentity, selectedRunId));
    renderTaskLogs({ ...taskLogSnapshot, tasks: isolatedTasks });
  });

  slider.addEventListener('change', async () => {
    if (!preference || busy || (preference.status !== 'UNSET' && preference.status !== 'READY')) return;
    const selected = preference.options[Number(slider.value)];
    if (!selected) return;
    busy = true;
    slider.disabled = true;
    show('正在原子保存本机策略…');
    try {
      const result = await window.cuPolicy.set({
        mode: selected.value,
        expectedRevision: preference.revision
      });
      if (result.status === 'SAVED') {
        render(result.preference);
      } else if (result.status === 'REVISION_CONFLICT') {
        render(result.preference);
        show('策略已被另一写入更新；已读回最新版本，请重新选择。', 'warning');
      } else {
        render(await window.cuPolicy.read());
        if (result.status !== 'INVALID_RECORD') {
          show('保存失败（' + result.status + '）；旧策略仍为准。', 'warning');
        }
      }
    } catch {
      await load();
      show('保存结果未确认；已重新读取本机版本，没有重试。', 'warning');
    } finally {
      busy = false;
      if (preference && (preference.status === 'UNSET' || preference.status === 'READY')) slider.disabled = false;
    }
  });

  showPage('overview');
  load();
  loadStatus();
})();
